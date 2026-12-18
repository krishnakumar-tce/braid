import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BraidConfig } from './types.js';

export interface BraidPaths {
  homeDir: string;
  dbPath: string;
  lockPath: string;
  startupLockPath: string;
  tokenPath: string;
  configPath: string;
  modelsDir: string;
  bridgeDir: string;
  bridgeCheckpointsDir: string;
  bridgeBriefsDir: string;
  bridgeRoomsDir: string;
  bridgeRoomsInboxDir: string;
  importsDir: string;
  importsProcessedDir: string;
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

export function defaultConfig(): BraidConfig {
  const bridgeDir = process.env.BRAID_BRIDGE_DIR
    ? expandHome(process.env.BRAID_BRIDGE_DIR)
    : path.join(os.homedir(), 'braid', 'bridge');
  const importsDir = process.env.BRAID_IMPORTS_DIR
    ? expandHome(process.env.BRAID_IMPORTS_DIR)
    : path.join(os.homedir(), 'braid', 'imports');

  return {
    port: Number(process.env.BRAID_PORT ?? 7337),
    host: '127.0.0.1',
    bridgeDir,
    importsDir,
    redactSecrets: true,
    embedder: (process.env.BRAID_EMBEDDER as 'onnx' | 'hash') ?? 'onnx',
    enabledAdapters: [
      'antigravity',
      'claude-code',
      'claude-duet',
      'codex',
      'gemini-cli',
      'cursor',
      'grok-bot',
      'gemini-bridge',
      'room-bridge',
      'exports',
    ],
    watchPaths: {},
  };
}

export function resolveBraidPaths(homeOverride?: string): { paths: BraidPaths; config: BraidConfig } {
  const homeDir = homeOverride
    ? expandHome(homeOverride)
    : process.env.BRAID_HOME
      ? expandHome(process.env.BRAID_HOME)
      : path.join(os.homedir(), '.braid');

  const configPath = path.join(homeDir, 'config.json');
  const base = defaultConfig();
  let config: BraidConfig = base;

  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<BraidConfig>;
      config = {
        ...base,
        ...raw,
        bridgeDir: raw.bridgeDir ? expandHome(raw.bridgeDir) : base.bridgeDir,
        importsDir: raw.importsDir ? expandHome(raw.importsDir) : base.importsDir,
        watchPaths: { ...base.watchPaths, ...(raw.watchPaths ?? {}) },
      };
    } catch {
      config = base;
    }
  }

  const paths: BraidPaths = {
    homeDir,
    dbPath: path.join(homeDir, 'braid.db'),
    lockPath: path.join(homeDir, 'daemon.lock'),
    startupLockPath: path.join(homeDir, 'daemon.starting'),
    tokenPath: path.join(homeDir, 'daemon.token'),
    configPath,
    modelsDir: path.join(homeDir, 'models'),
    bridgeDir: config.bridgeDir,
    bridgeCheckpointsDir: path.join(config.bridgeDir, 'checkpoints'),
    bridgeBriefsDir: path.join(config.bridgeDir, 'briefs'),
    bridgeRoomsDir: path.join(config.bridgeDir, 'rooms'),
    bridgeRoomsInboxDir: path.join(config.bridgeDir, 'rooms', 'inbox'),
    importsDir: config.importsDir,
    importsProcessedDir: path.join(config.importsDir, 'processed'),
  };

  return { paths, config };
}

export function ensureBraidDirectories(paths: BraidPaths): void {
  const dirs = [
    paths.homeDir,
    paths.modelsDir,
    paths.bridgeDir,
    paths.bridgeCheckpointsDir,
    paths.bridgeBriefsDir,
    paths.bridgeRoomsDir,
    paths.bridgeRoomsInboxDir,
    paths.importsDir,
    paths.importsProcessedDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
