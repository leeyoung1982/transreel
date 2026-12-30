import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  clampTooltipLeftPx,
  computeVisibleTimelineSegments,
  formatTimelineTime,
  TIMELINE_BUFFER_MS,
  TIMELINE_WINDOW_HALF_MS,
} from '@/core/engine/timeline';
import { SubtitleSessionController } from '@/core/engine/controller';
import { measureNativeBottomBarOffset, mountPlayerUi } from '@/ui/mount-player-ui';
import type { Cue } from '@/types/subtitle';

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  const domRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  };
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(domRect as DOMRect);
}

describe('timeline engine helpers', () => {
  it('returns empty list for empty cues', () => {
    expect(computeVisibleTimelineSegments([], 10_000)).toEqual([]);
  });

  it('windows cues via binary search, centers anchor at 50%, and enforces min width', () => {
    const cues: Cue[] = [
      { id: 0, startMs: 0, endMs: 2_000, original: 'Far early' },
      { id: 1, startMs: 30_000, endMs: 35_000, original: 'Edge past' },
      { id: 2, startMs: 60_000, endMs: 62_500, original: 'At anchor' },
      { id: 3, startMs: 65_000, endMs: 65_050, original: 'Very short' },
      { id: 4, startMs: 95_000, endMs: 98_000, original: 'Far late' },
    ];

    const segs = computeVisibleTimelineSegments(
      cues,
      60_000,
      TIMELINE_WINDOW_HALF_MS,
      TIMELINE_BUFFER_MS,
    );
    expect(segs.map((s) => s.cueIndex)).toEqual([1, 2, 3]);
    expect(segs[1].leftPct).toBeCloseTo(50, 5);
    expect(segs[1].widthPct).toBeCloseTo((2_500 / 50_000) * 100, 5);
    expect(segs[2].widthPct).toBe(0.25);
  });

  it('formats timeline timestamps cleanly', () => {
    expect(formatTimelineTime(-500)).toBe('0:00');
    expect(formatTimelineTime(9_400)).toBe('0:09');
    expect(formatTimelineTime(125_000)).toBe('2:05');
    expect(formatTimelineTime(3_723_000)).toBe('1:02:03');
  });

  it('clamps tooltip X inside container bounds and centers when narrow', () => {
    expect(clampTooltipLeftPx(40, 800, 300, 12)).toBe(162);
    expect(clampTooltipLeftPx(790, 800, 300, 12)).toBe(638);
    expect(clampTooltipLeftPx(400, 800, 300, 12)).toBe(400);
    expect(clampTooltipLeftPx(20, 260, 300, 12)).toBe(130);
  });
});

describe('controller timeline helpers', () => {
  it('toggles showTimeline, persists patch, and exposes playback getters', () => {
    const onPrefsPatch = vi.fn();
    let nowMs = 12_345;
    let paused = false;

    const ctl = new SubtitleSessionController('netflix', {
      getCurrentTimeMs: () => nowMs,
      isPaused: () => paused,
      seekToMs: () => {},
      pause: () => {},
      play: () => {},
      onPrefsPatch,
    });

    expect(ctl.getSnapshot().showTimeline).toBe(true);
    expect(ctl.getCurrentTimeMs()).toBe(12_345);
    expect(ctl.isPaused()).toBe(false);

    nowMs = 20_000;
    paused = true;
    expect(ctl.getCurrentTimeMs()).toBe(20_000);
    expect(ctl.isPaused()).toBe(true);

    ctl.toggleShowTimeline();
    expect(ctl.getSnapshot().showTimeline).toBe(false);
    expect(onPrefsPatch).toHaveBeenCalledWith({ showTimeline: false });
  });
});

