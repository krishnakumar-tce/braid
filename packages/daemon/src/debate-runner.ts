import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BraidStore, RoomPostKind, RoomPostRecord, RoomRecord } from '@braid/core';

export interface CliRunnerInfo {
  id: 'claude-code' | 'codex' | 'antigravity' | 'cursor' | 'gemini-cli';
  label: string;
  available: boolean;
  binaryPath: string | null;
  installHint: string;
}

export interface DebateRunState {
  running: boolean;
  roomId: string;
  currentRound: number;
  totalRounds: number;
  phase: 'idle' | 'proposing' | 'critiquing' | 'synthesizing' | 'done' | 'stopped' | 'error';
  activeParticipants: string[];
  startedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export type DebateExecutor = (params: {
  participant: string;
  prompt: string;
  signal: AbortSignal;
  runner: CliRunnerInfo;
}) => Promise<string>;

function findExecutable(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // keep searching
    }
  }
  return null;
}

function findInPath(binaryName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  return findExecutable(dirs.map((d) => path.join(d, binaryName)));
}

export function detectCliRunners(): CliRunnerInfo[] {
  const home = os.homedir();

  const claudeBin =
    findInPath('claude') ??
    findExecutable([
      path.join(home, '.npm-global', 'bin', 'claude'),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      path.join(home, '.local', 'bin', 'claude'),
    ]);

  const codexBin =
    findInPath('codex') ??
    findExecutable([
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
      path.join(home, '.npm-global', 'bin', 'codex'),
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
    ]);

  const agyBin =
    findInPath('agy') ??
    findExecutable([
      path.join(home, '.local', 'bin', 'agy'),
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
      path.join(home, '.npm-global', 'bin', 'agy'),
    ]);

  const geminiBin =
    findInPath('gemini') ??
    findExecutable([
      path.join(home, '.npm-global', 'bin', 'gemini'),
      '/opt/homebrew/bin/gemini',
      '/usr/local/bin/gemini',
      path.join(home, '.local', 'bin', 'gemini'),
    ]);

  const cursorBin =
    findInPath('cursor-agent') ??
    findExecutable([
      path.join(home, '.local', 'bin', 'cursor-agent'),
      '/opt/homebrew/bin/cursor-agent',
      '/usr/local/bin/cursor-agent',
      path.join(home, '.npm-global', 'bin', 'cursor-agent'),
    ]);

  return [
    {
      id: 'claude-code',
      label: 'Claude (CLI)',
      available: Boolean(claudeBin),
      binaryPath: claudeBin,
      installHint: 'npm i -g @anthropic-ai/claude-code',
    },
    {
      id: 'codex',
      label: 'ChatGPT / Codex (CLI)',
      available: Boolean(codexBin),
      binaryPath: codexBin,
      installHint: 'Install ChatGPT macOS app or npm i -g @openai/codex',
    },
    {
      id: 'antigravity',
      label: 'Antigravity (CLI)',
      available: Boolean(agyBin),
      binaryPath: agyBin,
      installHint: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
    {
      id: 'cursor',
      label: 'Cursor (CLI)',
      available: Boolean(cursorBin),
      binaryPath: cursorBin,
      installHint: 'curl https://cursor.com/install -fsS | bash',
    },
    {
      id: 'gemini-cli',
      label: 'Gemini (CLI)',
      available: Boolean(geminiBin),
      binaryPath: geminiBin,
      installHint: 'npm i -g @google/gemini-cli',
    },
  ];
}

function spawnWithStdin(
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
        reject(new Error('Debate stopped by user.'));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        killChild();
        reject(new Error(`CLI timed out after ${Math.round((options.timeoutMs ?? 180000) / 1000)}s`));
      }
    }, options.timeoutMs ?? 180000);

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

    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export const defaultDebateExecutor: DebateExecutor = async ({
  participant,
  prompt,
  signal,
  runner,
}) => {
  if (!runner.binaryPath) {
    throw new Error(`CLI binary for ${participant} is not installed.`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-debate-'));
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanEnv.CLAUDECODE;
  delete cleanEnv.CLAUDE_CODE_ENTRYPOINT;

  try {
    if (runner.id === 'claude-code') {
      const res = await spawnWithStdin(
        runner.binaryPath,
        ['-p', '--output-format', 'text', '--no-session-persistence', '--tools', ''],
        prompt,
        { cwd: workDir, env: cleanEnv, signal },
      );
      const out = res.stdout.trim();
      const errOut = res.stderr.trim();
      if (res.code !== 0) {
        const msg = errOut || out || `claude exited with code ${res.code}`;
        if (/authenticate|oauth|login|expired/i.test(msg)) {
          throw new Error(`${msg} (Run "claude auth login" in Terminal to refresh your session.)`);
        }
        throw new Error(msg);
      }
      if (!out) {
        throw new Error(errOut || 'claude returned empty output.');
      }
      return out;
    }

    if (runner.id === 'codex') {
      const outFile = path.join(workDir, 'last-message.txt');
      const res = await spawnWithStdin(
        runner.binaryPath,
        [
          'exec',
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '--ephemeral',
          '--color',
          'never',
          '-o',
          outFile,
          '-',
        ],
        prompt,
        { cwd: workDir, env: cleanEnv, signal },
      );
      const fromFile = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').trim() : '';
      const output = fromFile || res.stdout.trim();
      if (res.code !== 0) {
        throw new Error(res.stderr.trim() || output || `codex exited with code ${res.code}`);
      }
      if (!output) {
        throw new Error(res.stderr.trim() || 'codex returned empty output.');
      }
      return output;
    }

    if (runner.id === 'antigravity') {
      const res = await spawnWithStdin(
        runner.binaryPath,
        ['-p', prompt, '--output-format', 'text', '--mode', 'plan'],
        '',
        {
          cwd: workDir,
          env: cleanEnv,
          signal,
        },
      );
      const out = res.stdout.trim();
      const errOut = res.stderr.trim();
      if (res.code !== 0) {
        const msg = errOut || out || `agy exited with code ${res.code}`;
        if (/auth|login|sign.?in|credential|oauth|unauthorized/i.test(msg)) {
          throw new Error(`${msg} (Run "agy" in Terminal once to sign in.)`);
        }
        throw new Error(msg);
      }
      if (!out) {
        throw new Error(errOut || 'agy returned empty output.');
      }
      return out;
    }

    if (runner.id === 'gemini-cli') {
      const res = await spawnWithStdin(
        runner.binaryPath,
        ['-p', '', '--output-format', 'text', '--approval-mode', 'plan', '--skip-trust'],
        prompt,
        {
          cwd: workDir,
          env: cleanEnv,
          signal,
        },
      );
      const out = res.stdout.trim();
      const errOut = res.stderr
        .split(/\r?\n/)
        .filter(
          (l) =>
            l.trim() &&
            !/^Warning: (Basic terminal|256-color|You are running Gemini)/i.test(l.trim()) &&
            !/^Ripgrep is not available/i.test(l.trim()),
        )
        .join(' ')
        .trim();
      if (res.code !== 0) {
        const msg = errOut || out || `gemini exited with code ${res.code}`;
        if (/no longer supported for Gemini Code Assist/i.test(msg)) {
          throw new Error(
            'Gemini CLI consumer login is deprecated — use Antigravity (CLI) instead, or set GEMINI_API_KEY / GOOGLE_CLOUD_PROJECT.',
          );
        }
        if (/auth|login|credential|api.?key|oauth/i.test(msg)) {
          throw new Error(`${msg} (Run "gemini" in Terminal once to sign in.)`);
        }
        throw new Error(msg);
      }
      if (!out) {
        throw new Error(errOut || 'gemini returned empty output.');
      }
      return out;
    }

    if (runner.id === 'cursor') {
      const res = await spawnWithStdin(
        runner.binaryPath,
        [
          '-p',
          '--trust',
          '--mode',
          'ask',
          '--output-format',
          'text',
          '--sandbox',
          'enabled',
          '--workspace',
          workDir,
          prompt,
        ],
        '',
        {
          cwd: workDir,
          env: cleanEnv,
          signal,
        },
      );
      const out = res.stdout.trim();
      const errOut = res.stderr.trim();
      if (res.code !== 0) {
        const msg = errOut || out || `cursor-agent exited with code ${res.code}`;
        if (/auth|login|token|api.?key|unauthorized/i.test(msg)) {
          throw new Error(`${msg} (Run "cursor-agent login" in Terminal to sign in.)`);
        }
        throw new Error(msg);
      }
      if (!out) {
        throw new Error(errOut || 'cursor-agent returned empty output.');
      }
      return out;
    }

    throw new Error(`Unsupported CLI runner: ${participant}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
};

function formatTranscript(posts: RoomPostRecord[]): string {
  if (posts.length === 0) return '(No posts yet.)';
  return posts
    .map((p) => {
      const round = p.roundNumber ? ` (Round ${p.roundNumber})` : '';
      return `[#${p.seq} · ${p.authorHarness} · ${p.postKind}${round}]\n${p.content}`;
    })
    .join('\n\n---\n\n');
}

function buildProposalPrompt(room: RoomRecord, existingPosts: RoomPostRecord[], participant: string): string {
  const existing = existingPosts.length > 0 ? `\nExisting context in the room:\n${formatTranscript(existingPosts)}\n` : '';
  return [
    `You are "${participant}" participating in Round 1 of a multi-AI brainstorming room in Braid.`,
    `Room: ${room.title} (${room.roomUri})`,
    `Topic / Question: ${room.topic}`,
    existing,
    'Give your independent, opinionated proposal BEFORE seeing other models’ proposals.',
    'Be concrete: state your core recommendation, key architectural/product tradeoffs, and 1-2 biggest risks.',
    'Keep it crisp and structured in Markdown (under 320 words). Do not use any tools or touch local files.',
  ].join('\n\n');
}

function buildCritiquePrompt(
  room: RoomRecord,
  posts: RoomPostRecord[],
  participant: string,
  round: number,
  totalRounds: number,
): string {
  return [
    `You are "${participant}" in Round ${round} of ${totalRounds} of a multi-AI debate in Braid room "${room.title}".`,
    `Topic: ${room.topic}`,
    `Conversation so far:\n${formatTranscript(posts)}`,
    'Instructions:',
    '1. Do NOT be sycophantic or merely say "great point". Engage critically with the other participants’ posts by name.',
    '2. Point out the 2-3 sharpest blind spots, hidden costs, or disagreements you see.',
    '3. Defend or revise your own stance where another participant made a stronger argument, and propose a sharper concrete path forward.',
    'Keep it tight and high-signal in Markdown (under 320 words). Do not use any tools or touch local files.',
  ].join('\n\n');
}

function buildSynthesisPrompt(room: RoomRecord, posts: RoomPostRecord[]): string {
  return [
    `You are the neutral synthesizer closing a multi-AI brainstorm in Braid room "${room.title}".`,
    `Topic: ${room.topic}`,
    `Full debate transcript:\n${formatTranscript(posts)}`,
    'Produce a crisp final consensus brief in Markdown with these exact sections:',
    '## Consensus & Agreements',
    '## Key Tradeoffs & Open Disagreements',
    '## Recommended Decision',
    '## Concrete Next Step',
    'Be specific and actionable (under 400 words) so an engineer or coding agent can build directly from this.',
  ].join('\n\n');
}

function extractBulletsUnderHeading(markdown: string, heading: string): string[] {
  const regex = new RegExp(`##\\s+${heading}[\\s\\S]*?(?=\\n##\\s+|$)`, 'i');
  const match = markdown.match(regex);
  if (!match) return [];
  return match[0]
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim())
    .filter(Boolean);
}

function extractSectionText(markdown: string, heading: string): string {
  const regex = new RegExp(`##\\s+${heading}[\\s\\S]*?(?=\\n##\\s+|$)`, 'i');
  const match = markdown.match(regex);
  if (!match) return '';
  return match[0].split(/\r?\n/).slice(1).join('\n').trim();
}

export class DebateManager {
  private states = new Map<string, DebateRunState>();
  private controllers = new Map<string, AbortController>();
  private readonly executor: DebateExecutor;
  private readonly runnerDetector: () => CliRunnerInfo[];

  constructor(
    private readonly store: BraidStore,
    options: { executor?: DebateExecutor; runnerDetector?: () => CliRunnerInfo[] } = {},
  ) {
    this.executor = options.executor ?? defaultDebateExecutor;
    this.runnerDetector = options.runnerDetector ?? detectCliRunners;
  }

  listRunners(): CliRunnerInfo[] {
    return this.runnerDetector();
  }

  getState(roomId: string): DebateRunState | null {
    return this.states.get(roomId) ?? null;
  }

  stopDebate(roomRef: string): boolean {
    const room = this.store.getRoom(roomRef);
    if (!room) return false;
    const ctrl = this.controllers.get(room.id);
    if (!ctrl) return false;
    ctrl.abort();
    this.controllers.delete(room.id);
    const prev = this.states.get(room.id);
    if (prev) {
      this.states.set(room.id, {
        ...prev,
        running: false,
        phase: 'stopped',
        activeParticipants: [],
        finishedAt: new Date().toISOString(),
      });
    }
    this.store.updateRoomStatus(room.id, 'open');
    return true;
  }

  stopAll(): void {
    for (const ctrl of this.controllers.values()) {
      ctrl.abort();
    }
    this.controllers.clear();
  }

  startDebate(params: {
    roomRef: string;
    participants: string[];
    rounds?: number;
    synthesize?: boolean;
  }): { state: DebateRunState; promise: Promise<void> } {
    const room = this.store.getRoom(params.roomRef);
    if (!room) {
      throw new Error(`Room not found: ${params.roomRef}`);
    }

    const existing = this.states.get(room.id);
    if (existing?.running) {
      throw new Error(`A debate is already running in room "${room.slug}".`);
    }

    const availableRunners = new Map(this.listRunners().map((r) => [r.id as string, r]));
    const selected = Array.from(new Set(params.participants)).map((id) => {
      const info = availableRunners.get(id);
      if (!info || !info.available) {
        throw new Error(`Runner "${id}" is not available on this machine.`);
      }
      return info;
    });

    if (selected.length === 0) {
      throw new Error('Select at least one available CLI participant.');
    }

    const totalRounds = Math.min(Math.max(Math.floor(params.rounds ?? 2), 1), 10);
    const shouldSynthesize = params.synthesize ?? true;
    const controller = new AbortController();
    this.controllers.set(room.id, controller);

    const initialState: DebateRunState = {
      running: true,
      roomId: room.id,
      currentRound: 1,
      totalRounds,
      phase: 'proposing',
      activeParticipants: selected.map((s) => s.id),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastError: null,
    };
    this.states.set(room.id, initialState);
    this.store.updateRoomStatus(room.id, 'debating');

    const promise = this.runLoop(room.id, selected, totalRounds, shouldSynthesize, controller);
    return { state: initialState, promise };
  }

  private async runLoop(
    roomId: string,
    selected: CliRunnerInfo[],
    totalRounds: number,
    shouldSynthesize: boolean,
    controller: AbortController,
  ): Promise<void> {
    try {
      const initialDetail = this.store.getRoomDetail(roomId)!;
      const hasExistingAiPosts = initialDetail.posts.some((p) => p.authorHarness !== 'user');
      const healthyRunners = new Map<string, CliRunnerInfo>();
      const participantErrors = new Map<string, string>();
      const droppedRunners = new Set<string>();

      for (let round = 1; round <= totalRounds; round += 1) {
        if (controller.signal.aborted) return;

        const activeRunners = selected.filter((r) => !droppedRunners.has(r.id));
        if (activeRunners.length === 0) break;

        const isInitialProposalRound = round === 1 && !hasExistingAiPosts;
        const currentDetail = this.store.getRoomDetail(roomId)!;
        const phase = isInitialProposalRound ? 'proposing' : 'critiquing';

        this.states.set(roomId, {
          ...this.states.get(roomId)!,
          currentRound: round,
          phase,
          activeParticipants: activeRunners.map((s) => s.id),
        });

        const snapshotPosts = currentDetail.posts;

        const results = await Promise.allSettled(
          activeRunners.map(async (runner) => {
            const prompt = isInitialProposalRound
              ? buildProposalPrompt(currentDetail.room, snapshotPosts, runner.id)
              : buildCritiquePrompt(currentDetail.room, snapshotPosts, runner.id, round, totalRounds);

            const reply = await this.executor({
              participant: runner.id,
              prompt,
              signal: controller.signal,
              runner,
            });

            if (controller.signal.aborted || !reply.trim()) return;

            healthyRunners.set(runner.id, runner);

            const kind: RoomPostKind = isInitialProposalRound
              ? 'proposal'
              : round % 2 === 0
                ? 'critique'
                : 'counter';

            this.store.postToRoom({
              room: roomId,
              authorHarness: runner.id,
              postKind: kind,
              roundNumber: round,
              content: reply.trim(),
            });
          }),
        );

        const roundErrors: string[] = [];
        results.forEach((r, idx) => {
          if (r.status === 'rejected') {
            const runnerId = activeRunners[idx].id;
            const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
            const cleanMsg = msg.replace(/\s+/g, ' ').trim();
            roundErrors.push(`${runnerId}: ${cleanMsg}`);
            participantErrors.set(runnerId, `${runnerId}: ${cleanMsg}`);
            if (/auth|login|deprecated|no longer supported|trust|not installed|credential/i.test(cleanMsg)) {
              droppedRunners.add(runnerId);
            }
          }
        });

        if (controller.signal.aborted) return;
        if (roundErrors.length === activeRunners.length) {
          throw new Error(Array.from(participantErrors.values()).join(' | '));
        }
        if (roundErrors.length > 0) {
          this.states.set(roomId, {
            ...this.states.get(roomId)!,
            lastError: Array.from(participantErrors.values()).join(' | '),
          });
        }
      }

      if (shouldSynthesize && !controller.signal.aborted) {
        const finalDetail = this.store.getRoomDetail(roomId)!;
        const synthesizer = Array.from(healthyRunners.values())[0] ?? selected[0];
        this.states.set(roomId, {
          ...this.states.get(roomId)!,
          phase: 'synthesizing',
          activeParticipants: [synthesizer.id],
        });

        const synthesis = await this.executor({
          participant: synthesizer.id,
          prompt: buildSynthesisPrompt(finalDetail.room, finalDetail.posts),
          signal: controller.signal,
          runner: synthesizer,
        });

        if (!controller.signal.aborted && synthesis.trim()) {
          this.store.postToRoom({
            room: roomId,
            authorHarness: synthesizer.id,
            postKind: 'synthesis',
            roundNumber: totalRounds + 1,
            content: synthesis.trim(),
          });

          const decisions = extractBulletsUnderHeading(synthesis, 'Consensus & Agreements');
          const recommended = extractSectionText(synthesis, 'Recommended Decision');
          const nextStep = extractSectionText(synthesis, 'Concrete Next Step');
          const openQuestions = extractBulletsUnderHeading(synthesis, 'Key Tradeoffs & Open Disagreements');

          await this.store.promoteRoomToCheckpoint(roomId, {
            decisions: [...decisions, ...(recommended ? [recommended] : [])],
            openQuestions,
            nextStep: nextStep || 'Pull this room consensus into Antigravity or Cursor to implement.',
            bodyMarkdown: synthesis.trim(),
            harness: synthesizer.id,
          });
        }
      } else if (!controller.signal.aborted) {
        this.store.updateRoomStatus(roomId, 'open');
      }

      if (!controller.signal.aborted) {
        this.states.set(roomId, {
          ...this.states.get(roomId)!,
          running: false,
          phase: 'done',
          activeParticipants: [],
          finishedAt: new Date().toISOString(),
          lastError:
          participantErrors.size > 0 ? Array.from(participantErrors.values()).join(' | ') : null,
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : String(err);
        this.states.set(roomId, {
          ...this.states.get(roomId)!,
          running: false,
          phase: 'error',
          activeParticipants: [],
          finishedAt: new Date().toISOString(),
          lastError: message,
        });
        this.store.updateRoomStatus(roomId, 'open');
      }
    } finally {
      this.controllers.delete(roomId);
    }
  }
}
