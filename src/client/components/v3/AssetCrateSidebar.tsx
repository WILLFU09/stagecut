import {
  Box,
  CheckCircle2,
  Clapperboard,
  Film,
  MapPin,
  Package,
  Search,
  Sparkles,
  Users,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import type { Stage180Evaluation } from '../../../shared/continuityMath';
import type {
  ActiveSlotLease,
  CharacterAsset,
  CharacterVariant,
  LocationAsset,
  PropAsset,
  SeriesBible,
  ShotItem,
  Storyboard,
} from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useI18n } from '../../i18n';
import { useImageZoom } from '../ImageZoomLightbox';
import {
  formatCameraPresetShort,
  formatShotCode,
  getActiveShotMedia,
  isCharacterCastReady,
  type ActiveSlotFocusTarget,
} from './v3Helpers';

export interface AssetCrateSidebarProps {
  projectId: string;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  mode: 'assets' | 'shots';
  selectedShotId: string | null;
  activeLease: ActiveSlotLease | null;
  shotSafetyMap: ReadonlyMap<string, Stage180Evaluation>;
  onChangeMode: (mode: 'assets' | 'shots') => void;
  onSelectShot: (shotId: string) => void;
  onFocusSlot: (target: ActiveSlotFocusTarget) => void;
  onOpenBibleEditor: () => void;
}

