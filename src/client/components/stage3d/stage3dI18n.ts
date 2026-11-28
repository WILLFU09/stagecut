import type { Locale } from '../../i18n';

export interface Stage3DText {
  stageHeaderTitle: string;
  stageHeaderSub: string;
  sandboxTitle: string;
  sandboxSub: string;
  monitorTitle: string;
  monitorSub: string;
  roomPresetLabel: string;
  btnLoadResetLayout: string;
  btnSaveLayout: string;
  savingLayout: string;
  toastLayoutSaved: string;
  toastLayoutReset: string;
  toastRigGenerated: string;
  toastLookAtApplied: string;
  toastFrameASaved: string;
  toastFrameABSaved: string;
  toastExportError: string;

  // Transform & Sandbox Toolbar
  modeTranslate: string;
  modeRotate: string;
  toggleAxis180: string;
  btnFlipSafeSide: string;
  safeSidePlus: string;
  safeSideMinus: string;
  btnGenerate180Rigs: string;
  axisPairLabel: string;
  axisSafeZone: string;
  axisViolationWarning: string;
  axisSingleActorHint: string;

  // Actor Inspector
  actorsPanelTitle: string;
  addActorPlaceholder: string;
  btnAddActor: string;
  btnRemoveActor: string;
  noActorsHint: string;
  btnAutoPopulateActors: string;
  poseSectionLabel: string;
  btnLookAtPartner: string;
  btnResetHead: string;
  sliderPosX: string;
  sliderPosZ: string;
  sliderBodyYaw: string;
  sliderHeadYaw: string;
  sliderHeadPitch: string;
  heightBadgeUnit: string;

  // Camera & Monitor Controls
  camerasPanelTitle: string;
  lensSectionLabel: string;
  modeSingleFrame: string;
  modeStartEnd: string;
  slotFrameA: string;
  slotFrameB: string;
  btnCopyAtoB: string;
  btnPreviewMotion: string;
  btnStopPreview: string;
  toggleHud: string;
  camPosX: string;
  camPosY: string;
  camPosZ: string;
  camTargetX: string;
  camTargetY: string;
  camTargetZ: string;
  camRoll: string;
  btnApplyPresetCam: string;
  btnExportFrameA: string;
  btnExportFrameAB: string;
  exportingBusy: string;
  savedBadgeA: string;
  savedBadgeB: string;

  // Compass & Fallback
  compassN: string;
  compassS: string;
  compassE: string;
  compassW: string;
  fallbackBannerTitle: string;
  fallbackBannerDesc: string;
  btnRetryWebGL: string;
  mode2dToggle: string;
  mode3dToggle: string;
}

