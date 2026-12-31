export type KnownHarness =
  | 'antigravity'
  | 'claude-code'
  | 'claude-chat'
  | 'chatgpt'
  | 'codex'
  | 'gemini-cli'
  | 'gemini-mac'
  | 'cursor'
  | 'claude-duet'
  | 'grok-bot'
  | 'meta-muse'
  | 'gemini-spark';

export type HarnessId = KnownHarness | (string & {});

export type ThreadKind = 'chat' | 'task' | 'brief';

export type SourceKind = 'watcher' | 'mcp-checkpoint' | 'bridge' | 'import';

export type TurnRole = 'user' | 'assistant' | 'system' | 'tool';

export type EdgeRelation =
  | 'continued_in'
  | 'branched_from'
  | 'references'
  | 'collaborates_with';

export interface ThreadRecord {
  id: string;
  harness: HarnessId;
  threadKind: ThreadKind;
  externalId: string | null;
  sourceKind: SourceKind;
  sourcePath: string | null;
  title: string;
  workspace: string;
  projectPath: string | null;
  model: string | null;
  deepLink: string | null;
  turnCount: number;
  hasCheckpoint: boolean;
  tags: string[];
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TurnInput {
  turnIndex: number;
  role: TurnRole;
  content: string;
  model?: string | null;
  timestamp?: string | null;
  metadata?: Record<string, unknown>;
}

export interface TurnRecord extends TurnInput {
  id: number;
  threadId: string;
  tokenEstimate: number;
  model: string | null;
  timestamp: string | null;
  metadata: Record<string, unknown>;
}

export interface CheckpointInput {
  title: string;
  goal: string;
  decisions?: string[];
  rejectedOptions?: string[];
  artifacts?: string[];
  openQuestions?: string[];
  nextStep?: string;
  bodyMarkdown?: string;
  tags?: string[];
  harness: HarnessId;
  threadKind?: ThreadKind;
  workspace?: string;
  threadId?: string;
  externalId?: string;
  deepLink?: string;
  projectPath?: string;
  source?: 'mcp' | 'bridge';
  sourcePath?: string;
  continuedFrom?: string;
  metadata?: Record<string, unknown>;
}

export interface CheckpointRecord {
  id: string;
  threadId: string;
  source: 'mcp' | 'bridge';
  sourcePath: string | null;
  title: string;
  goal: string;
  decisions: string[];
  rejectedOptions: string[];
  artifacts: string[];
  openQuestions: string[];
  nextStep: string;
  bodyMarkdown: string;
  createdAt: string;
  updatedAt: string;
}

export interface EdgeRecord {
  id: number;
  fromThreadId: string;
  toThreadId: string;
  relation: EdgeRelation;
  note: string;
  createdAt: string;
}

export interface LineageItem {
  edge: EdgeRecord;
  direction: 'upstream' | 'downstream';
  thread: Pick<ThreadRecord, 'id' | 'harness' | 'threadKind' | 'title' | 'updatedAt' | 'hasCheckpoint'>;
}

export interface LineageChainNode {
  id: string;
  harness: HarnessId;
  threadKind: ThreadKind;
  title: string;
  updatedAt: string;
  hasCheckpoint: boolean;
  roleLabel: string;
  isCurrent: boolean;
}

export interface ProjectRecord {
  slug: string;
  name: string;
  queryHint: string;
  source: 'custom' | 'workspace';
  threadCount: number;
  checkpointCount: number;
  roomCount: number;
  lastUpdatedAt: string | null;
  createdAt: string;
}

export interface HomeActivityItem {
  kind: 'thread' | 'room';
  id: string;
  slug?: string;
  title: string;
  subtitle: string;
  harnesses: string[];
  workspace: string;
  hasCheckpoint: boolean;
  status?: string;
  updatedAt: string;
}

export interface HomeFeed {
  hero: {
    thread: ThreadRecord;
    braidUri: string;
    checkpoint: CheckpointRecord | null;
    snippet: string;
    lineageChain: LineageChainNode[];
  } | null;
  recentActivity: HomeActivityItem[];
  projects: ProjectRecord[];
}

export interface IngestionCursor {
  sourcePath: string;
  adapterId: string;
  fileSize: number;
  byteOffset: number;
  mtimeMs: number;
  contentHash: string | null;
  updatedAt: string;
}

export interface SearchThreadsOptions {
  query: string;
  harness?: string;
  workspace?: string;
  threadKind?: ThreadKind;
  since?: string;
  onlyCheckpointed?: boolean;
  hasTurnsOnly?: boolean;
  sort?: 'relevance' | 'newest';
  limit?: number;
}

export interface SearchThreadHit {
  threadId: string;
  braidUri: string;
  title: string;
  harness: HarnessId;
  threadKind: ThreadKind;
  workspace: string;
  updatedAt: string;
  turnCount: number;
  hasCheckpoint: boolean;
  projectPath: string | null;
  deepLink: string | null;
  tags: string[];
  snippet: string;
  matchedKind: 'checkpoint' | 'turn';
  matchedTurnIndex: number | null;
  score: number;
}

export interface InThreadHit {
  turnIndex: number;
  role: TurnRole;
  snippet: string;
  timestamp: string | null;
  score: number;
}

export interface GetHandoffOptions {
  maxTokens?: number;
  includeLineage?: boolean;
  redactSecrets?: boolean;
  linkFromCurrent?: {
    harness?: string;
    externalId?: string;
    threadId?: string;
  };
}

export interface HandoffResult {
  threadId: string;
  braidUri: string;
  harness: HarnessId;
  threadKind: ThreadKind;
  title: string;
  workspace: string;
  projectPath: string | null;
  deepLink: string | null;
  updatedAt: string;
  totalTurns: number;
  mode: 'checkpoint' | 'full_raw' | 'sliced_raw';
  checkpoint?: CheckpointRecord;
  turns?: Array<Pick<TurnRecord, 'turnIndex' | 'role' | 'content' | 'timestamp'>>;
  omittedTurnRange?: [number, number] | null;
  drilldownHint?: string;
  lineage?: LineageItem[];
  redactedSecretCount: number;
}

export interface ThreadDetail {
  thread: ThreadRecord;
  checkpoints: CheckpointRecord[];
  turns: TurnRecord[];
  lineage: LineageItem[];
}

export interface UpsertThreadInput {
  harness: HarnessId;
  threadKind?: ThreadKind;
  externalId: string;
  sourceKind: SourceKind;
  sourcePath?: string | null;
  title: string;
  workspace?: string;
  projectPath?: string | null;
  model?: string | null;
  deepLink?: string | null;
  tags?: string[];
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  turns: TurnInput[];
  replaceAllTurns?: boolean;
  skipBridgeIndex?: boolean;
}

export interface BraidStats {
  totalThreads: number;
  totalTurns: number;
  totalCheckpoints: number;
  totalRoutines: number;
  totalRelays?: number;
  totalEdges: number;
  byHarness: Array<{
    harness: string;
    threads: number;
    conversations: number;
    checkpoints: number;
    routines: number;
    lastUpdatedAt: string | null;
  }>;
}

export interface BraidConfig {
  port: number;
  host: string;
  bridgeDir: string;
  importsDir: string;
  redactSecrets: boolean;
  embedder: 'onnx' | 'hash';
  enabledAdapters: string[];
  watchPaths: Record<string, string[]>;
}

export function normalizeThreadId(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith('braid://')) {
    return trimmed.slice('braid://'.length);
  }
  return trimmed;
}

