import {
  Check,
  Edit3,
  Image as ImageIcon,
  Layers,
  MapPin,
  Package,
  Plus,
  Sparkles,
  Upload,
  User,
} from 'lucide-react';
import React, { useState } from 'react';
import {
  EDGE_TTS_VOICE_OPTIONS,
  PROP_CATEGORY_OPTIONS,
  ROOM_PRESETS,
  STUDIO_DIRS,
} from '../../shared/presets';
import type {
  AspectRatio,
  AssetGenerationStatus,
  CharacterAsset,
  CharacterVariant,
  LocationAsset,
  PropAsset,
  PropCategory,
  RoomPresetId,
  SeriesBible,
} from '../../shared/types';
import { toMediaUrl, uploadAssetApi, type EnqueueTaskDraft } from '../api';
import { useI18n } from '../i18n';
import { ConfirmDangerButton } from './ConfirmDangerButton';
import { useImageZoom } from './ImageZoomLightbox';
import { ModalDialog } from './ModalDialog';

export interface SeriesBibleViewProps {
  projectId: string;
  aspectRatio: AspectRatio;
  stylePrompt: string;
  bible: SeriesBible;
  onSaveBible: (nextBible: SeriesBible) => Promise<void>;
  onEnqueueTask: (draft: EnqueueTaskDraft) => Promise<void>;
  onNotify: (msg: string) => void;
}

