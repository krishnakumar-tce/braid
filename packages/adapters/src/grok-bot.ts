import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestionCursor, ThreadRecord, TurnInput, UpsertThreadInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, isUnchanged, statFileSafe } from './utils.js';

const CURSOR_ADAPTER_ID = 'grok-bot:v1';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32Filename(fileName: string): string | null {
  if (!fileName.endsWith('.blob')) return null;
  const stem = fileName.slice(0, -5).toUpperCase().replace(/=+$/, '');
  if (!stem) return null;

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < stem.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(stem[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes).toString('utf8');
}

interface GrokBotRosterEntry {
  id: string;
  name: string;
  title: string;
  description: string;
  path: string;
  createdAt?: number;
  updatedAt?: number;
}

function defaultGrokBotPersistenceDir(): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'Grok Bot', 'sand-client-persistence');
}

function toIsoFromMs(ms: unknown, fallback: string): string {
  if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
    return new Date(ms).toISOString();
  }
  if (typeof ms === 'string' && ms.trim()) {
    const parsed = Date.parse(ms);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function extractGrokBotRoster(dir: string): Map<string, GrokBotRosterEntry> {
  const map = new Map<string, GrokBotRosterEntry>();
  if (!fs.existsSync(dir)) return map;

  let files: string[];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return map;
  }

  for (const file of files) {
    const decoded = decodeBase32Filename(file);
    if (!decoded || !decoded.endsWith('.roster.last-roster')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as {
        value?: { rows?: Array<Record<string, unknown>> };
      };
      for (const row of parsed.value?.rows ?? []) {
        const id = typeof row.id === 'string' ? row.id.trim() : '';
        if (!id) continue;
        map.set(id, {
          id,
          name: typeof row.name === 'string' ? row.name.trim() : '',
          title: typeof row.title === 'string' ? row.title.trim() : '',
          description: typeof row.description === 'string' ? row.description.trim() : '',
          path: typeof row.path === 'string' ? row.path.trim() : '',
          createdAt: typeof row.createdAt === 'number' ? row.createdAt : undefined,
          updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : undefined,
        });
      }
    } catch {
      // Ignore corrupt roster blob
    }
  }

  return map;
}

function extractSendMessageText(msg: Record<string, unknown>): string | null {
  const type = typeof msg.type === 'string' ? msg.type : 'text';
  if (type === 'secret-request') {
    return '[Secret request prompt]';
  }
  if (typeof msg.content === 'string' && msg.content.trim()) {
    return msg.content.trim();
  }
  if (type === 'attachment') {
    const name = typeof msg.file_name === 'string' ? msg.file_name : 'attachment';
    const src = typeof msg.source_path === 'string' ? ` (${msg.source_path})` : '';
    return `[Attachment: ${name}${src}]`;
  }
  if (type === 'email-draft') {
    const subject = typeof msg.subject === 'string' ? msg.subject : 'Email draft';
    const body = typeof msg.body === 'string' ? msg.body.slice(0, 600) : '';
    return body ? `[Email Draft: ${subject}]\n${body}` : `[Email Draft: ${subject}]`;
  }
  if (type === 'widget' && msg.widget && typeof msg.widget === 'object') {
    const w = msg.widget as Record<string, unknown>;
    const title = typeof w.title === 'string' ? w.title : typeof w.kind === 'string' ? w.kind : 'widget';
    return `[Widget: ${title}]`;
  }
  return null;
}

function extractVoiceCallText(entry: Record<string, unknown>): string | null {
  const conv = entry.conversation;
  if (conv && typeof conv === 'object') {
    const c = conv as Record<string, unknown>;
    if (typeof c.summary === 'string' && c.summary.trim()) {
      return `[Voice Call Summary]\n${c.summary.trim()}`;
    }
    if (typeof c.transcript === 'string' && c.transcript.trim()) {
      return `[Voice Call Transcript]\n${c.transcript.trim()}`;
    }
  }
  return null;
}

export class GrokBotAdapter implements HarnessAdapter {
  readonly id = 'grok-bot';
  readonly displayName = 'Grok Bot';
  readonly watchPaths: string[];

  constructor(customWatchPaths?: string[]) {
    this.watchPaths =
      customWatchPaths && customWatchPaths.length > 0
        ? customWatchPaths
        : [defaultGrokBotPersistenceDir()];
  }

