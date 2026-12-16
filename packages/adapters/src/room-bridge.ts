import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import type { IngestionCursor, PostToRoomInput, RoomPostKind, ThreadRecord } from '@braid/core';
import type { HarnessAdapter, IngestionOutcome, OpenAction } from './types.js';
import { isUnchanged, sha256String, statFileSafe } from './utils.js';

const VALID_KINDS = new Set<RoomPostKind>([
  'proposal',
  'critique',
  'counter',
  'question',
  'synthesis',
  'user',
  'post',
]);

function inferRoomSlugFromFilename(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  // Strip common suffixes like -reply, -critique, -2026-12-16, or trailing numeric timestamps
  const cleaned = base
    .replace(/-(?:reply|post|critique|counter|proposal|response|gemini)(?:[-_]\d+)?$/i, '')
    .replace(/-\d{4}-\d{2}-\d{2}.*$/, '')
    .replace(/-\d{6,}$/, '')
    .trim();
  return cleaned || base;
}

export class RoomBridgeAdapter implements HarnessAdapter {
  readonly id = 'room-bridge';
  readonly displayName = 'Folder Bridge Rooms Inbox (Gemini macOS App)';
  readonly watchPaths: string[];

  constructor(private readonly roomsInboxDir: string) {
    this.watchPaths = [roomsInboxDir];
  }

  matchesFile(filePath: string): boolean {
    const normalized = path.resolve(filePath);
    const root = path.resolve(this.roomsInboxDir);
    if (!normalized.startsWith(root + path.sep)) return false;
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
    let body = raw.trim();
    try {
      const parsed = matter(raw);
      frontmatter = (parsed.data ?? {}) as Record<string, unknown>;
      body = parsed.content.trim();
    } catch {
      body = raw.trim();
    }

    if (!body) return null;

    const roomRef =
      typeof frontmatter.room === 'string' && frontmatter.room.trim()
        ? frontmatter.room.trim()
        : inferRoomSlugFromFilename(filePath);

    const authorHarness =
      typeof frontmatter.harness === 'string' && frontmatter.harness.trim()
        ? frontmatter.harness.trim()
        : 'gemini-mac';

    const rawKind = typeof frontmatter.kind === 'string' ? frontmatter.kind.trim().toLowerCase() : 'post';
    const postKind: RoomPostKind = VALID_KINDS.has(rawKind as RoomPostKind)
      ? (rawKind as RoomPostKind)
      : 'post';

    const replyToSeq =
      typeof frontmatter.reply_to === 'number' && Number.isInteger(frontmatter.reply_to)
        ? frontmatter.reply_to
        : null;

    const post: PostToRoomInput = {
      room: roomRef,
      authorHarness,
      postKind,
      replyToSeq,
      content: body,
      title: typeof frontmatter.title === 'string' ? frontmatter.title.trim() : undefined,
      topic: typeof frontmatter.topic === 'string' ? frontmatter.topic.trim() : undefined,
      workspace: typeof frontmatter.workspace === 'string' ? frontmatter.workspace.trim() : undefined,
      sourcePath: filePath,
    };

    return {
      kind: 'room-post',
      post,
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
      return { kind: 'reveal-file', filePath: thread.sourcePath, label: 'Reveal room file' };
    }
    return null;
  }
}
