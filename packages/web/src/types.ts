export interface SearchHit {
  threadId: string;
  braidUri: string;
  title: string;
  harness: string;
  threadKind: 'chat' | 'task' | 'brief';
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

export interface CheckpointDto {
  id: string;
  threadId: string;
  source: 'mcp' | 'bridge';
  title: string;
  goal: string;
  decisions: string[];
  rejectedOptions: string[];
  artifacts: string[];
  openQuestions: string[];
  nextStep: string;
  bodyMarkdown: string;
  updatedAt: string;
}

export interface TurnDto {
  id: number;
  turnIndex: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  model: string | null;
  timestamp: string | null;
}

export interface LineageDto {
  direction: 'upstream' | 'downstream';
  edge: {
    id: number;
    relation: string;
    note: string;
    createdAt: string;
  };
  thread: {
    id: string;
    harness: string;
    threadKind: string;
    title: string;
    updatedAt: string;
    hasCheckpoint: boolean;
  };
}

export interface LineageChainNodeDto {
  id: string;
  harness: string;
  threadKind: 'chat' | 'task' | 'brief';
  title: string;
  updatedAt: string;
  hasCheckpoint: boolean;
  roleLabel: string;
  isCurrent: boolean;
}

export interface OpenActionDto {
  kind: 'url' | 'terminal-command' | 'reveal-file';
  label: string;
  url?: string;
  filePath?: string;
  command?: string;
  args?: string[];
}

export interface ThreadDetailDto {
  braidUri: string;
  openAction: OpenActionDto | null;
  thread: {
    id: string;
    harness: string;
    threadKind: 'chat' | 'task' | 'brief';
    externalId: string | null;
    sourcePath?: string | null;
    title: string;
    workspace: string;
    projectPath: string | null;
    model: string | null;
    deepLink: string | null;
    turnCount: number;
    hasCheckpoint: boolean;
    tags: string[];
    createdAt: string;
    updatedAt: string;
  };
  checkpoints: CheckpointDto[];
  turns: TurnDto[];
  lineage: LineageDto[];
  lineageChain?: LineageChainNodeDto[];
}

export interface StatsDto {
  stats: {
    totalThreads: number;
    totalTurns: number;
    totalCheckpoints: number;
    totalRoutines?: number;
    totalRelays?: number;
    totalEdges: number;
    byHarness: Array<{
      harness: string;
      threads: number;
      conversations?: number;
      checkpoints: number;
      routines?: number;
      lastUpdatedAt: string | null;
    }>;
  };
  adapters: Array<{
    id: string;
    displayName: string;
    watchPaths: string[];
    activePaths: string[];
    ingestedCount: number;
    lastIngestedAt: string | null;
    lastError: string | null;
  }>;
  paths: {
    dbPath: string;
    bridgeDir: string;
    importsDir: string;
  };
  setup?: {
    nodePath: string;
    mcpShimPath: string;
    cliPath?: string;
  };
}

export interface ProjectDto {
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

export interface HomeActivityItemDto {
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

export interface HomeFeedDto {
  hero: {
    thread: ThreadDetailDto['thread'];
    braidUri: string;
    checkpoint: CheckpointDto | null;
    snippet: string;
    lineageChain: LineageChainNodeDto[];
  } | null;
  recentActivity: HomeActivityItemDto[];
  projects: ProjectDto[];
}

export interface CliRunnerDto {
  id: 'claude-code' | 'codex' | 'antigravity' | 'cursor' | 'gemini-cli';
  label: string;
  available: boolean;
  binaryPath: string | null;
  installHint: string;
}

export interface DebateStateDto {
  running: boolean;
  roomId: string;
  currentRound: number;
  totalRounds: number;
  phase: 'idle' | 'proposing' | 'critiquing' | 'synthesizing' | 'done' | 'stopped' | 'error';
  activeParticipants: string[];
  startedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export interface RoomDto {
  id: string;
  slug: string;
  roomUri: string;
  title: string;
  topic: string;
  workspace: string;
  status: 'open' | 'debating' | 'converged' | 'archived';
  participants: string[];
  postCount: number;
  consensusThreadId: string | null;
  createdAt: string;
  updatedAt: string;
  debate?: DebateStateDto | null;
}

export interface RoomPostDto {
  id: number;
  roomId: string;
  seq: number;
  authorHarness: string;
  postKind: 'proposal' | 'critique' | 'counter' | 'question' | 'synthesis' | 'user' | 'post';
  roundNumber: number | null;
  replyToSeq: number | null;
  content: string;
  sourcePath: string | null;
  createdAt: string;
}

export interface RoomDetailDto {
  room: RoomDto;
  posts: RoomPostDto[];
  bridgeRoomPath: string | null;
  debate: DebateStateDto | null;
}

export type RelayStatusDto =
  | 'idle'
  | 'running'
  | 'paused'
  | 'approved'
  | 'max_cycles'
  | 'stopped'
  | 'error';

export type RelayStageRoleDto = 'architect' | 'builder' | 'tester' | 'reviewer' | 'custom';

export interface RelayStageDto {
  id: string;
  order: number;
  name: string;
  harness: string;
  role: RelayStageRoleDto;
  access: 'write' | 'read-only';
  runOnce?: boolean;
  instructions?: string;
  threadId?: string | null;
  threadTitle?: string | null;
  threadHarness?: string | null;
  resumeSession?: boolean;
}

export interface RelayRunStateDto {
  running: boolean;
  relayId: string;
  currentCycle: number;
  maxCycles: number;
  currentStageIndex: number;
  currentStageName: string;
  currentHarness: string;
  phase: 'idle' | 'stage' | 'verifying' | 'approved' | 'paused' | 'max_cycles' | 'stopped' | 'error';
  startedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export interface RelayDto {
  id: string;
  slug: string;
  relayUri: string;
  title: string;
  objective: string;
  repoPath: string;
  verifyCommand: string;
  workspace: string;
  stages: RelayStageDto[];
  maxCycles: number;
  currentCycle: number;
  currentStageIndex: number;
  status: RelayStatusDto;
  listenForCheckpoints: boolean;
  autoCheckpointOnApprove: boolean;
  signoffThreadId: string | null;
  turnCount: number;
  createdAt: string;
  updatedAt: string;
  runState?: RelayRunStateDto | null;
}

export interface RelayTurnDto {
  id: number;
  relayId: string;
  seq: number;
  cycleNumber: number;
  stageIndex: number | null;
  stageName: string;
  authorHarness: string;
  role: RelayStageRoleDto | 'user' | 'system';
  kind: 'work' | 'review' | 'verify' | 'steer' | 'checkpoint' | 'signoff';
  verdict: 'APPROVED' | 'CHANGES_REQUESTED' | 'PASSED' | 'FAILED' | 'NOTE' | null;
  content: string;
  gitDiffStat: string | null;
  filesChanged: string[];
  verifyExitCode: number | null;
  verifyOutput: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface RelayDetailDto {
  relay: RelayDto;
  turns: RelayTurnDto[];
  runState: RelayRunStateDto | null;
}
