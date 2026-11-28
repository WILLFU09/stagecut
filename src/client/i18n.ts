import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Locale = 'zh' | 'en';

const DICTIONARY = {
  zh: {
    appSubtitle: '开源本地 AI 影视剧导演工作台',
    tabBible: '剧集圣经',
    tabStoryboard: '分镜与时间轴',
    tabStage3d: '双屏 3D 导演台',
    tabQueue: '工单与收件箱',
    btnNewProject: '新建剧集',
    btnScriptWorkshop: '剧本工坊',
    btnExport: '后期导出',
    btnSettings: '算力设置',
    btnRefreshHw: '重新体检显卡',
    langSwitchLabel: 'EN',
    langSwitchTitle: 'Switch to English',

    // New Project Modal
    modalNewProjectTitle: '新建本地剧集工程',
    fieldProjectTitle: '剧集名称',
    fieldProjectSynopsis: '故事梗概 / 核心钩子',
    fieldAspectRatio: '全链路锁定画幅',
    fieldFps: '帧率 (FPS)',
    fieldStylePrompt: '全剧视觉美学锚点 (Style Prompt)',
    btnCancel: '取消',
    btnCreate: '创建工程',
    btnSave: '保存修改',
    btnClose: '关闭',
    btnDelete: '删除',

    // Series Bible
    bibleTitle: '三大防穿帮剧集圣经 (Series Bible)',
    bibleSubtitle:
      '统一锁定角色面部骨相与多套 2×2 四宫格服装子卡、固定东西南北方位的 3D 房间白模场景，以及跨镜头关键道具锚点。',
    sectionCharacters: '角色库（骨相主卡 + 2×2 造型）',
    sectionLocations: '场景库（绑定 3D 方位白模）',
    sectionProps: '关键道具库',
    sectionAll: '全部圣经资产',
    btnAddCharacter: '新建角色主卡',
    btnAddVariant: '新增 2×2 造型子卡',
    btnAddLocation: '新建方位场景卡',
    btnAddProp: '新建关键道具卡',
    btnEdit: '编辑设定',
    btnUploadImg: '上传图片',
    btnQueueGen: '派发 AI 工单',
    labelBonePrompt: '面部骨相与体态锚点 (Bone-Structure Prompt)',
    labelHeightCm: '身高 (cm)',
    labelMannequinColor: '3D 木偶代表色',
    labelDefaultVoice: '默认配音音色 (Edge-TTS)',
    labelVoiceCloneRef: '本地语音克隆参考音频路径（可选）',
    labelVoiceCloneText: '克隆参考音频对应台词（可选）',
    labelRole: '角色定位',
    labelWardrobePrompt: '服装/战损外观描述 (Wardrobe Prompt)',
    labelTurnaround2x2: '2×2 四宫格三视图',
    labelMasterPortrait: '角色骨相主参考图',
    labelRoomPreset: '绑定 3D 舞台房间白模',
    labelCompassNotes: '东南西北固定方位场记（防跨集跳轴）',
    labelLightingMood: '主光影与色温氛围',
    labelEnvPrompt: '场景环境生成提示词 (Environment Prompt)',
    labelPropCategory: '道具类别',
    labelPropOwner: '归属角色',
    labelPropOwnerNone: '公共 / 无固定归属',
    labelAnchorPrompt: '道具外观锁定提示词 (Anchor Prompt)',
    statusDraft: '待生图',
    statusQueued: '已入队',
    statusReady: '已锁定',
    emptyPropsHint: '当前剧集暂无关键道具卡，点击右上角“新建关键道具卡”锁定核心信物或证物外观。',
    toastBibleSaved: '剧集圣经已保存至本地 bible.json',
    toastUploaded: '本地媒体资产已上传并关联',
    toastQueued: '已写入 agent_queue.json 待执行工单队列',
    toastProjectCreated: '新剧集本地目录已创建并切换',

    // Modular Workspace Slots (M2-M5)
    slotStoryboardTitle: '分镜主看板与多轨预览时间轴（M2 模块槽位已就绪）',
    slotStoryboardDesc:
      '当前已载入本集分镜脚本与演示样片，可在此直接试播样板镜头；完整拖拽看板、底部 V1/A1/A2/S1 时间轴与单镜多候选精修舱挂载于此视图槽。',
    slotStageTitle: '双屏 React Three Fiber 3D 导演台（M3 模块槽位已就绪）',
    slotStageDesc:
      '当前已绑定本场 stage_layout.json 空间坐标与 180° 正反打三机位参数；左屏上帝沙盘与右屏 16/35/50/85mm 光学监视器挂载于此视图槽。',
    slotQueueTitle: '多宿主工单队列与本地下载夹自动吸片（M4 模块槽位已就绪）',
    slotQueueDesc:
      '实时同步项目根目录 agent_queue.json，支持 Antigravity 内置生图助手与 Google Flow 视频无缝回填。',
    modalHardwareTitle: '宿主机显卡与编码器自适应体检报告',
    modalSettingsTitle: '本地算力与下载夹收件箱设置',
    modalExportTitle: '三大后期工程与硬件加速粗剪导出（M5 模块槽位）',
    modalWorkshopTitle: '双入口 AI 剧本工坊：一句话原创 & 小说改编（M5 模块槽位）',
  },
  en: {
    appSubtitle: 'Open Local-First AI Cinema & Short-Drama Workstation',
    tabBible: 'Series Bible',
    tabStoryboard: 'Storyboard & Timeline',
    tabStage3d: 'Dual 3D Stage',
    tabQueue: 'Agent Queue',
    btnNewProject: 'New Project',
    btnScriptWorkshop: 'Script Workshop',
    btnExport: 'Export NLE',
    btnSettings: 'Compute Settings',
    btnRefreshHw: 'Re-probe GPU',
    langSwitchLabel: '中文',
    langSwitchTitle: '切换为简体中文',

    modalNewProjectTitle: 'Create Local Drama Project',
    fieldProjectTitle: 'Project Title',
    fieldProjectSynopsis: 'Synopsis / Logline',
    fieldAspectRatio: 'End-to-End Aspect Ratio Lock',
    fieldFps: 'Frame Rate (FPS)',
    fieldStylePrompt: 'Global Visual Style Anchor',
    btnCancel: 'Cancel',
    btnCreate: 'Create Project',
    btnSave: 'Save Changes',
    btnClose: 'Close',
    btnDelete: 'Delete',

    bibleTitle: 'Anti-Continuity Series Bible',
    bibleSubtitle:
      'Lock character bone-structure master cards + 2×2 wardrobe turnaround grids, compass-locked 3D room presets, and key prop visual anchors across episodes.',
    sectionCharacters: 'Characters (Bone Master + 2×2 Grids)',
    sectionLocations: 'Locations (3D Compass Presets)',
    sectionProps: 'Key Props',
    sectionAll: 'All Bible Assets',
    btnAddCharacter: 'New Character',
    btnAddVariant: 'Add 2×2 Wardrobe',
    btnAddLocation: 'New Location',
    btnAddProp: 'New Key Prop',
    btnEdit: 'Edit',
    btnUploadImg: 'Upload Image',
    btnQueueGen: 'Queue AI Task',
    labelBonePrompt: 'Facial Bone-Structure & Physique Prompt',
    labelHeightCm: 'Height (cm)',
    labelMannequinColor: '3D Mannequin Color',
    labelDefaultVoice: 'Default Voice (Edge-TTS)',
    labelVoiceCloneRef: 'Voice Clone Reference Audio (Optional)',
    labelVoiceCloneText: 'Voice Clone Prompt Transcript (Optional)',
    labelRole: 'Role / Archetype',
    labelWardrobePrompt: 'Wardrobe / Battle-Damaged Prompt',
    labelTurnaround2x2: '2×2 Turnaround Grid',
    labelMasterPortrait: 'Master Bone-Structure Portrait',
    labelRoomPreset: 'Bound 3D Stage Whitebox Preset',
    labelCompassNotes: 'N/S/E/W Compass Continuity Notes',
    labelLightingMood: 'Key Lighting & Color Mood',
    labelEnvPrompt: 'Environment Generation Prompt',
    labelPropCategory: 'Prop Category',
    labelPropOwner: 'Owner Character',
    labelPropOwnerNone: 'Shared / Unassigned',
    labelAnchorPrompt: 'Prop Visual Anchor Prompt',
    statusDraft: 'Draft',
    statusQueued: 'Queued',
    statusReady: 'Locked',
    emptyPropsHint: 'No key props yet. Click "New Key Prop" to lock signature tokens, evidence, or gear.',
    toastBibleSaved: 'Series Bible saved to local bible.json',
    toastUploaded: 'Local media uploaded and linked',
    toastQueued: 'Task dispatched to agent_queue.json',
    toastProjectCreated: 'New local project created and activated',

    slotStoryboardTitle: 'Storyboard Kanban & Multi-Track Timeline (M2 Slot Ready)',
    slotStoryboardDesc:
      'Active episode storyboard and synthesized demo takes are loaded below; full drag-drop Kanban, V1/A1/A2/S1 timeline, and candidate cabin plug into this slot.',
    slotStageTitle: 'Dual-Screen React Three Fiber 3D Director Stage (M3 Slot Ready)',
    slotStageDesc:
      'Scene stage_layout.json actors and 180° 3-camera rigs are loaded; God’s-Eye Sandbox and 16/35/50/85mm optical monitor plug into this slot.',
    slotQueueTitle: 'Agent Queue & Downloads Focus Auto-Ingest (M4 Slot Ready)',
    slotQueueDesc:
      'Synced live with agent_queue.json for zero-key Antigravity image generation and Google Flow MP4 auto-ingest.',
    modalHardwareTitle: 'Host GPU & FFmpeg Hardware Profiler Report',
    modalSettingsTitle: 'Local Compute & Downloads Ingest Settings',
    modalExportTitle: 'NLE Exporters: FCPXML, JianYing Draft & FFmpeg MP4 (M5 Slot)',
    modalWorkshopTitle: 'Dual-Entry Script Workshop: Idea2Drama & Novel2Drama (M5 Slot)',
  },
} as const;

export type TranslationKey = keyof typeof DICTIONARY.zh;

export interface I18nContextValue {
  lang: Locale;
  setLang: (next: Locale) => void;
  toggleLang: () => void;
  t: (key: TranslationKey) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

const STORAGE_KEY = 'stagecut_locale';

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Locale>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    }
    return 'zh';
  });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, lang);
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    }
  }, [lang]);

  const setLang = useCallback((next: Locale) => {
    setLangState(next);
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => (prev === 'zh' ? 'en' : 'zh'));
  }, []);

  const t = useCallback(
    (key: TranslationKey): string => {
      return DICTIONARY[lang][key] ?? DICTIONARY.zh[key];
    },
    [lang],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ lang, setLang, toggleLang, t }),
    [lang, setLang, toggleLang, t],
  );

  return React.createElement(I18nContext.Provider, { value }, children);
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside <I18nProvider>');
  }
  return ctx;
}
