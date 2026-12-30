import { useEffect, useRef, useState } from 'react';
import {
  ASR_LANG_OPTIONS,
  ASR_PRESETS,
  LOCAL_ASR_DEFAULT_WS,
  type AsrProviderId,
} from '@/types/asr';
import {
  DEFAULT_SETTINGS,
  PRESETS,
  QWEN_NAMES,
  TARGET_LANGS,
  type LastErrorRecord,
  type LastUsedRecord,
  type ProviderId,
  type Settings,
  type UsageMap,
} from '@/types/settings';
import type { DisplayMode } from '@/types/subtitle';
import { getSettings, saveSettings } from '@/core/storage/settings';
import { hasOriginPermission, requestOriginPermission } from '@/core/storage/host-permissions';
import {
  fixBaseUrl,
  inferQwenProviderByUrl,
  isKnownQwenUrl,
  isLocalProvider,
  pathOfProvider,
} from '@/core/translator/providers';
import { sendBg } from '@/adapters/transport';
import { formatDiagLogs, type DiagLogEntry } from '@/core/debug/logger';
import { priceFor } from '@/core/translator/pricing';
import {
  getAsrPresetLabel,
  getAsrPresetNote,
  getProviderLabel,
  getQwenName,
  setActiveUiLang,
  UI_LOCALE_LABELS,
  UI_LOCALE_SHORT,
  UI_LOCALES,
  type MessageKey,
  type UiLangSetting,
} from '@/core/i18n';
import { useI18n } from '@/core/i18n/useI18n';
import { GlobeIcon } from '@/ui/components/Icons';

type UiStatus =
  | { kind: 'idle' }
  | { kind: 'i18n'; ok?: boolean; prefix?: string; key: MessageKey; params?: Record<string, string | number> }
  | { kind: 'qwen-ok'; provider: ProviderId }
  | { kind: 'cloud-asr-ok'; provider: AsrProviderId; model: string }
  | { kind: 'raw'; ok?: boolean; text: string };

const IDLE_STATUS: UiStatus = { kind: 'idle' };

const ALL_PROVIDERS: ProviderId[] = [
  'qwen-mt-cn',
  'qwen-mt',
  'qwen-mt-intl',
  'deepseek',
  'openai',
  'gemini',
  'anthropic',
  'local-hy',
  'ollama',
];

const MT_CHIP_IDS: ProviderId[] = ['qwen-mt', 'qwen-mt-cn', 'qwen-mt-intl'];

const LLM_CHIPS: Array<{ id: ProviderId; label: string }> = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'anthropic', label: 'Claude' },
];

const KEY_LINKS: Partial<Record<ProviderId, string>> = {
  'qwen-mt': 'https://bailian.console.aliyun.com/',
  'qwen-mt-cn': 'https://platform.qianwenai.com/',
  'qwen-mt-intl': 'https://www.qwencloud.com/',
  openai: 'https://platform.openai.com/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  gemini: 'https://aistudio.google.com/app/apikey',
};

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');

