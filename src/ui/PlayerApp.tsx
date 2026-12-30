import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { SubtitleSessionController } from '@/core/engine/controller';
import { cancelWordLookupPort, sendBg, startWordLookupPort } from '@/adapters/transport';
import { SubtitleOverlay } from './components/SubtitleOverlay';
import { WordCard } from './components/WordCard';
import { TranscriptSidebar } from './components/TranscriptSidebar';
import { ControlDock } from './components/ControlDock';
import { SubtitleTimelineBar } from './components/SubtitleTimelineBar';

interface Props {
  controller: SubtitleSessionController;
  sidebarContainer?: HTMLElement | null;
}

const IDLE_HIDE_MS = 2200;

export function PlayerApp({ controller, sidebarContainer }: Props) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [controlsVisible, setControlsVisible] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  useEffect(() => {
    const rootNode = rootRef.current?.getRootNode();
    const parent =
      rootNode instanceof ShadowRoot ? rootNode.host.parentElement : null;
    if (!parent) return;

    let idleTimer: number | null = null;
    const clearIdle = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const show = () => {
      setControlsVisible(true);
      clearIdle();
      idleTimer = window.setTimeout(() => setControlsVisible(false), IDLE_HIDE_MS);
    };
    const hide = () => {
      clearIdle();
      setControlsVisible(false);
    };

    parent.addEventListener('pointerenter', show);
    parent.addEventListener('pointermove', show);
    parent.addEventListener('pointerleave', hide);
    return () => {
      clearIdle();
      parent.removeEventListener('pointerenter', show);
      parent.removeEventListener('pointermove', show);
      parent.removeEventListener('pointerleave', hide);
    };
  }, [snapshot.mediaId, snapshot.platform, isFullscreen]);

  useEffect(() => {
    if (!snapshot.menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const path = e.composedPath();
      const insideControl = path.some(
        (n) =>
          n instanceof Element &&
          (n.classList.contains('bs-popover') ||
            n.classList.contains('butea-native-btn') ||
            n.classList.contains('bs-icon-fab')),
      );
      if (!insideControl) controller.setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [snapshot.menuOpen, controller]);

  const handleCloseWord = () => {
    cancelWordLookupPort();
    controller.closeWordLookup();
  };

  return (
    <div
      ref={rootRef}
      className="bs-root"
      onClick={() => {
        if (snapshot.wordLookup) handleCloseWord();
      }}
    >
      <SubtitleOverlay
        snapshot={snapshot}
        containerWidth={containerWidth}
        isFullscreen={isFullscreen}
        onWordClick={(word, sentence, rect) => {
          startWordLookupPort(word, sentence, rect, controller, snapshot.targetLang);
        }}
        onMouseEnter={() => controller.onSubtitleMouseEnter()}
        onMouseLeave={() => controller.onSubtitleMouseLeave()}
        onBottomOffsetChange={(pct) => controller.setBottomOffsetPct(pct)}
      />

      {snapshot.wordLookup && (
        <WordCard lookup={snapshot.wordLookup} onClose={handleCloseWord} />
      )}

      {(snapshot.platform === 'netflix' || snapshot.platform === 'youtube') &&
        !snapshot.compactLayout &&
        snapshot.displayMode !== 'off' &&
        snapshot.showTimeline &&
        snapshot.cues.length > 0 &&
        !snapshot.liveAsr?.active && (
          <SubtitleTimelineBar
            controller={controller}
            snapshot={snapshot}
            containerWidth={containerWidth}
            onSeekCue={(idx) => controller.seekToCue(idx)}
          />
        )}

      {(snapshot.cues.length > 0 ||
        snapshot.domFallbackMode ||
        snapshot.mediaId ||
        snapshot.liveAsr?.active ||
        snapshot.canTranscribeMedia ||
        snapshot.menuOpen) && (
        <ControlDock
          snapshot={snapshot}
          controlsVisible={controlsVisible}
          onToggleMenu={() => controller.toggleMenu()}
          onCloseMenu={() => controller.setMenuOpen(false)}
          onSetEnabled={(enabled) => controller.setEnabled(enabled)}
          onSetDisplayMode={(mode) => controller.setDisplayMode(mode)}
          onToggleBlurOriginal={() => controller.toggleBlurOriginal()}
          onToggleBlurTranslation={() => controller.toggleBlurTranslation()}
          onSetStrategy={(s) => controller.setStrategy(s)}
          onToggleSidebar={() => controller.toggleSidebar()}
          onToggleShowTimeline={() => controller.toggleShowTimeline()}
          onTranscribeMedia={() => controller.triggerTranscribeMedia()}
          onStopLiveAsr={() => {
            void sendBg({ type: 'asr-stop' });
          }}
          onOpenOptions={() => {
            void sendBg({ type: 'open-options' });
          }}
        />
      )}

      {snapshot.sidebarOpen &&
        snapshot.displayMode !== 'off' &&
        (sidebarContainer ? (
          createPortal(
            <TranscriptSidebar
              snapshot={snapshot}
              onSeekCue={(idx) => controller.seekToCue(idx)}
              onSetStrategy={(s) => controller.setStrategy(s)}
              onSetDisplayMode={(mode) => controller.setDisplayMode(mode)}
              onWordClick={(word, sentence, rect) => {
                startWordLookupPort(word, sentence, rect, controller, snapshot.targetLang);
              }}
              onOpenOptions={() => {
                void sendBg({ type: 'open-options' });
              }}
              onClose={() => controller.setSidebarOpen(false)}
            />,
            sidebarContainer,
          )
        ) : (
          <TranscriptSidebar
            snapshot={snapshot}
            onSeekCue={(idx) => controller.seekToCue(idx)}
            onSetStrategy={(s) => controller.setStrategy(s)}
            onSetDisplayMode={(mode) => controller.setDisplayMode(mode)}
            onWordClick={(word, sentence, rect) => {
              startWordLookupPort(word, sentence, rect, controller, snapshot.targetLang);
            }}
            onOpenOptions={() => {
              void sendBg({ type: 'open-options' });
            }}
            onClose={() => controller.setSidebarOpen(false)}
          />
        ))}
    </div>
  );
}
