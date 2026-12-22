import { useEffect, useRef, useState } from 'react';
import type { SessionSnapshot } from '@/core/engine/controller';
import { tokenizeSubtitle } from '@/core/parsers/cue-merger';
import { computeResponsiveFontSize } from '../mount-player-ui';
import { useI18n } from '@/core/i18n/useI18n';

interface Props {
  snapshot: SessionSnapshot;
  containerWidth: number;
  isFullscreen: boolean;
  onWordClick: (word: string, sentence: string, rect: DOMRect) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onBottomOffsetChange: (pct: number) => void;
}

const HUD_FADE_MS = 2200;
const HUD_ERR_FADE_MS = 3800;

export function SubtitleOverlay({
  snapshot,
  containerWidth,
  isFullscreen,
  onWordClick,
  onMouseEnter,
  onMouseLeave,
  onBottomOffsetChange,
}: Props) {
  const { t } = useI18n();
  const dragStartY = useRef<number | null>(null);
  const dragStartPct = useRef<number>(snapshot.bottomOffsetPct);
  const [hudVisible, setHudVisible] = useState(false);

  useEffect(() => {
    if (!snapshot.hudMessage) {
      setHudVisible(false);
      return;
    }
    setHudVisible(true);
    const delay = snapshot.hudIsError ? HUD_ERR_FADE_MS : HUD_FADE_MS;
    const timer = window.setTimeout(() => setHudVisible(false), delay);
    return () => window.clearTimeout(timer);
  }, [snapshot.hudMessage, snapshot.hudIsError, snapshot.hudUpdatedAt]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).classList.contains('bs-word')) return;
    dragStartY.current = e.clientY;
    dragStartPct.current = snapshot.bottomOffsetPct;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartY.current === null) return;
    const parentH = e.currentTarget.parentElement?.clientHeight || window.innerHeight;
    const deltaPct = ((dragStartY.current - e.clientY) / Math.max(200, parentH)) * 100;
    onBottomOffsetChange(dragStartPct.current + deltaPct);
  };

  const onPointerUp = () => {
    dragStartY.current = null;
  };

  const cue = snapshot.activeCueIndex >= 0 ? snapshot.cues[snapshot.activeCueIndex] : undefined;
  const live = snapshot.liveAsr?.active ? snapshot.liveAsr : null;
  const origText = live
    ? live.original
    : cue?.original || (snapshot.domFallbackMode ? snapshot.domFallbackText : '');
  const transText = live
    ? live.translation
    : snapshot.strategy === 'native-dual'
      ? cue?.nativeTranslation || cue?.translation || ''
      : cue?.translation || cue?.nativeTranslation || '';
  const showOrig = snapshot.displayMode === 'bilingual' || snapshot.displayMode === 'original';
  const showTrans = snapshot.displayMode === 'bilingual' || snapshot.displayMode === 'translation';
  const showTransSlot =
    showTrans && (Boolean(transText) || (live ? !live.interim && Boolean(live.pending) : snapshot.strategy === 'ai'));

  const { origPx: origSize, transPx: transSize, isNarrow } = computeResponsiveFontSize(
    snapshot.fontSize,
    containerWidth,
  );

  return (
    <>
      {hudVisible && snapshot.hudMessage && (
        <div className={`bs-hud${snapshot.hudIsError ? ' err' : ''}`}>{snapshot.hudMessage}</div>
      )}

      {snapshot.displayMode !== 'off' && origText && (
        <div
          className={`bs-sub-wrap${snapshot.compactLayout ? ' compact' : ''}${isFullscreen ? ' fullscreen' : ''}${isNarrow ? ' narrow' : ''}`}
          style={{
            bottom: `${snapshot.compactLayout ? Math.max(18, snapshot.bottomOffsetPct) : snapshot.bottomOffsetPct}%`,
          }}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <div
            className="bs-sub-box"
            style={{ backgroundColor: `rgba(14, 16, 18, ${snapshot.bgOpacity})` }}
          >
            {showOrig && (
              <div
                className={`bs-line-orig${snapshot.blurOriginal ? ' bs-blurred' : ''}${live?.interim ? ' bs-line-interim' : ''}`}
                style={{ fontSize: `${origSize}px` }}
              >
                {tokenizeSubtitle(origText).map((tok, idx) =>
                  tok.clickable ? (
                    <span
                      key={idx}
                      className="bs-word"
                      onClick={(e) => {
                        e.stopPropagation();
                        onWordClick(
                          tok.text,
                          origText,
                          (e.currentTarget as HTMLSpanElement).getBoundingClientRect(),
                        );
                      }}
                    >
                      {tok.text}
                    </span>
                  ) : (
                    <span key={idx}>{tok.text}</span>
                  ),
                )}
              </div>
            )}

            {showTransSlot && (
              <div
                className={`bs-line-trans${snapshot.blurTranslation ? ' bs-blurred' : ''}${!transText ? ' bs-line-pending' : ''}${live?.interim ? ' bs-line-interim' : ''}`}
                style={{ fontSize: `${transSize}px` }}
              >
                {transText || (!live && snapshot.domFallbackMode ? '' : t('translating'))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
