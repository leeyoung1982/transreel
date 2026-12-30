import type { Cue, RawCue } from '@/types/subtitle';

export interface MergeOptions {
  isAsr?: boolean;
  maxChars?: number;
  maxDurationMs?: number;
  pauseGapMs?: number;
}

const SENTENCE_END_RE = /[.!?。！？…"”'’)]$/;
const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

function weightedLength(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += CJK_RE.test(ch) ? 2.2 : 1;
  }
  return w;
}

function splitLongCueText(text: string, maxWeight: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (weightedLength(trimmed) <= maxWeight) return [trimmed];

  const clauseParts = trimmed
    .split(/(?<=[,;:—–，；、])\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (clauseParts.length > 1) {
    const grouped: string[] = [];
    let buf = '';
    for (const part of clauseParts) {
      const sep = buf && CJK_RE.test(buf.slice(-1)) && CJK_RE.test(part[0]) ? '' : ' ';
      const cand = buf ? `${buf}${sep}${part}` : part;
      if (buf && weightedLength(cand) > maxWeight) {
        grouped.push(buf);
        buf = part;
      } else {
        buf = cand;
      }
    }
    if (buf) grouped.push(buf);
    if (grouped.length > 1) {
      return grouped.flatMap((g) => splitLongCueText(g, maxWeight));
    }
  }

  const words = trimmed.split(/\s+/);
  if (words.length > 1) {
    const target = weightedLength(trimmed) / 2;
    let acc = 0;
    let bestIdx = 1;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      acc += weightedLength(words[i - 1]) + (i > 1 ? 1 : 0);
      const diff = Math.abs(acc - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    const left = words.slice(0, bestIdx).join(' ').trim();
    const right = words.slice(bestIdx).join(' ').trim();
    if (left && right) {
      return [...splitLongCueText(left, maxWeight), ...splitLongCueText(right, maxWeight)];
    }
  }

  const mid = Math.max(1, Math.floor(trimmed.length / 2));
  return [...splitLongCueText(trimmed.slice(0, mid), maxWeight), ...splitLongCueText(trimmed.slice(mid), maxWeight)];
}

/**
 * Split oversized long-duration cues (e.g. ASR monoliths) on sentence/clause boundaries
 * with proportional timestamps so overlays stay compact and readable.
 */
export function splitOversizedRawCue(cue: RawCue, maxChars = 110): RawCue[] {
  const text = cue.text.replace(/\s+/g, ' ').trim();
  const durMs = cue.endMs - cue.startMs;
  if (!text || weightedLength(text) <= maxChars || durMs < 3_500) {
    return [{ startMs: cue.startMs, endMs: cue.endMs, text }];
  }

  const sentParts = text
    .split(/(?<=[.!?。！？])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  let pieces: string[] = [];
  if (sentParts.length > 1) {
    let buf = '';
    for (const part of sentParts) {
      const sep = buf && CJK_RE.test(buf.slice(-1)) && CJK_RE.test(part[0]) ? '' : ' ';
      const cand = buf ? `${buf}${sep}${part}` : part;
      if (buf && weightedLength(cand) > maxChars) {
        pieces.push(...splitLongCueText(buf, maxChars));
        buf = part;
      } else {
        buf = cand;
      }
    }
    if (buf) pieces.push(...splitLongCueText(buf, maxChars));
  } else {
    pieces = splitLongCueText(text, maxChars);
  }

  if (pieces.length <= 1) return [{ startMs: cue.startMs, endMs: cue.endMs, text }];

  const weights = pieces.map((p) => Math.max(1, p.length));
  const totalW = weights.reduce((s, w) => s + w, 0);
  const out: RawCue[] = [];
  let cursor = cue.startMs;
  for (let i = 0; i < pieces.length; i++) {
    const remaining = pieces.length - i - 1;
    let endMs: number;
    if (i === pieces.length - 1) {
      endMs = cue.endMs;
    } else {
      const rawDur = Math.round(durMs * (weights[i] / totalW));
      const minLeft = remaining * 300;
      endMs = Math.min(cue.endMs - minLeft, Math.max(cursor + 300, cursor + rawDur));
      if (endMs <= cursor) endMs = cursor + 300;
    }
    out.push({ startMs: Math.round(cursor), endMs: Math.round(endMs), text: pieces[i] });
    cursor = endMs;
  }
  return out;
}

const PREFIX_BOUNDARY_RE = /[\s,.;:!?—–\-]/;

function isWordBoundaryPrefix(full: string, prefix: string): boolean {
  if (!prefix || !full.startsWith(prefix)) return false;
  if (full.length === prefix.length) return true;
  const last = prefix.slice(-1);
  const next = full[prefix.length];
  if (CJK_RE.test(last) || CJK_RE.test(next)) return true;
  return PREFIX_BOUNDARY_RE.test(last) || PREFIX_BOUNDARY_RE.test(next);
}

function joinText(a: string, b: string, allowPrefixReplace = false): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  if (left === right) return left;
  if (allowPrefixReplace && isWordBoundaryPrefix(right, left)) return right;
  if (allowPrefixReplace && isWordBoundaryPrefix(left, right)) return left;
  // Avoid doubling CJK spaces
  const cjkEdge = CJK_RE.test(left.slice(-1)) && CJK_RE.test(right[0]);
  return cjkEdge ? `${left}${right}` : `${left} ${right}`;
}

export function mergeCues(raw: RawCue[], opts?: MergeOptions): Cue[] {
  const isAsr = Boolean(opts?.isAsr);
  const maxChars = opts?.maxChars ?? 110;
  const maxDurationMs = opts?.maxDurationMs ?? 7_000;
  const pauseGapMs = opts?.pauseGapMs ?? 800;

  const sorted = raw
    .map((c) => ({
      startMs: Math.max(0, Math.round(c.startMs)),
      endMs: Math.max(Math.round(c.startMs) + 200, Math.round(c.endMs)),
      text: c.text.replace(/\s+/g, ' ').trim(),
    }))
    .filter((c) => c.text.length > 0)
    .flatMap((c) => {
      if (isAsr) return splitOversizedRawCue(c, maxChars);
      const durMs = c.endMs - c.startMs;
      if (weightedLength(c.text) > Math.max(maxChars * 2, 220) && durMs >= 8_000) {
        return splitOversizedRawCue(c, maxChars);
      }
      return [c];
    })
    .sort((a, b) => a.startMs - b.startMs);

  const merged: RawCue[] = [];
  for (const cue of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...cue });
      continue;
    }

    // Deduplicate identical consecutive cues only when adjacent/overlapping
    if (prev.text === cue.text && cue.startMs <= prev.endMs + 250) {
      prev.endMs = Math.max(prev.endMs, cue.endMs);
      continue;
    }

    if (isAsr) {
      const gap = cue.startMs - prev.endMs;
      const combinedLen = prev.text.length + 1 + cue.text.length;
      const combinedDur = cue.endMs - prev.startMs;
      const endsSentence = SENTENCE_END_RE.test(prev.text);

      // Handle rolling ASR prefix growth ("hello" -> "hello world") without eating partial words ("No" -> "Nobody")
      if (
        isWordBoundaryPrefix(cue.text, prev.text) &&
        cue.startMs <= prev.endMs + 250 &&
        combinedDur <= maxDurationMs
      ) {
        prev.text = cue.text;
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        continue;
      }

      if (cue.startMs === prev.startMs) {
        prev.text = joinText(prev.text, cue.text, true);
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        continue;
      }

      if (
        !endsSentence &&
        gap <= pauseGapMs &&
        combinedLen <= maxChars &&
        combinedDur <= maxDurationMs
      ) {
        prev.text = joinText(prev.text, cue.text, true);
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        continue;
      }
    } else if (cue.startMs < prev.endMs) {
      const startDelta = cue.startMs - prev.startMs;
      const overlapMs = Math.min(prev.endMs, cue.endMs) - cue.startMs;
      if (
        startDelta <= 300 ||
        (startDelta < 450 && overlapMs >= 400) ||
        (cue.endMs <= prev.endMs && startDelta < 800)
      ) {
        prev.text = joinText(prev.text, cue.text, false);
        prev.endMs = Math.max(prev.endMs, cue.endMs);
        continue;
      }
    }

    merged.push({ ...cue });
  }

  // Clamp endMs <= next.startMs so captions never overlap/flicker
  for (let i = 0; i < merged.length - 1; i++) {
    if (merged[i].endMs > merged[i + 1].startMs && merged[i + 1].startMs > merged[i].startMs) {
      merged[i].endMs = merged[i + 1].startMs;
    }
  }

  return merged.map((c, idx) => ({
    id: idx,
    startMs: c.startMs,
    endMs: c.endMs,
    original: c.text,
  }));
}

