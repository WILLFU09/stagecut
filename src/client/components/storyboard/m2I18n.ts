import { useCallback, useMemo } from 'react';
import type { CameraPresetType, ShotSize } from '../../../shared/types';
import { useI18n, type Locale } from '../../i18n';

export const M2_DICTIONARY = {
  zh: {
    // Left Navigator & Episode/Scene Tree
    navEpisodes: '场次目录',
    navAllScenes: '全部场次',
    btnAddScene: '新建场次',
    btnEditScene: '编辑场次',
    btnDeleteScene: '删除场次',
    btnConfirmDeleteScene: '确认删除',
    btnCancelDelete: '取消',
    modalAddSceneTitle: '新建场次',
    modalEditSceneTitle: '编辑场次信息',
    fieldSceneTitle: '场次标题',
    fieldSceneLocation: '拍摄场景（自动继承固定方位与光影）',
    fieldSceneTime: '时间与气氛',
    fieldSceneSummary: '本场剧情摘要',
    sceneUnboundLocation: '未选场景',
    shotsUnit: '镜',
    secUnit: '秒',

    // Clean Filter Bar & Floating Batch Action Pill Bar
    filterAll: '全部镜头',
    filterMissingKf: '待出首帧',
    filterMissingVideo: '待拍视频',
    filterMissingAudio: '待配音',
    filterAuditIssues: '穿帮提醒',
    btnSelectAll: '全选本页',
    btnDeselectAll: '取消全选',
    btnClearSelection: '取消选择',
    selectedCountLabel: '已选',
    selectedShotsSuffix: '个镜头',
    btnBatchKfA: '生成首帧图',
    btnBatchKfB: '生成尾帧图',
    btnBatchTts: '生成配音',
    btnBatchAudit: 'AI 防穿帮检查',
    batchFeedbackSent: '已加入队列',
    focusPillActive: '等待下载自动入库',
    btnClearFocus: '停止自动入库',

    // Scene Section & Shot Card
    btnAddShot: '新增镜头',
    btnEnterStage3d: '本场 3D 摆机位',
    btnSelectSceneShots: '全选本场',
    emptySceneHint: '当前筛选或场次下暂无镜头，点击下方按钮立即添加。',
    btnCreateFirstShot: '新增第一个镜头',
    badgeStartEnd: '起止双帧 A➔B',
    badgeSingleFrame: '单首帧',
    badgeBlockoutFallback: '3D 构图草图',
    badgeAuditPassed: '连贯通过',
    badgeAuditIssues: '穿帮提醒',
    badgeQueuedTask: 'AI 生成中',
    badgeUnboundAsset: '待选场景/角色',
    placeholderNoMedia: '拖入视频或首帧图即可导入',
    dropOverlayHint: '松手直接导入视频或首帧图',
    labelSpeaker: '说话人',
    speakerNone: '旁白 / 无台词',
    placeholderDialogue: '输入本镜台词（失焦自动保存）…',
    btnShootInFlow: '复制提示词去拍片',
    btnShootInFlowShort: '复制提示词去拍片',
    btnShootInFlowArmed: '已复制 · 等待下载自动入库',
    btnOpenCabin: '3D 机位与精修',
    btnMoreActions: '更多镜头操作',
    btnMoveUp: '上移',
    btnMoveDown: '下移',
    btnDuplicateShot: '复制此镜',
    btnInsertShotBelow: '在下方插入新镜',
    btnDeleteShot: '删除此镜',
    btnConfirmDeleteShot: '确认删除',

    // Toasts & Validation
    toastStoryboardSaved: '已自动保存分镜修改',
    toastFlowArmed: '已复制拍摄提示词，从浏览器下载视频将自动归入此镜',
    toastFlowClipboardOnly: '已复制完整拍摄提示词',
    toastFocusCleared: '已取消下载自动入库锁定',
    toastMediaUploadedImg: '已导入首帧图并设为当前选用版本',
    toastMediaUploadedKfB: '已导入尾帧图并设为当前选用版本',
    toastMediaUploadedVid: '已导入视频并设为当前选用版本',
    toastBatchQueued: '已加入 AI 任务箱',
    toastBatchAlreadyQueued: '所选镜头的相同任务已在排队中',
    toastTtsDone: '台词配音已生成并同步至时间轴',
    toastStemsDone: '人声与现场环境音已分离至时间轴',
    errDropTempFile: '文件还在下载中（.crdownload/.part），请等下载完成后再拖入。',
    errDropEmptyFile: '文件为空（0 字节），无法导入。',
    errDropInvalidExt: '不支持该格式，请拖入 PNG/JPG/WebP 图片或 MP4/WebM 视频。',

    // Shot Refinement Cabin (3-Tab Segmented Switcher)
    cabinTitlePrefix: '镜头精修与 3D 机位',
    cabinTabStage3d: '3D 摆机位与构图',
    cabinTabCandidates: '多版本画面与视频对比',
    cabinTabAudioPrompt: '配音拆轨与提示词',
    cabinTabParams: '配音拆轨与提示词',
    cabinTabAudioAudit: '配音拆轨与提示词',
    btnCopyPromptInline: '复制提示词',
    btnCopiedInline: '已复制',
    btnSavedInline: '已保存',
    btnRebuiltInline: '已刷新提示词',
    fieldShotTitle: '镜头标题',
    fieldShotSize: '景别',
    fieldFocalLength: '镜头焦段',
    fieldCameraPreset: '机位角度',
    fieldInterpMode: '首尾帧控制方式',
    interpSingle: '仅用首帧图（自由延展动作）',
    interpStartEnd: '起止双帧锁定（首帧 A ➔ 尾帧 B）',
    enableStartEndHint: '想精准控制镜头结尾画面？开启「起止双帧」即可上传或生成尾帧图。',
    btnEnableStartEnd: '开启起止双帧控制',
    fieldDurationSec: '镜头时长 (秒)',
    fieldTrimInSec: '入点裁剪',
    fieldTrimOutSec: '出点裁剪',
    btnSyncVideoDuration: '同步为视频原片时长',
    fieldLocation: '拍摄场景',
    fieldCharactersAndWardrobe: '出场角色与服装造型',
    fieldProps: '出镜关键道具',
    fieldActionSummary: '画面动作描述',
    fieldMotionDesc: '运镜方式',
    fieldDialogue: '本镜台词',
    fieldVeoPrompt: 'AI 视频拍摄提示词 (Veo 3.1)',
    btnRebuildPrompt: '按角色场景重新生成',
    labelBlockoutRefA: '3D 首帧构图参考',
    labelBlockoutRefB: '3D 尾帧构图参考',
    stage3dFallbackHint: '点击下方按钮在主工作区打开完整双屏 3D 舞台。',
    btnJumpWorkspaceStage3d: '前往 3D 摆机位工作区',

    // Candidate Slot Strip
    slotKeyframeATitle: '首帧画面版本',
    slotKeyframeBTitle: '尾帧画面版本（控制结尾构图）',
    slotVideoTitle: '成片视频版本',
    btnUploadCandidate: '导入本地文件',
    btnQueueRedraw: '让 AI 生成新版本',
    btnQueuedInline: '已加入任务箱',
    btnCompareToggle: '左右并排对比',
    btnExitCompare: '收起对比',
    badgeActiveTake: '当前选用',
    btnSetActiveTake: '选用此版',
    btnRemoveCandidate: '移除此版',
    btnConfirmRemoveCandidate: '确认移除',
    emptyCandidatesHint: '暂无版本，直接把图片或视频拖进来，或点右上角让 AI 生成。',
    aspectMismatchWarn: '尺寸比例与当前画幅不同，已自动加黑边保护画面不变形。',
    compareSelectSlotA: '左侧对比版本',
    compareSelectSlotB: '右侧对比版本',

    // Audio & Continuity Inspector
    audioSectionTitle: '台词配音与现场环境音分离',
    promptSectionTitle: '镜头参数、角色服装与拍摄提示词',
    labelTtsVoice: '配音音色',
    btnRunTts: '生成台词配音',
    btnTtsBusy: '正在生成…',
    btnTtsDoneInline: '配音已生成',
    labelStemMode: '音轨分离方式',
    stemModeAuto: '自动推荐（兼顾速度与音质）',
    stemModeDemucs: '高精度人声分离 (Demucs)',
    stemModeFfmpeg: '极速环境音提取 (<0.5秒)',
    btnRunStems: '分离人声与环境音',
    btnStemsBusy: '正在分离…',
    btnStemsDoneInline: '已分离音轨',
    labelTrackDialogueTts: '台词人声轨',
    labelTrackVocalsStem: '视频原片提取人声',
    labelTrackAmbienceStem: '现场环境音轨',
    labelAmbienceGain: '环境音音量微调 (dB)',
    audioEmptyHint: '暂未生成音频',
    continuitySectionTitle: '防穿帮连贯性检查',
    btnRunLocalAudit: '立即检查穿帮风险',
    btnAuditDoneInline: '检查完成',
    btnQueueAgentAudit: '深度 AI 审片',
    auditNoIssues: '机位轴线、人物服装、场景方位与道具衔接均连贯无误。',
    auditNotChecked: '点击右上角「立即检查穿帮风险」可快速排查跳轴与换装穿帮。',

    // Timeline Dock
    timelineTitle: '多轨粗剪预览',
    btnExpandTimeline: '展开时间轴',
    btnCollapseTimeline: '收起',
    trackV1: '画面轨',
    trackA1: '台词人声',
    trackA2: '现场环境音',
    trackS1: '台词字幕',
    clipAmbienceLabel: '现场雨声/环境音',
    clipDialogueFallback: '台词配音',
    btnPlay: '播放预览',
    btnPause: '暂停',
    shortcutSpaceHint: '空格键播放/暂停',
    btnPrevShot: '上一镜',
    btnNextShot: '下一镜',
    btnLoop: '循环播放',
    labelZoom: '缩放',
    labelShotDurationAdjust: '时长',
    muteTrack: '静音此轨',
    unmuteTrack: '恢复声音',
    toggleSubtitles: '显示/隐藏画面字幕',
    duckingBadge: '人声时自动压低环境音',
    timelineEmptyHint: '暂无镜头可预览，请先在上方看板新增镜头。',
  },
  en: {
    navEpisodes: 'Scenes',
    navAllScenes: 'All Scenes',
    btnAddScene: 'New Scene',
    btnEditScene: 'Edit Scene',
    btnDeleteScene: 'Delete Scene',
    btnConfirmDeleteScene: 'Confirm',
    btnCancelDelete: 'Cancel',
    modalAddSceneTitle: 'New Scene',
    modalEditSceneTitle: 'Edit Scene',
    fieldSceneTitle: 'Scene Title',
    fieldSceneLocation: 'Location (Inherits Compass & Lighting)',
    fieldSceneTime: 'Time & Mood',
    fieldSceneSummary: 'Scene Beat Summary',
    sceneUnboundLocation: 'No Location',
    shotsUnit: 'shots',
    secUnit: 's',

    filterAll: 'All Shots',
    filterMissingKf: 'Needs Keyframe',
    filterMissingVideo: 'Needs Video',
    filterMissingAudio: 'Needs Voice',
    filterAuditIssues: 'Continuity Alerts',
    btnSelectAll: 'Select Page',
    btnDeselectAll: 'Deselect All',
    btnClearSelection: 'Clear',
    selectedCountLabel: 'Selected',
    selectedShotsSuffix: 'shots',
    btnBatchKfA: 'Generate Keyframes',
    btnBatchKfB: 'Generate End Frames',
    btnBatchTts: 'Generate Voiceover',
    btnBatchAudit: 'Continuity Check',
    batchFeedbackSent: 'Queued',
    focusPillActive: 'Auto-Catching Download',
    btnClearFocus: 'Stop Auto-Catch',

    btnAddShot: 'New Shot',
    btnEnterStage3d: 'Scene 3D Stage',
    btnSelectSceneShots: 'Select Scene',
    emptySceneHint: 'No matching shots in this view. Click below to add one.',
    btnCreateFirstShot: 'Add First Shot',
    badgeStartEnd: 'Start ➔ End',
    badgeSingleFrame: 'Single Frame',
    badgeBlockoutFallback: '3D Blockout',
    badgeAuditPassed: 'Continuity OK',
    badgeAuditIssues: 'Continuity Alert',
    badgeQueuedTask: 'Generating',
    badgeUnboundAsset: 'Unassigned',
    placeholderNoMedia: 'Drop video or keyframe image to import',
    dropOverlayHint: 'Drop to import video or keyframe',
    labelSpeaker: 'Speaker',
    speakerNone: 'Narration / Silent',
    placeholderDialogue: 'Type shot dialogue (saves automatically)…',
    btnShootInFlow: 'Copy Prompt & Auto-Catch',
    btnShootInFlowShort: 'Copy Prompt & Auto-Catch',
    btnShootInFlowArmed: 'Copied · Auto-Catching Download',
    btnOpenCabin: '3D Stage & Versions',
    btnMoreActions: 'More Shot Actions',
    btnMoveUp: 'Move Up',
    btnMoveDown: 'Move Down',
    btnDuplicateShot: 'Duplicate Shot',
    btnInsertShotBelow: 'Insert Shot Below',
    btnDeleteShot: 'Delete Shot',
    btnConfirmDeleteShot: 'Confirm Delete',

    toastStoryboardSaved: 'Storyboard changes saved automatically',
    toastFlowArmed: 'Prompt copied! Your next downloaded video will auto-import into this shot.',
    toastFlowClipboardOnly: 'Prompt copied to clipboard',
    toastFocusCleared: 'Auto-catch download unlocked',
    toastMediaUploadedImg: 'Keyframe imported and set as active version',
    toastMediaUploadedKfB: 'End frame imported and set as active version',
    toastMediaUploadedVid: 'Video imported and set as active take',
    toastBatchQueued: 'Added to AI Task Queue',
    toastBatchAlreadyQueued: 'Matching tasks are already in the queue',
    toastTtsDone: 'Voiceover generated and synced to timeline',
    toastStemsDone: 'Dialogue & ambience separated to timeline',
    errDropTempFile: 'Download still in progress (.crdownload/.part). Please wait until complete.',
    errDropEmptyFile: 'Dropped file is empty (0 bytes).',
    errDropInvalidExt: 'Unsupported file format. Drop PNG/JPG/WebP images or MP4/WebM videos.',

    cabinTitlePrefix: '3D Stage & Shot Studio',
    cabinTabStage3d: '3D Stage & Framing',
    cabinTabCandidates: 'Versions & Video Takes',
    cabinTabAudioPrompt: 'Voice, Stems & Prompt',
    cabinTabParams: 'Voice, Stems & Prompt',
    cabinTabAudioAudit: 'Voice, Stems & Prompt',
    btnCopyPromptInline: 'Copy Prompt',
    btnCopiedInline: 'Copied',
    btnSavedInline: 'Saved',
    btnRebuiltInline: 'Prompt Refreshed',
    fieldShotTitle: 'Shot Title',
    fieldShotSize: 'Framing',
    fieldFocalLength: 'Lens Focal Length',
    fieldCameraPreset: 'Camera Angle',
    fieldInterpMode: 'Frame Control',
    interpSingle: 'Start Frame Only (Free Motion)',
    interpStartEnd: 'Start ➔ End Frame Lock (A to B)',
    enableStartEndHint: 'Need exact end-frame composition? Enable Start ➔ End mode to add Frame B.',
    btnEnableStartEnd: 'Enable Start ➔ End Mode',
    fieldDurationSec: 'Duration (sec)',
    fieldTrimInSec: 'Trim In',
    fieldTrimOutSec: 'Trim Out',
    btnSyncVideoDuration: 'Match Video Duration',
    fieldLocation: 'Location',
    fieldCharactersAndWardrobe: 'Cast & Wardrobe Look',
    fieldProps: 'Key Props in Shot',
    fieldActionSummary: 'Action Summary',
    fieldMotionDesc: 'Camera Movement',
    fieldDialogue: 'Dialogue Line',
    fieldVeoPrompt: 'Video Generation Prompt (Veo 3.1)',
    btnRebuildPrompt: 'Refresh from Cast & Scene',
    labelBlockoutRefA: '3D Start Frame Guide',
    labelBlockoutRefB: '3D End Frame Guide',
    stage3dFallbackHint: 'Open the full Dual-Screen 3D Stage in the main workspace below.',
    btnJumpWorkspaceStage3d: 'Open Full 3D Stage',

    slotKeyframeATitle: 'Start Frame Versions',
    slotKeyframeBTitle: 'End Frame Versions (Frame B)',
    slotVideoTitle: 'Video Takes',
    btnUploadCandidate: 'Import File',
    btnQueueRedraw: 'Generate New Version',
    btnQueuedInline: 'Queued',
    btnCompareToggle: 'Compare Side-by-Side',
    btnExitCompare: 'Close Compare',
    badgeActiveTake: 'Active',
    btnSetActiveTake: 'Use This',
    btnRemoveCandidate: 'Remove',
    btnConfirmRemoveCandidate: 'Confirm Remove',
    emptyCandidatesHint: 'No versions yet. Drop an image/video here or click Generate New Version.',
    aspectMismatchWarn: 'Aspect ratio differs from project setting; letterboxed automatically.',
    compareSelectSlotA: 'Left Version',
    compareSelectSlotB: 'Right Version',

    audioSectionTitle: 'Dialogue Voiceover & Ambience Separation',
    promptSectionTitle: 'Framing, Cast Wardrobe & Video Prompt',
    labelTtsVoice: 'Voice Style',
    btnRunTts: 'Generate Voiceover',
    btnTtsBusy: 'Generating…',
    btnTtsDoneInline: 'Voiceover Ready',
    labelStemMode: 'Audio Split Method',
    stemModeAuto: 'Recommended Auto',
    stemModeDemucs: 'High-Precision Split (Demucs)',
    stemModeFfmpeg: 'Instant Ambience Split (<0.5s)',
    btnRunStems: 'Split Voice & Ambience',
    btnStemsBusy: 'Splitting…',
    btnStemsDoneInline: 'Stems Ready',
    labelTrackDialogueTts: 'Dialogue Voiceover',
    labelTrackVocalsStem: 'Extracted Vocals',
    labelTrackAmbienceStem: 'Room / Rain Ambience',
    labelAmbienceGain: 'Ambience Level (dB)',
    audioEmptyHint: 'Not generated yet',
    continuitySectionTitle: 'Continuity Check',
    btnRunLocalAudit: 'Check Continuity Now',
    btnAuditDoneInline: 'Checked',
    btnQueueAgentAudit: 'Deep AI Check',
    auditNoIssues: '180° camera line, wardrobe looks, compass direction, and props all match.',
    auditNotChecked: 'Click "Check Continuity Now" to verify camera axis and wardrobe consistency.',

    timelineTitle: 'Rough-Cut Timeline',
    btnExpandTimeline: 'Show Timeline',
    btnCollapseTimeline: 'Hide',
    trackV1: 'Video',
    trackA1: 'Dialogue',
    trackA2: 'Ambience',
    trackS1: 'Subtitles',
    clipAmbienceLabel: 'Rain / Room Ambience',
    clipDialogueFallback: 'Voiceover',
    btnPlay: 'Play',
    btnPause: 'Pause',
    shortcutSpaceHint: 'Space to Play/Pause',
    btnPrevShot: 'Previous Shot',
    btnNextShot: 'Next Shot',
    btnLoop: 'Loop Playback',
    labelZoom: 'Zoom',
    labelShotDurationAdjust: 'Duration',
    muteTrack: 'Mute Track',
    unmuteTrack: 'Unmute Track',
    toggleSubtitles: 'Toggle Subtitles Overlay',
    duckingBadge: 'Auto-Duck Ambience',
    timelineEmptyHint: 'No shots yet. Add shots in the Storyboard above to preview.',
  },
} as const;

