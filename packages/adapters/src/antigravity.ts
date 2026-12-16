import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, isUnchanged, parseJsonlObjects, statFileSafe } from './utils.js';

function cleanAntigravityUserPrompt(raw: string): string {
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (match) {
    return match[1].trim();
  }
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

function extractConversationId(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const match = normalized.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/);
  return match ? match[1] : null;
}

export class AntigravityAdapter implements HarnessAdapter {
  readonly id = 'antigravity';
  readonly displayName = 'Antigravity';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [path.join(os.homedir(), '.gemini', 'antigravity', 'brain')];
  }

  matchesFile(filePath: string): boolean {
    const base = path.basename(filePath);
    if (base !== 'transcript.jsonl' && base !== 'transcript_full.jsonl') return false;
    return extractConversationId(filePath) !== null;
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    // Prefer transcript_full.jsonl when both files exist in the same conversation log folder
    if (path.basename(filePath) === 'transcript.jsonl') {
      const fullSibling = path.join(path.dirname(filePath), 'transcript_full.jsonl');
      if (fs.existsSync(fullSibling)) return null;
    }

    const stat = statFileSafe(filePath);
    if (!stat || isUnchanged(stat, cursor)) return null;

    const convId = extractConversationId(filePath);
    if (!convId) return null;

    const rawText = fs.readFileSync(filePath, 'utf8');
    const records = parseJsonlObjects(rawText);

    const turns: TurnInput[] = [];
    let firstUserText: string | undefined;
    let firstTimestamp: string | undefined;
    let lastTimestamp: string | undefined;
    let lastModel: string | undefined;

    for (const rec of records) {
      const type = rec.type;
      const createdAt = typeof rec.created_at === 'string' ? rec.created_at : undefined;
      if (createdAt) {
        if (!firstTimestamp) firstTimestamp = createdAt;
        lastTimestamp = createdAt;
      }

      if (type === 'USER_INPUT' && typeof rec.content === 'string') {
        const cleaned = cleanAntigravityUserPrompt(rec.content);
        if (!cleaned) continue;
        if (!firstUserText) firstUserText = cleaned;
        turns.push({
          turnIndex: turns.length,
          role: 'user',
          content: cleaned,
          timestamp: createdAt,
        });
      } else if (type === 'PLANNER_RESPONSE' && typeof rec.content === 'string') {
        const content = rec.content.trim();
        if (!content) continue;
        const model = typeof rec.model === 'string' ? rec.model : undefined;
        if (model) lastModel = model;
        turns.push({
          turnIndex: turns.length,
          role: 'assistant',
          content,
          model,
          timestamp: createdAt,
        });
      }
    }

    if (turns.length === 0) return null;

    const now = new Date().toISOString();
    return {
      kind: 'threads',
      threads: [
        {
          harness: this.id,
          threadKind: 'chat',
          externalId: convId,
          sourceKind: 'watcher',
          sourcePath: filePath,
          title: deriveTitle(firstUserText, `Antigravity ${convId.slice(0, 8)}`),
          model: lastModel ?? null,
          createdAt: firstTimestamp ?? now,
          updatedAt: lastTimestamp ?? new Date(stat.mtimeMs).toISOString(),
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
        contentHash: null,
        updatedAt: now,
      },
    };
  }

  getOpenAction(thread: ThreadRecord): OpenAction | null {
    if (thread.projectPath) {
      return {
        kind: 'reveal-file',
        filePath: thread.projectPath,
        label: 'Reveal project folder',
      };
    }
    if (thread.sourcePath) {
      return {
        kind: 'reveal-file',
        filePath: thread.sourcePath,
        label: 'Reveal transcript file',
      };
    }
    return null;
  }
}
