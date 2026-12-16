#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBraidPaths } from '@braid/core';
import { BraidDaemon } from './server.js';

const args = process.argv.slice(2);
const command = args[0] ?? 'start';

function getFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function readLock(lockPath: string): { pid: number; host: string; port: number } | null {
  if (!fs.existsSync(lockPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      pid: number;
      host: string;
      port: number;
    };
  } catch {
    return null;
  }
}

async function runStart(): Promise<void> {
  const portArg = getFlag('--port');
  const embedderArg = getFlag('--embedder') as 'onnx' | 'hash' | undefined;
  const daemon = new BraidDaemon({
    port: portArg ? Number(portArg) : undefined,
    embedderKind: embedderArg,
  });

  const { host, port } = await daemon.start();
  console.log(`[braid] Daemon running at http://${host}:${port}`);
  console.log(`[braid] Database:      ${daemon.paths.dbPath}`);
  console.log(`[braid] Folder Bridge: ${daemon.paths.bridgeDir}`);
  console.log(`[braid] Imports Drop:  ${daemon.paths.importsDir}`);

  const shutdown = async () => {
    console.log('\n[braid] Shutting down...');
    await daemon.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function runStatus(): Promise<void> {
  const { paths, config } = resolveBraidPaths();
  const lock = readLock(paths.lockPath);
  const host = lock?.host ?? config.host;
  const port = lock?.port ?? config.port;

  try {
    const res = await fetch(`http://${host}:${port}/api/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      pid: number;
      port: number;
      embedder: string;
      bridgeDir: string;
      stats: { totalThreads: number; totalTurns: number; totalCheckpoints: number; totalEdges: number };
    };
    console.log(`Braid daemon: RUNNING (pid ${data.pid}, http://${host}:${data.port})`);
    console.log(`Embedder:     ${data.embedder}`);
    console.log(`Bridge dir:   ${data.bridgeDir}`);
    console.log(
      `Indexed:      ${data.stats.totalThreads} threads, ${data.stats.totalTurns} turns, ${data.stats.totalCheckpoints} checkpoints, ${data.stats.totalEdges} lineage links`,
    );
  } catch {
    console.log('Braid daemon: STOPPED');
    console.log('Start it with: braid start');
    process.exitCode = 1;
  }
}

async function runStop(): Promise<void> {
  const { paths } = resolveBraidPaths();
  const lock = readLock(paths.lockPath);
  if (!lock) {
    console.log('No running Braid daemon found.');
    return;
  }
  try {
    process.kill(lock.pid, 'SIGTERM');
    console.log(`Sent SIGTERM to Braid daemon (pid ${lock.pid}).`);
  } catch {
    console.log(`Daemon pid ${lock.pid} is not running; removing stale lockfile.`);
    try {
      fs.unlinkSync(paths.lockPath);
    } catch {
      // ignore
    }
  }
}

async function runSearch(): Promise<void> {
  const query = args
    .slice(1)
    .filter((a, i, arr) => !a.startsWith('--') && !(i > 0 && arr[i - 1].startsWith('--')))
    .join(' ');
  const harness = getFlag('--harness');
  const limit = getFlag('--limit') ?? '10';

  const { paths, config } = resolveBraidPaths();
  const lock = readLock(paths.lockPath);
  const host = lock?.host ?? config.host;
  const port = lock?.port ?? config.port;
  const token = fs.existsSync(paths.tokenPath) ? fs.readFileSync(paths.tokenPath, 'utf8').trim() : '';

  const params = new URLSearchParams({ q: query, limit });
  if (harness) params.set('harness', harness);

  const res = await fetch(`http://${host}:${port}/api/search?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error(`Search failed (HTTP ${res.status}). Is the Braid daemon running?`);
    process.exit(1);
  }
  const data = (await res.json()) as {
    hits: Array<{
      braidUri: string;
      harness: string;
      title: string;
      updatedAt: string;
      hasCheckpoint: boolean;
      snippet: string;
    }>;
  };

  if (data.hits.length === 0) {
    console.log('No matching threads found.');
    return;
  }

  for (const hit of data.hits) {
    const badge = hit.hasCheckpoint ? ' [CHECKPOINT]' : '';
    console.log(`\n${hit.title}${badge}`);
    console.log(`  ${hit.braidUri}  |  ${hit.harness}  |  ${hit.updatedAt.slice(0, 10)}`);
    console.log(`  ${hit.snippet}`);
  }
}

function runSetup(): void {
  const { paths } = resolveBraidPaths();
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const mcpShimPath = path.resolve(__dirname, '..', '..', 'mcp-shim', 'dist', 'cli.js');
  const nodePath = process.execPath;

  console.log('# Braid Setup Snippets\n');
  console.log('1) MCP Server Config (set --harness / BRAID_HARNESS to antigravity | claude-chat | claude-code | cursor | gemini-cli):');
  console.log(
    JSON.stringify(
      {
        mcpServers: {
          braid: {
            command: nodePath,
            args: [mcpShimPath, '--harness', 'antigravity'],
            env: {
              BRAID_HARNESS: 'antigravity',
            },
          },
        },
      },
      null,
      2,
    ),
  );
  console.log('\n2) ChatGPT macOS / Codex (~/.codex/config.toml):');
  console.log(
    `[mcp_servers.braid]\ncommand = "${nodePath}"\nargs = ["${mcpShimPath}", "--harness", "chatgpt"]\nenabled = true\n\n[mcp_servers.braid.env]\nBRAID_HARNESS = "chatgpt"`,
  );
  console.log(`\n3) Gemini macOS App (Connected Local Folders):\n   Connect folder: ${paths.bridgeDir}`);
  console.log(`\n4) Official Exports Drop-Folder:\n   Drop ChatGPT / Claude / Takeout ZIP or JSON into: ${paths.importsDir}`);
}

async function main(): Promise<void> {
  if (command === 'start') {
    await runStart();
  } else if (command === 'status') {
    await runStatus();
  } else if (command === 'stop') {
    await runStop();
  } else if (command === 'search') {
    await runSearch();
  } else if (command === 'setup') {
    runSetup();
  } else {
    console.log('Usage: braid <start|status|stop|search|setup>');
  }
}

main().catch((err) => {
  console.error('[braid] fatal error:', err);
  process.exit(1);
});
