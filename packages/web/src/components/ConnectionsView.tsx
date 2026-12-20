import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  FolderOpen,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Sun,
} from 'lucide-react';
import type { StatsDto } from '../types';
import { formatRelativeTime } from '../utils';
import { HarnessIcon } from './HarnessIcon';

interface ConnectionsViewProps {
  stats: StatsDto | null;
  onRescan: () => void;
  onCopy: (label: string, text: string) => void;
}

interface AppConnectionRow {
  id: string;
  harnessKey: string;
  name: string;
  sourceLabel: string;
  statusKind: 'connected' | 'warning' | 'imported';
  statusLabel: string;
  lastIndexed: string;
  threads: number;
  checkpoints: number;
  watchPaths: string[];
  ingestedCount: number;
  lastError: string | null;
  actionLabel?: string;
}

export function ConnectionsView({ stats, onRescan, onCopy }: ConnectionsViewProps) {
  const [tab, setTab] = useState<'apps' | 'mcp' | 'storage'>('apps');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopySnippet = (id: string, label: string, text: string) => {
    onCopy(label, text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 1500);
  };

  const rows: AppConnectionRow[] = useMemo(() => {
    const byHarness = new Map(
      (stats?.stats.byHarness ?? []).map((h) => [h.harness, h]),
    );
    const adapters = new Map(
      (stats?.adapters ?? []).map((a) => [a.id, a]),
    );

    const findAdapter = (needle: string) =>
      Array.from(adapters.values()).find(
        (a) => a.id.toLowerCase().includes(needle) || a.displayName.toLowerCase().includes(needle),
      );

    const claudeCodeAdapter = findAdapter('claude-code');
    const cursorAdapter = findAdapter('cursor');
    const codexAdapter = findAdapter('codex');
    const antigravityAdapter = findAdapter('antigravity');
    const grokBotAdapter = findAdapter('grok-bot');
    const claudeDuetAdapter = findAdapter('claude-duet');
    const geminiBridgeAdapter = findAdapter('bridge') ?? findAdapter('gemini');
    const exportsAdapter = findAdapter('export') ?? findAdapter('import');

    const ccStats = byHarness.get('claude-code');
    const curStats = byHarness.get('cursor');
    const cdxStats = byHarness.get('codex');
    const agStats = byHarness.get('antigravity');
    const grokStats = byHarness.get('grok-bot');
    const duetStats = byHarness.get('claude-duet');
    const gemStats = byHarness.get('gemini-mac') ?? byHarness.get('gemini-cli');
    const gptStats = byHarness.get('chatgpt');
    const claudeChatStats = byHarness.get('claude-chat');

    const list: AppConnectionRow[] = [
      {
        id: 'claude-code',
        harnessKey: 'claude-code',
        name: 'Claude Code',
        sourceLabel: 'Local sessions',
        statusKind: (ccStats?.threads ?? 0) > 0 || (claudeCodeAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (ccStats?.threads ?? 0) > 0 || (claudeCodeAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(ccStats?.lastUpdatedAt ?? claudeCodeAdapter?.lastIngestedAt),
        threads: ccStats?.threads ?? 0,
        checkpoints: ccStats?.checkpoints ?? 0,
        watchPaths: claudeCodeAdapter?.watchPaths ?? ['~/.claude/projects'],
        ingestedCount: claudeCodeAdapter?.ingestedCount ?? 0,
        lastError: claudeCodeAdapter?.lastError ?? null,
      },
      {
        id: 'cursor',
        harnessKey: 'cursor',
        name: 'Cursor',
        sourceLabel: 'Workspace history',
        statusKind: (curStats?.threads ?? 0) > 0 || (cursorAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (curStats?.threads ?? 0) > 0 || (cursorAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(curStats?.lastUpdatedAt ?? cursorAdapter?.lastIngestedAt),
        threads: curStats?.threads ?? 0,
        checkpoints: curStats?.checkpoints ?? 0,
        watchPaths: cursorAdapter?.watchPaths ?? ['~/Library/Application Support/Cursor/User/workspaceStorage'],
        ingestedCount: cursorAdapter?.ingestedCount ?? 0,
        lastError: cursorAdapter?.lastError ?? null,
      },
      {
        id: 'codex',
        harnessKey: 'codex',
        name: 'Codex',
        sourceLabel: 'Local sessions',
        statusKind: (cdxStats?.threads ?? 0) > 0 || (codexAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (cdxStats?.threads ?? 0) > 0 || (codexAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(cdxStats?.lastUpdatedAt ?? codexAdapter?.lastIngestedAt),
        threads: cdxStats?.threads ?? 0,
        checkpoints: cdxStats?.checkpoints ?? 0,
        watchPaths: codexAdapter?.watchPaths ?? ['~/.codex/sessions'],
        ingestedCount: codexAdapter?.ingestedCount ?? 0,
        lastError: codexAdapter?.lastError ?? null,
      },
      {
        id: 'antigravity',
        harnessKey: 'antigravity',
        name: 'Antigravity',
        sourceLabel: 'Project folders',
        statusKind: (agStats?.threads ?? 0) > 0 || (antigravityAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (agStats?.threads ?? 0) > 0 || (antigravityAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(agStats?.lastUpdatedAt ?? antigravityAdapter?.lastIngestedAt),
        threads: agStats?.threads ?? 0,
        checkpoints: agStats?.checkpoints ?? 0,
        watchPaths: antigravityAdapter?.watchPaths ?? ['~/.gemini/antigravity/brain'],
        ingestedCount: antigravityAdapter?.ingestedCount ?? 0,
        lastError: antigravityAdapter?.lastError ?? null,
      },
      {
        id: 'grok-bot',
        harnessKey: 'grok-bot',
        name: 'Grok Bot',
        sourceLabel: 'Local persistence',
        statusKind: (grokStats?.threads ?? 0) > 0 || (grokBotAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (grokStats?.threads ?? 0) > 0 || (grokBotAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(grokStats?.lastUpdatedAt ?? grokBotAdapter?.lastIngestedAt),
        threads: grokStats?.threads ?? 0,
        checkpoints: grokStats?.checkpoints ?? 0,
        watchPaths: grokBotAdapter?.watchPaths ?? ['~/Library/Application Support/Grok Bot/sand-client-persistence'],
        ingestedCount: grokBotAdapter?.ingestedCount ?? 0,
        lastError: grokBotAdapter?.lastError ?? null,
      },
      {
        id: 'claude-duet',
        harnessKey: 'claude-duet',
        name: 'Claude Duet',
        sourceLabel: 'Group Container',
        statusKind: (duetStats?.threads ?? 0) > 0 || (claudeDuetAdapter?.activePaths.length ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (duetStats?.threads ?? 0) > 0 || (claudeDuetAdapter?.activePaths.length ?? 0) > 0 ? 'Connected' : 'Not detected',
        lastIndexed: formatRelativeTime(duetStats?.lastUpdatedAt ?? claudeDuetAdapter?.lastIngestedAt),
        threads: duetStats?.threads ?? 0,
        checkpoints: duetStats?.checkpoints ?? 0,
        watchPaths: claudeDuetAdapter?.watchPaths ?? [
          '~/Library/Group Containers/Q6L2SF6YDW.com.anthropic.aibo.macOS.v2/Library/Application Support/com.anthropic.aibo.macOS/accounts',
        ],
        ingestedCount: claudeDuetAdapter?.ingestedCount ?? 0,
        lastError: claudeDuetAdapter?.lastError ?? null,
      },
      {
        id: 'gemini-mac',
        harnessKey: 'gemini-mac',
        name: 'Gemini',
        sourceLabel: 'Folder bridge',
        statusKind: (gemStats?.threads ?? 0) > 0 ? 'connected' : 'warning',
        statusLabel: (gemStats?.threads ?? 0) > 0 ? 'Connected' : 'Folder ready',
        lastIndexed: formatRelativeTime(gemStats?.lastUpdatedAt ?? geminiBridgeAdapter?.lastIngestedAt),
        threads: gemStats?.threads ?? 0,
        checkpoints: gemStats?.checkpoints ?? 0,
        watchPaths: [stats?.paths.bridgeDir ?? '~/braid/bridge'],
        ingestedCount: geminiBridgeAdapter?.ingestedCount ?? 0,
        lastError: geminiBridgeAdapter?.lastError ?? null,
        actionLabel: (gemStats?.threads ?? 0) === 0 ? 'Copy folder' : undefined,
      },
      {
        id: 'chatgpt',
        harnessKey: 'chatgpt',
        name: 'ChatGPT',
        sourceLabel: 'MCP & File import',
        statusKind: 'imported',
        statusLabel: (gptStats?.threads ?? 0) > 0 ? 'Imported' : 'Via MCP / export',
        lastIndexed: formatRelativeTime(gptStats?.lastUpdatedAt),
        threads: gptStats?.threads ?? 0,
        checkpoints: gptStats?.checkpoints ?? 0,
        watchPaths: [stats?.paths.importsDir ?? '~/braid/imports'],
        ingestedCount: exportsAdapter?.ingestedCount ?? 0,
        lastError: null,
      },
      {
        id: 'claude-chat',
        harnessKey: 'claude-chat',
        name: 'Claude Chat',
        sourceLabel: 'MCP & File import',
        statusKind: 'imported',
        statusLabel: (claudeChatStats?.threads ?? 0) > 0 ? 'Imported' : 'Via MCP / export',
        lastIndexed: formatRelativeTime(claudeChatStats?.lastUpdatedAt),
        threads: claudeChatStats?.threads ?? 0,
        checkpoints: claudeChatStats?.checkpoints ?? 0,
        watchPaths: [stats?.paths.importsDir ?? '~/braid/imports'],
        ingestedCount: exportsAdapter?.ingestedCount ?? 0,
        lastError: null,
      },
    ];

    return list;
  }, [stats]);

  const nodePath = stats?.setup?.nodePath ?? '/opt/homebrew/bin/node';
  const shimPath = stats?.setup?.mcpShimPath ?? '/path/to/braid/packages/mcp-shim/dist/cli.js';
  const cliPath = stats?.setup?.cliPath ?? '/path/to/braid/packages/daemon/dist/cli.js';
  const bridgeDir = stats?.paths.bridgeDir ?? '~/braid/bridge';

  const makeMcpJson = (harnessId: string) =>
    JSON.stringify(
      {
        mcpServers: {
          braid: {
            command: nodePath,
            args: [shimPath, '--harness', harnessId],
            env: { BRAID_HARNESS: harnessId },
          },
        },
      },
      null,
      2,
    );

  const repoDir = shimPath.replace(/\/packages\/mcp-shim\/dist\/cli\.js$/, '');
  const codexToml = `[mcp_servers.braid]\ncommand = "${nodePath}"\nargs = ["${shimPath}", "--harness", "chatgpt"]\ncwd = "${repoDir}"\nenabled = true\n\n[mcp_servers.braid.env]\nBRAID_HARNESS = "chatgpt"`;

  const grokBotSkill = `You have access to my local Braid cross-AI memory hub (which automatically indexes my conversations across ChatGPT, Codex, Claude, Cursor, Gemini, Antigravity, Grok Bot, and Claude Duet).\n\nWhen I ask about a past conversation, decision, or project from another AI tool:\n1. Inspect ${bridgeDir}/INDEX.md and relevant Markdown briefs under ${bridgeDir}/briefs/.\n2. Or run local search:\n   ${nodePath} ${cliPath} search "<query>"\n3. To pin a structured checkpoint back to Braid, write a Markdown file in ${bridgeDir}/checkpoints/ with frontmatter (harness: grok-bot, title: exact bot/thread name).`;

  const claudeDuetSkill = `You have access to my local Braid cross-AI memory hub on this Mac (indexing my conversations across Antigravity, Cursor, Claude Code, Claude Chat, ChatGPT, Codex, Gemini, Grok Bot, and Claude Duet).\n\nWhen I reference past work or ask you to pull context from another AI app:\n1. Read ${bridgeDir}/INDEX.md and matching briefs in ${bridgeDir}/briefs/.\n2. Or query Braid directly via terminal:\n   ${nodePath} ${cliPath} search "<query>"\n3. Your channel transcripts auto-sync into Braid automatically; to save an explicit milestone brief, write a Markdown checkpoint into ${bridgeDir}/checkpoints/ (harness: claude-duet, keeping the exact channel/thread name as the title).`;

  return (
    <div className="page-container">
      <div className="section-heading-row">
        <div>
          <h1 className="page-h1">Connections</h1>
          <p className="page-subtitle">Manage how Braid reads conversations on this Mac.</p>
        </div>
        <div className="header-btn-group">
          <button type="button" className="btn-outline" onClick={onRescan}>
            <RefreshCw size={14} />
            Rescan
          </button>
          <button type="button" className="btn-violet" onClick={() => setTab('mcp')}>
            <Plus size={15} />
            Add app
          </button>
        </div>
      </div>

      <div className="underline-tabs">
        <button
          type="button"
          className={`underline-tab ${tab === 'apps' ? 'active' : ''}`}
          onClick={() => setTab('apps')}
        >
          Apps
        </button>
        <button
          type="button"
          className={`underline-tab ${tab === 'mcp' ? 'active' : ''}`}
          onClick={() => setTab('mcp')}
        >
          MCP &amp; Bot setup
        </button>
        <button
          type="button"
          className={`underline-tab ${tab === 'storage' ? 'active' : ''}`}
          onClick={() => setTab('storage')}
        >
          Local storage
        </button>
      </div>

      {tab === 'apps' && (
        <>
          <div className="conn-table">
            <div className="conn-thead">
              <span>App</span>
              <span>Source</span>
              <span>Status</span>
              <span>Last indexed</span>
              <span />
            </div>

            {rows.map((row) => {
              const isExpanded = expandedId === row.id;
              return (
                <div key={row.id} className="conn-row-group">
                  <div
                    className={`conn-row ${isExpanded ? 'is-expanded' : ''}`}
                    onClick={() => setExpandedId(isExpanded ? null : row.id)}
                  >
                    <div className="conn-app-cell">
                      <HarnessIcon harness={row.harnessKey} size={34} framed />
                      <div>
                        <div className="conn-app-name">{row.name}</div>
                        <div className="conn-app-count">
                          {row.threads.toLocaleString()} {row.threads === 1 ? 'thread' : 'threads'}
                          {row.checkpoints > 0
                            ? ` · ${row.checkpoints} ${row.checkpoints === 1 ? 'checkpoint' : 'checkpoints'}`
                            : ''}
                        </div>
                      </div>
                    </div>

                    <div className="conn-source">{row.sourceLabel}</div>

                    <div className="conn-status">
                      {row.statusKind === 'warning' ? (
                        <span className="conn-status-warn">
                          <AlertTriangle size={14} />
                          {row.statusLabel}
                        </span>
                      ) : (
                        <span className={`conn-status-${row.statusKind}`}>
                          <span className={`status-indicator ${row.statusKind}`} />
                          {row.statusLabel}
                        </span>
                      )}
                    </div>

                    <div className="conn-last">
                      {row.actionLabel ? (
                        <button
                          type="button"
                          className="btn-outline-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopy('Gemini bridge path', stats?.paths.bridgeDir ?? '~/braid/bridge');
                          }}
                        >
                          {row.actionLabel}
                        </button>
                      ) : (
                        row.lastIndexed
                      )}
                    </div>

                    <div className="conn-chevron">
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="conn-expanded-panel">
                      <div className="conn-expanded-row">
                        <span className="conn-exp-label">Watched / import paths</span>
                        <code className="conn-exp-code">{row.watchPaths.join('\n')}</code>
                      </div>
                      {row.lastError && (
                        <div className="conn-exp-error">Last error: {row.lastError}</div>
                      )}
                      <div className="conn-exp-actions">
                        <button
                          type="button"
                          className="btn-soft-sm"
                          onClick={() => setTab('mcp')}
                        >
                          View MCP config
                        </button>
                        <button
                          type="button"
                          className="btn-soft-sm"
                          onClick={() => onCopy(`${row.name} path`, row.watchPaths[0] ?? '')}
                        >
                          <Copy size={13} />
                          Copy path
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="privacy-footer">
            <span className="privacy-note">
              <Lock size={14} />
              Your search index stays on this Mac.
            </span>
            <button type="button" className="link-btn" onClick={() => setTab('storage')}>
              View diagnostics
              <ArrowUpRight size={14} />
            </button>
          </div>
        </>
      )}

      {tab === 'mcp' && (
        <div className="mcp-setup-grid">
          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="claude-chat" size={26} framed />
              <div>
                <strong>Claude Desktop (Chat)</strong>
                <div className="setup-panel-path">
                  ~/Library/Application Support/Claude/claude_desktop_config.json
                </div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => handleCopySnippet('claude-chat', 'Claude Desktop config', makeMcpJson('claude-chat'))}
              >
                {copiedId === 'claude-chat' ? <Check size={13} /> : <Copy size={13} />}
                Copy JSON
              </button>
            </div>
            <pre className="code-snippet">{makeMcpJson('claude-chat')}</pre>
          </div>

          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="cursor" size={26} framed />
              <div>
                <strong>Cursor / Antigravity</strong>
                <div className="setup-panel-path">
                  ~/.cursor/mcp.json · ~/.gemini/config/mcp_config.json
                </div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => handleCopySnippet('cursor', 'Cursor MCP config', makeMcpJson('cursor'))}
              >
                {copiedId === 'cursor' ? <Check size={13} /> : <Copy size={13} />}
                Copy JSON
              </button>
            </div>
            <pre className="code-snippet">{makeMcpJson('cursor')}</pre>
          </div>

          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="chatgpt" size={26} framed />
              <div>
                <strong>ChatGPT Mac / Codex CLI</strong>
                <div className="setup-panel-path">~/.codex/config.toml</div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => handleCopySnippet('codex', 'Codex TOML config', codexToml)}
              >
                {copiedId === 'codex' ? <Check size={13} /> : <Copy size={13} />}
                Copy TOML
              </button>
            </div>
            <pre className="code-snippet">{codexToml}</pre>
          </div>

          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="gemini-mac" size={26} framed />
              <div>
                <strong>Gemini macOS App — Folder Bridge</strong>
                <div className="setup-panel-path">Attach in Gemini Task Mode → Connected Local Folders</div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => handleCopySnippet('bridge', 'Bridge folder path', bridgeDir)}
              >
                {copiedId === 'bridge' ? <Check size={13} /> : <Copy size={13} />}
                Copy path
              </button>
            </div>
            <pre className="code-snippet">{bridgeDir}</pre>
          </div>

          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="grok-bot" size={26} framed />
              <div>
                <strong>Grok Bot — Bot Skill &amp; Context Lookup</strong>
                <div className="setup-panel-path">
                  Auto-synced in real time · Paste into any bot&apos;s instructions to query Braid
                </div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => handleCopySnippet('grok-bot-skill', 'Grok Bot instruction', grokBotSkill)}
              >
                {copiedId === 'grok-bot-skill' ? <Check size={13} /> : <Copy size={13} />}
                Copy skill
              </button>
            </div>
            <pre className="code-snippet code-snippet-wrap">{grokBotSkill}</pre>
          </div>

          <div className="setup-panel">
            <div className="setup-panel-head">
              <HarnessIcon harness="claude-duet" size={26} framed />
              <div>
                <strong>Claude Duet — Assistant Skill &amp; Context Lookup</strong>
                <div className="setup-panel-path">
                  Auto-synced in real time · Paste into a Duet skill or bot instructions to query Braid
                </div>
              </div>
              <button
                type="button"
                className="btn-soft-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() =>
                  handleCopySnippet('claude-duet-skill', 'Claude Duet instruction', claudeDuetSkill)
                }
              >
                {copiedId === 'claude-duet-skill' ? <Check size={13} /> : <Copy size={13} />}
                Copy skill
              </button>
            </div>
            <pre className="code-snippet code-snippet-wrap">{claudeDuetSkill}</pre>
          </div>
        </div>
      )}

      {tab === 'storage' && stats && (
        <div className="storage-grid">
          <div className="storage-card">
            <div className="storage-card-head">
              <Database size={18} />
              <strong>SQLite WAL + FTS5 + sqlite-vec</strong>
            </div>
            <p>All indexed threads, full-text search index, and 384-dim embeddings live locally:</p>
            <pre className="code-snippet">{stats.paths.dbPath}</pre>
            <div className="storage-metrics">
              <span><strong>{stats.stats.totalThreads.toLocaleString()}</strong> threads</span>
              <span><strong>{stats.stats.totalTurns.toLocaleString()}</strong> turns</span>
              <span><strong>{stats.stats.totalCheckpoints}</strong> checkpoints</span>
              <span><strong>{stats.stats.totalEdges}</strong> lineage links</span>
            </div>
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <FolderOpen size={18} />
              <strong>Official Export Drop-Folder</strong>
            </div>
            <p>
              Drop ChatGPT <code>conversations.json</code> / ZIP exports, Claude exports, or Google
              Takeout archives here for automatic local indexing:
            </p>
            <pre className="code-snippet">{stats.paths.importsDir}</pre>
          </div>

          <div className="storage-card">
            <div className="storage-card-head">
              <FolderOpen size={18} />
              <strong>Gemini Folder Bridge</strong>
            </div>
            <p>Mirrors Markdown briefs, rooms, and <code>INDEX.md</code> for Gemini macOS App:</p>
            <pre className="code-snippet">{stats.paths.bridgeDir}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

interface SettingsViewProps {
  theme: 'light' | 'dark';
  stats: StatsDto | null;
  onChangeTheme: (t: 'light' | 'dark') => void;
  onRescan: () => void;
}

export function SettingsView({ theme, stats, onChangeTheme, onRescan }: SettingsViewProps) {
  return (
    <div className="page-container">
      <div className="setup-hero">
        <img
          src={theme === 'dark' ? '/brand/braid-banner-dark.svg' : '/brand/braid-banner-light.svg'}
          alt="Braid — Local AI Conversation Hub"
          className="setup-hero-banner"
        />
      </div>

      <h1 className="page-h1">Settings</h1>
      <p className="page-subtitle">Personalize appearance, download brand assets, and inspect local index health.</p>

      <div className="settings-section">
        <h2 className="section-h2">Appearance</h2>
        <div className="theme-cards">
          <button
            type="button"
            className={`theme-card ${theme === 'light' ? 'active' : ''}`}
            onClick={() => onChangeTheme('light')}
          >
            <Sun size={18} />
            <div>
              <strong>Light</strong>
              <span>Crisp studio daylight palette</span>
            </div>
            {theme === 'light' && <Check size={16} className="theme-card-check" />}
          </button>

          <button
            type="button"
            className={`theme-card ${theme === 'dark' ? 'active' : ''}`}
            onClick={() => onChangeTheme('dark')}
          >
            <Moon size={18} />
            <div>
              <strong>Dark</strong>
              <span>Deep obsidian focus palette</span>
            </div>
            {theme === 'dark' && <Check size={16} className="theme-card-check" />}
          </button>
        </div>
      </div>

      <div className="settings-section">
        <div className="section-subhead-row">
          <h2 className="section-h2">Local Index</h2>
          <button type="button" className="btn-outline" onClick={onRescan}>
            <RefreshCw size={14} />
            Force full rescan
          </button>
        </div>
        {stats && (
          <div className="storage-metrics-bar">
            <span><strong>{stats.stats.totalThreads.toLocaleString()}</strong> threads</span>
            <span><strong>{stats.stats.totalTurns.toLocaleString()}</strong> turns</span>
            <span><strong>{stats.stats.totalCheckpoints}</strong> checkpoints</span>
            {typeof stats.stats.totalRoutines === 'number' && (
              <span><strong>{stats.stats.totalRoutines}</strong> routines</span>
            )}
            <span><strong>{stats.stats.totalEdges}</strong> lineage links</span>
          </div>
        )}
      </div>

      <div className="settings-section">
        <h2 className="section-h2">Brand Assets (SVG &amp; PNG)</h2>
        <p className="page-subtitle" style={{ marginBottom: 14 }}>
          Spirograph marks, light/dark app icons, lockups, and banners bundled in <code>docs/brand/</code>.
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
                src={theme === 'dark' ? '/brand/braid-logo-dark.svg' : '/brand/braid-logo-light.svg'}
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
      </div>
    </div>
  );
}
