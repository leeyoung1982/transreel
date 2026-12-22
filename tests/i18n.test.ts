import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/core/i18n/locales/en';
import { zhCN } from '@/core/i18n/locales/zh-CN';
import { zhTW } from '@/core/i18n/locales/zh-TW';
import { ja } from '@/core/i18n/locales/ja';
import { ko } from '@/core/i18n/locales/ko';
import { th } from '@/core/i18n/locales/th';
import {
  CNY_PER_USD,
  defaultProviderForLocale,
  defaultTargetLang,
  detectBrowserLocale,
  formatCost,
  formatZeroCost,
  setActiveUiLang,
  UI_LOCALE_SHORT,
  UI_LOCALES,
} from '@/core/i18n';
import { QWEN_TARGET, TARGET_LANGS } from '@/types/settings';
import { wordLookupSystemPrompt } from '@/core/translator/prompts';
import { targetLangMatches } from '@/adapters/transport';
import { getSettings, saveSettings, SETTINGS_KEY } from '@/core/storage/settings';
import { priceFor } from '@/core/translator/pricing';
import { SubtitleSessionController } from '@/core/engine/controller';

const LOCALE_DICTS = { en, 'zh-CN': zhCN, 'zh-TW': zhTW, ja, ko, th };

function extractPlaceholders(s: string): string[] {
  return Array.from(s.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]).sort();
}

