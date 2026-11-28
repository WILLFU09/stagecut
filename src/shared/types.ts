export const SCHEMA_VERSION = 1 as const;

export type AspectRatio = '9:16' | '16:9' | '2.39:1';

export interface AspectSpec {
  ratio: AspectRatio;
  width: number;
  height: number;
  previewWidth: number;
  previewHeight: number;
  aspectNum: number;
  labelZh: string;
  labelEn: string;
}

export const ASPECT_SPECS: Record<AspectRatio, AspectSpec> = {
  '16:9': {
    ratio: '16:9',
    width: 1920,
    height: 1080,
    previewWidth: 1280,
    previewHeight: 720,
    aspectNum: 1920 / 1080,
    labelZh: '16:9 横屏短片 (1920×1080)',
    labelEn: '16:9 Widescreen HD (1920×1080)',
  },
  '9:16': {
    ratio: '9:16',
    width: 1080,
    height: 1920,
    previewWidth: 720,
    previewHeight: 1280,
    aspectNum: 1080 / 1920,
    labelZh: '9:16 竖屏短剧 (1080×1920)',
    labelEn: '9:16 Vertical Drama (1080×1920)',
  },
  '2.39:1': {
    ratio: '2.39:1',
    width: 1920,
    height: 804,
    previewWidth: 1434,
    previewHeight: 600,
    aspectNum: 1920 / 804,
    labelZh: '2.39:1 电影宽银幕 (1920×804)',
    labelEn: '2.39:1 Anamorphic Scope (1920×804)',
  },
};

export type HardwareTier = 'tier0' | 'tier1' | 'tier2';
export type ComputeBackend = 'cuda' | 'mps' | 'rocm' | 'cpu';
export type VideoEncoderId =
  | 'h264_nvenc'
  | 'h264_videotoolbox'
  | 'h264_amf'
  | 'h264_qsv'
  | 'libx264';
export type GpuVendor = 'nvidia' | 'apple' | 'amd' | 'intel' | 'cpu' | 'unknown';

export interface HardwareProfile {
  gpuName: string;
  vramMb: number;
  vendor: GpuVendor;
  driverVersion?: string;
  computeBackend: ComputeBackend;
  isBlackwell: boolean;
  cudaArch: string;
  preferredEncoder: VideoEncoderId;
  availableEncoders: VideoEncoderId[];
  ffmpegAvailable: boolean;
  uvAvailable: boolean;
  tier: HardwareTier;
  summaryZh: string;
  summaryEn: string;
}

export type VoiceCloneEngine = 'cosyvoice' | 'gpt-sovits';
export type EncoderOverride = 'auto' | VideoEncoderId;

export interface LocalComputeSettings {
  schemaVersion: number;
  downloadsWatchDir: string;
  autoIngestDownloads: boolean;
  jianyingDraftRoot: string;
  preferredEncoderOverride: EncoderOverride;
  comfyuiUrl: string;
  comfyuiEnabled: boolean;
  voiceCloneEngine: VoiceCloneEngine;
  voiceCloneUrl: string;
  voiceCloneEnabled: boolean;
}

export type RoomPresetId =
  | 'interrogation_room'
  | 'neon_cafe_booth'
  | 'executive_office'
  | 'rainy_bedroom'
  | 'alleyway_corner';

export type MannequinPoseId =
  | 'standing_neutral'
  | 'standing_confident'
  | 'pointing_forward'
  | 'arms_crossed'
  | 'sitting_upright'
  | 'sitting_slumped'
  | 'leaning_forward'
  | 'kneeling'
  | 'lying_down'
  | 'walking_stride'
  | 'defensive_step_back'
  | 'looking_over_shoulder';

export type Vec3Tuple = [number, number, number];

export type AssetGenerationStatus = 'draft' | 'queued' | 'ready';

export interface CharacterVariant {
  id: string;
  name: string;
  wardrobePrompt: string;
  gridImage2x2?: string;
  status: AssetGenerationStatus;
}

export interface CharacterAsset {
  id: string;
  name: string;
  role?: string;
  boneStructurePrompt: string;
  mannequinColor: string;
  heightCm: number;
  defaultVoice: string;
  voiceCloneRefAudio?: string;
  voiceClonePromptText?: string;
  masterImage?: string;
  variants: CharacterVariant[];
}

export type StageFixtureKind =
  | 'wall'
  | 'table'
  | 'chair'
  | 'desk'
  | 'bed'
  | 'door'
  | 'window'
  | 'lamp'
  | 'pillar'
  | 'prop_block';

export interface StageFixture {
  id: string;
  labelZh: string;
  labelEn: string;
  kind: StageFixtureKind;
  position: Vec3Tuple;
  size: Vec3Tuple;
  rotationYDeg?: number;
  color: string;
  emissive?: string;
}

