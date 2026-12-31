import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  BraidStore,
  CheckpointRecord,
  RelayAccessMode,
  RelayRecord,
  RelayStageConfig,
  RelayTurnRecord,
  RelayVerdict,
  ThreadRecord,
} from '@braid/core';
import { detectCliRunners, type CliRunnerInfo } from './debate-runner.js';

export interface RelayRunState {
  running: boolean;
  relayId: string;
  currentCycle: number;
  maxCycles: number;
  currentStageIndex: number;
  currentStageName: string;
  currentHarness: string;
  phase: 'idle' | 'stage' | 'verifying' | 'approved' | 'paused' | 'max_cycles' | 'stopped' | 'error';
  startedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export interface RelayStageExecParams {
  relay: RelayRecord;
  stage: RelayStageConfig;
  prompt: string;
  cwd: string;
  access: RelayAccessMode;
  runner: CliRunnerInfo;
  signal: AbortSignal;
  /** Native CLI session / conversation ID to resume when linked to an existing thread. */
  resumeSessionId?: string | null;
}

class ResumeSessionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeSessionUnavailableError';
  }
}

export type RelayStageExecutor = (params: RelayStageExecParams) => Promise<string>;

export type RelayVerifyExecutor = (params: {
  command: string;
  cwd: string;
  signal: AbortSignal;
}) => Promise<{ exitCode: number; output: string }>;

interface GitSnapshot {
  isGitRepo: boolean;
  statusShort: string;
  diffStat: string;
  diffBody: string;
  filesChanged: string[];
}

function spawnCommand(
  binary: string,
  args: string[],
  stdinText: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs?: number },
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500).unref();
    };

    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        killChild();
        reject(new Error('Relay paused or stopped by user.'));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        killChild();
        reject(new Error(`Stage timed out after ${Math.round((options.timeoutMs ?? 300000) / 1000)}s`));
      }
    }, options.timeoutMs ?? 300000);

    if (options.signal.aborted) {
      onAbort();
      return;
    }
    options.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve({ stdout, stderr, code });
      }
    });

    if (stdinText) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

export function captureGitSnapshot(repoPath: string): GitSnapshot {
  if (!fs.existsSync(repoPath)) {
    return { isGitRepo: false, statusShort: '', diffStat: '', diffBody: '', filesChanged: [] };
  }
  const runGit = (args: string[]): string | null => {
    try {
      return execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 4 * 1024 * 1024,
      }).trim();
    } catch {
      return null;
    }
  };

  const statusShort = runGit(['status', '--short']);
  if (statusShort === null) {
    return { isGitRepo: false, statusShort: '', diffStat: '', diffBody: '', filesChanged: [] };
  }

  const filesChanged = statusShort
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[A-Z?!]{1,2}\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 60);

  const diffStat = runGit(['diff', '--stat']) ?? '';
  const stagedStat = runGit(['diff', '--cached', '--stat']) ?? '';
  const combinedStat = [diffStat, stagedStat].filter(Boolean).join('\n');

  const rawDiff = runGit(['diff']) ?? '';
  const stagedDiff = runGit(['diff', '--cached']) ?? '';
  const combinedDiff = [rawDiff, stagedDiff].filter(Boolean).join('\n');
  const diffBody =
    combinedDiff.length > 14000
      ? `${combinedDiff.slice(0, 14000)}\n\n... (diff truncated at 14 KB; inspect files directly in ${repoPath})`
      : combinedDiff;

  return {
    isGitRepo: true,
    statusShort,
    diffStat: combinedStat || (filesChanged.length > 0 ? filesChanged.join('\n') : ''),
    diffBody,
    filesChanged,
  };
}

export function parseRelayVerdict(text: string): 'APPROVED' | 'CHANGES_REQUESTED' {
  const regex = /\*{0,2}VERDICT\s*:\s*(APPROVED|CHANGES_REQUESTED)\*{0,2}/gi;
  let lastMatch: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    lastMatch = m[1].toUpperCase();
  }
  if (lastMatch === 'APPROVED') return 'APPROVED';
  return 'CHANGES_REQUESTED';
}

