import React from 'react';
import type { CheckpointDto, RoomPostDto, ThreadDetailDto } from './types';

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);

  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;

  const d = new Date(ms);
  const today = new Date();
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startDay) / 86400000);

  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  if (d.getFullYear() === today.getFullYear()) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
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

export function formatFullTimestamp(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function cleanDisplayText(raw: string): string {
  return raw
    .replace(/\\n/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function renderInlineMarkdown(text: string): React.ReactNode {
  const cleaned = cleanDisplayText(text);
  const parts = cleaned.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return React.createElement('strong', { key: idx }, part.slice(2, -2));
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return React.createElement('code', { key: idx, className: 'inline-code-pill' }, part.slice(1, -1));
    }
    return React.createElement(React.Fragment, { key: idx }, part);
  });
}

export function highlightQueryMatches(text: string, query: string): React.ReactNode {
  const cleaned = cleanDisplayText(text);
  const trimmed = query.trim();
  if (!trimmed) return cleaned;

  const words = Array.from(
    new Set(
      trimmed
        .split(/\s+/)
        .map((w) => w.replace(/[^a-zA-Z0-9._-]/g, ''))
        .filter((w) => w.length >= 2),
    ),
  );
  if (words.length === 0) return cleaned;

  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = cleaned.split(regex);

  return parts.map((part, idx) =>
    idx % 2 === 1
      ? React.createElement('mark', { key: idx, className: 'search-mark' }, part)
      : React.createElement(React.Fragment, { key: idx }, part),
  );
}

export interface ExtractedArtifact {
  label: string;
  pathOrUrl: string;
  kind: 'checkpoint' | 'source' | 'mention';
}

export function extractThreadArtifacts(detail: ThreadDetailDto): ExtractedArtifact[] {
  const seen = new Set<string>();
  const out: ExtractedArtifact[] = [];

  const push = (val: string, kind: ExtractedArtifact['kind']) => {
    const clean = val.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const segments = clean.split('/');
    const label = segments[segments.length - 1] || clean;
    out.push({ label, pathOrUrl: clean, kind });
  };

  for (const cp of detail.checkpoints) {
    for (const art of cp.artifacts) {
      push(art, 'checkpoint');
    }
  }

  if (detail.thread.projectPath) {
    push(detail.thread.projectPath, 'source');
  }
  if (detail.thread.sourcePath) {
    push(detail.thread.sourcePath, 'source');
  }

  // Extract backticked file paths & URLs from turns (capped cleanly)
  const filePattern = /`((?:\/|\.\/|[a-zA-Z0-9_-]+\/)[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,8})`/g;
  const urlPattern = /https?:\/\/[^\s)>"'`]+/g;
  for (const turn of detail.turns.slice(-25)) {
    let m: RegExpExecArray | null;
    while ((m = filePattern.exec(turn.content)) !== null) {
      push(m[1], 'mention');
      if (out.length >= 30) return out;
    }
    while ((m = urlPattern.exec(turn.content)) !== null) {
      push(m[0].replace(/[.,;]+$/, ''), 'mention');
      if (out.length >= 30) return out;
    }
  }

  return out;
}

export function extractHeadlineAndSummary(markdown: string): { headline: string; summary: string } {
  const lines = markdown
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let headline = '';
  const bodyLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('|') || /^[-|: ]+$/.test(line)) continue;
    const cleanHeading = line.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '').trim();
    if (!headline && cleanHeading.length > 0 && cleanHeading.length <= 120) {
      headline = cleanHeading;
      continue;
    }
    const cleanText = line
      .replace(/^[-*•]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/\*\*/g, '')
      .replace(/`/g, '')
      .trim();
    if (cleanText && !cleanText.startsWith('#')) {
      bodyLines.push(cleanText);
    }
    if (bodyLines.join(' ').length > 220) break;
  }

  const summary = bodyLines.join(' ').slice(0, 220);
  return {
    headline: headline || summary.slice(0, 72) || 'Proposal',
    summary: summary || headline,
  };
}

export function extractBulletsFromMarkdown(markdown: string): string[] {
  const bullets: string[] = [];
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    const match = line.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    if (match) {
      const cleaned = match[1].replace(/\*\*/g, '').replace(/`/g, '').trim();
      if (cleaned.length >= 8 && cleaned.length <= 220) {
        bullets.push(cleaned);
      }
    }
    if (bullets.length >= 6) break;
  }
  return bullets;
}

