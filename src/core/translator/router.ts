import { QWEN_TARGET, type ProviderProfile, type Settings } from '@/types/settings';
import { defaultTargetLang, t } from '@/core/i18n';
import type { BatchTranslateItem } from '@/types/messages';
import { localBreakerOpen, markLocalDown, markLocalUp } from './breaker';
import { cacheGetMany, cacheSet, makeCacheKey } from './cache';
import { costOf, estimateInTokens, estimateOutTokens, priceFor, type PriceInfo } from './pricing';
import {
  isLocalProvider,
  isQwenMT,
  normalizeChatUrl,
  normalizeMessagesUrl,
  profileOf,
  sameProfile,
  usableProfile,
} from './providers';
import {
  localSinglePrompt,
  subtitleBatchSystemPrompt,
  wordLookupSystemPrompt,
  wordLookupUserPrompt,
} from './prompts';
import { addUsage, recordUsed } from './usage';

export const REQUEST_TIMEOUT_MS = 60_000;
export const LOCAL_REQUEST_TIMEOUT_MS = 18_000;
export const WORD_TIMEOUT_MS = 30_000;

export function isNonTranslatableCue(text: string): boolean {
  const stripped = (text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)|♪|>>+/g, ' ')
    .trim();
  return !/[\p{L}]/u.test(stripped);
}

function isTransportAvailabilityError(e: unknown): boolean {
  if (!e) return false;
  const err = e as Error;
  if (err.name === 'AbortError') return false;
  if (e instanceof ApiError) return true;
  if (err.message === 'TIMEOUT' || err.message === 'NO_STREAM') return true;
  return Boolean(err.message?.startsWith('NETWORK:'));
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body = '') {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export class LocalDownError extends Error {
  readonly localDown = true;
  constructor() {
    super('LOCAL_DOWN');
  }
}

export class TimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(ms: number) {
    super('TIMEOUT');
    this.timeoutMs = ms;
  }
}

export interface BatchWorkItem {
  id: number;
  text: string;
  key: string;
  aliases: number[];
}

export interface BatchEmitter {
  onCue: (msg: { id: number; text: string; final?: boolean; cached?: boolean }) => void;
  onNotice?: (text: string) => void;
}

export interface BatchUsage {
  inTok: number;
  outTok: number;
  cost: number;
}

export interface BatchResult {
  used: 'primary' | 'fallback';
  modelLabel: string;
  translated: number;
  cached: number;
  cost: number;
  inTok: number;
  outTok: number;
}

export interface WordEmitter {
  onDelta: (delta: string) => void;
  onReset: () => void;
  onNotice?: (text: string) => void;
}

export interface WordResult {
  used: 'primary' | 'fallback';
  model: string;
  modelLabel: string;
  provider: string;
  ms: number;
  cost: number;
  cached: boolean;
}

export function explainError(e: unknown): string {
  if (!e) return t('errUnknown');
  const err = e as Error & { status?: number; body?: string; timeoutMs?: number };
  if (err.name === 'AbortError') return t('errCancelled');
  if (err.message === 'NO_KEY') return t('errNoKey');
  if (err.message === 'NO_STREAM') return t('errNoStream');
  if (err.message === 'QWEN_EMPTY') return t('errQwenEmpty');
  if (err.message === 'EMPTY_TRANSLATION') return t('errEmptyTranslation');
  if (err.message === 'TIMEOUT') {
    const sec = Math.round((err.timeoutMs || REQUEST_TIMEOUT_MS) / 1000);
    return t('errRequestTimeout', { sec });
  }
  if (err.message === 'LOCAL_DOWN') return t('errLocalDown');
  if (err.message === 'PARTIAL_JSONL') return t('errPartialJsonl');
  if (err.message?.startsWith('NETWORK:')) return t('errNetworkPrefix', { detail: err.message.slice(8) });
  if (e instanceof ApiError) {
    if (e.status === 401) return t('errRouter401');
    if (e.status === 403) return t('errRouter403');
    if (e.status === 404) return t('errRouter404');
    if (e.status === 429) return t('errRouter429');
    if (e.status >= 500) return t('errRouter5xx', { status: e.status });
    return `${e.status}: ${e.body.slice(0, 160)}`;
  }
  return err.message || String(e);
}

