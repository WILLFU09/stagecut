import type {
  CameraPresetType,
  FocalLengthMm,
  MannequinPoseId,
  RoomPresetId,
} from '../../../shared/types';
import type { Locale } from '../../i18n';

export interface StageLensCopy {
  pill: string;
  short: string;
}

export interface Stage3DText {
  // Top Context Strip & Preset Bar
  roomPresetLabel: string;
  roomNames: Record<RoomPresetId, string>;
  roomSummaries: Record<RoomPresetId, string>;
  btnGenerate180Rigs: string;
  btnRigReadyDone: string;
  presetStripLabel: string;
  btnFlipSafeSide: string;
  axisPairLabel: string;
  axisSingleActorHint: string;
  btnLoadResetLayout: string;
  btnSaveLayout: string;
  savingLayout: string;
  savedLayoutInline: string;

  // Toasts
  toastLayoutSaved: string;
  toastLayoutReset: string;
  toastRigGenerated: string;
  toastLookAtApplied: string;
  toastFrameASaved: string;
  toastFrameABSaved: string;
  toastExportError: string;

  // Left Card — God's-Eye Sandbox
  sandboxTitle: string;
  modeTranslate: string;
  modeRotate: string;
  toggleAxis180Short: string;
  toggleAxis180Tooltip: string;
  axisSafeZone: string;
  axisViolationWarning: string;
  sandboxOrbitHint: string;

  // Actor Controls & Progressive Disclosure
  noActorsHint: string;
  btnAutoPopulateActors: string;
  poseSectionLabel: string;
  poseLabels: Record<MannequinPoseId, string>;
  btnLookAtPartner: string;
  lookAtDoneInline: string;
  btnResetHead: string;
  actorFineTuneExpand: string;
  actorFineTuneCollapse: string;
  addActorPlaceholder: string;
  btnAddActor: string;
  btnRemoveActor: string;
  confirmRemovePrompt: string;
  btnConfirmRemove: string;
  btnCancelRemove: string;
  sliderHeadYaw: string;
  sliderHeadPitch: string;
  sliderBodyYaw: string;
  sliderPosX: string;
  sliderPosZ: string;
  heightBadgeUnit: string;

  // Right Card — Camera Viewfinder
  monitorTitle: string;
  framePair: string;
  undoFramePair: string;
  noClearPair: string;
  lensLabels: Record<FocalLengthMm, StageLensCopy>;
  modeSingleFrame: string;
  modeStartEnd: string;
  slotFrameA: string;
  slotFrameB: string;
  hudLiveFrame: string;
  hudMotionPreview: string;
  toggleHud: string;
  toggleHudTooltip: string;
  btnCopyAtoB: string;
  btnPreviewMotion: string;
  btnStopPreview: string;
  scrubTrajectoryLabel: string;
  btnExportSingle: string;
  btnExportStartEnd: string;
  exportingBusy: string;
  exportedDoneInline: string;
  savedBadgeA: string;
  savedBadgeB: string;

  // Camera Fine-Tuning Disclosure
  camFineTuneExpand: string;
  camFineTuneCollapse: string;
  camPosY: string;
  camPosZ: string;
  camPosX: string;
  camTargetY: string;
  camTargetX: string;
  camTargetZ: string;
  camRoll: string;
  btnResetCamRoll: string;

  // 3D Frustum & Compass Plain Labels
  frustumCurrentCam: string;
  frustumStartA: string;
  frustumEndB: string;
  compassN: string;
  compassS: string;
  compassE: string;
  compassW: string;

  // 2D Compatibility Fallback
  fallbackBannerTitle: string;
  fallbackBannerDesc: string;
  btnRetryWebGL: string;
  compatSectionLabel: string;
  mode2dToggle: string;
  mode3dToggle: string;
}

