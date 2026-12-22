import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  createIdleLiveSession,
  type LiveAsrSession,
  type LiveSegment,
} from '@/types/asr';
import type { Settings } from '@/types/settings';
import type {
  AsrSessionBroadcast,
  TabCommand,
  TabCommandResponse,
  TabTranscriptSnapshot,
  WordPortInbound,
  WordPortOutbound,
} from '@/types/messages';
import { getSettings } from '@/core/storage/settings';
import { isStaticWhitelistedUrl, requestOriginPermission } from '@/core/storage/host-permissions';
import { tokenizeSubtitle } from '@/core/parsers/cue-merger';
import { exportSegmentsToMarkdown, exportSegmentsToSrt } from '@/core/asr/export';
import { isCapturablePageUrl } from '@/core/asr/protocols';
import { sendBg } from '@/adapters/transport';
import { getAsrPresetLabel } from '@/core/i18n';
import { useI18n } from '@/core/i18n/useI18n';
import { GearIcon } from '@/ui/components/Icons';

type SpMode = 'bilingual' | 'translation' | 'original';

interface InlineLookup {
  word: string;
  text: string;
  loading: boolean;
  error?: string;
  foot?: {
    modelLabel: string;
    used: 'primary' | 'fallback';
    cached: boolean;
    ms: number;
    cost: number;
  };
}

