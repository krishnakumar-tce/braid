import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadRecord, TurnInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, isUnchanged, statFileSafe } from './utils.js';

const CURSOR_ADAPTER_ID = 'claude-duet:v2';

const AIBO_GROUP_DIR = path.join(
  os.homedir(),
  'Library',
  'Group Containers',
  'Q6L2SF6YDW.com.anthropic.aibo.macOS.v2',
  'Library',
);

function defaultClaudeDuetWatchDir(): string {
  return path.join(AIBO_GROUP_DIR, 'Application Support', 'com.anthropic.aibo.macOS', 'accounts');
}

function defaultClaudeDuetPlistPath(): string {
  return path.join(AIBO_GROUP_DIR, 'Preferences', 'Q6L2SF6YDW.com.anthropic.aibo.macOS.v2.plist');
}

interface DuetChannelMeta {
  id: string;
  name: string;
  purpose: string;
  projectSource: string;
  color: string;
  icon: string;
  createdAt?: string;
}

function decodePlistDataJson<T>(val: unknown): T | null {
  if (typeof val === 'string') {
    // plutil -convert json emits <data> blobs as base64 strings
    try {
      const decoded = Buffer.from(val, 'base64').toString('utf8');
      return JSON.parse(decoded) as T;
    } catch {
      try {
        return JSON.parse(val) as T;
      } catch {
        return null;
      }
    }
  }
  if (val && typeof val === 'object') {
    return val as T;
  }
  return null;
}

function loadClaudeDuetChannelMeta(plistPath: string): Map<string, DuetChannelMeta> {
  const map = new Map<string, DuetChannelMeta>();
  if (!fs.existsSync(plistPath)) return map;

  let parsed: Record<string, unknown> | null = null;
  try {
    if (plistPath.endsWith('.json')) {
      parsed = JSON.parse(fs.readFileSync(plistPath, 'utf8')) as Record<string, unknown>;
    } else if (process.platform === 'darwin') {
      // plutil -convert json fails when binary plists contain <date> or <data> objects,
      // whereas xml1 is 100% lossless and exposes <key>...</key><data>base64</data> pairs.
      const xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', plistPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const extracted: Record<string, string> = {};
      const pairRe = /<key>([^<]+)<\/key>\s*<data>([\s\S]*?)<\/data>/g;
      let match: RegExpExecArray | null;
      while ((match = pairRe.exec(xml)) !== null) {
        extracted[match[1]] = match[2].replace(/\s+/g, '');
      }
      parsed = extracted;
    }
  } catch {
    return map;
  }

  if (!parsed) return map;

  // 1. Channels list (Aibo-Channels-Kept)
  for (const [key, val] of Object.entries(parsed)) {
    if (!key.endsWith('/Aibo-Channels-Kept') && key !== 'Aibo-Channels-Kept') continue;
    const channels = decodePlistDataJson<Array<Record<string, unknown>>>(val);
    if (!Array.isArray(channels)) continue;
    for (const ch of channels) {
      const id = typeof ch.id === 'string' ? ch.id.trim() : '';
      if (!id) continue;
      map.set(id, {
        id,
        name: typeof ch.name === 'string' ? ch.name.trim() : '',
        purpose: '',
        projectSource: '',
        color: typeof ch.color === 'string' ? ch.color : '',
        icon: typeof ch.icon === 'string' ? ch.icon : '',
        createdAt: typeof ch.made_at === 'string' ? ch.made_at : undefined,
      });
    }
  }

  // 2. Configured Agents / Bots (Aibo-Agents) — enrich with writtenName / purpose / projectSource
  for (const [key, val] of Object.entries(parsed)) {
    if (!key.endsWith('/Aibo-Agents') && key !== 'Aibo-Agents') continue;
    const agents = decodePlistDataJson<Array<Record<string, unknown>>>(val);
    if (!Array.isArray(agents)) continue;
    for (const ag of agents) {
      const channelId = typeof ag.channelId === 'string' ? ag.channelId.trim() : '';
      if (!channelId) continue;
      const existing = map.get(channelId);
      const botName =
        (typeof ag.writtenName === 'string' && ag.writtenName.trim()) ||
        (typeof ag.name === 'string' && ag.name.trim()) ||
        existing?.name ||
        '';
      map.set(channelId, {
        id: channelId,
        name: botName,
        purpose: typeof ag.purpose === 'string' ? ag.purpose.trim() : existing?.purpose ?? '',
        projectSource:
          typeof ag.projectSource === 'string' ? ag.projectSource.trim() : existing?.projectSource ?? '',
        color: existing?.color ?? '',
        icon: existing?.icon ?? '',
        createdAt: existing?.createdAt,
      });
    }
  }

  return map;
}

function extractMessageContent(msg: Record<string, unknown>): string {
  const parts: string[] = [];
  const blocks = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (typeof b.text === 'string' && b.text.trim()) {
      parts.push(b.text.trim());
    } else if (typeof b.content === 'string' && b.content.trim()) {
      parts.push(b.content.trim());
    }
  }

  const attachments = Array.isArray(msg.attachments)
    ? (msg.attachments as Array<Record<string, unknown>>)
    : [];
  for (const att of attachments) {
    const fileName =
      typeof att.file_name === 'string'
        ? att.file_name
        : typeof att.name === 'string'
          ? att.name
          : null;
    if (fileName) parts.push(`[Attachment: ${fileName}]`);
  }

  const files = Array.isArray(msg.files) ? (msg.files as Array<Record<string, unknown>>) : [];
  for (const f of files) {
    const fileName =
      typeof f.file_name === 'string' ? f.file_name : typeof f.name === 'string' ? f.name : null;
    if (fileName) parts.push(`[File: ${fileName}]`);
  }

  return parts.join('\n\n').trim();
}

