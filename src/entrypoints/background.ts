import type {
  AsrSessionBroadcast,
  BgRequest,
  OffscreenInbound,
  OffscreenOutbound,
  TabCommand,
  TranscribePortInbound,
  TranscribePortOutbound,
  TranslatePortInbound,
  TranslatePortOutbound,
  WordPortInbound,
  WordPortOutbound,
} from '@/types/messages';
import {
  LOCAL_ASR_DEFAULT_WS,
  createIdleLiveSession,
  type AsrSettings,
  type LiveAsrSession,
  type LiveSegment,
} from '@/types/asr';
import type { RawCue } from '@/types/subtitle';
import { getActiveLocale, setActiveUiLang, t } from '@/core/i18n';
import {
  asrSegmentsToRawCues,
  buildAsrConnectionSpec,
  deriveAsrHealthUrl,
  deriveAsrHttpOrigin,
  estimateAsrCostCny,
  explainTabCaptureError,
  isCapturablePageUrl,
  parseAsrServerMessage,
  selectLiveOverlayCaption,
} from '@/core/asr/protocols';
import {
  streamHlsWithDeepgram,
  transcribeAudioBytesWithDeepgram,
  transcribeUrlWithDeepgram,
} from '@/core/asr/deepgram-batch';
import { getSettings, saveSettings, SETTINGS_KEY } from '@/core/storage/settings';
import { clearCache, sweepCache } from '@/core/translator/cache';
import { markLocalUp } from '@/core/translator/breaker';
import {
  isLocalProvider,
  probeLocalModels,
  probeProvider,
  probeQwenAuto,
  profileOf,
} from '@/core/translator/providers';
import { explainError, runBatchTranslate, runWordLookup } from '@/core/translator/router';
import { getUsageSnapshot, recordLastError } from '@/core/translator/usage';
import {
  appendDiagLog,
  clearDiagLogs,
  getDiagLogs,
  sanitizeUrlForLog,
} from '@/core/debug/logger';

const LIVE_SESSION_KEY = 'butea_sub_live_session';
const OFFSCREEN_URL = 'offscreen.html';
const MAX_MEDIA_ASR_CACHE = 30;
const MAX_FAILED_DIRECT_URLS = 100;
const MAX_MEDIA_UPLOAD_BYTES = 45 * 1024 * 1024;
const MEDIA_ASR_TIMEOUT_MS = 95_000;

const mediaAsrCache = new Map<string, { cues: RawCue[]; language?: string; duration?: number }>();
const failedDirectMediaUrls = new Set<string>();

function rememberFailedDirectUrl(url: string): void {
  if (!url) return;
  if (failedDirectMediaUrls.size >= MAX_FAILED_DIRECT_URLS) {
    const oldest = failedDirectMediaUrls.values().next().value;
    if (oldest) failedDirectMediaUrls.delete(oldest);
  }
  failedDirectMediaUrls.add(url);
}

function cacheMediaAsr(key: string, val: { cues: RawCue[]; language?: string; duration?: number }): void {
  if (!key) return;
  if (mediaAsrCache.size >= MAX_MEDIA_ASR_CACHE) {
    const oldest = mediaAsrCache.keys().next().value;
    if (oldest) mediaAsrCache.delete(oldest);
  }
  mediaAsrCache.set(key, val);
}

interface TranscribeJsonResponse {
  language?: string;
  duration?: number;
  segments?: Array<{ start?: number; end?: number; text?: string }>;
  detail?: string;
}

async function callTranscribeUrl(
  origin: string,
  targetUrl: string,
  language?: string,
  maxDurationSec = 900,
): Promise<{ ok: true; cues: RawCue[]; language?: string; duration?: number } | { ok: false; status?: number; error: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), MEDIA_ASR_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/v1/audio/transcribe-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: targetUrl,
        language: language || 'auto',
        max_duration_sec: maxDurationSec,
      }),
      signal: ctl.signal,
    });
    const data = (await res.json().catch(() => null)) as TranscribeJsonResponse | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.detail || `HTTP ${res.status}`,
      };
    }
    const cues = asrSegmentsToRawCues(Array.isArray(data?.segments) ? data.segments : []);
    return { ok: true, cues, language: data?.language, duration: data?.duration };
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      error:
        err.name === 'AbortError'
          ? t('errBgTranscribeTimeout')
          : t('errBgLocalAsrUnreachable'),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callUploadTranscribe(
  origin: string,
  mediaUrl: string,
  language?: string,
): Promise<{ ok: true; cues: RawCue[]; language?: string; duration?: number } | { ok: false; error: string }> {
  const dlCtl = new AbortController();
  const dlTimer = setTimeout(() => dlCtl.abort(), 30_000);
  let blob: Blob;
  try {
    const mediaRes = await fetch(mediaUrl, { credentials: 'omit', signal: dlCtl.signal });
    if (!mediaRes.ok) return { ok: false, error: t('errBgDownloadAudioHttp', { status: mediaRes.status }) };
    blob = await mediaRes.blob();
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || t('errBgDownloadAudioFail') };
  } finally {
    clearTimeout(dlTimer);
  }
  if (blob.size <= 0) return { ok: false, error: t('errBgMediaEmpty') };
  if (blob.size > MAX_MEDIA_UPLOAD_BYTES) return { ok: false, error: t('errBgMediaTooLarge') };

  const form = new FormData();
  form.append('file', blob, 'media.mp4');
  form.append('response_format', 'verbose_json');
  form.append('language', language || 'auto');

  const upCtl = new AbortController();
  const upTimer = setTimeout(() => upCtl.abort(), MEDIA_ASR_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/v1/audio/transcriptions`, {
      method: 'POST',
      body: form,
      signal: upCtl.signal,
    });
    const data = (await res.json().catch(() => null)) as TranscribeJsonResponse | null;
    if (!res.ok) return { ok: false, error: data?.detail || `HTTP ${res.status}` };
    const cues = asrSegmentsToRawCues(Array.isArray(data?.segments) ? data.segments : []);
    return { ok: true, cues, language: data?.language, duration: data?.duration };
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      error:
        err.name === 'AbortError'
          ? t('errBgUploadTimeout')
          : t('errBgLocalAsrUnreachable'),
    };
  } finally {
    clearTimeout(upTimer);
  }
}

interface TranscribeStreamEvent {
  type?: string;
  chunkIndex?: number;
  startSec?: number;
  endSec?: number;
  coveredUntilSec?: number;
  totalDurationSec?: number | null;
  language?: string;
  segments?: Array<{ start?: number; end?: number; text?: string }>;
  message?: string;
}

async function streamTranscribeUrl(
  origin: string,
  targetUrl: string,
  opts: {
    language?: string;
    startSec?: number;
    firstChunkSec?: number;
    chunkSec?: number;
    signal: AbortSignal;
    onChunk: (chunk: Extract<TranscribePortOutbound, { type: 'chunk' }>) => void;
    onDone: (done: Extract<TranscribePortOutbound, { type: 'done' }>) => void;
    onPing?: () => void;
  },
): Promise<{ ok: boolean; status?: number; chunksEmitted: number; error?: string }> {
  let chunksEmitted = 0;
  let sawDone = false;
  let lastCovered = opts.startSec ?? 0;

  let res: Response;
  try {
    res = await fetch(`${origin}/v1/audio/transcribe-url-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: targetUrl,
        language: opts.language || 'auto',
        start_sec: opts.startSec ?? 0,
        first_chunk_sec: opts.firstChunkSec ?? 35,
        chunk_sec: opts.chunkSec ?? 60,
      }),
      signal: opts.signal,
    });
  } catch (e) {
    if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };
    return {
      ok: false,
      chunksEmitted,
      error: t('errBgLocalAsrUnreachable'),
    };
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { detail?: string } | null;
    return {
      ok: false,
      status: res.status,
      chunksEmitted,
      error: data?.detail || `HTTP ${res.status}`,
    };
  }
  if (!res.body) {
    return { ok: false, status: res.status, chunksEmitted, error: t('errBgNoStream') };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const processLine = (rawLine: string): string | null => {
    const line = rawLine.trim();
    if (line.startsWith(':')) {
      opts.onPing?.();
      return null;
    }
    if (!line.startsWith('data:')) return null;
    const jsonText = line.slice(5).trim();
    if (!jsonText) return null;
    let ev: TranscribeStreamEvent;
    try {
      ev = JSON.parse(jsonText) as TranscribeStreamEvent;
    } catch {
      return null;
    }
    if (ev.type === 'chunk') {
      const cues = asrSegmentsToRawCues(Array.isArray(ev.segments) ? ev.segments : []);
      const covered = typeof ev.coveredUntilSec === 'number' ? ev.coveredUntilSec : lastCovered;
      lastCovered = covered;
      chunksEmitted++;
      opts.onChunk({
        type: 'chunk',
        chunkIndex: ev.chunkIndex ?? chunksEmitted - 1,
        startSec: ev.startSec ?? lastCovered,
        endSec: ev.endSec ?? covered,
        coveredUntilSec: covered,
        totalDurationSec:
          typeof ev.totalDurationSec === 'number' ? ev.totalDurationSec : undefined,
        language: ev.language,
        cues,
      });
    } else if (ev.type === 'done') {
      sawDone = true;
      const covered = typeof ev.coveredUntilSec === 'number' ? ev.coveredUntilSec : lastCovered;
      opts.onDone({
        type: 'done',
        language: ev.language,
        coveredUntilSec: covered,
        totalDurationSec:
          typeof ev.totalDurationSec === 'number' ? ev.totalDurationSec : undefined,
      });
    } else if (ev.type === 'error') {
      return ev.message || t('errBgChunkTranscribeFail');
    }
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const ln of lines) {
        const err = processLine(ln);
        if (err) {
          void reader.cancel().catch(() => {});
          return { ok: false, chunksEmitted, error: err };
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const err = processLine(buffer);
      if (err) return { ok: false, chunksEmitted, error: err };
    }
  } catch {
    if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };
    return {
      ok: false,
      chunksEmitted,
      error: t('errBgStreamInterrupted'),
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  if (!sawDone && !opts.signal.aborted) {
    opts.onDone({ type: 'done', coveredUntilSec: lastCovered });
  }
  return { ok: true, chunksEmitted };
}

let lastOverlayTabId: number | null = null;
let interimEpoch = 0;
let interimPreviewCtl: AbortController | null = null;
let lastInterimTxAt = 0;
let lastInterimTxText = '';
let inFlightFinalTranslations = 0;
let podcastSyncTimer: ReturnType<typeof setInterval> | null = null;
let podcastSyncInFlight = false;
let podcastPreloadCtl: AbortController | null = null;
let podcastLookaheadInFlight = false;
const MAX_DEEPGRAM_UPLOAD_BYTES = 30 * 1024 * 1024;

function stopPodcastSync(): void {
  if (podcastSyncTimer !== null) {
    clearInterval(podcastSyncTimer);
    podcastSyncTimer = null;
  }
  if (podcastPreloadCtl) {
    try {
      podcastPreloadCtl.abort();
    } catch {
      /* ignore */
    }
    podcastPreloadCtl = null;
  }
  podcastLookaheadInFlight = false;
}

async function probeTabAudioUrl(tabId: number): Promise<string | null> {
  if (!chrome.scripting?.executeScript) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const isUsable = (u: string) =>
          /^https?:\/\//i.test(u) &&
          !u.startsWith('blob:') &&
          !u.startsWith('data:') &&
          /\.(mp3|m4a|aac|ogg|wav|opus|m3u8)(\?|$)/i.test(u);
        const media = Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video'));
        for (const el of media) {
          const srcs = [
            el.currentSrc,
            el.src,
            ...Array.from(el.querySelectorAll<HTMLSourceElement>('source[src]')).map((s) => s.src),
          ];
          const hit = srcs.find((s) => s && isUsable(s));
          if (hit) return hit;
        }
        const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        for (let i = entries.length - 1; i >= 0; i--) {
          const name = entries[i].name || '';
          if (isUsable(name) && !/subtitle/i.test(name)) return name;
        }
        return null;
      },
    });
    return typeof res?.result === 'string' ? res.result : null;
  } catch {
    return null;
  }
}

