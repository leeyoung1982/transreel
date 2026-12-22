import {
  MSG_SOURCE_ISOLATED,
  MSG_SOURCE_MAIN,
  type IsolatedToMainMessage,
  type MainWorldMessage,
  type YtTrackMetaPayload,
} from '@/types/messages';
import type { Cue, DisplayMode, MediaAdapter, MediaPlaybackState, SessionStats } from '@/types/subtitle';
import type { Settings } from '@/types/settings';
import {
  extractYouTubeVideoId,
  isYouTubeShortsPath,
  parseYouTubePayload,
} from '@/core/parsers/youtube-json3';
import { alignDualTracks, mergeCues } from '@/core/parsers/cue-merger';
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
import { getSettings, updateSubtitlePrefs } from '@/core/storage/settings';
import {
  dispatchTranslateBatch,
  findBestTargetTrack,
  isSameLanguage,
  logDiag,
  sendBg,
  startTranscribeStream,
  targetLangMatches,
} from './transport';
import { resolveOverlayAnchor } from '@/ui/mount-player-ui';
import { defaultTargetLang, t } from '@/core/i18n';

const HIDE_STYLE_ID = 'butea-sub-yt-hide-native';

interface ActiveYtAsrStream {
  cancel: () => void;
  videoId: string;
  startSec: number;
  frontierSec: number;
  stopAtSec: number | null;
  chunksReceived: number;
}

export class YouTubeAdapter implements MediaAdapter {
  readonly platform = 'youtube' as const;
  readonly source = 'track' as const;

  readonly controller: SubtitleSessionController;
  private readonly scheduler: LookaheadScheduler;

  private settings: Settings | null = null;
  private videoId = '';
  private title = '';
  private tracks: YtTrackMetaPayload[] = [];
  private capturedByKey = new Map<string, string>();
  private capturedPotUrlByVideo = new Map<string, string>();
  private videoEl: HTMLVideoElement | null = null;
  private tickTimer: number | null = null;
  private activeStrategy: 'native-dual' | 'ai' = 'native-dual';
  private hideStyleEl: HTMLStyleElement | null = null;
  private activeAsrStream: ActiveYtAsrStream | null = null;
  private asrPageUrl = '';
  private asrCoveredRanges: CoverageRange[] = [];
  private asrTotalDurationSec: number | undefined;
  private asrComplete = false;
  private asrRetryCount = 0;
  private lastAsrRetryAt = 0;
  private lastWatchdogCheckAt = 0;
  private builtKey = '';
  private rebuildingKey = '';
  private onAnchorChange?: () => void;
  private disposed = false;

  setOnAnchorChange(fn: () => void): void {
    this.onAnchorChange = fn;
  }

  constructor(initialSettings: Settings) {
    this.settings = initialSettings;
    this.activeStrategy = initialSettings.subtitlePrefs.preferNativeDual ? 'native-dual' : 'ai';

    this.controller = new SubtitleSessionController(
      'youtube',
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
        onTranscribeMedia: () => {
          void this.transcribeCurrentVideo();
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
    window.addEventListener('yt-navigate-finish', this.handleNavigate);
    this.attachVideoWatcher();
    this.syncNativeHide();

    this.tickTimer = window.setInterval(() => {
      if (this.disposed) return;
      this.checkUrlVideoChange();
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
      const now = Date.now();
      if (now - this.lastWatchdogCheckAt >= 1000) {
        this.lastWatchdogCheckAt = now;
        this.checkAsrAutoResume(v);
      }
    }, 100);

    // Ask MAIN world for metadata in case initial post happened before isolated script mounted
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'YT_REQUEST_META' });
  }

  dispose(): void {
    this.disposed = true;
    this.stopAsrStream();
    this.scheduler.dispose();
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    window.removeEventListener('message', this.handleWindowMessage);
    window.removeEventListener('yt-navigate-finish', this.handleNavigate);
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
      this.builtKey = '';
      this.rebuildingKey = '';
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
    const v = this.findVideo();
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    this.controller.onSeek();
    if (this.controller.getSnapshot().strategy === 'ai') {
      this.scheduler.onSeek(ms);
    }
  }

