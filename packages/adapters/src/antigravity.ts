import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { IngestionCursor, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, isUnchanged, parseJsonlObjects, statFileSafe } from './utils.js';

const CURSOR_ADAPTER_ID = 'antigravity:v2';

interface AntigravitySummaryMeta {
  title: string;
  parentConversationId: string;
  nestingDepth: number;
}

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

function readAntigravitySummaryMeta(
  summaryDbPath: string,
  convId: string,
): AntigravitySummaryMeta | null {
  if (!fs.existsSync(summaryDbPath)) return null;
  let db: Database.Database | null = null;
  try {
    db = new Database(summaryDbPath, { readonly: true, fileMustExist: true });
    const row = db
      .prepare(
        'SELECT title, parent_conversation_id, nesting_depth FROM conversation_summaries WHERE conversation_id = ?',
      )
      .get(convId) as
      | { title?: string; parent_conversation_id?: string; nesting_depth?: number }
      | undefined;
    if (!row) return null;
    return {
      title: typeof row.title === 'string' ? row.title.trim() : '',
      parentConversationId:
        typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : '',
      nestingDepth: typeof row.nesting_depth === 'number' ? row.nesting_depth : 0,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

export class AntigravityAdapter implements HarnessAdapter {
  readonly id = 'antigravity';
  readonly displayName = 'Antigravity';
  readonly watchPaths: string[];
  private readonly summaryDbPath: string;

  constructor(customWatchPaths?: string[], customSummaryDbPath?: string) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [path.join(os.homedir(), '.gemini', 'antigravity', 'brain')];
    this.summaryDbPath =
      customSummaryDbPath ??
      path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db');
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
    if (!stat) return null;
    if (cursor?.adapterId === CURSOR_ADAPTER_ID && isUnchanged(stat, cursor)) return null;

    const convId = extractConversationId(filePath);
    if (!convId) return null;

    // Look up native Antigravity sidebar title & subagent nesting metadata
    const summaryMeta = readAntigravitySummaryMeta(this.summaryDbPath, convId);
    if (summaryMeta && (summaryMeta.parentConversationId !== '' || summaryMeta.nestingDepth > 0)) {
      // Skip internal subagent runs so only top-level user conversations appear in Braid
      return null;
    }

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

    const nativeTitle = summaryMeta?.title || '';
    const resolvedTitle = nativeTitle || deriveTitle(firstUserText, `Antigravity ${convId.slice(0, 8)}`);
    const metadata: Record<string, unknown> = nativeTitle
      ? { native_title: nativeTitle, title_source: 'native' }
      : {};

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
          title: resolvedTitle,
          model: lastModel ?? null,
          metadata,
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
