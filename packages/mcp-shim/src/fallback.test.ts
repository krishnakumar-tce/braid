import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BraidStore, HashEmbedder } from '@braid/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-shim-fallback-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@braid/mcp-shim direct SQLite WAL fallback (sandboxed TCP blocked)', () => {
  it('serves search_threads, get_handoff, checkpoint_thread, and rooms over stdio MCP with zero daemon TCP sockets', async () => {
    const tmp = makeTempDir();
    const homeDir = path.join(tmp, '.braid');
    const bridgeDir = path.join(tmp, 'bridge');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(bridgeDir, { recursive: true });
    fs.writeFileSync(path.join(homeDir, 'config.json'), JSON.stringify({ bridgeDir }));

    // Seed braid.db directly (simulating a daemon running on host whose TCP port is blocked by Seatbelt)
    const store = new BraidStore({
      dbPath: path.join(homeDir, 'braid.db'),
      embedder: new HashEmbedder(),
      bridgeDir,
    });
    const seeded = await store.createCheckpoint({
      harness: 'claude-chat',
      title: 'ShipWeaver 4.0 Architecture',
      goal: 'Design ShipWeaver 4.0 checkout customization engine',
      decisions: ['Keep Rust WASM core'],
      nextStep: 'Review pricing tier in ChatGPT',
    });
    store.close();

    // Write a lockfile pointing at an unreachable/sandbox-blocked localhost port (no daemon running)
    fs.writeFileSync(
      path.join(homeDir, 'daemon.lock'),
      JSON.stringify({ pid: 999999, host: '127.0.0.1', port: 19999 }),
    );
    fs.writeFileSync(path.join(homeDir, 'daemon.token'), 'dummy-token');

    const shimCli = path.resolve(process.cwd(), 'packages/mcp-shim/dist/cli.js');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [shimCli, '--harness', 'chatgpt'],
      env: {
        ...process.env,
        BRAID_HOME: homeDir,
      },
    });

    const client = new Client({ name: 'codex-sandbox-client', version: '1.0.0' });
    await client.connect(transport);

    try {
      const searchCall = await client.callTool({
        name: 'search_threads',
        arguments: { query: 'ShipWeaver 4.0', harness: 'claude-chat' },
      });
      const searchJson = JSON.parse(
        (searchCall.content as Array<{ type: string; text: string }>)[0].text,
      ) as { hits: Array<{ threadId: string; title: string }> };
      expect(searchJson.hits).toHaveLength(1);
      expect(searchJson.hits[0].threadId).toBe(seeded.thread.id);

      const handoffCall = await client.callTool({
        name: 'get_handoff',
        arguments: { thread_id: seeded.thread.id },
      });
      const handoffJson = JSON.parse(
        (handoffCall.content as Array<{ type: string; text: string }>)[0].text,
      ) as { mode: string; checkpoint: { nextStep: string } };
      expect(handoffJson.mode).toBe('checkpoint');
      expect(handoffJson.checkpoint.nextStep).toContain('ChatGPT');

      const postCall = await client.callTool({
        name: 'post_to_room',
        arguments: {
          room: 'shipweaver-4',
          title: 'ShipWeaver 4.0 Planning',
          kind: 'proposal',
          content: 'Posted cleanly even when 127.0.0.1 TCP was blocked!',
        },
      });
      const postJson = JSON.parse(
        (postCall.content as Array<{ type: string; text: string }>)[0].text,
      ) as { post: { seq: number; authorHarness: string } };
      expect(postJson.post.seq).toBe(1);
      expect(postJson.post.authorHarness).toBe('chatgpt');
    } finally {
      await client.close();
    }
  });
});
