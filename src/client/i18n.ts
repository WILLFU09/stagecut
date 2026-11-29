import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Locale = 'zh' | 'en';

const DICTIONARY = {
  zh: {
    appSubtitle: '开源本地 AI 影视与短剧导演工作台',
    tabStory: '剧情导引',
    tabBible: '角色布景',
    tabStoryboard: '分镜看台',
    tabStage3d: '3D 机位',
    tabQueue: '任务箱',
    btnNewProject: '新建剧集',
    btnScriptWorkshop: '写剧本 / 拆小说',
    btnExport: '导出成片',
    btnSettings: '偏好与算力设置',
    btnRefreshHw: '重新检测显卡',
    langSwitchLabel: 'EN',
    langSwitchTitle: 'Switch to English',

    // New Project Modal
    modalNewProjectTitle: '新建剧集项目',
    fieldProjectTitle: '剧集名称',
    fieldProjectSynopsis: '故事一句话梗概（选填）',
    fieldAspectRatio: '画面比例',
    fieldFps: '帧率 (FPS)',
    fieldStylePrompt: '全剧视觉画风描述',
    btnCancel: '取消',
    btnCreate: '创建剧集',
    btnSave: '保存',
    btnClose: '关闭',
    btnDelete: '删除',

    // Series Bible
    bibleTitle: '角色、布景与关键道具',
    bibleSubtitle:
      '提前定好演员长相、服装造型、房间朝向和随身道具，让后续每个镜头换机位不换脸、不穿帮。',
    sectionCharacters: '演员角色',
    sectionLocations: '拍摄场地',
    sectionProps: '关键道具',
    sectionAll: '全部设定',
    btnAddCharacter: '添加角色',
    btnAddVariant: '新增服装造型',
    btnAddLocation: '添加拍摄场地',
    btnAddProp: '添加关键道具',
    btnEdit: '编辑',
    btnUploadImg: '上传参考图',
    btnQueueGen: 'AI 生成图片',
    labelBonePrompt: '演员长相与体态特征',
    labelHeightCm: '身高 (cm)',
    labelMannequinColor: '3D 走位代表色',
    labelDefaultVoice: '角色默认配音音色',
    labelVoiceCloneRef: '本地声音克隆参考音频（选填）',
    labelVoiceCloneText: '参考音频对应台词（选填）',
    labelRole: '角色身份',
    labelWardrobePrompt: '服装款式与妆造状态描述',
    labelTurnaround2x2: '四视图造型卡',
    labelMasterPortrait: '角色正脸主参考图',
    labelRoomPreset: '关联 3D 房间模板',
    labelCompassNotes: '房间东南西北陈设（防跳轴场记）',
    labelLightingMood: '现场光线与氛围',
    labelEnvPrompt: '场景细节补充描述（选填）',
    labelPropCategory: '道具类型',
    labelPropOwner: '持有角色',
    labelPropOwnerNone: '公共道具 / 不限持有者',
    labelAnchorPrompt: '道具外观细节描述',
    statusDraft: '待出图',
    statusQueued: '排队生成中',
    statusReady: '已就绪',
    emptyPropsHint: '当前还没有添加关键道具。点击右上角「添加关键道具」可固定信物、证物或随身器物的外观。',
    toastBibleSaved: '✓ 角色与布景设定已保存',
    toastUploaded: '✓ 图片已上传并应用',
    toastQueued: '✓ 已加入 AI 任务箱',
    toastProjectCreated: '✓ 新剧集已创建并打开',

    // Modular Workspace Slots (M2-M5)
    slotStoryboardTitle: '分镜与多轨时间轴',
    slotStoryboardDesc: '在看板中编排镜头、试听配音并微调底部时间轴。',
    slotStageTitle: '3D 摆机位与取景',
    slotStageDesc: '左屏摆演员走位与防跳轴机位，右屏切换镜头焦段直接拍下构图底稿。',
    slotQueueTitle: 'AI 任务箱与下载自动入库',
    slotQueueDesc: '集中处理角色与分镜生图任务，拍好的视频下载后自动归入对应镜头。',
    modalHardwareTitle: '显卡与视频加速详情',
    modalSettingsTitle: '偏好与本地算力设置',
    modalExportTitle: '导出成片与后期工程',
    modalWorkshopTitle: '写剧本 / 拆小说（AI 自动排分镜）',
  },
  en: {
    appSubtitle: 'Open Local-First AI Cinema & Short-Drama Workstation',
    tabStory: 'Story',
    tabBible: 'Cast & Sets',
    tabStoryboard: 'Storyboard',
    tabStage3d: '3D Stage',
    tabQueue: 'AI Tasks',
    btnNewProject: 'New Project',
    btnScriptWorkshop: 'Script & Adapt',
    btnExport: 'Export',
    btnSettings: 'Preferences & Compute',
    btnRefreshHw: 'Re-check GPU',
    langSwitchLabel: '中',
    langSwitchTitle: '切换为简体中文',

    modalNewProjectTitle: 'New Drama Project',
    fieldProjectTitle: 'Project Title',
    fieldProjectSynopsis: 'One-Line Logline (Optional)',
    fieldAspectRatio: 'Aspect Ratio',
    fieldFps: 'Frame Rate (FPS)',
    fieldStylePrompt: 'Visual Look & Style',
    btnCancel: 'Cancel',
    btnCreate: 'Create Project',
    btnSave: 'Save',
    btnClose: 'Close',
    btnDelete: 'Delete',

    bibleTitle: 'Cast, Sets & Props',
    bibleSubtitle:
      'Lock actor faces, wardrobe looks, compass-aligned 3D rooms, and signature props so every shot stays consistent across cuts.',
    sectionCharacters: 'Cast',
    sectionLocations: 'Sets',
    sectionProps: 'Props',
    sectionAll: 'All Assets',
    btnAddCharacter: 'Add Actor',
    btnAddVariant: 'Add Outfit Look',
    btnAddLocation: 'Add Set',
    btnAddProp: 'Add Prop',
    btnEdit: 'Edit',
    btnUploadImg: 'Upload Image',
    btnQueueGen: 'Generate with AI',
    labelBonePrompt: 'Facial Features & Physique',
    labelHeightCm: 'Height (cm)',
    labelMannequinColor: '3D Stand-In Color',
    labelDefaultVoice: 'Default Dialogue Voice',
    labelVoiceCloneRef: 'Voice Clone Sample Audio (Optional)',
    labelVoiceCloneText: 'Sample Audio Transcript (Optional)',
    labelRole: 'Character Role',
    labelWardrobePrompt: 'Outfit & Makeup Condition',
    labelTurnaround2x2: '4-Angle Look Sheet',
    labelMasterPortrait: 'Master Face Reference',
    labelRoomPreset: '3D Stage Room Template',
    labelCompassNotes: 'Room Directions & Layout (Anti-Axis-Flip)',
    labelLightingMood: 'Lighting & Atmosphere',
    labelEnvPrompt: 'Extra Set Details (Optional)',
    labelPropCategory: 'Prop Type',
    labelPropOwner: 'Held By',
    labelPropOwnerNone: 'Shared / Anyone',
    labelAnchorPrompt: 'Prop Visual Details',
    statusDraft: 'Needs Image',
    statusQueued: 'In AI Queue',
    statusReady: 'Ready',
    emptyPropsHint: 'No props added yet. Click "Add Prop" to keep signature items, clues, or gear consistent across shots.',
    toastBibleSaved: '✓ Cast & Set changes saved',
    toastUploaded: '✓ Image uploaded and linked',
    toastQueued: '✓ Added to AI Tasks',
    toastProjectCreated: '✓ New project created',

    slotStoryboardTitle: 'Storyboard & Multi-Track Timeline',
    slotStoryboardDesc: 'Arrange shots, preview dialogue, and trim tracks on the timeline.',
    slotStageTitle: '3D Stage & Camera Framing',
    slotStageDesc: 'Block actors on the left sandbox and frame lenses on the right monitor.',
    slotQueueTitle: 'AI Tasks & Video Auto-Ingest',
    slotQueueDesc: 'Manage AI image tasks and automatically catch downloaded videos.',
    modalHardwareTitle: 'GPU & Video Acceleration Details',
    modalSettingsTitle: 'Preferences & Local Compute',
    modalExportTitle: 'Export Video & Editing Projects',
    modalWorkshopTitle: 'Script & Novel-to-Storyboard Workshop',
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
      document.title = lang === 'zh' ? 'StageCut · 导演工作台' : 'StageCut · Director workspace';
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
