import type { ProviderProfile } from '@/types/settings';
import { t, type UiLocale } from '@/core/i18n';

export interface PriceInfo {
  in: number;
  out: number;
  label: string;
}

/**
 * Reference prices in CNY per 1M tokens (ported directly from TransLeaf v0.9.2).
 */
export function priceFor(
  profile: Pick<ProviderProfile, 'provider' | 'model' | 'baseUrl'>,
  locale?: UiLocale,
): PriceInfo {
  if (profile.provider === 'local-hy' || profile.provider === 'ollama') {
    const shortName = (profile.model || '').split('/').pop() || t('localModelFallback', undefined, locale);
    return { in: 0, out: 0, label: t('localModelTag', { name: shortName }, locale) };
  }
  const m = (profile.model || '').toLowerCase();
  if (m.includes('qwen-mt')) {
    const intl = /qwencloudapi|dashscope-intl/.test(profile.baseUrl || '');
    return intl
      ? { in: 1.174, out: 3.596, label: 'Qwen-MT-Flash' }
      : { in: 0.7, out: 1.95, label: 'Qwen-MT-Flash' };
  }
  if (m.includes('deepseek')) return { in: 1.9, out: 7.9, label: 'DeepSeek' };
  if (m.includes('gpt-5-mini')) return { in: 1.8, out: 14.4, label: 'GPT-5-mini' };
  if (m.includes('gemini')) return { in: 2.2, out: 18, label: 'Gemini' };
  if (m.includes('claude')) return { in: 7.2, out: 36, label: 'Claude' };
  return { in: 2, out: 10, label: profile.model || 'Custom' };
}

export function estimateInTokens(text: string): number {
  return Math.max(1, Math.round((text || '').length / 4));
}

export function estimateOutTokens(text: string): number {
  return Math.max(1, Math.round((text || '').length / 1.7));
}

export function costOf(inTok: number, outTok: number, price: PriceInfo): number {
  return (inTok / 1e6) * price.in + (outTok / 1e6) * price.out;
}
