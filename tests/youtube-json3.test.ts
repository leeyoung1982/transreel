import { describe, expect, it } from 'vitest';
import {
  decodeHtmlEntities,
  extractYouTubeVideoId,
  isYouTubeShortsPath,
  parseYouTubeJson3,
  parseYouTubePayload,
  parseYouTubeXml,
} from '@/core/parsers/youtube-json3';

describe('youtube-json3 parser', () => {
  it('parses manual json3 events and decodes HTML entities', () => {
    const raw = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello &amp; welcome' }] },
        { tStartMs: 2200, dDurationMs: 1800, segs: [{ utf8: 'It&#39;s a test\n' }, { utf8: 'line.' }] },
        { tStartMs: 4000, dDurationMs: 500, segs: [{ utf8: '   ' }] },
      ],
    });

    const cues = parseYouTubeJson3(raw);
    expect(cues).toEqual([
      { startMs: 0, endMs: 2000, text: 'Hello & welcome' },
      { startMs: 2200, endMs: 4000, text: "It's a test line." },
    ]);
  });

  it('merges aAppend duplicate events and clamps overlapping rolling ASR cues', () => {
    const cues = parseYouTubeJson3({
      events: [
        { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'first phrase' }] },
        { tStartMs: 1500, dDurationMs: 2600, aAppend: 1, segs: [{ utf8: 'first phrase' }] },
        { tStartMs: 2500, dDurationMs: 2000, segs: [{ utf8: 'second phrase' }] },
      ],
    });

    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ startMs: 1000, endMs: 2500, text: 'first phrase' });
    expect(cues[1]).toEqual({ startMs: 2500, endMs: 4500, text: 'second phrase' });
  });

  it('parses legacy XML transcript fallback', () => {
    const xml = `<?xml version="1.0" encoding="utf-8" ?>
      <transcript>
        <text start="1.5" dur="2.2">Don&apos;t miss this &quot;moment&quot;</text>
        <text start="4.0" dur="1.5">Next line</text>
      </transcript>`;
    const cues = parseYouTubeXml(xml);
    expect(cues).toEqual([
      { startMs: 1500, endMs: 3700, text: 'Don\'t miss this "moment"' },
      { startMs: 4000, endMs: 5500, text: 'Next line' },
    ]);
  });

  it('parses srv3 XML timedtext format via parseYouTubePayload', () => {
    const xml = `<timedtext><body><p t="500" d="1500"><s>Hello </s><s>world</s></p></body></timedtext>`;
    const cues = parseYouTubePayload(xml);
    expect(cues).toEqual([{ startMs: 500, endMs: 2000, text: 'Hello world' }]);
  });

  it('decodes numeric hex and decimal entities', () => {
    expect(decodeHtmlEntities('&#65;&#x42;&lt;c&gt;')).toBe('AB<c>');
  });

  it('extracts video IDs across watch, shorts, live, and embed URLs', () => {
    expect(extractYouTubeVideoId('?v=dQw4w9WgXcQ&t=5', '/watch')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('', '/shorts/abcDEF12345')).toBe('abcDEF12345');
    expect(extractYouTubeVideoId('', '/live/xyz98765432')).toBe('xyz98765432');
    expect(extractYouTubeVideoId('', '/embed/emB3dVideo1')).toBe('emB3dVideo1');
    expect(extractYouTubeVideoId('', '/')).toBe('');
    expect(isYouTubeShortsPath('/shorts/abcDEF12345')).toBe(true);
    expect(isYouTubeShortsPath('/watch')).toBe(false);
  });
});
