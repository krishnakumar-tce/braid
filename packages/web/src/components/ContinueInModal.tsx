import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Link2, X } from 'lucide-react';
import type { ThreadDetailDto } from '../types';
import { buildTailoredHandoffPrompt, extractThreadArtifacts, formatRelativeTime } from '../utils';
import { getHarnessMeta, HarnessIcon } from './HarnessIcon';

const TARGET_APPS = [
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'claude-chat', label: 'Claude' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'gemini-mac', label: 'Gemini' },
  { id: 'grok-bot', label: 'Grok Bot' },
  { id: 'claude-duet', label: 'Claude Duet' },
];

interface ContinueInModalProps {
  detail: ThreadDetailDto;
  onClose: () => void;
  onCopied: (message: string) => void;
}

export function ContinueInModal({ detail, onClose, onCopied }: ContinueInModalProps) {
  const latestCp = detail.checkpoints[0] ?? null;
  const artifacts = useMemo(() => extractThreadArtifacts(detail), [detail]);

  // Default to a different harness than the current thread so handoff feels natural
  const defaultTarget = useMemo(() => {
    const curr = detail.thread.harness;
    const alt = TARGET_APPS.find((a) => a.id !== curr && !(curr.includes('claude') && a.id.includes('claude')));
    return alt?.id ?? 'chatgpt';
  }, [detail.thread.harness]);

  const [target, setTarget] = useState<string>(defaultTarget);
  const [nextTask, setNextTask] = useState<string>(
    latestCp?.nextStep || `Continue working on "${detail.thread.title}" from where we left off.`,
  );
  const [includeCheckpoint, setIncludeCheckpoint] = useState<boolean>(Boolean(latestCp));
  const [includeDecisions, setIncludeDecisions] = useState<boolean>(
    Boolean(latestCp && latestCp.decisions.length > 0),
  );
  const [includeQuestions, setIncludeQuestions] = useState<boolean>(
    Boolean(latestCp && latestCp.openQuestions.length > 0),
  );
  const [includeFiles, setIncludeFiles] = useState<boolean>(false);
  const [includeFullConversation, setIncludeFullConversation] = useState<boolean>(false);
  const [showPreview, setShowPreview] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const promptText = useMemo(
    () =>
      buildTailoredHandoffPrompt({
        targetHarness: target,
        detail,
        nextTask,
        includeCheckpoint,
        includeDecisions,
        includeQuestions,
        includeFiles,
        includeFullConversation,
      }),
    [
      target,
      detail,
      nextTask,
      includeCheckpoint,
      includeDecisions,
      includeQuestions,
      includeFiles,
      includeFullConversation,
    ],
  );

  const targetMeta = getHarnessMeta(target);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      onCopied(`Copied handoff prompt for ${targetMeta.shortLabel}`);
      setTimeout(() => {
        setCopied(false);
        onClose();
      }, 650);
    } catch {
      onCopied('Clipboard permission denied');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Continue in another app">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">Continue in…</h2>
            <div className="modal-subtitle">
              {detail.thread.title}
              {detail.thread.workspace && detail.thread.workspace !== 'default'
                ? ` · ${detail.thread.workspace}`
                : ` · ${getHarnessMeta(detail.thread.harness).label}`}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="target-grid">
            {TARGET_APPS.map((app) => {
              const isSelected = target === app.id;
              return (
                <button
                  key={app.id}
                  type="button"
                  className={`target-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setTarget(app.id)}
                >
                  {isSelected && (
                    <span className="target-check" aria-hidden="true">
                      <Check size={11} strokeWidth={3} />
                    </span>
                  )}
                  <HarnessIcon harness={app.id} size={38} framed />
                  <span className="target-label">{app.label}</span>
                </button>
              );
            })}
          </div>

          <div className="modal-section">
            <label className="modal-label" htmlFor="continue-next-task">
              Next task
            </label>
            <textarea
              id="continue-next-task"
              className="modal-textarea"
              rows={2}
              value={nextTask}
              onChange={(e) => setNextTask(e.target.value)}
              placeholder="Describe what the next AI app should focus on..."
            />
          </div>

          <div className="modal-section">
            <div className="modal-section-row">
              <span className="modal-label">Include in handoff</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowPreview((v) => !v)}
              >
                {showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
                {showPreview ? 'Hide preview' : 'Preview'}
              </button>
            </div>

            <div className="checklist-box">
              <label className={`check-row ${!latestCp ? 'is-muted' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeCheckpoint}
                  disabled={!latestCp}
                  onChange={(e) => setIncludeCheckpoint(e.target.checked)}
                />
                <span>Latest checkpoint</span>
                <span className="check-meta">
                  {latestCp ? formatRelativeTime(latestCp.updatedAt) : 'None'}
                </span>
              </label>

              <label className={`check-row ${!latestCp || latestCp.decisions.length === 0 ? 'is-muted' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeDecisions}
                  disabled={!latestCp || latestCp.decisions.length === 0}
                  onChange={(e) => setIncludeDecisions(e.target.checked)}
                />
                <span>Decisions</span>
                <span className="check-meta">{latestCp?.decisions.length ?? 0}</span>
              </label>

              <label className={`check-row ${!latestCp || latestCp.openQuestions.length === 0 ? 'is-muted' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeQuestions}
                  disabled={!latestCp || latestCp.openQuestions.length === 0}
                  onChange={(e) => setIncludeQuestions(e.target.checked)}
                />
                <span>Open questions</span>
                <span className="check-meta">{latestCp?.openQuestions.length ?? 0}</span>
              </label>

              <label className={`check-row ${artifacts.length === 0 ? 'is-muted' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeFiles}
                  disabled={artifacts.length === 0}
                  onChange={(e) => setIncludeFiles(e.target.checked)}
                />
                <span>Files &amp; artifacts</span>
                <span className="check-meta">{artifacts.length}</span>
              </label>

              <label className={`check-row ${detail.turns.length === 0 ? 'is-muted' : ''}`}>
                <input
                  type="checkbox"
                  checked={includeFullConversation}
                  disabled={detail.turns.length === 0}
                  onChange={(e) => setIncludeFullConversation(e.target.checked)}
                />
                <span>Full conversation</span>
                <span className="check-meta">{detail.turns.length} turns</span>
              </label>
            </div>
          </div>

          {showPreview && (
            <pre className="prompt-preview">{promptText}</pre>
          )}
        </div>

        <div className="modal-footer-wrap">
          <div className="modal-note">
            <Link2 size={14} />
            <span>
              Braid keeps a link to the original thread (<code>{detail.braidUri}</code>).
            </span>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn-soft" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn-violet" onClick={() => void handleCopy()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copied!' : `Copy prompt for ${targetMeta.shortLabel}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