export class ClaudeDuetAdapter implements HarnessAdapter {
  readonly id = 'claude-duet';
  readonly displayName = 'Claude Duet';
  readonly watchPaths: string[];
  private readonly plistPath: string;

  constructor(customWatchPaths?: string[], customPlistPath?: string) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [defaultClaudeDuetWatchDir()];
    this.plistPath = customPlistPath ?? defaultClaudeDuetPlistPath();
  }

  matchesFile(filePath: string): boolean {
    const normalized = filePath.replace(/\\/g, '/');
    if (!normalized.includes('/aibo-threads/')) return false;
    const base = path.basename(filePath);
    return base.endsWith('.json') && (base.startsWith('chan_') || base.startsWith('cmsg_'));
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat) return null;
    if (cursor?.adapterId === CURSOR_ADAPTER_ID && isUnchanged(stat, cursor)) return null;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    } catch {
      return null;
    }

    const baseName = path.basename(filePath, '.json');
    const convId =
      typeof parsed.conversation_id === 'string' && parsed.conversation_id.trim()
        ? parsed.conversation_id.trim()
        : baseName;

    const rawMessages = Array.isArray(parsed.messages)
      ? (parsed.messages as Array<Record<string, unknown>>)
      : [];
    if (rawMessages.length === 0) return null;

    const sorted = [...rawMessages].sort((a, b) => {
      const idxA = typeof a.index === 'number' ? a.index : Number.MAX_SAFE_INTEGER;
      const idxB = typeof b.index === 'number' ? b.index : Number.MAX_SAFE_INTEGER;
      if (idxA !== idxB) return idxA - idxB;
      const tsA = typeof a.created_at === 'string' ? a.created_at : '';
      const tsB = typeof b.created_at === 'string' ? b.created_at : '';
      return tsA.localeCompare(tsB);
    });

    const turns: TurnInput[] = [];
    let firstUserText: string | undefined;
    let firstTs: string | undefined;
    let lastTs: string | undefined;

    for (const msg of sorted) {
      const sender = typeof msg.sender === 'string' ? msg.sender.toLowerCase() : 'assistant';
      const role = sender === 'human' || sender === 'user' ? 'user' : 'assistant';
      const text = extractMessageContent(msg);
      if (!text) continue;

      const ts =
        (typeof msg.updated_at === 'string' && msg.updated_at) ||
        (typeof msg.created_at === 'string' && msg.created_at) ||
        undefined;
      if (ts) {
        if (!firstTs) firstTs = ts;
        lastTs = ts;
      }

      if (role === 'user' && !firstUserText) firstUserText = text;
      turns.push({
        turnIndex: turns.length,
        role,
        content: text,
        timestamp: ts,
      });
    }

    if (turns.length === 0) return null;

    const channelMap = loadClaudeDuetChannelMeta(this.plistPath);
    const isSubthread = convId.startsWith('cmsg_');
    let parentChannelId: string | undefined;
    if (isSubthread && convId.length > 29) {
      const candidateParent = `chan_${convId.slice(5, 29)}`;
      if (channelMap.has(candidateParent) || fs.existsSync(path.join(path.dirname(filePath), `${candidateParent}.json`))) {
        parentChannelId = candidateParent;
      }
    }

    const meta = channelMap.get(parentChannelId ?? convId);
    const rowMarks =
      parsed.row_marks && typeof parsed.row_marks === 'object'
        ? (parsed.row_marks as Record<string, unknown>)
        : {};
    const runCount = Array.isArray(rowMarks.runs) ? rowMarks.runs.length : 0;

    let resolvedTitle: string;
    let isNativeTitle = false;
    if (!isSubthread && meta?.name) {
      resolvedTitle = meta.name;
      isNativeTitle = true;
    } else if (isSubthread && meta?.name) {
      const snippet = deriveTitle(firstUserText ?? turns[0]?.content, 'Thread');
      resolvedTitle = `${meta.name} — ${snippet}`;
    } else {
      resolvedTitle = deriveTitle(firstUserText ?? turns[0]?.content, `Claude Duet ${convId.slice(0, 12)}`);
    }

    const now = new Date().toISOString();
    const fallbackIso = new Date(stat.mtimeMs).toISOString();

    const metadata: Record<string, unknown> = {
      channel_id: parentChannelId ?? convId,
      is_subthread: isSubthread,
      ...(isNativeTitle ? { native_title: resolvedTitle, title_source: 'native' } : {}),
      ...(parentChannelId ? { parent_external_id: parentChannelId } : {}),
      ...(meta?.purpose ? { bot_purpose: meta.purpose } : {}),
      ...(runCount > 0 ? { routine_run_count: runCount } : {}),
    };

    const tags = ['bot', isSubthread ? 'subthread' : 'channel'];
    if (runCount > 0) tags.push('routine');

    const projectPath =
      meta?.projectSource && (meta.projectSource.startsWith('/') || meta.projectSource.startsWith('~'))
        ? meta.projectSource
        : null;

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
          projectPath,
          deepLink: 'aibo://',
          tags,
          metadata,
          createdAt: meta?.createdAt ?? firstTs ?? fallbackIso,
          updatedAt: lastTs ?? fallbackIso,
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
    return {
      kind: 'url',
      url: thread.deepLink || 'aibo://',
      label: 'Open in Claude Duet',
    };
  }
}