describe('i18n dictionaries & helpers', () => {
  afterEach(() => {
    setActiveUiLang('auto');
    vi.unstubAllGlobals();
  });

  it('keeps all 6 locale dictionaries non-empty with identical placeholders', () => {
    const enKeys = Object.keys(en) as Array<keyof typeof en>;
    expect(enKeys.length).toBeGreaterThan(200);

    expect(UI_LOCALES.length).toBe(6);
    for (const loc of UI_LOCALES) {
      expect(UI_LOCALE_SHORT[loc].trim().length, `UI_LOCALE_SHORT.${loc} empty`).toBeGreaterThan(0);
    }

    const allowEmpty = new Set(['optOllamaStep1Pre']);
    for (const [name, dict] of Object.entries(LOCALE_DICTS)) {
      expect(Object.keys(dict).sort(), `${name} key set mismatch`).toEqual([...enKeys].sort());
      for (const k of enKeys) {
        const val = dict[k];
        expect(typeof val, `${name}.${k} type`).toBe('string');
        if (!allowEmpty.has(k)) {
          expect(val.trim().length, `${name}.${k} empty`).toBeGreaterThan(0);
        }
        expect(extractPlaceholders(val), `${name}.${k} placeholders`).toEqual(
          extractPlaceholders(en[k]),
        );
      }
    }
  });

  it('detects browser UI locales accurately', () => {
    expect(detectBrowserLocale('zh-CN')).toBe('zh-CN');
    expect(detectBrowserLocale('zh_SG')).toBe('zh-CN');
    expect(detectBrowserLocale('zh-TW')).toBe('zh-TW');
    expect(detectBrowserLocale('zh-HK')).toBe('zh-TW');
    expect(detectBrowserLocale('zh-Hant')).toBe('zh-TW');
    expect(detectBrowserLocale('ja-JP')).toBe('ja');
    expect(detectBrowserLocale('ko-KR')).toBe('ko');
    expect(detectBrowserLocale('th-TH')).toBe('th');
    expect(detectBrowserLocale('es-ES')).toBe('en');
    expect(detectBrowserLocale('en-US')).toBe('en');
  });

  it('maps browser languages to all 14 target languages and default providers', () => {
    expect(defaultTargetLang('th-TH')).toBe('ภาษาไทย');
    expect(defaultTargetLang('es-MX')).toBe('Español');
    expect(defaultTargetLang('fr-FR')).toBe('Français');
    expect(defaultTargetLang('de-DE')).toBe('Deutsch');
    expect(defaultTargetLang('pt-BR')).toBe('Português');
    expect(defaultTargetLang('it-IT')).toBe('Italiano');
    expect(defaultTargetLang('ru-RU')).toBe('Русский');
    expect(defaultTargetLang('vi-VN')).toBe('Tiếng Việt');
    expect(defaultTargetLang('id-ID')).toBe('Bahasa Indonesia');
    expect(defaultTargetLang('zh-TW')).toBe('繁體中文');
    expect(defaultTargetLang('zh-CN')).toBe('简体中文');
    expect(defaultTargetLang('ja')).toBe('日本語');
    expect(defaultTargetLang('ko')).toBe('한국어');
    expect(defaultTargetLang('en-GB')).toBe('English');

    expect(defaultProviderForLocale('zh-CN')).toBe('qwen-mt-cn');
    expect(defaultProviderForLocale('en')).toBe('openai');
    expect(defaultProviderForLocale('th')).toBe('openai');
    expect(defaultProviderForLocale('ja')).toBe('openai');
  });

  it('formats costs in CNY for zh-CN and USD for international locales', () => {
    expect(formatCost(0.72, 4, 'zh-CN')).toBe('¥0.7200');
    expect(formatCost(CNY_PER_USD, 2, 'en')).toBe('$1.00');
    expect(formatCost(CNY_PER_USD, 2, 'th')).toBe('$1.00');
    expect(formatZeroCost('zh-CN')).toBe('¥0');
    expect(formatZeroCost('en')).toBe('$0');
    expect(formatZeroCost('ja')).toBe('$0');
  });

  it('supports all 14 target languages in QWEN_TARGET and targetLangMatches', () => {
    const sampleTags: Record<(typeof TARGET_LANGS)[number], string> = {
      English: 'en-US',
      简体中文: 'zh-Hans',
      繁體中文: 'zh-Hant',
      日本語: 'ja-JP',
      한국어: 'ko-KR',
      ภาษาไทย: 'th-TH',
      Español: 'es-ES',
      Français: 'fr-FR',
      Deutsch: 'de-DE',
      Português: 'pt-BR',
      Italiano: 'it-IT',
      Русский: 'ru-RU',
      'Tiếng Việt': 'vi-VN',
      'Bahasa Indonesia': 'id-ID',
    };
    expect(TARGET_LANGS.length).toBe(14);
    for (const lang of TARGET_LANGS) {
      expect(QWEN_TARGET[lang], `QWEN_TARGET missing ${lang}`).toBeTruthy();
      expect(targetLangMatches(sampleTags[lang], lang), `targetLangMatches failed for ${lang}`).toBe(
        true,
      );
    }
  });

  it('generates localized word lookup labels for each supported target language', () => {
    expect(wordLookupSystemPrompt('简体中文')).toContain('语境义');
    expect(wordLookupSystemPrompt('繁體中文')).toContain('語境義');
    expect(wordLookupSystemPrompt('日本語')).toContain('文脈の意味');
    expect(wordLookupSystemPrompt('한국어')).toContain('문맥 의미');
    expect(wordLookupSystemPrompt('ภาษาไทย')).toContain('ความหมายในบริบท');
    expect(wordLookupSystemPrompt('English')).toContain('In context:');
    expect(wordLookupSystemPrompt('Español')).toContain('Write your explanation in Español.');
  });

  it('applies locale-aware defaults on fresh install while preserving legacy saved config', async () => {
    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => 'th-TH' },
      storage: { local: { get: vi.fn().mockResolvedValue({}) } },
    });
    const freshTh = await getSettings();
    expect(freshTh.uiLang).toBe('auto');
    expect(freshTh.provider).toBe('openai');
    expect(freshTh.targetLang).toBe('ภาษาไทย');

    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => 'zh-CN' },
      storage: { local: { get: vi.fn().mockResolvedValue({}) } },
    });
    const freshZh = await getSettings();
    expect(freshZh.provider).toBe('qwen-mt-cn');
    expect(freshZh.targetLang).toBe('简体中文');

    const legacySaved = {
      provider: 'local-hy',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://10.20.30.40:8081/v1',
      targetLang: '简体中文',
      asr: {
        provider: 'local-ws',
        apiKey: '',
        wsUrl: 'ws://10.20.30.40:8082/ws',
        language: 'auto',
        model: 'whisper-local',
      },
      subtitlePrefs: {
        autoPause: true,
        hoverPause: true,
      },
    };
    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => 'en-US' },
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({ [SETTINGS_KEY]: legacySaved }),
        },
      },
    });
    const migrated = await getSettings();
    expect(migrated.provider).toBe('local-hy');
    expect(migrated.baseUrl).toBe('http://10.20.30.40:8081/v1');
    expect(migrated.asr.wsUrl).toBe('ws://10.20.30.40:8082/ws');
    expect(migrated.targetLang).toBe('简体中文');
    expect(migrated.subtitlePrefs.autoPause).toBe(false);
    expect(migrated.subtitlePrefs.hoverPause).toBe(true);
    expect(migrated.savedLocalUrl).toBe('http://10.20.30.40:8081/v1');
    expect(migrated.savedLocalModel).toBe('hy-mt3-30b-a3b');
    expect(migrated.asr.savedLocalWsUrl).toBe('ws://10.20.30.40:8082/ws');

    // Switching to cloud providers should keep remembered self-hosted endpoints intact
    let store: Record<string, unknown> = { [SETTINGS_KEY]: migrated };
    vi.stubGlobal('chrome', {
      i18n: { getUILanguage: () => 'en-US' },
      storage: {
        local: {
          get: vi.fn(async () => store),
          set: vi.fn(async (next: Record<string, unknown>) => {
            store = { ...store, ...next };
          }),
        },
      },
    });
    await saveSettings({
      provider: 'openai',
      model: 'gpt-5-mini',
      baseUrl: 'https://api.openai.com/v1',
      asr: {
        provider: 'deepgram',
        apiKey: 'dg-test',
        wsUrl: 'wss://api.deepgram.com/v1/listen',
        language: 'auto',
        model: 'nova-3',
      },
    });
    const afterCloud = await getSettings();
    expect(afterCloud.provider).toBe('openai');
    expect(afterCloud.savedLocalUrl).toBe('http://10.20.30.40:8081/v1');
    expect(afterCloud.savedLocalModel).toBe('hy-mt3-30b-a3b');
    expect(afterCloud.asr.provider).toBe('deepgram');
    expect(afterCloud.asr.savedLocalWsUrl).toBe('ws://10.20.30.40:8082/ws');
  });

  it('localizes priceFor local labels and controller officialDualLabel dynamically on locale switch', () => {
    const profile = { provider: 'local-hy' as const, model: 'hy-mt3-30b-a3b', baseUrl: '' };
    expect(priceFor(profile, 'zh-CN').label).toBe('hy-mt3-30b-a3b（本地）');
    expect(priceFor(profile, 'zh-TW').label).toBe('hy-mt3-30b-a3b（本地）');
    expect(priceFor(profile, 'en').label).toBe('hy-mt3-30b-a3b (local)');
    expect(priceFor(profile, 'ja').label).toBe('hy-mt3-30b-a3b（ローカル）');
    expect(priceFor(profile, 'ko').label).toBe('hy-mt3-30b-a3b (로컬)');
    expect(priceFor(profile, 'th').label).toBe('hy-mt3-30b-a3b (ในเครื่อง)');

    const ctl = new SubtitleSessionController('youtube', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: () => {},
      pause: () => {},
      play: () => {},
    });
    ctl.setCues([{ id: 1, startMs: 0, endMs: 1000, original: 'Hi' }], {
      strategy: 'native-dual',
      hasNativeTarget: true,
      sourceLang: 'en',
      targetLang: '简体中文',
    });

    setActiveUiLang('zh-CN');
    expect(ctl.getStatus().modelLabel).toBe('官方双语');
    setActiveUiLang('en');
    expect(ctl.getStatus().modelLabel).toBe('Official Dual');
    setActiveUiLang('th');
    expect(ctl.getStatus().modelLabel).toBe('ซับทางการคู่');
  });
});