describe('measureNativeBottomBarOffset', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('returns 0 when YouTube has ytp-autohide and lifts when chrome is visible', () => {
    const player = document.createElement('div');
    player.id = 'movie_player';
    player.className = 'ytp-autohide';
    const chrome = document.createElement('div');
    chrome.className = 'ytp-chrome-bottom';
    chrome.style.opacity = '1';
    player.appendChild(chrome);
    document.body.appendChild(player);

    mockRect(player, { left: 0, top: 0, width: 1280, height: 720 });
    mockRect(chrome, { left: 12, top: 660, width: 1256, height: 52 });

    expect(measureNativeBottomBarOffset('youtube', player, document)).toBe(0);

    player.classList.remove('ytp-autohide');
    expect(measureNativeBottomBarOffset('youtube', player, document)).toBe(64);
  });

  it('measures Netflix bottom controls while ignoring full-screen wrappers', () => {
    const player = document.createElement('div');
    player.className = 'watch-video';
    const fullWrapper = document.createElement('div');
    const row = document.createElement('div');
    const timelineBar = document.createElement('div');
    timelineBar.setAttribute('data-uia', 'timeline-bar');
    const audioSub = document.createElement('button');
    audioSub.setAttribute('data-uia', 'control-audio-subtitle');
    row.appendChild(audioSub);
    fullWrapper.appendChild(timelineBar);
    fullWrapper.appendChild(row);
    player.appendChild(fullWrapper);
    document.body.appendChild(player);

    mockRect(player, { left: 0, top: 0, width: 1280, height: 720 });
    mockRect(fullWrapper, { left: 0, top: 0, width: 1280, height: 720 });
    mockRect(timelineBar, { left: 20, top: 620, width: 1240, height: 18 });
    mockRect(row, { left: 20, top: 650, width: 1240, height: 52 });
    mockRect(audioSub, { left: 1000, top: 656, width: 40, height: 40 });

    expect(measureNativeBottomBarOffset('netflix', player, document)).toBe(108);

    timelineBar.style.display = 'none';
    row.style.opacity = '0';
    audioSub.style.opacity = '0';
    expect(measureNativeBottomBarOffset('netflix', player, document)).toBe(0);
  });

  it('returns 0 while butea-quiet-seek is active even when native controls are visible', () => {
    const player = document.createElement('div');
    player.id = 'movie_player';
    const chrome = document.createElement('div');
    chrome.className = 'ytp-chrome-bottom';
    chrome.style.opacity = '1';
    player.appendChild(chrome);
    document.body.appendChild(player);

    mockRect(player, { left: 0, top: 0, width: 1280, height: 720 });
    mockRect(chrome, { left: 12, top: 660, width: 1256, height: 52 });

    expect(measureNativeBottomBarOffset('youtube', player, document)).toBe(64);
    document.documentElement.classList.add('butea-quiet-seek');
    expect(measureNativeBottomBarOffset('youtube', player, document)).toBe(0);
    document.documentElement.classList.remove('butea-quiet-seek');
  });
});

describe('quiet-seek hotkey handling', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    document.documentElement.className = '';
    document.documentElement.removeAttribute('data-butea-platform');
    vi.restoreAllMocks();
  });

  it('swallows A/S/D key sequences, suppresses native controls briefly, and wakes on pointer/keys/timer', () => {
    vi.useFakeTimers();
    const anchor = document.createElement('div');
    anchor.className = 'watch-video';
    document.body.appendChild(anchor);

    const seekToMs = vi.fn();
    let nowMs = 3_000;
    const ctl = new SubtitleSessionController('netflix', {
      getCurrentTimeMs: () => nowMs,
      isPaused: () => false,
      seekToMs: (ms) => {
        nowMs = ms;
        seekToMs(ms);
      },
      pause: () => {},
      play: () => {},
    });
    ctl.resetSession('80000001', 'Test Movie');
    ctl.setCues(
      [
        { id: 0, startMs: 1_000, endMs: 2_500, original: 'One' },
        { id: 1, startMs: 2_800, endMs: 4_500, original: 'Two' },
        { id: 2, startMs: 5_000, endMs: 6_500, original: 'Three' },
      ],
      { strategy: 'native-dual', hasNativeTarget: true, sourceLang: 'en', targetLang: '简体中文' },
    );

    const mounted = mountPlayerUi(ctl, () => anchor);
    const root = document.documentElement;

    // Seed resting pointer coordinates
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 100 }));

    // A seeks back, enables quiet-seek, and swallows keypress + keyup
    const downA = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    window.dispatchEvent(downA);
    expect(downA.defaultPrevented).toBe(true);
    expect(seekToMs).toHaveBeenCalledWith(1_020);
    expect(root.classList.contains('butea-quiet-seek')).toBe(true);

    const pressA = new KeyboardEvent('keypress', { key: 'a', bubbles: true, cancelable: true });
    const upA = new KeyboardEvent('keyup', { key: 'a', bubbles: true, cancelable: true });
    window.dispatchEvent(pressA);
    window.dispatchEvent(upA);
    expect(pressA.defaultPrevented).toBe(true);
    expect(upA.defaultPrevented).toBe(true);

    // Tiny 2px jitter keeps quiet-seek active
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 102, clientY: 100 }));
    expect(root.classList.contains('butea-quiet-seek')).toBe(true);

    // Real >= 10px mouse move immediately restores native controls
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 112, clientY: 100 }));
    expect(root.classList.contains('butea-quiet-seek')).toBe(false);

    // D activates quiet-seek again; Space immediately wakes native controls
    const downD = new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true });
    window.dispatchEvent(downD);
    expect(downD.defaultPrevented).toBe(true);
    expect(root.classList.contains('butea-quiet-seek')).toBe(true);

    const downSpace = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    window.dispatchEvent(downSpace);
    expect(downSpace.defaultPrevented).toBe(false);
    expect(root.classList.contains('butea-quiet-seek')).toBe(false);

    // S activates quiet-seek and auto-clears after 4300ms
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
    expect(root.classList.contains('butea-quiet-seek')).toBe(true);
    vi.advanceTimersByTime(4_300);
    expect(root.classList.contains('butea-quiet-seek')).toBe(false);

    // dispose() cleans up quiet-seek class
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
    expect(root.classList.contains('butea-quiet-seek')).toBe(true);
    mounted.dispose();
    expect(root.classList.contains('butea-quiet-seek')).toBe(false);
  });
});
