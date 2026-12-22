import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionSnapshot } from '@/core/engine/controller';
import type { DisplayMode } from '@/types/subtitle';
import type { LiveSegment } from '@/types/asr';
import { tokenizeSubtitle } from '@/core/parsers/cue-merger';
import { exportSegmentsToMarkdown, exportSegmentsToSrt } from '@/core/asr/export';
import { useI18n } from '@/core/i18n/useI18n';
import { GearIcon } from './Icons';

interface Props {
  snapshot: SessionSnapshot;
  onSeekCue: (index: number) => void;
  onSetStrategy: (strategy: 'native-dual' | 'ai') => void;
  onSetDisplayMode: (mode: DisplayMode) => void;
  onWordClick: (word: string, sentence: string, rect: DOMRect) => void;
  onOpenOptions: () => void;
  onClose: () => void;
}

const MODE_KEYS: ReadonlyArray<[Exclude<DisplayMode, 'off'>, 'modeBilingual' | 'modeTranslation' | 'modeOriginal']> = [
  ['bilingual', 'modeBilingual'],
  ['translation', 'modeTranslation'],
  ['original', 'modeOriginal'],
];

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function TranscriptSidebar({
  snapshot,
  onSeekCue,
  onSetStrategy,
  onSetDisplayMode,
  onWordClick,
  onOpenOptions,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.cues
      .map((cue, index) => ({ cue, index }))
      .filter(({ cue }) => {
        if (!q) return true;
        const trans =
          (snapshot.strategy === 'native-dual' ? cue.nativeTranslation : cue.translation) ||
          cue.translation ||
          cue.nativeTranslation ||
          '';
        return cue.original.toLowerCase().includes(q) || trans.toLowerCase().includes(q);
      });
  }, [snapshot.cues, snapshot.strategy, query]);

  const exportSegments: LiveSegment[] = useMemo(
    () =>
      snapshot.cues.map((c) => ({
        id: c.id,
        startMs: c.startMs,
        endMs: c.endMs,
        original: c.original,
        translation:
          snapshot.strategy === 'native-dual'
            ? c.nativeTranslation || c.translation || ''
            : c.translation || c.nativeTranslation || '',
        pending: Boolean(c.pending),
      })),
    [snapshot.cues, snapshot.strategy],
  );

  useEffect(() => {
    if (!autoScroll || query.trim() || !activeItemRef.current) return;
    activeItemRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [snapshot.activeCueIndex, autoScroll, query]);

  const handleScroll = () => {
    if (query.trim()) return;
    setAutoScroll(false);
  };

  const activeMode: Exclude<DisplayMode, 'off'> =
    snapshot.displayMode === 'off' ? 'bilingual' : snapshot.displayMode;
  const safeSlug = (snapshot.title || 'transreel').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);

  return (
    <aside className="bs-sidebar" onClick={(e) => e.stopPropagation()}>
      <div className="bs-sb-head">
        <div className="bs-sb-row">
          <div className="bs-sb-title-wrap">
            <div className="bs-sb-title">
              <span className={`bs-sb-dot${snapshot.displayMode !== 'off' ? ' live' : ''}`} />
              <span>{snapshot.title || t('videoDualTitle')}</span>
            </div>
            <div className="bs-sb-meta">
              {snapshot.strategy === 'native-dual'
                ? t('cueCountOfficial', { count: snapshot.cues.length })
                : t('cueCountAi', { count: snapshot.cues.length })}
            </div>
          </div>
          <button type="button" className="bs-wc-close" onClick={onClose} aria-label={t('closeSidebarAria')}>
            ×
          </button>
        </div>

        <div className="bs-sb-row">
          <div className="bs-sb-seg">
            {MODE_KEYS.map(([m, labelKey]) => (
              <button
                key={m}
                type="button"
                className={activeMode === m ? 'on' : ''}
                onClick={() => onSetDisplayMode(m)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
          <div className="bs-sb-actions">
            {snapshot.hasNativeTarget && (
              <button
                type="button"
                className={`bs-sb-chip${snapshot.strategy === 'native-dual' ? ' on' : ''}`}
                onClick={() =>
                  onSetStrategy(snapshot.strategy === 'native-dual' ? 'ai' : 'native-dual')
                }
              >
                {snapshot.strategy === 'native-dual' ? t('officialShort') : t('aiShort')}
              </button>
            )}
            <button
              type="button"
              className="bs-sb-chip"
              disabled={!exportSegments.length}
              onClick={() =>
                downloadText(
                  `${safeSlug}.md`,
                  exportSegmentsToMarkdown(snapshot.title, exportSegments),
                  'text/markdown;charset=utf-8',
                )
              }
            >
              MD
            </button>
            <button
              type="button"
              className="bs-sb-chip"
              disabled={!exportSegments.length}
              onClick={() =>
                downloadText(
                  `${safeSlug}.srt`,
                  exportSegmentsToSrt(exportSegments),
                  'text/plain;charset=utf-8',
                )
              }
            >
              SRT
            </button>
            <button
              type="button"
              className="bs-sb-chip bs-sb-icon-btn"
              title={t('settings')}
              aria-label={t('settings')}
              onClick={onOpenOptions}
            >
              <GearIcon size={14} />
            </button>
          </div>
        </div>

        {snapshot.cues.length > 0 && (
          <input
            className="bs-sb-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
          />
        )}
      </div>

      <div className="bs-sb-list" ref={listRef} onWheel={handleScroll} onTouchMove={handleScroll}>
        {filtered.length === 0 ? (
          <div className="bs-sb-empty">
            {snapshot.cues.length === 0 ? t('noTranscriptLoaded') : t('noMatchingCues')}
          </div>
        ) : (
          filtered.map(({ cue, index }) => {
            const isActive = index === snapshot.activeCueIndex;
            const trans =
              snapshot.strategy === 'native-dual'
                ? cue.nativeTranslation || cue.translation || ''
                : cue.translation || cue.nativeTranslation || '';
            return (
              <div
                key={cue.id}
                ref={isActive ? activeItemRef : undefined}
                className={`bs-sb-item${isActive ? ' active' : ''}`}
                onClick={() => {
                  setAutoScroll(true);
                  onSeekCue(index);
                }}
              >
                <div className="bs-sb-time">{formatTime(cue.startMs)}</div>
                {(activeMode === 'bilingual' || activeMode === 'original') && (
                  <div className="bs-sb-orig">
                    {tokenizeSubtitle(cue.original).map((tok, i) =>
                      tok.clickable ? (
                        <span
                          key={i}
                          className="bs-word"
                          onClick={(e) => {
                            e.stopPropagation();
                            onWordClick(
                              tok.text,
                              cue.original,
                              (e.currentTarget as HTMLSpanElement).getBoundingClientRect(),
                            );
                          }}
                        >
                          {tok.text}
                        </span>
                      ) : (
                        <span key={i}>{tok.text}</span>
                      ),
                    )}
                  </div>
                )}
                {(activeMode === 'bilingual' || activeMode === 'translation') && (
                  <div className={`bs-sb-trans${!trans ? ' pending' : ''}`}>
                    {trans || (snapshot.strategy === 'ai' ? t('translating') : '')}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {!autoScroll && snapshot.activeCueIndex >= 0 && (
        <button
          type="button"
          className="bs-sb-jump"
          onClick={() => {
            setAutoScroll(true);
            activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }}
        >
          {t('backToCurrentCue')}
        </button>
      )}
    </aside>
  );
}
