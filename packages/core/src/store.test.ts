import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BraidStore, HashEmbedder, redactSecretsInText } from './index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-core-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@braid/core BraidStore', () => {
  it('indexes raw turns with FTS5 + sqlite-vec hybrid RRF search and groups by thread', async () => {
    const tmp = makeTempDir();
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
      bridgeDir: path.join(tmp, 'bridge'),
    });

    try {
      const t1 = await store.upsertThreadWithTurns({
        harness: 'claude-code',
        externalId: 'sess-001',
        sourceKind: 'watcher',
        title: 'Redis distributed caching strategy',
        projectPath: '/tmp/api',
        turns: [
          { turnIndex: 0, role: 'user', content: 'How should we design stale-while-revalidate caching in Redis?' },
          {
            turnIndex: 1,
            role: 'assistant',
            content: 'Use tenant-scoped cache keys like v1:{tenant}:{resource} with a 60s soft TTL and background refresh.',
          },
        ],
      });

      await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'conv-002',
        sourceKind: 'watcher',
        title: 'PostgreSQL connection pooling tuning',
        turns: [
          { turnIndex: 0, role: 'user', content: 'PgBouncer transaction pooling vs session pooling?' },
          { turnIndex: 1, role: 'assistant', content: 'Prefer transaction pooling for stateless HTTP microservices.' },
        ],
      });

      const hits = await store.searchThreads({ query: 'stale-while-revalidate Redis tenant cache' });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].threadId).toBe(t1.id);
      expect(hits[0].harness).toBe('claude-code');
      expect(hits[0].braidUri).toBe(`braid://${t1.id}`);

      const filtered = await store.searchThreads({
        query: 'pooling',
        harness: 'antigravity',
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0].harness).toBe('antigravity');

      // Bridge INDEX.md should have been generated
      const indexMd = fs.readFileSync(path.join(tmp, 'bridge', 'INDEX.md'), 'utf8');
      expect(indexMd).toContain('Redis distributed caching strategy');
      expect(indexMd).toContain(`braid://${t1.id}`);
    } finally {
      store.close();
    }
  });

  it('implements deterministic 3-branch getHandoff (checkpoint, full_raw, sliced_raw) and lineage linking', async () => {
    const tmp = makeTempDir();
    const bridgeDir = path.join(tmp, 'bridge');
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
      bridgeDir,
    });

    try {
      // Branch 1: Explicit checkpoint + Bridge mirror
      const cpRes = await store.createCheckpoint({
        harness: 'gemini-mac',
        threadKind: 'task',
        title: 'Event sourcing spec',
        goal: 'Design append-only event log with snapshots',
        decisions: ['Use ULID event IDs', 'Snapshot every 500 events'],
        rejectedOptions: ['Kafka for v1 single-node deployment'],
        artifacts: ['docs/events.md'],
        openQuestions: ['Retention policy for audit stream?'],
        nextStep: 'Scaffold event store package in Antigravity',
        tags: ['architecture', 'events'],
        source: 'bridge',
      });

      expect(cpRes.bridgePath).toBeTruthy();
      expect(fs.existsSync(cpRes.bridgePath!)).toBe(true);

      const agThread = await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'ag-build-1',
        sourceKind: 'watcher',
        title: 'Build event store',
        turns: [{ turnIndex: 0, role: 'user', content: 'Pull Gemini event sourcing spec and scaffold' }],
      });

      const handoff1 = store.getHandoff(`braid://${cpRes.thread.id}`, {
        linkFromCurrent: { harness: 'antigravity', externalId: 'ag-build-1' },
      });
      expect(handoff1.mode).toBe('checkpoint');
      expect(handoff1.threadKind).toBe('task');
      expect(handoff1.checkpoint?.decisions).toContain('Use ULID event IDs');
      expect(handoff1.lineage?.length).toBe(1);
      expect(handoff1.lineage?.[0].thread.id).toBe(agThread.id);
      expect(handoff1.lineage?.[0].direction).toBe('downstream');

      // Branch 2: Short raw thread -> full_raw
      const shortThread = await store.upsertThreadWithTurns({
        harness: 'codex',
        externalId: 'codex-short',
        sourceKind: 'watcher',
        title: 'Quick regex fix',
        turns: [
          { turnIndex: 0, role: 'user', content: 'Fix my ISO date regex' },
          { turnIndex: 1, role: 'assistant', content: 'Use /^\\d{4}-\\d{2}-\\d{2}$/' },
        ],
      });
      const handoff2 = store.getHandoff(shortThread.id);
      expect(handoff2.mode).toBe('full_raw');
      expect(handoff2.turns).toHaveLength(2);
      expect(handoff2.omittedTurnRange).toBeNull();

      // Branch 3: Long raw thread -> sliced_raw + searchInThread + getTurns drilldown
      const manyTurns = Array.from({ length: 24 }, (_, idx) => ({
        turnIndex: idx,
        role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
        content:
          idx === 11
            ? 'CRITICAL MIDDLE DETAIL: The JWT signing algorithm MUST be EdDSA with 15 minute expiry.'
            : `Turn ${idx}: discussing general system architecture details and edge cases ${'lorem ipsum '.repeat(45)}`,
      }));
      const longThread = await store.upsertThreadWithTurns({
        harness: 'claude-code',
        externalId: 'cc-long',
        sourceKind: 'watcher',
        title: 'Long auth refactor',
        turns: manyTurns,
      });

      const handoff3 = store.getHandoff(longThread.id, { maxTokens: 1200 });
      expect(handoff3.mode).toBe('sliced_raw');
      expect(handoff3.omittedTurnRange).not.toBeNull();
      expect(handoff3.turns?.[0].turnIndex).toBe(0);
      expect(handoff3.turns?.[handoff3.turns.length - 1].turnIndex).toBe(23);
      expect(handoff3.drilldownHint).toContain('search_in_thread');

      // Tier-2 drilldown finds exact middle turn 11
      const inThreadHits = await store.searchInThread(longThread.id, 'EdDSA JWT expiry');
      expect(inThreadHits[0].turnIndex).toBe(11);

      const slice = store.getTurns(longThread.id, 10, 12);
      expect(slice.turns.map((t) => t.turnIndex)).toEqual([10, 11, 12]);
    } finally {
      store.close();
    }
  });

  it('redacts common API secrets before returning handoffs', async () => {
    const tmp = makeTempDir();
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
    });

    try {
      const fakeAnthropicKey = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
      const fakeGithubToken = ['ghp', 'abcdefghijklmnopqrstuvwxyz123456'].join('_');
      const sample = `Use key ${fakeAnthropicKey} and ${fakeGithubToken}`;
      const redacted = redactSecretsInText(sample);
      expect(redacted.count).toBe(2);
      expect(redacted.text).not.toContain(fakeAnthropicKey);
      expect(redacted.text).not.toContain(fakeGithubToken);

      const thread = await store.upsertThreadWithTurns({
        harness: 'claude-code',
        externalId: 'sec-1',
        sourceKind: 'watcher',
        title: 'Key leak test',
        turns: [{ turnIndex: 0, role: 'user', content: sample }],
      });

      const handoff = store.getHandoff(thread.id);
      expect(handoff.redactedSecretCount).toBe(2);
      expect(handoff.turns?.[0].content).toContain('[REDACTED:ANTHROPIC_KEY]');
      expect(handoff.turns?.[0].content).toContain('[REDACTED:GITHUB_TOKEN]');
    } finally {
      store.close();
    }
  });

  it('preserves curated checkpoint title and stable INDEX.md brief link across passive re-ingests', async () => {
    const tmp = makeTempDir();
    const dbPath = path.join(tmp, 'braid.db');
    const bridgeDir = path.join(tmp, 'bridge');
    const store = new BraidStore({
      dbPath,
      embedder: new HashEmbedder(),
      bridgeDir,
    });

    try {
      // 1. Passive watcher creates thread from raw prompt
      await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'conv-abc',
        sourceKind: 'watcher',
        title: 'raw messy first user prompt text...',
        updatedAt: '2026-12-16T10:00:00Z',
        turns: [{ turnIndex: 0, role: 'user', content: 'raw messy first user prompt text...' }],
      });

      // 2. Explicit checkpoint sets curated title and mirrors brief to bridge
      const cp = await store.createCheckpoint({
        harness: 'antigravity',
        externalId: 'conv-abc',
        title: 'Braid v1 Architecture & Build',
        goal: 'Build Braid local AI hub',
        decisions: ['Use SQLite WAL + sqlite-vec'],
      });

      expect(cp.thread.title).toBe('Braid v1 Architecture & Build');
      expect(cp.bridgePath && fs.existsSync(cp.bridgePath)).toBe(true);

      // 3. Passive watcher re-ingests next day with new turns and raw prompt title
      const afterPassive = await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'conv-abc',
        sourceKind: 'watcher',
        title: 'raw messy first user prompt text...',
        updatedAt: '2026-12-17T09:00:00Z',
        turns: [
          { turnIndex: 0, role: 'user', content: 'raw messy first user prompt text...' },
          { turnIndex: 1, role: 'assistant', content: 'Added new feature.' },
        ],
        replaceAllTurns: true,
      });

      expect(afterPassive.title).toBe('Braid v1 Architecture & Build');
      expect(afterPassive.turnCount).toBe(2);

      // Verify INDEX.md still points to the exact existing brief file on disk
      const indexMd = fs.readFileSync(path.join(bridgeDir, 'INDEX.md'), 'utf8');
      const linkMatch = indexMd.match(/\[brief\]\((briefs\/[^)]+)\)/);
      expect(linkMatch).not.toBeNull();
      expect(fs.existsSync(path.join(bridgeDir, linkMatch![1]))).toBe(true);

      // Simulate legacy corrupted title in DB and confirm constructor self-heals it
      store.db.prepare("UPDATE threads SET title = 'corrupted raw title' WHERE id = ?").run(cp.thread.id);
    } finally {
      store.close();
    }

    const reopened = new BraidStore({ dbPath, embedder: new HashEmbedder(), bridgeDir });
    try {
      const threads = reopened.listThreads({ harness: 'antigravity' });
      expect(threads[0].title).toBe('Braid v1 Architecture & Build');
    } finally {
      reopened.close();
    }
  });

  it('normalizes mixed timezone timestamps to UTC so All Harnesses sorts accurately newest-first', async () => {
    const tmp = makeTempDir();
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
    });

    try {
      // 15:30-05:00 is 20:30Z (NEWER than 19:00Z, even though '15:30' < '19:00' lexicographically!)
      const newerOffset = await store.upsertThreadWithTurns({
        harness: 'codex',
        externalId: 'tz-newer',
        sourceKind: 'watcher',
        title: 'Newer local offset thread',
        updatedAt: '2026-12-16T15:30:00-05:00',
        turns: [{ turnIndex: 0, role: 'user', content: 'hello' }],
      });
      const olderUtc = await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'tz-older',
        sourceKind: 'watcher',
        title: 'Older UTC thread',
        updatedAt: '2026-12-16T19:00:00Z',
        turns: [{ turnIndex: 0, role: 'user', content: 'hello' }],
      });

      const list = store.listThreads({ limit: 10 });
      expect(list.map((t) => t.id)).toEqual([newerOffset.id, olderUtc.id]);
      expect(list[0].updatedAt).toBe('2026-12-16T20:30:00.000Z');
    } finally {
      store.close();
    }
  });

  it('supports shared collaboration rooms, bridge room mirroring, and promotion to consensus checkpoint', async () => {
    const tmp = makeTempDir();
    const bridgeDir = path.join(tmp, 'bridge');
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
      bridgeDir,
    });

    try {
      const p1 = store.postToRoom({
        room: 'pricing-idea',
        title: 'Usage-Based Pricing Brainstorm',
        topic: 'Compare seat-based vs usage-based pricing for Braid Pro',
        authorHarness: 'claude-chat',
        postKind: 'proposal',
        content: 'Keep core 100% open-source MIT; offer optional paid team sync.',
      });

      const p2 = store.postToRoom({
        room: 'room://pricing-idea',
        authorHarness: 'chatgpt',
        postKind: 'critique',
        replyToSeq: 1,
        content: 'Team sync risks eroding local-first trust unless end-to-end encrypted.',
      });

      expect(p1.post.seq).toBe(1);
      expect(p2.post.seq).toBe(2);
      expect(p2.room.participants).toEqual(['claude-chat', 'chatgpt']);
      expect(p2.bridgeRoomPath && fs.existsSync(p2.bridgeRoomPath)).toBe(true);

      const roomMd = fs.readFileSync(p2.bridgeRoomPath!, 'utf8');
      expect(roomMd).toContain('Usage-Based Pricing Brainstorm');
      expect(roomMd).toContain('claude-chat');
      expect(roomMd).toContain('chatgpt');

      const indexMd = fs.readFileSync(path.join(bridgeDir, 'INDEX.md'), 'utf8');
      expect(indexMd).toContain('Active Collaboration Rooms');
      expect(indexMd).toContain('room://pricing-idea');

      const incremental = store.getRoomDetail('pricing-idea', 1);
      expect(incremental?.posts).toHaveLength(1);
      expect(incremental?.posts[0].seq).toBe(2);

      const promoted = await store.promoteRoomToCheckpoint('pricing-idea', {
        decisions: ['Core stays 100% local MIT', 'Optional E2E-encrypted sync later'],
      });
      expect(promoted.room.status).toBe('converged');
      expect(promoted.room.consensusThreadId).toBe(promoted.thread.id);
      expect(promoted.thread.threadKind).toBe('brief');
      expect(promoted.bridgePath && fs.existsSync(promoted.bridgePath)).toBe(true);

      const deleted = store.deleteRoom('pricing-idea');
      expect(deleted).toBe(true);
      expect(store.getRoom('pricing-idea')).toBeNull();
      expect(fs.existsSync(p2.bridgeRoomPath!)).toBe(false);
    } finally {
      store.close();
    }
  });

  it('ranks exact thread titles with version numbers #1 in hybrid search', async () => {
    const tmp = makeTempDir();
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
    });

    try {
      await store.upsertThreadWithTurns({
        harness: 'cursor',
        externalId: 'old-sw',
        sourceKind: 'watcher',
        title: 'Old Shopify exploration',
        turns: [
          {
            turnIndex: 0,
            role: 'user',
            content: 'ShipWeaver ShipWeaver ShipWeaver extension settings and checkout customization.',
          },
        ],
      });

      const target = await store.upsertThreadWithTurns({
        harness: 'claude-code',
        externalId: 'sw-4-0',
        sourceKind: 'watcher',
        title: 'ShipWeaver 4.0',
        turns: [
          {
            turnIndex: 0,
            role: 'user',
            content: 'Read docs/technical_overview.md to understand the app architecture.',
          },
        ],
      });

      const hits = await store.searchThreads({ query: 'ShipWeaver 4.0', limit: 5 });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].threadId).toBe(target.id);
      expect(hits[0].title).toBe('ShipWeaver 4.0');
    } finally {
      store.close();
    }
  });

  it('supports custom projects, multi-hop lineage chains, rich browse snippets, and home feed', async () => {
    const tmp = makeTempDir();
    const store = new BraidStore({
      dbPath: path.join(tmp, 'braid.db'),
      embedder: new HashEmbedder(),
    });

    try {
      const t1 = await store.upsertThreadWithTurns({
        harness: 'chatgpt',
        externalId: 'chain-1',
        sourceKind: 'import',
        title: 'Checkout rules brainstorm',
        updatedAt: '2026-12-16T10:00:00Z',
        turns: [{ turnIndex: 0, role: 'user', content: 'Let us explore mixed-cart delivery rules.' }],
      });

      const cp2 = await store.createCheckpoint({
        harness: 'claude-chat',
        title: 'Checkout delivery rules review',
        goal: 'Hide local delivery rates when mixed carts contain ineligible items.',
        decisions: ['Match every product in collection', 'Hide local rates for mixed carts'],
        nextStep: 'Confirm merchant checkout settings',
        continuedFrom: t1.id,
      });

      const t3 = await store.upsertThreadWithTurns({
        harness: 'cursor',
        externalId: 'chain-3',
        sourceKind: 'watcher',
        title: 'Implement checkout delivery guard',
        workspace: 'checkout-app',
        updatedAt: '2026-12-17T12:00:00Z',
        turns: [{ turnIndex: 0, role: 'user', content: 'Implemented mixed-cart guard in CartRule.ts.' }],
      });
      store.linkThreads(cp2.thread.id, t3.id, 'continued_in', 'Built in Cursor');

      // 1. Multi-hop lineage chain from middle node covers all 3 hops in order
      const chain = store.getLineageChain(cp2.thread.id);
      expect(chain.map((n) => n.id)).toEqual([t1.id, cp2.thread.id, t3.id]);
      expect(chain[1].isCurrent).toBe(true);

      // 2. Custom project groups matching threads across harnesses via queryHint
      const proj = store.createProject({ name: 'Checkout', queryHint: 'checkout' });
      expect(proj.threadCount).toBe(3);
      const projHits = await store.searchThreads({ query: '', workspace: proj.slug, limit: 10 });
      expect(projHits.length).toBe(3);

      // 3. Rich browse snippet returns checkpoint goal instead of repeating title
      const cpHit = projHits.find((h) => h.threadId === cp2.thread.id);
      expect(cpHit?.snippet).toContain('Hide local delivery rates');

      // 4. Home feed surfaces hero with lineage chain & projects
      const home = store.getHomeFeed();
      expect(home.hero).not.toBeNull();
      expect(home.hero!.lineageChain.length).toBe(3);
      expect(home.projects.some((p) => p.slug === proj.slug)).toBe(true);
      expect(home.recentActivity.length).toBeGreaterThan(0);

      // 5. Reassign workspace & delete custom project
      const reassigned = store.updateThreadWorkspace(t1.id, 'checkout-app');
      expect(reassigned?.workspace).toBe('checkout-app');
      expect(store.deleteProject(proj.slug)).toBe(true);
    } finally {
      store.close();
    }
  });

  it('preserves authoritative native harness thread titles across checkpoints and heals previously renamed threads', async () => {
    const tmp = makeTempDir();
    const dbPath = path.join(tmp, 'braid.db');
    const store = new BraidStore({ dbPath, embedder: new HashEmbedder() });

    try {
      // 1. Thread ingested with an authentic native sidebar title
      const nativeThread = await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'ag-native-1',
        sourceKind: 'watcher',
        title: 'AI Harness Integration Hub',
        metadata: { native_title: 'AI Harness Integration Hub', title_source: 'native' },
        turns: [{ turnIndex: 0, role: 'user', content: 'Build an AI hub' }],
      });
      expect(nativeThread.title).toBe('AI Harness Integration Hub');

      // 2. Checkpoint arrives with a different LLM-invented title -> thread keeps native sidebar title!
      const cp = await store.createCheckpoint({
        harness: 'antigravity',
        externalId: 'ag-native-1',
        title: 'Braid v1 Design, Build & Multi-Harness Setup',
        goal: 'Build Braid',
        decisions: ['Use SQLite WAL'],
      });
      expect(cp.thread.title).toBe('AI Harness Integration Hub');
      expect(cp.checkpoint.title).toBe('Braid v1 Design, Build & Multi-Harness Setup');

      // 3. Previously checkpoint-renamed thread heals back to native sidebar title on adapter re-ingest
      await store.createCheckpoint({
        harness: 'antigravity',
        externalId: 'ag-legacy-1',
        title: 'Invented Checkpoint Summary Title',
        goal: 'Legacy goal',
      });
      const healed = await store.upsertThreadWithTurns({
        harness: 'antigravity',
        externalId: 'ag-legacy-1',
        sourceKind: 'watcher',
        title: 'Real Native Sidebar Name',
        metadata: { native_title: 'Real Native Sidebar Name', title_source: 'native' },
        turns: [{ turnIndex: 0, role: 'user', content: 'Hello' }],
      });
      expect(healed.title).toBe('Real Native Sidebar Name');
    } finally {
      store.close();
    }

    // 4. Reopening the DB does not clobber native sidebar titles back to checkpoint titles
    const reopened = new BraidStore({ dbPath, embedder: new HashEmbedder() });
    try {
      const threads = reopened.listThreads({ harness: 'antigravity' });
      const titles = new Map(threads.map((t) => [t.externalId, t.title]));
      expect(titles.get('ag-native-1')).toBe('AI Harness Integration Hub');
      expect(titles.get('ag-legacy-1')).toBe('Real Native Sidebar Name');
    } finally {
      reopened.close();
    }
  });
});
