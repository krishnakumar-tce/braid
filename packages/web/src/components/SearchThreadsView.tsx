import React, { useMemo } from 'react';
import { ArrowUpRight, BookmarkCheck, SlidersHorizontal } from 'lucide-react';
import type { ProjectDto, SearchHit, ThreadDetailDto } from '../types';
import { formatDateTime, formatFullTimestamp, highlightQueryMatches } from '../utils';
import { BraidedFlow } from './BraidedFlow';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

const APP_OPTIONS = [
  { id: '', label: 'All apps' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'claude-chat', label: 'Claude Chat' },
  { id: 'claude-duet', label: 'Claude Duet' },
  { id: 'grok-bot', label: 'Grok Bot' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'gemini-mac', label: 'Gemini' },
  { id: 'gemini-cli', label: 'Gemini CLI' },
];

const TIME_OPTIONS = [
  { id: '', label: 'Any time' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Past 7 days' },
  { id: '30d', label: 'Past 30 days' },
];

interface SearchThreadsViewProps {
  heading: string;
  viewMode: 'threads' | 'checkpoints' | 'routines' | 'search';
  query: string;
  harness: string;
  projectSlug: string;
  timeRange: string;
  onlyCheckpointed: boolean;
  sortMode: 'relevance' | 'newest';
  projects: ProjectDto[];
  hits: SearchHit[];
  loading: boolean;
  selectedId: string | null;
  previewDetail: ThreadDetailDto | null;
  onChangeHarness: (v: string) => void;
  onChangeProject: (v: string) => void;
  onChangeTimeRange: (v: string) => void;
  onToggleCheckpointed: () => void;
  onChangeSort: (v: 'relevance' | 'newest') => void;
  onSelectHit: (threadId: string) => void;
  onOpenFullThread: (threadId: string, preferredTab?: 'overview' | 'conversation') => void;
  onContinueThread: (threadId: string) => void;
}

export function SearchThreadsView({
  heading,
  viewMode,
  query,
  harness,
  projectSlug,
  timeRange,
  onlyCheckpointed,
  sortMode,
  projects,
  hits,
  loading,
  selectedId,
  previewDetail,
  onChangeHarness,
  onChangeProject,
  onChangeTimeRange,
  onToggleCheckpointed,
  onChangeSort,
  onSelectHit,
  onOpenFullThread,
  onContinueThread,
}: SearchThreadsViewProps) {
  // Pick the most relevant excerpt turns from previewDetail to show clean "You / App" preview
  const previewTurns = useMemo(() => {
    if (!previewDetail) return [];
    const turns = previewDetail.turns;
    if (turns.length === 0) return [];
    const trimmed = query.trim().toLowerCase();
    if (trimmed) {
      const words = trimmed.split(/\s+/).filter((w) => w.length >= 2);
      const matchIdx = turns.findIndex((t) =>
        words.some((w) => t.content.toLowerCase().includes(w)),
      );
      if (matchIdx !== -1) {
        const start = Math.max(0, matchIdx - 1);
        return turns.slice(start, start + 2);
      }
    }
    return turns.slice(0, 2);
  }, [previewDetail, query]);

  const previewChain = useMemo(() => {
    if (!previewDetail) return [];
    if (previewDetail.lineageChain && previewDetail.lineageChain.length > 0) {
      return previewDetail.lineageChain;
    }
    return [
      {
        id: previewDetail.thread.id,
        harness: previewDetail.thread.harness,
        threadKind: previewDetail.thread.threadKind,
        title: previewDetail.thread.title,
        updatedAt: previewDetail.thread.updatedAt,
        hasCheckpoint: previewDetail.thread.hasCheckpoint,
        roleLabel: previewDetail.thread.hasCheckpoint ? 'Checkpoint' : 'Thread',
        isCurrent: true,
      },
    ];
  }, [previewDetail]);

  return (
    <div className="search-view-shell">
      {/* Header + Minimalist Dropdown Filters */}
      <div className="search-view-header">
        <div className="search-title-row">
          <h1 className="page-h1">{heading}</h1>
          <span className="match-count">
            {loading && hits.length === 0
              ? 'Searching…'
              : query.trim()
                ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`
                : `${hits.length} shown`}
          </span>
        </div>

        <div className="filter-controls-row">
          <select
            className="filter-select"
            value={harness}
            onChange={(e) => onChangeHarness(e.target.value)}
            aria-label="Filter by app"
          >
            {APP_OPTIONS.map((opt) => (
              <option key={opt.id || 'all'} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            className="filter-select"
            value={projectSlug}
            onChange={(e) => onChangeProject(e.target.value)}
            aria-label="Filter by project"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            className="filter-select"
            value={timeRange}
            onChange={(e) => onChangeTimeRange(e.target.value)}
            aria-label="Filter by time"
          >
            {TIME_OPTIONS.map((opt) => (
              <option key={opt.id || 'any'} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          {(viewMode === 'threads' || viewMode === 'search') && (
            <button
              type="button"
              className={`filter-pill-btn ${onlyCheckpointed ? 'active' : ''}`}
              onClick={onToggleCheckpointed}
            >
              <SlidersHorizontal size={13} />
              Checkpoints only
            </button>
          )}

          <select
            className="filter-select filter-select-bare"
            style={{ marginLeft: 'auto' }}
            value={query.trim() ? sortMode : 'newest'}
            disabled={!query.trim()}
            onChange={(e) => onChangeSort(e.target.value as 'relevance' | 'newest')}
            aria-label="Sort results"
          >
            <option value="relevance">Best match</option>
            <option value="newest">Newest first</option>
          </select>
        </div>
      </div>

      {/* Split 2-Column Results + Live Preview */}
      <div className="search-split-grid">
        <div className="search-results-col">
          {loading && hits.length === 0 ? (
            <div className="empty-center">
              <img src="/brand/braid-mark.svg" alt="" className="empty-brand-mark spiro-spin-slow" />
              <span>Searching local index…</span>
            </div>
          ) : hits.length === 0 ? (
            <div className="empty-center">
              <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
              <strong>
                {viewMode === 'routines'
                  ? 'No scheduled routines indexed yet'
                  : viewMode === 'checkpoints'
                    ? 'No checkpoints saved yet'
                    : 'No matching conversations'}
              </strong>
              <p>
                {viewMode === 'routines'
                  ? 'Automations from Grok Bot, Claude Code scheduled tasks, and future assistant routines appear here automatically.'
                  : viewMode === 'checkpoints'
                    ? 'Save a checkpoint from ChatGPT, Claude Chat, Gemini Mac, or any MCP-connected app to see it here.'
                    : 'Try widening your filters or searching another keyword.'}
              </p>
            </div>
          ) : (
            hits.map((hit) => {
              const meta = getHarnessMeta(hit.harness);
              const isSelected = selectedId === hit.threadId;
              const kindLabel = hit.hasCheckpoint
                ? 'Checkpoint'
                : hit.threadKind === 'task'
                  ? hit.harness === 'grok-bot'
                    ? 'Routine'
                    : 'Task'
                  : hit.threadKind === 'brief'
                    ? 'Brief'
                    : hit.harness === 'cursor' || hit.harness === 'claude-code' || hit.harness === 'codex'
                      ? 'Code'
                      : 'Thread';

              return (
                <button
                  key={hit.threadId}
                  type="button"
                  className={`search-hit-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => onSelectHit(hit.threadId)}
                  onDoubleClick={() =>
                    onOpenFullThread(
                      hit.threadId,
                      hit.turnCount === 0 && hit.hasCheckpoint ? 'overview' : viewMode === 'checkpoints' ? 'overview' : 'conversation',
                    )
                  }
                >
                  <HarnessIcon harness={hit.harness} size={38} framed />
                  <div className="search-hit-body">
                    <div className="search-hit-meta">
                      <span className="search-hit-app">{meta.shortLabel}</span>
                      <span className="dot-sep">·</span>
                      <span className="search-hit-kind">{kindLabel}</span>
                      <span className="search-hit-time" title={formatFullTimestamp(hit.updatedAt)}>
                        {formatDateTime(hit.updatedAt)}
                      </span>
                    </div>
                    <div className="search-hit-title">
                      {highlightQueryMatches(hit.title, query)}
                    </div>
                    <div className="search-hit-snippet">
                      {highlightQueryMatches(hit.snippet, query)}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <aside className="search-preview-col">
          {!previewDetail ? (
            <div className="empty-center">
              <img src="/brand/braid-mark-badge.svg" alt="Braid" className="empty-brand-badge" />
              <strong>Select a thread to preview</strong>
              <p>Inspect highlights, see related cross-app threads, or jump straight in.</p>
            </div>
          ) : (
            <div className="search-preview-inner">
              <div className="preview-breadcrumb">
                {previewDetail.thread.workspace && previewDetail.thread.workspace !== 'default'
                  ? `${previewDetail.thread.workspace} / `
                  : ''}
                {getHarnessMeta(previewDetail.thread.harness).label}
              </div>

              <h2 className="preview-title">{previewDetail.thread.title}</h2>

              <div className="preview-author-bar">
                <HarnessIcon harness={previewDetail.thread.harness} size={18} />
                <strong>{getHarnessMeta(previewDetail.thread.harness).shortLabel}</strong>
                <span className="dot-sep">·</span>
                <span title={formatFullTimestamp(previewDetail.thread.updatedAt)}>
                  {formatDateTime(previewDetail.thread.updatedAt)}
                </span>
              </div>

              {/* Checkpoint excerpt OR matched turn excerpt */}
              {previewDetail.checkpoints[0] ? (
                <div className="preview-checkpoint-snippet">
                  <div className="preview-cp-pill">
                    <BookmarkCheck size={13} />
                    Explicit checkpoint
                  </div>
                  <p>{highlightQueryMatches(previewDetail.checkpoints[0].goal, query)}</p>
                  {previewDetail.checkpoints[0].decisions.slice(0, 2).map((d, i) => (
                    <div key={i} className="preview-decision-line">
                      ✓ {highlightQueryMatches(d, query)}
                    </div>
                  ))}
                </div>
              ) : null}

              {previewTurns.length > 0 && (
                <div className="preview-turns">
                  {previewTurns.map((t) => {
                    const snippet =
                      t.content.length > 260 ? `${t.content.slice(0, 260).trim()}…` : t.content;
                    return (
                      <div key={t.id} className="preview-turn">
                        <div className="preview-turn-speaker">
                          {t.role === 'user'
                            ? 'You'
                            : getHarnessMeta(previewDetail.thread.harness).shortLabel}
                        </div>
                        <div className="preview-turn-text">
                          {highlightQueryMatches(snippet, query)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                className="link-btn preview-open-link"
                onClick={() =>
                  onOpenFullThread(
                    previewDetail.thread.id,
                    previewDetail.turns.length === 0 && previewDetail.checkpoints.length > 0
                      ? 'overview'
                      : viewMode === 'checkpoints'
                        ? 'overview'
                        : 'conversation',
                  )
                }
              >
                {previewDetail.thread.threadKind === 'task'
                  ? 'Open routine details'
                  : previewDetail.turns.length === 0 && previewDetail.checkpoints.length > 0
                    ? 'Open checkpoint brief'
                    : 'Open full conversation'}
                <ArrowUpRight size={15} />
              </button>

              <div className="preview-divider" />

              <div className="preview-related">
                <div className="preview-related-label">Related threads</div>
                <BraidedFlow
                  nodes={previewChain}
                  variant="compact"
                  onSelectThread={(tid) => onOpenFullThread(tid)}
                  onContinueClick={() => onContinueThread(previewDetail.thread.id)}
                />
              </div>

              <div className="preview-cta-row">
                <button
                  type="button"
                  className="btn-violet"
                  onClick={() => onContinueThread(previewDetail.thread.id)}
                >
                  Continue in…
                  <ArrowUpRight size={15} />
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
