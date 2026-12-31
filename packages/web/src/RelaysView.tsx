import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertCircle,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookmarkCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FolderGit2,
  Link2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Radio,
  Search,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { getHarnessMeta, HarnessIcon } from './components/HarnessIcon';
import type {
  CliRunnerDto,
  ProjectDto,
  RelayDetailDto,
  RelayDto,
  RelayStageDto,
  RelayStageRoleDto,
  SearchHit,
} from './types';
import { formatDateTime, formatFullTimestamp } from './utils';

interface DraftStage {
  name: string;
  harness: string;
  role: RelayStageRoleDto;
  access: 'write' | 'read-only';
  runOnce: boolean;
  instructions: string;
  threadId?: string | null;
  threadTitle?: string | null;
  threadHarness?: string | null;
  resumeSession?: boolean;
}

interface PickableThread {
  id: string;
  title: string;
  harness: string;
  updatedAt: string;
  turnCount: number;
  hasCheckpoint: boolean;
  projectPath: string | null;
}

const PRESET_TEMPLATES: Array<{ id: string; label: string; stages: DraftStage[] }> = [
  {
    id: 'build-review',
    label: 'Build → PR Review',
    stages: [
      {
        name: 'Builder & Tests',
        harness: 'claude-code',
        role: 'builder',
        access: 'write',
        runOnce: false,
        instructions: '',
      },
      {
        name: 'PR Reviewer',
        harness: 'antigravity',
        role: 'reviewer',
        access: 'read-only',
        runOnce: false,
        instructions: '',
      },
    ],
  },
  {
    id: 'full-release',
    label: 'Full Release Pipeline',
    stages: [
      {
        name: 'Architect',
        harness: 'antigravity',
        role: 'architect',
        access: 'read-only',
        runOnce: true,
        instructions: '',
      },
      {
        name: 'Builder',
        harness: 'claude-code',
        role: 'builder',
        access: 'write',
        runOnce: false,
        instructions: '',
      },
      {
        name: 'QA & Edge Tests',
        harness: 'codex',
        role: 'tester',
        access: 'write',
        runOnce: false,
        instructions: '',
      },
      {
        name: 'Release Sign-off',
        harness: 'antigravity',
        role: 'reviewer',
        access: 'read-only',
        runOnce: false,
        instructions: '',
      },
    ],
  },
  {
    id: 'build-test-review',
    label: 'Build → Test → Review',
    stages: [
      {
        name: 'Builder',
        harness: 'claude-code',
        role: 'builder',
        access: 'write',
        runOnce: false,
        instructions: '',
      },
      {
        name: 'Tester',
        harness: 'cursor',
        role: 'tester',
        access: 'write',
        runOnce: false,
        instructions: '',
      },
      {
        name: 'PR Sign-off',
        harness: 'antigravity',
        role: 'reviewer',
        access: 'read-only',
        runOnce: false,
        instructions: '',
      },
    ],
  },
];

function repoBasename(repoPath: string): string {
  const parts = repoPath.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || repoPath;
}

