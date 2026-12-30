import {
  MSG_SOURCE_ISOLATED,
  MSG_SOURCE_MAIN,
  type IsolatedToMainMessage,
  type MainWorldMessage,
  type NfDiagSummary,
} from '@/types/messages';
import type {
  Cue,
  DisplayMode,
  MediaAdapter,
  MediaPlaybackState,
  RawCue,
  SessionStats,
  TrackInfo,
} from '@/types/subtitle';
import type { Settings } from '@/types/settings';
import { parseNetflixSubtitle } from '@/core/parsers/netflix-ttml';
import { alignDualTracks, mergeCues } from '@/core/parsers/cue-merger';
import { LookaheadScheduler } from '@/core/engine/lookahead';
import { SubtitleSessionController } from '@/core/engine/controller';
import { getSettings, updateSubtitlePrefs } from '@/core/storage/settings';
import { dispatchTranslateBatch, findBestTargetTrack, logDiag, sendBg, targetLangMatches } from './transport';
import { resolveOverlayAnchor } from '@/ui/mount-player-ui';
import { defaultTargetLang, t } from '@/core/i18n';

const HIDE_STYLE_ID = 'butea-sub-nf-hide-native';

export class NetflixAdapter implements MediaAdapter {
  readonly platform = 'netflix' as const;
  readonly source = 'track' as const;

  readonly controller: SubtitleSessionController;
  private readonly scheduler: LookaheadScheduler;

  private settings: Settings | null = null;
  private movieId = '';
  private title = '';
  private manifests = new Map<string, TrackInfo[]>();
  private lastTracks: TrackInfo[] = [];
  private lastDiag: NfDiagSummary | null = null;
  private activeStrategy: 'native-dual' | 'ai' = 'native-dual';
  private hideStyleEl: HTMLStyleElement | null = null;
  private tickTimer: number | null = null;
  private retryTimer: number | null = null;
  private diagTimer: number | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private rebuildingKey = '';
  private builtKey = '';
  private disposed = false;

  constructor(initialSettings: Settings) {
    this.settings = initialSettings;
    this.activeStrategy = initialSettings.subtitlePrefs.preferNativeDual ? 'native-dual' : 'ai';

    this.controller = new SubtitleSessionController(
      'netflix',
      {
        getCurrentTimeMs: () => (this.findVideo()?.currentTime || 0) * 1000,
        isPaused: () => Boolean(this.findVideo()?.paused ?? true),
        seekToMs: (ms) => this.seekToMs(ms),
        pause: () => this.pause(),
        play: () => this.play(),
        onStrategyChange: (strategy) => {
          void this.setStrategy(strategy);
        },
        onPrefsPatch: (patch) => {
          void updateSubtitlePrefs(patch);
          this.syncNativeHide();
        },
      },
      initialSettings.subtitlePrefs,
    );

    this.scheduler = new LookaheadScheduler({
      getCues: () => this.controller.getSnapshot().cues,
      dispatchBatch: (batch) =>
        dispatchTranslateBatch(
          batch,
          this.controller,
          (id) => this.scheduler.markTranslated(id),
          this.settings?.targetLang || defaultTargetLang(),
          this.title,
        ),
    });
  }

  start(): void {
    window.addEventListener('message', this.handleWindowMessage);
    this.checkMovieChange();
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_REQUEST_MANIFEST' });

    this.retryTimer = window.setTimeout(() => {
      if (this.disposed || this.controller.getSnapshot().cues.length > 0) return;
      this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_REQUEST_MANIFEST' });
    }, 600);

    // If still no manifest after 2.5s on a /watch/ page, surface a clear non-duplicative notice
    this.diagTimer = window.setTimeout(() => {
      if (this.disposed || !this.movieId || this.controller.getSnapshot().cues.length > 0) return;
      const d = this.lastDiag;
      const detail = d
        ? ` (parse:${d.parseHits} json:${d.jsonHits} manifests:${d.manifestsFound})`
        : '';
      this.controller.setHudNotice(t('hudNfNoManifest', { detail }), false);
    }, 2500);

    this.syncNativeHide();

    this.tickTimer = window.setInterval(() => {
      if (this.disposed) return;
      this.checkMovieChange();
      this.attachVideoWatcher();
      const v = this.findVideo();
      if (!v) return;
      const ms = v.currentTime * 1000;
      this.controller.onTimeUpdate(ms);
      if (
        this.controller.getSnapshot().displayMode !== 'off' &&
        this.controller.getSnapshot().strategy === 'ai' &&
        this.controller.getSnapshot().cues.length > 0
      ) {
        this.scheduler.onTimeUpdate(ms);
      }
    }, 100);
  }