export interface LocationAsset {
  id: string;
  name: string;
  roomPreset: RoomPresetId;
  compassNotes: string;
  lightingMood: string;
  environmentPrompt?: string;
  conceptImage?: string;
  customFixtures?: StageFixture[];
  status?: AssetGenerationStatus;
}

export type PropCategory = 'weapon' | 'token' | 'document' | 'device' | 'vehicle' | 'other';

export interface PropAsset {
  id: string;
  name: string;
  category: PropCategory;
  anchorPrompt: string;
  referenceImage?: string;
  ownerCharacterId?: string;
  status?: AssetGenerationStatus;
}

export interface SeriesBible {
  schemaVersion: number;
  characters: CharacterAsset[];
  locations: LocationAsset[];
  props: PropAsset[];
}

export interface EpisodeSummary {
  id: string;
  title: string;
  index: number;
}

export interface ProjectMeta {
  schemaVersion: number;
  id: string;
  title: string;
  synopsis: string;
  aspectRatio: AspectRatio;
  fps: number;
  stylePrompt: string;
  defaultEpisodeId: string;
  episodes: EpisodeSummary[];
  createdAt: string;
  updatedAt: string;
}

export type FocalLengthMm = 16 | 35 | 50 | 85;

export type CameraPresetType =
  | 'master'
  | 'ots_a'
  | 'ots_b'
  | 'closeup_a'
  | 'closeup_b'
  | 'low_angle'
  | 'high_angle'
  | 'tracking'
  | 'custom';

export interface StageActorState {
  characterId: string;
  variantId?: string;
  label: string;
  color: string;
  heightCm: number;
  position: Vec3Tuple;
  bodyYawDeg: number;
  pose: MannequinPoseId;
  headYawDeg: number;
  headPitchDeg: number;
  lookAtTarget?: Vec3Tuple;
}

export interface StageCameraRig {
  id: string;
  name: string;
  preset: CameraPresetType;
  focalLengthMm: FocalLengthMm;
  position: Vec3Tuple;
  target: Vec3Tuple;
  rollDeg?: number;
}

export interface StageLayout {
  schemaVersion: number;
  sceneId: string;
  roomPreset: RoomPresetId;
  safeSideSign: 1 | -1;
  actors: StageActorState[];
  fixtures: StageFixture[];
  cameras: StageCameraRig[];
}

export type ShotSize = 'EWS' | 'WS' | 'MS' | 'MCU' | 'CU' | 'ECU';
export type InterpolationMode = 'single' | 'start_end';
export type ShotProductionStatus =
  | 'planned'
  | 'blockout_ready'
  | 'keyframe_ready'
  | 'video_ready'
  | 'approved';

export interface MediaCandidate {
  id: string;
  path: string;
  source: 'agent' | 'comfyui' | 'upload' | 'blockout' | 'demo';
  prompt?: string;
  createdAt: string;
  width?: number;
  height?: number;
  notes?: string;
}

export interface VideoCandidate {
  id: string;
  path: string;
  source: 'flow_auto_ingest' | 'upload' | 'comfyui' | 'agent' | 'demo';
  durationSec: number;
  createdAt: string;
  width?: number;
  height?: number;
  hasEmbeddedAudio?: boolean;
  notes?: string;
}

export interface ShotAudioTracks {
  dialogueTtsPath?: string;
  dialogueDurationSec?: number;
  dialogueEngine?: 'edge-tts' | 'cosyvoice' | 'gpt-sovits' | 'extracted' | 'demo';
  vocalsStemPath?: string;
  ambienceStemPath?: string;
  ambienceGainDb?: number;
  sfxPath?: string;
  stemMode?: 'none' | 'ffmpeg_fast' | 'demucs_htdemucs' | 'demo';
}

export interface ContinuityAuditIssue {
  severity: 'info' | 'warning' | 'error';
  category: 'axis_180' | 'wardrobe' | 'prop' | 'lighting' | 'framing';
  message: string;
}

export interface ContinuityAuditReport {
  passed: boolean;
  score: number;
  checkedAt: string;
  issues: ContinuityAuditIssue[];
}

export interface SceneItem {
  id: string;
  index: number;
  title: string;
  locationId: string;
  timeOfDay: string;
  summary: string;
}

export interface ShotItem {
  id: string;
  sceneId: string;
  index: number;
  title?: string;
  shotSize: ShotSize;
  focalLengthMm: FocalLengthMm;
  cameraPreset: CameraPresetType;
  interpolationMode: InterpolationMode;
  durationSec: number;
  trimInSec?: number;
  trimOutSec?: number;
  characterIds: string[];
  variantMap: Record<string, string>;
  locationId: string;
  propIds: string[];
  actionSummary: string;
  motionDescription: string;
  speakerCharacterId?: string;
  dialogue: string;
  veoPrompt: string;
  negativePrompt?: string;
  cameraRigA: StageCameraRig;
  cameraRigB?: StageCameraRig;
  blockoutAPath?: string;
  blockoutBPath?: string;
  keyframeACandidates: MediaCandidate[];
  keyframeBCandidates: MediaCandidate[];
  activeKeyframeAId?: string;
  activeKeyframeBId?: string;
  videoCandidates: VideoCandidate[];
  activeVideoId?: string;
  audioTracks: ShotAudioTracks;
  continuityAudit?: ContinuityAuditReport;
  status?: ShotProductionStatus;
}