/**
 * Append incoming raw cues into an existing cue list without re-indexing existing IDs,
 * preserving in-flight and completed translations while deduplicating overlapping boundaries.
 */
export function mergeIncrementalCues(
  existing: Cue[],
  incomingRaw: RawCue[],
  opts?: MergeOptions,
): { cues: Cue[]; addedCount: number } {
  if (!incomingRaw.length) return { cues: existing, addedCount: 0 };

  const incomingMerged = mergeCues(incomingRaw, { isAsr: true, ...opts });
  let nextId = existing.reduce((m, c) => Math.max(m, c.id), -1) + 1;

  const dedupedIncoming: Cue[] = [];
  for (const inc of incomingMerged) {
    const incDur = Math.max(1, inc.endMs - inc.startMs);
    const overlapsExisting = existing.some((ex) => {
      if (ex.original === inc.original && Math.abs(ex.startMs - inc.startMs) < 400) return true;
      const overlap = Math.min(ex.endMs, inc.endMs) - Math.max(ex.startMs, inc.startMs);
      if (overlap <= 0) return false;
      return overlap / incDur >= 0.6 || (Math.abs(ex.startMs - inc.startMs) < 600 && overlap >= 200);
    });
    if (overlapsExisting) continue;
    dedupedIncoming.push({
      ...inc,
      id: nextId++,
    });
  }

  if (!dedupedIncoming.length) return { cues: existing, addedCount: 0 };

  const combined = [...existing, ...dedupedIncoming].sort((a, b) => a.startMs - b.startMs);
  for (let i = 0; i < combined.length - 1; i++) {
    const cur = combined[i];
    const next = combined[i + 1];
    if (cur.endMs > next.startMs && next.startMs > cur.startMs) {
      combined[i] = { ...cur, endMs: next.startMs };
    }
  }
  return { cues: combined, addedCount: dedupedIncoming.length };
}

