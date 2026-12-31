import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapters, type OpenAction } from '@braid/adapters';
import {
  BraidStore,
  createEmbedder,
  ensureBraidDirectories,
  ensureBridgeReadme,
  regenerateBridgeIndex,
  resolveBraidPaths,
  type BraidConfig,
  type BraidPaths,
  type CheckpointInput,
  type CreateRelayInput,
  type EdgeRelation,
  type RelayStageConfig,
  type RelayStatus,
  type RelayTurnKind,
  type RelayVerdict,
  type RoomPostKind,
  type RoomStatus,
  type ThreadKind,
  toBraidUri,
} from '@braid/core';
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { createAuthMiddleware, loadOrCreateDaemonToken } from './auth.js';
import { DebateManager, type CliRunnerInfo, type DebateExecutor } from './debate-runner.js';
import { executeOpenAction } from './launcher.js';
import {
  RelayManager,
  type RelayStageExecutor,
  type RelayVerifyExecutor,
} from './relay-runner.js';
import { IngestionService } from './watcher.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export interface BraidDaemonOptions {
  homeDir?: string;
  port?: number;
  embedderKind?: 'onnx' | 'hash';
  enableWatchers?: boolean;
  publicDir?: string;
  debateExecutor?: DebateExecutor;
  relayExecutor?: RelayStageExecutor;
  relayVerifyExecutor?: RelayVerifyExecutor;
  runnerDetector?: () => CliRunnerInfo[];
}

export class BraidDaemon {
  readonly paths: BraidPaths;
  readonly config: BraidConfig;
  readonly token: string;
  readonly store: BraidStore;
  readonly ingestion: IngestionService;
  readonly debate: DebateManager;
  readonly relays: RelayManager;
  readonly app: Hono;
  private server: ServerType | null = null;
  private readonly publicDir: string;

  constructor(options: BraidDaemonOptions = {}) {
    const resolved = resolveBraidPaths(options.homeDir);
    this.paths = resolved.paths;
    this.config = {
      ...resolved.config,
      port: options.port ?? resolved.config.port,
      embedder: options.embedderKind ?? resolved.config.embedder,
    };
    this.publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;

    ensureBraidDirectories(this.paths);
    ensureBridgeReadme(this.paths.bridgeDir);

    this.token = loadOrCreateDaemonToken(this.paths.tokenPath);

    const embedder = createEmbedder({
      kind: this.config.embedder,
      cacheDir: this.paths.modelsDir,
    });

    this.store = new BraidStore({
      dbPath: this.paths.dbPath,
      embedder,
      bridgeDir: this.paths.bridgeDir,
      defaultRedactSecrets: this.config.redactSecrets,
    });

    this.relays = new RelayManager(this.store, {
      executor: options.relayExecutor,
      verifyExecutor: options.relayVerifyExecutor,
      runnerDetector: options.runnerDetector,
    });
    const adapters = createAdapters(this.config);
    this.ingestion = new IngestionService(this.store, adapters, this.paths, (cp, thread) => {
      this.relays.onCheckpointCreated(cp, thread);
    });
    this.debate = new DebateManager(this.store, {
      executor: options.debateExecutor,
      runnerDetector: options.runnerDetector,
    });

    this.app = this.buildApp();
  }

  private resolveOpenAction(threadId: string): OpenAction | null {
    const thread = this.store.getThread(threadId);
    if (!thread) return null;
    const adapter = this.ingestion.findAdapterByHarness(thread.harness);
    const fromAdapter = adapter?.getOpenAction(thread) ?? null;
    if (fromAdapter) return fromAdapter;

    if (thread.deepLink) {
      return { kind: 'url', url: thread.deepLink, label: 'Open conversation link' };
    }
    if (thread.sourcePath && fs.existsSync(thread.sourcePath)) {
      return { kind: 'reveal-file', filePath: thread.sourcePath, label: 'Reveal source file' };
    }
    return null;
  }