export interface Storyboard {
  schemaVersion: number;
  episodeId: string;
  title: string;
  scenes: SceneItem[];
  shots: ShotItem[];
}

export type AgentQueueTaskType =
  | 'bible_character_master'
  | 'bible_character_grid'
  | 'bible_location_concept'
  | 'bible_prop_ref'
  | 'shot_keyframe_a'
  | 'shot_keyframe_b'
  | 'shot_video_veo'
  | 'shot_audio_tts'
  | 'shot_stem_split'
  | 'shot_continuity_audit'
  | 'script_idea2drama'
  | 'script_novel2drama';

export type AgentQueueStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface AgentQueueTask {
  id: string;
  type: AgentQueueTaskType;
  status: AgentQueueStatus;
  projectId: string;
  episodeId?: string;
  sceneId?: string;
  shotId?: string;
  targetAssetId?: string;
  variantId?: string;
  aspectRatio: AspectRatio;
  title: string;
  prompt: string;
  referenceImages: string[];
  outputRelativePath: string;
  resultPath?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentQueueFile {
  schemaVersion: number;
  projectId: string;
  updatedAt: string;
  tasks: AgentQueueTask[];
}

export type ExportFormat = 'fcpxml' | 'jianying' | 'ffmpeg_mp4';

export interface ExportResult {
  format: ExportFormat;
  projectId: string;
  episodeId: string;
  outputPath: string;
  relativeUrl?: string;
  subtitlePath?: string;
  encoderUsed?: VideoEncoderId;
  durationSec: number;
  shotCount: number;
  createdAt: string;
  warnings: string[];
}

export type WsEventType =
  | 'connected'
  | 'project:updated'
  | 'bible:updated'
  | 'storyboard:updated'
  | 'stage_layout:updated'
  | 'queue:updated'
  | 'media:ingested'
  | 'audio:processed'
  | 'export:progress'
  | 'export:completed'
  | 'settings:updated'
  | 'hardware:updated';

export interface WsMessage {
  type: WsEventType;
  projectId?: string;
  episodeId?: string;
  sceneId?: string;
  shotId?: string;
  relativePath?: string;
  message?: string;
  progress?: number;
  timestamp: string;
  payload?: Record<string, unknown>;
}

// ============================================================================
// Runtime Type Guards & Graceful Migration Normalizers (Schema v1)
// ============================================================================

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

function asNumber(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asBoolean(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function asVec3(val: unknown, fallback: Vec3Tuple = [0, 0, 0]): Vec3Tuple {
  if (Array.isArray(val) && val.length >= 3) {
    return [asNumber(val[0], fallback[0]), asNumber(val[1], fallback[1]), asNumber(val[2], fallback[2])];
  }
  return fallback;
}

export function isAspectRatio(val: unknown): val is AspectRatio {
  return val === '9:16' || val === '16:9' || val === '2.39:1';
}

export function isRoomPresetId(val: unknown): val is RoomPresetId {
  return (
    val === 'interrogation_room' ||
    val === 'neon_cafe_booth' ||
    val === 'executive_office' ||
    val === 'rainy_bedroom' ||
    val === 'alleyway_corner'
  );
}

export function isMannequinPoseId(val: unknown): val is MannequinPoseId {
  return (
    val === 'standing_neutral' ||
    val === 'standing_confident' ||
    val === 'pointing_forward' ||
    val === 'arms_crossed' ||
    val === 'sitting_upright' ||
    val === 'sitting_slumped' ||
    val === 'leaning_forward' ||
    val === 'kneeling' ||
    val === 'lying_down' ||
    val === 'walking_stride' ||
    val === 'defensive_step_back' ||
    val === 'looking_over_shoulder'
  );
}

export function isFocalLengthMm(val: unknown): val is FocalLengthMm {
  return val === 16 || val === 35 || val === 50 || val === 85;
}

function normalizeCameraRig(raw: unknown, fallbackId = 'cam_default'): StageCameraRig {
  const rec = isRecord(raw) ? raw : {};
  const presetRaw = rec.preset;
  const validPresets: readonly CameraPresetType[] = [
    'master',
    'ots_a',
    'ots_b',
    'closeup_a',
    'closeup_b',
    'low_angle',
    'high_angle',
    'tracking',
    'custom',
  ];
  const preset: CameraPresetType =
    typeof presetRaw === 'string' && (validPresets as readonly string[]).includes(presetRaw)
      ? (presetRaw as CameraPresetType)
      : 'custom';
  return {
    id: asString(rec.id, fallbackId),
    name: asString(rec.name, 'Camera A'),
    preset,
    focalLengthMm: isFocalLengthMm(rec.focalLengthMm) ? rec.focalLengthMm : 35,
    position: asVec3(rec.position, [0, 1.6, 3.2]),
    target: asVec3(rec.target, [0, 1.4, 0]),
    rollDeg: typeof rec.rollDeg === 'number' ? rec.rollDeg : undefined,
  };
}

function normalizeFixture(raw: unknown, idx: number): StageFixture {
  const rec = isRecord(raw) ? raw : {};
  const validKinds: readonly StageFixtureKind[] = [
    'wall',
    'table',
    'chair',
    'desk',
    'bed',
    'door',
    'window',
    'lamp',
    'pillar',
    'prop_block',
  ];
  const kind: StageFixtureKind =
    typeof rec.kind === 'string' && (validKinds as readonly string[]).includes(rec.kind)
      ? (rec.kind as StageFixtureKind)
      : 'prop_block';
  return {
    id: asString(rec.id, `fixture_${idx + 1}`),
    labelZh: asString(rec.labelZh, `摆件 ${idx + 1}`),
    labelEn: asString(rec.labelEn, `Fixture ${idx + 1}`),
    kind,
    position: asVec3(rec.position, [0, 0.5, 0]),
    size: asVec3(rec.size, [1, 1, 1]),
    rotationYDeg: typeof rec.rotationYDeg === 'number' ? rec.rotationYDeg : undefined,
    color: asString(rec.color, '#334155'),
    emissive: asOptionalString(rec.emissive),
  };
}

export function normalizeProject(raw: unknown, fallbackId = 'untitled-project'): ProjectMeta {
  const rec = isRecord(raw) ? raw : {};
  const nowIso = new Date().toISOString();
  const episodesRaw = Array.isArray(rec.episodes) ? rec.episodes : [];
  const episodes: EpisodeSummary[] =
    episodesRaw.length > 0
      ? episodesRaw.map((ep, idx) => {
          const epRec = isRecord(ep) ? ep : {};
          const epId = asString(epRec.id, `ep${String(idx + 1).padStart(2, '0')}`);
          return {
            id: epId,
            title: asString(epRec.title, `第 ${idx + 1} 集`),
            index: asNumber(epRec.index, idx + 1),
          };
        })
      : [{ id: 'ep01', title: '第 1 集 · Pilot', index: 1 }];

  const defaultEp = asString(rec.defaultEpisodeId, episodes[0]?.id ?? 'ep01');

  return {
    schemaVersion: SCHEMA_VERSION,
    id: asString(rec.id, fallbackId),
    title: asString(rec.title, '未命名剧集'),
    synopsis: asString(rec.synopsis, ''),
    aspectRatio: isAspectRatio(rec.aspectRatio) ? rec.aspectRatio : '16:9',
    fps: asNumber(rec.fps, 24),
    stylePrompt: asString(
      rec.stylePrompt,
      'cinematic film still, high contrast lighting, anamorphic lens texture, realistic skin pores, atmospheric depth',
    ),
    defaultEpisodeId: defaultEp,
    episodes,
    createdAt: asString(rec.createdAt, nowIso),
    updatedAt: asString(rec.updatedAt, nowIso),
  };
}

export function normalizeBible(raw: unknown): SeriesBible {
  const rec = isRecord(raw) ? raw : {};
  const charsRaw = Array.isArray(rec.characters) ? rec.characters : [];
  const locsRaw = Array.isArray(rec.locations) ? rec.locations : [];
  const propsRaw = Array.isArray(rec.props) ? rec.props : [];

  const normalizeStatus = (val: unknown): AssetGenerationStatus =>
    val === 'queued' || val === 'ready' ? val : 'draft';

  const characters: CharacterAsset[] = charsRaw.map((item, idx) => {
    const c = isRecord(item) ? item : {};
    const charId = asString(c.id, `char_${idx + 1}`);
    const variantsRaw = Array.isArray(c.variants) ? c.variants : [];
    const variants: CharacterVariant[] =
      variantsRaw.length > 0
        ? variantsRaw.map((vItem, vIdx) => {
            const v = isRecord(vItem) ? vItem : {};
            const gridImg = asOptionalString(v.gridImage2x2);
            return {
              id: asString(v.id, `${charId}_var_${vIdx + 1}`),
              name: asString(v.name, vIdx === 0 ? '默认造型' : `造型 ${vIdx + 1}`),
              wardrobePrompt: asString(v.wardrobePrompt, ''),
              gridImage2x2: gridImg,
              status: gridImg ? 'ready' : normalizeStatus(v.status),
            };
          })
        : [
            {
              id: `${charId}_default`,
              name: '默认造型 / Default Look',
              wardrobePrompt: 'signature everyday outfit, clean silhouette',
              status: 'draft',
            },
          ];

    return {
      id: charId,
      name: asString(c.name, `角色 ${idx + 1}`),
      role: asOptionalString(c.role),
      boneStructurePrompt: asString(c.boneStructurePrompt, ''),
      mannequinColor: asString(c.mannequinColor, idx % 2 === 0 ? '#38bdf8' : '#f472b6'),
      heightCm: asNumber(c.heightCm, 175),
      defaultVoice: asString(c.defaultVoice, 'zh-CN-YunxiNeural'),
      voiceCloneRefAudio: asOptionalString(c.voiceCloneRefAudio),
      voiceClonePromptText: asOptionalString(c.voiceClonePromptText),
      masterImage: asOptionalString(c.masterImage),
      variants,
    };
  });

  const locations: LocationAsset[] = locsRaw.map((item, idx) => {
    const l = isRecord(item) ? item : {};
    const conceptImage = asOptionalString(l.conceptImage);
    const customFixtures = Array.isArray(l.customFixtures)
      ? l.customFixtures.map((f, fIdx) => normalizeFixture(f, fIdx))
      : undefined;
    return {
      id: asString(l.id, `loc_${idx + 1}`),
      name: asString(l.name, `场景 ${idx + 1}`),
      roomPreset: isRoomPresetId(l.roomPreset) ? l.roomPreset : 'interrogation_room',
      compassNotes: asString(l.compassNotes, '北侧主景墙，南侧机位活动区'),
      lightingMood: asString(l.lightingMood, '高反差冷暖对比顶光'),
      environmentPrompt: asOptionalString(l.environmentPrompt),
      conceptImage,
      customFixtures,
      status: conceptImage ? 'ready' : normalizeStatus(l.status),
    };
  });

  const validPropCategories: readonly PropCategory[] = [
    'weapon',
    'token',
    'document',
    'device',
    'vehicle',
    'other',
  ];

  const props: PropAsset[] = propsRaw.map((item, idx) => {
    const p = isRecord(item) ? item : {};
    const catRaw = p.category;
    const category: PropCategory =
      typeof catRaw === 'string' && (validPropCategories as readonly string[]).includes(catRaw)
        ? (catRaw as PropCategory)
        : 'token';
    const referenceImage = asOptionalString(p.referenceImage);
    return {
      id: asString(p.id, `prop_${idx + 1}`),
      name: asString(p.name, `道具 ${idx + 1}`),
      category,
      anchorPrompt: asString(p.anchorPrompt, ''),
      referenceImage,
      ownerCharacterId: asOptionalString(p.ownerCharacterId),
      status: referenceImage ? 'ready' : normalizeStatus(p.status),
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    characters,
    locations,
    props,
  };
}

export function normalizeStageLayout(raw: unknown, fallbackSceneId = 'sc01'): StageLayout {
  const rec = isRecord(raw) ? raw : {};
  const actorsRaw = Array.isArray(rec.actors) ? rec.actors : [];
  const fixturesRaw = Array.isArray(rec.fixtures) ? rec.fixtures : [];
  const camerasRaw = Array.isArray(rec.cameras) ? rec.cameras : [];

  const actors: StageActorState[] = actorsRaw.map((aItem, idx) => {
    const a = isRecord(aItem) ? aItem : {};
    return {
      characterId: asString(a.characterId, `char_${idx + 1}`),
      variantId: asOptionalString(a.variantId),
      label: asString(a.label, `Actor ${idx + 1}`),
      color: asString(a.color, idx % 2 === 0 ? '#38bdf8' : '#f472b6'),
      heightCm: asNumber(a.heightCm, 175),
      position: asVec3(a.position, [idx === 0 ? -0.9 : 0.9, 0, 0]),
      bodyYawDeg: asNumber(a.bodyYawDeg, idx === 0 ? 90 : -90),
      pose: isMannequinPoseId(a.pose) ? a.pose : 'standing_neutral',
      headYawDeg: asNumber(a.headYawDeg, 0),
      headPitchDeg: asNumber(a.headPitchDeg, 0),
      lookAtTarget: Array.isArray(a.lookAtTarget) ? asVec3(a.lookAtTarget) : undefined,
    };
  });

  const fixtures = fixturesRaw.map((f, idx) => normalizeFixture(f, idx));
  const cameras = camerasRaw.map((c, idx) => normalizeCameraRig(c, `cam_${idx + 1}`));

  return {
    schemaVersion: SCHEMA_VERSION,
    sceneId: asString(rec.sceneId, fallbackSceneId),
    roomPreset: isRoomPresetId(rec.roomPreset) ? rec.roomPreset : 'interrogation_room',
    safeSideSign: rec.safeSideSign === -1 ? -1 : 1,
    actors,
    fixtures,
    cameras,
  };
}

export function normalizeStoryboard(raw: unknown, fallbackEpisodeId = 'ep01'): Storyboard {
  const rec = isRecord(raw) ? raw : {};
  const scenesRaw = Array.isArray(rec.scenes) ? rec.scenes : [];
  const shotsRaw = Array.isArray(rec.shots) ? rec.shots : [];

  const scenes: SceneItem[] = scenesRaw.map((sItem, idx) => {
    const s = isRecord(sItem) ? sItem : {};
    return {
      id: asString(s.id, `sc${String(idx + 1).padStart(2, '0')}`),
      index: asNumber(s.index, idx + 1),
      title: asString(s.title, `第 ${idx + 1} 场`),
      locationId: asString(s.locationId, 'loc_1'),
      timeOfDay: asString(s.timeOfDay, '夜 / Night'),
      summary: asString(s.summary, ''),
    };
  });

  const validShotSizes: readonly ShotSize[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'];

  const normalizeImageCandidates = (arr: unknown): MediaCandidate[] => {
    if (!Array.isArray(arr)) return [];
    const validSources: readonly MediaCandidate['source'][] = [
      'agent',
      'comfyui',
      'upload',
      'blockout',
      'demo',
    ];
    return arr.map((cItem, idx) => {
      const c = isRecord(cItem) ? cItem : {};
      const srcRaw = c.source;
      const source: MediaCandidate['source'] =
        typeof srcRaw === 'string' && (validSources as readonly string[]).includes(srcRaw)
          ? (srcRaw as MediaCandidate['source'])
          : 'upload';
      return {
        id: asString(c.id, `kf_${idx + 1}`),
        path: asString(c.path, ''),
        source,
        prompt: asOptionalString(c.prompt),
        createdAt: asString(c.createdAt, new Date().toISOString()),
        width: typeof c.width === 'number' ? c.width : undefined,
        height: typeof c.height === 'number' ? c.height : undefined,
        notes: asOptionalString(c.notes),
      };
    });
  };

  const normalizeVideoCandidates = (arr: unknown): VideoCandidate[] => {
    if (!Array.isArray(arr)) return [];
    const validSources: readonly VideoCandidate['source'][] = [
      'flow_auto_ingest',
      'upload',
      'comfyui',
      'agent',
      'demo',
    ];
    return arr.map((vItem, idx) => {
      const v = isRecord(vItem) ? vItem : {};
      const srcRaw = v.source;
      const source: VideoCandidate['source'] =
        typeof srcRaw === 'string' && (validSources as readonly string[]).includes(srcRaw)
          ? (srcRaw as VideoCandidate['source'])
          : 'upload';
      return {
        id: asString(v.id, `vid_${idx + 1}`),
        path: asString(v.path, ''),
        source,
        durationSec: asNumber(v.durationSec, 4),
        createdAt: asString(v.createdAt, new Date().toISOString()),
        width: typeof v.width === 'number' ? v.width : undefined,
        height: typeof v.height === 'number' ? v.height : undefined,
        hasEmbeddedAudio: typeof v.hasEmbeddedAudio === 'boolean' ? v.hasEmbeddedAudio : undefined,
        notes: asOptionalString(v.notes),
      };
    });
  };

  const shots: ShotItem[] = shotsRaw.map((shItem, idx) => {
    const sh = isRecord(shItem) ? shItem : {};
    const shotId = asString(sh.id, `shot_${String(idx + 1).padStart(2, '0')}`);
    const shotSizeRaw = sh.shotSize;
    const shotSize: ShotSize =
      typeof shotSizeRaw === 'string' && (validShotSizes as readonly string[]).includes(shotSizeRaw)
        ? (shotSizeRaw as ShotSize)
        : 'MS';

    const variantMap: Record<string, string> = {};
    if (isRecord(sh.variantMap)) {
      for (const [k, v] of Object.entries(sh.variantMap)) {
        if (typeof v === 'string') {
          variantMap[k] = v;
        }
      }
    }

    const audioRaw = isRecord(sh.audioTracks) ? sh.audioTracks : {};
    const validDialogueEngines: readonly NonNullable<ShotAudioTracks['dialogueEngine']>[] = [
      'edge-tts',
      'cosyvoice',
      'gpt-sovits',
      'extracted',
      'demo',
    ];
    const validStemModes: readonly NonNullable<ShotAudioTracks['stemMode']>[] = [
      'none',
      'ffmpeg_fast',
      'demucs_htdemucs',
      'demo',
    ];

    const audioTracks: ShotAudioTracks = {
      dialogueTtsPath: asOptionalString(audioRaw.dialogueTtsPath),
      dialogueDurationSec:
        typeof audioRaw.dialogueDurationSec === 'number' ? audioRaw.dialogueDurationSec : undefined,
      dialogueEngine:
        typeof audioRaw.dialogueEngine === 'string' &&
        (validDialogueEngines as readonly string[]).includes(audioRaw.dialogueEngine)
          ? (audioRaw.dialogueEngine as ShotAudioTracks['dialogueEngine'])
          : undefined,
      vocalsStemPath: asOptionalString(audioRaw.vocalsStemPath),
      ambienceStemPath: asOptionalString(audioRaw.ambienceStemPath),
      ambienceGainDb: typeof audioRaw.ambienceGainDb === 'number' ? audioRaw.ambienceGainDb : -6,
      sfxPath: asOptionalString(audioRaw.sfxPath),
      stemMode:
        typeof audioRaw.stemMode === 'string' &&
        (validStemModes as readonly string[]).includes(audioRaw.stemMode)
          ? (audioRaw.stemMode as ShotAudioTracks['stemMode'])
          : undefined,
    };

    let continuityAudit: ContinuityAuditReport | undefined;
    if (isRecord(sh.continuityAudit)) {
      const ca = sh.continuityAudit;
      const issuesRaw = Array.isArray(ca.issues) ? ca.issues : [];
      continuityAudit = {
        passed: asBoolean(ca.passed, true),
        score: asNumber(ca.score, 100),
        checkedAt: asString(ca.checkedAt, new Date().toISOString()),
        issues: issuesRaw.map((iss) => {
          const iRec = isRecord(iss) ? iss : {};
          const sev =
            iRec.severity === 'error' || iRec.severity === 'warning' ? iRec.severity : 'info';
          const cat =
            iRec.category === 'axis_180' ||
            iRec.category === 'wardrobe' ||
            iRec.category === 'prop' ||
            iRec.category === 'lighting' ||
            iRec.category === 'framing'
              ? iRec.category
              : 'framing';
          return {
            severity: sev,
            category: cat,
            message: asString(iRec.message, ''),
          };
        }),
      };
    }

    const rigA = normalizeCameraRig(sh.cameraRigA, `${shotId}_cam_a`);
    const rigB = isRecord(sh.cameraRigB)
      ? normalizeCameraRig(sh.cameraRigB, `${shotId}_cam_b`)
      : undefined;

    const kfA = normalizeImageCandidates(sh.keyframeACandidates);
    const kfB = normalizeImageCandidates(sh.keyframeBCandidates);
    const vids = normalizeVideoCandidates(sh.videoCandidates);

    const validStatuses: readonly ShotProductionStatus[] = [
      'planned',
      'blockout_ready',
      'keyframe_ready',
      'video_ready',
      'approved',
    ];
    const defaultStatus: ShotProductionStatus =
      vids.length > 0
        ? 'video_ready'
        : kfA.length > 0
          ? 'keyframe_ready'
          : asOptionalString(sh.blockoutAPath)
            ? 'blockout_ready'
            : 'planned';

    return {
      id: shotId,
      sceneId: asString(sh.sceneId, scenes[0]?.id ?? 'sc01'),
      index: asNumber(sh.index, idx + 1),
      title: asOptionalString(sh.title),
      shotSize,
      focalLengthMm: isFocalLengthMm(sh.focalLengthMm) ? sh.focalLengthMm : rigA.focalLengthMm,
      cameraPreset: rigA.preset,
      interpolationMode: sh.interpolationMode === 'start_end' ? 'start_end' : 'single',
      durationSec: asNumber(sh.durationSec, 4),
      trimInSec: typeof sh.trimInSec === 'number' ? sh.trimInSec : undefined,
      trimOutSec: typeof sh.trimOutSec === 'number' ? sh.trimOutSec : undefined,
      characterIds: Array.isArray(sh.characterIds)
        ? sh.characterIds.filter((x): x is string => typeof x === 'string')
        : [],
      variantMap,
      locationId: asString(sh.locationId, scenes[0]?.locationId ?? 'loc_1'),
      propIds: Array.isArray(sh.propIds)
        ? sh.propIds.filter((x): x is string => typeof x === 'string')
        : [],
      actionSummary: asString(sh.actionSummary, ''),
      motionDescription: asString(sh.motionDescription, ''),
      speakerCharacterId: asOptionalString(sh.speakerCharacterId),
      dialogue: asString(sh.dialogue, ''),
      veoPrompt: asString(sh.veoPrompt, ''),
      negativePrompt: asOptionalString(sh.negativePrompt),
      cameraRigA: rigA,
      cameraRigB: rigB,
      blockoutAPath: asOptionalString(sh.blockoutAPath),
      blockoutBPath: asOptionalString(sh.blockoutBPath),
      keyframeACandidates: kfA,
      keyframeBCandidates: kfB,
      activeKeyframeAId: asOptionalString(sh.activeKeyframeAId) ?? kfA[0]?.id,
      activeKeyframeBId: asOptionalString(sh.activeKeyframeBId) ?? kfB[0]?.id,
      videoCandidates: vids,
      activeVideoId: asOptionalString(sh.activeVideoId) ?? vids[0]?.id,
      audioTracks,
      continuityAudit,
      status:
        typeof sh.status === 'string' && (validStatuses as readonly string[]).includes(sh.status)
          ? (sh.status as ShotProductionStatus)
          : defaultStatus,
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    episodeId: asString(rec.episodeId, fallbackEpisodeId),
    title: asString(rec.title, '第 1 集分镜表'),
    scenes,
    shots,
  };
}

export function normalizeQueue(raw: unknown, fallbackProjectId = 'default'): AgentQueueFile {
  const rec = isRecord(raw) ? raw : {};
  const tasksRaw = Array.isArray(rec.tasks) ? rec.tasks : [];
  const nowIso = new Date().toISOString();

  const validTypes: readonly AgentQueueTaskType[] = [
    'bible_character_master',
    'bible_character_grid',
    'bible_location_concept',
    'bible_prop_ref',
    'shot_keyframe_a',
    'shot_keyframe_b',
    'shot_video_veo',
    'shot_audio_tts',
    'shot_stem_split',
    'shot_continuity_audit',
    'script_idea2drama',
    'script_novel2drama',
  ];
  const validStatuses: readonly AgentQueueStatus[] = [
    'pending',
    'processing',
    'completed',
    'failed',
    'cancelled',
  ];

  const tasks: AgentQueueTask[] = tasksRaw.map((tItem, idx) => {
    const t = isRecord(tItem) ? tItem : {};
    const type: AgentQueueTaskType =
      typeof t.type === 'string' && (validTypes as readonly string[]).includes(t.type)
        ? (t.type as AgentQueueTaskType)
        : 'shot_keyframe_a';
    const status: AgentQueueStatus =
      typeof t.status === 'string' && (validStatuses as readonly string[]).includes(t.status)
        ? (t.status as AgentQueueStatus)
        : 'pending';
    return {
      id: asString(t.id, `task_${Date.now()}_${idx + 1}`),
      type,
      status,
      projectId: asString(t.projectId, asString(rec.projectId, fallbackProjectId)),
      episodeId: asOptionalString(t.episodeId),
      sceneId: asOptionalString(t.sceneId),
      shotId: asOptionalString(t.shotId),
      targetAssetId: asOptionalString(t.targetAssetId),
      variantId: asOptionalString(t.variantId),
      aspectRatio: isAspectRatio(t.aspectRatio) ? t.aspectRatio : '16:9',
      title: asString(t.title, `Task ${idx + 1}`),
      prompt: asString(t.prompt, ''),
      referenceImages: Array.isArray(t.referenceImages)
        ? t.referenceImages.filter((x): x is string => typeof x === 'string')
        : [],
      outputRelativePath: asString(t.outputRelativePath, `bible/generated_${idx + 1}.png`),
      resultPath: asOptionalString(t.resultPath),
      errorMessage: asOptionalString(t.errorMessage),
      createdAt: asString(t.createdAt, nowIso),
      updatedAt: asString(t.updatedAt, nowIso),
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: asString(rec.projectId, fallbackProjectId),
    updatedAt: asString(rec.updatedAt, nowIso),
    tasks,
  };
}

export function normalizeSettings(
  raw: unknown,
  defaultDownloadsDir = '',
  defaultJianyingDir = '',
): LocalComputeSettings {
  const rec = isRecord(raw) ? raw : {};
  const validEncoders: readonly EncoderOverride[] = [
    'auto',
    'h264_nvenc',
    'h264_videotoolbox',
    'h264_amf',
    'h264_qsv',
    'libx264',
  ];
  const overrideRaw = rec.preferredEncoderOverride;
  const preferredEncoderOverride: EncoderOverride =
    typeof overrideRaw === 'string' && (validEncoders as readonly string[]).includes(overrideRaw)
      ? (overrideRaw as EncoderOverride)
      : 'auto';

  return {
    schemaVersion: SCHEMA_VERSION,
    downloadsWatchDir: asString(rec.downloadsWatchDir, defaultDownloadsDir),
    autoIngestDownloads: asBoolean(rec.autoIngestDownloads, true),
    jianyingDraftRoot: asString(rec.jianyingDraftRoot, defaultJianyingDir),
    preferredEncoderOverride,
    comfyuiUrl: asString(rec.comfyuiUrl, 'http://127.0.0.1:8188'),
    comfyuiEnabled: asBoolean(rec.comfyuiEnabled, false),
    voiceCloneEngine: rec.voiceCloneEngine === 'gpt-sovits' ? 'gpt-sovits' : 'cosyvoice',
    voiceCloneUrl: asString(rec.voiceCloneUrl, 'http://127.0.0.1:9880'),
    voiceCloneEnabled: asBoolean(rec.voiceCloneEnabled, false),
  };
}
