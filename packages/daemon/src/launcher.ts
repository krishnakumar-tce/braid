import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OpenAction } from '@braid/adapters';

const execFileAsync = promisify(execFile);

const ALLOWED_URL_PROTOCOLS = new Set(['claude:', 'cursor:', 'codex:', 'grokbot:', 'aibo:', 'https:']);
const ALLOWED_TERMINAL_COMMANDS = new Set(['claude', 'codex']);
const SAFE_ARG_PATTERN = /^[a-zA-Z0-9._:@/-]+$/;

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function shellQuotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export interface LaunchResult {
  launched: boolean;
  action: OpenAction;
  message: string;
  commandPreview?: string;
}

export async function executeOpenAction(action: OpenAction): Promise<LaunchResult> {
  if (action.kind === 'url') {
    let parsed: URL;
    try {
      parsed = new URL(action.url);
    } catch {
      throw new Error('Invalid URL in open action');
    }
    if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) {
      throw new Error(`Protocol not allowed: ${parsed.protocol}`);
    }

    if (process.platform === 'darwin') {
      await execFileAsync('open', [action.url]);
    } else if (process.platform === 'linux') {
      await execFileAsync('xdg-open', [action.url]);
    } else if (process.platform === 'win32') {
      await execFileAsync('cmd', ['/c', 'start', '', action.url]);
    }

    return { launched: true, action, message: `Opened ${action.url}` };
  }

  if (action.kind === 'reveal-file') {
    const resolved = path.resolve(action.filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Path does not exist: ${resolved}`);
    }
    if (process.platform === 'darwin') {
      await execFileAsync('open', ['-R', resolved]);
    } else if (process.platform === 'linux') {
      const target = fs.statSync(resolved).isDirectory() ? resolved : path.dirname(resolved);
      await execFileAsync('xdg-open', [target]);
    }
    return { launched: true, action, message: `Revealed ${resolved}` };
  }

  if (action.kind === 'terminal-command') {
    if (!ALLOWED_TERMINAL_COMMANDS.has(action.command)) {
      throw new Error(`Command not allowlisted: ${action.command}`);
    }
    for (const arg of action.args) {
      if (!SAFE_ARG_PATTERN.test(arg)) {
        throw new Error(`Unsafe argument rejected: ${arg}`);
      }
    }

    const cwd = fs.existsSync(action.cwd) ? path.resolve(action.cwd) : process.cwd();
    const fullCmd = `cd ${shellQuotePosix(cwd)} && ${action.command} ${action.args.map(shellQuotePosix).join(' ')}`;

    if (process.platform === 'darwin') {
      const script = [
        'tell application "Terminal"',
        'activate',
        `do script "${escapeAppleScriptString(fullCmd)}"`,
        'end tell',
      ];
      await execFileAsync('osascript', script.flatMap((line) => ['-e', line]));
      return {
        launched: true,
        action,
        message: `Launched Terminal: ${action.command} ${action.args.join(' ')}`,
        commandPreview: fullCmd,
      };
    }

    return {
      launched: false,
      action,
      message: 'Copy and run this command in your terminal.',
      commandPreview: fullCmd,
    };
  }

  throw new Error('Unsupported open action');
}