/** Parse one JSONL line into { i, t } safely; exported for unit tests. */
export function parseJsonlLine(line: string): { i: number; t: string } | null {
  const cleaned = line
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned) as { i?: unknown; t?: unknown };
    if (typeof parsed.i === 'number' && Number.isInteger(parsed.i) && typeof parsed.t === 'string') {
      const text = parsed.t.trim();
      if (!text) return null;
      return { i: parsed.i, t: text };
    }
  } catch {
    /* partial or malformed line */
  }
  return null;
}

/** Parse numbered plain-text lines when a model ignores JSONL format. */
export function parseLineOrderFallback(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((x) => x.replace(/^\s*\d+\s*[.)、|:]\s*/, '').trim())
    .filter(Boolean);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimit(e: unknown): boolean {
  return e instanceof ApiError && e.status === 429;
}

function isFatalProviderError(e: unknown): boolean {
  if (!e) return false;
  const err = e as Error;
  if (err.name === 'AbortError') return false;
  if (err.message === 'TIMEOUT' || err.message === 'LOCAL_DOWN' || err.message === 'NO_STREAM') {
    return true;
  }
  if (e instanceof ApiError) return true;
  if (err.message?.startsWith('NETWORK:')) return true;
  return false;
}

async function retryRateLimit<T>(fn: () => Promise<T>, max = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (e) {
      if (!isRateLimit(e) || attempt >= max) throw e;
      attempt++;
      await sleep(1200 * Math.pow(2, attempt - 1));
    }
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

function makeTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number) {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (parent) {
    if (parent.aborted) ctl.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctl.signal,
    timedOut: () => timedOut,
    done() {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onAbort);
    },
  };
}

async function readSSE(res: Response, onEvent: (json: Record<string, unknown>) => void): Promise<void> {
  if (!res.body) throw new Error('NO_STREAM');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    const events = buf.split(/\r?\n\r?\n/);
    buf = events.pop() || '';
    for (const ev of events) {
      let data = '';
      for (const raw of ev.split(/\r?\n/)) {
        if (raw.startsWith('data:')) data += raw.slice(5).trim();
      }
      if (!data || data === '[DONE]') continue;
      try {
        onEvent(JSON.parse(data) as Record<string, unknown>);
      } catch {
        /* ignore malformed chunk */
      }
    }
  }
}

export async function callQwen(
  profile: ProviderProfile,
  text: string,
  targetName: string,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<void> {
  const link = makeTimeoutSignal(signal, timeoutMs);
  try {
    const url = normalizeChatUrl(profile.baseUrl);
    const isPlus = /plus/i.test(profile.model);
    const body = {
      model: profile.model,
      messages: [{ role: 'user', content: text }],
      translation_options: { source_lang: 'auto', target_lang: targetName },
      stream: !isPlus,
    };

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${profile.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: link.signal,
      });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError') {
        if (link.timedOut()) throw new TimeoutError(timeoutMs);
        return;
      }
      throw new Error(`NETWORK:${err.message || err.name || 'fetch failed'}`);
    }

    if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => ''));

    if (isPlus) {
      const j = (await res.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      const out = j?.choices?.[0]?.message?.content;
      if (out) onDelta(out);
      return;
    }

    await readSSE(res, (j) => {
      const choices = j.choices as Array<{ delta?: { content?: string } }> | undefined;
      const delta = choices?.[0]?.delta?.content;
      if (delta) onDelta(delta);
    });
  } catch (e) {
    if (link.timedOut()) throw new TimeoutError(timeoutMs);
    if ((e as Error).name === 'AbortError') return;
    throw e;
  } finally {
    link.done();
  }
}

