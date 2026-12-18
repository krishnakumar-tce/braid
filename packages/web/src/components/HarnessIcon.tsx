import React from 'react';

export interface HarnessMeta {
  id: string;
  label: string;
  shortLabel: string;
  accent: string;
  sourceHint: string;
}

const HARNESS_MAP: Record<string, HarnessMeta> = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    shortLabel: 'ChatGPT',
    accent: '#10a37f',
    sourceHint: 'MCP & File import',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    accent: '#2563eb',
    sourceHint: 'Local sessions',
  },
  'claude-chat': {
    id: 'claude-chat',
    label: 'Claude Chat',
    shortLabel: 'Claude',
    accent: '#d97757',
    sourceHint: 'MCP & File import',
  },
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude',
    accent: '#d97757',
    sourceHint: 'Local sessions',
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    accent: '#111827',
    sourceHint: 'Workspace history',
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    shortLabel: 'Antigravity',
    accent: '#5b21b6',
    sourceHint: 'Project folders',
  },
  'gemini-mac': {
    id: 'gemini-mac',
    label: 'Gemini',
    shortLabel: 'Gemini',
    accent: '#3b82f6',
    sourceHint: 'Folder bridge',
  },
  'gemini-cli': {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    shortLabel: 'Gemini CLI',
    accent: '#0284c7',
    sourceHint: 'Local sessions',
  },
  'grok-bot': {
    id: 'grok-bot',
    label: 'Grok Bot',
    shortLabel: 'Grok Bot',
    accent: '#0f172a',
    sourceHint: 'Local persistence',
  },
  'claude-duet': {
    id: 'claude-duet',
    label: 'Claude Duet',
    shortLabel: 'Claude Duet',
    accent: '#c2593a',
    sourceHint: 'Group Container',
  },
  user: {
    id: 'user',
    label: 'You',
    shortLabel: 'You',
    accent: '#6d28d9',
    sourceHint: 'Human',
  },
};

export function getHarnessMeta(harness: string): HarnessMeta {
  const key = harness.toLowerCase();
  if (HARNESS_MAP[key]) return HARNESS_MAP[key];
  if (key.includes('grok')) return HARNESS_MAP['grok-bot'];
  if (key.includes('duet') || key.includes('aibo')) return HARNESS_MAP['claude-duet'];
  if (key.includes('claude')) return HARNESS_MAP['claude-code'];
  if (key.includes('gpt') || key.includes('openai')) return HARNESS_MAP.chatgpt;
  if (key.includes('codex')) return HARNESS_MAP.codex;
  if (key.includes('gemini')) return HARNESS_MAP['gemini-mac'];
  if (key.includes('cursor')) return HARNESS_MAP.cursor;
  if (key.includes('anti')) return HARNESS_MAP.antigravity;
  return {
    id: harness,
    label: harness,
    shortLabel: harness,
    accent: '#6d28d9',
    sourceHint: 'Local source',
  };
}

interface HarnessIconProps {
  harness: string;
  size?: number;
  framed?: boolean;
  active?: boolean;
  className?: string;
}

