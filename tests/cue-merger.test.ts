import { describe, expect, it } from 'vitest';
import {
  alignDualTracks,
  findActiveCueIndex,
  mergeCues,
  mergeIncrementalCues,
  splitOversizedRawCue,
  tokenizeSubtitle,
} from '@/core/parsers/cue-merger';

describe('cue-merger', () => {
  it('merges ASR fragments until sentence end or pause gap', () => {
    const cues = mergeCues(
      [
        { startMs: 0, endMs: 900, text: 'When you build' },
        { startMs: 1000, endMs: 2100, text: 'a real product.' },
        { startMs: 2300, endMs: 3200, text: 'Users notice' },
        { startMs: 4500, endMs: 5600, text: 'the speed immediately' },
      ],
      { isAsr: true, pauseGapMs: 800 },
    );

    expect(cues).toHaveLength(3);
    expect(cues[0]).toMatchObject({ id: 0, startMs: 0, endMs: 2100, original: 'When you build a real product.' });
    expect(cues[1]).toMatchObject({ id: 1, startMs: 2300, endMs: 3200, original: 'Users notice' });
    expect(cues[2]).toMatchObject({ id: 2, startMs: 4500, endMs: 5600, original: 'the speed immediately' });
  });

  it('clamps overlapping cue end times and deduplicates adjacent lines', () => {
    const cues = mergeCues([
      { startMs: 1000, endMs: 4000, text: 'Hello' },
      { startMs: 2000, endMs: 4500, text: 'Hello' },
      { startMs: 3500, endMs: 5500, text: 'World' },
    ]);

    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ startMs: 1000, endMs: 3500, original: 'Hello' });
    expect(cues[1]).toMatchObject({ startMs: 3500, endMs: 5500, original: 'World' });
  });

  it('aligns official secondary track onto primary cues by timestamp overlap', () => {
    const primary = mergeCues([
      { startMs: 1000, endMs: 3000, text: "I don't buy it." },
      { startMs: 3500, endMs: 5000, text: 'Are you sure?' },
    ]);
    const aligned = alignDualTracks(primary, [
      { startMs: 1050, endMs: 2950, text: '我不信。' },
      { startMs: 3400, endMs: 4100, text: '你确定吗？' },
      { startMs: 4150, endMs: 4950, text: '真的吗？' },
    ]);

    expect(aligned[0].nativeTranslation).toBe('我不信。');
    expect(aligned[1].nativeTranslation).toBe('你确定吗？ 真的吗？');
  });

  it('tokenizes English contractions and punctuation cleanly', () => {
    const tokens = tokenizeSubtitle("I don't buy it!");
    expect(tokens).toEqual([
      { text: 'I', clickable: true },
      { text: ' ', clickable: false },
      { text: "don't", clickable: true },
      { text: ' ', clickable: false },
      { text: 'buy', clickable: true },
      { text: ' ', clickable: false },
      { text: 'it', clickable: true },
      { text: '!', clickable: false },
    ]);
  });

  it('binary searches active cue index accurately', () => {
    const cues = mergeCues([
      { startMs: 0, endMs: 1000, text: 'One' },
      { startMs: 2000, endMs: 4000, text: 'Two' },
    ]);
    expect(findActiveCueIndex(cues, 500)).toBe(0);
    expect(findActiveCueIndex(cues, 1500)).toBe(-1);
    expect(findActiveCueIndex(cues, 2000)).toBe(1);
    expect(findActiveCueIndex(cues, 4000)).toBe(-1);
  });

  it('appends incremental ASR cues without re-indexing existing IDs or losing translations', () => {
    const existing = [
      { id: 0, startMs: 0, endMs: 4000, original: 'First line.', translation: '第一句。' },
      { id: 1, startMs: 4200, endMs: 8000, original: 'Second line.', translation: '第二句。' },
    ];

    // Chunk arriving from a seek jump ahead (60s..68s) with one duplicate overlap cue
    const jumpRes = mergeIncrementalCues(existing, [
      { startMs: 4300, endMs: 7900, text: 'Second line duplicate.' },
      { startMs: 60000, endMs: 64000, text: 'Later sentence.' },
    ]);
    expect(jumpRes.addedCount).toBe(1);
    expect(jumpRes.cues).toHaveLength(3);
    expect(jumpRes.cues[0]).toMatchObject({ id: 0, translation: '第一句。' });
    expect(jumpRes.cues[1]).toMatchObject({ id: 1, translation: '第二句。' });
    expect(jumpRes.cues[2]).toMatchObject({ id: 2, startMs: 60000, endMs: 64000, original: 'Later sentence.' });

    // Middle backfill chunk (20s..25s) inserts sorted while preserving all existing IDs
    const midRes = mergeIncrementalCues(jumpRes.cues, [
      { startMs: 20000, endMs: 25000, text: 'Middle sentence.' },
    ]);
    expect(midRes.addedCount).toBe(1);
    expect(midRes.cues.map((c) => c.id)).toEqual([0, 1, 3, 2]);
    expect(midRes.cues[0].translation).toBe('第一句。');
    expect(midRes.cues[1].translation).toBe('第二句。');
    expect(midRes.cues[2].original).toBe('Middle sentence.');
    expect(midRes.cues[3].original).toBe('Later sentence.');
  });

  it('splits an oversized 25s ASR monologue into short readable cues with monotonic timestamps', () => {
    const monologue =
      "Question, you know, I think whenever I'm on set in different sets, I think the most that I learn is from the crew and how different departments need different things and just being able to use that and making sure that everybody has what they need and their tools that they need to be able to move forward. So I think with Euphoria especially, just making sure that everybody can give their 100%. I'm really excited. I can't wait. I don't really have anything.";
    const parts = splitOversizedRawCue({ startMs: 0, endMs: 25600, text: monologue });
    expect(parts.length).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < parts.length; i++) {
      expect(parts[i].text.length).toBeLessThanOrEqual(115);
      expect(parts[i].endMs).toBeGreaterThan(parts[i].startMs);
      if (i > 0) expect(parts[i].startMs).toBeGreaterThanOrEqual(parts[i - 1].endMs);
    }
    expect(parts[0].startMs).toBe(0);
    expect(parts[parts.length - 1].endMs).toBe(25600);

    const merged = mergeCues([{ startMs: 0, endMs: 25600, text: monologue }], { isAsr: true });
    expect(merged.length).toBeGreaterThanOrEqual(5);
  });

  it('merges simultaneous and staggered official cues without clamping words away', () => {
    const cues = mergeCues([
      { startMs: 1000, endMs: 3500, text: '- Are you coming?' },
      { startMs: 1000, endMs: 3600, text: '- Almost ready.' },
      { startMs: 5000, endMs: 7500, text: 'First speaker' },
      { startMs: 5150, endMs: 7600, text: 'Second speaker' },
      { startMs: 9000, endMs: 12000, text: 'Main dialogue' },
      { startMs: 9600, endMs: 10800, text: '[SIGN TEXT]' },
    ]);

    expect(cues).toEqual([
      { id: 0, startMs: 1000, endMs: 3600, original: '- Are you coming? - Almost ready.' },
      { id: 1, startMs: 5000, endMs: 7600, original: 'First speaker Second speaker' },
      { id: 2, startMs: 9000, endMs: 12000, original: 'Main dialogue [SIGN TEXT]' },
    ]);
  });

  it('keeps long official cues intact and preserves identical text across long pauses', () => {
    const line =
      'This is a perfectly normal two-line official Netflix subtitle that happens to exceed one hundred and ten characters slightly.';
    const cues = mergeCues([
      { startMs: 0, endMs: 5000, text: line },
      { startMs: 6000, endMs: 7000, text: 'Hello' },
      { startMs: 11000, endMs: 12000, text: 'Hello' },
    ]);

    expect(cues).toHaveLength(3);
    expect(cues[0].original).toBe(line);
    expect(cues[1]).toMatchObject({ startMs: 6000, endMs: 7000, original: 'Hello' });
    expect(cues[2]).toMatchObject({ startMs: 11000, endMs: 12000, original: 'Hello' });
  });

  it('enforces word boundaries on ASR prefix growth so first words are never dropped', () => {
    const cues = mergeCues(
      [
        { startMs: 0, endMs: 400, text: 'No' },
        { startMs: 450, endMs: 1400, text: 'Nobody knows' },
        { startMs: 3000, endMs: 3500, text: 'hello' },
        { startMs: 3550, endMs: 4500, text: 'hello world.' },
        { startMs: 6000, endMs: 6400, text: 'Wait' },
        { startMs: 6450, endMs: 7200, text: 'Waiting' },
      ],
      { isAsr: true },
    );

    expect(cues).toHaveLength(3);
    expect(cues[0].original).toBe('No Nobody knows');
    expect(cues[1].original).toBe('hello world.');
    expect(cues[2].original).toBe('Wait Waiting');
  });

  it('keeps distinct rapid non-overlapping incremental cues within 600ms', () => {
    const existing = [
      { id: 0, startMs: 1000, endMs: 1200, original: 'Hey', translation: '嘿' },
    ];
    const res = mergeIncrementalCues(existing, [
      { startMs: 1250, endMs: 1550, text: 'Wait.' },
    ]);
    expect(res.addedCount).toBe(1);
    expect(res.cues.map((c) => c.original)).toEqual(['Hey', 'Wait.']);
  });
});
