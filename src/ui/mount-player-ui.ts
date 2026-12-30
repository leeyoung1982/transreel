import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import overlayCss from './overlay.css?inline';
import { PlayerApp } from './PlayerApp';
import type { SubtitleSessionController } from '@/core/engine/controller';
import { cancelWordLookupPort, getBrandIconUrl, logDiag } from '@/adapters/transport';
import type { DiagValue } from '@/core/debug/logger';
import type { Platform } from '@/types/subtitle';
import { subscribeLocale, t } from '@/core/i18n';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], .ytd-commentbox'));
}

export interface MountedPlayerUi {
  reanchor: () => void;
  dispose: () => void;
}

export interface OverlayAnchorResult {
  anchor: HTMLElement;
  useFixed: boolean;
}

/**
 * Pick the right container for the Shadow DOM subtitle overlay.
 * On YouTube fullscreen, `document.fullscreenElement` is `<ytd-watch-flexy>` (which wraps
 * the entire scrollable page including comments). Anchoring directly to it pushes `bottom: 8%`
 * below the fullscreen viewport, so we stay inside `#movie_player` whenever the fullscreen
 * element contains or equals it.
 */
export function resolveOverlayAnchor(
  playerEl: HTMLElement | null,
  fullscreenEl: Element | null,
  fallbackEl: HTMLElement,
): OverlayAnchorResult {
  if (playerEl && (!fullscreenEl || fullscreenEl === playerEl || fullscreenEl.contains(playerEl))) {
    return { anchor: playerEl, useFixed: false };
  }
  if (fullscreenEl instanceof HTMLElement) {
    const isDocRoot =
      fullscreenEl === document.documentElement || fullscreenEl === document.body;
    return { anchor: fullscreenEl, useFixed: isDocRoot };
  }
  const isDocFallback = fallbackEl === document.documentElement || fallbackEl === document.body;
  return { anchor: fallbackEl, useFixed: isDocFallback };
}

export interface ResponsiveFontResult {
  origPx: number;
  transPx: number;
  isNarrow: boolean;
}

/**
 * Scale subtitle font sizes smoothly with the video container width so small inline
 * players (X feed, compact YouTube) stay crisp and fullscreen players remain legible.
 */
export function computeResponsiveFontSize(
  baseFontSize: number,
  containerWidth: number,
): ResponsiveFontResult {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    const origPx = Math.max(14, Math.round(baseFontSize));
    return {
      origPx,
      transPx: Math.max(13, Math.round(origPx * 0.92)),
      isNarrow: false,
    };
  }
  const scale = Math.max(0.58, Math.min(1.38, 0.42 + (containerWidth / 1000) * 0.58));
  const origPx = Math.max(12, Math.round(baseFontSize * scale));
  const transPx = Math.max(11, Math.round(origPx * 0.92));
  return {
    origPx,
    transPx,
    isNarrow: containerWidth < 600,
  };
}

function isVisibleControlEl(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  const opacity = parseFloat(cs.opacity);
  if (Number.isFinite(opacity) && opacity <= 0.05) return false;
  const r = el.getBoundingClientRect();
  return r.width > 12 && r.height > 8;
}

const QUIET_SEEK_CLASS = 'butea-quiet-seek';
const QUIET_SEEK_MS = 4200;
const POINTER_WAKE_PX = 6;

/**
 * Measure how many pixels above the player bottom edge the subtitle timeline should lift
 * so it sits cleanly above visible YouTube / Netflix native bottom controls.
 */
