import type { BraidConfig } from '@braid/core';
import path from 'node:path';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeCodeAdapter } from './claude-code.js';
import { ClaudeDuetAdapter } from './claude-duet.js';
import { CodexAdapter } from './codex.js';
import { CursorAdapter } from './cursor.js';
import { ExportsAdapter } from './exports.js';
import { GeminiBridgeAdapter } from './gemini-bridge.js';
import { GeminiCliAdapter } from './gemini-cli.js';
import { GrokBotAdapter } from './grok-bot.js';
import { RoomBridgeAdapter } from './room-bridge.js';
import type { HarnessAdapter } from './types.js';

export * from './types.js';
export * from './antigravity.js';
export * from './claude-code.js';
export * from './claude-duet.js';
export * from './codex.js';
export * from './gemini-cli.js';
export * from './cursor.js';
export * from './grok-bot.js';
export * from './gemini-bridge.js';
export * from './room-bridge.js';
export * from './exports.js';

export function createAdapters(config: BraidConfig): HarnessAdapter[] {
  const all: HarnessAdapter[] = [
    new AntigravityAdapter(config.watchPaths['antigravity']),
    new ClaudeCodeAdapter(config.watchPaths['claude-code']),
    new ClaudeDuetAdapter(config.watchPaths['claude-duet']),
    new CodexAdapter(config.watchPaths['codex']),
    new GeminiCliAdapter(config.watchPaths['gemini-cli']),
    new CursorAdapter(config.watchPaths['cursor']),
    new GrokBotAdapter(config.watchPaths['grok-bot']),
    new GeminiBridgeAdapter(path.join(config.bridgeDir, 'checkpoints')),
    new RoomBridgeAdapter(path.join(config.bridgeDir, 'rooms', 'inbox')),
    new ExportsAdapter(config.importsDir),
  ];

  const enabled = new Set(config.enabledAdapters);
  if (enabled.has('gemini-bridge')) {
    enabled.add('room-bridge');
  }
  return all.filter((a) => enabled.has(a.id));
}
