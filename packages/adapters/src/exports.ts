import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import type { IngestionCursor, ThreadRecord, TurnInput, UpsertThreadInput } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { deriveTitle, extractTextContent, isUnchanged, sha256String, statFileSafe } from './utils.js';

const execFileAsync = promisify(execFile);

function isConversationExportEntry(entryName: string): boolean {
  const base = path.basename(entryName).toLowerCase();
  if (!base.endsWith('.json')) return false;
  if (/^conversations(?:-\d+)?\.json$/i.test(base)) return true;
  if (base === 'myactivity.json') return true;
  if (base.includes('gemini') && !base.includes('manifest')) return true;
  return false;
}

async function readZipConversationJsons(filePath: string): Promise<string[]> {
  // Prefer targeted `unzip -Z1` / `unzip -p` on POSIX so 400MB-2GB ChatGPT ZIPs
  // full of media assets never need to be loaded whole into Node.js RAM.
  if (process.platform !== 'win32') {
    try {
      const { stdout: listOut } = await execFileAsync('unzip', ['-Z1', filePath], {
        maxBuffer: 16 * 1024 * 1024,
      });
      const entries = listOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((name) => name && !name.endsWith('/') && isConversationExportEntry(name));

      const payloads: string[] = [];
      for (const entryName of entries) {
        const { stdout } = await execFileAsync('unzip', ['-p', filePath, entryName], {
          maxBuffer: 128 * 1024 * 1024,
        });
        if (stdout.trim()) payloads.push(stdout);
      }
      return payloads;
    } catch {
      // Fall back to AdmZip below if `unzip` is unavailable
    }
  }

  const zip = new AdmZip(filePath);
  const payloads: string[] = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !isConversationExportEntry(entry.entryName)) continue;
    const text = entry.getData().toString('utf8');
    if (text.trim()) payloads.push(text);
  }
  return payloads;
}

function epochToIso(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === 'string' && value) {
    const t = Date.parse(value);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  return fallback;
}

function parseChatGptExport(items: Array<Record<string, unknown>>, sourcePath: string): UpsertThreadInput[] {
  const out: UpsertThreadInput[] = [];
  const now = new Date().toISOString();

  for (const conv of items) {
    const mapping = conv.mapping as Record<string, Record<string, unknown>> | undefined;
    if (!mapping || typeof mapping !== 'object') continue;

    // Walk backwards from current_node to root for active branch order
    const chain: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    let nodeId = typeof conv.current_node === 'string' ? conv.current_node : null;

    if (nodeId && mapping[nodeId]) {
      while (nodeId && mapping[nodeId] && !seen.has(nodeId)) {
        seen.add(nodeId);
        chain.push(mapping[nodeId]);
        const parent: unknown = mapping[nodeId].parent;
        nodeId = typeof parent === 'string' ? parent : null;
      }
      chain.reverse();
    } else {
      chain.push(...Object.values(mapping));
    }

    const turns: TurnInput[] = [];
    let firstUserText: string | undefined;

    for (const node of chain) {
      const msg = node.message as Record<string, unknown> | undefined;
      if (!msg || typeof msg !== 'object') continue;
      const author = msg.author as Record<string, unknown> | undefined;
      const role = author?.role;
      if (role !== 'user' && role !== 'assistant') continue;

      const contentObj = msg.content as Record<string, unknown> | undefined;
      const text = Array.isArray(contentObj?.parts)
        ? contentObj.parts
            .filter((p): p is string => typeof p === 'string')
            .join('\n')
            .trim()
        : extractTextContent(contentObj?.text ?? contentObj);

      if (!text) continue;
      if (role === 'user' && !firstUserText) firstUserText = text;

      turns.push({
        turnIndex: turns.length,
        role,
        content: text,
        timestamp: msg.create_time ? epochToIso(msg.create_time, now) : undefined,
      });
    }

    if (turns.length === 0) continue;

    const externalId =
      typeof conv.id === 'string'
        ? conv.id
        : typeof conv.conversation_id === 'string'
          ? conv.conversation_id
          : sha256String(JSON.stringify(turns[0])).slice(0, 16);

    const title =
      typeof conv.title === 'string' && conv.title.trim()
        ? conv.title.trim()
        : deriveTitle(firstUserText, `ChatGPT ${externalId.slice(0, 8)}`);

    out.push({
      harness: 'chatgpt',
      threadKind: 'chat',
      externalId,
      sourceKind: 'import',
      sourcePath,
      title,
      deepLink: `https://chatgpt.com/c/${externalId}`,
      createdAt: epochToIso(conv.create_time, now),
      updatedAt: epochToIso(conv.update_time ?? conv.create_time, now),
      turns,
      replaceAllTurns: true,
    });
  }

  return out;
}