export function extractFirstQuestion(posts: RoomPostDto[]): string | null {
  for (const post of [...posts].reverse()) {
    const match = post.content.match(/([^.!?\n]{12,180}\?)/);
    if (match) {
      return match[1].replace(/^[-*•#>\s"]+/, '').replace(/\*\*/g, '').trim();
    }
  }
  return null;
}

export function buildTailoredHandoffPrompt(options: {
  targetHarness: string;
  detail: ThreadDetailDto;
  nextTask: string;
  includeCheckpoint: boolean;
  includeDecisions: boolean;
  includeQuestions: boolean;
  includeFiles: boolean;
  includeFullConversation: boolean;
}): string {
  const {
    targetHarness,
    detail,
    nextTask,
    includeCheckpoint,
    includeDecisions,
    includeQuestions,
    includeFiles,
    includeFullConversation,
  } = options;
  const cp: CheckpointDto | undefined = detail.checkpoints[0];
  const artifacts = extractThreadArtifacts(detail);

  if (targetHarness === 'gemini-mac') {
    const lines = [
      `Read the Braid context for "${detail.thread.title}" (${detail.braidUri}) from my connected Braid bridge folder (check INDEX.md / briefs/).`,
    ];
    if (nextTask.trim()) lines.push(`\nNext task:\n${nextTask.trim()}`);
    if (includeCheckpoint && cp?.goal) lines.push(`\nGoal: ${cp.goal}`);
    if (includeDecisions && cp && cp.decisions.length > 0) {
      lines.push(`\nKey decisions:\n${cp.decisions.map((d) => `- ${d}`).join('\n')}`);
    }
    if (includeQuestions && cp && cp.openQuestions.length > 0) {
      lines.push(`\nOpen questions:\n${cp.openQuestions.map((q) => `- ${q}`).join('\n')}`);
    }
    if (includeFiles && artifacts.length > 0) {
      lines.push(`\nRelevant files:\n${artifacts.slice(0, 8).map((a) => `- ${a.pathOrUrl}`).join('\n')}`);
    }
    return lines.join('\n');
  }

  if (targetHarness === 'grok-bot' || targetHarness === 'claude-duet') {
    const appLabel = targetHarness === 'grok-bot' ? 'Grok Bot' : 'Claude Duet';
    const lines = [
      `Use your local file/shell access to read the Braid context for "${detail.thread.title}" (${detail.braidUri}) in ~/braid/bridge/INDEX.md and ~/braid/bridge/briefs/.`,
    ];
    if (nextTask.trim()) lines.push(`\nNext task for ${appLabel}:\n${nextTask.trim()}`);
    if (includeCheckpoint && cp?.goal) lines.push(`\nLatest checkpoint goal: ${cp.goal}`);
    if (includeDecisions && cp && cp.decisions.length > 0) {
      lines.push(`\nDecisions agreed:\n${cp.decisions.map((d) => `- ${d}`).join('\n')}`);
    }
    if (includeQuestions && cp && cp.openQuestions.length > 0) {
      lines.push(`\nOpen questions:\n${cp.openQuestions.map((q) => `- ${q}`).join('\n')}`);
    }
    if (includeFiles && artifacts.length > 0) {
      lines.push(`\nFiles & artifacts:\n${artifacts.slice(0, 8).map((a) => `- ${a.pathOrUrl}`).join('\n')}`);
    }
    if (includeFullConversation && detail.turns.length > 0) {
      lines.push(
        `\nIf you need deeper conversation turns (${detail.turns.length} turns), check ~/braid/bridge/briefs/ or search Braid locally.`,
      );
    }
    lines.push(
      `\nNote: Braid auto-syncs this ${appLabel} conversation automatically. If you want to pin a structured milestone checkpoint, write a Markdown brief to ~/braid/bridge/checkpoints/ keeping the exact thread name verbatim and referencing ${detail.braidUri}.`,
    );
    return lines.join('\n');
  }

  const lines = [
    `Pull handoff ${detail.braidUri} ("${detail.thread.title}") from Braid MCP using get_handoff.`,
  ];

  if (nextTask.trim()) {
    lines.push(`\nNext task:\n${nextTask.trim()}`);
  }

  const extras: string[] = [];
  if (includeCheckpoint && cp) {
    extras.push(`Latest checkpoint goal: ${cp.goal}`);
  }
  if (includeDecisions && cp && cp.decisions.length > 0) {
    extras.push(`Decisions agreed:\n${cp.decisions.map((d) => `- ${d}`).join('\n')}`);
  }
  if (includeQuestions && cp && cp.openQuestions.length > 0) {
    extras.push(`Open questions to address:\n${cp.openQuestions.map((q) => `- ${q}`).join('\n')}`);
  }
  if (includeFiles && artifacts.length > 0) {
    extras.push(`Files & artifacts:\n${artifacts.slice(0, 8).map((a) => `- ${a.pathOrUrl}`).join('\n')}`);
  }
  if (includeFullConversation && detail.turns.length > 0) {
    extras.push(
      `Also fetch full conversation details (${detail.turns.length} turns) with get_turns or search_in_thread as needed.`,
    );
  }

  if (extras.length > 0) {
    lines.push(`\nContext summary:\n${extras.join('\n\n')}`);
  }

  lines.push(
    `\nWhen you finish or reach a milestone, save an updated checkpoint back to Braid keeping the exact thread name verbatim as the title and linked to ${detail.braidUri}.`,
  );

  return lines.join('\n');
}
