import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  GitBranch,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { ConvergingBraid } from './components/BraidedFlow';
import { getHarnessMeta, HarnessIcon } from './components/HarnessIcon';
import type { CliRunnerDto, ProjectDto, RoomDetailDto, RoomDto } from './types';
import {
  extractBulletsFromMarkdown,
  extractFirstQuestion,
  extractHeadlineAndSummary,
  formatDateTime,
  formatFullTimestamp,
  formatRelativeTime,
} from './utils';

interface RoomsViewProps {
  theme: 'light' | 'dark';
  initialSlug: string | null;
  autoOpenNewForm?: boolean;
  projects: ProjectDto[];
  showToast: (msg: string) => void;
  onOpenConsensusThread: (threadId: string) => void;
  onContinueConsensus: (threadId: string) => void;
  onRoomsChanged?: () => void;
}

export function RoomsView({
  theme,
  initialSlug,
  autoOpenNewForm = false,
  projects,
  showToast,
  onOpenConsensusThread,
  onContinueConsensus,
  onRoomsChanged,
}: RoomsViewProps) {
  const [rooms, setRooms] = useState<RoomDto[]>([]);
  const [runners, setRunners] = useState<CliRunnerDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialSlug);
  const [detail, setDetail] = useState<RoomDetailDto | null>(null);
  const [showNewForm, setShowNewForm] = useState(autoOpenNewForm);
  const [newTitle, setNewTitle] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [newWorkspace, setNewWorkspace] = useState('');
  const [selectedParticipants, setSelectedParticipants] = useState<string[]>([]);
  const [rounds, setRounds] = useState(2);
  const [synthesize, setSynthesize] = useState(true);
  const [userMessage, setUserMessage] = useState('');
  const [posting, setPosting] = useState(false);
  const [viewMode, setViewMode] = useState<'summary' | 'posts'>('summary');
  const [menuOpen, setMenuOpen] = useState(false);
  const [topicExpanded, setTopicExpanded] = useState(false);
  const [expandedAgreed, setExpandedAgreed] = useState<number | null>(null);
  const [showDebateControls, setShowDebateControls] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevPostCountRef = useRef<number>(0);

  useEffect(() => {
    if (initialSlug) setSelectedSlug(initialSlug);
  }, [initialSlug]);

  useEffect(() => {
    if (autoOpenNewForm) setShowNewForm(true);
  }, [autoOpenNewForm]);

  const fetchRunners = useCallback(async () => {
    const res = await fetch('/api/runners');
    if (res.ok) {
      const data = (await res.json()) as { runners: CliRunnerDto[] };
      setRunners(data.runners);
      setSelectedParticipants((prev) => {
        if (prev.length > 0) return prev;
        const available = data.runners.filter((r) => r.available);
        const hasAntigravity = available.some((r) => r.id === 'antigravity');
        return available
          .filter((r) => !(hasAntigravity && r.id === 'gemini-cli'))
          .map((r) => r.id);
      });
    }
  }, []);

  const fetchRooms = useCallback(async () => {
    const res = await fetch('/api/rooms');
    if (res.ok) {
      const data = (await res.json()) as { rooms: RoomDto[] };
      setRooms(data.rooms);
      if (data.rooms.length > 0 && !selectedSlug) {
        setSelectedSlug(data.rooms[0].slug);
      }
    }
  }, [selectedSlug]);

  const fetchRoomDetail = useCallback(async (slug: string) => {
    const res = await fetch(`/api/rooms/${encodeURIComponent(slug)}`);
    if (res.ok) {
      setDetail((await res.json()) as RoomDetailDto);
    }
  }, []);

  useEffect(() => {
    void fetchRunners();
    void fetchRooms();
  }, [fetchRunners, fetchRooms]);

  useEffect(() => {
    if (selectedSlug) {
      prevPostCountRef.current = 0;
      setViewMode('summary');
      setMenuOpen(false);
      setTopicExpanded(false);
      setShowDebateControls(false);
      void fetchRoomDetail(selectedSlug);
    }
  }, [selectedSlug, fetchRoomDetail]);

  const isDebating = Boolean(detail?.debate?.running || detail?.room.status === 'debating');
  useEffect(() => {
    if (!selectedSlug) return;
    const intervalMs = isDebating ? 1500 : 6000;
    const timer = setInterval(() => {
      void fetchRoomDetail(selectedSlug);
      void fetchRooms();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [selectedSlug, isDebating, fetchRoomDetail, fetchRooms]);

  useEffect(() => {
    const count = detail?.posts.length ?? 0;
    if (viewMode === 'posts' && count > prevPostCountRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    prevPostCountRef.current = count;
  }, [detail?.posts.length, detail?.room.id, viewMode]);

  const copyPrompt = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${label}`);
    } catch {
      showToast('Clipboard permission denied');
    }
  };

  const handleCreateRoom = async (e: React.FormEvent, autoStart = false) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle.trim(),
        topic: newTopic.trim() || newTitle.trim(),
        workspace: newWorkspace || 'default',
        participants: selectedParticipants,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { room: RoomDto };
      setNewTitle('');
      setNewTopic('');
      setNewWorkspace('');
      setShowNewForm(false);
      setSelectedSlug(data.room.slug);

      if (autoStart && selectedParticipants.length > 0) {
        const debateRes = await fetch(
          `/api/rooms/${encodeURIComponent(data.room.slug)}/debate`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              participants: selectedParticipants,
              rounds,
              synthesize,
            }),
          },
        );
        if (debateRes.ok) {
          showToast(
            `Created room & started ${rounds}-round debate (${selectedParticipants.join(' vs ')})`,
          );
        } else {
          showToast(`Created room://${data.room.slug} (debate failed to start)`);
        }
      } else {
        showToast(`Created room://${data.room.slug}`);
      }

      await Promise.all([fetchRooms(), fetchRoomDetail(data.room.slug)]);
      onRoomsChanged?.();
    }
  };

  const toggleParticipant = (id: string) => {
    setSelectedParticipants((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id],
    );
  };

  const handleStartDebate = async () => {
    if (!detail) return;
    if (selectedParticipants.length === 0) {
      showToast('Select at least one available CLI runner');
      return;
    }
    const res = await fetch(`/api/rooms/${encodeURIComponent(detail.room.slug)}/debate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participants: selectedParticipants,
        rounds,
        synthesize,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (res.ok) {
      showToast(`Auto-debate started (${selectedParticipants.join(' vs ')})`);
      await Promise.all([fetchRoomDetail(detail.room.slug), fetchRooms()]);
    } else {
      showToast(data.error ?? 'Failed to start debate');
    }
  };

  const handleStopDebate = async () => {
    if (!detail) return;
    await fetch(`/api/rooms/${encodeURIComponent(detail.room.slug)}/stop`, { method: 'POST' });
    showToast('Debate paused');
    await Promise.all([fetchRoomDetail(detail.room.slug), fetchRooms()]);
  };

  const handlePostAsUser = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!detail || !userMessage.trim() || posting) return;
    setPosting(true);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(detail.room.slug)}/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorHarness: 'user',
          postKind: 'user',
          content: userMessage.trim(),
        }),
      });
      if (res.ok) {
        setUserMessage('');
        await Promise.all([fetchRoomDetail(detail.room.slug), fetchRooms()]);
      }
    } finally {
      setPosting(false);
    }
  };

  const handlePromoteCheckpoint = async () => {
    if (!detail) return;
    const res = await fetch(`/api/rooms/${encodeURIComponent(detail.room.slug)}/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { braidUri?: string; threadId?: string; error?: string };
    if (res.ok && data.threadId) {
      showToast(`Saved consensus checkpoint (${data.braidUri})`);
      await Promise.all([fetchRoomDetail(detail.room.slug), fetchRooms()]);
      onRoomsChanged?.();
    } else {
      showToast(data.error ?? 'Failed to save consensus checkpoint');
    }
  };

  const handleDeleteRoom = async () => {
    if (!detail) return;
    const confirmed = window.confirm(
      `Delete room "${detail.room.title}" (${detail.room.roomUri}) and all ${detail.posts.length} posts?`,
    );
    if (!confirmed) return;

    const slugToDelete = detail.room.slug;
    const res = await fetch(`/api/rooms/${encodeURIComponent(slugToDelete)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      showToast(`Deleted room://${slugToDelete}`);
      setDetail(null);
      const remaining = rooms.filter((r) => r.slug !== slugToDelete);
      setRooms(remaining);
      setSelectedSlug(remaining.length > 0 ? remaining[0].slug : null);
      onRoomsChanged?.();
    } else {
      showToast('Failed to delete room');
    }
  };

  // Derive 3-step stepper state & side-by-side / consensus summaries from real room posts
  const debateAnalysis = useMemo(() => {
    const posts = detail?.posts ?? [];
    const nonUserPosts = posts.filter((p) => p.authorHarness !== 'user');
    const proposals = nonUserPosts.filter((p) => p.postKind === 'proposal' || p.roundNumber === 1);
    const critiques = nonUserPosts.filter(
      (p) => p.postKind === 'critique' || p.postKind === 'counter' || (p.roundNumber ?? 0) >= 2,
    );
    const synthesis = [...posts].reverse().find((p) => p.postKind === 'synthesis') ?? null;

    const isConverged =
      detail?.room.status === 'converged' || Boolean(detail?.room.consensusThreadId) || Boolean(synthesis);
    const phase = detail?.debate?.phase ?? 'idle';

    // Step states: 'done' | 'active' | 'pending'
    const step1 =
      proposals.length > 0 || isConverged || phase === 'critiquing' || phase === 'synthesizing'
        ? 'done'
        : isDebating
          ? 'active'
          : 'pending';
    const step2 =
      isConverged || phase === 'synthesizing'
        ? 'done'
        : critiques.length > 0 || phase === 'critiquing'
          ? 'active'
          : 'pending';
    const step3 = isConverged ? 'active' : phase === 'synthesizing' ? 'active' : 'pending';

    // Side-by-side comparison columns (up to 4 AI participants)
    const aiParticipants = Array.from(
      new Set(
        (detail?.room.participants ?? [])
          .concat(nonUserPosts.map((p) => p.authorHarness))
          .filter((h) => h && h !== 'user'),
      ),
    ).slice(0, 4);

    const columns = aiParticipants.map((harness) => {
      const ownProposal =
        proposals.find((p) => p.authorHarness === harness) ??
        nonUserPosts.find((p) => p.authorHarness === harness) ??
        null;
      const otherCritique =
        [...critiques].reverse().find((p) => p.authorHarness !== harness) ?? null;
      const parsed = ownProposal
        ? extractHeadlineAndSummary(ownProposal.content)
        : { headline: 'Waiting for proposal…', summary: '' };
      const challengeQuote = otherCritique
        ? extractFirstQuestion([otherCritique]) ?? extractHeadlineAndSummary(otherCritique.content).summary
        : null;

      return {
        harness,
        post: ownProposal,
        headline: parsed.headline,
        summary: parsed.summary,
        challengerHarness: otherCritique?.authorHarness ?? null,
        challengeQuote,
      };
    });

    const openQuestion = extractFirstQuestion(posts);
    const synthesisParsed = synthesis
      ? extractHeadlineAndSummary(synthesis.content)
      : {
          headline: detail?.room.title ?? 'Consensus brief',
          summary: detail?.room.topic ?? '',
        };
    const agreedBullets = synthesis
      ? extractBulletsFromMarkdown(synthesis.content)
      : extractBulletsFromMarkdown(nonUserPosts.map((p) => p.content).join('\n')).slice(0, 4);

    return {
      step1,
      step2,
      step3,
      isConverged,
      columns,
      openQuestion,
      synthesis,
      synthesisParsed,
      agreedBullets,
      aiParticipants,
    };
  }, [detail, isDebating]);

  return (
    <div className="rooms-shell">
      {/* Header matching Threads / Checkpoints */}
      <div className="rooms-view-header">
        <div className="search-title-row">
          <h1 className="page-h1">Shared rooms</h1>
          <span className="match-count">
            {rooms.length} {rooms.length === 1 ? 'room' : 'rooms'}
          </span>
        </div>
        <button type="button" className="btn-violet btn-sm" onClick={() => setShowNewForm((v) => !v)}>
          <Plus size={14} />
          New room
        </button>
      </div>

      {/* Inline New Room Creator */}
      {showNewForm && (
        <form className="new-room-banner" onSubmit={(e) => void handleCreateRoom(e, false)}>
          <div className="new-room-fields">
            <input
              className="modal-input"
              placeholder="Room title (e.g. HS code classification)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
            <textarea
              className="modal-textarea"
              rows={2}
              placeholder="Question or design decision for the AI apps to debate…"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
            />
          </div>

          <div className="new-room-debate-config">
            <span className="auto-debate-label">HARNESSES</span>
            <div className="auto-debate-runners">
              {runners.map((runner) => {
                const active = selectedParticipants.includes(runner.id);
                return (
                  <button
                    key={runner.id}
                    type="button"
                    className={`runner-chip ${active ? 'active' : ''}`}
                    disabled={!runner.available}
                    title={
                      runner.available
                        ? `Using ${runner.binaryPath}`
                        : `Not installed — ${runner.installHint}`
                    }
                    onClick={() => toggleParticipant(runner.id)}
                  >
                    <HarnessIcon harness={runner.id} size={15} />
                    <span>{runner.label}</span>
                  </button>
                );
              })}
            </div>

            <select
              className="filter-select"
              value={rounds}
              onChange={(e) => setRounds(Number(e.target.value))}
              aria-label="Number of debate rounds"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'round' : 'rounds'}
                </option>
              ))}
            </select>

            <label className="auto-synth-check">
              <input
                type="checkbox"
                checked={synthesize}
                onChange={(e) => setSynthesize(e.target.checked)}
              />
              <span>Auto-checkpoint</span>
            </label>
          </div>

          <div className="new-room-footer">
            <select
              className="filter-select"
              value={newWorkspace}
              onChange={(e) => setNewWorkspace(e.target.value)}
            >
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <button type="button" className="btn-soft" onClick={() => setShowNewForm(false)}>
                Cancel
              </button>
              <button type="submit" className="btn-outline" disabled={!newTitle.trim()}>
                Create room
              </button>
              <button
                type="button"
                className="btn-violet"
                disabled={!newTitle.trim() || selectedParticipants.length === 0}
                onClick={(e) => void handleCreateRoom(e, true)}
              >
                <Play size={13} />
                Create &amp; start debate
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Left-Right Split: Rooms List (Left) + Room Detail Workspace (Right) */}
      <div className="rooms-split-grid">
        <aside className="rooms-list-col" aria-label="Shared rooms list">
          {rooms.length === 0 ? (
            <div className="empty-center" style={{ padding: '44px 16px' }}>
              <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
              <strong>No rooms yet</strong>
              <p>Create a room to have multiple AI apps propose and challenge ideas together.</p>
            </div>
          ) : (
            rooms.map((r) => {
              const isSelected = selectedSlug === r.slug;
              const isRoomLive = Boolean(r.debate?.running || r.status === 'debating');
              const isRoomDone = r.status === 'converged' || Boolean(r.consensusThreadId);
              const statusLabel = isRoomLive ? 'Live' : isRoomDone ? 'Completed' : 'Open';
              const shownParticipants = r.participants.filter((p) => p && p !== 'user').slice(0, 3);

              return (
                <button
                  key={r.id}
                  type="button"
                  className={`room-list-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedSlug(r.slug)}
                >
                  <div className="room-list-meta">
                    <span
                      className={`room-list-status ${
                        isRoomLive ? 'is-live' : isRoomDone ? 'is-done' : 'is-open'
                      }`}
                    >
                      {isRoomLive ? (
                        <span className="live-dot-sm" />
                      ) : isRoomDone ? (
                        <CheckCircle2 size={12} />
                      ) : (
                        <span className="open-dot-sm" />
                      )}
                      {statusLabel}
                    </span>
                    <span className="dot-sep">·</span>
                    <span>
                      {r.postCount} {r.postCount === 1 ? 'post' : 'posts'}
                    </span>
                    <span className="room-list-time" title={formatFullTimestamp(r.updatedAt)}>
                      {formatDateTime(r.updatedAt)}
                    </span>
                  </div>

                  <div className="room-list-title">{r.title}</div>

                  {r.topic && r.topic !== r.title && (
                    <div className="room-list-topic">{r.topic}</div>
                  )}

                  {shownParticipants.length > 0 && (
                    <div className="room-list-participants">
                      {shownParticipants.map((p) => (
                        <span key={p} className="room-list-participant-chip">
                          <HarnessIcon harness={p} size={13} />
                          <span>{getHarnessMeta(p).shortLabel}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </aside>

        {/* Right Column: Active Room Canvas */}
        <section className="rooms-detail-col">
          {!detail ? (
            <div className="empty-center" style={{ padding: 64 }}>
              <img
                src={theme === 'dark' ? '/brand/braid-mark-badge-dark.svg' : '/brand/braid-mark-badge.svg'}
                alt="Braid Rooms"
                className="empty-brand-badge"
              />
              <strong style={{ fontSize: 17 }}>
                {rooms.length > 0 ? 'Select a room to inspect' : 'Start a Shared Room'}
              </strong>
              <p style={{ maxWidth: 420 }}>
                Put Claude, Codex, ChatGPT, and Gemini in the same room to propose independent ideas,
                challenge each other’s assumptions, and converge on a saved checkpoint.
              </p>
              {rooms.length === 0 && (
                <button type="button" className="btn-violet" onClick={() => setShowNewForm(true)}>
                  <Plus size={15} />
                  Create first room
                </button>
              )}
            </div>
          ) : (
            <div className="room-canvas-wrap">
          <div className="room-canvas-scroll" ref={scrollRef}>
            <div className="room-canvas-inner">
              {/* Breadcrumb */}
              <div className="breadcrumb-row">
                <span className="breadcrumb-muted">
                  Shared rooms
                  {detail.room.workspace && detail.room.workspace !== 'default'
                    ? ` / ${detail.room.workspace}`
                    : ''}
                </span>
              </div>

              {/* Room Title + Status / Actions */}
              <div className="detail-top-row">
                <div className="detail-top-left">
                  <h1 className="page-h1">{detail.room.title}</h1>
                  <p className={`room-topic-sub ${topicExpanded ? '' : 'is-clamped'}`}>
                    {detail.room.topic}
                  </p>
                  {detail.room.topic.length > 170 && (
                    <button
                      type="button"
                      className="link-btn-subtle"
                      onClick={() => setTopicExpanded((v) => !v)}
                    >
                      {topicExpanded ? 'Show less' : 'Read full brief'}
                    </button>
                  )}
                </div>

                <div className="detail-top-actions">
                  {isDebating ? (
                    <>
                      <span className="room-live-pill">
                        <img
                          src="/brand/braid-mark.svg"
                          alt=""
                          className="spiro-inline spiro-spin-slow"
                        />
                        Live
                      </span>
                      <button
                        type="button"
                        className="btn-outline"
                        onClick={() => void handleStopDebate()}
                      >
                        <Pause size={14} />
                        Pause
                      </button>
                    </>
                  ) : debateAnalysis.isConverged ? (
                    <>
                      <span className="room-completed-pill">
                        <CheckCircle2 size={15} />
                        Completed
                      </span>
                      {detail.room.consensusThreadId ? (
                        <button
                          type="button"
                          className="btn-violet"
                          onClick={() => onContinueConsensus(detail.room.consensusThreadId!)}
                        >
                          Continue in…
                          <ArrowUpRight size={15} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-violet"
                          onClick={() => void handlePromoteCheckpoint()}
                        >
                          <BookmarkCheck size={15} />
                          Save checkpoint
                        </button>
                      )}
                    </>
                  ) : null}

                  <div className="popover-anchor">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setMenuOpen((v) => !v)}
                      aria-label="Room actions"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                    {menuOpen && (
                      <div className="popover-menu" onMouseLeave={() => setMenuOpen(false)}>
                        <button
                          type="button"
                          className="popover-item"
                          onClick={() => {
                            setMenuOpen(false);
                            void copyPrompt(
                              `Read Braid room ${detail.room.roomUri}, critique the latest posts without being sycophantic, and post your take using post_to_room.`,
                              'MCP room prompt',
                            );
                          }}
                        >
                          <Copy size={14} />
                          <span>Copy MCP Ping-Pong Prompt</span>
                        </button>
                        <button
                          type="button"
                          className="popover-item"
                          onClick={() => {
                            setMenuOpen(false);
                            void copyPrompt(
                              `Read rooms/${detail.room.slug}.md in my connected Braid bridge folder and write your critique to rooms/inbox/${detail.room.slug}-reply.md.`,
                              'Gemini Bridge prompt',
                            );
                          }}
                        >
                          <Copy size={14} />
                          <span>Copy Gemini Mac Prompt</span>
                        </button>
                        {!detail.room.consensusThreadId && detail.posts.length > 0 && (
                          <button
                            type="button"
                            className="popover-item"
                            onClick={() => {
                              setMenuOpen(false);
                              void handlePromoteCheckpoint();
                            }}
                          >
                            <BookmarkCheck size={14} />
                            <span>Save as Consensus Checkpoint</span>
                          </button>
                        )}
                        {detail.room.consensusThreadId && (
                          <button
                            type="button"
                            className="popover-item"
                            onClick={() => {
                              setMenuOpen(false);
                              onOpenConsensusThread(detail.room.consensusThreadId!);
                            }}
                          >
                            <ArrowUpRight size={14} />
                            <span>Open Consensus Checkpoint</span>
                          </button>
                        )}
                        {debateAnalysis.isConverged && !isDebating && (
                          <button
                            type="button"
                            className="popover-item"
                            onClick={() => {
                              setMenuOpen(false);
                              setShowDebateControls((v) => !v);
                            }}
                          >
                            <Play size={14} />
                            <span>
                              {showDebateControls ? 'Hide Auto-Debate controls' : 'Run another debate round'}
                            </span>
                          </button>
                        )}
                        <div className="popover-divider" />
                        <button
                          type="button"
                          className="popover-item popover-item-danger"
                          onClick={() => {
                            setMenuOpen(false);
                            void handleDeleteRoom();
                          }}
                        >
                          <Trash2 size={14} />
                          <span>Delete Room</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 3-Step Visual Progress Stepper */}
              <div className="debate-stepper">
                <div className={`stepper-item state-${debateAnalysis.step1}`}>
                  <span className="stepper-dot">
                    {debateAnalysis.step1 === 'done' && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span>Independent proposals</span>
                </div>
                <span className="stepper-line" />
                <div className={`stepper-item state-${debateAnalysis.step2}`}>
                  <span className="stepper-dot">
                    {debateAnalysis.step2 === 'done' && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span>Challenge</span>
                </div>
                <span className="stepper-line" />
                <div className={`stepper-item state-${debateAnalysis.step3}`}>
                  <span className="stepper-dot">
                    {debateAnalysis.step3 === 'done' && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span>Consensus brief</span>
                </div>
              </div>

              {/* Compact Auto-Debate Controls (always visible on open rooms; toggleable on completed rooms) */}
              {!isDebating && (!debateAnalysis.isConverged || viewMode === 'posts' || showDebateControls) && (
                <div className="auto-debate-strip">
                  <span className="auto-debate-label">AUTO-DEBATE</span>
                  <div className="auto-debate-runners">
                    {runners.map((runner) => {
                      const active = selectedParticipants.includes(runner.id);
                      return (
                        <button
                          key={runner.id}
                          type="button"
                          className={`runner-chip ${active ? 'active' : ''}`}
                          disabled={!runner.available}
                          title={
                            runner.available
                              ? `Using ${runner.binaryPath}`
                              : `Not installed — ${runner.installHint}`
                          }
                          onClick={() => toggleParticipant(runner.id)}
                        >
                          <HarnessIcon harness={runner.id} size={15} />
                          <span>{runner.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <select
                    className="filter-select"
                    value={rounds}
                    onChange={(e) => setRounds(Number(e.target.value))}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'round' : 'rounds'}
                      </option>
                    ))}
                  </select>
                  <label className="auto-synth-check">
                    <input
                      type="checkbox"
                      checked={synthesize}
                      onChange={(e) => setSynthesize(e.target.checked)}
                    />
                    <span>Auto-checkpoint</span>
                  </label>
                  <button
                    type="button"
                    className="btn-violet btn-sm"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => void handleStartDebate()}
                    disabled={selectedParticipants.length === 0}
                  >
                    <Play size={13} />
                    Run debate
                  </button>
                </div>
              )}

              {detail.debate?.lastError &&
                !isDebating &&
                dismissedError !== detail.debate.lastError && (
                  <div className="room-error-note">
                    <span>
                      <strong>Last run note:</strong> {detail.debate.lastError}
                    </span>
                    <button
                      type="button"
                      className="room-error-dismiss"
                      onClick={() => setDismissedError(detail.debate?.lastError ?? null)}
                      title="Dismiss notice"
                      aria-label="Dismiss notice"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

              {/* MAIN ROOM BODY: Converged Consensus View OR Side-by-Side Debate View OR Full Posts Stream */}
              {detail.posts.length === 0 ? (
                <div className="empty-center" style={{ padding: '44px 20px' }}>
                  <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
                  <strong>Room is open and ready</strong>
                  <p style={{ maxWidth: 440 }}>
                    Click <strong>Run debate</strong> above to let your local CLIs propose and
                    challenge each other automatically, or copy the MCP / Gemini prompt from the{' '}
                    <strong>…</strong> menu.
                  </p>
                </div>
              ) : viewMode === 'summary' && debateAnalysis.isConverged ? (
                /* SCREEN 5: CONVERGED CONSENSUS BRIEF */
                <div className="consensus-view">
                  <section className="consensus-hero-card">
                    <div className="consensus-hero-left">
                      <div className="eyebrow-row">
                        <Bookmark size={14} className="eyebrow-icon" />
                        <strong>Saved checkpoint</strong>
                      </div>
                      <h2 className="consensus-headline">{debateAnalysis.synthesisParsed.headline}</h2>
                      <p className="consensus-summary">{debateAnalysis.synthesisParsed.summary}</p>
                    </div>
                    <ConvergingBraid
                      participants={debateAnalysis.aiParticipants}
                      onClickCheckpoint={() => {
                        if (detail.room.consensusThreadId) {
                          onOpenConsensusThread(detail.room.consensusThreadId);
                        }
                      }}
                    />
                  </section>

                  <div className="consensus-columns">
                    <div className="consensus-agreed">
                      <h3 className="section-h2" style={{ marginBottom: 14 }}>What we agreed</h3>
                      {debateAnalysis.agreedBullets.length > 0 ? (
                        <div className="decision-rows">
                          {debateAnalysis.agreedBullets.map((item, idx) => (
                            <button
                              key={idx}
                              type="button"
                              className="decision-row"
                              onClick={() =>
                                setExpandedAgreed((prev) => (prev === idx ? null : idx))
                              }
                            >
                              <CheckCircle2 size={18} className="decision-check" />
                              <span className="decision-text">{item}</span>
                              <ChevronDown size={15} className="decision-chevron" />
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="prose-body">
                          <ReactMarkdown>
                            {debateAnalysis.synthesis?.content ?? detail.posts[detail.posts.length - 1].content}
                          </ReactMarkdown>
                        </div>
                      )}

                      <button
                        type="button"
                        className="link-btn"
                        style={{ marginTop: 18 }}
                        onClick={() => setViewMode('posts')}
                      >
                        View all {detail.posts.length} posts
                        <ArrowUpRight size={14} />
                      </button>
                    </div>

                    <div className="consensus-side">
                      <h3 className="section-h2" style={{ marginBottom: 14 }}>Participants</h3>
                      <div className="consensus-participants-list">
                        {debateAnalysis.columns.map((col) => (
                          <div key={col.harness} className="consensus-participant-card">
                            <div className="debate-col-head">
                              <HarnessIcon harness={col.harness} size={22} />
                              <strong>{getHarnessMeta(col.harness).shortLabel}</strong>
                              <span className="debate-col-role">Proposal</span>
                            </div>
                            <div className="consensus-participant-headline">{col.headline}</div>
                          </div>
                        ))}
                      </div>
                      {detail.room.consensusThreadId && (
                        <button
                          type="button"
                          className="link-btn"
                          style={{ marginTop: 14 }}
                          onClick={() => onOpenConsensusThread(detail.room.consensusThreadId!)}
                        >
                          Open full checkpoint thread
                          <ArrowUpRight size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : viewMode === 'summary' && debateAnalysis.columns.length >= 2 ? (
                /* SCREEN 4: SIDE-BY-SIDE LIVE DEBATE COMPARISON */
                <div className="side-by-side-wrap">
                  <div className="side-by-side-grid">
                    {debateAnalysis.columns.map((col) => {
                      const meta = getHarnessMeta(col.harness);
                      const challengerMeta = col.challengerHarness
                        ? getHarnessMeta(col.challengerHarness)
                        : null;
                      return (
                        <div key={col.harness} className="debate-column">
                          <div className="debate-col-head">
                            <HarnessIcon harness={col.harness} size={24} />
                            <strong className="debate-col-name">{meta.shortLabel}</strong>
                            <span className="debate-col-role">Proposal</span>
                          </div>
                          <h3 className="debate-col-headline">{col.headline}</h3>
                          <p className="debate-col-summary">{col.summary}</p>

                          {col.challengeQuote && challengerMeta && (
                            <div className="debate-challenge-box">
                              <div className="debate-challenge-who">
                                <HarnessIcon harness={col.challengerHarness!} size={15} />
                                <span>{challengerMeta.shortLabel} asks</span>
                              </div>
                              <blockquote
                                className="debate-challenge-quote"
                                style={{ borderLeftColor: challengerMeta.accent }}
                              >
                                “{col.challengeQuote}”
                              </blockquote>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Still Open Banner Strip */}
                  <div className="still-open-strip">
                    <GitBranch size={15} className="still-open-icon" />
                    <strong>Still open</strong>
                    <span className="still-open-text">
                      {debateAnalysis.openQuestion ||
                        `${detail.posts.length} posts exchanged · updated ${formatRelativeTime(detail.room.updatedAt)}`}
                    </span>
                    <button
                      type="button"
                      className="link-btn"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => setViewMode('posts')}
                    >
                      View posts ({detail.posts.length})
                      <ArrowUpRight size={14} />
                    </button>
                  </div>
                </div>
              ) : (
                /* FULL CHRONOLOGICAL MARKDOWN STREAM */
                <div className="room-posts-stream">
                  {detail.posts.length > 0 && (
                    <div className="stream-toggle-bar">
                      <span className="conv-count">All {detail.posts.length} room posts</span>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setViewMode('summary')}
                      >
                        ← Back to {debateAnalysis.isConverged ? 'Consensus brief' : 'Side-by-side view'}
                      </button>
                    </div>
                  )}
                  {detail.posts.map((post) => {
                    const meta = getHarnessMeta(post.authorHarness);
                    return (
                      <article
                        key={post.id}
                        className={`room-post-card kind-${post.postKind}`}
                      >
                        <div className="room-post-head">
                          <HarnessIcon harness={post.authorHarness} size={20} />
                          <strong>{meta.label}</strong>
                          <span className="soft-tag">{post.postKind}</span>
                          {post.roundNumber && (
                            <span className="soft-tag">Round {post.roundNumber}</span>
                          )}
                          <span className="conv-time" title={formatFullTimestamp(post.createdAt)}>
                            {formatDateTime(post.createdAt)}
                          </span>
                        </div>
                        <div className="prose-body">
                          <ReactMarkdown>{post.content}</ReactMarkdown>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Clean Bottom Human Steering Composer */}
          <form className="room-composer-wrap" onSubmit={(e) => void handlePostAsUser(e)}>
            <div className="room-composer-box">
              <textarea
                className="room-composer-input"
                rows={2}
                placeholder="Steer the room, test an edge case, or add constraints (⌘Enter to send)…"
                value={userMessage}
                onChange={(e) => setUserMessage(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handlePostAsUser();
                  }
                }}
              />
              <div className="room-composer-footer">
                <span className="composer-at" title="Mention any harness in your note">@</span>
                <button
                  type="submit"
                  className="btn-violet btn-sm"
                  disabled={posting || !userMessage.trim()}
                >
                  Send
                  <ArrowUp size={14} />
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
        </section>
      </div>
    </div>
  );
}
