import type { DisplayMode } from './subtitle';
import { DEFAULT_ASR_SETTINGS, type AsrSettings } from './asr';
import type { UiLangSetting } from '@/core/i18n/types';

export type ProviderId =
  | 'qwen-mt-cn'
  | 'qwen-mt'
  | 'qwen-mt-intl'
  | 'deepseek'
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'ollama'
  | 'local-hy';

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  model: string;
  url: string;
  kind: 'mt' | 'llm' | 'local';
  note: string;
}

export interface SubtitlePrefs {
  displayMode: DisplayMode;
  preferNativeDual: boolean;
  fontSize: number;
  bgOpacity: number;
  hoverPause: boolean;
  autoPause: boolean;
  blurOriginal: boolean;
  blurTranslation: boolean;
  shortcutsEnabled: boolean;
  sidebarOpenByDefault: boolean;
  bottomOffsetPct: number;
  showTimeline: boolean;
}

export interface Settings {
  uiLang: UiLangSetting;
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
  targetLang: string;
  fallbackEnabled: boolean;
  fallbackProvider: ProviderId;
  fallbackApiKey: string;
  fallbackModel: string;
  fallbackBaseUrl: string;
  subtitlePrefs: SubtitlePrefs;
  asr: AsrSettings;
  savedLocalUrl?: string;
  savedLocalModel?: string;
}

export interface ProviderProfile {
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface UsageDay {
  cost: number;
  inTok: number;
  outTok: number;
  calls: number;
}

export type UsageMap = Record<string, UsageDay>;

export interface LastUsedRecord {
  label: string;
  model: string;
  provider: ProviderId;
  used: 'primary' | 'fallback';
  at: number;
}

export interface LastErrorRecord {
  message: string;
  detail?: string;
  model?: string;
  baseUrl?: string;
  at: number;
}

export const LOCAL_SERVER_DEFAULT_URL = 'http://127.0.0.1:8081/v1';

export const PRESETS: Record<ProviderId, ProviderPreset> = {
  'qwen-mt-cn': {
    id: 'qwen-mt-cn',
    label: 'Qwen-MT (Qianwen AI)',
    model: 'qwen-mt-flash',
    url: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    kind: 'mt',
    note: 'Recommended · Fast & low cost',
  },
  'qwen-mt': {
    id: 'qwen-mt',
    label: 'Qwen-MT (Aliyun Bailian)',
    model: 'qwen-mt-flash',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    kind: 'mt',
    note: 'Beijing region',
  },
  'qwen-mt-intl': {
    id: 'qwen-mt-intl',
    label: 'Qwen-MT (QwenCloud Global)',
    model: 'qwen-mt-flash',
    url: 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1',
    kind: 'mt',
    note: 'Global endpoint',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    model: 'deepseek-chat',
    url: 'https://api.deepseek.com/v1',
    kind: 'llm',
    note: 'Natural spoken tone',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    model: 'gpt-5-mini',
    url: 'https://api.openai.com/v1',
    kind: 'llm',
    note: 'Balanced',
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    model: 'gemini-3-flash',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    kind: 'llm',
    note: 'Fast multilingual',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude',
    model: 'claude-haiku-4-5',
    url: 'https://api.anthropic.com',
    kind: 'llm',
    note: 'Nuanced phrasing',
  },
  ollama: {
    id: 'ollama',
    label: 'Local Ollama',
    model: 'qwen3:8b',
    url: 'http://localhost:11434/v1',
    kind: 'local',
    note: 'No API key needed',
  },
  'local-hy': {
    id: 'local-hy',
    label: 'Self-Hosted Server',
    model: 'local-model',
    url: LOCAL_SERVER_DEFAULT_URL,
    kind: 'local',
    note: 'Free · Private endpoint',
  },
};

export const QWEN_NAMES: Record<string, string> = {
  'qwen-mt-cn': 'Qianwen AI',
  'qwen-mt': 'Aliyun Bailian',
  'qwen-mt-intl': 'QwenCloud Global',
};

export const QWEN_TARGET: Record<string, string> = {
  English: 'English',
  简体中文: 'Chinese',
  繁體中文: 'Traditional Chinese',
  日本語: 'Japanese',
  한국어: 'Korean',
  ภาษาไทย: 'Thai',
  Español: 'Spanish',
  Français: 'French',
  Deutsch: 'German',
  Português: 'Portuguese',
  Italiano: 'Italian',
  Русский: 'Russian',
  'Tiếng Việt': 'Vietnamese',
  'Bahasa Indonesia': 'Indonesian',
};

export const TARGET_LANGS = [
  'English',
  '简体中文',
  '繁體中文',
  '日本語',
  '한국어',
  'ภาษาไทย',
  'Español',
  'Français',
  'Deutsch',
  'Português',
  'Italiano',
  'Русский',
  'Tiếng Việt',
  'Bahasa Indonesia',
] as const;

export const DEFAULT_SUBTITLE_PREFS: SubtitlePrefs = {
  displayMode: 'bilingual',
  preferNativeDual: true,
  fontSize: 22,
  bgOpacity: 0.72,
  hoverPause: true,
  autoPause: false,
  blurOriginal: false,
  blurTranslation: false,
  shortcutsEnabled: true,
  sidebarOpenByDefault: false,
  bottomOffsetPct: 8,
  showTimeline: true,
};

export const DEFAULT_SETTINGS: Settings = {
  uiLang: 'auto',
  provider: 'openai',
  apiKey: '',
  model: 'gpt-5-mini',
  baseUrl: 'https://api.openai.com/v1',
  targetLang: 'English',
  fallbackEnabled: false,
  fallbackProvider: 'gemini',
  fallbackApiKey: '',
  fallbackModel: 'gemini-3-flash',
  fallbackBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  subtitlePrefs: DEFAULT_SUBTITLE_PREFS,
  asr: DEFAULT_ASR_SETTINGS,
};
