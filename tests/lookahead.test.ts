import { describe, expect, it } from 'vitest';
import { LookaheadScheduler, type SchedulerBatch } from '@/core/engine/lookahead';
import type { Cue } from '@/types/subtitle';

function makeCues(count: number, stepMs = 5000): Cue[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    startMs: i * stepMs,
    endMs: i * stepMs + 4000,
    original: `Line ${i}`,
  }));
}

describe('LookaheadScheduler', () => {
  it('only translates cues within [timeMs - 5s, timeMs + 60s] and prioritizes urgent first batch', async () => {
    const cues = makeCues(30, 5000); // 0..150s
    const dispatched: SchedulerBatch[] = [];

    const scheduler = new LookaheadScheduler({
      getCues: () => cues,
      dispatchBatch: async (batch) => {
        dispatched.push(batch);
      },
    });

    scheduler.onTimeUpdate(20_000); // window 15s..80s (cues 3..16)
    await Promise.resolve();

    expect(dispatched.length).toBeGreaterThanOrEqual(2);
    // First batch is urgent <= 4 cues starting at active cue 4 (20s)
    expect(dispatched[0].items.map((i) => i.id)).toEqual([4, 5, 6, 7]);
    // Preceding 2 lines passed as context
    expect(dispatched[0].context).toEqual(['Line 2', 'Line 3']);

    // No cue past 80s (id >= 17) should be scheduled
    const allIds = dispatched.flatMap((b) => b.items.map((i) => i.id));
    expect(Math.max(...allIds)).toBeLessThanOrEqual(16);
    expect(Math.min(...allIds)).toBeGreaterThanOrEqual(3);
  });

  it('aborts out-of-window batches on seek and schedules new window immediately', async () => {
    const cues = makeCues(60, 5000); // 0..300s
    const dispatched: SchedulerBatch[] = [];
    const resolvers: Array<() => void> = [];

    const scheduler = new LookaheadScheduler({
      getCues: () => cues,
      dispatchBatch: (batch) => {
        dispatched.push(batch);
        return new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      },
    });

    scheduler.onTimeUpdate(0);
    const earlyBatch = dispatched[0];
    expect(earlyBatch.signal.aborted).toBe(false);

    // Seek far ahead to 200s
    scheduler.onSeek(200_000);
    expect(earlyBatch.signal.aborted).toBe(true);
    const lateIds = dispatched[dispatched.length - 1].items.map((i) => i.id);
    expect(lateIds.every((id) => id >= 39 && id <= 52)).toBe(true);

    resolvers.forEach((r) => r());
  });

  it('caps concurrent inflight batches and backs off after empty/failed batch', async () => {
    const cues = makeCues(24, 2000); // 0..48s, all inside 60s window
    const dispatched: SchedulerBatch[] = [];
    const resolvers: Array<() => void> = [];

    const scheduler = new LookaheadScheduler(
      {
        getCues: () => cues,
        dispatchBatch: (batch) => {
          dispatched.push(batch);
          return new Promise<void>((resolve) => {
            resolvers.push(resolve);
          });
        },
      },
      { maxInflightBatches: 2, errorBackoffMs: 5_000 },
    );

    scheduler.onTimeUpdate(0);
    expect(dispatched).toHaveLength(2);

    // Calling again while 2 batches are still inflight must NOT launch a 3rd batch
    scheduler.onTimeUpdate(0);
    expect(dispatched).toHaveLength(2);

    // Finish both batches WITHOUT marking any cue translated -> triggers error backoff
    resolvers.splice(0).forEach((r) => r());
    await Promise.resolve();
    await Promise.resolve();

    scheduler.onTimeUpdate(0);
    expect(dispatched).toHaveLength(2);

    // Explicit seek clears backoff
    scheduler.onSeek(0);
    expect(dispatched).toHaveLength(4);
  });

  it('retries pending cues and stops retrying after 3 failed attempts without stalling neighbors', async () => {
    const cues: Cue[] = [
      { id: 0, startMs: 0, endMs: 3000, original: 'Pending line', translation: '翻', pending: true },
      { id: 1, startMs: 3500, endMs: 6500, original: 'Next line' },
    ];
    let calls = 0;
    const seenIds: number[][] = [];
    const scheduler = new LookaheadScheduler(
      {
        getCues: () => cues,
        dispatchBatch: async (batch) => {
          calls++;
          seenIds.push(batch.items.map((i) => i.id));
        },
      },
      { maxInflightBatches: 1, errorBackoffMs: 0 },
    );

    // 3 failed attempts (no markTranslated)
    for (let i = 0; i < 3; i++) {
      scheduler.onTimeUpdate(0);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(calls).toBe(3);
    expect(seenIds[0]).toEqual([0, 1]);

    // 4th tick skips cues that hit retry cap
    scheduler.onTimeUpdate(0);
    await Promise.resolve();
    expect(calls).toBe(3);
  });
});