export const defaultRelayStageExecutor: RelayStageExecutor = async ({
  stage,
  prompt,
  cwd,
  access,
  runner,
  signal,
  resumeSessionId,
}) => {
  if (!runner.binaryPath) {
    throw new Error(`CLI binary for ${stage.harness} is not installed.`);
  }
  if (!fs.existsSync(cwd)) {
    throw new Error(`Repository path does not exist: ${cwd}`);
  }

  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanEnv.CLAUDECODE;
  delete cleanEnv.CLAUDE_CODE_ENTRYPOINT;

  const isWrite = access === 'write';
  const resumeId = resumeSessionId?.trim() || null;

  if (runner.id === 'claude-code') {
    const args = [
      ...(resumeId ? ['--resume', resumeId] : []),
      '-p',
      '--output-format',
      'text',
      '--permission-mode',
      isWrite ? 'acceptEdits' : 'plan',
    ];
    const res = await spawnCommand(runner.binaryPath, args, prompt, { cwd, env: cleanEnv, signal });
    const out = res.stdout.trim();
    const errOut = res.stderr.trim();
    if (res.code !== 0) {
      const msg = errOut || out || `claude exited with code ${res.code}`;
      if (/authenticate|oauth|login|expired/i.test(msg)) {
        throw new Error(`${msg} (Run "claude auth login" in Terminal.)`);
      }
      if (resumeId) {
        throw new ResumeSessionUnavailableError(msg);
      }
      throw new Error(msg);
    }
    return out || errOut || '(Claude completed with no text output.)';
  }

  if (runner.id === 'antigravity') {
    const mode = isWrite ? 'accept-edits' : 'plan';
    const args = [
      ...(resumeId ? ['--resume', resumeId] : []),
      '-p',
      prompt,
      '--output-format',
      'text',
      '--mode',
      mode,
    ];
    const res = await spawnCommand(runner.binaryPath, args, '', { cwd, env: cleanEnv, signal });
    const out = res.stdout.trim();
    const errOut = res.stderr.trim();
    if (res.code !== 0) {
      const msg = errOut || out || `agy exited with code ${res.code}`;
      if (/auth|login|sign.?in|credential|oauth|unauthorized/i.test(msg)) {
        throw new Error(`${msg} (Run "agy" in Terminal once to sign in.)`);
      }
      if (resumeId) {
        throw new ResumeSessionUnavailableError(msg);
      }
      throw new Error(msg);
    }
    return out || errOut || '(Antigravity completed with no text output.)';
  }

  if (runner.id === 'codex') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-relay-codex-'));
    const outFile = path.join(tmpDir, 'last-message.txt');
    try {
      const args = resumeId
        ? [
            'exec',
            '--sandbox',
            isWrite ? 'workspace-write' : 'read-only',
            ...(isWrite ? ['--approve-for-me'] : []),
            '--color',
            'never',
            'resume',
            resumeId,
            '--skip-git-repo-check',
            '-o',
            outFile,
            '-',
          ]
        : isWrite
          ? [
              'exec',
              '--sandbox',
              'workspace-write',
              '--approve-for-me',
              '-C',
              cwd,
              '--skip-git-repo-check',
              '--color',
              'never',
              '-o',
              outFile,
              '-',
            ]
          : [
              'exec',
              '--sandbox',
              'read-only',
              '-C',
              cwd,
              '--skip-git-repo-check',
              '--color',
              'never',
              '-o',
              outFile,
              '-',
            ];
      const res = await spawnCommand(runner.binaryPath, args, prompt, { cwd, env: cleanEnv, signal });
      const fromFile = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : '';
      const output = fromFile || res.stdout.trim();
      if (res.code !== 0) {
        const msg = res.stderr.trim() || output || `codex exited with code ${res.code}`;
        if (resumeId && !/auth|login|api.?key|unauthorized/i.test(msg)) {
          throw new ResumeSessionUnavailableError(msg);
        }
        throw new Error(msg);
      }
      return output || '(Codex completed with no text output.)';
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (runner.id === 'cursor') {
    const args = isWrite
      ? [
          ...(resumeId ? ['--resume', resumeId] : []),
          '-p',
          '--trust',
          '-f',
          '--output-format',
          'text',
          '--sandbox',
          'enabled',
          '--workspace',
          cwd,
          prompt,
        ]
      : [
          ...(resumeId ? ['--resume', resumeId] : []),
          '-p',
          '--trust',
          '--mode',
          'ask',
          '--output-format',
          'text',
          '--sandbox',
          'enabled',
          '--workspace',
          cwd,
          prompt,
        ];
    const res = await spawnCommand(runner.binaryPath, args, '', { cwd, env: cleanEnv, signal });
    const out = res.stdout.trim();
    const errOut = res.stderr.trim();
    if (res.code !== 0) {
      const msg = errOut || out || `cursor-agent exited with code ${res.code}`;
      if (/auth|login|token|api.?key|unauthorized/i.test(msg)) {
        throw new Error(`${msg} (Run "cursor-agent login" in Terminal.)`);
      }
      if (resumeId) {
        throw new ResumeSessionUnavailableError(msg);
      }
      throw new Error(msg);
    }
    return out || errOut || '(Cursor completed with no text output.)';
  }

  if (runner.id === 'gemini-cli') {
    const approvalMode = isWrite ? 'auto_edit' : 'plan';
    const res = await spawnCommand(
      runner.binaryPath,
      ['-p', '', '--output-format', 'text', '--approval-mode', approvalMode, '--skip-trust'],
      prompt,
      { cwd, env: cleanEnv, signal },
    );
    const out = res.stdout.trim();
    const errOut = res.stderr.trim();
    if (res.code !== 0) {
      throw new Error(errOut || out || `gemini exited with code ${res.code}`);
    }
    return out || '(Gemini CLI completed with no text output.)';
  }

  throw new Error(`Unsupported relay harness: ${stage.harness}`);
};

export const defaultRelayVerifyExecutor: RelayVerifyExecutor = async ({ command, cwd, signal }) => {
  const res = await spawnCommand('/bin/sh', ['-lc', command], '', {
    cwd,
    env: process.env,
    signal,
    timeoutMs: 180000,
  });
  const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
  const trimmed = combined.length > 8000 ? `${combined.slice(-8000)}` : combined;
  return {
    exitCode: res.code ?? 1,
    output: trimmed || (res.code === 0 ? 'Verification command passed (no output).' : 'Command failed.'),
  };
};

function formatRecentRelayHistory(turns: RelayTurnRecord[]): string {
  if (turns.length === 0) return '(No prior turns yet — this is the opening pass.)';
  const recent = turns.slice(-10);
  return recent
    .map((t) => {
      const verdictTag = t.verdict ? ` · VERDICT: ${t.verdict}` : '';
      const header = `[#${t.seq} · Cycle ${t.cycleNumber} · ${t.stageName || t.authorHarness} (${t.role}/${t.kind}${verdictTag})]`;
      const body = t.content.length > 2600 ? `${t.content.slice(0, 2600)}\n...(truncated)` : t.content;
      const diffLine = t.gitDiffStat ? `\nFiles/Diff stat:\n${t.gitDiffStat}` : '';
      return `${header}\n${body}${diffLine}`;
    })
    .join('\n\n---\n\n');
}

function formatLinkedThreadBrief(store: BraidStore, threadId: string, label: string): string | null {
  try {
    const handoff = store.getHandoff(threadId, { maxTokens: 1200, includeLineage: false });
    if (!handoff) return null;
    const lines: string[] = [
      `### ${label}: "${handoff.title}" (${handoff.harness}, ${handoff.braidUri}, ${handoff.totalTurns} turns)`,
    ];
    if (handoff.mode === 'checkpoint' && handoff.checkpoint) {
      const cp = handoff.checkpoint;
      if (cp.goal) lines.push(`**Goal:** ${cp.goal}`);
      if (cp.decisions.length > 0) {
        lines.push(`**Decisions:**\n${cp.decisions.map((d) => `- ${d}`).join('\n')}`);
      }
      if (cp.openQuestions.length > 0) {
        lines.push(`**Open Questions:**\n${cp.openQuestions.map((q) => `- ${q}`).join('\n')}`);
      }
      if (cp.nextStep) lines.push(`**Next Step:** ${cp.nextStep}`);
      if (cp.bodyMarkdown.trim()) {
        lines.push(
          cp.bodyMarkdown.length > 1400
            ? `${cp.bodyMarkdown.slice(0, 1400)}\n...(truncated — use Braid MCP get_turns/search_in_thread on ${handoff.braidUri} if needed)`
            : cp.bodyMarkdown,
        );
      }
    } else if (handoff.turns && handoff.turns.length > 0) {
      const formattedTurns = handoff.turns
        .slice(-6)
        .map((t) => {
          const text = t.content.length > 600 ? `${t.content.slice(0, 600)}…` : t.content;
          return `[Turn #${t.turnIndex} · ${t.role}]: ${text}`;
        })
        .join('\n\n');
      lines.push(formattedTurns);
      if (handoff.totalTurns > 6) {
        lines.push(`*(Showing latest turns; use Braid MCP \`search_in_thread\` / \`get_turns\` on ${handoff.braidUri} for deeper history.)*`);
      }
    }
    return lines.join('\n');
  } catch {
    return null;
  }
}

function buildStagePrompt(params: {
  store: BraidStore;
  relay: RelayRecord;
  stage: RelayStageConfig;
  cycle: number;
  turns: RelayTurnRecord[];
  git: GitSnapshot;
  latestVerify: RelayTurnRecord | null;
  resumingOwnSession: boolean;
}): string {
  const { store, relay, stage, cycle, turns, git, latestVerify, resumingOwnSession } = params;
  const parts: string[] = [
    `You are executing Stage ${stage.order + 1} ("${stage.name}", role: ${stage.role}, access: ${stage.access}) in Braid Relay "${relay.title}" (${relay.relayUri}).`,
    `Cycle: ${cycle} of ${relay.maxCycles}\nRepository: ${relay.repoPath}`,
    `## Objective / Definition of Done\n${relay.objective}`,
  ];

  if (stage.instructions?.trim()) {
    parts.push(`## Stage-Specific Instructions\n${stage.instructions.trim()}`);
  }

  // Own linked thread context (either note that we resumed natively OR inject full Braid handoff seed)
  if (stage.threadId) {
    if (resumingOwnSession) {
      parts.push(
        `## Your Linked Conversation\nYou are continuing your existing conversation "${stage.threadTitle || stage.threadId}" (braid://${stage.threadId}) as Stage ${stage.order + 1} ("${stage.name}"). Retain all prior decisions and code context from this conversation while collaborating with the other linked harness(es) below.`,
      );
    } else {
      const ownBrief = formatLinkedThreadBrief(store, stage.threadId, `Your Linked Thread (${stage.name})`);
      if (ownBrief) {
        parts.push(`## Your Linked Thread Context\n${ownBrief}`);
      }
    }
  }

  // Peer stages' linked threads so both harnesses immediately see each other's existing conversation!
  const peerBriefs: string[] = [];
  const seenPeerIds = new Set<string>(stage.threadId ? [stage.threadId] : []);
  for (const peerStage of relay.stages) {
    if (peerStage.id === stage.id || !peerStage.threadId || seenPeerIds.has(peerStage.threadId)) continue;
    seenPeerIds.add(peerStage.threadId);
    const brief = formatLinkedThreadBrief(
      store,
      peerStage.threadId,
      `Peer Stage "${peerStage.name}" (${peerStage.harness})`,
    );
    if (brief) peerBriefs.push(brief);
  }
  if (peerBriefs.length > 0) {
    parts.push(`## Linked Peer Harness Context\n${peerBriefs.join('\n\n---\n\n')}`);
  }

  parts.push(`## Recent Relay Handoff History (including any human barge-in steering)\n${formatRecentRelayHistory(turns)}`);

  if (git.isGitRepo) {
    const gitSection = [
      git.statusShort ? `### git status --short\n\`\`\`\n${git.statusShort}\n\`\`\`` : 'Working tree is currently clean.',
      git.diffStat ? `### git diff --stat\n\`\`\`\n${git.diffStat}\n\`\`\`` : '',
      stage.role === 'reviewer' && git.diffBody
        ? `### Current git diff\n\`\`\`diff\n${git.diffBody}\n\`\`\``
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    parts.push(`## Current Repository State\n${gitSection}`);
  }

  if (latestVerify) {
    parts.push(
      `## Latest Automated Verification (${relay.verifyCommand})\nExit code: ${latestVerify.verifyExitCode}\n\`\`\`\n${(latestVerify.verifyOutput ?? '').slice(-2500)}\n\`\`\``,
    );
  }

  if (stage.role === 'architect') {
    parts.push(
      [
        '## Your Deliverable (Architect)',
        'Design a concrete, production-grade architecture and implementation plan for the Objective.',
        'Include: exact files to create/modify, interfaces/contracts, edge cases, error handling, and a concrete test plan.',
        stage.access === 'read-only' ? 'Do NOT modify files directly — produce a clear Markdown blueprint for the Builder stage.' : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  } else if (stage.role === 'builder') {
    parts.push(
      [
        '## Your Deliverable (Builder)',
        cycle === 1
          ? 'Implement the feature cleanly in this repository, write thorough automated tests, and run them to verify.'
          : 'Address EVERY issue raised in the latest Reviewer feedback and human steering notes, update/add tests, and verify everything passes.',
        'Finish with a crisp Markdown handoff listing: (1) What changed & files touched, (2) Tests run & results, (3) Any remaining edge cases or notes for the Reviewer.',
      ].join('\n'),
    );
  } else if (stage.role === 'tester') {
    parts.push(
      [
        '## Your Deliverable (Tester / QA)',
        'Write missing unit/integration/edge-case tests in this repository, execute the test suite, and report any bugs or coverage gaps found.',
        'Summarize tests added, commands run, and any failures clearly in Markdown.',
      ].join('\n'),
    );
  } else if (stage.role === 'reviewer') {
    parts.push(
      [
        '## Your Deliverable (PR Reviewer & Production Sign-Off Gate)',
        'Act as a strict, high-bar senior staff engineer reviewing these changes against the Objective.',
        'Do NOT modify repository files. Inspect the diff, relevant source files, edge cases, security, error handling, and test coverage.',
        'List concrete, actionable issues (with file names & specific fixes or tests needed) if anything falls short of production quality.',
        'CRITICAL: You MUST end your response with one exact verdict line on its own line:',
        'VERDICT: APPROVED',
        '  (ONLY if every requirement in the Objective is genuinely satisfied, tests are thorough & passing, and no blocking bugs remain)',
        'OR',
        'VERDICT: CHANGES_REQUESTED',
        '  (if any bug, gap, missing test, or objective criterion still needs work)',
      ].join('\n'),
    );
  } else {
    parts.push(
      '## Your Deliverable\nComplete your stage responsibilities thoroughly and summarize your findings/actions clearly in Markdown for the next stage.',
    );
  }

  return parts.join('\n\n');
}

export class RelayManager {
  private readonly states = new Map<string, RelayRunState>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly executor: RelayStageExecutor;
  private readonly verifyExecutor: RelayVerifyExecutor;
  private readonly runnerDetector: () => CliRunnerInfo[];

  constructor(
    private readonly store: BraidStore,
    options: {
      executor?: RelayStageExecutor;
      verifyExecutor?: RelayVerifyExecutor;
      runnerDetector?: () => CliRunnerInfo[];
    } = {},
  ) {
    this.executor = options.executor ?? defaultRelayStageExecutor;
    this.verifyExecutor = options.verifyExecutor ?? defaultRelayVerifyExecutor;
    this.runnerDetector = options.runnerDetector ?? detectCliRunners;
  }

  getState(relayId: string): RelayRunState | null {
    return this.states.get(relayId) ?? null;
  }

  pauseRelay(ref: string): boolean {
    const relay = this.store.getRelay(ref);
    if (!relay) return false;
    const ctrl = this.controllers.get(relay.id);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(relay.id);
    }
    const prev = this.states.get(relay.id);
    if (prev) {
      this.states.set(relay.id, {
        ...prev,
        running: false,
        phase: 'paused',
        finishedAt: new Date().toISOString(),
      });
    }
    this.store.updateRelay(relay.id, { status: 'paused' });
    return true;
  }

  stopRelay(ref: string): boolean {
    const relay = this.store.getRelay(ref);
    if (!relay) return false;
    const ctrl = this.controllers.get(relay.id);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(relay.id);
    }
    const prev = this.states.get(relay.id);
    if (prev) {
      this.states.set(relay.id, {
        ...prev,
        running: false,
        phase: 'stopped',
        finishedAt: new Date().toISOString(),
      });
    }
    this.store.updateRelay(relay.id, { status: 'stopped' });
    return true;
  }

  stopAll(): void {
    for (const ctrl of this.controllers.values()) {
      ctrl.abort();
    }
    this.controllers.clear();
  }

  startRelay(
    ref: string,
    options: {
      fromStageIndex?: number;
      maxCycles?: number;
      singleStage?: boolean;
      resetCycles?: boolean;
    } = {},
  ): { state: RelayRunState; promise: Promise<void> } {
    const relay = this.store.getRelay(ref);
    if (!relay) throw new Error(`Relay not found: ${ref}`);
    if (relay.stages.length === 0) throw new Error(`Relay "${relay.slug}" has no stages configured.`);

    const existing = this.states.get(relay.id);
    if (existing?.running) {
      throw new Error(`Relay "${relay.slug}" is already running.`);
    }

    const availableMap = new Map(this.runnerDetector().map((r) => [r.id as string, r]));
    for (const stage of relay.stages) {
      const info = availableMap.get(stage.harness);
      if (!info || !info.available) {
        throw new Error(`CLI runner "${stage.harness}" for stage "${stage.name}" is not available on this machine.`);
      }
    }

    let startCycle = options.resetCycles ? 1 : relay.currentCycle;
    let startStageIdx =
      options.fromStageIndex !== undefined
        ? Math.min(Math.max(options.fromStageIndex, 0), relay.stages.length - 1)
        : options.resetCycles
          ? 0
          : relay.currentStageIndex;

    let effectiveMaxCycles = options.maxCycles ?? relay.maxCycles;
    if (
      !options.resetCycles &&
      (relay.status === 'max_cycles' || relay.status === 'approved' || startCycle > effectiveMaxCycles)
    ) {
      startCycle = relay.currentCycle + (relay.status === 'max_cycles' || relay.status === 'approved' ? 1 : 0);
      if (startCycle > effectiveMaxCycles) {
        effectiveMaxCycles = Math.min(startCycle + 1, 10);
      }
      startStageIdx = options.fromStageIndex ?? 0;
    }

    const updated = this.store.updateRelay(relay.id, {
      status: 'running',
      currentCycle: startCycle,
      currentStageIndex: startStageIdx,
      maxCycles: effectiveMaxCycles,
    });

    const controller = new AbortController();
    this.controllers.set(updated.id, controller);

    const firstStage = updated.stages[startStageIdx] ?? updated.stages[0];
    const initialState: RelayRunState = {
      running: true,
      relayId: updated.id,
      currentCycle: startCycle,
      maxCycles: effectiveMaxCycles,
      currentStageIndex: startStageIdx,
      currentStageName: firstStage.name,
      currentHarness: firstStage.harness,
      phase: 'stage',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastError: null,
    };
    this.states.set(updated.id, initialState);

    const promise = this.runLoop(
      updated.id,
      availableMap,
      startCycle,
      startStageIdx,
      effectiveMaxCycles,
      Boolean(options.singleStage),
      controller,
    );
    return { state: initialState, promise };
  }

  /**
   * Hybrid Mode Listener:
   * When a user checkpoints work from Claude Code / Antigravity / Cursor via MCP or Bridge,
   * any matching Relay with `listenForCheckpoints: true` logs the checkpoint and automatically
   * wakes up the next stage (e.g., Antigravity PR Reviewer).
   */
  onCheckpointCreated(checkpoint: CheckpointRecord, thread: ThreadRecord): string[] {
    const matching = this.store.findListeningRelaysForCheckpoint({
      threadId: thread.id,
      projectPath: thread.projectPath,
      tags: thread.tags,
      workspace: thread.workspace,
    });
    const triggered: string[] = [];

    for (const relay of matching) {
      if (this.states.get(relay.id)?.running) continue;

      const git = captureGitSnapshot(relay.repoPath);
      const summaryLines = [
        `**Checkpoint received from \`${thread.harness}\`:** ${checkpoint.title}`,
        checkpoint.goal ? `**Goal:** ${checkpoint.goal}` : '',
        checkpoint.decisions.length > 0
          ? `**Decisions:**\n${checkpoint.decisions.map((d) => `- ${d}`).join('\n')}`
          : '',
        checkpoint.nextStep ? `**Next step:** ${checkpoint.nextStep}` : '',
      ].filter(Boolean);

      this.store.appendRelayTurn({
        relay: relay.id,
        cycleNumber: relay.currentCycle,
        stageIndex: null,
        stageName: `Checkpoint (${thread.harness})`,
        authorHarness: thread.harness,
        role: 'custom',
        kind: 'checkpoint',
        verdict: 'NOTE',
        content: summaryLines.join('\n\n'),
        gitDiffStat: git.diffStat || null,
        filesChanged: git.filesChanged,
      });

      // Prefer exact linked-thread match first, then harness match (e.g. Claude Code -> Antigravity Reviewer)
      const byLinkedThreadIdx = relay.stages.findIndex((s) => s.threadId === thread.id);
      const matchingStageIdx =
        byLinkedThreadIdx >= 0
          ? byLinkedThreadIdx
          : relay.stages.findIndex((s) => s.harness === thread.harness);
      const nextStageIdx =
        matchingStageIdx >= 0
          ? (matchingStageIdx + 1) % relay.stages.length
          : Math.max(
              0,
              relay.stages.findIndex((s) => s.role === 'reviewer'),
            );

      try {
        this.startRelay(relay.id, { fromStageIndex: nextStageIdx });
        triggered.push(relay.slug);
      } catch {
        // Ignore if a required CLI runner isn't available
      }
    }

    return triggered;
  }

  private async runLoop(
    relayId: string,
    availableMap: Map<string, CliRunnerInfo>,
    startCycle: number,
    startStageIdx: number,
    maxCycles: number,
    singleStage: boolean,
    controller: AbortController,
  ): Promise<void> {
    try {
      for (let cycle = startCycle; cycle <= maxCycles; cycle += 1) {
        if (controller.signal.aborted) return;

        const relaySnap = this.store.getRelay(relayId);
        if (!relaySnap) return;

        const cycleReviewVerdicts: Array<'APPROVED' | 'CHANGES_REQUESTED'> = [];
        let lastVerifyPassed: boolean | null = null;
        const firstIdx = cycle === startCycle ? startStageIdx : 0;

        for (let idx = firstIdx; idx < relaySnap.stages.length; idx += 1) {
          if (controller.signal.aborted) return;

          const currentDetail = this.store.getRelayDetail(relayId);
          if (!currentDetail) return;
          const relay = currentDetail.relay;
          const stage = relay.stages[idx];
          if (!stage) continue;

          if (stage.runOnce && cycle > 1) {
            continue;
          }

          const runner = availableMap.get(stage.harness);
          if (!runner || !runner.available) {
            throw new Error(`Runner "${stage.harness}" is not available.`);
          }

          this.store.updateRelay(relayId, {
            status: 'running',
            currentCycle: cycle,
            currentStageIndex: idx,
          });
          this.states.set(relayId, {
            ...this.states.get(relayId)!,
            running: true,
            currentCycle: cycle,
            maxCycles,
            currentStageIndex: idx,
            currentStageName: stage.name,
            currentHarness: stage.harness,
            phase: 'stage',
          });

          const preGit = captureGitSnapshot(relay.repoPath);
          const latestVerify =
            [...currentDetail.turns].reverse().find((t) => t.kind === 'verify') ?? null;

          // Resolve native CLI resume session ID if this stage is linked to a matching-harness thread
          const linkedThread = stage.threadId ? this.store.getThread(stage.threadId) : null;
          const nativeResumeId =
            linkedThread &&
            stage.resumeSession !== false &&
            linkedThread.harness === stage.harness &&
            linkedThread.externalId
              ? linkedThread.externalId
              : null;

          let prompt = buildStagePrompt({
            store: this.store,
            relay,
            stage,
            cycle,
            turns: currentDetail.turns,
            git: preGit,
            latestVerify,
            resumingOwnSession: Boolean(nativeResumeId),
          });

          const t0 = Date.now();
          let reply: string;
          try {
            reply = await this.executor({
              relay,
              stage,
              prompt,
              cwd: relay.repoPath,
              access: stage.access,
              runner,
              signal: controller.signal,
              resumeSessionId: nativeResumeId,
            });
          } catch (execErr) {
            if (nativeResumeId && execErr instanceof ResumeSessionUnavailableError && !controller.signal.aborted) {
              // Graceful fallback: CLI couldn't resume this desktop/archived session ID directly,
              // so retry fresh with the linked thread's full Braid handoff brief injected!
              prompt = buildStagePrompt({
                store: this.store,
                relay,
                stage,
                cycle,
                turns: currentDetail.turns,
                git: preGit,
                latestVerify,
                resumingOwnSession: false,
              });
              reply = await this.executor({
                relay,
                stage,
                prompt,
                cwd: relay.repoPath,
                access: stage.access,
                runner,
                signal: controller.signal,
                resumeSessionId: null,
              });
            } else {
              throw execErr;
            }
          }
          const durationMs = Date.now() - t0;

          if (controller.signal.aborted) return;

          const postGit = stage.access === 'write' ? captureGitSnapshot(relay.repoPath) : preGit;

          if (stage.role === 'reviewer') {
            let verdict: 'APPROVED' | 'CHANGES_REQUESTED' = parseRelayVerdict(reply);
            let finalContent = reply.trim();

            if (verdict === 'APPROVED' && relay.verifyCommand && lastVerifyPassed === false) {
              verdict = 'CHANGES_REQUESTED';
              finalContent += `\n\n---\n> **Braid Gate Override:** Automated verification command (\`${relay.verifyCommand}\`) failed on the latest code change, so sign-off was held back until tests pass.`;
            }

            cycleReviewVerdicts.push(verdict);
            this.store.appendRelayTurn({
              relay: relayId,
              cycleNumber: cycle,
              stageIndex: idx,
              stageName: stage.name,
              authorHarness: stage.harness,
              role: stage.role,
              kind: 'review',
              verdict,
              content: finalContent,
              gitDiffStat: postGit.diffStat || null,
              filesChanged: postGit.filesChanged,
              durationMs,
            });
          } else {
            this.store.appendRelayTurn({
              relay: relayId,
              cycleNumber: cycle,
              stageIndex: idx,
              stageName: stage.name,
              authorHarness: stage.harness,
              role: stage.role,
              kind: 'work',
              verdict: null,
              content: reply.trim(),
              gitDiffStat: postGit.diffStat || null,
              filesChanged: postGit.filesChanged,
              durationMs,
            });

            // Run automated verification command after any write stage (Builder / Tester)
            if (stage.access === 'write' && relay.verifyCommand.trim()) {
              this.states.set(relayId, {
                ...this.states.get(relayId)!,
                phase: 'verifying',
              });
              const v0 = Date.now();
              const verifyRes = await this.verifyExecutor({
                command: relay.verifyCommand.trim(),
                cwd: relay.repoPath,
                signal: controller.signal,
              });
              const vDuration = Date.now() - v0;
              if (controller.signal.aborted) return;

              const passed = verifyRes.exitCode === 0;
              lastVerifyPassed = passed;
              const verifyVerdict: RelayVerdict = passed ? 'PASSED' : 'FAILED';
              this.store.appendRelayTurn({
                relay: relayId,
                cycleNumber: cycle,
                stageIndex: idx,
                stageName: `Verify (${relay.verifyCommand.trim()})`,
                authorHarness: 'system',
                role: 'system',
                kind: 'verify',
                verdict: verifyVerdict,
                content: passed
                  ? `Verification passed: \`${relay.verifyCommand.trim()}\` (exit code 0).`
                  : `Verification failed: \`${relay.verifyCommand.trim()}\` (exit code ${verifyRes.exitCode}).`,
                verifyExitCode: verifyRes.exitCode,
                verifyOutput: verifyRes.output,
                durationMs: vDuration,
              });
            }
          }

          if (singleStage) {
            const approvedNow =
              cycleReviewVerdicts.length > 0 && cycleReviewVerdicts.every((v) => v === 'APPROVED');
            const nextStatus = approvedNow ? 'approved' : 'idle';
            const nextIdx = (idx + 1) % relay.stages.length;
            this.store.updateRelay(relayId, {
              status: nextStatus,
              currentStageIndex: nextIdx,
            });
            if (approvedNow && relay.autoCheckpointOnApprove) {
              await this.store.promoteRelayToCheckpoint(relayId);
            }
            this.states.set(relayId, {
              ...this.states.get(relayId)!,
              running: false,
              phase: approvedNow ? 'approved' : 'idle',
              finishedAt: new Date().toISOString(),
            });
            return;
          }
        }

        // End of cycle: check if all reviewer stages approved (and verification passed if configured)
        const relayEnd = this.store.getRelay(relayId);
        if (!relayEnd) return;
        const hasReviewers = cycleReviewVerdicts.length > 0;
        const allApproved =
          hasReviewers &&
          cycleReviewVerdicts.every((v) => v === 'APPROVED') &&
          lastVerifyPassed !== false;

        if (allApproved) {
          this.store.updateRelay(relayId, {
            status: 'approved',
            currentCycle: cycle,
            currentStageIndex: relayEnd.stages.length - 1,
          });
          if (relayEnd.autoCheckpointOnApprove) {
            await this.store.promoteRelayToCheckpoint(relayId);
          }
          this.states.set(relayId, {
            ...this.states.get(relayId)!,
            running: false,
            currentCycle: cycle,
            phase: 'approved',
            finishedAt: new Date().toISOString(),
            lastError: null,
          });
          return;
        }

        if (cycle >= maxCycles) {
          this.store.updateRelay(relayId, {
            status: 'max_cycles',
            currentCycle: cycle,
            currentStageIndex: 0,
          });
          this.states.set(relayId, {
            ...this.states.get(relayId)!,
            running: false,
            currentCycle: cycle,
            phase: 'max_cycles',
            finishedAt: new Date().toISOString(),
            lastError: null,
          });
          return;
        }

        // Prepare next cycle baton back to Stage 0
        this.store.updateRelay(relayId, {
          currentCycle: cycle + 1,
          currentStageIndex: 0,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.store.updateRelay(relayId, { status: 'error' });
      this.states.set(relayId, {
        ...(this.states.get(relayId) ?? {
          relayId,
          currentCycle: startCycle,
          maxCycles,
          currentStageIndex: startStageIdx,
          currentStageName: '',
          currentHarness: '',
          startedAt: new Date().toISOString(),
        }),
        running: false,
        phase: 'error',
        finishedAt: new Date().toISOString(),
        lastError: msg,
      });
    } finally {
      this.controllers.delete(relayId);
    }
  }
}