  dispose(): void {
    this.disposed = true;
    this.scheduler.dispose();
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    if (this.diagTimer !== null) window.clearTimeout(this.diagTimer);
    window.removeEventListener('message', this.handleWindowMessage);
    if (this.videoEl) {
      this.videoEl.removeEventListener('seeked', this.handleSeeked);
      this.videoEl = null;
    }
    this.hideStyleEl?.remove();
    this.hideStyleEl = null;
  }

  async refreshSettings(): Promise<void> {
    const prev = this.settings;
    const next = await getSettings();
    this.settings = next;
    this.controller.applyPrefs(next.subtitlePrefs);
    this.syncNativeHide();

    const configChanged =
      !prev ||
      prev.provider !== next.provider ||
      prev.model !== next.model ||
      prev.apiKey !== next.apiKey ||
      prev.baseUrl !== next.baseUrl ||
      prev.targetLang !== next.targetLang;
    const modelOrLangChanged =
      !prev ||
      prev.provider !== next.provider ||
      prev.model !== next.model ||
      prev.targetLang !== next.targetLang;

    if (configChanged) {
      this.scheduler.reset();
      if (modelOrLangChanged) {
        this.controller.clearAiTranslations(next.targetLang);
      } else {
        this.controller.setHudNotice('', false);
      }
      const snap = this.controller.getSnapshot();
      if (snap.strategy === 'ai' && snap.cues.length > 0 && snap.displayMode !== 'off') {
        const ms = (this.findVideo()?.currentTime || 0) * 1000;
        this.scheduler.onTimeUpdate(ms);
      }
    }
  }

  getPlaybackState(): MediaPlaybackState {
    const v = this.findVideo();
    return {
      currentTimeMs: (v?.currentTime || 0) * 1000,
      paused: Boolean(v?.paused ?? true),
      durationMs: (v?.duration || 0) * 1000,
    };
  }

  seekToMs(ms: number): void {
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_SEEK_MS', ms });
    this.controller.onSeek();
    if (this.controller.getSnapshot().strategy === 'ai') {
      this.scheduler.onSeek(ms);
    }
  }

  pause(): void {
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_PAUSE' });
  }

  play(): void {
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_PLAY' });
  }

  async setStrategy(strategy: 'native-dual' | 'ai'): Promise<void> {
    this.activeStrategy = strategy;
    this.scheduler.reset();
    const snap = this.controller.getSnapshot();
    if (snap.cues.length > 0) {
      if (strategy === 'native-dual' && !snap.hasNativeTarget) {
        this.controller.setHudNotice(t('hudNoNativeTarget'));
        return;
      }
      this.controller.applyStrategy(strategy);
      if (strategy === 'ai' && snap.displayMode !== 'off') {
        const ms = (this.findVideo()?.currentTime || 0) * 1000;
        this.scheduler.onTimeUpdate(ms);
      }
      return;
    }
    this.builtKey = '';
    await this.rebuildCues();
  }

  setDisplayMode(mode: DisplayMode): void {
    this.controller.setDisplayMode(mode);
    this.syncNativeHide();
  }

  setLiveAsr(payload: { active: boolean; original: string; translation: string; interim: boolean; pending?: boolean }): void {
    const wasActive = Boolean(this.controller.getSnapshot().liveAsr?.active);
    this.controller.setLiveAsr(payload.active ? payload : null);
    if (payload.active && !wasActive) {
      this.controller.setHudNotice(t('hudLiveAsrOn'));
    }
    this.syncNativeHide();
  }

  toggleSidebar(): void {
    this.controller.toggleSidebar();
  }

  toggleAutoPause(): void {
    this.controller.toggleAutoPause();
  }

  getStatus(): SessionStats | null {
    if (!this.movieId) return null;
    return this.controller.getStatus();
  }

  getAnchorElement(): HTMLElement {
    const player = document.querySelector<HTMLElement>('.watch-video');
    return resolveOverlayAnchor(player, document.fullscreenElement, document.body).anchor;
  }

