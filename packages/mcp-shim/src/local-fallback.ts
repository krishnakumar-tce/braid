import fs from 'node:fs';
import {
  BraidStore,
  HashEmbedder,
  resolveBraidPaths,
  toBraidUri,
  type CheckpointInput,
  type EdgeRelation,
  type RelayStatus,
  type RelayTurnKind,
  type RelayVerdict,
  type RoomPostKind,
  type RoomStatus,
  type ThreadKind,
} from '@braid/core';

/**
 * Direct SQLite WAL fallback used automatically when the host app's sandbox
 * (such as ChatGPT.app / Codex on macOS) blocks loopback TCP to 127.0.0.1:7337.
 * Supports full read/write in SQLite WAL mode and degrades gracefully to
 * read-only SQLite if the sandbox also disallows disk writes to ~/.braid/.
 */
export class LocalSqliteFallback {
  private rwStore: BraidStore | null = null;
  private roStore: BraidStore | null = null;
  private writeBlocked = false;

  constructor(private readonly homeDir: string) {}

  private openStore(requireWrite: boolean): BraidStore {
    const { paths, config } = resolveBraidPaths(this.homeDir);
    if (!requireWrite && this.roStore && this.writeBlocked) {
      return this.roStore;
    }
    if (this.rwStore) {
      return this.rwStore;
    }

    if (!this.writeBlocked) {
      try {
        this.rwStore = new BraidStore({
          dbPath: paths.dbPath,
          embedder: new HashEmbedder(),
          bridgeDir: fs.existsSync(paths.bridgeDir) ? paths.bridgeDir : undefined,
          defaultRedactSecrets: config.redactSecrets,
        });
        return this.rwStore;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (requireWrite) {
          throw new Error(
            `Cannot write to Braid inside this restricted sandbox (both localhost TCP and direct SQLite writes to ${paths.dbPath} were blocked: ${msg}).`,
          );
        }
        this.writeBlocked = true;
      }
    }

    if (requireWrite) {
      throw new Error(
        `Cannot write to Braid inside this restricted sandbox (writes to ${paths.dbPath} are blocked).`,
      );
    }

    if (!this.roStore) {
      if (!fs.existsSync(paths.dbPath)) {
        throw new Error(`Braid database not found at ${paths.dbPath}. Start Braid once with "braid start".`);
      }
      this.roStore = new BraidStore({
        dbPath: paths.dbPath,
        embedder: new HashEmbedder(),
        defaultRedactSecrets: config.redactSecrets,
        readonly: true,
      });
    }
    return this.roStore;
  }

  close(): void {
    this.rwStore?.close();
    this.roStore?.close();
    this.rwStore = null;
    this.roStore = null;
  }

