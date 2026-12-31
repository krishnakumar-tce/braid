import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Clock,
  Folder,
  Home,
  Layers,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  Repeat2,
  Search,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { ConnectionsView, SettingsView } from './components/ConnectionsView';
import { ContinueInModal } from './components/ContinueInModal';
import { HomeView } from './components/HomeView';
import { SearchThreadsView } from './components/SearchThreadsView';
import { ThreadDetailView } from './components/ThreadDetailView';
import { RelaysView } from './RelaysView';
import { RoomsView } from './RoomsView';
import type { HomeFeedDto, ProjectDto, SearchHit, StatsDto, ThreadDetailDto } from './types';

type NavView =
  | 'home'
  | 'threads'
  | 'checkpoints'
  | 'routines'
  | 'relays'
  | 'thread-detail'
  | 'rooms'
  | 'connections'
  | 'settings';

interface RouteState {
  view: NavView;
  threadId?: string | null;
  initialTab?: 'overview' | 'conversation' | 'files';
  roomSlug?: string | null;
  projectSlug?: string;
  query?: string;
}

function computeSinceIso(range: string): string | undefined {
  if (!range) return undefined;
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.toISOString();
  }
  if (range === '7d') {
    return new Date(now.getTime() - 7 * 86400000).toISOString();
  }
  if (range === '30d') {
    return new Date(now.getTime() - 30 * 86400000).toISOString();
  }
  return undefined;
}

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('braid-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Navigation history stack (powers real Back / Forward arrows!)
  const [history, setHistory] = useState<RouteState[]>([{ view: 'home' }]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const currentRoute = history[historyIdx] ?? { view: 'home' as NavView };

  // Search & list filters
  const [query, setQuery] = useState('');
  const [harness, setHarness] = useState('');
  const [projectSlug, setProjectSlug] = useState('');
  const [timeRange, setTimeRange] = useState('');
  const [onlyCheckpointed, setOnlyCheckpointed] = useState(false);
  const [sortMode, setSortMode] = useState<'relevance' | 'newest'>('relevance');

  // Data state
  const [stats, setStats] = useState<StatsDto | null>(null);
  const [homeFeed, setHomeFeed] = useState<HomeFeedDto | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loadingHits, setLoadingHits] = useState(false);
  const [selectedHitId, setSelectedHitId] = useState<string | null>(null);
  const [previewDetail, setPreviewDetail] = useState<ThreadDetailDto | null>(null);
  const [activeDetail, setActiveDetail] = useState<ThreadDetailDto | null>(null);
  const [continueModalDetail, setContinueModalDetail] = useState<ThreadDetailDto | null>(null);
  const [autoOpenNewRoom, setAutoOpenNewRoom] = useState(false);

  // New Project modal state
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjHint, setNewProjHint] = useState('');

  // Toast
  const [toast, setToast] = useState<string | null>(null);
  const topSearchRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3200);
  }, []);

  const copyText = useCallback(
    async (label: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Copied ${label}`);
      } catch {
        showToast('Clipboard permission denied');
      }
    },
    [showToast],
  );

  // Apply theme attribute
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('braid-theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  // History navigation helper
  const navigate = useCallback((next: RouteState) => {
    setAutoOpenNewRoom(false);
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIdx + 1);
      return [...sliced, next];
    });
    setHistoryIdx((idx) => idx + 1);
  }, [historyIdx]);

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx < history.length - 1;

  const goBack = () => {
    if (canGoBack) setHistoryIdx((i) => i - 1);
  };
  const goForward = () => {
    if (canGoForward) setHistoryIdx((i) => i + 1);
  };

  // Sync filters when navigating via history arrows or sidebar
  useEffect(() => {
    if (currentRoute.view === 'checkpoints') {
      setOnlyCheckpointed(true);
      setProjectSlug(currentRoute.projectSlug ?? '');
    } else if (currentRoute.view === 'routines') {
      setOnlyCheckpointed(false);
      setProjectSlug(currentRoute.projectSlug ?? '');
    } else if (currentRoute.view === 'threads') {
      setOnlyCheckpointed(false);
      if (currentRoute.projectSlug !== undefined) {
        setProjectSlug(currentRoute.projectSlug);
      }
      if (currentRoute.query !== undefined) {
        setQuery(currentRoute.query);
      }
    }
  }, [currentRoute]);

  // Fetch global stats, home feed & projects
  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch('/api/stats');
      if (res.ok) setStats((await res.json()) as StatsDto);
    } catch {
      // ignore transient errors
    }
  }, []);

  const fetchHome = useCallback(async () => {
    try {
      const res = await fetch('/api/home');
      if (res.ok) {
        const data = (await res.json()) as HomeFeedDto;
        setHomeFeed(data);
        setProjects(data.projects);
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  const fetchThreadById = useCallback(async (threadId: string): Promise<ThreadDetailDto | null> => {
    try {
      const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}`);
      if (!res.ok) return null;
      return (await res.json()) as ThreadDetailDto;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void fetchStats();
    void fetchHome();
  }, [fetchStats, fetchHome]);

  // Search query effect
  const fetchSearch = useCallback(async () => {
    setLoadingHits(true);
    try {
      const isGlobalSearch = query.trim().length > 0;
      const limit = isGlobalSearch ? '40' : '100';
      const params = new URLSearchParams({ q: query, limit });
      if (harness) params.set('harness', harness);
      if (projectSlug) params.set('workspace', projectSlug);
      const sinceIso = computeSinceIso(timeRange);
      if (sinceIso) params.set('since', sinceIso);

      if (isGlobalSearch) {
        // Global search (Cmd+K / search bar) searches across Threads + Checkpoints + Routines
        if (onlyCheckpointed) params.set('checkpointed', 'true');
        params.set('sort', sortMode);
      } else if (currentRoute.view === 'routines') {
        params.set('threadKind', 'task');
      } else if (currentRoute.view === 'checkpoints' || onlyCheckpointed) {
        params.set('checkpointed', 'true');
      } else if (currentRoute.view === 'threads') {
        // Threads view shows real conversations only (no background routines, no 0-turn checkpoint briefs)
        params.set('threadKind', 'chat');
        if (!projectSlug) params.set('has_turns', 'true');
      }

      const res = await fetch(`/api/search?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as { hits: SearchHit[] };
        setHits(data.hits);
        if (data.hits.length > 0) {
          setSelectedHitId((prev) =>
            prev && data.hits.some((h) => h.threadId === prev) ? prev : data.hits[0].threadId,
          );
        } else {
          setSelectedHitId(null);
          setPreviewDetail(null);
        }
      }
    } finally {
      setLoadingHits(false);
    }
  }, [currentRoute.view, query, harness, projectSlug, timeRange, onlyCheckpointed, sortMode]);

  useEffect(() => {
    if (
      currentRoute.view !== 'threads' &&
      currentRoute.view !== 'checkpoints' &&
      currentRoute.view !== 'routines'
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void fetchSearch();
    }, 120);
    return () => clearTimeout(timer);
  }, [currentRoute.view, fetchSearch]);

  // Fetch preview detail in Search/Threads/Checkpoints/Routines view
  useEffect(() => {
    if (
      (currentRoute.view === 'threads' ||
        currentRoute.view === 'checkpoints' ||
        currentRoute.view === 'routines') &&
      selectedHitId
    ) {
      let cancelled = false;
      void fetchThreadById(selectedHitId).then((d) => {
        if (!cancelled && d) setPreviewDetail(d);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [currentRoute.view, selectedHitId, fetchThreadById]);

  // Fetch active full thread detail
  useEffect(() => {
    if (currentRoute.view === 'thread-detail' && currentRoute.threadId) {
      let cancelled = false;
      void fetchThreadById(currentRoute.threadId).then((d) => {
        if (!cancelled && d) setActiveDetail(d);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [currentRoute.view, currentRoute.threadId, fetchThreadById]);

  // Global Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (currentRoute.view === 'home') {
          navigate({ view: 'threads', projectSlug: '', query: '' });
          setTimeout(() => topSearchRef.current?.focus(), 60);
        } else {
          topSearchRef.current?.focus();
          topSearchRef.current?.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentRoute.view, navigate]);

  const handleOpenThread = useCallback(
    (threadId: string, initialTab?: 'overview' | 'conversation' | 'files') => {
      navigate({ view: 'thread-detail', threadId, initialTab });
    },
    [navigate],
  );

  const handleContinueThread = useCallback(
    async (threadId: string) => {
      if (activeDetail?.thread.id === threadId) {
        setContinueModalDetail(activeDetail);
        return;
      }
      if (previewDetail?.thread.id === threadId) {
        setContinueModalDetail(previewDetail);
        return;
      }
      const d = await fetchThreadById(threadId);
      if (d) {
        setContinueModalDetail(d);
      } else {
        showToast('Unable to load thread details');
      }
    },
    [activeDetail, previewDetail, fetchThreadById, showToast],
  );

  const handleOpenNative = async (threadId: string) => {
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/open`, { method: 'POST' });
    const data = (await res.json()) as { message?: string; error?: string };
    showToast(res.ok ? (data.message ?? 'Opened in app') : (data.error ?? 'Unable to open natively'));
  };

  const handleAssignProject = async (threadId: string, workspace: string) => {
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace }),
    });
    if (res.ok) {
      showToast(`Assigned to ${workspace}`);
      const refreshed = await fetchThreadById(threadId);
      if (refreshed) setActiveDetail(refreshed);
      void fetchHome();
    }
  };

  const handleRescan = async () => {
    showToast('Rescanning local AI apps…');
    const res = await fetch('/api/rescan?force=true', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as { scanned: number };
      showToast(`Scan complete (${data.scanned} files refreshed)`);
      await Promise.all([fetchStats(), fetchHome()]);
      if (
        currentRoute.view === 'threads' ||
        currentRoute.view === 'checkpoints' ||
        currentRoute.view === 'routines'
      ) {
        await fetchSearch();
      }
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim()) return;
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newProjName.trim(),
        queryHint: newProjHint.trim() || newProjName.trim(),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { project: ProjectDto };
      setNewProjName('');
      setNewProjHint('');
      setShowNewProject(false);
      await fetchHome();
      setProjectSlug(data.project.slug);
      navigate({ view: 'threads', projectSlug: data.project.slug, query: '' });
      showToast(`Created project "${data.project.name}"`);
    }
  };

  const handleDeleteProject = async (slug: string, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await fetch(`/api/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    if (res.ok) {
      if (projectSlug === slug) setProjectSlug('');
      await fetchHome();
      showToast(`Removed project "${name}"`);
    }
  };

  const searchHeading = useMemo(() => {
    if (query.trim()) return 'Search results';
    if (currentRoute.view === 'routines') return 'Routines';
    if (currentRoute.view === 'checkpoints' || onlyCheckpointed) return 'Checkpoints';
    if (projectSlug) {
      const found = projects.find((p) => p.slug === projectSlug);
      return found ? found.name : projectSlug;
    }
    return 'Threads';
  }, [query, currentRoute.view, onlyCheckpointed, projectSlug, projects]);

  const listViewMode: 'threads' | 'checkpoints' | 'routines' | 'search' = query.trim()
    ? 'search'
    : currentRoute.view === 'routines'
      ? 'routines'
      : currentRoute.view === 'checkpoints'
        ? 'checkpoints'
        : 'threads';

  const activeNav =
    currentRoute.view === 'thread-detail'
      ? activeDetail?.thread.threadKind === 'task'
        ? 'routines'
        : activeDetail?.thread.turnCount === 0 && activeDetail?.thread.hasCheckpoint
          ? 'checkpoints'
          : projectSlug
            ? `project:${projectSlug}`
            : 'threads'
      : currentRoute.view === 'threads' && projectSlug
        ? `project:${projectSlug}`
        : currentRoute.view;

  return (
    <div className={`workspace-shell ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
      {/* LEFT SIDEBAR */}
      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sidebar-brand" onClick={() => navigate({ view: 'home' })}>
            <img src="/brand/braid-mark.svg" alt="" className="brand-spiro" />
            <span className="sidebar-brand-name">Braid</span>
          </div>

          <nav className="sidebar-nav" aria-label="Main navigation">
            <button
              type="button"
              className={`nav-item ${activeNav === 'home' ? 'active' : ''}`}
              onClick={() => {
                setProjectSlug('');
                navigate({ view: 'home' });
              }}
            >
              <Home size={16} />
              <span>Home</span>
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'threads' ? 'active' : ''}`}
              onClick={() => {
                setQuery('');
                setHarness('');
                setProjectSlug('');
                setOnlyCheckpointed(false);
                navigate({ view: 'threads', projectSlug: '', query: '' });
              }}
            >
              <Layers size={16} />
              <span>Threads</span>
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'checkpoints' ? 'active' : ''}`}
              onClick={() => {
                setQuery('');
                setHarness('');
                setProjectSlug('');
                setOnlyCheckpointed(true);
                navigate({ view: 'checkpoints', projectSlug: '' });
              }}
            >
              <Clock size={16} />
              <span>Checkpoints</span>
              {stats && stats.stats.totalCheckpoints > 0 && (
                <span className="nav-badge">{stats.stats.totalCheckpoints}</span>
              )}
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'routines' ? 'active' : ''}`}
              onClick={() => {
                setQuery('');
                setHarness('');
                setProjectSlug('');
                setOnlyCheckpointed(false);
                navigate({ view: 'routines', projectSlug: '' });
              }}
            >
              <CalendarClock size={16} />
              <span>Routines</span>
              {stats && (stats.stats.totalRoutines ?? 0) > 0 && (
                <span className="nav-badge">{stats.stats.totalRoutines}</span>
              )}
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'rooms' ? 'active' : ''}`}
              onClick={() => navigate({ view: 'rooms' })}
            >
              <Users size={16} />
              <span>Shared rooms</span>
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'relays' ? 'active' : ''}`}
              onClick={() => navigate({ view: 'relays' })}
            >
              <Repeat2 size={16} />
              <span>Relays</span>
              {stats && (stats.stats.totalRelays ?? 0) > 0 && (
                <span className="nav-badge">{stats.stats.totalRelays}</span>
              )}
            </button>
          </nav>

          {/* PROJECTS */}
          <div className="sidebar-section">
            <div className="sidebar-section-head">
              <span>Projects</span>
              <button
                type="button"
                className="sidebar-add-btn"
                onClick={() => setShowNewProject((v) => !v)}
                title="Create project"
                aria-label="Create project"
              >
                <Plus size={14} />
              </button>
            </div>

            {showNewProject && (
              <form className="new-project-inline" onSubmit={(e) => void handleCreateProject(e)}>
                <input
                  className="sidebar-input"
                  placeholder="Project name…"
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  autoFocus
                />
                <input
                  className="sidebar-input"
                  placeholder="Keyword match (optional)"
                  value={newProjHint}
                  onChange={(e) => setNewProjHint(e.target.value)}
                />
                <div className="new-project-btns">
                  <button
                    type="button"
                    className="btn-soft-xs"
                    onClick={() => setShowNewProject(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-violet-xs">
                    Add
                  </button>
                </div>
              </form>
            )}

            <div className="sidebar-projects">
              {projects.length === 0 ? (
                <button
                  type="button"
                  className="nav-item nav-item-muted"
                  onClick={() => setShowNewProject(true)}
                >
                  <Plus size={14} />
                  <span>Add a project…</span>
                </button>
              ) : (
                projects.map((p) => {
                  const isActive = activeNav === `project:${p.slug}`;
                  return (
                    <div
                      key={p.slug}
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setProjectSlug(p.slug);
                        setOnlyCheckpointed(false);
                        setQuery('');
                        navigate({ view: 'threads', projectSlug: p.slug, query: '' });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setProjectSlug(p.slug);
                          setOnlyCheckpointed(false);
                          navigate({ view: 'threads', projectSlug: p.slug, query: '' });
                        }
                      }}
                    >
                      <Folder size={15} />
                      <span className="nav-item-label">{p.name}</span>
                      {p.source === 'custom' && (
                        <button
                          type="button"
                          className="nav-delete-btn"
                          onClick={(e) => void handleDeleteProject(p.slug, p.name, e)}
                          title={`Remove ${p.name}`}
                          aria-label={`Remove ${p.name}`}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* SIDEBAR FOOTER */}
          <div className="sidebar-footer">
            <button
              type="button"
              className={`nav-item ${activeNav === 'connections' ? 'active' : ''}`}
              onClick={() => navigate({ view: 'connections' })}
            >
              <Plug size={16} />
              <span>Connections</span>
            </button>

            <button
              type="button"
              className={`nav-item ${activeNav === 'settings' ? 'active' : ''}`}
              onClick={() => navigate({ view: 'settings' })}
            >
              <Settings size={16} />
              <span>Settings</span>
            </button>

            <button
              type="button"
              className="indexed-status-btn"
              onClick={() => navigate({ view: 'connections' })}
              title={
                stats
                  ? `${stats.stats.totalThreads.toLocaleString()} threads · ${stats.stats.totalTurns.toLocaleString()} turns indexed on this Mac`
                  : 'Indexed locally'
              }
            >
              <span className="indexed-dot" />
              <span>Indexed locally</span>
            </button>
          </div>
        </aside>
      )}

      {/* MAIN COLUMN */}
      <div className="main-column">
        {/* TOP CHROME BAR */}
        <header className="top-chrome">
          <div className="top-chrome-left">
            {!sidebarOpen && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSidebarOpen(true)}
                title="Show sidebar"
                aria-label="Show sidebar"
              >
                <PanelLeft size={17} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              disabled={!canGoBack}
              onClick={goBack}
              title="Back"
              aria-label="Back"
            >
              <ArrowLeft size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!canGoForward}
              onClick={goForward}
              title="Forward"
              aria-label="Forward"
            >
              <ArrowRight size={16} />
            </button>
            {currentRoute.view === 'home' && <span className="chrome-page-label">Home</span>}
          </div>

          {currentRoute.view !== 'home' && (
            <div className="top-search-pill">
              <Search size={15} className="top-search-icon" />
              <input
                ref={topSearchRef}
                className="top-search-input"
                placeholder="Search all apps…"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  if (
                    currentRoute.view !== 'threads' &&
                    currentRoute.view !== 'checkpoints' &&
                    currentRoute.view !== 'routines'
                  ) {
                    navigate({ view: 'threads', query: val });
                  }
                }}
              />
              {query ? (
                <button
                  type="button"
                  className="top-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              ) : (
                <span className="kbd-pill">⌘K</span>
              )}
            </div>
          )}

          <div className="top-chrome-right">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              aria-label="Toggle theme"
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
              aria-label="Toggle sidebar"
            >
              <PanelLeft size={17} />
            </button>
          </div>
        </header>

        {/* ROUTE VIEWPORT */}
        <main className="view-viewport">
          {currentRoute.view === 'home' && (
            <HomeView
              homeFeed={homeFeed}
              stats={stats}
              onSearchSubmit={(q) => {
                setQuery(q);
                setProjectSlug('');
                setOnlyCheckpointed(false);
                navigate({ view: 'threads', projectSlug: '', query: q });
              }}
              onOpenThread={handleOpenThread}
              onOpenRoom={(slug) => navigate({ view: 'rooms', roomSlug: slug })}
              onOpenNewRoom={() => {
                setAutoOpenNewRoom(true);
                navigate({ view: 'rooms' });
              }}
              onOpenAllThreads={() => {
                setQuery('');
                setProjectSlug('');
                setOnlyCheckpointed(false);
                navigate({ view: 'threads', projectSlug: '', query: '' });
              }}
              onOpenProject={(slug) => {
                setQuery('');
                setProjectSlug(slug);
                setOnlyCheckpointed(false);
                navigate({ view: 'threads', projectSlug: slug, query: '' });
              }}
              onFilterHarness={(harnessId, preferCheckpoints) => {
                setQuery('');
                setProjectSlug('');
                setHarness(harnessId);
                if (preferCheckpoints) {
                  setOnlyCheckpointed(true);
                  navigate({ view: 'checkpoints', projectSlug: '' });
                } else {
                  setOnlyCheckpointed(false);
                  navigate({ view: 'threads', projectSlug: '', query: '' });
                }
              }}
              onOpenConnections={() => navigate({ view: 'connections' })}
              onCopyText={(label, txt) => void copyText(label, txt)}
              onContinueThread={(tid) => void handleContinueThread(tid)}
            />
          )}

          {(currentRoute.view === 'threads' ||
            currentRoute.view === 'checkpoints' ||
            currentRoute.view === 'routines') && (
            <SearchThreadsView
              heading={searchHeading}
              viewMode={listViewMode}
              query={query}
              harness={harness}
              projectSlug={projectSlug}
              timeRange={timeRange}
              onlyCheckpointed={onlyCheckpointed}
              sortMode={sortMode}
              projects={projects}
              hits={hits}
              loading={loadingHits}
              selectedId={selectedHitId}
              previewDetail={previewDetail}
              onChangeHarness={setHarness}
              onChangeProject={setProjectSlug}
              onChangeTimeRange={setTimeRange}
              onToggleCheckpointed={() => setOnlyCheckpointed((v) => !v)}
              onChangeSort={setSortMode}
              onSelectHit={setSelectedHitId}
              onOpenFullThread={(tid, preferredTab) =>
                handleOpenThread(
                  tid,
                  preferredTab ?? (currentRoute.view === 'checkpoints' ? 'overview' : 'conversation'),
                )
              }
              onContinueThread={(tid) => void handleContinueThread(tid)}
            />
          )}

          {currentRoute.view === 'thread-detail' && activeDetail && (
            <ThreadDetailView
              detail={activeDetail}
              initialTab={currentRoute.initialTab}
              projects={projects}
              onBackToList={() => {
                if (canGoBack) goBack();
                else navigate({ view: 'threads' });
              }}
              onSelectThread={handleOpenThread}
              onContinueIn={() => setContinueModalDetail(activeDetail)}
              onOpenNative={(tid) => void handleOpenNative(tid)}
              onAssignProject={(tid, ws) => void handleAssignProject(tid, ws)}
              onCopyText={(label, txt) => void copyText(label, txt)}
            />
          )}

          {currentRoute.view === 'rooms' && (
            <RoomsView
              theme={theme}
              initialSlug={currentRoute.roomSlug ?? null}
              autoOpenNewForm={autoOpenNewRoom}
              projects={projects}
              showToast={showToast}
              onOpenConsensusThread={handleOpenThread}
              onContinueConsensus={(tid) => void handleContinueThread(tid)}
              onRoomsChanged={() => void fetchHome()}
            />
          )}

          {currentRoute.view === 'relays' && (
            <RelaysView
              theme={theme}
              projects={projects}
              showToast={showToast}
              onOpenSignoffThread={handleOpenThread}
              onContinueSignoff={(tid) => void handleContinueThread(tid)}
              onRelaysChanged={() => {
                void fetchStats();
                void fetchHome();
              }}
            />
          )}

          {currentRoute.view === 'connections' && (
            <ConnectionsView
              stats={stats}
              onRescan={() => void handleRescan()}
              onCopy={(label, txt) => void copyText(label, txt)}
            />
          )}

          {currentRoute.view === 'settings' && (
            <SettingsView
              theme={theme}
              stats={stats}
              onChangeTheme={setTheme}
              onRescan={() => void handleRescan()}
            />
          )}
        </main>
      </div>

      {/* CONTINUE IN... HANDOFF MODAL */}
      {continueModalDetail && (
        <ContinueInModal
          detail={continueModalDetail}
          onClose={() => setContinueModalDetail(null)}
          onCopied={(msg) => showToast(msg)}
        />
      )}

      {/* TOAST */}
      {toast && (
        <div className="toast">
          <img src="/brand/braid-mark.svg" alt="" className="spiro-inline" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