async function readTabAudioTimeMs(tabId: number): Promise<number | null> {
  if (!chrome.scripting?.executeScript) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const audios = Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video'));
        const playing = audios.find((el) => !el.paused && !el.ended && el.currentTime > 0);
        const target = playing || audios.find((el) => Number.isFinite(el.duration) && el.duration > 5);
        return target ? Math.max(0, Math.round(target.currentTime * 1000)) : null;
      },
    });
    return typeof res?.result === 'number' ? res.result : null;
  } catch {
    return null;
  }
}

async function seekPodcastTab(tabId: number, ms: number): Promise<boolean> {
  if (!chrome.scripting?.executeScript) return false;
  try {
    const sec = Math.max(0, ms / 1000);
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [sec],
      func: (targetSec: number) => {
        const audios = Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video'));
        const target =
          audios.find((el) => !el.paused && !el.ended) ||
          audios.find((el) => Number.isFinite(el.duration) && el.duration > 5) ||
          audios[0];
        if (!target) return false;
        target.currentTime = targetSec;
        if (target.paused) void target.play().catch(() => {});
        return true;
      },
    });
    return true;
  } catch {
    return false;
  }
}

function findActiveLiveSegmentIndex(segments: LiveSegment[], timeMs: number): number {
  let active = -1;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const endMs = s.endMs ?? s.startMs + 4000;
    if (timeMs >= s.startMs && timeMs < endMs) return i;
    if (s.startMs <= timeMs) active = i;
    else break;
  }
  return active;
}

async function runPodcastLookahead(): Promise<void> {
  if (podcastLookaheadInFlight) return;
  const snap = await getLiveSession();
  if (snap.state !== 'capturing' || snap.mode !== 'preload' || !snap.segments.length) return;
  const startIdx = Math.max(0, snap.activeIndex ?? 0);
  const windowSegs = snap.segments.slice(startIdx, startIdx + 10);
  const todo = windowSegs.filter((s) => !s.translation && !s.pending).slice(0, 6);
  if (!todo.length) return;

  podcastLookaheadInFlight = true;
  const todoIds = new Set(todo.map((s) => s.id));
  await mutateLiveSession((cur) => {
    if (cur.mode !== 'preload') return null;
    const nextSegs = cur.segments.map((s) => (todoIds.has(s.id) ? { ...s, pending: true } : s));
    return { ...cur, segments: nextSegs };
  });

  const settings = await getSettings();
  const context = startIdx > 0 ? snap.segments.slice(Math.max(0, startIdx - 2), startIdx).map((s) => s.original) : [];
  try {
    const res = await runBatchTranslate(
      settings,
      todo.map((s) => ({ id: s.id, text: s.original })),
      {
        onCue: async (cue) => {
          await mutateLiveSession((cur) => {
            if (cur.mode !== 'preload') return null;
            const idx = cur.segments.findIndex((s) => s.id === cue.id);
            if (idx < 0) return null;
            const nextSegs = cur.segments.slice();
            nextSegs[idx] = { ...nextSegs[idx], translation: cue.text, pending: !cue.final };
            return { ...cur, segments: nextSegs };
          });
        },
      },
      { context, mediaTitle: snap.tabTitle },
    );
    await mutateLiveSession((cur) => {
      if (cur.mode !== 'preload') return null;
      return {
        ...cur,
        mtCostCny: cur.mtCostCny + res.cost,
        modelLabel: res.modelLabel,
        used: res.used,
      };
    });
  } catch (e) {
    const msg = explainError(e);
    void appendDiagLog({
      level: 'error',
      scope: 'asr',
      event: 'preload-translate-error',
      detail: msg,
    });
    await mutateLiveSession((cur) => {
      if (cur.mode !== 'preload') return null;
      const nextSegs = cur.segments.map((s) =>
        todoIds.has(s.id) && !s.translation ? { ...s, pending: false } : s,
      );
      return { ...cur, segments: nextSegs, error: msg };
    });
  } finally {
    podcastLookaheadInFlight = false;
  }
}

async function syncPodcastPreloadOnce(expectedTabId?: number): Promise<LiveAsrSession> {
  const snap = await getLiveSession();
  if (
    snap.state !== 'capturing' ||
    snap.mode !== 'preload' ||
    snap.tabId === null ||
    (expectedTabId !== undefined && snap.tabId !== expectedTabId)
  ) {
    if (podcastSyncTimer !== null) {
      clearInterval(podcastSyncTimer);
      podcastSyncTimer = null;
    }
    return snap;
  }
  if (podcastSyncInFlight) return snap;
  podcastSyncInFlight = true;
  try {
    const timeMs = await readTabAudioTimeMs(snap.tabId);
    if (timeMs !== null && snap.segments.length > 0) {
      const nextIdx = findActiveLiveSegmentIndex(snap.segments, timeMs);
      if (nextIdx !== snap.activeIndex) {
        await mutateLiveSession((cur) => {
          if (cur.state !== 'capturing' || cur.mode !== 'preload') return null;
          return { ...cur, activeIndex: nextIdx };
        });
      }
    }
    void runPodcastLookahead();
  } finally {
    podcastSyncInFlight = false;
  }
  return getLiveSession();
}

function startPodcastSync(tabId: number): void {
  if (podcastSyncTimer !== null) clearInterval(podcastSyncTimer);
  podcastSyncTimer = setInterval(() => {
    void syncPodcastPreloadOnce(tabId);
  }, 600);
}

function cancelInterimPreview(): void {
  interimEpoch++;
  try {
    interimPreviewCtl?.abort();
  } catch {
    /* ignore */
  }
  interimPreviewCtl = null;
  lastInterimTxText = '';
}

