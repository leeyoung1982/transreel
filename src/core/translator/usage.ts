import type {
  LastErrorRecord,
  LastUsedRecord,
  ProviderProfile,
  UsageMap,
} from '@/types/settings';

const USAGE_KEY = 'butea_sub_usage';
const LAST_USED_KEY = 'butea_sub_last_used';
const LAST_ERROR_KEY = 'butea_sub_last_error';

export async function addUsage(cost: number, inTok: number, outTok: number): Promise<void> {
  if (!cost && !inTok && !outTok) return;
  try {
    const got = await chrome.storage.local.get(USAGE_KEY);
    const data = (got[USAGE_KEY] || {}) as UsageMap;
    const day = new Date().toISOString().slice(0, 10);
    const row = data[day] || { cost: 0, inTok: 0, outTok: 0, calls: 0 };
    row.cost += cost;
    row.inTok += inTok;
    row.outTok += outTok;
    row.calls += 1;
    data[day] = row;

    const days = Object.keys(data).sort().slice(-30);
    const trimmed: UsageMap = {};
    for (const k of days) trimmed[k] = data[k];
    await chrome.storage.local.set({ [USAGE_KEY]: trimmed });
  } catch {
    /* ignore */
  }
}

export async function recordUsed(
  profile: ProviderProfile,
  label: string,
  used: 'primary' | 'fallback',
): Promise<void> {
  const rec: LastUsedRecord = {
    label,
    model: profile.model,
    provider: profile.provider,
    used,
    at: Date.now(),
  };
  try {
    await chrome.storage.local.set({ [LAST_USED_KEY]: rec });
  } catch {
    /* ignore */
  }
}

export async function recordLastError(
  message: string,
  detail: string | undefined,
  profile?: ProviderProfile,
): Promise<void> {
  const rec: LastErrorRecord = {
    message,
    detail,
    model: profile?.model,
    baseUrl: profile?.baseUrl,
    at: Date.now(),
  };
  try {
    await chrome.storage.local.set({ [LAST_ERROR_KEY]: rec });
  } catch {
    /* ignore */
  }
}

export async function getUsageSnapshot(): Promise<{
  usage: UsageMap;
  lastUsed: LastUsedRecord | null;
  lastError: LastErrorRecord | null;
}> {
  const got = await chrome.storage.local.get([USAGE_KEY, LAST_USED_KEY, LAST_ERROR_KEY]);
  return {
    usage: (got[USAGE_KEY] || {}) as UsageMap,
    lastUsed: (got[LAST_USED_KEY] as LastUsedRecord) || null,
    lastError: (got[LAST_ERROR_KEY] as LastErrorRecord) || null,
  };
}
