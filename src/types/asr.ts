export type AsrProviderId = 'deepgram' | 'assemblyai' | 'soniox' | 'local-ws';

export interface AsrPreset {
  id: AsrProviderId;
  label: string;
  model: string;
  wsUrl: string;
  kind: 'cloud' | 'local';
  note: string;
  keyUrl?: string;
  /** Approximate CNY cost per hour of streaming audio (0 for local). */
  cnyPerHour: number;
}

export interface AsrSettings {
  provider: AsrProviderId;
  apiKey: string;
  wsUrl: string;
  language: string;
  model: string;
  savedLocalWsUrl?: string;
}

export type LiveAsrState = 'idle' | 'starting' | 'loading' | 'capturing' | 'stopping';

export interface LiveSegment {
  id: number;
  startMs: number;
  endMs?: number;
  original: string;
  translation?: string;
  pending?: boolean;
}

export interface LiveAsrSession {
  state: LiveAsrState;
  tabId: number | null;
  tabTitle: string;
  tabUrl: string;
  provider: AsrProviderId;
  startedAt: number;
  durationSec: number;
  interimText: string;
  interimTranslation: string;
  audioActive: boolean;
  segments: LiveSegment[];
  asrCostCny: number;
  mtCostCny: number;
  modelLabel: string;
  used: 'primary' | 'fallback';
  mode?: 'live' | 'preload';
  activeIndex?: number;
  audioUrl?: string;
  error?: string;
}

export const LOCAL_ASR_DEFAULT_WS = 'ws://127.0.0.1:8082/ws';

export const ASR_PRESETS: Record<AsrProviderId, AsrPreset> = {
  deepgram: {
    id: 'deepgram',
    label: 'Deepgram Nova-3',
    model: 'nova-3',
    wsUrl: 'wss://api.deepgram.com/v1/listen',
    kind: 'cloud',
    note: 'Recommended · <300ms latency',
    keyUrl: 'https://console.deepgram.com/',
    cnyPerHour: 2.2,
  },
  assemblyai: {
    id: 'assemblyai',
    label: 'AssemblyAI',
    model: 'universal-streaming',
    wsUrl: 'wss://streaming.assemblyai.com/v3/ws',
    kind: 'cloud',
    note: 'Low cost · ~$0.15/hr',
    keyUrl: 'https://www.assemblyai.com/app/api-keys',
    cnyPerHour: 1.1,
  },
  soniox: {
    id: 'soniox',
    label: 'Soniox Realtime',
    model: 'stt-rt-preview',
    wsUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    kind: 'cloud',
    note: 'Accurate code-switching',
    keyUrl: 'https://console.soniox.com/',
    cnyPerHour: 1.8,
  },
  'local-ws': {
    id: 'local-ws',
    label: 'Self-Hosted ASR (WebSocket)',
    model: 'whisper-local',
    wsUrl: LOCAL_ASR_DEFAULT_WS,
    kind: 'local',
    note: '$0 · WebSocket direct',
    cnyPerHour: 0,
  },
};

export const ASR_LANG_OPTIONS = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
  { value: 'th', label: 'ภาษาไทย' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'pt', label: 'Português' },
  { value: 'it', label: 'Italiano' },
  { value: 'ru', label: 'Русский' },
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'id', label: 'Bahasa Indonesia' },
] as const;

export const DEFAULT_ASR_SETTINGS: AsrSettings = {
  provider: 'deepgram',
  apiKey: '',
  wsUrl: ASR_PRESETS.deepgram.wsUrl,
  language: 'auto',
  model: ASR_PRESETS.deepgram.model,
};

export function createIdleLiveSession(provider: AsrProviderId = 'deepgram'): LiveAsrSession {
  return {
    state: 'idle',
    tabId: null,
    tabTitle: '',
    tabUrl: '',
    provider,
    startedAt: 0,
    durationSec: 0,
    interimText: '',
    interimTranslation: '',
    audioActive: false,
    segments: [],
    asrCostCny: 0,
    mtCostCny: 0,
    modelLabel: '',
    used: 'primary',
  };
}
