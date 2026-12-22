import { describe, expect, it } from 'vitest';
import {
  extractTweetIdFromUrl,
  extractXMediaIdFromUrl,
  extractXVideosFromGraphql,
  isNonAudioTwimgUrl,
  parseHlsMediaPlaylistVttUrls,
  parseHlsSubtitleUrls,
  pickMediaUrlsFromList,
  resolveTweetIdFromDom,
} from '@/core/parsers/x-media';

describe('x-media parser', () => {
  it('extracts lowest positive-bitrate mp4, m3u8, durationMs, and clean title from GraphQL', () => {
    const payload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              entries: [
                {
                  content: {
                    tweet_results: {
                      result: {
                        rest_id: '1899999999999999999',
                        legacy: {
                          full_text: 'Testing Butea Sub video translation https://t.co/abc123',
                          extended_entities: {
                            media: [
                              {
                                id_str: '1899999999999990001',
                                type: 'video',
                                video_info: {
                                  duration_millis: 45200,
                                  variants: [
                                    {
                                      content_type: 'application/x-mpegURL',
                                      url: 'https://video.twimg.com/ext_tw_video/1/pl/master.m3u8',
                                    },
                                    {
                                      bitrate: 2176000,
                                      content_type: 'video/mp4',
                                      url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/high.mp4',
                                    },
                                    {
                                      bitrate: 256000,
                                      content_type: 'video/mp4',
                                      url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/320x180/low.mp4',
                                    },
                                    {
                                      bitrate: 832000,
                                      content_type: 'video/mp4',
                                      url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/mid.mp4',
                                    },
                                  ],
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    };

    const videos = extractXVideosFromGraphql(payload);
    expect(videos).toHaveLength(1);
    expect(videos[0]).toEqual({
      tweetId: '1899999999999999999',
      mediaId: '1899999999999990001',
      mp4Url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/320x180/low.mp4',
      m3u8Url: 'https://video.twimg.com/ext_tw_video/1/pl/master.m3u8',
      durationMs: 45200,
      vttUrls: [],
      title: 'Testing Butea Sub video translation',
    });
  });

  it('parses HLS subtitle tracks and media playlist vtt segments', () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="subtitles/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Spanish",LANGUAGE="es",URI="https://video.twimg.com/subs/es.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000
video/640.m3u8`;

    const tracks = parseHlsSubtitleUrls(master, 'https://video.twimg.com/ext_tw_video/1/pl/master.m3u8');
    expect(tracks).toEqual([
      {
        url: 'https://video.twimg.com/ext_tw_video/1/pl/subtitles/en.m3u8',
        lang: 'en',
        label: 'English',
      },
      {
        url: 'https://video.twimg.com/subs/es.m3u8',
        lang: 'es',
        label: 'Spanish',
      },
    ]);

    const subPl = `#EXTM3U
#EXTINF:6.0,
seg0.vtt?tag=12
#EXTINF:6.0,
seg1.vtt?tag=12`;
    expect(
      parseHlsMediaPlaylistVttUrls(subPl, 'https://video.twimg.com/ext_tw_video/1/pl/subtitles/en.m3u8'),
    ).toEqual([
      'https://video.twimg.com/ext_tw_video/1/pl/subtitles/seg0.vtt?tag=12',
      'https://video.twimg.com/ext_tw_video/1/pl/subtitles/seg1.vtt?tag=12',
    ]);
  });

  it('extracts tweet ID from status URLs', () => {
    expect(extractTweetIdFromUrl('https://x.com/user/status/1234567890?s=20')).toBe('1234567890');
    expect(extractTweetIdFromUrl('/OpenAI/status/987654321')).toBe('987654321');
    expect(extractTweetIdFromUrl('https://x.com/home')).toBe('');
  });

  it('extracts media ID from video and thumb URLs', () => {
    expect(
      extractXMediaIdFromUrl('https://video.twimg.com/ext_tw_video/1901234567890/pu/vid/640x360/a.mp4'),
    ).toBe('1901234567890');
    expect(
      extractXMediaIdFromUrl('https://pbs.twimg.com/amplify_video_thumb/1909876543210/img/abc.jpg'),
    ).toBe('1909876543210');
    expect(
      extractXMediaIdFromUrl('https://video.twimg.com/tweet_video/1905555555/abc.mp4'),
    ).toBe('1905555555');
    expect(extractXMediaIdFromUrl('https://x.com/nvidia/media?filter=video')).toBe('');
  });

  it('picks lowest-res mp4 and non-subtitle master m3u8 filtered by mediaId', () => {
    const urls = [
      'https://x.com/nvidia/media?filter=video',
      'https://video.twimg.com/ext_tw_video/222/pu/vid/320x180/other.mp4',
      'https://video.twimg.com/ext_tw_video/111/pu/vid/1280x720/hi.mp4',
      'https://video.twimg.com/ext_tw_video/111/pu/vid/480x270/lo.mp4',
      'https://video.twimg.com/ext_tw_video/111/pl/subtitles/en.m3u8',
      'https://video.twimg.com/ext_tw_video/111/pu/vid/avc1/640x360/seg.m3u8',
      'https://video.twimg.com/ext_tw_video/111/pl/master.m3u8?tag=14',
    ];
    expect(pickMediaUrlsFromList(urls, '111')).toEqual({
      mp4Url: 'https://video.twimg.com/ext_tw_video/111/pu/vid/480x270/lo.mp4',
      m3u8Url: 'https://video.twimg.com/ext_tw_video/111/pl/master.m3u8?tag=14',
    });
    expect(pickMediaUrlsFromList(urls, '999')).toEqual({
      mp4Url: undefined,
      m3u8Url: undefined,
    });
  });

  it('extracts video metadata from unified_card binding_values JSON', () => {
    const unifiedCard = JSON.stringify({
      media_entities: {
        '777': {
          media_key: '13_777',
          type: 'video',
          video_info: {
            duration_millis: 669000,
            variants: [
              {
                content_type: 'application/x-mpegURL',
                url: 'https://video.twimg.com/amplify_video/777/pl/master.m3u8',
              },
              {
                bitrate: 832000,
                content_type: 'video/mp4',
                url: 'https://video.twimg.com/amplify_video/777/vid/640x360/a.mp4',
              },
            ],
          },
        },
      },
    });
    const payload = {
      rest_id: '1999999999999999999',
      legacy: {
        id_str: '1999999999999999999',
        full_text: 'NVIDIA card video https://t.co/xyz',
      },
      card: {
        legacy: {
          binding_values: [{ key: 'unified_card', value: { string_value: unifiedCard } }],
        },
      },
    };
    expect(extractXVideosFromGraphql(payload)).toEqual([
      {
        tweetId: '1999999999999999999',
        mediaId: '777',
        mp4Url: 'https://video.twimg.com/amplify_video/777/vid/640x360/a.mp4',
        m3u8Url: 'https://video.twimg.com/amplify_video/777/pl/master.m3u8',
        durationMs: 669000,
        vttUrls: [],
        title: 'NVIDIA card video',
      },
    ]);
  });

  it('rejects video-only DASH/HLS streams and prefers audio mp4a HLS or muxed mp4', () => {
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2128270396327702528/vid/avc1/0/0/1920x1080/KJGE5seaO.mp4'),
    ).toBe(true);
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2128270396327702528/pl/avc1/1920x1080/abc.m3u8'),
    ).toBe(true);
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2128270396327702528/pl/mp4a/128000/abc.m3u8'),
    ).toBe(false);
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2128270396327702528/pu/vid/480x270/muxed.mp4'),
    ).toBe(false);

    const urls = [
      'https://video.twimg.com/amplify_video/2128270396327702528/vid/avc1/0/0/1920x1080/video_only.mp4',
      'https://video.twimg.com/amplify_video/2128270396327702528/pl/avc1/1920x1080/video_only.m3u8',
      'https://video.twimg.com/amplify_video/2128270396327702528/vid/avc1/0/0/1280x720/seg1.m4s',
      'https://video.twimg.com/amplify_video/2128270396327702528/pl/mp4a/128000/audio.m3u8',
      'https://video.twimg.com/amplify_video/2128270396327702528/pl/master.m3u8',
    ];
    expect(pickMediaUrlsFromList(urls, '2128270396327702528')).toEqual({
      mp4Url: undefined,
      m3u8Url: 'https://video.twimg.com/amplify_video/2128270396327702528/pl/mp4a/128000/audio.m3u8',
    });

    const withMuxed = [
      ...urls,
      'https://video.twimg.com/amplify_video/2128270396327702528/pu/vid/640x360/muxed.mp4',
    ];
    expect(pickMediaUrlsFromList(withMuxed, '2128270396327702528').mp4Url).toBe(
      'https://video.twimg.com/amplify_video/2128270396327702528/pu/vid/640x360/muxed.mp4',
    );
  });

  it('rejects 0-byte fMP4 audio init segments under /aud/mp4a/0/0/', () => {
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2134774667487387649/aud/mp4a/0/0/128000/JB2FobNvMBo0IKvf.mp4'),
    ).toBe(true);
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2134774667487387649/aud/mp4a/0/0/32000/XoYnGSe0BU5MXqzL.mp4'),
    ).toBe(true);
    expect(
      isNonAudioTwimgUrl('https://video.twimg.com/amplify_video/2134774667487387649/pl/mp4a/128000/audio.m3u8'),
    ).toBe(false);
  });

  it('resolves outer focal tweet ID instead of quoted tweet ID above it in DOM', () => {
    const article = document.createElement('article');
    const outerPlayer = document.createElement('div');
    outerPlayer.setAttribute('data-testid', 'videoPlayer');

    const quoteCard = document.createElement('div');
    quoteCard.setAttribute('role', 'link');
    const quoteTimeLink = document.createElement('a');
    quoteTimeLink.href = '/VesselGhost1984/status/2134703423131926957';
    quoteTimeLink.appendChild(document.createElement('time'));
    const quotePlayer = document.createElement('div');
    quotePlayer.setAttribute('data-testid', 'videoPlayer');
    quoteCard.appendChild(quoteTimeLink);
    quoteCard.appendChild(quotePlayer);

    const outerTimeLink = document.createElement('a');
    outerTimeLink.href = '/VesselGhost1984/status/2134774695228850424';
    outerTimeLink.appendChild(document.createElement('time'));

    article.appendChild(outerPlayer);
    article.appendChild(quoteCard);
    article.appendChild(outerTimeLink);
    document.body.appendChild(article);

    try {
      expect(
        resolveTweetIdFromDom(
          outerPlayer,
          'https://x.com/VesselGhost1984/status/2134774695228850424',
        ),
      ).toBe('2134774695228850424');
      expect(
        resolveTweetIdFromDom(
          quotePlayer,
          'https://x.com/VesselGhost1984/status/2134774695228850424',
        ),
      ).toBe('2134703423131926957');
    } finally {
      article.remove();
    }
  });
});
