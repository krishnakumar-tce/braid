import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronRight,
  Copy,
  Folder,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type { HomeFeedDto, StatsDto } from '../types';
import { formatFullTimestamp, formatRelativeTime, renderInlineMarkdown } from '../utils';
import { BraidedFlow } from './BraidedFlow';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

const AUTO_SYNCED_APPS = [
  { id: 'antigravity', label: 'Antigravity', note: 'Live watcher' },
  { id: 'claude-code', label: 'Claude Code', note: 'Code tab & CLI' },
  { id: 'cursor', label: 'Cursor', note: 'Workspace SQLite' },
  { id: 'codex', label: 'Codex', note: 'CLI & Mac Codex' },
  { id: 'grok-bot', label: 'Grok Bot', note: 'Bot transcripts & routines' },
  { id: 'claude-duet', label: 'Claude Duet', note: 'Bot channels & threads' },
  { id: 'gemini-cli', label: 'Gemini CLI', note: 'Local chats' },
];

const MCP_CHECKPOINT_PROMPT =
  'Save this conversation as a checkpoint to Braid, keeping the exact current thread name verbatim as the title.';
const GEMINI_CHECKPOINT_PROMPT =
  'Write a structured Markdown checkpoint of this conversation (keeping the exact current thread name verbatim as the title, plus goal, decisions, open questions, and next step) to checkpoints/ in my connected Braid bridge folder.';

