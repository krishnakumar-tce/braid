import React from 'react';
import { Bookmark, Plus } from 'lucide-react';
import type { LineageChainNodeDto } from '../types';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

interface BraidedFlowProps {
  nodes: LineageChainNodeDto[];
  variant?: 'full' | 'hero' | 'compact';
  onSelectThread?: (threadId: string) => void;
  onContinueClick?: () => void;
}

function BraidConnector({ width = 88, dashed = false }: { width?: number; dashed?: boolean }) {
  const h = 34;
  const midY = h / 2;
  const midX = width / 2;
  return (
    <svg
      className="braid-connector"
      width={width}
      height={h}
      viewBox={`0 0 ${width} ${h}`}
      fill="none"
      aria-hidden="true"
    >
      {dashed ? (
        <>
          <path
            d={`M0 ${midY} C ${width * 0.3} ${midY - 10}, ${width * 0.7} ${midY + 10}, ${width} ${midY}`}
            stroke="#8b5cf6"
            strokeOpacity="0.45"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
          <path
            d={`M0 ${midY} C ${width * 0.3} ${midY + 10}, ${width * 0.7} ${midY - 10}, ${width} ${midY}`}
            stroke="#14b8a6"
            strokeOpacity="0.45"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
        </>
      ) : (
        <>
          <path
            d={`M0 ${midY} C ${width * 0.28} ${midY - 12}, ${width * 0.72} ${midY + 12}, ${width} ${midY}`}
            stroke="#7c3aed"
            strokeOpacity="0.72"
            strokeWidth="1.65"
          />
          <path
            d={`M0 ${midY} C ${width * 0.28} ${midY + 12}, ${width * 0.72} ${midY - 12}, ${width} ${midY}`}
            stroke="#10b981"
            strokeOpacity="0.7"
            strokeWidth="1.65"
          />
          <path
            d={`M0 ${midY + 1} C ${width * 0.35} ${midY - 6}, ${width * 0.65} ${midY + 6}, ${width} ${midY - 1}`}
            stroke="#38bdf8"
            strokeOpacity="0.42"
            strokeWidth="1.15"
          />
          <circle cx={midX} cy={midY} r="2.8" fill="#6d28d9" />
        </>
      )}
    </svg>
  );
}

export function BraidedFlow({
  nodes,
  variant = 'full',
  onSelectThread,
  onContinueClick,
}: BraidedFlowProps) {
  const tileSize = variant === 'full' ? 54 : variant === 'hero' ? 48 : 38;
  const connWidth = variant === 'full' ? 88 : variant === 'hero' ? 56 : 44;
  const showLabels = variant === 'full';

  return (
    <div className={`braided-flow variant-${variant}`}>
      {nodes.map((node, idx) => {
        const meta = getHarnessMeta(node.harness);
        const isClickable = Boolean(onSelectThread && !node.isCurrent);
        return (
          <React.Fragment key={`${node.id}-${idx}`}>
            {idx > 0 && <BraidConnector width={connWidth} />}
            <button
              type="button"
              className={`braid-node ${node.isCurrent ? 'is-current' : ''} ${isClickable ? 'is-clickable' : ''}`}
              onClick={() => {
                if (onSelectThread) onSelectThread(node.id);
              }}
              title={`${meta.label}: ${node.title}`}
            >
              <HarnessIcon harness={node.harness} size={tileSize} framed active={node.isCurrent} />
              {showLabels && (
                <div className="braid-node-caption">
                  <span className="braid-node-name">{meta.shortLabel}</span>
                  <span className="braid-node-role">{node.roleLabel}</span>
                </div>
              )}
            </button>
          </React.Fragment>
        );
      })}

      {/* When single thread with no downstream link yet, invite cross-harness continuation */}
      {nodes.length === 1 && onContinueClick && (
        <>
          <BraidConnector width={connWidth} dashed />
          <button
            type="button"
            className="braid-node braid-node-next is-clickable"
            onClick={onContinueClick}
            title="Continue this thread in another AI app"
          >
            <span
              className="harness-icon-tile harness-icon-tile-dashed"
              style={{
                width: tileSize,
                height: tileSize,
                borderRadius: Math.max(8, Math.round(tileSize * 0.24)),
              }}
            >
              <Plus size={Math.round(tileSize * 0.42)} />
            </span>
            {showLabels && (
              <div className="braid-node-caption">
                <span className="braid-node-name">Continue in…</span>
                <span className="braid-node-role">Next app</span>
              </div>
            )}
          </button>
        </>
      )}
    </div>
  );
}

interface ConvergingBraidProps {
  participants: string[];
  onClickCheckpoint?: () => void;
}

export function ConvergingBraid({ participants, onClickCheckpoint }: ConvergingBraidProps) {
  const unique = Array.from(new Set(participants.filter((p) => p !== 'user'))).slice(0, 3);
  const shown = unique.length > 0 ? unique : ['claude-code', 'codex'];

  return (
    <div className="converging-braid">
      <div className="converging-sources">
        {shown.map((p) => (
          <HarnessIcon key={p} harness={p} size={42} framed />
        ))}
      </div>

      <svg
        className="converging-svg"
        width="148"
        height={shown.length > 2 ? 120 : 92}
        viewBox="0 0 148 92"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M0 24 C 46 24, 54 62, 92 54 C 114 49, 124 46, 142 46"
          stroke="#6d28d9"
          strokeWidth="2"
          strokeOpacity="0.82"
        />
        <path
          d="M0 68 C 46 68, 54 30, 92 38 C 114 43, 124 46, 142 46"
          stroke="#10b981"
          strokeWidth="2"
          strokeOpacity="0.78"
        />
        <path
          d="M136 41 L143 46 L136 51"
          stroke="#6d28d9"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <button
        type="button"
        className="converging-target"
        onClick={onClickCheckpoint}
        title="Open Saved Checkpoint"
      >
        <Bookmark size={22} />
      </button>
    </div>
  );
}
