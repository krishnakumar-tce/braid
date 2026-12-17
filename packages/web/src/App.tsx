import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowRight,
  ArrowUp,
  BookmarkCheck,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  Moon,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Users,
} from 'lucide-react';
import { RoomsView } from './RoomsView';
import type { SearchHit, StatsDto, ThreadDetailDto } from './types';

const HARNESS_FILTERS = [
  { id: '', label: 'All Harnesses' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'claude-chat', label: 'Claude Chat' },
  { id: 'gemini-mac', label: 'Gemini Mac' },
  { id: 'gemini-cli', label: 'Gemini CLI' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
];

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    const now = new Date();
    const timeStr = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfDay) / 86400000);

    if (diffDays === 0) return `Today, ${timeStr}`;
    if (diffDays === 1) return `Yesterday, ${timeStr}`;
    if (d.getFullYear() === now.getFullYear()) {
      const md = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `${md}, ${timeStr}`;
    }
    const full = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    return `${full}, ${timeStr}`;
  } catch {
    return iso.slice(0, 10);
  }
}

function formatFullTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('braid-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [view, setView] = useState<'search' | 'rooms' | 'setup'>('search');
  const [query, setQuery] = useState('');
  const [harness, setHarness] = useState('');
  const [onlyCheckpointed, setOnlyCheckpointed] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetailDto | null>(null);
  const [stats, setStats] = useState<StatsDto | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const detailPaneRef = useRef<HTMLElement>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  const copyText = useCallback(
    async (key: string, text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        showToast(`Copied ${label}`);
        setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
      } catch {
        showToast('Clipboard permission denied');
      }
    },
    [showToast],
  );

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch('/api/stats');
      if (res.ok) {
        setStats((await res.json()) as StatsDto);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  const fetchSearch = useCallback(async () => {
    setLoading(true);
    try {
      const limit = query.trim() ? '30' : '100';
      const params = new URLSearchParams({ q: query, limit });
      if (harness) params.set('harness', harness);
      if (onlyCheckpointed) params.set('checkpointed', 'true');
      const res = await fetch(`/api/search?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as { hits: SearchHit[] };
        setHits(data.hits);
        if (data.hits.length > 0 && !selectedId) {
          setSelectedId(data.hits[0].threadId);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [query, harness, onlyCheckpointed, selectedId]);

  const fetchDetail = useCallback(async (id: string) => {
    const res = await fetch(`/api/threads/${encodeURIComponent(id)}`);
    if (res.ok) {
      setDetail((await res.json()) as ThreadDetailDto);
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('braid-theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    void fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchSearch();
    }, 150);
    return () => clearTimeout(timer);
  }, [fetchSearch]);

  useEffect(() => {
    if (selectedId) {
      void fetchDetail(selectedId);
    }
  }, [selectedId, fetchDetail]);

  useEffect(() => {
    if (!detail || !detailPaneRef.current) return;
    if (detail.turns.length === 0) {
      detailPaneRef.current.scrollTop = 0;
      return;
    }
    const raf = requestAnimationFrame(() => {
      if (detailPaneRef.current) {
        detailPaneRef.current.scrollTop = detailPaneRef.current.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [detail?.thread.id, detail?.turns.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setView('search');
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleRescan = async () => {
    showToast('Rescanning local harnesses...');
    const res = await fetch('/api/rescan?force=true', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as { scanned: number };
      showToast(`Scan complete (${data.scanned} files refreshed)`);
      await Promise.all([fetchStats(), fetchSearch()]);
    }
  };

  const handleOpenThread = async (threadId: string) => {
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/open`, {
      method: 'POST',
    });
    const data = (await res.json()) as { message?: string; error?: string; commandPreview?: string };
    if (res.ok) {
      showToast(data.message ?? 'Launched harness');
    } else {
      showToast(data.error ?? 'Unable to open natively');
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand" onClick={() => setView('search')} title="Braid — Local AI Conversation Hub">
          <img src="/brand/braid-mark.svg" alt="" className="brand-spiro" />
          <span className="brand-wordmark">Braid</span>
        </div>

        <div className="search-wrap">
          <Search size={15} className="search-icon" />
          <input
            ref={searchInputRef}
            className="search-input"
            placeholder="Search conversations, checkpoints, decisions across all harnesses..."
            value={query}
            onChange={(e) => {
              setView('search');
              setQuery(e.target.value);
            }}
          />
          <span className="kbd-hint">⌘K</span>
        </div>

        <div className="topbar-actions">
          {stats && (
            <span className="uri-pill uri-pill-brand">
              <img src="/brand/braid-mark.svg" alt="" className="spiro-inline" />
              {stats.stats.totalThreads} threads · {stats.stats.totalCheckpoints} checkpoints
            </span>
          )}
          <button className="btn" onClick={handleRescan} title="Rescan watched folders">
            <RefreshCw size={14} />
            Rescan
          </button>
          <button
            className={`btn ${view === 'rooms' ? 'btn-active' : ''}`}
            onClick={() => setView(view === 'rooms' ? 'search' : 'rooms')}
          >
            <Users size={14} />
            Rooms &amp; Debate
          </button>
          <button
            className={`btn ${view === 'setup' ? 'btn-active' : ''}`}
            onClick={() => setView(view === 'setup' ? 'search' : 'setup')}
          >
            <Settings size={14} />
            Setup &amp; MCP
          </button>
          <button
            className="btn"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            aria-label="Toggle theme"
          >
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
          </button>
        </div>
      </header>

      {view === 'search' ? (
        <>
          <div className="filters-bar">
            {HARNESS_FILTERS.map((f) => (
              <button
                key={f.id || 'all'}
                className={`chip ${harness === f.id ? 'active' : ''}`}
                onClick={() => setHarness(f.id)}
              >
                {f.label}
              </button>
            ))}
            <span className="filter-divider" />
            <button
              className={`chip ${onlyCheckpointed ? 'active' : ''}`}
              onClick={() => setOnlyCheckpointed((v) => !v)}
            >
              Checkpoints Only
            </button>
            <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
              {query.trim() ? 'Sorted by best match' : `Sorted newest first (${hits.length})`}
            </span>
          </div>

          <div className="main-grid">
            <aside className="results-pane">
              {loading && hits.length === 0 ? (
                <div className="empty-state">
                  <img src="/brand/braid-mark.svg" alt="" className="empty-brand-mark spiro-spin-slow" />
                  <span>Searching local index...</span>
                </div>
              ) : hits.length === 0 ? (
                <div className="empty-state">
                  <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
                  <strong>No matching conversations</strong>
                  <p>
                    Try another query, click <strong>Rescan</strong>, or check <strong>Setup &amp; MCP</strong> to connect your harnesses.
                  </p>
                </div>
              ) : (
                hits.map((hit) => (
                  <div
                    key={hit.threadId}
                    className={`result-card ${selectedId === hit.threadId ? 'selected' : ''}`}
                    onClick={() => setSelectedId(hit.threadId)}
                  >
                    <div className="result-meta">
                      <span className="harness-badge" data-harness={hit.harness}>
                        {hit.harness}
                      </span>
                      {hit.hasCheckpoint && <span className="cp-badge">Checkpoint</span>}
                      {hit.threadKind !== 'chat' && (
                        <span className="kind-badge">{hit.threadKind}</span>
                      )}
                      <span className="result-date" title={formatFullTimestamp(hit.updatedAt)}>
                        {formatDateTime(hit.updatedAt)}
                      </span>
                    </div>
                    <div className="result-title">{hit.title}</div>
                    <div className="result-snippet">{hit.snippet}</div>
                  </div>
                ))
              )}
            </aside>

            <main className="detail-pane" ref={detailPaneRef}>
              {!detail ? (
                <div className="empty-state">
                  <img
                    src={
                      theme === 'dark'
                        ? '/brand/braid-mark-badge-dark.svg'
                        : '/brand/braid-mark-badge.svg'
                    }
                    alt="Braid"
                    className="empty-brand-badge"
                  />
                  <strong>Select a thread to inspect</strong>
                  <p>
                    Read transcripts, view cross-harness lineage, or copy a <code>braid://</code> handoff reference.
                  </p>
                </div>
              ) : (
                <>
                  <div className="detail-header">
                    <div className="result-meta">
                      <span className="harness-badge" data-harness={detail.thread.harness}>
                        {detail.thread.harness}
                      </span>
                      {detail.thread.hasCheckpoint && <span className="cp-badge">Checkpoint</span>}
                      {detail.thread.threadKind !== 'chat' && (
                        <span className="kind-badge">{detail.thread.threadKind}</span>
                      )}
                      <span className="uri-pill">{detail.braidUri}</span>
                      <span className="result-date" title={formatFullTimestamp(detail.thread.updatedAt)}>
                        {detail.thread.turnCount} turns · updated {formatDateTime(detail.thread.updatedAt)}
                      </span>
                    </div>

                    <h1 className="detail-title">{detail.thread.title}</h1>

                    <div className="detail-actions">
                      {detail.openAction && (
                        <button
                          className="btn btn-primary"
                          onClick={() => void handleOpenThread(detail.thread.id)}
                        >
                          <ExternalLink size={14} />
                          {detail.openAction.label}
                        </button>
                      )}
                      <button
                        className="btn"
                        onClick={() =>
                          void copyText(
                            'pull',
                            `Pull handoff ${detail.braidUri} from Braid MCP and continue from where we left off.`,
                            'MCP pull prompt',
                          )
                        }
                      >
                        {copiedKey === 'pull' ? <Check size={14} /> : <Copy size={14} />}
                        Copy Pull Prompt
                      </button>
                      <button
                        className="btn"
                        onClick={() => void copyText('uri', detail.braidUri, 'Braid URI')}
                      >
                        {copiedKey === 'uri' ? <Check size={14} /> : <Copy size={14} />}
                        Copy URI
                      </button>
                    </div>
                  </div>

                  {detail.lineage.length > 0 && (
                    <div className="lineage-strip">
                      <GitBranch size={14} />
                      <strong>Lineage:</strong>
                      {detail.lineage.map((item) => (
                        <button
                          key={`${item.edge.id}-${item.thread.id}`}
                          className="lineage-link"
                          onClick={() => setSelectedId(item.thread.id)}
                        >
                          <span>{item.direction === 'upstream' ? '←' : '→'}</span>
                          <span className="harness-badge" data-harness={item.thread.harness}>
                            {item.thread.harness}
                          </span>
                          <span>{item.thread.title}</span>
                          <ArrowRight size={12} />
                        </button>
                      ))}
                    </div>
                  )}

                  {detail.checkpoints.map((cp) => (
                    <section key={cp.id} className="checkpoint-card">
                      <h3>
                        <img src="/brand/braid-mark.svg" alt="" className="spiro-inline" />
                        <BookmarkCheck size={15} />
                        Explicit Checkpoint ({cp.source})
                      </h3>
                      <div className="cp-section">
                        <div className="cp-label">Goal</div>
                        <div>{cp.goal}</div>
                      </div>
                      {cp.decisions.length > 0 && (
                        <div className="cp-section">
                          <div className="cp-label">Decisions</div>
                          <ul>
                            {cp.decisions.map((d, i) => (
                              <li key={i}>{d}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {cp.rejectedOptions.length > 0 && (
                        <div className="cp-section">
                          <div className="cp-label">Rejected Options</div>
                          <ul>
                            {cp.rejectedOptions.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {cp.artifacts.length > 0 && (
                        <div className="cp-section">
                          <div className="cp-label">Artifacts</div>
                          <ul>
                            {cp.artifacts.map((a, i) => (
                              <li key={i}>{a}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {cp.openQuestions.length > 0 && (
                        <div className="cp-section">
                          <div className="cp-label">Open Questions</div>
                          <ul>
                            {cp.openQuestions.map((q, i) => (
                              <li key={i}>{q}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {cp.nextStep && (
                        <div className="cp-section">
                          <div className="cp-label">Next Step</div>
                          <div>{cp.nextStep}</div>
                        </div>
                      )}
                      {cp.bodyMarkdown && (
                        <div className="cp-section turn-body">
                          <div className="cp-label">Notes</div>
                          <ReactMarkdown>{cp.bodyMarkdown}</ReactMarkdown>
                        </div>
                      )}
                    </section>
                  ))}

                  <div className="turns-list">
                    {detail.turns.map((turn) => (
                      <article key={turn.id} className={`turn-card role-${turn.role}`}>
                        <div className="turn-header">
                          <span>
                            #{turn.turnIndex} · {turn.role}
                          </span>
                          {turn.model && <span>· {turn.model}</span>}
                          {turn.timestamp && (
                            <span style={{ marginLeft: 'auto' }} title={formatFullTimestamp(turn.timestamp)}>
                              {formatDateTime(turn.timestamp)}
                            </span>
                          )}
                        </div>
                        <div className="turn-body">
                          <ReactMarkdown>{turn.content}</ReactMarkdown>
                        </div>
                      </article>
                    ))}
                    {detail.turns.length > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 6 }}>
                        <button
                          className="btn"
                          onClick={() =>
                            detailPaneRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
                          }
                        >
                          <ArrowUp size={14} />
                          Back to top
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </main>
          </div>
        </>
      ) : view === 'rooms' ? (
        <RoomsView
          theme={theme}
          formatDateTime={formatDateTime}
          formatFullTimestamp={formatFullTimestamp}
          showToast={showToast}
          onOpenConsensusThread={(threadId) => {
            setSelectedId(threadId);
            setView('search');
            void fetchSearch();
          }}
        />
      ) : (
        <div className="setup-container">
          <div className="setup-hero">
            <img
              src={
                theme === 'dark'
                  ? '/brand/braid-banner-dark.svg'
                  : '/brand/braid-banner-light.svg'
              }
              alt="Braid — Local AI Conversation Hub"
              className="setup-hero-banner"
            />
          </div>

          <h2>Braid Setup &amp; Local Adapters</h2>
          <p style={{ color: 'var(--text-muted)', marginBottom: 20 }}>
            Everything runs 100% locally on your machine. Connect MCP-capable harnesses via the thin{' '}
            <code>braid-mcp</code> shim, and connect Gemini macOS App via the Folder Bridge.
          </p>

          {stats && (
            <>
              <div className="setup-grid">
                <div className="setup-card">
                  <h3>Gemini macOS App — Connected Folder</h3>
                  <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    Attach this folder in Gemini Mac Task Mode → Connected Local Folders:
                  </p>
                  <pre>{stats.paths.bridgeDir}</pre>
                </div>

                <div className="setup-card">
                  <h3>Official Exports Drop-Folder</h3>
                  <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    Drop ChatGPT <code>conversations.json</code>/ZIP, Claude exports, or Google
                    Takeout files here:
                  </p>
                  <pre>{stats.paths.importsDir}</pre>
                </div>

                <div className="setup-card">
                  <h3>Local Database (SQLite WAL)</h3>
                  <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    All threads, FTS5 full-text index, and 384-dim embeddings live in:
                  </p>
                  <pre>{stats.paths.dbPath}</pre>
                </div>
              </div>

              <h3>Installed Adapters Status</h3>
              <div className="setup-grid">
                {stats.adapters.map((a) => (
                  <div key={a.id} className="setup-card">
                    <div style={{ display: 'flex', alignItems: 'center', marginBottom: 6 }}>
                      <span
                        className={`status-dot ${a.activePaths.length > 0 ? 'ok' : 'idle'}`}
                      />
                      <strong>{a.displayName}</strong>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Files ingested: <strong>{a.ingestedCount}</strong>
                      {a.lastError && (
                        <div style={{ color: 'var(--rose)', marginTop: 4 }}>Error: {a.lastError}</div>
                      )}
                    </div>
                    <pre>{a.watchPaths.join('\n')}</pre>
                  </div>
                ))}
              </div>

              <h3>Brand Assets (SVG &amp; PNG)</h3>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: -4, marginBottom: 14 }}>
                Vector SVGs and high-resolution PNGs are bundled in <code>docs/brand/</code> and served live from <code>/brand/</code>.
              </p>
              <div className="brand-kit-grid">
                <div className="brand-kit-card">
                  <div className="brand-kit-preview">
                    <img src="/brand/braid-mark.svg" alt="Braid Spirograph Mark" />
                  </div>
                  <strong>Spirograph Mark</strong>
                  <div className="brand-kit-links">
                    <a href="/brand/braid-mark.svg" target="_blank" rel="noreferrer">SVG</a>
                    <a href="/brand/braid-mark-512.png" target="_blank" rel="noreferrer">512 PNG</a>
                    <a href="/brand/braid-mark-1024.png" target="_blank" rel="noreferrer">1024 PNG</a>
                  </div>
                </div>
                <div className="brand-kit-card">
                  <div className="brand-kit-preview">
                    <img src="/brand/braid-mark-badge.svg" alt="Braid Light App Icon" />
                  </div>
                  <strong>App Icon (Light)</strong>
                  <div className="brand-kit-links">
                    <a href="/brand/braid-mark-badge.svg" target="_blank" rel="noreferrer">SVG</a>
                    <a href="/brand/braid-icon-512.png" target="_blank" rel="noreferrer">512 PNG</a>
                    <a href="/brand/braid-icon-1024.png" target="_blank" rel="noreferrer">1024 PNG</a>
                  </div>
                </div>
                <div className="brand-kit-card">
                  <div className="brand-kit-preview brand-kit-preview-dark">
                    <img src="/brand/braid-mark-badge-dark.svg" alt="Braid Dark App Icon" />
                  </div>
                  <strong>App Icon (Dark)</strong>
                  <div className="brand-kit-links">
                    <a href="/brand/braid-mark-badge-dark.svg" target="_blank" rel="noreferrer">SVG</a>
                    <a href="/brand/braid-icon-dark-512.png" target="_blank" rel="noreferrer">512 PNG</a>
                    <a href="/brand/braid-icon-dark-1024.png" target="_blank" rel="noreferrer">1024 PNG</a>
                  </div>
                </div>
                <div className="brand-kit-card">
                  <div className="brand-kit-preview brand-kit-preview-wide">
                    <img
                      src={
                        theme === 'dark'
                          ? '/brand/braid-logo-dark.svg'
                          : '/brand/braid-logo-light.svg'
                      }
                      alt="Braid Horizontal Logo"
                    />
                  </div>
                  <strong>Horizontal Lockup</strong>
                  <div className="brand-kit-links">
                    <a href="/brand/braid-logo-light.svg" target="_blank" rel="noreferrer">Light SVG</a>
                    <a href="/brand/braid-logo-dark.svg" target="_blank" rel="noreferrer">Dark SVG</a>
                    <a href="/brand/braid-logo-light.png" target="_blank" rel="noreferrer">PNG</a>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {toast && (
        <div className="toast">
          <img src="/brand/braid-mark.svg" alt="" className="spiro-inline" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
