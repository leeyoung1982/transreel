export type DiagLevel = 'info' | 'warn' | 'error';
export type DiagScope = 'ui' | 'youtube' | 'netflix' | 'x' | 'asr' | 'translate' | 'bg';
export type DiagValue = string | number | boolean | null;

export interface DiagLogEntry {
  ts: number;
  level: DiagLevel;
  scope: DiagScope;
  event: string;
  detail?: string;
  data?: Record<string, DiagValue>;
}

export const DIAG_LOGS_KEY = 'butea_sub_diag_logs';
export const MAX_DIAG_LOGS = 250;

const SENSITIVE_KEY_RE = /key|token|secret|auth|cookie|password|sig|pot/i;
const QUERY_URL_RE = /(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi;
const BEARER_RE = /\bBearer\s+\S+/gi;
const SK_KEY_RE = /\bsk-[A-Za-z0-9_-]{8,}/g;

export function sanitizeUrlForLog(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const cleaned = `${u.origin}${u.pathname}`;
    return cleaned.length > 140 ? cleaned.slice(0, 140) : cleaned;
  } catch {
    const noQuery = trimmed.split(/[?#]/)[0];
    return noQuery.length > 140 ? noQuery.slice(0, 140) : noQuery;
  }
}

export function sanitizeLogText(raw: string): string {
  const masked = (raw || '')
    .replace(QUERY_URL_RE, '$1?...')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(SK_KEY_RE, '[redacted]');
  return masked.length > 240 ? `${masked.slice(0, 240)}...` : masked;
}

export function sanitizeLogData(
  data?: Record<string, DiagValue>,
): Record<string, DiagValue> | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const out: Record<string, DiagValue> = {};
  let count = 0;
  for (const [k, v] of Object.entries(data)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[redacted]';
    } else if (typeof v === 'string') {
      out[k] = sanitizeLogText(v);
    } else if (
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      v === null
    ) {
      out[k] = v;
    } else {
      out[k] = sanitizeLogText(String(v));
    }
    count++;
  }
  return count > 0 ? out : undefined;
}

export function createDiagEntry(input: {
  ts?: number;
  level: DiagLevel;
  scope: DiagScope;
  event: string;
  detail?: string;
  data?: Record<string, DiagValue>;
}): DiagLogEntry {
  const entry: DiagLogEntry = {
    ts: input.ts ?? Date.now(),
    level: input.level,
    scope: input.scope,
    event: sanitizeLogText(input.event).slice(0, 80),
  };
  if (input.detail !== undefined && input.detail !== '') {
    entry.detail = sanitizeLogText(input.detail);
  }
  const cleanData = sanitizeLogData(input.data);
  if (cleanData) {
    entry.data = cleanData;
  }
  return entry;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function formatDiagTime(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatDiagLogs(entries: DiagLogEntry[]): string {
  return entries
    .map((e) => {
      const parts = [
        `[${formatDiagTime(e.ts)}]`,
        `[${e.level.toUpperCase()}]`,
        `[${e.scope}]`,
        e.event,
      ];
      let line = parts.join(' ');
      if (e.detail) {
        line += ` | ${e.detail}`;
      }
      if (e.data) {
        const kv = Object.entries(e.data)
          .map(([k, v]) => `${k}=${v === null ? 'null' : String(v)}`)
          .join(' ');
        if (kv) line += ` | ${kv}`;
      }
      return line;
    })
    .join('\n');
}

export function trimDiagLogs(entries: DiagLogEntry[], max = MAX_DIAG_LOGS): DiagLogEntry[] {
  if (entries.length <= max) return entries;
  return entries.slice(entries.length - max);
}

let memoryLogs: DiagLogEntry[] | null = null;
let writeChain: Promise<void> = Promise.resolve();

async function ensureMemoryLogsLoaded(): Promise<DiagLogEntry[]> {
  if (memoryLogs !== null) return memoryLogs;
  try {
    const got = await chrome.storage.session.get(DIAG_LOGS_KEY);
    const arr = got?.[DIAG_LOGS_KEY];
    memoryLogs = Array.isArray(arr) ? trimDiagLogs(arr as DiagLogEntry[]) : [];
  } catch {
    memoryLogs = [];
  }
  return memoryLogs;
}

function persistMemoryLogs(snapshot: DiagLogEntry[]): void {
  writeChain = writeChain
    .then(async () => {
      try {
        await chrome.storage.session.set({ [DIAG_LOGS_KEY]: snapshot });
      } catch {
        /* session storage unavailable */
      }
    })
    .catch(() => {});
}

export async function appendDiagLog(input: {
  ts?: number;
  level: DiagLevel;
  scope: DiagScope;
  event: string;
  detail?: string;
  data?: Record<string, DiagValue>;
}): Promise<DiagLogEntry> {
  const entry = createDiagEntry(input);
  const logs = await ensureMemoryLogsLoaded();
  logs.push(entry);
  if (logs.length > MAX_DIAG_LOGS) {
    logs.splice(0, logs.length - MAX_DIAG_LOGS);
  }
  persistMemoryLogs(logs.slice());
  return entry;
}

export async function getDiagLogs(): Promise<DiagLogEntry[]> {
  const logs = await ensureMemoryLogsLoaded();
  return logs.slice();
}

export async function clearDiagLogs(): Promise<void> {
  memoryLogs = [];
  persistMemoryLogs([]);
  await writeChain;
}
