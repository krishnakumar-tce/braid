import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  MoreHorizontal,
} from 'lucide-react';
import type { ProjectDto, ThreadDetailDto } from '../types';
import {
  extractThreadArtifacts,
  formatDateTime,
  formatFullTimestamp,
  formatRelativeTime,
  renderInlineMarkdown,
} from '../utils';
import { BraidedFlow } from './BraidedFlow';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

interface ThreadDetailViewProps {
  detail: ThreadDetailDto;
  projects: ProjectDto[];
  onBackToList: () => void;
  onSelectThread: (threadId: string) => void;
  onContinueIn: () => void;
  onOpenNative: (threadId: string) => void;
  onAssignProject: (threadId: string, workspace: string) => void;
  onCopyText: (label: string, text: string) => void;
}

export function ThreadDetailView({
  detail,
  projects,
  onBackToList,
  onSelectThread,
  onContinueIn,
  onOpenNative,
  onAssignProject,
  onCopyText,
}: ThreadDetailViewProps) {
  const latestCp = detail.checkpoints[0] ?? null;
  const artifacts = useMemo(() => extractThreadArtifacts(detail), [detail]);
  const [activeTab, setActiveTab] = useState<'overview' | 'conversation' | 'files'>(
    latestCp ? 'overview' : 'conversation',
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [expandedDecision, setExpandedDecision] = useState<number | null>(null);
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const convEndRef = useRef<HTMLDivElement>(null);
  const convTopRef = useRef<HTMLDivElement>(null);

  // Reset tab sensibly when switching threads
  useEffect(() => {
    setActiveTab(detail.checkpoints.length > 0 ? 'overview' : 'conversation');
    setMenuOpen(false);
    setExpandedDecision(null);
    try {
      const saved = localStorage.getItem(`braid-upnext-${detail.thread.id}`);
      setCheckedItems(saved ? (JSON.parse(saved) as Record<string, boolean>) : {});
    } catch {
      setCheckedItems({});
    }
  }, [detail.thread.id, detail.checkpoints.length]);

  const toggleUpNext = (key: string) => {
    setCheckedItems((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(`braid-upnext-${detail.thread.id}`, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const harnessMeta = getHarnessMeta(detail.thread.harness);
  const chainNodes = useMemo(() => {
    if (detail.lineageChain && detail.lineageChain.length > 0) return detail.lineageChain;
    return [
      {
        id: detail.thread.id,
        harness: detail.thread.harness,
        threadKind: detail.thread.threadKind,
        title: detail.thread.title,
        updatedAt: detail.thread.updatedAt,
        hasCheckpoint: detail.thread.hasCheckpoint,
        roleLabel: detail.thread.hasCheckpoint ? 'Checkpoint' : 'Thread',
        isCurrent: true,
      },
    ];
  }, [detail]);

  const upNextItems = useMemo(() => {
    const items: Array<{ key: string; text: string }> = [];
    if (latestCp?.nextStep?.trim()) {
      items.push({ key: 'next-step', text: latestCp.nextStep.trim() });
    }
    if (latestCp?.openQuestions) {
      latestCp.openQuestions.forEach((q, idx) => {
        if (q.trim()) items.push({ key: `q-${idx}`, text: q.trim() });
      });
    }
    return items;
  }, [latestCp]);

  const breadcrumbParent =
    detail.thread.workspace && detail.thread.workspace !== 'default'
      ? `Projects / ${detail.thread.workspace}`
      : `Threads / ${harnessMeta.label}`;

  return (
    <div className="page-container detail-page">
      {/* Breadcrumb */}
      <div className="breadcrumb-row">
        <button type="button" className="breadcrumb-link" onClick={onBackToList}>
          {breadcrumbParent}
        </button>
      </div>

      {/* Title & Primary Action Row */}
      <div className="detail-top-row">
        <div className="detail-top-left">
          <h1 className="page-h1">{detail.thread.title}</h1>
          <div className="detail-submeta">
            <span>{harnessMeta.label}</span>
            {detail.thread.turnCount > 0 && (
              <>
                <span className="dot-sep">·</span>
                <span>{detail.thread.turnCount} turns</span>
              </>
            )}
            <span className="dot-sep">·</span>
            <span title={formatFullTimestamp(detail.thread.updatedAt)}>
              Updated {formatRelativeTime(detail.thread.updatedAt)}
            </span>
          </div>
        </div>

        <div className="detail-top-actions">
          <button type="button" className="btn-violet" onClick={onContinueIn}>
            Continue in…
            <ArrowUpRight size={15} />
          </button>

          <div className="popover-anchor">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="More actions"
            >
              <MoreHorizontal size={18} />
            </button>

            {menuOpen && (
              <div className="popover-menu" onMouseLeave={() => setMenuOpen(false)}>
                {detail.openAction && (
                  <button
                    type="button"
                    className="popover-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenNative(detail.thread.id);
                    }}
                  >
                    <ExternalLink size={14} />
                    <span>{detail.openAction.label}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="popover-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onCopyText('Braid URI', detail.braidUri);
                  }}
                >
                  <Copy size={14} />
                  <span>Copy URI ({detail.braidUri.slice(0, 18)}…)</span>
                </button>
                <button
                  type="button"
                  className="popover-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onCopyText(
                      'MCP pull prompt',
                      `Pull handoff ${detail.braidUri} from Braid MCP and continue from where we left off.`,
                    );
                  }}
                >
                  <Copy size={14} />
                  <span>Copy quick MCP prompt</span>
                </button>
                {projects.length > 0 && (
                  <>
                    <div className="popover-divider" />
                    <div className="popover-section-label">Assign to project</div>
                    {projects.map((p) => (
                      <button
                        key={p.slug}
                        type="button"
                        className="popover-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onAssignProject(detail.thread.id, p.slug);
                        }}
                      >
                        <Folder size={13} />
                        <span>{p.name}</span>
                        {detail.thread.workspace.toLowerCase() === p.slug.toLowerCase() && (
                          <Check size={13} style={{ marginLeft: 'auto', color: 'var(--violet)' }} />
                        )}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Braided Thread History Card */}
      <section className="lineage-banner-card">
        <div className="lineage-banner-head">
          <span className="lineage-banner-title">Thread history</span>
          {detail.openAction && (
            <button
              type="button"
              className="icon-btn-subtle"
              onClick={() => onOpenNative(detail.thread.id)}
              title={detail.openAction.label}
            >
              <ArrowUpRight size={16} />
            </button>
          )}
        </div>
        <BraidedFlow
          nodes={chainNodes}
          variant="full"
          onSelectThread={onSelectThread}
          onContinueClick={onContinueIn}
        />
      </section>

      {/* Underlined 3-Tab Sub-Navigation */}
      <div className="underline-tabs">
        <button
          type="button"
          className={`underline-tab ${activeTab === 'overview' ? 'active' : ''}`}
          onClick={() => setActiveTab('overview')}
        >
          Overview
        </button>
        <button
          type="button"
          className={`underline-tab ${activeTab === 'conversation' ? 'active' : ''}`}
          onClick={() => setActiveTab('conversation')}
        >
          Conversation
          {detail.turns.length > 0 && <span className="tab-count">{detail.turns.length}</span>}
        </button>
        <button
          type="button"
          className={`underline-tab ${activeTab === 'files' ? 'active' : ''}`}
          onClick={() => setActiveTab('files')}
        >
          Files
          {artifacts.length > 0 && <span className="tab-count">{artifacts.length}</span>}
        </button>
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="overview-grid">
          <div className="overview-main">
            {latestCp ? (
              <>
                <div className="eyebrow-row">
                  <Bookmark size={14} className="eyebrow-icon" />
                  <strong>Latest checkpoint</strong>
                  <span className="eyebrow-time">{formatRelativeTime(latestCp.updatedAt)}</span>
                </div>

                <h2 className="overview-headline">{latestCp.title || detail.thread.title}</h2>
                <p className="overview-goal">{renderInlineMarkdown(latestCp.goal)}</p>

                {latestCp.decisions.length > 0 && (
                  <div className="decisions-block">
                    <h3 className="block-label">Decisions</h3>
                    <div className="decision-rows">
                      {latestCp.decisions.map((decision, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="decision-row"
                          onClick={() =>
                            setExpandedDecision((prev) => (prev === idx ? null : idx))
                          }
                        >
                          <CheckCircle2 size={18} className="decision-check" />
                          <span className="decision-text">{renderInlineMarkdown(decision)}</span>
                          <ChevronRight size={15} className="decision-chevron" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {latestCp.rejectedOptions.length > 0 && (
                  <div className="decisions-block">
                    <h3 className="block-label">Rejected options</h3>
                    <ul className="clean-bullet-list">
                      {latestCp.rejectedOptions.map((opt, idx) => (
                        <li key={idx}>{opt}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {latestCp.bodyMarkdown && (
                  <div className="decisions-block">
                    <h3 className="block-label">Checkpoint notes</h3>
                    <div className="prose-body">
                      <ReactMarkdown>{latestCp.bodyMarkdown}</ReactMarkdown>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="eyebrow-row">
                  <HarnessIcon harness={detail.thread.harness} size={16} />
                  <strong>Thread summary</strong>
                  <span className="eyebrow-time">{detail.turns.length} turns indexed</span>
                </div>
                <h2 className="overview-headline">{detail.thread.title}</h2>
                <p className="overview-goal">
                  No explicit checkpoint saved on this thread yet. Say{' '}
                  <strong>"Save this to Braid"</strong> in any MCP-connected harness to capture
                  decisions and next steps, or inspect the full transcript below.
                </p>

                {detail.turns.length > 0 && (
                  <div className="overview-preview-turns">
                    {detail.turns.slice(-2).map((t) => (
                      <div key={t.id} className="preview-turn-block">
                        <div className="preview-turn-author">
                          {t.role === 'user' ? 'You' : harnessMeta.shortLabel}
                        </div>
                        <div className="prose-body prose-compact">
                          <ReactMarkdown>
                            {t.content.length > 420 ? `${t.content.slice(0, 420)}…` : t.content}
                          </ReactMarkdown>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          <aside className="overview-side">
            <div className="upnext-header">
              <ArrowRight size={16} />
              <strong>Up next</strong>
            </div>

            {upNextItems.length > 0 ? (
              <div className="upnext-list">
                {upNextItems.map((item) => {
                  const done = Boolean(checkedItems[item.key]);
                  return (
                    <label
                      key={item.key}
                      className={`upnext-item ${done ? 'is-done' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={done}
                        onChange={() => toggleUpNext(item.key)}
                      />
                      <span>{renderInlineMarkdown(item.text)}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="upnext-empty">
                Use <strong>Continue in…</strong> to hand off this thread with a custom next task to
                another AI app.
              </p>
            )}

            <div className="overview-side-links">
              {detail.turns.length > 0 && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setActiveTab('conversation')}
                >
                  <GitBranch size={14} />
                  View full conversation ({detail.turns.length} turns)
                  <ArrowUpRight size={14} />
                </button>
              )}
              {detail.openAction && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onOpenNative(detail.thread.id)}
                >
                  <ExternalLink size={14} />
                  {detail.openAction.label}
                  <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* TAB 2: CONVERSATION */}
      {activeTab === 'conversation' && (
        <div className="conversation-tab">
          <div ref={convTopRef} />
          {detail.turns.length === 0 ? (
            <div className="empty-card-inline">
              This is a checkpoint-only thread (no raw local turns stored). Check the{' '}
              <strong>Overview</strong> tab for the full checkpoint brief.
            </div>
          ) : (
            <>
              <div className="conv-toolbar">
                <span className="conv-count">{detail.turns.length} messages</span>
                <button
                  type="button"
                  className="btn-soft-sm"
                  onClick={() => convEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
                >
                  <ArrowDown size={13} />
                  Jump to latest
                </button>
              </div>
              <div className="conv-stream">
                {detail.turns.map((turn) => (
                  <article key={turn.id} className={`conv-turn role-${turn.role}`}>
                    <div className="conv-turn-head">
                      {turn.role === 'user' ? (
                        <span className="conv-author-you">You</span>
                      ) : (
                        <span className="conv-author-ai">
                          <HarnessIcon harness={detail.thread.harness} size={16} />
                          {harnessMeta.shortLabel}
                        </span>
                      )}
                      {turn.model && <span className="conv-model">{turn.model}</span>}
                      {turn.timestamp && (
                        <span className="conv-time" title={formatFullTimestamp(turn.timestamp)}>
                          {formatDateTime(turn.timestamp)}
                        </span>
                      )}
                    </div>
                    <div className="prose-body">
                      <ReactMarkdown>{turn.content}</ReactMarkdown>
                    </div>
                  </article>
                ))}
              </div>
              <div ref={convEndRef} className="conv-bottom-bar">
                <button
                  type="button"
                  className="btn-soft-sm"
                  onClick={() => convTopRef.current?.scrollIntoView({ behavior: 'smooth' })}
                >
                  <ArrowUp size={13} />
                  Back to top
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: FILES */}
      {activeTab === 'files' && (
        <div className="files-tab">
          {artifacts.length === 0 ? (
            <div className="empty-card-inline">
              No file paths or external artifacts detected in this thread yet.
            </div>
          ) : (
            <div className="files-list">
              {artifacts.map((item, idx) => (
                <div key={idx} className="file-row">
                  <FileText size={16} className="file-row-icon" />
                  <div className="file-row-body">
                    <div className="file-row-name">{item.label}</div>
                    <div className="file-row-path">{item.pathOrUrl}</div>
                  </div>
                  <span className="soft-tag">{item.kind}</span>
                  <button
                    type="button"
                    className="btn-soft-sm"
                    onClick={() => onCopyText('path', item.pathOrUrl)}
                  >
                    <Copy size={13} />
                    Copy
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
