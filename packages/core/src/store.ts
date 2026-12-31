import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { ulid } from 'ulid';
import {
  mirrorCheckpointToBridge,
  mirrorRoomToBridge,
  regenerateBridgeIndex,
} from './bridge.js';
import type { Embedder } from './embedder.js';
import { HashEmbedder } from './embedder.js';
import { redactSecretsInText } from './redactor.js';
import { initializeDatabase } from './schema.js';
import type {
  AppendRelayTurnInput,
  BraidStats,
  CheckpointInput,
  CheckpointRecord,
  CreateRelayInput,
  CreateRoomInput,
  EdgeRecord,
  EdgeRelation,
  GetHandoffOptions,
  HandoffResult,
  HomeActivityItem,
  HomeFeed,
  IngestionCursor,
  InThreadHit,
  LineageChainNode,
  LineageItem,
  PostToRoomInput,
  ProjectRecord,
  RelayDetail,
  RelayRecord,
  RelayStageConfig,
  RelayStageRole,
  RelayStatus,
  RelayTurnKind,
  RelayTurnRecord,
  RelayVerdict,
  RoomDetail,
  RoomPostKind,
  RoomPostRecord,
  RoomRecord,
  RoomStatus,
  SearchThreadHit,
  SearchThreadsOptions,
  ThreadDetail,
  ThreadKind,
  ThreadRecord,
  TurnInput,
  TurnRecord,
  TurnRole,
  UpsertThreadInput,
} from './types.js';
import {
  estimateTokens,
  normalizeRelayRef,
  normalizeRoomRef,
  normalizeThreadId,
  slugifyRelayName,
  slugifyRoomName,
  toBraidUri,
  toRelayUri,
  toRoomUri,
} from './types.js';

const RRF_K = 60;
const CHECKPOINT_BOOST = 1.15;
const CHUNK_SIZE = 1400;
const CHUNK_OVERLAP = 150;
const SHORT_THREAD_MAX_TURNS = 12;
const DEFAULT_HANDOFF_MAX_TOKENS = 3000;
const MAX_TURNS_PER_FETCH = 20;

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function toIsoUtc(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? fallback : new Date(ms).toISOString();
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toVecBlob(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function chunkText(text: string, maxChars = CHUNK_SIZE, overlap = CHUNK_OVERLAP): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks: string[] = [];
  let start = 0;
  while (start < cleaned.length) {
    let end = Math.min(start + maxChars, cleaned.length);
    if (end < cleaned.length) {
      const newlineBreak = cleaned.lastIndexOf('\n', end);
      const spaceBreak = cleaned.lastIndexOf(' ', end);
      if (newlineBreak > start + maxChars * 0.6) {
        end = newlineBreak;
      } else if (spaceBreak > start + maxChars * 0.6) {
        end = spaceBreak;
      }
    }
    const piece = cleaned.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= cleaned.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function buildFtsQueries(rawQuery: string): { andQuery: string | null; orQuery: string | null } {
  const tokens = rawQuery
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 || /^\d+$/.test(t))
    .slice(0, 12);

  if (tokens.length === 0) return { andQuery: null, orQuery: null };
  const quoted = tokens.map((t) => `"${t}"`);
  return {
    andQuery: quoted.join(' AND '),
    orQuery: quoted.length > 1 ? quoted.join(' OR ') : null,
  };
}

function makeSnippet(content: string, query: string, maxLen = 240): string {
  const compact = content.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;

  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const lower = compact.toLowerCase();
  let bestPos = 0;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1) {
      bestPos = Math.max(0, idx - 60);
      break;
    }
  }
  const prefix = bestPos > 0 ? '...' : '';
  const suffix = bestPos + maxLen < compact.length ? '...' : '';
  return `${prefix}${compact.slice(bestPos, bestPos + maxLen).trim()}${suffix}`;
}

interface RawThreadRow {
  id: string;
  harness: string;
  thread_kind: ThreadKind;
  external_id: string | null;
  source_kind: ThreadRecord['sourceKind'];
  source_path: string | null;
  title: string;
  workspace: string;
  project_path: string | null;
  model: string | null;
  deep_link: string | null;
  turn_count: number;
  has_checkpoint: number;
  tags_json: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

interface RawTurnRow {
  id: number;
  thread_id: string;
  turn_index: number;
  role: TurnRole;
  content: string;
  model: string | null;
  token_estimate: number;
  timestamp: string | null;
  metadata_json: string;
}

interface RawCheckpointRow {
  id: string;
  thread_id: string;
  source: 'mcp' | 'bridge';
  source_path: string | null;
  title: string;
  goal: string;
  decisions_json: string;
  rejected_json: string;
  artifacts_json: string;
  open_questions_json: string;
  next_step: string;
  body_markdown: string;
  created_at: string;
  updated_at: string;
}

interface RawEdgeRow {
  id: number;
  from_thread_id: string;
  to_thread_id: string;
  relation: EdgeRelation;
  note: string;
  created_at: string;
}

interface RawRoomRow {
  id: string;
  slug: string;
  title: string;
  topic: string;
  workspace: string;
  status: RoomStatus;
  participants_json: string;
  consensus_thread_id: string | null;
  created_at: string;
  updated_at: string;
  post_count?: number;
}

interface RawRoomPostRow {
  id: number;
  room_id: string;
  seq: number;
  author_harness: string;
  post_kind: RoomPostKind;
  round_number: number | null;
  reply_to_seq: number | null;
  content: string;
  source_path: string | null;
  created_at: string;
}

function mapRoomRow(row: RawRoomRow, postCount?: number): RoomRecord {
  return {
    id: row.id,
    slug: row.slug,
    roomUri: toRoomUri(row.slug),
    title: row.title,
    topic: row.topic,
    workspace: row.workspace,
    status: row.status,
    participants: safeJsonParse<string[]>(row.participants_json, []),
    postCount: postCount ?? row.post_count ?? 0,
    consensusThreadId: row.consensus_thread_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRoomPostRow(row: RawRoomPostRow): RoomPostRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    seq: row.seq,
    authorHarness: row.author_harness,
    postKind: row.post_kind,
    roundNumber: row.round_number,
    replyToSeq: row.reply_to_seq,
    content: row.content,
    sourcePath: row.source_path,
    createdAt: row.created_at,
  };
}

function mapThreadRow(row: RawThreadRow): ThreadRecord {
  return {
    id: row.id,
    harness: row.harness,
    threadKind: row.thread_kind,
    externalId: row.external_id,
    sourceKind: row.source_kind,
    sourcePath: row.source_path,
    title: row.title,
    workspace: row.workspace,
    projectPath: row.project_path,
    model: row.model,
    deepLink: row.deep_link,
    turnCount: row.turn_count,
    hasCheckpoint: row.has_checkpoint === 1,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTurnRow(row: RawTurnRow): TurnRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    turnIndex: row.turn_index,
    role: row.role,
    content: row.content,
    model: row.model,
    tokenEstimate: row.token_estimate,
    timestamp: row.timestamp,
    metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
  };
}

function mapCheckpointRow(row: RawCheckpointRow): CheckpointRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    source: row.source,
    sourcePath: row.source_path,
    title: row.title,
    goal: row.goal,
    decisions: safeJsonParse<string[]>(row.decisions_json, []),
    rejectedOptions: safeJsonParse<string[]>(row.rejected_json, []),
    artifacts: safeJsonParse<string[]>(row.artifacts_json, []),
    openQuestions: safeJsonParse<string[]>(row.open_questions_json, []),
    nextStep: row.next_step,
    bodyMarkdown: row.body_markdown,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEdgeRow(row: RawEdgeRow): EdgeRecord {
  return {
    id: row.id,
    fromThreadId: row.from_thread_id,
    toThreadId: row.to_thread_id,
    relation: row.relation,
    note: row.note,
    createdAt: row.created_at,
  };
}

export interface BraidStoreOptions {
  dbPath: string;
  embedder?: Embedder;
  bridgeDir?: string;
  defaultRedactSecrets?: boolean;
  readonly?: boolean;
}

export class BraidStore {
  readonly db: Database.Database;
  readonly embedder: Embedder;
  readonly bridgeDir?: string;
  readonly defaultRedactSecrets: boolean;
  readonly readonly: boolean;

  constructor(options: BraidStoreOptions) {
    this.readonly = options.readonly ?? false;
    if (this.readonly) {
      this.db = new Database(options.dbPath, { readonly: true, fileMustExist: true });
      sqliteVec.load(this.db);
      this.db.pragma('busy_timeout = 5000');
    } else {
      this.db = new Database(options.dbPath);
      initializeDatabase(this.db);
    }
    this.embedder = options.embedder ?? new HashEmbedder();
    this.bridgeDir = options.bridgeDir;
    this.defaultRedactSecrets = options.defaultRedactSecrets ?? true;
    if (!this.readonly) {
      this.repairCheckpointedThreadTitles();
      this.normalizeStoredTimestamps();
    }
  }