export function toBraidUri(threadId: string): string {
  return `braid://${normalizeThreadId(threadId)}`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

// ---------------------------------------------------------------------------
// Collaboration Rooms (Multi-Harness Brainstorming & Debate)
// ---------------------------------------------------------------------------

export type RoomStatus = 'open' | 'debating' | 'converged' | 'archived';

export type RoomPostKind =
  | 'proposal'
  | 'critique'
  | 'counter'
  | 'question'
  | 'synthesis'
  | 'user'
  | 'post';

export interface RoomRecord {
  id: string;
  slug: string;
  roomUri: string;
  title: string;
  topic: string;
  workspace: string;
  status: RoomStatus;
  participants: string[];
  postCount: number;
  consensusThreadId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoomPostRecord {
  id: number;
  roomId: string;
  seq: number;
  authorHarness: string;
  postKind: RoomPostKind;
  roundNumber: number | null;
  replyToSeq: number | null;
  content: string;
  sourcePath: string | null;
  createdAt: string;
}

export interface RoomDetail {
  room: RoomRecord;
  posts: RoomPostRecord[];
  bridgeRoomPath: string | null;
}

export interface CreateRoomInput {
  slug?: string;
  title: string;
  topic: string;
  workspace?: string;
  participants?: string[];
}

export interface PostToRoomInput {
  room: string; // slug, room://<slug>, or r_<id>
  authorHarness: string;
  content: string;
  postKind?: RoomPostKind;
  roundNumber?: number | null;
  replyToSeq?: number | null;
  title?: string;
  topic?: string;
  workspace?: string;
  sourcePath?: string | null;
}

export function normalizeRoomRef(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith('room://')) {
    return trimmed.slice('room://'.length);
  }
  return trimmed;
}

export function toRoomUri(slug: string): string {
  return `room://${slug}`;
}

export function slugifyRoomName(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || `room-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// Autonomous Cross-Harness Relays (Sequential Design → Build → Review Loops)
// ---------------------------------------------------------------------------

export type RelayStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'approved'
  | 'max_cycles'
  | 'stopped'
  | 'error';

export type RelayStageRole = 'architect' | 'builder' | 'tester' | 'reviewer' | 'custom';

export type RelayAccessMode = 'write' | 'read-only';

export type RelayTurnKind = 'work' | 'review' | 'verify' | 'steer' | 'checkpoint' | 'signoff';

export type RelayVerdict = 'APPROVED' | 'CHANGES_REQUESTED' | 'PASSED' | 'FAILED' | 'NOTE' | null;

export interface RelayStageConfig {
  id: string;
  order: number;
  name: string;
  harness: string;
  role: RelayStageRole;
  access: RelayAccessMode;
  runOnce?: boolean;
  instructions?: string;
  /** Optional existing Braid thread (`t_...`) bound to this stage. */
  threadId?: string | null;
  /** Resolved display title of the linked thread. */
  threadTitle?: string | null;
  /** Resolved harness of the linked thread. */
  threadHarness?: string | null;
  /**
   * When true (default for same-harness CLI threads), Braid attempts native CLI
   * session resume (`--resume <externalId>`) and gracefully falls back to
   * injecting the linked thread's Braid handoff context if unavailable.
   * When false, Braid never appends to the original thread (context seed only).
   */
  resumeSession?: boolean;
}

export interface RelayRecord {
  id: string;
  slug: string;
  relayUri: string;
  title: string;
  objective: string;
  repoPath: string;
  verifyCommand: string;
  workspace: string;
  stages: RelayStageConfig[];
  maxCycles: number;
  currentCycle: number;
  currentStageIndex: number;
  status: RelayStatus;
  listenForCheckpoints: boolean;
  autoCheckpointOnApprove: boolean;
  signoffThreadId: string | null;
  turnCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RelayTurnRecord {
  id: number;
  relayId: string;
  seq: number;
  cycleNumber: number;
  stageIndex: number | null;
  stageName: string;
  authorHarness: string;
  role: RelayStageRole | 'user' | 'system';
  kind: RelayTurnKind;
  verdict: RelayVerdict;
  content: string;
  gitDiffStat: string | null;
  filesChanged: string[];
  verifyExitCode: number | null;
  verifyOutput: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface RelayDetail {
  relay: RelayRecord;
  turns: RelayTurnRecord[];
}

export interface CreateRelayInput {
  slug?: string;
  title: string;
  objective: string;
  repoPath: string;
  verifyCommand?: string;
  workspace?: string;
  stages: Array<Omit<RelayStageConfig, 'id' | 'order'> & { id?: string; order?: number }>;
  maxCycles?: number;
  listenForCheckpoints?: boolean;
  autoCheckpointOnApprove?: boolean;
}

export interface AppendRelayTurnInput {
  relay: string; // id, slug, or relay://<slug>
  cycleNumber?: number;
  stageIndex?: number | null;
  stageName?: string;
  authorHarness: string;
  role?: RelayStageRole | 'user' | 'system';
  kind?: RelayTurnKind;
  verdict?: RelayVerdict;
  content: string;
  gitDiffStat?: string | null;
  filesChanged?: string[];
  verifyExitCode?: number | null;
  verifyOutput?: string | null;
  durationMs?: number | null;
}

export function normalizeRelayRef(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith('relay://')) {
    return trimmed.slice('relay://'.length);
  }
  return trimmed;
}

export function toRelayUri(slug: string): string {
  return `relay://${slug}`;
}

export function slugifyRelayName(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || `relay-${Date.now().toString(36)}`;
}
