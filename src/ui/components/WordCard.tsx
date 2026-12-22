import type { WordLookupState } from '@/types/subtitle';
import { useI18n } from '@/core/i18n/useI18n';

interface Props {
  lookup: WordLookupState;
  onClose: () => void;
}

export function WordCard({ lookup, onClose }: Props) {
  const { t, formatCost } = useI18n();
  const cardW = 280;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(12, Math.min(vw - cardW - 12, lookup.anchorRect.left));
  const preferTop = lookup.anchorRect.top > 180;
  const style: React.CSSProperties = preferTop
    ? { left, bottom: Math.max(12, vh - lookup.anchorRect.top + 10) }
    : { left, top: Math.min(vh - 150, lookup.anchorRect.bottom + 10) };

  const footParts: string[] = [];
  if (lookup.modelLabel) {
    footParts.push(
      lookup.used === 'fallback' ? `${lookup.modelLabel} · ${t('fallbackBadge')}` : lookup.modelLabel,
    );
  }
  if (lookup.cached) footParts.push(t('cached'));
  else if (typeof lookup.ms === 'number') footParts.push(`${lookup.ms}ms`);
  if (typeof lookup.costCny === 'number' && !lookup.cached) {
    footParts.push(formatCost(lookup.costCny, 5));
  }

  return (
    <div className="bs-word-card" style={style} onClick={(e) => e.stopPropagation()}>
      <div className="bs-wc-head">
        <span className="bs-wc-word">{lookup.word}</span>
        <button type="button" className="bs-wc-close" onClick={onClose} aria-label={t('close')}>
          ×
        </button>
      </div>
      {lookup.error ? (
        <div className="bs-wc-err">{lookup.error}</div>
      ) : (
        <div className="bs-wc-body">{lookup.text || (lookup.loading ? t('loading') : '')}</div>
      )}
      {footParts.length > 0 && (
        <div className="bs-wc-foot">
          <span>{footParts.join(' · ')}</span>
          <span>{t('escClose')}</span>
        </div>
      )}
    </div>
  );
}