export function measureNativeBottomBarOffset(
  platform: Platform,
  playerEl: HTMLElement | null,
  root: ParentNode = document,
): number {
  const docEl = root instanceof Document ? root.documentElement : document.documentElement;
  if (docEl?.classList.contains(QUIET_SEEK_CLASS)) return 0;
  if (!playerEl || (platform !== 'netflix' && platform !== 'youtube')) return 0;
  const playerRect = playerEl.getBoundingClientRect();
  if (playerRect.height < 120) return 0;

  const maxOffset = Math.round(playerRect.height * 0.35);
  const bottomHalfY = playerRect.top + playerRect.height * 0.5;

  if (platform === 'youtube') {
    if (playerEl.classList.contains('ytp-autohide')) return 0;
    const chrome =
      playerEl.querySelector<HTMLElement>('.ytp-chrome-bottom') ||
      root.querySelector<HTMLElement>('#movie_player .ytp-chrome-bottom');
    if (!chrome || !isVisibleControlEl(chrome)) return 0;
    const r = chrome.getBoundingClientRect();
    if (r.top <= bottomHalfY) return 0;
    return Math.max(0, Math.min(maxOffset, Math.round(playerRect.bottom - r.top) + 4));
  }

  const selector = [
    '[data-uia="timeline"]',
    '[data-uia="timeline-bar"]',
    '[data-uia="scrubber-bar"]',
    '[data-uia="scrubber-component"]',
    '.watch-video--bottom-controls-container',
    '[data-uia="control-audio-subtitle"]',
  ].join(', ');

  const candidates = new Set<HTMLElement>();
  for (const el of Array.from(playerEl.querySelectorAll<HTMLElement>(selector))) {
    candidates.add(el);
  }
  if (candidates.size === 0) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      candidates.add(el);
    }
  }

  const audioSubBtn =
    playerEl.querySelector<HTMLElement>('[data-uia="control-audio-subtitle"]') ||
    root.querySelector<HTMLElement>('[data-uia="control-audio-subtitle"]');
  if (audioSubBtn) {
    let cur: HTMLElement | null = audioSubBtn.parentElement;
    for (let depth = 0; depth < 4 && cur; depth++) {
      const r = cur.getBoundingClientRect();
      if (r.top >= playerRect.top + playerRect.height * 0.55 && r.height <= maxOffset) {
        candidates.add(cur);
      }
      cur = cur.parentElement;
    }
  }

  let minTop = Infinity;
  for (const el of candidates) {
    if (!isVisibleControlEl(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.top > bottomHalfY && r.bottom <= playerRect.bottom + 8) {
      if (r.top < minTop) minTop = r.top;
    }
  }

  if (!Number.isFinite(minTop)) return 0;
  return Math.max(0, Math.min(maxOffset, Math.round(playerRect.bottom - minTop) + 8));
}

const NATIVE_BTN_STYLE_ID = 'butea-sub-native-btn-style';
const LAYOUT_STYLE_ID = 'butea-sub-layout-style';

export interface NetflixControlSlot {
  bar: HTMLElement;
  beforeEl: HTMLElement;
  refSize: number;
}

/**
 * Netflix wraps [data-uia="control-audio-subtitle"] inside a private single-child wrapper.
 * Walk up to the horizontal multi-button flex control bar so our icon sits inline beside
 * native buttons instead of stacking inside that wrapper.
 */
function isVisibleShortsColumn(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const h = el.offsetHeight || r.height;
  const w = el.offsetWidth || r.width;
  return h > 40 && w > 20;
}

/**
 * YouTube Shorts has shifted across legacy #actions, #button-bar, and view-model tags
 * (reel-action-bar-view-model). Skip 0-height hidden legacy nodes and fall back to the
 * narrow vertical column holding the like button.
 */
