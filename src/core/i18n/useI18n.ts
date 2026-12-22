import { useSyncExternalStore } from 'react';
import {
  formatCost,
  formatZeroCost,
  getActiveLocale,
  subscribeLocale,
  t,
  type MessageKey,
  type UiLocale,
} from './index';

export function useI18n(): {
  locale: UiLocale;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  formatCost: (costCny: number, decimals?: number) => string;
  formatZeroCost: () => string;
} {
  const locale = useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale);
  return {
    locale,
    t: (key, params) => t(key, params, locale),
    formatCost: (costCny, decimals = 4) => formatCost(costCny, decimals, locale),
    formatZeroCost: () => formatZeroCost(locale),
  };
}
