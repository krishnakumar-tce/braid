import React, { useState } from 'react';
import { ArrowUpRight, ChevronRight, Folder, Plus, Search, SlidersHorizontal } from 'lucide-react';
import type { HomeFeedDto, StatsDto } from '../types';
import { formatFullTimestamp, formatRelativeTime, renderInlineMarkdown } from '../utils';
import { BraidedFlow } from './BraidedFlow';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

interface HomeViewProps {
  homeFeed: HomeFeedDto | null;
  stats: StatsDto | null;
  onSearchSubmit: (q: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenRoom: (slug: string) => void;
  onOpenNewRoom: () => void;
  onOpenAllThreads: () => void;
  onOpenProject: (slug: string) => void;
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
  onContinueThread,
}: HomeViewProps) {
  const [draftQuery, setDraftQuery] = useState('');

  const totalThreads = stats?.stats.totalThreads ?? 0;
  const appCount = stats?.stats.byHarness.length ?? 7;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit(draftQuery);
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
              Start a conversation in Claude, ChatGPT, Cursor, Gemini, or Antigravity — Braid indexes it locally.
            </p>
          </div>
        </section>
      )}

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
