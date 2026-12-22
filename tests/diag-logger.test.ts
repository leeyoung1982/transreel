import { describe, expect, it } from 'vitest';
import {
  createDiagEntry,
  formatDiagLogs,
  sanitizeLogData,
  sanitizeUrlForLog,
  trimDiagLogs,
  type DiagLogEntry,
} from '@/core/debug/logger';

describe('diagnostic logger', () => {
  it('strips query strings and hashes from URLs', () => {
    expect(
      sanitizeUrlForLog('https://rr1.googlevideo.com/videoplayback?sig=secret&pot=xyz#frag'),
    ).toBe('https://rr1.googlevideo.com/videoplayback');
    expect(sanitizeUrlForLog('/shorts/BSzqx78hIB0?feature=share')).toBe('/shorts/BSzqx78hIB0');
  });

  it('redacts sensitive keys, Bearer headers, sk- keys, and URL queries in detail/data', () => {
    const clean = sanitizeLogData({
      apiKey: 'sk-abc1234567890',
      authToken: 'secret',
      pot: 'xyz',
      url: 'https://video.twimg.com/a.m3u8?tag=14&sig=999',
      msg: 'Bearer my-secret-token and sk-9876543210abcd',
      count: 3,
      ok: true,
    });
    expect(clean).toEqual({
      apiKey: '[redacted]',
      authToken: '[redacted]',
      pot: '[redacted]',
      url: 'https://video.twimg.com/a.m3u8?...',
      msg: 'Bearer [redacted] and [redacted]',
      count: 3,
      ok: true,
    });
  });

  it('trims ring buffer to max length and formats log entries cleanly', () => {
    const entries: DiagLogEntry[] = Array.from({ length: 10 }, (_, i) =>
      createDiagEntry({
        ts: 1700000000000 + i * 1000,
        level: i % 2 === 0 ? 'info' : 'error',
        scope: 'asr',
        event: `ev-${i}`,
        detail: `detail-${i}`,
        data: { idx: i },
      }),
    );
    const trimmed = trimDiagLogs(entries, 3);
    expect(trimmed).toHaveLength(3);
    expect(trimmed.map((e) => e.event)).toEqual(['ev-7', 'ev-8', 'ev-9']);

    const formatted = formatDiagLogs(trimmed.slice(0, 1));
    expect(formatted).toContain('[ERROR] [asr] ev-7 | detail-7 | idx=7');
  });
});