  async dispatch<T>(method: 'GET' | 'POST', apiPath: string, body?: unknown): Promise<T> {
    const url = new URL(apiPath, 'http://127.0.0.1');
    const pathname = url.pathname;
    const qp = url.searchParams;

    // GET /api/search
    if (method === 'GET' && pathname === '/api/search') {
      const store = this.openStore(false);
      const q = qp.get('q') ?? '';
      const limit = Number(qp.get('limit') ?? 12);
      const hits = await store.searchThreads({
        query: q,
        harness: qp.get('harness') || undefined,
        workspace: qp.get('workspace') || undefined,
        threadKind: (qp.get('threadKind') as ThreadKind | null) || undefined,
        since: qp.get('since') || undefined,
        onlyCheckpointed: qp.get('checkpointed') === 'true',
        limit: Number.isFinite(limit) ? limit : 12,
      });
      return { query: q, hits } as T;
    }

    // GET /api/threads/:id/handoff
    const handoffMatch = pathname.match(/^\/api\/threads\/([^/]+)\/handoff$/);
    if (method === 'GET' && handoffMatch) {
      const threadId = decodeURIComponent(handoffMatch[1]);
      const linkHarness = qp.get('link_from_harness') || undefined;
      const linkExternalId = qp.get('link_from_external_id') || undefined;
      const linkThreadId = qp.get('link_from_thread_id') || undefined;
      const wantsLink = Boolean(linkThreadId || (linkHarness && linkExternalId));

      // Prefer read-write if auto-linking was requested, fall back to read-only if writes blocked
      const store = this.openStore(false);
      const maxTokens = Number(qp.get('max_tokens') ?? 3000);
      const result = store.getHandoff(threadId, {
        maxTokens: Number.isFinite(maxTokens) ? maxTokens : 3000,
        includeLineage: qp.get('include_lineage') !== 'false',
        redactSecrets: qp.get('redact_secrets') !== 'false',
        linkFromCurrent:
          wantsLink && !store.readonly
            ? { harness: linkHarness, externalId: linkExternalId, threadId: linkThreadId }
            : undefined,
      });
      return result as T;
    }

    // GET /api/threads/:id/turns
    const turnsMatch = pathname.match(/^\/api\/threads\/([^/]+)\/turns$/);
    if (method === 'GET' && turnsMatch) {
      const store = this.openStore(false);
      const threadId = decodeURIComponent(turnsMatch[1]);
      const start = Number(qp.get('start') ?? 0);
      const end = Number(qp.get('end') ?? start + 10);
      const maxTokens = Number(qp.get('max_tokens') ?? 8000);
      return store.getTurns(threadId, start, end, {
        maxTokens: Number.isFinite(maxTokens) ? maxTokens : 8000,
      }) as T;
    }

    // GET /api/threads/:id/search
    const inThreadMatch = pathname.match(/^\/api\/threads\/([^/]+)\/search$/);
    if (method === 'GET' && inThreadMatch) {
      const store = this.openStore(false);
      const threadId = decodeURIComponent(inThreadMatch[1]);
      const q = qp.get('q') ?? '';
      const limit = Number(qp.get('limit') ?? 6);
      const hits = await store.searchInThread(threadId, q, Number.isFinite(limit) ? limit : 6);
      return { threadId, query: q, hits } as T;
    }

    // POST /api/checkpoints
    if (method === 'POST' && pathname === '/api/checkpoints') {
      const store = this.openStore(true);
      const payload = (body ?? {}) as CheckpointInput;
      const res = await store.createCheckpoint({ ...payload, source: payload.source ?? 'mcp' });
      return {
        threadId: res.thread.id,
        checkpointId: res.checkpoint.id,
        braidUri: toBraidUri(res.thread.id),
        bridgePath: res.bridgePath,
      } as T;
    }

    // POST /api/links
    if (method === 'POST' && pathname === '/api/links') {
      const store = this.openStore(true);
      const payload = (body ?? {}) as {
        fromThreadId: string;
        toThreadId: string;
        relation: EdgeRelation;
        note?: string;
      };
      const edge = store.linkThreads(
        payload.fromThreadId,
        payload.toThreadId,
        payload.relation,
        payload.note ?? '',
      );
      return { edge } as T;
    }

    // GET /api/rooms
    if (method === 'GET' && pathname === '/api/rooms') {
      const store = this.openStore(false);
      const limit = Number(qp.get('limit') ?? 50);
      const rooms = store.listRooms({
        workspace: qp.get('workspace') || undefined,
        status: (qp.get('status') as RoomStatus | null) || undefined,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return { rooms } as T;
    }

    // GET /api/rooms/:slug
    const roomDetailMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (method === 'GET' && roomDetailMatch) {
      const store = this.openStore(false);
      const slug = decodeURIComponent(roomDetailMatch[1]);
      const sinceSeq = Number(qp.get('since_seq') ?? 0);
      const detail = store.getRoomDetail(slug, Number.isFinite(sinceSeq) ? sinceSeq : 0);
      if (!detail) throw new Error(`Room not found: ${slug}`);
      return { ...detail, debate: null } as T;
    }

    // POST /api/rooms/:slug/posts
    const roomPostMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/posts$/);
    if (method === 'POST' && roomPostMatch) {
      const store = this.openStore(true);
      const slug = decodeURIComponent(roomPostMatch[1]);
      const payload = (body ?? {}) as {
        authorHarness?: string;
        content: string;
        postKind?: RoomPostKind;
        replyToSeq?: number | null;
        title?: string;
        topic?: string;
        workspace?: string;
      };
      return store.postToRoom({
        room: slug,
        authorHarness: payload.authorHarness?.trim() || 'unknown',
        content: payload.content,
        postKind: payload.postKind ?? 'post',
        replyToSeq: payload.replyToSeq ?? null,
        title: payload.title,
        topic: payload.topic,
        workspace: payload.workspace,
      }) as T;
    }

    // GET /api/relays
    if (method === 'GET' && pathname === '/api/relays') {
      const store = this.openStore(false);
      const limit = Number(qp.get('limit') ?? 50);
      const relays = store.listRelays({
        workspace: qp.get('workspace') || undefined,
        status: (qp.get('status') as RelayStatus | null) || undefined,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return { relays } as T;
    }

    // GET /api/relays/:slug
    const relayDetailMatch = pathname.match(/^\/api\/relays\/([^/]+)$/);
    if (method === 'GET' && relayDetailMatch) {
      const store = this.openStore(false);
      const slug = decodeURIComponent(relayDetailMatch[1]);
      const sinceSeq = Number(qp.get('since_seq') ?? 0);
      const detail = store.getRelayDetail(slug, Number.isFinite(sinceSeq) ? sinceSeq : 0);
      if (!detail) throw new Error(`Relay not found: ${slug}`);
      return { ...detail, runState: null } as T;
    }

    // POST /api/relays/:slug/steer
    const relaySteerMatch = pathname.match(/^\/api\/relays\/([^/]+)\/steer$/);
    if (method === 'POST' && relaySteerMatch) {
      const store = this.openStore(true);
      const slug = decodeURIComponent(relaySteerMatch[1]);
      const payload = (body ?? {}) as {
        authorHarness?: string;
        content: string;
        kind?: RelayTurnKind;
        verdict?: RelayVerdict;
      };
      return store.appendRelayTurn({
        relay: slug,
        authorHarness: payload.authorHarness?.trim() || 'user',
        role: payload.authorHarness === 'user' ? 'user' : 'custom',
        kind: payload.kind ?? 'steer',
        verdict: payload.verdict ?? null,
        content: payload.content,
      }) as T;
    }

    throw new Error(`Unsupported local fallback route: ${method} ${pathname}`);
  }
}
