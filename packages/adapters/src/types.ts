import type {
  CheckpointInput,
  IngestionCursor,
  PostToRoomInput,
  ThreadRecord,
  UpsertThreadInput,
} from '@braid/core';

export type OpenAction =
  | { kind: 'url'; url: string; label: string }
  | { kind: 'terminal-command'; cwd: string; command: string; args: string[]; label: string }
  | { kind: 'reveal-file'; filePath: string; label: string };

export type IngestionOutcome =
  | {
      kind: 'threads';
      threads: UpsertThreadInput[];
      nextCursor: IngestionCursor;
      moveToProcessed?: boolean;
    }
  | {
      kind: 'checkpoint';
      checkpoint: CheckpointInput;
      nextCursor: IngestionCursor;
    }
  | {
      kind: 'room-post';
      post: PostToRoomInput;
      nextCursor: IngestionCursor;
    };

export interface HarnessAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly watchPaths: string[];
  matchesFile(filePath: string): boolean;
  ingestFile(filePath: string, cursor: IngestionCursor | null): Promise<IngestionOutcome | null>;
  getOpenAction(thread: ThreadRecord): OpenAction | null;
}