  private findVideo(): HTMLVideoElement | null {
    const watchVideo = document.querySelector<HTMLVideoElement>('.watch-video video');
    if (watchVideo && watchVideo.readyState >= 1) return watchVideo;

    const candidates = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    if (!candidates.length) return null;

    let best: HTMLVideoElement | null = null;
    let bestScore = -1;
    for (const v of candidates) {
      const rect = v.getBoundingClientRect();
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const isReady = v.videoWidth > 0 && v.readyState >= 1 && !v.ended;
      let score = area;
      if (v.closest('.watch-video')) score += 1e9;
      if (!v.paused && isReady) score += 1e8;
      else if (isReady) score += 1e7;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  private attachVideoWatcher(): void {
    const v = this.findVideo();
    if (v === this.videoEl) return;
    this.videoEl?.removeEventListener('seeked', this.handleSeeked);
    this.videoEl = v;
    v?.addEventListener('seeked', this.handleSeeked);
  }

  private handleSeeked = (): void => {
    const ms = (this.videoEl?.currentTime || 0) * 1000;
    this.controller.onSeek();
    if (this.controller.getSnapshot().strategy === 'ai') {
      this.scheduler.onSeek(ms);
    }
  };

  private parseMovieId(): string {
    const match = /\/watch\/(\d+)/.exec(location.pathname);
    return match ? match[1] : '';
  }

  private checkMovieChange(): void {
    const nextId = this.parseMovieId();
    if (nextId === this.movieId) return;
    this.movieId = nextId;
    this.builtKey = '';
    this.rebuildingKey = '';
    this.scheduler.reset();
    this.title = document.title.replace(/\s*-\s*Netflix$/, '');
    this.controller.resetSession(nextId, this.title);
    if (nextId) {
      const cached = this.manifests.get(nextId);
      if (cached?.length) {
        this.lastTracks = cached;
        void this.rebuildCues();
      } else {
        this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'NF_REQUEST_MANIFEST' });
      }
    }
    this.syncNativeHide();
  }

  private postToMain(msg: IsolatedToMainMessage): void {
    window.postMessage(msg, '*');
  }

