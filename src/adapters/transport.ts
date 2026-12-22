import type {
  BgRequest,
  BgResponseMap,
  TranscribePortInbound,
  TranscribePortOutbound,
  TranslatePortInbound,
  TranslatePortOutbound,
  WordPortInbound,
  WordPortOutbound,
} from '@/types/messages';
import type { SchedulerBatch } from '@/core/engine/lookahead';
import type { SubtitleSessionController } from '@/core/engine/controller';
import {
  sanitizeLogData,
  sanitizeLogText,
  type DiagLevel,
  type DiagScope,
  type DiagValue,
} from '@/core/debug/logger';
import { t } from '@/core/i18n';

const LANG_PREFIX_MAP: Record<string, string[]> = {
  English: ['en', 'en-us', 'en-gb'],
  简体中文: ['zh-hans', 'zh-cn', 'zh-sg', 'zh', 'cmn-hans'],
  繁體中文: ['zh-hant', 'zh-tw', 'zh-hk', 'cmn-hant'],
  日本語: ['ja', 'jp'],
  한국어: ['ko', 'kr'],
  ภาษาไทย: ['th'],
  Español: ['es'],
  Français: ['fr'],
  Deutsch: ['de'],
  Português: ['pt'],
  Italiano: ['it'],
  Русский: ['ru'],
  'Tiếng Việt': ['vi'],
  'Bahasa Indonesia': ['id', 'in'],
};

export function targetLangMatches(trackLang: string, targetLang: string): boolean {
  const norm = trackLang.toLowerCase().replace(/_/g, '-');
  const candidates = LANG_PREFIX_MAP[targetLang];
  if (!candidates) return norm.startsWith(targetLang.toLowerCase());

  if (targetLang === '简体中文') {
    if (norm.includes('hant') || norm.includes('-tw') || norm.includes('-hk')) return false;
    return norm === 'zh' || norm.startsWith('zh-hans') || norm.startsWith('zh-cn') || norm.startsWith('zh-sg');
  }
  if (targetLang === '繁體中文') {
    return norm.startsWith('zh-hant') || norm.startsWith('zh-tw') || norm.startsWith('zh-hk');
  }
  return candidates.some((prefix) => norm === prefix || norm.startsWith(`${prefix}-`));
}

/**
 * Pick the best official target-language track while avoiding forced narratives when full tracks exist.
 * For Chinese, falls back between Simplified and Traditional so regional Netflix catalogs still run at ¥0.
 */
export function findBestTargetTrack<T extends { lang: string; isForced?: boolean; isAsr?: boolean }>(
  tracks: T[],
  targetLang: string,
): T | undefined {
  if (!tracks.length) return undefined;
  const full = tracks.filter((t) => !t.isForced);
  const pool = full.length ? full : tracks;

  const findExact = (langLabel: string): T | undefined =>
    pool.find((t) => !t.isAsr && targetLangMatches(t.lang, langLabel)) ||
    pool.find((t) => targetLangMatches(t.lang, langLabel));

  const exact = findExact(targetLang);
  if (exact) return exact;

  if (targetLang === '简体中文') return findExact('繁體中文');
  if (targetLang === '繁體中文') return findExact('简体中文');
  return undefined;
}

export function isSameLanguage(langA: string, langB: string): boolean {
  if (!langA || !langB) return false;
  const a = langA.toLowerCase().split('-')[0];
  const b = langB.toLowerCase().split('-')[0];
  return a === b;
}

const getContextInvalidatedMsg = () => t('errContextInvalidated');

export function isExtensionContextValid(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

export function isContextInvalidatedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /Extension context invalidated/i.test(msg);
}

let cachedBrandIconUrl: string | null = null;

export function getBrandIconUrl(): string {
  if (cachedBrandIconUrl !== null) return cachedBrandIconUrl;
  if (!isExtensionContextValid() || typeof chrome.runtime.getURL !== 'function') {
    return '';
  }
  try {
    cachedBrandIconUrl = chrome.runtime.getURL('icons/icon128.png');
    return cachedBrandIconUrl;
  } catch {
    return '';
  }
}

export async function sendBg<T extends BgRequest['type']>(
  msg: Extract<BgRequest, { type: T }>,
): Promise<BgResponseMap[T]> {
  if (!isExtensionContextValid()) {
    return { ok: false, error: getContextInvalidatedMsg() } as BgResponseMap[T];
  }
  try {
    return (await chrome.runtime.sendMessage(msg)) as BgResponseMap[T];
  } catch (e) {
    const error = isContextInvalidatedError(e)
      ? getContextInvalidatedMsg()
      : (e as Error)?.message || t('errBgCommFailed');
    return { ok: false, error } as BgResponseMap[T];
  }
}

