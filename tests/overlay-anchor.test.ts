import { describe, expect, it, vi } from 'vitest';
import {
  computeResponsiveFontSize,
  findNetflixControlSlot,
  findYouTubeShortsActionSlot,
  mountPlayerUi,
  resolveOverlayAnchor,
} from '@/ui/mount-player-ui';
import { SubtitleSessionController } from '@/core/engine/controller';
import { DEFAULT_SUBTITLE_PREFS } from '@/types/settings';

describe('resolveOverlayAnchor', () => {
  it('stays inside #movie_player when fullscreenElement is a scrollable ancestor like ytd-watch-flexy', () => {
    const flexy = document.createElement('ytd-watch-flexy');
    const player = document.createElement('div');
    player.id = 'movie_player';
    flexy.appendChild(player);

    const res = resolveOverlayAnchor(player, flexy, document.body);
    expect(res.anchor).toBe(player);
    expect(res.useFixed).toBe(false);
  });

  it('stays inside #movie_player when fullscreenElement is the player itself', () => {
    const player = document.createElement('div');
    player.id = 'movie_player';

    const res = resolveOverlayAnchor(player, player, document.body);
    expect(res.anchor).toBe(player);
    expect(res.useFixed).toBe(false);
  });

  it('uses fixed positioning when falling back to documentElement without a player container', () => {
    const res = resolveOverlayAnchor(null, document.documentElement, document.body);
    expect(res.anchor).toBe(document.documentElement);
    expect(res.useFixed).toBe(true);
  });

  it('uses player element in normal non-fullscreen mode', () => {
    const player = document.createElement('div');
    const res = resolveOverlayAnchor(player, null, document.body);
    expect(res.anchor).toBe(player);
    expect(res.useFixed).toBe(false);
  });
});

describe('computeResponsiveFontSize', () => {
  it('scales font size smoothly across inline, desktop, and fullscreen widths', () => {
    expect(computeResponsiveFontSize(22, 0)).toEqual({
      origPx: 22,
      transPx: 20,
      isNarrow: false,
    });

    const narrow = computeResponsiveFontSize(22, 340);
    const midSmall = computeResponsiveFontSize(22, 550);
    const mid = computeResponsiveFontSize(22, 850);
    const ref = computeResponsiveFontSize(22, 1000);
    const desktop = computeResponsiveFontSize(22, 1440);
    const ultrawide = computeResponsiveFontSize(22, 2560);

    expect(narrow.isNarrow).toBe(true);
    expect(midSmall.isNarrow).toBe(true);
    expect(mid.isNarrow).toBe(false);
    expect(ref.origPx).toBe(22);
    expect(narrow.origPx).toBeLessThan(midSmall.origPx);
    expect(midSmall.origPx).toBeLessThan(mid.origPx);
    expect(mid.origPx).toBeLessThan(ref.origPx);
    expect(ref.origPx).toBeLessThan(desktop.origPx);
    expect(desktop.origPx).toBeLessThanOrEqual(ultrawide.origPx);
    expect(ultrawide.origPx).toBe(Math.round(22 * 1.38));
    expect(narrow.origPx).toBeGreaterThanOrEqual(12);
    expect(narrow.transPx).toBeGreaterThanOrEqual(11);
  });
});

describe('SubtitleSessionController UX controls', () => {
  it('toggles symmetric mask states and menu visibility while persisting prefs', () => {
    const onPrefsPatch = vi.fn();
    const ctl = new SubtitleSessionController('youtube', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
      onPrefsPatch,
    });

    expect(ctl.getSnapshot().blurTranslation).toBe(false);
    ctl.toggleBlurTranslation();
    expect(ctl.getSnapshot().blurTranslation).toBe(true);
    expect(onPrefsPatch).toHaveBeenCalledWith({ blurTranslation: true });

    ctl.toggleBlurOriginal();
    expect(ctl.getSnapshot().blurOriginal).toBe(true);
    expect(onPrefsPatch).toHaveBeenCalledWith({ blurOriginal: true });

    expect(ctl.getSnapshot().menuOpen).toBe(false);
    ctl.toggleMenu();
    expect(ctl.getSnapshot().menuOpen).toBe(true);
    ctl.resetSession('vid-2', 'Next');
    expect(ctl.getSnapshot().menuOpen).toBe(false);
  });

  it('accumulates model stats silently without showing HUD messages', () => {
    const ctl = new SubtitleSessionController('netflix', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
    });

    ctl.recordBatchStats({
      translated: 4,
      cached: 2,
      cost: 0.0012,
      modelLabel: 'Hy-MT3',
      used: 'primary',
    });

    const snap = ctl.getSnapshot();
    expect(snap.translatedCount).toBe(4);
    expect(snap.cachedCount).toBe(2);
    expect(snap.costCny).toBeCloseTo(0.0012, 6);
    expect(snap.modelLabel).toBe('Hy-MT3');
    expect(snap.hudMessage).toBe('');
  });

  it('remembers last active display mode and closes sidebar when master switch turns OFF', () => {
    const onPrefsPatch = vi.fn();
    const ctl = new SubtitleSessionController('netflix', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
      onPrefsPatch,
    });

    ctl.setDisplayMode('original');
    ctl.setSidebarOpen(true);
    expect(ctl.getSnapshot().displayMode).toBe('original');
    expect(ctl.getSnapshot().sidebarOpen).toBe(true);

    ctl.setEnabled(false);
    expect(ctl.getSnapshot().displayMode).toBe('off');
    expect(ctl.getSnapshot().sidebarOpen).toBe(false);
    expect(onPrefsPatch).toHaveBeenLastCalledWith({ displayMode: 'off' });

    ctl.setEnabled(true);
    expect(ctl.getSnapshot().displayMode).toBe('original');
    expect(onPrefsPatch).toHaveBeenLastCalledWith({ displayMode: 'original' });
  });
});