function HarnessGlyph({ harness, size }: { harness: string; size: number }) {
  const key = harness.toLowerCase();

  // Grok Bot (minimalist orbital ring & diagonal slash emblem)
  if (key.includes('grok')) {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path
          d="M23.5 11.2 A9.5 9.5 0 1 0 25.3 18.2"
          stroke="currentColor"
          strokeWidth="2.7"
          strokeLinecap="round"
        />
        <line
          x1="9.5"
          y1="23.5"
          x2="25.5"
          y2="7.5"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <circle cx="24.2" cy="21.8" r="2.2" fill="currentColor" />
      </svg>
    );
  }

  // Claude Duet (dual companion warm coral starbursts)
  if (key.includes('duet') || key.includes('aibo')) {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <g stroke="#df6c44" strokeWidth="2.2" strokeLinecap="round">
          <line x1="12.5" y1="6.5" x2="12.5" y2="23.5" />
          <line x1="4" y1="15" x2="21" y2="15" />
          <line x1="6.5" y1="9" x2="18.5" y2="21" />
          <line x1="18.5" y1="9" x2="6.5" y2="21" />
        </g>
        <circle cx="12.5" cy="15" r="2.1" fill="#df6c44" />
        <g stroke="#f59e0b" strokeWidth="1.9" strokeLinecap="round">
          <line x1="23.5" y1="15.5" x2="23.5" y2="26.5" />
          <line x1="18" y1="21" x2="29" y2="21" />
          <line x1="19.8" y1="17.3" x2="27.2" y2="24.7" />
          <line x1="27.2" y1="17.3" x2="19.8" y2="24.7" />
        </g>
        <circle cx="23.5" cy="21" r="1.5" fill="#f59e0b" />
      </svg>
    );
  }

  // Claude (warm coral starburst)
  if (key.includes('claude')) {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <g stroke="#df6c44" strokeWidth="2.5" strokeLinecap="round">
          <line x1="16" y1="4.5" x2="16" y2="27.5" />
          <line x1="4.5" y1="16" x2="27.5" y2="16" />
          <line x1="7.9" y1="7.9" x2="24.1" y2="24.1" />
          <line x1="24.1" y1="7.9" x2="7.9" y2="24.1" />
          <line x1="11.5" y1="5.6" x2="20.5" y2="26.4" strokeWidth="1.9" />
          <line x1="26.4" y1="11.5" x2="5.6" y2="20.5" strokeWidth="1.9" />
        </g>
        <circle cx="16" cy="16" r="2.8" fill="#df6c44" />
      </svg>
    );
  }

  // ChatGPT (6-loop geometric blossom knot)
  if (key === 'chatgpt' || key.includes('openai')) {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
          {[0, 60, 120, 180, 240, 300].map((deg) => (
            <path
              key={deg}
              d="M16 11.4 C16 7.5 21.5 6.8 22.8 10.6 C24.0 14.0 20.5 16.5 17.5 16.0"
              transform={`rotate(${deg} 16 16)`}
            />
          ))}
        </g>
        <polygon
          points="16,12.7 18.8,14.3 18.8,17.7 16,19.3 13.2,17.7 13.2,14.3"
          stroke="currentColor"
          strokeWidth="1.5"
          fill="none"
        />
      </svg>
    );
  }

  // Codex (crisp blue terminal prompt >_)
  if (key === 'codex') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path
          d="M7.5 10.5 L14.5 16 L7.5 21.5"
          stroke="#2563eb"
          strokeWidth="3.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <line
          x1="17"
          y1="22"
          x2="25"
          y2="22"
          stroke="#2563eb"
          strokeWidth="3.1"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Cursor (isometric 3D faceted cube)
  if (key === 'cursor') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <polygon points="16,4.5 26,10.2 16,16 6,10.2" fill="#e5e7eb" stroke="#111827" strokeWidth="1.6" strokeLinejoin="round" />
        <polygon points="6,10.2 16,16 16,27.5 6,21.8" fill="#111827" stroke="#111827" strokeWidth="1.6" strokeLinejoin="round" />
        <polygon points="26,10.2 16,16 16,27.5 26,21.8" fill="#4b5563" stroke="#111827" strokeWidth="1.6" strokeLinejoin="round" />
        <polygon points="16,16 25.5,10.6 18.2,24.8" fill="#ffffff" fillOpacity="0.92" />
      </svg>
    );
  }

  // Antigravity (vibrant multi-spectrum parabolic arch)
  if (key === 'antigravity') {
    const gradId = `agGrad-${size}`;
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="4" y1="24" x2="28" y2="10" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3b82f6" />
            <stop offset="35%" stopColor="#10b981" />
            <stop offset="70%" stopColor="#f59e0b" />
            <stop offset="100%" stopColor="#ef4444" />
          </linearGradient>
        </defs>
        <path
          d="M7 24.5 C10 10.5 22 10.5 25 24.5"
          stroke={`url(#${gradId})`}
          strokeWidth="4.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Gemini (luminous 4-point star)
  if (key.includes('gemini')) {
    const gradId = `gemGrad-${size}`;
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="5" y1="5" x2="27" y2="27" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4285f4" />
            <stop offset="50%" stopColor="#8b5cf6" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
        </defs>
        <path
          d="M16 4 C17.5 11.5 20.5 14.5 28 16 C20.5 17.5 17.5 20.5 16 28 C14.5 20.5 11.5 17.5 4 16 C11.5 14.5 14.5 11.5 16 4 Z"
          fill={`url(#${gradId})`}
        />
      </svg>
    );
  }

  // Default / Braid spirograph mark
  return <img src="/brand/braid-mark.svg" alt="" width={size} height={size} style={{ display: 'block' }} />;
}

export function HarnessIcon({
  harness,
  size = 24,
  framed = false,
  active = false,
  className = '',
}: HarnessIconProps) {
  if (!framed) {
    return (
      <span
        className={`harness-icon-bare ${className}`}
        style={{ width: size, height: size }}
        title={getHarnessMeta(harness).label}
      >
        <HarnessGlyph harness={harness} size={size} />
      </span>
    );
  }

  const glyphSize = Math.round(size * 0.62);
  return (
    <span
      className={`harness-icon-tile ${active ? 'is-active' : ''} ${className}`}
      style={{ width: size, height: size, borderRadius: Math.max(8, Math.round(size * 0.24)) }}
      title={getHarnessMeta(harness).label}
    >
      <HarnessGlyph harness={harness} size={glyphSize} />
    </span>
  );
}
