import { useCallback, useEffect, useState } from 'react';
import { createIdleLiveSession, type LiveAsrSession } from '@/types/asr';
import type { DisplayMode, SessionStats } from '@/types/subtitle';
import type { Settings } from '@/types/settings';
import type { AsrSessionBroadcast, BgRequest, TabCommand, TabCommandResponse } from '@/types/messages';
import { isCapturablePageUrl } from '@/core/asr/protocols';
import { getSettings, updateSubtitlePrefs } from '@/core/storage/settings';
import { priceFor } from '@/core/translator/pricing';
import { profileOf, usableProfile } from '@/core/translator/providers';
import { sendBg } from '@/adapters/transport';
import { useI18n } from '@/core/i18n/useI18n';
import type { MessageKey } from '@/core/i18n';
import { GearIcon } from '@/ui/components/Icons';

export function App() {
  const { locale, t, formatCost, formatZeroCost } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<SessionStats | null>(null);
  const [liveSession, setLiveSession] = useState<LiveAsrSession>(createIdleLiveSession());
  const [liveError, setLiveError] = useState<MessageKey | ''>('');
  const [tabId, setTabId] = useState<number | null>(null);
  const [windowId, setWindowId] = useState<number | null>(null);
  const [tabMeta, setTabMeta] = useState<{ title: string; url: string }>({ title: '', url: '' });
  const [siteHint, setSiteHint] = useState<'youtube' | 'netflix' | 'x' | 'other'>('other');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const pollStatus = useCallback(async (id: number) => {
    try {
      const res = (await chrome.tabs.sendMessage(id, { type: 'get-status' } satisfies TabCommand)) as TabCommandResponse;
      if (res?.ok) setStatus(res.status ?? null);
    } catch {
      /* tab not on supported content script */
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const [s, sessRes] = await Promise.all([
        getSettings(),
        sendBg({ type: 'asr-get-session' }),
      ]);
      setSettings(s);
      if (sessRes?.ok) setLiveSession(sessRes.session);

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;
      setTabId(tab.id);
      if (typeof tab.windowId === 'number') setWindowId(tab.windowId);
      const url = tab.url || '';
      setTabMeta({ title: tab.title || t('webAudioFallback'), url });
      if (/^https?:\/\/([^/]+\.)?youtube\.com/i.test(url)) setSiteHint('youtube');
      else if (/^https?:\/\/([^/]+\.)?netflix\.com/i.test(url)) setSiteHint('netflix');
      else if (/^https?:\/\/([^/]+\.)?(x|twitter)\.com/i.test(url)) setSiteHint('x');
      else setSiteHint('other');
      await pollStatus(tab.id);
    })();

    const onMsg = (msg: unknown) => {
      const rec = msg as AsrSessionBroadcast | undefined;
      if (rec?.type === 'asr-session-updated' && rec.session) {
        setLiveSession(rec.session);
      }
    };
    chrome.runtime.onMessage.addListener(onMsg);
    return () => chrome.runtime.onMessage.removeListener(onMsg);
  }, [pollStatus]);

  useEffect(() => {
    if (tabId === null || siteHint === 'other') return;
    const timer = window.setInterval(() => void pollStatus(tabId), 1200);
    return () => window.clearInterval(timer);
  }, [tabId, siteHint, pollStatus]);

  const sendTab = async (cmd: TabCommand) => {
    if (tabId === null) return;
    try {
      const res = (await chrome.tabs.sendMessage(tabId, cmd)) as TabCommandResponse;
      if (res?.ok && res.status !== undefined) setStatus(res.status);
    } catch {
      /* ignore */
    }
  };

  const setDisplayMode = async (mode: DisplayMode) => {
    if (!settings) return;
    const prefs = await updateSubtitlePrefs({ displayMode: mode });
    setSettings({ ...settings, subtitlePrefs: prefs });
    await sendTab({ type: 'set-display-mode', mode });
  };

  const toggleBlurOriginal = async () => {
    if (!settings) return;
    const prefs = await updateSubtitlePrefs({ blurOriginal: !settings.subtitlePrefs.blurOriginal });
    setSettings({ ...settings, subtitlePrefs: prefs });
  };

  const toggleBlurTranslation = async () => {
    if (!settings) return;
    const prefs = await updateSubtitlePrefs({
      blurTranslation: !settings.subtitlePrefs.blurTranslation,
    });
    setSettings({ ...settings, subtitlePrefs: prefs });
  };

  const openSidePanel = () => {
    if (windowId !== null) {
      void chrome.sidePanel.open({ windowId }).catch(() => {});
    }
  };

  const startAiSubtitles = () => {
    setLiveError('');
    if (tabId === null || !settings) return;
    if (!isCapturablePageUrl(tabMeta.url)) {
      setLiveError('spNotCapturable');
      return;
    }

    const useTabPreload =
      (siteHint === 'x' &&
        (settings.asr.provider === 'local-ws' || settings.asr.provider === 'deepgram')) ||
      (siteHint === 'youtube' && settings.asr.provider === 'local-ws');

    if (useTabPreload) {
      void sendTab({ type: 'trigger-media-asr' });
      window.close();
      return;
    }

    // Dispatch to SW before opening Side Panel or closing popup, because popup teardown kills async callbacks.
    void chrome.runtime
      .sendMessage({
        type: 'smart-asr-start',
        tabId,
        title: tabMeta.title,
        url: tabMeta.url,
      } satisfies BgRequest)
      .catch(() => {});
    if (siteHint === 'youtube' || siteHint === 'netflix' || siteHint === 'x') {
      window.close();
      return;
    }
    if (windowId !== null) {
      void chrome.sidePanel.open({ windowId }).catch(() => {});
    }
  };

  const stopAiSubtitles = async () => {
    const res = await sendBg({ type: 'asr-stop' });
    if (res?.session) setLiveSession(res.session);
  };

  const swapModels = async () => {
    await sendBg({ type: 'swap-models' });
    setSettings(await getSettings());
    setMenuOpen(false);
  };

  if (!settings) return null;

  const primary = profileOf(settings, 'primary');
  const fallback = profileOf(settings, 'fallback');
  const primaryReady = usableProfile(primary);
  const fallbackReady = settings.fallbackEnabled && usableProfile(fallback);
  const primaryLabel = priceFor(primary, locale).label;
  const fallbackLabel = priceFor(fallback, locale).label;

  const totalHandled = (status?.translatedCount || 0) + (status?.cachedCount || 0);
  const cachePct = totalHandled > 0 ? Math.round(((status?.cachedCount || 0) / totalHandled) * 100) : 0;

  return (
    <div className="popup-shell">
      <div className="popup-top">
        <div className="brand">
          <img src="/icons/icon48.png" alt="TransReel" />
          <span>TransReel</span>
        </div>
        <button
          type="button"
          className="icon-btn"
          title={t('settings')}
          aria-label={t('settings')}
          onClick={() => void sendBg({ type: 'open-options' })}
        >
          <GearIcon size={15} />
        </button>
      </div>

      <div className="popup-body">
        {!primaryReady && !fallbackReady && (
          <div className="status-banner setup">
            <b>{t('popupNoKeyTitle')}</b>
            <div style={{ color: 'var(--muted)', marginBottom: 8 }}>
              {t('popupNoKeyDesc')}
            </div>
            <button
              type="button"
              className="primary-btn"
              style={{ width: '100%' }}
              onClick={() => void sendBg({ type: 'open-options' })}
            >
              {t('popupOpenSettings')}
            </button>
          </div>
        )}

        {(() => {
          const liveActive =
            liveSession.state === 'capturing' ||
            liveSession.state === 'loading' ||
            liveSession.state === 'starting';
          const videoHasCues = siteHint !== 'other' && (status?.totalCues || 0) > 0;
          const platformName =
            siteHint === 'youtube'
              ? t('popupPlatformYouTube')
              : siteHint === 'x'
                ? t('popupPlatformX')
                : t('popupPlatformNetflix');
          const title = liveActive
            ? liveSession.state === 'loading'
              ? t('popupLiveGenerating')
              : t('popupLiveRunning')
            : siteHint === 'other'
              ? t('popupAudioTitle')
              : status?.totalCues
                ? t('popupVideoWithCues', { platform: platformName, count: status.totalCues })
                : platformName;
          const desc = liveActive
            ? t('popupLiveMeta', {
                title: liveSession.tabTitle || t('webAudioFallback'),
                cost: formatCost(liveSession.asrCostCny + liveSession.mtCostCny),
              })
            : videoHasCues
              ? status?.strategy === 'native-dual'
                ? t('popupOfficialAligned', { cost: formatZeroCost() })
                : status?.translatedCount || status?.cachedCount
                  ? t('popupAiStats', {
                      cost: formatCost(status?.costCny || 0),
                      cache: cachePct,
                    })
                  : status?.statusText || t('popupBilingualReady')
              : siteHint === 'other'
                ? t('popupAudioDesc')
                : status?.statusText || t('popupNoNativeHint');

          return (
            <div className="status-banner" style={{ marginBottom: 10 }}>
              <b>{title}</b>
              <div style={{ color: 'var(--muted)', marginBottom: 8 }}>{desc}</div>
              {(liveError || liveSession.error) && (
                <div style={{ color: 'var(--bad)', marginBottom: 8, fontSize: 11.5 }}>
                  {liveError ? t(liveError) : liveSession.error}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                {liveActive ? (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ flex: 1, height: 32, fontSize: 12.5 }}
                    onClick={() => void stopAiSubtitles()}
                  >
                    {t('stopAiSubtitles')}
                  </button>
                ) : videoHasCues ? (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ flex: 1, height: 32, fontSize: 12.5 }}
                    onClick={openSidePanel}
                  >
                    {t('openTranscriptSidebar')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ flex: 1, height: 32, fontSize: 12.5 }}
                    disabled={Boolean(status?.transcribingMedia)}
                    onClick={startAiSubtitles}
                  >
                    {status?.transcribingMedia ? t('generatingSubtitles') : t('startAiSubtitles')}
                  </button>
                )}
                {!videoHasCues && (
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ height: 32 }}
                    onClick={openSidePanel}
                  >
                    {t('sidebar')}
                  </button>
                )}
              </div>
            </div>
          );
        })()}

        <div className="group">
          <div className="row">
            <div>
              {t('displayMode')}
              <small>{t('popupDisplayModeDesc')}</small>
            </div>
            <div className="seg">
              {(
                [
                  ['bilingual', 'modeBilingual'],
                  ['translation', 'modeTranslation'],
                  ['original', 'modeOriginal'],
                  ['off', 'modeOff'],
                ] as const
              ).map(([mode, labelKey]) => (
                <button
                  key={mode}
                  type="button"
                  className={settings.subtitlePrefs.displayMode === mode ? 'on' : ''}
                  onClick={() => void setDisplayMode(mode)}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="row">
            <div>
              {t('blurOriginal')}
              <small>{t('hoverToRevealKey', { key: 'E' })}</small>
            </div>
            <button
              type="button"
              className="switch"
              aria-pressed={settings.subtitlePrefs.blurOriginal}
              onClick={() => void toggleBlurOriginal()}
            />
          </div>

          <div className="row">
            <div>
              {t('blurTranslation')}
              <small>{t('hoverToRevealKey', { key: 'R' })}</small>
            </div>
            <button
              type="button"
              className="switch"
              aria-pressed={settings.subtitlePrefs.blurTranslation}
              onClick={() => void toggleBlurTranslation()}
            />
          </div>

          {status?.hasNativeTarget && (
            <div className="row">
              <div>
                {t('subtitleSource')}
                <small>{t('popupSourceDesc', { cost: formatZeroCost() })}</small>
              </div>
              <div className="seg">
                <button
                  type="button"
                  className={status.strategy === 'native-dual' ? 'on' : ''}
                  onClick={() => void sendTab({ type: 'set-strategy', strategy: 'native-dual' })}
                >
                  {t('officialShort')}
                </button>
                <button
                  type="button"
                  className={status.strategy === 'ai' ? 'on' : ''}
                  onClick={() => void sendTab({ type: 'set-strategy', strategy: 'ai' })}
                >
                  {t('aiShort')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="popup-bottom">
        <span style={{ color: 'var(--muted)' }}>{t('popupTargetLabel', { lang: settings.targetLang })}</span>
        <button
          type="button"
          className="model-switch-btn"
          onClick={() => setMenuOpen((v) => !v)}
        >
          {primaryReady ? (
            <>
              <b>{primaryLabel}</b> {fallbackReady ? '▾' : ''}
            </>
          ) : fallbackReady ? (
            <>
              {t('popupPrimaryUnset')}
              <b>{fallbackLabel}</b> ▾
            </>
          ) : (
            t('popupNoModel')
          )}
        </button>
      </div>

      {menuOpen && (
        <div className="model-menu">
          <div className="model-item" style={{ fontWeight: 600 }}>
            <span>{t('popupPrimaryPrefix', { label: primaryLabel })}</span>
            <span style={{ color: 'var(--accent)' }}>✓</span>
          </div>
          {fallbackReady && (
            <button type="button" className="model-item" onClick={() => void swapModels()}>
              <span>{t('popupSwitchToFallback', { label: fallbackLabel })}</span>
              <span style={{ color: 'var(--muted)' }}>{t('popupSwap')}</span>
            </button>
          )}
          <button
            type="button"
            className="model-item"
            style={{ color: 'var(--link)', borderTop: '1px solid var(--line)', borderRadius: 0 }}
            onClick={() => void sendBg({ type: 'open-options' })}
          >
            {t('popupManageProviders')}
          </button>
        </div>
      )}
    </div>
  );
}
