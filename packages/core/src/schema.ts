import type Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { EMBEDDING_DIMS } from './embedder.js';

export function initializeDatabase(db: Database.Database): void {
  sqliteVec.load(db);

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS threads (
      id              TEXT PRIMARY KEY,
      harness         TEXT NOT NULL,
      thread_kind     TEXT NOT NULL DEFAULT 'chat',
      external_id     TEXT,
      source_kind     TEXT NOT NULL,
      source_path     TEXT,
      title           TEXT NOT NULL,
      workspace       TEXT NOT NULL DEFAULT 'default',
      project_path    TEXT,
      model           TEXT,
      deep_link       TEXT,
      turn_count      INTEGER NOT NULL DEFAULT 0,
      has_checkpoint  INTEGER NOT NULL DEFAULT 0,
      tags_json       TEXT NOT NULL DEFAULT '[]',
      metadata_json   TEXT NOT NULL DEFAULT '{}',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      UNIQUE(harness, external_id)
    );

    CREATE INDEX IF NOT EXISTS idx_threads_harness_updated
      ON threads(harness, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_threads_workspace_updated
      ON threads(workspace, updated_at DESC);

    CREATE TABLE IF NOT EXISTS turns (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id       TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      turn_index      INTEGER NOT NULL,
      role            TEXT NOT NULL,
      content         TEXT NOT NULL,
      model           TEXT,
      token_estimate  INTEGER NOT NULL DEFAULT 0,
      timestamp       TEXT,
      metadata_json   TEXT NOT NULL DEFAULT '{}',
      UNIQUE(thread_id, turn_index)
    );

    CREATE INDEX IF NOT EXISTS idx_turns_thread_idx
      ON turns(thread_id, turn_index);

    CREATE TABLE IF NOT EXISTS checkpoints (
      id                  TEXT PRIMARY KEY,
      thread_id           TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      source              TEXT NOT NULL,
      source_path         TEXT,
      title               TEXT NOT NULL,
      goal                TEXT NOT NULL,
      decisions_json      TEXT NOT NULL DEFAULT '[]',
      rejected_json       TEXT NOT NULL DEFAULT '[]',
      artifacts_json      TEXT NOT NULL DEFAULT '[]',
      open_questions_json TEXT NOT NULL DEFAULT '[]',
      next_step           TEXT NOT NULL DEFAULT '',
      body_markdown       TEXT NOT NULL DEFAULT '',
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_checkpoints_thread_updated
      ON checkpoints(thread_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS edges (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      from_thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      to_thread_id    TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      relation        TEXT NOT NULL,
      note            TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      UNIQUE(from_thread_id, to_thread_id, relation)
    );

    CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_thread_id);
    CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_thread_id);

    CREATE TABLE IF NOT EXISTS ingestion_cursors (
      source_path     TEXT PRIMARY KEY,
      adapter_id      TEXT NOT NULL,
      file_size       INTEGER NOT NULL DEFAULT 0,
      byte_offset     INTEGER NOT NULL DEFAULT 0,
      mtime_ms        INTEGER NOT NULL DEFAULT 0,
      content_hash    TEXT,
      updated_at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS search_docs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id       TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      doc_kind        TEXT NOT NULL,
      ref_id          TEXT NOT NULL,
      turn_index      INTEGER,
      title           TEXT NOT NULL DEFAULT '',
      content         TEXT NOT NULL,
      tags            TEXT NOT NULL DEFAULT '',
      content_hash    TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_search_docs_thread ON search_docs(thread_id);
    CREATE INDEX IF NOT EXISTS idx_search_docs_ref ON search_docs(doc_kind, ref_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
      title,
      content,
      tags,
      content='search_docs',
      content_rowid='id',
      tokenize='porter unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS search_vec USING vec0(
      embedding float[${EMBEDDING_DIMS}] distance_metric=cosine
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id                  TEXT PRIMARY KEY,
      slug                TEXT NOT NULL UNIQUE,
      title               TEXT NOT NULL,
      topic               TEXT NOT NULL,
      workspace           TEXT NOT NULL DEFAULT 'default',
      status              TEXT NOT NULL DEFAULT 'open',
      participants_json   TEXT NOT NULL DEFAULT '[]',
      consensus_thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms(updated_at DESC);

    CREATE TABLE IF NOT EXISTS room_posts (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id         TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      seq             INTEGER NOT NULL,
      author_harness  TEXT NOT NULL,
      post_kind       TEXT NOT NULL DEFAULT 'post',
      round_number    INTEGER,
      reply_to_seq    INTEGER,
      content         TEXT NOT NULL,
      source_path     TEXT,
      created_at      TEXT NOT NULL,
      UNIQUE(room_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_room_posts_room_seq ON room_posts(room_id, seq ASC);

    CREATE TABLE IF NOT EXISTS projects (
      slug       TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      query_hint TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS relays (
      id                         TEXT PRIMARY KEY,
      slug                       TEXT NOT NULL UNIQUE,
      title                      TEXT NOT NULL,
      objective                  TEXT NOT NULL,
      repo_path                  TEXT NOT NULL,
      verify_command             TEXT NOT NULL DEFAULT '',
      workspace                  TEXT NOT NULL DEFAULT 'default',
      stages_json                TEXT NOT NULL DEFAULT '[]',
      max_cycles                 INTEGER NOT NULL DEFAULT 5,
      current_cycle              INTEGER NOT NULL DEFAULT 1,
      current_stage_index        INTEGER NOT NULL DEFAULT 0,
      status                     TEXT NOT NULL DEFAULT 'idle',
      listen_for_checkpoints     INTEGER NOT NULL DEFAULT 1,
      auto_checkpoint_on_approve INTEGER NOT NULL DEFAULT 1,
      signoff_thread_id          TEXT REFERENCES threads(id) ON DELETE SET NULL,
      created_at                 TEXT NOT NULL,
      updated_at                 TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_relays_updated ON relays(updated_at DESC);

    CREATE TABLE IF NOT EXISTS relay_turns (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      relay_id         TEXT NOT NULL REFERENCES relays(id) ON DELETE CASCADE,
      seq              INTEGER NOT NULL,
      cycle_number     INTEGER NOT NULL DEFAULT 1,
      stage_index      INTEGER,
      stage_name       TEXT NOT NULL DEFAULT '',
      author_harness   TEXT NOT NULL,
      role             TEXT NOT NULL DEFAULT 'user',
      kind             TEXT NOT NULL DEFAULT 'steer',
      verdict          TEXT,
      content          TEXT NOT NULL,
      git_diff_stat    TEXT,
      files_changed_json TEXT NOT NULL DEFAULT '[]',
      verify_exit_code INTEGER,
      verify_output    TEXT,
      duration_ms      INTEGER,
      created_at       TEXT NOT NULL,
      UNIQUE(relay_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_relay_turns_relay_seq ON relay_turns(relay_id, seq ASC);
  `);
}
