import type { Cue, DisplayMode, Platform, RawCue, SessionStats, TrackInfo, TrackStrategy } from './subtitle';
import type { LastErrorRecord, LastUsedRecord, ProviderProfile, UsageMap } from './settings';
import type { AsrSettings, LiveAsrSession } from './asr';
import type { XVideoMeta } from '@/core/parsers/x-media';
import type { DiagLevel, DiagLogEntry, DiagScope, DiagValue } from '@/core/debug/logger';
import type { UiLocale } from '@/core/i18n/types';

export const MSG_SOURCE_MAIN = 'butea-sub-main';
export const MSG_SOURCE_ISOLATED = 'butea-sub-isolated';

/* ---------- MAIN world -> ISOLATED world ---------- */
export interface YtTrackMetaPayload extends TrackInfo {
  languageCode: string;
  baseUrl: string;
  vssId?: string;
}

export interface NfDiagSummary {
  parseHits: number;
  jsonHits: number;
  manifestsFound: number;
  lastTrackCount: number;
  lastLangs: string[];
  lastKeys: string[];
}

export type MainWorldMessage =
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'YT_TRACKS_META';
      videoId: string;
      title: string;
      tracks: YtTrackMetaPayload[];
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'YT_TIMEDTEXT_CAPTURED';
      url: string;
      videoId: string;
      lang: string;
      kind: string;
      body: string;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'NF_MANIFEST_CAPTURED';
      movieId: string;
      title?: string;
      tracks: TrackInfo[];
      diag?: NfDiagSummary;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'NF_DIAG';
      diag: NfDiagSummary;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'NF_PLAYER_STATE';
      requestId?: string;
      currentTimeMs: number;
      paused: boolean;
      durationMs: number;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'X_VIDEOS_META';
      videos: XVideoMeta[];
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'X_VTT_CAPTURED';
      url: string;
      body: string;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'X_HLS_SUBTITLES';
      url: string;
      body: string;
    }
  | {
      source: typeof MSG_SOURCE_MAIN;
      type: 'X_MEDIA_URL_CAPTURED';
      url: string;
      mediaId: string;
    };

/* ---------- ISOLATED world -> MAIN world ---------- */
export type IsolatedToMainMessage =
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'YT_ACTIVATE_CAPTION';
      lang: string;
      kind?: string;
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'YT_REQUEST_META';
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'NF_SEEK_MS';
      ms: number;
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'NF_PAUSE';
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'NF_PLAY';
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'NF_GET_TIME';
      requestId: string;
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'NF_REQUEST_MANIFEST';
    }
  | {
      source: typeof MSG_SOURCE_ISOLATED;
      type: 'X_REQUEST_META';
    };

/* ---------- Content/UI -> Background runtime.sendMessage ---------- */
export type BgRequest =
  | { type: 'fetch-url'; url: string }
  | { type: 'probe-provider'; profile: ProviderProfile; autoQwen?: boolean }
  | { type: 'probe-local-models'; baseUrl: string }
  | { type: 'probe-local-asr'; wsUrl: string }
  | { type: 'probe-cloud-asr'; asr: AsrSettings }
  | {
      type: 'transcribe-media';
      mediaUrl?: string;
      pageUrl?: string;
      language?: string;
      maxDurationSec?: number;
    }
  | { type: 'swap-models' }
  | { type: 'get-usage' }
  | { type: 'clear-cache' }
  | { type: 'open-options' }
  | { type: 'asr-start'; tabId?: number; streamId?: string; title: string; url: string }
  | { type: 'smart-asr-start'; tabId?: number; title: string; url: string }
  | { type: 'asr-sync-preload' }
  | { type: 'podcast-seek'; tabId: number; ms: number }
  | { type: 'asr-stop' }
  | { type: 'asr-get-session' }
  | { type: 'asr-clear-session' }
  | {
      type: 'log-diag';
      level: DiagLevel;
      scope: DiagScope;
      event: string;
      detail?: string;
      data?: Record<string, DiagValue>;
    }
  | { type: 'get-diag-logs' }
  | { type: 'clear-diag-logs' }
  | { type: 'get-asr-server-logs'; lines?: number };

export interface BgResponseMap {
  'fetch-url': { ok: boolean; text?: string; error?: string; status?: number };
  'probe-provider': { ok: boolean; text: string; provider?: string; status?: number };
  'probe-local-models': { ok: boolean; models: string[]; error?: string };
  'probe-local-asr': {
    ok: boolean;
    status?: string;
    model?: string;
    backend?: string;
    device?: string;
    gpu?: string;
    error?: string;
  };
  'probe-cloud-asr': {
    ok: boolean;
    text: string;
    status?: number;
  };
  'transcribe-media': {
    ok: boolean;
    cues?: RawCue[];
    language?: string;
    duration?: number;
    error?: string;
  };
  'swap-models': { ok: boolean };
  'get-usage': {
    ok: boolean;
    usage: UsageMap;
    lastUsed: LastUsedRecord | null;
    lastError: LastErrorRecord | null;
  };
  'clear-cache': { ok: boolean };
  'open-options': { ok: boolean };
  'asr-start': { ok: boolean; session?: LiveAsrSession; error?: string };
  'smart-asr-start': { ok: boolean; session?: LiveAsrSession; error?: string };
  'asr-sync-preload': { ok: boolean; session: LiveAsrSession };
  'podcast-seek': { ok: boolean };
  'asr-stop': { ok: boolean; session?: LiveAsrSession };
  'asr-get-session': { ok: boolean; session: LiveAsrSession };
  'asr-clear-session': { ok: boolean; session: LiveAsrSession };
  'log-diag': { ok: boolean };
  'get-diag-logs': { ok: boolean; logs: DiagLogEntry[] };
  'clear-diag-logs': { ok: boolean };
  'get-asr-server-logs': { ok: boolean; lines?: string[]; error?: string };
}