export function findYouTubeShortsActionSlot(root: ParentNode = document): HTMLElement | null {
  const activeRenderer = root.querySelector<HTMLElement>('ytd-reel-video-renderer[is-active]');
  const scopedSelectors = [
    'reel-action-bar-view-model',
    '#button-bar reel-action-bar-view-model',
    '#button-bar',
    '#actions-container #actions',
    '#actions',
  ];

  if (activeRenderer) {
    for (const sel of scopedSelectors) {
      for (const el of Array.from(activeRenderer.querySelectorAll<HTMLElement>(sel))) {
        if (isVisibleShortsColumn(el)) return el;
      }
    }
  }

  const globalCandidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      'ytd-shorts reel-action-bar-view-model, reel-action-bar-view-model, ytd-shorts #button-bar, ytd-shorts #actions',
    ),
  ).filter((el) => isVisibleShortsColumn(el));
  if (globalCandidates.length > 0) {
    const insideActive = globalCandidates.find((el) =>
      Boolean(el.closest('ytd-reel-video-renderer[is-active]')),
    );
    if (insideActive) return insideActive;
    const midY = (typeof window !== 'undefined' ? window.innerHeight : 800) / 2;
    globalCandidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return Math.abs((ra.top + ra.bottom) / 2 - midY) - Math.abs((rb.top + rb.bottom) / 2 - midY);
    });
    return globalCandidates[0];
  }

  const structuralScope = activeRenderer || root.querySelector('ytd-shorts') || root;
  const likeButtons = Array.from(
    structuralScope.querySelectorAll<HTMLElement>(
      'like-button-view-model, #like-button, ytd-toggle-button-renderer',
    ),
  );
  for (const likeEl of likeButtons) {
    const lr = likeEl.getBoundingClientRect();
    const lh = likeEl.offsetHeight || lr.height;
    const lw = likeEl.offsetWidth || lr.width;
    if (lh <= 16 || lw <= 16) continue;
    let cur: HTMLElement | null = likeEl.parentElement;
    for (let depth = 0; depth < 5 && cur; depth++) {
      const cr = cur.getBoundingClientRect();
      const ch = cur.offsetHeight || cr.height;
      const cw = cur.offsetWidth || cr.width;
      if (ch >= 120 && cw >= 24 && cw <= 140 && cur.children.length >= 2) {
        return cur;
      }
      cur = cur.parentElement;
    }
  }
  return null;
}

export function describeShortsDomForLog(root: ParentNode = document): Record<string, DiagValue> {
  return {
    activeRenderer: Boolean(root.querySelector('ytd-reel-video-renderer[is-active]')),
    actionBarVm: root.querySelectorAll('reel-action-bar-view-model').length,
    buttonBar: root.querySelectorAll('#button-bar').length,
    legacyActions: root.querySelectorAll('#actions').length,
    likeVm: root.querySelectorAll('like-button-view-model, #like-button').length,
  };
}

export function findNetflixControlSlot(root: ParentNode = document): NetflixControlSlot | null {
  const subBtn = root.querySelector<HTMLElement>('[data-uia="control-audio-subtitle"]');
  if (!subBtn) return null;
  const btnRect = subBtn.getBoundingClientRect();
  if (btnRect.width < 12 || btnRect.height < 12) return null;

  let child: HTMLElement = subBtn;
  let cur: HTMLElement | null = subBtn.parentElement;
  for (let depth = 0; depth < 6 && cur; depth++) {
    const cs = getComputedStyle(cur);
    const isRowFlex =
      (cs.display === 'flex' || cs.display === 'inline-flex') &&
      !cs.flexDirection.startsWith('column');
    const curRect = cur.getBoundingClientRect();
    if (isRowFlex && cur.children.length >= 2 && curRect.width > btnRect.width * 2.5) {
      return {
        bar: cur,
        beforeEl: child,
        refSize: Math.round(Math.max(28, Math.min(44, btnRect.height))),
      };
    }
    child = cur;
    cur = cur.parentElement;
  }
  return null;
}

function createNativeIconElement(brandIconUrl: string): HTMLElement | SVGSVGElement {
  if (brandIconUrl) {
    const img = document.createElement('img');
    img.className = 'butea-native-icon';
    img.src = brandIconUrl;
    img.alt = 'TransReel';
    img.draggable = false;
    return img;
  }
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'butea-native-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const frame = document.createElementNS(svgNs, 'rect');
  frame.setAttribute('x', '2.5');
  frame.setAttribute('y', '4.5');
  frame.setAttribute('width', '19');
  frame.setAttribute('height', '15');
  frame.setAttribute('rx', '4');
  frame.setAttribute('stroke', 'currentColor');
  frame.setAttribute('stroke-width', '1.8');

  const line1 = document.createElementNS(svgNs, 'rect');
  line1.setAttribute('x', '6');
  line1.setAttribute('y', '9');
  line1.setAttribute('width', '12');
  line1.setAttribute('height', '2.4');
  line1.setAttribute('rx', '1.2');
  line1.setAttribute('fill', 'currentColor');

  const line2 = document.createElementNS(svgNs, 'rect');
  line2.setAttribute('x', '6');
  line2.setAttribute('y', '13.2');
  line2.setAttribute('width', '8.2');
  line2.setAttribute('height', '2.4');
  line2.setAttribute('rx', '1.2');
  line2.setAttribute('fill', 'currentColor');
  line2.setAttribute('opacity', '0.78');

  svg.append(frame, line1, line2);
  return svg;
}