describe('findNetflixControlSlot', () => {
  it('walks past single-button wrapper into the horizontal flex control bar', () => {
    const mockRect = (el: Element, width: number, height: number) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: height,
        right: width,
        width,
        height,
        toJSON: () => ({}),
      });
    };

    const bar = document.createElement('div');
    bar.style.display = 'flex';
    bar.style.flexDirection = 'row';
    mockRect(bar, 1000, 48);

    const volWrap = document.createElement('div');
    const subWrap = document.createElement('div');
    subWrap.style.display = 'flex';
    subWrap.style.flexDirection = 'column';
    mockRect(subWrap, 48, 80);

    const subBtn = document.createElement('button');
    subBtn.setAttribute('data-uia', 'control-audio-subtitle');
    mockRect(subBtn, 36, 36);

    const speedWrap = document.createElement('div');
    subWrap.appendChild(subBtn);
    bar.appendChild(volWrap);
    bar.appendChild(subWrap);
    bar.appendChild(speedWrap);
    document.body.appendChild(bar);

    try {
      const slot = findNetflixControlSlot(document);
      expect(slot).not.toBeNull();
      expect(slot?.bar).toBe(bar);
      expect(slot?.beforeEl).toBe(subWrap);
      expect(slot?.refSize).toBe(36);
    } finally {
      bar.remove();
    }
  });
});

describe('mountPlayerUi sidebar host layout', () => {
  it('docks sidebar strictly on the right edge without shifting containers via right offset', () => {
    const hadRO = typeof globalThis.ResizeObserver !== 'undefined';
    if (!hadRO) {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    }

    const ctl = new SubtitleSessionController('netflix', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
    });
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    const ui = mountPlayerUi(ctl, () => anchor);

    try {
      const sidebarHost = document.getElementById('butea-sub-sidebar-host') as HTMLElement | null;
      expect(sidebarHost).not.toBeNull();
      expect(sidebarHost?.style.left).toBe('auto');
      expect(sidebarHost?.style.right).toBe('0px');
      expect(sidebarHost?.style.display).toBe('none');

      const layoutStyle = document.getElementById('butea-sub-layout-style');
      expect(layoutStyle?.textContent || '').not.toContain('right: var(--butea-sb-w)');
      expect(layoutStyle?.textContent || '').not.toContain('calc(100% - var(--butea-sb-w))');
      expect(layoutStyle?.textContent || '').toContain('calc(100vw - var(--butea-sb-w))');
      expect(layoutStyle?.textContent || '').toContain('left: 0 !important');

      ctl.setSidebarOpen(true);
      expect(document.documentElement.classList.contains('butea-sb-open')).toBe(true);
      expect(sidebarHost?.style.display).toBe('block');

      ctl.setSidebarOpen(false);
      expect(document.documentElement.classList.contains('butea-sb-open')).toBe(false);
      expect(sidebarHost?.style.display).toBe('none');
    } finally {
      ui.dispose();
      anchor.remove();
      if (!hadRO) vi.unstubAllGlobals();
    }
  });

  it('hides and detaches #butea-sub-host when getAnchor returns null, then reattaches when restored', () => {
    const hadRO = typeof globalThis.ResizeObserver !== 'undefined';
    if (!hadRO) {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    }

    const ctl = new SubtitleSessionController('x', {
      getCurrentTimeMs: () => 0,
      isPaused: () => true,
      seekToMs: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
    });
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    let currentAnchor: HTMLElement | null = anchor;
    const ui = mountPlayerUi(ctl, () => currentAnchor);

    try {
      const host = document.getElementById('butea-sub-host') as HTMLElement | null;
      expect(host).not.toBeNull();
      expect(host?.parentElement).toBe(anchor);
      expect(host?.style.display).toBe('');

      currentAnchor = null;
      ui.reanchor();
      expect(host?.parentElement).toBeNull();
      expect(host?.style.display).toBe('none');
      expect(document.getElementById('butea-sub-host')).toBeNull();

      currentAnchor = anchor;
      ui.reanchor();
      expect(host?.parentElement).toBe(anchor);
      expect(host?.style.display).toBe('');
    } finally {
      ui.dispose();
      anchor.remove();
      if (!hadRO) vi.unstubAllGlobals();
    }
  });
});

