import {
  PRESETS,
  QWEN_NAMES,
  type ProviderId,
  type ProviderProfile,
  type Settings,
} from '@/types/settings';
import { getQwenName, t } from '@/core/i18n';

export function isLocalProvider(provider: string): boolean {
  return provider === 'local-hy' || provider === 'ollama';
}

export function isQwenMT(profile: { provider?: string; model?: string }): boolean {
  return (profile.provider || '').startsWith('qwen-mt') || /^qwen-mt/i.test(profile.model || '');
}

export function pathOfProvider(provider: string): 'mt' | 'local' | 'llm' {
  if (provider.startsWith('qwen-mt')) return 'mt';
  if (isLocalProvider(provider)) return 'local';
  return 'llm';
}

/** Fix common typo: maas.qianwenai.com missing "api". */
export function fixBaseUrl(url: string): string {
  return String(url || '')
    .trim()
    .replace(/\/\/maas\.qianwenai\.com(?=\/|$)/i, '//maas.qianwenaiapi.com');
}

export function inferQwenProviderByUrl(url: string): ProviderId | null {
  const fixed = fixBaseUrl(url).toLowerCase();
  if (!fixed) return null;
  if (fixed.includes('dashscope.aliyuncs.com')) return 'qwen-mt';
  if (fixed.includes('maas.qianwenaiapi.com')) return 'qwen-mt-cn';
  if (fixed.includes('maas.qwencloudapi.com')) return 'qwen-mt-intl';
  return null;
}

export function isKnownQwenUrl(url: string): boolean {
  const trimmed = fixBaseUrl(url).replace(/\/+$/, '');
  if (!trimmed) return true;
  if (inferQwenProviderByUrl(trimmed)) return true;
  return Object.keys(QWEN_NAMES).some(
    (k) => PRESETS[k as ProviderId]?.url.replace(/\/+$/, '') === trimmed,
  );
}

export function normalizeChatUrl(base: string): string {
  const b = (base || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  if (/\/v1$/.test(b) || /\/openai$/.test(b)) return `${b}/chat/completions`;
  return `${b}/v1/chat/completions`;
}

export function normalizeMessagesUrl(base: string): string {
  const b = (base || '').trim().replace(/\/+$/, '');
  if (/\/messages$/.test(b)) return b;
  if (/\/v1$/.test(b)) return `${b}/messages`;
  return `${b}/v1/messages`;
}

export function profileOf(settings: Settings, which: 'primary' | 'fallback'): ProviderProfile {
  if (which === 'fallback') {
    return {
      provider: (settings.fallbackProvider || 'qwen-mt-cn') as ProviderId,
      apiKey: settings.fallbackApiKey || '',
      model: settings.fallbackModel || 'qwen-mt-flash',
      baseUrl: fixBaseUrl(settings.fallbackBaseUrl || PRESETS['qwen-mt-cn'].url),
    };
  }
  return {
    provider: settings.provider,
    apiKey: settings.apiKey,
    model: settings.model,
    baseUrl: fixBaseUrl(settings.baseUrl),
  };
}

export function usableProfile(p: ProviderProfile): boolean {
  return Boolean(p.model) && (Boolean(p.apiKey) || isLocalProvider(p.provider));
}

export function sameProfile(a: ProviderProfile, b: ProviderProfile): boolean {
  return a.provider === b.provider && a.model === b.model && a.baseUrl === b.baseUrl;
}

export function explainHttpStatus(status: number, body: string): string {
  if (status === 401) return t('errKeyInvalid401');
  if (status === 403) return t('errKeyForbidden403');
  if (status === 404) return t('errEndpointNotFound404');
  if (status === 429) return t('errRateLimit429');
  if (status >= 500) return t('errProvider5xx', { status });
  return `${status}: ${(body || '').slice(0, 160)}`;
}

export async function probeProvider(
  profile: ProviderProfile,
): Promise<{ ok: boolean; status?: number; text: string }> {
  const apiKey = (profile.apiKey || '').trim();
  const model = (profile.model || '').trim();
  const qwen = isQwenMT({ ...profile, model });
  const isAnthropic = profile.provider === 'anthropic';
  const url = isAnthropic
    ? normalizeMessagesUrl(profile.baseUrl)
    : normalizeChatUrl(profile.baseUrl);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: Record<string, unknown>;

  if (isAnthropic) {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    body = { model, max_tokens: 4, messages: [{ role: 'user', content: 'ping' }] };
  } else {
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    body = qwen
      ? {
          model,
          messages: [{ role: 'user', content: 'Hello' }],
          translation_options: { source_lang: 'English', target_lang: 'Chinese' },
          max_tokens: 16,
          stream: false,
        }
      : { model, max_tokens: 4, messages: [{ role: 'user', content: 'ping' }] };
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, status: res.status, text: explainHttpStatus(res.status, text) };
    }
    return { ok: true, text: t('errConnOk') };
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      text: err.name === 'AbortError' ? t('errTimeout15s') : t('errUnreachable'),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Qwen API keys are scoped to 3 separate endpoints; probe all starting from URL hint or selection. */
export async function probeQwenAuto(
  profile: ProviderProfile,
): Promise<{ ok: boolean; status?: number; provider?: ProviderId; text: string }> {
  const keys = Object.keys(QWEN_NAMES) as ProviderId[];
  const preferred = inferQwenProviderByUrl(profile.baseUrl) || profile.provider;
  const order = Array.from(new Set([preferred, ...keys])).filter((p) => Boolean(PRESETS[p]));
  let first: { ok: boolean; status?: number; text: string } | null = null;
  const details: string[] = [];

  for (const p of order) {
    const preset = PRESETS[p];
    const r = await probeProvider({ ...profile, provider: p, baseUrl: preset.url });
    if (r.ok) {
      return { ok: true, provider: p, text: t('errConnOkProvider', { provider: getQwenName(p) }) };
    }
    if (!first) first = r;
    details.push(`${getQwenName(p)}(${r.status || t('errNetworkError')})`);
  }
  if (!first) return { ok: false, text: t('errQwenNoEndpoint') };
  return {
    ok: false,
    status: first.status,
    text: t('errQwenAllFailed', { details: details.join('; '), reason: first.text }),
  };
}

export async function probeLocalModels(
  baseUrl: string,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const clean = fixBaseUrl(baseUrl).replace(/\/+$/, '');
  if (!clean) return { ok: false, models: [], error: t('errLocalUrlRequired') };
  const url = `${/\/v1$/.test(clean) ? clean : `${clean}/v1`}/models`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4_000);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        error: res.status === 403 ? t('errLocal403') : t('errLocalHttp', { status: res.status }),
      };
    }
    const json = (await res.json().catch(() => null)) as { data?: Array<{ id?: string }> } | null;
    const models = (json?.data || []).map((m) => m.id).filter((id): id is string => Boolean(id));
    return { ok: true, models };
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      models: [],
      error: err.name === 'AbortError' ? t('errTimeout4s') : t('errLocalUnreachable'),
    };
  } finally {
    clearTimeout(timer);
  }
}
