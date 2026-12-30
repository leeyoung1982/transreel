import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionSnapshot, SubtitleSessionController } from '@/core/engine/controller';
import {
  clampTooltipLeftPx,
  computeVisibleTimelineSegments,
  formatTimelineTime,
  TIMELINE_REANCHOR_MS,
  TIMELINE_WINDOW_HALF_MS,
} from '@/core/engine/timeline';
import { measureNativeBottomBarOffset } from '../mount-player-ui';
import { useI18n } from '@/core/i18n/useI18n';

interface Props {
  controller: SubtitleSessionController;
  snapshot: SessionSnapshot;
  containerWidth: number;
  onSeekCue: (index: number) => void;
}

const OFFSET_MEASURE_INTERVAL_MS = 180;

export function SubtitleTimelineBar({
  controller,
  snapshot,
  containerWidth,
  onSeekCue,
}: Props) {
  const { t } = useI18n();
  const [anchorMs, setAnchorMs] = useState(() => controller.getCurrentTimeMs());
  const anchorRef = useRef(anchorMs);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const hoveredRef = useRef(false);
  const [hoveredCue, setHoveredCue] = useState<{ cueIndex: number; x: number } | null>(null);
  const [nativeOffsetPx, setNativeOffsetPx] = useState(0);
  const nativeOffsetRef = useRef(0);

  useEffect(() => {
    const nowMs = controller.getCurrentTimeMs();
    anchorRef.current = nowMs;
    setAnchorMs(nowMs);
    if (trackRef.current) {
      trackRef.current.style.transform = 'translate3d(0%, 0, 0)';
    }
  }, [controller, snapshot.activeCueIndex, snapshot.mediaId]);

  const segments = useMemo(
    () => computeVisibleTimelineSegments(snapshot.cues, anchorMs),
    [snapshot.cues, anchorMs],
  );

  const measureOffsetNow = () => {
    const rootNode = wrapRef.current?.getRootNode();
    const playerEl = rootNode instanceof ShadowRoot ? rootNode.host.parentElement : null;
    return measureNativeBottomBarOffset(snapshot.platform, playerEl, document);
  };

  useEffect(() => {
    let rafId = 0;
    let lastRenderedMs = -1;
    let lastMeasureTs = 0;
    const spanMs = TIMELINE_WINDOW_HALF_MS * 2;

    const frame = (ts: number) => {
      const nowMs = controller.getCurrentTimeMs();
      if (Math.abs(nowMs - anchorRef.current) >= TIMELINE_REANCHOR_MS) {
        anchorRef.current = nowMs;
        setAnchorMs(nowMs);
        if (trackRef.current) {
          trackRef.current.style.transform = 'translate3d(0%, 0, 0)';
        }
        lastRenderedMs = nowMs;
      } else if (nowMs !== lastRenderedMs && trackRef.current) {
        const shiftPct = -((nowMs - anchorRef.current) / spanMs) * 100;
        trackRef.current.style.transform = `translate3d(${shiftPct}%, 0, 0)`;
        lastRenderedMs = nowMs;
      }

      if (ts - lastMeasureTs >= OFFSET_MEASURE_INTERVAL_MS) {
        lastMeasureTs = ts;
        const measured = measureOffsetNow();
        if (measured > nativeOffsetRef.current) {
          nativeOffsetRef.current = measured;
          setNativeOffsetPx(measured);
        } else if (measured < nativeOffsetRef.current && !hoveredRef.current) {
          nativeOffsetRef.current = measured;
          setNativeOffsetPx(measured);
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, [controller, snapshot.platform]);

  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const handleWrapMouseEnter = () => {
    hoveredRef.current = true;
    setIsHovered(true);
  };

  const handleWrapMouseLeave = () => {
    hoveredRef.current = false;
    setIsHovered(false);
    setHoveredCue(null);
    const measured = measureOffsetNow();
    if (measured !== nativeOffsetRef.current) {
      nativeOffsetRef.current = measured;
      setNativeOffsetPx(measured);
    }
  };

  const tipCue = hoveredCue ? snapshot.cues[hoveredCue.cueIndex] : undefined;
  const tipTrans = tipCue
    ? snapshot.strategy === 'native-dual'
      ? tipCue.nativeTranslation || tipCue.translation || ''
      : tipCue.translation || tipCue.nativeTranslation || ''
    : '';
  const showTipOrig = tipCue
    ? !(snapshot.displayMode === 'translation' && Boolean(tipTrans))
    : false;
  const showTipTrans = Boolean(tipCue && snapshot.displayMode !== 'original' && tipTrans);
  const effectiveWidth = containerWidth || wrapRef.current?.clientWidth || 0;
  const tipLeftPx = hoveredCue ? clampTooltipLeftPx(hoveredCue.x, effectiveWidth) : 0;

  return (
    <div
      ref={wrapRef}
      className={`bs-tl-wrap${isHovered ? ' hovered' : ''}`}
      style={{ bottom: `${nativeOffsetPx > 0 ? nativeOffsetPx : 6}px` }}
      role="region"
      aria-label={t('timelineBarAria')}
      onMouseEnter={handleWrapMouseEnter}
      onMouseLeave={handleWrapMouseLeave}
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
    >
      <div className="bs-tl-viewport">
        <div ref={trackRef} className="bs-tl-track">
          {segments.map((seg) => {
            const stateClass =
              seg.cueIndex === snapshot.activeCueIndex
                ? 'active'
                : snapshot.activeCueIndex >= 0
                  ? seg.cueIndex < snapshot.activeCueIndex
                    ? 'past'
                    : 'future'
                  : seg.cue.endMs <= anchorMs
                    ? 'past'
                    : 'future';
            const isSegHovered = hoveredCue?.cueIndex === seg.cueIndex;

            return (
              <button
                key={seg.cue.id}
                type="button"
                className={`bs-tl-seg ${stateClass}${isSegHovered ? ' seg-hover' : ''}`}
                style={{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }}
                aria-label={`${formatTimelineTime(seg.cue.startMs)} ${seg.cue.original}`}
                onMouseEnter={(e) => {
                  const rect = wrapRef.current?.getBoundingClientRect();
                  if (rect) {
                    setHoveredCue({ cueIndex: seg.cueIndex, x: e.clientX - rect.left });
                  }
                }}
                onMouseMove={(e) => {
                  const rect = wrapRef.current?.getBoundingClientRect();
                  if (rect) {
                    setHoveredCue({ cueIndex: seg.cueIndex, x: e.clientX - rect.left });
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  const jumpMs = seg.cue.startMs + 20;
                  anchorRef.current = jumpMs;
                  setAnchorMs(jumpMs);
                  if (trackRef.current) {
                    trackRef.current.style.transform = 'translate3d(0%, 0, 0)';
                  }
                  onSeekCue(seg.cueIndex);
                }}
              >
                <span className="bs-tl-pill" />
              </button>
            );
          })}
        </div>
        <div className="bs-tl-playhead" aria-hidden="true" />
      </div>

      {tipCue && hoveredCue && (
        <div className="bs-tl-tip" style={{ left: `${tipLeftPx}px` }}>
          <div className="bs-tl-tip-time">{formatTimelineTime(tipCue.startMs)}</div>
          {showTipOrig && <div className="bs-tl-tip-orig">{tipCue.original}</div>}
          {showTipTrans && <div className="bs-tl-tip-trans">{tipTrans}</div>}
        </div>
      )}
    </div>
  );
}
