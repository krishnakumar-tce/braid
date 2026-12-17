import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import {
  deriveTitle,
  extractTextContent,
  isUnchanged,
  parseJsonlObjects,
  statFileSafe,
} from './utils.js';

const CURSOR_ADAPTER_ID = 'codex:v4';

function loadCodexSessionTitles(sessionsFilePath: string): Map<string, string> {
  const map = new Map<string, string>();
  const candidates = [
    path.resolve(path.dirname(sessionsFilePath), 'session_index.jsonl'),
    path.resolve(path.dirname(sessionsFilePath), '..', '..', '..', '..', 'session_index.jsonl'),
    path.join(os.homedir(), '.codex', 'session_index.jsonl'),
  ];
  for (const idxPath of candidates) {
    if (!fs.existsSync(idxPath)) continue;
    try {
      const lines = fs.readFileSync(idxPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line) as { id?: string; thread_name?: string };
          if (typeof obj.id === 'string' && typeof obj.thread_name === 'string' && obj.thread_name.trim()) {
            if (!map.has(obj.id.trim())) {
              map.set(obj.id.trim(), obj.thread_name.trim());
            }
          }
        } catch {
          // skip malformed index entry
        }
      }
    } catch {
      // ignore unreadable index
    }
  }
  return map;
}

const CODEX_WRAPPER_PATTERNS = [
  /<environment_context\b[^>]*>[\s\S]*?<\/environment_context>/gi,
  /<permissions(?:\s+instructions|_instructions)?\b[^>]*>[\s\S]*?<\/permissions(?:\s+instructions|_instructions)?>/gi,
  /<INSTRUCTIONS\b[^>]*>[\s\S]*?<\/INSTRUCTIONS>/gi,
  /<user_instructions\b[^>]*>[\s\S]*?<\/user_instructions>/gi,
  /<system_instructions\b[^>]*>[\s\S]*?<\/system_instructions>/gi,
  /<skills_instructions\b[^>]*>[\s\S]*?<\/skills_instructions>/gi,
  /<collaboration_mode\b[^>]*>[\s\S]*?<\/collaboration_mode>/gi,
  /<recommended_plugins\b[^>]*>[\s\S]*?<\/recommended_plugins>/gi,
  /<external_codex_apps_[a-z0-9_]+\b[^>]*>[\s\S]*?<\/external_codex_apps_[a-z0-9_]+>/gi,
  /<((?:external_codex|recommended|codex|skill)_[a-z0-9_-]+)\b[^>]*>[\s\S]*?<\/\1>/gi,
  /<turn_aborted\b[^>]*>[\s\S]*?<\/turn_aborted>/gi,
];

export function cleanCodexUserMessage(raw: string): string | null {
  let cleaned = raw;
  for (const pattern of CODEX_WRAPPER_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;
  if (/^#\s*AGENTS\.md\s+instructions\b/i.test(cleaned)) return null;
  return cleaned;
}

export class CodexAdapter implements HarnessAdapter {
  readonly id = 'codex';
  readonly displayName = 'Codex CLI / ChatGPT Codex';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [path.join(os.homedir(), '.codex', 'sessions')];
  }

  matchesFile(filePath: string): boolean {
    return filePath.endsWith('.jsonl');
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat) return null;
    if (cursor?.adapterId === CURSOR_ADAPTER_ID && isUnchanged(stat, cursor)) return null;

    const rawText = fs.readFileSync(filePath, 'utf8');
    const records = parseJsonlObjects(rawText);

    const turns: TurnInput[] = [];
    let sessionId: string | undefined;
    let projectPath: string | undefined;
    let firstUserText: string | undefined;
    let firstTimestamp: string | undefined;
    let lastTimestamp: string | undefined;
    let lastModel: string | undefined;

    for (const rec of records) {
      const timestamp = typeof rec.timestamp === 'string' ? rec.timestamp : undefined;
      if (timestamp) {
        if (!firstTimestamp) firstTimestamp = timestamp;
        lastTimestamp = timestamp;
      }

      const payload = (rec.payload && typeof rec.payload === 'object'
        ? rec.payload
        : rec) as Record<string, unknown>;

      if (rec.type === 'session_meta') {
        if (typeof payload.id === 'string') sessionId = payload.id;
        if (typeof payload.cwd === 'string') projectPath = payload.cwd;
        if (typeof payload.model === 'string') lastModel = payload.model;
        continue;
      }

      // Codex rollout response_item message entries
      if (rec.type === 'response_item' && payload.type === 'message') {
        const role = payload.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const rawContent = extractTextContent(payload.content);
        if (!rawContent) continue;

        const content = role === 'user' ? cleanCodexUserMessage(rawContent) : rawContent;
        if (!content) continue;

        if (role === 'user' && !firstUserText) firstUserText = content;
        turns.push({
          turnIndex: turns.length,
          role,
          content,
          model: lastModel,
          timestamp,
        });
        continue;
      }

      // Codex event_msg fallback format
      if (rec.type === 'event_msg') {
        if (payload.type === 'user_message' && typeof payload.message === 'string') {
          const text = cleanCodexUserMessage(payload.message);
          if (text) {
            if (!firstUserText) firstUserText = text;
            turns.push({ turnIndex: turns.length, role: 'user', content: text, timestamp });
          }
        } else if (payload.type === 'agent_message' && typeof payload.message === 'string') {
          const text = payload.message.trim();
          if (text) {
            turns.push({
              turnIndex: turns.length,
              role: 'assistant',
              content: text,
              model: lastModel,
              timestamp,
            });
          }
        }
      }
    }

    if (turns.length === 0) return null;

    const externalId = sessionId ?? path.basename(filePath, '.jsonl');
    const indexTitles = loadCodexSessionTitles(filePath);
    const indexedTitle = indexTitles.get(externalId);
    const now = new Date().toISOString();

    return {
      kind: 'threads',
      threads: [
        {
          harness: this.id,
          threadKind: 'chat',
          externalId,
          sourceKind: 'watcher',
          sourcePath: filePath,
          title: indexedTitle || deriveTitle(firstUserText, `Codex ${externalId.slice(0, 8)}`),
          projectPath: projectPath ?? null,
          model: lastModel ?? null,
          createdAt: firstTimestamp ?? now,
          updatedAt: lastTimestamp ?? new Date(stat.mtimeMs).toISOString(),
          turns,
          replaceAllTurns: true,
        },
      ],
      nextCursor: {
        sourcePath: filePath,
        adapterId: CURSOR_ADAPTER_ID,
        fileSize: stat.size,
        byteOffset: stat.size,
        mtimeMs: stat.mtimeMs,
        contentHash: null,
        updatedAt: now,
      },
    };
  }

  getOpenAction(thread: ThreadRecord): OpenAction | null {
    if (!thread.externalId) return null;
    return {
      kind: 'terminal-command',
      cwd: thread.projectPath || os.homedir(),
      command: 'codex',
      args: ['resume', thread.externalId],
      label: 'Resume in Codex CLI',
    };
  }
}
