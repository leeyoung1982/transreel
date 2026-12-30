import type {
  Cue,
  DisplayMode,
  Platform,
  RawCue,
  SessionStats,
  TrackStrategy,
  WordLookupState,
} from '@/types/subtitle';
import type { SubtitlePrefs } from '@/types/settings';
import type { LiveOverlayPayload } from '@/types/messages';
import { DEFAULT_SUBTITLE_PREFS } from '@/types/settings';
import { findActiveCueIndex, mergeIncrementalCues } from '@/core/parsers/cue-merger';
import { defaultTargetLang, t } from '@/core/i18n';

export interface SessionSnapshot {
  platform: Platform;
  mediaId: string;
  title: string;
  cues: Cue[];
  activeCueIndex: number;
  displayMode: DisplayMode;
  strategy: TrackStrategy;
  hasNativeTarget: boolean;
  sourceLang: string;
  targetLang: string;
  sidebarOpen: boolean;
  autoPause: boolean;
  hoverPause: boolean;
  blurOriginal: boolean;
  blurTranslation: boolean;
  fontSize: number;
  bgOpacity: number;
  bottomOffsetPct: number;
  showTimeline: boolean;
  shortcutsEnabled: boolean;
  wordLookup: WordLookupState | null;
  hudMessage: string;
  hudIsError: boolean;
  hudUpdatedAt: number;
  translatedCount: number;
  cachedCount: number;
  costCny: number;
  modelLabel: string;
  used: 'primary' | 'fallback' | 'native';
  domFallbackMode: boolean;
  domFallbackText: string;
  liveAsr: LiveOverlayPayload | null;
  compactLayout: boolean;
  canTranscribeMedia: boolean;
  transcribingMedia: boolean;
  menuOpen: boolean;
  nativeControlMounted: boolean;
}

export interface PlaybackActions {
  getCurrentTimeMs: () => number;
  isPaused: () => boolean;
  seekToMs: (ms: number) => void;
  pause: () => void;
  play: () => void;
  onStrategyChange?: (strategy: 'native-dual' | 'ai') => void;
  onPrefsPatch?: (patch: Partial<SubtitlePrefs>) => void;
  onTranscribeMedia?: () => void;
}

export class SubtitleSessionController {
  private state: SessionSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly playback: PlaybackActions;
  private pausedByHover = false;
  private lastActiveDisplayMode: Exclude<DisplayMode, 'off'>;

  constructor(platform: Platform, playback: PlaybackActions, prefs?: Partial<SubtitlePrefs>) {
    const p = { ...DEFAULT_SUBTITLE_PREFS, ...(prefs || {}) };
    this.playback = playback;
    this.lastActiveDisplayMode = p.displayMode === 'off' ? 'bilingual' : p.displayMode;
    this.state = {
      platform,
      mediaId: '',
      title: '',
      cues: [],
      activeCueIndex: -1,
      displayMode: p.displayMode,
      strategy: p.preferNativeDual ? 'native-dual' : 'ai',
      hasNativeTarget: false,
      sourceLang: '',
      targetLang: defaultTargetLang(),
      sidebarOpen: p.sidebarOpenByDefault,
      autoPause: false,
      hoverPause: p.hoverPause,
      blurOriginal: p.blurOriginal,
      blurTranslation: p.blurTranslation,
      fontSize: p.fontSize,
      bgOpacity: p.bgOpacity,
      bottomOffsetPct: p.bottomOffsetPct,
      showTimeline: p.showTimeline,
      shortcutsEnabled: p.shortcutsEnabled,
      wordLookup: null,
      hudMessage: '',
      hudIsError: false,
      hudUpdatedAt: 0,
      translatedCount: 0,
      cachedCount: 0,
      costCny: 0,
      modelLabel: '',
      used: 'native',
      domFallbackMode: false,
      domFallbackText: '',
      liveAsr: null,
      compactLayout: false,
      canTranscribeMedia: false,
      transcribingMedia: false,
      menuOpen: false,
      nativeControlMounted: false,
    };
  }

