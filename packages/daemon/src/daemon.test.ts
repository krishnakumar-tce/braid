import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { BraidDaemon } from './server.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-daemon-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@braid/daemon + @braid/mcp-shim end-to-end', () => {
  it('ingests Gemini Bridge checkpoint, enforces auth, mirrors MCP checkpoints, and responds over real stdio MCP', async () => {
    const tmp = makeTempDir();
    const homeDir = path.join(tmp, '.braid');
    const bridgeDir = path.join(tmp, 'bridge');
    const importsDir = path.join(tmp, 'imports');

    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      JSON.stringify({
        bridgeDir,
        importsDir,
        enabledAdapters: ['gemini-bridge', 'exports'],
      }),
    );

    const daemon = new BraidDaemon({
      homeDir,
      port: 0,
      embedderKind: 'hash',
    });

    const { port } = await daemon.start({ scanOnStart: false, enableWatchers: false });
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Health check is accessible without auth, protected endpoints require Bearer token
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);

      const unauthRes = await fetch(`${baseUrl}/api/search?q=cache`);
      expect(unauthRes.status).toBe(401);

      // 1b. Bundled Web UI serves index.html and sets HttpOnly SameSite=Strict session cookie
      const uiRes = await fetch(`${baseUrl}/`);
      expect(uiRes.status).toBe(200);
      const html = await uiRes.text();
      expect(html).toContain('Braid');
      const setCookie = uiRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('braid_session=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');

      // 2. Drop a Gemini Mac checkpoint Markdown file into bridge/checkpoints/
      const cpFile = path.join(bridgeDir, 'checkpoints', '2026-12-16-rate-limiter.md');
      fs.writeFileSync(
        cpFile,
        `---
title: Token Bucket Rate Limiter Design
harness: gemini-mac
thread_kind: task
tags: [rate-limit, api, redis]
---

## Goal
Design a sliding-window + token-bucket rate limiter for the public gateway.

## Decisions
- Use Redis Lua scripts for atomic token refill.
- Return Retry-After headers on 429 responses.

## Next Step
Implement middleware in Antigravity.
`,
      );

      const scanned = await daemon.ingestion.scanAll();
      expect(scanned).toBe(1);

      // 3. Connect real MCP Client over stdio to packages/mcp-shim/dist/cli.js
      const shimCli = path.resolve(process.cwd(), 'packages/mcp-shim/dist/cli.js');
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [shimCli],
        env: {
          ...process.env,
          BRAID_HOME: homeDir,
        },
      });
      const mcpClient = new Client({ name: 'braid-test-client', version: '0.1.0' });
      await mcpClient.connect(transport);

      try {
        const listed = await mcpClient.listTools();
        const toolNames = listed.tools.map((t) => t.name).sort();
        expect(toolNames).toEqual([
          'checkpoint_thread',
          'get_handoff',
          'get_turns',
          'link_threads',
          'list_rooms',
          'post_to_room',
          'read_room',
          'search_in_thread',
          'search_threads',
        ]);

        // Search from "Antigravity" via MCP
        const searchCall = await mcpClient.callTool({
          name: 'search_threads',
          arguments: { query: 'Redis Lua token bucket rate limiter', harness: 'gemini-mac' },
        });
        const searchText = (searchCall.content as Array<{ type: string; text: string }>)[0].text;
        const searchJson = JSON.parse(searchText) as {
          hits: Array<{ threadId: string; title: string; hasCheckpoint: boolean }>;
        };
        expect(searchJson.hits.length).toBeGreaterThan(0);
        expect(searchJson.hits[0].title).toBe('Token Bucket Rate Limiter Design');
        expect(searchJson.hits[0].hasCheckpoint).toBe(true);

        const geminiThreadId = searchJson.hits[0].threadId;

        // Pull handoff via MCP
        const handoffCall = await mcpClient.callTool({
          name: 'get_handoff',
          arguments: { thread_id: `braid://${geminiThreadId}` },
        });
        const handoffJson = JSON.parse(
          (handoffCall.content as Array<{ type: string; text: string }>)[0].text,
        ) as { mode: string; checkpoint: { nextStep: string } };
        expect(handoffJson.mode).toBe('checkpoint');
        expect(handoffJson.checkpoint.nextStep).toContain('Antigravity');

        // Save downstream checkpoint from Antigravity via MCP and auto-link lineage
        const cpCall = await mcpClient.callTool({
          name: 'checkpoint_thread',
          arguments: {
            title: 'Rate Limiter Middleware Implemented',
            goal: 'Implemented Redis Lua rate limiter middleware in TypeScript',
            harness: 'antigravity',
            decisions: ['Used atomic EVALSHA script'],
            next_step: 'Run load test in staging',
            continued_from: `braid://${geminiThreadId}`,
            tags: ['rate-limit', 'implemented'],
          },
        });
        const cpJson = JSON.parse(
          (cpCall.content as Array<{ type: string; text: string }>)[0].text,
        ) as { threadId: string; bridgePath: string };

        // Verify mirrored back into bridge/briefs/antigravity/ for Gemini Mac to read
        expect(fs.existsSync(cpJson.bridgePath)).toBe(true);
        const mirrored = fs.readFileSync(cpJson.bridgePath, 'utf8');
        expect(mirrored).toContain('Rate Limiter Middleware Implemented');

        // Verify lineage edge recorded between Gemini Mac -> Antigravity
        const detailRes = await fetch(`${baseUrl}/api/threads/${geminiThreadId}`, {
          headers: { Authorization: `Bearer ${daemon.token}` },
        });
        const detail = (await detailRes.json()) as {
          lineage: Array<{ direction: string; thread: { id: string; harness: string } }>;
        };
        expect(detail.lineage).toHaveLength(1);
        expect(detail.lineage[0].direction).toBe('downstream');
        expect(detail.lineage[0].thread.id).toBe(cpJson.threadId);
        expect(detail.lineage[0].thread.harness).toBe('antigravity');
      } finally {
        await mcpClient.close();
      }
    } finally {
      await daemon.stop();
    }
  });

  it('auto-defaults harness from BRAID_HARNESS and auto-links continued_from after get_handoff', async () => {
    const tmp = makeTempDir();
    const homeDir = path.join(tmp, '.braid');
    const bridgeDir = path.join(tmp, 'bridge');
    const importsDir = path.join(tmp, 'imports');

    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      JSON.stringify({
        bridgeDir,
        importsDir,
        enabledAdapters: ['gemini-bridge'],
      }),
    );

    const daemon = new BraidDaemon({
      homeDir,
      port: 0,
      embedderKind: 'hash',
    });

    const { port } = await daemon.start({ scanOnStart: false, enableWatchers: false });
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Seed an upstream Gemini Mac checkpoint
      const upstream = await daemon.store.createCheckpoint({
        harness: 'gemini-mac',
        title: 'GraphQL Federation Idea',
        goal: 'Explore federated GraphQL gateway over three services',
        decisions: ['Use Apollo Router'],
        nextStep: 'Critique in Claude Chat',
        source: 'bridge',
      });

      const shimCli = path.resolve(process.cwd(), 'packages/mcp-shim/dist/cli.js');
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [shimCli],
        env: {
          ...process.env,
          BRAID_HOME: homeDir,
          BRAID_HARNESS: 'claude-chat',
        },
      });
      const mcpClient = new Client({ name: 'braid-autodefault-client', version: '0.1.0' });
      await mcpClient.connect(transport);

      try {
        // 1. Pull upstream handoff (records lastPulledThreadId inside this shim session)
        await mcpClient.callTool({
          name: 'get_handoff',
          arguments: { thread_id: `braid://${upstream.thread.id}` },
        });

        // 2. Call checkpoint_thread WITHOUT harness or continued_from
        const cpCall = await mcpClient.callTool({
          name: 'checkpoint_thread',
          arguments: {
            title: 'Federation Critique & Schema Plan',
            goal: 'Reviewed federation tradeoffs and drafted subgraph boundaries',
            decisions: ['Keep billing as REST behind BFF'],
          },
        });
        const cpJson = JSON.parse(
          (cpCall.content as Array<{ type: string; text: string }>)[0].text,
        ) as { threadId: string; bridgePath: string };

        // Verify BRAID_HARNESS was stamped and continued_in lineage edge was auto-created
        const detailRes = await fetch(`${baseUrl}/api/threads/${cpJson.threadId}`, {
          headers: { Authorization: `Bearer ${daemon.token}` },
        });
        const detail = (await detailRes.json()) as {
          thread: { harness: string };
          lineage: Array<{
            direction: string;
            edge: { relation: string };
            thread: { id: string; harness: string };
          }>;
        };
        expect(detail.thread.harness).toBe('claude-chat');
        expect(detail.lineage).toHaveLength(1);
        expect(detail.lineage[0].direction).toBe('upstream');
        expect(detail.lineage[0].edge.relation).toBe('continued_in');
        expect(detail.lineage[0].thread.id).toBe(upstream.thread.id);
        expect(detail.lineage[0].thread.harness).toBe('gemini-mac');

        // 3. Updating the same pulled thread directly should NOT self-link or throw
        const sameThreadUpdate = await mcpClient.callTool({
          name: 'checkpoint_thread',
          arguments: {
            thread_id: upstream.thread.id,
            title: 'GraphQL Federation Idea (Updated)',
            goal: 'Updated goal on same thread',
          },
        });
        expect(sameThreadUpdate.isError).not.toBe(true);
      } finally {
        await mcpClient.close();
      }

      // 4. Verify --harness CLI arg and MCP clientInfo fallback when env var is stripped
      const transportNoEnv = new StdioClientTransport({
        command: process.execPath,
        args: [shimCli],
        env: {
          ...process.env,
          BRAID_HOME: homeDir,
          BRAID_HARNESS: '',
        },
      });
      const codexClient = new Client({ name: 'codex-mcp-client', version: '1.0.0' });
      await codexClient.connect(transportNoEnv);
      try {
        const res = await codexClient.callTool({
          name: 'checkpoint_thread',
          arguments: {
            title: 'Codex Client Inference Check',
            goal: 'Verify clientInfo fallback resolves chatgpt even if env is stripped',
          },
        });
        const parsed = JSON.parse(
          (res.content as Array<{ type: string; text: string }>)[0].text,
        ) as { threadId: string };
        expect(daemon.store.getThread(parsed.threadId)?.harness).toBe('chatgpt');
      } finally {
        await codexClient.close();
      }
    } finally {
      await daemon.stop();
    }
  });

  it('supports Mode A shared rooms (MCP + Gemini Bridge inbox) and Mode B automated multi-round debate with consensus checkpoint', async () => {
    const tmp = makeTempDir();
    const homeDir = path.join(tmp, '.braid');
    const bridgeDir = path.join(tmp, 'bridge');
    const importsDir = path.join(tmp, 'imports');

    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      JSON.stringify({
        bridgeDir,
        importsDir,
        enabledAdapters: ['gemini-bridge', 'room-bridge'],
      }),
    );

    const daemon = new BraidDaemon({
      homeDir,
      port: 0,
      embedderKind: 'hash',
      runnerDetector: () => [
        { id: 'claude-code', label: 'Claude (CLI)', available: true, binaryPath: '/mock/claude', installHint: '' },
        { id: 'codex', label: 'ChatGPT / Codex (CLI)', available: true, binaryPath: '/mock/codex', installHint: '' },
      ],
      debateExecutor: async ({ participant, prompt }) => {
        if (prompt.includes('neutral synthesizer')) {
          return [
            '## Consensus & Agreements',
            '- Ship local-first shared rooms with Folder Bridge support.',
            '## Key Tradeoffs & Open Disagreements',
            '- Parallel vs sequential turn order in long debates.',
            '## Recommended Decision',
            'Use parallel Round 1 fan-out and anti-sycophancy Round 2 critiques.',
            '## Concrete Next Step',
            'Launch Braid v1.1 on GitHub with Rooms demo.',
          ].join('\n');
        }
        return `[${participant}] Concrete take addressing the room topic.`;
      },
    });

    const { port } = await daemon.start({ scanOnStart: false, enableWatchers: false });
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const shimCli = path.resolve(process.cwd(), 'packages/mcp-shim/dist/cli.js');
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [shimCli, '--harness', 'claude-chat'],
        env: { ...process.env, BRAID_HOME: homeDir },
      });
      const mcpClient = new Client({ name: 'claude-room-client', version: '1.0.0' });
      await mcpClient.connect(transport);

      try {
        // Mode A: Claude posts proposal to a new room via MCP
        const postRes = await mcpClient.callTool({
          name: 'post_to_room',
          arguments: {
            room: 'launch-strategy',
            title: 'Braid Open-Source Launch Strategy',
            topic: 'How should we position Braid for developers?',
            kind: 'proposal',
            content: 'Lead with zero-copy MCP handoffs between Claude, ChatGPT, and Gemini Mac.',
          },
        });
        const postJson = JSON.parse(
          (postRes.content as Array<{ type: string; text: string }>)[0].text,
        ) as { room: { slug: string }; post: { seq: number; authorHarness: string } };
        expect(postJson.post.seq).toBe(1);
        expect(postJson.post.authorHarness).toBe('claude-chat');

        // Gemini Mac drops a reply into bridge/rooms/inbox/
        const inboxFile = path.join(bridgeDir, 'rooms', 'inbox', 'launch-strategy-reply.md');
        fs.writeFileSync(
          inboxFile,
          `---
room: launch-strategy
harness: gemini-mac
kind: critique
reply_to: 1
---

Also showcase live multi-harness debates so users see two AIs refining an idea side by side.`,
        );
        await daemon.ingestion.scanAll();

        // Read incremental updates via MCP read_room(since_seq: 1)
        const readRes = await mcpClient.callTool({
          name: 'read_room',
          arguments: { room: 'room://launch-strategy', since_seq: 1 },
        });
        const readJson = JSON.parse(
          (readRes.content as Array<{ type: string; text: string }>)[0].text,
        ) as { posts: Array<{ seq: number; authorHarness: string }> };
        expect(readJson.posts).toHaveLength(1);
        expect(readJson.posts[0].authorHarness).toBe('gemini-mac');
      } finally {
        await mcpClient.close();
      }

      // Mode B: Run automated 2-round debate + synthesis between claude-code & codex
      const { promise } = daemon.debate.startDebate({
        roomRef: 'launch-strategy',
        participants: ['claude-code', 'codex'],
        rounds: 2,
        synthesize: true,
      });
      await promise;

      const roomRes = await fetch(`${baseUrl}/api/rooms/launch-strategy`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      });
      const roomDetail = (await roomRes.json()) as {
        room: { status: string; consensusThreadId: string | null; participants: string[] };
        posts: Array<{ postKind: string; authorHarness: string }>;
        debate: { phase: string; running: boolean };
      };

      expect(roomDetail.room.status).toBe('converged');
      expect(roomDetail.room.consensusThreadId).toBeTruthy();
      expect(roomDetail.debate.phase).toBe('done');
      // 2 initial posts + (2 rounds * 2 participants) + 1 synthesis = 7 posts
      expect(roomDetail.posts).toHaveLength(7);
      expect(roomDetail.posts[roomDetail.posts.length - 1].postKind).toBe('synthesis');

      // Consensus checkpoint is immediately pullable via normal Braid handoff API!
      const handoffRes = await fetch(
        `${baseUrl}/api/threads/${roomDetail.room.consensusThreadId}/handoff`,
        { headers: { Authorization: `Bearer ${daemon.token}` } },
      );
      const handoff = (await handoffRes.json()) as { mode: string; checkpoint: { nextStep: string } };
      expect(handoff.mode).toBe('checkpoint');
      expect(handoff.checkpoint.nextStep).toContain('Launch Braid');
    } finally {
      await daemon.stop();
    }
  });
});
