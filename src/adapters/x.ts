import {
  MSG_SOURCE_ISOLATED,
  MSG_SOURCE_MAIN,
  type IsolatedToMainMessage,
  type MainWorldMessage,
} from '@/types/messages';
import type { Cue, DisplayMode, MediaAdapter, MediaPlaybackState, RawCue, SessionStats } from '@/types/subtitle';
import type { Settings } from '@/types/settings';
import {
  extractXMediaIdFromUrl,
  parseHlsMediaPlaylistVttUrls,
  parseHlsSubtitleUrls,
  pickMediaUrlsFromList,
  resolveTweetIdFromDom,
  type XVideoMeta,
} from '@/core/parsers/x-media';
import { parseWebVtt, stripVttTags } from '@/core/parsers/netflix-ttml';
import { mergeCues } from '@/core/parsers/cue-merger';
import { LookaheadScheduler } from '@/core/engine/lookahead';
import { SubtitleSessionController } from '@/core/engine/controller';
import {
  addCoveredRange,
  findNextCoveredStart,
  findResumeStartSec,
  formatAsrHudError,
  isTimeCovered,
  shouldRestartAsrForSeek,
  type CoverageRange,
} from '@/core/asr/protocols';
import { sanitizeUrlForLog } from '@/core/debug/logger';
import { getSettings, updateSubtitlePrefs } from '@/core/storage/settings';
import { dispatchTranslateBatch, getBrandIconUrl, logDiag, sendBg, startTranscribeStream } from './transport';
import { resolveOverlayAnchor } from '@/ui/mount-player-ui';
import { defaultTargetLang, t } from '@/core/i18n';

const TRIGGER_STYLE_ID = 'butea-sub-x-trigger-style';
const HIDE_NATIVE_STYLE_ID = 'butea-sub-x-hide-native';
const TRIGGER_CLASS = 'butea-x-trigger';
const OFFSCREEN_CANCEL_MS = 4_000;

interface AsrSourceState {
  mediaUrl?: string;
  pageUrl?: string;
  coveredRanges: CoverageRange[];
  totalDurationSec?: number;
  complete?: boolean;
  retryCount?: number;
  lastRetryAt?: number;
}

interface ActiveAsrStream {
  cancel: () => void;
  key: string;
  startSec: number;
  frontierSec: number;
  stopAtSec: number | null;
  chunksReceived: number;
}

export class XAdapter implements MediaAdapter {
  readonly platform = 'x' as const;
  readonly source = 'track' as const;

  readonly controller: SubtitleSessionController;
  private readonly scheduler: LookaheadScheduler;

  private settings: Settings | null = null;
  private videosByTweet = new Map<string, XVideoMeta>();
  private videosByMediaId = new Map<string, XVideoMeta>();
  private capturedMediaUrls = new Set<string>();
  private vttByUrl = new Map<string, string>();
  private hlsByUrl = new Map<string, string>();
  private cuesByKey = new Map<string, { cues: Cue[]; sourceLang: string; title: string }>();
  private asrSourcesByKey = new Map<string, AsrSourceState>();
  private activeAsrStream: ActiveAsrStream | null = null;
  private offscreenSince = 0;
  private detachedSince = 0;

  private activePlayerEl: HTMLElement | null = null;
  private activeVideoEl: HTMLVideoElement | null = null;
  private activeBarBtn: HTMLButtonElement | null = null;
  private barBtnsByContainer = new WeakMap<HTMLElement, HTMLButtonElement>();
  private activeKey = '';
  private activeMediaId = '';
  private activeTitle = '';
  private loadingKey = '';
  private lastWatchdogCheckAt = 0;

  private scanTimer: number | null = null;
  private tickTimer: number | null = null;
  private mutationObserver: MutationObserver | null = null;
  private mutationDebounceTimer: number | null = null;
  private onAnchorChange?: () => void;
  private triggerStyleEl: HTMLStyleElement | null = null;
  private hideStyleEl: HTMLStyleElement | null = null;
  private disposed = false;

  setOnAnchorChange(fn: () => void): void {
    this.onAnchorChange = fn;
  }

  constructor(initialSettings: Settings) {
    this.settings = initialSettings;

    this.controller = new SubtitleSessionController(
      'x',
      {
        getCurrentTimeMs: () => (this.getActiveVideo()?.currentTime || 0) * 1000,
        isPaused: () => Boolean(this.getActiveVideo()?.paused ?? true),
        seekToMs: (ms) => this.seekToMs(ms),
        pause: () => this.pause(),
        play: () => this.play(),
        onPrefsPatch: (patch) => {
          void updateSubtitlePrefs(patch);
          this.syncNativeHide();
        },
        onTranscribeMedia: () => {
          void this.transcribeActiveMedia();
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
          this.activeTitle,
        ),
    });
  }