function pushLiveOverlay(session: LiveAsrSession): void {
  const clearMsg: TabCommand = {
    type: 'live-asr-overlay',
    payload: { active: false, original: '', translation: '', interim: false },
  };
  if (session.state === 'capturing' && session.tabId !== null) {
    lastOverlayTabId = session.tabId;
    const msg: TabCommand = {
      type: 'live-asr-overlay',
      payload: selectLiveOverlayCaption(session),
    };
    void chrome.tabs.sendMessage(session.tabId, msg).catch(() => {});
  } else if (session.state === 'idle' && lastOverlayTabId !== null) {
    const prevTabId = lastOverlayTabId;
    lastOverlayTabId = null;
    void chrome.tabs.sendMessage(prevTabId, clearMsg).catch(() => {});
  }
}

function postSafe<T>(port: chrome.runtime.Port, msg: T): void {
  try {
    port.postMessage(msg);
  } catch {
    /* port closed */
  }
}

let liveSessionCache: LiveAsrSession | null = null;
let liveSessionWriteChain: Promise<void> = Promise.resolve();

function persistLiveSessionSnapshot(snapshot: LiveAsrSession): void {
  liveSessionWriteChain = liveSessionWriteChain
    .then(async () => {
      try {
        await chrome.storage.session.set({ [LIVE_SESSION_KEY]: snapshot });
      } catch {
        /* ignore */
      }
    })
    .catch(() => {});
}

async function getLiveSession(): Promise<LiveAsrSession> {
  if (liveSessionCache) return liveSessionCache;
  try {
    const got = await chrome.storage.session.get(LIVE_SESSION_KEY);
    if (got?.[LIVE_SESSION_KEY]) {
      liveSessionCache = got[LIVE_SESSION_KEY] as LiveAsrSession;
      return liveSessionCache;
    }
  } catch {
    /* ignore */
  }
  const s = await getSettings();
  const idle = createIdleLiveSession(s.asr.provider);
  if (!liveSessionCache) liveSessionCache = idle;
  return liveSessionCache;
}

async function saveLiveSession(session: LiveAsrSession): Promise<LiveAsrSession> {
  liveSessionCache = session;
  persistLiveSessionSnapshot(session);
  const broadcast: AsrSessionBroadcast = { type: 'asr-session-updated', session };
  void chrome.runtime.sendMessage(broadcast).catch(() => {});
  pushLiveOverlay(session);
  return session;
}

async function mutateLiveSession(
  updater: (cur: LiveAsrSession) => LiveAsrSession | null,
): Promise<LiveAsrSession> {
  const cur = await getLiveSession();
  const next = updater(cur);
  if (!next) return cur;
  return saveLiveSession(next);
}

async function probeCloudAsr(
  asr: AsrSettings,
): Promise<{ ok: boolean; text: string; status?: number }> {
  const key = (asr.apiKey || '').trim();
  if (!key) {
    return { ok: false, text: t('errBgAsrKeyRequired') };
  }

  let result: { ok: boolean; text: string; status?: number };
  if (asr.provider === 'deepgram') {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6_000);
    let authStatus: number | undefined;
    try {
      const res = await fetch('https://api.deepgram.com/v1/auth/token', {
        method: 'GET',
        headers: { Authorization: `Token ${key}` },
        signal: ctl.signal,
      });
      authStatus = res.status;
      if (res.status === 401) {
        result = { ok: false, status: 401, text: t('errBgDgKey401') };
        void appendDiagLog({
          level: 'warn',
          scope: 'asr',
          event: 'probe-cloud-asr',
          detail: result.text,
          data: { provider: asr.provider, model: asr.model, status: 401 },
        });
        return result;
      }
      if (!res.ok && res.status !== 403) {
        result = { ok: false, status: res.status, text: t('errBgDgAuthHttp', { status: res.status }) };
        void appendDiagLog({
          level: 'warn',
          scope: 'asr',
          event: 'probe-cloud-asr',
          detail: result.text,
          data: { provider: asr.provider, model: asr.model, status: res.status },
        });
        return result;
      }
    } catch (e) {
      const err = e as Error;
      result = {
        ok: false,
        text: err.name === 'AbortError' ? t('errBgDgAuthTimeout') : t('errBgDgUnreachable'),
      };
      void appendDiagLog({
        level: 'warn',
        scope: 'asr',
        event: 'probe-cloud-asr',
        detail: result.text,
        data: { provider: asr.provider, model: asr.model },
      });
      return result;
    } finally {
      clearTimeout(timer);
    }

    const spec = buildAsrConnectionSpec(asr);
    result = await new Promise<{ ok: boolean; text: string; status?: number }>((resolve) => {
      let settled = false;
      const done = (r: { ok: boolean; text: string; status?: number }) => {
        if (settled) return;
        settled = true;
        clearTimeout(wsTimer);
        resolve(r);
      };
      let sock: WebSocket;
      try {
        sock = spec.protocols?.length
          ? new WebSocket(spec.url, spec.protocols)
          : new WebSocket(spec.url);
      } catch (e) {
        done({ ok: false, status: authStatus, text: t('errBgDgWsCreateFail', { detail: (e as Error).message }) });
        return;
      }
      const wsTimer = setTimeout(() => {
        try {
          sock.close();
        } catch {
          /* ignore */
        }
        done({ ok: false, status: authStatus, text: t('errBgDgWsTimeout') });
      }, 5_000);
      sock.onopen = () => {
        try {
          if (spec.closeMessage) sock.send(spec.closeMessage);
          sock.close(1000);
        } catch {
          /* ignore */
        }
        done({ ok: true, status: authStatus, text: t('errBgDgConnected', { model: asr.model || 'nova-3' }) });
      };
      sock.onerror = () => {
        done({ ok: false, status: authStatus, text: t('errBgDgHandshakeFail') });
      };
      sock.onclose = (ev) => {
        if (!settled) {
          done({
            ok: false,
            status: authStatus,
            text: t('errBgDgHandshakeClosed', {
              code: ev.code,
              reason: ev.reason ? `: ${ev.reason}` : '',
            }),
          });
        }
      };
    });
  } else if (asr.provider === 'assemblyai') {
    try {
      await mintAssemblyAiToken(key);
      result = { ok: true, text: t('errBgAaiConnected') };
    } catch (e) {
      result = { ok: false, text: (e as Error)?.message || t('errBgAaiFail') };
    }
  } else if (asr.provider === 'soniox') {
    const spec = buildAsrConnectionSpec(asr);
    result = await new Promise<{ ok: boolean; text: string }>((resolve) => {
      let settled = false;
      let waitTimer: ReturnType<typeof setTimeout> | null = null;
      const done = (r: { ok: boolean; text: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        if (waitTimer) clearTimeout(waitTimer);
        resolve(r);
      };
      let sock: WebSocket;
      try {
        sock = new WebSocket(spec.url);
      } catch (e) {
        done({ ok: false, text: t('errBgSonioxWsCreateFail', { detail: (e as Error).message }) });
        return;
      }
      const openTimer = setTimeout(() => {
        try {
          sock.close();
        } catch {
          /* ignore */
        }
        done({ ok: false, text: t('errBgSonioxWsTimeout') });
      }, 5_000);
      sock.onopen = () => {
        try {
          if (spec.initMessage) sock.send(spec.initMessage);
        } catch {
          /* ignore */
        }
        waitTimer = setTimeout(() => {
          try {
            sock.close(1000);
          } catch {
            /* ignore */
          }
          done({ ok: true, text: t('errBgSonioxConnected', { model: asr.model || 'stt-rt-preview' }) });
        }, 1_200);
      };
      sock.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        const parsed = parseAsrServerMessage('soniox', ev.data);
        if (parsed?.type === 'error') {
          try {
            sock.close(1000);
          } catch {
            /* ignore */
          }
          done({ ok: false, text: parsed.message });
        }
      };
      sock.onerror = () => {
        done({ ok: false, text: t('errBgSonioxWsFail') });
      };
      sock.onclose = (ev) => {
        if (!settled) {
          done({
            ok: false,
            text: t('errBgSonioxClosed', {
              code: ev.code,
              reason: ev.reason ? `: ${ev.reason}` : '',
            }),
          });
        }
      };
    });
  } else {
    result = { ok: false, text: t('errBgLocalAsrUseDetect') };
  }

  void appendDiagLog({
    level: result.ok ? 'info' : 'warn',
    scope: 'asr',
    event: 'probe-cloud-asr',
    detail: result.text,
    data: { provider: asr.provider, model: asr.model, ok: result.ok, lang: asr.language },
  });
  return result;
}

async function ensureOffscreenDocument(): Promise<void> {
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (existing.length > 0) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: 'Capture tab audio for real-time bilingual podcast and speech subtitles.',
  });
}

async function closeOffscreenIfOpen(): Promise<void> {
  try {
    const existing = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    if (existing.length > 0) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    /* already closed */
  }
}

