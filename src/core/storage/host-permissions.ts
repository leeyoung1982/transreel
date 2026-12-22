/**
 * Host permission registry and runtime origin permission helpers.
 * Keeps `host_permissions` narrowed to known video sites, CDNs, built-in AI/ASR APIs,
 * and localhost; arbitrary self-hosted endpoints and third-party podcast hosts are
 * requested dynamically via `optional_host_permissions`.
 */

export const STATIC_HOST_PERMISSIONS = [
  '*://*.youtube.com/*',
  '*://*.googlevideo.com/*',
  '*://*.netflix.com/*',
  '*://*.nflxvideo.net/*',
  '*://x.com/*',
  '*://*.x.com/*',
  '*://twitter.com/*',
  '*://*.twitter.com/*',
  '*://*.twimg.com/*',
  'https://api.openai.com/*',
  'https://api.deepseek.com/*',
  'https://generativelanguage.googleapis.com/*',
  'https://api.anthropic.com/*',
  'https://dashscope.aliyuncs.com/*',
  'https://maas.qianwenaiapi.com/*',
  'https://ap-southeast-1.maas.qwencloudapi.com/*',
  'https://api.deepgram.com/*',
  'https://api.assemblyai.com/*',
  'https://streaming.assemblyai.com/*',
  'https://stt-rt.soniox.com/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
] as const;

export const OPTIONAL_HOST_PERMISSIONS = ['https://*/*', 'http://*/*'] as const;

function parseNormalizedUrl(rawUrl: string): URL | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol === 'ws:') parsed.protocol = 'http:';
  else if (parsed.protocol === 'wss:') parsed.protocol = 'https:';
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed;
}

/**
 * Converts an http(s)/ws(s) URL into a Chrome origin match pattern without ports.
 */
export function toOriginMatchPattern(rawUrl: string): string | null {
  const parsed = parseNormalizedUrl(rawUrl);
  if (!parsed) return null;
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

export function matchesHostPattern(rawUrl: string, pattern: string): boolean {
  const parsed = parseNormalizedUrl(rawUrl);
  if (!parsed) return false;
  const m = /^(\*|https?):\/\/([^/]+)\/.*$/i.exec(pattern.trim());
  if (!m) return false;

  const patScheme = m[1].toLowerCase();
  const patHost = m[2].toLowerCase();
  const urlScheme = parsed.protocol.slice(0, -1).toLowerCase();
  const urlHost = parsed.hostname.toLowerCase();

  if (patScheme !== '*' && patScheme !== urlScheme) return false;
  if (patHost === '*') return true;
  if (patHost.startsWith('*.')) {
    const base = patHost.slice(2);
    return urlHost === base || urlHost.endsWith(`.${base}`);
  }
  return urlHost === patHost;
}

export function isStaticWhitelistedUrl(rawUrl: string): boolean {
  return STATIC_HOST_PERMISSIONS.some((pattern) => matchesHostPattern(rawUrl, pattern));
}

/**
 * Must be called synchronously as the first await inside a user gesture handler
 * (never await `contains` beforehand, or Chrome drops the gesture token).
 */
export async function requestOriginPermission(rawUrl: string): Promise<boolean> {
  const pattern = toOriginMatchPattern(rawUrl);
  if (!pattern) return false;
  if (isStaticWhitelistedUrl(rawUrl)) return true;
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true;
  try {
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

export async function hasOriginPermission(rawUrl: string): Promise<boolean> {
  const pattern = toOriginMatchPattern(rawUrl);
  if (!pattern) return false;
  if (isStaticWhitelistedUrl(rawUrl)) return true;
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}