type BibleFilter = 'all' | 'characters' | 'locations' | 'props';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const SeriesBibleView: React.FC<SeriesBibleViewProps> = ({
  projectId,
  aspectRatio,
  stylePrompt,
  bible,
  onSaveBible,
  onEnqueueTask,
  onNotify,
}) => {
  const { lang, t } = useI18n();
  const isZh = lang === 'zh';
  const [filter, setFilter] = useState<BibleFilter>('all');

  // Inline feedback flash state for queued / uploaded buttons (UX Rule 5)
  const [flashKey, setFlashKey] = useState<string>('');
  const triggerFlash = (key: string): void => {
    setFlashKey(key);
    window.setTimeout(() => {
      setFlashKey((prev) => (prev === key ? '' : prev));
    }, 2000);
  };

  const { openSingleImage } = useImageZoom();

  // Character modal state
  const [editingChar, setEditingChar] = useState<CharacterAsset | null>(null);
  const [isNewChar, setIsNewChar] = useState(false);

  // Variant modal state
  const [variantModal, setVariantModal] = useState<{
    characterId: string;
    variant: CharacterVariant;
    isNew: boolean;
  } | null>(null);

  // Location modal state
  const [editingLoc, setEditingLoc] = useState<LocationAsset | null>(null);
  const [isNewLoc, setIsNewLoc] = useState(false);

  // Prop modal state
  const [editingProp, setEditingProp] = useState<PropAsset | null>(null);
  const [isNewProp, setIsNewProp] = useState(false);

  const renderStatusBadge = (status?: AssetGenerationStatus): React.ReactNode => {
    if (status === 'ready') {
      return <span className="sc-badge sc-badge--ready">{t('statusReady')}</span>;
    }
    if (status === 'queued') {
      return <span className="sc-badge sc-badge--queued">{t('statusQueued')}</span>;
    }
    return <span className="sc-badge">{t('statusDraft')}</span>;
  };

  // ==========================================================================
  // Character & Variant Handlers
  // ==========================================================================

  const openCreateCharacter = (): void => {
    const charId = makeId('char');
    setIsNewChar(true);
    setEditingChar({
      id: charId,
      name: '',
      role: '',
      boneStructurePrompt:
        'distinctive East Asian facial bone structure, defined jawline, expressive eyes, realistic skin texture',
      mannequinColor: '#f59e0b',
      heightCm: 176,
      defaultVoice: 'zh-CN-YunxiNeural',
      voiceCloneRefAudio: '',
      voiceClonePromptText: '',
      variants: [
        {
          id: `${charId}_default`,
          name: isZh ? '日常主造型' : 'Everyday Signature Outfit',
          wardrobePrompt: 'tailored dark urban jacket, clean layered silhouette',
          status: 'draft',
        },
      ],
    });
  };

  const handleSaveCharacter = async (): Promise<void> => {
    if (!editingChar || !editingChar.name.trim()) return;
    const cleanChar: CharacterAsset = {
      ...editingChar,
      name: editingChar.name.trim(),
      role: editingChar.role?.trim() || undefined,
      voiceCloneRefAudio: editingChar.voiceCloneRefAudio?.trim() || undefined,
      voiceClonePromptText: editingChar.voiceClonePromptText?.trim() || undefined,
    };

    const nextChars = isNewChar
      ? [...bible.characters, cleanChar]
      : bible.characters.map((c) => (c.id === cleanChar.id ? cleanChar : c));

    await onSaveBible({ ...bible, characters: nextChars });
    setEditingChar(null);
    onNotify(t('toastBibleSaved'));
  };

  const handleDeleteCharacter = async (charId: string): Promise<void> => {
    const nextChars = bible.characters.filter((c) => c.id !== charId);
    await onSaveBible({ ...bible, characters: nextChars });
    onNotify(t('toastBibleSaved'));
  };

  const handleUploadCharMaster = async (char: CharacterAsset, file: File): Promise<void> => {
    const uploaded = await uploadAssetApi(projectId, file, 'bible', 'characters');
    const nextChars = bible.characters.map((c) =>
      c.id === char.id ? { ...c, masterImage: uploaded.relativePath } : c,
    );
    await onSaveBible({ ...bible, characters: nextChars });
    triggerFlash(`up_master_${char.id}`);
    onNotify(t('toastUploaded'));
  };

  const handleQueueCharMaster = async (char: CharacterAsset): Promise<void> => {
    const outPath = `${STUDIO_DIRS.mastersCharacters}/${char.id}_master.png`;
    await onEnqueueTask({
      type: 'bible_character_master',
      targetAssetId: char.id,
      aspectRatio,
      title: `${char.name} · 角色正脸主参考图`,
      prompt: `Character master portrait, neutral studio lighting, head-and-shoulders front view. ${char.boneStructurePrompt}. ${stylePrompt}`,
      referenceImages: [],
      outputRelativePath: outPath,
    });
    triggerFlash(`q_master_${char.id}`);
    onNotify(t('toastQueued'));
  };

  const handleSaveVariant = async (): Promise<void> => {
    if (!variantModal || !variantModal.variant.name.trim()) return;
    const { characterId, variant, isNew } = variantModal;
    const cleanVar: CharacterVariant = {
      ...variant,
      name: variant.name.trim(),
    };

    const nextChars = bible.characters.map((c) => {
      if (c.id !== characterId) return c;
      const nextVars = isNew
        ? [...c.variants, cleanVar]
        : c.variants.map((v) => (v.id === cleanVar.id ? cleanVar : v));
      return { ...c, variants: nextVars };
    });

    await onSaveBible({ ...bible, characters: nextChars });
    setVariantModal(null);
    onNotify(t('toastBibleSaved'));
  };

  const handleDeleteVariant = async (charId: string, varId: string): Promise<void> => {
    const nextChars = bible.characters.map((c) => {
      if (c.id !== charId || c.variants.length <= 1) return c;
      return { ...c, variants: c.variants.filter((v) => v.id !== varId) };
    });
    await onSaveBible({ ...bible, characters: nextChars });
    onNotify(t('toastBibleSaved'));
  };

  const handleUploadVariantGrid = async (
    charId: string,
    varId: string,
    file: File,
  ): Promise<void> => {
    const uploaded = await uploadAssetApi(projectId, file, 'bible', 'characters');
    const nextChars = bible.characters.map((c) => {
      if (c.id !== charId) return c;
      return {
        ...c,
        variants: c.variants.map((v) =>
          v.id === varId
            ? { ...v, gridImage2x2: uploaded.relativePath, status: 'ready' as const }
            : v,
        ),
      };
    });
    await onSaveBible({ ...bible, characters: nextChars });
    triggerFlash(`up_var_${varId}`);
    onNotify(t('toastUploaded'));
  };

  const handleQueueVariantGrid = async (
    char: CharacterAsset,
    variant: CharacterVariant,
  ): Promise<void> => {
    const outPath = `${STUDIO_DIRS.mastersCharacters}/${char.id}_${variant.id}_2x2.png`;
    await onEnqueueTask({
      type: 'bible_character_grid',
      targetAssetId: char.id,
      variantId: variant.id,
      aspectRatio: '16:9',
      title: `${char.name} (${variant.name}) · 四视图造型卡`,
      prompt: `2x2 character turnaround reference sheet (quadrant 1: full-body front ortho, quadrant 2: 3/4 medium view, quadrant 3: side profile, quadrant 4: full-body back view), consistent height ${char.heightCm}cm. Bone structure: ${char.boneStructurePrompt}. Wardrobe: ${variant.wardrobePrompt}. Clean neutral dark studio backdrop.`,
      referenceImages: char.masterImage ? [char.masterImage] : [],
      outputRelativePath: outPath,
    });

    const nextChars = bible.characters.map((c) => {
      if (c.id !== char.id) return c;
      return {
        ...c,
        variants: c.variants.map((v) =>
          v.id === variant.id && v.status === 'draft'
            ? { ...v, status: 'queued' as const }
            : v,
        ),
      };
    });
    await onSaveBible({ ...bible, characters: nextChars });
    triggerFlash(`q_var_${variant.id}`);
    onNotify(t('toastQueued'));
  };

  // ==========================================================================
  // Location Handlers
  // ==========================================================================

  const openCreateLocation = (): void => {
    const defaultPreset = ROOM_PRESETS.interrogation_room;
    setIsNewLoc(true);
    setEditingLoc({
      id: makeId('loc'),
      name: '',
      roomPreset: 'interrogation_room',
      compassNotes: isZh ? defaultPreset.compassSummaryZh : defaultPreset.compassSummaryEn,
      lightingMood: isZh ? defaultPreset.lightingDefaultZh : defaultPreset.lightingDefaultEn,
      environmentPrompt: '',
      status: 'draft',
    });
  };

  const handleRoomPresetChange = (presetId: RoomPresetId): void => {
    if (!editingLoc) return;
    const spec = ROOM_PRESETS[presetId];
    setEditingLoc({
      ...editingLoc,
      roomPreset: presetId,
      compassNotes: isZh ? spec.compassSummaryZh : spec.compassSummaryEn,
      lightingMood: isZh ? spec.lightingDefaultZh : spec.lightingDefaultEn,
    });
  };

  const handleSaveLocation = async (): Promise<void> => {
    if (!editingLoc || !editingLoc.name.trim()) return;
    const cleanLoc: LocationAsset = {
      ...editingLoc,
      name: editingLoc.name.trim(),
      environmentPrompt: editingLoc.environmentPrompt?.trim() || undefined,
    };
    const nextLocs = isNewLoc
      ? [...bible.locations, cleanLoc]
      : bible.locations.map((l) => (l.id === cleanLoc.id ? cleanLoc : l));

    await onSaveBible({ ...bible, locations: nextLocs });
    setEditingLoc(null);
    onNotify(t('toastBibleSaved'));
  };

  const handleDeleteLocation = async (locId: string): Promise<void> => {
    await onSaveBible({
      ...bible,
      locations: bible.locations.filter((l) => l.id !== locId),
    });
    onNotify(t('toastBibleSaved'));
  };

  const handleUploadLocationConcept = async (loc: LocationAsset, file: File): Promise<void> => {
    const uploaded = await uploadAssetApi(projectId, file, 'bible', 'locations');
    const nextLocs = bible.locations.map((l) =>
      l.id === loc.id
        ? { ...l, conceptImage: uploaded.relativePath, status: 'ready' as const }
        : l,
    );
    await onSaveBible({ ...bible, locations: nextLocs });
    triggerFlash(`up_loc_${loc.id}`);
    onNotify(t('toastUploaded'));
  };

  const handleQueueLocationConcept = async (loc: LocationAsset): Promise<void> => {
    const outPath = `${STUDIO_DIRS.mastersLocations}/${loc.id}_concept.png`;
    await onEnqueueTask({
      type: 'bible_location_concept',
      targetAssetId: loc.id,
      aspectRatio,
      title: `${loc.name} · 拍摄场地概念图`,
      prompt: `Empty architectural film set concept art, no people. ${loc.name}. Compass layout: ${loc.compassNotes}. Lighting: ${loc.lightingMood}. ${loc.environmentPrompt ?? ''} ${stylePrompt}`,
      referenceImages: [],
      outputRelativePath: outPath,
    });
    const nextLocs = bible.locations.map((l) =>
      l.id === loc.id && l.status !== 'ready' ? { ...l, status: 'queued' as const } : l,
    );
    await onSaveBible({ ...bible, locations: nextLocs });
    triggerFlash(`q_loc_${loc.id}`);
    onNotify(t('toastQueued'));
  };

  // ==========================================================================
  // Key Prop Handlers
  // ==========================================================================

  const openCreateProp = (): void => {
    setIsNewProp(true);
    setEditingProp({
      id: makeId('prop'),
      name: '',
      category: 'token',
      anchorPrompt: '',
      ownerCharacterId: '',
      status: 'draft',
    });
  };

  const handleSaveProp = async (): Promise<void> => {
    if (!editingProp || !editingProp.name.trim()) return;
    const cleanProp: PropAsset = {
      ...editingProp,
      name: editingProp.name.trim(),
      ownerCharacterId: editingProp.ownerCharacterId || undefined,
    };
    const nextProps = isNewProp
      ? [...bible.props, cleanProp]
      : bible.props.map((p) => (p.id === cleanProp.id ? cleanProp : p));
    await onSaveBible({ ...bible, props: nextProps });
    setEditingProp(null);
    onNotify(t('toastBibleSaved'));
  };

  const handleDeleteProp = async (propId: string): Promise<void> => {
    await onSaveBible({
      ...bible,
      props: bible.props.filter((p) => p.id !== propId),
    });
    onNotify(t('toastBibleSaved'));
  };

  const handleUploadPropImage = async (prop: PropAsset, file: File): Promise<void> => {
    const uploaded = await uploadAssetApi(projectId, file, 'bible', 'props');
    const nextProps = bible.props.map((p) =>
      p.id === prop.id
        ? { ...p, referenceImage: uploaded.relativePath, status: 'ready' as const }
        : p,
    );
    await onSaveBible({ ...bible, props: nextProps });
    triggerFlash(`up_prop_${prop.id}`);
    onNotify(t('toastUploaded'));
  };

  const handleQueuePropImage = async (prop: PropAsset): Promise<void> => {
    const outPath = `${STUDIO_DIRS.mastersProps}/${prop.id}_ref.png`;
    await onEnqueueTask({
      type: 'bible_prop_ref',
      targetAssetId: prop.id,
      aspectRatio: '16:9',
      title: `${prop.name} · 关键道具参考图`,
      prompt: `Hero cinema prop product study sheet, clean dark studio surface, macro detail: ${prop.name}, ${prop.anchorPrompt}. ${stylePrompt}`,
      referenceImages: [],
      outputRelativePath: outPath,
    });
    const nextProps = bible.props.map((p) =>
      p.id === prop.id && p.status !== 'ready' ? { ...p, status: 'queued' as const } : p,
    );
    await onSaveBible({ ...bible, props: nextProps });
    triggerFlash(`q_prop_${prop.id}`);
    onNotify(t('toastQueued'));
  };

  const showCharacters = filter === 'all' || filter === 'characters';
  const showLocations = filter === 'all' || filter === 'locations';
  const showProps = filter === 'all' || filter === 'props';

  const confirmDelLabel = isZh ? '确认删除?' : 'Confirm?';
  const cancelDelLabel = isZh ? '取消' : 'Cancel';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Bible Control Bar */}
      <section className="sc-section-bar">
        <div>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.015em' }}>
            {t('bibleTitle')}
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            {t('bibleSubtitle')}
          </p>
        </div>

        <div className="sc-segmented" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`sc-segmented__btn${filter === 'all' ? ' sc-segmented__btn--active' : ''}`}
            onClick={() => setFilter('all')}
          >
            <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('sectionAll')}</span>
          </button>
          <button
            type="button"
            className={`sc-segmented__btn${filter === 'characters' ? ' sc-segmented__btn--active' : ''}`}
            onClick={() => setFilter('characters')}
          >
            <User size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {t('sectionCharacters')} ({bible.characters.length})
            </span>
          </button>
          <button
            type="button"
            className={`sc-segmented__btn${filter === 'locations' ? ' sc-segmented__btn--active' : ''}`}
            onClick={() => setFilter('locations')}
          >
            <MapPin size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {t('sectionLocations')} ({bible.locations.length})
            </span>
          </button>
          <button
            type="button"
            className={`sc-segmented__btn${filter === 'props' ? ' sc-segmented__btn--active' : ''}`}
            onClick={() => setFilter('props')}
          >
            <Package size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {t('sectionProps')} ({bible.props.length})
            </span>
          </button>
        </div>
      </section>

      {/* 1. Cast / Characters */}
      {showCharacters ? (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }} className="sc-tabular">
              {t('sectionCharacters')} · {bible.characters.length}
            </h2>
            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm sc-btn--pill"
              onClick={openCreateCharacter}
            >
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('btnAddCharacter')}</span>
            </button>
          </div>

          <div className="sc-char-list">
            {bible.characters.map((char) => {
              const masterUrl = toMediaUrl(projectId, char.masterImage);
              const voiceOption = EDGE_TTS_VOICE_OPTIONS.find((v) => v.id === char.defaultVoice);
              const isMasterQueuedFlash = flashKey === `q_master_${char.id}`;
              const isMasterUpFlash = flashKey === `up_master_${char.id}`;

              return (
                <article key={char.id} className="sc-card">
                  <div className="sc-card__header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: '50%',
                          backgroundColor: char.mannequinColor,
                          border: '1px solid var(--border-subtle)',
                          display: 'inline-block',
                        }}
                      />
                      <strong style={{ fontSize: 16 }}>{char.name}</strong>
                      {char.role ? <span className="sc-badge">{char.role}</span> : null}
                      <span className="sc-badge sc-mono">{char.heightCm} cm</span>
                      <span className="sc-badge">
                        {voiceOption
                          ? isZh
                            ? voiceOption.labelZh
                            : voiceOption.labelEn
                          : char.defaultVoice}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() =>
                          setVariantModal({
                            characterId: char.id,
                            isNew: true,
                            variant: {
                              id: makeId(`${char.id}_var`),
                              name: '',
                              wardrobePrompt: '',
                              status: 'draft',
                            },
                          })
                        }
                      >
                        <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{t('btnAddVariant')}</span>
                      </button>

                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => {
                          setIsNewChar(false);
                          setEditingChar(char);
                        }}
                      >
                        <Edit3 size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{t('btnEdit')}</span>
                      </button>

                      <ConfirmDangerButton
                        title={isZh ? '删除该角色' : 'Delete character'}
                        confirmLabel={confirmDelLabel}
                        cancelLabel={cancelDelLabel}
                        onConfirm={() => handleDeleteCharacter(char.id)}
                      />
                    </div>
                  </div>

                  <div className="sc-card__body">
                    <div className="sc-char-master">
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div
                          className="sc-media-frame"
                          style={{ cursor: masterUrl ? 'zoom-in' : 'default' }}
                          onClick={() =>
                            masterUrl &&
                            openSingleImage({
                              title: `${char.name} · ${t('labelMasterPortrait')}`,
                              url: masterUrl,
                              downloadName: char.masterImage?.split('/').pop(),
                            })
                          }
                        >
                          {masterUrl ? (
                            <img src={masterUrl} alt={char.name} />
                          ) : (
                            <div className="sc-media-empty">
                              <ImageIcon size={22} strokeWidth={1.75} aria-hidden="true" />
                              <span>{t('labelMasterPortrait')}</span>
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <label
                            className={`sc-btn sc-btn--sm${isMasterUpFlash ? ' sc-btn--success' : ''}`}
                            style={{ flex: 1 }}
                          >
                            {isMasterUpFlash ? (
                              <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                              <Upload size={12} strokeWidth={1.75} aria-hidden="true" />
                            )}
                            <span>
                              {isMasterUpFlash
                                ? isZh
                                  ? '已上传'
                                  : 'Uploaded'
                                : t('btnUploadImg')}
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              hidden
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) void handleUploadCharMaster(char, file);
                                e.target.value = '';
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            className={`sc-btn sc-btn--sm${isMasterQueuedFlash ? ' sc-btn--success' : ''}`}
                            style={{ flex: 1 }}
                            onClick={() => void handleQueueCharMaster(char)}
                          >
                            {isMasterQueuedFlash ? (
                              <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                            ) : (
                              <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                            )}
                            <span>
                              {isMasterQueuedFlash
                                ? isZh
                                  ? '已入任务箱'
                                  : 'Queued'
                                : t('btnQueueGen')}
                            </span>
                          </button>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div>
                          <div className="sc-field__label" style={{ marginBottom: 4 }}>
                            {t('labelBonePrompt')}
                          </div>
                          <div className="sc-prompt-box">{char.boneStructurePrompt}</div>
                        </div>

                        <div>
                          <div className="sc-field__label" style={{ marginBottom: 8 }}>
                            {t('labelTurnaround2x2')} ({char.variants.length})
                          </div>
                          <div className="sc-variants-grid">
                            {char.variants.map((variant) => {
                              const gridUrl = toMediaUrl(projectId, variant.gridImage2x2);
                              const isVarQueuedFlash = flashKey === `q_var_${variant.id}`;
                              const isVarUpFlash = flashKey === `up_var_${variant.id}`;

                              return (
                                <div key={variant.id} className="sc-variant-card">
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: 6,
                                    }}
                                  >
                                    <strong style={{ fontSize: 13 }}>{variant.name}</strong>
                                    {renderStatusBadge(variant.status)}
                                  </div>

                                  <div
                                    className="sc-media-frame sc-media-frame--square"
                                    style={{ cursor: gridUrl ? 'zoom-in' : 'default' }}
                                    onClick={() =>
                                      gridUrl &&
                                      openSingleImage({
                                        title: `${char.name} · ${variant.name}`,
                                        url: gridUrl,
                                        downloadName: variant.gridImage2x2?.split('/').pop(),
                                      })
                                    }
                                  >
                                    {gridUrl ? (
                                      <img src={gridUrl} alt={variant.name} />
                                    ) : (
                                      <div className="sc-media-empty">
                                        <ImageIcon size={20} strokeWidth={1.75} aria-hidden="true" />
                                        <span>{t('labelTurnaround2x2')}</span>
                                      </div>
                                    )}
                                  </div>

                                  <div className="sc-prompt-box" style={{ fontSize: 11.5 }}>
                                    {variant.wardrobePrompt}
                                  </div>

                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <label
                                      className={`sc-btn sc-btn--sm${isVarUpFlash ? ' sc-btn--success' : ''}`}
                                    >
                                      {isVarUpFlash ? (
                                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                                      ) : (
                                        <Upload size={12} strokeWidth={1.75} aria-hidden="true" />
                                      )}
                                      <span>
                                        {isVarUpFlash
                                          ? isZh
                                            ? '已上传'
                                            : 'Uploaded'
                                          : isZh
                                            ? '上传'
                                            : 'Upload'}
                                      </span>
                                      <input
                                        type="file"
                                        accept="image/*"
                                        hidden
                                        onChange={(e) => {
                                          const file = e.target.files?.[0];
                                          if (file) {
                                            void handleUploadVariantGrid(char.id, variant.id, file);
                                          }
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className={`sc-btn sc-btn--sm${isVarQueuedFlash ? ' sc-btn--success' : ''}`}
                                      onClick={() => void handleQueueVariantGrid(char, variant)}
                                    >
                                      {isVarQueuedFlash ? (
                                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                                      ) : (
                                        <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                                      )}
                                      <span>
                                        {isVarQueuedFlash
                                          ? isZh
                                            ? '已入任务箱'
                                            : 'Queued'
                                          : t('btnQueueGen')}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      className="sc-btn sc-btn--sm"
                                      title={t('btnEdit')}
                                      aria-label={t('btnEdit')}
                                      onClick={() =>
                                        setVariantModal({
                                          characterId: char.id,
                                          variant,
                                          isNew: false,
                                        })
                                      }
                                    >
                                      <Edit3 size={12} strokeWidth={1.75} aria-hidden="true" />
                                    </button>
                                    {char.variants.length > 1 ? (
                                      <ConfirmDangerButton
                                        title={isZh ? '删除该造型' : 'Delete outfit look'}
                                        confirmLabel={confirmDelLabel}
                                        cancelLabel={cancelDelLabel}
                                        onConfirm={() => handleDeleteVariant(char.id, variant.id)}
                                      />
                                    ) : null}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* 2. Sets / Locations */}
      {showLocations ? (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }} className="sc-tabular">
              {t('sectionLocations')} · {bible.locations.length}
            </h2>
            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm sc-btn--pill"
              onClick={openCreateLocation}
            >
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('btnAddLocation')}</span>
            </button>
          </div>

          <div className="sc-cards-grid">
            {bible.locations.map((loc) => {
              const conceptUrl = toMediaUrl(projectId, loc.conceptImage);
              const presetSpec = ROOM_PRESETS[loc.roomPreset];
              const isLocQueuedFlash = flashKey === `q_loc_${loc.id}`;
              const isLocUpFlash = flashKey === `up_loc_${loc.id}`;

              return (
                <article key={loc.id} className="sc-card">
                  <div className="sc-card__header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{loc.name}</strong>
                      {renderStatusBadge(loc.status)}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        title={t('btnEdit')}
                        aria-label={t('btnEdit')}
                        onClick={() => {
                          setIsNewLoc(false);
                          setEditingLoc(loc);
                        }}
                      >
                        <Edit3 size={13} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <ConfirmDangerButton
                        title={isZh ? '删除该拍摄场地' : 'Delete set'}
                        confirmLabel={confirmDelLabel}
                        cancelLabel={cancelDelLabel}
                        onConfirm={() => handleDeleteLocation(loc.id)}
                      />
                    </div>
                  </div>

                  <div className="sc-card__body">
                    <div
                      className="sc-media-frame"
                      style={{ cursor: conceptUrl ? 'zoom-in' : 'default' }}
                      onClick={() =>
                        conceptUrl &&
                        openSingleImage({
                          title: loc.name,
                          url: conceptUrl,
                          downloadName: loc.conceptImage?.split('/').pop(),
                        })
                      }
                    >
                      {conceptUrl ? (
                        <img src={conceptUrl} alt={loc.name} />
                      ) : (
                        <div className="sc-media-empty">
                          <MapPin size={22} strokeWidth={1.75} aria-hidden="true" />
                          <span>{loc.name}</span>
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="sc-badge sc-badge--optical">
                        3D: {isZh ? presetSpec.nameZh : presetSpec.nameEn}
                      </span>
                      <span className="sc-badge sc-mono">
                        {presetSpec.dimensions[0]}m × {presetSpec.dimensions[2]}m
                      </span>
                    </div>

                    <div>
                      <div className="sc-field__label">{t('labelCompassNotes')}</div>
                      <div className="sc-prompt-box" style={{ marginTop: 4 }}>
                        {loc.compassNotes}
                      </div>
                    </div>

                    <div>
                      <div className="sc-field__label">{t('labelLightingMood')}</div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {loc.lightingMood}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8 }}>
                      <label
                        className={`sc-btn sc-btn--sm${isLocUpFlash ? ' sc-btn--success' : ''}`}
                        style={{ flex: 1 }}
                      >
                        {isLocUpFlash ? (
                          <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Upload size={13} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>
                          {isLocUpFlash ? (isZh ? '已上传' : 'Uploaded') : t('btnUploadImg')}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          hidden
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleUploadLocationConcept(loc, file);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className={`sc-btn sc-btn--sm${isLocQueuedFlash ? ' sc-btn--success' : ''}`}
                        style={{ flex: 1 }}
                        onClick={() => void handleQueueLocationConcept(loc)}
                      >
                        {isLocQueuedFlash ? (
                          <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>
                          {isLocQueuedFlash ? (isZh ? '已入任务箱' : 'Queued') : t('btnQueueGen')}
                        </span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* 3. Key Props */}
      {showProps ? (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }} className="sc-tabular">
              {t('sectionProps')} · {bible.props.length}
            </h2>
            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm sc-btn--pill"
              onClick={openCreateProp}
            >
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('btnAddProp')}</span>
            </button>
          </div>

          {bible.props.length === 0 ? (
            <div className="sc-slot-panel" style={{ color: 'var(--text-secondary)' }}>
              {t('emptyPropsHint')}
            </div>
          ) : (
            <div className="sc-cards-grid">
              {bible.props.map((prop) => {
                const refUrl = toMediaUrl(projectId, prop.referenceImage);
                const catSpec = PROP_CATEGORY_OPTIONS.find((c) => c.id === prop.category);
                const owner = bible.characters.find((c) => c.id === prop.ownerCharacterId);
                const isPropQueuedFlash = flashKey === `q_prop_${prop.id}`;
                const isPropUpFlash = flashKey === `up_prop_${prop.id}`;

                return (
                  <article key={prop.id} className="sc-card">
                    <div className="sc-card__header">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong>{prop.name}</strong>
                        {renderStatusBadge(prop.status)}
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="sc-btn sc-btn--sm"
                          title={t('btnEdit')}
                          aria-label={t('btnEdit')}
                          onClick={() => {
                            setIsNewProp(false);
                            setEditingProp(prop);
                          }}
                        >
                          <Edit3 size={13} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                        <ConfirmDangerButton
                          title={isZh ? '删除该关键道具' : 'Delete prop'}
                          confirmLabel={confirmDelLabel}
                          cancelLabel={cancelDelLabel}
                          onConfirm={() => handleDeleteProp(prop.id)}
                        />
                      </div>
                    </div>

                    <div className="sc-card__body">
                      <div
                        className="sc-media-frame"
                        style={{ cursor: refUrl ? 'zoom-in' : 'default' }}
                        onClick={() =>
                          refUrl &&
                          openSingleImage({
                            title: prop.name,
                            url: refUrl,
                            downloadName: prop.referenceImage?.split('/').pop(),
                          })
                        }
                      >
                        {refUrl ? (
                          <img src={refUrl} alt={prop.name} />
                        ) : (
                          <div className="sc-media-empty">
                            <Package size={22} strokeWidth={1.75} aria-hidden="true" />
                            <span>{prop.name}</span>
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span className="sc-badge">
                          {catSpec
                            ? isZh
                              ? catSpec.labelZh
                              : catSpec.labelEn
                            : prop.category}
                        </span>
                        <span className="sc-badge">
                          {owner ? `${t('labelPropOwner')}: ${owner.name}` : t('labelPropOwnerNone')}
                        </span>
                      </div>

                      <div>
                        <div className="sc-field__label">{t('labelAnchorPrompt')}</div>
                        <div className="sc-prompt-box" style={{ marginTop: 4 }}>
                          {prop.anchorPrompt}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 8 }}>
                        <label
                          className={`sc-btn sc-btn--sm${isPropUpFlash ? ' sc-btn--success' : ''}`}
                          style={{ flex: 1 }}
                        >
                          {isPropUpFlash ? (
                            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Upload size={13} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>
                            {isPropUpFlash ? (isZh ? '已上传' : 'Uploaded') : t('btnUploadImg')}
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            hidden
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUploadPropImage(prop, file);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className={`sc-btn sc-btn--sm${isPropQueuedFlash ? ' sc-btn--success' : ''}`}
                          style={{ flex: 1 }}
                          onClick={() => void handleQueuePropImage(prop)}
                        >
                          {isPropQueuedFlash ? (
                            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>
                            {isPropQueuedFlash ? (isZh ? '已入任务箱' : 'Queued') : t('btnQueueGen')}
                          </span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* Character Create / Edit Modal */}
      <ModalDialog
        open={editingChar !== null}
        title={isNewChar ? t('btnAddCharacter') : `${t('btnEdit')} · ${editingChar?.name ?? ''}`}
        onClose={() => setEditingChar(null)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setEditingChar(null)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!editingChar?.name.trim()}
              onClick={() => void handleSaveCharacter()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {editingChar ? (
          <>
            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">{isZh ? '角色姓名 *' : 'Actor Name *'}</span>
                <input
                  className="sc-input"
                  autoFocus
                  value={editingChar.name}
                  onChange={(e) => setEditingChar({ ...editingChar, name: e.target.value })}
                  placeholder={isZh ? '例如：沈知意' : 'e.g., Shen Zhiyi'}
                />
              </label>
              <label className="sc-field">
                <span className="sc-field__label">{t('labelRole')}</span>
                <input
                  className="sc-input"
                  value={editingChar.role ?? ''}
                  onChange={(e) => setEditingChar({ ...editingChar, role: e.target.value })}
                  placeholder={isZh ? '例如：归来继承人 / 首席调查官' : 'e.g., Lead Investigator'}
                />
              </label>
            </div>

            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">{t('labelHeightCm')}</span>
                <input
                  type="number"
                  min={120}
                  max={230}
                  className="sc-input sc-tabular"
                  value={editingChar.heightCm}
                  onChange={(e) =>
                    setEditingChar({
                      ...editingChar,
                      heightCm: Number.parseInt(e.target.value || '175', 10),
                    })
                  }
                />
              </label>
              <label className="sc-field">
                <span className="sc-field__label">{t('labelMannequinColor')}</span>
                <input
                  type="color"
                  className="sc-input"
                  style={{ height: 38, padding: 4 }}
                  value={editingChar.mannequinColor}
                  onChange={(e) =>
                    setEditingChar({ ...editingChar, mannequinColor: e.target.value })
                  }
                />
              </label>
            </div>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelDefaultVoice')}</span>
              <select
                className="sc-select"
                value={editingChar.defaultVoice}
                onChange={(e) => setEditingChar({ ...editingChar, defaultVoice: e.target.value })}
              >
                {EDGE_TTS_VOICE_OPTIONS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {isZh ? v.labelZh : v.labelEn}
                  </option>
                ))}
              </select>
            </label>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelBonePrompt')}</span>
              <textarea
                className="sc-textarea"
                value={editingChar.boneStructurePrompt}
                onChange={(e) =>
                  setEditingChar({ ...editingChar, boneStructurePrompt: e.target.value })
                }
                placeholder={
                  isZh
                    ? '描述脸型轮廓、五官神态、年龄感与发型，确保跨镜头长相一致……'
                    : 'Describe facial contours, eyes, age, and hairstyle for consistent identity...'
                }
              />
            </label>

            <details
              className="sc-disclosure"
              open={Boolean(editingChar.voiceCloneRefAudio || editingChar.voiceClonePromptText)}
            >
              <summary>
                {isZh
                  ? '高级：本地声音克隆干声样本（选填，不填自动使用上方配音音色）'
                  : 'Advanced: Local Voice Clone Sample (Optional)'}
              </summary>
              <div className="sc-grid-2" style={{ marginTop: 10 }}>
                <label className="sc-field">
                  <span className="sc-field__label">{t('labelVoiceCloneRef')}</span>
                  <input
                    className="sc-input"
                    value={editingChar.voiceCloneRefAudio ?? ''}
                    onChange={(e) =>
                      setEditingChar({ ...editingChar, voiceCloneRefAudio: e.target.value })
                    }
                    placeholder={`${STUDIO_DIRS.audio}/char_voice_ref.wav`}
                  />
                </label>
                <label className="sc-field">
                  <span className="sc-field__label">{t('labelVoiceCloneText')}</span>
                  <input
                    className="sc-input"
                    value={editingChar.voiceClonePromptText ?? ''}
                    onChange={(e) =>
                      setEditingChar({ ...editingChar, voiceClonePromptText: e.target.value })
                    }
                  />
                </label>
              </div>
            </details>
          </>
        ) : null}
      </ModalDialog>

      {/* Variant Create / Edit Modal */}
      <ModalDialog
        open={variantModal !== null}
        title={variantModal?.isNew ? t('btnAddVariant') : t('btnEdit')}
        onClose={() => setVariantModal(null)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setVariantModal(null)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!variantModal?.variant.name.trim()}
              onClick={() => void handleSaveVariant()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {variantModal ? (
          <>
            <label className="sc-field">
              <span className="sc-field__label">{isZh ? '服装造型名称 *' : 'Outfit Name *'}</span>
              <input
                className="sc-input"
                autoFocus
                value={variantModal.variant.name}
                onChange={(e) =>
                  setVariantModal({
                    ...variantModal,
                    variant: { ...variantModal.variant, name: e.target.value },
                  })
                }
                placeholder={isZh ? '例如：雨夜战损风衣' : 'e.g., Rain-Soaked Trench Coat'}
              />
            </label>
            <label className="sc-field">
              <span className="sc-field__label">{t('labelWardrobePrompt')}</span>
              <textarea
                className="sc-textarea"
                value={variantModal.variant.wardrobePrompt}
                onChange={(e) =>
                  setVariantModal({
                    ...variantModal,
                    variant: { ...variantModal.variant, wardrobePrompt: e.target.value },
                  })
                }
                placeholder={
                  isZh
                    ? '描述服装颜色、材质、配饰及战损状态……'
                    : 'Describe outfit colors, fabric, accessories, and wear state...'
                }
              />
            </label>
          </>
        ) : null}
      </ModalDialog>

      {/* Location Create / Edit Modal */}
      <ModalDialog
        open={editingLoc !== null}
        title={isNewLoc ? t('btnAddLocation') : `${t('btnEdit')} · ${editingLoc?.name ?? ''}`}
        onClose={() => setEditingLoc(null)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setEditingLoc(null)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!editingLoc?.name.trim()}
              onClick={() => void handleSaveLocation()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {editingLoc ? (
          <>
            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">{isZh ? '场地名称 *' : 'Set Name *'}</span>
                <input
                  className="sc-input"
                  autoFocus
                  value={editingLoc.name}
                  onChange={(e) => setEditingLoc({ ...editingLoc, name: e.target.value })}
                  placeholder={isZh ? '例如：街角咖啡馆卡座 / 顶层会议室' : 'e.g., Corner Cafe Booth'}
                />
              </label>

              <label className="sc-field">
                <span className="sc-field__label">{t('labelRoomPreset')}</span>
                <select
                  className="sc-select"
                  value={editingLoc.roomPreset}
                  onChange={(e) => handleRoomPresetChange(e.target.value as RoomPresetId)}
                >
                  {Object.values(ROOM_PRESETS).map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {isZh ? preset.nameZh : preset.nameEn}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelCompassNotes')}</span>
              <textarea
                className="sc-textarea"
                value={editingLoc.compassNotes}
                onChange={(e) => setEditingLoc({ ...editingLoc, compassNotes: e.target.value })}
              />
            </label>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelLightingMood')}</span>
              <input
                className="sc-input"
                value={editingLoc.lightingMood}
                onChange={(e) => setEditingLoc({ ...editingLoc, lightingMood: e.target.value })}
              />
            </label>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelEnvPrompt')}</span>
              <textarea
                className="sc-textarea"
                value={editingLoc.environmentPrompt ?? ''}
                onChange={(e) =>
                  setEditingLoc({ ...editingLoc, environmentPrompt: e.target.value })
                }
                placeholder={
                  isZh
                    ? '补充陈设细节、时代质感或天气氛围……'
                    : 'Additional architectural details, props, or weather atmosphere...'
                }
              />
            </label>
          </>
        ) : null}
      </ModalDialog>

      {/* Key Prop Create / Edit Modal */}
      <ModalDialog
        open={editingProp !== null}
        title={isNewProp ? t('btnAddProp') : `${t('btnEdit')} · ${editingProp?.name ?? ''}`}
        onClose={() => setEditingProp(null)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setEditingProp(null)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!editingProp?.name.trim()}
              onClick={() => void handleSaveProp()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {editingProp ? (
          <>
            <label className="sc-field">
              <span className="sc-field__label">{isZh ? '道具名称 *' : 'Prop Name *'}</span>
              <input
                className="sc-input"
                autoFocus
                value={editingProp.name}
                onChange={(e) => setEditingProp({ ...editingProp, name: e.target.value })}
                placeholder={isZh ? '例如：停在 23:47 的黄铜怀表' : 'e.g., Brass Pocket Watch at 23:47'}
              />
            </label>

            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">{t('labelPropCategory')}</span>
                <select
                  className="sc-select"
                  value={editingProp.category}
                  onChange={(e) =>
                    setEditingProp({ ...editingProp, category: e.target.value as PropCategory })
                  }
                >
                  {PROP_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {isZh ? cat.labelZh : cat.labelEn}
                    </option>
                  ))}
                </select>
              </label>

              <label className="sc-field">
                <span className="sc-field__label">{t('labelPropOwner')}</span>
                <select
                  className="sc-select"
                  value={editingProp.ownerCharacterId ?? ''}
                  onChange={(e) =>
                    setEditingProp({ ...editingProp, ownerCharacterId: e.target.value })
                  }
                >
                  <option value="">{t('labelPropOwnerNone')}</option>
                  {bible.characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="sc-field">
              <span className="sc-field__label">{t('labelAnchorPrompt')}</span>
              <textarea
                className="sc-textarea"
                value={editingProp.anchorPrompt}
                onChange={(e) =>
                  setEditingProp({ ...editingProp, anchorPrompt: e.target.value })
                }
                placeholder={
                  isZh
                    ? '描述道具材质、尺寸、花纹与发光特征，防止不同镜头道具变样……'
                    : 'Describe material, size, markings, and lighting cues...'
                }
              />
            </label>
          </>
        ) : null}
      </ModalDialog>
    </div>
  );
};
