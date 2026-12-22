import { ASR_PRESETS, type AsrProviderId, type AsrSettings, type LiveAsrSession } from '@/types/asr';
import type { LiveOverlayPayload } from '@/types/messages';
import type { RawCue } from '@/types/subtitle';
import { t } from '@/core/i18n';

export interface AsrConnectionSpec {
  url: string;
  protocols?: string[];
  initMessage?: string;
  closeMessage?: string;
  keepAliveMessage?: string;
}

export type ParsedAsrEvent =
  | { type: 'transcript'; text: string; isFinal: boolean; speechFinal?: boolean }
  | { type: 'error'; message: string }
  | null;

export function buildAsrConnectionSpec(
  asr: AsrSettings,
  ephemeralToken?: string,
): AsrConnectionSpec {
  const lang = asr.language || 'auto';

  switch (asr.provider) {
    case 'deepgram': {
      const model = asr.model || ASR_PRESETS.deepgram.model;
      const params = new URLSearchParams({
        model,
        encoding: 'linear16',
        sample_rate: '16000',
        channels: '1',
        interim_results: 'true',
        punctuate: 'true',
        smart_format: 'true',
        endpointing: '400',
        language: lang === 'auto' ? 'multi' : lang,
      });
      return {
        url: `wss://api.deepgram.com/v1/listen?${params.toString()}`,
        protocols: ['token', asr.apiKey.trim()],
        closeMessage: JSON.stringify({ type: 'CloseStream' }),
        keepAliveMessage: JSON.stringify({ type: 'KeepAlive' }),
      };
    }

    case 'assemblyai': {
      if (!ephemeralToken) {
        throw new Error(t('errAssemblyMissingToken'));
      }
      const params = new URLSearchParams({
        sample_rate: '16000',
        format_turns: 'true',
        token: ephemeralToken,
      });
      const customModel = (asr.model || '').trim();
      if (customModel && customModel !== 'universal-streaming') {
        params.set('speech_model', customModel);
      }
      return {
        url: `wss://streaming.assemblyai.com/v3/ws?${params.toString()}`,
        closeMessage: JSON.stringify({ type: 'Terminate' }),
      };
    }

    case 'soniox': {
      const initPayload: Record<string, unknown> = {
        api_key: asr.apiKey.trim(),
        model: asr.model || ASR_PRESETS.soniox.model,
        audio_format: 'pcm_s16le',
        sample_rate: 16000,
        num_channels: 1,
        enable_endpoint_detection: true,
      };
      if (lang !== 'auto') {
        initPayload.language_hints = [lang];
      }
      return {
        url: asr.wsUrl?.trim() || ASR_PRESETS.soniox.wsUrl,
        initMessage: JSON.stringify(initPayload),
        closeMessage: '',
      };
    }

    case 'local-ws': {
      const url = (asr.wsUrl || ASR_PRESETS['local-ws'].wsUrl).trim();
      if (!/^wss?:\/\//i.test(url)) {
        throw new Error(t('errLocalWsScheme'));
      }
      return {
        url,
        initMessage: JSON.stringify({
          type: 'start',
          sampleRate: 16000,
          channels: 1,
          encoding: 'pcm_s16le',
          language: lang,
        }),
        closeMessage: JSON.stringify({ type: 'stop' }),
      };
    }
  }
}