async function mintAssemblyAiToken(apiKey: string): Promise<string> {
  const key = apiKey.trim();
  // Try v3 GET token endpoint first, then fallback to v1 POST token endpoint
  const v3Res = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=600', {
    method: 'GET',
    headers: { Authorization: key },
  });
  if (v3Res.ok) {
    const data = (await v3Res.json().catch(() => null)) as { token?: string } | null;
    if (data?.token) return data.token;
  }

  const v1Res = await fetch('https://api.assemblyai.com/v1/token', {
    method: 'POST',
    headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ product: 'streaming', expires_in_seconds: 600 }),
  });
  if (v1Res.ok) {
    const data = (await v1Res.json().catch(() => null)) as { token?: string } | null;
    if (data?.token) return data.token;
  }
  const detail = await v1Res.text().catch(() => '');
  throw new Error(t('errBgAaiTokenHttp', { status: v1Res.status, detail: detail.slice(0, 120) }));
}

async function setLiveBadge(active: boolean): Promise<void> {
  try {
    if (active) {
      await chrome.action.setBadgeText({ text: 'LIVE' });
      await chrome.action.setBadgeBackgroundColor({ color: '#FF5A05' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    /* ignore */
  }
}

function requestTabMediaStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      const err = chrome.runtime.lastError;
      if (err || !streamId) {
        reject(new Error(explainTabCaptureError(err?.message || '')));
        return;
      }
      resolve(streamId);
    });
  });
}

async function startLiveAsr(
  req: { tabId?: number; streamId?: string; title: string; url: string },
  senderTabId?: number,
): Promise<{ ok: boolean; session?: LiveAsrSession; error?: string }> {
  const targetTabId = req.tabId ?? senderTabId;
  const settings = await getSettings();
  if (typeof targetTabId !== 'number') {
    return { ok: false, error: t('errBgNoTargetTab') };
  }
  const current = await getLiveSession();
  if (current.state === 'starting' || current.state === 'stopping' || current.state === 'loading') {
    return { ok: false, error: t('errBgStateBusy') };
  }
  if (current.state === 'capturing') {
    return { ok: false, error: t('errBgOtherTabCapturing') };
  }
  if (!isCapturablePageUrl(req.url)) {
    const errMsg = t('errChromePageCapture');
    const failed = await saveLiveSession({ ...current, state: 'idle', error: errMsg });
    return { ok: false, session: failed, error: errMsg };
  }

  const asr = settings.asr;
  if (asr.provider === 'local-ws') {
    if (!/^wss?:\/\//i.test(asr.wsUrl || '')) {
      return { ok: false, error: t('errBgLocalWsRequired') };
    }
  } else if (!asr.apiKey.trim()) {
    return { ok: false, error: t('errBgAsrConfigRequired') };
  }

  const starting: LiveAsrSession = {
    ...createIdleLiveSession(asr.provider),
    state: 'starting',
    mode: 'live',
    tabId: targetTabId,
    tabTitle: req.title || t('webAudioFallback'),
    tabUrl: req.url || '',
    startedAt: Date.now(),
  };
  await saveLiveSession(starting);

  try {
    let ephemeralToken: string | undefined;
    if (asr.provider === 'assemblyai') {
      ephemeralToken = await mintAssemblyAiToken(asr.apiKey);
    }

    const streamId = req.streamId || (await requestTabMediaStreamId(targetTabId));

    await ensureOffscreenDocument();
    const startMsg: OffscreenInbound = {
      target: 'offscreen',
      type: 'offscreen-asr-start',
      streamId,
      asr,
      ephemeralToken,
      uiLocale: getActiveLocale(),
    };
    const res = (await chrome.runtime.sendMessage(startMsg)) as { ok?: boolean; error?: string } | undefined;
    if (!res?.ok) {
      throw new Error(res?.error || t('errBgStartCaptureFail'));
    }

    const capturing = await saveLiveSession({ ...starting, state: 'capturing', error: undefined });
    await setLiveBadge(true);
    void appendDiagLog({
      level: 'info',
      scope: 'asr',
      event: 'live-start',
      detail: sanitizeUrlForLog(req.url),
      data: { provider: asr.provider, model: asr.model, lang: asr.language },
    });
    return { ok: true, session: capturing };
  } catch (e) {
    const errMsg = (e as Error)?.message || String(e);
    void appendDiagLog({
      level: 'error',
      scope: 'asr',
      event: 'live-error',
      detail: errMsg,
      data: { provider: asr.provider, model: asr.model },
    });
    await closeOffscreenIfOpen();
    await setLiveBadge(false);
    const failed = await saveLiveSession({ ...starting, state: 'idle', tabId: null, error: errMsg });
    return { ok: false, session: failed, error: errMsg };
  }
}

async function startSmartAsr(
  req: Extract<BgRequest, { type: 'smart-asr-start' }>,
  senderTabId?: number,
): Promise<{ ok: boolean; session?: LiveAsrSession; error?: string }> {
  const targetTabId = req.tabId ?? senderTabId;
  const settings = await getSettings();
  if (typeof targetTabId !== 'number') {
    return { ok: false, error: t('errBgNoTab') };
  }
  const current = await getLiveSession();
  if (current.state === 'starting' || current.state === 'stopping' || current.state === 'loading') {
    return { ok: false, error: t('errBgStateBusy') };
  }
  if (current.state === 'capturing') {
    return { ok: false, error: t('errBgOtherTabCapturing') };
  }
  if (!isCapturablePageUrl(req.url)) {
    const errMsg = t('errChromePageCapture');
    const failed = await saveLiveSession({ ...current, state: 'idle', error: errMsg });
    return { ok: false, session: failed, error: errMsg };
  }

  const asr = settings.asr;

  // Universal Chrome Web Store path: when Deepgram is selected and a direct audio URL is exposed,
  // pre-load & batch-transcribe for zero flicker and lookahead translation.
  if (asr.provider === 'deepgram' && asr.apiKey.trim()) {
    const audioUrl = await probeTabAudioUrl(targetTabId);
    if (audioUrl) {
      stopPodcastSync();
      const ctl = new AbortController();
      podcastPreloadCtl = ctl;
      const loadingSession: LiveAsrSession = {
        ...createIdleLiveSession('deepgram'),
        state: 'loading',
        mode: 'preload',
        tabId: targetTabId,
        tabTitle: req.title || t('webAudioFallback'),
        tabUrl: req.url || '',
        audioUrl,
        startedAt: Date.now(),
        activeIndex: 0,
      };
      await saveLiveSession(loadingSession);
      void appendDiagLog({
        level: 'info',
        scope: 'asr',
        event: 'preload-start',
        detail: sanitizeUrlForLog(audioUrl),
        data: { provider: 'deepgram', model: asr.model },
      });

      const appendCuesToPreload = async (cues: RawCue[], durationSec?: number) => {
        if (ctl.signal.aborted) return;
        await mutateLiveSession((cur) => {
          if (cur.mode !== 'preload' || ctl.signal.aborted) return null;
          let nextId = cur.segments.reduce((m, s) => Math.max(m, s.id), 0) + 1;
          const added: LiveSegment[] = cues.map((c) => ({
            id: nextId++,
            startMs: c.startMs,
            endMs: c.endMs,
            original: c.text,
            pending: false,
          }));
          const merged = [...cur.segments, ...added].sort((a, b) => a.startMs - b.startMs);
          const dur = durationSec ? Math.max(cur.durationSec, Math.round(durationSec)) : cur.durationSec;
          return {
            ...cur,
            state: 'capturing',
            segments: merged,
            durationSec: dur,
            asrCostCny: estimateAsrCostCny('deepgram', dur),
            error: undefined,
          };
        });
        startPodcastSync(targetTabId);
        void runPodcastLookahead();
      };

      try {
        if (/\.m3u8(\?|$)/i.test(audioUrl)) {
          const hlsRes = await streamHlsWithDeepgram(audioUrl, {
            apiKey: asr.apiKey,
            model: asr.model,
            language: asr.language,
            startSec: 0,
            firstChunkSec: 21,
            chunkSec: 45,
            signal: ctl.signal,
            onChunk: (chunk) => {
              void appendCuesToPreload(chunk.cues, chunk.totalDurationSec ?? chunk.coveredUntilSec);
            },
            onDone: () => {},
          });
          if (ctl.signal.aborted) {
            return { ok: true, session: await getLiveSession() };
          }
          if (!hlsRes.ok && hlsRes.chunksEmitted === 0) {
            throw new Error(hlsRes.error || t('errBgHlsPreloadFail'));
          }
          return { ok: true, session: await getLiveSession() };
        }

        let dgRes: { cues: RawCue[]; language?: string; duration?: number };
        try {
          dgRes = await transcribeUrlWithDeepgram({
            apiKey: asr.apiKey,
            model: asr.model,
            language: asr.language,
            audioUrl,
            signal: ctl.signal,
          });
        } catch (urlErr) {
          if (ctl.signal.aborted) return { ok: true, session: await getLiveSession() };
          void appendDiagLog({
            level: 'warn',
            scope: 'asr',
            event: 'preload-url-fallback-upload',
            detail: (urlErr as Error)?.message || '',
          });
          const audioRes = await fetch(audioUrl, { credentials: 'omit', signal: ctl.signal });
          if (!audioRes.ok) throw new Error(t('errBgAudioFetchHttp', { status: audioRes.status }));
          const buf = await audioRes.arrayBuffer();
          if (buf.byteLength > MAX_DEEPGRAM_UPLOAD_BYTES) {
            throw new Error(t('errBgAudioTooLarge'));
          }
          dgRes = await transcribeAudioBytesWithDeepgram({
            apiKey: asr.apiKey,
            model: asr.model,
            language: asr.language,
            bytes: new Uint8Array(buf),
            contentType: audioRes.headers.get('content-type') || 'audio/mpeg',
            signal: ctl.signal,
          });
        }

        if (ctl.signal.aborted) return { ok: true, session: await getLiveSession() };
        await appendCuesToPreload(dgRes.cues, dgRes.duration);
        return { ok: true, session: await getLiveSession() };
      } catch (e) {
        if (ctl.signal.aborted) return { ok: true, session: await getLiveSession() };
        const msg = (e as Error)?.message || String(e);
        void appendDiagLog({
          level: 'warn',
          scope: 'asr',
          event: 'preload-fallback-live',
          detail: msg,
        });
        stopPodcastSync();
        await saveLiveSession({ ...createIdleLiveSession(asr.provider), state: 'idle' });
      }
    }
  }

  return startLiveAsr({ tabId: targetTabId, title: req.title, url: req.url }, senderTabId);
}