interface HomeViewProps {
  homeFeed: HomeFeedDto | null;
  stats: StatsDto | null;
  onSearchSubmit: (q: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenRoom: (slug: string) => void;
  onOpenNewRoom: () => void;
  onOpenAllThreads: () => void;
  onOpenProject: (slug: string) => void;
  onFilterHarness: (harnessId: string, preferCheckpoints?: boolean) => void;
  onOpenConnections: () => void;
  onCopyText: (label: string, text: string) => void;
  onContinueThread: (threadId: string) => void;
}

export function HomeView({
  homeFeed,
  stats,
  onSearchSubmit,
  onOpenThread,
  onOpenRoom,
  onOpenNewRoom,
  onOpenAllThreads,
  onOpenProject,
  onFilterHarness,
  onOpenConnections,
  onCopyText,
  onContinueThread,
}: HomeViewProps) {
  const [draftQuery, setDraftQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const totalThreads = stats?.stats.totalThreads ?? 0;
  const appCount = stats?.stats.byHarness.length ?? 7;

  const countsByHarness = useMemo(() => {
    const map = new Map<string, { total: number; conversations: number; checkpoints: number }>();
    for (const row of stats?.stats.byHarness ?? []) {
      map.set(row.harness, {
        total: row.threads,
        conversations: row.conversations ?? row.threads,
        checkpoints: row.checkpoints,
      });
    }
    return map;
  }, [stats]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit(draftQuery);
  };

  const handleQuickCopy = (key: string, label: string, text: string) => {
    onCopyText(label, text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
  };

  const hero = homeFeed?.hero ?? null;
  const activity = homeFeed?.recentActivity ?? [];

  return (
    <div className="page-container">
      {/* Centered Hero Omnibox */}
      <form className="home-omnibox" onSubmit={handleSubmit}>
        <Search size={18} className="home-omnibox-icon" />
        <input
          className="home-omnibox-input"
          placeholder={`Search ${totalThreads.toLocaleString()} threads across ${Math.max(appCount, 1)} apps`}
          value={draftQuery}
          onChange={(e) => setDraftQuery(e.target.value)}
        />
        <span className="kbd-pill">⌘K</span>
        <button
          type="button"
          className="home-omnibox-filter"
          onClick={() => onSearchSubmit(draftQuery)}
          title="Filter threads"
        >
          <SlidersHorizontal size={16} />
        </button>
      </form>

      {/* Pick up where you left off */}
      <div className="section-heading-row">
        <h1 className="page-h1">Pick up where you left off</h1>
        <button type="button" className="btn-outline" onClick={onOpenNewRoom}>
          <Plus size={15} />
          New room
        </button>
      </div>

      {hero ? (
        <section className="hero-card">
          <div className="hero-card-left">
            <div className="hero-meta">
              <Folder size={14} />
              <span>
                {hero.thread.workspace && hero.thread.workspace !== 'default'
                  ? hero.thread.workspace
                  : getHarnessMeta(hero.thread.harness).label}
              </span>
              <span className="dot-sep">·</span>
              <span title={formatFullTimestamp(hero.thread.updatedAt)}>
                {formatRelativeTime(hero.thread.updatedAt)}
              </span>
            </div>

            <h2
              className="hero-title"
              onClick={() => onOpenThread(hero.thread.id)}
              title="Open thread overview"
            >
              {hero.thread.title}
            </h2>

            {hero.snippet && (
              <p className="hero-next">
                {hero.checkpoint?.nextStep ? (
                  <>
                    <strong>Next:</strong> {renderInlineMarkdown(hero.checkpoint.nextStep)}
                  </>
                ) : (
                  renderInlineMarkdown(hero.snippet)
                )}
              </p>
            )}

            <div className="hero-actions">
              <button
                type="button"
                className="btn-violet"
                onClick={() => onContinueThread(hero.thread.id)}
              >
                Continue in…
                <ArrowUpRight size={15} />
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={() =>
                  hero.thread.workspace && hero.thread.workspace !== 'default'
                    ? onOpenProject(hero.thread.workspace)
                    : onOpenThread(hero.thread.id)
                }
              >
                {hero.thread.workspace && hero.thread.workspace !== 'default'
                  ? 'View project'
                  : 'View thread'}
              </button>
            </div>
          </div>

          <div className="hero-card-right">
            <BraidedFlow
              nodes={hero.lineageChain}
              variant="hero"
              onSelectThread={onOpenThread}
              onContinueClick={() => onContinueThread(hero.thread.id)}
            />
          </div>
        </section>
      ) : (
        <section className="hero-card hero-card-empty">
          <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
          <div>
            <h2 className="hero-title">Your local AI hub is ready</h2>
            <p className="hero-next">
              Start a conversation in Claude, ChatGPT, Cursor, Gemini, Antigravity, Grok Bot, or Claude Duet — Braid indexes it locally.
            </p>
          </div>
        </section>
      )}

      {/* Quick Reference: Auto-Synced vs Manual Checkpoint */}
      <div className="section-subhead-row">
        <h2 className="section-h2">App sync quick reference</h2>
        <button type="button" className="link-btn" onClick={onOpenConnections}>
          Manage connections
          <ArrowUpRight size={14} />
        </button>
      </div>

      <section className="sync-guide-grid" aria-label="App sync reference">
        <div className="sync-card sync-card-auto">
          <div className="sync-card-head">
            <span className="sync-badge sync-badge-auto">
              <span className="status-indicator connected" />
              Auto-synced
            </span>
            <span className="sync-card-hint">No action needed</span>
          </div>

          <div className="sync-app-chips">
            {AUTO_SYNCED_APPS.map((app) => {
              const info = countsByHarness.get(app.id);
              const count = info?.conversations ?? info?.total ?? 0;
              return (
                <button
                  key={app.id}
                  type="button"
                  className="sync-app-chip"
                  onClick={() => onFilterHarness(app.id, false)}
                  title={`${app.label} (${app.note}) — ${count.toLocaleString()} conversations indexed`}
                >
                  <HarnessIcon harness={app.id} size={17} />
                  <span>{app.label}</span>
                  {count > 0 && <span className="sync-chip-count">{count}</span>}
                </button>
              );
            })}
          </div>

          <p className="sync-card-foot">
            Indexed automatically in real time from local session &amp; workspace files.
          </p>
        </div>

        <div className="sync-card sync-card-manual">
          <div className="sync-card-head">
            <span className="sync-badge sync-badge-manual">
              <Bookmark size={12} />
              Manual checkpoint
            </span>
            <span className="sync-card-hint">Cloud chat apps</span>
          </div>

          <div className="sync-manual-rows">
            <div className="sync-manual-row">
              <div className="sync-manual-apps">
                <button
                  type="button"
                  className="sync-mini-app"
                  onClick={() =>
                    onFilterHarness('chatgpt', (countsByHarness.get('chatgpt')?.conversations ?? 0) === 0)
                  }
                  title="Filter ChatGPT threads or checkpoints"
                >
                  <HarnessIcon harness="chatgpt" size={16} />
                  <span>ChatGPT</span>
                </button>
                <button
                  type="button"
                  className="sync-mini-app"
                  onClick={() =>
                    onFilterHarness('claude-chat', (countsByHarness.get('claude-chat')?.conversations ?? 0) === 0)
                  }
                  title="Filter Claude Chat threads or checkpoints"
                >
                  <HarnessIcon harness="claude-chat" size={16} />
                  <span>Claude Chat</span>
                </button>
              </div>
              <div className="sync-manual-action">
                <span className="sync-action-text">
                  Say <strong>“Save this to Braid”</strong> or drop export ZIP in{' '}
                  <code className="inline-code-pill">~/braid/imports</code>
                </span>
                <button
                  type="button"
                  className="btn-soft-xs"
                  onClick={() =>
                    handleQuickCopy('mcp-save', 'checkpoint prompt', MCP_CHECKPOINT_PROMPT)
                  }
                  title="Copy prompt for ChatGPT or Claude Chat"
                >
                  {copiedKey === 'mcp-save' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'mcp-save' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <div className="sync-manual-row">
              <div className="sync-manual-apps">
                <button
                  type="button"
                  className="sync-mini-app"
                  onClick={() =>
                    onFilterHarness('gemini-mac', (countsByHarness.get('gemini-mac')?.conversations ?? 0) === 0)
                  }
                  title="Filter Gemini Mac checkpoints"
                >
                  <HarnessIcon harness="gemini-mac" size={16} />
                  <span>Gemini Mac</span>
                </button>
              </div>
              <div className="sync-manual-action">
                <span className="sync-action-text">
                  Save to <code className="inline-code-pill">checkpoints/</code> via Connected Folder
                </span>
                <button
                  type="button"
                  className="btn-soft-xs"
                  onClick={() =>
                    handleQuickCopy('gemini-save', 'Gemini checkpoint prompt', GEMINI_CHECKPOINT_PROMPT)
                  }
                  title="Copy checkpoint prompt for Gemini Mac"
                >
                  {copiedKey === 'gemini-save' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'gemini-save' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Recent activity */}
      <div className="section-subhead-row">
        <h2 className="section-h2">Recent activity</h2>
        <button type="button" className="link-btn" onClick={onOpenAllThreads}>
          View all threads
        </button>
      </div>

      <div className="activity-list">
        {activity.length === 0 ? (
          <div className="empty-card-inline">No recent conversations indexed yet.</div>
        ) : (
          activity.map((item) => {
            const shownHarnesses = item.harnesses.slice(0, 2);
            const appNames = shownHarnesses.map((h) => getHarnessMeta(h).shortLabel).join(' + ');
            const leftLabel =
              item.workspace && item.workspace !== 'default'
                ? `${item.workspace} · ${item.kind === 'room' ? item.subtitle : appNames}`
                : item.kind === 'room'
                  ? `${appNames} · ${item.subtitle}`
                  : `${appNames}${item.hasCheckpoint ? ' · Checkpoint' : ''}`;

            return (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                className="activity-row"
                onClick={() => {
                  if (item.kind === 'room' && item.slug) {
                    onOpenRoom(item.slug);
                  } else {
                    onOpenThread(item.id);
                  }
                }}
              >
                <div className="activity-icons">
                  {shownHarnesses.map((h, i) => (
                    <HarnessIcon key={`${h}-${i}`} harness={h} size={34} framed />
                  ))}
                </div>
                <div className="activity-body">
                  <div className="activity-title">{item.title}</div>
                  <div className="activity-sub">{leftLabel}</div>
                </div>
                <div className="activity-right">
                  <span className="activity-time" title={formatFullTimestamp(item.updatedAt)}>
                    {formatRelativeTime(item.updatedAt)}
                  </span>
                  <ChevronRight size={16} className="activity-chevron" />
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
