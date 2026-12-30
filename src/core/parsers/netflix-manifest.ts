import type { TrackInfo } from '@/types/subtitle';

export const TEXT_PROFILES = ['imsc1.1', 'dfxp-ls-sdh', 'simplesdh', 'webvtt-lssdh-ios8'] as const;

export interface RawNfDownloadable {
  url?: string;
  urls?: unknown;
  downloadUrls?: unknown;
  isImageBased?: boolean;
  size?: number;
}

export interface RawNfTrack {
  id?: string;
  new_track_id?: string;
  language?: string;
  bcp47?: string;
  languageDescription?: string;
  trackType?: string;
  rawTrackType?: string;
  subType?: string;
  isForcedNarrative?: boolean;
  isNoneTrack?: boolean;
  isImageBased?: boolean;
  ttDownloadables?: Record<string, RawNfDownloadable | string | null | undefined>;
}

export interface NfManifestFound {
  movieId: string;
  tracks: TrackInfo[];
}

export function collectDownloadUrls(dl: unknown): string[] {
  if (!dl) return [];
  const out: string[] = [];
  const pushUrl = (candidate: unknown) => {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate) && !out.includes(candidate)) {
      out.push(candidate);
    } else if (candidate && typeof candidate === 'object') {
      const u = (candidate as { url?: unknown }).url;
      if (typeof u === 'string' && /^https?:\/\//i.test(u) && !out.includes(u)) {
        out.push(u);
      }
    }
  };

  if (typeof dl === 'string') {
    pushUrl(dl);
    return out;
  }
  if (typeof dl !== 'object') return out;

  const rec = dl as RawNfDownloadable;
  pushUrl(rec.url);

  if (Array.isArray(rec.urls)) {
    for (const item of rec.urls) pushUrl(item);
  } else if (rec.urls && typeof rec.urls === 'object') {
    for (const val of Object.values(rec.urls as Record<string, unknown>)) pushUrl(val);
  }

  if (rec.downloadUrls && typeof rec.downloadUrls === 'object') {
    if (Array.isArray(rec.downloadUrls)) {
      for (const item of rec.downloadUrls) pushUrl(item);
    } else {
      for (const val of Object.values(rec.downloadUrls as Record<string, unknown>)) pushUrl(val);
    }
  }

  return out;
}

function isImageProfileKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.includes('cmisc') || lower.includes('bif') || lower.includes('image') || lower.includes('png');
}

function isWebVttProfileKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.includes('webvtt') || lower.includes('vtt');
}

function ttmlPriority(key: string): number {
  const lower = key.toLowerCase();
  if (lower === 'imsc1.1') return 0;
  if (lower.includes('dfxp')) return 1;
  if (lower.includes('simplesdh')) return 2;
  if (lower.includes('imsc') || lower.includes('ttml') || lower.includes('sdh') || lower.includes('xml')) return 3;
  return 4;
}

