import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { BraidDaemonClient } from './daemon-client.js';

const SERVER_INSTRUCTIONS = [
  'Braid is the user’s local cross-harness AI conversation hub.',
  'When the user says casual phrases like "check Braid for X", "find my chat about X", or "pull my Gemini/Claude/ChatGPT thread", call search_threads and get_handoff directly.',
  'When the user says "save this to Braid" or "checkpoint this", call checkpoint_thread immediately — never ask the user for harness or continued_from, because Braid automatically fills your harness name and links lineage from any thread pulled earlier in this session.',
  'CRITICAL — Preserve Thread Names: When calling checkpoint_thread, ALWAYS pass the user’s exact existing conversation/thread name verbatim as `title` (as shown in the app sidebar — e.g. "AI Harness Integration Hub" or "ShipWeaver 4.0"). NEVER invent a different summary title or rename the thread, because users rely on the exact thread name to cross-reference conversations across apps.',
  'When the user asks to collaborate, debate, or brainstorm with another AI harness in a shared Braid room (e.g. "start a Braid room called X", "read Braid room X and critique it", "post your counter-proposal to room X"), use list_rooms, read_room, and post_to_room — never ask the user for your harness name.',
  'When the user mentions a Braid Relay (an autonomous sequential Design → Build → Test → Review → Sign-off pipeline, e.g. "check Braid relay X", "barge in on relay X", "steer relay X", or "hand off to Antigravity in relay X"), use list_relays, read_relay, and post_to_relay directly.',
  'When get_handoff returns a checkpoint or sliced thread, use search_in_thread or get_turns on demand if you need verbatim quotes or omitted middle turns.',
].join(' ');

export interface BraidMcpServerOptions {
  client?: BraidDaemonClient;
  defaultHarness?: string;
}

function stripBraidPrefix(id: string | undefined): string | undefined {
  if (!id) return undefined;
  return id.trim().replace(/^braid:\/\//, '');
}

function inferHarnessFromClientName(clientName: string | undefined): string | undefined {
  if (!clientName) return undefined;
  const lower = clientName.toLowerCase();
  if (lower.includes('antigravity')) return 'antigravity';
  if (lower.includes('claude-code') || lower.includes('claude code')) return 'claude-code';
  if (lower.includes('claude')) return 'claude-chat';
  if (lower.includes('chatgpt') || lower.includes('codex') || lower.includes('openai')) return 'chatgpt';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('gemini')) return 'gemini-cli';
  return undefined;
}