  getSnapshot = (): SessionSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<SessionSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  applyPrefs(prefs: SubtitlePrefs): void {
    if (prefs.displayMode !== 'off') {
      this.lastActiveDisplayMode = prefs.displayMode;
    }
    this.update({
      displayMode: prefs.displayMode,
      sidebarOpen: prefs.displayMode === 'off' ? false : this.state.sidebarOpen,
      hoverPause: prefs.hoverPause,
      autoPause: false,
      blurOriginal: prefs.blurOriginal,
      blurTranslation: prefs.blurTranslation,
      fontSize: prefs.fontSize,
      bgOpacity: prefs.bgOpacity,
      bottomOffsetPct: prefs.bottomOffsetPct,
      showTimeline: prefs.showTimeline,
      shortcutsEnabled: prefs.shortcutsEnabled,
      ...(this.state.hudMessage && !this.state.hudIsError
        ? { hudMessage: '', hudUpdatedAt: Date.now() }
        : {}),
    });
  }

  resetSession(mediaId: string, title: string): void {
    this.pausedByHover = false;
    this.update({
      mediaId,
      title,
      cues: [],
      activeCueIndex: -1,
      hasNativeTarget: false,
      translatedCount: 0,
      cachedCount: 0,
      costCny: 0,
      wordLookup: null,
      hudMessage: '',
      hudIsError: false,
      domFallbackMode: false,
      domFallbackText: '',
      liveAsr: null,
      canTranscribeMedia: false,
      transcribingMedia: false,
      menuOpen: false,
    });
  }

  setCues(
    cues: Cue[],
    meta: {
      strategy: TrackStrategy;
      hasNativeTarget: boolean;
      sourceLang: string;
      targetLang: string;
      modelLabel?: string;
    },
  ): void {
    const activeCueIndex = findActiveCueIndex(cues, this.playback.getCurrentTimeMs());
    this.update({
      cues,
      activeCueIndex,
      strategy: meta.strategy,
      hasNativeTarget: meta.hasNativeTarget,
      sourceLang: meta.sourceLang,
      targetLang: meta.targetLang,
      used: meta.strategy === 'native-dual' ? 'native' : this.state.used,
      modelLabel: meta.strategy === 'native-dual' ? '' : meta.modelLabel || this.state.modelLabel,
      domFallbackMode: false,
      domFallbackText: '',
    });
  }

  appendCues(
    incomingRaw: RawCue[],
    meta: { sourceLang?: string; targetLang?: string; isAsr?: boolean },
  ): number {
    const { cues, addedCount } = mergeIncrementalCues(this.state.cues, incomingRaw, {
      isAsr: meta.isAsr ?? true,
    });
    const activeCueIndex = findActiveCueIndex(cues, this.playback.getCurrentTimeMs());
    this.update({
      cues,
      activeCueIndex,
      strategy: 'ai',
      hasNativeTarget: false,
      sourceLang: meta.sourceLang || this.state.sourceLang || 'auto',
      targetLang: meta.targetLang || this.state.targetLang,
      domFallbackMode: false,
      domFallbackText: '',
    });
    return addedCount;
  }

  setDomFallback(text: string): void {
    this.update({ domFallbackMode: true, domFallbackText: text });
  }

  setLiveAsr(payload: LiveOverlayPayload | null): void {
    this.update({ liveAsr: payload && payload.active ? payload : null });
  }

  setCompactLayout(compact: boolean): void {
    if (this.state.compactLayout !== compact) {
      this.update({ compactLayout: compact });
    }
  }

  setTranscribeMediaState(can: boolean, busy = false): void {
    if (this.state.canTranscribeMedia !== can || this.state.transcribingMedia !== busy) {
      this.update({ canTranscribeMedia: can, transcribingMedia: busy });
    }
  }

  toggleMenu(): void {
    this.update({ menuOpen: !this.state.menuOpen });
  }

  setMenuOpen(open: boolean): void {
    if (this.state.menuOpen !== open) {
      this.update({ menuOpen: open });
    }
  }

  setNativeControlMounted(mounted: boolean): void {
    if (this.state.nativeControlMounted !== mounted) {
      this.update({ nativeControlMounted: mounted });
    }
  }

  triggerTranscribeMedia(): void {
    this.playback.onTranscribeMedia?.();
  }

