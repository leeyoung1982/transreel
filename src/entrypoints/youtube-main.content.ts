import { MSG_SOURCE_ISOLATED, MSG_SOURCE_MAIN, type IsolatedToMainMessage, type YtTrackMetaPayload } from '@/types/messages';
import { extractYouTubeVideoId, isYouTubeShortsPath } from '@/core/parsers/youtube-json3';

interface YtCaptionTrack {
  baseUrl?: string;
  vssId?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string; runs?: Array<{ text?: string }> };
}

interface YtPlayerResponse {
  videoDetails?: { videoId?: string; title?: string };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: YtCaptionTrack[];
    };
  };
}

interface YtMoviePlayer extends HTMLElement {
  getPlayerResponse?: () => YtPlayerResponse | undefined;
  getOption?: (module: string, option: string) => unknown;
  loadModule?: (name: string) => void;
  setOption?: (module: string, option: string, value: unknown) => void;
}

export default defineContentScript({
  matches: ['*://*.youtube.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const win = window as unknown as Record<string, unknown>;
    if (win.__buteaSubYtMainInstalled) return;
    win.__buteaSubYtMainInstalled = true;

    const getActivePlayer = (): YtMoviePlayer | null => {
      if (isYouTubeShortsPath(location.pathname)) {
        return (
          (document.getElementById('shorts-player') as YtMoviePlayer | null) ||
          (document.querySelector('ytd-reel-video-renderer[is-active] .html5-video-player') as YtMoviePlayer | null) ||
          (document.getElementById('movie_player') as YtMoviePlayer | null)
        );
      }
      return document.getElementById('movie_player') as YtMoviePlayer | null;
    };

    const postMeta = (): boolean => {
      const player = getActivePlayer();
      const playerResp = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : undefined;
      const initialResp = win.ytInitialPlayerResponse as YtPlayerResponse | undefined;
      const urlVideoId = extractYouTubeVideoId(location.search, location.pathname);

      let resp = playerResp;
      if (urlVideoId && resp?.videoDetails?.videoId !== urlVideoId) {
        resp = undefined;
      }
      if (!resp && initialResp && (!urlVideoId || initialResp.videoDetails?.videoId === urlVideoId)) {
        resp = initialResp;
      }

      const videoId = urlVideoId || resp?.videoDetails?.videoId || '';
      if (!videoId || !resp || resp.videoDetails?.videoId !== videoId) {
        return false;
      }

      let rawTracks = resp.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      if (!rawTracks.length && typeof player?.getOption === 'function') {
        try {
          const optList = player.getOption('captions', 'tracklist');
          if (Array.isArray(optList)) {
            rawTracks = optList
              .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
              .map((t) => ({
                languageCode: typeof t.languageCode === 'string' ? t.languageCode : undefined,
                vssId: typeof t.vss_id === 'string' ? t.vss_id : undefined,
                kind: typeof t.kind === 'string' ? t.kind : undefined,
                baseUrl: typeof t.baseUrl === 'string' ? t.baseUrl : undefined,
                name:
                  typeof t.displayName === 'string'
                    ? { simpleText: t.displayName }
                    : undefined,
              }))
              .filter((t) => Boolean(t.languageCode && t.baseUrl));
          }
        } catch {
          /* ignore if captions module not ready */
        }
      }

      const tracks: YtTrackMetaPayload[] = rawTracks
        .filter((t): t is YtCaptionTrack & { baseUrl: string; languageCode: string } =>
          Boolean(t.baseUrl && t.languageCode),
        )
        .map((t, idx) => {
          const label =
            t.name?.simpleText ||
            t.name?.runs?.map((r) => r.text || '').join('') ||
            t.languageCode;
          return {
            id: t.vssId || `${t.languageCode}-${t.kind || 'manual'}-${idx}`,
            lang: t.languageCode,
            languageCode: t.languageCode,
            label,
            isAsr: t.kind === 'asr',
            baseUrl: t.baseUrl,
            url: t.baseUrl,
            vssId: t.vssId,
            format: 'json3',
          };
        });

      window.postMessage(
        {
          source: MSG_SOURCE_MAIN,
          type: 'YT_TRACKS_META',
          videoId,
          title: resp.videoDetails?.title || document.title.replace(/\s*-\s*YouTube$/, ''),
          tracks,
        },
        '*',
      );
      return true;
    };

    let pollTimers: number[] = [];
    const clearMetaPolls = () => {
      for (const t of pollTimers) window.clearTimeout(t);
      pollTimers = [];
    };
    const scheduleMetaPolls = () => {
      clearMetaPolls();
      const targetUrl = location.href;
      for (const delay of [150, 500, 1200, 2500]) {
        const timer = window.setTimeout(() => {
          if (location.href !== targetUrl) return;
          if (postMeta()) clearMetaPolls();
        }, delay);
        pollTimers.push(timer);
      }
    };

    const emitTimedText = (url: string, body: string) => {
      if (!body || !body.trim()) return;
      try {
        const parsed = new URL(url, location.origin);
        const videoId =
          parsed.searchParams.get('v') || extractYouTubeVideoId(location.search, location.pathname);
        const lang = parsed.searchParams.get('lang') || '';
        const kind = parsed.searchParams.get('kind') || '';
        window.postMessage(
          {
            source: MSG_SOURCE_MAIN,
            type: 'YT_TIMEDTEXT_CAPTURED',
            url: parsed.toString(),
            videoId,
            lang,
            kind,
            body,
          },
          '*',
        );
      } catch {
        /* ignore invalid urls */
      }
    };

    // Passively intercept YouTube player's own timedtext fetch (carries BotGuard `pot` token)
    const origFetch = window.fetch;
    window.fetch = async function (...args: Parameters<typeof fetch>) {
      const res = await origFetch.apply(this, args);
      try {
        const rawUrl = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].toString() : args[0]?.url;
        if (rawUrl && rawUrl.includes('/api/timedtext')) {
          const clone = res.clone();
          void clone
            .text()
            .then((text) => emitTimedText(rawUrl, text))
            .catch(() => {});
        }
      } catch {
        /* never break host page fetch */
      }
      return res;
    };

    // Also intercept XMLHttpRequest timedtext requests
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      (this as unknown as { __buteaUrl?: string }).__buteaUrl = String(url);
      return origOpen.call(this, method, url, async ?? true, username, password);
    };
    XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      const reqUrl = (this as unknown as { __buteaUrl?: string }).__buteaUrl || '';
      if (reqUrl.includes('/api/timedtext')) {
        this.addEventListener('load', () => {
          try {
            if (typeof this.responseText === 'string' && this.responseText.length > 0) {
              emitTimedText(reqUrl, this.responseText);
            }
          } catch {
            /* ignore binary responseTypes */
          }
        });
      }
      return origSend.call(this, body);
    };

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_ISOLATED) return;
      const msg = event.data as IsolatedToMainMessage;
      if (msg.type === 'YT_REQUEST_META') {
        if (!postMeta()) scheduleMetaPolls();
      } else if (msg.type === 'YT_ACTIVATE_CAPTION') {
        const player = getActivePlayer();
        try {
          player?.loadModule?.('captions');
          player?.setOption?.('captions', 'track', { languageCode: msg.lang });
        } catch {
          /* ignore if captions module not ready */
        }
      }
    });

    let lastHref = location.href;
    window.setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        scheduleMetaPolls();
      }
    }, 400);

    window.addEventListener('yt-navigate-finish', () => {
      scheduleMetaPolls();
    });
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      scheduleMetaPolls();
    } else {
      window.addEventListener('DOMContentLoaded', () => scheduleMetaPolls(), { once: true });
    }
  },
});
