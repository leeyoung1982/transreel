export type Platform = 'youtube' | 'netflix' | 'x';

/** Phase 2 seam: 'track' covers YouTube/Netflix captions; 'live-stream' is reserved for tabCapture + ASR podcasts. */
export type SubtitleSource = 'track' | 'live-stream';

export type DisplayMode = 'bilingual' | 'translation' | 'original' | 'off';

export type TrackStrategy = 'native-dual' | 'ai' | 'passthrough';

export interface RawCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface Cue {
  id: number;
  startMs: number;
  endMs: number;
  original: string;
  translation?: string;
  nativeTranslation?: string;
  pending?: boolean;
}

export interface TrackInfo {
  id: string;
  lang: string;
  label: string;
  isAsr?: boolean;
  isForced?: boolean;
  isCC?: boolean;
  url?: string;
  urls?: string[];
  format?: 'json3' | 'xml' | 'ttml' | 'webvtt';
}

export interface SessionStats {
  platform: Platform;
  mediaId: string;
  title: string;
  strategy: TrackStrategy;
  hasNativeTarget: boolean;
  active: boolean;
  sourceLang: string;
  targetLang: string;
  totalCues: number;
  translatedCount: number;
  cachedCount: number;
  costCny: number;
  modelLabel: string;
  used: 'primary' | 'fallback' | 'native';
  statusText?: string;
  error?: string;
  canTranscribeMedia?: boolean;
  transcribingMedia?: boolean;
}

export interface WordLookupState {
  word: string;
  sentence: string;
  anchorRect: { left: number; top: number; right: number; bottom: number };
  text: string;
  loading: boolean;
  error?: string;
  modelLabel?: string;
  used?: 'primary' | 'fallback';
  ms?: number;
  costCny?: number;
  cached?: boolean;
}

export interface MediaPlaybackState {
  currentTimeMs: number;
  paused: boolean;
  durationMs: number;
}

/**
 * Clean abstraction for platform adapters (Phase 1: YouTube/Netflix track adapters;
 * Phase 2: Podcast transcript / tabCapture live-stream adapters).
 */
export interface MediaAdapter {
  readonly platform: Platform;
  readonly source: SubtitleSource;
  start(): void;
  dispose(): void;
  getPlaybackState(): MediaPlaybackState;
  seekToMs(ms: number): void;
  pause(): void;
  play(): void;
  setStrategy(strategy: 'native-dual' | 'ai'): Promise<void>;
  setDisplayMode(mode: DisplayMode): void;
  toggleSidebar(): void;
  toggleAutoPause(): void;
  getStatus(): SessionStats | null;
}