  patchCueTranslation(id: number, text: string, final?: boolean): void {
    const cues = this.state.cues;
    const idx = cues.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const next = cues.slice();
    next[idx] = { ...next[idx], translation: text, pending: !final };
    this.update({ cues: next });
  }

  recordBatchStats(stats: {
    translated: number;
    cached: number;
    cost: number;
    modelLabel: string;
    used: 'primary' | 'fallback';
  }): void {
    const translatedCount = this.state.translatedCount + stats.translated;
    const cachedCount = this.state.cachedCount + stats.cached;
    const costCny = this.state.costCny + stats.cost;
    this.update({
      translatedCount,
      cachedCount,
      costCny,
      modelLabel: stats.modelLabel,
      used: stats.used,
    });
  }

  setHudNotice(text: string, isError = false): void {
    this.update({ hudMessage: text, hudIsError: isError, hudUpdatedAt: Date.now() });
  }

  onTimeUpdate(timeMs: number): void {
    const { cues, activeCueIndex } = this.state;
    if (!cues.length) return;

    const nextIdx = findActiveCueIndex(cues, timeMs);
    if (nextIdx !== activeCueIndex) {
      this.update({ activeCueIndex: nextIdx });
    }
  }

  onSeek(): void {
    const nextIdx = findActiveCueIndex(this.state.cues, this.playback.getCurrentTimeMs());
    if (nextIdx !== this.state.activeCueIndex) {
      this.update({ activeCueIndex: nextIdx });
    }
  }

  setDisplayMode(mode: DisplayMode): void {
    if (mode !== 'off') {
      this.lastActiveDisplayMode = mode;
      this.update({ displayMode: mode });
    } else {
      this.update({ displayMode: 'off', sidebarOpen: false });
    }
    this.playback.onPrefsPatch?.({ displayMode: mode });
  }

  setEnabled(enabled: boolean): void {
    if (enabled) {
      this.setDisplayMode(this.lastActiveDisplayMode);
    } else {
      this.setDisplayMode('off');
    }
  }

  cycleDisplayMode(): void {
    const order: DisplayMode[] = ['bilingual', 'translation', 'original', 'off'];
    const idx = order.indexOf(this.state.displayMode);
    this.setDisplayMode(order[(idx + 1) % order.length]);
  }

  toggleEnabled(): void {
    this.setEnabled(this.state.displayMode === 'off');
  }

  toggleSidebar(): void {
    this.update({ sidebarOpen: !this.state.sidebarOpen });
  }

  setSidebarOpen(open: boolean): void {
    this.update({ sidebarOpen: open });
  }

  toggleAutoPause(): void {
    if (this.state.autoPause) {
      this.update({ autoPause: false });
      this.playback.onPrefsPatch?.({ autoPause: false });
    }
  }

  toggleBlurOriginal(): void {
    const next = !this.state.blurOriginal;
    this.update({ blurOriginal: next });
    this.playback.onPrefsPatch?.({ blurOriginal: next });
  }

  toggleBlurTranslation(): void {
    const next = !this.state.blurTranslation;
    this.update({ blurTranslation: next });
    this.playback.onPrefsPatch?.({ blurTranslation: next });
  }

  setBottomOffsetPct(pct: number): void {
    const clamped = Math.max(2, Math.min(45, pct));
    this.update({ bottomOffsetPct: clamped });
    this.playback.onPrefsPatch?.({ bottomOffsetPct: clamped });
  }

  toggleShowTimeline(): void {
    const next = !this.state.showTimeline;
    this.update({ showTimeline: next });
    this.playback.onPrefsPatch?.({ showTimeline: next });
  }

  getCurrentTimeMs(): number {
    return this.playback.getCurrentTimeMs();
  }

  isPaused(): boolean {
    return this.playback.isPaused();
  }

  applyStrategy(strategy: 'native-dual' | 'ai'): void {
    this.update({
      strategy,
      used: strategy === 'native-dual' ? 'native' : 'primary',
      modelLabel: strategy === 'native-dual' ? '' : this.state.modelLabel,
    });
  }