const STAGE3D_TEXT: Record<Locale, Stage3DText> = {
  zh: {
    stageHeaderTitle: '双屏 3D 空间导演台 · 方位锁与起止帧草图台',
    stageHeaderSub: '左屏固定罗盘上帝沙盘排演走位与 180° 轴线，右屏按真实电影定焦导出纯净构图锚点 PNG',
    sandboxTitle: '左屏 · 上帝视角三维沙盘 (God’s-Eye Sandbox)',
    sandboxSub: '拖拽木偶走位 · 固定东南西北白模 · 视锥体联动',
    monitorTitle: '右屏 · 真实光学焦段监视器 (Director’s Monitor)',
    monitorSub: '纯净渲染缓冲 · 物理隔离安全框 HUD',
    roomPresetLabel: '场景 3D 方位白模',
    btnLoadResetLayout: '还原已存布局',
    btnSaveLayout: '保存 stage_layout.json',
    savingLayout: '保存中...',
    toastLayoutSaved: '场次 3D 舞台布局已保存至 stage_layout.json',
    toastLayoutReset: '已还原至当前场次上次保存的舞台状态',
    toastRigGenerated: '已按 180° 安全侧生成 Master / OTS-A / OTS-B 正反打三机位',
    toastLookAtApplied: '已自动校准头部偏航与俯仰角对视目标角色',
    toastFrameASaved: '单首帧构图草图 (Frame A) 已纯净导出并回填分镜',
    toastFrameABSaved: 'A ➔ B 起止双帧构图草图已连续导出并绑定分镜',
    toastExportError: '导出构图草图失败，请检查本地服务连接',

    modeTranslate: '平移走位 (XZ)',
    modeRotate: '旋转朝向 (Yaw)',
    toggleAxis180: '180° 轴线层',
    btnFlipSafeSide: '翻转安全侧',
    safeSidePlus: '安全侧 +1',
    safeSideMinus: '安全侧 -1',
    btnGenerate180Rigs: '一键 180° 正反打三机位',
    axisPairLabel: '主轴角色对',
    axisSafeZone: '180° 安全机位区',
    axisViolationWarning: '越轴警告：当前机位已跨过 180° 动作轴线！',
    axisSingleActorHint: '场上满 2 名角色即可启用 180° 对话轴线与正反打三机位',

    actorsPanelTitle: '场上演员与 12 电影姿态控制',
    addActorPlaceholder: '选择剧集圣经角色上场...',
    btnAddActor: '添加上场',
    btnRemoveActor: '移出舞台',
    noActorsHint: '当前场次暂无木偶，可从剧集圣经一键导入出场角色。',
    btnAutoPopulateActors: '导入本镜角色默认站位',
    poseSectionLabel: '12 种电影肢体姿态一键切换',
    btnLookAtPartner: '一键对视目标',
    btnResetHead: '回正视线',
    sliderPosX: '东西坐标 X (m)',
    sliderPosZ: '南北坐标 Z (m)',
    sliderBodyYaw: '身体朝向角 (°)',
    sliderHeadYaw: '头部偏航 Yaw (°)',
    sliderHeadPitch: '头部俯仰 Pitch (°)',
    heightBadgeUnit: 'cm',

    camerasPanelTitle: '光学镜头、A➔B 运镜与纯净草图导出',
    lensSectionLabel: '全画幅等效定焦镜头',
    modeSingleFrame: '单首帧 (Single)',
    modeStartEnd: 'A ➔ B 起止双帧',
    slotFrameA: 'Frame A (首帧)',
    slotFrameB: 'Frame B (尾帧)',
    btnCopyAtoB: '由 A 生成推镜 B',
    btnPreviewMotion: '预演 A➔B 运镜',
    btnStopPreview: '停止预演',
    toggleHud: '安全框 HUD',
    camPosX: '机位 X (m)',
    camPosY: '机位高 Y (m)',
    camPosZ: '机位 Z (m)',
    camTargetX: '注视点 X (m)',
    camTargetY: '注视高 Y (m)',
    camTargetZ: '注视点 Z (m)',
    camRoll: '荷兰角 Roll (°)',
    btnApplyPresetCam: '载入场次预设机位',
    btnExportFrameA: '导出单首帧草图 (Frame A)',
    btnExportFrameAB: '导出 A ➔ B 起止双帧草图',
    exportingBusy: '渲染导出中...',
    savedBadgeA: '首帧草图已就绪',
    savedBadgeB: '尾帧草图已就绪',

    compassN: 'N 北 (-Z)',
    compassS: 'S 南 (+Z)',
    compassE: 'E 东 (+X)',
    compassW: 'W 西 (-X)',
    fallbackBannerTitle: '已启用轻量 2D 导演沙盘与透视取景降级引擎',
    fallbackBannerDesc: '当前环境未开启硬件 WebGL 上下文，您仍可拖拽演员走位、计算 180° 正反打三机位并正常导出纯净 Frame A / B 构图草图 PNG。',
    btnRetryWebGL: '重试 3D WebGL',
    mode2dToggle: '切换 2D 兼容视图',
    mode3dToggle: '切换 3D 实时视图',
  },
  en: {
    stageHeaderTitle: 'Dual-Screen 3D Director Stage · Compass Continuity & Blockout Exporter',
    stageHeaderSub: 'Stage actors & 180° rigs in the compass-locked sandbox (Left); capture pure optical blockout PNGs (Right)',
    sandboxTitle: 'Left · God’s-Eye 3D Sandbox',
    sandboxSub: 'Transform gizmos · Compass-locked whitebox · Live camera frustums',
    monitorTitle: 'Right · Optical Focal-Length Director’s Monitor',
    monitorSub: 'Pure WebGL buffer · Non-destructive HTML Cinema HUD',
    roomPresetLabel: '3D Room Preset',
    btnLoadResetLayout: 'Revert Saved',
    btnSaveLayout: 'Save stage_layout.json',
    savingLayout: 'Saving...',
    toastLayoutSaved: 'Scene stage layout saved to stage_layout.json',
    toastLayoutReset: 'Reverted to last saved stage layout',
    toastRigGenerated: 'Generated 180°-safe Master (35mm), OTS A->B (50mm) & OTS B->A (50mm) rigs',
    toastLookAtApplied: 'Aligned head yaw & pitch to look at partner’s eyes',
    toastFrameASaved: 'Clean Frame A blockout PNG exported and linked to shot',
    toastFrameABSaved: 'Clean A ➔ B start/end blockout PNGs exported and linked to shot',
    toastExportError: 'Blockout export failed; check local server status',

    modeTranslate: 'Translate (XZ)',
    modeRotate: 'Rotate (Yaw)',
    toggleAxis180: '180° Axis',
    btnFlipSafeSide: 'Flip Safe Side',
    safeSidePlus: 'Safe Side +1',
    safeSideMinus: 'Safe Side -1',
    btnGenerate180Rigs: '1-Click 180° 3-Cam Rig',
    axisPairLabel: 'Axis Pair',
    axisSafeZone: '180° Safe Camera Zone',
    axisViolationWarning: '180° Axis Crossed: Active camera is in violation zone!',
    axisSingleActorHint: 'Place at least 2 actors on stage to unlock 180° Line-of-Action & 3-camera rig',

    actorsPanelTitle: 'Stage Actors & 12 Cinema Poses',
    addActorPlaceholder: 'Select Bible character...',
    btnAddActor: 'Add Actor',
    btnRemoveActor: 'Remove',
    noActorsHint: 'No actors on stage yet. Populate from Series Bible with one click.',
    btnAutoPopulateActors: 'Populate Shot Cast',
    poseSectionLabel: '12 Cinema Mannequin Poses',
    btnLookAtPartner: 'Look At Partner',
    btnResetHead: 'Reset Gaze',
    sliderPosX: 'East/West X (m)',
    sliderPosZ: 'North/South Z (m)',
    sliderBodyYaw: 'Body Yaw (°)',
    sliderHeadYaw: 'Head Yaw (°)',
    sliderHeadPitch: 'Head Pitch (°)',
    heightBadgeUnit: 'cm',

    camerasPanelTitle: 'Optical Lenses, A➔B Motion & Blockout Export',
    lensSectionLabel: 'Full-Frame Prime Lenses',
    modeSingleFrame: 'Single Frame',
    modeStartEnd: 'A ➔ B Start/End',
    slotFrameA: 'Frame A (Start)',
    slotFrameB: 'Frame B (End)',
    btnCopyAtoB: 'Generate Push-In B',
    btnPreviewMotion: 'Preview A➔B',
    btnStopPreview: 'Stop Preview',
    toggleHud: 'Cinema HUD',
    camPosX: 'Cam X (m)',
    camPosY: 'Cam Height Y (m)',
    camPosZ: 'Cam Z (m)',
    camTargetX: 'Target X (m)',
    camTargetY: 'Target Y (m)',
    camTargetZ: 'Target Z (m)',
    camRoll: 'Dutch Roll (°)',
    btnApplyPresetCam: 'Stage Camera Presets',
    btnExportFrameA: 'Export Frame A Blockout',
    btnExportFrameAB: 'Export A ➔ B Dual Blockout',
    exportingBusy: 'Exporting PNG...',
    savedBadgeA: 'Blockout A Ready',
    savedBadgeB: 'Blockout B Ready',

    compassN: 'N (-Z)',
    compassS: 'S (+Z)',
    compassE: 'E (+X)',
    compassW: 'W (-X)',
    fallbackBannerTitle: 'Interactive 2D Top-Down & Perspective Fallback Active',
    fallbackBannerDesc: 'WebGL is unavailable in this environment. You can still stage actors, solve 180° rigs, and export clean Frame A / B PNG blockouts.',
    btnRetryWebGL: 'Retry 3D WebGL',
    mode2dToggle: '2D Fallback Mode',
    mode3dToggle: '3D WebGL Mode',
  },
};

export function getStage3DText(lang: Locale): Stage3DText {
  return STAGE3D_TEXT[lang] ?? STAGE3D_TEXT.zh;
}
