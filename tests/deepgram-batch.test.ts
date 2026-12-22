import { describe, expect, it } from 'vitest';
import {
  buildDeepgramPrerecordedUrl,
  parseDeepgramPrerecordedCues,
  parseHlsAudioPlaylist,
  parseHlsMasterAudioUrl,
} from '@/core/asr/deepgram-batch';

describe('deepgram-batch', () => {
  it('parses master HLS audio playlist URI preferring DEFAULT=YES and 128k', () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Low",URI="/amplify_video/1/pl/mp4a/32000/low.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="High",DEFAULT=YES,URI="/amplify_video/1/pl/mp4a/128000/high.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,AUDIO="audio"
/amplify_video/1/pl/avc1/1280x720/video.m3u8`;

    expect(
      parseHlsMasterAudioUrl(master, 'https://video.twimg.com/amplify_video/1/pl/master.m3u8'),
    ).toBe('https://video.twimg.com/amplify_video/1/pl/mp4a/128000/high.m3u8');
  });

  it('parses X fMP4 audio playlist init segment and accumulating segment durations', () => {
    const pl = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-TARGETDURATION:3
#EXT-X-MAP:URI="/amplify_video/2134307189762203649/aud/mp4a/0/0/128000/init.mp4"
#EXTINF:3.000,
/amplify_video/2134307189762203649/aud/mp4a/0/3000/128000/s0.m4s
#EXTINF:3.000,
/amplify_video/2134307189762203649/aud/mp4a/3000/6000/128000/s1.m4s
#EXTINF:1.625,
/amplify_video/2134307189762203649/aud/mp4a/6000/7625/128000/s2.m4s
#EXT-X-ENDLIST`;

    const parsed = parseHlsAudioPlaylist(
      pl,
      'https://video.twimg.com/amplify_video/2134307189762203649/pl/mp4a/128000/audio.m3u8',
    );
    expect(parsed.initUrl).toBe(
      'https://video.twimg.com/amplify_video/2134307189762203649/aud/mp4a/0/0/128000/init.mp4',
    );
    expect(parsed.segments).toHaveLength(3);
    expect(parsed.segments[0]).toMatchObject({ startSec: 0, durationSec: 3 });
    expect(parsed.segments[1]).toMatchObject({ startSec: 3, durationSec: 3 });
    expect(parsed.segments[2]).toMatchObject({ startSec: 6, durationSec: 1.625 });
    expect(parsed.totalDurationSec).toBeCloseTo(7.625, 3);
  });

  it('builds pre-recorded URL properly for multi and explicit language', () => {
    const autoUrl = buildDeepgramPrerecordedUrl('nova-3', 'auto');
    expect(autoUrl).toContain('https://api.deepgram.com/v1/listen?');
    expect(autoUrl).toContain('utterances=true');
    expect(autoUrl).toContain('smart_format=true');
    expect(autoUrl).toContain('language=multi');

    const zhUrl = buildDeepgramPrerecordedUrl('nova-3', 'zh');
    expect(zhUrl).toContain('language=zh');
  });

  it('splits oversized utterances via word timestamps and avoids double-shifting native fMP4 tfdt', () => {
    const tokens = [
      'Question,', 'you', 'know,', 'whenever', "I'm", 'on', 'set', 'I', 'learn', 'a', 'lot',
      'from', 'the', 'crew.', 'Different', 'departments', 'need', 'different', 'things', 'and',
      'we', 'make', 'sure', 'everybody', 'has', 'their', 'tools.',
    ];
    const words = tokens.map((t, i) => ({
      punctuated_word: t,
      start: 0.2 + i * 0.25,
      end: 0.2 + i * 0.25 + 0.2,
    }));

    const payload = {
      metadata: { duration: 10 },
      results: {
        channels: [{ detected_language: 'en' }],
        utterances: [
          {
            start: 0.2,
            end: 7.0,
            transcript: tokens.join(' '),
            words,
          },
        ],
      },
    };

    // Relative 0-based timestamps get shifted by offsetSec=18
    const shifted = parseDeepgramPrerecordedCues(payload, 18);
    expect(shifted.language).toBe('en');
    expect(shifted.cues.length).toBeGreaterThanOrEqual(2);
    expect(shifted.cues[0].startMs).toBeGreaterThanOrEqual(18000);

    // Native tfdt timestamps already >= 18s are NOT double-shifted
    const nativePayload = {
      metadata: { duration: 25.6 },
      results: {
        channels: [{ detected_language: 'en' }],
        utterances: [
          {
            start: 18.065,
            end: 21.5,
            transcript: 'Everybody can give their hundred percent.',
          },
        ],
      },
    };
    const native = parseDeepgramPrerecordedCues(nativePayload, 18);
    expect(native.cues[0].startMs).toBe(18065);
    expect(native.cues[0].endMs).toBe(21500);
  });
});
