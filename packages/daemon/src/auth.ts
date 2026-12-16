import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Context, Next } from 'hono';

export function loadOrCreateDaemonToken(tokenPath: string): string {
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(tokenPath, 0o600);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod
  }
  return token;
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const host = hostHeader.toLowerCase();
  return (
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host.startsWith('127.0.0.1:') ||
    host.startsWith('localhost:')
  );
}

export function createAuthMiddleware(expectedToken: string) {
  return async (c: Context, next: Next): Promise<Response | void> => {
    const host = c.req.header('host');
    if (!isAllowedLocalHost(host)) {
      return c.json({ error: 'Forbidden host header' }, 403);
    }

    const authHeader = c.req.header('authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const cookieToken = parseCookie(c.req.header('cookie'), 'braid_session');

    const candidate = bearer ?? cookieToken;
    if (!candidate || !timingSafeEqualStr(candidate, expectedToken)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    await next();
  };
}
