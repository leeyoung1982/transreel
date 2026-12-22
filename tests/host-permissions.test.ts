import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isStaticWhitelistedUrl,
  matchesHostPattern,
  requestOriginPermission,
  toOriginMatchPattern,
} from '@/core/storage/host-permissions';
import { PRESETS } from '@/types/settings';
import { ASR_PRESETS } from '@/types/asr';

describe('host permissions helper', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes http/https/ws/wss URLs to portless origin match patterns', () => {
    expect(toOriginMatchPattern('http://10.20.30.40:8081/v1')).toBe('http://10.20.30.40/*');
    expect(toOriginMatchPattern('ws://10.20.30.40:8082/ws')).toBe('http://10.20.30.40/*');
    expect(toOriginMatchPattern('wss://asr.example.com:8443/stream?lang=en')).toBe(
      'https://asr.example.com/*',
    );
    expect(toOriginMatchPattern('https://feeds.simplecast.com/ep1.mp3')).toBe(
      'https://feeds.simplecast.com/*',
    );
    expect(toOriginMatchPattern('chrome://extensions')).toBeNull();
    expect(toOriginMatchPattern('file:///tmp/test.mp3')).toBeNull();
    expect(toOriginMatchPattern('blob:https://example.com/123')).toBeNull();
    expect(toOriginMatchPattern('not a url')).toBeNull();
  });

  it('matches subdomains, bare domains, and scheme wildcards properly', () => {
    expect(matchesHostPattern('https://www.youtube.com/watch?v=1', '*://*.youtube.com/*')).toBe(
      true,
    );
    expect(matchesHostPattern('https://youtube.com/watch?v=1', '*://*.youtube.com/*')).toBe(true);
    expect(matchesHostPattern('https://notyoutube.com/', '*://*.youtube.com/*')).toBe(false);
    expect(matchesHostPattern('http://localhost:11434/v1', 'http://localhost/*')).toBe(true);
    expect(matchesHostPattern('https://localhost/v1', 'http://localhost/*')).toBe(false);
    expect(matchesHostPattern('wss://api.deepgram.com/v1/listen', 'https://api.deepgram.com/*')).toBe(
      true,
    );
  });

  it('covers all built-in presets and core video sites while excluding custom origins', () => {
    for (const preset of Object.values(PRESETS)) {
      expect(isStaticWhitelistedUrl(preset.url), `PRESETS.${preset.id}`).toBe(true);
    }
    for (const preset of Object.values(ASR_PRESETS)) {
      expect(isStaticWhitelistedUrl(preset.wsUrl), `ASR_PRESETS.${preset.id}`).toBe(true);
    }
    expect(isStaticWhitelistedUrl('https://rr1---sn.googlevideo.com/videoplayback')).toBe(true);
    expect(isStaticWhitelistedUrl('https://ipv4-c001.nflxvideo.net/range')).toBe(true);
    expect(isStaticWhitelistedUrl('https://video.twimg.com/ext_tw_video/1/pu/vid/x.mp4')).toBe(true);
    expect(isStaticWhitelistedUrl('http://10.20.30.40:8081/v1')).toBe(false);
    expect(isStaticWhitelistedUrl('https://podcasts.apple.com/us/podcast/test')).toBe(false);
    expect(isStaticWhitelistedUrl('https://open.spotify.com/episode/123')).toBe(false);
  });

  it('skips chrome.permissions.request for static hosts and requests portless pattern for custom hosts', async () => {
    const request = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('chrome', { permissions: { request } });

    expect(await requestOriginPermission('https://api.openai.com/v1')).toBe(true);
    expect(request).not.toHaveBeenCalled();

    expect(await requestOriginPermission('ws://10.20.30.40:8082/ws')).toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ['http://10.20.30.40/*'] });

    request.mockResolvedValueOnce(false);
    expect(await requestOriginPermission('https://podcasts.apple.com/show/1')).toBe(false);
  });
});
