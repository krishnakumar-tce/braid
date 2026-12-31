import fs from 'node:fs';
import path from 'node:path';
import type { HarnessAdapter } from '@braid/adapters';
import type { BraidPaths, BraidStore, CheckpointRecord, ThreadRecord } from '@braid/core';
import chokidar, { type FSWatcher } from 'chokidar';

export interface AdapterRuntimeStatus {
  id: string;
  displayName: string;
  watchPaths: string[];
  activePaths: string[];
  ingestedCount: number;
  lastIngestedAt: string | null;
  lastError: string | null;
}

export class IngestionService {
  private watchers: FSWatcher[] = [];
  private queue: Array<() => Promise<void>> = [];
  private draining = false;
  private statusMap = new Map<string, AdapterRuntimeStatus>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private pendingParentLinks: Array<{
    harness: string;
    childId: string;
    parentExternalId: string;
    note: string;
  }> = [];

  constructor(
    private readonly store: BraidStore,
    private readonly adapters: HarnessAdapter[],
    private readonly paths: BraidPaths,
    private readonly onCheckpointIngested?: (checkpoint: CheckpointRecord, thread: ThreadRecord) => void,
  ) {
    for (const adapter of adapters) {
      this.statusMap.set(adapter.id, {
        id: adapter.id,
        displayName: adapter.displayName,
        watchPaths: adapter.watchPaths,
        activePaths: adapter.watchPaths.filter((p) => fs.existsSync(p)),
        ingestedCount: 0,
        lastIngestedAt: null,
        lastError: null,
      });
    }
  }

  getAdapterStatuses(): AdapterRuntimeStatus[] {
    return Array.from(this.statusMap.values()).map((s) => ({
      ...s,
      activePaths: s.watchPaths.filter((p) => fs.existsSync(p)),
    }));
  }