export function logDiag(
  level: DiagLevel,
  scope: DiagScope,
  event: string,
  detail?: string,
  data?: Record<string, DiagValue>,
): void {
  const cleanDetail = detail ? sanitizeLogText(detail) : undefined;
  const cleanData = sanitizeLogData(data);
  const tag = `[TransReel][${scope}] ${event}`;
  const args: unknown[] = cleanDetail ? [tag, cleanDetail] : [tag];
  if (cleanData) args.push(cleanData);
  try {
    if (level === 'error') console.error(...args);
    else if (level === 'warn') console.warn(...args);
    else console.info(...args);
  } catch {
    /* ignore console error */
  }
  if (!isExtensionContextValid()) return;
  try {
    void chrome.runtime
      .sendMessage({
        type: 'log-diag',
        level,
        scope,
        event,
        detail: cleanDetail,
        data: cleanData,
      } satisfies Extract<BgRequest, { type: 'log-diag' }>)
      .catch(() => {});
  } catch {
    /* ignore context invalidated */
  }
}

export function dispatchTranslateBatch(
  batch: SchedulerBatch,
  controller: SubtitleSessionController,
  onMarkTranslated: (id: number) => void,
  targetLang: string,
  mediaTitle: string,
): Promise<void> {
  return new Promise((resolve) => {
    if (batch.signal.aborted) {
      resolve();
      return;
    }
    if (!isExtensionContextValid()) {
      controller.setHudNotice(getContextInvalidatedMsg(), false);
      resolve();
      return;
    }

    let settled = false;
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: 'butea-sub-translate' });
    } catch (e) {
      controller.setHudNotice(
        isContextInvalidatedError(e) ? getContextInvalidatedMsg() : t('errBgConnectFailed'),
        false,
      );
      resolve();
      return;
    }

    let watchdog: number | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (watchdog !== null) {
        window.clearTimeout(watchdog);
        watchdog = null;
      }
      batch.signal.removeEventListener('abort', onAbort);
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
      resolve();
    };

    const onAbort = () => {
      try {
        port.postMessage({ type: 'cancel' } satisfies TranslatePortInbound);
      } catch {
        /* ignore */
      }
      finish();
    };

    watchdog = window.setTimeout(() => {
      logDiag('warn', 'translate', 'batch-watchdog-timeout', batch.batchId, {
        items: batch.items.length,
      });
      onAbort();
    }, 35_000);

    batch.signal.addEventListener('abort', onAbort, { once: true });
    port.onDisconnect.addListener(finish);

    port.onMessage.addListener((raw: TranslatePortOutbound) => {
      if (raw.batchId !== batch.batchId) return;
      if (raw.type === 'cue') {
        controller.patchCueTranslation(raw.id, raw.text, raw.final);
        if (raw.final) onMarkTranslated(raw.id);
      } else if (raw.type === 'notice') {
        controller.setHudNotice(raw.text, false);
      } else if (raw.type === 'done') {
        controller.recordBatchStats({
          translated: raw.stats.translated,
          cached: raw.stats.cached,
          cost: raw.stats.cost,
          modelLabel: raw.modelLabel,
          used: raw.used,
        });
        finish();
      } else if (raw.type === 'error') {
        logDiag('error', 'translate', 'batch-error', raw.message, {
          batchId: batch.batchId,
          items: batch.items.length,
        });
        controller.setHudNotice(raw.message, true);
        finish();
      }
    });

    const inbound: TranslatePortInbound = {
      type: 'translate-batch',
      batchId: batch.batchId,
      items: batch.items,
      context: batch.context,
      targetLang,
      mediaTitle,
    };
    try {
      port.postMessage(inbound);
    } catch {
      finish();
    }
  });
}

let activeWordPort: chrome.runtime.Port | null = null;

export function cancelWordLookupPort(): void {
  if (!activeWordPort) return;
  try {
    activeWordPort.postMessage({ type: 'cancel' } satisfies WordPortInbound);
    activeWordPort.disconnect();
  } catch {
    /* ignore */
  }
  activeWordPort = null;
}