function ensureNativeButtonStyle(): HTMLStyleElement {
  const existing = document.getElementById(NATIVE_BTN_STYLE_ID) as HTMLStyleElement | null;
  if (existing) return existing;
  const el = document.createElement('style');
  el.id = NATIVE_BTN_STYLE_ID;
  el.textContent = `
    .butea-native-btn {
      position: relative;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      background: transparent !important;
      border: 0 !important;
      color: #fff !important;
      padding: 0 !important;
      cursor: pointer !important;
      opacity: 0.94;
      transition: opacity 0.14s ease, transform 0.14s ease, filter 0.14s ease;
      flex: none !important;
    }
    .butea-native-icon {
      display: block !important;
      object-fit: cover !important;
      pointer-events: none !important;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
      transition: box-shadow 0.14s ease;
    }
    .butea-native-btn[data-active="1"] {
      opacity: 0.94;
      filter: none;
    }
    .butea-native-btn[data-active="1"]:hover,
    .butea-native-btn[data-open="1"] {
      opacity: 1 !important;
    }
    .butea-native-btn[data-active="0"] {
      filter: grayscale(1) !important;
      opacity: 0.48 !important;
    }
    .butea-native-btn[data-active="0"]:hover {
      opacity: 0.78 !important;
    }
    .butea-native-btn[data-busy="1"] .butea-native-icon {
      animation: butea-ring-pulse 1.1s ease-in-out infinite;
    }
    .butea-yt-btn {
      width: 48px !important;
      height: 100% !important;
      vertical-align: top !important;
    }
    .butea-yt-btn .butea-native-icon {
      width: 22px !important;
      height: 22px !important;
      border-radius: 5px !important;
    }
    .butea-yt-shorts-btn {
      width: 48px !important;
      height: 48px !important;
      border-radius: 50% !important;
      background: rgba(255, 255, 255, 0.1) !important;
      margin-bottom: 12px !important;
      align-self: center !important;
      flex: none !important;
      z-index: 2 !important;
    }
    .butea-yt-shorts-btn:hover {
      background: rgba(255, 255, 255, 0.2) !important;
      transform: scale(1.06);
    }
    .butea-yt-shorts-btn .butea-native-icon {
      width: 26px !important;
      height: 26px !important;
      border-radius: 7px !important;
    }
    .butea-nf-btn {
      width: var(--butea-nf-size, 38px) !important;
      height: var(--butea-nf-size, 38px) !important;
      margin: 0 10px 0 4px !important;
      align-self: center !important;
    }
    .butea-nf-btn .butea-native-icon {
      width: calc(var(--butea-nf-size, 38px) * 0.78) !important;
      height: calc(var(--butea-nf-size, 38px) * 0.78) !important;
      border-radius: 7px !important;
    }
    .butea-nf-btn:hover {
      transform: scale(1.08);
    }
    @keyframes butea-ring-pulse {
      0%, 100% { box-shadow: 0 0 0 2px rgba(255, 90, 5, 0.95); }
      50% { box-shadow: 0 0 0 2px rgba(255, 90, 5, 0.2); }
    }
  `;
  document.head.appendChild(el);
  return el;
}