  findAdapterByHarness(harness: string): HarnessAdapter | undefined {
    const exact = this.adapters.find((a) => a.id === harness);
    if (exact) return exact;
    if (harness === 'gemini-mac') return this.adapters.find((a) => a.id === 'gemini-bridge');
    if (harness === 'chatgpt' || harness === 'claude-chat') {
      return this.adapters.find((a) => a.id === 'exports');
    }
    return undefined;
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue.push(task);
    if (!this.draining) {
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        try {
          await next();
        } catch (err) {
          console.error('[braid] ingestion queue error:', err);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private scheduleFile(adapter: HarnessAdapter, filePath: string): void {
    if (!adapter.matchesFile(filePath)) return;
    const key = `${adapter.id}:${filePath}`;
    const existing = this.debounceTimers.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      this.enqueue(() => this.processFile(adapter, filePath));
    }, 250);
    this.debounceTimers.set(key, timer);
  }

  async processFile(
    adapter: HarnessAdapter,
    filePath: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    if (!adapter.matchesFile(filePath)) return;
    const status = this.statusMap.get(adapter.id);

    try {
      const cursor = options.force ? null : this.store.getCursor(filePath);
      const outcome = await adapter.ingestFile(filePath, cursor);
      if (!outcome) return;

      if (outcome.kind === 'threads') {
        const isBulk = outcome.threads.length > 1;
        for (const threadInput of outcome.threads) {
          const saved = await this.store.upsertThreadWithTurns({
            ...threadInput,
            skipBridgeIndex: isBulk,
          });
          const parentExtId =
            typeof threadInput.metadata?.parent_external_id === 'string'
              ? threadInput.metadata.parent_external_id
              : null;
          if (parentExtId && parentExtId !== saved.externalId) {
            const note = saved.threadKind === 'task' ? 'Bot automations & routines' : 'Bot sub-thread';
            const parent = this.store.getThreadByExternalId(saved.harness, parentExtId);
            if (parent) {
              try {
                this.store.linkThreads(parent.id, saved.id, 'branched_from', note);
              } catch {
                // ignore duplicate edge errors
              }
            } else if (!this.pendingParentLinks.some((p) => p.childId === saved.id)) {
              this.pendingParentLinks.push({
                harness: saved.harness,
                childId: saved.id,
                parentExternalId: parentExtId,
                note,
              });
            }
          }

          if (saved.externalId && this.pendingParentLinks.length > 0) {
            const remaining: typeof this.pendingParentLinks = [];
            for (const pending of this.pendingParentLinks) {
              if (
                pending.harness === saved.harness &&
                pending.parentExternalId === saved.externalId &&
                pending.childId !== saved.id
              ) {
                try {
                  this.store.linkThreads(saved.id, pending.childId, 'branched_from', pending.note);
                } catch {
                  // ignore duplicate edge errors
                }
              } else {
                remaining.push(pending);
              }
            }
            this.pendingParentLinks = remaining;
          }
        }
        if (isBulk) {
          this.store.refreshBridgeIndex();
        }
        this.store.setCursor(outcome.nextCursor);

        if (outcome.moveToProcessed && fs.existsSync(filePath)) {
          fs.mkdirSync(this.paths.importsProcessedDir, { recursive: true });
          const dest = path.join(
            this.paths.importsProcessedDir,
            `${Date.now()}-${path.basename(filePath)}`,
          );
          try {
            fs.renameSync(filePath, dest);
          } catch {
            // Leave file in place if cross-device move fails
          }
        }
      } else if (outcome.kind === 'checkpoint') {
        const res = await this.store.createCheckpoint(outcome.checkpoint);
        this.store.setCursor(outcome.nextCursor);
        this.onCheckpointIngested?.(res.checkpoint, res.thread);
      } else if (outcome.kind === 'room-post') {
        this.store.postToRoom(outcome.post);
        this.store.setCursor(outcome.nextCursor);
      }

      if (status) {
        status.ingestedCount += 1;
        status.lastIngestedAt = new Date().toISOString();
        status.lastError = null;
      }
    } catch (err) {
      if (status) {
        status.lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  private walkDirectory(dir: string, adapter: HarnessAdapter, depth = 0): string[] {
    if (depth > 8 || !fs.existsSync(dir)) return [];
    const results: string[] = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'processed') {
          continue;
        }
        results.push(...this.walkDirectory(full, adapter, depth + 1));
      } else if (entry.isFile() && adapter.matchesFile(full)) {
        results.push(full);
      }
    }
    return results;
  }

  async scanAll(options: { force?: boolean } = {}): Promise<number> {
    let processed = 0;
    for (const adapter of this.adapters) {
      for (const watchPath of adapter.watchPaths) {
        if (!fs.existsSync(watchPath)) continue;
        const st = fs.statSync(watchPath);
        const files = st.isFile()
          ? adapter.matchesFile(watchPath)
            ? [watchPath]
            : []
          : this.walkDirectory(watchPath, adapter);

        for (const file of files) {
          await this.processFile(adapter, file, options);
          processed += 1;
        }
      }
    }
    return processed;
  }

  startWatchers(): void {
    for (const adapter of this.adapters) {
      const existingPaths = adapter.watchPaths.filter((p) => fs.existsSync(p));
      if (existingPaths.length === 0) continue;

      const watcher = chokidar.watch(existingPaths, {
        ignoreInitial: true,
        persistent: true,
        depth: 8,
        ignored: /(^|[/\\])(\.git|node_modules|processed)([/\\]|$)/,
        awaitWriteFinish: {
          stabilityThreshold: 300,
          pollInterval: 100,
        },
      });

      watcher.on('add', (fp) => this.scheduleFile(adapter, fp));
      watcher.on('change', (fp) => this.scheduleFile(adapter, fp));
      watcher.on('error', (err) => {
        const status = this.statusMap.get(adapter.id);
        if (status) {
          status.lastError = err instanceof Error ? err.message : String(err);
        }
      });
      this.watchers.push(watcher);
    }
  }

  async stop(): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    await Promise.all(this.watchers.map((w) => w.close()));
    this.watchers = [];
  }
}