  private handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_MAIN) return;
    const msg = event.data as MainWorldMessage;
    if (msg.type === 'NF_DIAG') {
      this.lastDiag = msg.diag;
      return;
    }
    if (msg.type === 'NF_MANIFEST_CAPTURED') {
      if (msg.diag) this.lastDiag = msg.diag;
      const key = msg.movieId || this.parseMovieId();
      if (key) this.manifests.set(key, msg.tracks);
      this.lastTracks = msg.tracks;
      if (!this.movieId) this.movieId = this.parseMovieId() || key;
      if (this.movieId && (!msg.movieId || msg.movieId === this.movieId)) {
        void this.rebuildCues();
      }
    }
  };

  private syncNativeHide(): void {
    const snap = this.controller.getSnapshot();
    const active = Boolean(this.movieId) && snap.displayMode !== 'off';
    const hasParsedCues = snap.cues.length > 0 || Boolean(snap.liveAsr?.active);
    if (active && hasParsedCues) {
      if (!this.hideStyleEl) {
        this.hideStyleEl = document.createElement('style');
        this.hideStyleEl.id = HIDE_STYLE_ID;
        this.hideStyleEl.textContent = `.player-timedtext { opacity: 0 !important; pointer-events: none !important; }`;
        document.head.appendChild(this.hideStyleEl);
      }
    } else {
      this.hideStyleEl?.remove();
      this.hideStyleEl = null;
    }
  }

  private pickTracks(tracks: TrackInfo[], targetLang: string): {
    sourceTrack?: TrackInfo;
    targetTrack?: TrackInfo;
  } {
    const full = tracks.filter((t) => !t.isForced);
    const pool = full.length ? full : tracks;

    const targetTrack = findBestTargetTrack(pool, targetLang);
    const nonTarget = pool.filter((t) => t !== targetTrack && !targetLangMatches(t.lang, targetLang));
    const sourceTrack =
      nonTarget.find((t) => t.lang.toLowerCase().startsWith('en')) ||
      nonTarget[0] ||
      targetTrack;

    return { sourceTrack, targetTrack };
  }

  /**
   * Fetch candidate URLs for a track and auto-detect TTML vs WebVTT format from payload text.
   * Only succeeds once non-empty cues are parsed.
   */
  private async fetchAndParseTrack(
    track: TrackInfo,
  ): Promise<{ ok: true; cues: RawCue[] } | { ok: false; error: string }> {
    const candidates = track.urls?.length ? track.urls : track.url ? [track.url] : [];
    if (!candidates.length) return { ok: false, error: t('hudNfNoTrackUrl') };

    let lastError = t('hudNfEmptyResponse');
    for (const url of candidates) {
      const res = await sendBg({ type: 'fetch-url', url });
      if (!res.ok || !res.text || !res.text.trim()) {
        lastError = res.error || t('hudNfEmptyResponse');
        continue;
      }
      try {
        const cues = parseNetflixSubtitle(res.text);
        if (cues.length > 0) {
          return { ok: true, cues };
        }
        lastError = t('hudNfEmptyParsed');
      } catch (e) {
        lastError = (e as Error).message || t('hudNfParseFailed');
      }
    }
    return { ok: false, error: lastError };
  }

  private async rebuildCues(): Promise<void> {
    if (this.disposed || !this.movieId) return;
    const tracks = this.manifests.get(this.movieId) || this.lastTracks;
    if (!tracks.length) return;

    const targetLang = this.settings?.targetLang || defaultTargetLang();
    const key = `${this.movieId}:${this.activeStrategy}:${targetLang}:${tracks.length}`;
    if (this.rebuildingKey === key || this.builtKey === key) return;
    this.rebuildingKey = key;

    try {
      const { sourceTrack, targetTrack } = this.pickTracks(tracks, targetLang);
      if (!sourceTrack) return;

      const srcParsed = await this.fetchAndParseTrack(sourceTrack);
      if (!srcParsed.ok) {
        this.controller.setHudNotice(
          t('hudNfSrcLoadFailed', { lang: sourceTrack.lang, error: srcParsed.error }),
          true,
        );
        return;
      }

      let cues: Cue[] = mergeCues(srcParsed.cues, { isAsr: false });
      const hasNativeTarget = Boolean(targetTrack && targetTrack.id !== sourceTrack.id);
      let loadedNativeTarget = false;
      let targetError = '';

      if (hasNativeTarget && targetTrack) {
        const tgtParsed = await this.fetchAndParseTrack(targetTrack);
        if (tgtParsed.ok) {
          cues = alignDualTracks(cues, tgtParsed.cues);
          loadedNativeTarget = true;
        } else {
          targetError = tgtParsed.error;
        }
      }

      const effectiveStrategy =
        loadedNativeTarget && this.activeStrategy === 'native-dual' ? 'native-dual' : 'ai';

      logDiag('info', 'netflix', 'cues-ready', this.movieId, {
        srcLang: sourceTrack.lang,
        srcLabel: sourceTrack.label,
        srcCC: Boolean(sourceTrack.isCC),
        srcFormat: sourceTrack.format || 'unknown',
        rawCues: srcParsed.cues.length,
        cues: cues.length,
        hasNativeTarget: loadedNativeTarget,
        tgtLang: loadedNativeTarget && targetTrack ? targetTrack.lang : null,
      });

      this.controller.setCues(cues, {
        strategy: effectiveStrategy,
        hasNativeTarget: loadedNativeTarget,
        sourceLang: sourceTrack.lang,
        targetLang,
      });
      this.builtKey = key;

      if (effectiveStrategy === 'native-dual' && targetTrack) {
        this.controller.setHudNotice(
          t('hudNfDualReady', {
            src: sourceTrack.lang,
            dst: targetTrack.lang,
            count: cues.length,
          }),
          false,
        );
      } else if (!loadedNativeTarget) {
        const langs = Array.from(new Set(tracks.filter((t) => !t.isForced).map((t) => t.lang))).slice(0, 6);
        const msg = targetError
          ? t('hudNfTargetLoadFailed', { lang: targetTrack?.lang || '', error: targetError })
          : t('hudNfNoNativeTarget', { langs: langs.join(', ') });
        this.controller.setHudNotice(msg, Boolean(targetError));
      }

      this.syncNativeHide();
      if (effectiveStrategy === 'ai' && this.controller.getSnapshot().displayMode !== 'off') {
        const ms = (this.findVideo()?.currentTime || 0) * 1000;
        this.scheduler.onTimeUpdate(ms);
      }
    } finally {
      if (this.rebuildingKey === key) this.rebuildingKey = '';
    }
  }
}
