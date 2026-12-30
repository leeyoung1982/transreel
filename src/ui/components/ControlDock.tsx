import type { SessionSnapshot } from '@/core/engine/controller';
import type { DisplayMode } from '@/types/subtitle';
import { getBrandIconUrl } from '@/adapters/transport';
import { useI18n } from '@/core/i18n/useI18n';
import { GearIcon } from './Icons';

interface Props {
  snapshot: SessionSnapshot;
  controlsVisible: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onSetEnabled: (enabled: boolean) => void;
  onSetDisplayMode: (mode: DisplayMode) => void;
  onToggleBlurOriginal: () => void;
  onToggleBlurTranslation: () => void;
  onSetStrategy: (strategy: 'native-dual' | 'ai') => void;
  onToggleSidebar: () => void;
  onToggleShowTimeline: () => void;
  onTranscribeMedia: () => void;
  onStopLiveAsr: () => void;
  onOpenOptions: () => void;
}

const MODE_KEYS: ReadonlyArray<[Exclude<DisplayMode, 'off'>, 'modeBilingual' | 'modeTranslation' | 'modeOriginal']> = [
  ['bilingual', 'modeBilingual'],
  ['translation', 'modeTranslation'],
  ['original', 'modeOriginal'],
];

function BrandIcon({ size, off }: { size: number; off?: boolean }) {
  const url = getBrandIconUrl();
  if (url) {
    return (
      <img
        className={`bs-brand-img${off ? ' off' : ''}`}
        src={url}
        width={size}
        height={size}
        alt="TransReel"
        draggable={false}
      />
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2.5" y="4.5" width="19" height="15" rx="4" stroke="currentColor" strokeWidth="1.9" />
      <rect x="6" y="9" width="12" height="2.4" rx="1.2" fill="currentColor" />
      <rect x="6" y="13.2" width="8.2" height="2.4" rx="1.2" fill="currentColor" opacity="0.78" />
    </svg>
  );
}

export function ControlDock({
  snapshot,
  controlsVisible,
  onToggleMenu,
  onCloseMenu,
  onSetEnabled,
  onSetDisplayMode,
  onToggleBlurOriginal,
  onToggleBlurTranslation,
  onSetStrategy,
  onToggleSidebar,
  onToggleShowTimeline,
  onTranscribeMedia,
  onStopLiveAsr,
  onOpenOptions,
}: Props) {
  const { t, formatZeroCost } = useI18n();
  const isEnabled = snapshot.displayMode !== 'off';
  const isYtShorts = snapshot.platform === 'youtube' && snapshot.compactLayout;
  const topCorner = snapshot.platform === 'x' || snapshot.compactLayout;
  const rightPx = topCorner ? 10 : 18;
  const showFab =
    !snapshot.nativeControlMounted &&
    (controlsVisible || snapshot.menuOpen || snapshot.transcribingMedia);
  const dotNeedsAttention =
    snapshot.transcribingMedia || (snapshot.canTranscribeMedia && snapshot.cues.length === 0);

  return (
    <>
      {showFab && (
        <button
          type="button"
          className={`bs-icon-fab${isEnabled ? ' on' : ' off'}${dotNeedsAttention ? ' pulse' : ''}${snapshot.menuOpen ? ' open' : ''}`}
          style={
            isYtShorts
              ? { top: 58, right: rightPx }
              : topCorner
                ? { top: 10, right: rightPx }
                : { bottom: 58, right: rightPx }
          }
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMenu();
          }}
          title={t('playerControlTitle')}
          aria-label={t('playerControlTitle')}
        >
          <BrandIcon size={24} off={!isEnabled} />
        </button>
      )}

      {snapshot.menuOpen && (
        <div
          className="bs-popover"
          style={
            isYtShorts
              ? { top: 58, right: rightPx }
              : topCorner
                ? { top: 48, right: rightPx }
                : { bottom: 66, right: rightPx }
          }
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bs-pop-head">
            <span className="bs-pop-brand">
              <BrandIcon size={20} off={!isEnabled} />
              <span>TransReel</span>
            </span>
            <button
              type="button"
              className="bs-pop-icon-btn"
              title={t('settings')}
              aria-label={t('settings')}
              onClick={() => {
                onCloseMenu();
                onOpenOptions();
              }}
            >
              <GearIcon size={15} />
            </button>
          </div>

          <div className={`bs-pop-master${isEnabled ? ' on' : ''}`}>
            <div>
              <div className="bs-pop-master-title">{isEnabled ? t('masterEnabled') : t('masterDisabled')}</div>
              <div className="bs-pop-hint">
                {isEnabled ? t('masterEnabledHint') : t('masterDisabledHint')}
              </div>
            </div>
            <button
              type="button"
              className="bs-pop-switch bs-pop-switch-lg"
              role="switch"
              aria-label={isEnabled ? t('turnOffAppAria') : t('turnOnAppAria')}
              aria-pressed={isEnabled}
              onClick={() => onSetEnabled(!isEnabled)}
            />
          </div>

          {snapshot.liveAsr?.active ? (
            <button
              type="button"
              className="bs-pop-cta"
              onClick={() => {
                onStopLiveAsr();
                onCloseMenu();
              }}
            >
              {t('stopAiSubtitles')}
            </button>
          ) : (
            snapshot.canTranscribeMedia && (
              <button
                type="button"
                className="bs-pop-cta"
                disabled={snapshot.transcribingMedia}
                onClick={() => {
                  onTranscribeMedia();
                  onCloseMenu();
                }}
              >
                {snapshot.transcribingMedia ? t('generatingSubtitles') : t('startAiSubtitles')}
              </button>
            )
          )}

          <div className={`bs-pop-block${!isEnabled ? ' bs-pop-dim' : ''}`}>
            <div className="bs-pop-label">{t('displayMode')}</div>
            <div className="bs-pop-seg">
              {MODE_KEYS.map(([mode, labelKey]) => (
                <button
                  key={mode}
                  type="button"
                  className={snapshot.displayMode === mode ? 'on' : ''}
                  onClick={() => onSetDisplayMode(mode)}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className={`bs-pop-row${!isEnabled ? ' bs-pop-dim' : ''}`}>
            <div>
              <div className="bs-pop-title">{t('blurOriginal')}</div>
              <div className="bs-pop-hint">{t('hoverToRevealKey', { key: 'E' })}</div>
            </div>
            <button
              type="button"
              className="bs-pop-switch"
              role="switch"
              aria-pressed={snapshot.blurOriginal}
              onClick={onToggleBlurOriginal}
            />
          </div>

          <div className={`bs-pop-row${!isEnabled ? ' bs-pop-dim' : ''}`}>
            <div>
              <div className="bs-pop-title">{t('blurTranslation')}</div>
              <div className="bs-pop-hint">{t('hoverToRevealKey', { key: 'R' })}</div>
            </div>
            <button
              type="button"
              className="bs-pop-switch"
              role="switch"
              aria-pressed={snapshot.blurTranslation}
              onClick={onToggleBlurTranslation}
            />
          </div>

          <div className={`bs-pop-row${!isEnabled ? ' bs-pop-dim' : ''}`}>
            <div>
              <div className="bs-pop-title">{t('sidebar')}</div>
              <div className="bs-pop-hint">{t('shortcutKey', { key: 'B' })}</div>
            </div>
            <button
              type="button"
              className="bs-pop-switch"
              role="switch"
              aria-pressed={snapshot.sidebarOpen && isEnabled}
              onClick={() => {
                if (!isEnabled) onSetEnabled(true);
                onToggleSidebar();
                onCloseMenu();
              }}
            />
          </div>

          {(snapshot.platform === 'netflix' || snapshot.platform === 'youtube') &&
            !snapshot.compactLayout && (
              <div className={`bs-pop-row${!isEnabled ? ' bs-pop-dim' : ''}`}>
                <div>
                  <div className="bs-pop-title">{t('timelineBar')}</div>
                  <div className="bs-pop-hint">{t('timelineBarHint')}</div>
                </div>
                <button
                  type="button"
                  className="bs-pop-switch"
                  role="switch"
                  aria-pressed={snapshot.showTimeline && isEnabled}
                  onClick={() => {
                    if (!isEnabled) onSetEnabled(true);
                    onToggleShowTimeline();
                  }}
                />
              </div>
            )}

          {snapshot.hasNativeTarget && (
            <div className={`bs-pop-block${!isEnabled ? ' bs-pop-dim' : ''}`} style={{ marginTop: 6 }}>
              <div className="bs-pop-label">{t('subtitleSource')}</div>
              <div className="bs-pop-seg">
                <button
                  type="button"
                  className={snapshot.strategy === 'native-dual' ? 'on' : ''}
                  onClick={() => onSetStrategy('native-dual')}
                >
                  {t('officialZeroCost', { cost: formatZeroCost() })}
                </button>
                <button
                  type="button"
                  className={snapshot.strategy === 'ai' ? 'on' : ''}
                  onClick={() => onSetStrategy('ai')}
                >
                  {t('aiShort')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
