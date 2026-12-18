import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { IngestionCursor, ThreadRecord, TurnInput, UpsertThreadInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, isUnchanged, statFileSafe } from './utils.js';

function defaultCursorWatchPaths(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage'),
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage'),
    ];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      path.join(appData, 'Cursor', 'User', 'globalStorage'),
      path.join(appData, 'Cursor', 'User', 'workspaceStorage'),
    ];
  }
  return [
    path.join(home, '.config', 'Cursor', 'User', 'globalStorage'),
    path.join(home, '.config', 'Cursor', 'User', 'workspaceStorage'),
  ];
}

function readSiblingWorkspacePath(stateDbPath: string): string | null {
  const wsJson = path.join(path.dirname(stateDbPath), 'workspace.json');
  if (!fs.existsSync(wsJson)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(wsJson, 'utf8')) as { folder?: string };
    if (typeof data.folder === 'string' && data.folder.startsWith('file://')) {
      return decodeURIComponent(data.folder.replace(/^file:\/\//, ''));
    }
  } catch {
    return null;
  }
  return null;
}

function toIsoMaybe(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function extractBubbleText(bubble: Record<string, unknown>): string {
  if (typeof bubble.text === 'string' && bubble.text.trim()) {
    return bubble.text.trim();
  }
  if (typeof bubble.rawText === 'string' && bubble.rawText.trim()) {
    return bubble.rawText.trim();
  }
  if (typeof bubble.markdown === 'string' && bubble.markdown.trim()) {
    return bubble.markdown.trim();
  }
  return '';
}

function parseBubbleRole(bubble: Record<string, unknown>): 'user' | 'assistant' | null {
  if (bubble.type === 1 || bubble.type === 'user' || bubble.role === 'user') return 'user';
  if (bubble.type === 2 || bubble.type === 'ai' || bubble.type === 'assistant' || bubble.role === 'assistant') {
    return 'assistant';
  }
  return null;
}

export class CursorAdapter implements HarnessAdapter {
  readonly id = 'cursor';
  readonly displayName = 'Cursor';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : defaultCursorWatchPaths();
  }

  matchesFile(filePath: string): boolean {
    return path.basename(filePath) === 'state.vscdb';
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat || isUnchanged(stat, cursor)) return null;

    const projectPath = readSiblingWorkspacePath(filePath);
    const fallbackTime = new Date(stat.mtimeMs).toISOString();
    const threadsByExtId = new Map<string, UpsertThreadInput>();

    let db: Database.Database | null = null;
    try {
      db = new Database(filePath, { readonly: true, fileMustExist: true });

      const tableRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const tables = new Set(tableRows.map((r) => r.name));

      // 1. Modern Cursor storage: cursorDiskKV (composerData:<id> + bubbleId:<id>:<bubbleId>)
      if (tables.has('cursorDiskKV')) {
        const composerRows = db
          .prepare("SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'")
          .all() as Array<{ key: string; value: string | Buffer }>;

        const getBubbleStmt = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?');

        for (const row of composerRows) {
          const rawStr = Buffer.isBuffer(row.value) ? row.value.toString('utf8') : String(row.value);
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(rawStr) as Record<string, unknown>;
          } catch {
            continue;
          }

          const composerId =
            typeof data.composerId === 'string'
              ? data.composerId
              : row.key.slice('composerData:'.length);

          const turns: TurnInput[] = [];
          let firstUserText: string | undefined;

          // Inline conversation array or separate bubbleId rows
          const inlineList = Array.isArray(data.conversation)
            ? (data.conversation as Array<Record<string, unknown>>)
            : [];

          const headerList = Array.isArray(data.fullConversationHeadersOnly)
            ? (data.fullConversationHeadersOnly as Array<Record<string, unknown>>)
            : [];

          const rawBubbles: Array<Record<string, unknown>> = [];
          if (inlineList.length > 0) {
            rawBubbles.push(...inlineList);
          } else if (headerList.length > 0) {
            for (const h of headerList) {
              const bId = typeof h.bubbleId === 'string' ? h.bubbleId : null;
              if (!bId) continue;
              const bRow = getBubbleStmt.get(`bubbleId:${composerId}:${bId}`) as
                | { value: string | Buffer }
                | undefined;
              if (!bRow) continue;
              try {
                const bStr = Buffer.isBuffer(bRow.value) ? bRow.value.toString('utf8') : String(bRow.value);
                rawBubbles.push(JSON.parse(bStr) as Record<string, unknown>);
              } catch {
                // Skip corrupt bubble
              }
            }
          }

          for (const bubble of rawBubbles) {
            const role = parseBubbleRole(bubble);
            if (!role) continue;
            const text = extractBubbleText(bubble);
            if (!text) continue;
            if (role === 'user' && !firstUserText) firstUserText = text;
            turns.push({
              turnIndex: turns.length,
              role,
              content: text,
              timestamp: bubble.createdAt ? toIsoMaybe(bubble.createdAt, fallbackTime) : undefined,
            });
          }

          if (turns.length === 0) continue;

          const explicitName = typeof data.name === 'string' ? data.name.trim() : '';
          threadsByExtId.set(composerId, {
            harness: this.id,
            threadKind: 'chat',
            externalId: composerId,
            sourceKind: 'watcher',
            sourcePath: filePath,
            title: explicitName || deriveTitle(firstUserText, `Cursor ${composerId.slice(0, 8)}`),
            projectPath,
            deepLink: projectPath ? `cursor://file/${encodeURI(projectPath)}` : null,
            metadata: explicitName ? { native_title: explicitName, title_source: 'native' } : {},
            createdAt: toIsoMaybe(data.createdAt, fallbackTime),
            updatedAt: toIsoMaybe(data.lastUpdatedAt ?? data.createdAt, fallbackTime),
            turns,
            replaceAllTurns: true,
          });
        }
      }

      // 2. Legacy / workspace ItemTable storage
      if (tables.has('ItemTable')) {
        const legacyRow = db
          .prepare("SELECT value FROM ItemTable WHERE key = 'workbench.panel.aichat.view.aichat.chatdata'")
          .get() as { value: string | Buffer } | undefined;

        if (legacyRow) {
          try {
            const rawStr = Buffer.isBuffer(legacyRow.value)
              ? legacyRow.value.toString('utf8')
              : String(legacyRow.value);
            const parsed = JSON.parse(rawStr) as { tabs?: Array<Record<string, unknown>> };
            for (const tab of parsed.tabs ?? []) {
              const tabId = typeof tab.tabId === 'string' ? tab.tabId : null;
              if (!tabId || threadsByExtId.has(tabId)) continue;
              const bubbles = Array.isArray(tab.bubbles)
                ? (tab.bubbles as Array<Record<string, unknown>>)
                : [];
              const turns: TurnInput[] = [];
              let firstUserText: string | undefined;
              for (const b of bubbles) {
                const role = parseBubbleRole(b);
                if (!role) continue;
                const text = extractBubbleText(b);
                if (!text) continue;
                if (role === 'user' && !firstUserText) firstUserText = text;
                turns.push({ turnIndex: turns.length, role, content: text });
              }
              if (turns.length === 0) continue;
              const chatTitle = typeof tab.chatTitle === 'string' ? tab.chatTitle.trim() : '';
              threadsByExtId.set(tabId, {
                harness: this.id,
                threadKind: 'chat',
                externalId: tabId,
                sourceKind: 'watcher',
                sourcePath: filePath,
                title: chatTitle || deriveTitle(firstUserText, `Cursor ${tabId.slice(0, 8)}`),
                projectPath,
                deepLink: projectPath ? `cursor://file/${encodeURI(projectPath)}` : null,
                metadata: chatTitle ? { native_title: chatTitle, title_source: 'native' } : {},
                createdAt: toIsoMaybe(tab.lastSendTime, fallbackTime),
                updatedAt: toIsoMaybe(tab.lastSendTime, fallbackTime),
                turns,
                replaceAllTurns: true,
              });
            }
          } catch {
            // Ignore malformed legacy payload
          }
        }
      }
    } catch {
      return null;
    } finally {
      db?.close();
    }

    const threads = Array.from(threadsByExtId.values());
    if (threads.length === 0) return null;

    return {
      kind: 'threads',
      threads,
      nextCursor: {
        sourcePath: filePath,
        adapterId: this.id,
        fileSize: stat.size,
        byteOffset: stat.size,
        mtimeMs: stat.mtimeMs,
        contentHash: null,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  getOpenAction(thread: ThreadRecord): OpenAction | null {
    if (thread.deepLink && thread.deepLink.startsWith('cursor://')) {
      return {
        kind: 'url',
        url: thread.deepLink,
        label: 'Open workspace in Cursor',
      };
    }
    if (thread.projectPath) {
      return {
        kind: 'url',
        url: `cursor://file/${encodeURI(thread.projectPath)}`,
        label: 'Open workspace in Cursor',
      };
    }
    return null;
  }
}