  private normalizeStoredTimestamps(): void {
    const rows = this.db
      .prepare('SELECT id, created_at, updated_at FROM threads')
      .all() as Array<{ id: string; created_at: string; updated_at: string }>;

    const update = this.db.prepare('UPDATE threads SET created_at = ?, updated_at = ? WHERE id = ?');
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        const normCreated = toIsoUtc(r.created_at, r.created_at);
        const normUpdated = toIsoUtc(r.updated_at, r.updated_at);
        if (normCreated !== r.created_at || normUpdated !== r.updated_at) {
          update.run(normCreated, normUpdated, r.id);
        }
      }
    });
    tx();
  }

  /**
   * Self-heals any checkpointed thread whose title was previously overwritten by
   * passive re-ingestion (unless the thread carries an authoritative native sidebar
   * title from the harness), and ensures its mirrored brief path stays consistent.
   */
  private repairCheckpointedThreadTitles(): void {
    const rows = this.db
      .prepare(`
        SELECT t.id, t.title AS thread_title, t.metadata_json, c.id AS cp_id, c.title AS cp_title
        FROM threads t
        JOIN checkpoints c ON c.id = (
          SELECT id FROM checkpoints WHERE thread_id = t.id ORDER BY updated_at DESC LIMIT 1
        )
        WHERE t.has_checkpoint = 1
      `)
      .all() as Array<{
      id: string;
      thread_title: string;
      metadata_json: string;
      cp_id: string;
      cp_title: string;
    }>;

    for (const row of rows) {
      const meta = safeJsonParse<Record<string, unknown>>(row.metadata_json, {});
      const nativeTitle =
        meta.title_source === 'native' && typeof meta.native_title === 'string'
          ? meta.native_title.trim()
          : '';

      if (nativeTitle) {
        if (row.thread_title !== nativeTitle) {
          this.db.prepare('UPDATE threads SET title = ? WHERE id = ?').run(nativeTitle, row.id);
        }
      } else if (row.thread_title !== row.cp_title) {
        this.db.prepare('UPDATE threads SET title = ? WHERE id = ?').run(row.cp_title, row.id);
      }
      if (this.bridgeDir) {
        const thread = this.getThread(row.id);
        const cpRow = this.db
          .prepare('SELECT * FROM checkpoints WHERE id = ?')
          .get(row.cp_id) as RawCheckpointRow | undefined;
        if (thread && cpRow && !thread.metadata.bridgeBriefPath) {
          const cp = mapCheckpointRow(cpRow);
          const mirrored = mirrorCheckpointToBridge(this.bridgeDir, thread, cp);
          const nextMeta = { ...thread.metadata, bridgeBriefPath: mirrored.relativePath };
          this.db
            .prepare('UPDATE threads SET metadata_json = ? WHERE id = ?')
            .run(JSON.stringify(nextMeta), thread.id);
        }
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------------------
  // Search doc indexing helpers (keeps search_docs, search_fts, search_vec in sync)
  // ---------------------------------------------------------------------------

  private deleteSearchDocsForRef(docKind: 'turn' | 'checkpoint', refId: string): void {
    const existing = this.db
      .prepare('SELECT id, title, content, tags FROM search_docs WHERE doc_kind = ? AND ref_id = ?')
      .all(docKind, refId) as Array<{ id: number; title: string; content: string; tags: string }>;

    if (existing.length === 0) return;

    const delFts = this.db.prepare(
      "INSERT INTO search_fts(search_fts, rowid, title, content, tags) VALUES('delete', ?, ?, ?, ?)",
    );
    const delVec = this.db.prepare('DELETE FROM search_vec WHERE rowid = ?');
    const delDoc = this.db.prepare('DELETE FROM search_docs WHERE id = ?');

    for (const row of existing) {
      delFts.run(row.id, row.title, row.content, row.tags);
      delVec.run(BigInt(row.id));
      delDoc.run(row.id);
    }
  }

  private deleteSearchDocsForThread(threadId: string, docKind?: 'turn' | 'checkpoint'): void {
    const existing = (
      docKind
        ? this.db
            .prepare('SELECT id, title, content, tags FROM search_docs WHERE thread_id = ? AND doc_kind = ?')
            .all(threadId, docKind)
        : this.db
            .prepare('SELECT id, title, content, tags FROM search_docs WHERE thread_id = ?')
            .all(threadId)
    ) as Array<{ id: number; title: string; content: string; tags: string }>;

    if (existing.length === 0) return;

    const delFts = this.db.prepare(
      "INSERT INTO search_fts(search_fts, rowid, title, content, tags) VALUES('delete', ?, ?, ?, ?)",
    );
    const delVec = this.db.prepare('DELETE FROM search_vec WHERE rowid = ?');
    const delDoc = this.db.prepare('DELETE FROM search_docs WHERE id = ?');

    for (const row of existing) {
      delFts.run(row.id, row.title, row.content, row.tags);
      delVec.run(BigInt(row.id));
      delDoc.run(row.id);
    }
  }

  private async indexDocuments(
    docs: Array<{
      threadId: string;
      docKind: 'turn' | 'checkpoint';
      refId: string;
      turnIndex: number | null;
      title: string;
      content: string;
      tags: string;
    }>,
  ): Promise<void> {
    if (docs.length === 0) return;

    const textsToEmbed = docs.map((d) =>
      d.title ? `${d.title}\n${d.content}` : d.content,
    );
    const vectors = await this.embedder.embedBatch(textsToEmbed);
    const now = new Date().toISOString();

    const insertDoc = this.db.prepare(`
      INSERT INTO search_docs(thread_id, doc_kind, ref_id, turn_index, title, content, tags, content_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = this.db.prepare(`
      INSERT INTO search_fts(rowid, title, content, tags)
      VALUES (?, ?, ?, ?)
    `);
    const insertVec = this.db.prepare(`
      INSERT INTO search_vec(rowid, embedding)
      VALUES (?, ?)
    `);

    const tx = this.db.transaction(() => {
      for (let i = 0; i < docs.length; i += 1) {
        const d = docs[i];
        const info = insertDoc.run(
          d.threadId,
          d.docKind,
          d.refId,
          d.turnIndex,
          d.title,
          d.content,
          d.tags,
          sha256(d.content),
          now,
        );
        const docId = Number(info.lastInsertRowid);
        insertFts.run(docId, d.title, d.content, d.tags);
        insertVec.run(BigInt(docId), toVecBlob(vectors[i]));
      }
    });
    tx();
  }

  // ---------------------------------------------------------------------------
  // Thread & Turn Ingestion
  // ---------------------------------------------------------------------------

  async upsertThreadWithTurns(input: UpsertThreadInput): Promise<ThreadRecord> {
    const now = new Date().toISOString();
    const createdAt = toIsoUtc(input.createdAt, now);
    const updatedAt = toIsoUtc(input.updatedAt, now);
    const workspace = input.workspace ?? 'default';
    const threadKind: ThreadKind = input.threadKind ?? 'chat';
    const tags = input.tags ?? [];
    const metadata = input.metadata ?? {};

    const existing = this.db
      .prepare('SELECT * FROM threads WHERE harness = ? AND external_id = ?')
      .get(input.harness, input.externalId) as RawThreadRow | undefined;

    const threadId = existing ? existing.id : `t_${ulid()}`;

    const mergedTags = existing
      ? Array.from(new Set([...safeJsonParse<string[]>(existing.tags_json, []), ...tags]))
      : tags;

    const mergedMetadata = existing
      ? { ...safeJsonParse<Record<string, unknown>>(existing.metadata_json, {}), ...metadata }
      : metadata;

    const savedTurns: Array<{ id: number; turn: TurnInput }> = [];

    const incomingNativeTitle =
      metadata.title_source === 'native' && typeof metadata.native_title === 'string'
        ? metadata.native_title.trim()
        : '';
    const existingMeta = existing
      ? safeJsonParse<Record<string, unknown>>(existing.metadata_json, {})
      : {};
    const existingNativeTitle =
      existingMeta.title_source === 'native' && typeof existingMeta.native_title === 'string'
        ? existingMeta.native_title.trim()
        : '';

    let resolvedTitle = incomingNativeTitle || input.title || 'Untitled conversation';
    if (existing) {
      if (incomingNativeTitle) {
        // Authoritative native sidebar title from the harness always wins
        resolvedTitle = incomingNativeTitle;
      } else if (existingNativeTitle) {
        resolvedTitle = existingNativeTitle;
      } else if (existing.has_checkpoint === 1) {
        const latestCp = this.db
          .prepare('SELECT title FROM checkpoints WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1')
          .get(existing.id) as { title: string } | undefined;
        resolvedTitle = latestCp?.title || existing.title;
      } else {
        resolvedTitle = input.title || existing.title;
      }
    }

    const tx = this.db.transaction(() => {
      if (existing) {
        this.db
          .prepare(`
            UPDATE threads SET
              thread_kind = ?,
              source_path = COALESCE(?, source_path),
              title = ?,
              workspace = ?,
              project_path = COALESCE(?, project_path),
              model = COALESCE(?, model),
              deep_link = COALESCE(?, deep_link),
              tags_json = ?,
              metadata_json = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            threadKind,
            input.sourcePath ?? null,
            resolvedTitle,
            workspace,
            input.projectPath ?? null,
            input.model ?? null,
            input.deepLink ?? null,
            JSON.stringify(mergedTags),
            JSON.stringify(mergedMetadata),
            updatedAt,
            threadId,
          );
      } else {
        this.db
          .prepare(`
            INSERT INTO threads(
              id, harness, thread_kind, external_id, source_kind, source_path,
              title, workspace, project_path, model, deep_link, turn_count,
              has_checkpoint, tags_json, metadata_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
          `)
          .run(
            threadId,
            input.harness,
            threadKind,
            input.externalId,
            input.sourceKind,
            input.sourcePath ?? null,
            resolvedTitle,
            workspace,
            input.projectPath ?? null,
            input.model ?? null,
            input.deepLink ?? null,
            JSON.stringify(mergedTags),
            JSON.stringify(mergedMetadata),
            createdAt,
            updatedAt,
          );
      }

      if (input.replaceAllTurns) {
        this.deleteSearchDocsForThread(threadId, 'turn');
        this.db.prepare('DELETE FROM turns WHERE thread_id = ?').run(threadId);
      }

      const upsertTurn = this.db.prepare(`
        INSERT INTO turns(thread_id, turn_index, role, content, model, token_estimate, timestamp, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id, turn_index) DO UPDATE SET
          role = excluded.role,
          content = excluded.content,
          model = COALESCE(excluded.model, turns.model),
          token_estimate = excluded.token_estimate,
          timestamp = COALESCE(excluded.timestamp, turns.timestamp),
          metadata_json = excluded.metadata_json
      `);
      const selectTurnId = this.db.prepare(
        'SELECT id FROM turns WHERE thread_id = ? AND turn_index = ?',
      );

      for (const turn of input.turns) {
        const cleanContent = turn.content.trim();
        if (!cleanContent) continue;

        upsertTurn.run(
          threadId,
          turn.turnIndex,
          turn.role,
          cleanContent,
          turn.model ?? null,
          estimateTokens(cleanContent),
          turn.timestamp ?? null,
          JSON.stringify(turn.metadata ?? {}),
        );

        const row = selectTurnId.get(threadId, turn.turnIndex) as { id: number };
        if (!input.replaceAllTurns) {
          this.deleteSearchDocsForRef('turn', String(row.id));
        }
        savedTurns.push({ id: row.id, turn: { ...turn, content: cleanContent } });
      }

      const countRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM turns WHERE thread_id = ?')
        .get(threadId) as { cnt: number };

      this.db
        .prepare('UPDATE threads SET turn_count = ? WHERE id = ?')
        .run(countRow.cnt, threadId);
    });
    tx();

    const tagsStr = mergedTags.join(' ');
    const docsToIndex: Array<{
      threadId: string;
      docKind: 'turn' | 'checkpoint';
      refId: string;
      turnIndex: number | null;
      title: string;
      content: string;
      tags: string;
    }> = [];

    for (const { id, turn } of savedTurns) {
      const chunks = chunkText(turn.content);
      for (const chunk of chunks) {
        docsToIndex.push({
          threadId,
          docKind: 'turn',
          refId: String(id),
          turnIndex: turn.turnIndex,
          title: resolvedTitle,
          content: chunk,
          tags: tagsStr,
        });
      }
    }

    await this.indexDocuments(docsToIndex);

    const updated = this.getThread(threadId)!;
    if (this.bridgeDir && !input.skipBridgeIndex) {
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }
    return updated;
  }

  refreshBridgeIndex(): void {
    if (this.bridgeDir) {
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }
  }

  // ---------------------------------------------------------------------------
  // Explicit Checkpoints (MCP or Folder Bridge)
  // ---------------------------------------------------------------------------

  async createCheckpoint(input: CheckpointInput): Promise<{
    thread: ThreadRecord;
    checkpoint: CheckpointRecord;
    bridgePath: string | null;
  }> {
    const now = new Date().toISOString();
    const workspace = input.workspace ?? 'default';
    const threadKind: ThreadKind = input.threadKind ?? 'chat';
    const source = input.source ?? 'mcp';
    const tags = input.tags ?? [];

    let existingThread: RawThreadRow | undefined;
    if (input.threadId) {
      const normalized = normalizeThreadId(input.threadId);
      existingThread = this.db
        .prepare('SELECT * FROM threads WHERE id = ?')
        .get(normalized) as RawThreadRow | undefined;
    } else if (input.externalId) {
      existingThread = this.db
        .prepare('SELECT * FROM threads WHERE harness = ? AND external_id = ?')
        .get(input.harness, input.externalId) as RawThreadRow | undefined;
    } else if (input.sourcePath) {
      existingThread = this.db
        .prepare('SELECT * FROM threads WHERE source_path = ?')
        .get(input.sourcePath) as RawThreadRow | undefined;
    }

    const threadId = existingThread ? existingThread.id : `t_${ulid()}`;

    // If updating a bridge checkpoint from the same source_path, overwrite the existing checkpoint id
    const existingBridgeCp = input.sourcePath
      ? (this.db
          .prepare('SELECT id FROM checkpoints WHERE source_path = ?')
          .get(input.sourcePath) as { id: string } | undefined)
      : undefined;

    const checkpointId = existingBridgeCp ? existingBridgeCp.id : `cp_${ulid()}`;
    const mergedTags = existingThread
      ? Array.from(new Set([...safeJsonParse<string[]>(existingThread.tags_json, []), ...tags]))
      : tags;
    const mergedMetadata = existingThread
      ? {
          ...safeJsonParse<Record<string, unknown>>(existingThread.metadata_json, {}),
          ...(input.metadata ?? {}),
        }
      : (input.metadata ?? {});

    const existingMeta = existingThread
      ? safeJsonParse<Record<string, unknown>>(existingThread.metadata_json, {})
      : {};
    const existingNativeTitle =
      existingMeta.title_source === 'native' && typeof existingMeta.native_title === 'string'
        ? existingMeta.native_title.trim()
        : '';
    // Preserve authentic native sidebar title on existing threads rather than overwriting it on checkpoint
    const resolvedThreadTitle = existingNativeTitle || input.title;

    const tx = this.db.transaction(() => {
      if (existingThread) {
        this.db
          .prepare(`
            UPDATE threads SET
              title = ?,
              thread_kind = ?,
              workspace = ?,
              project_path = COALESCE(?, project_path),
              deep_link = COALESCE(?, deep_link),
              has_checkpoint = 1,
              tags_json = ?,
              metadata_json = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            resolvedThreadTitle,
            threadKind,
            workspace,
            input.projectPath ?? null,
            input.deepLink ?? null,
            JSON.stringify(mergedTags),
            JSON.stringify(mergedMetadata),
            now,
            threadId,
          );
      } else {
        this.db
          .prepare(`
            INSERT INTO threads(
              id, harness, thread_kind, external_id, source_kind, source_path,
              title, workspace, project_path, model, deep_link, turn_count,
              has_checkpoint, tags_json, metadata_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 1, ?, ?, ?, ?)
          `)
          .run(
            threadId,
            input.harness,
            threadKind,
            input.externalId ?? null,
            source === 'bridge' ? 'bridge' : 'mcp-checkpoint',
            input.sourcePath ?? null,
            input.title,
            workspace,
            input.projectPath ?? null,
            input.deepLink ?? null,
            JSON.stringify(mergedTags),
            JSON.stringify(mergedMetadata),
            now,
            now,
          );
      }

      if (existingBridgeCp) {
        this.deleteSearchDocsForRef('checkpoint', checkpointId);
        this.db
          .prepare(`
            UPDATE checkpoints SET
              title = ?,
              goal = ?,
              decisions_json = ?,
              rejected_json = ?,
              artifacts_json = ?,
              open_questions_json = ?,
              next_step = ?,
              body_markdown = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            input.title,
            input.goal,
            JSON.stringify(input.decisions ?? []),
            JSON.stringify(input.rejectedOptions ?? []),
            JSON.stringify(input.artifacts ?? []),
            JSON.stringify(input.openQuestions ?? []),
            input.nextStep ?? '',
            input.bodyMarkdown ?? '',
            now,
            checkpointId,
          );
      } else {
        this.db
          .prepare(`
            INSERT INTO checkpoints(
              id, thread_id, source, source_path, title, goal,
              decisions_json, rejected_json, artifacts_json, open_questions_json,
              next_step, body_markdown, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            checkpointId,
            threadId,
            source,
            input.sourcePath ?? null,
            input.title,
            input.goal,
            JSON.stringify(input.decisions ?? []),
            JSON.stringify(input.rejectedOptions ?? []),
            JSON.stringify(input.artifacts ?? []),
            JSON.stringify(input.openQuestions ?? []),
            input.nextStep ?? '',
            input.bodyMarkdown ?? '',
            now,
            now,
          );
      }
    });
    tx();

    if (input.continuedFrom) {
      const upstreamId = normalizeThreadId(input.continuedFrom);
      const upstreamExists = this.db
        .prepare('SELECT id FROM threads WHERE id = ?')
        .get(upstreamId);
      if (upstreamExists && upstreamId !== threadId) {
        this.linkThreads(upstreamId, threadId, 'continued_in', 'Linked via checkpoint');
      }
    }

    const searchBodyParts = [
      `Goal: ${input.goal}`,
      ...(input.decisions?.length ? [`Decisions: ${input.decisions.join('; ')}`] : []),
      ...(input.rejectedOptions?.length ? [`Rejected: ${input.rejectedOptions.join('; ')}`] : []),
      ...(input.artifacts?.length ? [`Artifacts: ${input.artifacts.join('; ')}`] : []),
      ...(input.openQuestions?.length ? [`Open questions: ${input.openQuestions.join('; ')}`] : []),
      ...(input.nextStep ? [`Next step: ${input.nextStep}`] : []),
      ...(input.bodyMarkdown ? [input.bodyMarkdown] : []),
    ];
    const chunks = chunkText(searchBodyParts.join('\n'));
    await this.indexDocuments(
      chunks.map((chunk) => ({
        threadId,
        docKind: 'checkpoint' as const,
        refId: checkpointId,
        turnIndex: null,
        title: input.title,
        content: chunk,
        tags: mergedTags.join(' '),
      })),
    );

    let thread = this.getThread(threadId)!;
    const checkpoint = mapCheckpointRow(
      this.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(checkpointId) as RawCheckpointRow,
    );

    let bridgePath: string | null = null;
    if (this.bridgeDir) {
      const mirrored = mirrorCheckpointToBridge(this.bridgeDir, thread, checkpoint);
      bridgePath = mirrored.fullPath;
      const nextMeta = { ...thread.metadata, bridgeBriefPath: mirrored.relativePath };
      this.db
        .prepare('UPDATE threads SET metadata_json = ? WHERE id = ?')
        .run(JSON.stringify(nextMeta), threadId);
      thread = this.getThread(threadId)!;
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }

    return { thread, checkpoint, bridgePath };
  }

  // ---------------------------------------------------------------------------
  // Lineage Graph
  // ---------------------------------------------------------------------------

  linkThreads(
    fromThreadIdRaw: string,
    toThreadIdRaw: string,
    relation: EdgeRelation,
    note = '',
  ): EdgeRecord {
    const fromId = normalizeThreadId(fromThreadIdRaw);
    const toId = normalizeThreadId(toThreadIdRaw);
    if (fromId === toId) {
      throw new Error('Cannot link a thread to itself.');
    }

    const fromExists = this.db.prepare('SELECT id FROM threads WHERE id = ?').get(fromId);
    const toExists = this.db.prepare('SELECT id FROM threads WHERE id = ?').get(toId);
    if (!fromExists) throw new Error(`Source thread not found: ${fromId}`);
    if (!toExists) throw new Error(`Target thread not found: ${toId}`);

    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO edges(from_thread_id, to_thread_id, relation, note, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(from_thread_id, to_thread_id, relation) DO UPDATE SET
          note = CASE WHEN excluded.note <> '' THEN excluded.note ELSE edges.note END
      `)
      .run(fromId, toId, relation, note, now);

    const row = this.db
      .prepare('SELECT * FROM edges WHERE from_thread_id = ? AND to_thread_id = ? AND relation = ?')
      .get(fromId, toId, relation) as RawEdgeRow;
    return mapEdgeRow(row);
  }

  getLineage(threadIdRaw: string): LineageItem[] {
    const threadId = normalizeThreadId(threadIdRaw);
    const rows = this.db
      .prepare(`
        SELECT e.*,
               t.id AS peer_id,
               t.harness AS peer_harness,
               t.thread_kind AS peer_kind,
               t.title AS peer_title,
               t.updated_at AS peer_updated_at,
               t.has_checkpoint AS peer_has_checkpoint,
               CASE WHEN e.to_thread_id = ? THEN 'upstream' ELSE 'downstream' END AS direction
        FROM edges e
        JOIN threads t
          ON t.id = CASE WHEN e.to_thread_id = ? THEN e.from_thread_id ELSE e.to_thread_id END
        WHERE e.from_thread_id = ? OR e.to_thread_id = ?
        ORDER BY e.created_at ASC
      `)
      .all(threadId, threadId, threadId, threadId) as Array<
      RawEdgeRow & {
        peer_id: string;
        peer_harness: string;
        peer_kind: ThreadKind;
        peer_title: string;
        peer_updated_at: string;
        peer_has_checkpoint: number;
        direction: 'upstream' | 'downstream';
      }
    >;

    return rows.map((r) => ({
      edge: mapEdgeRow(r),
      direction: r.direction,
      thread: {
        id: r.peer_id,
        harness: r.peer_harness,
        threadKind: r.peer_kind,
        title: r.peer_title,
        updatedAt: r.peer_updated_at,
        hasCheckpoint: r.peer_has_checkpoint === 1,
      },
    }));
  }

  private inferRoleLabel(harness: string, threadKind: ThreadKind, hasCheckpoint: boolean, idx: number, total: number): string {
    if (threadKind === 'brief') return 'Consensus';
    if (idx === 0 && total > 1) return 'Explore';
    if (harness === 'claude-chat') return 'Review';
    if (harness === 'chatgpt' || harness === 'gemini-mac') return idx === 0 ? 'Explore' : 'Refine';
    if (harness === 'cursor' || harness === 'claude-code' || harness === 'codex') return 'Build';
    if (harness === 'antigravity') return idx === total - 1 && total > 1 ? 'Verify' : 'Build';
    if (hasCheckpoint) return 'Checkpoint';
    return 'Thread';
  }

  getLineageChain(threadIdRaw: string): LineageChainNode[] {
    const current = this.getThread(threadIdRaw);
    if (!current) return [];

    const visited = new Set<string>([current.id]);
    const upstream: Array<Pick<ThreadRecord, 'id' | 'harness' | 'threadKind' | 'title' | 'updatedAt' | 'hasCheckpoint'>> = [];
    const downstream: Array<Pick<ThreadRecord, 'id' | 'harness' | 'threadKind' | 'title' | 'updatedAt' | 'hasCheckpoint'>> = [];

    // Walk up to 3 hops upstream
    let frontierUp = [current.id];
    for (let depth = 0; depth < 3 && frontierUp.length > 0; depth += 1) {
      const nextFrontier: string[] = [];
      for (const tid of frontierUp) {
        const items = this.getLineage(tid).filter((i) => i.direction === 'upstream');
        for (const item of items) {
          if (!visited.has(item.thread.id)) {
            visited.add(item.thread.id);
            upstream.unshift(item.thread);
            nextFrontier.push(item.thread.id);
          }
        }
      }
      frontierUp = nextFrontier;
    }

    // Walk up to 3 hops downstream
    let frontierDown = [current.id];
    for (let depth = 0; depth < 3 && frontierDown.length > 0; depth += 1) {
      const nextFrontier: string[] = [];
      for (const tid of frontierDown) {
        const items = this.getLineage(tid).filter((i) => i.direction === 'downstream');
        for (const item of items) {
          if (!visited.has(item.thread.id)) {
            visited.add(item.thread.id);
            downstream.push(item.thread);
            nextFrontier.push(item.thread.id);
          }
        }
      }
      frontierDown = nextFrontier;
    }

    const combined = [
      ...upstream,
      {
        id: current.id,
        harness: current.harness,
        threadKind: current.threadKind,
        title: current.title,
        updatedAt: current.updatedAt,
        hasCheckpoint: current.hasCheckpoint,
      },
      ...downstream,
    ];

    return combined.map((node, idx) => ({
      ...node,
      roleLabel: this.inferRoleLabel(node.harness, node.threadKind, node.hasCheckpoint, idx, combined.length),
      isCurrent: node.id === current.id,
    }));
  }

  private resolveProjectFilter(workspace?: string): { clause: string; params: unknown[] } | null {
    if (!workspace || workspace === 'all') return null;
    const custom = this.db
      .prepare('SELECT slug, name, query_hint FROM projects WHERE slug = ? OR LOWER(name) = LOWER(?)')
      .get(workspace, workspace) as { slug: string; name: string; query_hint: string } | undefined;

    if (custom) {
      const hint = (custom.query_hint || custom.name).trim().toLowerCase();
      if (hint) {
        const like = `%${hint.replace(/[\\%_]/g, '\\$&')}%`;
        return {
          clause: "(LOWER(t.workspace) = LOWER(?) OR LOWER(t.title) LIKE ? ESCAPE '\\' OR LOWER(t.tags_json) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(t.project_path, '')) LIKE ? ESCAPE '\\')",
          params: [custom.slug, like, like, like],
        };
      }
      return { clause: 'LOWER(t.workspace) = LOWER(?)', params: [custom.slug] };
    }

    return { clause: 'LOWER(t.workspace) = LOWER(?)', params: [workspace] };
  }

  private getThreadSnippetsBatch(threadIds: string[]): Map<string, string> {
    const map = new Map<string, string>();
    if (threadIds.length === 0) return map;
    const placeholders = threadIds.map(() => '?').join(',');

    // Prefer latest checkpoint goal/next_step
    const cpRows = this.db
      .prepare(`
        SELECT thread_id, goal, next_step
        FROM checkpoints
        WHERE thread_id IN (${placeholders})
        ORDER BY updated_at DESC
      `)
      .all(...threadIds) as Array<{ thread_id: string; goal: string; next_step: string }>;

    for (const r of cpRows) {
      if (!map.has(r.thread_id) && r.goal.trim()) {
        map.set(r.thread_id, makeSnippet(r.goal, '', 180));
      }
    }

    const remaining = threadIds.filter((id) => !map.has(id));
    if (remaining.length > 0) {
      const remPlaceholders = remaining.map(() => '?').join(',');
      const turnRows = this.db
        .prepare(`
          SELECT t.thread_id, t.content
          FROM turns t
          WHERE t.thread_id IN (${remPlaceholders})
            AND t.turn_index = (
              SELECT MIN(t2.turn_index) FROM turns t2 WHERE t2.thread_id = t.thread_id AND LENGTH(TRIM(t2.content)) > 0
            )
        `)
        .all(...remaining) as Array<{ thread_id: string; content: string }>;

      for (const r of turnRows) {
        if (!map.has(r.thread_id) && r.content.trim()) {
          map.set(r.thread_id, makeSnippet(r.content, '', 180));
        }
      }
    }

    return map;
  }

  // ---------------------------------------------------------------------------
  // Hybrid Search (FTS5 BM25 + sqlite-vec Cosine KNN merged via RRF)
  // ---------------------------------------------------------------------------

  async searchThreads(options: SearchThreadsOptions): Promise<SearchThreadHit[]> {
    const limit = Math.min(Math.max(options.limit ?? 8, 1), 100);
    const query = options.query.trim();

    if (!query) {
      const threads = this.listThreads({
        harness: options.harness,
        workspace: options.workspace,
        threadKind: options.threadKind,
        since: options.since,
        onlyCheckpointed: options.onlyCheckpointed,
        hasTurnsOnly: options.hasTurnsOnly,
        limit,
      });
      const snippets = this.getThreadSnippetsBatch(threads.map((t) => t.id));
      return threads.map((t) => ({
        threadId: t.id,
        braidUri: toBraidUri(t.id),
        title: t.title,
        harness: t.harness,
        threadKind: t.threadKind,
        workspace: t.workspace,
        updatedAt: t.updatedAt,
        turnCount: t.turnCount,
        hasCheckpoint: t.hasCheckpoint,
        projectPath: t.projectPath,
        deepLink: t.deepLink,
        tags: t.tags,
        snippet: snippets.get(t.id) ?? t.title,
        matchedKind: t.hasCheckpoint ? 'checkpoint' : 'turn',
        matchedTurnIndex: null,
        score: 1,
      }));
    }

    const filterClauses: string[] = [];
    const filterParams: unknown[] = [];

    const projFilter = this.resolveProjectFilter(options.workspace);
    if (projFilter) {
      filterClauses.push(projFilter.clause);
      filterParams.push(...projFilter.params);
    }
    if (options.harness) {
      filterClauses.push('t.harness = ?');
      filterParams.push(options.harness);
    }
    if (options.threadKind) {
      filterClauses.push('t.thread_kind = ?');
      filterParams.push(options.threadKind);
    }
    if (options.since) {
      filterClauses.push('t.updated_at >= ?');
      filterParams.push(options.since);
    }
    if (options.onlyCheckpointed) {
      filterClauses.push('t.has_checkpoint = 1');
    }
    if (options.hasTurnsOnly) {
      filterClauses.push('t.turn_count > 0');
    }

    const whereSql = filterClauses.length > 0 ? `AND ${filterClauses.join(' AND ')}` : '';

    // 1. Lexical FTS5 pass
    const ftsRanks = new Map<number, number>();
    const { andQuery, orQuery } = buildFtsQueries(query);

    const runFts = (ftsExpr: string): Array<{ doc_id: number }> => {
      try {
        return this.db
          .prepare(`
            SELECT d.id AS doc_id
            FROM search_fts f
            JOIN search_docs d ON d.id = f.rowid
            JOIN threads t ON t.id = d.thread_id
            WHERE search_fts MATCH ?
            ${whereSql}
            ORDER BY bm25(search_fts) ASC
            LIMIT 50
          `)
          .all(ftsExpr, ...filterParams) as Array<{ doc_id: number }>;
      } catch {
        return [];
      }
    };

    if (andQuery) {
      let ftsRows = runFts(andQuery);
      if (ftsRows.length < limit && orQuery) {
        const orRows = runFts(orQuery);
        const seen = new Set(ftsRows.map((r) => r.doc_id));
        for (const r of orRows) {
          if (!seen.has(r.doc_id)) {
            ftsRows.push(r);
            seen.add(r.doc_id);
          }
        }
      }
      ftsRows.forEach((r, idx) => ftsRanks.set(r.doc_id, idx + 1));
    }

    // 2. Semantic sqlite-vec KNN pass
    const vecRanks = new Map<number, number>();
    const totalDocsRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM search_docs').get() as {
      cnt: number;
    };

    if (totalDocsRow.cnt > 0) {
      const qVec = await this.embedder.embed(query);
      const knnLimit = Math.min(80, totalDocsRow.cnt);
      const rawKnn = this.db
        .prepare(`
          SELECT rowid AS doc_id, distance
          FROM search_vec
          WHERE embedding MATCH ? AND k = ?
          ORDER BY distance ASC
        `)
        .all(toVecBlob(qVec), knnLimit) as Array<{ doc_id: number; distance: number }>;

      if (rawKnn.length > 0) {
        const ids = rawKnn.map((r) => Number(r.doc_id));
        const placeholders = ids.map(() => '?').join(',');
        const allowedRows = this.db
          .prepare(`
            SELECT d.id AS doc_id
            FROM search_docs d
            JOIN threads t ON t.id = d.thread_id
            WHERE d.id IN (${placeholders})
            ${whereSql}
          `)
          .all(...ids, ...filterParams) as Array<{ doc_id: number }>;
        const allowed = new Set(allowedRows.map((r) => r.doc_id));

        let rank = 1;
        for (const row of rawKnn) {
          const docId = Number(row.doc_id);
          if (allowed.has(docId)) {
            vecRanks.set(docId, rank);
            rank += 1;
            if (rank > 50) break;
          }
        }
      }
    }

    const candidateIds = Array.from(new Set([...ftsRanks.keys(), ...vecRanks.keys()]));

    // 3. Load candidate metadata and compute RRF scores
    let docRows: Array<{
      doc_id: number;
      thread_id: string;
      doc_kind: 'turn' | 'checkpoint';
      turn_index: number | null;
      content: string;
      harness: string;
      thread_kind: ThreadKind;
      title: string;
      workspace: string;
      project_path: string | null;
      deep_link: string | null;
      turn_count: number;
      has_checkpoint: number;
      tags_json: string;
      updated_at: string;
    }> = [];

    if (candidateIds.length > 0) {
      const placeholders = candidateIds.map(() => '?').join(',');
      docRows = this.db
        .prepare(`
          SELECT d.id AS doc_id, d.thread_id, d.doc_kind, d.turn_index, d.content,
                 t.harness, t.thread_kind, t.title, t.workspace, t.project_path,
                 t.deep_link, t.turn_count, t.has_checkpoint, t.tags_json, t.updated_at
          FROM search_docs d
          JOIN threads t ON t.id = d.thread_id
          WHERE d.id IN (${placeholders})
        `)
        .all(...candidateIds) as typeof docRows;
    }

    // 4. Thread-level grouping (keep best chunk per thread)
    const bestByThread = new Map<string, SearchThreadHit>();
    const lowerQuery = query.toLowerCase();
    const queryWords = lowerQuery
      .replace(/[^a-z0-9_]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2 || /^\d+$/.test(t));

    const computeTitleBoost = (title: string): number => {
      const lowerTitle = title.toLowerCase();
      if (lowerTitle === lowerQuery) return 1.0;
      if (lowerTitle.includes(lowerQuery)) return 0.45;
      if (queryWords.length > 0 && queryWords.every((w) => lowerTitle.includes(w))) return 0.25;
      return 0;
    };

    for (const row of docRows) {
      const fRank = ftsRanks.get(row.doc_id);
      const vRank = vecRanks.get(row.doc_id);
      let score = 0;
      if (fRank !== undefined) score += 1 / (RRF_K + fRank);
      if (vRank !== undefined) score += 1 / (RRF_K + vRank);
      if (row.doc_kind === 'checkpoint') score *= CHECKPOINT_BOOST;
      score += computeTitleBoost(row.title);

      const existing = bestByThread.get(row.thread_id);
      if (!existing || score > existing.score) {
        bestByThread.set(row.thread_id, {
          threadId: row.thread_id,
          braidUri: toBraidUri(row.thread_id),
          title: row.title,
          harness: row.harness,
          threadKind: row.thread_kind,
          workspace: row.workspace,
          updatedAt: row.updated_at,
          turnCount: row.turn_count,
          hasCheckpoint: row.has_checkpoint === 1,
          projectPath: row.project_path,
          deepLink: row.deep_link,
          tags: safeJsonParse<string[]>(row.tags_json, []),
          snippet: makeSnippet(row.content, query),
          matchedKind: row.doc_kind,
          matchedTurnIndex: row.turn_index,
          score: Number(score.toFixed(6)),
        });
      }
    }

    // 5. Direct threads.title substring pass (guarantees named threads always surface at top!)
    const escapedLike = lowerQuery.replace(/[\\%_]/g, '\\$&');
    const titleWhere = filterClauses.length > 0 ? `AND ${filterClauses.join(' AND ')}` : '';
    const titleMatches = this.db
      .prepare(`
        SELECT t.*
        FROM threads t
        WHERE LOWER(t.title) LIKE ? ESCAPE '\\'
        ${titleWhere}
        ORDER BY t.updated_at DESC
        LIMIT 20
      `)
      .all(`%${escapedLike}%`, ...filterParams) as RawThreadRow[];

    for (const t of titleMatches) {
      const boost = computeTitleBoost(t.title);
      const existing = bestByThread.get(t.id);
      if (existing) {
        if (boost > 0 && existing.score < boost) {
          existing.score = Number((existing.score + boost).toFixed(6));
        }
      } else {
        bestByThread.set(t.id, {
          threadId: t.id,
          braidUri: toBraidUri(t.id),
          title: t.title,
          harness: t.harness,
          threadKind: t.thread_kind,
          workspace: t.workspace,
          updatedAt: t.updated_at,
          turnCount: t.turn_count,
          hasCheckpoint: t.has_checkpoint === 1,
          projectPath: t.project_path,
          deepLink: t.deep_link,
          tags: safeJsonParse<string[]>(t.tags_json, []),
          snippet: t.title,
          matchedKind: t.has_checkpoint === 1 ? 'checkpoint' : 'turn',
          matchedTurnIndex: null,
          score: Number((0.05 + boost).toFixed(6)),
        });
      }
    }

    const results = Array.from(bestByThread.values());
    if (options.sort === 'newest') {
      results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } else {
      results.sort((a, b) => b.score - a.score);
    }
    return results.slice(0, limit);
  }

  async searchInThread(threadIdRaw: string, query: string, limit = 6): Promise<InThreadHit[]> {
    const threadId = normalizeThreadId(threadIdRaw);
    const maxHits = Math.min(Math.max(limit, 1), 20);
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const ftsRanks = new Map<number, number>();
    const { andQuery, orQuery } = buildFtsQueries(cleanQuery);

    const runFts = (expr: string): Array<{ doc_id: number }> => {
      try {
        return this.db
          .prepare(`
            SELECT d.id AS doc_id
            FROM search_fts f
            JOIN search_docs d ON d.id = f.rowid
            WHERE search_fts MATCH ? AND d.thread_id = ? AND d.doc_kind = 'turn'
            ORDER BY bm25(search_fts) ASC
            LIMIT 30
          `)
          .all(expr, threadId) as Array<{ doc_id: number }>;
      } catch {
        return [];
      }
    };

    if (andQuery) {
      let rows = runFts(andQuery);
      if (rows.length < maxHits && orQuery) {
        const more = runFts(orQuery);
        const seen = new Set(rows.map((r) => r.doc_id));
        for (const r of more) {
          if (!seen.has(r.doc_id)) {
            rows.push(r);
            seen.add(r.doc_id);
          }
        }
      }
      rows.forEach((r, idx) => ftsRanks.set(r.doc_id, idx + 1));
    }

    const vecRanks = new Map<number, number>();
    const threadDocs = this.db
      .prepare("SELECT id FROM search_docs WHERE thread_id = ? AND doc_kind = 'turn'")
      .all(threadId) as Array<{ id: number }>;
    const threadDocIds = new Set(threadDocs.map((d) => d.id));

    if (threadDocIds.size > 0) {
      const totalDocs = (this.db.prepare('SELECT COUNT(*) AS cnt FROM search_docs').get() as { cnt: number }).cnt;
      const qVec = await this.embedder.embed(cleanQuery);
      const knn = this.db
        .prepare(`
          SELECT rowid AS doc_id, distance
          FROM search_vec
          WHERE embedding MATCH ? AND k = ?
          ORDER BY distance ASC
        `)
        .all(toVecBlob(qVec), Math.min(100, totalDocs)) as Array<{ doc_id: number; distance: number }>;

      let rank = 1;
      for (const r of knn) {
        const id = Number(r.doc_id);
        if (threadDocIds.has(id)) {
          vecRanks.set(id, rank);
          rank += 1;
          if (rank > 30) break;
        }
      }
    }

    const candidateIds = Array.from(new Set([...ftsRanks.keys(), ...vecRanks.keys()]));
    if (candidateIds.length === 0) return [];

    const placeholders = candidateIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(`
        SELECT d.id AS doc_id, d.turn_index, d.content, tr.role, tr.timestamp
        FROM search_docs d
        JOIN turns tr ON tr.id = CAST(d.ref_id AS INTEGER)
        WHERE d.id IN (${placeholders})
      `)
      .all(...candidateIds) as Array<{
      doc_id: number;
      turn_index: number;
      content: string;
      role: TurnRole;
      timestamp: string | null;
    }>;

    const bestByTurn = new Map<number, InThreadHit>();
    for (const row of rows) {
      let score = 0;
      const fr = ftsRanks.get(row.doc_id);
      const vr = vecRanks.get(row.doc_id);
      if (fr !== undefined) score += 1 / (RRF_K + fr);
      if (vr !== undefined) score += 1 / (RRF_K + vr);

      const prev = bestByTurn.get(row.turn_index);
      if (!prev || score > prev.score) {
        bestByTurn.set(row.turn_index, {
          turnIndex: row.turn_index,
          role: row.role,
          snippet: makeSnippet(row.content, cleanQuery, 300),
          timestamp: row.timestamp,
          score: Number(score.toFixed(6)),
        });
      }
    }

    return Array.from(bestByTurn.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, maxHits);
  }

  // ---------------------------------------------------------------------------
  // Deterministic 3-Branch Handoff (Zero Summarizer)
  // ---------------------------------------------------------------------------

  getHandoff(threadIdRaw: string, options: GetHandoffOptions = {}): HandoffResult {
    const threadId = normalizeThreadId(threadIdRaw);
    const thread = this.getThread(threadId);
    if (!thread) {
      throw new Error(`Thread not found: ${threadId}`);
    }

    const maxTokens = Math.min(Math.max(options.maxTokens ?? DEFAULT_HANDOFF_MAX_TOKENS, 400), 12000);
    const shouldRedact = options.redactSecrets ?? this.defaultRedactSecrets;
    const includeLineage = options.includeLineage ?? true;

    // Optional automatic lineage link
    if (options.linkFromCurrent) {
      let currentThreadId: string | null = null;
      if (options.linkFromCurrent.threadId) {
        const candidate = normalizeThreadId(options.linkFromCurrent.threadId);
        if (this.getThread(candidate)) currentThreadId = candidate;
      } else if (options.linkFromCurrent.harness && options.linkFromCurrent.externalId) {
        const found = this.db
          .prepare('SELECT id FROM threads WHERE harness = ? AND external_id = ?')
          .get(options.linkFromCurrent.harness, options.linkFromCurrent.externalId) as
          | { id: string }
          | undefined;
        if (found) currentThreadId = found.id;
      }

      if (currentThreadId && currentThreadId !== thread.id) {
        this.linkThreads(thread.id, currentThreadId, 'continued_in', 'Auto-linked on get_handoff');
      }
    }

    let redactedCount = 0;
    const maybeRedact = (value: string): string => {
      if (!shouldRedact) return value;
      const res = redactSecretsInText(value);
      redactedCount += res.count;
      return res.text;
    };

    const lineage = includeLineage ? this.getLineage(thread.id) : undefined;

    // Branch 1: Explicit checkpoint exists
    const latestCpRow = this.db
      .prepare('SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(thread.id) as RawCheckpointRow | undefined;

    if (latestCpRow) {
      const cp = mapCheckpointRow(latestCpRow);
      const safeCp: CheckpointRecord = {
        ...cp,
        goal: maybeRedact(cp.goal),
        decisions: cp.decisions.map(maybeRedact),
        rejectedOptions: cp.rejectedOptions.map(maybeRedact),
        artifacts: cp.artifacts.map(maybeRedact),
        openQuestions: cp.openQuestions.map(maybeRedact),
        nextStep: maybeRedact(cp.nextStep),
        bodyMarkdown: maybeRedact(cp.bodyMarkdown),
      };

      return {
        threadId: thread.id,
        braidUri: toBraidUri(thread.id),
        harness: thread.harness,
        threadKind: thread.threadKind,
        title: thread.title,
        workspace: thread.workspace,
        projectPath: thread.projectPath,
        deepLink: thread.deepLink,
        updatedAt: thread.updatedAt,
        totalTurns: thread.turnCount,
        mode: 'checkpoint',
        checkpoint: safeCp,
        drilldownHint:
          thread.turnCount > 0
            ? `Full verbatim transcript has ${thread.turnCount} turns. Use search_in_thread or get_turns to inspect exact quotes or middle turns.`
            : undefined,
        lineage,
        redactedSecretCount: redactedCount,
      };
    }

    // Load raw turns
    const rawTurns = (
      this.db
        .prepare('SELECT * FROM turns WHERE thread_id = ? ORDER BY turn_index ASC')
        .all(thread.id) as RawTurnRow[]
    ).map(mapTurnRow);

    const totalTokens = rawTurns.reduce((sum, t) => sum + t.tokenEstimate, 0);

    // Branch 2: Short raw thread -> return verbatim
    if (rawTurns.length <= SHORT_THREAD_MAX_TURNS && totalTokens <= maxTokens) {
      return {
        threadId: thread.id,
        braidUri: toBraidUri(thread.id),
        harness: thread.harness,
        threadKind: thread.threadKind,
        title: thread.title,
        workspace: thread.workspace,
        projectPath: thread.projectPath,
        deepLink: thread.deepLink,
        updatedAt: thread.updatedAt,
        totalTurns: rawTurns.length,
        mode: 'full_raw',
        turns: rawTurns.map((t) => ({
          turnIndex: t.turnIndex,
          role: t.role,
          content: maybeRedact(t.content),
          timestamp: t.timestamp,
        })),
        omittedTurnRange: null,
        lineage,
        redactedSecretCount: redactedCount,
      };
    }

    // Branch 3: Long raw thread -> opening turns + trailing turns within token cap
    const headCount = Math.min(2, rawTurns.length);
    const head = rawTurns.slice(0, headCount);
    let usedTokens = head.reduce((sum, t) => sum + t.tokenEstimate, 0);

    const tail: TurnRecord[] = [];
    for (let i = rawTurns.length - 1; i >= headCount; i -= 1) {
      const candidate = rawTurns[i];
      if (tail.length >= 2 && usedTokens + candidate.tokenEstimate > maxTokens) {
        break;
      }
      tail.unshift(candidate);
      usedTokens += candidate.tokenEstimate;
    }

    const firstOmittedIdx = head.length > 0 ? head[head.length - 1].turnIndex + 1 : 0;
    const lastOmittedIdx = tail.length > 0 ? tail[0].turnIndex - 1 : rawTurns.length - 1;
    const omittedTurnRange: [number, number] | null =
      firstOmittedIdx <= lastOmittedIdx ? [firstOmittedIdx, lastOmittedIdx] : null;

    const selected = [...head, ...tail];

    return {
      threadId: thread.id,
      braidUri: toBraidUri(thread.id),
      harness: thread.harness,
      threadKind: thread.threadKind,
      title: thread.title,
      workspace: thread.workspace,
      projectPath: thread.projectPath,
      deepLink: thread.deepLink,
      updatedAt: thread.updatedAt,
      totalTurns: rawTurns.length,
      mode: 'sliced_raw',
      turns: selected.map((t) => ({
        turnIndex: t.turnIndex,
        role: t.role,
        content: maybeRedact(t.content),
        timestamp: t.timestamp,
      })),
      omittedTurnRange,
      drilldownHint: omittedTurnRange
        ? `Omitted middle turns ${omittedTurnRange[0]}..${omittedTurnRange[1]} of ${rawTurns.length} total turns. Use search_in_thread("${thread.id}", "<query>") or get_turns("${thread.id}", start, end) to inspect them.`
        : undefined,
      lineage,
      redactedSecretCount: redactedCount,
    };
  }

  getTurns(
    threadIdRaw: string,
    startIndex: number,
    endIndex: number,
    options: { maxTokens?: number; redactSecrets?: boolean } = {},
  ): {
    threadId: string;
    totalTurns: number;
    turns: Array<Pick<TurnRecord, 'turnIndex' | 'role' | 'content' | 'timestamp'>>;
  } {
    const threadId = normalizeThreadId(threadIdRaw);
    const thread = this.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const safeStart = Math.max(0, Math.floor(startIndex));
    const safeEnd = Math.min(safeStart + MAX_TURNS_PER_FETCH - 1, Math.max(safeStart, Math.floor(endIndex)));
    const maxTokens = options.maxTokens ?? 8000;
    const shouldRedact = options.redactSecrets ?? this.defaultRedactSecrets;

    const rows = (
      this.db
        .prepare(
          'SELECT * FROM turns WHERE thread_id = ? AND turn_index >= ? AND turn_index <= ? ORDER BY turn_index ASC',
        )
        .all(threadId, safeStart, safeEnd) as RawTurnRow[]
    ).map(mapTurnRow);

    const out: Array<Pick<TurnRecord, 'turnIndex' | 'role' | 'content' | 'timestamp'>> = [];
    let tokens = 0;
    for (const row of rows) {
      if (out.length > 0 && tokens + row.tokenEstimate > maxTokens) break;
      out.push({
        turnIndex: row.turnIndex,
        role: row.role,
        content: shouldRedact ? redactSecretsInText(row.content).text : row.content,
        timestamp: row.timestamp,
      });
      tokens += row.tokenEstimate;
    }

    return {
      threadId: thread.id,
      totalTurns: thread.turnCount,
      turns: out,
    };
  }

  // ---------------------------------------------------------------------------
  // Read & Utility Queries
  // ---------------------------------------------------------------------------

  getThread(threadIdRaw: string): ThreadRecord | null {
    const threadId = normalizeThreadId(threadIdRaw);
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(threadId) as
      | RawThreadRow
      | undefined;
    return row ? mapThreadRow(row) : null;
  }

  getThreadByExternalId(harness: string, externalId: string): ThreadRecord | null {
    const row = this.db
      .prepare('SELECT * FROM threads WHERE harness = ? AND external_id = ?')
      .get(harness, externalId) as RawThreadRow | undefined;
    return row ? mapThreadRow(row) : null;
  }

  getThreadDetail(threadIdRaw: string): ThreadDetail | null {
    const thread = this.getThread(threadIdRaw);
    if (!thread) return null;

    const checkpoints = (
      this.db
        .prepare('SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY updated_at DESC')
        .all(thread.id) as RawCheckpointRow[]
    ).map(mapCheckpointRow);

    const turns = (
      this.db
        .prepare('SELECT * FROM turns WHERE thread_id = ? ORDER BY turn_index ASC')
        .all(thread.id) as RawTurnRow[]
    ).map(mapTurnRow);

    const lineage = this.getLineage(thread.id);
    return { thread, checkpoints, turns, lineage };
  }

  listThreads(
    filters: {
      harness?: string;
      workspace?: string;
      threadKind?: ThreadKind;
      since?: string;
      onlyCheckpointed?: boolean;
      hasTurnsOnly?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): ThreadRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const projFilter = this.resolveProjectFilter(filters.workspace);
    if (projFilter) {
      clauses.push(projFilter.clause);
      params.push(...projFilter.params);
    }
    if (filters.harness) {
      clauses.push('t.harness = ?');
      params.push(filters.harness);
    }
    if (filters.threadKind) {
      clauses.push('t.thread_kind = ?');
      params.push(filters.threadKind);
    }
    if (filters.since) {
      clauses.push('t.updated_at >= ?');
      params.push(filters.since);
    }
    if (filters.onlyCheckpointed) {
      clauses.push('t.has_checkpoint = 1');
    }
    if (filters.hasTurnsOnly) {
      clauses.push('t.turn_count > 0');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const rows = this.db
      .prepare(`SELECT t.* FROM threads t ${where} ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as RawThreadRow[];

    return rows.map(mapThreadRow);
  }

  // ---------------------------------------------------------------------------
  // Projects & Home Feed
  // ---------------------------------------------------------------------------

  listProjects(): ProjectRecord[] {
    const customRows = this.db
      .prepare('SELECT slug, name, query_hint, created_at FROM projects ORDER BY created_at ASC')
      .all() as Array<{ slug: string; name: string; query_hint: string; created_at: string }>;

    const result: ProjectRecord[] = [];
    const seenSlugs = new Set<string>();

    for (const row of customRows) {
      const slugLower = row.slug.toLowerCase();
      seenSlugs.add(slugLower);
      const filter = this.resolveProjectFilter(row.slug);
      const statsRow = filter
        ? (this.db
            .prepare(`
              SELECT COUNT(*) AS cnt,
                     SUM(CASE WHEN t.has_checkpoint = 1 THEN 1 ELSE 0 END) AS cps,
                     MAX(t.updated_at) AS last_upd
              FROM threads t
              WHERE ${filter.clause}
            `)
            .get(...filter.params) as { cnt: number; cps: number | null; last_upd: string | null })
        : { cnt: 0, cps: 0, last_upd: null };

      const roomRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM rooms WHERE LOWER(workspace) = LOWER(?)')
        .get(row.slug) as { cnt: number };

      result.push({
        slug: row.slug,
        name: row.name,
        queryHint: row.query_hint,
        source: 'custom',
        threadCount: statsRow.cnt ?? 0,
        checkpointCount: statsRow.cps ?? 0,
        roomCount: roomRow.cnt ?? 0,
        lastUpdatedAt: statsRow.last_upd ?? null,
        createdAt: row.created_at,
      });
    }

    // Auto-discover real workspaces from indexed threads (excluding 'default' and hidden noise)
    const wsRows = this.db
      .prepare(`
        SELECT workspace,
               COUNT(*) AS cnt,
               SUM(CASE WHEN has_checkpoint = 1 THEN 1 ELSE 0 END) AS cps,
               MAX(updated_at) AS last_upd,
               MIN(created_at) AS first_created
        FROM threads
        WHERE workspace IS NOT NULL
          AND TRIM(workspace) <> ''
          AND LOWER(workspace) <> 'default'
          AND workspace NOT LIKE '.%'
        GROUP BY workspace
        ORDER BY cnt DESC, last_upd DESC
        LIMIT 8
      `)
      .all() as Array<{
      workspace: string;
      cnt: number;
      cps: number | null;
      last_upd: string | null;
      first_created: string;
    }>;

    for (const ws of wsRows) {
      const slug = slugifyRoomName(ws.workspace);
      if (seenSlugs.has(slug) || seenSlugs.has(ws.workspace.toLowerCase())) continue;
      seenSlugs.add(slug);
      const roomRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM rooms WHERE LOWER(workspace) = LOWER(?)')
        .get(ws.workspace) as { cnt: number };
      result.push({
        slug: ws.workspace,
        name: ws.workspace,
        queryHint: '',
        source: 'workspace',
        threadCount: ws.cnt,
        checkpointCount: ws.cps ?? 0,
        roomCount: roomRow.cnt ?? 0,
        lastUpdatedAt: ws.last_upd,
        createdAt: ws.first_created,
      });
    }

    return result;
  }

  createProject(input: { name: string; queryHint?: string }): ProjectRecord {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Project name is required');
    const slug = slugifyRoomName(cleanName);
    const queryHint = (input.queryHint ?? cleanName).trim();
    const now = new Date().toISOString();

    this.db
      .prepare(`
        INSERT INTO projects(slug, name, query_hint, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(slug) DO UPDATE SET
          name = excluded.name,
          query_hint = excluded.query_hint
      `)
      .run(slug, cleanName, queryHint, now);

    return this.listProjects().find((p) => p.slug === slug)!;
  }

  deleteProject(slug: string): boolean {
    const info = this.db.prepare('DELETE FROM projects WHERE slug = ?').run(slug);
    return info.changes > 0;
  }

  updateThreadWorkspace(threadIdRaw: string, workspace: string): ThreadRecord | null {
    const threadId = normalizeThreadId(threadIdRaw);
    const existing = this.getThread(threadId);
    if (!existing) return null;
    const cleanWs = workspace.trim() || 'default';
    this.db.prepare('UPDATE threads SET workspace = ? WHERE id = ?').run(cleanWs, threadId);
    return this.getThread(threadId);
  }

  getHomeFeed(): HomeFeed {
    // 1. Pick best hero thread: prefer most recent thread with lineage OR checkpoint, fallback to newest thread
    const heroCandidate =
      (this.db
        .prepare(`
          SELECT t.*
          FROM threads t
          WHERE t.thread_kind <> 'task'
            AND (t.has_checkpoint = 1
             OR EXISTS (SELECT 1 FROM edges e WHERE e.from_thread_id = t.id OR e.to_thread_id = t.id))
          ORDER BY
            CASE WHEN EXISTS (SELECT 1 FROM edges e WHERE e.from_thread_id = t.id OR e.to_thread_id = t.id) THEN 1 ELSE 0 END DESC,
            t.updated_at DESC
          LIMIT 1
        `)
        .get() as RawThreadRow | undefined) ??
      (this.db
        .prepare("SELECT * FROM threads WHERE thread_kind <> 'task' ORDER BY updated_at DESC LIMIT 1")
        .get() as RawThreadRow | undefined);

    let hero: HomeFeed['hero'] = null;
    if (heroCandidate) {
      const thread = mapThreadRow(heroCandidate);
      const cpRow = this.db
        .prepare('SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(thread.id) as RawCheckpointRow | undefined;
      const checkpoint = cpRow ? mapCheckpointRow(cpRow) : null;
      const snippets = this.getThreadSnippetsBatch([thread.id]);
      const lineageChain = this.getLineageChain(thread.id);
      hero = {
        thread,
        braidUri: toBraidUri(thread.id),
        checkpoint,
        snippet: checkpoint?.nextStep || checkpoint?.goal || snippets.get(thread.id) || '',
        lineageChain,
      };
    }

    // 2. Unified recent activity feed (rooms + recent threads)
    const recentRooms = this.listRooms({ limit: 6 });
    const roomConsensusIds = new Set(
      recentRooms.map((r) => r.consensusThreadId).filter((id): id is string => Boolean(id)),
    );

    const recentThreads = this.listThreads({ limit: 20 }).filter(
      (t) => t.threadKind !== 'task' && !roomConsensusIds.has(t.id),
    );
    const threadSnippets = this.getThreadSnippetsBatch(recentThreads.map((t) => t.id));

    const activity: HomeActivityItem[] = [
      ...recentRooms.map((r) => ({
        kind: 'room' as const,
        id: r.id,
        slug: r.slug,
        title: r.title,
        subtitle:
          r.status === 'converged'
            ? 'Consensus brief'
            : r.status === 'debating'
              ? 'Live debate'
              : `Shared room · ${r.postCount} posts`,
        harnesses: r.participants.length > 0 ? r.participants : ['claude-code', 'codex'],
        workspace: r.workspace,
        hasCheckpoint: Boolean(r.consensusThreadId),
        status: r.status,
        updatedAt: r.updatedAt,
      })),
      ...recentThreads.map((t) => ({
        kind: 'thread' as const,
        id: t.id,
        title: t.title,
        subtitle: t.hasCheckpoint
          ? 'Checkpoint'
          : threadSnippets.get(t.id)?.slice(0, 72) || `${t.turnCount} turns`,
        harnesses: [t.harness],
        workspace: t.workspace,
        hasCheckpoint: t.hasCheckpoint,
        updatedAt: t.updatedAt,
      })),
    ]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 12);

    return {
      hero,
      recentActivity: activity,
      projects: this.listProjects(),
    };
  }

  getStats(): BraidStats {
    const totals = this.db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM threads) AS totalThreads,
          (SELECT COUNT(*) FROM turns) AS totalTurns,
          (SELECT COUNT(*) FROM checkpoints) AS totalCheckpoints,
          (SELECT COUNT(*) FROM threads WHERE thread_kind = 'task') AS totalRoutines,
          (SELECT COUNT(*) FROM relays) AS totalRelays,
          (SELECT COUNT(*) FROM edges) AS totalEdges
      `)
      .get() as {
      totalThreads: number;
      totalTurns: number;
      totalCheckpoints: number;
      totalRoutines: number;
      totalRelays: number;
      totalEdges: number;
    };

    const byHarness = this.db
      .prepare(`
        SELECT
          harness,
          COUNT(*) AS threads,
          SUM(CASE WHEN thread_kind = 'chat' AND turn_count > 0 THEN 1 ELSE 0 END) AS conversations,
          SUM(CASE WHEN has_checkpoint = 1 THEN 1 ELSE 0 END) AS checkpoints,
          SUM(CASE WHEN thread_kind = 'task' THEN 1 ELSE 0 END) AS routines,
          MAX(updated_at) AS lastUpdatedAt
        FROM threads
        GROUP BY harness
        ORDER BY threads DESC
      `)
      .all() as Array<{
      harness: string;
      threads: number;
      conversations: number;
      checkpoints: number;
      routines: number;
      lastUpdatedAt: string | null;
    }>;

    return { ...totals, byHarness };
  }

  getCursor(sourcePath: string): IngestionCursor | null {
    const row = this.db
      .prepare('SELECT * FROM ingestion_cursors WHERE source_path = ?')
      .get(sourcePath) as
      | {
          source_path: string;
          adapter_id: string;
          file_size: number;
          byte_offset: number;
          mtime_ms: number;
          content_hash: string | null;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      sourcePath: row.source_path,
      adapterId: row.adapter_id,
      fileSize: row.file_size,
      byteOffset: row.byte_offset,
      mtimeMs: row.mtime_ms,
      contentHash: row.content_hash,
      updatedAt: row.updated_at,
    };
  }

  setCursor(cursor: IngestionCursor): void {
    this.db
      .prepare(`
        INSERT INTO ingestion_cursors(source_path, adapter_id, file_size, byte_offset, mtime_ms, content_hash, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_path) DO UPDATE SET
          adapter_id = excluded.adapter_id,
          file_size = excluded.file_size,
          byte_offset = excluded.byte_offset,
          mtime_ms = excluded.mtime_ms,
          content_hash = excluded.content_hash,
          updated_at = excluded.updated_at
      `)
      .run(
        cursor.sourcePath,
        cursor.adapterId,
        cursor.fileSize,
        cursor.byteOffset,
        cursor.mtimeMs,
        cursor.contentHash,
        cursor.updatedAt,
      );
  }

  // ---------------------------------------------------------------------------
  // Collaboration Rooms (Shared Whiteboard & Multi-Harness Debate)
  // ---------------------------------------------------------------------------

  createOrGetRoom(input: CreateRoomInput): RoomRecord {
    const slug = slugifyRoomName(input.slug || input.title);
    const existing = this.getRoom(slug);
    if (existing) return existing;

    const id = `r_${ulid()}`;
    const now = new Date().toISOString();
    const workspace = input.workspace ?? 'default';
    const participants = Array.from(new Set(input.participants ?? []));

    this.db
      .prepare(`
        INSERT INTO rooms(id, slug, title, topic, workspace, status, participants_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)
      `)
      .run(id, slug, input.title.trim() || slug, input.topic.trim() || input.title.trim(), workspace, JSON.stringify(participants), now, now);

    const room = this.getRoom(id)!;
    if (this.bridgeDir) {
      mirrorRoomToBridge(this.bridgeDir, room, []);
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }
    return room;
  }

  getRoom(slugOrIdRaw: string): RoomRecord | null {
    const ref = normalizeRoomRef(slugOrIdRaw);
    const row = this.db
      .prepare(`
        SELECT r.*, (SELECT COUNT(*) FROM room_posts p WHERE p.room_id = r.id) AS post_count
        FROM rooms r
        WHERE r.id = ? OR r.slug = ?
      `)
      .get(ref, slugifyRoomName(ref)) as RawRoomRow | undefined;
    return row ? mapRoomRow(row) : null;
  }

  listRooms(filters: { workspace?: string; status?: RoomStatus; limit?: number } = {}): RoomRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.workspace && filters.workspace !== 'all') {
      clauses.push('r.workspace = ?');
      params.push(filters.workspace);
    }
    if (filters.status) {
      clauses.push('r.status = ?');
      params.push(filters.status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);

    const rows = this.db
      .prepare(`
        SELECT r.*, (SELECT COUNT(*) FROM room_posts p WHERE p.room_id = r.id) AS post_count
        FROM rooms r
        ${where}
        ORDER BY r.updated_at DESC
        LIMIT ?
      `)
      .all(...params, limit) as RawRoomRow[];

    return rows.map((r) => mapRoomRow(r));
  }

  getRoomDetail(slugOrIdRaw: string, sinceSeq = 0): RoomDetail | null {
    const room = this.getRoom(slugOrIdRaw);
    if (!room) return null;

    const postRows = this.db
      .prepare('SELECT * FROM room_posts WHERE room_id = ? AND seq > ? ORDER BY seq ASC')
      .all(room.id, Math.max(0, Math.floor(sinceSeq))) as RawRoomPostRow[];

    const bridgeRoomPath = this.bridgeDir
      ? `${this.bridgeDir}/rooms/${room.slug}.md`
      : null;

    return {
      room,
      posts: postRows.map(mapRoomPostRow),
      bridgeRoomPath,
    };
  }

  postToRoom(input: PostToRoomInput): {
    room: RoomRecord;
    post: RoomPostRecord;
    bridgeRoomPath: string | null;
  } {
    const content = input.content.trim();
    if (!content) {
      throw new Error('Room post content cannot be empty.');
    }

    // Deduplicate inbox-file posts if the exact same sourcePath was already ingested
    if (input.sourcePath) {
      const existingPost = this.db
        .prepare('SELECT * FROM room_posts WHERE source_path = ?')
        .get(input.sourcePath) as RawRoomPostRow | undefined;
      if (existingPost) {
        const existingRoom = this.getRoom(existingPost.room_id)!;
        return {
          room: existingRoom,
          post: mapRoomPostRow(existingPost),
          bridgeRoomPath: this.bridgeDir ? `${this.bridgeDir}/rooms/${existingRoom.slug}.md` : null,
        };
      }
    }

    const ref = normalizeRoomRef(input.room);
    let room = this.getRoom(ref);
    if (!room) {
      const slug = slugifyRoomName(ref);
      room = this.createOrGetRoom({
        slug,
        title: input.title?.trim() || ref.replace(/[-_]+/g, ' '),
        topic: input.topic?.trim() || input.title?.trim() || content.slice(0, 240),
        workspace: input.workspace,
        participants: [input.authorHarness],
      });
    }

    const now = new Date().toISOString();
    const postKind: RoomPostKind = input.postKind ?? 'post';
    const nextParticipants = Array.from(new Set([...room.participants, input.authorHarness]));

    let insertedPostId = 0;
    const tx = this.db.transaction(() => {
      const maxSeqRow = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM room_posts WHERE room_id = ?')
        .get(room!.id) as { max_seq: number };
      const nextSeq = maxSeqRow.max_seq + 1;

      const info = this.db
        .prepare(`
          INSERT INTO room_posts(
            room_id, seq, author_harness, post_kind, round_number, reply_to_seq, content, source_path, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          room!.id,
          nextSeq,
          input.authorHarness,
          postKind,
          input.roundNumber ?? null,
          input.replyToSeq ?? null,
          content,
          input.sourcePath ?? null,
          now,
        );
      insertedPostId = Number(info.lastInsertRowid);

      this.db
        .prepare('UPDATE rooms SET participants_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(nextParticipants), now, room!.id);
    });
    tx();

    const updatedRoom = this.getRoom(room.id)!;
    const post = mapRoomPostRow(
      this.db.prepare('SELECT * FROM room_posts WHERE id = ?').get(insertedPostId) as RawRoomPostRow,
    );

    let bridgeRoomPath: string | null = null;
    if (this.bridgeDir) {
      const allPosts = (
        this.db
          .prepare('SELECT * FROM room_posts WHERE room_id = ? ORDER BY seq ASC')
          .all(updatedRoom.id) as RawRoomPostRow[]
      ).map(mapRoomPostRow);
      bridgeRoomPath = mirrorRoomToBridge(this.bridgeDir, updatedRoom, allPosts);
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }

    return { room: updatedRoom, post, bridgeRoomPath };
  }

  updateRoomStatus(
    slugOrIdRaw: string,
    status: RoomStatus,
    consensusThreadId?: string | null,
  ): RoomRecord {
    const room = this.getRoom(slugOrIdRaw);
    if (!room) throw new Error(`Room not found: ${slugOrIdRaw}`);

    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE rooms SET
          status = ?,
          consensus_thread_id = COALESCE(?, consensus_thread_id),
          updated_at = ?
        WHERE id = ?
      `)
      .run(status, consensusThreadId ?? null, now, room.id);

    const updated = this.getRoom(room.id)!;
    if (this.bridgeDir) {
      const allPosts = (
        this.db
          .prepare('SELECT * FROM room_posts WHERE room_id = ? ORDER BY seq ASC')
          .all(updated.id) as RawRoomPostRow[]
      ).map(mapRoomPostRow);
      mirrorRoomToBridge(this.bridgeDir, updated, allPosts);
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }
    return updated;
  }

  async promoteRoomToCheckpoint(
    slugOrIdRaw: string,
    options: {
      title?: string;
      goal?: string;
      decisions?: string[];
      rejectedOptions?: string[];
      openQuestions?: string[];
      nextStep?: string;
      bodyMarkdown?: string;
      harness?: string;
    } = {},
  ): Promise<{ room: RoomRecord; thread: ThreadRecord; checkpoint: CheckpointRecord; bridgePath: string | null }> {
    const detail = this.getRoomDetail(slugOrIdRaw);
    if (!detail) throw new Error(`Room not found: ${slugOrIdRaw}`);

    const latestSynthesis = [...detail.posts]
      .reverse()
      .find((p) => p.postKind === 'synthesis');

    const transcriptMd = detail.posts
      .map((p) => `### #${p.seq} · ${p.authorHarness} (${p.postKind})\n${p.content}`)
      .join('\n\n');

    const cpResult = await this.createCheckpoint({
      title: options.title?.trim() || `Room Consensus: ${detail.room.title}`,
      goal: options.goal?.trim() || detail.room.topic,
      decisions: options.decisions ?? [],
      rejectedOptions: options.rejectedOptions ?? [],
      openQuestions: options.openQuestions ?? [],
      nextStep: options.nextStep ?? 'Continue implementation in your coding harness.',
      bodyMarkdown:
        options.bodyMarkdown ??
        (latestSynthesis ? `${latestSynthesis.content}\n\n---\n\n${transcriptMd}` : transcriptMd),
      harness: options.harness ?? (detail.room.participants[0] || 'braid-room'),
      threadKind: 'brief',
      workspace: detail.room.workspace,
      tags: ['room', detail.room.slug, ...detail.room.participants],
      externalId: `room:${detail.room.slug}`,
      metadata: {
        room_id: detail.room.id,
        room_slug: detail.room.slug,
        participants: detail.room.participants,
      },
    });

    const updatedRoom = this.updateRoomStatus(detail.room.id, 'converged', cpResult.thread.id);
    return { room: updatedRoom, ...cpResult };
  }

  deleteRoom(slugOrIdRaw: string): boolean {
    const room = this.getRoom(slugOrIdRaw);
    if (!room) return false;

    this.db.prepare('DELETE FROM rooms WHERE id = ?').run(room.id);

    if (this.bridgeDir) {
      const roomFile = path.join(this.bridgeDir, 'rooms', `${room.slug}.md`);
      try {
        if (fs.existsSync(roomFile)) fs.unlinkSync(roomFile);
      } catch {
        // ignore cleanup failure
      }
      regenerateBridgeIndex(this.bridgeDir, this.listThreads({ limit: 100 }), this.listRooms({ limit: 30 }));
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // Autonomous Cross-Harness Relays (Design → Build → Test → Review → Sign-off)
  // ---------------------------------------------------------------------------

  private mapRelayRow(
    row: {
      id: string;
      slug: string;
      title: string;
      objective: string;
      repo_path: string;
      verify_command: string;
      workspace: string;
      stages_json: string;
      max_cycles: number;
      current_cycle: number;
      current_stage_index: number;
      status: string;
      listen_for_checkpoints: number;
      auto_checkpoint_on_approve: number;
      signoff_thread_id: string | null;
      created_at: string;
      updated_at: string;
    },
    turnCount: number,
  ): RelayRecord {
    return {
      id: row.id,
      slug: row.slug,
      relayUri: toRelayUri(row.slug),
      title: row.title,
      objective: row.objective,
      repoPath: row.repo_path,
      verifyCommand: row.verify_command ?? '',
      workspace: row.workspace,
      stages: this.hydrateRelayStages(safeJsonParse<RelayStageConfig[]>(row.stages_json, [])),
      maxCycles: row.max_cycles,
      currentCycle: row.current_cycle,
      currentStageIndex: row.current_stage_index,
      status: row.status as RelayStatus,
      listenForCheckpoints: row.listen_for_checkpoints === 1,
      autoCheckpointOnApprove: row.auto_checkpoint_on_approve === 1,
      signoffThreadId: row.signoff_thread_id,
      turnCount,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapRelayTurnRow(row: {
    id: number;
    relay_id: string;
    seq: number;
    cycle_number: number;
    stage_index: number | null;
    stage_name: string;
    author_harness: string;
    role: string;
    kind: string;
    verdict: string | null;
    content: string;
    git_diff_stat: string | null;
    files_changed_json: string;
    verify_exit_code: number | null;
    verify_output: string | null;
    duration_ms: number | null;
    created_at: string;
  }): RelayTurnRecord {
    return {
      id: row.id,
      relayId: row.relay_id,
      seq: row.seq,
      cycleNumber: row.cycle_number,
      stageIndex: row.stage_index,
      stageName: row.stage_name,
      authorHarness: row.author_harness,
      role: row.role as RelayStageRole | 'user' | 'system',
      kind: row.kind as RelayTurnKind,
      verdict: (row.verdict as RelayVerdict) ?? null,
      content: row.content,
      gitDiffStat: row.git_diff_stat,
      filesChanged: safeJsonParse<string[]>(row.files_changed_json, []),
      verifyExitCode: row.verify_exit_code,
      verifyOutput: row.verify_output,
      durationMs: row.duration_ms,
      createdAt: row.created_at,
    };
  }

  private hydrateRelayStages(stages: RelayStageConfig[]): RelayStageConfig[] {
    return stages.map((s) => {
      if (!s.threadId) return s;
      const t = this.getThread(s.threadId);
      if (!t) return s;
      return {
        ...s,
        threadId: t.id,
        threadTitle: t.title,
        threadHarness: t.harness,
      };
    });
  }

  private normalizeRelayStages(
    stages: Array<Omit<RelayStageConfig, 'id' | 'order'> & { id?: string; order?: number }>,
  ): RelayStageConfig[] {
    return stages.map((s, idx) => {
      const harness = s.harness.trim();
      const rawThreadId = s.threadId ? normalizeThreadId(s.threadId) : null;
      const linked = rawThreadId ? this.getThread(rawThreadId) : null;
      const canResume = Boolean(linked && linked.externalId && linked.harness === harness);
      return {
        id: s.id?.trim() || `st_${idx + 1}`,
        order: idx,
        name: s.name?.trim() || `Stage ${idx + 1}`,
        harness,
        role: s.role,
        access: s.access ?? (s.role === 'reviewer' || s.role === 'architect' ? 'read-only' : 'write'),
        runOnce: Boolean(s.runOnce),
        instructions: s.instructions?.trim() || '',
        threadId: linked ? linked.id : rawThreadId,
        threadTitle: linked ? linked.title : (s.threadTitle ?? null),
        threadHarness: linked ? linked.harness : (s.threadHarness ?? null),
        resumeSession:
          s.resumeSession !== undefined ? Boolean(s.resumeSession) : canResume,
      };
    });
  }

  private syncRelayLineageEdges(relayTitle: string, stages: RelayStageConfig[]): void {
    const linkedIds = Array.from(
      new Set(stages.map((s) => s.threadId).filter((id): id is string => Boolean(id))),
    );
    if (linkedIds.length < 2) return;
    for (let i = 0; i < linkedIds.length; i += 1) {
      for (let j = i + 1; j < linkedIds.length; j += 1) {
        try {
          this.linkThreads(
            linkedIds[i],
            linkedIds[j],
            'collaborates_with',
            `Linked in Braid Relay: ${relayTitle}`,
          );
        } catch {
          // Ignore if a thread was deleted or already linked
        }
      }
    }
  }

  createRelay(input: CreateRelayInput): RelayRecord {
    const title = input.title.trim();
    const objective = input.objective.trim() || title;
    const repoPath = input.repoPath.trim();
    if (!title) throw new Error('Relay title is required.');
    if (!repoPath) throw new Error('Repository path (repoPath) is required.');
    if (!Array.isArray(input.stages) || input.stages.length === 0) {
      throw new Error('At least one relay stage is required.');
    }

    const baseSlug = slugifyRelayName(input.slug ?? title);
    let slug = baseSlug;
    let suffix = 2;
    while (this.db.prepare('SELECT id FROM relays WHERE slug = ?').get(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const normalizedStages = this.normalizeRelayStages(input.stages);

    const id = `rl_${ulid()}`;
    const now = new Date().toISOString();
    const maxCycles = Math.min(Math.max(Math.floor(input.maxCycles ?? 5), 1), 10);

    this.db
      .prepare(`
        INSERT INTO relays(
          id, slug, title, objective, repo_path, verify_command, workspace,
          stages_json, max_cycles, current_cycle, current_stage_index, status,
          listen_for_checkpoints, auto_checkpoint_on_approve, signoff_thread_id,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'idle', ?, ?, NULL, ?, ?)
      `)
      .run(
        id,
        slug,
        title,
        objective,
        repoPath,
        input.verifyCommand?.trim() ?? '',
        input.workspace?.trim() || 'default',
        JSON.stringify(normalizedStages),
        maxCycles,
        input.listenForCheckpoints === false ? 0 : 1,
        input.autoCheckpointOnApprove === false ? 0 : 1,
        now,
        now,
      );

    this.syncRelayLineageEdges(title, normalizedStages);
    return this.getRelay(id)!;
  }

  getRelay(slugOrIdRaw: string): RelayRecord | null {
    const ref = normalizeRelayRef(slugOrIdRaw);
    const row = this.db
      .prepare('SELECT * FROM relays WHERE id = ? OR slug = ?')
      .get(ref, ref) as
      | {
          id: string;
          slug: string;
          title: string;
          objective: string;
          repo_path: string;
          verify_command: string;
          workspace: string;
          stages_json: string;
          max_cycles: number;
          current_cycle: number;
          current_stage_index: number;
          status: string;
          listen_for_checkpoints: number;
          auto_checkpoint_on_approve: number;
          signoff_thread_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM relay_turns WHERE relay_id = ?')
      .get(row.id) as { cnt: number };
    return this.mapRelayRow(row, countRow.cnt);
  }

  listRelays(filters: { workspace?: string; status?: RelayStatus; limit?: number } = {}): RelayRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.workspace && filters.workspace !== 'all') {
      clauses.push('LOWER(r.workspace) = LOWER(?)');
      params.push(filters.workspace);
    }
    if (filters.status) {
      clauses.push('r.status = ?');
      params.push(filters.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);

    const rows = this.db
      .prepare(`
        SELECT r.*, (SELECT COUNT(*) FROM relay_turns t WHERE t.relay_id = r.id) AS turn_count
        FROM relays r
        ${where}
        ORDER BY r.updated_at DESC
        LIMIT ?
      `)
      .all(...params, limit) as Array<{
      id: string;
      slug: string;
      title: string;
      objective: string;
      repo_path: string;
      verify_command: string;
      workspace: string;
      stages_json: string;
      max_cycles: number;
      current_cycle: number;
      current_stage_index: number;
      status: string;
      listen_for_checkpoints: number;
      auto_checkpoint_on_approve: number;
      signoff_thread_id: string | null;
      created_at: string;
      updated_at: string;
      turn_count: number;
    }>;

    return rows.map((r) => this.mapRelayRow(r, r.turn_count));
  }

  getRelayDetail(slugOrIdRaw: string, sinceSeq = 0): RelayDetail | null {
    const relay = this.getRelay(slugOrIdRaw);
    if (!relay) return null;

    const rows = this.db
      .prepare('SELECT * FROM relay_turns WHERE relay_id = ? AND seq > ? ORDER BY seq ASC')
      .all(relay.id, sinceSeq) as Array<{
      id: number;
      relay_id: string;
      seq: number;
      cycle_number: number;
      stage_index: number | null;
      stage_name: string;
      author_harness: string;
      role: string;
      kind: string;
      verdict: string | null;
      content: string;
      git_diff_stat: string | null;
      files_changed_json: string;
      verify_exit_code: number | null;
      verify_output: string | null;
      duration_ms: number | null;
      created_at: string;
    }>;

    return {
      relay,
      turns: rows.map((r) => this.mapRelayTurnRow(r)),
    };
  }

  updateRelay(
    slugOrIdRaw: string,
    patch: Partial<{
      title: string;
      objective: string;
      repoPath: string;
      verifyCommand: string;
      workspace: string;
      stages: RelayStageConfig[];
      maxCycles: number;
      currentCycle: number;
      currentStageIndex: number;
      status: RelayStatus;
      listenForCheckpoints: boolean;
      autoCheckpointOnApprove: boolean;
      signoffThreadId: string | null;
    }>,
  ): RelayRecord {
    const existing = this.getRelay(slugOrIdRaw);
    if (!existing) throw new Error(`Relay not found: ${slugOrIdRaw}`);

    const now = new Date().toISOString();
    const nextStages = patch.stages
      ? this.normalizeRelayStages(patch.stages)
      : existing.stages;
    const nextMaxCycles =
      patch.maxCycles !== undefined
        ? Math.min(Math.max(Math.floor(patch.maxCycles), 1), 10)
        : existing.maxCycles;

    this.db
      .prepare(`
        UPDATE relays SET
          title = ?,
          objective = ?,
          repo_path = ?,
          verify_command = ?,
          workspace = ?,
          stages_json = ?,
          max_cycles = ?,
          current_cycle = ?,
          current_stage_index = ?,
          status = ?,
          listen_for_checkpoints = ?,
          auto_checkpoint_on_approve = ?,
          signoff_thread_id = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.title?.trim() || existing.title,
        patch.objective?.trim() || existing.objective,
        patch.repoPath?.trim() || existing.repoPath,
        patch.verifyCommand !== undefined ? patch.verifyCommand.trim() : existing.verifyCommand,
        patch.workspace?.trim() || existing.workspace,
        JSON.stringify(nextStages),
        nextMaxCycles,
        patch.currentCycle ?? existing.currentCycle,
        patch.currentStageIndex ?? existing.currentStageIndex,
        patch.status ?? existing.status,
        (patch.listenForCheckpoints ?? existing.listenForCheckpoints) ? 1 : 0,
        (patch.autoCheckpointOnApprove ?? existing.autoCheckpointOnApprove) ? 1 : 0,
        patch.signoffThreadId !== undefined ? patch.signoffThreadId : existing.signoffThreadId,
        now,
        existing.id,
      );

    if (patch.stages) {
      this.syncRelayLineageEdges(patch.title?.trim() || existing.title, nextStages);
    }
    return this.getRelay(existing.id)!;
  }

  appendRelayTurn(input: AppendRelayTurnInput): { relay: RelayRecord; turn: RelayTurnRecord } {
    const relay = this.getRelay(input.relay);
    if (!relay) throw new Error(`Relay not found: ${input.relay}`);
    const content = input.content.trim();
    if (!content) throw new Error('Relay turn content cannot be empty.');

    const now = new Date().toISOString();
    let insertedId = 0;

    const tx = this.db.transaction(() => {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM relay_turns WHERE relay_id = ?')
        .get(relay.id) as { max_seq: number };
      const nextSeq = maxRow.max_seq + 1;

      const info = this.db
        .prepare(`
          INSERT INTO relay_turns(
            relay_id, seq, cycle_number, stage_index, stage_name, author_harness,
            role, kind, verdict, content, git_diff_stat, files_changed_json,
            verify_exit_code, verify_output, duration_ms, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          relay.id,
          nextSeq,
          input.cycleNumber ?? relay.currentCycle,
          input.stageIndex ?? null,
          input.stageName ?? '',
          input.authorHarness.trim() || 'user',
          input.role ?? 'user',
          input.kind ?? 'steer',
          input.verdict ?? null,
          content,
          input.gitDiffStat ?? null,
          JSON.stringify(input.filesChanged ?? []),
          input.verifyExitCode ?? null,
          input.verifyOutput ?? null,
          input.durationMs ?? null,
          now,
        );
      insertedId = Number(info.lastInsertRowid);
      this.db.prepare('UPDATE relays SET updated_at = ? WHERE id = ?').run(now, relay.id);
    });
    tx();

    const updatedRelay = this.getRelay(relay.id)!;
    const turnRow = this.db.prepare('SELECT * FROM relay_turns WHERE id = ?').get(insertedId) as {
      id: number;
      relay_id: string;
      seq: number;
      cycle_number: number;
      stage_index: number | null;
      stage_name: string;
      author_harness: string;
      role: string;
      kind: string;
      verdict: string | null;
      content: string;
      git_diff_stat: string | null;
      files_changed_json: string;
      verify_exit_code: number | null;
      verify_output: string | null;
      duration_ms: number | null;
      created_at: string;
    };

    return { relay: updatedRelay, turn: this.mapRelayTurnRow(turnRow) };
  }

  findListeningRelaysForCheckpoint(criteria: {
    threadId?: string | null;
    projectPath?: string | null;
    tags?: string[];
    workspace?: string;
  }): RelayRecord[] {
    const all = this.listRelays({ limit: 50 }).filter(
      (r) => r.listenForCheckpoints && r.status !== 'approved' && r.status !== 'running',
    );
    const normThreadId = criteria.threadId ? normalizeThreadId(criteria.threadId) : null;
    const normProject = criteria.projectPath ? path.resolve(criteria.projectPath) : null;
    const tagSet = new Set((criteria.tags ?? []).map((t) => t.toLowerCase()));

    return all.filter((r) => {
      if (normThreadId && r.stages.some((s) => s.threadId === normThreadId)) return true;
      if (tagSet.has(`relay:${r.slug}`) || tagSet.has(r.slug)) return true;
      if (normProject && r.repoPath) {
        const normRepo = path.resolve(r.repoPath);
        if (normProject === normRepo || normProject.startsWith(`${normRepo}${path.sep}`)) {
          return true;
        }
      }
      return false;
    });
  }

  async promoteRelayToCheckpoint(
    slugOrIdRaw: string,
    overrides: { title?: string; nextStep?: string } = {},
  ): Promise<{
    relay: RelayRecord;
    thread: ThreadRecord;
    checkpoint: CheckpointRecord;
    bridgePath: string | null;
  }> {
    const detail = this.getRelayDetail(slugOrIdRaw);
    if (!detail) throw new Error(`Relay not found: ${slugOrIdRaw}`);

    const allFiles = Array.from(
      new Set(detail.turns.flatMap((t) => t.filesChanged).filter(Boolean)),
    ).slice(0, 30);

    const reviews = detail.turns.filter((t) => t.kind === 'review');
    const latestReview = reviews[reviews.length - 1];
    const approvals = reviews
      .filter((t) => t.verdict === 'APPROVED')
      .map((t) => `${t.stageName || t.authorHarness} (Cycle ${t.cycleNumber}): APPROVED`);

    const transcriptMd = detail.turns
      .map((t) => {
        const verdictBadge = t.verdict ? ` · ${t.verdict}` : '';
        const diffBlock = t.gitDiffStat ? `\n\n\`\`\`\n${t.gitDiffStat}\n\`\`\`` : '';
        return `### #${t.seq} · Cycle ${t.cycleNumber} · ${t.stageName || t.authorHarness} (${t.kind}${verdictBadge})\n${t.content}${diffBlock}`;
      })
      .join('\n\n---\n\n');

    const participants = Array.from(new Set(detail.relay.stages.map((s) => s.harness)));

    const cpResult = await this.createCheckpoint({
      title: overrides.title?.trim() || `Relay Sign-off: ${detail.relay.title}`,
      goal: detail.relay.objective,
      decisions:
        approvals.length > 0
          ? approvals
          : [`Completed ${detail.relay.currentCycle} relay cycle(s) across ${participants.join(' → ')}.`],
      artifacts: allFiles,
      nextStep:
        overrides.nextStep?.trim() ||
        (detail.relay.status === 'approved'
          ? 'Ready for final human review, git commit, and production release.'
          : 'Review remaining open issues and resume the relay or resolve manually.'),
      bodyMarkdown: latestReview
        ? `## Final Review (${latestReview.authorHarness} — ${latestReview.verdict ?? 'NOTE'})\n\n${latestReview.content}\n\n---\n\n## Full Relay Log\n\n${transcriptMd}`
        : transcriptMd,
      harness: participants[participants.length - 1] || 'braid-relay',
      threadKind: 'brief',
      workspace: detail.relay.workspace,
      projectPath: detail.relay.repoPath,
      tags: ['relay', detail.relay.slug, ...participants],
      externalId: `relay:${detail.relay.slug}`,
      metadata: {
        relay_id: detail.relay.id,
        relay_slug: detail.relay.slug,
        status: detail.relay.status,
        cycles: detail.relay.currentCycle,
      },
    });

    const updatedRelay = this.updateRelay(detail.relay.id, {
      signoffThreadId: cpResult.thread.id,
    });

    // Link all existing stage threads to the final sign-off checkpoint for full graph lineage
    for (const s of detail.relay.stages) {
      if (s.threadId && s.threadId !== cpResult.thread.id) {
        try {
          this.linkThreads(
            s.threadId,
            cpResult.thread.id,
            'continued_in',
            `Signed off via Braid Relay: ${detail.relay.title}`,
          );
        } catch {
          // ignore missing thread
        }
      }
    }

    return { relay: updatedRelay, ...cpResult };
  }

  deleteRelay(slugOrIdRaw: string): boolean {
    const relay = this.getRelay(slugOrIdRaw);
    if (!relay) return false;
    this.db.prepare('DELETE FROM relays WHERE id = ?').run(relay.id);
    return true;
  }
}
