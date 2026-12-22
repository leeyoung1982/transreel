import type { ProviderId } from '@/types/settings';
import type { AsrProviderId } from '@/types/asr';
import type { UiLangSetting, UiLocale } from './types';
import { en, type MessageDict, type MessageKey } from './locales/en';
import { zhCN } from './locales/zh-CN';
import { zhTW } from './locales/zh-TW';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { th } from './locales/th';

export type { UiLangSetting, UiLocale, MessageKey, MessageDict };
export { UI_LOCALES, UI_LOCALE_LABELS, UI_LOCALE_SHORT } from './types';

export const CNY_PER_USD = 7.2;

const DICTS: Record<UiLocale, MessageDict> = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  ja,
  ko,
  th,
};

function readRawBrowserLocale(): string {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function') {
      const ui = chrome.i18n.getUILanguage();
      if (ui) return ui;
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language;
    }
  } catch {
    /* ignore */
  }
  return 'en';
}

export function detectBrowserLocale(raw?: string): UiLocale {
  const norm = (raw || readRawBrowserLocale()).toLowerCase().replace(/_/g, '-');
  if (
    norm.startsWith('zh-tw') ||
    norm.startsWith('zh-hk') ||
    norm.startsWith('zh-mo') ||
    norm.includes('hant')
  ) {
    return 'zh-TW';
  }
  if (norm.startsWith('zh')) return 'zh-CN';
  if (norm.startsWith('ja')) return 'ja';
  if (norm.startsWith('ko')) return 'ko';
  if (norm.startsWith('th')) return 'th';
  return 'en';
}

export function resolveUiLocale(setting: UiLangSetting, raw?: string): UiLocale {
  if (setting && setting !== 'auto' && setting in DICTS) {
    return setting;
  }
  return detectBrowserLocale(raw);
}

export function defaultTargetLang(raw?: string): string {
  const norm = (raw || readRawBrowserLocale()).toLowerCase().replace(/_/g, '-');
  if (
    norm.startsWith('zh-tw') ||
    norm.startsWith('zh-hk') ||
    norm.startsWith('zh-mo') ||
    norm.includes('hant')
  ) {
    return '繁體中文';
  }
  if (norm.startsWith('zh')) return '简体中文';
  if (norm.startsWith('ja')) return '日本語';
  if (norm.startsWith('ko')) return '한국어';
  if (norm.startsWith('th')) return 'ภาษาไทย';
  if (norm.startsWith('es')) return 'Español';
  if (norm.startsWith('fr')) return 'Français';
  if (norm.startsWith('de')) return 'Deutsch';
  if (norm.startsWith('pt')) return 'Português';
  if (norm.startsWith('it')) return 'Italiano';
  if (norm.startsWith('ru')) return 'Русский';
  if (norm.startsWith('vi')) return 'Tiếng Việt';
  if (norm.startsWith('id') || norm.startsWith('in')) return 'Bahasa Indonesia';
  return 'English';
}

export function defaultProviderForLocale(locale: UiLocale): ProviderId {
  return locale === 'zh-CN' ? 'qwen-mt-cn' : 'openai';
}

let activeSetting: UiLangSetting = 'auto';
let activeLocale: UiLocale = detectBrowserLocale();
const listeners = new Set<() => void>();

export function getActiveUiLangSetting(): UiLangSetting {
  return activeSetting;
}

export function getActiveLocale(): UiLocale {
  return activeLocale;
}

export function setActiveUiLang(setting: UiLangSetting): UiLocale {
  const nextSetting: UiLangSetting = setting || 'auto';
  const nextLocale = resolveUiLocale(nextSetting);
  activeSetting = nextSetting;
  if (nextLocale !== activeLocale) {
    activeLocale = nextLocale;
    for (const fn of listeners) fn();
  }
  return nextLocale;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function t(
  key: MessageKey,
  params?: Record<string, string | number>,
  locale?: UiLocale,
): string {
  const dict = DICTS[locale || activeLocale] || en;
  let template = dict[key] ?? en[key] ?? key;
  if (!params) return template;
  for (const [k, v] of Object.entries(params)) {
    template = template.replaceAll(`{${k}}`, String(v));
  }
  return template;
}

export function isCnyLocale(locale?: UiLocale): boolean {
  return (locale || activeLocale) === 'zh-CN';
}

export function formatCost(costCny: number, decimals = 4, locale?: UiLocale): string {
  const safe = Number.isFinite(costCny) ? Math.max(0, costCny) : 0;
  if (isCnyLocale(locale)) {
    return `¥${safe.toFixed(decimals)}`;
  }
  return `$${(safe / CNY_PER_USD).toFixed(decimals)}`;
}

export function formatZeroCost(locale?: UiLocale): string {
  return isCnyLocale(locale) ? '¥0' : '$0';
}

export function getProviderLabel(id: ProviderId, locale?: UiLocale): string {
  switch (id) {
    case 'qwen-mt-cn':
      return t('providerQwenCn', undefined, locale);
    case 'qwen-mt':
      return t('providerQwenBailian', undefined, locale);
    case 'qwen-mt-intl':
      return t('providerQwenIntl', undefined, locale);
    case 'deepseek':
      return 'DeepSeek';
    case 'openai':
      return 'OpenAI';
    case 'gemini':
      return 'Gemini';
    case 'anthropic':
      return 'Claude';
    case 'ollama':
      return t('providerOllama', undefined, locale);
    case 'local-hy':
      return t('providerLocalSelfHosted', undefined, locale);
  }
}

export function getProviderNote(id: ProviderId, locale?: UiLocale): string {
  switch (id) {
    case 'qwen-mt-cn':
      return t('providerQwenCnNote', undefined, locale);
    case 'qwen-mt':
      return t('providerQwenBailianNote', undefined, locale);
    case 'qwen-mt-intl':
      return t('providerQwenIntlNote', undefined, locale);
    case 'deepseek':
      return t('providerDeepseekNote', undefined, locale);
    case 'openai':
      return t('providerOpenaiNote', undefined, locale);
    case 'gemini':
      return t('providerGeminiNote', undefined, locale);
    case 'anthropic':
      return t('providerAnthropicNote', undefined, locale);
    case 'ollama':
      return t('providerOllamaNote', undefined, locale);
    case 'local-hy':
      return t('providerLocalSelfHostedNote', undefined, locale);
  }
}

export function getQwenName(id: string, locale?: UiLocale): string {
  switch (id) {
    case 'qwen-mt-cn':
      return t('providerQwenCnShort', undefined, locale);
    case 'qwen-mt':
      return t('providerQwenBailianShort', undefined, locale);
    case 'qwen-mt-intl':
      return t('providerQwenIntlShort', undefined, locale);
    default:
      return id;
  }
}

export function getAsrPresetLabel(id: AsrProviderId, locale?: UiLocale): string {
  switch (id) {
    case 'deepgram':
      return 'Deepgram Nova-3';
    case 'assemblyai':
      return 'AssemblyAI';
    case 'soniox':
      return 'Soniox Realtime';
    case 'local-ws':
      return t('asrLocalWsLabel', undefined, locale);
  }
}

export function getAsrPresetNote(id: AsrProviderId, locale?: UiLocale): string {
  switch (id) {
    case 'deepgram':
      return t('asrDeepgramNote', undefined, locale);
    case 'assemblyai':
      return t('asrAssemblyAiNote', undefined, locale);
    case 'soniox':
      return t('asrSonioxNote', undefined, locale);
    case 'local-ws':
      return t('asrLocalWsNote', undefined, locale);
  }
}