export function startWordLookupPort(
  word: string,
  sentence: string,
  anchorRect: DOMRect,
  controller: SubtitleSessionController,
  targetLang: string,
): void {
  cancelWordLookupPort();

  controller.setWordLookup({
    word,
    sentence,
    anchorRect: {
      left: anchorRect.left,
      top: anchorRect.top,
      right: anchorRect.right,
      bottom: anchorRect.bottom,
    },
    text: '',
    loading: true,
  });

  if (!isExtensionContextValid()) {
    controller.patchWordLookup({ loading: false, error: getContextInvalidatedMsg() });
    return;
  }

  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: 'butea-sub-word' });
  } catch (e) {
    controller.patchWordLookup({
      loading: false,
      error: isContextInvalidatedError(e) ? getContextInvalidatedMsg() : t('errBgConnectFailed'),
    });
    return;
  }
  activeWordPort = port;
  let acc = '';

  port.onDisconnect.addListener(() => {
    if (activeWordPort === port) activeWordPort = null;
  });

  port.onMessage.addListener((msg: WordPortOutbound) => {
    if (activeWordPort !== port) return;
    if (msg.type === 'reset') {
      acc = '';
      controller.patchWordLookup({ text: '', loading: true });
    } else if (msg.type === 'delta') {
      acc += msg.text;
      controller.patchWordLookup({ text: acc, loading: true });
    } else if (msg.type === 'notice') {
      controller.setHudNotice(msg.text, false);
    } else if (msg.type === 'done') {
      controller.patchWordLookup({
        text: acc,
        loading: false,
        used: msg.used,
        modelLabel: msg.modelLabel,
        ms: msg.ms,
        costCny: msg.cost,
        cached: msg.cached,
      });
      activeWordPort = null;
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
    } else if (msg.type === 'error') {
      controller.patchWordLookup({ loading: false, error: msg.message });
      activeWordPort = null;
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
    }
  });

  const req: WordPortInbound = { type: 'lookup', word, sentence, targetLang };
  try {
    port.postMessage(req);
  } catch {
    controller.patchWordLookup({ loading: false, error: t('errBgConnectFailed') });
  }
}

export function startTranscribeStream(
  req: Omit<Extract<TranscribePortInbound, { type: 'start' }>, 'type'>,
  handlers: {
    onChunk: (chunk: Extract<TranscribePortOutbound, { type: 'chunk' }>) => void;
    onDone: (done: Extract<TranscribePortOutbound, { type: 'done' }>) => void;
    onError: (message: string) => void;
    onFallbackLive?: (reason: string) => void;
  },
): { cancel: () => void } {
  if (!isExtensionContextValid()) {
    handlers.onError(getContextInvalidatedMsg());
    return { cancel: () => {} };
  }

  let closed = false;
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: 'butea-sub-transcribe' });
  } catch (e) {
    handlers.onError(
      isContextInvalidatedError(e) ? getContextInvalidatedMsg() : t('errBgConnectFailed'),
    );
    return { cancel: () => {} };
  }

  const disconnect = () => {
    try {
      port.disconnect();
    } catch {
      /* ignore */
    }
  };

  port.onDisconnect.addListener(() => {
    if (closed) return;
    closed = true;
    logDiag('warn', 'asr', 'port-disconnected', req.pageUrl || req.mediaUrl || '');
    handlers.onError(t('errBgTranscribeDisconnected'));
  });

  port.onMessage.addListener((msg: TranscribePortOutbound) => {
    if (closed) return;
    if (msg.type === 'ping') return;
    if (msg.type === 'chunk') {
      handlers.onChunk(msg);
    } else if (msg.type === 'done') {
      closed = true;
      handlers.onDone(msg);
      disconnect();
    } else if (msg.type === 'fallback-live') {
      closed = true;
      logDiag('info', 'asr', 'fallback-live', msg.reason, {
        url: req.pageUrl || req.mediaUrl || '',
      });
      if (handlers.onFallbackLive) handlers.onFallbackLive(msg.reason);
      else handlers.onError(t('hudClickExtIcon'));
      disconnect();
    } else if (msg.type === 'error') {
      closed = true;
      logDiag('error', 'asr', 'stream-error', msg.message, {
        startSec: req.startSec ?? 0,
      });
      handlers.onError(msg.message);
      disconnect();
    }
  });

  try {
    port.postMessage({ type: 'start', ...req } satisfies TranscribePortInbound);
  } catch {
    closed = true;
    handlers.onError(t('errBgConnectFailed'));
    disconnect();
  }

  return {
    cancel: () => {
      if (closed) return;
      closed = true;
      try {
        port.postMessage({ type: 'cancel' } satisfies TranscribePortInbound);
      } catch {
        /* ignore */
      }
      disconnect();
    },
  };
}