function parseClaudeExport(items: Array<Record<string, unknown>>, sourcePath: string): UpsertThreadInput[] {
  const out: UpsertThreadInput[] = [];
  const now = new Date().toISOString();

  for (const conv of items) {
    const messages = conv.chat_messages;
    if (!Array.isArray(messages)) continue;

    const turns: TurnInput[] = [];
    let firstUserText: string | undefined;

    for (const rawMsg of messages) {
      if (!rawMsg || typeof rawMsg !== 'object') continue;
      const m = rawMsg as Record<string, unknown>;
      const sender = m.sender;
      const role = sender === 'human' ? 'user' : sender === 'assistant' ? 'assistant' : null;
      if (!role) continue;

      const text =
        typeof m.text === 'string' && m.text.trim()
          ? m.text.trim()
          : extractTextContent(m.content);
      if (!text) continue;
      if (role === 'user' && !firstUserText) firstUserText = text;

      turns.push({
        turnIndex: turns.length,
        role,
        content: text,
        timestamp: typeof m.created_at === 'string' ? m.created_at : undefined,
      });
    }

    if (turns.length === 0) continue;

    const externalId =
      typeof conv.uuid === 'string'
        ? conv.uuid
        : sha256String(JSON.stringify(turns[0])).slice(0, 16);
    const name = typeof conv.name === 'string' ? conv.name.trim() : '';

    out.push({
      harness: 'claude-chat',
      threadKind: 'chat',
      externalId,
      sourceKind: 'import',
      sourcePath,
      title: name || deriveTitle(firstUserText, `Claude ${externalId.slice(0, 8)}`),
      deepLink: `claude://claude.ai/chat/${externalId}`,
      createdAt: epochToIso(conv.created_at, now),
      updatedAt: epochToIso(conv.updated_at ?? conv.created_at, now),
      turns,
      replaceAllTurns: true,
    });
  }

  return out;
}

function parseGeminiTakeout(items: Array<Record<string, unknown>>, sourcePath: string): UpsertThreadInput[] {
  const out: UpsertThreadInput[] = [];
  const now = new Date().toISOString();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const header = typeof item.header === 'string' ? item.header : '';
    const titleRaw = typeof item.title === 'string' ? item.title : '';
    if (!header.toLowerCase().includes('gemini') && !titleRaw.toLowerCase().startsWith('prompted')) {
      continue;
    }

    const promptText = titleRaw.replace(/^Prompted\s+/i, '').trim();
    const htmlItems = Array.isArray(item.safeHtmlItem)
      ? (item.safeHtmlItem as Array<{ html?: string }>)
      : [];
    const responseText = htmlItems
      .map((h) => (typeof h.html === 'string' ? h.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : ''))
      .filter(Boolean)
      .join('\n\n');

    const turns: TurnInput[] = [];
    if (promptText) {
      turns.push({
        turnIndex: 0,
        role: 'user',
        content: promptText,
        timestamp: typeof item.time === 'string' ? item.time : undefined,
      });
    }
    if (responseText) {
      turns.push({
        turnIndex: turns.length,
        role: 'assistant',
        content: responseText,
        timestamp: typeof item.time === 'string' ? item.time : undefined,
      });
    }
    if (turns.length === 0) continue;

    const ts = epochToIso(item.time, now);
    const externalId = `takeout-${sha256String(`${ts}:${promptText}`).slice(0, 16)}`;

    out.push({
      harness: 'gemini-mac',
      threadKind: 'chat',
      externalId,
      sourceKind: 'import',
      sourcePath,
      title: deriveTitle(promptText, `Gemini Activity ${i + 1}`),
      createdAt: ts,
      updatedAt: ts,
      turns,
      replaceAllTurns: true,
    });
  }

  return out;
}

function parseJsonPayload(jsonText: string, sourcePath: string): UpsertThreadInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  const items = parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  if (items.length === 0) return [];

  const first = items[0];
  if ('mapping' in first) return parseChatGptExport(items, sourcePath);
  if ('chat_messages' in first) return parseClaudeExport(items, sourcePath);
  if ('header' in first || 'safeHtmlItem' in first) return parseGeminiTakeout(items, sourcePath);
  return [];
}

export class ExportsAdapter implements HarnessAdapter {
  readonly id = 'exports';
  readonly displayName = 'Official Export Drop-Folder (ChatGPT, Claude, Google Takeout)';
  readonly watchPaths: string[];

  constructor(private readonly importsDir: string) {
    this.watchPaths = [importsDir];
  }

  matchesFile(filePath: string): boolean {
    const normalized = path.resolve(filePath);
    const root = path.resolve(this.importsDir);
    if (!normalized.startsWith(root + path.sep)) return false;
    // Ignore already processed files
    if (normalized.startsWith(path.join(root, 'processed') + path.sep)) return false;
    return filePath.endsWith('.json') || filePath.endsWith('.zip');
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat || isUnchanged(stat, cursor)) return null;

    let threads: UpsertThreadInput[] = [];
    if (filePath.endsWith('.json')) {
      const text = fs.readFileSync(filePath, 'utf8');
      threads = parseJsonPayload(text, filePath);
    } else if (filePath.endsWith('.zip')) {
      try {
        const payloads = await readZipConversationJsons(filePath);
        for (const text of payloads) {
          threads.push(...parseJsonPayload(text, filePath));
        }
      } catch {
        return null;
      }
    }

    if (threads.length === 0) return null;

    return {
      kind: 'threads',
      threads,
      moveToProcessed: true,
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
    if (thread.deepLink) {
      return {
        kind: 'url',
        url: thread.deepLink,
        label: thread.harness === 'claude-chat' ? 'Open in Claude Desktop' : 'Open thread link',
      };
    }
    return null;
  }
}