function isVideoSiteUrl(url: string): boolean {
  return /^https?:\/\/([^/]+\.)?(youtube\.com|netflix\.com|x\.com|twitter\.com)(\/|$)/i.test(url);
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

function formatMs(ms: number): string {
  return formatDuration(ms / 1000);
}

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const { locale, t, formatCost } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [session, setSession] = useState<LiveAsrSession>(createIdleLiveSession());
  const [tabId, setTabId] = useState<number | null>(null);
  const [tabUrl, setTabUrl] = useState('');
  const [tabTranscript, setTabTranscript] = useState<TabTranscriptSnapshot | null>(null);
  const [mode, setMode] = useState<SpMode>('bilingual');
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [lookup, setLookup] = useState<InlineLookup | null>(null);
  const [startError, setStartError] = useState('');

  const feedRef = useRef<HTMLElement | null>(null);
  const activeCueRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);
  const ignoreScrollUntilRef = useRef(0);
  const wordPortRef = useRef<chrome.runtime.Port | null>(null);
  const lastTranscriptSigRef = useRef('');
  const closedInpageTabRef = useRef<number | null>(null);

  useEffect(() => {
    document.title = t('podcastLiveTitle');
    document.documentElement.lang = locale;
    setStartError('');
  }, [locale, t]);

  useEffect(() => {
    void (async () => {
      const [s, sessRes] = await Promise.all([
        getSettings(),
        sendBg({ type: 'asr-get-session' }),
      ]);
      setSettings(s);
      if (sessRes?.ok) setSession(sessRes.session);
    })();

    const syncActiveTab = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        setTabId(tab?.id ?? null);
        setTabUrl(tab?.url || '');
      } catch {
        /* ignore */
      }
    };
    void syncActiveTab();

    const onActivated = () => void syncActiveTab();
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
      if (tab.active && (info.url || info.status === 'complete')) {
        setTabId(id);
        setTabUrl(tab.url || '');
      }
    };

    const onMessage = (msg: unknown) => {
      const rec = msg as AsrSessionBroadcast | undefined;
      if (rec?.type === 'asr-session-updated' && rec.session) {
        setSession(rec.session);
      }
    };
    const onStorage = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local') {
        void getSettings().then(setSettings);
      }
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.runtime.onMessage.addListener(onMessage);
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorage);
      try {
        wordPortRef.current?.disconnect();
      } catch {
        /* ignore */
      }
    };
  }, []);

  useEffect(() => {
    lastTranscriptSigRef.current = '';
    if (tabId === null || !isVideoSiteUrl(tabUrl)) {
      setTabTranscript(null);
      return;
    }

    if (closedInpageTabRef.current !== tabId) {
      closedInpageTabRef.current = tabId;
      void chrome.tabs
        .sendMessage(tabId, { type: 'close-inpage-sidebar' } satisfies TabCommand)
        .catch(() => {});
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const res = (await chrome.tabs.sendMessage(
          tabId,
          { type: 'get-transcript' } satisfies TabCommand,
        )) as TabCommandResponse | undefined;
        if (cancelled) return;
        const tr = res?.ok ? res.transcript ?? null : null;
        const lastTransLen = tr?.cues.length
          ? tr.cues.reduce((sum, c) => sum + (c.translation?.length || 0) + (c.nativeTranslation?.length || 0), 0)
          : 0;
        const sig = tr
          ? `${tr.platform}:${tr.mediaId}:${tr.activeCueIndex}:${tr.cues.length}:${tr.displayMode}:${tr.strategy}:${tr.transcribingMedia ? 1 : 0}:${tr.canTranscribeMedia ? 1 : 0}:${lastTransLen}`
          : 'null';
        if (sig !== lastTranscriptSigRef.current) {
          lastTranscriptSigRef.current = sig;
          setTabTranscript(tr);
        }
      } catch {
        if (!cancelled) {
          lastTranscriptSigRef.current = 'null';
          setTabTranscript(null);
        }
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tabId, tabUrl]);

  const sendTab = async (cmd: TabCommand) => {
    if (tabId === null) return;
    try {
      await chrome.tabs.sendMessage(tabId, cmd);
    } catch {
      /* ignore */
    }
  };

  const isCapturing = session.state === 'capturing' || session.state === 'loading';
  const isPreload = session.mode === 'preload' && isCapturing;

  useEffect(() => {
    if (session.mode !== 'preload' || session.state !== 'capturing') return;
    void sendBg({ type: 'asr-sync-preload' });
    const timer = window.setInterval(() => {
      void sendBg({ type: 'asr-sync-preload' });
    }, 650);
    return () => window.clearInterval(timer);
  }, [session.mode, session.state]);
  const showVideoView =
    !isCapturing &&
    Boolean(tabTranscript && (tabTranscript.cues.length > 0 || tabTranscript.canTranscribeMedia));
  const activeMode: SpMode =
    showVideoView && tabTranscript && tabTranscript.displayMode !== 'off'
      ? tabTranscript.displayMode
      : mode;

  const scrollToBottom = () => {
    const el = feedRef.current;
    if (!el) return;
    ignoreScrollUntilRef.current = performance.now() + 80;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      if (!autoScrollRef.current || !feedRef.current) return;
      ignoreScrollUntilRef.current = performance.now() + 80;
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    });
  };

  const handleFeedScroll = () => {
    if (performance.now() < ignoreScrollUntilRef.current) return;
    if (showVideoView) return;
    const el = feedRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = dist <= 48;
    if (nearBottom !== autoScrollRef.current) {
      autoScrollRef.current = nearBottom;
      setAutoScroll(nearBottom);
    }
  };

  const lastSeg = session.segments[session.segments.length - 1];
  const prevSeg = session.segments[session.segments.length - 2];
  const scrollKey = `${session.segments.length}:${lastSeg?.translation?.length ?? 0}:${lastSeg?.pending ? 1 : 0}:${prevSeg?.translation?.length ?? 0}:${prevSeg?.pending ? 1 : 0}:${session.interimText.length}:${session.interimTranslation?.length ?? 0}:${lookup ? 1 : 0}`;

  useLayoutEffect(() => {
    if (showVideoView || isPreload || !autoScrollRef.current || query.trim()) return;
    scrollToBottom();
  }, [showVideoView, isPreload, scrollKey, autoScroll, query]);

  useEffect(() => {
    if (!showVideoView || !autoScrollRef.current || query.trim() || !activeCueRef.current) return;
    ignoreScrollUntilRef.current = performance.now() + 250;
    activeCueRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [showVideoView, tabTranscript?.activeCueIndex, query, autoScroll]);

  useEffect(() => {
    if (!isPreload || !autoScrollRef.current || query.trim() || !activeCueRef.current) return;
    ignoreScrollUntilRef.current = performance.now() + 250;
    activeCueRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [isPreload, session.activeIndex, query, autoScroll]);

  const filteredLive = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return session.segments;
    return session.segments.filter(
      (s) =>
        s.original.toLowerCase().includes(q) || (s.translation || '').toLowerCase().includes(q),
    );
  }, [session.segments, query]);

  const filteredVideo = useMemo(() => {
    if (!tabTranscript) return [];
    const q = query.trim().toLowerCase();
    return tabTranscript.cues
      .map((cue, index) => ({ cue, index }))
      .filter(({ cue }) => {
        if (!q) return true;
        const trans =
          (tabTranscript.strategy === 'native-dual' ? cue.nativeTranslation : cue.translation) ||
          cue.translation ||
          cue.nativeTranslation ||
          '';
        return cue.original.toLowerCase().includes(q) || trans.toLowerCase().includes(q);
      });
  }, [tabTranscript, query]);

  const exportSegments: LiveSegment[] = useMemo(() => {
    if (showVideoView && tabTranscript) {
      return tabTranscript.cues.map((c) => ({
        id: c.id,
        startMs: c.startMs,
        endMs: c.endMs,
        original: c.original,
        translation:
          tabTranscript.strategy === 'native-dual'
            ? c.nativeTranslation || c.translation || ''
            : c.translation || c.nativeTranslation || '',
        pending: Boolean(c.pending),
      }));
    }
    return session.segments;
  }, [showVideoView, tabTranscript, session.segments]);

  const handleModeChange = (nextMode: SpMode) => {
    setMode(nextMode);
    if (showVideoView) {
      void sendTab({ type: 'set-display-mode', mode: nextMode });
    }
  };

  const handleStartCurrentTab = async () => {
    setStartError('');
    if (
      tabUrl &&
      isCapturablePageUrl(tabUrl) &&
      settings?.asr.provider === 'deepgram' &&
      !isStaticWhitelistedUrl(tabUrl)
    ) {
      await requestOriginPermission(tabUrl);
    }
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setStartError(t('spTabNotFound'));
        return;
      }
      if (!isCapturablePageUrl(tab.url)) {
        setStartError(t('spNotCapturable'));
        return;
      }
      const res = await sendBg({
        type: 'smart-asr-start',
        tabId: tab.id,
        title: tab.title || t('webAudioFallback'),
        url: tab.url || '',
      });
      if (!res.ok) setStartError(res.error || t('spStartFailed'));
      else if (res.session) setSession(res.session);
    } catch (e) {
      setStartError((e as Error)?.message || t('spStartFromPopup'));
    }
  };

  const handleStop = async () => {
    const res = await sendBg({ type: 'asr-stop' });
    if (res?.session) setSession(res.session);
  };

  const handleClear = async () => {
    const res = await sendBg({ type: 'asr-clear-session' });
    if (res?.session) setSession(res.session);
  };

  const handleWordClick = (word: string, sentence: string) => {
    try {
      wordPortRef.current?.postMessage({ type: 'cancel' } satisfies WordPortInbound);
      wordPortRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    setLookup({ word, text: '', loading: true });
    const port = chrome.runtime.connect({ name: 'butea-sub-word' });
    wordPortRef.current = port;
    let acc = '';
    port.onMessage.addListener((msg: WordPortOutbound) => {
      if (wordPortRef.current !== port) return;
      if (msg.type === 'reset') {
        acc = '';
        setLookup({ word, text: '', loading: true });
      } else if (msg.type === 'delta') {
        acc += msg.text;
        setLookup({ word, text: acc, loading: true });
      } else if (msg.type === 'done') {
        setLookup({
          word,
          text: acc,
          loading: false,
          foot: {
            modelLabel: msg.modelLabel,
            used: msg.used,
            cached: msg.cached,
            ms: msg.ms,
            cost: msg.cost,
          },
        });
        wordPortRef.current = null;
        try {
          port.disconnect();
        } catch {
          /* ignore */
        }
      } else if (msg.type === 'error') {
        setLookup({ word, text: '', loading: false, error: msg.message });
        wordPortRef.current = null;
        try {
          port.disconnect();
        } catch {
          /* ignore */
        }
      }
    });
    port.postMessage({
      type: 'lookup',
      word,
      sentence,
      targetLang: settings?.targetLang,
    } satisfies WordPortInbound);
  };

  const isBusy = session.state === 'starting' || session.state === 'stopping' || session.state === 'loading';
  const asrConfigured = Boolean(
    settings && (settings.asr.provider === 'local-ws' ? settings.asr.wsUrl : settings.asr.apiKey.trim()),
  );
  const asrLabel = getAsrPresetLabel(settings?.asr.provider || session.provider, locale);
  const activeTitle = showVideoView
    ? tabTranscript?.title || t('videoDualTitle')
    : session.tabTitle || t('podcastLiveTitle');
  const safeSlug = activeTitle.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40) || 'transreel';

  return (
    <div className="sp-shell">
      <header className="sp-head">
        <div className="sp-row">
          <div className="sp-title-wrap">
            <div className="sp-title">
              <span
                className={`sp-dot${isCapturing || (showVideoView && tabTranscript?.displayMode !== 'off') ? ' live' : ''}${isCapturing && session.audioActive ? ' active' : ''}`}
              />
              <span>{activeTitle}</span>
            </div>
            <div className="sp-meta">
              {showVideoView && tabTranscript
                ? tabTranscript.strategy === 'native-dual'
                  ? t('cueCountOfficial', { count: tabTranscript.cues.length })
                  : t('cueCountAi', { count: tabTranscript.cues.length })
                : isPreload
                  ? `${t('cueCountPreload', { count: session.segments.length })}${session.mtCostCny > 0 ? ` · ${formatCost(session.asrCostCny + session.mtCostCny)}` : ''}`
                  : isCapturing
                    ? t('liveRunningStatus', {
                        duration: formatDuration(session.durationSec),
                        asrCost: formatCost(session.asrCostCny, 3),
                        mtCost: formatCost(session.mtCostCny, 4),
                      })
                    : session.segments.length
                      ? t('liveStoppedStatus', {
                          count: session.segments.length,
                          totalCost: formatCost(session.asrCostCny + session.mtCostCny),
                        })
                      : `${asrLabel} · ${asrConfigured ? t('asrReady') : t('asrNotConfigured')}`}
            </div>
          </div>

          {showVideoView && tabTranscript && tabTranscript.cues.length === 0 && tabTranscript.canTranscribeMedia ? (
            <button
              type="button"
              className="primary-btn"
              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
              disabled={tabTranscript.transcribingMedia}
              onClick={() => void sendTab({ type: 'trigger-media-asr' })}
            >
              {tabTranscript.transcribingMedia ? t('generating') : t('startAiSubtitles')}
            </button>
          ) : isCapturing ? (
            <button
              type="button"
              className="primary-btn"
              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
              disabled={session.state === 'stopping'}
              onClick={() => void handleStop()}
            >
              {t('stop')}
            </button>
          ) : (
            <button
              type="button"
              className="primary-btn"
              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
              disabled={isBusy}
              onClick={() => void handleStartCurrentTab()}
            >
              {session.state === 'loading' ? t('generating') : t('startAiSubtitles')}
            </button>
          )}
        </div>

        {(session.error || startError) && !showVideoView && (
          <div className="sp-err">{startError || session.error}</div>
        )}

        <div className="sp-row">
          <div className="seg">
            {(
              [
                ['bilingual', 'modeBilingual'],
                ['translation', 'modeTranslation'],
                ['original', 'modeOriginal'],
              ] as const
            ).map(([m, labelKey]) => (
              <button
                key={m}
                type="button"
                className={activeMode === m ? 'on' : ''}
                onClick={() => handleModeChange(m)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
          <div className="sp-actions">
            {showVideoView && tabTranscript?.hasNativeTarget && (
              <button
                type="button"
                className="sp-mini-btn"
                onClick={() =>
                  void sendTab({
                    type: 'set-strategy',
                    strategy: tabTranscript.strategy === 'native-dual' ? 'ai' : 'native-dual',
                  })
                }
              >
                {tabTranscript.strategy === 'native-dual' ? t('officialShort') : t('aiShort')}
              </button>
            )}
            <button
              type="button"
              className="sp-mini-btn"
              disabled={!exportSegments.length}
              onClick={() =>
                downloadText(
                  `${safeSlug}.md`,
                  exportSegmentsToMarkdown(activeTitle, exportSegments),
                  'text/markdown;charset=utf-8',
                )
              }
            >
              MD
            </button>
            <button
              type="button"
              className="sp-mini-btn"
              disabled={!exportSegments.length}
              onClick={() =>
                downloadText(
                  `${safeSlug}.srt`,
                  exportSegmentsToSrt(exportSegments),
                  'text/plain;charset=utf-8',
                )
              }
            >
              SRT
            </button>
            {!showVideoView && (
              <button
                type="button"
                className="sp-mini-btn"
                disabled={!session.segments.length && !session.error}
                onClick={() => void handleClear()}
              >
                {t('clear')}
              </button>
            )}
            <button
              type="button"
              className="sp-mini-btn sp-icon-btn"
              title={t('settings')}
              aria-label={t('settings')}
              onClick={() => void sendBg({ type: 'open-options' })}
            >
              <GearIcon size={14} />
            </button>
          </div>
        </div>

        {(showVideoView ? (tabTranscript?.cues.length || 0) > 0 : session.segments.length > 0) && (
          <input
            className="sp-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
          />
        )}
      </header>

      <main
        ref={feedRef}
        className="sp-feed"
        onScroll={handleFeedScroll}
        onWheel={() => {
          if (showVideoView && !query.trim() && autoScrollRef.current) {
            autoScrollRef.current = false;
            setAutoScroll(false);
          }
        }}
        onTouchMove={() => {
          if (showVideoView && !query.trim() && autoScrollRef.current) {
            autoScrollRef.current = false;
            setAutoScroll(false);
          }
        }}
      >
        {showVideoView && tabTranscript ? (
          filteredVideo.length === 0 ? (
            <div className="sp-empty">
              <h3>{tabTranscript.cues.length === 0 ? t('noTranscriptLoaded') : t('noMatchingCues')}</h3>
              <div style={{ color: 'var(--muted)' }}>
                {tabTranscript.cues.length === 0 && tabTranscript.canTranscribeMedia
                  ? t('spEmptyVideoNoNative')
                  : t('tryAnotherKeyword')}
              </div>
            </div>
          ) : (
            filteredVideo.map(({ cue, index }) => {
              const isActive = index === tabTranscript.activeCueIndex;
              const trans =
                tabTranscript.strategy === 'native-dual'
                  ? cue.nativeTranslation || cue.translation || ''
                  : cue.translation || cue.nativeTranslation || '';
              return (
                <div
                  key={cue.id}
                  ref={isActive ? activeCueRef : undefined}
                  className={`sp-seg clickable${isActive ? ' active' : ''}`}
                  onClick={() => {
                    autoScrollRef.current = true;
                    setAutoScroll(true);
                    void sendTab({ type: 'seek-cue', index });
                  }}
                >
                  <div className="sp-seg-time">{formatMs(cue.startMs)}</div>
                  {(activeMode === 'bilingual' || activeMode === 'original') && (
                    <div className="sp-seg-orig">
                      {tokenizeSubtitle(cue.original).map((tok, i) =>
                        tok.clickable ? (
                          <span
                            key={i}
                            className="sp-word"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleWordClick(tok.text, cue.original);
                            }}
                          >
                            {tok.text}
                          </span>
                        ) : (
                          <span key={i}>{tok.text}</span>
                        ),
                      )}
                    </div>
                  )}
                  {(activeMode === 'bilingual' || activeMode === 'translation') && (
                    <div className={`sp-seg-trans${!trans ? ' pending' : ''}`}>
                      {trans || (tabTranscript.strategy === 'ai' ? t('translating') : '')}
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : !session.segments.length && !session.interimText ? (
          <div className="sp-empty">
            <h3>{t('spEmptyHeroTitle')}</h3>
            <div style={{ color: 'var(--muted)' }}>
              {t('spEmptyHeroDesc')}
            </div>
            <ul>
              <li>{t('spEmptyBullet1')}</li>
              <li>{t('spEmptyBullet2')}</li>
              <li>{t('spEmptyBullet3')}</li>
            </ul>
            {!asrConfigured ? (
              <button
                type="button"
                className="primary-btn"
                style={{ width: '100%' }}
                onClick={() => void sendBg({ type: 'open-options' })}
              >
                {t('spSetupAsrBtn')}
              </button>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {t('spPermissionHint')}
              </div>
            )}
          </div>
        ) : (
          <>
            {filteredLive.map((seg, idx) => {
              const isSegActive = isPreload && idx === session.activeIndex;
              return (
              <div
                key={seg.id}
                ref={isSegActive ? activeCueRef : undefined}
                className={`sp-seg${isPreload ? ' clickable' : ''}${isSegActive ? ' active' : ''}`}
                onClick={
                  isPreload && session.tabId !== null
                    ? () => {
                        autoScrollRef.current = true;
                        setAutoScroll(true);
                        void sendBg({ type: 'podcast-seek', tabId: session.tabId!, ms: seg.startMs });
                      }
                    : undefined
                }
              >
                <div className="sp-seg-time">{formatMs(seg.startMs)}</div>
                {(activeMode === 'bilingual' || activeMode === 'original') && (
                  <div className="sp-seg-orig">
                    {tokenizeSubtitle(seg.original).map((tok, i) =>
                      tok.clickable ? (
                        <span
                          key={i}
                          className="sp-word"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleWordClick(tok.text, seg.original);
                          }}
                        >
                          {tok.text}
                        </span>
                      ) : (
                        <span key={i}>{tok.text}</span>
                      ),
                    )}
                  </div>
                )}
                {(activeMode === 'bilingual' || activeMode === 'translation') && (
                  <div className={`sp-seg-trans${!seg.translation ? ' pending' : ''}`}>
                    {seg.translation || (seg.pending ? t('translating') : '')}
                  </div>
                )}
              </div>
              );
            })}

            {session.interimText && (
              <div className="sp-interim">
                <div>{session.interimText}</div>
                {session.interimTranslation && (
                  <div className="sp-seg-trans pending">{session.interimTranslation}</div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {!autoScroll &&
        (showVideoView ? (tabTranscript?.activeCueIndex ?? -1) >= 0 : session.segments.length > 0) && (
          <button
            type="button"
            className="sp-jump"
            onClick={() => {
              autoScrollRef.current = true;
              setAutoScroll(true);
              if (showVideoView) {
                activeCueRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              } else {
                scrollToBottom();
              }
            }}
          >
            {showVideoView ? t('backToCurrentCue') : t('jumpToBottom')}
          </button>
        )}

      {lookup && (
        <div className="sp-lookup">
          <div className="sp-lookup-head">
            <span className="sp-lookup-word">{lookup.word}</span>
            <button
              type="button"
              className="sp-mini-btn"
              onClick={() => {
                try {
                  wordPortRef.current?.disconnect();
                } catch {
                  /* ignore */
                }
                setLookup(null);
              }}
            >
              {t('close')}
            </button>
          </div>
          {lookup.error ? (
            <div style={{ color: 'var(--bad)', fontSize: 12 }}>{lookup.error}</div>
          ) : (
            <div className="sp-lookup-body">{lookup.text || (lookup.loading ? t('loading') : '')}</div>
          )}
          {lookup.foot && (
            <div className="sp-lookup-foot">
              {lookup.foot.used === 'fallback'
                ? `${lookup.foot.modelLabel} · ${t('fallbackBadge')}`
                : lookup.foot.modelLabel}{' '}
              ·{' '}
              {lookup.foot.cached
                ? t('cached')
                : `${lookup.foot.ms}ms · ${formatCost(lookup.foot.cost, 5)}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