  start(): void {
    this.injectTriggerStyles();
    window.addEventListener('message', this.handleWindowMessage);
    document.addEventListener('fullscreenchange', this.syncBarButtons);
    document.addEventListener('webkitfullscreenchange', this.syncBarButtons);
    this.scanVideoPlayers();

    this.scanTimer = window.setInterval(() => {
      if (!this.disposed) this.scanVideoPlayers();
    }, 1000);

    if (document.body) {
      this.mutationObserver = new MutationObserver(() => {
        if (this.disposed || this.mutationDebounceTimer !== null) return;
        this.mutationDebounceTimer = window.setTimeout(() => {
          this.mutationDebounceTimer = null;
          if (!this.disposed) this.scanVideoPlayers();
        }, 250);
      });
      this.mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    this.tickTimer = window.setInterval(() => {
      if (this.disposed) return;
      this.syncBarButtons();
      const snap = this.controller.getSnapshot();
      if (snap.liveAsr?.active) {
        this.ensureLiveAnchor();
      } else if (this.activeKey || snap.cues.length > 0) {
        if (!this.activePlayerEl || !this.activePlayerEl.isConnected) {
          const rebound = this.findMatchingContainerByKey();
          if (rebound) {
            this.bindActivePlayer(rebound.container, rebound.video);
            this.detachedSince = 0;
          } else {
            this.onAnchorChange?.();
            if (this.detachedSince === 0) {
              this.detachedSince = Date.now();
            } else if (Date.now() - this.detachedSince >= 2_000) {
              this.deactivateActivePlayer('video-detached');
            }
          }
        } else {
          this.detachedSince = 0;
        }
      }
      if (this.activeAsrStream) {
        const connected = Boolean(this.activePlayerEl?.isConnected);
        const overlap = connected
          ? this.overlapHeight(this.activePlayerEl!.getBoundingClientRect())
          : 0;
        if (!connected || overlap < 20) {
          if (this.offscreenSince === 0) {
            this.offscreenSince = Date.now();
          } else if (Date.now() - this.offscreenSince >= OFFSCREEN_CANCEL_MS) {
            this.stopAsrStream();
          }
        } else {
          this.offscreenSince = 0;
        }
      }
      const v = this.getActiveVideo();
      if (!v) return;
      const ms = v.currentTime * 1000;
      this.controller.onTimeUpdate(ms);
      if (
        snap.displayMode !== 'off' &&
        snap.strategy === 'ai' &&
        snap.cues.length > 0
      ) {
        this.scheduler.onTimeUpdate(ms);
      }
      const now = Date.now();
      if (now - this.lastWatchdogCheckAt >= 1000) {
        this.lastWatchdogCheckAt = now;
        this.checkAsrAutoResume(v);
      }
    }, 100);

    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'X_REQUEST_META' });
  }

  dispose(): void {
    this.disposed = true;
    this.stopAsrStream();
    this.scheduler.dispose();
    if (this.scanTimer !== null) window.clearInterval(this.scanTimer);
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    if (this.mutationDebounceTimer !== null) window.clearTimeout(this.mutationDebounceTimer);
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    window.removeEventListener('message', this.handleWindowMessage);
    document.removeEventListener('fullscreenchange', this.syncBarButtons);
    document.removeEventListener('webkitfullscreenchange', this.syncBarButtons);
    this.activeVideoEl?.removeEventListener('seeked', this.handleSeeked);
    this.triggerStyleEl?.remove();
    this.triggerStyleEl = null;
    this.hideStyleEl?.remove();
    this.hideStyleEl = null;
    document.querySelectorAll(`.${TRIGGER_CLASS}`).forEach((el) => el.remove());
  }

  async refreshSettings(): Promise<void> {
    const prev = this.settings;
    const next = await getSettings();
    this.settings = next;
    this.controller.applyPrefs(next.subtitlePrefs);
    this.syncNativeHide();

    const changed =
      !prev ||
      prev.provider !== next.provider ||
      prev.model !== next.model ||
      prev.apiKey !== next.apiKey ||
      prev.baseUrl !== next.baseUrl ||
      prev.targetLang !== next.targetLang;
    if (changed) {
      this.scheduler.reset();
      if (
        !prev ||
        prev.provider !== next.provider ||
        prev.model !== next.model ||
        prev.targetLang !== next.targetLang
      ) {
        this.controller.clearAiTranslations(next.targetLang);
      }
      const snap = this.controller.getSnapshot();
      if (snap.strategy === 'ai' && snap.cues.length > 0 && snap.displayMode !== 'off') {
        this.scheduler.onTimeUpdate((this.getActiveVideo()?.currentTime || 0) * 1000);
      }
    }
  }

  getPlaybackState(): MediaPlaybackState {
    const v = this.getActiveVideo();
    return {
      currentTimeMs: (v?.currentTime || 0) * 1000,
      paused: Boolean(v?.paused ?? true),
      durationMs: (v?.duration || 0) * 1000,
    };
  }

  seekToMs(ms: number): void {
    const v = this.getActiveVideo();
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    this.controller.onSeek();
    if (this.controller.getSnapshot().strategy === 'ai') {
      this.scheduler.onSeek(ms);
    }
  }

  pause(): void {
    this.getActiveVideo()?.pause();
  }

  play(): void {
    void this.getActiveVideo()?.play?.();
  }

  async setStrategy(_strategy: 'native-dual' | 'ai'): Promise<void> {
    const snap = this.controller.getSnapshot();
    if (snap.cues.length > 0 && snap.displayMode !== 'off') {
      this.scheduler.onTimeUpdate((this.getActiveVideo()?.currentTime || 0) * 1000);
    }
  }

  setDisplayMode(mode: DisplayMode): void {
    this.controller.setDisplayMode(mode);
    this.syncNativeHide();
  }

  setLiveAsr(payload: {
    active: boolean;
    original: string;
    translation: string;
    interim: boolean;
    pending?: boolean;
  }): void {
    const wasActive = Boolean(this.controller.getSnapshot().liveAsr?.active);
    if (payload.active) {
      this.ensureLiveAnchor();
    }
    this.controller.setLiveAsr(payload.active ? payload : null);
    if (payload.active && !wasActive) {
      this.controller.setHudNotice(t('hudLiveAsrOn'));
    }
    this.onAnchorChange?.();
    this.syncNativeHide();
  }

  toggleSidebar(): void {
    this.controller.toggleSidebar();
  }

  toggleAutoPause(): void {
    this.controller.toggleAutoPause();
  }

  getStatus(): SessionStats | null {
    if (!this.activeKey && !this.controller.getSnapshot().liveAsr?.active) return null;
    return this.controller.getStatus();
  }

  getAnchorElement(): HTMLElement | null {
    if (this.activePlayerEl && !this.activePlayerEl.isConnected) {
      const rebound = this.findMatchingContainerByKey();
      if (rebound) {
        this.bindActivePlayer(rebound.container, rebound.video);
        this.detachedSince = 0;
      } else {
        this.activeVideoEl?.removeEventListener('seeked', this.handleSeeked);
        this.activePlayerEl = null;
        this.activeVideoEl = null;
      }
    }
    if (!this.activePlayerEl) {
      if (this.controller.getSnapshot().liveAsr?.active) {
        const candidate = this.findPreferredPlayer();
        if (candidate) {
          this.bindActivePlayer(candidate.container, candidate.video);
        } else {
          return resolveOverlayAnchor(null, document.fullscreenElement, document.body).anchor;
        }
      } else {
        return null;
      }
    }
    return resolveOverlayAnchor(this.activePlayerEl, document.fullscreenElement, document.body).anchor;
  }

  private findMatchingContainerByKey(): { container: HTMLElement; video: HTMLVideoElement } | null {
    if (!this.activeKey && !this.activeMediaId) return null;
    for (const { container, video } of this.findXVideoContainers()) {
      const mid = this.resolveMediaId(container, video);
      if (this.activeMediaId && mid === this.activeMediaId) {
        return { container, video };
      }
      if (this.activeKey && (this.resolveTweetId(container) === this.activeKey || mid === this.activeKey)) {
        return { container, video };
      }
    }
    return null;
  }

  private deactivateActivePlayer(reason: string): void {
    logDiag('info', 'x', 'deactivate-player', reason, { key: this.activeKey });
    this.stopAsrStream();
    this.scheduler.reset();
    if (this.activePlayerEl) {
      this.activePlayerEl.removeAttribute('data-butea-active');
    }
    this.activeVideoEl?.removeEventListener('seeked', this.handleSeeked);
    this.activePlayerEl = null;
    this.activeVideoEl = null;
    this.activeBarBtn = null;
    this.activeKey = '';
    this.activeMediaId = '';
    this.detachedSince = 0;
    this.controller.resetSession('', '');
    this.syncNativeHide();
    this.syncBarButtons();
    this.onAnchorChange?.();
  }

  async transcribeActiveMedia(): Promise<void> {
    if (!this.activePlayerEl || !this.activePlayerEl.isConnected) {
      const candidate = this.findPreferredPlayer();
      if (candidate) {
        await this.activatePlayer(candidate.container, candidate.video);
        return;
      }
      this.controller.setHudNotice(t('hudXClickDualHint'), false);
      return;
    }
    await this.activatePlayer(this.activePlayerEl, this.activeVideoEl, true);
  }

  private getActiveVideo(): HTMLVideoElement | null {
    if (this.activeVideoEl && this.activeVideoEl.isConnected) return this.activeVideoEl;
    if (this.activePlayerEl && this.activePlayerEl.isConnected) {
      const v = this.activePlayerEl.querySelector<HTMLVideoElement>('video');
      if (v) {
        this.bindActivePlayer(this.activePlayerEl, v);
        return v;
      }
    }
    return null;
  }

  private resolveVideoContainer(video: HTMLVideoElement): HTMLElement | null {
    const vRect = video.getBoundingClientRect();
    const known = video.closest<HTMLElement>('[data-testid="videoPlayer"], [data-testid="videoComponent"]');
    if (known) {
      const kRect = known.getBoundingClientRect();
      if (
        kRect.width >= 160 &&
        kRect.height >= 120 &&
        Math.abs(kRect.height - vRect.height) <= 140 &&
        kRect.width <= vRect.width + 140
      ) {
        return known;
      }
    }

    let best: HTMLElement | null = video.parentElement;
    let cur = video.parentElement;
    for (let depth = 0; depth < 6 && cur; depth++) {
      const tag = cur.tagName;
      if (tag === 'ARTICLE' || tag === 'MAIN' || tag === 'BODY' || tag === 'HTML') break;
      const cRect = cur.getBoundingClientRect();
      const fitsTightly =
        cRect.width >= vRect.width - 8 &&
        cRect.width <= vRect.width + 48 &&
        cRect.height >= vRect.height - 8 &&
        cRect.height <= vRect.height + 64;
      if (fitsTightly) best = cur;
      else break;
      cur = cur.parentElement;
    }
    return best;
  }

  private findXVideoContainers(): Array<{ container: HTMLElement; video: HTMLVideoElement; rect: DOMRect }> {
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    const seen = new Set<HTMLElement>();
    const results: Array<{ container: HTMLElement; video: HTMLVideoElement; rect: DOMRect }> = [];
    for (const video of videos) {
      const vRect = video.getBoundingClientRect();
      if (vRect.width < 160 || vRect.height < 120) continue;
      const container = this.resolveVideoContainer(video);
      if (!container || seen.has(container)) continue;
      seen.add(container);
      results.push({ container, video, rect: container.getBoundingClientRect() });
    }
    return results;
  }

  private overlapHeight(rect: DOMRect): number {
    return Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
  }

  private findPreferredPlayer(): { container: HTMLElement; video: HTMLVideoElement; rect: DOMRect } | null {
    const list = this.findXVideoContainers();
    if (!list.length) return null;

    let best = list[0];
    let bestScore = -1e12;
    const vh = Math.max(1, window.innerHeight);
    for (const item of list) {
      const overlap = this.overlapHeight(item.rect);
      const visRatio = overlap / Math.max(1, Math.min(item.rect.height, vh));
      const isPlaying = !item.video.paused && !item.video.ended;
      const centerDist = Math.abs((item.rect.top + item.rect.bottom) / 2 - vh / 2);
      let score = visRatio * 1000 - centerDist * 0.2 + (item.rect.width * item.rect.height) / 5000;
      if (overlap < 40) score -= 5000;
      if (isPlaying) score += 2000;
      if (!item.video.muted) score += 400;
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    return best;
  }

  private ensureLiveAnchor(): void {
    const best = this.findPreferredPlayer();
    if (!best) return;
    const curConnected = Boolean(this.activePlayerEl?.isConnected && this.activeVideoEl?.isConnected);
    const curOverlap = this.activePlayerEl?.isConnected
      ? this.overlapHeight(this.activePlayerEl.getBoundingClientRect())
      : 0;
    const curPlaying = Boolean(this.activeVideoEl && !this.activeVideoEl.paused && !this.activeVideoEl.ended);
    const bestPlaying = !best.video.paused && !best.video.ended;

    const shouldSwitch =
      !curConnected ||
      curOverlap < 40 ||
      (!curPlaying && bestPlaying && this.activePlayerEl !== best.container);
    if (shouldSwitch) {
      this.bindActivePlayer(best.container, best.video);
    }
  }

  private bindActivePlayer(playerEl: HTMLElement, videoEl: HTMLVideoElement | null): void {
    const changed = this.activePlayerEl !== playerEl;
    if (this.activeVideoEl !== videoEl) {
      this.activeVideoEl?.removeEventListener('seeked', this.handleSeeked);
      this.activeVideoEl = videoEl;
      videoEl?.addEventListener('seeked', this.handleSeeked);
    }
    if (changed && this.activePlayerEl) {
      this.activePlayerEl.removeAttribute('data-butea-active');
    }
    this.activePlayerEl = playerEl;
    playerEl.setAttribute('data-butea-active', '1');
    this.activeBarBtn = this.barBtnsByContainer.get(playerEl) || null;
    this.syncBarButtons();
    if (changed) this.onAnchorChange?.();
  }

  private syncBarButtons = (): void => {
    const snap = this.controller.getSnapshot();
    const isEnabled = snap.displayMode !== 'off';
    const activeConnected = Boolean(
      this.activeBarBtn &&
        this.activeBarBtn.classList.contains('butea-x-bar-btn') &&
        this.activeBarBtn.isConnected,
    );
    for (const el of Array.from(document.querySelectorAll<HTMLButtonElement>(`.${TRIGGER_CLASS}`))) {
      const isActiveBtn = el === this.activeBarBtn;
      el.setAttribute('data-active', isActiveBtn && isEnabled ? '1' : '0');
    }
    this.controller.setNativeControlMounted(activeConnected && !document.fullscreenElement);
  };

  private checkAsrAutoResume(v: HTMLVideoElement): void {
    if (!this.activeKey) return;
    const source = this.asrSourcesByKey.get(this.activeKey);
    const snap = this.controller.getSnapshot();
    if (
      !source ||
      source.complete ||
      this.activeAsrStream !== null ||
      snap.displayMode === 'off' ||
      v.paused ||
      v.ended ||
      (source.retryCount || 0) >= 3
    ) {
      return;
    }
    const curSec = v.currentTime || 0;
    const knownDur =
      Number.isFinite(v.duration) && v.duration > 0
        ? v.duration
        : source.totalDurationSec || 0;
    if (knownDur > 0 && curSec >= knownDur - 3) return;
    if (isTimeCovered(source.coveredRanges, curSec, 20)) return;
    if (Date.now() - (source.lastRetryAt || 0) < 4_000) return;

    source.lastRetryAt = Date.now();
    const resumeSec = findResumeStartSec(source.coveredRanges, curSec);
    logDiag('info', 'x', 'asr-watchdog-resume', this.activeKey, {
      curSec: Math.round(curSec * 10) / 10,
      resumeSec,
      retryCount: source.retryCount || 0,
    });
    this.startProgressiveAsr(
      this.activeKey,
      source.mediaUrl,
      source.pageUrl,
      resumeSec,
      v,
      true,
    );
  }

  private stopAsrStream(): void {
    this.offscreenSince = 0;
    if (!this.activeAsrStream) return;
    const cur = this.activeAsrStream;
    this.activeAsrStream = null;
    cur.cancel();
    const snap = this.controller.getSnapshot();
    if (snap.transcribingMedia) {
      this.controller.setTranscribeMediaState(snap.cues.length === 0, false);
    }
  }

  private startProgressiveAsr(
    key: string,
    mediaUrl: string | undefined,
    pageUrl: string | undefined,
    startSec: number,
    videoEl: HTMLVideoElement | null,
    isJump: boolean,
  ): void {
    this.stopAsrStream();
    const source: AsrSourceState = this.asrSourcesByKey.get(key) || {
      mediaUrl,
      pageUrl,
      coveredRanges: [],
    };
    source.mediaUrl = mediaUrl || source.mediaUrl;
    source.pageUrl = pageUrl || source.pageUrl;
    this.asrSourcesByKey.set(key, source);

    const stopAtSec = isJump ? findNextCoveredStart(source.coveredRanges, startSec + 5) : null;
    const streamRef: ActiveAsrStream = {
      cancel: () => {},
      key,
      startSec,
      frontierSec: startSec,
      stopAtSec,
      chunksReceived: 0,
    };

    logDiag('info', 'x', 'asr-start', key, {
      startSec,
      isJump,
      mediaUrl: source.mediaUrl ? sanitizeUrlForLog(source.mediaUrl) : '',
      pageUrl: source.pageUrl ? sanitizeUrlForLog(source.pageUrl) : '',
    });

    this.controller.setTranscribeMediaState(true, true);
    if (isJump) {
      this.controller.setHudNotice(t('hudJumpGenerating'), false);
    } else {
      this.controller.setHudNotice(t('hudGenerating'), false);
    }

    const handle = startTranscribeStream(
      {
        mediaUrl: source.mediaUrl,
        pageUrl: source.pageUrl,
        language: this.settings?.asr.language || 'auto',
        startSec,
        firstChunkSec: 20,
        chunkSec: 30,
      },
      {
        onChunk: (chunk) => {
          if (this.disposed || this.activeKey !== key || this.activeAsrStream !== streamRef) return;
          streamRef.chunksReceived++;
          source.retryCount = 0;
          streamRef.frontierSec = Math.max(streamRef.frontierSec, chunk.coveredUntilSec);
          source.coveredRanges = addCoveredRange(
            source.coveredRanges,
            chunk.startSec,
            chunk.coveredUntilSec,
          );
          if (chunk.totalDurationSec) {
            source.totalDurationSec = chunk.totalDurationSec;
          }

          logDiag('info', 'x', 'asr-chunk', key, {
            idx: chunk.chunkIndex,
            start: chunk.startSec,
            end: chunk.coveredUntilSec,
            total: chunk.totalDurationSec ?? null,
            cues: chunk.cues.length,
          });

          const sourceLang = chunk.language || 'auto';
          const targetLang = this.settings?.targetLang || defaultTargetLang();
          this.controller.appendCues(chunk.cues, { sourceLang, targetLang, isAsr: true });
          this.cuesByKey.set(key, {
            cues: this.controller.getSnapshot().cues,
            sourceLang,
            title: this.activeTitle,
          });

          if (chunk.chunkIndex === 0) {
            this.controller.setTranscribeMediaState(false, false);
            this.syncNativeHide();
            const nearEnd = source.totalDurationSec
              ? chunk.coveredUntilSec >= source.totalDurationSec - 1
              : false;
            if (!isJump && !nearEnd) {
              this.controller.setHudNotice(t('hudCuesReady'), false);
            } else if (isJump) {
              this.controller.setHudNotice('', false);
            }
          }

          const nowMs = (videoEl?.currentTime || this.activeVideoEl?.currentTime || 0) * 1000;
          this.scheduler.onTimeUpdate(nowMs);

          if (streamRef.stopAtSec !== null && chunk.coveredUntilSec >= streamRef.stopAtSec - 1) {
            this.stopAsrStream();
          }
        },
        onDone: (done) => {
          if (this.disposed || this.activeKey !== key || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          if (done.totalDurationSec) {
            source.totalDurationSec = done.totalDurationSec;
          }
          const cueCount = this.controller.getSnapshot().cues.length;
          this.controller.setTranscribeMediaState(cueCount === 0, false);
          logDiag('info', 'x', 'asr-done', key, {
            covered: done.coveredUntilSec,
            total: done.totalDurationSec ?? null,
            chunks: streamRef.chunksReceived,
            cues: cueCount,
          });
          if (cueCount === 0) {
            source.retryCount = (source.retryCount || 0) + 1;
            source.lastRetryAt = Date.now();
            this.controller.setHudNotice(t('hudNoSpeech'), false);
            return;
          }
          const v = videoEl || this.activeVideoEl;
          const knownDur =
            v && Number.isFinite(v.duration) && v.duration > 0
              ? v.duration
              : source.totalDurationSec || 0;
          if (
            (knownDur > 0 && done.coveredUntilSec >= knownDur - 5) ||
            (knownDur === 0 && !isJump && startSec <= 2 && done.coveredUntilSec > 0)
          ) {
            source.complete = true;
          } else if (streamRef.chunksReceived === 0) {
            source.retryCount = (source.retryCount || 0) + 1;
            source.lastRetryAt = Date.now();
          }
          if (this.controller.getSnapshot().hudMessage === t('hudJumpGenerating')) {
            this.controller.setHudNotice('', false);
          }
        },
        onError: (message) => {
          if (this.disposed || this.activeKey !== key || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          const cueCount = this.controller.getSnapshot().cues.length;
          this.controller.setTranscribeMediaState(cueCount === 0, false);
          logDiag('error', 'x', 'asr-error', message, {
            key,
            chunks: streamRef.chunksReceived,
            cues: cueCount,
            retryCount: source.retryCount || 0,
          });
          if (cueCount > 0 && (source.retryCount || 0) < 3) {
            source.retryCount = (source.retryCount || 0) + 1;
            source.lastRetryAt = Date.now();
            return;
          }
          source.retryCount = 3;
          this.controller.setHudNotice(formatAsrHudError(message), true);
        },
        onFallbackLive: (reason) => {
          if (this.disposed || this.activeKey !== key || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          this.controller.setTranscribeMediaState(true, false);
          logDiag('info', 'x', 'asr-fallback-live', reason, { key });
          void sendBg({ type: 'asr-start', title: this.activeTitle || t('xVideoFallback'), url: location.href }).then((res) => {
            if (this.disposed) return;
            if (!res.ok) {
              this.controller.setHudNotice(t('hudClickExtIcon'), false);
            }
          });
        },
      },
    );

    streamRef.cancel = handle.cancel;
    this.activeAsrStream = streamRef;
  }

  private handleSeeked = (): void => {
    const ms = (this.activeVideoEl?.currentTime || 0) * 1000;
    this.controller.onSeek();
    if (this.controller.getSnapshot().strategy === 'ai') {
      this.scheduler.onSeek(ms);
    }
    const source = this.activeKey ? this.asrSourcesByKey.get(this.activeKey) : undefined;
    if (!source || source.complete) return;
    const targetSec = ms / 1000;
    const activeForKey =
      this.activeAsrStream?.key === this.activeKey ? this.activeAsrStream : null;
    if (shouldRestartAsrForSeek(source.coveredRanges, activeForKey, targetSec)) {
      const jumpStart = Math.max(0, Math.floor(targetSec - 2));
      logDiag('info', 'x', 'asr-seek-jump', this.activeKey, {
        targetSec: Math.round(targetSec * 10) / 10,
        jumpStart,
      });
      this.startProgressiveAsr(
        this.activeKey,
        source.mediaUrl,
        source.pageUrl,
        jumpStart,
        this.activeVideoEl,
        true,
      );
    }
  };

  private injectTriggerStyles(): void {
    if (this.triggerStyleEl) return;
    const el = document.createElement('style');
    el.id = TRIGGER_STYLE_ID;
    el.textContent = `
      .${TRIGGER_CLASS} {
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: 32px !important;
        height: 32px !important;
        padding: 0 !important;
        border: 0 !important;
        border-radius: 50% !important;
        background: transparent !important;
        cursor: pointer !important;
        pointer-events: auto !important;
        flex: none !important;
        align-self: center !important;
        transition: background 0.14s ease, opacity 0.14s ease, filter 0.14s ease !important;
      }
      .${TRIGGER_CLASS}.butea-x-bar-btn {
        margin-left: 2px !important;
        opacity: 0.9 !important;
      }
      .${TRIGGER_CLASS}.butea-x-bar-btn[data-active="0"] {
        filter: grayscale(1) !important;
        opacity: 0.62 !important;
      }
      .${TRIGGER_CLASS}.butea-x-bar-btn:hover {
        background: rgba(255, 90, 5, 0.16) !important;
        opacity: 1 !important;
        filter: none !important;
      }
      .${TRIGGER_CLASS}.butea-x-corner-btn {
        position: absolute !important;
        top: 10px !important;
        right: 10px !important;
        z-index: 2147483001 !important;
        background: rgba(16, 18, 22, 0.72) !important;
        border: 1px solid rgba(255, 255, 255, 0.22) !important;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35) !important;
        backdrop-filter: blur(8px) !important;
        -webkit-backdrop-filter: blur(8px) !important;
      }
      .${TRIGGER_CLASS}.butea-x-corner-btn:hover {
        background: rgba(28, 32, 36, 0.94) !important;
      }
      .${TRIGGER_CLASS} .butea-x-icon {
        width: 20px !important;
        height: 20px !important;
        border-radius: 5px !important;
        display: block !important;
        object-fit: cover !important;
        flex: none !important;
        pointer-events: none !important;
      }
      [data-butea-active="1"] .butea-x-corner-btn {
        display: none !important;
      }
    `;
    document.head.appendChild(el);
    this.triggerStyleEl = el;
  }

  private syncNativeHide(): void {
    const snap = this.controller.getSnapshot();
    const shouldHide =
      snap.displayMode !== 'off' && (snap.cues.length > 0 || Boolean(snap.liveAsr?.active));
    if (shouldHide) {
      if (!this.hideStyleEl) {
        this.hideStyleEl = document.createElement('style');
        this.hideStyleEl.id = HIDE_NATIVE_STYLE_ID;
        this.hideStyleEl.textContent = `[data-butea-active="1"] video::cue { opacity: 0 !important; }`;
        document.head.appendChild(this.hideStyleEl);
      }
    } else {
      this.hideStyleEl?.remove();
      this.hideStyleEl = null;
    }
  }

  private resolveTweetId(playerEl: HTMLElement): string {
    return resolveTweetIdFromDom(playerEl, location.href);
  }

  private resolveMediaId(playerEl: HTMLElement, videoEl: HTMLVideoElement | null): string {
    const candidates: string[] = [];
    if (videoEl) {
      if (videoEl.poster) candidates.push(videoEl.poster);
      if (videoEl.currentSrc) candidates.push(videoEl.currentSrc);
      if (videoEl.src) candidates.push(videoEl.src);
      for (const s of Array.from(videoEl.querySelectorAll<HTMLSourceElement>('source[src]'))) {
        candidates.push(s.src);
      }
    }
    for (const img of Array.from(playerEl.querySelectorAll<HTMLImageElement>('img[src*="twimg.com"]'))) {
      candidates.push(img.src);
    }
    for (const url of candidates) {
      const id = extractXMediaIdFromUrl(url);
      if (id) return id;
    }
    return '';
  }

  private collectPerfMediaUrls(): string[] {
    if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
      return [];
    }
    const entries = performance.getEntriesByType('resource');
    const out: string[] = [];
    for (const entry of entries) {
      if (entry.name && entry.name.includes('video.twimg.com') && /\.(mp4|m3u8)(\?|$)/i.test(entry.name)) {
        out.push(entry.name);
      }
    }
    return out;
  }

  private rememberMediaUrl(url?: string): void {
    if (!url || !/^https:\/\/video\.twimg\.com\//i.test(url)) return;
    if (this.capturedMediaUrls.size >= 160 && !this.capturedMediaUrls.has(url)) {
      const first = this.capturedMediaUrls.values().next().value;
      if (first) this.capturedMediaUrls.delete(first);
    }
    this.capturedMediaUrls.add(url);
  }

  private findTweetActionBar(playerEl: HTMLElement): HTMLElement | null {
    const scope = playerEl.closest('article, [data-testid="cellInnerDiv"]');
    if (!scope) return null;
    for (const grp of Array.from(scope.querySelectorAll<HTMLElement>('[role="group"]'))) {
      if (
        grp.querySelector(
          '[data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="bookmark"]',
        )
      ) {
        return grp;
      }
    }
    return null;
  }

  private scanVideoPlayers(): void {
    const list = this.findXVideoContainers();
    for (const { container, video } of list) {
      const tweetScope = container.closest<HTMLElement>('article, [data-testid="cellInnerDiv"]');
      const existing = (tweetScope || container).querySelector<HTMLButtonElement>(`.${TRIGGER_CLASS}`);
      if (existing) {
        this.barBtnsByContainer.set(container, existing);
        continue;
      }

      const actionBar = this.findTweetActionBar(container);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-active', this.activePlayerEl === container ? '1' : '0');
      const iconUrl = getBrandIconUrl();
      if (iconUrl) {
        const img = document.createElement('img');
        img.className = 'butea-x-icon';
        img.src = iconUrl;
        img.alt = 'TransReel';
        img.draggable = false;
        btn.appendChild(img);
      } else {
        btn.textContent = 'TR';
      }
      btn.title = t('xToggleTitle');
      btn.setAttribute('aria-label', t('xToggleTitle'));

      const stop = (e: Event) => {
        e.stopPropagation();
      };
      btn.addEventListener('pointerdown', stop);
      btn.addEventListener('mousedown', stop);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.activePlayerEl === container && this.controller.getSnapshot().mediaId) {
          this.controller.toggleMenu();
        } else {
          void this.activatePlayer(container, video);
        }
      });

      if (actionBar) {
        btn.className = `${TRIGGER_CLASS} butea-x-bar-btn`;
        actionBar.appendChild(btn);
      } else {
        const cs = getComputedStyle(container);
        if (cs.position === 'static') container.style.position = 'relative';
        btn.className = `${TRIGGER_CLASS} butea-x-corner-btn`;
        container.appendChild(btn);
      }
      this.barBtnsByContainer.set(container, btn);
      if (this.activePlayerEl === container) {
        this.activeBarBtn = btn;
      }
    }
    this.syncBarButtons();
  }

  private extractTrackCues(track: TextTrack): RawCue[] {
    if (!track.cues || track.cues.length === 0) return [];
    const raw: RawCue[] = [];
    for (let j = 0; j < track.cues.length; j++) {
      const c = track.cues[j] as VTTCue;
      const text = stripVttTags(String(c.text || '')).trim();
      if (text && c.endTime > c.startTime) {
        raw.push({
          startMs: Math.round(c.startTime * 1000),
          endMs: Math.round(c.endTime * 1000),
          text,
        });
      }
    }
    return raw;
  }

  private async tryLoadSoftCues(videoEl: HTMLVideoElement | null, meta: XVideoMeta | null): Promise<RawCue[] | null> {
    // 1. HTML5 textTracks (enable disabled caption tracks briefly so cues populate)
    if (videoEl?.textTracks?.length) {
      const toPoll: TextTrack[] = [];
      for (let i = 0; i < videoEl.textTracks.length; i++) {
        const track = videoEl.textTracks[i];
        const raw = this.extractTrackCues(track);
        if (raw.length > 0) {
          track.mode = 'hidden';
          return raw;
        }
        if ((track.kind === 'subtitles' || track.kind === 'captions') && track.mode === 'disabled') {
          track.mode = 'hidden';
          toPoll.push(track);
        }
      }
      if (toPoll.length > 0) {
        for (let attempt = 0; attempt < 6; attempt++) {
          await new Promise((r) => window.setTimeout(r, 100));
          for (const track of toPoll) {
            const raw = this.extractTrackCues(track);
            if (raw.length > 0) return raw;
          }
        }
      }
    }

    // 2. Captured VTT matched by mediaId
    if (meta?.mediaId) {
      for (const [url, body] of this.vttByUrl) {
        if (url.includes(meta.mediaId)) {
          const cues = parseWebVtt(body);
          if (cues.length > 0) return cues;
        }
      }
    }

    // 3. HLS master manifests matched by exact URL or mediaId -> subtitle playlist -> WebVTT segments
    const candidateM3u8s = new Set<string>();
    if (meta?.m3u8Url) candidateM3u8s.add(meta.m3u8Url);
    if (meta?.mediaId) {
      for (const url of this.hlsByUrl.keys()) {
        if (url.includes(meta.mediaId)) candidateM3u8s.add(url);
      }
      for (const url of [...this.capturedMediaUrls, ...this.collectPerfMediaUrls()]) {
        if (url.includes(meta.mediaId) && /\.m3u8(\?|$)/i.test(url)) candidateM3u8s.add(url);
      }
    }

    for (const m3u8Url of candidateM3u8s) {
      const m3u8Text =
        this.hlsByUrl.get(m3u8Url) ||
        (await sendBg({ type: 'fetch-url', url: m3u8Url })).text ||
        '';
      if (!m3u8Text || !m3u8Text.includes('TYPE=SUBTITLES')) continue;
      const subTracks = parseHlsSubtitleUrls(m3u8Text, m3u8Url);
      const picked =
        subTracks.find((t) => t.lang.toLowerCase().startsWith('en')) || subTracks[0];
      if (!picked) continue;
      const subPlaylistRes = await sendBg({ type: 'fetch-url', url: picked.url });
      if (!subPlaylistRes.ok || !subPlaylistRes.text) continue;
      if (subPlaylistRes.text.trim().startsWith('WEBVTT')) {
        const cues = parseWebVtt(subPlaylistRes.text);
        if (cues.length > 0) return cues;
      }
      const vttUrls = parseHlsMediaPlaylistVttUrls(subPlaylistRes.text, picked.url);
      const collected: RawCue[] = [];
      for (const vttUrl of vttUrls.slice(0, 60)) {
        const cachedVtt = this.vttByUrl.get(vttUrl);
        const body = cachedVtt || (await sendBg({ type: 'fetch-url', url: vttUrl })).text || '';
        if (body) collected.push(...parseWebVtt(body));
      }
      if (collected.length > 0) return collected;
    }

    return null;
  }

  private async activatePlayer(
    playerEl: HTMLElement,
    explicitVideoEl?: HTMLVideoElement | null,
    forceAsr = false,
  ): Promise<void> {
    if (this.disposed) return;
    document
      .querySelectorAll('[data-butea-active="1"]')
      .forEach((el) => el.removeAttribute('data-butea-active'));

    const videoEl = explicitVideoEl || playerEl.querySelector<HTMLVideoElement>('video');
    this.detachedSince = 0;
    this.bindActivePlayer(playerEl, videoEl);
    this.onAnchorChange?.();

    const mediaId = this.resolveMediaId(playerEl, videoEl);
    const metaByMedia = mediaId ? this.videosByMediaId.get(mediaId) : undefined;
    const tweetId = metaByMedia?.tweetId || this.resolveTweetId(playerEl);
    const meta =
      metaByMedia ||
      (tweetId ? this.videosByTweet.get(tweetId) : undefined) ||
      null;
    const matchMediaId = mediaId || meta?.mediaId;
    const picked = pickMediaUrlsFromList(
      [...this.capturedMediaUrls, ...this.collectPerfMediaUrls()],
      matchMediaId,
    );
    const mediaUrl = meta?.mp4Url || picked.mp4Url || picked.m3u8Url || meta?.m3u8Url;
    const softMeta =
      meta ||
      (matchMediaId || picked.m3u8Url
        ? {
            tweetId,
            mediaId: matchMediaId,
            m3u8Url: picked.m3u8Url,
            vttUrls: [],
          }
        : null);

    this.activeTitle = meta?.title || t('xVideoFallback');
    const key = tweetId || matchMediaId || mediaUrl || `x-${Date.now()}`;
    this.activeKey = key;
    this.activeMediaId = matchMediaId || '';
    logDiag('info', 'x', 'activate', key, {
      forceAsr,
      hasMeta: Boolean(meta),
      mediaUrl: mediaUrl ? sanitizeUrlForLog(mediaUrl) : '',
    });

    if (this.loadingKey === key || (this.activeAsrStream?.key === key && !forceAsr)) return;

    this.stopAsrStream();
    this.scheduler.reset();
    this.controller.resetSession(key, this.activeTitle);
    const targetLang = this.settings?.targetLang || defaultTargetLang();

    const cached = this.cuesByKey.get(key);
    if (cached && !forceAsr) {
      this.controller.setCues(cached.cues, {
        strategy: 'ai',
        hasNativeTarget: false,
        sourceLang: cached.sourceLang,
        targetLang,
      });
      this.syncNativeHide();
      const curSec = videoEl?.currentTime || 0;
      this.scheduler.onTimeUpdate(curSec * 1000);
      const source = this.asrSourcesByKey.get(key);
      if (source && !source.complete && !isTimeCovered(source.coveredRanges, curSec, 0)) {
        const startSec = curSec < 15 ? 0 : Math.floor(curSec - 2);
        this.startProgressiveAsr(key, source.mediaUrl, source.pageUrl, startSec, videoEl, curSec >= 15);
      }
      return;
    }

    this.loadingKey = key;
    this.controller.setTranscribeMediaState(true, true);

    try {
      // Tier A: Soft captions
      if (!forceAsr) {
        const soft = await this.tryLoadSoftCues(videoEl, softMeta);
        if (soft && soft.length > 0) {
          logDiag('info', 'x', 'soft-cues', key, { count: soft.length });
          const cues = mergeCues(soft, { isAsr: false });
          this.cuesByKey.set(key, { cues, sourceLang: 'auto', title: this.activeTitle });
          this.controller.setCues(cues, {
            strategy: 'ai',
            hasNativeTarget: false,
            sourceLang: 'auto',
            targetLang,
          });
          this.controller.setTranscribeMediaState(false, false);
          this.controller.setHudNotice(t('hudXNativeSoft'), false);
          this.syncNativeHide();
          this.scheduler.onTimeUpdate((videoEl?.currentTime || 0) * 1000);
          return;
        }
      }

      // Tier B: Progressive SSE ASR via self-hosted server
      const pageUrl = tweetId ? `https://x.com/i/status/${tweetId}` : undefined;
      if (!mediaUrl && !pageUrl) {
        this.controller.setTranscribeMediaState(true, false);
        this.controller.setHudNotice(t('hudXNoDirectUrl'), true);
        return;
      }

      const curSec = videoEl?.currentTime || 0;
      const startSec = curSec < 15 ? 0 : Math.floor(curSec - 2);
      if (forceAsr) {
        this.asrSourcesByKey.delete(key);
        this.cuesByKey.delete(key);
      }
      this.startProgressiveAsr(key, mediaUrl, pageUrl, startSec, videoEl, false);
    } finally {
      if (this.loadingKey === key) this.loadingKey = '';
    }
  }

  private postToMain(msg: IsolatedToMainMessage): void {
    window.postMessage(msg, '*');
  }

  private handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_MAIN) return;
    const msg = event.data as MainWorldMessage;
    if (msg.type === 'X_VIDEOS_META') {
      for (const v of msg.videos) {
        this.videosByTweet.set(v.tweetId, v);
        if (v.mediaId) this.videosByMediaId.set(v.mediaId, v);
        const urlMediaId = extractXMediaIdFromUrl(v.mp4Url || v.m3u8Url || '');
        if (urlMediaId) this.videosByMediaId.set(urlMediaId, v);
        this.rememberMediaUrl(v.mp4Url);
        this.rememberMediaUrl(v.m3u8Url);
      }
    } else if (msg.type === 'X_MEDIA_URL_CAPTURED') {
      this.rememberMediaUrl(msg.url);
    } else if (msg.type === 'X_VTT_CAPTURED') {
      this.vttByUrl.set(msg.url, msg.body);
      if (this.activeMediaId && msg.url.includes(this.activeMediaId) && this.activeAsrStream) {
        void this.tryUpgradeActiveToSoft();
      }
    } else if (msg.type === 'X_HLS_SUBTITLES') {
      this.hlsByUrl.set(msg.url, msg.body);
      if (this.activeMediaId && msg.url.includes(this.activeMediaId) && this.activeAsrStream) {
        void this.tryUpgradeActiveToSoft();
      }
    }
  };

  private async tryUpgradeActiveToSoft(): Promise<void> {
    if (!this.activeMediaId || !this.activeKey || this.disposed) return;
    const key = this.activeKey;
    const soft = await this.tryLoadSoftCues(this.activeVideoEl, {
      tweetId: '',
      mediaId: this.activeMediaId,
      vttUrls: [],
    });
    if (!soft || !soft.length || this.disposed || this.activeKey !== key) return;
    this.stopAsrStream();
    this.asrSourcesByKey.delete(key);
    this.scheduler.reset();
    const targetLang = this.settings?.targetLang || defaultTargetLang();
    const cues = mergeCues(soft, { isAsr: false });
    this.cuesByKey.set(key, { cues, sourceLang: 'auto', title: this.activeTitle });
    this.controller.setCues(cues, {
      strategy: 'ai',
      hasNativeTarget: false,
      sourceLang: 'auto',
      targetLang,
    });
    this.controller.setTranscribeMediaState(false, false);
    this.syncNativeHide();
    this.scheduler.onTimeUpdate((this.activeVideoEl?.currentTime || 0) * 1000);
  }
}