  pause(): void {
    this.findVideo()?.pause();
  }

  play(): void {
    void this.findVideo()?.play?.();
  }

  async setStrategy(strategy: 'native-dual' | 'ai'): Promise<void> {
    this.activeStrategy = strategy;
    this.builtKey = '';
    this.rebuildingKey = '';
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
    if (!this.videoId) return null;
    return this.controller.getStatus();
  }

  getAnchorElement(): HTMLElement {
    const player = isYouTubeShortsPath(location.pathname)
      ? document.querySelector<HTMLElement>('#shorts-player') ||
        document.querySelector<HTMLElement>('ytd-reel-video-renderer[is-active] .html5-video-player') ||
        document.querySelector<HTMLElement>('ytd-reel-video-renderer[is-active]') ||
        document.querySelector<HTMLElement>('#movie_player, .html5-video-player')
      : document.querySelector<HTMLElement>('#movie_player, .html5-video-player');
    return resolveOverlayAnchor(player, document.fullscreenElement, document.body).anchor;
  }

  private stopAsrStream(): void {
    if (!this.activeAsrStream) return;
    const cur = this.activeAsrStream;
    this.activeAsrStream = null;
    cur.cancel();
    const snap = this.controller.getSnapshot();
    if (snap.transcribingMedia) {
      this.controller.setTranscribeMediaState(snap.cues.length === 0, false);
    }
  }

  private resetAsrState(): void {
    this.stopAsrStream();
    this.asrPageUrl = '';
    this.asrCoveredRanges = [];
    this.asrTotalDurationSec = undefined;
    this.asrComplete = false;
    this.asrRetryCount = 0;
    this.lastAsrRetryAt = 0;
  }

  private checkAsrAutoResume(v: HTMLVideoElement): void {
    const snap = this.controller.getSnapshot();
    if (
      !this.asrPageUrl ||
      !this.videoId ||
      this.asrComplete ||
      this.activeAsrStream !== null ||
      snap.displayMode === 'off' ||
      v.paused ||
      v.ended ||
      this.asrRetryCount >= 3
    ) {
      return;
    }
    const curSec = v.currentTime || 0;
    const knownDur =
      Number.isFinite(v.duration) && v.duration > 0
        ? v.duration
        : this.asrTotalDurationSec || 0;
    if (knownDur > 0 && curSec >= knownDur - 3) return;
    if (isTimeCovered(this.asrCoveredRanges, curSec, 20)) return;
    if (Date.now() - this.lastAsrRetryAt < 4_000) return;

    this.lastAsrRetryAt = Date.now();
    const resumeSec = findResumeStartSec(this.asrCoveredRanges, curSec);
    logDiag('info', 'youtube', 'asr-watchdog-resume', this.videoId, {
      curSec: Math.round(curSec * 10) / 10,
      resumeSec,
      retryCount: this.asrRetryCount,
    });
    this.startProgressiveAsr(this.videoId, this.asrPageUrl, resumeSec, true);
  }