async function stopLiveAsr(reasonError?: string): Promise<LiveAsrSession> {
  const current = await getLiveSession();
  stopPodcastSync();
  if (current.state === 'idle' && !reasonError) return current;

  const durationSec =
    current.mode === 'preload'
      ? current.durationSec
      : current.startedAt
        ? Math.max(current.durationSec, Math.round((Date.now() - current.startedAt) / 1000))
        : current.durationSec;

  cancelInterimPreview();
  await mutateLiveSession((cur) => ({
    ...cur,
    state: 'stopping',
    audioActive: false,
    interimText: '',
    interimTranslation: '',
  }));
  if (current.mode !== 'preload') {
    try {
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'offscreen-asr-stop',
      } satisfies OffscreenInbound);
    } catch {
      /* offscreen already closed */
    }
    await closeOffscreenIfOpen();
    await setLiveBadge(false);
  }

  void appendDiagLog({
    level: reasonError ? 'error' : 'info',
    scope: 'asr',
    event: reasonError ? 'live-error' : 'live-stop',
    detail: reasonError || `mode=${current.mode || 'live'} duration=${durationSec}s`,
    data: { provider: current.provider, segments: current.segments.length, durationSec },
  });

  return mutateLiveSession((final) => ({
    ...final,
    state: 'idle',
    tabId: null,
    audioActive: false,
    interimText: '',
    interimTranslation: '',
    durationSec,
    asrCostCny: estimateAsrCostCny(final.provider, durationSec),
    error: reasonError ?? final.error,
  }));
}

async function maybeTranslateInterim(interimText: string): Promise<void> {
  const cleaned = interimText.trim();
  if (!cleaned || interimPreviewCtl !== null || inFlightFinalTranslations > 0) return;
  const settings = await getSettings();
  const isLocal = isLocalProvider(profileOf(settings, 'primary').provider);
  const minLen = isLocal ? 14 : 26;
  const minDelta = isLocal ? 10 : 16;
  const minIntervalMs = isLocal ? 850 : 1700;

  if (cleaned.length < minLen) return;
  if (
    lastInterimTxText &&
    Math.abs(cleaned.length - lastInterimTxText.length) < minDelta &&
    cleaned.startsWith(lastInterimTxText)
  ) {
    return;
  }
  if (Date.now() - lastInterimTxAt < minIntervalMs) return;

  const snap = await getLiveSession();
  if (snap.state !== 'capturing') return;
  const context = snap.segments.slice(-2).map((s) => s.original);
  const myEpoch = interimEpoch;
  const ctl = new AbortController();
  interimPreviewCtl = ctl;
  lastInterimTxAt = Date.now();
  lastInterimTxText = cleaned;

  try {
    await runBatchTranslate(
      settings,
      [{ id: 0, text: cleaned }],
      {
        onCue: async (cue) => {
          if (myEpoch !== interimEpoch || ctl.signal.aborted) return;
          await mutateLiveSession((cur) => {
            if (myEpoch !== interimEpoch || cur.state !== 'capturing' || !cur.interimText) {
              return null;
            }
            return { ...cur, interimTranslation: cue.text };
          });
        },
      },
      { context, mediaTitle: snap.tabTitle, signal: ctl.signal },
    );
  } catch {
    /* preview translation is best-effort */
  } finally {
    if (interimPreviewCtl === ctl) interimPreviewCtl = null;
  }
}

async function translateLiveSegment(segId: number, text: string): Promise<void> {
  const settings = await getSettings();
  const snap = await getLiveSession();
  const prevIdx = snap.segments.findIndex((s) => s.id === segId);
  const context =
    prevIdx > 0
      ? snap.segments.slice(Math.max(0, prevIdx - 2), prevIdx).map((s) => s.original)
      : [];

  inFlightFinalTranslations++;
  try {
    const res = await runBatchTranslate(
      settings,
      [{ id: segId, text }],
      {
        onCue: async (cue) => {
          await mutateLiveSession((cur) => {
            const idx = cur.segments.findIndex((s) => s.id === cue.id);
            if (idx < 0) return null;
            const nextSegs = cur.segments.slice();
            nextSegs[idx] = { ...nextSegs[idx], translation: cue.text, pending: !cue.final };
            return { ...cur, segments: nextSegs };
          });
        },
      },
      { context, mediaTitle: snap.tabTitle },
    );

    await mutateLiveSession((cur) => {
      const durationSec = cur.startedAt ? Math.round((Date.now() - cur.startedAt) / 1000) : cur.durationSec;
      return {
        ...cur,
        durationSec,
        asrCostCny: estimateAsrCostCny(cur.provider, durationSec),
        mtCostCny: cur.mtCostCny + res.cost,
        modelLabel: res.modelLabel,
        used: res.used,
      };
    });
  } catch (e) {
    const msg = explainError(e);
    void appendDiagLog({
      level: 'error',
      scope: 'asr',
      event: 'live-translate-error',
      detail: msg,
      data: { segId, provider: settings.provider, model: settings.model },
    });
    await mutateLiveSession((cur) => {
      const idx = cur.segments.findIndex((s) => s.id === segId);
      if (idx < 0) return null;
      const nextSegs = cur.segments.slice();
      nextSegs[idx] = { ...nextSegs[idx], pending: false };
      return { ...cur, segments: nextSegs, error: msg };
    });
  } finally {
    inFlightFinalTranslations = Math.max(0, inFlightFinalTranslations - 1);
  }
}

async function handleOffscreenEvent(msg: OffscreenOutbound): Promise<void> {
  if (msg.type === 'offscreen-asr-ready') {
    void appendDiagLog({ level: 'info', scope: 'asr', event: 'live-ready' });
    return;
  }

  if (msg.type === 'offscreen-asr-level') {
    await mutateLiveSession((cur) => {
      if (cur.state !== 'capturing') return null;
      const durationSec = cur.startedAt ? Math.round((Date.now() - cur.startedAt) / 1000) : cur.durationSec;
      const asrCostCny = estimateAsrCostCny(cur.provider, durationSec);
      if (cur.audioActive === msg.active && durationSec === cur.durationSec) return null;
      return { ...cur, audioActive: msg.active, durationSec, asrCostCny };
    });
    return;
  }

  if (msg.type === 'offscreen-asr-transcript') {
    if (!msg.isFinal) {
      await mutateLiveSession((cur) => {
        if (cur.state !== 'capturing') return null;
        const durationSec = cur.startedAt ? Math.round((Date.now() - cur.startedAt) / 1000) : cur.durationSec;
        const asrCostCny = estimateAsrCostCny(cur.provider, durationSec);
        return { ...cur, interimText: msg.text, durationSec, asrCostCny };
      });
      void maybeTranslateInterim(msg.text);
      return;
    }

    cancelInterimPreview();
    let createdSegId: number | null = null;
    await mutateLiveSession((cur) => {
      if (cur.state !== 'capturing') return null;
      const durationSec = cur.startedAt ? Math.round((Date.now() - cur.startedAt) / 1000) : cur.durationSec;
      const asrCostCny = estimateAsrCostCny(cur.provider, durationSec);
      const nextId = cur.segments.reduce((m, s) => Math.max(m, s.id), 0) + 1;
      createdSegId = nextId;
      const newSeg: LiveSegment = {
        id: nextId,
        startMs: msg.timestampMs,
        original: msg.text,
        pending: true,
      };
      const nextSegs = [...cur.segments, newSeg];
      if (nextSegs.length > 1) {
        const prev = nextSegs[nextSegs.length - 2];
        if (!prev.endMs) prev.endMs = Math.max(prev.startMs + 500, msg.timestampMs - 50);
      }
      return {
        ...cur,
        interimText: '',
        interimTranslation: '',
        segments: nextSegs,
        durationSec,
        asrCostCny,
        error: undefined,
      };
    });
    if (createdSegId !== null) {
      void translateLiveSegment(createdSegId, msg.text);
    }
    return;
  }

  if (msg.type === 'offscreen-asr-error') {
    await stopLiveAsr(msg.message);
    return;
  }

  if (msg.type === 'offscreen-asr-ended') {
    void appendDiagLog({ level: 'info', scope: 'asr', event: 'live-ended' });
    await stopLiveAsr();
  }
}

