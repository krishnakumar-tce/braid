import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadKind, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import {
  deriveTitle,
  extractTextContent,
  isUnchanged,
  parseJsonlObjects,
  statFileSafe,
} from './utils.js';

const CURSOR_ADAPTER_ID = 'claude-code:v3';

function readSiblingCustomTitle(filePath: string): string | null {
  const dir = path.join(path.dirname(filePath), path.basename(filePath, '.jsonl'));
  const titleFile = path.join(dir, 'custom-title.json');
  if (!fs.existsSync(titleFile)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(titleFile, 'utf8')) as {
      customTitle?: string;
      onServer?: { title?: string };
    };
    const title = data.customTitle?.trim() || data.onServer?.title?.trim();
    return title || null;
  } catch {
    return null;
  }
}

export interface CleanedClaudeUserMessage {
  content: string | null;
  isScheduledTask: boolean;
  scheduledTaskName?: string;
}

export function cleanClaudeUserMessage(raw: string): CleanedClaudeUserMessage {
  let text = raw;
  let isScheduledTask = false;
  let scheduledTaskName: string | undefined;

  // Strip injected system-reminder and local-command-caveat metadata blocks
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '');
  text = text.replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/gi, '');

  // Detect <scheduled-task name="..."> wrapper and unwrap cleanly
  const schedMatch = text.match(/<scheduled-task\b([^>]*)>/i);
  if (schedMatch) {
    isScheduledTask = true;
    const attrs = schedMatch[1] ?? '';
    const nameMatch = attrs.match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    if (nameMatch) {
      scheduledTaskName = (nameMatch[1] ?? nameMatch[2] ?? '').trim() || undefined;
    }
    text = text.replace(/<scheduled-task\b[^>]*>/gi, '').replace(/<\/scheduled-task>/gi, '');
  }

  // Unwrap <pasted_content ...>...</pasted_content> tags while preserving inner text
  text = text.replace(/<pasted_content\b[^>]*>/gi, '').replace(/<\/pasted_content>/gi, '');

  text = text.trim();
  return {
    content: text || null,
    isScheduledTask,
    scheduledTaskName,
  };
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly id = 'claude-code';
  readonly displayName = 'Claude Code (Desktop Code tab & CLI)';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [path.join(os.homedir(), '.claude', 'projects')];
  }

  matchesFile(filePath: string): boolean {
    if (!filePath.endsWith('.jsonl')) return false;
    const base = path.basename(filePath);
    if (filePath.replace(/\\/g, '/').includes('/subagents/')) return false;
    return base.length > 6;
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat) return null;
    if (cursor?.adapterId === CURSOR_ADAPTER_ID && isUnchanged(stat, cursor)) return null;

    const rawText = fs.readFileSync(filePath, 'utf8');
    const records = parseJsonlObjects(rawText);

    const turns: TurnInput[] = [];
    const fileSessionId = path.basename(filePath, '.jsonl');
    let latestSessionId: string | undefined;
    let projectPath: string | undefined;
    let firstUserText: string | undefined;
    let firstTimestamp: string | undefined;
    let lastTimestamp: string | undefined;
    let lastModel: string | undefined;
    let customTitle: string | undefined;
    let agentNameTitle: string | undefined;
    let summaryTitle: string | undefined;
    let threadKind: ThreadKind = 'chat';
    let scheduledTaskTitle: string | undefined;

    for (const rec of records) {
      if (typeof rec.sessionId === 'string' && rec.sessionId.trim()) {
        latestSessionId = rec.sessionId.trim();
      }
      if (typeof rec.cwd === 'string' && !projectPath) {
        projectPath = rec.cwd;
      }
      if (rec.type === 'custom-title' && typeof rec.customTitle === 'string' && rec.customTitle.trim()) {
        customTitle = rec.customTitle.trim();
      }
      if (rec.type === 'agent-name' && typeof rec.agentName === 'string' && rec.agentName.trim()) {
        agentNameTitle = rec.agentName.trim();
      }
      if (rec.type === 'summary' && typeof rec.summary === 'string' && rec.summary.trim()) {
        summaryTitle = rec.summary.trim();
      }

      const timestamp = typeof rec.timestamp === 'string' ? rec.timestamp : undefined;
      if (timestamp) {
        if (!firstTimestamp) firstTimestamp = timestamp;
        lastTimestamp = timestamp;
      }

      const type = rec.type;
      if (type !== 'user' && type !== 'assistant') continue;
      if (rec.isMeta === true) continue;

      const msg = (rec.message && typeof rec.message === 'object'
        ? rec.message
        : rec) as Record<string, unknown>;

      const rawContent = extractTextContent(msg.content);
      if (!rawContent) continue;

      let content = rawContent;
      if (type === 'user') {
        const cleaned = cleanClaudeUserMessage(rawContent);
        if (cleaned.isScheduledTask) {
          threadKind = 'task';
          if (!scheduledTaskTitle && cleaned.scheduledTaskName) {
            scheduledTaskTitle = `Scheduled task: ${cleaned.scheduledTaskName}`;
          }
        }
        if (!cleaned.content) continue;
        content = cleaned.content;
      }

      const model = typeof msg.model === 'string' ? msg.model : undefined;
      if (model) lastModel = model;

      if (type === 'user' && !firstUserText) {
        firstUserText = content;
      }

      turns.push({
        turnIndex: turns.length,
        role: type === 'user' ? 'user' : 'assistant',
        content,
        model,
        timestamp,
      });
    }

    if (turns.length === 0) return null;

    // Prefer the canonical JSONL filename UUID so forked sessions never collide on external_id
    const externalId = fileSessionId || latestSessionId || path.basename(filePath, '.jsonl');
    const siblingCustomTitle = readSiblingCustomTitle(filePath);
    const nativeTitle =
      siblingCustomTitle || customTitle || agentNameTitle || summaryTitle || '';
    const resolvedTitle =
      nativeTitle ||
      scheduledTaskTitle ||
      deriveTitle(firstUserText, `Claude Code ${externalId.slice(0, 8)}`);
    const metadata: Record<string, unknown> = nativeTitle
      ? { native_title: nativeTitle, title_source: 'native' }
      : {};
    const now = new Date().toISOString();

    return {
      kind: 'threads',
      threads: [
        {
          harness: this.id,
          threadKind,
          externalId,
          sourceKind: 'watcher',
          sourcePath: filePath,
          title: resolvedTitle,
          projectPath: projectPath ?? null,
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
    if (!thread.externalId) return null;
    return {
      kind: 'terminal-command',
      cwd: thread.projectPath || os.homedir(),
      command: 'claude',
      args: ['--resume', thread.externalId],
      label: 'Resume in Claude Code',
    };
  }
}
