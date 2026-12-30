import type { Cue } from '@/types/subtitle';

export const TIMELINE_WINDOW_HALF_MS = 25_000;
export const TIMELINE_BUFFER_MS = 4_000;
export const TIMELINE_REANCHOR_MS = 2_000;

export interface TimelineSegment {
  cueIndex: number;
  cue: Cue;
  leftPct: number;
  widthPct: number;
}

export function computeVisibleTimelineSegments(
  cues: Cue[],
  anchorMs: number,
  windowHalfMs = TIMELINE_WINDOW_HALF_MS,
  bufferMs = TIMELINE_BUFFER_MS,
): TimelineSegment[] {
  if (!cues.length || windowHalfMs <= 0) return [];

  const minEnd = anchorMs - (windowHalfMs + bufferMs);
  const maxStart = anchorMs + (windowHalfMs + bufferMs);
  const spanMs = windowHalfMs * 2;

  // Binary search for the first cue whose endMs >= minEnd (cues are sorted and non-overlapping).
  let lo = 0;
  let hi = cues.length - 1;
  let first = cues.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].endMs >= minEnd) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const out: TimelineSegment[] = [];
  for (let i = first; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startMs > maxStart) break;
    const leftPct = 50 + ((cue.startMs - anchorMs) / spanMs) * 100;
    const widthPct = Math.max(0.25, ((cue.endMs - cue.startMs) / spanMs) * 100);
    out.push({ cueIndex: i, cue, leftPct, widthPct });
  }
  return out;
}

export function formatTimelineTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function clampTooltipLeftPx(
  rawX: number,
  containerWidth: number,
  tooltipWidth = 300,
  margin = 12,
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return rawX;
  const half = tooltipWidth / 2;
  if (containerWidth < tooltipWidth + margin * 2) {
    return containerWidth / 2;
  }
  return Math.max(half + margin, Math.min(containerWidth - half - margin, rawX));
}
