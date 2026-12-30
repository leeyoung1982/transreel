import { describe, expect, it } from 'vitest';
import {
  collectDownloadUrls,
  extractTracks,
  findManifestObjects,
} from '@/core/parsers/netflix-manifest';

describe('netflix manifest extraction', () => {
  it('collects download URLs from array, object map, downloadUrls, and raw string shapes', () => {
    expect(collectDownloadUrls({ urls: [{ url: 'https://a.nflxvideo.net/1' }] })).toEqual([
      'https://a.nflxvideo.net/1',
    ]);
    expect(collectDownloadUrls({ urls: { cdn1: 'https://b.nflxvideo.net/2' } })).toEqual([
      'https://b.nflxvideo.net/2',
    ]);
    expect(collectDownloadUrls({ downloadUrls: { '56935': 'https://c.nflxvideo.net/3' } })).toEqual([
      'https://c.nflxvideo.net/3',
    ]);
    expect(collectDownloadUrls('https://d.nflxvideo.net/4')).toEqual(['https://d.nflxvideo.net/4']);
  });

  it('skips image profiles and prefers TTML ahead of WebVTT', () => {
    const tracks = extractTracks([
      {
        id: 'en-1',
        language: 'en',
        languageDescription: 'English',
        ttDownloadables: {
          'nflx-cmisc': { urls: [{ url: 'https://img.nflxvideo.net/cmisc' }] },
          'webvtt-lssdh-ios8': { urls: [{ url: 'https://vtt.nflxvideo.net/en.vtt' }] },
          'dfxp-ls-sdh': { downloadUrls: { '1': 'https://dfxp.nflxvideo.net/en.xml' } },
          'imsc1.1': { downloadUrls: { '2': 'https://imsc.nflxvideo.net/en.xml' } },
        },
      },
      {
        id: 'zh-img',
        language: 'zh-Hant',
        isImageBased: true,
        ttDownloadables: {
          'nflx-cmisc': { urls: [{ url: 'https://img.nflxvideo.net/zh' }] },
        },
      },
      {
        id: 'zh-forced',
        language: 'zh-Hans',
        rawTrackType: 'forcednarrative',
        ttDownloadables: {
          'imsc1.1': { urls: [{ url: 'https://imsc.nflxvideo.net/zh-forced.xml' }] },
        },
      },
    ]);

    expect(tracks).toHaveLength(2);
    expect(tracks[0].lang).toBe('en');
    expect(tracks[0].format).toBe('ttml');
    expect(tracks[0].isCC).toBe(false);
    expect(tracks[0].urls).toEqual([
      'https://imsc.nflxvideo.net/en.xml',
      'https://dfxp.nflxvideo.net/en.xml',
      'https://vtt.nflxvideo.net/en.vtt',
    ]);
    expect(tracks[1].lang).toBe('zh-Hans');
    expect(tracks[1].isForced).toBe(true);
  });

  it('detects broadened forced tracks and CC/SDH tracks accurately', () => {
    const tracks = extractTracks([
      {
        id: 'f1',
        language: 'en',
        subType: 'FORCED',
        ttDownloadables: { 'imsc1.1': 'https://imsc.nflxvideo.net/f1.xml' },
      },
      {
        id: 'f2',
        language: 'es',
        new_track_id: 'T:2:0;1;es;0;1;|forced',
        ttDownloadables: { 'imsc1.1': 'https://imsc.nflxvideo.net/f2.xml' },
      },
      {
        id: 'f3',
        language: 'fr',
        languageDescription: 'French (Forced)',
        ttDownloadables: { 'imsc1.1': 'https://imsc.nflxvideo.net/f3.xml' },
      },
      {
        id: 'cc1',
        language: 'en',
        rawTrackType: 'closedcaptions',
        languageDescription: 'English [CC]',
        ttDownloadables: { 'imsc1.1': 'https://imsc.nflxvideo.net/cc1.xml' },
      },
      {
        id: 'cc2',
        language: 'en',
        trackType: 'ASSISTIVE',
        languageDescription: 'English',
        ttDownloadables: { 'imsc1.1': 'https://imsc.nflxvideo.net/cc2.xml' },
      },
    ]);

    expect(tracks.map((t) => [t.id, t.isForced, t.isCC])).toEqual([
      ['f1', true, false],
      ['f2', true, false],
      ['f3', true, false],
      ['cc1', false, true],
      ['cc2', false, true],
    ]);
  });

  it('finds deeply nested timedtexttracks and propagates parent movieId', () => {
    const payload = {
      result: {
        movieId: 70143836,
        nested: {
          playerData: {
            manifest: {
              deep: {
                timedtexttracks: [
                  {
                    bcp47: 'zh-Hant',
                    ttDownloadables: {
                      simplesdh: { urls: { '99': { url: 'https://s.nflxvideo.net/zh.xml' } } },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    };

    const found: Array<{ movieId: string; tracks: ReturnType<typeof extractTracks> }> = [];
    findManifestObjects(payload, found);
    expect(found).toHaveLength(1);
    expect(found[0].movieId).toBe('70143836');
    expect(found[0].tracks[0].lang).toBe('zh-Hant');
  });
});