function ensureLayoutStyle(): HTMLStyleElement {
  const existing = document.getElementById(LAYOUT_STYLE_ID) as HTMLStyleElement | null;
  if (existing) return existing;
  const el = document.createElement('style');
  el.id = LAYOUT_STYLE_ID;
  el.textContent = `
    :root {
      --butea-sb-w: min(340px, 42vw);
    }
    html.butea-sb-open[data-butea-platform="netflix"] .watch-video:not(:fullscreen) {
      left: 0 !important;
      right: auto !important;
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="netflix"] .watch-video--player-view,
    html.butea-sb-open[data-butea-platform="netflix"] [data-uia="video-canvas"] {
      width: 100% !important;
      max-width: 100% !important;
    }
    html.butea-sb-open[data-butea-platform="netflix"] .watch-video:fullscreen > .watch-video--player-view,
    html.butea-sb-open[data-butea-platform="netflix"] .watch-video:fullscreen #butea-sub-host {
      left: 0 !important;
      right: auto !important;
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="netflix"] .watch-video video {
      width: 100% !important;
      height: 100% !important;
      left: 0 !important;
      top: 0 !important;
      object-fit: contain !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] ytd-app,
    html.butea-sb-open[data-butea-platform="youtube"] #masthead-container {
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy:fullscreen #full-bleed-container,
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy[fullscreen] #full-bleed-container,
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy:fullscreen #player-full-bleed-container,
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy[fullscreen] #player-full-bleed-container {
      left: 0 !important;
      right: auto !important;
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy:fullscreen #movie_player,
    html.butea-sb-open[data-butea-platform="youtube"] ytd-watch-flexy[fullscreen] #movie_player {
      width: 100% !important;
      max-width: 100% !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player:fullscreen .html5-video-container,
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player:fullscreen #butea-sub-host {
      left: 0 !important;
      right: auto !important;
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player:fullscreen .ytp-chrome-bottom {
      width: calc(100vw - var(--butea-sb-w) - 24px) !important;
      left: 12px !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player .html5-video-container {
      width: 100% !important;
      height: 100% !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player video.html5-main-video {
      width: 100% !important;
      height: 100% !important;
      left: 0 !important;
      top: 0 !important;
      object-fit: contain !important;
    }
    html.butea-sb-open[data-butea-platform="youtube"] #movie_player:not(:fullscreen) .ytp-chrome-bottom {
      width: calc(100% - 24px) !important;
      left: 12px !important;
    }
    html.butea-sb-open[data-butea-platform="x"] #react-root {
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
    }
    html.butea-sb-open[data-butea-platform="x"] :fullscreen video,
    html.butea-sb-open[data-butea-platform="x"] :fullscreen #butea-sub-host {
      left: 0 !important;
      right: auto !important;
      width: calc(100vw - var(--butea-sb-w)) !important;
      max-width: calc(100vw - var(--butea-sb-w)) !important;
      object-fit: contain !important;
    }
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video [data-uia="controls-standard"],
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video .watch-video--bottom-controls-container,
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video .watch-video--back-container,
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video .watch-video--flag-container,
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video .watch-video--evidence-overlay,
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video [data-uia="scrubber-bar"],
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video [data-uia="scrubber-component"],
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video :is(div, section, nav):not(:has(video)):not(:has(#butea-sub-host)):has([data-uia="control-audio-subtitle"]),
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video :is(div, section, nav):not(:has(video)):not(:has(#butea-sub-host)):has([data-uia="timeline"]),
    html.butea-quiet-seek[data-butea-platform="netflix"] .watch-video :is(div, section, nav):not(:has(video)):not(:has(#butea-sub-host)):has([data-uia="timeline-bar"]),
    html.butea-quiet-seek[data-butea-platform="youtube"] #movie_player .ytp-chrome-bottom,
    html.butea-quiet-seek[data-butea-platform="youtube"] #movie_player .ytp-gradient-bottom,
    html.butea-quiet-seek[data-butea-platform="youtube"] #movie_player .ytp-chrome-top,
    html.butea-quiet-seek[data-butea-platform="youtube"] #movie_player .ytp-gradient-top {
      opacity: 0 !important;
      visibility: hidden !important;
      pointer-events: none !important;
      transition: none !important;
    }
  `;
  document.head.appendChild(el);
  return el;
}

