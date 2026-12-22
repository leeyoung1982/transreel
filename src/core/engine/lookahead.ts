import type { Cue } from '@/types/subtitle';
import type { BatchTranslateItem } from '@/types/messages';

export interface SchedulerBatch {
  batchId: string;
  items: BatchTranslateItem[];
  context: string[];
  signal: AbortSignal;
}

export interface LookaheadCallbacks {
  dispatchBatch: (batch: SchedulerBatch) => Promise<void>;
  getCues: () => Cue[];
}

export interface LookaheadOptions {
  windowBehindMs?: number;
  windowAheadMs?: number;
  firstBatchSize?: number;
  batchSize?: number;
  maxInflightBatches?: number;
  errorBackoffMs?: number;
}

/**
 * Lookahead subtitle scheduler:
 * - Translates only [timeMs - 5s, timeMs + 60s] so abandoned videos waste minimal tokens.
 * - Sends an urgent small batch (<= 4 cues) right around current playback position first.
 * - Caps concurrent batches (default 2) and backs off after empty/failed batches.
 * - Cancels out-of-window batches immediately on seek.
 */
export class LookaheadScheduler {
  private readonly behindMs: number;
  private readonly aheadMs: number;
  private readonly firstBatchSize: number;
  private readonly batchSize: number;
  private readonly maxInflightBatches: number;
  private readonly errorBackoffMs: number;
  private readonly cb: LookaheadCallbacks;

  private readonly translatedIds = new Set<number>();
  private readonly cueRetries = new Map<number, number>();
  private readonly inflightBatches = new Map<
    string,
    { ids: Set<number>; minStartMs: number; maxEndMs: number; controller: AbortController }
  >();
  private seq = 0;
  private retryNotBefore = 0;
  private disposed = false;

  constructor(cb: LookaheadCallbacks, opts?: LookaheadOptions) {
    this.cb = cb;
    this.behindMs = opts?.windowBehindMs ?? 5_000;
    this.aheadMs = opts?.windowAheadMs ?? 60_000;
    this.firstBatchSize = opts?.firstBatchSize ?? 4;
    this.batchSize = opts?.batchSize ?? 8;
    this.maxInflightBatches = opts?.maxInflightBatches ?? 2;
    this.errorBackoffMs = opts?.errorBackoffMs ?? 2_500;
  }

  markTranslated(id: number): void {
    this.translatedIds.add(id);
  }

  reset(): void {
    this.cancelAll();
    this.translatedIds.clear();
    this.cueRetries.clear();
    this.retryNotBefore = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll();
  }

  cancelAll(): void {
    for (const batch of this.inflightBatches.values()) {
      batch.controller.abort();
    }
    this.inflightBatches.clear();
  }

  onSeek(timeMs: number): void {
    if (this.disposed) return;
    this.retryNotBefore = 0;
    this.cueRetries.clear();
    const winStart = timeMs - this.behindMs;
    const winEnd = timeMs + this.aheadMs;

    for (const [batchId, batch] of Array.from(this.inflightBatches.entries())) {
      const overlaps = batch.maxEndMs >= winStart && batch.minStartMs <= winEnd;
      if (!overlaps) {
        batch.controller.abort();
        this.inflightBatches.delete(batchId);
      }
    }
    this.onTimeUpdate(timeMs);
  }

  onTimeUpdate(timeMs: number): void {
    if (this.disposed) return;
    if (Date.now() < this.retryNotBefore) return;
    const slots = Math.max(0, this.maxInflightBatches - this.inflightBatches.size);
    if (slots === 0) return;

    const cues = this.cb.getCues();
    if (!cues.length) return;

    const winStart = Math.max(0, timeMs - this.behindMs);
    const winEnd = timeMs + this.aheadMs;

    const inflightIds = new Set<number>();
    for (const b of this.inflightBatches.values()) {
      for (const id of b.ids) inflightIds.add(id);
    }

    const needed: Cue[] = [];
    for (const cue of cues) {
      if (cue.endMs < winStart) continue;
      if (cue.startMs > winEnd) break;
      if (
        this.translatedIds.has(cue.id) ||
        inflightIds.has(cue.id) ||
        (cue.translation && !cue.pending) ||
        (this.cueRetries.get(cue.id) || 0) >= 3
      ) {
        continue;
      }
      needed.push(cue);
    }
    if (!needed.length) return;

    // Sort priority: cues active/just ahead of playback time first
    needed.sort((a, b) => {
      const aActive = a.endMs >= timeMs ? 0 : 1;
      const bActive = b.endMs >= timeMs ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.startMs - b.startMs;
    });

    // Build first urgent batch (<= 4 cues) then regular batches (<= 8 cues)
    const groups: Cue[][] = [];
    let cursor = 0;
    const hasActiveInflight = this.inflightBatches.size > 0;
    if (!hasActiveInflight) {
      groups.push(needed.slice(0, this.firstBatchSize));
      cursor = this.firstBatchSize;
    }
    while (cursor < needed.length) {
      groups.push(needed.slice(cursor, cursor + this.batchSize));
      cursor += this.batchSize;
    }

    for (const group of groups.slice(0, slots)) {
      if (!group.length) continue;
      this.launchGroup(group, cues);
    }
  }

  private launchGroup(group: Cue[], allCues: Cue[]): void {
    const batchId = `b${++this.seq}`;
    const controller = new AbortController();
    const ids = new Set(group.map((c) => c.id));
    const minStartMs = Math.min(...group.map((c) => c.startMs));
    const maxEndMs = Math.max(...group.map((c) => c.endMs));

    const firstId = group[0].id;
    const firstIdx = allCues.findIndex((c) => c.id === firstId);
    const context =
      firstIdx > 0
        ? allCues.slice(Math.max(0, firstIdx - 2), firstIdx).map((c) => c.original)
        : [];

    this.inflightBatches.set(batchId, { ids, minStartMs, maxEndMs, controller });

    const items: BatchTranslateItem[] = group.map((c) => ({ id: c.id, text: c.original }));
    void this.cb
      .dispatchBatch({ batchId, items, context, signal: controller.signal })
      .catch(() => {})
      .finally(() => {
        this.inflightBatches.delete(batchId);
        if (controller.signal.aborted || this.disposed) return;
        let anyTranslated = false;
        for (const id of ids) {
          if (this.translatedIds.has(id)) {
            anyTranslated = true;
            this.cueRetries.delete(id);
          } else {
            this.cueRetries.set(id, (this.cueRetries.get(id) || 0) + 1);
          }
        }
        if (!anyTranslated) {
          this.retryNotBefore = Date.now() + this.errorBackoffMs;
        }
      });
  }
}