export const AssetCrateSidebar: React.FC<AssetCrateSidebarProps> = ({
  projectId,
  bible,
  storyboard,
  mode,
  selectedShotId,
  activeLease,
  shotSafetyMap,
  onChangeMode,
  onSelectShot,
  onFocusSlot,
  onOpenBibleEditor,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const { openSingleImage } = useImageZoom();
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();

  const filteredCharacters = useMemo(() => {
    if (!q) return bible.characters;
    return bible.characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.role ?? '').toLowerCase().includes(q) ||
        c.variants.some((v) => v.name.toLowerCase().includes(q)),
    );
  }, [bible.characters, q]);

  const filteredLocations = useMemo(() => {
    if (!q) return bible.locations;
    return bible.locations.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.lightingMood.toLowerCase().includes(q) ||
        l.compassNotes.toLowerCase().includes(q),
    );
  }, [bible.locations, q]);

  const filteredProps = useMemo(() => {
    if (!q) return bible.props;
    return bible.props.filter(
      (p) =>
        p.name.toLowerCase().includes(q) || p.anchorPrompt.toLowerCase().includes(q),
    );
  }, [bible.props, q]);

  const totalAssets = bible.characters.length + bible.locations.length + bible.props.length;
  const shots = storyboard?.shots ?? [];
  const sceneTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const sc of storyboard?.scenes ?? []) {
      map.set(sc.id, sc.title || sc.id);
    }
    return map;
  }, [storyboard]);

  const isLeasedCharacter = (char: CharacterAsset, variant?: CharacterVariant): boolean => {
    if (!activeLease) return false;
    if (variant) {
      return (
        activeLease.targetRole === 'character_grid' &&
        activeLease.targetEntityId === char.id &&
        activeLease.variantId === variant.id
      );
    }
    return (
      activeLease.targetRole === 'character_master' && activeLease.targetEntityId === char.id
    );
  };

  const isLeasedLocation = (loc: LocationAsset): boolean =>
    Boolean(
      activeLease &&
        activeLease.targetRole === 'location_master' &&
        activeLease.targetEntityId === loc.id,
    );

  const isLeasedProp = (prop: PropAsset): boolean =>
    Boolean(
      activeLease &&
        activeLease.targetRole === 'prop_master' &&
        activeLease.targetEntityId === prop.id,
    );

  return (
    <aside
      className="sc-v3-rail sc-v3-rail--left"
      aria-label={mode === 'assets' ? (isZh ? '剧组资产箱' : 'Cast & Sets') : (isZh ? '镜头列表' : 'Shot List')}
    >
      <div className="sc-v3-rail__head">
        <div className="sc-v3-rail__tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'assets'}
            className={`sc-v3-rail__tab${mode === 'assets' ? ' is-active' : ''}`}
            onClick={() => onChangeMode('assets')}
            title={isZh ? '剧组资产箱（演员 / 场景 / 道具）' : 'Cast, Sets & Props'}
          >
            <Users size={12} strokeWidth={1.85} aria-hidden="true" />
            <span>{isZh ? '资产箱' : 'Cast'}</span>
            <span className="sc-v3-count sc-tabular">{totalAssets}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'shots'}
            className={`sc-v3-rail__tab${mode === 'shots' ? ' is-active' : ''}`}
            onClick={() => onChangeMode('shots')}
            title={isZh ? '镜头列表' : 'Shot List'}
          >
            <Film size={12} strokeWidth={1.85} aria-hidden="true" />
            <span>{isZh ? '镜头' : 'Shots'}</span>
            <span className="sc-v3-count sc-tabular">{shots.length}</span>
          </button>
        </div>

        {mode === 'assets' ? (
          <button
            type="button"
            className="sc-v3-mini-link"
            onClick={onOpenBibleEditor}
            title={isZh ? '进入定妆布景编辑完整母版' : 'Edit full Series Bible'}
          >
            {isZh ? '编辑' : 'Edit'}
          </button>
        ) : null}
      </div>

      {mode === 'assets' ? (
        <>
          {totalAssets > 4 ? (
            <label className="sc-v3-search">
              <Search size={13} strokeWidth={1.8} aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isZh ? '筛选角色、场地或道具…' : 'Filter cast, sets, props…'}
              />
            </label>
          ) : null}

          <div className="sc-v3-rail__scroll">
            {totalAssets === 0 ? (
              <div className="sc-v3-empty-card">
                <Sparkles size={18} strokeWidth={1.7} aria-hidden="true" />
                <strong>{isZh ? '尚未建立剧组母版' : 'No Cast & Sets yet'}</strong>
                <p>
                  {isZh
                    ? '先在「① 定妆布景」确定演员正脸、2×2 四视图与场地概念图，后续出图自动锁定连戏。'
                    : 'Set up characters, 2x2 sheets, and locations in Gate 1 to lock continuity.'}
                </p>
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-btn--sm"
                  onClick={onOpenBibleEditor}
                >
                  {isZh ? '前往定妆布景' : 'Open Cast & Sets'}
                </button>
              </div>
            ) : (
              <>
                {/* Characters */}
                {filteredCharacters.length > 0 ? (
                  <section className="sc-v3-crate-group">
                    <div className="sc-v3-crate-group__title">
                      <span>{isZh ? '演员与四视图' : 'Cast & 2×2'}</span>
                      <span className="sc-tabular">{filteredCharacters.length}</span>
                    </div>

                    {filteredCharacters.map((char) => {
                      const masterUrl = toMediaUrl(projectId, char.masterImage);
                      const primaryVariant =
                        char.variants.find((v) => Boolean(v.gridImage2x2)) ?? char.variants[0];
                      const gridUrl = toMediaUrl(projectId, primaryVariant?.gridImage2x2);
                      const ready = isCharacterCastReady(char);
                      const masterLeased = isLeasedCharacter(char);
                      const variantLeased = primaryVariant
                        ? isLeasedCharacter(char, primaryVariant)
                        : false;

                      return (
                        <article
                          key={char.id}
                          className={`sc-v3-cast-card${masterLeased || variantLeased ? ' is-leased' : ''}`}
                        >
                          <div className="sc-v3-cast-card__head">
                            <span
                              className="sc-v3-color-dot"
                              style={{ backgroundColor: char.mannequinColor || '#38bdf8' }}
                              aria-hidden="true"
                            />
                            <strong className="sc-v3-cast-card__name">{char.name}</strong>
                            {char.role ? (
                              <span className="sc-v3-cast-card__role">{char.role}</span>
                            ) : null}
                            {ready ? (
                              <CheckCircle2
                                size={13}
                                strokeWidth={2}
                                className="sc-v3-ok-icon"
                                aria-label={isZh ? '已定妆' : 'Ready'}
                              />
                            ) : null}
                          </div>

                          <div className="sc-v3-cast-card__media">
                            <button
                              type="button"
                              className={`sc-v3-cast-master${masterLeased ? ' is-slot-active' : ''}`}
                              onClick={() => onFocusSlot({ kind: 'character_master', character: char })}
                              onDoubleClick={() => {
                                if (masterUrl) {
                                  openSingleImage({
                                    url: masterUrl,
                                    title: `${char.name} · ${isZh ? '定妆主图' : 'Master'}`,
                                  });
                                }
                              }}
                              title={
                                isZh
                                  ? '单击锁定为 Flow 自动接片槽（主图）；双击查看大图'
                                  : 'Click to lock Flow Auto-Catch slot (Master); double-click to zoom'
                              }
                            >
                              {masterUrl ? (
                                <img src={masterUrl} alt={char.name} loading="lazy" />
                              ) : (
                                <span className="sc-v3-media-placeholder">
                                  {isZh ? '待主图' : 'Master'}
                                </span>
                              )}
                              <span className="sc-v3-corner-tag">{isZh ? '主图' : 'M'}</span>
                            </button>

                            <button
                              type="button"
                              className={`sc-v3-cast-grid${variantLeased ? ' is-slot-active' : ''}`}
                              onClick={() => {
                                if (primaryVariant) {
                                  onFocusSlot({
                                    kind: 'character_grid',
                                    character: char,
                                    variant: primaryVariant,
                                  });
                                } else {
                                  onFocusSlot({ kind: 'character_master', character: char });
                                }
                              }}
                              onDoubleClick={() => {
                                if (gridUrl) {
                                  openSingleImage({
                                    url: gridUrl,
                                    title: `${char.name} · ${primaryVariant?.name ?? '2×2'}`,
                                  });
                                }
                              }}
                              title={
                                isZh
                                  ? '单击锁定为 Flow 2×2 四视图接片槽；双击查看大图'
                                  : 'Click to lock Flow Auto-Catch 2x2 slot; double-click to zoom'
                              }
                            >
                              {gridUrl ? (
                                <div className="sc-v3-mini-2x2" aria-hidden="true">
                                  <img src={gridUrl} alt={`${char.name} 2x2`} loading="lazy" />
                                  <span className="sc-v3-mini-2x2__cross" />
                                </div>
                              ) : (
                                <div className="sc-v3-mini-2x2 sc-v3-mini-2x2--empty">
                                  <span />
                                  <span />
                                  <span />
                                  <span />
                                </div>
                              )}
                              <span className="sc-v3-corner-tag">2×2</span>
                            </button>
                          </div>

                          {char.variants.length > 1 ? (
                            <div className="sc-v3-variant-chips">
                              {char.variants.map((variant) => {
                                const leased = isLeasedCharacter(char, variant);
                                return (
                                  <button
                                    key={variant.id}
                                    type="button"
                                    className={`sc-v3-chip${leased ? ' is-active' : ''}${variant.gridImage2x2 ? ' is-ready' : ''}`}
                                    onClick={() =>
                                      onFocusSlot({
                                        kind: 'character_grid',
                                        character: char,
                                        variant,
                                      })
                                    }
                                    title={variant.wardrobePrompt || variant.name}
                                  >
                                    {variant.name}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}

                          <div className="sc-v3-cast-card__foot">
                            <span>
                              {ready
                                ? isZh
                                  ? '骨相与四视图已锁定'
                                  : 'Bone & 2×2 locked'
                                : isZh
                                  ? '点击图块锁定自动接片'
                                  : 'Click slot to catch from Flow'}
                            </span>
                          </div>
                        </article>
                      );
                    })}
                  </section>
                ) : null}

                {/* Locations */}
                {filteredLocations.length > 0 ? (
                  <section className="sc-v3-crate-group">
                    <div className="sc-v3-crate-group__title">
                      <span>
                        <MapPin size={12} strokeWidth={1.8} aria-hidden="true" />{' '}
                        {isZh ? '拍摄场地' : 'Locations'}
                      </span>
                      <span className="sc-tabular">{filteredLocations.length}</span>
                    </div>

                    {filteredLocations.map((loc) => {
                      const imgUrl = toMediaUrl(projectId, loc.conceptImage);
                      const leased = isLeasedLocation(loc);
                      return (
                        <button
                          key={loc.id}
                          type="button"
                          className={`sc-v3-loc-card${leased ? ' is-leased' : ''}`}
                          onClick={() => onFocusSlot({ kind: 'location_master', location: loc })}
                          onDoubleClick={() => {
                            if (imgUrl) {
                              openSingleImage({ url: imgUrl, title: loc.name });
                            }
                          }}
                          title={
                            isZh
                              ? `${loc.name} · 单击锁定场地接片槽`
                              : `${loc.name} · Click to lock Flow Auto-Catch`
                          }
                        >
                          <div className="sc-v3-loc-card__thumb">
                            {imgUrl ? (
                              <img src={imgUrl} alt={loc.name} loading="lazy" />
                            ) : (
                              <span className="sc-v3-media-placeholder">
                                {isZh ? '待概念图' : 'No concept'}
                              </span>
                            )}
                            <span className="sc-v3-corner-tag sc-v3-corner-tag--left">
                              <Box size={10} strokeWidth={2} aria-hidden="true" /> 3D
                            </span>
                          </div>
                          <div className="sc-v3-loc-card__meta">
                            <strong>{loc.name}</strong>
                            <span>{loc.lightingMood || loc.roomPreset}</span>
                          </div>
                        </button>
                      );
                    })}
                  </section>
                ) : null}

                {/* Hero Props */}
                {filteredProps.length > 0 ? (
                  <section className="sc-v3-crate-group">
                    <div className="sc-v3-crate-group__title">
                      <span>
                        <Package size={12} strokeWidth={1.8} aria-hidden="true" />{' '}
                        {isZh ? '核心道具 Props' : 'Props'}
                      </span>
                      <span className="sc-tabular">{filteredProps.length}</span>
                    </div>

                    <div className="sc-v3-props-grid">
                      {filteredProps.map((prop) => {
                        const imgUrl = toMediaUrl(projectId, prop.referenceImage);
                        const leased = isLeasedProp(prop);
                        return (
                          <button
                            key={prop.id}
                            type="button"
                            className={`sc-v3-prop-card${leased ? ' is-leased' : ''}`}
                            onClick={() => onFocusSlot({ kind: 'prop_master', prop })}
                            onDoubleClick={() => {
                              if (imgUrl) {
                                openSingleImage({ url: imgUrl, title: prop.name });
                              }
                            }}
                            title={prop.anchorPrompt || prop.name}
                          >
                            <div className="sc-v3-prop-card__thumb">
                              {imgUrl ? (
                                <img src={imgUrl} alt={prop.name} loading="lazy" />
                              ) : (
                                <span className="sc-v3-media-placeholder">
                                  <Package size={14} strokeWidth={1.6} aria-hidden="true" />
                                </span>
                              )}
                            </div>
                            <span className="sc-v3-prop-card__name">{prop.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        </>
      ) : (
        /* Compact Shot List Rail (for Dual-Screen Monitor mode) */
        <div className="sc-v3-rail__scroll">
          {shots.length === 0 ? (
            <div className="sc-v3-empty-card">
              <Clapperboard size={18} strokeWidth={1.7} aria-hidden="true" />
              <strong>{isZh ? '暂无分镜镜头' : 'No shots yet'}</strong>
              <p>
                {isZh
                  ? '在「分镜看台」或「剧情导引」添加镜头后即可逐镜预演与审片。'
                  : 'Create shots in Storyboard or Story Studio to inspect them here.'}
              </p>
            </div>
          ) : (
            <div className="sc-v3-shot-list" role="listbox" aria-label={isZh ? '分镜列表' : 'Shots'}>
              {shots.map((shot: ShotItem) => {
                const isSelected = shot.id === selectedShotId;
                const { activeVideo, activeKeyframeA } = getActiveShotMedia(shot);
                const thumbUrl = toMediaUrl(projectId, activeKeyframeA?.path ?? shot.blockoutAPath);
                const safety = shotSafetyMap.get(shot.id);
                const sceneName = sceneTitleById.get(shot.sceneId) ?? shot.sceneId;

                return (
                  <button
                    key={shot.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`sc-v3-shot-row${isSelected ? ' is-selected' : ''}`}
                    onClick={() => onSelectShot(shot.id)}
                  >
                    <div className="sc-v3-shot-row__thumb">
                      {thumbUrl ? (
                        <img src={thumbUrl} alt={formatShotCode(shot.index)} loading="lazy" />
                      ) : activeVideo ? (
                        <span className="sc-v3-media-placeholder">MP4</span>
                      ) : (
                        <span className="sc-v3-media-placeholder">#{shot.index}</span>
                      )}
                    </div>

                    <div className="sc-v3-shot-row__body">
                      <div className="sc-v3-shot-row__top">
                        <strong>{formatShotCode(shot.index)}</strong>
                        <span className="sc-v3-shot-row__dur sc-tabular">
                          {shot.durationSec.toFixed(1)}s
                        </span>
                      </div>
                      <div className="sc-v3-shot-row__sub">
                        <span>
                          {shot.focalLengthMm}mm · {formatCameraPresetShort(shot.cameraPreset)}
                        </span>
                        <span className="sc-v3-shot-row__scene">{sceneName}</span>
                      </div>
                    </div>

                    <div className="sc-v3-shot-row__badges">
                      {shot.dailiesStatus === 'passed' ? (
                        <span
                          className="sc-v3-status-dot sc-v3-status-dot--ok"
                          title={isZh ? '已过审定稿' : 'Passed'}
                        >
                          <CheckCircle2 size={13} strokeWidth={2} aria-hidden="true" />
                        </span>
                      ) : shot.dailiesStatus === 'retake_requested' ? (
                        <span
                          className="sc-v3-status-dot sc-v3-status-dot--warn"
                          title={shot.retakeNote || (isZh ? '标记局部重拍' : 'Retake requested')}
                        >
                          <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                        </span>
                      ) : null}
                      {safety && !safety.safe ? (
                        <span
                          className="sc-v3-status-dot sc-v3-status-dot--danger"
                          title={isZh ? safety.summaryZh : safety.summaryEn}
                        >
                          <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
