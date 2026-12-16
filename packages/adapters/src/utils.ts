import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IngestionCursor } from '@braid/core';

export function sha256String(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function deriveTitle(firstUserText: string | undefined, fallback: string): string {
  if (!firstUserText) return fallback;
  const singleLine = firstUserText
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return fallback;
  return singleLine.length > 90 ? `${singleLine.slice(0, 87).trim()}...` : singleLine;
}

export interface FileStatSnapshot {
  size: number;
  mtimeMs: number;
}

export function statFileSafe(filePath: string): FileStatSnapshot | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    return { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
  } catch {
    return null;
  }
}

export function isUnchanged(stat: FileStatSnapshot, cursor: IngestionCursor | null): boolean {
  if (!cursor) return false;
  return cursor.fileSize === stat.size && cursor.mtimeMs === stat.mtimeMs;
}

/**
 * Parses a JSONL file cleanly, skipping malformed or incomplete trailing lines.
 */
export function parseJsonlObjects(rawText: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore partial/malformed trailing line during active writes
    }
  }
  return out;
}

export function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>;
        const type = typeof b.type === 'string' ? b.type : '';
        if (type === 'thinking' || type === 'tool_use' || type === 'tool_result') {
          continue;
        }
        if (typeof b.text === 'string') {
          parts.push(b.text);
        } else if (typeof b.content === 'string') {
          parts.push(b.content);
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}