const STAGE3D_TEXT: Record<Locale, Stage3DText> = {
  zh: {
    roomPresetLabel: '拍摄场地',
    roomNames: {
      interrogation_room: '审讯室',
      neon_cafe_booth: '街角咖啡馆',
      executive_office: '总裁办公室',
      rainy_bedroom: '雨夜卧室',
      alleyway_corner: '暗巷街角',
    },
    roomSummaries: {
      interrogation_room: '北侧单向观察镜 · 东侧重型铁门 · 中央审讯桌',
      neon_cafe_booth: '西侧街景玻璃窗 · 北侧复古吧台 · 双人卡座',
      executive_office: '北侧天际线落地窗 · 老板台 · 西侧会客沙发',
      rainy_bedroom: '东侧雨夜飘窗 · 北侧双人床 · 西侧房门',
      alleyway_corner: '北端霓虹灯牌 · 东西砖墙掩体 · 潮湿路面',
    },
    btnGenerate180Rigs: '一键摆好正反打三机位',
    btnRigReadyDone: '三机位已摆好',
    presetStripLabel: '点击切换机位',
    btnFlipSafeSide: '翻转机位侧',
    axisPairLabel: '对话双方',
    axisSingleActorHint: '场上至少有 2 位演员时，可一键摆好正反打三机位',
    btnLoadResetLayout: '还原站位',
    btnSaveLayout: '保存场地站位',
    savingLayout: '保存中...',
    savedLayoutInline: '已保存',

    toastLayoutSaved: '当前场地与演员站位已保存',
    toastLayoutReset: '已恢复到上次保存的场地站位',
    toastRigGenerated: '已摆好主全景与左右过肩三机位，点击下方机位即可预览',
    toastLookAtApplied: '已让当前演员自然转向并对视对方',
    toastFrameASaved: '当前构图已存入本镜草图，可直接用于 AI 生图',
    toastFrameABSaved: '起止两张构图已存入本镜草图，可用于首尾帧运镜',
    toastExportError: '保存构图草图失败，请检查本地服务状态',

    sandboxTitle: '摆演员与机位（上帝沙盘）',
    modeTranslate: '拖动位置',
    modeRotate: '旋转朝向',
    toggleAxis180Short: '防跳轴线',
    toggleAxis180Tooltip: '防跳轴辅助线：保持机位在同一侧，剪辑对切不穿帮',
    axisSafeZone: '安全机位侧',
    axisViolationWarning: '提示：机位越过了防跳轴辅助线，对切时人物左右视线可能跳反',
    sandboxOrbitHint: '左键旋转视角 · 滚轮缩放 · 点击小人切换控制',

    noActorsHint: '场上还没有演员，一键把本镜出场角色请上台即可开始排演。',
    btnAutoPopulateActors: '请本镜演员上场',
    poseSectionLabel: '演员动作姿态',
    poseLabels: {
      standing_neutral: '自然站立',
      standing_confident: '叉腰站立',
      pointing_forward: '抬手质问',
      arms_crossed: '抱臂审视',
      sitting_upright: '端坐对峙',
      sitting_slumped: '疲惫颓坐',
      leaning_forward: '撑桌前倾',
      kneeling: '跪地',
      lying_down: '倒地仰卧',
      walking_stride: '迈步走位',
      defensive_step_back: '后撤防御',
      looking_over_shoulder: '背身回眸',
    },
    btnLookAtPartner: '一键对视对方',
    lookAtDoneInline: '已对视',
    btnResetHead: '回正视线',
    actorFineTuneExpand: '展开精细微调（转头视线 / 增删演员 / 2D 兼容）',
    actorFineTuneCollapse: '收起精细微调',
    addActorPlaceholder: '选择角色上场...',
    btnAddActor: '添加上场',
    btnRemoveActor: '移出舞台',
    confirmRemovePrompt: '确认将该演员移出当前场地？',
    btnConfirmRemove: '确认移出',
    btnCancelRemove: '取消',
    sliderHeadYaw: '左右转头',
    sliderHeadPitch: '抬头 / 低头',
    sliderBodyYaw: '身体朝向',
    sliderPosX: '左右位置（西 ↔ 东）',
    sliderPosZ: '前后深浅（北 ↔ 南）',
    heightBadgeUnit: 'cm',

    monitorTitle: '摄影机取景框（所见即所得）',
    framePair: '重新框住两人',
    undoFramePair: '撤销双人构图',
    noClearPair: '这个机位侧的视线被挡住了。请移动演员或翻转机位侧后重试。',
    lensLabels: {
      16: { pill: '16mm 广角', short: '16mm 广角' },
      35: { pill: '35mm 全景', short: '35mm 全景' },
      50: { pill: '50mm 标准', short: '50mm 标准' },
      85: { pill: '85mm 特写', short: '85mm 特写' },
    },
    modeSingleFrame: '单张首帧',
    modeStartEnd: 'A ➔ B 起止运镜',
    slotFrameA: '首帧 A',
    slotFrameB: '尾帧 B',
    hudLiveFrame: '实时取景',
    hudMotionPreview: '运镜预演中',
    toggleHud: '构图线',
    toggleHudTooltip: '显示或隐藏九宫格与安全取景框（不会拍进导出的底稿里）',
    btnCopyAtoB: '由首帧自动生成推镜尾帧',
    btnPreviewMotion: '预演运镜',
    btnStopPreview: '停止',
    scrubTrajectoryLabel: '运镜轨迹预演',
    btnExportSingle: '拍下当前构图（作为 AI 生图底稿）',
    btnExportStartEnd: '拍下起止两张构图（用于首尾帧运镜）',
    exportingBusy: '导出中...',
    exportedDoneInline: '已存入本镜草图',
    savedBadgeA: '首帧底稿已存入',
    savedBadgeB: '尾帧底稿已存入',

    camFineTuneExpand: '微调机位高度与距离',
    camFineTuneCollapse: '收起机位微调',
    camPosY: '机位高度',
    camPosZ: '前后距离',
    camPosX: '左右横移',
    camTargetY: '画面注视高度',
    camTargetX: '视线左右偏移',
    camTargetZ: '视线前后焦点',
    camRoll: '镜头倾斜角',
    btnResetCamRoll: '回正水平',

    frustumCurrentCam: '当前机位',
    frustumStartA: '首帧 A',
    frustumEndB: '尾帧 B',
    compassN: '北',
    compassS: '南',
    compassE: '东',
    compassW: '西',

    fallbackBannerTitle: '已自动切换为 2D 俯视兼容模式',
    fallbackBannerDesc: '当前浏览器未开启 3D 硬件加速，您仍可正常摆演员走位、切换镜头并拍下构图底稿。',
    btnRetryWebGL: '重试开启 3D 视图',
    compatSectionLabel: '视图兼容模式',
    mode2dToggle: '切换 2D 俯视兼容模式',
    mode3dToggle: '切回 3D 实时沙盘',
  },
  en: {
    roomPresetLabel: 'Scene Set',
    roomNames: {
      interrogation_room: 'Interrogation Room',
      neon_cafe_booth: 'Corner Cafe',
      executive_office: 'Executive Office',
      rainy_bedroom: 'Rainy Bedroom',
      alleyway_corner: 'Wet Alleyway',
    },
    roomSummaries: {
      interrogation_room: 'North one-way mirror · East heavy steel door · Metal table',
      neon_cafe_booth: 'West street window · North counter · Leather booth',
      executive_office: 'North skyline window · Walnut desk · West lounge sofa',
      rainy_bedroom: 'East rain bay window · North bed · West door',
      alleyway_corner: 'North neon sign · Brick canyon walls · Wet asphalt',
    },
    btnGenerate180Rigs: 'Auto-Place 3-Cam Setup',
    btnRigReadyDone: '3-Cam Setup Ready',
    presetStripLabel: 'Preview Angle',
    btnFlipSafeSide: 'Flip Camera Side',
    axisPairLabel: 'Dialogue Pair',
    axisSingleActorHint: 'Place at least 2 actors on stage to auto-place the 3-camera setup',
    btnLoadResetLayout: 'Revert',
    btnSaveLayout: 'Save Stage Blocking',
    savingLayout: 'Saving...',
    savedLayoutInline: 'Saved',

    toastLayoutSaved: 'Stage blocking saved',
    toastLayoutReset: 'Reverted to last saved stage blocking',
    toastRigGenerated: 'Master & Over-the-Shoulder 3-camera setup ready — click any preset below to preview',
    toastLookAtApplied: 'Aligned actor gaze toward partner',
    toastFrameASaved: 'Composition saved to shot draft for AI keyframe generation',
    toastFrameABSaved: 'Start & End compositions saved to shot draft for A ➔ B camera move',
    toastExportError: 'Failed to save composition draft; check local server connection',

    sandboxTitle: 'Stage Actors & Cameras (3D Sandbox)',
    modeTranslate: 'Move',
    modeRotate: 'Rotate',
    toggleAxis180Short: '180° Safe Line',
    toggleAxis180Tooltip: '180° Safe Line: keep cameras on the green side so eyelines stay consistent',
    axisSafeZone: 'Safe Camera Side',
    axisViolationWarning: 'Heads up: Camera crossed the 180° safe line — screen direction may flip',
    sandboxOrbitHint: 'Drag to orbit · Scroll to zoom · Click an actor to pose',

    noActorsHint: 'No actors on stage yet. Bring this shot’s cast onto the set in one click.',
    btnAutoPopulateActors: 'Place Shot Cast on Stage',
    poseSectionLabel: 'Actor Posture',
    poseLabels: {
      standing_neutral: 'Stand Neutral',
      standing_confident: 'Confident',
      pointing_forward: 'Point Forward',
      arms_crossed: 'Arms Crossed',
      sitting_upright: 'Sit Upright',
      sitting_slumped: 'Sit Slumped',
      leaning_forward: 'Lean Forward',
      kneeling: 'Kneel',
      lying_down: 'Lie Down',
      walking_stride: 'Walk Stride',
      defensive_step_back: 'Step Back',
      looking_over_shoulder: 'Look Back',
    },
    btnLookAtPartner: 'Look at Partner',
    lookAtDoneInline: 'Aligned',
    btnResetHead: 'Reset Gaze',
    actorFineTuneExpand: 'Fine-Tune Gaze, Cast & 2D Compatibility',
    actorFineTuneCollapse: 'Hide Fine-Tuning',
    addActorPlaceholder: 'Choose character...',
    btnAddActor: 'Add to Stage',
    btnRemoveActor: 'Remove from Stage',
    confirmRemovePrompt: 'Remove this actor from the stage?',
    btnConfirmRemove: 'Confirm Remove',
    btnCancelRemove: 'Cancel',
    sliderHeadYaw: 'Turn Head L/R',
    sliderHeadPitch: 'Tilt Head Up/Down',
    sliderBodyYaw: 'Body Facing',
    sliderPosX: 'Left / Right (W ↔ E)',
    sliderPosZ: 'Depth (N ↔ S)',
    heightBadgeUnit: 'cm',

    monitorTitle: 'Camera Viewfinder (WYSIWYG)',
    framePair: 'Frame both actors',
    undoFramePair: 'Undo framing',
    noClearPair: 'The sightline on this side is blocked. Move the actors or flip the camera side and try again.',
    lensLabels: {
      16: { pill: '16mm Wide', short: '16mm Wide' },
      35: { pill: '35mm Full', short: '35mm Full' },
      50: { pill: '50mm Std', short: '50mm Std' },
      85: { pill: '85mm Close', short: '85mm Close' },
    },
    modeSingleFrame: 'Single Frame',
    modeStartEnd: 'A ➔ B Camera Move',
    slotFrameA: 'Start A',
    slotFrameB: 'End B',
    hudLiveFrame: 'Live View',
    hudMotionPreview: 'Previewing Move',
    toggleHud: 'Guides',
    toggleHudTooltip: 'Toggle rule-of-thirds & safe frame guides (never baked into captured PNG)',
    btnCopyAtoB: 'Auto Push-In End B',
    btnPreviewMotion: 'Preview Move',
    btnStopPreview: 'Stop',
    scrubTrajectoryLabel: 'Trajectory Preview',
    btnExportSingle: 'Capture Frame (AI Keyframe Guide)',
    btnExportStartEnd: 'Capture Start & End Frames (A ➔ B Guide)',
    exportingBusy: 'Capturing...',
    exportedDoneInline: 'Saved to Shot Draft',
    savedBadgeA: 'Start Frame Saved',
    savedBadgeB: 'End Frame Saved',

    camFineTuneExpand: 'Fine-Tune Camera Height & Distance',
    camFineTuneCollapse: 'Hide Camera Fine-Tuning',
    camPosY: 'Camera Height',
    camPosZ: 'Camera Depth',
    camPosX: 'Truck Left / Right',
    camTargetY: 'Look Height',
    camTargetX: 'Pan Left / Right',
    camTargetZ: 'Focus Depth',
    camRoll: 'Horizon Tilt',
    btnResetCamRoll: 'Level Horizon',

    frustumCurrentCam: 'Active Cam',
    frustumStartA: 'Start A',
    frustumEndB: 'End B',
    compassN: 'N',
    compassS: 'S',
    compassE: 'E',
    compassW: 'W',

    fallbackBannerTitle: '2D Compatibility View Active',
    fallbackBannerDesc: 'Hardware WebGL is unavailable. You can still stage actors, switch lenses, and capture clean composition drafts.',
    btnRetryWebGL: 'Retry 3D View',
    compatSectionLabel: 'Compatibility Mode',
    mode2dToggle: 'Switch to 2D Top-Down Mode',
    mode3dToggle: 'Switch Back to 3D Stage',
  },
};