async function handleBgRequest(req: BgRequest, senderTabId?: number): Promise<unknown> {
  await getSettings();
  switch (req.type) {
    case 'fetch-url': {
      let parsed: URL;
      try {
        parsed = new URL(req.url);
      } catch {
        return { ok: false, error: t('errBgInvalidSubUrl') };
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, error: t('errBgUnsupportedSubProto') };
      }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15_000);
      const isSignedCdn = /(^|\.)nflxvideo\.net$/i.test(parsed.hostname);
      try {
        const res = await fetch(parsed.toString(), {
          signal: ctl.signal,
          credentials: isSignedCdn ? 'omit' : 'include',
        });
        if (!res.ok) {
          return { ok: false, status: res.status, error: `HTTP ${res.status}` };
        }
        const text = await res.text();
        return { ok: true, text, status: res.status };
      } catch (e) {
        return { ok: false, error: (e as Error).message || 'fetch failed' };
      } finally {
        clearTimeout(timer);
      }
    }

    case 'probe-provider': {
      if (req.autoQwen) return probeQwenAuto(req.profile);
      return probeProvider(req.profile);
    }

    case 'probe-local-models': {
      return probeLocalModels(req.baseUrl);
    }

    case 'probe-local-asr': {
      const healthUrl = deriveAsrHealthUrl(req.wsUrl);
      if (!healthUrl) {
        return { ok: false, error: t('errBgInvalidWsUrl') };
      }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4_000);
      try {
        const res = await fetch(healthUrl, { signal: ctl.signal });
        if (!res.ok) {
          return { ok: false, error: `HTTP ${res.status}` };
        }
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          status?: string;
          model?: string;
          backend?: string;
          device?: string;
          gpu?: string;
        } | null;
        return {
          ok: data?.ok !== false,
          status: data?.status,
          model: data?.model,
          backend: data?.backend,
          device: data?.device,
          gpu: data?.gpu,
        };
      } catch {
        return {
          ok: false,
          error: t('errBgLocalAsrUnreachable'),
        };
      } finally {
        clearTimeout(timer);
      }
    }

    case 'probe-cloud-asr': {
      return probeCloudAsr(req.asr);
    }

    case 'transcribe-media': {
      const cacheKey = req.mediaUrl || req.pageUrl || '';
      if (!cacheKey) return { ok: false, error: t('errBgMissingMediaUrl') };
      const cached = mediaAsrCache.get(cacheKey);
      if (cached) return { ok: true, ...cached };

      const settings = await getSettings();
      const wsCandidate =
        settings.asr.provider === 'local-ws' && settings.asr.wsUrl
          ? settings.asr.wsUrl
          : settings.asr.savedLocalWsUrl || LOCAL_ASR_DEFAULT_WS;
      const origin = deriveAsrHttpOrigin(wsCandidate) || deriveAsrHttpOrigin(LOCAL_ASR_DEFAULT_WS);
      if (!origin) return { ok: false, error: t('errBgLocalAsrInvalidUrl') };

      const lang = req.language || settings.asr.language || 'auto';
      const maxDurationSec = req.maxDurationSec || 900;
      let lastError = t('errBgNoAudioTrackExtracted');

      if (req.mediaUrl) {
        const directRes = await callTranscribeUrl(origin, req.mediaUrl, lang, maxDurationSec);
        if (directRes.ok) {
          const val = { cues: directRes.cues, language: directRes.language, duration: directRes.duration };
          cacheMediaAsr(cacheKey, val);
          return { ok: true, ...val };
        }
        lastError = directRes.error;
        const isHlsPlaylist = /\.m3u8(\?|$)/i.test(req.mediaUrl);
        if (!isHlsPlaylist && (directRes.status === 400 || directRes.status === 502)) {
          const upRes = await callUploadTranscribe(origin, req.mediaUrl, lang);
          if (upRes.ok) {
            const val = { cues: upRes.cues, language: upRes.language, duration: upRes.duration };
            cacheMediaAsr(cacheKey, val);
            return { ok: true, ...val };
          }
          lastError = upRes.error;
        }
      }

      if (req.pageUrl) {
        const pageRes = await callTranscribeUrl(origin, req.pageUrl, lang, maxDurationSec);
        if (pageRes.ok) {
          const val = { cues: pageRes.cues, language: pageRes.language, duration: pageRes.duration };
          cacheMediaAsr(cacheKey, val);
          return { ok: true, ...val };
        }
        lastError = pageRes.error;
      }

      return { ok: false, error: lastError };
    }

    case 'swap-models': {
      const s = await getSettings();
      await saveSettings({
        provider: s.fallbackProvider,
        apiKey: s.fallbackApiKey,
        model: s.fallbackModel,
        baseUrl: s.fallbackBaseUrl,
        fallbackProvider: s.provider,
        fallbackApiKey: s.apiKey,
        fallbackModel: s.model,
        fallbackBaseUrl: s.baseUrl,
      });
      markLocalUp();
      return { ok: true };
    }

    case 'get-usage': {
      const snap = await getUsageSnapshot();
      return { ok: true, ...snap };
    }

    case 'clear-cache': {
      await clearCache();
      return { ok: true };
    }

    case 'open-options': {
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    }

    case 'asr-start': {
      return startLiveAsr(req, senderTabId);
    }

    case 'smart-asr-start': {
      return startSmartAsr(req, senderTabId);
    }

    case 'podcast-seek': {
      const ok = await seekPodcastTab(req.tabId, req.ms);
      if (ok) {
        await mutateLiveSession((cur) => {
          if (cur.mode !== 'preload') return null;
          return { ...cur, activeIndex: findActiveLiveSegmentIndex(cur.segments, req.ms) };
        });
        void runPodcastLookahead();
      }
      return { ok };
    }

    case 'asr-sync-preload': {
      const session = await syncPodcastPreloadOnce();
      return { ok: true, session };
    }

    case 'asr-stop': {
      const session = await stopLiveAsr();
      return { ok: true, session };
    }

    case 'asr-get-session': {
      const session = await getLiveSession();
      return { ok: true, session };
    }

    case 'asr-clear-session': {
      cancelInterimPreview();
      const s = await getSettings();
      const cleared = await mutateLiveSession((cur) =>
        cur.state === 'capturing'
          ? {
              ...cur,
              segments: [],
              interimText: '',
              interimTranslation: '',
              mtCostCny: 0,
              error: undefined,
            }
          : createIdleLiveSession(s.asr.provider),
      );
      return { ok: true, session: cleared };
    }

    case 'log-diag': {
      await appendDiagLog({
        level: req.level,
        scope: req.scope,
        event: req.event,
        detail: req.detail,
        data: req.data,
      });
      return { ok: true };
    }

    case 'get-diag-logs': {
      const logs = await getDiagLogs();
      return { ok: true, logs };
    }

    case 'clear-diag-logs': {
      await clearDiagLogs();
      return { ok: true };
    }

    case 'get-asr-server-logs': {
      const settings = await getSettings();
      const wsCandidate =
        settings.asr.provider === 'local-ws' && settings.asr.wsUrl
          ? settings.asr.wsUrl
          : settings.asr.savedLocalWsUrl || LOCAL_ASR_DEFAULT_WS;
      const origin = deriveAsrHttpOrigin(wsCandidate) || deriveAsrHttpOrigin(LOCAL_ASR_DEFAULT_WS);
      if (!origin) return { ok: false, error: t('errBgLocalAsrInvalidUrl') };
      const lines = Math.max(1, Math.min(200, Math.round(req.lines ?? 80)));
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4_000);
      try {
        const res = await fetch(`${origin}/v1/logs?lines=${lines}`, { signal: ctl.signal });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        const data = (await res.json().catch(() => null)) as { ok?: boolean; lines?: string[] } | null;
        return { ok: true, lines: Array.isArray(data?.lines) ? data.lines : [] };
      } catch {
        return { ok: false, error: t('errBgFetchServerLogsFail') };
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

export default defineBackground(() => {
  void getSettings();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) {
      const next = changes[SETTINGS_KEY].newValue as { uiLang?: Parameters<typeof setActiveUiLang>[0] } | undefined;
      setActiveUiLang(next?.uiLang || 'auto');
    }
  });

  chrome.runtime.onInstalled.addListener((details) => {
    void (async () => {
      const data = await chrome.storage.local.get(SETTINGS_KEY);
      if (!data[SETTINGS_KEY]) {
        const defaults = await getSettings();
        await chrome.storage.local.set({ [SETTINGS_KEY]: defaults });
      }
      if (details.reason === 'install') {
        await chrome.runtime.openOptionsPage();
      }
      await sweepCache(true);
    })();
  });

  chrome.runtime.onStartup.addListener(() => {
    void sweepCache(false);
    void setLiveBadge(false);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const cur = await getLiveSession();
      if ((cur.state === 'capturing' || cur.state === 'loading') && cur.tabId === tabId) {
        await stopLiveAsr();
      }
    })();
  });

  chrome.commands.onCommand.addListener((command) => {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;
      let msg: TabCommand | null = null;
      if (command === 'toggle-subtitles') msg = { type: 'toggle-enabled' };
      else if (command === 'toggle-sidebar') {
        if (typeof tab.windowId === 'number') {
          try {
            await chrome.sidePanel.open({ windowId: tab.windowId });
            return;
          } catch {
            /* fallback to in-page sidebar when sidePanel.open fails (e.g. fullscreen) */
          }
        }
        msg = { type: 'toggle-sidebar' };
      }
      if (!msg) return;
      try {
        await chrome.tabs.sendMessage(tab.id, msg);
      } catch {
        /* non-video tab or script not ready */
      }
    })();
  });

  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) return false;
    const rec = msg as { target?: string; type: string };
    // Leave offscreen-targeted messages and UI broadcasts untouched
    if (rec.target === 'offscreen' || rec.type === 'asr-session-updated') return false;

    if (rec.type.startsWith('offscreen-asr-')) {
      void handleOffscreenEvent(msg as OffscreenOutbound);
      return false;
    }

    void (async () => {
      try {
        const res = await handleBgRequest(msg as BgRequest, sender.tab?.id);
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: explainError(e) });
      }
    })();
    return true;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'butea-sub-translate') {
      const ctl = new AbortController();
      let activeBatchId = '';

      port.onDisconnect.addListener(() => ctl.abort());
      port.onMessage.addListener((msg: TranslatePortInbound) => {
        if (msg.type === 'cancel') {
          ctl.abort();
          return;
        }
        if (msg.type !== 'translate-batch') return;
        activeBatchId = msg.batchId;

        void (async () => {
          const settings = await getSettings();
          try {
            const res = await runBatchTranslate(
              settings,
              msg.items,
              {
                onCue: (cue) => {
                  const out: TranslatePortOutbound = {
                    type: 'cue',
                    batchId: msg.batchId,
                    ...cue,
                  };
                  postSafe(port, out);
                },
                onNotice: (text) => {
                  const out: TranslatePortOutbound = {
                    type: 'notice',
                    batchId: msg.batchId,
                    text,
                  };
                  postSafe(port, out);
                },
              },
              {
                targetLang: msg.targetLang,
                context: msg.context,
                mediaTitle: msg.mediaTitle,
                signal: ctl.signal,
              },
            );
            const done: TranslatePortOutbound = {
              type: 'done',
              batchId: msg.batchId,
              used: res.used,
              modelLabel: res.modelLabel,
              stats: {
                translated: res.translated,
                cached: res.cached,
                cost: res.cost,
                inTok: res.inTok,
                outTok: res.outTok,
              },
            };
            postSafe(port, done);
          } catch (e) {
            if (ctl.signal.aborted) return;
            const friendly = explainError(e);
            void appendDiagLog({
              level: 'error',
              scope: 'translate',
              event: 'bg-batch-error',
              detail: friendly,
              data: { batchId: activeBatchId, provider: settings.provider, model: settings.model },
            });
            await recordLastError(friendly, (e as Error)?.message, {
              provider: settings.provider,
              apiKey: settings.apiKey,
              model: settings.model,
              baseUrl: settings.baseUrl,
            });
            const errMsg: TranslatePortOutbound = {
              type: 'error',
              batchId: activeBatchId,
              message: friendly,
            };
            postSafe(port, errMsg);
          }
        })();
      });
    } else if (port.name === 'butea-sub-word') {
      const ctl = new AbortController();
      port.onDisconnect.addListener(() => ctl.abort());
      port.onMessage.addListener((msg: WordPortInbound) => {
        if (msg.type === 'cancel') {
          ctl.abort();
          return;
        }
        if (msg.type !== 'lookup') return;

        void (async () => {
          const settings = await getSettings();
          try {
            const res = await runWordLookup(
              settings,
              msg.word,
              msg.sentence,
              {
                onDelta: (text) => {
                  postSafe<WordPortOutbound>(port, { type: 'delta', text });
                },
                onReset: () => {
                  postSafe<WordPortOutbound>(port, { type: 'reset' });
                },
                onNotice: (text) => {
                  postSafe<WordPortOutbound>(port, { type: 'notice', text });
                },
              },
              { targetLang: msg.targetLang, signal: ctl.signal },
            );
            postSafe<WordPortOutbound>(port, {
              type: 'done',
              used: res.used,
              model: res.model,
              modelLabel: res.modelLabel,
              provider: res.provider,
              ms: res.ms,
              cost: res.cost,
              cached: res.cached,
            });
          } catch (e) {
            if (ctl.signal.aborted) return;
            const friendly = explainError(e);
            void appendDiagLog({
              level: 'error',
              scope: 'translate',
              event: 'bg-word-error',
              detail: friendly,
              data: { provider: settings.provider, model: settings.model },
            });
            await recordLastError(friendly, (e as Error)?.message, {
              provider: settings.provider,
              apiKey: settings.apiKey,
              model: settings.model,
              baseUrl: settings.baseUrl,
            });
            postSafe<WordPortOutbound>(port, { type: 'error', message: friendly });
          }
        })();
      });
    } else if (port.name === 'butea-sub-transcribe') {
      const ctl = new AbortController();
      port.onDisconnect.addListener(() => ctl.abort());
      port.onMessage.addListener((msg: TranscribePortInbound) => {
        if (msg.type === 'cancel') {
          ctl.abort();
          return;
        }
        if (msg.type !== 'start') return;

        void (async () => {
          const settings = await getSettings();
          if (!msg.mediaUrl && !msg.pageUrl) {
            postSafe<TranscribePortOutbound>(port, { type: 'error', message: t('errBgMissingMediaUrl') });
            return;
          }

          const lang = msg.language || settings.asr.language || 'auto';

          // Universal Chrome-Web-Store-first routing:
          // Cloud providers never depend on a self-hosted server.
          if (settings.asr.provider === 'deepgram') {
            if (!settings.asr.apiKey.trim()) {
              postSafe<TranscribePortOutbound>(port, {
                type: 'error',
                message: t('errBgDgKeyRequired'),
              });
              return;
            }
            if (msg.mediaUrl && /\.m3u8(\?|$)/i.test(msg.mediaUrl)) {
              const hlsRes = await streamHlsWithDeepgram(msg.mediaUrl, {
                apiKey: settings.asr.apiKey,
                model: settings.asr.model,
                language: lang,
                startSec: msg.startSec ?? 0,
                firstChunkSec: msg.firstChunkSec ?? 21,
                chunkSec: msg.chunkSec ?? 45,
                signal: ctl.signal,
                onChunk: (chunk) => {
                  if (!ctl.signal.aborted) {
                    postSafe<TranscribePortOutbound>(port, { type: 'chunk', ...chunk });
                  }
                },
                onDone: (done) => {
                  if (!ctl.signal.aborted) {
                    postSafe<TranscribePortOutbound>(port, { type: 'done', ...done });
                  }
                },
              });
              if (!hlsRes.ok && !ctl.signal.aborted) {
                if (hlsRes.chunksEmitted === 0) {
                  void appendDiagLog({
                    level: 'warn',
                    scope: 'asr',
                    event: 'dg-hls-fallback-live',
                    detail: hlsRes.error || '',
                  });
                  postSafe<TranscribePortOutbound>(port, {
                    type: 'fallback-live',
                    reason: hlsRes.error || 'dg-hls-failed',
                  });
                } else {
                  postSafe<TranscribePortOutbound>(port, {
                    type: 'error',
                    message: hlsRes.error || t('errBgDgChunkInterrupted'),
                  });
                }
              }
              return;
            }
            if (msg.mediaUrl) {
              try {
                let dgRes: { cues: RawCue[]; language?: string; duration?: number };
                try {
                  dgRes = await transcribeUrlWithDeepgram({
                    apiKey: settings.asr.apiKey,
                    model: settings.asr.model,
                    language: lang,
                    audioUrl: msg.mediaUrl,
                    signal: ctl.signal,
                  });
                } catch {
                  if (ctl.signal.aborted) return;
                  const audioRes = await fetch(msg.mediaUrl, {
                    credentials: 'omit',
                    signal: ctl.signal,
                  });
                  if (!audioRes.ok) throw new Error(`HTTP ${audioRes.status}`);
                  const buf = await audioRes.arrayBuffer();
                  if (buf.byteLength > MAX_DEEPGRAM_UPLOAD_BYTES) {
                    postSafe<TranscribePortOutbound>(port, {
                      type: 'fallback-live',
                      reason: 'media-too-large-for-upload',
                    });
                    return;
                  }
                  dgRes = await transcribeAudioBytesWithDeepgram({
                    apiKey: settings.asr.apiKey,
                    model: settings.asr.model,
                    language: lang,
                    bytes: new Uint8Array(buf),
                    contentType: audioRes.headers.get('content-type') || 'audio/mp4',
                    signal: ctl.signal,
                  });
                }
                if (ctl.signal.aborted) return;
                const dur = dgRes.duration ?? 0;
                postSafe<TranscribePortOutbound>(port, {
                  type: 'chunk',
                  chunkIndex: 0,
                  startSec: 0,
                  endSec: dur,
                  coveredUntilSec: dur,
                  totalDurationSec: dgRes.duration,
                  language: dgRes.language,
                  cues: dgRes.cues,
                });
                postSafe<TranscribePortOutbound>(port, {
                  type: 'done',
                  language: dgRes.language,
                  coveredUntilSec: dur,
                  totalDurationSec: dgRes.duration,
                });
                return;
              } catch (e) {
                if (ctl.signal.aborted) return;
                void appendDiagLog({
                  level: 'warn',
                  scope: 'asr',
                  event: 'dg-direct-fallback-live',
                  detail: (e as Error)?.message || '',
                });
                postSafe<TranscribePortOutbound>(port, {
                  type: 'fallback-live',
                  reason: 'dg-direct-failed',
                });
                return;
              }
            }
            postSafe<TranscribePortOutbound>(port, {
              type: 'fallback-live',
              reason: 'cloud-no-direct-media',
            });
            return;
          }

          if (settings.asr.provider !== 'local-ws') {
            postSafe<TranscribePortOutbound>(port, {
              type: 'fallback-live',
              reason: 'cloud-stream-provider',
            });
            return;
          }

          const wsCandidate = settings.asr.wsUrl || LOCAL_ASR_DEFAULT_WS;
          const origin = deriveAsrHttpOrigin(wsCandidate) || deriveAsrHttpOrigin(LOCAL_ASR_DEFAULT_WS);
          if (!origin) {
            postSafe<TranscribePortOutbound>(port, { type: 'error', message: t('errBgLocalAsrInvalidUrl') });
            return;
          }

          const streamOpts = {
            language: lang,
            startSec: msg.startSec ?? 0,
            firstChunkSec: msg.firstChunkSec ?? 20,
            chunkSec: msg.chunkSec ?? 30,
            signal: ctl.signal,
            onChunk: (chunk: Extract<TranscribePortOutbound, { type: 'chunk' }>) => {
              if (!ctl.signal.aborted) postSafe<TranscribePortOutbound>(port, chunk);
            },
            onDone: (done: Extract<TranscribePortOutbound, { type: 'done' }>) => {
              if (!ctl.signal.aborted) postSafe<TranscribePortOutbound>(port, done);
            },
            onPing: () => {
              if (!ctl.signal.aborted) postSafe<TranscribePortOutbound>(port, { type: 'ping' });
            },
          };

          let lastError = t('errBgNoAudioTrackExtracted');
          const skipDirect =
            Boolean(msg.mediaUrl && msg.pageUrl && failedDirectMediaUrls.has(msg.mediaUrl));
          void appendDiagLog({
            level: 'info',
            scope: 'asr',
            event: 'bg-stream-start',
            detail: msg.pageUrl ? sanitizeUrlForLog(msg.pageUrl) : sanitizeUrlForLog(msg.mediaUrl || ''),
            data: {
              hasMediaUrl: Boolean(msg.mediaUrl),
              hasPageUrl: Boolean(msg.pageUrl),
              skipDirect,
              startSec: msg.startSec ?? 0,
            },
          });

          if (msg.mediaUrl && skipDirect && msg.pageUrl) {
            void appendDiagLog({
              level: 'info',
              scope: 'asr',
              event: 'bg-skip-failed-direct',
              detail: sanitizeUrlForLog(msg.mediaUrl),
            });
            const pageRes = await streamTranscribeUrl(origin, msg.pageUrl, streamOpts);
            if (pageRes.ok || ctl.signal.aborted) return;
            void appendDiagLog({
              level: 'error',
              scope: 'asr',
              event: 'bg-page-stream-error',
              detail: pageRes.error || lastError,
              data: { pageUrl: sanitizeUrlForLog(msg.pageUrl), chunksEmitted: pageRes.chunksEmitted },
            });
            postSafe<TranscribePortOutbound>(port, {
              type: 'error',
              message: pageRes.error || lastError,
            });
            return;
          }

          if (msg.mediaUrl) {
            const directRes = await streamTranscribeUrl(origin, msg.mediaUrl, streamOpts);
            if (directRes.ok || ctl.signal.aborted) return;
            lastError = directRes.error || lastError;
            if (directRes.chunksEmitted > 0) {
              void appendDiagLog({
                level: 'error',
                scope: 'asr',
                event: 'bg-direct-mid-error',
                detail: lastError,
                data: { mediaUrl: sanitizeUrlForLog(msg.mediaUrl), chunksEmitted: directRes.chunksEmitted },
              });
              postSafe<TranscribePortOutbound>(port, { type: 'error', message: lastError });
              return;
            }

            if (msg.pageUrl) {
              if (!/timed out|timeout|name resolution|unable to reach|cannot reach|failed to fetch|network|连不上|無法連線|接続でき|연결할 수 없|ไม่สามารถเชื่อมต่อ|aborted/i.test(lastError)) {
                rememberFailedDirectUrl(msg.mediaUrl);
              }
              void appendDiagLog({
                level: 'warn',
                scope: 'asr',
                event: 'bg-fallback-to-page',
                detail: lastError,
                data: {
                  mediaUrl: sanitizeUrlForLog(msg.mediaUrl),
                  pageUrl: sanitizeUrlForLog(msg.pageUrl),
                },
              });
              const pageRes = await streamTranscribeUrl(origin, msg.pageUrl, streamOpts);
              if (pageRes.ok || ctl.signal.aborted) return;
              lastError = pageRes.error || lastError;
              if (pageRes.chunksEmitted > 0) {
                void appendDiagLog({
                  level: 'error',
                  scope: 'asr',
                  event: 'bg-page-mid-error',
                  detail: lastError,
                  data: { pageUrl: sanitizeUrlForLog(msg.pageUrl), chunksEmitted: pageRes.chunksEmitted },
                });
                postSafe<TranscribePortOutbound>(port, { type: 'error', message: lastError });
                return;
              }
            }

            const isHlsPlaylist = /\.m3u8(\?|$)/i.test(msg.mediaUrl);
            if (!isHlsPlaylist && (directRes.status === 400 || directRes.status === 502)) {
              const upRes = await callUploadTranscribe(origin, msg.mediaUrl, lang);
              if (ctl.signal.aborted) return;
              if (upRes.ok) {
                const dur = upRes.duration ?? 0;
                postSafe<TranscribePortOutbound>(port, {
                  type: 'chunk',
                  chunkIndex: 0,
                  startSec: 0,
                  endSec: dur,
                  coveredUntilSec: dur,
                  totalDurationSec: upRes.duration,
                  language: upRes.language,
                  cues: upRes.cues,
                });
                postSafe<TranscribePortOutbound>(port, {
                  type: 'done',
                  language: upRes.language,
                  coveredUntilSec: dur,
                  totalDurationSec: upRes.duration,
                });
                return;
              }
              lastError = upRes.error;
            }

            void appendDiagLog({
              level: 'error',
              scope: 'asr',
              event: 'bg-stream-failed',
              detail: lastError,
              data: { url: sanitizeUrlForLog(msg.pageUrl || msg.mediaUrl) },
            });
            postSafe<TranscribePortOutbound>(port, { type: 'error', message: lastError });
            return;
          }

          if (msg.pageUrl) {
            const pageRes = await streamTranscribeUrl(origin, msg.pageUrl, streamOpts);
            if (pageRes.ok || ctl.signal.aborted) return;
            void appendDiagLog({
              level: 'error',
              scope: 'asr',
              event: 'bg-page-stream-error',
              detail: pageRes.error || lastError,
              data: { pageUrl: sanitizeUrlForLog(msg.pageUrl), chunksEmitted: pageRes.chunksEmitted },
            });
            postSafe<TranscribePortOutbound>(port, {
              type: 'error',
              message: pageRes.error || lastError,
            });
          }
        })();
      });
    }
  });
});