  private buildApp(): Hono {
    const app = new Hono();
    const requireAuth = createAuthMiddleware(this.token);

    // Public localhost health check
    app.get('/api/health', (c) => {
      return c.json({
        ok: true,
        name: 'braid',
        version: '0.1.0',
        pid: process.pid,
        port: this.config.port,
        embedder: this.store.embedder.kind,
        bridgeDir: this.paths.bridgeDir,
        stats: this.store.getStats(),
      });
    });

    // Protected API routes
    app.use('/api/*', async (c, next) => {
      if (c.req.path === '/api/health') {
        await next();
        return;
      }
      return requireAuth(c, next);
    });

    app.get('/api/stats', (c) => {
      const mcpShimPath = path.resolve(__dirname, '..', '..', 'mcp-shim', 'dist', 'cli.js');
      const cliPath = path.resolve(__dirname, 'cli.js');
      return c.json({
        stats: this.store.getStats(),
        adapters: this.ingestion.getAdapterStatuses(),
        paths: {
          dbPath: this.paths.dbPath,
          bridgeDir: this.paths.bridgeDir,
          importsDir: this.paths.importsDir,
        },
        setup: {
          nodePath: process.execPath,
          mcpShimPath,
          cliPath,
        },
      });
    });

    app.get('/api/home', (c) => {
      return c.json(this.store.getHomeFeed());
    });

    app.get('/api/projects', (c) => {
      return c.json({ projects: this.store.listProjects() });
    });

    app.post('/api/projects', async (c) => {
      const body = (await c.req.json()) as { name?: string; queryHint?: string };
      if (!body.name || !body.name.trim()) {
        return c.json({ error: 'Project name is required' }, 400);
      }
      const project = this.store.createProject({
        name: body.name,
        queryHint: body.queryHint,
      });
      return c.json({ project });
    });

    app.delete('/api/projects/:slug', (c) => {
      const deleted = this.store.deleteProject(c.req.param('slug'));
      if (!deleted) return c.json({ error: 'Project not found' }, 404);
      return c.json({ ok: true, deleted: true });
    });

    app.get('/api/search', async (c) => {
      const q = c.req.query('q') ?? '';
      const harness = c.req.query('harness') || undefined;
      const workspace = c.req.query('workspace') || undefined;
      const threadKind = (c.req.query('threadKind') as ThreadKind | undefined) || undefined;
      const since = c.req.query('since') || undefined;
      const onlyCheckpointed = c.req.query('checkpointed') === 'true';
      const hasTurnsOnly = c.req.query('has_turns') === 'true';
      const sort = (c.req.query('sort') as 'relevance' | 'newest' | undefined) || undefined;
      const limit = Number(c.req.query('limit') ?? 12);

      const hits = await this.store.searchThreads({
        query: q,
        harness,
        workspace,
        threadKind,
        since,
        onlyCheckpointed,
        hasTurnsOnly,
        sort,
        limit: Number.isFinite(limit) ? limit : 12,
      });

      return c.json({ query: q, hits });
    });

    app.get('/api/threads', (c) => {
      const harness = c.req.query('harness') || undefined;
      const workspace = c.req.query('workspace') || undefined;
      const threadKind = (c.req.query('threadKind') as ThreadKind | undefined) || undefined;
      const since = c.req.query('since') || undefined;
      const onlyCheckpointed = c.req.query('checkpointed') === 'true';
      const hasTurnsOnly = c.req.query('has_turns') === 'true';
      const limit = Number(c.req.query('limit') ?? 50);
      const offset = Number(c.req.query('offset') ?? 0);

      const threads = this.store.listThreads({
        harness,
        workspace,
        threadKind,
        since,
        onlyCheckpointed,
        hasTurnsOnly,
        limit: Number.isFinite(limit) ? limit : 50,
        offset: Number.isFinite(offset) ? offset : 0,
      });

      return c.json({
        threads: threads.map((t) => ({
          ...t,
          braidUri: toBraidUri(t.id),
          openAction: this.resolveOpenAction(t.id),
        })),
      });
    });

    app.get('/api/threads/:id', (c) => {
      const detail = this.store.getThreadDetail(c.req.param('id'));
      if (!detail) return c.json({ error: 'Thread not found' }, 404);
      return c.json({
        ...detail,
        lineageChain: this.store.getLineageChain(detail.thread.id),
        braidUri: toBraidUri(detail.thread.id),
        openAction: this.resolveOpenAction(detail.thread.id),
      });
    });

    app.patch('/api/threads/:id', async (c) => {
      const body = (await c.req.json()) as { workspace?: string };
      if (!body.workspace) {
        return c.json({ error: 'workspace is required' }, 400);
      }
      const updated = this.store.updateThreadWorkspace(c.req.param('id'), body.workspace);
      if (!updated) return c.json({ error: 'Thread not found' }, 404);
      return c.json({ thread: updated });
    });

    app.get('/api/threads/:id/handoff', (c) => {
      const maxTokens = Number(c.req.query('max_tokens') ?? 3000);
      const includeLineage = c.req.query('include_lineage') !== 'false';
      const redactSecrets = c.req.query('redact_secrets') !== 'false';
      const linkHarness = c.req.query('link_from_harness') || undefined;
      const linkExternalId = c.req.query('link_from_external_id') || undefined;
      const linkThreadId = c.req.query('link_from_thread_id') || undefined;

      try {
        const result = this.store.getHandoff(c.req.param('id'), {
          maxTokens: Number.isFinite(maxTokens) ? maxTokens : 3000,
          includeLineage,
          redactSecrets,
          linkFromCurrent:
            linkThreadId || (linkHarness && linkExternalId)
              ? {
                  harness: linkHarness,
                  externalId: linkExternalId,
                  threadId: linkThreadId,
                }
              : undefined,
        });
        return c.json(result);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    app.get('/api/threads/:id/turns', (c) => {
      const start = Number(c.req.query('start') ?? 0);
      const end = Number(c.req.query('end') ?? start + 10);
      const maxTokens = Number(c.req.query('max_tokens') ?? 8000);
      try {
        const result = this.store.getTurns(c.req.param('id'), start, end, {
          maxTokens: Number.isFinite(maxTokens) ? maxTokens : 8000,
        });
        return c.json(result);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    app.get('/api/threads/:id/search', async (c) => {
      const q = c.req.query('q') ?? '';
      const limit = Number(c.req.query('limit') ?? 6);
      const hits = await this.store.searchInThread(
        c.req.param('id'),
        q,
        Number.isFinite(limit) ? limit : 6,
      );
      return c.json({ threadId: c.req.param('id'), query: q, hits });
    });

    app.post('/api/threads/:id/open', async (c) => {
      const action = this.resolveOpenAction(c.req.param('id'));
      if (!action) {
        return c.json({ error: 'No native open/resume action available for this thread' }, 400);
      }
      try {
        const result = await executeOpenAction(action);
        return c.json(result);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    });

    app.post('/api/checkpoints', async (c) => {
      const body = (await c.req.json()) as Partial<CheckpointInput>;
      if (!body.title || !body.goal || !body.harness) {
        return c.json({ error: 'Fields title, goal, and harness are required' }, 400);
      }
      const res = await this.store.createCheckpoint({
        title: body.title,
        goal: body.goal,
        decisions: body.decisions,
        rejectedOptions: body.rejectedOptions,
        artifacts: body.artifacts,
        openQuestions: body.openQuestions,
        nextStep: body.nextStep,
        bodyMarkdown: body.bodyMarkdown,
        tags: body.tags,
        harness: body.harness,
        threadKind: body.threadKind,
        workspace: body.workspace,
        threadId: body.threadId,
        externalId: body.externalId,
        deepLink: body.deepLink,
        projectPath: body.projectPath,
        continuedFrom: body.continuedFrom,
        source: body.source ?? 'mcp',
        metadata: body.metadata,
      });

      const triggeredRelays = this.relays.onCheckpointCreated(res.checkpoint, res.thread);

      return c.json({
        threadId: res.thread.id,
        checkpointId: res.checkpoint.id,
        braidUri: toBraidUri(res.thread.id),
        bridgePath: res.bridgePath,
        triggeredRelays,
      });
    });

    app.post('/api/links', async (c) => {
      const body = (await c.req.json()) as {
        fromThreadId?: string;
        toThreadId?: string;
        relation?: EdgeRelation;
        note?: string;
      };
      if (!body.fromThreadId || !body.toThreadId || !body.relation) {
        return c.json({ error: 'fromThreadId, toThreadId, and relation are required' }, 400);
      }
      try {
        const edge = this.store.linkThreads(
          body.fromThreadId,
          body.toThreadId,
          body.relation,
          body.note ?? '',
        );
        return c.json({ edge });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    });

    app.post('/api/rescan', async (c) => {
      const force = c.req.query('force') === 'true';
      const scanned = await this.ingestion.scanAll({ force });
      return c.json({ ok: true, scanned, force, stats: this.store.getStats() });
    });

    // -------------------------------------------------------------------------
    // Shared Collaboration Rooms & Auto-Debate API
    // -------------------------------------------------------------------------

    app.get('/api/runners', (c) => {
      return c.json({ runners: this.debate.listRunners() });
    });

    app.get('/api/rooms', (c) => {
      const workspace = c.req.query('workspace') || undefined;
      const status = (c.req.query('status') as RoomStatus | undefined) || undefined;
      const limit = Number(c.req.query('limit') ?? 50);
      const rooms = this.store.listRooms({
        workspace,
        status,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json({
        rooms: rooms.map((r) => ({
          ...r,
          debate: this.debate.getState(r.id),
        })),
      });
    });

    app.post('/api/rooms', async (c) => {
      const body = (await c.req.json()) as {
        slug?: string;
        title?: string;
        topic?: string;
        workspace?: string;
        participants?: string[];
      };
      if (!body.title && !body.slug) {
        return c.json({ error: 'title or slug is required' }, 400);
      }
      const room = this.store.createOrGetRoom({
        slug: body.slug,
        title: body.title ?? body.slug!,
        topic: body.topic ?? body.title ?? body.slug!,
        workspace: body.workspace,
        participants: body.participants,
      });
      return c.json({ room });
    });

    app.get('/api/rooms/:slug', (c) => {
      const sinceSeq = Number(c.req.query('since_seq') ?? 0);
      const detail = this.store.getRoomDetail(
        c.req.param('slug'),
        Number.isFinite(sinceSeq) ? sinceSeq : 0,
      );
      if (!detail) return c.json({ error: 'Room not found' }, 404);
      return c.json({
        ...detail,
        debate: this.debate.getState(detail.room.id),
      });
    });

    app.post('/api/rooms/:slug/posts', async (c) => {
      const body = (await c.req.json()) as {
        authorHarness?: string;
        content?: string;
        postKind?: RoomPostKind;
        replyToSeq?: number | null;
        title?: string;
        topic?: string;
        workspace?: string;
      };
      if (!body.content || !body.content.trim()) {
        return c.json({ error: 'content is required' }, 400);
      }
      const res = this.store.postToRoom({
        room: c.req.param('slug'),
        authorHarness: body.authorHarness?.trim() || 'user',
        content: body.content,
        postKind: body.postKind ?? 'post',
        replyToSeq: body.replyToSeq ?? null,
        title: body.title,
        topic: body.topic,
        workspace: body.workspace,
      });
      return c.json(res);
    });

    app.post('/api/rooms/:slug/debate', async (c) => {
      const body = (await c.req.json()) as {
        participants?: string[];
        rounds?: number;
        synthesize?: boolean;
      };
      const runners = this.debate.listRunners().filter((r) => r.available);
      const participants =
        body.participants && body.participants.length > 0
          ? body.participants
          : runners.slice(0, 2).map((r) => r.id);
      try {
        const { state } = this.debate.startDebate({
          roomRef: c.req.param('slug'),
          participants,
          rounds: body.rounds ?? 2,
          synthesize: body.synthesize ?? true,
        });
        return c.json({ ok: true, debate: state });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    });

    app.post('/api/rooms/:slug/stop', (c) => {
      const stopped = this.debate.stopDebate(c.req.param('slug'));
      return c.json({ ok: true, stopped });
    });

    app.delete('/api/rooms/:slug', (c) => {
      const slug = c.req.param('slug');
      this.debate.stopDebate(slug);
      const deleted = this.store.deleteRoom(slug);
      if (!deleted) return c.json({ error: 'Room not found' }, 404);
      return c.json({ ok: true, deleted: true });
    });

    app.post('/api/rooms/:slug/checkpoint', async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        title?: string;
        goal?: string;
        decisions?: string[];
        nextStep?: string;
      };
      try {
        const res = await this.store.promoteRoomToCheckpoint(c.req.param('slug'), body);
        return c.json({
          room: res.room,
          threadId: res.thread.id,
          braidUri: toBraidUri(res.thread.id),
          checkpointId: res.checkpoint.id,
          bridgePath: res.bridgePath,
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    // -------------------------------------------------------------------------
    // Autonomous Cross-Harness Relays API (Design → Build → Test → Review)
    // -------------------------------------------------------------------------

    app.get('/api/relays', (c) => {
      const workspace = c.req.query('workspace') || undefined;
      const status = (c.req.query('status') as RelayStatus | undefined) || undefined;
      const limit = Number(c.req.query('limit') ?? 50);
      const relays = this.store.listRelays({
        workspace,
        status,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json({
        relays: relays.map((r) => ({
          ...r,
          runState: this.relays.getState(r.id),
        })),
      });
    });

    app.post('/api/relays', async (c) => {
      const body = (await c.req.json()) as Partial<CreateRelayInput>;
      if (!body.title?.trim() || !body.repoPath?.trim()) {
        return c.json({ error: 'title and repoPath are required' }, 400);
      }
      if (!Array.isArray(body.stages) || body.stages.length === 0) {
        return c.json({ error: 'At least one stage is required' }, 400);
      }
      try {
        const relay = this.store.createRelay({
          slug: body.slug,
          title: body.title,
          objective: body.objective ?? body.title,
          repoPath: body.repoPath,
          verifyCommand: body.verifyCommand,
          workspace: body.workspace,
          stages: body.stages,
          maxCycles: body.maxCycles,
          listenForCheckpoints: body.listenForCheckpoints,
          autoCheckpointOnApprove: body.autoCheckpointOnApprove,
        });
        return c.json({ relay });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    });

    app.get('/api/relays/:slug', (c) => {
      const sinceSeq = Number(c.req.query('since_seq') ?? 0);
      const detail = this.store.getRelayDetail(
        c.req.param('slug'),
        Number.isFinite(sinceSeq) ? sinceSeq : 0,
      );
      if (!detail) return c.json({ error: 'Relay not found' }, 404);
      return c.json({
        ...detail,
        runState: this.relays.getState(detail.relay.id),
      });
    });

    app.patch('/api/relays/:slug', async (c) => {
      const body = (await c.req.json()) as Partial<{
        title: string;
        objective: string;
        repoPath: string;
        verifyCommand: string;
        workspace: string;
        stages: RelayStageConfig[];
        maxCycles: number;
        listenForCheckpoints: boolean;
        autoCheckpointOnApprove: boolean;
      }>;
      try {
        const relay = this.store.updateRelay(c.req.param('slug'), body);
        return c.json({ relay });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    app.delete('/api/relays/:slug', (c) => {
      const slug = c.req.param('slug');
      this.relays.stopRelay(slug);
      const deleted = this.store.deleteRelay(slug);
      if (!deleted) return c.json({ error: 'Relay not found' }, 404);
      return c.json({ ok: true, deleted: true });
    });

    app.post('/api/relays/:slug/start', async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        fromStageIndex?: number;
        maxCycles?: number;
        singleStage?: boolean;
        resetCycles?: boolean;
      };
      try {
        const { state } = this.relays.startRelay(c.req.param('slug'), body);
        return c.json({ ok: true, runState: state });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    });

    app.post('/api/relays/:slug/pause', (c) => {
      const paused = this.relays.pauseRelay(c.req.param('slug'));
      return c.json({ ok: true, paused });
    });

    app.post('/api/relays/:slug/stop', (c) => {
      const stopped = this.relays.stopRelay(c.req.param('slug'));
      return c.json({ ok: true, stopped });
    });

    app.post('/api/relays/:slug/steer', async (c) => {
      const body = (await c.req.json()) as {
        authorHarness?: string;
        content?: string;
        kind?: RelayTurnKind;
        verdict?: RelayVerdict;
        triggerNext?: boolean;
      };
      if (!body.content || !body.content.trim()) {
        return c.json({ error: 'content is required' }, 400);
      }
      try {
        const slug = c.req.param('slug');
        const author = body.authorHarness?.trim() || 'user';
        const res = this.store.appendRelayTurn({
          relay: slug,
          authorHarness: author,
          role: author === 'user' ? 'user' : 'custom',
          kind: body.kind ?? 'steer',
          verdict: body.verdict ?? null,
          content: body.content,
        });

        let runState = this.relays.getState(res.relay.id);
        if (body.triggerNext && !runState?.running) {
          const started = this.relays.startRelay(res.relay.id);
          runState = started.state;
        }
        return c.json({ ...res, runState });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    app.post('/api/relays/:slug/checkpoint', async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        title?: string;
        nextStep?: string;
      };
      try {
        const res = await this.store.promoteRelayToCheckpoint(c.req.param('slug'), body);
        return c.json({
          relay: res.relay,
          threadId: res.thread.id,
          braidUri: toBraidUri(res.thread.id),
          checkpointId: res.checkpoint.id,
          bridgePath: res.bridgePath,
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
      }
    });

    // Serve bundled localhost Web UI with SameSite=Strict session cookie
    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const fullPath = path.join(this.publicDir, safeRel);

      const serveFile = (fp: string, setCookie: boolean): Response => {
        const ext = path.extname(fp);
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        const headers: Record<string, string> = { 'Content-Type': contentType };
        if (setCookie) {
          headers['Set-Cookie'] = `braid_session=${this.token}; Path=/; HttpOnly; SameSite=Strict`;
        }
        return new Response(fs.readFileSync(fp), { status: 200, headers });
      };

      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        return serveFile(fullPath, reqPath === '/index.html');
      }

      const indexPath = path.join(this.publicDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        return serveFile(indexPath, true);
      }

      return c.html(
        '<h1>Braid Daemon Running</h1><p>Build the web UI with <code>npm run build -w @braid/web</code> to serve the search interface.</p>',
      );
    });

    return app;
  }

  async start(options: { scanOnStart?: boolean; enableWatchers?: boolean } = {}): Promise<{
    port: number;
    host: string;
  }> {
    const scanOnStart = options.scanOnStart ?? true;
    const enableWatchers = options.enableWatchers ?? true;

    await new Promise<void>((resolve, reject) => {
      this.server = serve(
        {
          fetch: this.app.fetch,
          hostname: this.config.host,
          port: this.config.port,
        },
        (info) => {
          this.config.port = info.port;
          resolve();
        },
      );
      this.server.on('error', reject);
    });

    fs.writeFileSync(
      this.paths.lockPath,
      JSON.stringify(
        {
          pid: process.pid,
          host: this.config.host,
          port: this.config.port,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );

    regenerateBridgeIndex(
      this.paths.bridgeDir,
      this.store.listThreads({ limit: 100 }),
      this.store.listRooms({ limit: 30 }),
    );

    if (enableWatchers) {
      this.ingestion.startWatchers();
    }
    if (scanOnStart) {
      void this.ingestion.scanAll();
    }

    return { port: this.config.port, host: this.config.host };
  }

  async stop(): Promise<void> {
    this.debate.stopAll();
    this.relays.stopAll();
    await this.ingestion.stop();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
    try {
      if (fs.existsSync(this.paths.lockPath)) {
        const lock = JSON.parse(fs.readFileSync(this.paths.lockPath, 'utf8')) as { pid?: number };
        if (lock.pid === process.pid) {
          fs.unlinkSync(this.paths.lockPath);
        }
      }
    } catch {
      // Ignore cleanup errors
    }
    this.store.close();
  }
}
