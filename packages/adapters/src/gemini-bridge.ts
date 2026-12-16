import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import type { CheckpointInput, IngestionCursor, ThreadKind, ThreadRecord } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { isUnchanged, sha256String, statFileSafe } from './utils.js';

function parseListSection(sectionText: string): string[] {
  const items: string[] = [];
  for (const line of sectionText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const bullet = trimmed.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim();
    if (bullet) items.push(bullet);
  }
  return items;
}

function splitMarkdownSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let currentKey = '__intro__';
  let buffer: string[] = [];

  for (const line of body.split(/\r?\n/)) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      sections.set(currentKey, buffer.join('\n').trim());
      currentKey = h2[1].toLowerCase().trim();
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  sections.set(currentKey, buffer.join('\n').trim());
  return sections;
}

function parseThreadKind(value: unknown): ThreadKind {
  if (value === 'task' || value === 'brief' || value === 'chat') return value;
  return 'chat';
}

export class GeminiBridgeAdapter implements HarnessAdapter {
  readonly id = 'gemini-bridge';
  readonly displayName = 'Folder Bridge (Gemini macOS App & folder tools)';
  readonly watchPaths: string[];

  constructor(private readonly checkpointsDir: string) {
    this.watchPaths = [checkpointsDir];
  }

  matchesFile(filePath: string): boolean {
    const normalized = path.resolve(filePath);
    const expectedRoot = path.resolve(this.checkpointsDir);
    if (!normalized.startsWith(expectedRoot + path.sep)) return false;
    return filePath.endsWith('.md') || filePath.endsWith('.markdown');
  }

  async ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null> {
    if (!this.matchesFile(filePath)) return null;

    const stat = statFileSafe(filePath);
    if (!stat || isUnchanged(stat, cursor)) return null;

    const raw = fs.readFileSync(filePath, 'utf8');
    const hash = sha256String(raw);
    if (cursor?.contentHash === hash) return null;

    let frontmatter: Record<string, unknown> = {};
    let body = raw;
    try {
      const parsed = matter(raw);
      frontmatter = (parsed.data ?? {}) as Record<string, unknown>;
      body = parsed.content.trim();
    } catch {
      body = raw.trim();
    }

    if (!body && Object.keys(frontmatter).length === 0) return null;

    // Derive title: frontmatter.title -> first # H1 -> cleaned filename
    const h1Match = body.match(/^#\s+(.+?)\s*$/m);
    const filenameTitle = path
      .basename(filePath, path.extname(filePath))
      .replace(/^\d{4}-\d{2}-\d{2}[-_]?/, '')
      .replace(/[-_]+/g, ' ')
      .trim();

    const title =
      typeof frontmatter.title === 'string' && frontmatter.title.trim()
        ? frontmatter.title.trim()
        : h1Match
          ? h1Match[1].trim()
          : filenameTitle || 'Untitled Bridge Checkpoint';

    const sections = splitMarkdownSections(body);
    const goalText =
      sections.get('goal') ||
      sections.get('summary') ||
      sections.get('__intro__')?.replace(/^#\s+.+$/m, '').trim() ||
      body.slice(0, 600);

    const decisions = parseListSection(sections.get('decisions') ?? sections.get('key decisions') ?? '');
    const rejectedOptions = parseListSection(
      sections.get('rejected options') ?? sections.get('rejected') ?? '',
    );
    const artifacts = parseListSection(sections.get('artifacts') ?? sections.get('files') ?? '');
    const openQuestions = parseListSection(sections.get('open questions') ?? '');
    const nextStep = sections.get('next step') ?? sections.get('next steps') ?? '';
    const notes = sections.get('notes') ?? sections.get('context') ?? '';

    const tags = Array.isArray(frontmatter.tags)
      ? frontmatter.tags.map(String)
      : typeof frontmatter.tags === 'string'
        ? frontmatter.tags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    const harness =
      typeof frontmatter.harness === 'string' && frontmatter.harness.trim()
        ? frontmatter.harness.trim()
        : 'gemini-mac';

    const checkpoint: CheckpointInput = {
      title,
      goal: goalText || title,
      decisions,
      rejectedOptions,
      artifacts,
      openQuestions,
      nextStep,
      bodyMarkdown: notes || (decisions.length === 0 && !sections.has('goal') ? body : ''),
      tags,
      harness,
      threadKind: parseThreadKind(frontmatter.thread_kind ?? frontmatter.kind),
      workspace:
        typeof frontmatter.workspace === 'string' && frontmatter.workspace.trim()
          ? frontmatter.workspace.trim()
          : 'default',
      threadId: typeof frontmatter.thread_id === 'string' ? frontmatter.thread_id : undefined,
      externalId: path.basename(filePath),
      deepLink:
        typeof frontmatter.external_url === 'string'
          ? frontmatter.external_url
          : typeof frontmatter.deep_link === 'string'
            ? frontmatter.deep_link
            : undefined,
      projectPath: typeof frontmatter.project_path === 'string' ? frontmatter.project_path : undefined,
      continuedFrom:
        typeof frontmatter.continued_from === 'string' ? frontmatter.continued_from : undefined,
      source: 'bridge',
      sourcePath: filePath,
      metadata: {
        agent_name: typeof frontmatter.agent_name === 'string' ? frontmatter.agent_name : undefined,
        routine_id: typeof frontmatter.routine_id === 'string' ? frontmatter.routine_id : undefined,
      },
    };

    return {
      kind: 'checkpoint',
      checkpoint,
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
    if (thread.deepLink && thread.deepLink.startsWith('https://')) {
      return {
        kind: 'url',
        url: thread.deepLink,
        label: 'Open original link',
      };
    }
    if (thread.sourcePath) {
      return {
        kind: 'reveal-file',
        filePath: thread.sourcePath,
        label: 'Reveal checkpoint Markdown file',
      };
    }
    return null;
  }
}
