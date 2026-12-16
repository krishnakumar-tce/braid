import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import {
  deriveTitle,
  extractTextContent,
  isUnchanged,
  sha256String,
  statFileSafe,
} from './utils.js';

export class GeminiCliAdapter implements HarnessAdapter {
  readonly id = 'gemini-cli';
  readonly displayName = 'Gemini CLI';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [path.join(os.homedir(), '.gemini', 'tmp')];
  }

  matchesFile(filePath: string): boolean {
    const normalized = filePath.replace(/\\/g, '/');
    return normalized.includes('/chats/') && normalized.endsWith('.json');
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat || isUnchanged(stat, cursor)) return null;

    const rawText = fs.readFileSync(filePath, 'utf8');
    const hash = sha256String(rawText);
    if (cursor?.contentHash === hash) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return null;
    }

    const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    if (!obj) return null;

    const rawMessages = Array.isArray(obj.messages)
      ? obj.messages
      : Array.isArray(parsed)
        ? parsed
        : [];

    const turns: TurnInput[] = [];
    let firstUserText: string | undefined;
    let firstTimestamp: string | undefined;
    let lastTimestamp: string | undefined;
    let lastModel: string | undefined;

    for (const item of rawMessages) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const rawRole = typeof m.type === 'string' ? m.type : typeof m.role === 'string' ? m.role : '';
      const role =
        rawRole === 'user'
          ? 'user'
          : rawRole === 'gemini' || rawRole === 'model' || rawRole === 'assistant'
            ? 'assistant'
            : null;
      if (!role) continue;

      const content = m.parts
        ? extractTextContent(m.parts)
        : extractTextContent(m.content ?? m.text);
      if (!content) continue;

      const timestamp = typeof m.timestamp === 'string' ? m.timestamp : undefined;
      if (timestamp) {
        if (!firstTimestamp) firstTimestamp = timestamp;
        lastTimestamp = timestamp;
      }
      if (typeof m.model === 'string') lastModel = m.model;
      if (role === 'user' && !firstUserText) firstUserText = content;

      turns.push({
        turnIndex: turns.length,
        role,
        content,
        model: typeof m.model === 'string' ? m.model : undefined,
        timestamp,
      });
    }

    if (turns.length === 0) return null;

    const externalId =
      typeof obj.sessionId === 'string' ? obj.sessionId : path.basename(filePath, '.json');
    const createdAt =
      typeof obj.startTime === 'string'
        ? obj.startTime
        : firstTimestamp ?? new Date(stat.mtimeMs).toISOString();
    const updatedAt =
      typeof obj.lastUpdated === 'string'
        ? obj.lastUpdated
        : lastTimestamp ?? new Date(stat.mtimeMs).toISOString();

    return {
      kind: 'threads',
      threads: [
        {
          harness: this.id,
          threadKind: 'chat',
          externalId,
          sourceKind: 'watcher',
          sourcePath: filePath,
          title: deriveTitle(firstUserText, `Gemini CLI ${externalId.slice(0, 8)}`),
          model: lastModel ?? null,
          createdAt,
          updatedAt,
          turns,
          replaceAllTurns: true,
        },
      ],
      nextCursor: {
        sourcePath: filePath,
        adapterId: this.id,
        fileSize: stat.size,
        byteOffset: stat.size,
        mtimeMs: stat.mtimeMs,
        contentHash: hash,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  getOpenAction(thread: ThreadRecord): OpenAction | null {
    if (thread.sourcePath) {
      return {
        kind: 'reveal-file',
        filePath: thread.sourcePath,
        label: 'Reveal Gemini CLI session file',
      };
    }
    return null;
  }
}
