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
  projectsRootDir?: string;
  googleDriveSyncDir?: string;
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

export type DriveSyncMode = 'drivefs' | 'gdrive_cli' | 'offline';

export interface DriveRemoteProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface GoogleDriveSyncStatus {
  available: boolean;
  driveRootDir: string;
  projectTargetDir: string;
  colabDrivePath?: string;
  existsOnDrive: boolean;
  lastSyncedAt?: string;
  /** v3: projects found under the Drive studio root (cross-PC discovery). */
  remoteProjects?: DriveRemoteProjectSummary[];
  /** v3: which transport is active for this machine. */
  syncMode?: DriveSyncMode;
  /** v3: `updatedAt` of the shared `99_系统工程档案/sync_manifest.json`. */
  manifestSyncedAt?: string;
}

/** v3: one file row in the cross-PC three-way sync manifest (keyed by POSIX project-relative path). */
export interface DriveSyncFileEntry {
  size: number;
  mtimeMs: number;
  sha1?: string;
  machineId?: string;
}

/** v3: `99_系统工程档案/sync_manifest.json`, synced with the project so every PC sees the last agreed state. */
export interface DriveSyncManifest {
  schemaVersion: number;
  projectId: string;
  updatedAt: string;
  machineId?: string;
  files: Record<string, DriveSyncFileEntry>;
}

