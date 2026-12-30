import { describe, expect, it } from 'vitest';
import {
  parseNetflixSubtitle,
  parseNetflixTtml,
  parseWebVtt,
  stripVttTags,
} from '@/core/parsers/netflix-ttml';

describe('netflix subtitle parser', () => {
  it('parses TTML with tickRate, nested span, and br line breaks', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000">
        <body>
          <div>
            <p begin="15000000t" end="38000000t">
              <span style="s1">First line</span><br/><span>second line</span>
            </p>
            <p begin="50000000t" dur="12000000t">It&apos;s working.</p>
          </div>
        </body>
      </tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([
      { startMs: 1500, endMs: 3800, text: 'First line second line' },
      { startMs: 5000, endMs: 6200, text: "It's working." },
    ]);
  });

  it('parses TTML with clock expressions and sorts chronologically', () => {
    const xml = `<tt><body><div>
      <p begin="00:01:02.500" end="00:01:05.000">Later</p>
      <p begin="12.5s" end="14.0s">Earlier</p>
    </div></body></tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([
      { startMs: 12500, endMs: 14000, text: 'Earlier' },
      { startMs: 62500, endMs: 65000, text: 'Later' },
    ]);
  });

  it('handles unpaired br tags in fallback parser without dropping text or following cues', () => {
    const xml = `<tt><body><div>
      <p begin="00:00:01.000" end="00:00:03.000">First line<br>second line</p>
      <p begin="00:00:04.000" end="00:00:06.000">After unpaired br</p>
    </div></body></tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([
      { startMs: 1000, endMs: 3000, text: 'First line second line' },
      { startMs: 4000, endMs: 6000, text: 'After unpaired br' },
    ]);
  });

  it('handles timed child spans, parent offsets, open-ended cues, and skips non-dialogue nodes', () => {
    const xml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling">
      <head><metadata><ttm:desc>Ignore me</ttm:desc></metadata></head>
      <body begin="10s">
        <div begin="2s" end="8s">
          <p><span begin="1s" end="2.5s">Span one</span> <span begin="2.5s" dur="1.5s">Span two</span></p>
          <p begin="4s"><span tts:ruby="base">漢字</span><span tts:ruby="text">かんじ</span><span tts:ruby="delimiter">(</span><ttm:desc>note</ttm:desc><rt>ignored</rt><rp>)</rp></p>
          <p begin="5s">Open ended</p>
        </div>
      </body>
    </tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([
      { startMs: 13000, endMs: 14500, text: 'Span one' },
      { startMs: 14500, endMs: 16000, text: 'Span two' },
      { startMs: 16000, endMs: 17000, text: '漢字' },
      { startMs: 17000, endMs: 18000, text: 'Open ended' },
    ]);
  });

  it('parses h, m, f, fractional subframe, and short clock time expressions', () => {
    const xml = `<tt xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="24"><body><div>
      <p begin="1h" end="1h">Skip zero</p>
      <p begin="1m" end="62s">Minute</p>
      <p begin="12f" end="36f">Frames</p>
      <p begin="00:00:10:12.5" end="00:00:12:00">Subframe</p>
      <p begin="1:05.500" end="1:07.000">Short clock</p>
    </div></body></tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([
      { startMs: 500, endMs: 1500, text: 'Frames' },
      { startMs: 10521, endMs: 12000, text: 'Subframe' },
      { startMs: 60000, endMs: 62000, text: 'Minute' },
      { startMs: 65500, endMs: 67000, text: 'Short clock' },
    ]);
  });

  it('parses webvtt-lssdh-ios8, skips multi-line metadata blocks, and preserves literal brackets', () => {
    const vtt = `WEBVTT

NOTE
00:00:00.100 --> 00:00:00.900
must not be parsed as cue

STYLE
::cue { color: white; }

REGION
id:top
lines:2

1
00:00:01.000 --> 00:00:03.200 align:center
<c.white>I don't <i>buy</i> it.</c.white>

0:04.500 --> 0:06.000
<sighs> a < b > c <v Host>ready</v> <00:00:05.100><music>
`;
    const cues = parseWebVtt(vtt);
    expect(cues).toEqual([
      { startMs: 1000, endMs: 3200, text: "I don't buy it." },
      { startMs: 4500, endMs: 6000, text: '<sighs> a < b > c ready <music>' },
    ]);
    expect(stripVttTags('<c.yellow><inaudible></c.yellow>')).toBe('<inaudible>');
  });

  it('auto-detects WEBVTT in parseNetflixSubtitle', () => {
    const cues = parseNetflixSubtitle('WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHi there');
    expect(cues).toEqual([{ startMs: 0, endMs: 1500, text: 'Hi there' }]);
  });

  it('parses TTML frame-based clock expressions with ttp:frameRate', () => {
    const xml = `<tt ttp:frameRate="24"><body><div>
      <p begin="00:00:10:12" end="00:00:12:00">Frame test</p>
    </div></body></tt>`;
    const cues = parseNetflixTtml(xml);
    expect(cues).toEqual([{ startMs: 10500, endMs: 12000, text: 'Frame test' }]);
  });
});