export function parseAsrServerMessage(provider: AsrProviderId, raw: string): ParsedAsrEvent {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;

  switch (provider) {
    case 'deepgram': {
      if (data.type === 'Error' || typeof data.error === 'string') {
        return {
          type: 'error',
          message: String(data.description || data.error || data.message || t('errDeepgramError')),
        };
      }
      const ch = data.channel as { alternatives?: Array<{ transcript?: string }> } | undefined;
      const text = (ch?.alternatives?.[0]?.transcript || '').trim();
      if (!text) return null;
      return {
        type: 'transcript',
        text,
        isFinal: Boolean(data.is_final),
        speechFinal: Boolean(data.speech_final),
      };
    }

    case 'assemblyai': {
      if (data.type === 'Error' || typeof data.error === 'string') {
        return { type: 'error', message: String(data.error || data.message || t('errAssemblyError')) };
      }
      if (data.type === 'Turn' || typeof data.transcript === 'string') {
        const text = String(data.transcript || '').trim();
        if (!text) return null;
        return {
          type: 'transcript',
          text,
          isFinal: Boolean(data.end_of_turn),
        };
      }
      return null;
    }

    case 'soniox': {
      if (typeof data.error_message === 'string' || typeof data.error === 'string') {
        return {
          type: 'error',
          message: String(data.error_message || data.error || t('errSonioxError')),
        };
      }
      const tokens = data.tokens as Array<{ text?: string; is_final?: boolean }> | undefined;
      if (!Array.isArray(tokens) || !tokens.length) return null;
      let hasEnd = false;
      let allFinal = true;
      let combined = '';
      for (const tok of tokens) {
        const t = tok.text || '';
        if (t === '<end>') {
          hasEnd = true;
          continue;
        }
        if (!tok.is_final) allFinal = false;
        combined += t;
      }
      const text = combined.trim();
      if (!text) return null;
      return {
        type: 'transcript',
        text,
        isFinal: hasEnd || allFinal,
      };
    }

    case 'local-ws': {
      if (data.type === 'error') {
        return { type: 'error', message: String(data.message || t('errLocalAsrError')) };
      }
      if (data.type === 'partial' || data.type === 'final') {
        const text = String(data.text || '').trim();
        if (!text) return null;
        return {
          type: 'transcript',
          text,
          isFinal: data.type === 'final',
        };
      }
      return null;
    }
  }
}

export function deriveAsrHttpOrigin(wsUrl: string): string | null {
  try {
    const u = new URL(wsUrl.trim());
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
    return u.origin;
  } catch {
    return null;
  }
}

export function deriveAsrHealthUrl(wsUrl: string): string | null {
  const origin = deriveAsrHttpOrigin(wsUrl);
  return origin ? `${origin}/health` : null;
}

export function asrSegmentsToRawCues(
  segments: Array<{ start?: number; end?: number; text?: string }>,
): RawCue[] {
  const out: RawCue[] = [];
  for (const seg of segments) {
    const text = String(seg?.text || '').trim();
    if (!text) continue;
    const startSec = Number(seg?.start ?? 0);
    const endSec = Number(seg?.end ?? startSec + 1.5);
    const startMs = Math.max(0, Math.round((Number.isFinite(startSec) ? startSec : 0) * 1000));
    const endMs = Math.max(
      startMs + 250,
      Math.round((Number.isFinite(endSec) ? endSec : startSec + 1.5) * 1000),
    );
    out.push({ startMs, endMs, text });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return out;
}

export function isCapturablePageUrl(url: string | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'chromewebstore.google.com') return false;
  if (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) return false;
  return true;
}

export function explainTabCaptureError(raw: string): string {
  const msg = (raw || '').trim();
  const low = msg.toLowerCase();
  if (low.includes('active stream') || low.includes('already')) {
    return t('errTabAlreadyCapturing');
  }
  if (low.includes('not been invoked') || low.includes('activetab')) {
    return t('errTabPermission');
  }
  if (low.includes('chrome pages cannot be captured')) {
    return t('errChromePageCapture');
  }
  return msg || t('errCaptureFailed');
}

