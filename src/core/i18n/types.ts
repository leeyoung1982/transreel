export type UiLocale = 'en' | 'zh-CN' | 'zh-TW' | 'ja' | 'ko' | 'th';

export type UiLangSetting = 'auto' | UiLocale;

export const UI_LOCALES: ReadonlyArray<UiLocale> = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'th'];

export const UI_LOCALE_LABELS: Record<UiLocale, string> = {
  en: 'English',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  ja: '日本語',
  ko: '한국어',
  th: 'ภาษาไทย',
};

export const UI_LOCALE_SHORT: Record<UiLocale, string> = {
  en: 'EN',
  'zh-CN': '简中',
  'zh-TW': '繁中',
  ja: 'JA',
  ko: 'KO',
  th: 'TH',
};
