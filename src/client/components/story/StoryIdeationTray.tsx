import {
  ArrowRight,
  Check,
  ExternalLink,
  Film,
  Link2,
  Plug,
  RefreshCw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import React from 'react';
import type {
  AspectRatio,
  GeminiBridgeStatus,
  StoryIdeationMode,
  StoryIdeationResult,
  StoryPitchOption,
} from '../../../shared/types';
import { useI18n } from '../../i18n';
import { getDisplayFilmStockLabel } from './storyHelpers';

export interface StoryIdeationTrayProps {
  premiseText: string;
  bridgeStatus: GeminiBridgeStatus | null;
  busyMode: StoryIdeationMode | null;
  result: StoryIdeationResult | null;
  selectedPitchId: string | null;
  inheritedConversationUrl?: string;
  /** When set (existing project), pitch cards display the project's locked aspect ratio and omit direct overwrite-launch. */
  lockedAspectRatio?: AspectRatio;
  allowDirectShoot?: boolean;
  disabled?: boolean;
  onRunIdeation: (mode: StoryIdeationMode, refresh?: boolean) => void;
  onApplyPitch: (pitch: StoryPitchOption) => void;
  onStartFromPitch?: (pitch: StoryPitchOption) => void;
  onDismissResult: () => void;
  onClearInheritedChat: () => void;
  onOpenBridgeModal?: () => void;
  onOpenGeminiTab?: (url?: string) => void;
}

export const GeminiBridgePill: React.FC<{
  bridgeStatus: GeminiBridgeStatus | null;
  conversationUrl?: string;
  onOpenBridgeModal?: () => void;
  onOpenGeminiTab?: (url?: string) => void;
}> = ({ bridgeStatus, conversationUrl, onOpenBridgeModal, onOpenGeminiTab }) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const connected = Boolean(bridgeStatus?.connected);
  const loggedIn = Boolean(bridgeStatus?.geminiLoggedIn);

  if (connected && loggedIn) {
    return (
      <button
        type="button"
        className="sc-ideate-bridge-pill sc-ideate-bridge-pill--live"
        title={
          conversationUrl
            ? isZh
              ? '网页 Gemini 已实时直连（零 API Key），点击打开当前构想对话'
              : 'Gemini Web connected — click to open current brainstorm chat'
            : isZh
              ? '网页 Gemini 已实时直连（零 API Key），点击打开空白新对话'
              : 'Gemini Web connected — click to open a fresh Gemini chat'
        }
        onClick={() => {
          if (onOpenGeminiTab) {
            onOpenGeminiTab(conversationUrl || 'https://gemini.google.com/app');
          } else {
            onOpenBridgeModal?.();
          }
        }}
      >
        <span className="sc-ideate-bridge-pill__dot" aria-hidden="true" />
        <span>{isZh ? 'Gemini 网页直连' : 'Gemini Web Live'}</span>
        <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
      </button>
    );
  }

  if (connected && !loggedIn) {
    return (
      <button
        type="button"
        className="sc-ideate-bridge-pill sc-ideate-bridge-pill--warn"
        title={
          isZh
            ? '浏览器扩展已在线，请先在浏览器打开并登录 gemini.google.com'
            : 'Extension connected — sign in to gemini.google.com'
        }
        onClick={() => {
          if (onOpenGeminiTab) {
            onOpenGeminiTab('https://gemini.google.com/app');
          } else {
            onOpenBridgeModal?.();
          }
        }}
      >
        <span className="sc-ideate-bridge-pill__dot" aria-hidden="true" />
        <span>{isZh ? '去登录网页 Gemini' : 'Sign in to Gemini'}</span>
        <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      className="sc-ideate-bridge-pill"
      title={
        isZh
          ? '10 秒加载 Chrome/Edge 桥接扩展，免付费 API Key 直连网页 Gemini'
          : 'Connect Chrome/Edge extension for zero-API-key Gemini Web'
      }
      onClick={onOpenBridgeModal}
    >
      <Plug size={12} strokeWidth={1.85} aria-hidden="true" />
      <span>{isZh ? '连接网页 Gemini（免 Key）' : 'Connect Gemini Web'}</span>
    </button>
  );
};

export const StoryIdeationTray: React.FC<StoryIdeationTrayProps> = ({
  premiseText,
  bridgeStatus,
  busyMode,
  result,
  selectedPitchId,
  inheritedConversationUrl,
  lockedAspectRatio,
  allowDirectShoot = true,
  disabled = false,
  onRunIdeation,
  onApplyPitch,
  onStartFromPitch,
  onDismissResult,
  onClearInheritedChat,
  onOpenGeminiTab,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const hasSeed = premiseText.trim().length > 0;
  const isBusy = busyMode !== null;
  const geminiLive = Boolean(bridgeStatus?.connected && bridgeStatus?.geminiLoggedIn);

  const busyStatusText =
    busyMode === 'polish'
      ? isZh
        ? geminiLive
          ? '正在让网页 Gemini 提炼可拍故事梗概…'
          : '正在整理故事梗概…'
        : 'Polishing story pitch…'
      : busyMode === 'surprise'
        ? isZh
          ? geminiLive
            ? '正在让网页 Gemini 构思 3 个电影级灵感…'
            : '正在准备 3 个灵感方向…'
          : 'Brainstorming 3 cinematic sparks…'
        : isZh
          ? geminiLive
            ? '正在让网页 Gemini 扩写 3 个差异化故事方向…'
            : '正在生成 3 个故事方向…'
          : 'Expanding 3 story directions…';

  const canLoadMore = Boolean(
    result &&
      result.mode !== 'polish' &&
      (result.source === 'gemini_web' || result.hasMoreOffline !== false),
  );

  return (
    <div className="sc-ideate-tray">
      {/* Compact Porcelain Ideation Trigger Row */}
      <div className="sc-ideate-bar">
        <div className="sc-ideate-bar__actions">
          {!hasSeed ? (
            <button
              type="button"
              className="sc-ideate-chip sc-ideate-chip--accent"
              disabled={disabled || isBusy}
              onClick={() => onRunIdeation('surprise')}
            >
              {busyMode === 'surprise' ? (
                <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
              )}
              <span>
                {isZh
                  ? geminiLive
                    ? '让 Gemini 给我 3 个电影灵感'
                    : '给我 3 个电影级灵感'
                  : '3 Cinematic Sparks'}
              </span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className="sc-ideate-chip sc-ideate-chip--accent"
                disabled={disabled || isBusy}
                onClick={() => onRunIdeation('expand_3')}
              >
                {busyMode === 'expand_3' ? (
                  <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>
                  {isZh
                    ? geminiLive
                      ? '让 Gemini 扩写 3 个方向'
                      : '扩写 3 个脑洞方向'
                    : 'Expand 3 Directions'}
                </span>
              </button>

              <button
                type="button"
                className="sc-ideate-chip"
                disabled={disabled || isBusy}
                onClick={() => onRunIdeation('polish')}
              >
                {busyMode === 'polish' ? (
                  <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
                ) : (
                  <Wand2 size={13} strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>{isZh ? '提炼成可拍梗概' : 'Polish into Pitch'}</span>
              </button>
            </>
          )}
        </div>

        <div className="sc-ideate-bar__meta">
          {inheritedConversationUrl ? (
            <span className="sc-ideate-context-pill">
              <Link2 size={12} strokeWidth={1.85} aria-hidden="true" />
              <button
                type="button"
                className="sc-ideate-context-pill__link"
                onClick={() => onOpenGeminiTab?.(inheritedConversationUrl)}
                title={isZh ? '打开这条构想对话' : 'Open Gemini brainstorm thread'}
              >
                {isZh ? '将延续当前 Gemini 对话记忆' : 'Inheriting Gemini chat context'}
              </button>
              <button
                type="button"
                className="sc-ideate-context-pill__clear"
                aria-label={isZh ? '取消延续旧对话' : 'Clear inherited chat'}
                title={isZh ? '改为新开对话，不延续当前构想上下文' : 'Start fresh chat instead'}
                onClick={onClearInheritedChat}
              >
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>
      </div>

      {/* Loading Shimmer State */}
      {isBusy ? (
        <div className="sc-ideate-loading" role="status" aria-live="polite">
          <div className="sc-ideate-loading__head">
            <RefreshCw size={14} className="sc-icon-spin" aria-hidden="true" />
            <span>{busyStatusText}</span>
          </div>
          <div
            className={`sc-pitch-grid${busyMode === 'polish' ? ' sc-pitch-grid--single' : ''}`}
            aria-hidden="true"
          >
            {(busyMode === 'polish' ? [0] : [0, 1, 2]).map((idx) => (
              <div key={idx} className="sc-pitch-skeleton">
                <div className="sc-pitch-skeleton__bar sc-pitch-skeleton__bar--sm" />
                <div className="sc-pitch-skeleton__bar sc-pitch-skeleton__bar--title" />
                <div className="sc-pitch-skeleton__bar" />
                <div className="sc-pitch-skeleton__bar sc-pitch-skeleton__bar--mid" />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Exhausted Offline Pool Notice */}
      {!isBusy && result && result.options.length === 0 && result.note ? (
        <div className="sc-ideate-results pop-surface" role="status" aria-live="polite">
          <div className="sc-ideate-results__head">
            <span className="sc-ideate-results__note">{result.note}</span>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={onDismissResult}
            >
              <X size={13} strokeWidth={1.85} aria-hidden="true" />
              <span>{isZh ? '收起' : 'Hide'}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Porcelain Story Pitch Cards */}
      {!isBusy && result && result.options.length > 0 ? (
        <section
          className="sc-ideate-results pop-surface"
          aria-label={isZh ? '故事方向选稿区' : 'Story Pitch Options'}
        >
          <div className="sc-ideate-results__head">
            <div className="sc-ideate-results__title-row">
              <span
                className={`sc-badge${
                  result.source === 'gemini_web' ? ' sc-badge--tier1' : ''
                }`}
              >
                <Sparkles size={11} strokeWidth={1.85} aria-hidden="true" />
                <span>
                  {result.source === 'gemini_web'
                    ? isZh
                      ? '网页 Gemini 实时构思'
                      : 'Live from Gemini Web'
                    : isZh
                      ? '本地灵感样板'
                      : 'Local Starter Pitches'}
                </span>
              </span>
              <span className="sc-ideate-results__note">
                {result.note
                  ? result.note
                  : allowDirectShoot
                    ? isZh
                      ? '点选任意方向填入微调，或直接从卡片快速开拍'
                      : 'Pick a direction to refine, or jump straight into production'
                    : isZh
                      ? '点选方向填入故事草稿，确认后再点右下角重建本集拍摄计划'
                      : 'Select a direction to fill the draft before rebuilding this episode'}
              </span>
            </div>

            <div className="sc-ideate-results__controls">
              {canLoadMore ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  disabled={disabled || isBusy}
                  onClick={() => onRunIdeation(result.mode, true)}
                >
                  <RefreshCw size={12} strokeWidth={1.85} aria-hidden="true" />
                  <span>{isZh ? '换一批' : 'More ideas'}</span>
                </button>
              ) : null}
              <button
                type="button"
                className="sc-btn sc-btn--ghost sc-btn--sm"
                onClick={onDismissResult}
                aria-label={isZh ? '收起选稿卡' : 'Dismiss pitches'}
              >
                <X size={13} strokeWidth={1.85} aria-hidden="true" />
                <span>{isZh ? '收起' : 'Hide'}</span>
              </button>
            </div>
          </div>

          <div
            className={`sc-pitch-grid${
              result.options.length === 1 ? ' sc-pitch-grid--single' : ''
            }`}
          >
            {result.options.map((pitch) => {
              const isSelected = selectedPitchId === pitch.id;
              const stockLabel = getDisplayFilmStockLabel(pitch.filmStockPrompt, isZh);
              const displayAspect = lockedAspectRatio ?? pitch.aspectRatio;
              return (
                <article
                  key={pitch.id}
                  className={`sc-pitch-card${isSelected ? ' sc-pitch-card--selected' : ''}`}
                >
                  <div className="sc-pitch-card__top">
                    <span className="sc-pitch-card__genre">{pitch.genre}</span>
                    <span className="sc-pitch-card__spec sc-code-id">
                      {displayAspect}
                      {lockedAspectRatio ? (isZh ? ' (锁)' : ' (lock)') : ''} · {pitch.shotCount}
                      {isZh ? ' 镜' : ' shots'}
                    </span>
                  </div>

                  <h3 className="sc-pitch-card__title">《{pitch.title}》</h3>

                  {pitch.hook ? (
                    <p className="sc-pitch-card__hook">
                      <strong>{isZh ? '3 秒钩子：' : 'Hook: '}</strong>
                      {pitch.hook}
                    </p>
                  ) : null}

                  <p className="sc-pitch-card__premise">{pitch.premise}</p>

                  {pitch.twist ? (
                    <div className="sc-pitch-card__twist">
                      <span className="sc-pitch-card__twist-label">
                        {isZh ? '核心反转' : 'Twist'}
                      </span>
                      <span>{pitch.twist}</span>
                    </div>
                  ) : null}

                  <div className="sc-pitch-card__stock" title={pitch.filmStockPrompt}>
                    <Film size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{stockLabel}</span>
                  </div>

                  <div className="sc-pitch-card__footer">
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm${
                        isSelected ? ' sc-btn--success' : ''
                      }`}
                      disabled={disabled || isBusy}
                      onClick={() => onApplyPitch(pitch)}
                    >
                      {isSelected ? (
                        <>
                          <Check size={13} strokeWidth={2} aria-hidden="true" />
                          <span>{isZh ? '已填入草稿' : 'Applied'}</span>
                        </>
                      ) : (
                        <span>{isZh ? '填入微调' : 'Use Draft'}</span>
                      )}
                    </button>

                    {allowDirectShoot && onStartFromPitch ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--ghost sc-btn--sm sc-pitch-card__quick-shoot"
                        disabled={disabled || isBusy}
                        onClick={() => onStartFromPitch(pitch)}
                      >
                        <span>{isZh ? '直接开拍' : 'Shoot'}</span>
                        <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
};
