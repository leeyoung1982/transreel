import type { RawCue } from '@/types/subtitle';
import { splitOversizedRawCue } from '@/core/parsers/cue-merger';
import { t } from '@/core/i18n';

const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const SENTENCE_END_RE = /[.!?。！？…]$/;
const CLAUSE_PUNCT_RE = /[,;:—–，；、]$/;

function weightedLen(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += CJK_RE.test(ch) ? 2.2 : 1;
  }
  return w;
}

function parseHlsAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

export function parseHlsMasterAudioUrl(m3u8Text: string, baseUrl: string): string | null {
  const candidates: Array<{ url: string; score: number }> = [];
  for (const rawLine of (m3u8Text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = parseHlsAttrs(line.slice('#EXT-X-MEDIA:'.length));
    if (attrs.TYPE !== 'AUDIO' || !attrs.URI) continue;
    try {
      const resolved = new URL(attrs.URI, baseUrl).toString();
      let score = 0;
      if ((attrs.DEFAULT || '').toUpperCase() === 'YES') score += 50;
      if (/\/128000\//.test(resolved)) score += 30;
      else if (/\/64000\//.test(resolved)) score += 15;
      if (/\/mp4a\//i.test(resolved)) score += 10;
      candidates.push({ url: resolved, score });
    } catch {
      /* ignore malformed URI */
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

export interface HlsAudioSegment {
  url: string;
  startSec: number;
  durationSec: number;
}

export interface ParsedHlsAudioPlaylist {
  initUrl?: string;
  segments: HlsAudioSegment[];
  totalDurationSec: number;
}

export function parseHlsAudioPlaylist(
  m3u8Text: string,
  baseUrl: string,
): ParsedHlsAudioPlaylist {
  let initUrl: string | undefined;
  const segments: HlsAudioSegment[] = [];
  let cursor = 0;
  let pendingDur: number | null = null;

  for (const rawLine of (m3u8Text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseHlsAttrs(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        try {
          initUrl = new URL(attrs.URI, baseUrl).toString();
        } catch {
          /* ignore */
        }
      }
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const val = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
      pendingDur = Number.isFinite(val) && val > 0 ? val : 0;
      continue;
    }
    if (line.startsWith('#')) continue;
    try {
      const url = new URL(line, baseUrl).toString();
      const durationSec = pendingDur ?? 3;
      segments.push({ url, startSec: cursor, durationSec });
      cursor += durationSec;
    } catch {
      /* ignore */
    }
    pendingDur = null;
  }

  return { initUrl, segments, totalDurationSec: cursor };
}

interface DeepgramWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
}

interface DeepgramUtterance {
  start?: number;
  end?: number;
  transcript?: string;
  words?: DeepgramWord[];
}

interface DeepgramResponse {
  metadata?: { duration?: number };
  results?: {
    utterances?: DeepgramUtterance[];
    channels?: Array<{
      detected_language?: string;
      alternatives?: Array<{
        transcript?: string;
        words?: DeepgramWord[];
      }>;
    }>;
  };
}

function splitDeepgramWordsIntoCues(
  words: DeepgramWord[],
  maxWeight = 78,
  maxDurSec = 4.8,
): RawCue[] {
  const valid = words
    .map((w) => ({
      text: (w.punctuated_word || w.word || '').trim(),
      start: Number(w.start ?? 0),
      end: Math.max(Number(w.start ?? 0), Number(w.end ?? 0)),
    }))
    .filter((w) => w.text.length > 0 && Number.isFinite(w.start) && Number.isFinite(w.end));
  if (!valid.length) return [];

  const joinWords = (list: typeof valid): string => {
    let out = '';
    for (const w of list) {
      if (!out) {
        out = w.text;
        continue;
      }
      const noSpace = CJK_RE.test(out.slice(-1)) && CJK_RE.test(w.text[0]);
      out += noSpace ? w.text : ` ${w.text}`;
    }
    return out.trim();
  };

  const emit = (buf: typeof valid): RawCue | null => {
    if (!buf.length) return null;
    const text = joinWords(buf);
    if (!text) return null;
    const startMs = Math.max(0, Math.round(buf[0].start * 1000));
    const endMs = Math.max(startMs + 200, Math.round(buf[buf.length - 1].end * 1000));
    return { startMs, endMs, text };
  };

  const out: RawCue[] = [];
  let buf: typeof valid = [];

  for (const w of valid) {
    if (buf.length > 0) {
      const prevText = joinWords(buf);
      const prevEnd = buf[buf.length - 1].end;
      const nextText = joinWords([...buf, w]);
      const pause = w.start - prevEnd;
      const nextDur = w.end - buf[0].start;

      if (SENTENCE_END_RE.test(buf[buf.length - 1].text) && (buf.length >= 2 || weightedLen(prevText) >= 16)) {
        const c = emit(buf);
        if (c) out.push(c);
        buf = [];
      } else if (pause >= 0.45 && weightedLen(prevText) >= 20) {
        const c = emit(buf);
        if (c) out.push(c);
        buf = [];
      } else if (weightedLen(nextText) > maxWeight || nextDur > maxDurSec) {
        const minSplit = Math.max(1, Math.floor(buf.length * 0.55));
        let splitIdx: number | null = null;
        let bestGap = 0;
        for (let i = buf.length - 1; i >= minSplit; i--) {
          if (CLAUSE_PUNCT_RE.test(buf[i - 1].text)) {
            splitIdx = i;
            break;
          }
          const gap = buf[i].start - buf[i - 1].end;
          if (gap >= 0.18 && gap > bestGap) {
            bestGap = gap;
            splitIdx = i;
          }
        }
        if (splitIdx !== null && splitIdx >= 1 && splitIdx < buf.length) {
          const c = emit(buf.slice(0, splitIdx));
          if (c) out.push(c);
          buf = buf.slice(splitIdx);
        } else {
          const c = emit(buf);
          if (c) out.push(c);
          buf = [];
        }
      }
    }
    buf.push(w);
  }
  const tail = emit(buf);
  if (tail) out.push(tail);
  return out;
}

export function parseDeepgramPrerecordedCues(
  json: unknown,
  offsetSec = 0,
): { cues: RawCue[]; language?: string; duration?: number } {
  const data = (json || {}) as DeepgramResponse;
  const language = data.results?.channels?.[0]?.detected_language;
  const duration =
    typeof data.metadata?.duration === 'number' && Number.isFinite(data.metadata.duration)
      ? data.metadata.duration
      : undefined;

  let cues: RawCue[] = [];
  const utterances = data.results?.utterances;
  if (Array.isArray(utterances) && utterances.length > 0) {
    for (const utt of utterances) {
      const text = (utt.transcript || '').trim();
      if (!text) continue;
      const startSec = Number(utt.start ?? 0);
      const endSec = Math.max(startSec + 0.2, Number(utt.end ?? startSec + 1));
      if (
        (weightedLen(text) > 78 || endSec - startSec > 4.8) &&
        Array.isArray(utt.words) &&
        utt.words.length > 0
      ) {
        cues.push(...splitDeepgramWordsIntoCues(utt.words));
      } else {
        const raw: RawCue = {
          startMs: Math.max(0, Math.round(startSec * 1000)),
          endMs: Math.max(Math.round(startSec * 1000) + 200, Math.round(endSec * 1000)),
          text,
        };
        cues.push(...splitOversizedRawCue(raw, 78));
      }
    }
  } else {
    const alt = data.results?.channels?.[0]?.alternatives?.[0];
    if (Array.isArray(alt?.words) && alt.words.length > 0) {
      cues = splitDeepgramWordsIntoCues(alt.words);
    } else if (alt?.transcript?.trim()) {
      const endMs = Math.max(1000, Math.round((duration || 5) * 1000));
      cues = splitOversizedRawCue({ startMs: 0, endMs, text: alt.transcript.trim() }, 78);
    }
  }

  cues.sort((a, b) => a.startMs - b.startMs);

  // X fMP4 .m4s segments preserve native tfdt start timestamps (e.g. 18.065s);
  // only add offsetSec when Deepgram returned 0-based relative timestamps.
  if (offsetSec > 2 && cues.length > 0 && cues[0].startMs / 1000 < offsetSec - 2) {
    const deltaMs = Math.round(offsetSec * 1000);
    cues = cues.map((c) => ({
      startMs: c.startMs + deltaMs,
      endMs: c.endMs + deltaMs,
      text: c.text,
    }));
  }

  return { cues, language, duration };
}

export function buildDeepgramPrerecordedUrl(model?: string, language?: string): string {
  const lang = (language || 'auto').trim();
  const params = new URLSearchParams({
    model: (model || 'nova-3').trim() || 'nova-3',
    smart_format: 'true',
    utterances: 'true',
    punctuate: 'true',
    language: lang === 'auto' ? 'multi' : lang,
  });
  return `https://api.deepgram.com/v1/listen?${params.toString()}`;
}

export async function transcribeUrlWithDeepgram(opts: {
  apiKey: string;
  model?: string;
  language?: string;
  audioUrl: string;
  signal?: AbortSignal;
}): Promise<{ cues: RawCue[]; language?: string; duration?: number }> {
  const res = await fetch(buildDeepgramPrerecordedUrl(opts.model, opts.language), {
    method: 'POST',
    headers: {
      Authorization: `Token ${opts.apiKey.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url: opts.audioUrl }),
    signal: opts.signal,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(t('errDgTranscodeFail', { status: res.status, detail: body.slice(0, 120) }));
  }
  return parseDeepgramPrerecordedCues(await res.json(), 0);
}

export async function transcribeAudioBytesWithDeepgram(opts: {
  apiKey: string;
  model?: string;
  language?: string;
  bytes: Uint8Array;
  contentType: string;
  offsetSec?: number;
  signal?: AbortSignal;
}): Promise<{ cues: RawCue[]; language?: string; duration?: number }> {
  const body = new Blob([opts.bytes as BlobPart], {
    type: opts.contentType || 'audio/mp4',
  });
  const res = await fetch(buildDeepgramPrerecordedUrl(opts.model, opts.language), {
    method: 'POST',
    headers: {
      Authorization: `Token ${opts.apiKey.trim()}`,
      'Content-Type': opts.contentType || 'audio/mp4',
    },
    body,
    signal: opts.signal,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(t('errDgTranscodeFail', { status: res.status, detail: txt.slice(0, 120) }));
  }
  return parseDeepgramPrerecordedCues(await res.json(), opts.offsetSec || 0);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function streamHlsWithDeepgram(
  m3u8Url: string,
  opts: {
    apiKey: string;
    model?: string;
    language?: string;
    startSec?: number;
    firstChunkSec?: number;
    chunkSec?: number;
    signal: AbortSignal;
    onChunk: (chunk: {
      chunkIndex: number;
      startSec: number;
      endSec: number;
      coveredUntilSec: number;
      totalDurationSec?: number;
      language?: string;
      cues: RawCue[];
    }) => void;
    onDone: (done: {
      language?: string;
      coveredUntilSec: number;
      totalDurationSec?: number;
    }) => void;
  },
): Promise<{ ok: boolean; chunksEmitted: number; error?: string }> {
  let chunksEmitted = 0;
  let lastLang: string | undefined;
  let lastCovered = opts.startSec ?? 0;

  try {
    let playlistUrl = m3u8Url;
    const manifestRes = await fetch(playlistUrl, { credentials: 'omit', signal: opts.signal });
    if (!manifestRes.ok) {
      return { ok: false, chunksEmitted, error: t('errDgManifestFail', { status: manifestRes.status }) };
    }
    let playlistText = await manifestRes.text();

    if (playlistText.includes('TYPE=AUDIO') && !playlistText.includes('#EXTINF:')) {
      const audioUrl = parseHlsMasterAudioUrl(playlistText, playlistUrl);
      if (!audioUrl) {
        return { ok: false, chunksEmitted, error: t('errDgNoAudioInHls') };
      }
      playlistUrl = audioUrl;
      const audioRes = await fetch(playlistUrl, { credentials: 'omit', signal: opts.signal });
      if (!audioRes.ok) {
        return { ok: false, chunksEmitted, error: t('errDgAudioListFail', { status: audioRes.status }) };
      }
      playlistText = await audioRes.text();
    }

    const parsed = parseHlsAudioPlaylist(playlistText, playlistUrl);
    if (!parsed.segments.length) {
      return { ok: false, chunksEmitted, error: t('errDgAudioListEmpty') };
    }

    let initBytes: Uint8Array | null = null;
    if (parsed.initUrl) {
      const initRes = await fetch(parsed.initUrl, { credentials: 'omit', signal: opts.signal });
      if (!initRes.ok) {
        return { ok: false, chunksEmitted, error: t('errDgInitSegFail', { status: initRes.status }) };
      }
      initBytes = new Uint8Array(await initRes.arrayBuffer());
    }

    const startReq = Math.max(0, opts.startSec ?? 0);
    let idx = parsed.segments.findIndex((s) => s.startSec + s.durationSec > startReq);
    if (idx < 0) idx = 0;

    const firstSec = opts.firstChunkSec ?? 21;
    const nextSec = opts.chunkSec ?? 45;

    while (idx < parsed.segments.length) {
      if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };

      const targetDur = chunksEmitted === 0 ? firstSec : nextSec;
      const group: HlsAudioSegment[] = [];
      let groupDur = 0;
      while (idx < parsed.segments.length && (groupDur < targetDur || group.length === 0)) {
        const seg = parsed.segments[idx++];
        group.push(seg);
        groupDur += seg.durationSec;
      }

      const chunkStartSec = group[0].startSec;
      const chunkEndSec = group[group.length - 1].startSec + group[group.length - 1].durationSec;
      const segBuffers = await Promise.all(
        group.map(async (seg) => {
          const r = await fetch(seg.url, { credentials: 'omit', signal: opts.signal });
          if (!r.ok) throw new Error(t('errDgSegFail', { status: r.status }));
          return new Uint8Array(await r.arrayBuffer());
        }),
      );
      if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };

      const combined = concatBytes(initBytes ? [initBytes, ...segBuffers] : segBuffers);
      const dgRes = await transcribeAudioBytesWithDeepgram({
        apiKey: opts.apiKey,
        model: opts.model,
        language: opts.language,
        bytes: combined,
        contentType: 'audio/mp4',
        offsetSec: chunkStartSec,
        signal: opts.signal,
      });
      if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };

      if (dgRes.language) lastLang = dgRes.language;
      lastCovered = chunkEndSec;
      const chunkIndex = chunksEmitted++;
      opts.onChunk({
        chunkIndex,
        startSec: round3(chunkStartSec),
        endSec: round3(chunkEndSec),
        coveredUntilSec: round3(chunkEndSec),
        totalDurationSec: round3(parsed.totalDurationSec),
        language: lastLang,
        cues: dgRes.cues,
      });
    }

    opts.onDone({
      language: lastLang,
      coveredUntilSec: round3(lastCovered),
      totalDurationSec: round3(parsed.totalDurationSec),
    });
    return { ok: true, chunksEmitted };
  } catch (e) {
    if (opts.signal.aborted) return { ok: false, chunksEmitted, error: 'aborted' };
    return { ok: false, chunksEmitted, error: (e as Error)?.message || t('errDgChunkFail') };
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