  clearAiTranslations(targetLang?: string): void {
    const cues = this.state.cues.map((c) => ({
      ...c,
      translation: undefined,
      pending: undefined,
    }));
    this.update({
      cues,
      targetLang: targetLang || this.state.targetLang,
      translatedCount: 0,
      cachedCount: 0,
      costCny: 0,
      hudMessage: '',
      hudIsError: false,
    });
  }

  setStrategy(strategy: 'native-dual' | 'ai'): void {
    if (strategy === 'native-dual' && !this.state.hasNativeTarget) {
      this.setHudNotice(t('hudNoNativeTarget'));
      return;
    }
    this.applyStrategy(strategy);
    this.playback.onStrategyChange?.(strategy);
  }

  prevCue(): void {
    const { cues, activeCueIndex } = this.state;
    if (!cues.length) return;
    let target = activeCueIndex - 1;
    if (activeCueIndex < 0) {
      const now = this.playback.getCurrentTimeMs();
      target = cues.findLastIndex((c) => c.startMs < now - 200);
    }
    if (target >= 0) this.seekToCue(target);
    else this.seekToCue(0);
  }

  replayCue(): void {
    const { cues, activeCueIndex } = this.state;
    if (!cues.length) return;
    if (activeCueIndex >= 0) {
      this.seekToCue(activeCueIndex);
      return;
    }
    const now = this.playback.getCurrentTimeMs();
    const prev = cues.findLastIndex((c) => c.startMs <= now);
    if (prev >= 0) this.seekToCue(prev);
  }

  nextCue(): void {
    const { cues, activeCueIndex } = this.state;
    if (!cues.length) return;
    let target = activeCueIndex + 1;
    if (activeCueIndex < 0) {
      const now = this.playback.getCurrentTimeMs();
      target = cues.findIndex((c) => c.startMs > now);
    }
    if (target >= 0 && target < cues.length) {
      this.seekToCue(target);
    }
  }

  seekToCue(index: number): void {
    const cue = this.state.cues[index];
    if (!cue) return;
    this.pausedByHover = false;
    this.update({ activeCueIndex: index });
    this.playback.seekToMs(cue.startMs + 20);
    if (this.playback.isPaused() && !this.state.wordLookup) {
      this.playback.play();
    }
  }

  onSubtitleMouseEnter(): void {
    if (!this.state.hoverPause) return;
    if (!this.playback.isPaused()) {
      this.pausedByHover = true;
      this.playback.pause();
    }
  }

  onSubtitleMouseLeave(): void {
    if (!this.pausedByHover) return;
    if (this.state.wordLookup) return;
    this.pausedByHover = false;
    this.playback.play();
  }

  setWordLookup(lookup: WordLookupState | null): void {
    this.update({ wordLookup: lookup });
    if (lookup && !this.playback.isPaused()) {
      this.pausedByHover = true;
      this.playback.pause();
    }
  }

  patchWordLookup(patch: Partial<WordLookupState>): void {
    if (!this.state.wordLookup) return;
    this.update({ wordLookup: { ...this.state.wordLookup, ...patch } });
  }

  closeWordLookup(): void {
    if (!this.state.wordLookup) return;
    const resume = this.pausedByHover;
    this.pausedByHover = false;
    this.update({ wordLookup: null });
    if (resume) this.playback.play();
  }

  getStatus(): SessionStats {
    const s = this.state;
    return {
      platform: s.platform,
      mediaId: s.mediaId,
      title: s.title,
      strategy: s.strategy,
      hasNativeTarget: s.hasNativeTarget,
      active: s.displayMode !== 'off' && (s.cues.length > 0 || s.domFallbackMode),
      sourceLang: s.sourceLang,
      targetLang: s.targetLang,
      totalCues: s.cues.length,
      translatedCount: s.translatedCount,
      cachedCount: s.cachedCount,
      costCny: s.costCny,
      modelLabel: s.strategy === 'native-dual' ? t('officialDualLabel') : s.modelLabel,
      used: s.used,
      statusText: s.hudMessage,
      error: s.hudIsError ? s.hudMessage : undefined,
      canTranscribeMedia: s.canTranscribeMedia,
      transcribingMedia: s.transcribingMedia,
    };
  }
}