export interface GoogleDriveSyncResult {
  ok: boolean;
  projectId: string;
  projectTitle: string;
  targetDir: string;
  colabDrivePath?: string;
  pushedCount: number;
  pulledCount: number;
  registeredEpisodes: string[];
  registeredCount: number;
  receiptErrors: string[];
  totalFiles: number;
  syncedAt: string;
  /** v3: project-relative paths where `.conflict-<host>` sidecars were preserved. */
  conflicts?: string[];
  syncMode?: DriveSyncMode;
  conversationId?: string;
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
  gridCandidates?: MediaCandidate[];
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
  masterCandidates?: MediaCandidate[];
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
  conceptCandidates?: MediaCandidate[];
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
  refCandidates?: MediaCandidate[];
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

export type DailiesReviewer = 'antigravity' | 'heuristic' | 'director';

export type DailiesIssueCategory =
  | 'identity'
  | 'axis_180'
  | 'wardrobe'
  | 'prop'
  | 'lighting'
  | 'framing'
  | 'motion_artifact';

export interface CandidateDailiesIssue {
  severity: 'info' | 'warning' | 'error';
  category: DailiesIssueCategory;
  message: string;
  timestampSec?: number;
}

/** v3: per-candidate AI Dailies verdict rendered as `★ AI 首选` / `⚠ 穿帮提示`. */
export interface CandidateDailiesReview {
  score: number;
  boneMatchScore?: number;
  compositionScore?: number;
  recommended: boolean;
  passed: boolean;
  warnings: string[];
  summary: string;
  issues?: CandidateDailiesIssue[];
  recommendedTrimInSec?: number;
  recommendedTrimOutSec?: number;
  reviewedBy: DailiesReviewer;
  reviewedAt: string;
}

export interface MediaCandidate {
  id: string;
  path: string;
  source: 'agent' | 'flow' | 'gemini' | 'comfyui' | 'upload' | 'blockout' | 'colab' | 'demo';
  prompt?: string;
  createdAt: string;
  width?: number;
  height?: number;
  notes?: string;
  dailiesReview?: CandidateDailiesReview;
}

export interface VideoCandidate {
  id: string;
  path: string;
  source: 'flow_auto_ingest' | 'flow' | 'upload' | 'comfyui' | 'agent' | 'colab' | 'demo';
  durationSec: number;
  createdAt: string;
  width?: number;
  height?: number;
  hasEmbeddedAudio?: boolean;
  notes?: string;
  dailiesReview?: CandidateDailiesReview;
}

export interface BgmCandidate {
  id: string;
  title: string;
  path: string;
  source: 'flow_music' | 'upload' | 'colab' | 'agent' | 'demo';
  prompt?: string;
  durationSec: number;
  createdAt: string;
  notes?: string;
}

export interface BgmMuteWindow {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
}

export interface EpisodeBgmSettings {
  activeBgmId?: string;
  volumeDb: number;
  duckUnderDialogue: boolean;
  muteWindows?: BgmMuteWindow[];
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
  /** v3 Gate 3: director verdict on the current takes. */
  dailiesStatus?: ShotDailiesStatus;
  retakeNote?: string;
}

export type ShotDailiesStatus = 'pending' | 'passed' | 'retake_requested';

export interface Storyboard {
  schemaVersion: number;
  episodeId: string;
  title: string;
  scenes: SceneItem[];
  shots: ShotItem[];
  bgmCandidates?: BgmCandidate[];
  bgmSettings?: EpisodeBgmSettings;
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

export type StoryPhaseId = 'outline' | 'cast_sets' | 'beats_blocking' | 'shoot_deliver';
export type StoryPhaseStatus = 'locked' | 'active' | 'approved';
export type StoryBeatKind = 'opening_hook' | 'escalation' | 'turn' | 'climax' | 'cliffhanger';

export interface StoryCastDraft {
  id: string;
  name: string;
  role: string;
  personalityAndArc: string;
  boneStructurePrompt: string;
  wardrobeVariants: Array<{
    id: string;
    name: string;
    wardrobePrompt: string;
  }>;
  mannequinColor: string;
  heightCm: number;
  defaultVoice: string;
}

export interface StoryLocationDraft {
  id: string;
  name: string;
  roomPreset: RoomPresetId;
  lightingMood: string;
  compassNotes: string;
  dramaticFunction: string;
}

export interface StoryPropDraft {
  id: string;
  name: string;
  category: PropCategory;
  anchorPrompt: string;
  storySignificance: string;
}

export interface StoryBeatItem {
  id: string;
  index: number;
  beatType: StoryBeatKind;
  sceneTitle: string;
  locationDraftId: string;
  characterDraftIds: string[];
  speakerName?: string;
  narrativeText: string;
  dialogue: string;
  subtextAndEmotion: string;
  shotSize: ShotSize;
  focalLengthMm: FocalLengthMm;
  cameraPreset: CameraPresetType;
  interpolationMode: InterpolationMode;
  durationSec: number;
  blockingSuggestion: string;
  soundAndFoley: string;
  linkedShotId?: string;
  needsSync?: boolean;
}

export interface StorySopSpecRow {
  folderOrKey: string;
  purpose: string;
  namingExample: string;
}

export interface MasterSopStep {
  stepNumber: number;
  phase: StoryPhaseId;
  title: string;
  whyExplanation: string;
  actionLabel: string;
  specRows?: StorySopSpecRow[];
  completed?: boolean;
}

export interface StoryBlueprint {
  schemaVersion: number;
  projectId: string;
  episodeId: string;
  rawPremise: string;
  genre: string;
  tone: string;
  filmStockPrompt?: string;
  targetDurationSec: number;
  currentPhase: StoryPhaseId;
  phaseStatuses: Record<StoryPhaseId, StoryPhaseStatus>;
  logline: string;
  openingHook3s: string;
  coreConflict: string;
  midpointReversal: string;
  endingCliffhanger: string;
  directorNotes: string;
  soundDesignNotes?: string;
  lightingArcNotes?: string;
  sopMarkdown?: string;
  masterSopSteps?: MasterSopStep[];
  generatedBy: 'local_dramaturgy' | 'local_ollama' | 'agent_co_director' | 'gemini_import' | 'seed';
  ollamaAvailable?: boolean;
  ollamaModel?: string;
  castDrafts: StoryCastDraft[];
  locationDrafts: StoryLocationDraft[];
  propDrafts: StoryPropDraft[];
  beats: StoryBeatItem[];
  updatedAt: string;
}

export type ExternalConnectorId = 'flow' | 'flow_music' | 'gemini' | 'colab';

export interface ConnectorServiceStatus {
  id: ExternalConnectorId;
  labelZh: string;
  url: string;
  tabOpen: boolean;
  ready: boolean;
  busy: boolean;
  activeTaskCount: number;
  statusText?: string;
  lastActivityAt?: string;
}

export type ExternalConnectorJobKind =
  | 'flow_image'
  | 'flow_video'
  | 'flow_pull'
  | 'flow_music_generate'
  | 'flow_music_pull'
  | 'gemini_prompt'
  | 'gemini_pull'
  | 'colab_run'
  | 'colab_pull';

export interface ExternalConnectorJob {
  id: string;
  connector: ExternalConnectorId;
  kind: ExternalConnectorJobKind;
  status: 'queued' | 'running' | 'thinking' | 'completed' | 'failed';
  projectId: string;
  episodeId: string;
  stepNumber?: number;
  actionId?: string;
  targetRole?: CoachTargetRole;
  targetEntityId?: string;
  shotId?: string;
  title: string;
  progressText?: string;
  candidatePaths?: string[];
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GeminiBridgeStatus {
  connected: boolean;
  extensionVersion?: string;
  geminiTabOpen: boolean;
  geminiLoggedIn: boolean;
  geminiThinking?: boolean;
  activeConversationUrl?: string;
  flowTabOpen?: boolean;
  flowReady?: boolean;
  flowActiveUrl?: string;
  flowMusicTabOpen?: boolean;
  flowMusicReady?: boolean;
  flowMusicActiveUrl?: string;
  colabTabOpen?: boolean;
  colabReady?: boolean;
  colabActiveUrl?: string;
  colabRuntimeState?: 'idle' | 'running' | 'completed' | 'error';
  /** v3: NotebookLM tab (no public API; read-only citation digest bridge). */
  notebookLmTabOpen?: boolean;
  notebookLmReady?: boolean;
  connectors?: Record<ExternalConnectorId, ConnectorServiceStatus>;
  activeJobs?: ExternalConnectorJob[];
  /** v3: the slot that passive Flow / download captures are routed into right now. */
  activeSlotLease?: ActiveSlotLease | null;
  extensionDirPath: string;
  busy: boolean;
  lastError?: string;
  updatedAt: string;
}

// ============================================================================
// StageCut v3 — Producer Gates, Active Slot Lease, Colab GPU Queue, Workspace Links
// ============================================================================

export type ProducerGateId = 'gate1_cast_sets' | 'gate2_animatic' | 'gate3_dailies';

/**
 * v3: the single "currently focused" Bible / shot slot. Passive captures (manual Flow
 * clicks, Downloads auto-ingest) land only in the slot named by the live lease, so
 * nothing pollutes another shot.
 */
export interface ActiveSlotLease {
  leaseId: string;
  projectId: string;
  episodeId: string;
  gate: ProducerGateId;
  targetRole: CoachTargetRole;
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  actionId?: string;
  label?: string;
  updatedAt: string;
}

export type ColabGpuOperator =
  | 'voice_clone_batch'
  | 'demucs_stems_batch'
  | 'video_upscale_interp'
  | 'color_match_batch';

export type ColabQueueTaskStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ColabQueueTask {
  id: string;
  operator: ColabGpuOperator;
  status: ColabQueueTaskStatus;
  projectId: string;
  episodeId?: string;
  shotIds: string[];
  /** POSIX paths relative to `projects/<projectId>/`. */
  inputRelativePaths: string[];
  /** POSIX directory relative to `projects/<projectId>/`, e.g. `06_配音与环境音效/colab`. */
  outputRelativeDir: string;
  params?: Record<string, string | number | boolean>;
  receiptRelativePaths?: string[];
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

/** v3: `99_系统工程档案/colab_queue.json`. */
export interface ColabQueueFile {
  schemaVersion: number;
  projectId: string;
  updatedAt: string;
  tasks: ColabQueueTask[];
}

/** v3: `99_系统工程档案/workspace_links.json` (Google Docs / Sheets / NotebookLM bindings). */
export interface WorkspaceLinksFile {
  schemaVersion: number;
  scriptDocId?: string;
  scriptDocUrl?: string;
  scriptTabId?: string;
  notebookLmUrl?: string;
  scheduleSheetId?: string;
  scheduleSheetUrl?: string;
  lastSyncedAt?: string;
}

export type CoachActionKind =
  | 'flow_image'
  | 'gemini_image'
  | 'flow_video'
  | 'flow_music'
  | 'colab_code'
  | 'copy_prompt';

export type CoachTargetRole =
  | 'character_master'
  | 'character_grid'
  | 'location_master'
  | 'prop_master'
  | 'shot_keyframe_a'
  | 'shot_keyframe_b'
  | 'episode_bgm'
  | 'general';

export interface CoachStepActionCard {
  id: string;
  kind: CoachActionKind;
  title: string;
  targetFileName?: string;
  targetRole?: CoachTargetRole;
  targetEntityId?: string;
  promptOrCode: string;
  referencePaths?: string[];
  resultRelativePath?: string;
  candidatePaths?: string[];
  status?: 'idle' | 'running' | 'done' | 'error';
}

export interface CoachTurnMessage {
  id: string;
  role: 'director' | 'gemini';
  content: string;
  createdAt: string;
  images?: string[];
}

export interface CoachStepNode {
  stepNumber: number;
  title: string;
  summary: string;
  status: 'locked' | 'active' | 'completed';
  stageGroup?: string;
  lessonMarkdown: string;
  acceptanceCriteria: string[];
  actions: CoachStepActionCard[];
  turns: CoachTurnMessage[];
}

export type StoryIdeationMode = 'expand_3' | 'polish' | 'surprise';

export function isStoryIdeationMode(val: unknown): val is StoryIdeationMode {
  return val === 'expand_3' || val === 'polish' || val === 'surprise';
}

export interface StoryPitchOption {
  id: string;
  title: string;
  genre: string;
  hook: string;
  premise: string;
  twist: string;
  aspectRatio: AspectRatio;
  filmStockPrompt: string;
  shotCount: number;
}

export interface StoryIdeationResult {
  source: 'gemini_web' | 'local_fallback';
  mode: StoryIdeationMode;
  options: StoryPitchOption[];
  conversationUrl?: string;
  note?: string;
  fallbackReason?: 'offline' | 'not_logged_in' | 'manual_offline';
  hasMoreOffline?: boolean;
}

export interface GeminiCoachSession {
  schemaVersion: number;
  projectId: string;
  episodeId: string;
  projectDiskPath?: string;
  colabDrivePath?: string;
  conversationUrl?: string;
  sourceMode: 'gemini_web' | 'local_ollama' | 'offline_guide';
  aspectRatio: AspectRatio;
  fps: number;
  filmStockPrompt: string;
  rawPremise: string;
  genre: string;
  overviewMarkdown: string;
  directorySpec: StorySopSpecRow[];
  activeStepNumber: number;
  steps: CoachStepNode[];
  /** Lifecycle status for decoupled async Gemini initialization ('ready' when omitted for backward compatibility). */
  initStatus?: 'planning' | 'ready' | 'failed';
  /** Human-readable error message when async initialization fails or times out (project preserved for recovery). */
  initError?: string;
  streamingStepNumber?: number;
  streamingMarkdown?: string;
  updatedAt: string;
}

export type WsEventType =
  | 'connected'
  | 'project:updated'
  | 'bible:updated'
  | 'storyboard:updated'
  | 'stage_layout:updated'
  | 'blueprint:updated'
  | 'queue:updated'
  | 'media:ingested'
  | 'audio:processed'
  | 'export:progress'
  | 'export:completed'
  | 'settings:updated'
  | 'hardware:updated'
  | 'gemini:bridge_status'
  | 'gemini:stream_chunk'
  | 'gemini:turn_done'
  | 'gemini:turn_error'
  | 'connector:job_updated'
  | 'catch_pool:updated'
  | 'bgm:updated'
  | 'coach:updated';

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

export function normalizeCameraRig(raw: unknown, fallbackId = 'cam_default'): StageCameraRig {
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

function asOptionalFiniteNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function clampScore(val: unknown): number {
  const n = asNumber(val, 0);
  return Math.max(0, Math.min(100, Math.round(n)));
}

function asStringList(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((x): x is string => typeof x === 'string') : [];
}

function isProducerGateId(val: unknown): val is ProducerGateId {
  return val === 'gate1_cast_sets' || val === 'gate2_animatic' || val === 'gate3_dailies';
}

/** v3: returns `undefined` for missing/garbled reviews so legacy candidates stay untouched. */
export function normalizeCandidateDailiesReview(raw: unknown): CandidateDailiesReview | undefined {
  if (!isRecord(raw) || typeof raw.score !== 'number') return undefined;
  const validCategories: readonly DailiesIssueCategory[] = [
    'identity',
    'axis_180',
    'wardrobe',
    'prop',
    'lighting',
    'framing',
    'motion_artifact',
  ];
  const issues: CandidateDailiesIssue[] = Array.isArray(raw.issues)
    ? raw.issues
        .filter(isRecord)
        .map((iss): CandidateDailiesIssue => ({
          severity:
            iss.severity === 'error' || iss.severity === 'warning' ? iss.severity : 'info',
          category:
            typeof iss.category === 'string' &&
            (validCategories as readonly string[]).includes(iss.category)
              ? (iss.category as DailiesIssueCategory)
              : 'framing',
          message: asString(iss.message, ''),
          timestampSec: asOptionalFiniteNumber(iss.timestampSec),
        }))
        .filter((iss) => iss.message.trim().length > 0)
    : [];
  const reviewedBy: DailiesReviewer =
    raw.reviewedBy === 'antigravity' || raw.reviewedBy === 'director' ? raw.reviewedBy : 'heuristic';
  return {
    score: clampScore(raw.score),
    boneMatchScore:
      typeof raw.boneMatchScore === 'number' ? clampScore(raw.boneMatchScore) : undefined,
    compositionScore:
      typeof raw.compositionScore === 'number' ? clampScore(raw.compositionScore) : undefined,
    recommended: asBoolean(raw.recommended, false),
    passed: asBoolean(raw.passed, false),
    warnings: asStringList(raw.warnings),
    summary: asString(raw.summary, ''),
    issues: issues.length > 0 ? issues : undefined,
    recommendedTrimInSec: asOptionalFiniteNumber(raw.recommendedTrimInSec),
    recommendedTrimOutSec: asOptionalFiniteNumber(raw.recommendedTrimOutSec),
    reviewedBy,
    reviewedAt: asString(raw.reviewedAt, new Date().toISOString()),
  };
}

/** v3: `null` when the lease is absent or unusable (no project/episode/gate/role). */
export function normalizeActiveSlotLease(raw: unknown): ActiveSlotLease | null {
  if (!isRecord(raw)) return null;
  const projectId = asOptionalString(raw.projectId);
  const episodeId = asOptionalString(raw.episodeId);
  if (!projectId || !episodeId || !isProducerGateId(raw.gate) || !isCoachTargetRole(raw.targetRole)) {
    return null;
  }
  const updatedAt = asString(raw.updatedAt, new Date().toISOString());
  return {
    leaseId: asString(raw.leaseId, `lease_${Date.parse(updatedAt) || Date.now()}`),
    projectId,
    episodeId,
    gate: raw.gate,
    targetRole: raw.targetRole,
    targetEntityId: asOptionalString(raw.targetEntityId),
    variantId: asOptionalString(raw.variantId),
    shotId: asOptionalString(raw.shotId),
    actionId: asOptionalString(raw.actionId),
    label: asOptionalString(raw.label),
    updatedAt,
  };
}

export function normalizeColabQueue(raw: unknown, fallbackProjectId = ''): ColabQueueFile {
  const rec = isRecord(raw) ? raw : {};
  const nowIso = new Date().toISOString();
  const projectId = asString(rec.projectId, fallbackProjectId);
  const validOperators: readonly ColabGpuOperator[] = [
    'voice_clone_batch',
    'demucs_stems_batch',
    'video_upscale_interp',
    'color_match_batch',
  ];
  const validStatuses: readonly ColabQueueTaskStatus[] = [
    'pending',
    'running',
    'completed',
    'failed',
    'cancelled',
  ];
  const tasks: ColabQueueTask[] = (Array.isArray(rec.tasks) ? rec.tasks : [])
    .filter(isRecord)
    .filter(
      (t) => typeof t.operator === 'string' && (validOperators as readonly string[]).includes(t.operator),
    )
    .map((t, idx) => {
      const params: Record<string, string | number | boolean> = {};
      if (isRecord(t.params)) {
        for (const [k, v] of Object.entries(t.params)) {
          if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
            params[k] = v;
          }
        }
      }
      const receipts = asStringList(t.receiptRelativePaths);
      return {
        id: asString(t.id, `colab_${idx + 1}`),
        operator: t.operator as ColabGpuOperator,
        status:
          typeof t.status === 'string' && (validStatuses as readonly string[]).includes(t.status)
            ? (t.status as ColabQueueTaskStatus)
            : 'pending',
        projectId: asString(t.projectId, projectId),
        episodeId: asOptionalString(t.episodeId),
        shotIds: asStringList(t.shotIds),
        inputRelativePaths: asStringList(t.inputRelativePaths).map((p) => p.replace(/\\/g, '/')),
        outputRelativeDir: asString(t.outputRelativeDir, '').replace(/\\/g, '/'),
        params: Object.keys(params).length > 0 ? params : undefined,
        receiptRelativePaths: receipts.length > 0 ? receipts : undefined,
        errorMessage: asOptionalString(t.errorMessage),
        createdAt: asString(t.createdAt, nowIso),
        updatedAt: asString(t.updatedAt, nowIso),
      };
    });
  return {
    schemaVersion: SCHEMA_VERSION,
    projectId,
    updatedAt: asString(rec.updatedAt, nowIso),
    tasks,
  };
}

export function normalizeWorkspaceLinks(raw: unknown): WorkspaceLinksFile {
  const rec = isRecord(raw) ? raw : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    scriptDocId: asOptionalString(rec.scriptDocId),
    scriptDocUrl: asOptionalString(rec.scriptDocUrl),
    scriptTabId: asOptionalString(rec.scriptTabId),
    notebookLmUrl: asOptionalString(rec.notebookLmUrl),
    scheduleSheetId: asOptionalString(rec.scheduleSheetId),
    scheduleSheetUrl: asOptionalString(rec.scheduleSheetUrl),
    lastSyncedAt: asOptionalString(rec.lastSyncedAt),
  };
}

export function normalizeDriveSyncManifest(raw: unknown, fallbackProjectId = ''): DriveSyncManifest {
  const rec = isRecord(raw) ? raw : {};
  const files: Record<string, DriveSyncFileEntry> = {};
  if (isRecord(rec.files)) {
    for (const [relRaw, entryRaw] of Object.entries(rec.files)) {
      const rel = relRaw.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel || rel.split('/').includes('..') || !isRecord(entryRaw)) continue;
      const size = asOptionalFiniteNumber(entryRaw.size);
      const mtimeMs = asOptionalFiniteNumber(entryRaw.mtimeMs);
      if (size === undefined || mtimeMs === undefined || size < 0) continue;
      files[rel] = {
        size,
        mtimeMs,
        sha1: asOptionalString(entryRaw.sha1),
        machineId: asOptionalString(entryRaw.machineId),
      };
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: asString(rec.projectId, fallbackProjectId),
    updatedAt: asString(rec.updatedAt, new Date(0).toISOString()),
    machineId: asOptionalString(rec.machineId),
    files,
  };
}

export function normalizeMediaCandidateList(arr: unknown, prefix = 'cand'): MediaCandidate[] {
  if (!Array.isArray(arr)) return [];
  const validSources: readonly MediaCandidate['source'][] = [
    'flow',
    'gemini',
    'colab',
    'agent',
    'comfyui',
    'upload',
    'blockout',
    'demo',
  ];
  return arr
    .map((cItem, idx) => {
      const c = isRecord(cItem) ? cItem : {};
      const pathVal = asString(c.path, '').trim();
      if (!pathVal) return null;
      const srcRaw = c.source;
      const source: MediaCandidate['source'] =
        typeof srcRaw === 'string' && (validSources as readonly string[]).includes(srcRaw)
          ? (srcRaw as MediaCandidate['source'])
          : 'upload';
      const candidate: MediaCandidate = {
        id: asString(c.id, `${prefix}_${idx + 1}`),
        path: pathVal,
        source,
        prompt: asOptionalString(c.prompt),
        createdAt: asString(c.createdAt, new Date().toISOString()),
        width: typeof c.width === 'number' ? c.width : undefined,
        height: typeof c.height === 'number' ? c.height : undefined,
        notes: asOptionalString(c.notes),
      };
      const dailiesReview = normalizeCandidateDailiesReview(c.dailiesReview);
      if (dailiesReview) candidate.dailiesReview = dailiesReview;
      return candidate;
    })
    .filter((item): item is MediaCandidate => item !== null);
}

export function normalizeBible(raw: unknown): SeriesBible {
  const rec = isRecord(raw) ? raw : {};
  const charsRaw = Array.isArray(rec.characters) ? rec.characters : [];
  const locsRaw = Array.isArray(rec.locations) ? rec.locations : [];
  const propsRaw = Array.isArray(rec.props) ? rec.props : [];

  const normalizeStatus = (val: unknown): AssetGenerationStatus =>
    val === 'queued' || val === 'ready' ? val : 'draft';
  const isRasterAssetImage = (rel?: string): boolean =>
    Boolean(rel && /\.(png|jpe?g|webp)$/i.test(rel.trim()));

  const characters: CharacterAsset[] = charsRaw.map((item, idx) => {
    const c = isRecord(item) ? item : {};
    const charId = asString(c.id, `char_${idx + 1}`);
    const variantsRaw = Array.isArray(c.variants) ? c.variants : [];
    const variants: CharacterVariant[] =
      variantsRaw.length > 0
        ? variantsRaw.map((vItem, vIdx) => {
            const v = isRecord(vItem) ? vItem : {};
            const gridImg = asOptionalString(v.gridImage2x2);
            const gridCandidates = normalizeMediaCandidateList(v.gridCandidates, `${charId}_grid`);
            return {
              id: asString(v.id, `${charId}_var_${vIdx + 1}`),
              name: asString(v.name, vIdx === 0 ? '默认造型' : `造型 ${vIdx + 1}`),
              wardrobePrompt: asString(v.wardrobePrompt, ''),
              gridImage2x2: gridImg,
              gridCandidates: gridCandidates.length > 0 ? gridCandidates : undefined,
              status: isRasterAssetImage(gridImg) ? 'ready' : normalizeStatus(v.status),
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

    const masterCandidates = normalizeMediaCandidateList(c.masterCandidates, `${charId}_master`);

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
      masterCandidates: masterCandidates.length > 0 ? masterCandidates : undefined,
      variants,
    };
  });

  const locations: LocationAsset[] = locsRaw.map((item, idx) => {
    const l = isRecord(item) ? item : {};
    const locId = asString(l.id, `loc_${idx + 1}`);
    const conceptImage = asOptionalString(l.conceptImage);
    const conceptCandidates = normalizeMediaCandidateList(l.conceptCandidates, `${locId}_concept`);
    const customFixtures = Array.isArray(l.customFixtures)
      ? l.customFixtures.map((f, fIdx) => normalizeFixture(f, fIdx))
      : undefined;
    return {
      id: locId,
      name: asString(l.name, `场景 ${idx + 1}`),
      roomPreset: isRoomPresetId(l.roomPreset) ? l.roomPreset : 'interrogation_room',
      compassNotes: asString(l.compassNotes, '北侧主景墙，南侧机位活动区'),
      lightingMood: asString(l.lightingMood, '高反差冷暖对比顶光'),
      environmentPrompt: asOptionalString(l.environmentPrompt),
      conceptImage,
      conceptCandidates: conceptCandidates.length > 0 ? conceptCandidates : undefined,
      customFixtures,
      status: isRasterAssetImage(conceptImage) ? 'ready' : normalizeStatus(l.status),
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
    const propId = asString(p.id, `prop_${idx + 1}`);
    const catRaw = p.category;
    const category: PropCategory =
      typeof catRaw === 'string' && (validPropCategories as readonly string[]).includes(catRaw)
        ? (catRaw as PropCategory)
        : 'token';
    const referenceImage = asOptionalString(p.referenceImage);
    const refCandidates = normalizeMediaCandidateList(p.refCandidates, `${propId}_ref`);
    return {
      id: propId,
      name: asString(p.name, `道具 ${idx + 1}`),
      category,
      anchorPrompt: asString(p.anchorPrompt, ''),
      referenceImage,
      refCandidates: refCandidates.length > 0 ? refCandidates : undefined,
      ownerCharacterId: asOptionalString(p.ownerCharacterId),
      status: isRasterAssetImage(referenceImage) ? 'ready' : normalizeStatus(p.status),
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

  const normalizeImageCandidates = (arr: unknown): MediaCandidate[] =>
    normalizeMediaCandidateList(arr, 'kf');

  const normalizeVideoCandidates = (arr: unknown): VideoCandidate[] => {
    if (!Array.isArray(arr)) return [];
    const validSources: readonly VideoCandidate['source'][] = [
      'colab',
      'flow_auto_ingest',
      'flow',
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
      const video: VideoCandidate = {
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
      const dailiesReview = normalizeCandidateDailiesReview(v.dailiesReview);
      if (dailiesReview) video.dailiesReview = dailiesReview;
      return video;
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
      dailiesStatus:
        sh.dailiesStatus === 'pending' ||
        sh.dailiesStatus === 'passed' ||
        sh.dailiesStatus === 'retake_requested'
          ? sh.dailiesStatus
          : undefined,
      retakeNote: asOptionalString(sh.retakeNote),
    };
  });

  const bgmRaw = Array.isArray(rec.bgmCandidates) ? rec.bgmCandidates : [];
  const validBgmSources: readonly BgmCandidate['source'][] = [
    'flow_music',
    'upload',
    'colab',
    'agent',
    'demo',
  ];
  const bgmCandidates: BgmCandidate[] = bgmRaw
    .map((bItem, idx) => {
      const b = isRecord(bItem) ? bItem : {};
      const pathVal = asString(b.path, '').trim();
      if (!pathVal) return null;
      const srcRaw = b.source;
      const source: BgmCandidate['source'] =
        typeof srcRaw === 'string' && (validBgmSources as readonly string[]).includes(srcRaw)
          ? (srcRaw as BgmCandidate['source'])
          : 'upload';
      const candidate: BgmCandidate = {
        id: asString(b.id, `bgm_${idx + 1}`),
        title: asString(b.title, `候选配乐 ${idx + 1}`),
        path: pathVal,
        source,
        prompt: asOptionalString(b.prompt),
        durationSec: Math.max(1, asNumber(b.durationSec, 30)),
        createdAt: asString(b.createdAt, new Date().toISOString()),
        notes: asOptionalString(b.notes),
      };
      return candidate;
    })
    .filter((item): item is BgmCandidate => item !== null);

  let bgmSettings: EpisodeBgmSettings | undefined;
  if (isRecord(rec.bgmSettings) || bgmCandidates.length > 0) {
    const bs = isRecord(rec.bgmSettings) ? rec.bgmSettings : {};
    const muteRaw = Array.isArray(bs.muteWindows) ? bs.muteWindows : [];
    const muteWindows: BgmMuteWindow[] = muteRaw
      .map((mItem, mIdx) => {
        const m = isRecord(mItem) ? mItem : {};
        const startSec = Math.max(0, asNumber(m.startSec, 0));
        const endSec = Math.max(startSec, asNumber(m.endSec, startSec));
        if (endSec <= startSec) return null;
        return {
          id: asString(m.id, `mute_${mIdx + 1}`),
          label: asString(m.label, `静音卡点 ${mIdx + 1}`),
          startSec,
          endSec,
        };
      })
      .filter((item): item is BgmMuteWindow => item !== null);
    bgmSettings = {
      activeBgmId: asOptionalString(bs.activeBgmId) ?? bgmCandidates[0]?.id,
      volumeDb: Math.max(-36, Math.min(6, asNumber(bs.volumeDb, -8))),
      duckUnderDialogue: asBoolean(bs.duckUnderDialogue, true),
      muteWindows: muteWindows.length > 0 ? muteWindows : undefined,
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    episodeId: asString(rec.episodeId, fallbackEpisodeId),
    title: asString(rec.title, '第 1 集分镜表'),
    scenes,
    shots,
    bgmCandidates: bgmCandidates.length > 0 ? bgmCandidates : undefined,
    bgmSettings,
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
  defaultProjectsRoot = '',
  defaultGoogleDriveSyncDir = '',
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

  const rawProjectsRootDir = asOptionalString(rec.projectsRootDir);
  const rawGoogleDriveSyncDir = asOptionalString(rec.googleDriveSyncDir);

  return {
    schemaVersion: SCHEMA_VERSION,
    projectsRootDir: rawProjectsRootDir ? rawProjectsRootDir.trim() : defaultProjectsRoot,
    googleDriveSyncDir: rawGoogleDriveSyncDir
      ? rawGoogleDriveSyncDir.trim()
      : defaultGoogleDriveSyncDir,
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

export function isStoryPhaseId(val: unknown): val is StoryPhaseId {
  return (
    val === 'outline' ||
    val === 'cast_sets' ||
    val === 'beats_blocking' ||
    val === 'shoot_deliver'
  );
}

export function isStoryPhaseStatus(val: unknown): val is StoryPhaseStatus {
  return val === 'locked' || val === 'active' || val === 'approved';
}

export function isStoryBeatKind(val: unknown): val is StoryBeatKind {
  return (
    val === 'opening_hook' ||
    val === 'escalation' ||
    val === 'turn' ||
    val === 'climax' ||
    val === 'cliffhanger'
  );
}

export function normalizeStoryBlueprint(
  raw: unknown,
  projectId = 'untitled-project',
  episodeId = 'ep01',
): StoryBlueprint {
  const rec = isRecord(raw) ? raw : {};
  const nowIso = new Date().toISOString();

  const currentPhase: StoryPhaseId = isStoryPhaseId(rec.currentPhase)
    ? rec.currentPhase
    : 'outline';

  const statusesRaw = isRecord(rec.phaseStatuses) ? rec.phaseStatuses : {};
  const phaseStatuses: Record<StoryPhaseId, StoryPhaseStatus> = {
    outline: isStoryPhaseStatus(statusesRaw.outline) ? statusesRaw.outline : 'active',
    cast_sets: isStoryPhaseStatus(statusesRaw.cast_sets) ? statusesRaw.cast_sets : 'locked',
    beats_blocking: isStoryPhaseStatus(statusesRaw.beats_blocking)
      ? statusesRaw.beats_blocking
      : 'locked',
    shoot_deliver: isStoryPhaseStatus(statusesRaw.shoot_deliver)
      ? statusesRaw.shoot_deliver
      : 'locked',
  };

  const validGeneratedBy: readonly StoryBlueprint['generatedBy'][] = [
    'local_dramaturgy',
    'local_ollama',
    'agent_co_director',
    'gemini_import',
    'seed',
  ];
  const generatedBy: StoryBlueprint['generatedBy'] =
    typeof rec.generatedBy === 'string' &&
    (validGeneratedBy as readonly string[]).includes(rec.generatedBy)
      ? (rec.generatedBy as StoryBlueprint['generatedBy'])
      : 'local_dramaturgy';

  const sopStepsRaw = Array.isArray(rec.masterSopSteps) ? rec.masterSopSteps : undefined;
  const masterSopSteps: MasterSopStep[] | undefined = sopStepsRaw
    ? sopStepsRaw.map((sItem, idx) => {
        const s = isRecord(sItem) ? sItem : {};
        const rowsRaw = Array.isArray(s.specRows) ? s.specRows : undefined;
        const specRows: StorySopSpecRow[] | undefined = rowsRaw
          ? rowsRaw.map((rItem) => {
              const r = isRecord(rItem) ? rItem : {};
              return {
                folderOrKey: asString(r.folderOrKey, ''),
                purpose: asString(r.purpose, ''),
                namingExample: asString(r.namingExample, ''),
              };
            })
          : undefined;
        const rawStepTitle = asString(s.title, '工业化标准执行步')
          .replace(/^(?:Step\s*\d+|第\s*\d+\s*步)\s*[：:.\-—]\s*/i, '')
          .trim();
        return {
          stepNumber: asNumber(s.stepNumber, idx + 1),
          phase: isStoryPhaseId(s.phase) ? s.phase : 'outline',
          title: rawStepTitle || '工业化标准执行步',
          whyExplanation: asString(s.whyExplanation, ''),
          actionLabel: asString(s.actionLabel, '一键执行本步'),
          specRows,
          completed: typeof s.completed === 'boolean' ? s.completed : undefined,
        };
      })
    : undefined;

  const castRaw = Array.isArray(rec.castDrafts) ? rec.castDrafts : [];
  const castDrafts: StoryCastDraft[] = castRaw.map((cItem, idx) => {
    const c = isRecord(cItem) ? cItem : {};
    const charId = asString(c.id, `cast_${idx + 1}`);
    const varsRaw = Array.isArray(c.wardrobeVariants) ? c.wardrobeVariants : [];
    const wardrobeVariants =
      varsRaw.length > 0
        ? varsRaw.map((vItem, vIdx) => {
            const v = isRecord(vItem) ? vItem : {};
            return {
              id: asString(v.id, `${charId}_var_${vIdx + 1}`),
              name: asString(v.name, vIdx === 0 ? '日常主造型' : `剧情变体造型 ${vIdx + 1}`),
              wardrobePrompt: asString(
                v.wardrobePrompt,
                'tailored cinematic contemporary wardrobe, clean silhouette',
              ),
            };
          })
        : [
            {
              id: `${charId}_var_1`,
              name: '日常主造型',
              wardrobePrompt: 'tailored cinematic contemporary wardrobe, clean silhouette',
            },
          ];

    return {
      id: charId,
      name: asString(c.name, `角色 ${idx + 1}`),
      role: asString(c.role, idx === 0 ? '核心主角' : '对手戏角色'),
      personalityAndArc: asString(c.personalityAndArc, ''),
      boneStructurePrompt: asString(c.boneStructurePrompt, ''),
      wardrobeVariants,
      mannequinColor: asString(c.mannequinColor, idx % 2 === 0 ? '#38bdf8' : '#f472b6'),
      heightCm: asNumber(c.heightCm, idx % 2 === 0 ? 178 : 168),
      defaultVoice: asString(
        c.defaultVoice,
        idx % 2 === 0 ? 'zh-CN-YunxiNeural' : 'zh-CN-XiaoxiaoNeural',
      ),
    };
  });

  const locRaw = Array.isArray(rec.locationDrafts) ? rec.locationDrafts : [];
  const locationDrafts: StoryLocationDraft[] = locRaw.map((lItem, idx) => {
    const l = isRecord(lItem) ? lItem : {};
    return {
      id: asString(l.id, `loc_draft_${idx + 1}`),
      name: asString(l.name, `主场景 ${idx + 1}`),
      roomPreset: isRoomPresetId(l.roomPreset) ? l.roomPreset : 'neon_cafe_booth',
      lightingMood: asString(l.lightingMood, '高反差电影感冷暖对比光影'),
      compassNotes: asString(l.compassNotes, '北侧主景背景墙，南侧 180° 安全摄影区'),
      dramaticFunction: asString(l.dramaticFunction, ''),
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
  const propRaw = Array.isArray(rec.propDrafts) ? rec.propDrafts : [];
  const propDrafts: StoryPropDraft[] = propRaw.map((pItem, idx) => {
    const p = isRecord(pItem) ? pItem : {};
    const category: PropCategory =
      typeof p.category === 'string' && (validPropCategories as readonly string[]).includes(p.category)
        ? (p.category as PropCategory)
        : 'token';
    return {
      id: asString(p.id, `prop_draft_${idx + 1}`),
      name: asString(p.name, `关键道具 ${idx + 1}`),
      category,
      anchorPrompt: asString(p.anchorPrompt, ''),
      storySignificance: asString(p.storySignificance, ''),
    };
  });

  const validShotSizes: readonly ShotSize[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'];
  const validCameraPresets: readonly CameraPresetType[] = [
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

  const beatsRaw = Array.isArray(rec.beats) ? rec.beats : [];
  const beats: StoryBeatItem[] = beatsRaw.map((bItem, idx) => {
    const b = isRecord(bItem) ? bItem : {};
    const defaultBeatKind: StoryBeatKind =
      idx === 0
        ? 'opening_hook'
        : idx === beatsRaw.length - 1
          ? 'cliffhanger'
          : idx === Math.floor(beatsRaw.length / 2)
            ? 'turn'
            : 'escalation';

    const shotSize: ShotSize =
      typeof b.shotSize === 'string' && (validShotSizes as readonly string[]).includes(b.shotSize)
        ? (b.shotSize as ShotSize)
        : 'MCU';
    const cameraPreset: CameraPresetType =
      typeof b.cameraPreset === 'string' &&
      (validCameraPresets as readonly string[]).includes(b.cameraPreset)
        ? (b.cameraPreset as CameraPresetType)
        : 'master';

    return {
      id: asString(b.id, `beat_${String(idx + 1).padStart(2, '0')}`),
      index: asNumber(b.index, idx + 1),
      beatType: isStoryBeatKind(b.beatType) ? b.beatType : defaultBeatKind,
      sceneTitle: asString(b.sceneTitle, locationDrafts[0]?.name ?? '第一场 · 主空间交锋'),
      locationDraftId: asString(b.locationDraftId, locationDrafts[0]?.id ?? 'loc_draft_1'),
      characterDraftIds: Array.isArray(b.characterDraftIds)
        ? b.characterDraftIds.filter((x): x is string => typeof x === 'string')
        : castDrafts.slice(0, 2).map((c) => c.id),
      speakerName: asOptionalString(b.speakerName),
      narrativeText: asString(b.narrativeText, ''),
      dialogue: asString(b.dialogue, ''),
      subtextAndEmotion: asString(b.subtextAndEmotion, ''),
      shotSize,
      focalLengthMm: isFocalLengthMm(b.focalLengthMm) ? b.focalLengthMm : 50,
      cameraPreset,
      interpolationMode: b.interpolationMode === 'start_end' ? 'start_end' : 'single',
      durationSec: Math.max(1, Math.min(30, asNumber(b.durationSec, 4))),
      blockingSuggestion: asString(b.blockingSuggestion, ''),
      soundAndFoley: asString(b.soundAndFoley, ''),
      linkedShotId: asOptionalString(b.linkedShotId),
      needsSync: typeof b.needsSync === 'boolean' ? b.needsSync : undefined,
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: asString(rec.projectId, projectId),
    episodeId: asString(rec.episodeId, episodeId),
    rawPremise: asString(rec.rawPremise, ''),
    genre: asString(rec.genre, '悬疑反转短剧'),
    tone: asString(rec.tone, '电影感高反差冷暖光影'),
    filmStockPrompt: asOptionalString(rec.filmStockPrompt),
    targetDurationSec: Math.max(4, Math.min(600, asNumber(rec.targetDurationSec, 24))),
    currentPhase,
    phaseStatuses,
    logline: asString(rec.logline, ''),
    openingHook3s: asString(rec.openingHook3s, ''),
    coreConflict: asString(rec.coreConflict, ''),
    midpointReversal: asString(rec.midpointReversal, ''),
    endingCliffhanger: asString(rec.endingCliffhanger, ''),
    directorNotes: asString(rec.directorNotes, ''),
    soundDesignNotes: asOptionalString(rec.soundDesignNotes),
    lightingArcNotes: asOptionalString(rec.lightingArcNotes),
    sopMarkdown: asOptionalString(rec.sopMarkdown),
    masterSopSteps,
    generatedBy,
    ollamaAvailable: typeof rec.ollamaAvailable === 'boolean' ? rec.ollamaAvailable : undefined,
    ollamaModel: asOptionalString(rec.ollamaModel),
    castDrafts,
    locationDrafts,
    propDrafts,
    beats,
    updatedAt: asString(rec.updatedAt, nowIso),
  };
}

export function isCoachActionKind(val: unknown): val is CoachActionKind {
  return (
    val === 'flow_image' ||
    val === 'gemini_image' ||
    val === 'flow_video' ||
    val === 'flow_music' ||
    val === 'colab_code' ||
    val === 'copy_prompt'
  );
}

export function isCoachTargetRole(val: unknown): val is CoachTargetRole {
  return (
    val === 'character_master' ||
    val === 'character_grid' ||
    val === 'location_master' ||
    val === 'prop_master' ||
    val === 'shot_keyframe_a' ||
    val === 'shot_keyframe_b' ||
    val === 'episode_bgm' ||
    val === 'general'
  );
}

export function normalizeGeminiCoachSession(
  raw: unknown,
  projectId = 'untitled-project',
  episodeId = 'ep01',
): GeminiCoachSession {
  const rec = isRecord(raw) ? raw : {};
  const nowIso = new Date().toISOString();

  const sourceMode: GeminiCoachSession['sourceMode'] =
    rec.sourceMode === 'gemini_web' ||
    rec.sourceMode === 'local_ollama' ||
    rec.sourceMode === 'offline_guide'
      ? rec.sourceMode
      : 'offline_guide';

  const directorySpecRaw = Array.isArray(rec.directorySpec) ? rec.directorySpec : [];
  const directorySpec: StorySopSpecRow[] = directorySpecRaw
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map((item) => ({
      folderOrKey: asString(item.folderOrKey, ''),
      purpose: asString(item.purpose, ''),
      namingExample: asString(item.namingExample, ''),
    }));

  const stepsRaw = Array.isArray(rec.steps) ? rec.steps : [];
  const validStepStatuses: readonly CoachStepNode['status'][] = [
    'locked',
    'active',
    'completed',
  ];
  const validActionStatuses: readonly NonNullable<CoachStepActionCard['status']>[] = [
    'idle',
    'running',
    'done',
    'error',
  ];

  const steps: CoachStepNode[] = stepsRaw.map((sItem, idx) => {
    const s = isRecord(sItem) ? sItem : {};
    const stepNumber = Math.max(1, Math.round(asNumber(s.stepNumber, idx + 1)));
    const status: CoachStepNode['status'] =
      typeof s.status === 'string' &&
      (validStepStatuses as readonly string[]).includes(s.status)
        ? (s.status as CoachStepNode['status'])
        : idx === 0
          ? 'active'
          : 'locked';

    const acceptanceCriteria = Array.isArray(s.acceptanceCriteria)
      ? s.acceptanceCriteria
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim())
      : [];

    const actionsRaw = Array.isArray(s.actions) ? s.actions : [];
    const actions: CoachStepActionCard[] = actionsRaw.map((aItem, aIdx) => {
      const a = isRecord(aItem) ? aItem : {};
      const actionStatus: CoachStepActionCard['status'] =
        typeof a.status === 'string' &&
        (validActionStatuses as readonly string[]).includes(a.status)
          ? (a.status as NonNullable<CoachStepActionCard['status']>)
          : 'idle';
      const resultRelativePath = asOptionalString(a.resultRelativePath);
      const normalizedStatus: CoachStepActionCard['status'] =
        resultRelativePath && actionStatus === 'idle' ? 'done' : actionStatus;

      return {
        id: asString(a.id, `step_${stepNumber}_action_${aIdx + 1}`),
        kind: isCoachActionKind(a.kind) ? a.kind : 'copy_prompt',
        title: asString(a.title, `执行任务 ${aIdx + 1}`),
        targetFileName: asOptionalString(a.targetFileName),
        targetRole: isCoachTargetRole(a.targetRole) ? a.targetRole : undefined,
        targetEntityId: asOptionalString(a.targetEntityId),
        promptOrCode: asString(a.promptOrCode, ''),
        referencePaths: Array.isArray(a.referencePaths)
          ? a.referencePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : undefined,
        resultRelativePath,
        candidatePaths: Array.isArray(a.candidatePaths)
          ? a.candidatePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : undefined,
        status: normalizedStatus,
      };
    });

    const turnsRaw = Array.isArray(s.turns) ? s.turns : [];
    const turns: CoachTurnMessage[] = turnsRaw.map((tItem, tIdx) => {
      const t = isRecord(tItem) ? tItem : {};
      return {
        id: asString(t.id, `turn_${stepNumber}_${tIdx + 1}`),
        role: t.role === 'director' ? 'director' : 'gemini',
        content: asString(t.content, ''),
        createdAt: asString(t.createdAt, nowIso),
        images: Array.isArray(t.images)
          ? t.images.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : undefined,
      };
    });

    return {
      stepNumber,
      title: asString(s.title, `Step ${stepNumber}`),
      summary: asString(s.summary, ''),
      status,
      stageGroup: asOptionalString(s.stageGroup),
      lessonMarkdown: asString(s.lessonMarkdown, ''),
      acceptanceCriteria,
      actions,
      turns,
    };
  });

  const activeStepCandidate = Math.max(1, Math.round(asNumber(rec.activeStepNumber, 1)));
  const activeStepNumber =
    steps.length > 0 && !steps.some((st) => st.stepNumber === activeStepCandidate)
      ? (steps.find((st) => st.status === 'active')?.stepNumber ?? steps[0]!.stepNumber)
      : activeStepCandidate;

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: asString(rec.projectId, projectId),
    episodeId: asString(rec.episodeId, episodeId),
    projectDiskPath: asOptionalString(rec.projectDiskPath),
    colabDrivePath: asOptionalString(rec.colabDrivePath),
    conversationUrl: asOptionalString(rec.conversationUrl),
    sourceMode,
    aspectRatio: isAspectRatio(rec.aspectRatio) ? rec.aspectRatio : '9:16',
    fps: Math.max(1, Math.round(asNumber(rec.fps, 24))),
    filmStockPrompt: asString(
      rec.filmStockPrompt,
      '随剧情自动匹配画面光影与色调',
    ),
    rawPremise: asString(rec.rawPremise, ''),
    genre: asString(rec.genre, '电影感高张力短剧'),
    overviewMarkdown: asString(rec.overviewMarkdown, ''),
    directorySpec,
    activeStepNumber,
    steps,
    initStatus:
      rec.initStatus === 'planning' || rec.initStatus === 'ready' || rec.initStatus === 'failed'
        ? rec.initStatus
        : undefined,
    initError: asOptionalString(rec.initError),
    streamingStepNumber:
      typeof rec.streamingStepNumber === 'number' && Number.isFinite(rec.streamingStepNumber)
        ? rec.streamingStepNumber
        : undefined,
    streamingMarkdown:
      typeof rec.streamingMarkdown === 'string' ? rec.streamingMarkdown : undefined,
    updatedAt: asString(rec.updatedAt, nowIso),
  };
}

// ============================================================================
// Runtime Topology & System Overview (Desktop / Web / Library Poster Wall)
// ============================================================================

export type RuntimeMode =
  | 'desktop-installed'
  | 'desktop-portable'
  | 'web-prod'
  | 'web-dev';

export type ProjectDiagnosticTargetTab =
  | 'story'
  | 'bible'
  | 'storyboard'
  | 'stage3d'
  | 'queue'
  | 'export';

export type ProjectDiagnosticCode =
  | 'missing_character_master'
  | 'missing_location_concept'
  | 'empty_shots'
  | 'missing_keyframes'
  | 'missing_videos'
  | 'pending_queue'
  | 'ready_to_export';

export interface ProjectDiagnosticIssue {
  episodeId?: string;
  code: ProjectDiagnosticCode;
  severity: 'info' | 'warning' | 'ready';
  labelZh: string;
  labelEn: string;
  detailZh: string;
  detailEn: string;
  targetTab: ProjectDiagnosticTargetTab;
  count?: number;
}

export interface ProjectOverviewCard {
  id: string;
  title: string;
  synopsis: string;
  aspectRatio: AspectRatio;
  fps: number;
  episodeCount: number;
  defaultEpisodeId: string;
  createdAt: string;
  updatedAt: string;
  coverRelativePath?: string;
  coverUrl?: string;
  progressPercent: number;
  stageLabelZh: string;
  stageLabelEn: string;
  stats: {
    characterCount: number;
    characterReadyCount: number;
    locationCount: number;
    locationReadyCount: number;
    shotCount: number;
    keyframeReadyCount: number;
    videoReadyCount: number;
    pendingQueueCount: number;
    exportReady: boolean;
  };
  diagnostics: ProjectDiagnosticIssue[];
  primaryAction: {
    labelZh: string;
    labelEn: string;
    targetTab: ProjectDiagnosticTargetTab;
    episodeId?: string;
  };
}

export type SystemOpenPathTarget =
  | 'projectsRoot'
  | 'dataRoot'
  | 'extensionDir'
  | 'downloadsDir'
  | 'jianyingDraftRoot'
  | 'googleDriveSyncDir'
  | 'project';

export interface SystemOverviewResponse {
  ok: true;
  version: string;
  runtimeMode: RuntimeMode;
  platform: string;
  paths: {
    appRoot: string;
    resourcesRoot: string;
    clientDistRoot: string;
    dataRoot: string;
    configRoot: string;
    settingsFile: string;
    projectsRoot: string;
    extensionDirPath: string;
    pythonToolsDir: string;
  };
  environment: {
    engineReady: boolean;
    bridgeConnected: boolean;
    bridgeLoggedIn: boolean;
    bridgeConnectorsReadyCount: number;
    connectors?: GeminiBridgeStatus['connectors'];
    ffmpegAvailable: boolean;
    preferredEncoder: VideoEncoderId;
    hardwareTier: HardwareTier;
    gpuName: string;
    uvAvailable: boolean;
    voiceCloneEnabled: boolean;
    comfyuiEnabled: boolean;
  };
  projects: ProjectOverviewCard[];
  updatedAt: string;
}