export function extractTracks(rawTracks: RawNfTrack[]): TrackInfo[] {
  const out: TrackInfo[] = [];
  for (const t of rawTracks) {
    const lang = t.language || t.bcp47 || '';
    if (t.isNoneTrack || t.isImageBased || !lang) continue;

    const dls = t.ttDownloadables || {};
    const ttmlEntries: Array<{ prio: number; urls: string[] }> = [];
    const vttUrls: string[] = [];

    for (const key of Object.keys(dls)) {
      const dl = dls[key];
      if (!dl || isImageProfileKey(key)) continue;
      if (typeof dl === 'object' && dl.isImageBased) continue;

      const urls = collectDownloadUrls(dl);
      if (!urls.length) continue;

      if (isWebVttProfileKey(key)) {
        for (const u of urls) if (!vttUrls.includes(u)) vttUrls.push(u);
      } else {
        ttmlEntries.push({ prio: ttmlPriority(key), urls });
      }
    }

    ttmlEntries.sort((a, b) => a.prio - b.prio);
    const ttmlUrls: string[] = [];
    for (const entry of ttmlEntries) {
      for (const u of entry.urls) if (!ttmlUrls.includes(u)) ttmlUrls.push(u);
    }

    // Prefer single-file TTML/XML ahead of WebVTT (webvtt-lssdh-ios8 can be segmented)
    const preferTtml = ttmlUrls.length > 0;
    const urls = preferTtml ? [...ttmlUrls, ...vttUrls] : vttUrls;
    if (!urls.length) continue;

    const rawTrackTypeLower = t.rawTrackType?.toLowerCase() || '';
    const trackTypeUpper = t.trackType?.toUpperCase() || '';
    const subTypeUpper = t.subType?.toUpperCase() || '';
    const descLower = (t.languageDescription || '').toLowerCase();
    const newTrackIdLower = (t.new_track_id || '').toLowerCase();

    const isForced = Boolean(
      t.isForcedNarrative ||
        rawTrackTypeLower === 'forcednarrative' ||
        trackTypeUpper === 'FORCED_NARRATIVE' ||
        subTypeUpper === 'FORCED' ||
        newTrackIdLower.includes('|forced') ||
        /\bforced\b/.test(descLower),
    );

    const isCC = Boolean(
      rawTrackTypeLower === 'closedcaptions' ||
        trackTypeUpper === 'ASSISTIVE' ||
        trackTypeUpper === 'CLOSEDCAPTIONS' ||
        /\[\s*cc\s*\]|\(\s*cc\s*\)|\bclosed captions?\b|\bsdh\b/.test(descLower),
    );

    out.push({
      id: t.id || `${lang}-${t.trackType || 'sub'}-${isForced ? 'forced' : 'full'}`,
      lang,
      label: t.languageDescription || lang,
      isForced,
      isCC,
      url: urls[0],
      urls,
      format: preferTtml ? 'ttml' : 'webvtt',
    });
  }
  return out;
}

export function findManifestObjects(
  obj: unknown,
  out: NfManifestFound[],
  depth = 0,
  inheritedMovieId = '',
  seen = new WeakSet<object>(),
): void {
  if (!obj || typeof obj !== 'object' || depth > 10) return;
  if (seen.has(obj)) return;
  seen.add(obj);

  if (Array.isArray(obj)) {
    for (const item of obj) findManifestObjects(item, out, depth + 1, inheritedMovieId, seen);
    return;
  }

  const rec = obj as Record<string, unknown>;
  const currentMovieId =
    rec.movieId !== undefined && rec.movieId !== null && String(rec.movieId).length > 0
      ? String(rec.movieId)
      : inheritedMovieId;

  if (Array.isArray(rec.timedtexttracks)) {
    const tracks = extractTracks(rec.timedtexttracks as RawNfTrack[]);
    if (tracks.length > 0) {
      out.push({ movieId: currentMovieId, tracks });
    }
    return;
  }

  for (const key of Object.keys(rec)) {
    const val = rec[key];
    if (val && typeof val === 'object') {
      findManifestObjects(val, out, depth + 1, currentMovieId, seen);
    }
  }
}

export function injectSubtitleProfiles(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const visited = new WeakSet<object>();

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 4 || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;
    if (Array.isArray(rec.profiles) && rec.profiles.every((p) => typeof p === 'string')) {
      const profiles = rec.profiles as string[];
      const isManifestRequest = profiles.some(
        (p) =>
          p.includes('dfxp-ls-sdh') ||
          p.includes('imsc1.1') ||
          p.includes('simplesdh') ||
          p.includes('heaac'),
      );
      if (isManifestRequest) {
        for (const prof of TEXT_PROFILES) {
          if (!profiles.includes(prof)) profiles.push(prof);
        }
      }
      return;
    }

    for (const key of Object.keys(rec)) {
      const val = rec[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(value, 0);
}