export function App() {
  const { locale, t, formatCost, formatZeroCost } = useI18n();
  const [form, setForm] = useState<Settings | null>(null);
  const [connState, setConnState] = useState<'idle' | 'testing' | 'ok' | 'err'>('idle');
  const [testStatus, setTestStatus] = useState<UiStatus>(IDLE_STATUS);
  const [fbStatus, setFbStatus] = useState<UiStatus>(IDLE_STATUS);
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [localStatus, setLocalStatus] = useState<UiStatus>(IDLE_STATUS);
  const [localAsrStatus, setLocalAsrStatus] = useState<UiStatus>(IDLE_STATUS);
  const [cloudAsrStatus, setCloudAsrStatus] = useState<UiStatus>(IDLE_STATUS);
  const [showLocalHelp, setShowLocalHelp] = useState(false);
  const [usage, setUsage] = useState<UsageMap>({});
  const [lastUsed, setLastUsed] = useState<LastUsedRecord | null>(null);
  const [lastError, setLastError] = useState<LastErrorRecord | null>(null);
  const [diagLogs, setDiagLogs] = useState<DiagLogEntry[]>([]);
  const [serverLogs, setServerLogs] = useState<string[]>([]);
  const [serverLogErr, setServerLogErr] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [toastKey, setToastKey] = useState<MessageKey | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const lastLlmRef = useRef<ProviderId>('openai');
  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const renderStatus = (st: UiStatus): { ok?: boolean; text: string } => {
    switch (st.kind) {
      case 'idle':
        return { text: '' };
      case 'i18n':
        return { ok: st.ok, text: `${st.prefix || ''}${t(st.key, st.params)}` };
      case 'qwen-ok':
        return {
          ok: true,
          text: `✓ ${t('errConnOkProvider', { provider: getQwenName(st.provider, locale) })}`,
        };
      case 'cloud-asr-ok':
        if (st.provider === 'assemblyai') {
          return { ok: true, text: `✓ ${t('errBgAaiConnected')}` };
        }
        if (st.provider === 'soniox') {
          return { ok: true, text: `✓ ${t('errBgSonioxConnected', { model: st.model })}` };
        }
        return { ok: true, text: `✓ ${t('errBgDgConnected', { model: st.model })}` };
      case 'raw':
        return { ok: st.ok, text: st.text };
    }
  };

  const showToast = (key: MessageKey) => {
    setToastKey(key);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastKey(null), 2200);
  };

  const persist = async (next: Settings, hint = true): Promise<Settings> => {
    const saved = await saveSettings({
      ...next,
      apiKey: (next.apiKey || '').trim(),
      model: (next.model || '').trim(),
      baseUrl: fixBaseUrl(next.baseUrl),
      fallbackApiKey: (next.fallbackApiKey || '').trim(),
      fallbackModel: (next.fallbackModel || '').trim(),
      fallbackBaseUrl: fixBaseUrl(next.fallbackBaseUrl),
    });
    if (hint) setSavedAt(Date.now());
    return saved;
  };

  const schedulePersist = (next: Settings, delay = 450) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void persist(next, true);
    }, delay);
  };

  const detectLocal = async (
    baseUrl: string,
    currentModel: string,
    showHelpOnFail = false,
    userInitiated = false,
  ) => {
    const normalizedUrl = fixBaseUrl(baseUrl);
    if (userInitiated) {
      const granted = await requestOriginPermission(normalizedUrl);
      if (!granted) {
        setLocalModels([]);
        setLocalStatus({ kind: 'i18n', ok: false, key: 'errHostPermissionDenied' });
        return;
      }
    } else {
      const allowed = await hasOriginPermission(normalizedUrl);
      if (!allowed) {
        setLocalModels([]);
        setLocalStatus({ kind: 'i18n', key: 'optGrantHostHint' });
        return;
      }
    }
    setLocalStatus({ kind: 'i18n', key: 'optDetecting' });
    const res = await sendBg({ type: 'probe-local-models', baseUrl });
    if (res.ok) {
      setLocalModels(res.models);
      setShowLocalHelp(false);
      setLocalStatus(
        res.models.length > 0
          ? { kind: 'i18n', ok: true, key: 'optLocalOnlineCount', params: { count: res.models.length } }
          : { kind: 'i18n', ok: false, key: 'optLocalOnlineEmpty' },
      );
      if (res.models.length && !res.models.includes(currentModel)) {
        const picked = res.models.find((m) => /hy-mt|translategemma/i.test(m)) || res.models[0];
        setForm((prev) => {
          if (!prev) return prev;
          const next = { ...prev, model: picked };
          void persist(next, true);
          return next;
        });
      }
    } else {
      setLocalModels([]);
      setLocalStatus(
        res.error
          ? { kind: 'raw', ok: false, text: res.error }
          : { kind: 'i18n', ok: false, key: 'optLocalUnreachable' },
      );
      if (showHelpOnFail) setShowLocalHelp(true);
    }
  };

  const detectLocalAsr = async (wsUrl: string, userInitiated = false) => {
    if (userInitiated) {
      const granted = await requestOriginPermission(wsUrl);
      if (!granted) {
        setLocalAsrStatus({ kind: 'i18n', ok: false, key: 'errHostPermissionDenied' });
        return;
      }
    } else {
      const allowed = await hasOriginPermission(wsUrl);
      if (!allowed) {
        setLocalAsrStatus({ kind: 'i18n', key: 'optGrantHostHint' });
        return;
      }
    }
    setLocalAsrStatus({ kind: 'i18n', key: 'optDetecting' });
    const res = await sendBg({ type: 'probe-local-asr', wsUrl });
    if (res.ok) {
      const detail = [res.backend, res.device].filter(Boolean).join(' / ') || 'ready';
      setLocalAsrStatus({
        kind: 'i18n',
        ok: true,
        key: 'optLocalAsrOnline',
        params: { model: res.model || 'ASR', detail },
      });
    } else {
      setLocalAsrStatus(
        res.error
          ? { kind: 'raw', ok: false, text: res.error }
          : { kind: 'i18n', ok: false, key: 'optLocalAsrUnreachable' },
      );
    }
  };

  const handleTestCloudAsr = async () => {
    if (!form) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const saved = await persist(form, false);
    setForm(saved);
    if (!saved.asr.apiKey.trim()) {
      setCloudAsrStatus({ kind: 'i18n', ok: false, key: 'optPleaseEnterAsrKey' });
      return;
    }
    setCloudAsrStatus({ kind: 'i18n', key: 'optTesting' });
    const res = await sendBg({ type: 'probe-cloud-asr', asr: saved.asr });
    if (res.ok) {
      setCloudAsrStatus({
        kind: 'cloud-asr-ok',
        provider: saved.asr.provider,
        model: saved.asr.model || ASR_PRESETS[saved.asr.provider].model,
      });
      showToast('optCloudAsrOk');
    } else {
      setCloudAsrStatus({ kind: 'raw', ok: false, text: res.text });
    }
  };

  useEffect(() => {
    document.title = t('optDocTitle');
    document.documentElement.lang = locale;
    setTestStatus((s) => (s.kind === 'raw' ? IDLE_STATUS : s));
    setFbStatus((s) => (s.kind === 'raw' ? IDLE_STATUS : s));
    setLocalStatus((s) => (s.kind === 'raw' ? IDLE_STATUS : s));
    setLocalAsrStatus((s) => (s.kind === 'raw' ? IDLE_STATUS : s));
    setCloudAsrStatus((s) => (s.kind === 'raw' ? IDLE_STATUS : s));
    setServerLogErr('');
  }, [locale, t]);

  useEffect(() => {
    void (async () => {
      const s = await getSettings();
      setForm(s);
      if (pathOfProvider(s.provider) === 'llm') lastLlmRef.current = s.provider;
      if (isLocalProvider(s.provider)) void detectLocal(s.baseUrl, s.model, false);
      if (s.asr.provider === 'local-ws') void detectLocalAsr(s.asr.wsUrl);
      const u = await sendBg({ type: 'get-usage' });
      if (u?.ok) {
        setUsage(u.usage || {});
        setLastUsed(u.lastUsed || null);
        setLastError(u.lastError || null);
      }
    })();
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  if (!form) return null;

  const path = pathOfProvider(form.provider);
  const isLocal = path === 'local';

  const applyFormChange = (next: Settings, immediate = false, delay = 450) => {
    setForm(next);
    if (immediate) {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      void persist(next, true);
    } else {
      schedulePersist(next, delay);
    }
  };

  const switchPath = (target: 'mt' | 'llm' | 'local') => {
    if (path === target) return;
    if (path === 'llm') lastLlmRef.current = form.provider;
    const nextProvider: ProviderId =
      target === 'mt' ? 'qwen-mt-cn' : target === 'local' ? 'local-hy' : lastLlmRef.current;
    const preset = PRESETS[nextProvider];
    const nextUrl =
      nextProvider === 'local-hy' ? form.savedLocalUrl || preset.url : preset.url;
    const nextModel =
      nextProvider === 'local-hy' ? form.savedLocalModel || preset.model : preset.model;
    const next: Settings = { ...form, provider: nextProvider, model: nextModel, baseUrl: nextUrl };
    setTestStatus(IDLE_STATUS);
    setLocalStatus(IDLE_STATUS);
    setShowLocalHelp(false);
    setConnState('idle');
    applyFormChange(next, true);
    if (target === 'local') void detectLocal(nextUrl, nextModel, false);
  };

  const selectProvider = (id: ProviderId) => {
    if (id === form.provider) {
      if (isLocalProvider(id)) void detectLocal(form.baseUrl, form.model, false);
      return;
    }
    const preset = PRESETS[id];
    if (pathOfProvider(id) === 'llm') lastLlmRef.current = id;
    const nextUrl = id === 'local-hy' ? form.savedLocalUrl || preset.url : preset.url;
    const nextModel = id === 'local-hy' ? form.savedLocalModel || preset.model : preset.model;
    const next: Settings = { ...form, provider: id, model: nextModel, baseUrl: nextUrl };
    setTestStatus(IDLE_STATUS);
    setLocalStatus(IDLE_STATUS);
    setShowLocalHelp(false);
    setConnState('idle');
    applyFormChange(next, true);
    if (isLocalProvider(id)) void detectLocal(nextUrl, nextModel, false);
  };

  const handleSaveAndTest = async () => {
    const candidateUrl = fixBaseUrl(form.baseUrl);
    if (candidateUrl) {
      const granted = await requestOriginPermission(candidateUrl);
      if (!granted) {
        setConnState('err');
        setTestStatus({ kind: 'i18n', ok: false, key: 'errHostPermissionDenied' });
        return;
      }
    }
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const saved = await persist(form, false);
    setForm(saved);

    if (!saved.apiKey && !isLocalProvider(saved.provider)) {
      setTestStatus({ kind: 'i18n', ok: false, key: 'optPleaseEnterKey' });
      setConnState('idle');
      return;
    }
    if (isLocalProvider(saved.provider) && !saved.model) {
      setTestStatus({ kind: 'i18n', ok: false, key: 'optPleaseSelectLocalModel' });
      setConnState('idle');
      return;
    }

    setConnState('testing');
    setTestStatus({ kind: 'i18n', key: 'optTesting' });
    const autoQwen =
      Object.prototype.hasOwnProperty.call(QWEN_NAMES, saved.provider) &&
      isKnownQwenUrl(saved.baseUrl);

    const res = await sendBg({
      type: 'probe-provider',
      profile: {
        provider: saved.provider,
        apiKey: saved.apiKey,
        model: saved.model,
        baseUrl: saved.baseUrl,
      },
      autoQwen,
    });

    if (res.ok && res.provider) {
      const pid = res.provider as ProviderId;
      if (pid !== saved.provider || saved.baseUrl !== PRESETS[pid].url) {
        const updated = await saveSettings({ provider: pid, baseUrl: PRESETS[pid].url });
        setForm(updated);
      }
    }

    setConnState(res.ok ? 'ok' : 'err');
    if (res.ok) {
      setTestStatus(
        res.provider
          ? { kind: 'qwen-ok', provider: res.provider as ProviderId }
          : { kind: 'i18n', ok: true, prefix: '✓ ', key: 'errConnOk' },
      );
      showToast('optConnOkSaved');
    } else {
      setTestStatus({ kind: 'raw', ok: false, text: res.text });
    }
  };

  const handleTestFallback = async () => {
    const candidateUrl = fixBaseUrl(form.fallbackBaseUrl);
    if (candidateUrl) {
      const granted = await requestOriginPermission(candidateUrl);
      if (!granted) {
        setFbStatus({ kind: 'i18n', ok: false, key: 'errHostPermissionDenied' });
        return;
      }
    }
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const saved = await persist(form, false);
    setForm(saved);
    if (!saved.fallbackApiKey && !isLocalProvider(saved.fallbackProvider)) {
      setFbStatus({ kind: 'i18n', ok: false, key: 'optPleaseEnterFbKey' });
      return;
    }
    if (!saved.fallbackModel) {
      setFbStatus({ kind: 'i18n', ok: false, key: 'optPleaseEnterFbModel' });
      return;
    }
    setFbStatus({ kind: 'i18n', key: 'optTesting' });
    const autoQwen =
      Object.prototype.hasOwnProperty.call(QWEN_NAMES, saved.fallbackProvider) &&
      isKnownQwenUrl(saved.fallbackBaseUrl);
    const res = await sendBg({
      type: 'probe-provider',
      profile: {
        provider: saved.fallbackProvider,
        apiKey: saved.fallbackApiKey,
        model: saved.fallbackModel,
        baseUrl: saved.fallbackBaseUrl,
      },
      autoQwen,
    });
    if (res.ok && res.provider) {
      const pid = res.provider as ProviderId;
      if (pid !== saved.fallbackProvider || saved.fallbackBaseUrl !== PRESETS[pid].url) {
        const updated = await saveSettings({
          fallbackProvider: pid,
          fallbackBaseUrl: PRESETS[pid].url,
        });
        setForm(updated);
      }
    }
    if (res.ok) {
      setFbStatus(
        res.provider
          ? { kind: 'qwen-ok', provider: res.provider as ProviderId }
          : { kind: 'i18n', ok: true, prefix: '✓ ', key: 'errConnOk' },
      );
    } else {
      setFbStatus({ kind: 'raw', ok: false, text: res.text });
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('copied');
    } catch {
      showToast('copyFailed');
    }
  };

  const handleExport = async () => {
    const saved = await persist(form, false);
    const blob = new Blob([JSON.stringify(saved, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'transreel-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(await file.text()) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.provider !== 'string') {
      showToast('optInvalidImportFile');
      return;
    }
    // Support importing transreel-settings.json, butea-sub-settings.json, and transleaf-settings.json
    const migrated: Settings = {
      ...DEFAULT_SETTINGS,
      ...form,
      uiLang:
        typeof parsed.uiLang === 'string' &&
        (parsed.uiLang === 'auto' || (UI_LOCALES as ReadonlyArray<string>).includes(parsed.uiLang))
          ? (parsed.uiLang as UiLangSetting)
          : form.uiLang,
      provider: (parsed.provider as ProviderId) || form.provider,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : form.apiKey,
      model: typeof parsed.model === 'string' ? parsed.model : form.model,
      baseUrl: typeof parsed.baseUrl === 'string' ? fixBaseUrl(parsed.baseUrl) : form.baseUrl,
      targetLang: typeof parsed.targetLang === 'string' ? parsed.targetLang : form.targetLang,
      fallbackEnabled:
        typeof parsed.fallbackEnabled === 'boolean' ? parsed.fallbackEnabled : form.fallbackEnabled,
      fallbackProvider:
        typeof parsed.fallbackProvider === 'string'
          ? (parsed.fallbackProvider as ProviderId)
          : form.fallbackProvider,
      fallbackApiKey:
        typeof parsed.fallbackApiKey === 'string' ? parsed.fallbackApiKey : form.fallbackApiKey,
      fallbackModel:
        typeof parsed.fallbackModel === 'string' ? parsed.fallbackModel : form.fallbackModel,
      fallbackBaseUrl:
        typeof parsed.fallbackBaseUrl === 'string'
          ? fixBaseUrl(parsed.fallbackBaseUrl)
          : form.fallbackBaseUrl,
      subtitlePrefs: {
        ...form.subtitlePrefs,
        ...(parsed.subtitlePrefs && typeof parsed.subtitlePrefs === 'object'
          ? (parsed.subtitlePrefs as Partial<Settings['subtitlePrefs']>)
          : {}),
      },
      savedLocalUrl:
        typeof parsed.savedLocalUrl === 'string'
          ? fixBaseUrl(parsed.savedLocalUrl)
          : form.savedLocalUrl,
      savedLocalModel:
        typeof parsed.savedLocalModel === 'string' ? parsed.savedLocalModel : form.savedLocalModel,
      asr: {
        ...form.asr,
        ...(parsed.asr && typeof parsed.asr === 'object'
          ? (parsed.asr as Partial<Settings['asr']>)
          : {}),
      },
    };
    if (migrated.provider.startsWith('qwen-mt')) {
      const inferred = inferQwenProviderByUrl(migrated.baseUrl);
      if (inferred) {
        migrated.provider = inferred;
        migrated.baseUrl = PRESETS[inferred].url;
      }
    }
    if (migrated.fallbackProvider.startsWith('qwen-mt')) {
      const inferredFb = inferQwenProviderByUrl(migrated.fallbackBaseUrl);
      if (inferredFb) {
        migrated.fallbackProvider = inferredFb;
        migrated.fallbackBaseUrl = PRESETS[inferredFb].url;
      }
    }
    const saved = await persist(migrated, true);
    setForm(saved);
    setConnState('idle');
    if (isLocalProvider(saved.provider)) void detectLocal(saved.baseUrl, saved.model, false);
    showToast('optSettingsImported');
  };

  const handleClearKey = async () => {
    const next = { ...form, apiKey: '' };
    const saved = await persist(next, true);
    setForm(saved);
    setConnState('idle');
    setTestStatus(IDLE_STATUS);
    showToast('optKeyCleared');
  };

  const handleClearCache = async () => {
    await sendBg({ type: 'clear-cache' });
    showToast('optCacheCleared');
  };

  const refreshDiagLogs = async () => {
    setLoadingLogs(true);
    try {
      const res = await sendBg({ type: 'get-diag-logs' });
      if (res.ok) setDiagLogs(res.logs || []);
    } finally {
      setLoadingLogs(false);
    }
  };

  const fetchServerLogs = async () => {
    const wsCandidate =
      form.asr.provider === 'local-ws' && form.asr.wsUrl
        ? form.asr.wsUrl
        : form.asr.savedLocalWsUrl || LOCAL_ASR_DEFAULT_WS;
    const granted = await requestOriginPermission(wsCandidate);
    if (!granted) {
      setServerLogErr(t('errHostPermissionDenied'));
      return;
    }
    setLoadingLogs(true);
    setServerLogErr('');
    try {
      const res = await sendBg({ type: 'get-asr-server-logs', lines: 100 });
      if (res.ok) setServerLogs(res.lines || []);
      else setServerLogErr(res.error || t('optFetchServerLogsFailed'));
    } finally {
      setLoadingLogs(false);
    }
  };

  const clearDiagLogsHandler = async () => {
    await sendBg({ type: 'clear-diag-logs' });
    setDiagLogs([]);
    showToast('optDiagLogsCleared');
  };

  const copyAllLogs = async () => {
    const sections: string[] = [];
    sections.push(t('optClientLogsHeader'));
    sections.push(diagLogs.length ? formatDiagLogs(diagLogs) : t('optNoClientLogs'));
    if (serverLogs.length || serverLogErr) {
      sections.push('');
      sections.push(t('optServerLogsHeader'));
      sections.push(
        serverLogs.length ? serverLogs.join('\n') : t('optLogErrorPrefix', { error: serverLogErr }),
      );
    }
    await handleCopy(sections.join('\n'));
  };

  const pillText =
    isLocal && connState === 'idle'
      ? t('optPillLocal')
      : !form.apiKey.trim() && !isLocal
        ? t('optPillDisconnected')
        : connState === 'ok'
          ? t('optPillConnected')
          : connState === 'err'
            ? t('optPillFailed')
            : connState === 'testing'
              ? t('optPillTesting')
              : t('optPillUntested');
  const pillClass = connState === 'ok' ? ' ok' : connState === 'err' ? ' err' : '';

  const todayKey = new Date().toISOString().slice(0, 10);
  const today = usage[todayKey] || { cost: 0, calls: 0, inTok: 0, outTok: 0 };
  const total30Cost = Object.values(usage).reduce((s, d) => s + (d?.cost || 0), 0);

  let effectiveHost = '';
  try {
    effectiveHost = new URL(form.baseUrl).host;
  } catch {
    effectiveHost = '';
  }

  const version = chrome.runtime.getManifest?.().version || '1.0.1';
  const modelList =
    localModels.includes(form.model) || !form.model ? localModels : [form.model, ...localModels];
  const modeDescMap: Record<DisplayMode, string> = {
    bilingual: t('modeDescBilingual'),
    translation: t('modeDescTranslation'),
    original: t('modeDescOriginal'),
    off: t('modeDescOff'),
  };

  const renderedTestStatus = renderStatus(testStatus);
  const renderedFbStatus = renderStatus(fbStatus);
  const renderedLocalStatus = renderStatus(localStatus);
  const renderedLocalAsrStatus = renderStatus(localAsrStatus);
  const renderedCloudAsrStatus = renderStatus(cloudAsrStatus);
  const renderedSaveHint = savedAt
    ? t('optAutoSaved', { time: new Date(savedAt).toLocaleTimeString(locale) })
    : '';

  return (
    <div className="options-shell">
      <header className="options-hero">
        <img src="/icons/icon48.png" alt="TransReel" />
        <h1>{t('optHeroTitle')}</h1>
        <div className="hero-lang-pill" title={t('optUiLangLabel')}>
          <GlobeIcon size={14} />
          <span className="hero-lang-code">{UI_LOCALE_SHORT[locale]}</span>
          <select
            className="hero-lang-select"
            aria-label={t('optUiLangLabel')}
            value={form.uiLang}
            onChange={(e) => {
              const nextLang = e.target.value as UiLangSetting;
              setActiveUiLang(nextLang);
              applyFormChange({ ...form, uiLang: nextLang }, true);
            }}
          >
            <option value="auto">{t('optUiLangAuto')}</option>
            {UI_LOCALES.map((loc) => (
              <option key={loc} value={loc}>
                {UI_LOCALE_LABELS[loc]}
              </option>
            ))}
          </select>
        </div>
        <span className={`pill${pillClass}`}>{pillText}</span>
      </header>

      {/* 1. Connection */}
      <section className="card">
        <h2>
          <i>1</i>
          {t('optSec1Title')}
        </h2>
        <p className="lead">{t('optSec1Lead')}</p>

        <div className="path-grid">
          <button
            type="button"
            className={`provider-card${path === 'mt' ? ' on' : ''}`}
            onClick={() => switchPath('mt')}
          >
            <b>{t('optPathMtTitle')}</b>
            <small>{t('optPathMtDesc')}</small>
          </button>
          <button
            type="button"
            className={`provider-card${path === 'llm' ? ' on' : ''}`}
            onClick={() => switchPath('llm')}
          >
            <b>{t('optPathLlmTitle')}</b>
            <small>{t('optPathLlmDesc')}</small>
          </button>
          <button
            type="button"
            className={`provider-card${path === 'local' ? ' on' : ''}`}
            onClick={() => switchPath('local')}
          >
            <b>{t('optPathLocalTitle')}</b>
            <small>{t('optPathLocalDesc')}</small>
          </button>
        </div>

        {path === 'mt' && (
          <>
            <div className="path-note">{t('optMtNote')}</div>
            <div className="chips">
              {MT_CHIP_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={form.provider === id ? 'on' : ''}
                  onClick={() => selectProvider(id)}
                >
                  {getQwenName(id, locale)}
                </button>
              ))}
            </div>
          </>
        )}

        {path === 'llm' && (
          <>
            <div className="path-note">{t('optLlmNote')}</div>
            <div className="chips">
              {LLM_CHIPS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={form.provider === c.id ? 'on' : ''}
                  onClick={() => selectProvider(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </>
        )}

        {path === 'local' && (
          <>
            <div className="chips">
              <button
                type="button"
                className={form.provider === 'local-hy' ? 'on' : ''}
                onClick={() => selectProvider('local-hy')}
              >
                {t('optLocalSelfHostedChip')}
              </button>
              <button
                type="button"
                className={form.provider === 'ollama' ? 'on' : ''}
                onClick={() => selectProvider('ollama')}
              >
                {t('optLocalOllamaChip')}
              </button>
            </div>

            {form.provider === 'ollama' && (
              <ol className="steps">
                <li>
                  {t('optOllamaStep1Pre')}
                  <a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">
                    Ollama
                  </a>
                  {t('optOllamaStep1Post')}
                </li>
                <li>
                  {t('optOllamaStep2')}
                  <div className="cmd">
                    <span>{t('optOllamaHyDesc')}</span>
                    <code>ollama pull hf.co/tencent/Hy-MT2-1.8B-GGUF:Q4_K_M</code>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() =>
                        void handleCopy('ollama pull hf.co/tencent/Hy-MT2-1.8B-GGUF:Q4_K_M')
                      }
                    >
                      {t('copy')}
                    </button>
                  </div>
                  <div className="cmd">
                    <span>{t('optOllamaGemmaDesc')}</span>
                    <code>ollama pull MedAIBase/TranslateGemma:12b</code>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() =>
                        void handleCopy('ollama pull MedAIBase/TranslateGemma:12b')
                      }
                    >
                      {t('copy')}
                    </button>
                  </div>
                </li>
                <li>{t('optOllamaStep3')}</li>
              </ol>
            )}

            <div className="grid2">
              <div className="field">
                <label htmlFor="localUrl">{t('optLocalUrlLabel')}</label>
                <input
                  id="localUrl"
                  type="url"
                  placeholder={form.provider === 'local-hy' ? 'http://127.0.0.1:8081/v1' : 'http://localhost:11434/v1'}
                  value={form.baseUrl}
                  onChange={(e) => {
                    setConnState('idle');
                    applyFormChange({ ...form, baseUrl: e.target.value }, false);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="localModel">{t('optLocalModelLabel')}</label>
                <select
                  id="localModel"
                  value={form.model}
                  onChange={(e) => applyFormChange({ ...form, model: e.target.value }, true)}
                >
                  {!modelList.length && <option value="">{t('optDetectFirst')}</option>}
                  {modelList.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="actions" style={{ marginTop: 0, marginBottom: 12 }}>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void detectLocal(form.baseUrl, form.model, true, true)}
              >
                {t('optDetectModels')}
              </button>
              {renderedLocalStatus.text && (
                <span
                  className={`status-text${renderedLocalStatus.ok === true ? ' ok' : renderedLocalStatus.ok === false ? ' err' : ''}`}
                >
                  {renderedLocalStatus.text}
                </span>
              )}
            </div>

            {showLocalHelp && (
              <div className="path-note">
                {t('optLocalHelpText')}
                <div className="cmd">
                  <code>launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"</code>
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() =>
                      void handleCopy('launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"')
                    }
                  >
                    {t('copy')}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {!isLocal && (
          <div className="field">
            <label htmlFor="apiKey">API Key</label>
            <input
              id="apiKey"
              type="password"
              autoComplete="off"
              placeholder={
                form.apiKey.trim() ? t('optApiKeyPlaceholderSaved') : t('optApiKeyPlaceholderNew')
              }
              value={form.apiKey}
              onChange={(e) => {
                setConnState('idle');
                applyFormChange({ ...form, apiKey: e.target.value }, false, 800);
              }}
            />
            <div className="help">
              <a
                href={KEY_LINKS[form.provider] || 'https://platform.openai.com/api-keys'}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('optGetKeyLink')}
              </a>
            </div>
          </div>
        )}

        <div className="actions">
          <button type="button" className="primary-btn" onClick={() => void handleSaveAndTest()}>
            {t('optSaveAndTest')}
          </button>
          <span
            className={`status-text${renderedTestStatus.ok === true ? ' ok' : renderedTestStatus.ok === false ? ' err' : ''}`}
          >
            {renderedTestStatus.text}
          </span>
          {renderedSaveHint && !renderedTestStatus.text && (
            <span className="status-text" style={{ marginLeft: 'auto' }}>
              {renderedSaveHint}
            </span>
          )}
        </div>
      </section>

      {/* 2. Preferences */}
      <section className="card">
        <h2>
          <i>2</i>
          {t('optSec2Title')}
        </h2>
        <p className="lead">{t('optSec2Lead')}</p>
        <div className="group">
          <div className="row">
            <label htmlFor="targetLang">{t('optTargetLangLabel')}</label>
            <select
              id="targetLang"
              value={form.targetLang}
              onChange={(e) => applyFormChange({ ...form, targetLang: e.target.value }, true)}
            >
              {TARGET_LANGS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>

          <div className="row">
            <div>
              {t('optDisplayModeLabel')}
              <small>{modeDescMap[form.subtitlePrefs.displayMode]}</small>
            </div>
            <div className="seg">
              {(
                [
                  ['bilingual', 'optDisplayModeBilingual'],
                  ['translation', 'optDisplayModeTranslation'],
                  ['original', 'optDisplayModeOriginal'],
                ] as const
              ).map(([mode, labelKey]) => (
                <button
                  key={mode}
                  type="button"
                  className={form.subtitlePrefs.displayMode === mode ? 'on' : ''}
                  onClick={() =>
                    applyFormChange(
                      { ...form, subtitlePrefs: { ...form.subtitlePrefs, displayMode: mode } },
                      true,
                    )
                  }
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="row">
            <div>
              {t('optPreferNativeTitle')}
              <small>{t('optPreferNativeDesc', { cost: formatZeroCost() })}</small>
            </div>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-pressed={form.subtitlePrefs.preferNativeDual}
              onClick={() =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: {
                      ...form.subtitlePrefs,
                      preferNativeDual: !form.subtitlePrefs.preferNativeDual,
                    },
                  },
                  true,
                )
              }
            />
          </div>

          <div className="row">
            <div>
              {t('optHoverPauseTitle')}
              <small>{t('optHoverPauseDesc')}</small>
            </div>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-pressed={form.subtitlePrefs.hoverPause}
              onClick={() =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: {
                      ...form.subtitlePrefs,
                      hoverPause: !form.subtitlePrefs.hoverPause,
                    },
                  },
                  true,
                )
              }
            />
          </div>

          <div className="row">
            <div>
              {t('optSidebarDefaultTitle')}
              <small>{t('optSidebarDefaultDesc')}</small>
            </div>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-pressed={form.subtitlePrefs.sidebarOpenByDefault}
              onClick={() =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: {
                      ...form.subtitlePrefs,
                      sidebarOpenByDefault: !form.subtitlePrefs.sidebarOpenByDefault,
                    },
                  },
                  true,
                )
              }
            />
          </div>

          <div className="row">
            <div>
              {t('optShortcutsEnabledTitle')}
              <small>{t('optShortcutsEnabledDesc')}</small>
            </div>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-pressed={form.subtitlePrefs.shortcutsEnabled}
              onClick={() =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: {
                      ...form.subtitlePrefs,
                      shortcutsEnabled: !form.subtitlePrefs.shortcutsEnabled,
                    },
                  },
                  true,
                )
              }
            />
          </div>

          <div className="row">
            <div>{t('optFontSizeLabel', { size: form.subtitlePrefs.fontSize })}</div>
            <input
              type="range"
              min={14}
              max={36}
              value={form.subtitlePrefs.fontSize}
              onChange={(e) =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: { ...form.subtitlePrefs, fontSize: Number(e.target.value) },
                  },
                  false,
                  200,
                )
              }
            />
          </div>

          <div className="row">
            <div>{t('optBgOpacityLabel', { pct: Math.round(form.subtitlePrefs.bgOpacity * 100) })}</div>
            <input
              type="range"
              min={0}
              max={95}
              value={Math.round(form.subtitlePrefs.bgOpacity * 100)}
              onChange={(e) =>
                applyFormChange(
                  {
                    ...form,
                    subtitlePrefs: {
                      ...form.subtitlePrefs,
                      bgOpacity: Number(e.target.value) / 100,
                    },
                  },
                  false,
                  200,
                )
              }
            />
          </div>
        </div>
      </section>

      {/* 3. Podcast & Live Speech ASR */}
      <section className="card">
        <h2>
          <i>3</i>
          {t('optSec3Title')}
        </h2>
        <p className="lead">{t('optSec3Lead')}</p>

        <div className="path-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <button
            type="button"
            className={`provider-card${form.asr.provider !== 'local-ws' ? ' on' : ''}`}
            onClick={() => {
              const p = ASR_PRESETS.deepgram;
              applyFormChange(
                { ...form, asr: { ...form.asr, provider: 'deepgram', model: p.model, wsUrl: p.wsUrl } },
                true,
              );
            }}
          >
            <b>{t('optAsrCloudTitle')}</b>
            <small>{t('optAsrCloudDesc')}</small>
          </button>
          <button
            type="button"
            className={`provider-card${form.asr.provider === 'local-ws' ? ' on' : ''}`}
            onClick={() => {
              const p = ASR_PRESETS['local-ws'];
              const currentWs =
                form.asr.provider === 'local-ws' &&
                /^wss?:\/\//i.test(form.asr.wsUrl || '') &&
                !/deepgram|assemblyai|soniox/i.test(form.asr.wsUrl || '')
                  ? form.asr.wsUrl
                  : '';
              const wsUrl = currentWs || form.asr.savedLocalWsUrl || p.wsUrl;
              applyFormChange(
                { ...form, asr: { ...form.asr, provider: 'local-ws', model: p.model, wsUrl } },
                true,
              );
              void detectLocalAsr(wsUrl);
            }}
          >
            <b>{t('optAsrLocalTitle')}</b>
            <small>{t('optAsrLocalDesc', { cost: formatZeroCost() })}</small>
          </button>
        </div>

        {form.asr.provider !== 'local-ws' ? (
          <>
            <div className="chips">
              {(['deepgram', 'assemblyai', 'soniox'] as AsrProviderId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={form.asr.provider === id ? 'on' : ''}
                  onClick={() => {
                    const p = ASR_PRESETS[id];
                    setCloudAsrStatus(IDLE_STATUS);
                    applyFormChange(
                      { ...form, asr: { ...form.asr, provider: id, model: p.model, wsUrl: p.wsUrl } },
                      true,
                    );
                  }}
                >
                  {getAsrPresetLabel(id, locale)}
                </button>
              ))}
            </div>
            <div className="path-note">
              <b>{getAsrPresetLabel(form.asr.provider, locale)}</b> ·{' '}
              {getAsrPresetNote(form.asr.provider, locale)}
              {form.asr.provider === 'assemblyai' && t('optAsrAssemblyNote')}
              {form.asr.provider === 'deepgram' && t('optAsrDeepgramNote')}
            </div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="asrLang">{t('optAsrLangLabel')}</label>
                <select
                  id="asrLang"
                  value={form.asr.language}
                  onChange={(e) => {
                    setCloudAsrStatus(IDLE_STATUS);
                    applyFormChange({ ...form, asr: { ...form.asr, language: e.target.value } }, true);
                  }}
                >
                  {ASR_LANG_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value === 'auto' ? t('asrLangAuto') : o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="asrModel">{t('optAsrModelLabel')}</label>
                <input
                  id="asrModel"
                  type="text"
                  value={form.asr.model}
                  onChange={(e) => {
                    setCloudAsrStatus(IDLE_STATUS);
                    applyFormChange({ ...form, asr: { ...form.asr, model: e.target.value } }, false);
                  }}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="asrKey">{t('optAsrKeyLabel')}</label>
              <input
                id="asrKey"
                type="password"
                autoComplete="off"
                placeholder={form.asr.apiKey.trim() ? t('optAsrKeySaved') : t('optAsrKeyNew')}
                value={form.asr.apiKey}
                onChange={(e) => {
                  setCloudAsrStatus(IDLE_STATUS);
                  applyFormChange(
                    { ...form, asr: { ...form.asr, apiKey: e.target.value } },
                    false,
                    800,
                  );
                }}
              />
              {ASR_PRESETS[form.asr.provider].keyUrl && (
                <div className="help">
                  <a
                    href={ASR_PRESETS[form.asr.provider].keyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('optAsrGetKeyLink', { provider: getAsrPresetLabel(form.asr.provider, locale) })}
                  </a>
                </div>
              )}
              <div className="actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void handleTestCloudAsr()}
                >
                  {t('optTestConnection')}
                </button>
                {renderedCloudAsrStatus.text && (
                  <span
                    className={`status-text${renderedCloudAsrStatus.ok === true ? ' ok' : renderedCloudAsrStatus.ok === false ? ' err' : ''}`}
                  >
                    {renderedCloudAsrStatus.text}
                  </span>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="path-note">{t('optAsrLocalNote')}</div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="asrWsUrl">{t('optAsrWsUrlLabel')}</label>
                <input
                  id="asrWsUrl"
                  type="url"
                  placeholder="ws://127.0.0.1:8082/ws"
                  value={form.asr.wsUrl}
                  onChange={(e) =>
                    applyFormChange({ ...form, asr: { ...form.asr, wsUrl: e.target.value } }, false)
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="asrLocalLang">{t('optAsrLangLabel')}</label>
                <select
                  id="asrLocalLang"
                  value={form.asr.language}
                  onChange={(e) =>
                    applyFormChange({ ...form, asr: { ...form.asr, language: e.target.value } }, true)
                  }
                >
                  {ASR_LANG_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value === 'auto' ? t('asrLangAuto') : o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="actions" style={{ marginTop: 0, marginBottom: 4 }}>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void detectLocalAsr(form.asr.wsUrl, true)}
              >
                {t('optDetectService')}
              </button>
              {renderedLocalAsrStatus.text && (
                <span
                  className={`status-text${renderedLocalAsrStatus.ok === true ? ' ok' : renderedLocalAsrStatus.ok === false ? ' err' : ''}`}
                >
                  {renderedLocalAsrStatus.text}
                </span>
              )}
            </div>
          </>
        )}
      </section>

      {/* 4. Shortcuts */}
      <section className="card">
        <h2>{t('optShortcutsTitle')}</h2>
        <p className="lead">{t('optShortcutsLead')}</p>
        <div className="shortcut-grid">
          <span>{t('optShortcutToggleSub')}</span>
          <kbd>{IS_MAC ? 'Ctrl+Shift+S' : 'Alt+S'}</kbd>
          <span>{t('optShortcutToggleSidebarGlobal')}</span>
          <kbd>{IS_MAC ? 'Ctrl+Shift+B' : 'Alt+B'}</kbd>
          <span>{t('optShortcutCueNav')}</span>
          <span style={{ display: 'flex', gap: 4 }}>
            <kbd>A</kbd>
            <kbd>S</kbd>
            <kbd>D</kbd>
          </span>
          <span>{t('optShortcutBlurOrig')}</span>
          <kbd>E</kbd>
          <span>{t('optShortcutBlurTrans')}</span>
          <kbd>R</kbd>
          <span>{t('optShortcutSidebar')}</span>
          <kbd>B</kbd>
        </div>
        <div className="actions">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
          >
            {t('optCustomizeShortcuts')}
          </button>
        </div>
      </section>

      {/* 4. Today Usage */}
      <section className="card">
        <h2>{t('optUsageTitle')}</h2>
        <p className="lead" style={{ margin: 0 }}>
          {t('optUsageSummary', {
            today: formatCost(today.cost),
            calls: today.calls,
            total: formatCost(total30Cost),
          })}
        </p>
      </section>

      {/* 5. Collapsible Advanced */}
      <details className="card advanced">
        <summary>
          <span>
            {t('optAdvTitle')} <small>{t('optAdvSub')}</small>
          </span>
        </summary>

        <div className="help" style={{ margin: '0 0 12px' }}>
          {t('optAdvLead')}
        </div>

        <div className="grid2">
          <div className="field">
            <label htmlFor="advModel">{t('optModelNameLabel')}</label>
            <input
              id="advModel"
              type="text"
              value={form.model}
              onChange={(e) => applyFormChange({ ...form, model: e.target.value }, false)}
            />
          </div>
          <div className="field">
            <label htmlFor="advBaseUrl">{t('optBaseUrlLabel')}</label>
            <input
              id="advBaseUrl"
              type="url"
              value={form.baseUrl}
              onChange={(e) => applyFormChange({ ...form, baseUrl: e.target.value }, false)}
            />
          </div>
        </div>

        <div className="help">
          {t('optUsingModel', { model: form.model || t('optUnset') })}
          {effectiveHost ? ` · ${effectiveHost}` : ''}
        </div>
        {lastUsed && (
          <div className="help">
            {t('optLastTranslation', {
              label:
                priceFor(
                  { provider: lastUsed.provider, model: lastUsed.model, baseUrl: '' },
                  locale,
                ).label || lastUsed.label,
              role: lastUsed.used === 'fallback' ? t('optLastUsedFallback') : t('optLastUsedPrimary'),
            })}
            {new Date(lastUsed.at).toLocaleString(locale)}
          </div>
        )}
        {lastError && (
          <div className="help" style={{ color: 'var(--bad)' }}>
            {t('optLastError', {
              msg: lastError.message,
              time: new Date(lastError.at).toLocaleTimeString(locale),
            })}
          </div>
        )}

        <div className="sub-title">{t('optFbTitle')}</div>
        <div className="help" style={{ margin: '0 0 12px' }}>
          {t('optFbLead')}
        </div>
        <div className="field">
          <label htmlFor="fbEnabled">{t('optFbLabel')}</label>
          <select
            id="fbEnabled"
            value={String(form.fallbackEnabled)}
            onChange={(e) =>
              applyFormChange({ ...form, fallbackEnabled: e.target.value === 'true' }, true)
            }
          >
            <option value="false">{t('optFbOff')}</option>
            <option value="true">{t('optFbOn')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="fbProvider">{t('optFbProvider')}</label>
          <select
            id="fbProvider"
            value={form.fallbackProvider}
            onChange={(e) => {
              const id = e.target.value as ProviderId;
              const p = PRESETS[id];
              setFbStatus(IDLE_STATUS);
              applyFormChange(
                { ...form, fallbackProvider: id, fallbackModel: p.model, fallbackBaseUrl: p.url },
                true,
              );
            }}
          >
            {ALL_PROVIDERS.map((id) => (
              <option key={id} value={id}>
                {getProviderLabel(id, locale)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid2">
          <div className="field">
            <label htmlFor="fbModel">{t('optModelNameLabel')}</label>
            <input
              id="fbModel"
              type="text"
              value={form.fallbackModel}
              onChange={(e) => applyFormChange({ ...form, fallbackModel: e.target.value }, false)}
            />
          </div>
          <div className="field">
            <label htmlFor="fbBaseUrl">{t('optBaseUrlLabel')}</label>
            <input
              id="fbBaseUrl"
              type="url"
              value={form.fallbackBaseUrl}
              onChange={(e) => applyFormChange({ ...form, fallbackBaseUrl: e.target.value }, false)}
            />
          </div>
        </div>
        {!isLocalProvider(form.fallbackProvider) && (
          <div className="field">
            <label htmlFor="fbKey">API Key</label>
            <input
              id="fbKey"
              type="password"
              autoComplete="off"
              placeholder={t('optFbKeyPlaceholder')}
              value={form.fallbackApiKey}
              onChange={(e) => applyFormChange({ ...form, fallbackApiKey: e.target.value }, false)}
            />
          </div>
        )}
        <div className="actions">
          <button type="button" className="ghost-btn" onClick={() => void handleTestFallback()}>
            {t('optFbTestBtn')}
          </button>
          <span
            className={`status-text${renderedFbStatus.ok === true ? ' ok' : renderedFbStatus.ok === false ? ' err' : ''}`}
          >
            {renderedFbStatus.text}
          </span>
        </div>

        <div className="sub-title">{t('optBackupTitle')}</div>
        <div className="help" style={{ margin: '0 0 12px' }}>
          {t('optBackupLead')}
        </div>
        <div className="actions" style={{ marginTop: 0 }}>
          <button type="button" className="ghost-btn" onClick={() => void handleExport()}>
            {t('optExportBtn')}
          </button>
          <button type="button" className="ghost-btn" onClick={() => importRef.current?.click()}>
            {t('optImportBtn')}
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => void handleImport(e)}
          />
          <button type="button" className="ghost-btn" onClick={() => void handleClearCache()}>
            {t('optClearCacheBtn')}
          </button>
          <button type="button" className="ghost-btn" onClick={() => void handleClearKey()}>
            {t('optClearKeyBtn')}
          </button>
        </div>
      </details>

      {/* 6. Collapsible Diagnostic Logs */}
      <details
        className="card advanced"
        onToggle={(e) => {
          if ((e.currentTarget as HTMLDetailsElement).open) {
            void refreshDiagLogs();
          }
        }}
      >
        <summary>
          <span>
            {t('optDiagTitle')} <small>{t('optDiagSub')}</small>
          </span>
        </summary>

        <div className="help" style={{ margin: '0 0 10px' }}>
          {t('optDiagLead')}
        </div>

        <div className="actions" style={{ marginTop: 0, marginBottom: 10 }}>
          <button
            type="button"
            className="ghost-btn"
            disabled={loadingLogs}
            onClick={() => void refreshDiagLogs()}
          >
            {t('optDiagRefresh')}
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={loadingLogs}
            onClick={() => void fetchServerLogs()}
          >
            {t('optDiagFetchServer')}
          </button>
          <button type="button" className="ghost-btn" onClick={() => void copyAllLogs()}>
            {t('optDiagCopyAll')}
          </button>
          <button type="button" className="ghost-btn" onClick={() => void clearDiagLogsHandler()}>
            {t('optDiagClear')}
          </button>
        </div>

        <div className="sub-title" style={{ marginTop: 6, paddingTop: 10 }}>
          {t('optDiagClientTitle', { count: diagLogs.length })}
        </div>
        <div className="diag-log-box">
          {diagLogs.length === 0 ? (
            <div className="diag-log-empty">{t('optDiagEmpty')}</div>
          ) : (
            diagLogs.map((entry, idx) => (
              <div
                key={`${entry.ts}-${idx}`}
                className={`diag-log-line${entry.level === 'error' ? ' error' : entry.level === 'warn' ? ' warn' : ''}`}
              >
                {formatDiagLogs([entry])}
              </div>
            ))
          )}
        </div>

        {(serverLogs.length > 0 || serverLogErr) && (
          <>
            <div className="sub-title" style={{ marginTop: 12, paddingTop: 10 }}>
              {t('optDiagServerTitle', { count: serverLogs.length })}
            </div>
            {serverLogErr ? (
              <div className="help" style={{ color: 'var(--bad)' }}>
                {serverLogErr}
              </div>
            ) : (
              <div className="diag-log-box">
                {serverLogs.map((line, idx) => (
                  <div
                    key={idx}
                    className={`diag-log-line${/fail|error|timeout/i.test(line) ? ' error' : /empty|fallback|retry/i.test(line) ? ' warn' : ''}`}
                  >
                    {line}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </details>

      <footer className="crafted">
        <span className="crafted-oops">
          <img src="/icons/oops.png" alt="oOps" />
        </span>
        <span>
          Crafted by <b>Butea Studio</b>
        </span>
        <span className="crafted-ver">v{version}</span>
      </footer>

      {toastKey && <div className="toast">{t(toastKey)}</div>}
    </div>
  );
}