export async function callGeneral(
  profile: ProviderProfile,
  system: string,
  user: string,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<void> {
  const link = makeTimeoutSignal(signal, timeoutMs);
  try {
    const isAnthropic = profile.provider === 'anthropic';
    const url = isAnthropic
      ? normalizeMessagesUrl(profile.baseUrl)
      : normalizeChatUrl(profile.baseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let body: Record<string, unknown>;

    if (isAnthropic) {
      headers['x-api-key'] = profile.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      body = {
        model: profile.model,
        max_tokens: 3000,
        stream: true,
        system,
        messages: [{ role: 'user', content: user }],
      };
    } else {
      if (profile.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`;
      body = {
        model: profile.model,
        max_tokens: 3000,
        temperature: 0.2,
        stream: true,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      };
    }

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: link.signal,
      });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError') {
        if (link.timedOut()) throw new TimeoutError(timeoutMs);
        return;
      }
      throw new Error(`NETWORK:${err.message || err.name || 'fetch failed'}`);
    }

    // GPT-5 / o-series compatibility: max_tokens -> max_completion_tokens
    if (!res.ok && !isAnthropic && res.status === 400) {
      const txt = await res.text().catch(() => '');
      if (/max_completion_tokens|max_tokens|temperature|unsupported/i.test(txt)) {
        delete body.max_tokens;
        delete body.temperature;
        body.max_completion_tokens = 3000;
        try {
          res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: link.signal,
          });
        } catch (e) {
          const err = e as Error;
          if (err.name === 'AbortError') {
            if (link.timedOut()) throw new TimeoutError(timeoutMs);
            return;
          }
          throw new Error(`NETWORK:${err.message || err.name || 'fetch failed'}`);
        }
        if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => txt));
      } else {
        throw new ApiError(res.status, txt);
      }
    }

    if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => ''));

    await readSSE(res, (j) => {
      const choices = j.choices as Array<{ delta?: { content?: string } }> | undefined;
      const anthropicDelta = j.delta as { text?: string } | undefined;
      const delta = choices?.[0]?.delta?.content || anthropicDelta?.text || '';
      if (delta) onDelta(delta);
    });
  } catch (e) {
    if (link.timedOut()) throw new TimeoutError(timeoutMs);
    if ((e as Error).name === 'AbortError') return;
    throw e;
  } finally {
    link.done();
  }
}

export interface RunDeps {
  callQwen?: typeof callQwen;
  callGeneral?: typeof callGeneral;
  cacheGetMany?: typeof cacheGetMany;
  cacheSet?: typeof cacheSet;
  addUsage?: typeof addUsage;
  recordUsed?: typeof recordUsed;
}

async function runQwenBatch(
  profile: ProviderProfile,
  pending: BatchWorkItem[],
  targetLang: string,
  emitCue: (item: BatchWorkItem, text: string, final: boolean) => void,
  signal: AbortSignal | undefined,
  usage: BatchUsage,
  price: PriceInfo,
  deps: Required<RunDeps>,
): Promise<void> {
  const targetName = QWEN_TARGET[targetLang] || targetLang;
  const batches: BatchWorkItem[][] = [];
  let cur: BatchWorkItem[] = [];
  let chars = 0;

  for (const item of pending) {
    if (cur.length >= 5 || chars + item.text.length > 3200) {
      if (cur.length) batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(item);
    chars += item.text.length;
  }
  if (cur.length) batches.push(cur);

  for (let bi = 0; bi < batches.length; bi++) {
    const batch = batches[bi];
    if (signal?.aborted) return;

    if (batch.length === 1) {
      await runQwenOne(profile, batch[0], targetName, emitCue, signal, usage, price, deps);
    } else {
      const joined = batch.map((it) => it.text.replace(/\s*\n+\s*/g, ' ').trim()).join('\n\n');
      let acc = '';
      let ok = false;
      try {
        await retryRateLimit(async () => {
          acc = '';
          await deps.callQwen(profile, joined, targetName, (d) => {
            acc += d;
          }, signal);
        });
        const parts = acc
          .split(/\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (parts.length === batch.length) {
          for (let k = 0; k < batch.length; k++) {
            const item = batch[k];
            const out = parts[k];
            await deps.cacheSet(item.key, out);
            emitCue(item, out, true);
            const inT = estimateInTokens(item.text);
            const outT = estimateOutTokens(out);
            usage.inTok += inT;
            usage.outTok += outT;
            usage.cost += costOf(inT, outT, price);
          }
          ok = true;
        }
      } catch (e) {
        if (isRateLimit(e) || signal?.aborted) throw e;
        // Fallback to single-line calls when paragraph count mismatches
      }
      if (!ok && !signal?.aborted) {
        for (const item of batch) {
          await runQwenOne(profile, item, targetName, emitCue, signal, usage, price, deps);
        }
      }
    }

    if (bi < batches.length - 1 && !signal?.aborted) await sleep(100);
  }
}

async function runQwenOne(
  profile: ProviderProfile,
  item: BatchWorkItem,
  targetName: string,
  emitCue: (item: BatchWorkItem, text: string, final: boolean) => void,
  signal: AbortSignal | undefined,
  usage: BatchUsage,
  price: PriceInfo,
  deps: Required<RunDeps>,
): Promise<void> {
  let acc = '';
  await retryRateLimit(async () => {
    acc = '';
    await deps.callQwen(profile, item.text, targetName, (d) => {
      acc += d;
    }, signal);
  });
  if (signal?.aborted) return;
  const out = acc.trim();
  if (!out) throw new Error('QWEN_EMPTY');
  await deps.cacheSet(item.key, out);
  emitCue(item, out, true);
  const inT = estimateInTokens(item.text);
  const outT = estimateOutTokens(out);
  usage.inTok += inT;
  usage.outTok += outT;
  usage.cost += costOf(inT, outT, price);
}

async function runLocalBatch(
  profile: ProviderProfile,
  pending: BatchWorkItem[],
  targetLang: string,
  emitCue: (item: BatchWorkItem, text: string, final: boolean) => void,
  signal: AbortSignal | undefined,
  usage: BatchUsage,
  deps: Required<RunDeps>,
): Promise<void> {
  let fatal: unknown = null;
  const failed: unknown[] = [];

  await mapLimit(pending, 2, async (item) => {
    if (signal?.aborted || fatal) return;
    let acc = '';
    let lastPost = 0;
    try {
      await retryRateLimit(async () => {
        acc = '';
        await deps.callGeneral(
          profile,
          localSinglePrompt(targetLang),
          item.text,
          (d) => {
            acc += d;
            const now = Date.now();
            if (now - lastPost >= 100 && !fatal) {
              lastPost = now;
              emitCue(item, acc, false);
            }
          },
          signal,
          LOCAL_REQUEST_TIMEOUT_MS,
        );
      });
    } catch (e) {
      if (signal?.aborted) return;
      if (isFatalProviderError(e)) {
        fatal = e;
        throw e;
      }
      failed.push(e);
      return;
    }
    if (signal?.aborted || fatal) return;
    const out = acc.trim();
    if (!out) {
      emitCue(item, item.text, true);
      return;
    }
    await deps.cacheSet(item.key, out);
    emitCue(item, out, true);
    usage.inTok += estimateInTokens(item.text);
    usage.outTok += estimateOutTokens(out);
  });

  if (fatal) throw fatal;
  if (failed.length) throw failed[0];
}

async function runGeneralBatch(
  profile: ProviderProfile,
  pending: BatchWorkItem[],
  targetLang: string,
  context: { mediaTitle?: string; priorContext?: string[] },
  emitCue: (item: BatchWorkItem, text: string, final: boolean) => void,
  signal: AbortSignal | undefined,
  usage: BatchUsage,
  price: PriceInfo,
  deps: Required<RunDeps>,
): Promise<void> {
  const chunks: BatchWorkItem[][] = [];
  let cur: BatchWorkItem[] = [];
  let chars = 0;

  for (const it of pending) {
    if (cur.length && (cur.length >= 8 || chars + it.text.length > 4000)) {
      chunks.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += it.text.length;
  }
  if (cur.length) chunks.push(cur);

  const system = subtitleBatchSystemPrompt(targetLang, context);
  const failures: unknown[] = [];
  let fatal: unknown = null;

  await mapLimit(chunks, 2, async (chunk) => {
    if (signal?.aborted || fatal) return;
    const user = chunk.map((it, k) => `${k + 1}|${it.text}`).join('\n');
    let acc = '';
    let lineBuf = '';
    const doneIds = new Set<number>();

    const consume = (line: string) => {
      const obj = parseJsonlLine(line);
      if (!obj) return;
      const item = chunk[obj.i - 1];
      if (!item || doneIds.has(item.id)) return;
      doneIds.add(item.id);
      emitCue(item, obj.t, true);
      void deps.cacheSet(item.key, obj.t);
    };

    try {
      await retryRateLimit(async () => {
        acc = '';
        lineBuf = '';
        await deps.callGeneral(
          profile,
          system,
          user,
          (d) => {
            acc += d;
            lineBuf += d;
            let idx: number;
            while ((idx = lineBuf.indexOf('\n')) >= 0) {
              const ln = lineBuf.slice(0, idx);
              lineBuf = lineBuf.slice(idx + 1);
              consume(ln);
            }
          },
          signal,
        );
      });
      if (lineBuf.trim()) consume(lineBuf);
      if (signal?.aborted) return;

      if (!doneIds.size && acc.trim()) {
        const lines = parseLineOrderFallback(acc);
        chunk.forEach((item, k) => {
          if (lines[k]) {
            doneIds.add(item.id);
            emitCue(item, lines[k], true);
            void deps.cacheSet(item.key, lines[k]);
          }
        });
      }

      if (doneIds.size !== chunk.length) throw new Error('PARTIAL_JSONL');

      const inT = estimateInTokens(user) + estimateInTokens(system);
      const outT = estimateOutTokens(acc);
      usage.inTok += inT;
      usage.outTok += outT;
      usage.cost += costOf(inT, outT, price);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (isFatalProviderError(e)) {
        fatal = e;
        throw e;
      }
      failures.push(e);
    }
  });

  if (fatal) throw fatal;
  if (failures.length) throw failures[0];
}

async function runWithProfile(
  profile: ProviderProfile,
  pending: BatchWorkItem[],
  targetLang: string,
  context: { mediaTitle?: string; priorContext?: string[] },
  emitCue: (item: BatchWorkItem, text: string, final: boolean) => void,
  signal: AbortSignal | undefined,
  usage: BatchUsage,
  deps: Required<RunDeps>,
): Promise<void> {
  if (await localBreakerOpen(profile)) throw new LocalDownError();
  const price = priceFor(profile);
  try {
    if (isQwenMT(profile)) {
      await runQwenBatch(profile, pending, targetLang, emitCue, signal, usage, price, deps);
    } else if (isLocalProvider(profile.provider)) {
      await runLocalBatch(profile, pending, targetLang, emitCue, signal, usage, deps);
    } else {
      await runGeneralBatch(profile, pending, targetLang, context, emitCue, signal, usage, price, deps);
    }
    if (isLocalProvider(profile.provider)) markLocalUp();
  } catch (e) {
    if (isLocalProvider(profile.provider) && !(e instanceof LocalDownError) && isTransportAvailabilityError(e)) {
      markLocalDown();
    }
    throw e;
  }
}

export async function runBatchTranslate(
  settings: Settings,
  items: BatchTranslateItem[],
  emitter: BatchEmitter,
  options?: {
    targetLang?: string;
    context?: string[];
    mediaTitle?: string;
    signal?: AbortSignal;
    deps?: RunDeps;
  },
): Promise<BatchResult> {
  const deps: Required<RunDeps> = {
    callQwen: options?.deps?.callQwen ?? callQwen,
    callGeneral: options?.deps?.callGeneral ?? callGeneral,
    cacheGetMany: options?.deps?.cacheGetMany ?? cacheGetMany,
    cacheSet: options?.deps?.cacheSet ?? cacheSet,
    addUsage: options?.deps?.addUsage ?? addUsage,
    recordUsed: options?.deps?.recordUsed ?? recordUsed,
  };

  const primary = profileOf(settings, 'primary');
  const fallback = profileOf(settings, 'fallback');
  const primaryUsable = usableProfile(primary);
  const canFallback =
    Boolean(settings.fallbackEnabled) && usableProfile(fallback) && !sameProfile(primary, fallback);

  if (!primaryUsable && !canFallback) throw new Error('NO_KEY');

  const targetLang = options?.targetLang || settings.targetLang || defaultTargetLang();
  const context = {
    mediaTitle: options?.mediaTitle,
    priorContext: options?.context?.slice(-2),
  };

  const cleanItems = items.filter((it) => typeof it.text === 'string' && it.text.trim().length > 0);
  if (!cleanItems.length) {
    return {
      used: 'primary',
      modelLabel: priceFor(primary).label,
      translated: 0,
      cached: 0,
      cost: 0,
      inTok: 0,
      outTok: 0,
    };
  }

  // Deduplicate identical lines within the batch
  const uniqTexts: string[] = [];
  const seenText = new Set<string>();
  for (const it of cleanItems) {
    if (!seenText.has(it.text)) {
      seenText.add(it.text);
      uniqTexts.push(it.text);
    }
  }

  const primaryKeys = uniqTexts.map((t) => makeCacheKey(t, targetLang, primary.model, primary.provider));
  const cachedRows = primaryUsable ? await deps.cacheGetMany(primaryKeys) : uniqTexts.map(() => null);
  const cacheByText = new Map<string, string>();
  uniqTexts.forEach((t, i) => {
    const hit = cachedRows[i];
    if (hit?.text) cacheByText.set(t, hit.text);
  });

  const pending: BatchWorkItem[] = [];
  const pendingByText = new Map<string, BatchWorkItem>();
  let cachedCount = 0;

  for (const it of cleanItems) {
    if (isNonTranslatableCue(it.text)) {
      emitter.onCue({ id: it.id, text: it.text, final: true, cached: true });
      cachedCount++;
      continue;
    }
    const hit = cacheByText.get(it.text);
    if (hit) {
      emitter.onCue({ id: it.id, text: hit, final: true, cached: true });
      cachedCount++;
      continue;
    }
    const leader = pendingByText.get(it.text);
    if (leader) {
      leader.aliases.push(it.id);
      continue;
    }
    const work: BatchWorkItem = {
      id: it.id,
      text: it.text,
      key: makeCacheKey(it.text, targetLang, primary.model, primary.provider),
      aliases: [],
    };
    pendingByText.set(it.text, work);
    pending.push(work);
  }

  const doneIds = new Set<number>();
  const aliasServed = new Set<number>();
  const emitCue = (item: BatchWorkItem, text: string, final: boolean) => {
    if (final) doneIds.add(item.id);
    emitter.onCue({ id: item.id, text, final });
    if (final && item.aliases.length) {
      for (const aliasId of item.aliases) {
        doneIds.add(aliasId);
        aliasServed.add(aliasId);
        emitter.onCue({ id: aliasId, text, final: true, cached: true });
      }
    }
  };

  const usage: BatchUsage = { inTok: 0, outTok: 0, cost: 0 };
  let used: 'primary' | 'fallback' = 'primary';

  const runFallbackFor = async (rest: BatchWorkItem[], noticeText: string): Promise<boolean> => {
    const fbKeys = rest.map((it) => makeCacheKey(it.text, targetLang, fallback.model, fallback.provider));
    const fbCached = await deps.cacheGetMany(fbKeys);
    const todo: BatchWorkItem[] = [];
    rest.forEach((it, idx) => {
      const hit = fbCached[idx];
      if (hit?.text) {
        cachedCount++;
        emitCue(it, hit.text, true);
      } else {
        todo.push({ ...it, key: fbKeys[idx] });
      }
    });
    if (todo.length) {
      emitter.onNotice?.(noticeText);
      await runWithProfile(fallback, todo, targetLang, context, emitCue, options?.signal, usage, deps);
      return true;
    }
    return false;
  };

  if (pending.length && !options?.signal?.aborted) {
    if (primaryUsable) {
      try {
        await runWithProfile(primary, pending, targetLang, context, emitCue, options?.signal, usage, deps);
      } catch (e) {
        if (options?.signal?.aborted) throw e;
        if (!canFallback) throw e;
        const rest = pending.filter((it) => !doneIds.has(it.id));
        if (!rest.length) throw e;
        if (await runFallbackFor(rest, t('noticeFallbackFailed', { label: priceFor(fallback).label }))) {
          used = 'fallback';
        }
      }
    } else if (canFallback) {
      if (await runFallbackFor(pending, t('noticeFallbackNoKey', { label: priceFor(fallback).label }))) {
        used = 'fallback';
      }
    }
  }

  const servedProfile = used === 'fallback' ? fallback : primary;
  const modelLabel = priceFor(servedProfile).label;
  await deps.addUsage(usage.cost, usage.inTok, usage.outTok);
  await deps.recordUsed(servedProfile, modelLabel, used);

  return {
    used,
    modelLabel,
    translated: Math.max(0, doneIds.size - aliasServed.size),
    cached: cachedCount + aliasServed.size,
    cost: usage.cost,
    inTok: usage.inTok,
    outTok: usage.outTok,
  };
}

export async function runWordLookup(
  settings: Settings,
  word: string,
  sentence: string,
  emitter: WordEmitter,
  options?: {
    targetLang?: string;
    signal?: AbortSignal;
    deps?: RunDeps;
  },
): Promise<WordResult> {
  const deps: Required<RunDeps> = {
    callQwen: options?.deps?.callQwen ?? callQwen,
    callGeneral: options?.deps?.callGeneral ?? callGeneral,
    cacheGetMany: options?.deps?.cacheGetMany ?? cacheGetMany,
    cacheSet: options?.deps?.cacheSet ?? cacheSet,
    addUsage: options?.deps?.addUsage ?? addUsage,
    recordUsed: options?.deps?.recordUsed ?? recordUsed,
  };

  const primary = profileOf(settings, 'primary');
  const fallback = profileOf(settings, 'fallback');
  const primaryUsable = usableProfile(primary);
  const canFallback =
    Boolean(settings.fallbackEnabled) && usableProfile(fallback) && !sameProfile(primary, fallback);

  if (!primaryUsable && !canFallback) throw new Error('NO_KEY');

  const cleanWord = word.trim().slice(0, 80);
  const cleanSentence = sentence.trim().slice(0, 500);
  if (!cleanWord) throw new Error('EMPTY_TRANSLATION');

  const targetLang = options?.targetLang || settings.targetLang || defaultTargetLang();
  const keyFor = (p: ProviderProfile) =>
    makeCacheKey(`word|${cleanWord}|${cleanSentence}`, targetLang, p.model, p.provider);

  if (primaryUsable) {
    const cached = await deps.cacheGetMany([keyFor(primary)]);
    if (cached[0]?.text) {
      emitter.onDelta(cached[0].text);
      return {
        used: 'primary',
        model: primary.model,
        modelLabel: priceFor(primary).label,
        provider: primary.provider,
        ms: 0,
        cost: 0,
        cached: true,
      };
    }
  }

  let acc = '';
  const onDelta = (d: string) => {
    if (options?.signal?.aborted) return;
    acc += d;
    emitter.onDelta(d);
  };

  const tryOnce = async (profile: ProviderProfile) => {
    acc = '';
    await retryRateLimit(async () => {
      acc = '';
      if (isQwenMT(profile)) {
        // Qwen-MT only translates text; send clean word directly for quick lookup
        await deps.callQwen(
          profile,
          cleanWord,
          QWEN_TARGET[targetLang] || targetLang,
          onDelta,
          options?.signal,
          WORD_TIMEOUT_MS,
        );
      } else if (profile.provider === 'local-hy') {
        // Hy-MT3 is translation-only; send bare word with localSinglePrompt like TransLeaf
        await deps.callGeneral(
          profile,
          localSinglePrompt(targetLang),
          cleanWord,
          onDelta,
          options?.signal,
          WORD_TIMEOUT_MS,
        );
      } else {
        await deps.callGeneral(
          profile,
          wordLookupSystemPrompt(targetLang),
          wordLookupUserPrompt(cleanWord, cleanSentence),
          onDelta,
          options?.signal,
          WORD_TIMEOUT_MS,
        );
      }
    });
  };

  const startedAt = Date.now();
  let served = primary;
  let fellBack = false;
  const breakerOpen = primaryUsable && (await localBreakerOpen(primary));

  if (!primaryUsable || breakerOpen) {
    if (!canFallback) throw breakerOpen ? new LocalDownError() : new Error('NO_KEY');
    served = fallback;
    fellBack = true;
    emitter.onNotice?.(
      breakerOpen
        ? t('noticeFallbackCooldown', { label: priceFor(fallback).label })
        : t('noticeFallbackNoKey', { label: priceFor(fallback).label }),
    );
    await tryOnce(fallback);
  } else {
    try {
      await tryOnce(primary);
      if (isLocalProvider(primary.provider)) markLocalUp();
    } catch (e) {
      if (options?.signal?.aborted) throw e;
      if (isLocalProvider(primary.provider)) markLocalDown();
      if (!canFallback) throw e;
      served = fallback;
      fellBack = true;
      emitter.onReset();
      emitter.onNotice?.(t('noticeFallbackFailed', { label: priceFor(fallback).label }));
      await tryOnce(fallback);
    }
  }

  const out = acc.trim();
  if (!out) throw new Error('EMPTY_TRANSLATION');
  await deps.cacheSet(keyFor(served), out);

  const inT = estimateInTokens(cleanWord + cleanSentence);
  const outT = estimateOutTokens(out);
  const price = priceFor(served);
  const cost = costOf(inT, outT, price);
  await deps.addUsage(cost, inT, outT);
  await deps.recordUsed(served, price.label, fellBack ? 'fallback' : 'primary');

  return {
    used: fellBack ? 'fallback' : 'primary',
    model: served.model,
    modelLabel: price.label,
    provider: served.provider,
    ms: Date.now() - startedAt,
    cost,
    cached: false,
  };
}
