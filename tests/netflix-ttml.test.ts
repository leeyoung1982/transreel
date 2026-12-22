import { describe, expect, it } from 'vitest';
import { parseNetflixSubtitle, parseNetflixTtml, parseWebVtt } from '@/core/parsers/netflix-ttml';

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

  it('parses webvtt-lssdh-ios8 and strips inline cue tags', () => {
    const vtt = `WEBVTT

NOTE comment line

1
00:00:01.000 --> 00:00:03.200 align:center
<c.white>I don't <i>buy</i> it.</c.white>

00:00:04.500 --> 00:00:06.000
Second line
continues here
`;
    const cues = parseWebVtt(vtt);
    expect(cues).toEqual([
      { startMs: 1000, endMs: 3200, text: "I don't buy it." },
      { startMs: 4500, endMs: 6000, text: 'Second line continues here' },
    ]);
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
