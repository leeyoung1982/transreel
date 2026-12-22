import { describe, expect, it } from 'vitest';
import { exportSegmentsToMarkdown, exportSegmentsToSrt } from '@/core/asr/export';

describe('asr exporters', () => {
  const sample = [
    { id: 1, startMs: 1200, endMs: 3800, original: 'Welcome back.', translation: '欢迎回来。' },
    { id: 2, startMs: 4000, original: 'Let us dive in.', translation: '我们开始吧。' },
  ];

  it('exports bilingual markdown with timestamps', () => {
    const md = exportSegmentsToMarkdown('My Podcast', sample);
    expect(md).toContain('# My Podcast');
    expect(md).toContain('**[00:01]**');
    expect(md).toContain('Welcome back.');
    expect(md).toContain('> 欢迎回来。');
  });

  it('exports valid bilingual SRT with auto end-time fallback', () => {
    const srt = exportSegmentsToSrt(sample);
    expect(srt).toContain('1\n00:00:01,200 --> 00:00:03,800\nWelcome back.\n欢迎回来。');
    expect(srt).toContain('2\n00:00:04,000 --> 00:00:07,000\nLet us dive in.\n我们开始吧。');
  });
});