function formatDuration(ms: number | null): string {
  if (!ms || ms < 0) return '';
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

interface RelaysViewProps {
  theme: 'light' | 'dark';
  projects: ProjectDto[];
  showToast: (msg: string) => void;
  onOpenSignoffThread: (threadId: string) => void;
  onContinueSignoff: (threadId: string) => void;
  onRelaysChanged?: () => void;
}

export function RelaysView({
  theme,
  projects,
  showToast,
  onOpenSignoffThread,
  onContinueSignoff,
  onRelaysChanged,
}: RelaysViewProps) {
  const [relays, setRelays] = useState<RelayDto[]>([]);
  const [runners, setRunners] = useState<CliRunnerDto[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detail, setDetail] = useState<RelayDetailDto | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);

  // New Relay form state
  const [newTitle, setNewTitle] = useState('');
  const [newRepoPath, setNewRepoPath] = useState('');
  const [newObjective, setNewObjective] = useState('');
  const [newVerifyCmd, setNewVerifyCmd] = useState('');
  const [newWorkspace, setNewWorkspace] = useState('');
  const [newMaxCycles, setNewMaxCycles] = useState(5);
  const [newListenCp, setNewListenCp] = useState(true);
  const [newAutoCp, setNewAutoCp] = useState(true);
  const [draftStages, setDraftStages] = useState<DraftStage[]>(PRESET_TEMPLATES[0].stages);

  // Active room controls
  const [steerText, setSteerText] = useState('');
  const [sendingSteer, setSendingSteer] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expandedOutputs, setExpandedOutputs] = useState<Record<number, boolean>>({});
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevTurnCountRef = useRef<number>(0);

  // Thread picker modal state (works for both New Relay draft stages and active Relay stages)
  const [pickerTarget, setPickerTarget] = useState<{
    mode: 'draft' | 'active';
    stageIndex: number;
    stageName: string;
    stageHarness: string;
  } | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerScope, setPickerScope] = useState<'harness' | 'all'>('harness');
  const [pickerThreads, setPickerThreads] = useState<PickableThread[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  const fetchPickerThreads = useCallback(
    async (query: string, harnessFilter: string | null) => {
      setPickerLoading(true);
      try {
        if (query.trim()) {
          const params = new URLSearchParams({ q: query.trim(), limit: '25' });
          if (harnessFilter) params.set('harness', harnessFilter);
          const res = await fetch(`/api/search?${params.toString()}`);
          if (res.ok) {
            const data = (await res.json()) as { hits: SearchHit[] };
            setPickerThreads(
              data.hits.map((h) => ({
                id: h.threadId,
                title: h.title,
                harness: h.harness,
                updatedAt: h.updatedAt,
                turnCount: h.turnCount,
                hasCheckpoint: h.hasCheckpoint,
                projectPath: h.projectPath,
              })),
            );
          }
        } else {
          const params = new URLSearchParams({ limit: '25' });
          if (harnessFilter) params.set('harness', harnessFilter);
          const res = await fetch(`/api/threads?${params.toString()}`);
          if (res.ok) {
            const data = (await res.json()) as { threads: PickableThread[] };
            setPickerThreads(
              data.threads.map((t) => ({
                id: t.id,
                title: t.title,
                harness: t.harness,
                updatedAt: t.updatedAt,
                turnCount: t.turnCount,
                hasCheckpoint: t.hasCheckpoint,
                projectPath: t.projectPath,
              })),
            );
          }
        }
      } finally {
        setPickerLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!pickerTarget) return;
    const harnessFilter = pickerScope === 'harness' ? pickerTarget.stageHarness : null;
    const timer = setTimeout(() => {
      void fetchPickerThreads(pickerQuery, harnessFilter);
    }, pickerQuery ? 180 : 0);
    return () => clearTimeout(timer);
  }, [pickerTarget, pickerQuery, pickerScope, fetchPickerThreads]);

  const openThreadPicker = (
    mode: 'draft' | 'active',
    stageIndex: number,
    stageName: string,
    stageHarness: string,
  ) => {
    setPickerQuery('');
    setPickerScope('harness');
    setPickerTarget({ mode, stageIndex, stageName, stageHarness });
  };

  const handleSelectPickedThread = async (thread: PickableThread) => {
    if (!pickerTarget) return;
    const canResume = thread.harness === pickerTarget.stageHarness;

    if (pickerTarget.mode === 'draft') {
      updateDraftStage(pickerTarget.stageIndex, {
        threadId: thread.id,
        threadTitle: thread.title,
        threadHarness: thread.harness,
        resumeSession: canResume,
      });
      if (!newRepoPath.trim() && thread.projectPath) {
        setNewRepoPath(thread.projectPath);
        showToast(`Linked "${thread.title}" & filled repo path`);
      } else {
        showToast(`Linked "${thread.title}" to ${pickerTarget.stageName}`);
      }
      setPickerTarget(null);
      return;
    }

    if (detail) {
      const nextStages = detail.relay.stages.map((s, idx) =>
        idx === pickerTarget.stageIndex
          ? {
              ...s,
              threadId: thread.id,
              threadTitle: thread.title,
              threadHarness: thread.harness,
              resumeSession: canResume,
            }
          : s,
      );
      const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stages: nextStages }),
      });
      if (res.ok) {
        showToast(`Linked "${thread.title}" to ${pickerTarget.stageName}`);
        await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
      }
    }
    setPickerTarget(null);
  };

  const handleUpdateActiveStageLink = async (
    stageIndex: number,
    patch: Partial<Pick<RelayStageDto, 'threadId' | 'threadTitle' | 'threadHarness' | 'resumeSession'>>,
  ) => {
    if (!detail) return;
    const nextStages = detail.relay.stages.map((s, idx) =>
      idx === stageIndex ? { ...s, ...patch } : s,
    );
    const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stages: nextStages }),
    });
    if (res.ok) {
      await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
    }
  };

  const fetchRunners = useCallback(async () => {
    const res = await fetch('/api/runners');
    if (res.ok) {
      const data = (await res.json()) as { runners: CliRunnerDto[] };
      setRunners(data.runners);
    }
  }, []);

  const fetchRelays = useCallback(async () => {
    const res = await fetch('/api/relays');
    if (res.ok) {
      const data = (await res.json()) as { relays: RelayDto[] };
      setRelays(data.relays);
      if (data.relays.length > 0 && !selectedSlug) {
        setSelectedSlug(data.relays[0].slug);
      }
    }
  }, [selectedSlug]);

  const fetchRelayDetail = useCallback(async (slug: string) => {
    const res = await fetch(`/api/relays/${encodeURIComponent(slug)}`);
    if (res.ok) {
      setDetail((await res.json()) as RelayDetailDto);
    }
  }, []);

  useEffect(() => {
    void fetchRunners();
    void fetchRelays();
  }, [fetchRunners, fetchRelays]);

  useEffect(() => {
    if (selectedSlug) {
      prevTurnCountRef.current = 0;
      setMenuOpen(false);
      setDismissedError(null);
      void fetchRelayDetail(selectedSlug);
    }
  }, [selectedSlug, fetchRelayDetail]);

  const isRunning = Boolean(detail?.runState?.running || detail?.relay.status === 'running');
  useEffect(() => {
    if (!selectedSlug) return;
    const intervalMs = isRunning ? 1500 : 5000;
    const timer = setInterval(() => {
      void fetchRelayDetail(selectedSlug);
      void fetchRelays();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [selectedSlug, isRunning, fetchRelayDetail, fetchRelays]);

  useEffect(() => {
    const count = detail?.turns.length ?? 0;
    if (count > prevTurnCountRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    prevTurnCountRef.current = count;
  }, [detail?.turns.length, detail?.relay.id]);

  const applyTemplate = (tpl: (typeof PRESET_TEMPLATES)[number]) => {
    const availableIds = new Set(runners.filter((r) => r.available).map((r) => r.id));
    const fallbackRunner = runners.find((r) => r.available)?.id ?? 'claude-code';
    setDraftStages(
      tpl.stages.map((s) => ({
        ...s,
        harness: availableIds.size > 0 && !availableIds.has(s.harness as CliRunnerDto['id']) ? fallbackRunner : s.harness,
      })),
    );
  };

  const updateDraftStage = (index: number, patch: Partial<DraftStage>) => {
    setDraftStages((prev) =>
      prev.map((s, i) => {
        if (i !== index) return s;
        const next = { ...s, ...patch };
        if (patch.role && patch.access === undefined) {
          next.access = patch.role === 'reviewer' || patch.role === 'architect' ? 'read-only' : 'write';
        }
        return next;
      }),
    );
  };

  const addDraftStage = () => {
    const fallbackHarness = runners.find((r) => r.available)?.id ?? 'antigravity';
    setDraftStages((prev) => [
      ...prev,
      {
        name: `Stage ${prev.length + 1}`,
        harness: fallbackHarness,
        role: 'reviewer',
        access: 'read-only',
        runOnce: false,
        instructions: '',
      },
    ]);
  };

  const removeDraftStage = (index: number) => {
    setDraftStages((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const handleCreateRelay = async (e: React.FormEvent, autoStart = false) => {
    e.preventDefault();
    if (!newTitle.trim() || !newRepoPath.trim()) {
      showToast('Enter a title and repository path');
      return;
    }

    const res = await fetch('/api/relays', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: newTitle.trim(),
        repoPath: newRepoPath.trim(),
        objective: newObjective.trim() || newTitle.trim(),
        verifyCommand: newVerifyCmd.trim(),
        workspace: newWorkspace || 'default',
        maxCycles: newMaxCycles,
        listenForCheckpoints: newListenCp,
        autoCheckpointOnApprove: newAutoCp,
        stages: draftStages.map((s, idx) => ({
          order: idx,
          name: s.name.trim() || `Stage ${idx + 1}`,
          harness: s.harness,
          role: s.role,
          access: s.access,
          runOnce: s.runOnce,
          instructions: s.instructions.trim(),
          threadId: s.threadId ?? null,
          threadTitle: s.threadTitle ?? null,
          threadHarness: s.threadHarness ?? null,
          resumeSession: s.resumeSession,
        })),
      }),
    });

    const data = (await res.json()) as { relay?: RelayDto; error?: string };
    if (!res.ok || !data.relay) {
      showToast(data.error ?? 'Failed to create relay');
      return;
    }

    const created = data.relay;
    setNewTitle('');
    setNewObjective('');
    setNewVerifyCmd('');
    setShowNewForm(false);
    setSelectedSlug(created.slug);

    if (autoStart) {
      const startRes = await fetch(`/api/relays/${encodeURIComponent(created.slug)}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const startData = (await startRes.json()) as { error?: string };
      if (startRes.ok) {
        showToast(`Started relay://${created.slug}`);
      } else {
        showToast(startData.error ?? 'Created relay, but failed to start');
      }
    } else {
      showToast(`Created relay://${created.slug}`);
    }

    await Promise.all([fetchRelays(), fetchRelayDetail(created.slug)]);
    onRelaysChanged?.();
  };

  const handleStartOrResume = async (opts: { singleStage?: boolean; resetCycles?: boolean } = {}) => {
    if (!detail) return;
    const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    const data = (await res.json()) as { error?: string };
    if (res.ok) {
      showToast(opts.singleStage ? 'Running next stage…' : 'Relay started');
      await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
    } else {
      showToast(data.error ?? 'Failed to start relay');
    }
  };

  const handlePause = async () => {
    if (!detail) return;
    await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}/pause`, { method: 'POST' });
    showToast('Relay paused');
    await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
  };

  const handleStop = async () => {
    if (!detail) return;
    await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}/stop`, { method: 'POST' });
    showToast('Relay stopped');
    await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
  };

  const handleToggleListen = async () => {
    if (!detail) return;
    const nextVal = !detail.relay.listenForCheckpoints;
    const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listenForCheckpoints: nextVal }),
    });
    if (res.ok) {
      showToast(
        nextVal
          ? 'Checkpoint listener enabled (auto-triggers next stage on checkpoint)'
          : 'Checkpoint listener paused',
      );
      await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
    }
  };

  const handleSteer = async (e?: React.FormEvent, triggerNext = false) => {
    e?.preventDefault();
    if (!detail || !steerText.trim() || sendingSteer) return;
    setSendingSteer(true);
    try {
      const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}/steer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorHarness: 'user',
          kind: 'steer',
          content: steerText.trim(),
          triggerNext,
        }),
      });
      if (res.ok) {
        setSteerText('');
        showToast(
          triggerNext
            ? 'Steering note sent & relay resumed'
            : isRunning
              ? 'Steering note queued for the next stage'
              : 'Steering note posted to relay',
        );
        await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
      }
    } finally {
      setSendingSteer(false);
    }
  };

  const handlePromoteCheckpoint = async () => {
    if (!detail) return;
    const res = await fetch(`/api/relays/${encodeURIComponent(detail.relay.slug)}/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { braidUri?: string; error?: string };
    if (res.ok) {
      showToast(`Saved Sign-off Checkpoint (${data.braidUri})`);
      await Promise.all([fetchRelayDetail(detail.relay.slug), fetchRelays()]);
      onRelaysChanged?.();
    } else {
      showToast(data.error ?? 'Failed to save sign-off checkpoint');
    }
  };

  const handleDeleteRelay = async () => {
    if (!detail) return;
    const confirmed = window.confirm(
      `Delete relay "${detail.relay.title}" (${detail.relay.relayUri}) and all ${detail.turns.length} logged turns?`,
    );
    if (!confirmed) return;

    const slugToDelete = detail.relay.slug;
    const res = await fetch(`/api/relays/${encodeURIComponent(slugToDelete)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      showToast(`Deleted relay://${slugToDelete}`);
      setDetail(null);
      const remaining = relays.filter((r) => r.slug !== slugToDelete);
      setRelays(remaining);
      setSelectedSlug(remaining.length > 0 ? remaining[0].slug : null);
      onRelaysChanged?.();
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${label}`);
    } catch {
      showToast('Clipboard permission denied');
    }
  };

  const statusBadgeInfo = (status: RelayDto['status'], cycle: number, maxCycles: number) => {
    if (status === 'running') return { cls: 'is-live', label: `Running · C${cycle}/${maxCycles}` };
    if (status === 'approved') return { cls: 'is-done', label: 'Approved' };
    if (status === 'paused') return { cls: 'is-warn', label: `Paused · C${cycle}/${maxCycles}` };
    if (status === 'max_cycles') return { cls: 'is-warn', label: 'Max cycles' };
    if (status === 'error') return { cls: 'is-error', label: 'Error' };
    if (status === 'stopped') return { cls: 'is-open', label: 'Stopped' };
    return { cls: 'is-open', label: 'Ready' };
  };

  return (
    <div className="rooms-shell">
      {/* Header matching Shared rooms / Checkpoints */}
      <div className="rooms-view-header">
        <div className="search-title-row">
          <h1 className="page-h1">Relays</h1>
          <span className="match-count">
            {relays.length} {relays.length === 1 ? 'relay' : 'relays'}
          </span>
        </div>
        <button type="button" className="btn-violet btn-sm" onClick={() => setShowNewForm((v) => !v)}>
          <Plus size={14} />
          New relay
        </button>
      </div>

      {/* Inline New Relay Creator */}
      {showNewForm && (
        <form className="new-room-banner relay-creator-banner" onSubmit={(e) => void handleCreateRelay(e, false)}>
          <div className="relay-preset-row">
            <span className="auto-debate-label">TEMPLATES</span>
            {PRESET_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="runner-chip"
                onClick={() => applyTemplate(tpl)}
              >
                {tpl.label}
              </button>
            ))}
          </div>

          <div className="relay-creator-grid">
            <input
              className="modal-input"
              placeholder="Relay title (e.g. ShipWeaver Shipping Zones Feature)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
            <input
              className="modal-input"
              placeholder="Local repository path (e.g. /Users/you/projects/my-app)"
              value={newRepoPath}
              onChange={(e) => setNewRepoPath(e.target.value)}
            />
          </div>

          <textarea
            className="modal-textarea"
            rows={2}
            placeholder="Objective & Definition of Done (e.g. Architect, build, test, and fix until production-ready with 100% test coverage and zero lint errors)…"
            value={newObjective}
            onChange={(e) => setNewObjective(e.target.value)}
            style={{ maxWidth: 860 }}
          />

          <div className="relay-creator-grid">
            <input
              className="modal-input"
              placeholder="Verification command (optional, e.g. npm test && npm run typecheck)"
              value={newVerifyCmd}
              onChange={(e) => setNewVerifyCmd(e.target.value)}
            />
            <div className="relay-inline-options">
              <select
                className="filter-select"
                value={newMaxCycles}
                onChange={(e) => setNewMaxCycles(Number(e.target.value))}
                aria-label="Maximum relay cycles"
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                  <option key={n} value={n}>
                    Max {n} {n === 1 ? 'cycle' : 'cycles'}
                  </option>
                ))}
              </select>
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
            </div>
          </div>

          {/* Dynamic N-Stage Pipeline Builder */}
          <div className="relay-stages-editor">
            <div className="relay-stages-head">
              <span className="auto-debate-label">ORDERED STAGES ({draftStages.length})</span>
              <button type="button" className="link-btn-subtle" onClick={addDraftStage}>
                + Add stage
              </button>
            </div>
            {draftStages.map((stage, idx) => (
              <div key={idx} className="relay-stage-block">
                <div className="relay-stage-row">
                  <span className="relay-stage-num">{idx + 1}</span>
                  <input
                    className="modal-input relay-stage-name-input"
                    value={stage.name}
                    onChange={(e) => updateDraftStage(idx, { name: e.target.value })}
                    placeholder="Stage name"
                  />
                  <select
                    className="filter-select"
                    value={stage.harness}
                    onChange={(e) =>
                      updateDraftStage(idx, {
                        harness: e.target.value,
                        resumeSession:
                          stage.threadId && stage.threadHarness === e.target.value ? true : false,
                      })
                    }
                  >
                    {(runners.length > 0
                      ? runners
                      : [
                          { id: 'claude-code', label: 'Claude (CLI)', available: true },
                          { id: 'antigravity', label: 'Antigravity (CLI)', available: true },
                          { id: 'codex', label: 'ChatGPT / Codex (CLI)', available: true },
                          { id: 'cursor', label: 'Cursor (CLI)', available: true },
                        ]
                    ).map((r) => (
                      <option key={r.id} value={r.id} disabled={!r.available}>
                        {r.label}
                        {!r.available ? ' (not installed)' : ''}
                      </option>
                    ))}
                  </select>
                  <select
                    className="filter-select"
                    value={stage.role}
                    onChange={(e) =>
                      updateDraftStage(idx, { role: e.target.value as RelayStageRoleDto })
                    }
                  >
                    <option value="architect">Architect</option>
                    <option value="builder">Builder</option>
                    <option value="tester">Tester</option>
                    <option value="reviewer">Reviewer (Sign-off)</option>
                    <option value="custom">Custom</option>
                  </select>
                  <button
                    type="button"
                    className={`relay-access-pill ${stage.access === 'write' ? 'is-write' : 'is-ro'}`}
                    onClick={() =>
                      updateDraftStage(idx, {
                        access: stage.access === 'write' ? 'read-only' : 'write',
                      })
                    }
                    title="Toggle Write vs Read-only repo permissions"
                  >
                    {stage.access === 'write' ? 'Write' : 'Read-only'}
                  </button>
                  <label className="auto-synth-check" title="Run this stage on Cycle 1 only (great for Architect)">
                    <input
                      type="checkbox"
                      checked={stage.runOnce}
                      onChange={(e) => updateDraftStage(idx, { runOnce: e.target.checked })}
                    />
                    <span>Cycle 1 only</span>
                  </label>
                  {draftStages.length > 1 && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeDraftStage(idx)}
                      title="Remove stage"
                      aria-label="Remove stage"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                <div className="relay-stage-link-row">
                  {stage.threadId ? (
                    <div className="relay-linked-pill">
                      <Link2 size={12} />
                      <HarnessIcon harness={stage.threadHarness || stage.harness} size={13} />
                      <span className="relay-linked-title" title={stage.threadTitle || stage.threadId}>
                        {stage.threadTitle || stage.threadId}
                      </span>
                      {stage.threadHarness === stage.harness && (
                        <button
                          type="button"
                          className={`relay-resume-chip ${stage.resumeSession !== false ? 'is-on' : ''}`}
                          onClick={() =>
                            updateDraftStage(idx, {
                              resumeSession: stage.resumeSession === false,
                            })
                          }
                          title={
                            stage.resumeSession !== false
                              ? 'Will resume this native CLI thread (with automatic fallback to context brief). Click to switch to Context-only.'
                              : 'Context-only: injects this thread brief without modifying the original thread. Click to enable native Resume.'
                          }
                        >
                          {stage.resumeSession !== false ? 'Resume' : 'Context only'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="relay-linked-clear"
                        onClick={() => openThreadPicker('draft', idx, stage.name, stage.harness)}
                        title="Change linked thread"
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        className="relay-linked-clear"
                        onClick={() =>
                          updateDraftStage(idx, {
                            threadId: null,
                            threadTitle: null,
                            threadHarness: null,
                            resumeSession: false,
                          })
                        }
                        aria-label="Unlink thread"
                        title="Unlink thread"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="relay-link-btn"
                      onClick={() => openThreadPicker('draft', idx, stage.name, stage.harness)}
                    >
                      <Link2 size={12} />
                      <span>Link existing thread (optional)</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="new-room-footer" style={{ maxWidth: 860 }}>
            <label className="auto-synth-check">
              <input
                type="checkbox"
                checked={newListenCp}
                onChange={(e) => setNewListenCp(e.target.checked)}
              />
              <span>Listen for MCP checkpoints (Hybrid mode)</span>
            </label>
            <label className="auto-synth-check">
              <input
                type="checkbox"
                checked={newAutoCp}
                onChange={(e) => setNewAutoCp(e.target.checked)}
              />
              <span>Auto-checkpoint on sign-off</span>
            </label>

            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <button type="button" className="btn-soft" onClick={() => setShowNewForm(false)}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn-outline"
                disabled={!newTitle.trim() || !newRepoPath.trim()}
              >
                Create relay
              </button>
              <button
                type="button"
                className="btn-violet"
                disabled={!newTitle.trim() || !newRepoPath.trim()}
                onClick={(e) => void handleCreateRelay(e, true)}
              >
                <Play size={13} />
                Create &amp; start relay
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Left-Right Split: Relays List (Left) + Live Pipeline Workspace (Right) */}
      <div className="rooms-split-grid">
        <aside className="rooms-list-col" aria-label="Relays list">
          {relays.length === 0 ? (
            <div className="empty-center" style={{ padding: '44px 16px' }}>
              <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
              <strong>No relays yet</strong>
              <p>
                Chain Claude Code, Antigravity, Codex, and Cursor into an autonomous Design → Build
                → Test → Review loop until signed off.
              </p>
            </div>
          ) : (
            relays.map((r) => {
              const isSelected = selectedSlug === r.slug;
              const liveStatus = r.runState?.running ? 'running' : r.status;
              const badge = statusBadgeInfo(liveStatus, r.currentCycle, r.maxCycles);

              return (
                <button
                  key={r.id}
                  type="button"
                  className={`room-list-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedSlug(r.slug)}
                >
                  <div className="room-list-meta">
                    <span className={`room-list-status ${badge.cls}`}>
                      {liveStatus === 'running' ? (
                        <span className="live-dot-sm" />
                      ) : liveStatus === 'approved' ? (
                        <CheckCircle2 size={12} />
                      ) : (
                        <span className="open-dot-sm" />
                      )}
                      {badge.label}
                    </span>
                    <span className="dot-sep">·</span>
                    <span>
                      {r.turnCount} {r.turnCount === 1 ? 'turn' : 'turns'}
                    </span>
                    <span className="room-list-time" title={formatFullTimestamp(r.updatedAt)}>
                      {formatDateTime(r.updatedAt)}
                    </span>
                  </div>

                  <div className="room-list-title">{r.title}</div>
                  <div className="relay-list-repo">
                    <FolderGit2 size={12} />
                    <span>{repoBasename(r.repoPath)}</span>
                  </div>

                  <div className="room-list-participants">
                    {r.stages.slice(0, 4).map((st, i) => (
                      <React.Fragment key={st.id}>
                        {i > 0 && <span className="relay-mini-arrow">→</span>}
                        <span className="room-list-participant-chip">
                          <HarnessIcon harness={st.harness} size={13} />
                          <span>{getHarnessMeta(st.harness).shortLabel}</span>
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        {/* Right Column: Active Relay Workspace */}
        <section className="rooms-detail-col">
          {!detail ? (
            <div className="empty-center" style={{ padding: 64 }}>
              <img
                src={theme === 'dark' ? '/brand/braid-mark-badge-dark.svg' : '/brand/braid-mark-badge.svg'}
                alt="Braid Relays"
                className="empty-brand-badge"
              />
              <strong style={{ fontSize: 17 }}>
                {relays.length > 0 ? 'Select a relay to inspect' : 'Launch an Autonomous Relay'}
              </strong>
              <p style={{ maxWidth: 460 }}>
                Hand the baton automatically between Claude Code, Antigravity, Codex, and Cursor —
                building, testing, reviewing, and fixing in your repo until production sign-off,
                with live barge-in steering anytime.
              </p>
              {relays.length === 0 && (
                <button type="button" className="btn-violet" onClick={() => setShowNewForm(true)}>
                  <Plus size={15} />
                  Create first relay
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
                      Relays / {repoBasename(detail.relay.repoPath)}
                    </span>
                  </div>

                  {/* Header + Primary Actions */}
                  <div className="detail-top-row">
                    <div className="detail-top-left">
                      <h1 className="page-h1">{detail.relay.title}</h1>
                      <p className="room-topic-sub">{detail.relay.objective}</p>
                      <div className="relay-meta-pills">
                        <span className="relay-meta-pill" title={detail.relay.repoPath}>
                          <FolderGit2 size={12} />
                          <code>{detail.relay.repoPath}</code>
                        </span>
                        {detail.relay.verifyCommand && (
                          <span className="relay-meta-pill" title="Automated verification gate">
                            <Terminal size={12} />
                            <code>{detail.relay.verifyCommand}</code>
                          </span>
                        )}
                        <button
                          type="button"
                          className={`relay-listen-pill ${detail.relay.listenForCheckpoints ? 'active' : ''}`}
                          onClick={() => void handleToggleListen()}
                          title="Auto-trigger next stage whenever any harness checkpoints work in this repo"
                        >
                          <Radio size={12} />
                          <span>
                            {detail.relay.listenForCheckpoints
                              ? 'Listening for checkpoints'
                              : 'Checkpoint listener off'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="detail-top-actions">
                      {isRunning ? (
                        <>
                          <span className="room-live-pill">
                            <img
                              src="/brand/braid-mark.svg"
                              alt=""
                              className="spiro-inline spiro-spin-slow"
                            />
                            {detail.runState?.phase === 'verifying'
                              ? 'Verifying'
                              : `Cycle ${detail.runState?.currentCycle ?? detail.relay.currentCycle}/${detail.relay.maxCycles}`}
                          </span>
                          <button type="button" className="btn-outline" onClick={() => void handlePause()}>
                            <Pause size={14} />
                            Pause
                          </button>
                          <button type="button" className="btn-soft" onClick={() => void handleStop()} title="Stop relay">
                            <Square size={13} />
                          </button>
                        </>
                      ) : detail.relay.status === 'approved' ? (
                        <>
                          <span className="room-completed-pill">
                            <ShieldCheck size={16} />
                            Approved
                          </span>
                          {detail.relay.signoffThreadId ? (
                            <button
                              type="button"
                              className="btn-violet"
                              onClick={() => onContinueSignoff(detail.relay.signoffThreadId!)}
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
                              Save sign-off
                            </button>
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn-violet"
                          onClick={() => void handleStartOrResume()}
                        >
                          <Play size={14} />
                          {detail.relay.status === 'paused'
                            ? 'Resume relay'
                            : detail.relay.turnCount > 0
                              ? 'Run next cycle'
                              : 'Start relay'}
                        </button>
                      )}

                      <div className="popover-anchor">
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setMenuOpen((v) => !v)}
                          aria-label="Relay actions"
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
                                void copyText(
                                  `Read Braid relay ${detail.relay.relayUri} using read_relay, review the latest turn and repo state, and post your steering note or findings using post_to_relay (set trigger_next: true to hand the baton immediately).`,
                                  'MCP barge-in prompt',
                                );
                              }}
                            >
                              <Copy size={14} />
                              <span>Copy MCP Barge-in Prompt</span>
                            </button>
                            {!isRunning && (
                              <button
                                type="button"
                                className="popover-item"
                                onClick={() => {
                                  setMenuOpen(false);
                                  void handleStartOrResume({ singleStage: true });
                                }}
                              >
                                <Play size={14} />
                                <span>Step 1 stage only</span>
                              </button>
                            )}
                            {!isRunning && detail.relay.status === 'approved' && (
                              <button
                                type="button"
                                className="popover-item"
                                onClick={() => {
                                  setMenuOpen(false);
                                  void handleStartOrResume();
                                }}
                              >
                                <Play size={14} />
                                <span>Run another cycle</span>
                              </button>
                            )}
                            {detail.turns.length > 0 && (
                              <button
                                type="button"
                                className="popover-item"
                                onClick={() => {
                                  setMenuOpen(false);
                                  void handlePromoteCheckpoint();
                                }}
                              >
                                <BookmarkCheck size={14} />
                                <span>Save Sign-off Checkpoint</span>
                              </button>
                            )}
                            {detail.relay.signoffThreadId && (
                              <button
                                type="button"
                                className="popover-item"
                                onClick={() => {
                                  setMenuOpen(false);
                                  onOpenSignoffThread(detail.relay.signoffThreadId!);
                                }}
                              >
                                <ArrowUpRight size={14} />
                                <span>Open Sign-off Checkpoint</span>
                              </button>
                            )}
                            <div className="popover-divider" />
                            <button
                              type="button"
                              className="popover-item popover-item-danger"
                              onClick={() => {
                                setMenuOpen(false);
                                void handleDeleteRelay();
                              }}
                            >
                              <Trash2 size={14} />
                              <span>Delete Relay</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Live Visual Sequential Pipeline Strip */}
                  <div className="relay-pipeline-bar">
                    {detail.relay.stages.map((stage: RelayStageDto, idx: number) => {
                      const isActiveStage =
                        isRunning && (detail.runState?.currentStageIndex ?? detail.relay.currentStageIndex) === idx;
                      const isApproved = detail.relay.status === 'approved';
                      const isSkipped = Boolean(stage.runOnce && detail.relay.currentCycle > 1);
                      return (
                        <React.Fragment key={stage.id}>
                          {idx > 0 && <ArrowRight size={16} className="relay-pipe-arrow" />}
                          <div
                            className={`relay-pipe-node ${isActiveStage ? 'is-active' : ''} ${
                              isApproved ? 'is-done' : ''
                            } ${isSkipped ? 'is-muted' : ''}`}
                          >
                            <div className="relay-pipe-head">
                              <HarnessIcon harness={stage.harness} size={20} />
                              <strong>{stage.name}</strong>
                              {isActiveStage && (
                                <img
                                  src="/brand/braid-mark.svg"
                                  alt=""
                                  className="spiro-inline spiro-spin-slow"
                                  style={{ marginLeft: 'auto' }}
                                />
                              )}
                            </div>
                            <div className="relay-pipe-sub">
                              <span>{getHarnessMeta(stage.harness).shortLabel}</span>
                              <span>·</span>
                              <span className={stage.access === 'write' ? 'text-write' : 'text-ro'}>
                                {stage.access === 'write' ? 'Write' : 'Read-only'}
                              </span>
                              {stage.runOnce && <span>· C1</span>}
                            </div>
                            <div className="relay-pipe-thread">
                              {stage.threadId ? (
                                <>
                                  <button
                                    type="button"
                                    className="relay-pipe-thread-link"
                                    onClick={() => onOpenSignoffThread(stage.threadId!)}
                                    title={`Open linked thread: ${stage.threadTitle || stage.threadId}`}
                                  >
                                    <Link2 size={11} />
                                    <span>{stage.threadTitle || stage.threadId}</span>
                                  </button>
                                  {!isRunning && stage.threadHarness === stage.harness && (
                                    <button
                                      type="button"
                                      className={`relay-resume-chip ${stage.resumeSession !== false ? 'is-on' : ''}`}
                                      onClick={() =>
                                        void handleUpdateActiveStageLink(idx, {
                                          resumeSession: stage.resumeSession === false,
                                        })
                                      }
                                      title="Toggle Resume native session vs Context-only seed"
                                    >
                                      {stage.resumeSession !== false ? 'Resume' : 'Context'}
                                    </button>
                                  )}
                                  {!isRunning && (
                                    <button
                                      type="button"
                                      className="relay-linked-clear"
                                      onClick={() =>
                                        void handleUpdateActiveStageLink(idx, {
                                          threadId: null,
                                          threadTitle: null,
                                          threadHarness: null,
                                          resumeSession: false,
                                        })
                                      }
                                      title="Unlink thread"
                                      aria-label="Unlink thread"
                                    >
                                      <X size={11} />
                                    </button>
                                  )}
                                </>
                              ) : (
                                !isRunning && (
                                  <button
                                    type="button"
                                    className="relay-pipe-link-add"
                                    onClick={() =>
                                      openThreadPicker('active', idx, stage.name, stage.harness)
                                    }
                                  >
                                    <Link2 size={11} />
                                    <span>Link thread</span>
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    })}
                    <ArrowRight size={16} className="relay-pipe-arrow" />
                    <div
                      className={`relay-pipe-gate ${
                        detail.relay.status === 'approved' ? 'is-approved' : ''
                      }`}
                    >
                      <ShieldCheck size={16} />
                      <span>Sign-off</span>
                    </div>
                  </div>

                  {/* Dismissible Error Notice */}
                  {detail.runState?.lastError &&
                    !isRunning &&
                    dismissedError !== detail.runState.lastError && (
                      <div className="room-error-note">
                        <span>
                          <strong>Relay error:</strong> {detail.runState.lastError}
                        </span>
                        <button
                          type="button"
                          className="room-error-dismiss"
                          onClick={() => setDismissedError(detail.runState?.lastError ?? null)}
                          aria-label="Dismiss notice"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )}

                  {/* Relay Timeline */}
                  {detail.turns.length === 0 ? (
                    <div className="empty-center" style={{ padding: '44px 20px' }}>
                      <img src="/brand/braid-mark.svg" alt="Braid" className="empty-brand-mark" />
                      <strong>Relay is armed and ready</strong>
                      <p style={{ maxWidth: 460 }}>
                        Click <strong>Start relay</strong> to pass the baton automatically through{' '}
                        {detail.relay.stages.map((s) => s.name).join(' → ')} up to{' '}
                        {detail.relay.maxCycles} cycles — or save a checkpoint from Claude Code /
                        Antigravity in this repo to wake it up automatically.
                      </p>
                    </div>
                  ) : (
                    <div className="relay-timeline">
                      {detail.turns.map((turn) => {
                        const isSteer = turn.kind === 'steer';
                        const isVerify = turn.kind === 'verify';
                        const isReview = turn.kind === 'review';
                        const isExpanded = Boolean(expandedOutputs[turn.id]);

                        return (
                          <article
                            key={turn.id}
                            className={`relay-turn-card kind-${turn.kind} ${
                              turn.verdict === 'APPROVED' ? 'verdict-approved' : ''
                            }`}
                          >
                            <div className="relay-turn-head">
                              {isVerify ? (
                                <Terminal size={17} />
                              ) : (
                                <HarnessIcon harness={turn.authorHarness} size={20} />
                              )}
                              <strong>
                                {turn.stageName || getHarnessMeta(turn.authorHarness).label}
                              </strong>
                              <span className="soft-tag">Cycle {turn.cycleNumber}</span>
                              {isSteer && <span className="relay-badge-steer">Barge-in steer</span>}
                              {turn.kind === 'checkpoint' && (
                                <span className="relay-badge-steer">Checkpoint trigger</span>
                              )}
                              {isReview && turn.verdict === 'APPROVED' && (
                                <span className="relay-verdict-pill is-approved">
                                  <CheckCircle2 size={12} />
                                  APPROVED
                                </span>
                              )}
                              {isReview && turn.verdict === 'CHANGES_REQUESTED' && (
                                <span className="relay-verdict-pill is-changes">
                                  <AlertCircle size={12} />
                                  CHANGES REQUESTED
                                </span>
                              )}
                              {isVerify && turn.verdict === 'PASSED' && (
                                <span className="relay-verdict-pill is-approved">
                                  <CheckCircle2 size={12} />
                                  PASSED
                                </span>
                              )}
                              {isVerify && turn.verdict === 'FAILED' && (
                                <span className="relay-verdict-pill is-failed">
                                  <AlertCircle size={12} />
                                  FAILED (exit {turn.verifyExitCode})
                                </span>
                              )}
                              {turn.durationMs && (
                                <span className="relay-duration">{formatDuration(turn.durationMs)}</span>
                              )}
                              <span
                                className="conv-time"
                                style={{ marginLeft: 'auto' }}
                                title={formatFullTimestamp(turn.createdAt)}
                              >
                                {formatDateTime(turn.createdAt)}
                              </span>
                            </div>

                            <div className="prose-body">
                              <ReactMarkdown>{turn.content}</ReactMarkdown>
                            </div>

                            {/* Changed Files & Diff Stat */}
                            {(turn.filesChanged.length > 0 || turn.gitDiffStat) && (
                              <div className="relay-diff-box">
                                <button
                                  type="button"
                                  className="relay-diff-toggle"
                                  onClick={() =>
                                    setExpandedOutputs((p) => ({ ...p, [turn.id]: !p[turn.id] }))
                                  }
                                >
                                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                  <FileCode2 size={14} />
                                  <span>
                                    {turn.filesChanged.length}{' '}
                                    {turn.filesChanged.length === 1 ? 'file' : 'files'} touched in working
                                    tree
                                  </span>
                                </button>
                                {isExpanded && (
                                  <pre className="code-snippet code-snippet-wrap">
                                    {turn.gitDiffStat || turn.filesChanged.join('\n')}
                                  </pre>
                                )}
                              </div>
                            )}

                            {/* Automated Verification Output */}
                            {isVerify && turn.verifyOutput && (
                              <div className="relay-diff-box">
                                <button
                                  type="button"
                                  className="relay-diff-toggle"
                                  onClick={() =>
                                    setExpandedOutputs((p) => ({ ...p, [turn.id]: !p[turn.id] }))
                                  }
                                >
                                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                  <Terminal size={14} />
                                  <span>{isExpanded ? 'Hide command output' : 'View command output'}</span>
                                </button>
                                {isExpanded && (
                                  <pre className="code-snippet code-snippet-wrap">{turn.verifyOutput}</pre>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Barge-In Steering Composer */}
              <form className="room-composer-wrap" onSubmit={(e) => void handleSteer(e, false)}>
                <div className="room-composer-box">
                  <textarea
                    className="room-composer-input"
                    rows={2}
                    placeholder={
                      isRunning
                        ? 'Barge in now — your steering note will be handed to the very next stage (⌘Enter)…'
                        : 'Steer the relay, add requirements, or nudge the next stage (⌘Enter)…'
                    }
                    value={steerText}
                    onChange={(e) => setSteerText(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleSteer(undefined, false);
                      }
                    }}
                  />
                  <div className="room-composer-footer">
                    <span className="relay-steer-hint">
                      Also steerable from Claude Code or Antigravity via MCP <code>post_to_relay</code>
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {!isRunning && (
                        <button
                          type="button"
                          className="btn-outline btn-sm"
                          disabled={sendingSteer || !steerText.trim()}
                          onClick={() => void handleSteer(undefined, true)}
                        >
                          <Play size={12} />
                          Steer &amp; run
                        </button>
                      )}
                      <button
                        type="submit"
                        className="btn-violet btn-sm"
                        disabled={sendingSteer || !steerText.trim()}
                      >
                        Send
                        <ArrowUp size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </div>
          )}
        </section>
      </div>

      {/* Link Existing Thread Modal */}
      {pickerTarget && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickerTarget(null);
          }}
        >
          <div className="modal-card relay-picker-modal" role="dialog" aria-label="Link existing thread">
            <div className="modal-header">
              <div>
                <h2 className="modal-title">
                  Link existing thread to {pickerTarget.stageName}
                </h2>
                <p className="modal-subtitle">
                  Pick a conversation to resume natively (where supported) or inject as shared context across stages.
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPickerTarget(null)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="relay-picker-controls">
              <div className="relay-picker-search">
                <Search size={14} />
                <input
                  className="relay-picker-input"
                  placeholder="Search threads by title, topic, or repo…"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  autoFocus
                />
                {pickerQuery && (
                  <button
                    type="button"
                    className="relay-linked-clear"
                    onClick={() => setPickerQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <div className="relay-picker-scope">
                <button
                  type="button"
                  className={`runner-chip ${pickerScope === 'harness' ? 'active' : ''}`}
                  onClick={() => setPickerScope('harness')}
                >
                  <HarnessIcon harness={pickerTarget.stageHarness} size={13} />
                  <span>{getHarnessMeta(pickerTarget.stageHarness).shortLabel} only</span>
                </button>
                <button
                  type="button"
                  className={`runner-chip ${pickerScope === 'all' ? 'active' : ''}`}
                  onClick={() => setPickerScope('all')}
                >
                  All apps
                </button>
              </div>
            </div>

            <div className="relay-picker-list">
              {pickerLoading ? (
                <div className="relay-picker-empty">Searching threads…</div>
              ) : pickerThreads.length === 0 ? (
                <div className="relay-picker-empty">
                  No matching threads found. Try switching to <strong>All apps</strong> or clearing the search.
                </div>
              ) : (
                pickerThreads.map((t) => {
                  const isSameHarness = t.harness === pickerTarget.stageHarness;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className="relay-picker-item"
                      onClick={() => void handleSelectPickedThread(t)}
                    >
                      <HarnessIcon harness={t.harness} size={18} />
                      <div className="relay-picker-item-body">
                        <div className="relay-picker-item-title">{t.title}</div>
                        <div className="relay-picker-item-meta">
                          <span>{getHarnessMeta(t.harness).label}</span>
                          <span>·</span>
                          <span>{t.turnCount} turns</span>
                          {t.projectPath && (
                            <>
                              <span>·</span>
                              <span className="relay-picker-repo">{repoBasename(t.projectPath)}</span>
                            </>
                          )}
                          <span>·</span>
                          <span>{formatDateTime(t.updatedAt)}</span>
                        </div>
                      </div>
                      <span
                        className={`relay-resume-chip ${isSameHarness ? 'is-on' : ''}`}
                        title={
                          isSameHarness
                            ? 'Same harness — supports native CLI resume with context fallback'
                            : 'Cross-harness — injects Braid handoff brief into this stage'
                        }
                      >
                        {isSameHarness ? 'Resume' : 'Context'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
