import {
  MSG_SOURCE_ISOLATED,
  MSG_SOURCE_MAIN,
  type IsolatedToMainMessage,
} from '@/types/messages';
import {
  extractXMediaIdFromUrl,
  extractXVideosFromGraphql,
  type XVideoMeta,
} from '@/core/parsers/x-media';

export default defineContentScript({
  matches: [
    '*://x.com/*',
    '*://*.x.com/*',
    '*://twitter.com/*',
    '*://*.twitter.com/*',
  ],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const win = window as unknown as Record<string, unknown>;
    if (win.__buteaSubXMainInstalled) return;
    win.__buteaSubXMainInstalled = true;

    const videosByTweet = new Map<string, XVideoMeta>();
    const vttByUrl = new Map<string, string>();
    const hlsByUrl = new Map<string, string>();
    const mediaUrls = new Set<string>();

    const recordMediaUrl = (rawUrl: string) => {
      if (!rawUrl || !rawUrl.includes('video.twimg.com') || !/\.(mp4|m3u8)(\?|$)/i.test(rawUrl)) {
        return;
      }
      if (mediaUrls.has(rawUrl)) return;
      if (mediaUrls.size >= 80) {
        const first = mediaUrls.values().next().value;
        if (first) mediaUrls.delete(first);
      }
      mediaUrls.add(rawUrl);
      window.postMessage(
        {
          source: MSG_SOURCE_MAIN,
          type: 'X_MEDIA_URL_CAPTURED',
          url: rawUrl,
          mediaId: extractXMediaIdFromUrl(rawUrl),
        },
        '*',
      );
    };

    const postVideos = (videos: XVideoMeta[]) => {
      if (!videos.length) return;
      for (const v of videos) {
        const prev = videosByTweet.get(v.tweetId);
        if (!prev) {
          videosByTweet.set(v.tweetId, v);
        } else {
          videosByTweet.set(v.tweetId, {
            tweetId: v.tweetId,
            mediaId: prev.mediaId || v.mediaId,
            mp4Url: prev.mp4Url || v.mp4Url,
            m3u8Url: prev.m3u8Url || v.m3u8Url,
            durationMs: prev.durationMs ?? v.durationMs,
            title: prev.title || v.title,
            vttUrls: Array.from(new Set([...prev.vttUrls, ...v.vttUrls])),
          });
        }
      }
      window.postMessage(
        {
          source: MSG_SOURCE_MAIN,
          type: 'X_VIDEOS_META',
          videos: Array.from(videosByTweet.values()),
        },
        '*',
      );
    };

    const inspectResponseText = (rawUrl: string, text: string) => {
      if (!rawUrl || !text) return;
      try {
        if (rawUrl.includes('/i/api/graphql/') || rawUrl.includes('/i/api/2/')) {
          const parsed = JSON.parse(text) as unknown;
          const videos = extractXVideosFromGraphql(parsed);
          if (videos.length) postVideos(videos);
          return;
        }
        if (rawUrl.includes('video.twimg.com')) {
          if (/\.vtt(\?|$)/i.test(rawUrl) && text.includes('WEBVTT')) {
            if (vttByUrl.size > 40) {
              const first = vttByUrl.keys().next().value;
              if (first) vttByUrl.delete(first);
            }
            vttByUrl.set(rawUrl, text);
            window.postMessage(
              { source: MSG_SOURCE_MAIN, type: 'X_VTT_CAPTURED', url: rawUrl, body: text },
              '*',
            );
          } else if (/\.m3u8(\?|$)/i.test(rawUrl) && text.includes('TYPE=SUBTITLES')) {
            if (hlsByUrl.size > 40) {
              const first = hlsByUrl.keys().next().value;
              if (first) hlsByUrl.delete(first);
            }
            hlsByUrl.set(rawUrl, text);
            window.postMessage(
              { source: MSG_SOURCE_MAIN, type: 'X_HLS_SUBTITLES', url: rawUrl, body: text },
              '*',
            );
          }
        }
      } catch {
        /* never disturb host page */
      }
    };

    const origFetch = window.fetch;
    window.fetch = async function (...args: Parameters<typeof fetch>) {
      const rawUrl = (() => {
        try {
          return typeof args[0] === 'string'
            ? args[0]
            : args[0] instanceof URL
              ? args[0].toString()
              : args[0]?.url || '';
        } catch {
          return '';
        }
      })();
      if (rawUrl) recordMediaUrl(rawUrl);
      const res = await origFetch.apply(this, args);
      try {
        if (
          rawUrl &&
          (rawUrl.includes('/i/api/graphql/') ||
            rawUrl.includes('/i/api/2/') ||
            (rawUrl.includes('video.twimg.com') && /\.(vtt|m3u8)(\?|$)/i.test(rawUrl)))
        ) {
          const clone = res.clone();
          void clone
            .text()
            .then((text) => inspectResponseText(rawUrl, text))
            .catch(() => {});
        }
      } catch {
        /* ignore */
      }
      return res;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      const urlStr = String(url);
      (this as unknown as { __buteaXUrl?: string }).__buteaXUrl = urlStr;
      recordMediaUrl(urlStr);
      return origOpen.call(this, method, url, async ?? true, username, password);
    };
    XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      const reqUrl = (this as unknown as { __buteaXUrl?: string }).__buteaXUrl || '';
      if (
        reqUrl.includes('/i/api/graphql/') ||
        reqUrl.includes('/i/api/2/') ||
        (reqUrl.includes('video.twimg.com') && /\.(vtt|m3u8)(\?|$)/i.test(reqUrl))
      ) {
        this.addEventListener('load', () => {
          try {
            if (typeof this.responseText === 'string' && this.responseText.length > 0) {
              inspectResponseText(reqUrl, this.responseText);
            }
          } catch {
            /* ignore non-text responses */
          }
        });
      }
      return origSend.call(this, body);
    };

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_ISOLATED) return;
      const msg = event.data as IsolatedToMainMessage;
      if (msg.type === 'X_REQUEST_META') {
        if (videosByTweet.size > 0) {
          window.postMessage(
            {
              source: MSG_SOURCE_MAIN,
              type: 'X_VIDEOS_META',
              videos: Array.from(videosByTweet.values()),
            },
            '*',
          );
        }
        for (const [url, body] of vttByUrl) {
          window.postMessage({ source: MSG_SOURCE_MAIN, type: 'X_VTT_CAPTURED', url, body }, '*');
        }
        for (const [url, body] of hlsByUrl) {
          window.postMessage({ source: MSG_SOURCE_MAIN, type: 'X_HLS_SUBTITLES', url, body }, '*');
        }
        for (const url of mediaUrls) {
          window.postMessage(
            {
              source: MSG_SOURCE_MAIN,
              type: 'X_MEDIA_URL_CAPTURED',
              url,
              mediaId: extractXMediaIdFromUrl(url),
            },
            '*',
          );
        }
      }
    });
  },
});