export function getStage3DText(lang: Locale): Stage3DText {
  return STAGE3D_TEXT[lang] ?? STAGE3D_TEXT.zh;
}

/**
 * Formats a plain-language director label for any stage camera preset (`主全景 35mm`, `过肩拍右 50mm`, `过肩拍左 50mm`)
 * with zero raw engine enum tokens (`OTS_A`, `RIG A`, etc.).
 */
export function formatPlainCameraPresetLabel(
  preset: CameraPresetType,
  focalLengthMm: FocalLengthMm,
  lang: Locale,
): string {
  if (lang === 'zh') {
    switch (preset) {
      case 'master':
        return `主全景 ${focalLengthMm}mm`;
      case 'ots_a':
        return `过肩拍右 ${focalLengthMm}mm`;
      case 'ots_b':
        return `过肩拍左 ${focalLengthMm}mm`;
      case 'closeup_a':
      case 'closeup_b':
        return `近景特写 ${focalLengthMm}mm`;
      case 'low_angle':
        return `低机位仰拍 ${focalLengthMm}mm`;
      case 'high_angle':
        return `高机位俯拍 ${focalLengthMm}mm`;
      case 'tracking':
        return `跟拍机位 ${focalLengthMm}mm`;
      case 'custom':
      default:
        return `自定义机位 ${focalLengthMm}mm`;
    }
  }

  switch (preset) {
    case 'master':
      return `Master ${focalLengthMm}mm`;
    case 'ots_a':
      return `Over-Shoulder R ${focalLengthMm}mm`;
    case 'ots_b':
      return `Over-Shoulder L ${focalLengthMm}mm`;
    case 'closeup_a':
    case 'closeup_b':
      return `Close-Up ${focalLengthMm}mm`;
    case 'low_angle':
      return `Low Angle ${focalLengthMm}mm`;
    case 'high_angle':
      return `High Angle ${focalLengthMm}mm`;
    case 'tracking':
      return `Tracking ${focalLengthMm}mm`;
    case 'custom':
    default:
      return `Custom ${focalLengthMm}mm`;
  }
}

/**
 * Strips redundant compass-wall prefixes from builtin room fixture labels so 3D landmark tags
 * read cleanly as `单向观察镜`, `重型铁门`, `One-Way Mirror`, `Heavy Steel Door`.
 */
export function formatCleanLandmarkLabel(rawLabel: string, lang: Locale): string {
  if (lang === 'zh') {
    return rawLabel.replace(/^[东西南北](?:墙|侧|端)/u, '').trim() || rawLabel;
  }
  return rawLabel.replace(/^(?:North|South|East|West)\s+/iu, '').trim() || rawLabel;
}
