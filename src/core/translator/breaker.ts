import type { ProviderProfile } from '@/types/settings';
import { isLocalProvider } from './providers';

const LOCAL_COOLDOWN_MS = 15 * 1000;
const SESSION_KEY = 'local_down_until';

let localDownUntil = 0;

/**
 * MV3 service workers terminate when idle; persist the 60s breaker in storage.session
 * so an unreachable local server does not stall every cue request after wake-up.
 */
export async function localBreakerOpen(profile: Pick<ProviderProfile, 'provider'>): Promise<boolean> {
  if (!isLocalProvider(profile.provider)) return false;
  if (Date.now() < localDownUntil) return true;
  try {
    const got = await chrome.storage.session.get(SESSION_KEY);
    const until = Number(got?.[SESSION_KEY]) || 0;
    if (Date.now() < until) {
      localDownUntil = until;
      return true;
    }
  } catch {
    /* fallback to in-memory breaker when session storage is unavailable (e.g. unit tests) */
  }
  return false;
}

export function markLocalDown(now = Date.now()): void {
  localDownUntil = now + LOCAL_COOLDOWN_MS;
  try {
    void chrome.storage.session?.set?.({ [SESSION_KEY]: localDownUntil });
  } catch {
    /* ignore */
  }
}

export function markLocalUp(): void {
  localDownUntil = 0;
  try {
    void chrome.storage.session?.set?.({ [SESSION_KEY]: 0 });
  } catch {
    /* ignore */
  }
}

export function resetLocalBreakerForTest(): void {
  localDownUntil = 0;
}
