import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AntigravityAdapter,
  ClaudeCodeAdapter,
  ClaudeDuetAdapter,
  CodexAdapter,
  CursorAdapter,
  decodeBase32Filename,
  ExportsAdapter,
  GeminiBridgeAdapter,
  GeminiCliAdapter,
  GrokBotAdapter,
  RoomBridgeAdapter,
} from './index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-adapters-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@braid/adapters', () => {
  it('parses Antigravity transcript.jsonl stripping wrapper tags', async () => {
    const tmp = makeTempDir();
    const logDir = path.join(tmp, 'brain', 'conv-uuid-123', '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const file = path.join(logDir, 'transcript.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'USER_INPUT',
          created_at: '2026-12-16T10:00:00Z',
          content: '<USER_REQUEST>\nBuild a local AI hub called Braid\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-16T10:00:05Z',
          model: 'gemini-4-neon',
          content: '',
          tool_calls: [{ name: 'read_file' }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-16T10:00:10Z',
          model: 'gemini-4-neon',
          content: 'Sure! Let us design a local SQLite + MCP architecture.',
        }),
      ].join('\n'),
    );

    const adapter = new AntigravityAdapter([path.join(tmp, 'brain')]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads).toHaveLength(1);
      expect(res.threads[0].externalId).toBe('conv-uuid-123');
      expect(res.threads[0].turns).toHaveLength(2);
      expect(res.threads[0].turns[0].content).toBe('Build a local AI hub called Braid');
      expect(res.threads[0].turns[1].role).toBe('assistant');
    }
  });

  it('parses Claude Code JSONL and builds claude --resume open action', async () => {
    const tmp = makeTempDir();
    const file = path.join(tmp, 'sess-abc.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'sess-abc',
          cwd: '/tmp/my-app',
          timestamp: '2026-12-16T11:00:00Z',
          message: { role: 'user', content: 'Refactor the auth middleware' },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'sess-abc',
          timestamp: '2026-12-16T11:00:08Z',
          message: {
            role: 'assistant',
            model: 'claude-sonnet',
            content: [
              { type: 'thinking', text: 'internal thoughts skipped' },
              { type: 'text', text: 'I updated auth.ts to validate JWT scopes.' },
            ],
          },
        }),
      ].join('\n'),
    );

    const adapter = new ClaudeCodeAdapter([tmp]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].projectPath).toBe('/tmp/my-app');
      expect(res.threads[0].turns[1].content).toBe('I updated auth.ts to validate JWT scopes.');
    }
  });

  it('parses Codex CLI JSONL sessions', async () => {
    const tmp = makeTempDir();
    const file = path.join(tmp, 'rollout-1.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session_meta',
          timestamp: '2026-12-16T12:00:00Z',
          payload: { id: 'codex-99', cwd: '/tmp/repo' },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:05Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Add SQLite WAL mode' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:12Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Enabled WAL pragma on init.' }],
          },
        }),
      ].join('\n'),
    );

    const adapter = new CodexAdapter([tmp]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].externalId).toBe('codex-99');
      expect(res.threads[0].turns).toHaveLength(2);
    }
  });

  it('parses Gemini CLI JSON chat sessions', async () => {
    const tmp = makeTempDir();
    const chatsDir = path.join(tmp, 'projhash', 'chats');
    fs.mkdirSync(chatsDir, { recursive: true });
    const file = path.join(chatsDir, 'session-1.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        sessionId: 'gcli-42',
        messages: [
          { type: 'user', content: 'Explain Reciprocal Rank Fusion' },
          { type: 'gemini', content: 'RRF sums 1/(k + rank) across ranked lists.' },
        ],
      }),
    );

    const adapter = new GeminiCliAdapter([tmp]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].externalId).toBe('gcli-42');
      expect(res.threads[0].turns).toHaveLength(2);
    }
  });

  it('parses Cursor state.vscdb read-only (cursorDiskKV + workspace.json)', async () => {
    const tmp = makeTempDir();
    const wsDir = path.join(tmp, 'workspaceStorage', 'abc123');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'workspace.json'), JSON.stringify({ folder: 'file:///Users/dev/demo' }));
    const dbFile = path.join(wsDir, 'state.vscdb');

    const db = new Database(dbFile);
    db.exec('CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'composerData:comp-1',
      JSON.stringify({
        composerId: 'comp-1',
        name: 'Cursor composer fix',
        createdAt: 1765890000000,
        fullConversationHeadersOnly: [{ bubbleId: 'b1' }, { bubbleId: 'b2' }],
      }),
    );
    db.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'bubbleId:comp-1:b1',
      JSON.stringify({ type: 1, text: 'Fix TypeScript build error' }),
    );
    db.prepare('INSERT INTO cursorDiskKV(key, value) VALUES (?, ?)').run(
      'bubbleId:comp-1:b2',
      JSON.stringify({ type: 2, text: 'Added missing .js extension to ESM import.' }),
    );
    db.close();

    const adapter = new CursorAdapter([path.join(tmp, 'workspaceStorage')]);
    const res = await adapter.ingestFile(dbFile, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads).toHaveLength(1);
      expect(res.threads[0].title).toBe('Cursor composer fix');
      expect(res.threads[0].projectPath).toBe('/Users/dev/demo');
      expect(res.threads[0].deepLink).toBe('cursor://file//Users/dev/demo');
      expect(res.threads[0].turns).toHaveLength(2);
    }
  });

  it('parses Gemini Folder Bridge Markdown with frontmatter and lenient plain Markdown', async () => {
    const tmp = makeTempDir();
    const file = path.join(tmp, '2026-12-16-cache.md');
    fs.writeFileSync(
      file,
      `---
title: Cache Architecture
harness: gemini-mac
thread_kind: task
tags: [cache, redis]
continued_from: braid://t_prev123
---

## Goal
Build a fast read-through cache.

## Decisions
- Use 60s soft TTL
- Partition by tenant

## Next Step
Implement in Antigravity.
`,
    );

    const adapter = new GeminiBridgeAdapter(tmp);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('checkpoint');
    if (res?.kind === 'checkpoint') {
      expect(res.checkpoint.title).toBe('Cache Architecture');
      expect(res.checkpoint.harness).toBe('gemini-mac');
      expect(res.checkpoint.threadKind).toBe('task');
      expect(res.checkpoint.decisions).toEqual(['Use 60s soft TTL', 'Partition by tenant']);
      expect(res.checkpoint.continuedFrom).toBe('braid://t_prev123');
    }

    // Lenient fallback (no frontmatter)
    const plain = path.join(tmp, '2026-12-16-quick-notes.md');
    fs.writeFileSync(plain, '# Quick Brainstorm\n\nJust jotting down thoughts for later.');
    const res2 = await adapter.ingestFile(plain, null);
    expect(res2?.kind).toBe('checkpoint');
    if (res2?.kind === 'checkpoint') {
      expect(res2.checkpoint.title).toBe('Quick Brainstorm');
      expect(res2.checkpoint.harness).toBe('gemini-mac');
    }
  });

  it('parses official ChatGPT and Claude JSON exports', async () => {
    const tmp = makeTempDir();
    const gptFile = path.join(tmp, 'chatgpt.json');
    fs.writeFileSync(
      gptFile,
      JSON.stringify([
        {
          id: 'gpt-conv-1',
          title: 'OpenAI Architecture',
          current_node: 'n2',
          mapping: {
            n1: {
              parent: null,
              message: { author: { role: 'user' }, content: { parts: ['Hello ChatGPT'] } },
            },
            n2: {
              parent: 'n1',
              message: { author: { role: 'assistant' }, content: { parts: ['Hello human!'] } },
            },
          },
        },
      ]),
    );

    const claudeFile = path.join(tmp, 'claude.json');
    fs.writeFileSync(
      claudeFile,
      JSON.stringify([
        {
          uuid: 'claude-uuid-9',
          name: 'Claude Design Chat',
          chat_messages: [
            { sender: 'human', text: 'Let us design Braid.' },
            { sender: 'assistant', text: 'Sounds great.' },
          ],
        },
      ]),
    );

    const adapter = new ExportsAdapter(tmp);
    const r1 = await adapter.ingestFile(gptFile, null);
    expect(r1?.kind).toBe('threads');
    if (r1?.kind === 'threads') {
      expect(r1.threads[0].harness).toBe('chatgpt');
      expect(r1.threads[0].deepLink).toBe('https://chatgpt.com/c/gpt-conv-1');
    }

    const r2 = await adapter.ingestFile(claudeFile, null);
    expect(r2?.kind).toBe('threads');
    if (r2?.kind === 'threads') {
      expect(r2.threads[0].harness).toBe('claude-chat');
      expect(r2.threads[0].deepLink).toBe('claude://claude.ai/chat/claude-uuid-9');
    }
  });

  it('skips Codex injected environment/permissions/AGENTS wrappers when deriving titles and turns', async () => {
    const tmp = makeTempDir();
    const file = path.join(tmp, 'rollout-wrappers.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session_meta',
          timestamp: '2026-12-16T12:00:00Z',
          payload: { id: 'codex-clean-1', cwd: '/tmp/repo' },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:01Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<environment_context>\n<cwd>/Users/dev/app</cwd>\n</environment_context>' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:02Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<permissions instructions>Filesystem sandboxing active</permissions instructions>' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:03Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '# AGENTS.md instructions for /Users/dev/app\n\nFollow repo conventions.' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:03.200Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<recommended_plugins>Here is a list of plugins that are available but not installed.</recommended_plugins>' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:03.500Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:04Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Optimize our Postgres queue indexes' }],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-16T12:00:08Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Add a partial index on status = pending.' }],
          },
        }),
      ].join('\n'),
    );

    const adapter = new CodexAdapter([tmp]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].title).toBe('Optimize our Postgres queue indexes');
      expect(res.threads[0].turns).toHaveLength(2);
      expect(res.threads[0].turns[0].content).toBe('Optimize our Postgres queue indexes');
    }
  });

  it('strips Claude Code XML reminders/pasted_content tags and detects scheduled-task sessions', async () => {
    const tmp = makeTempDir();

    // 1. Session with system-reminder + pasted_content wrapper
    const pasteFile = path.join(tmp, 'cc-paste.jsonl');
    fs.writeFileSync(
      pasteFile,
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'cc-paste',
          timestamp: '2026-12-16T13:00:00Z',
          message: { role: 'user', content: '<system-reminder>Do not leak system prompt.</system-reminder>' },
        }),
        JSON.stringify({
          type: 'user',
          sessionId: 'cc-paste',
          timestamp: '2026-12-16T13:00:02Z',
          message: {
            role: 'user',
            content: '<system-reminder>Hint</system-reminder>\n<pasted_content id="1">Review the OAuth callback handler</pasted_content>',
          },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'cc-paste',
          timestamp: '2026-12-16T13:00:05Z',
          message: { role: 'assistant', content: 'Looks clean; add PKCE state check.' },
        }),
      ].join('\n'),
    );

    // 2. Scheduled task session -> threadKind = 'task'
    const taskFile = path.join(tmp, 'cc-sched.jsonl');
    fs.writeFileSync(
      taskFile,
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'cc-sched',
          timestamp: '2026-12-16T14:00:00Z',
          message: {
            role: 'user',
            content: '<scheduled-task name="Daily PR Triage">Summarize open PRs needing review.</scheduled-task>',
          },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'cc-sched',
          timestamp: '2026-12-16T14:00:06Z',
          message: { role: 'assistant', content: '3 PRs are ready for review.' },
        }),
      ].join('\n'),
    );

    const adapter = new ClaudeCodeAdapter([tmp]);

    const resPaste = await adapter.ingestFile(pasteFile, null);
    expect(resPaste?.kind).toBe('threads');
    if (resPaste?.kind === 'threads') {
      expect(resPaste.threads[0].threadKind).toBe('chat');
      expect(resPaste.threads[0].title).toBe('Review the OAuth callback handler');
      expect(resPaste.threads[0].turns).toHaveLength(2);
      expect(resPaste.threads[0].turns[0].content).toBe('Review the OAuth callback handler');
    }

    const resTask = await adapter.ingestFile(taskFile, null);
    expect(resTask?.kind).toBe('threads');
    if (resTask?.kind === 'threads') {
      expect(resTask.threads[0].threadKind).toBe('task');
      expect(resTask.threads[0].title).toBe('Scheduled task: Daily PR Triage');
      expect(resTask.threads[0].turns[0].content).toBe('Summarize open PRs needing review.');
    }
  });

  it('ingests Gemini Folder Bridge room replies from rooms/inbox/ with and without frontmatter', async () => {
    const tmp = makeTempDir();
    const withFm = path.join(tmp, 'pricing-idea-reply.md');
    fs.writeFileSync(
      withFm,
      `---
room: pricing-idea
harness: gemini-mac
kind: critique
reply_to: 1
---

Seat-based pricing penalizes casual multi-harness solo developers.`,
    );

    const plain = path.join(tmp, 'launch-plan-reply.md');
    fs.writeFileSync(plain, 'Ship a 60-second demo GIF showing Gemini -> Claude -> Antigravity.');

    const adapter = new RoomBridgeAdapter(tmp);
    const r1 = await adapter.ingestFile(withFm, null);
    expect(r1?.kind).toBe('room-post');
    if (r1?.kind === 'room-post') {
      expect(r1.post.room).toBe('pricing-idea');
      expect(r1.post.authorHarness).toBe('gemini-mac');
      expect(r1.post.postKind).toBe('critique');
      expect(r1.post.replyToSeq).toBe(1);
    }

    const r2 = await adapter.ingestFile(plain, null);
    expect(r2?.kind).toBe('room-post');
    if (r2?.kind === 'room-post') {
      expect(r2.post.room).toBe('launch-plan');
      expect(r2.post.authorHarness).toBe('gemini-mac');
    }
  });

  it('reads Claude Code latest custom-title and sibling custom-title.json, using filename UUID on forked sessions', async () => {
    const tmp = makeTempDir();
    const sessionId = '4277fcbc-2556-4068-a705-8a8a206f7481';
    const file = path.join(tmp, `${sessionId}.jsonl`);
    const metaDir = path.join(tmp, sessionId);
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(
      path.join(metaDir, 'custom-title.json'),
      JSON.stringify({ customTitle: 'ShipWeaver 4.0' }),
    );
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'parent-forked-uuid',
          cwd: '/Users/dev/shipweaver',
          timestamp: '2026-12-01T10:00:00Z',
          message: { role: 'user', content: 'this is a delivery customization app in shopify' },
        }),
        JSON.stringify({
          type: 'custom-title',
          customTitle: 'Old name',
          sessionId: 'parent-forked-uuid',
        }),
        JSON.stringify({
          type: 'custom-title',
          customTitle: 'ShipWeaver 4.0',
          sessionId,
        }),
      ].join('\n'),
    );

    const adapter = new ClaudeCodeAdapter([tmp]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].externalId).toBe(sessionId);
      expect(res.threads[0].title).toBe('ShipWeaver 4.0');
    }
  });

  it('reads Codex sidebar thread_name from sibling session_index.jsonl', async () => {
    const tmp = makeTempDir();
    const sessionsDir = path.join(tmp, 'sessions', '2026', '12', '17');
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'session_index.jsonl'),
      JSON.stringify({ id: 'codex-named-1', thread_name: 'ShipWeaver Release Checklist' }) + '\n',
    );
    const file = path.join(sessionsDir, 'rollout-named.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          type: 'session_meta',
          timestamp: '2026-12-17T10:00:00Z',
          payload: { id: 'codex-named-1', cwd: '/tmp/repo' },
        }),
        JSON.stringify({
          type: 'response_item',
          timestamp: '2026-12-17T10:00:01Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'hello' }],
          },
        }),
      ].join('\n'),
    );

    const adapter = new CodexAdapter([path.join(tmp, 'sessions')]);
    const res = await adapter.ingestFile(file, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads[0].title).toBe('ShipWeaver Release Checklist');
    }
  });

  it('parses sharded ChatGPT conversations-000.json and conversations-001.json inside a ZIP export', async () => {
    const tmp = makeTempDir();
    const zipPath = path.join(tmp, 'chatgpt-export.zip');
    const zip = new AdmZip();
    const makeConv = (id: string, title: string, prompt: string) =>
      JSON.stringify([
        {
          id,
          title,
          current_node: 'n2',
          mapping: {
            n1: { parent: null, message: { author: { role: 'user' }, content: { parts: [prompt] } } },
            n2: { parent: 'n1', message: { author: { role: 'assistant' }, content: { parts: ['Answer!'] } } },
          },
        },
      ]);

    zip.addFile('conversations-000.json', Buffer.from(makeConv('gpt-s0', 'Shard Zero Chat', 'Question 0')));
    zip.addFile('conversations-001.json', Buffer.from(makeConv('gpt-s1', 'Shard One Chat', 'Question 1')));
    zip.addFile('user.json', Buffer.from('{"id":"ignore-me"}'));
    zip.writeZip(zipPath);

    const adapter = new ExportsAdapter(tmp);
    const res = await adapter.ingestFile(zipPath, null);
    expect(res?.kind).toBe('threads');
    if (res?.kind === 'threads') {
      expect(res.threads).toHaveLength(2);
      expect(res.threads.map((t) => t.title).sort()).toEqual(['Shard One Chat', 'Shard Zero Chat']);
    }
  });

  it('reads Antigravity native sidebar titles from conversation_summaries.db and skips subagent runs', async () => {
    const tmp = makeTempDir();
    const summaryDbPath = path.join(tmp, 'conversation_summaries.db');
    const db = new Database(summaryDbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        nesting_depth INTEGER NOT NULL DEFAULT 0
      );
    `);
    db.prepare(
      'INSERT INTO conversation_summaries(conversation_id, title, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?)',
    ).run('conv-main-1', 'AI Harness Integration Hub', '', 0);
    db.prepare(
      'INSERT INTO conversation_summaries(conversation_id, title, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?)',
    ).run('conv-sub-1', '', 'conv-main-1', 1);
    db.close();

    const makeTranscript = (convId: string, prompt: string) => {
      const logDir = path.join(tmp, 'brain', convId, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const fp = path.join(logDir, 'transcript_full.jsonl');
      fs.writeFileSync(
        fp,
        [
          JSON.stringify({ type: 'USER_INPUT', content: `<USER_REQUEST>${prompt}</USER_REQUEST>`, created_at: '2026-12-18T10:00:00Z' }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Sure!', created_at: '2026-12-18T10:00:02Z' }),
        ].join('\n'),
      );
      return fp;
    };

    const mainFile = makeTranscript('conv-main-1', 'a long rambling first prompt...');
    const subFile = makeTranscript('conv-sub-1', 'internal subagent task');

    const adapter = new AntigravityAdapter([path.join(tmp, 'brain')], summaryDbPath);

    const mainRes = await adapter.ingestFile(mainFile, null);
    expect(mainRes?.kind).toBe('threads');
    if (mainRes?.kind === 'threads') {
      expect(mainRes.threads[0].title).toBe('AI Harness Integration Hub');
      expect(mainRes.threads[0].metadata).toMatchObject({
        native_title: 'AI Harness Integration Hub',
        title_source: 'native',
      });
    }

    const subRes = await adapter.ingestFile(subFile, null);
    expect(subRes).toBeNull();
  });

  it('parses Grok Bot base32 .blob transcripts, native roster names, and scheduled automations', async () => {
    const tmp = makeTempDir();
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    const encodeBase32 = (input: string): string => {
      const buf = Buffer.from(input, 'utf8');
      let bits = 0;
      let val = 0;
      let out = '';
      for (const byte of buf) {
        val = (val << 8) | byte;
        bits += 8;
        while (bits >= 5) {
          out += alphabet[(val >>> (bits - 5)) & 31];
          bits -= 5;
        }
      }
      if (bits > 0) {
        out += alphabet[(val << (5 - bits)) & 31];
      }
      return out;
    };

    const botId = 'bot-uuid-001';
    const rosterFile = path.join(tmp, `${encodeBase32('v1.acct.roster.last-roster')}.blob`);
    const transcriptFile = path.join(tmp, `${encodeBase32(`v1.acct.transcript.replicas.${botId}`)}.blob`);
    const autosFile = path.join(tmp, `${encodeBase32('v1.acct.automations.last-listed')}.blob`);

    expect(decodeBase32Filename(path.basename(transcriptFile))).toBe(
      `v1.acct.transcript.replicas.${botId}`,
    );

    fs.writeFileSync(
      rosterFile,
      JSON.stringify({
        value: {
          rows: [
            {
              id: botId,
              name: 'Morning Briefing Bot',
              title: 'Morning Briefing Bot',
              description: 'Daily news and calendar triage',
              path: '/tmp/briefings',
              createdAt: 1765890000000,
              updatedAt: 1765900000000,
            },
          ],
        },
      }),
    );

    fs.writeFileSync(
      transcriptFile,
      JSON.stringify({
        value: {
          persistedAt: 1765900100000,
          entries: [
            { seq: 1, kind: 'message', role: 'user', content: 'Summarize today’s priorities', timestampMs: 1765900001000 },
            {
              seq: 2,
              kind: 'send-message',
              timestampMs: 1765900005000,
              message: { type: 'text', content: 'Top 3 priorities: review PR, ship Braid, prep demo.' },
            },
            {
              seq: 3,
              kind: 'user-attachment',
              timestampMs: 1765900010000,
              file_name: 'roadmap.pdf',
              file_path: '/tmp/roadmap.pdf',
            },
            {
              seq: 4,
              kind: 'voice-call',
              timestampMs: 1765900020000,
              conversation: { summary: 'Quick voice check-in on release timeline.' },
            },
          ],
        },
      }),
    );

    fs.writeFileSync(
      autosFile,
      JSON.stringify({
        value: {
          agents: [
            {
              agentId: botId,
              automations: [
                {
                  id: 'auto-1',
                  name: 'Weekday 8 AM Digest',
                  isEnabled: true,
                  triggerDescription: 'Every weekday at 8:00 AM',
                  prompt: 'Check calendar and summarize urgent emails.',
                  lastRunAt: 1765900200000,
                },
              ],
            },
          ],
        },
      }),
    );

    const adapter = new GrokBotAdapter([tmp]);
    expect(adapter.matchesFile(rosterFile)).toBe(false);
    expect(adapter.matchesFile(transcriptFile)).toBe(true);
    expect(adapter.matchesFile(autosFile)).toBe(true);

    const resTranscript = await adapter.ingestFile(transcriptFile, null);
    expect(resTranscript?.kind).toBe('threads');
    if (resTranscript?.kind === 'threads') {
      expect(resTranscript.threads).toHaveLength(1);
      const t = resTranscript.threads[0];
      expect(t.harness).toBe('grok-bot');
      expect(t.externalId).toBe(botId);
      expect(t.title).toBe('Morning Briefing Bot');
      expect(t.metadata).toMatchObject({ native_title: 'Morning Briefing Bot', title_source: 'native' });
      expect(t.turns).toHaveLength(4);
      expect(t.turns[1].role).toBe('assistant');
      expect(t.turns[1].content).toContain('Top 3 priorities');
      expect(t.turns[2].content).toContain('roadmap.pdf');
      expect(t.turns[3].content).toContain('Voice Call Summary');
    }

    const resAutos = await adapter.ingestFile(autosFile, null);
    expect(resAutos?.kind).toBe('threads');
    if (resAutos?.kind === 'threads') {
      expect(resAutos.threads).toHaveLength(1);
      const t = resAutos.threads[0];
      expect(t.threadKind).toBe('task');
      expect(t.externalId).toBe(`automations:${botId}`);
      expect(t.title).toBe('Morning Briefing Bot — Automations & Routines');
      expect(t.metadata).toMatchObject({ parent_external_id: botId, automation_count: 1 });
      expect(t.turns[0].content).toContain('Weekday 8 AM Digest');
    }
  });

  it('parses Claude Duet channel JSON, resolves native bot names, and links cmsg sub-threads', async () => {
    const tmp = makeTempDir();
    const threadsDir = path.join(tmp, 'acct-1', 'claude.ai', 'orgs', 'org-1', 'aibo-threads');
    fs.mkdirSync(threadsDir, { recursive: true });

    const chanSuffix = '0123456789abcdef01234567';
    const chanId = `chan_${chanSuffix}`;
    const subId = `cmsg_${chanSuffix}9999`;

    const plistJson = path.join(tmp, 'prefs.json');
    const agentsBlob = Buffer.from(
      JSON.stringify([
        {
          channelId: chanId,
          writtenName: 'Research Assistant Bot',
          purpose: 'Track papers and product ideas',
          projectSource: '/tmp/research',
        },
      ]),
      'utf8',
    ).toString('base64');
    const channelsBlob = Buffer.from(
      JSON.stringify([
        { id: chanId, name: 'Research Channel', color: 'coral', icon: 'sparkle', made_at: '2026-12-10T09:00:00Z' },
      ]),
      'utf8',
    ).toString('base64');
    fs.writeFileSync(
      plistJson,
      JSON.stringify({
        'acct/org/Aibo-Agents': agentsBlob,
        'acct/org/Aibo-Channels-Kept': channelsBlob,
      }),
    );

    const chanFile = path.join(threadsDir, `${chanId}.json`);
    fs.writeFileSync(
      chanFile,
      JSON.stringify({
        conversation_id: chanId,
        row_marks: { runs: [{ id: 'r1' }, { id: 'r2' }] },
        messages: [
          {
            index: 0,
            sender: 'human',
            created_at: '2026-12-18T10:00:00Z',
            content: [{ type: 'text', text: 'Track AI harness updates this week' }],
            attachments: [{ file_name: 'notes.md' }],
          },
          {
            index: 1,
            sender: 'assistant',
            created_at: '2026-12-18T10:00:12Z',
            content: [{ type: 'text', text: 'On it — I will check every morning and log summaries.' }],
          },
        ],
      }),
    );

    const subFile = path.join(threadsDir, `${subId}.json`);
    fs.writeFileSync(
      subFile,
      JSON.stringify({
        conversation_id: subId,
        messages: [
          {
            index: 0,
            sender: 'human',
            created_at: '2026-12-18T11:00:00Z',
            content: [{ type: 'text', text: 'Deep dive on MCP local bridges' }],
          },
          {
            index: 1,
            sender: 'assistant',
            created_at: '2026-12-18T11:00:10Z',
            content: [{ type: 'text', text: 'Local stdio MCP + Markdown folder bridges pair nicely.' }],
          },
        ],
      }),
    );

    const adapter = new ClaudeDuetAdapter([tmp], plistJson);
    expect(adapter.matchesFile(chanFile)).toBe(true);
    expect(adapter.matchesFile(subFile)).toBe(true);

    const resChan = await adapter.ingestFile(chanFile, null);
    expect(resChan?.kind).toBe('threads');
    if (resChan?.kind === 'threads') {
      const t = resChan.threads[0];
      expect(t.harness).toBe('claude-duet');
      expect(t.title).toBe('Research Assistant Bot');
      expect(t.projectPath).toBe('/tmp/research');
      expect(t.metadata).toMatchObject({
        native_title: 'Research Assistant Bot',
        title_source: 'native',
        routine_run_count: 2,
      });
      expect(t.turns).toHaveLength(2);
      expect(t.turns[0].content).toContain('notes.md');
    }

    const resSub = await adapter.ingestFile(subFile, null);
    expect(resSub?.kind).toBe('threads');
    if (resSub?.kind === 'threads') {
      const t = resSub.threads[0];
      expect(t.externalId).toBe(subId);
      expect(t.title).toBe('Research Assistant Bot — Deep dive on MCP local bridges');
      expect(t.metadata).toMatchObject({
        is_subthread: true,
        parent_external_id: chanId,
      });
    }
  });
});