/**
 * Align an official target-language subtitle track onto primary cues using timestamp overlap.
 * Zero AI token cost when official dual tracks exist on Netflix or YouTube.
 */
export function alignDualTracks(primary: Cue[], secondary: RawCue[]): Cue[] {
  if (!secondary.length) return primary.map((c) => ({ ...c }));
  const sortedSec = [...secondary].sort((a, b) => a.startMs - b.startMs);
  let secCursor = 0;

  return primary.map((cue) => {
    const winStart = cue.startMs - 150;
    const winEnd = cue.endMs + 150;
    const cueDur = Math.max(1, cue.endMs - cue.startMs);

    while (secCursor < sortedSec.length && sortedSec[secCursor].endMs < winStart) {
      secCursor++;
    }

    const matched: string[] = [];
    for (let j = secCursor; j < sortedSec.length; j++) {
      const s = sortedSec[j];
      if (s.startMs > winEnd) break;

      const sMid = (s.startMs + s.endMs) / 2;
      const overlap = Math.min(cue.endMs, s.endMs) - Math.max(cue.startMs, s.startMs);
      const sDur = Math.max(1, s.endMs - s.startMs);
      const overlapRatio = Math.max(overlap / cueDur, overlap / sDur);

      if ((sMid >= winStart && sMid <= winEnd) || overlapRatio >= 0.35) {
        const t = s.text.trim();
        if (t && matched[matched.length - 1] !== t) matched.push(t);
      }
    }

    return matched.length
      ? { ...cue, nativeTranslation: matched.join(' ') }
      : { ...cue };
  });
}

export interface SubtitleToken {
  text: string;
  clickable: boolean;
}

const TOKEN_RE = /([A-Za-z0-9\u00C0-\u024F]+(?:['’][A-Za-z]+)*|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+)/g;

export function tokenizeSubtitle(text: string): SubtitleToken[] {
  const out: SubtitleToken[] = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push({ text: text.slice(lastIndex, match.index), clickable: false });
    }
    out.push({ text: match[0], clickable: true });
    lastIndex = TOKEN_RE.lastIndex;
  }
  if (lastIndex < text.length) {
    out.push({ text: text.slice(lastIndex), clickable: false });
  }
  return out;
}

export function findActiveCueIndex(cues: Cue[], timeMs: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (timeMs < c.startMs) {
      hi = mid - 1;
    } else if (timeMs >= c.endMs) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}