export function mountPlayerUi(
  controller: SubtitleSessionController,
  getAnchor: () => HTMLElement | null,
): MountedPlayerUi {
  const host = document.createElement('div');
  host.id = 'butea-sub-host';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = overlayCss;
  shadow.appendChild(style);

  const container = document.createElement('div');
  shadow.appendChild(container);

  const sidebarHost = document.createElement('div');
  sidebarHost.id = 'butea-sub-sidebar-host';
  sidebarHost.style.cssText =
    'position:fixed;top:0;right:0;bottom:0;left:auto;width:min(340px, 42vw);height:100%;z-index:2147483010;display:none;pointer-events:auto;';
  const sidebarShadow = sidebarHost.attachShadow({ mode: 'open' });
  const sidebarStyle = document.createElement('style');
  sidebarStyle.textContent = overlayCss;
  sidebarShadow.appendChild(sidebarStyle);
  const sidebarContainer = document.createElement('div');
  sidebarContainer.style.cssText = 'position:relative;width:100%;height:100%;';
  sidebarShadow.appendChild(sidebarContainer);

  const layoutStyleEl = ensureLayoutStyle();

  let root: Root | null = createRoot(container);
  root.render(createElement(PlayerApp, { controller, sidebarContainer }));

  const platform = controller.getSnapshot().platform;
  const brandIconUrl = getBrandIconUrl();
  const supportsNativeBtn = platform === 'youtube' || platform === 'netflix';
  let nativeBtnStyleEl: HTMLStyleElement | null = null;
  let nativeBtn: HTMLButtonElement | null = null;
  let nativeObserver: MutationObserver | null = null;
  let nativeDebounceTimer: number | null = null;
  let resizeTimer: number | null = null;
  let lastSidebarOpen = false;
  let lastShortsSlotLogKey = '';

  const getSidebarParent = (): HTMLElement => {
    const fs = document.fullscreenElement;
    if (fs instanceof HTMLElement && fs.tagName !== 'VIDEO' && fs.tagName !== 'IFRAME') {
      return fs;
    }
    return document.body;
  };

  const syncSidebarLayout = () => {
    const snap = controller.getSnapshot();
    const shouldOpen = snap.sidebarOpen && snap.displayMode !== 'off';
    const parent = getSidebarParent();
    if (parent && sidebarHost.parentElement !== parent) {
      parent.appendChild(sidebarHost);
    }
    sidebarHost.style.display = shouldOpen ? 'block' : 'none';
    document.documentElement.setAttribute('data-butea-platform', platform);
    document.documentElement.classList.toggle('butea-sb-open', shouldOpen);
    if (shouldOpen !== lastSidebarOpen) {
      lastSidebarOpen = shouldOpen;
      window.dispatchEvent(new Event('resize'));
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        window.dispatchEvent(new Event('resize'));
      }, 160);
    }
  };

  const updateNativeBtnAttrs = () => {
    if (nativeBtn) {
      const snap = controller.getSnapshot();
      nativeBtn.setAttribute('data-active', snap.displayMode !== 'off' ? '1' : '0');
      nativeBtn.setAttribute('data-open', snap.menuOpen ? '1' : '0');
      nativeBtn.setAttribute('data-busy', snap.transcribingMedia ? '1' : '0');
    }
    syncSidebarLayout();
  };

  const syncNativeButton = () => {
    if (!supportsNativeBtn || !nativeBtn) {
      controller.setNativeControlMounted(false);
      return;
    }
    let mounted = false;

    if (platform === 'youtube') {
      const isShorts = location.pathname.startsWith('/shorts/');
      if (!isShorts) {
        const rightControls =
          document.querySelector<HTMLElement>('#movie_player .ytp-right-controls') ||
          document.querySelector<HTMLElement>('.html5-video-player .ytp-right-controls');
        if (rightControls && rightControls.offsetWidth > 0) {
          nativeBtn.className = 'ytp-button butea-native-btn butea-yt-btn';
          if (nativeBtn.parentElement !== rightControls) {
            rightControls.prepend(nativeBtn);
          }
          mounted = true;
        }
      } else {
        const actionsEl = findYouTubeShortsActionSlot(document);
        if (actionsEl) {
          nativeBtn.className = 'butea-native-btn butea-yt-shorts-btn';
          if (nativeBtn.parentElement !== actionsEl || actionsEl.firstElementChild !== nativeBtn) {
            actionsEl.prepend(nativeBtn);
          }
          mounted = true;
          const rect = actionsEl.getBoundingClientRect();
          const key = `mounted:${location.pathname}:${actionsEl.tagName}:${actionsEl.id}`;
          if (lastShortsSlotLogKey !== key) {
            lastShortsSlotLogKey = key;
            logDiag('info', 'ui', 'shorts-slot-mounted', location.pathname, {
              tag: actionsEl.tagName.toLowerCase(),
              id: actionsEl.id || '',
              h: Math.round(actionsEl.offsetHeight || rect.height),
              w: Math.round(actionsEl.offsetWidth || rect.width),
            });
          }
        } else {
          if (nativeBtn.isConnected) {
            nativeBtn.remove();
          }
          const key = `miss:${location.pathname}`;
          if (lastShortsSlotLogKey !== key) {
            lastShortsSlotLogKey = key;
            logDiag('warn', 'ui', 'shorts-slot-miss', location.pathname, describeShortsDomForLog(document));
          }
        }
      }
    } else if (platform === 'netflix') {
      const slot = findNetflixControlSlot(document);
      if (slot) {
        nativeBtn.style.setProperty('--butea-nf-size', `${slot.refSize}px`);
        nativeBtn.className = 'butea-native-btn butea-nf-btn';
        if (nativeBtn.parentElement !== slot.bar) {
          slot.bar.insertBefore(nativeBtn, slot.beforeEl);
        }
        mounted = true;
      } else if (nativeBtn.isConnected) {
        nativeBtn.remove();
      }
    }

    updateNativeBtnAttrs();
    controller.setNativeControlMounted(mounted && nativeBtn.isConnected);
  };

  if (supportsNativeBtn) {
    nativeBtnStyleEl = ensureNativeButtonStyle();
    nativeBtn = document.createElement('button');
    nativeBtn.type = 'button';
    nativeBtn.className = 'butea-native-btn';
    nativeBtn.title = t('playerControlTitle');
    nativeBtn.setAttribute('aria-label', t('playerControlTitle'));
    nativeBtn.appendChild(createNativeIconElement(brandIconUrl));

    const stopOnly = (e: Event) => {
      e.stopPropagation();
    };
    nativeBtn.addEventListener('pointerdown', stopOnly);
    nativeBtn.addEventListener('mousedown', stopOnly);
    nativeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      controller.toggleMenu();
    });

    if (document.body) {
      nativeObserver = new MutationObserver(() => {
        if (nativeDebounceTimer !== null) return;
        nativeDebounceTimer = window.setTimeout(() => {
          nativeDebounceTimer = null;
          syncNativeButton();
        }, 120);
      });
      nativeObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  const unsubController = controller.subscribe(updateNativeBtnAttrs);
  const unsubLocale = subscribeLocale(() => {
    if (nativeBtn) {
      nativeBtn.title = t('playerControlTitle');
      nativeBtn.setAttribute('aria-label', t('playerControlTitle'));
    }
  });

  const attachToAnchor = () => {
    const anchor = getAnchor();
    if (!anchor) {
      host.style.display = 'none';
      if (host.parentElement) host.remove();
      syncNativeButton();
      syncSidebarLayout();
      return;
    }
    host.style.display = '';
    const useFixed = anchor === document.documentElement || anchor === document.body;
    host.style.position = useFixed ? 'fixed' : 'absolute';
    const cs = getComputedStyle(anchor);
    if (cs.position === 'static' && !useFixed) {
      anchor.style.position = 'relative';
    }
    if (host.parentElement !== anchor) {
      anchor.appendChild(host);
    }
    syncNativeButton();
    syncSidebarLayout();
  };

  attachToAnchor();
  const reanchorTimer = window.setInterval(attachToAnchor, 1500);
  document.addEventListener('fullscreenchange', attachToAnchor);
  document.addEventListener('webkitfullscreenchange', attachToAnchor);

  const suppressedKeys = new Set<string>();
  let quietSeekTimer: number | null = null;
  let quietSeekActive = false;
  let lastPointerX: number | null = null;
  let lastPointerY: number | null = null;
  let quietOriginX: number | null = null;
  let quietOriginY: number | null = null;

  const swallowKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  const clearQuietSeek = () => {
    if (quietSeekTimer !== null) {
      window.clearTimeout(quietSeekTimer);
      quietSeekTimer = null;
    }
    quietSeekActive = false;
    quietOriginX = null;
    quietOriginY = null;
    document.documentElement.classList.remove(QUIET_SEEK_CLASS);
  };

  const enterQuietSeek = () => {
    if (platform !== 'netflix' && platform !== 'youtube') return;
    document.documentElement.setAttribute('data-butea-platform', platform);
    document.documentElement.classList.add(QUIET_SEEK_CLASS);
    quietSeekActive = true;
    quietOriginX = lastPointerX;
    quietOriginY = lastPointerY;
    if (quietSeekTimer !== null) window.clearTimeout(quietSeekTimer);
    quietSeekTimer = window.setTimeout(clearQuietSeek, QUIET_SEEK_MS);
  };

  const handlePointerMove = (e: PointerEvent) => {
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    if (!quietSeekActive) return;
    if (quietOriginX === null || quietOriginY === null) {
      quietOriginX = e.clientX;
      quietOriginY = e.clientY;
      if (Math.hypot(e.movementX || 0, e.movementY || 0) >= POINTER_WAKE_PX) {
        clearQuietSeek();
      }
      return;
    }
    if (Math.hypot(e.clientX - quietOriginX, e.clientY - quietOriginY) >= POINTER_WAKE_PX) {
      clearQuietSeek();
    }
  };

  const handlePointerDown = () => {
    if (quietSeekActive) clearQuietSeek();
  };

  const handleWindowBlur = () => {
    suppressedKeys.clear();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    const snap = controller.getSnapshot();
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (snap.wordLookup) {
        swallowKey(e);
        suppressedKeys.add(key);
        cancelWordLookupPort();
        controller.closeWordLookup();
        return;
      }
      if (snap.menuOpen) {
        swallowKey(e);
        suppressedKeys.add(key);
        controller.setMenuOpen(false);
        return;
      }
    }
    if (!snap.shortcutsEnabled || !snap.mediaId) {
      if (quietSeekActive) clearQuietSeek();
      return;
    }

    if (key === 'a') {
      swallowKey(e);
      suppressedKeys.add(key);
      if (snap.cues.length > 0) enterQuietSeek();
      controller.prevCue();
    } else if (key === 's') {
      swallowKey(e);
      suppressedKeys.add(key);
      if (snap.cues.length > 0) enterQuietSeek();
      controller.replayCue();
    } else if (key === 'd') {
      swallowKey(e);
      suppressedKeys.add(key);
      if (snap.cues.length > 0) enterQuietSeek();
      controller.nextCue();
    } else if (key === 'e') {
      swallowKey(e);
      suppressedKeys.add(key);
      controller.toggleBlurOriginal();
    } else if (key === 'r') {
      swallowKey(e);
      suppressedKeys.add(key);
      controller.toggleBlurTranslation();
    } else if (key === 'b') {
      swallowKey(e);
      suppressedKeys.add(key);
      controller.toggleSidebar();
    } else if (quietSeekActive) {
      clearQuietSeek();
    }
  };

  const handleKeyPress = (e: KeyboardEvent) => {
    if (suppressedKeys.has(e.key.toLowerCase())) {
      swallowKey(e);
    }
  };

  const handleKeyUp = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if (suppressedKeys.has(key)) {
      suppressedKeys.delete(key);
      swallowKey(e);
    }
  };

  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('keypress', handleKeyPress, true);
  window.addEventListener('keyup', handleKeyUp, true);
  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  window.addEventListener('pointerdown', handlePointerDown, true);
  window.addEventListener('mousedown', handlePointerDown, true);
  window.addEventListener('blur', handleWindowBlur);

  return {
    reanchor: attachToAnchor,
    dispose() {
      unsubController();
      unsubLocale();
      clearQuietSeek();
      suppressedKeys.clear();
      if (nativeDebounceTimer !== null) window.clearTimeout(nativeDebounceTimer);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      nativeObserver?.disconnect();
      nativeObserver = null;
      nativeBtn?.remove();
      nativeBtn = null;
      nativeBtnStyleEl?.remove();
      nativeBtnStyleEl = null;
      document.documentElement.classList.remove('butea-sb-open');
      document.documentElement.removeAttribute('data-butea-platform');
      layoutStyleEl.remove();
      window.clearInterval(reanchorTimer);
      document.removeEventListener('fullscreenchange', attachToAnchor);
      document.removeEventListener('webkitfullscreenchange', attachToAnchor);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keypress', handleKeyPress, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('blur', handleWindowBlur);
      root?.unmount();
      root = null;
      host.remove();
      sidebarHost.remove();
    },
  };
}
