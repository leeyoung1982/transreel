export interface XVideoMeta {
  tweetId: string;
  mediaId?: string;
  mp4Url?: string;
  m3u8Url?: string;
  durationMs?: number;
  vttUrls: string[];
  title?: string;
}

export interface HlsSubtitleTrack {
  url: string;
  lang: string;
  label: string;
}

export function extractTweetIdFromUrl(url: string): string {
  const m = /\/status\/(\d+)/i.exec(url || '');
  return m ? m[1] : '';
}

function findQuoteCard(el: HTMLElement, boundary: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== boundary) {
    if (
      cur.getAttribute('role') === 'link' ||
      cur.getAttribute('data-testid') === 'quoteTweet'
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * On X focal tweet detail pages, a quoted tweet's <time> appears in DOM order ABOVE
 * the focal tweet's own bottom timestamp. Scope lookups to the quote card when the
 * video lives inside one, and skip quote cards when the video belongs to the outer tweet.
 */
export function resolveTweetIdFromDom(playerEl: HTMLElement, pageHref: string): string {
  const scope = playerEl.closest<HTMLElement>(
    'article, [data-testid="cellInnerDiv"], [role="dialog"]',
  );
  if (scope) {
    const playerQuote = findQuoteCard(playerEl, scope);
    if (playerQuote) {
      for (const timeEl of Array.from(playerQuote.querySelectorAll('time'))) {
        const anchor = timeEl.closest<HTMLAnchorElement>('a[href*="/status/"]');
        if (anchor) {
          const id = extractTweetIdFromUrl(anchor.getAttribute('href') || '');
          if (id) return id;
        }
      }
      for (const a of Array.from(playerQuote.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
        const id = extractTweetIdFromUrl(a.getAttribute('href') || '');
        if (id) return id;
      }
    } else {
      for (const timeEl of Array.from(scope.querySelectorAll('time'))) {
        if (findQuoteCard(timeEl, scope)) continue;
        const anchor = timeEl.closest<HTMLAnchorElement>('a[href*="/status/"]');
        if (anchor) {
          const id = extractTweetIdFromUrl(anchor.getAttribute('href') || '');
          if (id) return id;
        }
      }
      for (const a of Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))) {
        if (findQuoteCard(a, scope)) continue;
        const href = a.getAttribute('href') || '';
        if (/\/photo\/\d+/i.test(href)) continue;
        const id = extractTweetIdFromUrl(href);
        if (id) return id;
      }
    }
  }
  return extractTweetIdFromUrl(pageHref);
}

export function extractXMediaIdFromUrl(url: string): string {
  const m = /(?:ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/(\d+)/i.exec(url || '');
  return m ? m[1] : '';
}

export function isNonAudioTwimgUrl(url: string): boolean {
  if (!url) return false;
  if (/\/(?:vid|aud)\/(?:avc1|hev1|hvc1|vp9|av01|mp4a|aac|opus)\/\d+\/\d+\//i.test(url)) return true;
  if (/\/(?:init|seg\d*)\.mp4(\?|$)/i.test(url)) return true;
  if (/\.m4s(\?|$)/i.test(url)) return true;
  if (/\/pl\/(?:avc1|hev1|hvc1|vp9|av01)\//i.test(url)) return true;
  if (/\/vid\/.*\/[^/]+\.m3u8(\?|$)/i.test(url)) return true;
  return false;
}

export function pickMediaUrlsFromList(
  urls: string[],
  mediaId?: string,
): { mp4Url?: string; m3u8Url?: string } {
  const idToken = mediaId ? `/${mediaId}/` : '';
  const candidates = Array.from(new Set(urls)).filter((u) => {
    if (!/^https:\/\/video\.twimg\.com\//i.test(u)) return false;
    if (idToken && !u.includes(idToken)) return false;
    if (isNonAudioTwimgUrl(u)) return false;
    return true;
  });

  const mp4s = candidates.filter((u) => /\.mp4(\?|$)/i.test(u));
  let mp4Url: string | undefined;
  if (mp4s.length > 0) {
    const scoreMp4 = (u: string): number => {
      const m = /(\d+)x(\d+)/i.exec(u);
      return m ? Number(m[1]) * Number(m[2]) : Number.MAX_SAFE_INTEGER;
    };
    mp4s.sort((a, b) => scoreMp4(a) - scoreMp4(b));
    mp4Url = mp4s[0];
  }

  const m3u8s = candidates.filter(
    (u) => /\.m3u8(\?|$)/i.test(u) && !/subtitle/i.test(u),
  );
  let m3u8Url: string | undefined;
  if (m3u8s.length > 0) {
    const scoreM3u8 = (u: string): number => {
      let s = u.length;
      if (/\/pl\/mp4a\//i.test(u)) s -= 2000;
      else if (/\/aud\//i.test(u)) s -= 1500;
      else if (/\/pl\/[^/]+\.m3u8/i.test(u)) s -= 1000;
      else if (/\/pl\//i.test(u)) s -= 600;
      if (/\/(vid|av)\//i.test(u)) s += 500;
      if (/master|playlist/i.test(u)) s -= 200;
      return s;
    };
    m3u8s.sort((a, b) => scoreM3u8(a) - scoreM3u8(b));
    m3u8Url = m3u8s[0];
  }

  return { mp4Url, m3u8Url };
}

function cleanTweetTitle(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/https?:\/\/t\.co\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

interface MediaVariant {
  content_type?: string;
  url?: string;
  bitrate?: number;
}

interface RawMediaEntity {
  id_str?: string;
  media_key?: string;
  type?: string;
  video_info?: {
    duration_millis?: number;
    variants?: MediaVariant[];
  };
}

function pickBestVariants(variants: MediaVariant[] | undefined): {
  mp4Url?: string;
  m3u8Url?: string;
} {
  if (!Array.isArray(variants) || variants.length === 0) return {};
  const mp4s = variants.filter(
    (v) =>
      v?.content_type === 'video/mp4' &&
      typeof v.url === 'string' &&
      v.url.startsWith('https://') &&
      !isNonAudioTwimgUrl(v.url),
  );
  let mp4Url: string | undefined;
  if (mp4s.length > 0) {
    const withBitrate = mp4s
      .filter((v) => typeof v.bitrate === 'number' && v.bitrate > 0)
      .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));
    mp4Url = (withBitrate[0] || mp4s[0]).url;
  }
  const hls = variants.find(
    (v) =>
      v?.content_type === 'application/x-mpegURL' &&
      typeof v.url === 'string' &&
      v.url.startsWith('https://') &&
      !isNonAudioTwimgUrl(v.url),
  );
  return { mp4Url, m3u8Url: hls?.url };
}

export function extractXVideosFromGraphql(payload: unknown): XVideoMeta[] {
  const byTweet = new Map<string, XVideoMeta>();
  const seen = new WeakSet<object>();

  const upsert = (meta: XVideoMeta) => {
    const existing = byTweet.get(meta.tweetId);
    if (!existing) {
      byTweet.set(meta.tweetId, { ...meta, vttUrls: Array.from(new Set(meta.vttUrls)) });
      return;
    }
    byTweet.set(meta.tweetId, {
      tweetId: meta.tweetId,
      mediaId: existing.mediaId || meta.mediaId,
      mp4Url: existing.mp4Url || meta.mp4Url,
      m3u8Url: existing.m3u8Url || meta.m3u8Url,
      durationMs: existing.durationMs ?? meta.durationMs,
      title: existing.title || meta.title,
      vttUrls: Array.from(new Set([...existing.vttUrls, ...meta.vttUrls])),
    });
  };

  const inspectTweet = (node: Record<string, unknown>) => {
    const legacy = node.legacy as Record<string, unknown> | undefined;
    if (!legacy || typeof legacy !== 'object') return;
    const tweetId = String(node.rest_id || legacy.id_str || '').trim();
    if (!/^\d+$/.test(tweetId)) return;

    const extMedia = (legacy.extended_entities as { media?: unknown } | undefined)?.media;
    const entMedia = (legacy.entities as { media?: unknown } | undefined)?.media;
    const mediaList = Array.isArray(extMedia)
      ? extMedia
      : Array.isArray(entMedia)
        ? entMedia
        : [];
    const title = cleanTweetTitle(legacy.full_text);

    const recordMediaEntity = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const item = raw as RawMediaEntity;
      if (!item.video_info?.variants?.length) return;
      const { mp4Url, m3u8Url } = pickBestVariants(item.video_info.variants);
      if (!mp4Url && !m3u8Url) return;
      const derivedId =
        item.id_str || extractXMediaIdFromUrl(mp4Url || m3u8Url || '') || item.media_key;
      upsert({
        tweetId,
        mediaId: derivedId,
        mp4Url,
        m3u8Url,
        durationMs:
          typeof item.video_info.duration_millis === 'number'
            ? item.video_info.duration_millis
            : undefined,
        vttUrls: [],
        title,
      });
    };

    for (const raw of mediaList) {
      recordMediaEntity(raw);
    }

    // Also inspect stringified JSON in card.legacy.binding_values (unified_card)
    const cardLegacy = (node.card as { legacy?: { binding_values?: unknown } } | undefined)?.legacy;
    const bindings = Array.isArray(cardLegacy?.binding_values) ? cardLegacy.binding_values : [];
    for (const entry of bindings) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as { key?: unknown; value?: { string_value?: unknown } };
      if (rec.key !== 'unified_card' || typeof rec.value?.string_value !== 'string') continue;
      try {
        const cardJson = JSON.parse(rec.value.string_value) as unknown;
        const cardSeen = new WeakSet<object>();
        const walkCard = (cn: unknown, cDepth: number) => {
          if (!cn || typeof cn !== 'object' || cDepth > 12 || cardSeen.has(cn)) return;
          cardSeen.add(cn);
          if (Array.isArray(cn)) {
            for (const el of cn) walkCard(el, cDepth + 1);
            return;
          }
          const crec = cn as Record<string, unknown>;
          if (crec.video_info && typeof crec.video_info === 'object') {
            recordMediaEntity(crec);
          }
          for (const val of Object.values(crec)) {
            if (val && typeof val === 'object') walkCard(val, cDepth + 1);
          }
        };
        walkCard(cardJson, 0);
      } catch {
        /* ignore malformed unified_card JSON */
      }
    }
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 24) return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;
    inspectTweet(rec);
    for (const val of Object.values(rec)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(payload, 0);
  return Array.from(byTweet.values());
}

function parseHlsAttrList(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

export function parseHlsSubtitleUrls(m3u8Text: string, baseUrl: string): HlsSubtitleTrack[] {
  const tracks: HlsSubtitleTrack[] = [];
  const lines = (m3u8Text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = parseHlsAttrList(line.slice('#EXT-X-MEDIA:'.length));
    if (attrs.TYPE !== 'SUBTITLES' || !attrs.URI) continue;
    try {
      const url = new URL(attrs.URI, baseUrl).toString();
      tracks.push({
        url,
        lang: attrs.LANGUAGE || 'en',
        label: attrs.NAME || attrs.LANGUAGE || 'Subtitles',
      });
    } catch {
      /* ignore invalid URI */
    }
  }
  return tracks;
}

export function parseHlsMediaPlaylistVttUrls(playlistText: string, baseUrl: string): string[] {
  const urls: string[] = [];
  const lines = (playlistText || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      const resolved = new URL(line, baseUrl).toString();
      if (/\.vtt(\?|$)/i.test(resolved)) {
        urls.push(resolved);
      }
    } catch {
      /* ignore invalid line */
    }
  }
  return Array.from(new Set(urls));
}
