import { DEFAULT_ASR_SETTINGS } from '@/types/asr';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SUBTITLE_PREFS,
  PRESETS,
  type Settings,
  type SubtitlePrefs,
} from '@/types/settings';
import { fixBaseUrl } from '@/core/translator/providers';
import {
  defaultProviderForLocale,
  defaultTargetLang,
  resolveUiLocale,
  setActiveUiLang,
  UI_LOCALES,
  type UiLangSetting,
} from '@/core/i18n';

export const SETTINGS_KEY = 'butea_sub_settings';

function normalizeUiLang(raw: unknown): UiLangSetting {
  if (typeof raw === 'string' && (raw === 'auto' || (UI_LOCALES as ReadonlyArray<string>).includes(raw))) {
    return raw as UiLangSetting;
  }
  return 'auto';
}

function applyRememberedLocal(s: Settings): Settings {
  let savedLocalUrl = s.savedLocalUrl;
  let savedLocalModel = s.savedLocalModel;
  if (s.provider === 'local-hy' && s.baseUrl) {
    savedLocalUrl = fixBaseUrl(s.baseUrl);
    if (s.model && s.model !== 'local-model') savedLocalModel = s.model;
  } else if (!savedLocalUrl && s.fallbackProvider === 'local-hy' && s.fallbackBaseUrl) {
    savedLocalUrl = fixBaseUrl(s.fallbackBaseUrl);
  }
  let savedLocalWsUrl = s.asr.savedLocalWsUrl;
  if (s.asr.provider === 'local-ws' && /^wss?:\/\//i.test(s.asr.wsUrl || '')) {
    savedLocalWsUrl = s.asr.wsUrl;
  }
  return {
    ...s,
    ...(savedLocalUrl ? { savedLocalUrl } : {}),
    ...(savedLocalModel ? { savedLocalModel } : {}),
    asr: {
      ...s.asr,
      ...(savedLocalWsUrl ? { savedLocalWsUrl } : {}),
    },
  };
}

export async function getSettings(): Promise<Settings> {
  let raw: Partial<Settings> = {};
  try {
    const data = await chrome.storage.local.get(SETTINGS_KEY);
    raw = (data[SETTINGS_KEY] || {}) as Partial<Settings>;
  } catch {
    raw = {};
  }

  const uiLang = normalizeUiLang(raw.uiLang);
  const effectiveLocale = resolveUiLocale(uiLang);

  const defaultProvider = defaultProviderForLocale(effectiveLocale);
  const defaultPreset = PRESETS[defaultProvider];
  const defaultFbProvider = effectiveLocale === 'zh-CN' ? 'qwen-mt-cn' : 'gemini';
  const defaultFbPreset = PRESETS[defaultFbProvider];

  const subtitlePrefs: SubtitlePrefs = {
    ...DEFAULT_SUBTITLE_PREFS,
    ...(raw.subtitlePrefs || {}),
    // 精听逐句暂停本期已下线，强制归零避免历史持久化配置残留触发暂停
    autoPause: false,
  };
  const asr = {
    ...DEFAULT_ASR_SETTINGS,
    ...(raw.asr || {}),
  };

  const hasProvider = typeof raw.provider === 'string' && raw.provider.length > 0;
  const s: Settings = {
    ...DEFAULT_SETTINGS,
    ...raw,
    uiLang,
    provider: hasProvider ? raw.provider! : defaultProvider,
    model: hasProvider ? (raw.model ?? defaultPreset.model) : defaultPreset.model,
    baseUrl: hasProvider ? (raw.baseUrl ?? defaultPreset.url) : defaultPreset.url,
    targetLang: typeof raw.targetLang === 'string' && raw.targetLang ? raw.targetLang : defaultTargetLang(),
    fallbackProvider: raw.fallbackProvider || defaultFbProvider,
    fallbackModel: raw.fallbackModel ?? defaultFbPreset.model,
    fallbackBaseUrl: raw.fallbackBaseUrl ?? defaultFbPreset.url,
    subtitlePrefs,
    asr,
  };
  if (s.baseUrl) s.baseUrl = fixBaseUrl(s.baseUrl);
  if (s.fallbackBaseUrl) s.fallbackBaseUrl = fixBaseUrl(s.fallbackBaseUrl);
  const remembered = applyRememberedLocal(s);
  setActiveUiLang(remembered.uiLang);
  return remembered;
}

export async function saveSettings(partial: Partial<Settings>): Promise<Settings> {
  const current = await getSettings();
  const next: Settings = {
    ...current,
    ...partial,
    uiLang: partial.uiLang !== undefined ? normalizeUiLang(partial.uiLang) : current.uiLang,
    subtitlePrefs: {
      ...current.subtitlePrefs,
      ...(partial.subtitlePrefs || {}),
      autoPause: false,
    },
    asr: {
      ...current.asr,
      ...(partial.asr || {}),
    },
  };
  if (next.baseUrl) next.baseUrl = fixBaseUrl(next.baseUrl);
  if (next.fallbackBaseUrl) next.fallbackBaseUrl = fixBaseUrl(next.fallbackBaseUrl);
  const remembered = applyRememberedLocal(next);
  setActiveUiLang(remembered.uiLang);
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: remembered });
  } catch {
    /* ignore when extension context is invalidated */
  }
  return remembered;
}

export async function updateSubtitlePrefs(
  patch: Partial<SubtitlePrefs>,
): Promise<SubtitlePrefs> {
  const next = await saveSettings({ subtitlePrefs: patch as SubtitlePrefs });
  return next.subtitlePrefs;
}