  matchesFile(filePath: string): boolean {
    const decoded = decodeBase32Filename(path.basename(filePath));
    if (!decoded) return false;
    return decoded.includes('.transcript.replicas.') || decoded.endsWith('.automations.last-listed');
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    const decoded = decodeBase32Filename(path.basename(filePath));
    if (!decoded) return null;

    const stat = statFileSafe(filePath);
    if (!stat) return null;
    if (cursor?.adapterId === CURSOR_ADAPTER_ID && isUnchanged(stat, cursor)) return null;

    const dir = path.dirname(filePath);
    const roster = extractGrokBotRoster(dir);
    const now = new Date().toISOString();
    const fallbackIso = new Date(stat.mtimeMs).toISOString();

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    } catch {
      return null;
    }

    const value = (parsed.value && typeof parsed.value === 'object'
      ? parsed.value
      : {}) as Record<string, unknown>;

    // 1. Live Bot Transcript Replica
    if (decoded.includes('.transcript.replicas.')) {
      const marker = '.transcript.replicas.';
      const markerIdx = decoded.indexOf(marker);
      const botId = markerIdx !== -1 ? decoded.slice(markerIdx + marker.length).trim() : '';
      if (!botId) return null;

      const rawEntries = Array.isArray(value.entries)
        ? (value.entries as Array<Record<string, unknown>>)
        : [];
      if (rawEntries.length === 0) return null;

      const sorted = [...rawEntries].sort((a, b) => {
        const seqA = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
        const seqB = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
        if (seqA !== seqB) return seqA - seqB;
        const tsA = typeof a.timestampMs === 'number' ? a.timestampMs : 0;
        const tsB = typeof b.timestampMs === 'number' ? b.timestampMs : 0;
        return tsA - tsB;
      });

      const turns: TurnInput[] = [];
      let firstUserText: string | undefined;
      let firstTs: string | undefined;
      let lastTs: string | undefined;

      for (const entry of sorted) {
        const kind = typeof entry.kind === 'string' ? entry.kind : '';
        const ts =
          typeof entry.timestampMs === 'number' && entry.timestampMs > 0
            ? new Date(entry.timestampMs).toISOString()
            : undefined;
        if (ts) {
          if (!firstTs) firstTs = ts;
          lastTs = ts;
        }

        if (kind === 'message') {
          const roleRaw = typeof entry.role === 'string' ? entry.role.toLowerCase() : 'user';
          const role = roleRaw === 'assistant' ? 'assistant' : 'user';
          const content =
            typeof entry.content === 'string' && entry.content.trim()
              ? entry.content.trim()
              : typeof entry.richText === 'string' && entry.richText.trim()
                ? entry.richText.trim()
                : '';
          if (!content) continue;
          if (role === 'user' && !firstUserText) firstUserText = content;
          turns.push({ turnIndex: turns.length, role, content, timestamp: ts });
        } else if (kind === 'send-message') {
          const msg =
            entry.message && typeof entry.message === 'object'
              ? (entry.message as Record<string, unknown>)
              : null;
          if (!msg) continue;
          const text = extractSendMessageText(msg);
          if (!text) continue;
          turns.push({ turnIndex: turns.length, role: 'assistant', content: text, timestamp: ts });
        } else if (kind === 'user-attachment') {
          const fileName = typeof entry.file_name === 'string' ? entry.file_name : 'attachment';
          const filePathNote =
            typeof entry.file_path === 'string' && entry.file_path ? ` (\`${entry.file_path}\`)` : '';
          turns.push({
            turnIndex: turns.length,
            role: 'user',
            content: `[Attachment: ${fileName}${filePathNote}]`,
            timestamp: ts,
          });
        } else if (kind === 'voice-call') {
          const voiceText = extractVoiceCallText(entry);
          if (voiceText) {
            turns.push({ turnIndex: turns.length, role: 'assistant', content: voiceText, timestamp: ts });
          }
        }
      }

      if (turns.length === 0) return null;

      const botMeta = roster.get(botId);
      const nativeName = botMeta?.name || botMeta?.title || '';
      const resolvedTitle =
        nativeName || deriveTitle(firstUserText, `Grok Bot ${botId.slice(0, 8)}`);

      const metadata: Record<string, unknown> = {
        bot_id: botId,
        ...(nativeName ? { native_title: nativeName, title_source: 'native' } : {}),
        ...(botMeta?.description ? { bot_description: botMeta.description } : {}),
      };

      const thread: UpsertThreadInput = {
        harness: this.id,
        threadKind: 'chat',
        externalId: botId,
        sourceKind: 'watcher',
        sourcePath: filePath,
        title: resolvedTitle,
        projectPath: botMeta?.path || null,
        deepLink: 'grokbot://',
        tags: ['bot', ...(nativeName ? [nativeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')] : [])],
        metadata,
        createdAt: toIsoFromMs(botMeta?.createdAt, firstTs ?? fallbackIso),
        updatedAt: lastTs ?? toIsoFromMs(value.persistedAt, fallbackIso),
        turns,
        replaceAllTurns: true,
      };

      return {
        kind: 'threads',
        threads: [thread],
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

    // 2. Scheduled Automations & Routines Catalog per Bot
    if (decoded.endsWith('.automations.last-listed')) {
      const agents = Array.isArray(value.agents)
        ? (value.agents as Array<Record<string, unknown>>)
        : [];
      const threads: UpsertThreadInput[] = [];

      for (const agent of agents) {
        const agentId = typeof agent.agentId === 'string' ? agent.agentId.trim() : '';
        const automations = Array.isArray(agent.automations)
          ? (agent.automations as Array<Record<string, unknown>>)
          : [];
        if (!agentId || automations.length === 0) continue;

        const botMeta = roster.get(agentId);
        const botName = botMeta?.name || botMeta?.title || `Grok Bot ${agentId.slice(0, 8)}`;
        const title = `${botName} — Automations & Routines`;

        const sections: string[] = [];
        let latestUpdateIso = fallbackIso;

        for (const auto of automations) {
          const name = typeof auto.name === 'string' && auto.name.trim() ? auto.name.trim() : 'Unnamed routine';
          const enabled = auto.isEnabled === false ? 'Paused' : 'Active';
          const trigger =
            typeof auto.triggerDescription === 'string' && auto.triggerDescription.trim()
              ? auto.triggerDescription.trim()
              : typeof auto.schedule === 'string' && auto.schedule.trim()
                ? auto.schedule.trim()
                : 'Scheduled';
          const prompt = typeof auto.prompt === 'string' ? auto.prompt.trim() : '';
          const lastRun = toIsoFromMs(auto.lastRunAt, '');
          const nextRun = toIsoFromMs(auto.nextRunAt, '');
          const fileRef = typeof auto.filePath === 'string' && auto.filePath ? `\`${auto.filePath}\`` : '';

          if (lastRun && lastRun > latestUpdateIso) latestUpdateIso = lastRun;

          const lines = [`### ${name} (${enabled})`, `- **Trigger:** ${trigger}`];
          if (lastRun) lines.push(`- **Last run:** ${lastRun}`);
          if (nextRun) lines.push(`- **Next run:** ${nextRun}`);
          if (fileRef) lines.push(`- **File:** ${fileRef}`);
          if (prompt) lines.push(`\n${prompt}`);
          sections.push(lines.join('\n'));
        }

        threads.push({
          harness: this.id,
          threadKind: 'task',
          externalId: `automations:${agentId}`,
          sourceKind: 'watcher',
          sourcePath: filePath,
          title,
          projectPath: botMeta?.path || null,
          deepLink: 'grokbot://',
          tags: ['automation', 'routine', 'bot'],
          metadata: {
            native_title: title,
            title_source: 'native',
            bot_id: agentId,
            parent_external_id: agentId,
            automation_count: automations.length,
          },
          createdAt: toIsoFromMs(botMeta?.createdAt, fallbackIso),
          updatedAt: latestUpdateIso,
          turns: [
            {
              turnIndex: 0,
              role: 'assistant',
              content: `# ${title}\n\n${sections.join('\n\n---\n\n')}`,
              timestamp: latestUpdateIso,
            },
          ],
          replaceAllTurns: true,
        });
      }

      if (threads.length === 0) return null;

      return {
        kind: 'threads',
        threads,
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

    return null;
  }

  getOpenAction(thread: ThreadRecord): OpenAction | null {
    return {
      kind: 'url',
      url: thread.deepLink || 'grokbot://',
      label: 'Open in Grok Bot',
    };
  }
}