describe('findYouTubeShortsActionSlot', () => {
  const mockRect = (el: Element, width: number, height: number, top = 200) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: top,
      top,
      left: 0,
      bottom: top + height,
      right: width,
      width,
      height,
      toJSON: () => ({}),
    });
  };

  it('returns active Shorts vertical #actions column when visible', () => {
    const renderer = document.createElement('ytd-reel-video-renderer');
    renderer.setAttribute('is-active', '');
    const actions = document.createElement('div');
    actions.id = 'actions';
    mockRect(actions, 64, 420);
    renderer.appendChild(actions);
    document.body.appendChild(renderer);

    try {
      expect(findYouTubeShortsActionSlot(document)).toBe(actions);
    } finally {
      renderer.remove();
    }
  });

  it('prefers visible reel-action-bar-view-model over hidden 0-height legacy #actions', () => {
    const renderer = document.createElement('ytd-reel-video-renderer');
    renderer.setAttribute('is-active', '');
    const hiddenActions = document.createElement('div');
    hiddenActions.id = 'actions';
    mockRect(hiddenActions, 0, 0);
    const barVm = document.createElement('reel-action-bar-view-model');
    mockRect(barVm, 56, 380);
    renderer.appendChild(hiddenActions);
    renderer.appendChild(barVm);
    document.body.appendChild(renderer);

    try {
      expect(findYouTubeShortsActionSlot(document)).toBe(barVm);
    } finally {
      renderer.remove();
    }
  });

  it('matches #button-bar when reel-action-bar-view-model is absent', () => {
    const renderer = document.createElement('ytd-reel-video-renderer');
    renderer.setAttribute('is-active', '');
    const buttonBar = document.createElement('div');
    buttonBar.id = 'button-bar';
    mockRect(buttonBar, 60, 360);
    renderer.appendChild(buttonBar);
    document.body.appendChild(renderer);

    try {
      expect(findYouTubeShortsActionSlot(document)).toBe(buttonBar);
    } finally {
      renderer.remove();
    }
  });

  it('falls back structurally to the vertical column containing like-button-view-model', () => {
    const renderer = document.createElement('ytd-reel-video-renderer');
    renderer.setAttribute('is-active', '');
    const column = document.createElement('div');
    column.className = 'renamed-shorts-col';
    mockRect(column, 64, 340);
    const likeVm = document.createElement('like-button-view-model');
    mockRect(likeVm, 48, 48);
    const commentVm = document.createElement('div');
    mockRect(commentVm, 48, 48);
    column.appendChild(likeVm);
    column.appendChild(commentVm);
    renderer.appendChild(column);
    document.body.appendChild(renderer);

    try {
      expect(findYouTubeShortsActionSlot(document)).toBe(column);
    } finally {
      renderer.remove();
    }
  });
});

describe('SubtitleSessionController autoPause disabled', () => {
  it('forces autoPause off and never pauses at cue end while keeping hoverPause intact', () => {
    let paused = false;
    const pause = vi.fn(() => {
      paused = true;
    });
    const play = vi.fn(() => {
      paused = false;
    });
    const controller = new SubtitleSessionController(
      'youtube',
      {
        getCurrentTimeMs: () => 980,
        isPaused: () => paused,
        seekToMs: () => {},
        pause,
        play,
      },
      { ...DEFAULT_SUBTITLE_PREFS, autoPause: true, hoverPause: true },
    );

    expect(controller.getSnapshot().autoPause).toBe(false);

    controller.applyPrefs({ ...DEFAULT_SUBTITLE_PREFS, autoPause: true, hoverPause: true });
    expect(controller.getSnapshot().autoPause).toBe(false);

    controller.toggleAutoPause();
    expect(controller.getSnapshot().autoPause).toBe(false);

    controller.setCues(
      [{ id: 1, startMs: 0, endMs: 1000, original: 'Hello world' }],
      { strategy: 'native-dual', hasNativeTarget: false, sourceLang: 'en', targetLang: '简体中文' },
    );
    controller.onTimeUpdate(980);
    expect(pause).not.toHaveBeenCalled();

    controller.onSubtitleMouseEnter();
    expect(pause).toHaveBeenCalledTimes(1);
    controller.onSubtitleMouseLeave();
    expect(play).toHaveBeenCalledTimes(1);
  });
});