export function formatAsrHudError(raw: string): string {
  const msg = (raw || '').trim();
  const low = msg.toLowerCase();
  if (
    low.includes('temporary failure in name resolution') ||
    low.includes('connection timed out') ||
    low.includes('timed out') ||
    low.includes('timeout') ||
    low.includes('disconnected') ||
    low.includes('interrupted') ||
    low.includes('cannot reach') ||
    low.includes('unable to reach') ||
    low.includes('中断') ||
    low.includes('连不上')
  ) {
    return t('hudNetFluctuation');
  }
  if (
    low.includes('no video could be found') ||
    low.includes('does not contain any stream') ||
    low.includes('no audio') ||
    low.includes('no speech') ||
    low.includes('有效音频')
  ) {
    return t('hudNoAudioTrack');
  }
  if (low.includes('403') || low.includes('forbidden')) {
    return t('hudAudioRestricted');
  }
  if (
    low.includes('failed to resolve') ||
    low.includes('failed to decode') ||
    low.includes('http ')
  ) {
    return t('hudAsrFailedSeeLogs');
  }
  return msg.length > 28 ? `${msg.slice(0, 28)}…` : msg || t('hudAsrUnavailable');
}

export function selectLiveOverlayCaption(session: LiveAsrSession): LiveOverlayPayload {
  if (session.state !== 'capturing') {
    return { active: false, original: '', translation: '', interim: false };
  }
  const interim = (session.interimText || '').trim();
  const interimTrans = (session.interimTranslation || '').trim();

  // Anti-flicker: once we have a finalized sentence, keep it steady instead of flashing
  // raw untranslated interim chunks every 128ms. Only show interim when its translation
  // is ready or before the very first finalized sentence arrives.
  if (session.segments.length > 0) {
    if (interim && interimTrans) {
      return {
        active: true,
        original: interim,
        translation: interimTrans,
        interim: true,
        pending: false,
      };
    }
    const last = session.segments[session.segments.length - 1];
    const trans = (last.translation || '').trim();
    return {
      active: true,
      original: last.original,
      translation: trans,
      interim: false,
      pending: Boolean(last.pending && !trans),
    };
  }
  if (interim) {
    return {
      active: true,
      original: interim,
      translation: interimTrans,
      interim: true,
      pending: !interimTrans,
    };
  }
  return { active: true, original: '', translation: '', interim: false };
}

export function estimateAsrCostCny(provider: AsrProviderId, durationSec: number): number {
  const rate = ASR_PRESETS[provider]?.cnyPerHour ?? 0;
  if (rate <= 0 || durationSec <= 0) return 0;
  return (durationSec / 3600) * rate;
}

export type CoverageRange = [number, number];

export function addCoveredRange(
  ranges: CoverageRange[],
  startSec: number,
  endSec: number,
): CoverageRange[] {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    return ranges;
  }
  const sorted = [...ranges, [startSec, endSec] as CoverageRange].sort((a, b) => a[0] - b[0]);
  const merged: CoverageRange[] = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (!last || s > last[1] + 1.5) {
      merged.push([s, e]);
    } else {
      last[1] = Math.max(last[1], e);
    }
  }
  return merged;
}

export function isTimeCovered(
  ranges: CoverageRange[],
  sec: number,
  lookaheadSec = 0,
): boolean {
  for (const [s, e] of ranges) {
    if (s <= sec + 1.0 && e >= sec + lookaheadSec) return true;
  }
  return false;
}

export function findNextCoveredStart(ranges: CoverageRange[], afterSec: number): number | null {
  let best: number | null = null;
  for (const [s] of ranges) {
    if (s > afterSec && (best === null || s < best)) {
      best = s;
    }
  }
  return best;
}

export function findResumeStartSec(ranges: CoverageRange[], curSec: number): number {
  for (const [s, e] of ranges) {
    if (s <= curSec + 1.0 && e >= curSec) {
      return Math.max(0, Math.floor(e - 1));
    }
  }
  return Math.max(0, Math.floor(curSec - 2));
}

export function shouldRestartAsrForSeek(
  ranges: CoverageRange[],
  activeStream: { startSec: number; frontierSec: number } | null,
  targetSec: number,
): boolean {
  if (isTimeCovered(ranges, targetSec, 0)) return false;
  if (!activeStream) return true;
  return targetSec < activeStream.startSec - 2 || targetSec > activeStream.frontierSec + 15;
}