/* ---------- Background <-> Offscreen Document ---------- */
export type OffscreenInbound =
  | {
      target: 'offscreen';
      type: 'offscreen-asr-start';
      streamId: string;
      asr: AsrSettings;
      ephemeralToken?: string;
      uiLocale?: UiLocale;
    }
  | {
      target: 'offscreen';
      type: 'offscreen-asr-stop';
    };

export type OffscreenOutbound =
  | { type: 'offscreen-asr-ready' }
  | { type: 'offscreen-asr-transcript'; text: string; isFinal: boolean; timestampMs: number }
  | { type: 'offscreen-asr-level'; active: boolean; rms: number }
  | { type: 'offscreen-asr-error'; message: string }
  | { type: 'offscreen-asr-ended' };

export interface AsrSessionBroadcast {
  type: 'asr-session-updated';
  session: LiveAsrSession;
}

export interface LiveOverlayPayload {
  active: boolean;
  original: string;
  translation: string;
  interim: boolean;
  pending?: boolean;
}

export interface TabTranscriptSnapshot {
  platform: Platform;
  mediaId: string;
  title: string;
  strategy: TrackStrategy;
  hasNativeTarget: boolean;
  displayMode: DisplayMode;
  activeCueIndex: number;
  cues: Cue[];
  canTranscribeMedia: boolean;
  transcribingMedia: boolean;
}

/* ---------- Popup/Commands -> Active Tab Content Script ---------- */
export type TabCommand =
  | { type: 'get-status' }
  | { type: 'get-transcript' }
  | { type: 'seek-cue'; index: number }
  | { type: 'close-inpage-sidebar' }
  | { type: 'set-display-mode'; mode: DisplayMode }
  | { type: 'toggle-sidebar' }
  | { type: 'toggle-autopause' }
  | { type: 'set-strategy'; strategy: 'native-dual' | 'ai' }
  | { type: 'toggle-enabled' }
  | { type: 'trigger-media-asr' }
  | { type: 'live-asr-overlay'; payload: LiveOverlayPayload };

export interface TabCommandResponse {
  ok: boolean;
  status?: SessionStats | null;
  transcript?: TabTranscriptSnapshot | null;
}

/* ---------- Background Ports ---------- */
export interface BatchTranslateItem {
  id: number;
  text: string;
}

export type TranslatePortInbound =
  | {
      type: 'translate-batch';
      batchId: string;
      items: BatchTranslateItem[];
      context?: string[];
      targetLang?: string;
      mediaTitle?: string;
    }
  | { type: 'cancel' };

export type TranslatePortOutbound =
  | {
      type: 'cue';
      batchId: string;
      id: number;
      text: string;
      final?: boolean;
      cached?: boolean;
    }
  | {
      type: 'notice';
      batchId: string;
      text: string;
    }
  | {
      type: 'done';
      batchId: string;
      used: 'primary' | 'fallback';
      modelLabel: string;
      stats: {
        translated: number;
        cached: number;
        cost: number;
        inTok: number;
        outTok: number;
      };
    }
  | {
      type: 'error';
      batchId: string;
      message: string;
    };

export type WordPortInbound =
  | {
      type: 'lookup';
      word: string;
      sentence: string;
      targetLang?: string;
    }
  | { type: 'cancel' };

export type WordPortOutbound =
  | { type: 'delta'; text: string }
  | { type: 'reset' }
  | { type: 'notice'; text: string }
  | {
      type: 'done';
      used: 'primary' | 'fallback';
      model: string;
      modelLabel: string;
      provider: string;
      ms: number;
      cost: number;
      cached: boolean;
    }
  | { type: 'error'; message: string };

export type TranscribePortInbound =
  | {
      type: 'start';
      mediaUrl?: string;
      pageUrl?: string;
      language?: string;
      startSec?: number;
      firstChunkSec?: number;
      chunkSec?: number;
    }
  | { type: 'cancel' };

export type TranscribePortOutbound =
  | {
      type: 'chunk';
      chunkIndex: number;
      startSec: number;
      endSec: number;
      coveredUntilSec: number;
      totalDurationSec?: number;
      language?: string;
      cues: RawCue[];
    }
  | {
      type: 'done';
      language?: string;
      coveredUntilSec: number;
      totalDurationSec?: number;
    }
  | { type: 'ping' }
  | { type: 'fallback-live'; reason: string }
  | { type: 'error'; message: string };