export type M2Key = keyof typeof M2_DICTIONARY.zh;

const SHOT_SIZE_LABELS: Record<ShotSize, { zh: string; en: string }> = {
  EWS: { zh: '远景', en: 'Extreme Wide' },
  WS: { zh: '全景', en: 'Wide' },
  MS: { zh: '中景', en: 'Medium' },
  MCU: { zh: '近景', en: 'Medium Close-Up' },
  CU: { zh: '特写', en: 'Close-Up' },
  ECU: { zh: '大特写', en: 'Extreme Close-Up' },
};

const CAMERA_PRESET_LABELS: Record<CameraPresetType, { zh: string; en: string }> = {
  master: { zh: '双人全景主镜头', en: 'Master Two-Shot' },
  ots_a: { zh: '越肩正打 (拍角色 B)', en: 'Over-the-Shoulder A' },
  ots_b: { zh: '越肩反打 (拍角色 A)', en: 'Over-the-Shoulder B' },
  closeup_a: { zh: '角色 A 单人近景/特写', en: 'Single Close-Up A' },
  closeup_b: { zh: '角色 B 单人近景/特写', en: 'Single Close-Up B' },
  low_angle: { zh: '仰拍气势机位', en: 'Low Angle' },
  high_angle: { zh: '俯拍压迫机位', en: 'High Angle' },
  tracking: { zh: '跟随运动机位', en: 'Tracking Shot' },
  custom: { zh: '自由手调机位', en: 'Custom Rig' },
};

