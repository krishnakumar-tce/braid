import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  BookmarkCheck,
  Check,
  Copy,
  ExternalLink,
  Play,
  Plus,
  Send,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import type { CliRunnerDto, RoomDetailDto, RoomDto } from './types';

interface RoomsViewProps {
  theme: 'light' | 'dark';
  formatDateTime: (iso: string) => string;
  formatFullTimestamp: (iso: string) => string;
  showToast: (msg: string) => void;
  onOpenConsensusThread: (threadId: string) => void;
}

export function RoomsView({
  theme,
  formatDateTime,
  formatFullTimestamp,
  showToast,
  onOpenConsensusThread,
}: RoomsViewProps) {
  const [rooms, setRooms] = useState<RoomDto[]>([]);
  const [runners, setRunners] = useState<CliRunnerDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detail, setDetail] = useState<RoomDetailDto | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [selectedParticipants, setSelectedParticipants] = useState<string[]>([]);
  const [rounds, setRounds] = useState(2);
  const [synthesize, setSynthesize] = useState(true);
  const [userMessage, setUserMessage] = useState('');
  const [posting, setPosting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevPostCountRef = useRef<number>(0);

  const fetchRunners = useCallback(async () => {
    const res = await fetch('/api/runners');
    if (res.ok) {
      const data = (await res.json()) as { runners: CliRunnerDto[] };
      setRunners(data.runners);
      setSelectedParticipants((prev) =>
        prev.length > 0 ? prev : data.runners.filter((r) => r.available).map((r) => r.id),
      );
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
      const data = (await res.json()) as RoomDetailDto;
      setDetail(data);
    }
  }, []);

  useEffect(() => {
    void fetchRunners();
    void fetchRooms();
  }, [fetchRunners, fetchRooms]);

  useEffect(() => {
    if (selectedSlug) {
      prevPostCountRef.current = 0;
      void fetchRoomDetail(selectedSlug);
    }
  }, [selectedSlug, fetchRoomDetail]);

  // Poll live while a debate is running or room is open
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

  // Auto-scroll to bottom when new posts arrive
  useEffect(() => {
    const count = detail?.posts.length ?? 0;
    if (count > prevPostCountRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    prevPostCountRef.current = count;
  }, [detail?.posts.length, detail?.room.id]);

  const copyPrompt = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      showToast(`Copied ${label}`);
      setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1500);
    } catch {
      showToast('Clipboard permission denied');
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle.trim(),
        topic: newTopic.trim() || newTitle.trim(),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { room: RoomDto };
      setNewTitle('');
      setNewTopic('');
      setShowNewForm(false);
      await fetchRooms();
      setSelectedSlug(data.room.slug);
      showToast(`Created room://${data.room.slug}`);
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
    showToast('Debate stopped');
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
    } else {
      showToast('Failed to delete room');
    }
  };

  return (
    <div className="main-grid">
      <aside className="results-pane">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 4px 8px' }}>
          <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Users size={14} />
            Collaboration Rooms ({rooms.length})
          </strong>
          <button className="btn btn-primary" onClick={() => setShowNewForm((v) => !v)}>
            <Plus size={14} />
            New Room
          </button>
        </div>

        {showNewForm && (
          <form className="new-room-form" onSubmit={(e) => void handleCreateRoom(e)}>
            <input
              className="text-input"
              placeholder="Room title (e.g. Braid Launch Strategy)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
            <textarea
              className="text-area"
              rows={3}
              placeholder="Topic or question for the AIs to brainstorm & debate..."
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setShowNewForm(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create Room
              </button>
            </div>
          </form>
        )}

        {rooms.length === 0 ? (
          <div className="empty-state">
            <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
            <strong>No collaboration rooms yet</strong>
            <p>
              Click <strong>New Room</strong> above to run a multi-AI debate, or tell Claude /
              ChatGPT: <em>"Start a Braid room about..."</em>
            </p>
          </div>
        ) : (
          rooms.map((r) => (
            <div
              key={r.id}
              className={`result-card ${selectedSlug === r.slug ? 'selected' : ''}`}
              onClick={() => setSelectedSlug(r.slug)}
            >
              <div className="result-meta">
                <span className="status-badge" data-status={r.status}>
                  {r.status === 'debating' && <span className="pulse-dot" style={{ marginRight: 5 }} />}
                  {r.status}
                </span>
                <span className="result-date" title={formatFullTimestamp(r.updatedAt)}>
                  {formatDateTime(r.updatedAt)}
                </span>
              </div>
              <div className="result-title">{r.title}</div>
              <div className="result-snippet">{r.topic}</div>
              <div className="result-meta" style={{ marginTop: 8, marginBottom: 0 }}>
                {r.participants.map((p) => (
                  <span key={p} className="harness-badge" data-harness={p}>
                    {p}
                  </span>
                ))}
                <span className="result-date">{r.postCount} posts</span>
              </div>
            </div>
          ))
        )}
      </aside>

      <main className="room-pane-wrap">
        {!detail ? (
          <div className="empty-state">
            <img
              src={
                theme === 'dark'
                  ? '/brand/braid-mark-badge-dark.svg'
                  : '/brand/braid-mark-badge.svg'
              }
              alt="Braid Rooms"
              className="empty-brand-badge"
            />
            <strong>Select or create a Collaboration Room</strong>
            <p>
              Point Claude, ChatGPT, Gemini Mac, Cursor, and Antigravity at the same room — or run
              an automated multi-round CLI debate right here.
            </p>
          </div>
        ) : (
          <>
            <div className="room-scroll" ref={scrollRef}>
              <div className="detail-header">
                <div className="result-meta">
                  <span className="status-badge" data-status={detail.room.status}>
                    {detail.room.status}
                  </span>
                  <span className="uri-pill">{detail.room.roomUri}</span>
                  <span className="result-date">
                    {detail.posts.length} posts · updated {formatDateTime(detail.room.updatedAt)}
                  </span>
                </div>
                <h1 className="detail-title">{detail.room.title}</h1>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  {detail.room.topic}
                </div>

                <div className="detail-actions">
                  <button
                    className="btn"
                    onClick={() =>
                      void copyPrompt(
                        'mcp-room',
                        `Read Braid room ${detail.room.roomUri}, critique the latest posts without being sycophantic, and post your take using post_to_room.`,
                        'MCP room prompt',
                      )
                    }
                  >
                    {copiedKey === 'mcp-room' ? <Check size={14} /> : <Copy size={14} />}
                    Copy MCP Ping-Pong Prompt
                  </button>
                  <button
                    className="btn"
                    onClick={() =>
                      void copyPrompt(
                        'gemini-room',
                        `Read rooms/${detail.room.slug}.md in my connected Braid bridge folder and write your critique to rooms/inbox/${detail.room.slug}-reply.md.`,
                        'Gemini Bridge room prompt',
                      )
                    }
                  >
                    {copiedKey === 'gemini-room' ? <Check size={14} /> : <Copy size={14} />}
                    Copy Gemini Mac Prompt
                  </button>
                  {detail.room.consensusThreadId ? (
                    <button
                      className="btn btn-primary"
                      onClick={() => onOpenConsensusThread(detail.room.consensusThreadId!)}
                    >
                      <ExternalLink size={14} />
                      Open Consensus Checkpoint
                    </button>
                  ) : (
                    <button
                      className="btn"
                      onClick={() => void handlePromoteCheckpoint()}
                      disabled={detail.posts.length === 0}
                    >
                      <BookmarkCheck size={14} />
                      Save as Handoff Checkpoint
                    </button>
                  )}
                  <button
                    className="btn btn-danger"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => void handleDeleteRoom()}
                    title="Delete this room and its posts"
                  >
                    <Trash2 size={14} />
                    Delete Room
                  </button>
                </div>
              </div>

              {/* Mode B: Auto-Debate Runner Bar */}
              <div className={`debate-bar ${isDebating ? 'debate-live' : ''}`}>
                {isDebating ? (
                  <>
                    <img
                      src="/brand/braid-mark.svg"
                      alt=""
                      className="debate-spiro spiro-spin-slow"
                    />
                    <strong style={{ fontSize: 13 }}>
                      Auto-Debate running · Round {detail.debate?.currentRound ?? 1}/
                      {detail.debate?.totalRounds ?? rounds} ({detail.debate?.phase ?? 'running'})
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {detail.debate?.activeParticipants.join(' + ')}
                    </span>
                    <button
                      className="btn btn-danger"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => void handleStopDebate()}
                    >
                      <Square size={13} />
                      Stop Debate
                    </button>
                  </>
                ) : (
                  <>
                    <strong style={{ fontSize: 12, color: 'var(--text-muted)' }}>AUTO-DEBATE:</strong>
                    {runners.map((runner) => (
                      <button
                        key={runner.id}
                        className={`chip ${selectedParticipants.includes(runner.id) ? 'active' : ''}`}
                        disabled={!runner.available}
                        title={
                          runner.available
                            ? `Using ${runner.binaryPath}`
                            : `Not installed — ${runner.installHint}`
                        }
                        style={{ opacity: runner.available ? 1 : 0.45 }}
                        onClick={() => toggleParticipant(runner.id)}
                      >
                        {runner.available ? '✓ ' : '✗ '}
                        {runner.label}
                      </button>
                    ))}

                    <select
                      className="select-input"
                      value={rounds}
                      onChange={(e) => setRounds(Number(e.target.value))}
                      title="Number of debate rounds"
                    >
                      <option value={1}>1 round</option>
                      <option value={2}>2 rounds</option>
                      <option value={3}>3 rounds</option>
                      <option value={4}>4 rounds</option>
                    </select>

                    <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <input
                        type="checkbox"
                        checked={synthesize}
                        onChange={(e) => setSynthesize(e.target.checked)}
                      />
                      Auto-synthesize checkpoint
                    </label>

                    <button
                      className="btn btn-primary"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => void handleStartDebate()}
                      disabled={selectedParticipants.length === 0}
                    >
                      <Play size={13} />
                      Run Auto-Debate
                    </button>
                  </>
                )}

                {detail.debate?.lastError && !isDebating && (
                  <div style={{ width: '100%', fontSize: 12, color: 'var(--rose)' }}>
                    Last run error: {detail.debate.lastError}
                  </div>
                )}
              </div>

              {/* Live Room Posts */}
              <div className="turns-list">
                {detail.posts.length === 0 ? (
                  <div className="empty-state" style={{ padding: '48px 20px' }}>
                    <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
                    <strong>Room is open and ready</strong>
                    <p>
                      Click <strong>Run Auto-Debate</strong> above to pit your installed CLIs
                      against each other, or paste the room prompt into Claude Chat / ChatGPT /
                      Gemini Mac!
                    </p>
                  </div>
                ) : (
                  detail.posts.map((post) => (
                    <article
                      key={post.id}
                      className={`post-card kind-${post.postKind} author-${post.authorHarness}`}
                    >
                      <div className="result-meta">
                        <span className="uri-pill" style={{ padding: '1px 6px', fontSize: 11 }}>
                          #{post.seq}
                        </span>
                        <span className="harness-badge" data-harness={post.authorHarness}>
                          {post.authorHarness}
                        </span>
                        <span className="cp-badge">{post.postKind}</span>
                        {post.roundNumber && (
                          <span className="kind-badge">Round {post.roundNumber}</span>
                        )}
                        {post.replyToSeq && (
                          <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                            replying to #{post.replyToSeq}
                          </span>
                        )}
                        <span className="result-date" title={formatFullTimestamp(post.createdAt)}>
                          {formatDateTime(post.createdAt)}
                        </span>
                      </div>
                      <div className="turn-body">
                        <ReactMarkdown>{post.content}</ReactMarkdown>
                      </div>
                    </article>
                  ))
                )}
              </div>
            </div>

            {/* Human Interjection Bar */}
            <form className="composer-bar" onSubmit={(e) => void handlePostAsUser(e)}>
              <textarea
                className="text-area"
                rows={2}
                placeholder="Jump into the room as yourself to steer the debate or add constraints (⌘Enter to post)..."
                value={userMessage}
                onChange={(e) => setUserMessage(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handlePostAsUser();
                  }
                }}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={posting || !userMessage.trim()}
              >
                <Send size={14} />
                Post
              </button>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