  private startProgressiveAsr(
    activeId: string,
    pageUrl: string,
    startSec: number,
    isJump: boolean,
  ): void {
    this.stopAsrStream();
    this.asrPageUrl = pageUrl;
    const stopAtSec = isJump ? findNextCoveredStart(this.asrCoveredRanges, startSec + 5) : null;
    const streamRef: ActiveYtAsrStream = {
      cancel: () => {},
      videoId: activeId,
      startSec,
      frontierSec: startSec,
      stopAtSec,
      chunksReceived: 0,
    };

    logDiag('info', 'youtube', 'asr-start', activeId, {
      startSec,
      isJump,
      shorts: isYouTubeShortsPath(location.pathname),
    });

    this.controller.setTranscribeMediaState(true, true);
    if (isJump) {
      this.controller.setHudNotice(t('hudJumpGenerating'), false);
    } else {
      this.controller.setHudNotice(t('hudGenerating'), false);
    }

    const targetLang = this.settings?.targetLang || defaultTargetLang();
    const handle = startTranscribeStream(
      {
        pageUrl,
        language: this.settings?.asr.language || 'auto',
        startSec,
        firstChunkSec: 20,
        chunkSec: 30,
      },
      {
        onChunk: (chunk) => {
          if (this.disposed || this.videoId !== activeId || this.activeAsrStream !== streamRef) return;
          streamRef.chunksReceived++;
          this.asrRetryCount = 0;
          streamRef.frontierSec = Math.max(streamRef.frontierSec, chunk.coveredUntilSec);
          this.asrCoveredRanges = addCoveredRange(
            this.asrCoveredRanges,
            chunk.startSec,
            chunk.coveredUntilSec,
          );
          if (chunk.totalDurationSec) {
            this.asrTotalDurationSec = chunk.totalDurationSec;
          }

          logDiag('info', 'youtube', 'asr-chunk', activeId, {
            idx: chunk.chunkIndex,
            start: chunk.startSec,
            end: chunk.coveredUntilSec,
            total: chunk.totalDurationSec ?? null,
            cues: chunk.cues.length,
          });

          this.controller.appendCues(chunk.cues, {
            sourceLang: chunk.language || 'auto',
            targetLang,
            isAsr: true,
          });

          if (chunk.chunkIndex === 0) {
            this.builtKey = `${activeId}:asr:${targetLang}`;
            this.controller.setTranscribeMediaState(false, false);
            this.onAnchorChange?.();
            this.syncNativeHide();
            const nearEnd = this.asrTotalDurationSec
              ? chunk.coveredUntilSec >= this.asrTotalDurationSec - 1
              : false;
            if (!isJump && !nearEnd) {
              this.controller.setHudNotice(t('hudCuesReady'), false);
            } else if (isJump) {
              this.controller.setHudNotice('', false);
            }
          }

          const ms = (this.findVideo()?.currentTime || 0) * 1000;
          this.scheduler.onTimeUpdate(ms);

          if (streamRef.stopAtSec !== null && chunk.coveredUntilSec >= streamRef.stopAtSec - 1) {
            this.stopAsrStream();
          }
        },
        onDone: (done) => {
          if (this.disposed || this.videoId !== activeId || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          if (done.totalDurationSec) {
            this.asrTotalDurationSec = done.totalDurationSec;
          }
          const cueCount = this.controller.getSnapshot().cues.length;
          this.controller.setTranscribeMediaState(cueCount === 0, false);
          logDiag('info', 'youtube', 'asr-done', activeId, {
            covered: done.coveredUntilSec,
            total: done.totalDurationSec ?? null,
            chunks: streamRef.chunksReceived,
            cues: cueCount,
          });
          if (cueCount === 0) {
            this.asrRetryCount++;
            this.lastAsrRetryAt = Date.now();
            this.controller.setHudNotice(t('hudNoSpeech'), false);
            return;
          }
          const v = this.findVideo();
          const knownDur =
            v && Number.isFinite(v.duration) && v.duration > 0
              ? v.duration
              : this.asrTotalDurationSec || 0;
          if (
            (knownDur > 0 && done.coveredUntilSec >= knownDur - 5) ||
            (knownDur === 0 && !isJump && startSec <= 2 && done.coveredUntilSec > 0)
          ) {
            this.asrComplete = true;
          } else if (streamRef.chunksReceived === 0) {
            this.asrRetryCount++;
            this.lastAsrRetryAt = Date.now();
          }
          if (this.controller.getSnapshot().hudMessage === t('hudJumpGenerating')) {
            this.controller.setHudNotice('', false);
          }
        },
        onError: (message) => {
          if (this.disposed || this.videoId !== activeId || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          const cueCount = this.controller.getSnapshot().cues.length;
          this.controller.setTranscribeMediaState(cueCount === 0, false);
          logDiag('error', 'youtube', 'asr-error', message, {
            videoId: activeId,
            chunks: streamRef.chunksReceived,
            cues: cueCount,
            retryCount: this.asrRetryCount,
          });
          if (cueCount > 0 && this.asrRetryCount < 3) {
            this.asrRetryCount++;
            this.lastAsrRetryAt = Date.now();
            return;
          }
          this.asrRetryCount = 3;
          this.controller.setHudNotice(formatAsrHudError(message), true);
        },
        onFallbackLive: (reason) => {
          if (this.disposed || this.videoId !== activeId || this.activeAsrStream !== streamRef) return;
          this.activeAsrStream = null;
          this.controller.setTranscribeMediaState(true, false);
          logDiag('info', 'youtube', 'asr-fallback-live', reason, { videoId: activeId });
          void sendBg({
            type: 'asr-start',
            title: this.title || document.title,
            url: location.href,
          }).then((res) => {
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

  async transcribeCurrentVideo(): Promise<void> {
    if (this.disposed || !this.videoId || this.activeAsrStream?.videoId === this.videoId) return;
    const activeId = this.videoId;
    const isShorts = isYouTubeShortsPath(location.pathname);
    const pageUrl = isShorts
      ? `https://www.youtube.com/shorts/${activeId}`
      : `https://www.youtube.com/watch?v=${activeId}`;

    this.scheduler.reset();
    this.asrCoveredRanges = [];
    this.asrTotalDurationSec = undefined;
    this.asrComplete = false;
    const curSec = this.findVideo()?.currentTime || 0;
    const startSec = curSec < 15 ? 0 : Math.floor(curSec - 2);
    this.startProgressiveAsr(activeId, pageUrl, startSec, false);
  }

  private findVideo(): HTMLVideoElement | null {
    if (isYouTubeShortsPath(location.pathname)) {
      const activeReelVideo =
        document.querySelector<HTMLVideoElement>('ytd-reel-video-renderer[is-active] video') ||
        document.querySelector<HTMLVideoElement>('#shorts-player video');
      if (activeReelVideo) return activeReelVideo;
    }
    const el = document.querySelector<HTMLVideoElement>('video.html5-main-video');
    return el || document.querySelector<HTMLVideoElement>('video');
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
    if (!this.asrPageUrl || !this.videoId || this.asrComplete) return;
    const targetSec = ms / 1000;
    const activeForVideo =
      this.activeAsrStream?.videoId === this.videoId ? this.activeAsrStream : null;
    if (shouldRestartAsrForSeek(this.asrCoveredRanges, activeForVideo, targetSec)) {
      const jumpStart = Math.max(0, Math.floor(targetSec - 2));
      logDiag('info', 'youtube', 'asr-seek-jump', this.videoId, {
        targetSec: Math.round(targetSec * 10) / 10,
        jumpStart,
      });
      this.startProgressiveAsr(
        this.videoId,
        this.asrPageUrl,
        jumpStart,
        true,
      );
    }
  };

  private handleNavigate = (): void => {
    this.checkUrlVideoChange();
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'YT_REQUEST_META' });
  };

  private checkUrlVideoChange(): void {
    const isShorts = isYouTubeShortsPath(location.pathname);
    this.controller.setCompactLayout(isShorts);
    const id = extractYouTubeVideoId(location.search, location.pathname);
    if (!id || id === this.videoId) return;
    this.videoId = id;
    this.tracks = [];
    this.resetAsrState();
    this.builtKey = '';
    this.rebuildingKey = '';
    this.scheduler.reset();
    this.controller.resetSession(id, document.title.replace(/\s*-\s*YouTube$/, ''));
    this.onAnchorChange?.();
    this.postToMain({ source: MSG_SOURCE_ISOLATED, type: 'YT_REQUEST_META' });
  }

  private postToMain(msg: IsolatedToMainMessage): void {
    window.postMessage(msg, '*');
  }

  private handleWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_MAIN) return;
    const msg = event.data as MainWorldMessage;

    if (msg.type === 'YT_TRACKS_META') {
      const urlId = extractYouTubeVideoId(location.search, location.pathname);
      const currentId = urlId || msg.videoId;
      if (msg.videoId !== currentId) return;
      if (this.videoId !== msg.videoId) {
        this.resetAsrState();
        this.builtKey = '';
        this.rebuildingKey = '';
        this.scheduler.reset();
        this.controller.resetSession(msg.videoId, msg.title);
        this.onAnchorChange?.();
      }
      this.controller.setCompactLayout(isYouTubeShortsPath(location.pathname));
      this.videoId = msg.videoId;
      this.title = msg.title;
      this.tracks = msg.tracks;
      logDiag('info', 'youtube', 'tracks-meta', msg.videoId, {
        count: msg.tracks.length,
        shorts: isYouTubeShortsPath(location.pathname),
      });
      if (msg.tracks.length === 0) {
        if (this.controller.getSnapshot().cues.length === 0) {
          this.controller.setTranscribeMediaState(true, this.activeAsrStream?.videoId === msg.videoId);
          if (isYouTubeShortsPath(location.pathname)) {
            this.controller.setHudNotice(t('hudNoNativeYtHint'), false);
          }
        }
        return;
      }
      if (this.builtKey.includes(':asr:') || this.activeAsrStream) {
        this.builtKey = '';
        this.resetAsrState();
      }
      this.controller.setTranscribeMediaState(false, false);
      void this.rebuildCues();
    } else if (msg.type === 'YT_TIMEDTEXT_CAPTURED') {
      const key = `${msg.videoId}:${msg.lang}:${msg.kind}`;
      this.capturedByKey.set(key, msg.body);
      if (msg.url.includes('pot=')) {
        this.capturedPotUrlByVideo.set(msg.videoId, msg.url);
      }
      if (
        msg.videoId === this.videoId &&
        (this.controller.getSnapshot().cues.length === 0 ||
          this.builtKey.includes(':asr:') ||
          this.activeAsrStream)
      ) {
        if (this.builtKey.includes(':asr:') || this.activeAsrStream) {
          this.builtKey = '';
          this.resetAsrState();
        }
        void this.rebuildCues();
      }
    }
  };

  private syncNativeHide(): void {
    const snap = this.controller.getSnapshot();
    const active = snap.displayMode !== 'off' && (snap.cues.length > 0 || Boolean(snap.liveAsr?.active));
    if (active) {
      if (!this.hideStyleEl) {
        this.hideStyleEl = document.createElement('style');
        this.hideStyleEl.id = HIDE_STYLE_ID;
        this.hideStyleEl.textContent = `.ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }`;
        document.head.appendChild(this.hideStyleEl);
      }
    } else {
      this.hideStyleEl?.remove();
      this.hideStyleEl = null;
    }
  }

  private pickSourceAndTargetTracks(targetLang: string): {
    sourceTrack?: YtTrackMetaPayload;
    targetTrack?: YtTrackMetaPayload;
  } {
    if (!this.tracks.length) return {};
    const targetTrack = findBestTargetTrack(this.tracks, targetLang);

    const manualNonTarget = this.tracks.filter(
      (t) => !t.isAsr && t !== targetTrack && !targetLangMatches(t.lang, targetLang),
    );
    const asrNonTarget = this.tracks.filter(
      (t) => t.isAsr && t !== targetTrack && !targetLangMatches(t.lang, targetLang),
    );
    const preferEn = (list: YtTrackMetaPayload[]) => list.find((t) => t.lang.toLowerCase().startsWith('en')) || list[0];

    const sourceTrack = preferEn(manualNonTarget) || preferEn(asrNonTarget) || targetTrack;
    return { sourceTrack, targetTrack };
  }

  private async fetchTrackBody(track: YtTrackMetaPayload): Promise<string> {
    const capKey = `${this.videoId}:${track.lang}:${track.isAsr ? 'asr' : ''}`;
    const directCap = this.capturedByKey.get(capKey);
    if (directCap) return directCap;

    // 1. Try track baseUrl with fmt=json3 (attach captured pot token if available)
    const u = new URL(track.baseUrl);
    u.searchParams.set('fmt', 'json3');
    const potUrl = this.capturedPotUrlByVideo.get(this.videoId);
    if (potUrl && !u.searchParams.has('pot')) {
      const pot = new URL(potUrl).searchParams.get('pot');
      if (pot) u.searchParams.set('pot', pot);
    }

    const res = await sendBg({ type: 'fetch-url', url: u.toString() });
    if (res.ok && res.text && res.text.trim().length > 0) return res.text;

    // 2. Fallback: ask YouTube's own player to activate the caption so BotGuard issues a signed request
    this.postToMain({
      source: MSG_SOURCE_ISOLATED,
      type: 'YT_ACTIVATE_CAPTION',
      lang: track.lang,
      kind: track.isAsr ? 'asr' : undefined,
    });

    const body = await this.waitForCapturedKey(capKey, 4_000);
    return body || '';
  }

  private waitForCapturedKey(key: string, timeoutMs: number): Promise<string | null> {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = window.setInterval(() => {
        const hit = this.capturedByKey.get(key);
        if (hit) {
          window.clearInterval(timer);
          resolve(hit);
        } else if (Date.now() - started >= timeoutMs) {
          window.clearInterval(timer);
          resolve(null);
        }
      }, 150);
    });
  }

  private async rebuildCues(): Promise<void> {
    if (this.disposed || !this.videoId || !this.tracks.length) return;
    const runVideoId = this.videoId;
    const targetLang = this.settings?.targetLang || defaultTargetLang();
    const key = `${runVideoId}:${this.activeStrategy}:${targetLang}:${this.tracks.length}`;
    if (this.builtKey === key || this.rebuildingKey === key) return;
    this.rebuildingKey = key;

    try {
      const { sourceTrack, targetTrack } = this.pickSourceAndTargetTracks(targetLang);
      if (!sourceTrack) return;

      const srcBody = await this.fetchTrackBody(sourceTrack);
      if (this.disposed || this.videoId !== runVideoId) return;
      if (!srcBody) {
        logDiag('warn', 'youtube', 'track-empty', runVideoId, {
          lang: sourceTrack.lang,
          isAsr: Boolean(sourceTrack.isAsr),
        });
        this.controller.setHudNotice(t('hudWaitingYtTracks'), false);
        return;
      }

      const rawSrc = parseYouTubePayload(srcBody);
      if (!rawSrc.length) return;

      let cues: Cue[] = mergeCues(rawSrc, { isAsr: sourceTrack.isAsr });
      const hasNativeTarget = Boolean(targetTrack && targetTrack.id !== sourceTrack.id);

      if (hasNativeTarget && targetTrack) {
        const tgtBody = await this.fetchTrackBody(targetTrack);
        if (this.disposed || this.videoId !== runVideoId) return;
        if (tgtBody) {
          const rawTgt = parseYouTubePayload(tgtBody);
          cues = alignDualTracks(cues, rawTgt);
        }
      }

      const isPassthrough =
        !hasNativeTarget &&
        isSameLanguage(sourceTrack.lang, targetLangMatches(sourceTrack.lang, targetLang) ? sourceTrack.lang : '');
      const effectiveStrategy = isPassthrough
        ? 'passthrough'
        : hasNativeTarget && this.activeStrategy === 'native-dual'
          ? 'native-dual'
          : 'ai';

      this.resetAsrState();
      this.scheduler.reset();
      this.builtKey = key;
      this.controller.setCues(cues, {
        strategy: effectiveStrategy,
        hasNativeTarget,
        sourceLang: sourceTrack.lang,
        targetLang,
      });
      logDiag('info', 'youtube', 'cues-ready', runVideoId, {
        strategy: effectiveStrategy,
        cues: cues.length,
        hasNativeTarget,
        sourceLang: sourceTrack.lang,
      });

      this.onAnchorChange?.();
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