export function formatShotSizeLabel(shotSize: ShotSize, lang: Locale): string {
  const entry = SHOT_SIZE_LABELS[shotSize];
  return entry ? entry[lang] : shotSize;
}

export function formatCameraPresetLabel(preset: CameraPresetType, lang: Locale): string {
  const entry = CAMERA_PRESET_LABELS[preset];
  return entry ? entry[lang] : preset;
}

export function formatCandidateSourceLabel(source: string, lang: Locale): string {
  if (source === 'colab') return lang === 'zh' ? 'Colab 校色' : 'Colab color grade';
  if (lang === 'zh') {
    switch (source) {
      case 'flow_auto_ingest':
        return '下载自动入库';
      case 'upload':
        return '本地导入';
      case 'agent':
        return 'AI 生成';
      case 'comfyui':
        return '本地算力生成';
      case 'blockout':
        return '3D 构图草图';
      case 'demo':
        return '示例样片';
      default:
        return source;
    }
  }
  switch (source) {
    case 'flow_auto_ingest':
      return 'Auto-Caught';
    case 'upload':
      return 'Imported';
    case 'agent':
      return 'AI Generated';
    case 'comfyui':
      return 'Local GPU';
    case 'blockout':
      return '3D Guide';
    case 'demo':
      return 'Sample';
    default:
      return source;
  }
}

export function formatAuditCategoryLabel(category: string, lang: Locale): string {
  if (lang === 'zh') {
    switch (category) {
      case 'axis_180':
        return '180° 视线轴线';
      case 'wardrobe':
        return '服装造型连贯';
      case 'prop':
        return '关键道具衔接';
      case 'lighting':
        return '场景方位与光影';
      case 'framing':
        return '构图与说话人';
      default:
        return category;
    }
  }
  switch (category) {
    case 'axis_180':
      return '180° Eye-Line';
    case 'wardrobe':
      return 'Wardrobe';
    case 'prop':
      return 'Props';
    case 'lighting':
      return 'Compass & Light';
    case 'framing':
      return 'Framing';
    default:
      return category;
  }
}

export function useM2I18n(): {
  lang: Locale;
  m2t: (key: M2Key) => string;
} {
  const { lang } = useI18n();
  const m2t = useCallback(
    (key: M2Key): string => {
      return M2_DICTIONARY[lang][key] ?? M2_DICTIONARY.zh[key];
    },
    [lang],
  );
  return useMemo(() => ({ lang, m2t }), [lang, m2t]);
}
