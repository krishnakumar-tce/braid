import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface LockInfo {
  pid: number;
  host: string;
  port: number;
}

const DEFAULT_PORT = Number(process.env.BRAID_PORT ?? 7337);

function resolveHomeDir(): string {
  if (process.env.BRAID_HOME) {
    return process.env.BRAID_HOME.startsWith('~/')
      ? path.join(os.homedir(), process.env.BRAID_HOME.slice(2))
      : path.resolve(process.env.BRAID_HOME);
  }
  return path.join(os.homedir(), '.braid');
}

function readLock(lockPath: string): LockInfo | null {
  if (!fs.existsSync(lockPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockInfo;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BraidDaemonClient {
  private readonly homeDir: string;
  private readonly lockPath: string;
  private readonly startupLockPath: string;
  private readonly tokenPath: string;
  private readonly daemonCliPath: string;

  constructor(options: { homeDir?: string; daemonCliPath?: string } = {}) {
    this.homeDir = options.homeDir ?? resolveHomeDir();
    this.lockPath = path.join(this.homeDir, 'daemon.lock');
    this.startupLockPath = path.join(this.homeDir, 'daemon.starting');
    this.tokenPath = path.join(this.homeDir, 'daemon.token');

    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    this.daemonCliPath =
      options.daemonCliPath ?? path.resolve(__dirname, '..', '..', 'daemon', 'dist', 'cli.js');
  }

  private getEndpoint(): { baseUrl: string; token: string } {
    const lock = readLock(this.lockPath);
    const host = lock?.host ?? '127.0.0.1';
    const port = lock?.port ?? DEFAULT_PORT;
    const token = fs.existsSync(this.tokenPath)
      ? fs.readFileSync(this.tokenPath, 'utf8').trim()
      : '';
    return { baseUrl: `http://${host}:${port}`, token };
  }

  private async isHealthy(baseUrl: string): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 800);
      const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
      clearTimeout(timeout);
      return res.ok;
    } catch {
      return false;
    }
  }

  async ensureDaemonRunning(): Promise<{ baseUrl: string; token: string }> {
    const first = this.getEndpoint();
    if (await this.isHealthy(first.baseUrl)) {
      return first;
    }

    fs.mkdirSync(this.homeDir, { recursive: true });

    // Clear stale startup lock (> 15s old)
    try {
      if (fs.existsSync(this.startupLockPath)) {
        const st = fs.statSync(this.startupLockPath);
        if (Date.now() - st.mtimeMs > 15000) {
          fs.unlinkSync(this.startupLockPath);
        }
      }
    } catch {
      // Ignore race
    }

    let acquired = false;
    try {
      const fd = fs.openSync(this.startupLockPath, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      acquired = true;
    } catch {
      // Another shim is already booting the daemon
    }

    if (acquired) {
      try {
        if (fs.existsSync(this.daemonCliPath)) {
          const child = spawn(process.execPath, [this.daemonCliPath, 'start'], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, BRAID_HOME: this.homeDir },
          });
          child.unref();
        }
      } finally {
        setTimeout(() => {
          try {
            if (fs.existsSync(this.startupLockPath)) fs.unlinkSync(this.startupLockPath);
          } catch {
            // Ignore
          }
        }, 3000).unref();
      }
    }

    // Wait up to 6 seconds for daemon health
    for (let i = 0; i < 30; i += 1) {
      await sleep(200);
      const current = this.getEndpoint();
      if (current.token && (await this.isHealthy(current.baseUrl))) {
        return current;
      }
    }

    throw new Error(
      `Could not reach Braid daemon at ${first.baseUrl}. Start it manually with "braid start".`,
    );
  }

  async request<T>(method: 'GET' | 'POST', apiPath: string, body?: unknown): Promise<T> {
    const { baseUrl, token } = await this.ensureDaemonRunning();
    const res = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const data = (await res.json()) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Braid daemon returned HTTP ${res.status}`);
    }
    return data;
  }
}