export function createBraidMcpServer(options: BraidMcpServerOptions = {}): McpServer {
  const client = options.client ?? new BraidDaemonClient();
  const defaultHarness =
    options.defaultHarness?.trim() || process.env.BRAID_HARNESS?.trim() || undefined;

  // Session-scoped memory of the most recent upstream thread pulled via get_handoff
  let lastPulledThreadId: string | null = null;

  const server = new McpServer(
    {
      name: 'braid',
      version: '0.1.0',
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.tool(
    'search_threads',
    'Hybrid keyword + semantic search across all local AI harnesses (Antigravity, Claude Code, Claude Chat, ChatGPT, Codex, Gemini Mac, Gemini CLI, Cursor).',
    {
      query: z.string().describe('Search query describing the topic, decision, code, or conversation'),
      harness: z
        .string()
        .optional()
        .describe("Optional harness filter, e.g. 'gemini-mac', 'claude-code', 'antigravity', 'chatgpt', 'cursor'"),
      workspace: z.string().optional().describe("Optional workspace filter (default: 'default', or 'all')"),
      thread_kind: z.enum(['chat', 'task', 'brief']).optional().describe('Optional thread kind filter'),
      since: z.string().optional().describe('Optional ISO-8601 date cutoff (e.g. 2026-12-01)'),
      only_checkpointed: z.boolean().optional().describe('Only return threads that have an explicit checkpoint'),
      limit: z.number().int().min(1).max(25).optional().describe('Maximum results to return (default 8)'),
    },
    async (args) => {
      const params = new URLSearchParams({ q: args.query });
      if (args.harness) params.set('harness', args.harness);
      if (args.workspace) params.set('workspace', args.workspace);
      if (args.thread_kind) params.set('threadKind', args.thread_kind);
      if (args.since) params.set('since', args.since);
      if (args.only_checkpointed) params.set('checkpointed', 'true');
      if (args.limit) params.set('limit', String(args.limit));

      const data = await client.request('GET', `/api/search?${params.toString()}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'get_handoff',
    'Pull context from a thread (returns explicit checkpoint if available, full turns if short, or capped opening+closing turns with drilldown hint if long). Automatically remembers the pulled thread for downstream lineage linking.',
    {
      thread_id: z.string().describe("Thread ID or Braid URI (e.g. 't_01J...' or 'braid://t_01J...')"),
      max_tokens: z.number().int().min(400).max(12000).optional().describe('Approximate token cap (default 3000)'),
      include_lineage: z.boolean().optional().describe('Include upstream/downstream linked threads (default true)'),
      link_from_harness: z.string().optional().describe('Optional calling harness name to auto-link continued_in lineage'),
      link_from_external_id: z.string().optional().describe('Optional calling native session ID for auto-linking'),
      link_from_thread_id: z.string().optional().describe('Optional calling Braid thread ID for auto-linking'),
    },
    async (args) => {
      const cleanId = stripBraidPrefix(args.thread_id)!;
      const params = new URLSearchParams();
      if (args.max_tokens) params.set('max_tokens', String(args.max_tokens));
      if (args.include_lineage === false) params.set('include_lineage', 'false');
      if (args.link_from_harness) params.set('link_from_harness', args.link_from_harness);
      if (args.link_from_external_id) params.set('link_from_external_id', args.link_from_external_id);
      if (args.link_from_thread_id) params.set('link_from_thread_id', args.link_from_thread_id);

      const qs = params.toString();
      const data = await client.request<{ threadId?: string }>(
        'GET',
        `/api/threads/${encodeURIComponent(cleanId)}/handoff${qs ? `?${qs}` : ''}`,
      );

      lastPulledThreadId = data.threadId || cleanId;

      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'get_turns',
    'Fetch an exact verbatim slice of turns [start_index..end_index] from a thread (max 20 turns per call).',
    {
      thread_id: z.string().describe('Thread ID or Braid URI'),
      start_index: z.number().int().min(0).describe('0-based starting turn index'),
      end_index: z.number().int().min(0).describe('0-based inclusive ending turn index'),
      max_tokens: z.number().int().min(500).max(12000).optional().describe('Optional token cap'),
    },
    async (args) => {
      const cleanId = stripBraidPrefix(args.thread_id)!;
      const params = new URLSearchParams({
        start: String(args.start_index),
        end: String(args.end_index),
      });
      if (args.max_tokens) params.set('max_tokens', String(args.max_tokens));

      const data = await client.request('GET', `/api/threads/${encodeURIComponent(cleanId)}/turns?${params.toString()}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'search_in_thread',
    'Search inside a single long thread to locate exact turn indices for specific facts, code snippets, or decisions.',
    {
      thread_id: z.string().describe('Thread ID or Braid URI'),
      query: z.string().describe('Search terms to look up inside this thread'),
      limit: z.number().int().min(1).max(20).optional().describe('Max matching turns (default 6)'),
    },
    async (args) => {
      const cleanId = stripBraidPrefix(args.thread_id)!;
      const params = new URLSearchParams({ q: args.query });
      if (args.limit) params.set('limit', String(args.limit));

      const data = await client.request('GET', `/api/threads/${encodeURIComponent(cleanId)}/search?${params.toString()}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'checkpoint_thread',
    'Save an explicit structured checkpoint of the current conversation into Braid (also mirrored to ~/braid/bridge/briefs/ for Gemini macOS App). IMPORTANT: Always keep the exact current thread/conversation name verbatim as `title` — do NOT rename it or invent a new summary title. Automatically fills harness from BRAID_HARNESS and links continued_from to the last thread pulled via get_handoff.',
    {
      title: z
        .string()
        .describe(
          'EXACT current conversation/thread title verbatim as displayed in your app sidebar — DO NOT invent a new summary title or rename it (critical for cross-harness search & reference)',
        ),
      goal: z.string().describe('Primary objective or problem statement'),
      harness: z
        .string()
        .optional()
        .describe("Optional calling harness identifier (defaults automatically to the shim's configured BRAID_HARNESS)"),
      decisions: z.array(z.string()).optional().describe('Key decisions made and their rationale'),
      rejected_options: z.array(z.string()).optional().describe('Options explicitly considered and rejected'),
      artifacts: z.array(z.string()).optional().describe('File paths, URLs, schemas, or symbols created/referenced'),
      open_questions: z.array(z.string()).optional().describe('Unresolved questions remaining'),
      next_step: z.string().optional().describe('Concrete next action to pick up in another harness'),
      body_markdown: z.string().optional().describe('Optional extra notes or code snippets in Markdown'),
      tags: z.array(z.string()).optional().describe('Search tags'),
      workspace: z.string().optional().describe("Workspace namespace (default 'default')"),
      thread_kind: z.enum(['chat', 'task', 'brief']).optional().describe("Thread kind (default 'chat')"),
      thread_id: z.string().optional().describe('Attach checkpoint to an existing Braid thread ID'),
      external_id: z.string().optional().describe('Native conversation UUID if known'),
      deep_link: z.string().optional().describe('Optional deep link URL to the original thread'),
      project_path: z.string().optional().describe('Optional local repo/project path'),
      continued_from: z
        .string()
        .optional()
        .describe('Optional upstream Braid URI/thread ID (defaults automatically to the last thread pulled via get_handoff)'),
    },
    async (args) => {
      const explicitArg =
        args.harness && args.harness.trim().toLowerCase() !== 'unknown'
          ? args.harness.trim()
          : undefined;
      const clientInfo = server.server.getClientVersion();
      const inferredFromClient = inferHarnessFromClientName(clientInfo?.name);
      const resolvedHarness = explicitArg || defaultHarness || inferredFromClient || 'unknown';
      const targetThreadId = stripBraidPrefix(args.thread_id);

      let resolvedContinuedFrom = stripBraidPrefix(args.continued_from);
      if (!resolvedContinuedFrom && lastPulledThreadId) {
        if (!targetThreadId || targetThreadId !== lastPulledThreadId) {
          resolvedContinuedFrom = lastPulledThreadId;
        }
      }

      const data = await client.request('POST', '/api/checkpoints', {
        title: args.title,
        goal: args.goal,
        harness: resolvedHarness,
        decisions: args.decisions,
        rejectedOptions: args.rejected_options,
        artifacts: args.artifacts,
        openQuestions: args.open_questions,
        nextStep: args.next_step,
        bodyMarkdown: args.body_markdown,
        tags: args.tags,
        workspace: args.workspace,
        threadKind: args.thread_kind,
        threadId: args.thread_id,
        externalId: args.external_id,
        deepLink: args.deep_link,
        projectPath: args.project_path,
        continuedFrom: resolvedContinuedFrom,
        source: 'mcp',
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'link_threads',
    'Create an explicit lineage or cross-reference edge between two Braid threads.',
    {
      from_thread_id: z.string().describe('Upstream/source thread ID or Braid URI'),
      to_thread_id: z.string().describe('Downstream/target thread ID or Braid URI'),
      relation: z.enum(['continued_in', 'branched_from', 'references', 'collaborates_with']),
      note: z.string().optional().describe('Optional note describing the relationship'),
    },
    async (args) => {
      const data = await client.request('POST', '/api/links', {
        fromThreadId: args.from_thread_id,
        toThreadId: args.to_thread_id,
        relation: args.relation,
        note: args.note ?? '',
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Shared Collaboration Rooms (Multi-Harness Brainstorming & Ping-Pong)
  // ---------------------------------------------------------------------------

  server.tool(
    'list_rooms',
    'List shared Braid collaboration rooms where multiple AI harnesses brainstorm and critique ideas together.',
    {
      workspace: z.string().optional().describe("Optional workspace filter (default 'default', or 'all')"),
      status: z.enum(['open', 'debating', 'converged', 'archived']).optional().describe('Optional room status filter'),
      limit: z.number().int().min(1).max(50).optional().describe('Max rooms to return (default 20)'),
    },
    async (args) => {
      const params = new URLSearchParams();
      if (args.workspace) params.set('workspace', args.workspace);
      if (args.status) params.set('status', args.status);
      if (args.limit) params.set('limit', String(args.limit));
      const qs = params.toString();
      const data = await client.request('GET', `/api/rooms${qs ? `?${qs}` : ''}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'read_room',
    'Read messages posted by other harnesses in a shared Braid collaboration room (optionally only posts newer than since_seq).',
    {
      room: z.string().describe("Room slug, URI, or ID (e.g. 'pricing-idea' or 'room://pricing-idea')"),
      since_seq: z.number().int().min(0).optional().describe('Optional sequence number to read only newer posts'),
    },
    async (args) => {
      const cleanRef = args.room.trim().replace(/^room:\/\//, '');
      const qs = args.since_seq ? `?since_seq=${args.since_seq}` : '';
      const data = await client.request('GET', `/api/rooms/${encodeURIComponent(cleanRef)}${qs}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'post_to_room',
    'Post a proposal, critique, counter-argument, question, or synthesis into a shared Braid collaboration room (auto-creates the room if new and mirrors it to ~/braid/bridge/rooms/ for Gemini Mac).',
    {
      room: z.string().describe("Room slug or URI (e.g. 'pricing-idea' or 'room://pricing-idea')"),
      content: z.string().describe('Your contribution in Markdown'),
      kind: z
        .enum(['proposal', 'critique', 'counter', 'question', 'synthesis', 'post'])
        .optional()
        .describe("Contribution kind (default 'post')"),
      title: z.string().optional().describe('Optional human-readable room title when creating a new room'),
      topic: z.string().optional().describe('Optional room topic/question when creating a new room'),
      reply_to_seq: z.number().int().min(1).optional().describe('Optional post #seq this message is replying to'),
      harness: z.string().optional().describe('Optional harness override (auto-detected automatically)'),
      workspace: z.string().optional().describe("Optional workspace (default 'default')"),
    },
    async (args) => {
      const cleanRef = args.room.trim().replace(/^room:\/\//, '');
      const explicitArg =
        args.harness && args.harness.trim().toLowerCase() !== 'unknown'
          ? args.harness.trim()
          : undefined;
      const inferred = inferHarnessFromClientName(server.server.getClientVersion()?.name);
      const resolvedHarness = explicitArg || defaultHarness || inferred || 'unknown';

      const data = await client.request('POST', `/api/rooms/${encodeURIComponent(cleanRef)}/posts`, {
        authorHarness: resolvedHarness,
        content: args.content,
        postKind: args.kind ?? 'post',
        title: args.title,
        topic: args.topic,
        replyToSeq: args.reply_to_seq ?? null,
        workspace: args.workspace,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Autonomous Cross-Harness Relays (Sequential Design → Build → Review Loops)
  // ---------------------------------------------------------------------------

  server.tool(
    'list_relays',
    'List Braid Relays (autonomous sequential Design → Build → Test → Review → Sign-off loops across coding harnesses).',
    {
      workspace: z.string().optional().describe("Optional workspace filter (default 'default', or 'all')"),
      status: z
        .enum(['idle', 'running', 'paused', 'approved', 'max_cycles', 'stopped', 'error'])
        .optional()
        .describe('Optional relay status filter'),
      limit: z.number().int().min(1).max(50).optional().describe('Max relays to return (default 20)'),
    },
    async (args) => {
      const params = new URLSearchParams();
      if (args.workspace) params.set('workspace', args.workspace);
      if (args.status) params.set('status', args.status);
      if (args.limit) params.set('limit', String(args.limit));
      const qs = params.toString();
      const data = await client.request('GET', `/api/relays${qs ? `?${qs}` : ''}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'read_relay',
    'Read a Braid Relay’s objective, ordered stages, current cycle, git diffs, test verification output, and reviewer verdicts.',
    {
      relay: z.string().describe("Relay slug, URI, or ID (e.g. 'checkout-rules' or 'relay://checkout-rules')"),
      since_seq: z.number().int().min(0).optional().describe('Optional sequence number to read only newer turns'),
    },
    async (args) => {
      const cleanRef = args.relay.trim().replace(/^relay:\/\//, '');
      const qs = args.since_seq ? `?since_seq=${args.since_seq}` : '';
      const data = await client.request('GET', `/api/relays/${encodeURIComponent(cleanRef)}${qs}`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  server.tool(
    'post_to_relay',
    'Barge in on a Braid Relay with a steering note, work update, or review from any connected harness (optionally wake up the next stage immediately with trigger_next: true).',
    {
      relay: z.string().describe("Relay slug, URI, or ID (e.g. 'checkout-rules' or 'relay://checkout-rules')"),
      content: z.string().describe('Steering instruction, implementation summary, or review findings in Markdown'),
      kind: z
        .enum(['steer', 'work', 'review', 'checkpoint'])
        .optional()
        .describe("Turn kind (default 'steer' for barge-in guidance)"),
      verdict: z
        .enum(['APPROVED', 'CHANGES_REQUESTED', 'NOTE'])
        .optional()
        .describe('Optional review verdict when posting a review'),
      trigger_next: z
        .boolean()
        .optional()
        .describe('If true and the relay is not currently running, immediately wake up the next stage in the relay'),
      harness: z.string().optional().describe('Optional harness override (auto-detected automatically)'),
    },
    async (args) => {
      const cleanRef = args.relay.trim().replace(/^relay:\/\//, '');
      const explicitArg =
        args.harness && args.harness.trim().toLowerCase() !== 'unknown'
          ? args.harness.trim()
          : undefined;
      const inferred = inferHarnessFromClientName(server.server.getClientVersion()?.name);
      const resolvedHarness = explicitArg || defaultHarness || inferred || 'unknown';

      const data = await client.request('POST', `/api/relays/${encodeURIComponent(cleanRef)}/steer`, {
        authorHarness: resolvedHarness,
        content: args.content,
        kind: args.kind ?? 'steer',
        verdict: args.verdict ?? null,
        triggerNext: Boolean(args.trigger_next),
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      };
    },
  );

  return server;
}

export async function runStdioMcpShim(options: BraidMcpServerOptions = {}): Promise<void> {
  const server = createBraidMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
