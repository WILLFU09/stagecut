import type {
  AspectRatio,
  CameraPresetType,
  FocalLengthMm,
  MasterSopStep,
  RoomPresetId,
  ShotSize,
  StoryBeatKind,
  StoryBlueprint,
  StoryPhaseId,
} from '../../../shared/types';

export interface InspirationPreset {
  id: string;
  chipZh: string;
  chipEn: string;
  premiseZh: string;
  premiseEn: string;
  genreId: string;
  filmStockId: string;
}

export const STORY_INSPIRATIONS: readonly InspirationPreset[] = [
  {
    id: 'heiress_cafe',
    chipZh: '豪门真假千金在街角咖啡馆摊牌，打翻热咖啡露出手腕旧疤',
    chipEn: 'True & fake heiresses confront in a corner cafe; spilled coffee reveals a wrist scar',
    premiseZh: '豪门真假千金在深夜街角咖啡馆摊牌，假千金失手打翻热咖啡露出手腕旧疤',
    premiseEn:
      'True and fake heiresses confront each other in a late-night corner cafe; spilled hot coffee exposes an old wrist scar that flips their identities.',
    genreId: '悬疑反转',
    filmStockId: 'kodak_500t',
  },
  {
    id: 'amnesia_watch',
    chipZh: '失忆调查员在午夜电梯捡起停在 23:47 的染血怀表',
    chipEn: 'Amnesiac investigator finds a blood-stained pocket watch stopped at 23:47 in a lift',
    premiseZh: '失忆调查员在停摆的午夜电梯里捡起停在 23:47 的染血怀表，轿厢镜面映出自己正是按下急停的人',
    premiseEn:
      'An amnesiac investigator finds a blood-stained brass pocket watch stopped at 23:47 inside a stalled midnight elevator.',
    genreId: '悬疑反转',
    filmStockId: 'arri_cold',
  },
  {
    id: 'boardroom_heir',
    chipZh: '失踪三年的继承人推开顶楼董事会大门，亮出夺权录音笔',
    chipEn: 'Missing heir enters the rooftop boardroom and slides a live voice recorder onto the desk',
    premiseZh: '被宣告失踪三年的集团继承人推开摩天楼总裁办大门，将一支亮着红灯的录音笔推到副总签字笔前',
    premiseEn:
      'Presumed missing for three years, the rightful heir walks into the skyscraper boardroom and slides a live voice recorder right beside the VP’s fountain pen.',
    genreId: '都市爽剧',
    filmStockId: 'vertical_drama',
  },
] as const;

export const LAUNCHPAD_ASPECT_OPTIONS: ReadonlyArray<{
  ratio: AspectRatio;
  labelZh: string;
  labelEn: string;
}> = [
  { ratio: '9:16', labelZh: '9:16 竖屏短剧', labelEn: '9:16 Vertical Drama' },
  { ratio: '16:9', labelZh: '16:9 横屏短片', labelEn: '16:9 Widescreen HD' },
  { ratio: '2.39:1', labelZh: '2.39:1 电影宽银幕', labelEn: '2.39:1 Cinema Scope' },
] as const;

export function extractTitleHintFromGeminiPaste(rawText: string): string {
  const loglineMatch = rawText.match(/"logline"\s*:\s*"([^"]{4,120})"/);
  if (loglineMatch?.[1]) {
    return loglineMatch[1].trim();
  }
  const lines = rawText
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#*>-]+\s*/, '').trim())
    .filter((line) => line.length >= 6 && !/^Step\s*\d+/i.test(line) && !line.startsWith('|'));
  return lines[0] ?? '';
}

/**
 * Auto-infers a crisp 6–14 character drama title (or clean English short title)
 * from the user's raw story premise when the optional title input is left blank.
 */
export function inferProjectTitleFromPremise(
  rawText: string,
  genre: string,
  isZh: boolean,
): string {
  const cleaned = rawText
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*>`"“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return isZh ? `${genre.trim().slice(0, 4) || '原创'}短剧企划` : 'Untitled Story Project';
  }

  const bracketMatch = cleaned.match(/《([^》]{2,16})》/);
  if (bracketMatch?.[1]) {
    const inside = bracketMatch[1].trim();
    if (inside.length >= 4) {
      return inside.slice(0, 14);
    }
  }

  const hasCjk = /[\u4e00-\u9fa5]/.test(cleaned);
  if (!hasCjk) {
    const firstClauseEn =
      cleaned
        .split(/[,.;:!?\n—-]+/)[0]
        ?.replace(/^(?:a|an|the|in|inside|when|after)\s+/i, '')
        .trim() ?? cleaned;
    const words = firstClauseEn.split(/\s+/).filter(Boolean).slice(0, 5);
    const titled = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return (titled || 'Cinema Story Project').slice(0, 36);
  }

  const clauses = cleaned
    .split(/[，,。！!？?；;\n—]+/)
    .map((c) =>
      c
        .replace(
          /^(?:我想拍一段|我想拍一个|我想拍|想拍一段|想拍一个|想拍|故事讲述|剧情是|故事是|关于|例如|比如)[：:\s]*/,
          '',
        )
        .trim(),
    )
    .filter(Boolean);

  let candidate = (clauses[0] ?? cleaned)
    .replace(/被宣告(?:坠海|失踪)?[0-9一二三四五六七八九十]+年的/g, '')
    .replace(/在(?:深夜|雨夜|停摆的|空无一人的|昏暗的)/g, '于')
    .replace(/(?:突然|猛地|失手|意外|竟然|居然)/g, '');

  if (candidate.length > 14) {
    const pairMatch = candidate.match(
      /^([\u4e00-\u9fa5]{2,6}?)(?:在|于|推开|闯入|回到)([\u4e00-\u9fa5]{2,6}?)(?:里|中|内|大门)?(?:发现|捡起|亮出|撞见|摊牌|收到|揭开)/,
    );
    if (pairMatch?.[1] && pairMatch[2]) {
      candidate = `${pairMatch[1]}·${pairMatch[2]}`;
    }
  }

  if (candidate.length > 14) {
    candidate = Array.from(candidate).slice(0, 13).join('');
    candidate = candidate.replace(/[的在了与和将把向于着过里中一幅一枚一支一份一个]$/u, '');
  }

  if (candidate.length < 6 && clauses[1]) {
    const combined = `${candidate}·${clauses[1]}`;
    candidate = Array.from(combined).slice(0, 13).join('');
    candidate = candidate.replace(/[的在了与和将把向于着过里中·]$/u, '');
  }

  if (candidate.length < 6) {
    const suffix = genre.trim().slice(0, 4) || '短剧企划';
    candidate = `${candidate}·${suffix}`.slice(0, 14);
  }

  return candidate;
}

export interface GenreOption {
  id: string;
  labelZh: string;
  labelEn: string;
  toneZh: string;
  toneEn: string;
}

export const STORY_GENRE_OPTIONS: readonly GenreOption[] = [
  {
    id: '悬疑反转',
    labelZh: '悬疑反转',
    labelEn: 'Suspense Twist',
    toneZh: '高密度细节伏笔、眼神试探与压迫反转',
    toneEn: 'High-tension micro-clues, sharp eyelines, and sudden power reversal',
  },
  {
    id: '都市爽剧',
    labelZh: '都市爽剧',
    labelEn: 'Urban Power Drama',
    toneZh: '强情绪身份对撞、干脆台词与高光打脸节奏',
    toneEn: 'Fast status clash, razor-sharp dialogue, and cathartic payoff',
  },
  {
    id: '科幻暗黑',
    labelZh: '科幻暗黑',
    labelEn: 'Cyber Neo-Noir',
    toneZh: '冷冽科技霓虹、精密博弈与反乌托邦悬念',
    toneEn: 'Cold neon atmospherics, clinical mind games, and sci-fi mystery',
  },
  {
    id: '情感虐恋',
    labelZh: '情感虐恋',
    labelEn: 'Emotional Melodrama',
    toneZh: '克制欲言又止、近景呼吸感与宿命感拉扯',
    toneEn: 'Restrained longing, intimate close-ups, and emotional subtext',
  },
  {
    id: '热血漫剧',
    labelZh: '热血漫剧',
    labelEn: 'Stylized Action Anime',
    toneZh: '极具张力的构图透视、动势定格与燃向卡点',
    toneEn: 'Dynamic perspective framing, kinetic poses, and high-impact beats',
  },
] as const;

export interface PaceOption {
  shotCount: number;
  targetDurationSec: number;
  labelZh: string;
  labelEn: string;
}

export const STORY_PACE_OPTIONS: readonly PaceOption[] = [
  {
    shotCount: 4,
    targetDurationSec: 16,
    labelZh: '4 镜精悍对峙 ~16s',
    labelEn: '4 Beats · Tight Duel (~16s)',
  },
  {
    shotCount: 6,
    targetDurationSec: 24,
    labelZh: '6 镜完整起承转合 ~24s',
    labelEn: '6 Beats · Full Arc (~24s)',
  },
  {
    shotCount: 8,
    targetDurationSec: 32,
    labelZh: '8 镜深度剧情 ~32s',
    labelEn: '8 Beats · Deep Scene (~32s)',
  },
] as const;

export interface FilmStockPreset {
  id: string;
  shortZh: string;
  shortEn: string;
  prompt: string;
  swatchColor: string;
  swatchSecondary: string;
}

export const FILM_STOCK_PRESETS: readonly FilmStockPreset[] = [
  {
    id: 'kodak_500t',
    shortZh: 'Kodak Vision3 500T 胶片颗粒质感',
    shortEn: 'Kodak Vision3 500T Film Grain',
    prompt: 'Kodak Vision3 500T 5219 color negative film grain, cinematic halation, organic skin tones',
    swatchColor: '#f59e0b',
    swatchSecondary: '#38bdf8',
  },
  {
    id: 'arri_cold',
    shortZh: 'Arri Alexa 冷峻纪实',
    shortEn: 'Arri Alexa Neo-Noir Realism',
    prompt: 'Arri Alexa Mini LF clinical neo-noir contrast, subtle cold steel highlights, natural pores',
    swatchColor: '#38bdf8',
    swatchSecondary: '#64748b',
  },
  {
    id: 'wkw_neon',
    shortZh: '王家卫霓虹暗房质感',
    shortEn: 'Wong Kar-wai Tungsten Neon',
    prompt: 'Wong Kar-wai tungsten neon halation, saturated cyan-amber shadows, atmospheric rain reflections',
    swatchColor: '#e11d48',
    swatchSecondary: '#f59e0b',
  },
  {
    id: 'shinkai_luminous',
    shortZh: '新海诚高透光影动画',
    shortEn: 'Shinkai Luminous Cinema',
    prompt: 'Makoto Shinkai luminous atmospheric anime cinema, volumetric rim light, crisp cel details',
    swatchColor: '#0ea5e9',
    swatchSecondary: '#fbbf24',
  },
  {
    id: 'silver_halide_bw',
    shortZh: '银盐黑白胶片质感',
    shortEn: 'Silver Halide B&W',
    prompt: 'Ilford HP5 Plus 400 silver halide black and white cinema film, sculpted key light, fine halide grain',
    swatchColor: '#d4d4d8',
    swatchSecondary: '#52525b',
  },
  {
    id: 'vertical_drama',
    shortZh: '高反差竖屏爽剧质感',
    shortEn: 'High-Contrast Short Drama',
    prompt: 'high-contrast luxury vertical drama lighting, razor-sharp facial rim light, expressive catchlights',
    swatchColor: '#fb923c',
    swatchSecondary: '#f43f5e',
  },
] as const;

export const ROOM_SHORT_LABELS: Record<RoomPresetId, { zh: string; en: string }> = {
  interrogation_room: { zh: '审讯室', en: 'Interrogation Room' },
  neon_cafe_booth: { zh: '街角咖啡馆', en: 'Corner Cafe' },
  executive_office: { zh: '总裁办公室', en: 'Executive Office' },
  rainy_bedroom: { zh: '雨夜卧室', en: 'Rainy Bedroom' },
  alleyway_corner: { zh: '暗巷街角', en: 'Wet Alleyway' },
};

export type BeatKindIconName = 'flame' | 'zap' | 'refresh' | 'sparkles' | 'crosshair';

export function formatBeatKindBadge(
  kind: StoryBeatKind,
  isZh: boolean,
): { icon: BeatKindIconName; label: string; toneClass: string } {
  switch (kind) {
    case 'opening_hook':
      return {
        icon: 'flame',
        label: isZh ? '黄金3秒钩子' : '0–3s Hook',
        toneClass: 'sc-beat-badge--hook',
      };
    case 'escalation':
      return {
        icon: 'zap',
        label: isZh ? '冲突升级' : 'Escalation',
        toneClass: 'sc-beat-badge--escalation',
      };
    case 'turn':
      return {
        icon: 'refresh',
        label: isZh ? '剧情反转' : 'Midpoint Turn',
        toneClass: 'sc-beat-badge--turn',
      };
    case 'climax':
      return {
        icon: 'sparkles',
        label: isZh ? '情绪高潮' : 'Climax',
        toneClass: 'sc-beat-badge--climax',
      };
    case 'cliffhanger':
      return {
        icon: 'crosshair',
        label: isZh ? '悬念卡点' : 'Cliffhanger',
        toneClass: 'sc-beat-badge--cliff',
      };
  }
}

export function formatPlainShotSize(shotSize: ShotSize, isZh: boolean): string {
  switch (shotSize) {
    case 'EWS':
      return isZh ? '远景' : 'Extreme Wide';
    case 'WS':
      return isZh ? '全景' : 'Wide';
    case 'MS':
      return isZh ? '中景' : 'Medium';
    case 'MCU':
      return isZh ? '近景' : 'Medium Close-Up';
    case 'CU':
      return isZh ? '特写' : 'Close-Up';
    case 'ECU':
      return isZh ? '大特写' : 'Extreme Close-Up';
  }
}

export function formatPlainLensBadge(
  shotSize: ShotSize,
  focalMm: FocalLengthMm,
  isZh: boolean,
): string {
  return `${formatPlainShotSize(shotSize, isZh)} · ${focalMm}mm`;
}

export function formatPlainCameraPreset(preset: CameraPresetType, isZh: boolean): string {
  switch (preset) {
    case 'master':
      return isZh ? '主全景同框' : 'Master Two-Shot';
    case 'ots_a':
      return isZh ? '过肩正打' : 'Over-Shoulder A';
    case 'ots_b':
      return isZh ? '过肩反打' : 'Over-Shoulder B';
    case 'closeup_a':
      return isZh ? '主讲人单人特写' : 'Speaker Close-Up';
    case 'closeup_b':
      return isZh ? '对手反应特写' : 'Reaction Close-Up';
    case 'low_angle':
      return isZh ? '压迫感低机位仰拍' : 'Low-Angle Power';
    case 'high_angle':
      return isZh ? '孤立感高机位俯拍' : 'High-Angle Isolation';
    case 'tracking':
      return isZh ? '跟随推拉运镜' : 'Tracking Push';
    case 'custom':
      return isZh ? '导演自定机位' : 'Custom Camera';
  }
}

export function getDisplayFilmStockLabel(filmStockPrompt: string | undefined, isZh: boolean): string {
  const raw = (filmStockPrompt ?? '').trim();
  if (!raw) {
    return isZh ? 'Kodak Vision3 500T 胶片颗粒质感' : 'Kodak Vision3 500T Film Grain';
  }
  const matched = FILM_STOCK_PRESETS.find(
    (p) => p.prompt.toLowerCase() === raw.toLowerCase() || raw.includes(p.shortZh),
  );
  if (matched) {
    return isZh ? matched.shortZh : matched.shortEn;
  }
  if (raw.toLowerCase().includes('kodak vision3 500t')) {
    return isZh ? 'Kodak Vision3 500T 胶片颗粒质感' : 'Kodak Vision3 500T Film Grain';
  }
  return raw.length > 38 ? `${raw.slice(0, 38)}…` : raw;
}

export function getPhaseMeta(
  phase: StoryPhaseId,
  isZh: boolean,
): {
  stepIndex: number;
  shortTitle: string;
  stageHeading: string;
  stepRangeLabel: string;
} {
  switch (phase) {
    case 'outline':
      return {
        stepIndex: 1,
        shortTitle: isZh ? '第 1 步 · 对齐故事核与钩子' : 'Step 1 · Story Core & Hook',
        stageHeading: isZh
          ? '第一阶段：本地母版工程建档与戏剧张力锁死（Step 01–03）'
          : 'Phase 1: Local Hub Architecture & Dramatic Spine Lock (Step 01–03)',
        stepRangeLabel: 'Step 01–03',
      };
    case 'cast_sets':
      return {
        stepIndex: 2,
        shortTitle: isZh ? '第 2 步 · 对齐演员定妆与场地' : 'Step 2 · Cast & 3D Sets',
        stageHeading: isZh
          ? '第二阶段：「四态同构」演员定妆与 3D 方位场地锁死（Step 04–06）'
          : 'Phase 2: 2×2 Turnaround Cast & Compass-Locked 3D Sets (Step 04–06)',
        stepRangeLabel: 'Step 04–06',
      };
    case 'beats_blocking':
      return {
        stepIndex: 3,
        shortTitle: isZh ? '第 3 步 · 对齐逐拍分镜与 3D 站位' : 'Step 3 · Beats & 3D Blocking',
        stageHeading: isZh
          ? '第三阶段：逐拍分镜拆解与 180° 防跳轴机位预演（Step 07–09）'
          : 'Phase 3: Beat-by-Beat Screenplay & 180° Safe Blocking (Step 07–09)',
        stepRangeLabel: 'Step 07–09',
      };
    case 'shoot_deliver':
      return {
        stepIndex: 4,
        shortTitle: isZh ? '第 4 步 · 逐拍出片与合成交付' : 'Step 4 · Shoot & Deliver',
        stageHeading: isZh
          ? '第四阶段：同构首尾帧生成、Flow 动态实拍与多轨成片交付（Step 10–12）'
          : 'Phase 4: Keyframes, Google Flow Shooting & Final NLE Delivery (Step 10–12)',
        stepRangeLabel: 'Step 10–12',
      };
  }
}

export function buildFallbackMasterSopSteps(
  projectId: string,
  episodeId: string,
  isZh: boolean,
): MasterSopStep[] {
  const projFolder = `projects/${projectId}`;
  return [
    {
      stepNumber: 1,
      phase: 'outline',
      title: isZh
        ? `在本地建立标准化剧集母版目录（防止跨工具断连丢文件）`
        : 'Lock Local Master Directory Structure (Zero Cloud Disconnect Loss)',
      whyExplanation: isZh
        ? `临时网页对话会在刷新后丢失上下文与原图，因此所有设定、首尾帧与视频原片统一存储在本地 \`${projFolder}\` 实时读写。StageCut 已为你自动建好以下 6 个标准工业子目录：`
        : `Ephemeral browser chats lose assets across refreshes. StageCut persists every master asset in \`${projFolder}\` across 6 standardized folders:`,
      actionLabel: isZh ? '核对本地工程目录规范' : 'Verify Project Directory Spec',
      specRows: [
        {
          folderOrKey: 'bible/characters',
          purpose: isZh ? '存放人物正脸主图与 2×2 四视图同构母版' : 'Master portraits & 2×2 turnaround sheets',
          namingExample: 'CHAR_Lead_Master.png、CHAR_Lead_2x2.png',
        },
        {
          folderOrKey: 'bible/locations',
          purpose: isZh ? '存放锁定东西南北方位的场地中性光母版图' : 'Compass-locked neutral set concept masters',
          namingExample: 'ENV_MainSet_Compass.png',
        },
        {
          folderOrKey: `episodes/${episodeId}/blockouts`,
          purpose: isZh ? '存放 3D 导演台导出的精确透视构图底稿' : '3D Stage Frame A / Frame B perspective blockouts',
          namingExample: 'BLK_Shot01_A.png、BLK_Shot01_B.png',
        },
        {
          folderOrKey: `episodes/${episodeId}/keyframes`,
          purpose: isZh ? '存放重打光后的同构首帧 A 与尾帧 B' : 'Relit identity-locked Start/End keyframes',
          namingExample: 'KF_Shot01_A.png、KF_Shot01_B.png',
        },
        {
          folderOrKey: `episodes/${episodeId}/flow_inbox`,
          purpose: isZh ? '存放从 Google Flow 导出的原始视频（自动监听入库）' : 'Raw MP4 clips auto-ingested from Google Flow',
          namingExample: 'RAW_Shot01_Take1.mp4',
        },
        {
          folderOrKey: `episodes/${episodeId}/exports`,
          purpose: isZh ? '存放带字幕粗剪 MP4、剪映草稿与达芬奇 FCPXML' : 'Subtitled MP4 rough-cut, CapCut & FCPXML exports',
          namingExample: `${projectId}_${episodeId}_roughcut.mp4`,
        },
      ],
    },
    {
      stepNumber: 2,
      phase: 'outline',
      title: isZh ? '锁死黄金前 3 秒视觉钩子与矛盾主线' : 'Lock the 0–3s Visual Hook & Core Conflict',
      whyExplanation: isZh
        ? '短剧与电影短片成败取决于前 `3s` 是否有具体的物理动作冲突（如打翻咖啡、亮出证物），绝不能用空洞旁白开场。'
        : 'Hook viewers in the first `3s` with concrete physical action rather than exposition.',
      actionLabel: isZh ? '定位编辑下方前 3 秒钩子' : 'Review 0–3s Hook Card Below',
    },
    {
      stepNumber: 3,
      phase: 'outline',
      title: isZh ? '锚定中段反转与集尾悬念卡点' : 'Anchor Midpoint Reversal & Ending Cliffhanger',
      whyExplanation: isZh
        ? '让观众情绪经历「压迫建立 — 局势反转 — 悬念留白」完整起伏，确认无误后拍板进入定妆阶段。'
        : 'Ensure clear power reversal at the midpoint and an unresolved visual hook on the final frame.',
      actionLabel: isZh ? '完成大纲校对并准备拍板' : 'Confirm Story Spine',
    },
    {
      stepNumber: 4,
      phase: 'cast_sets',
      title: isZh ? '建立演员骨相锚点与 2×2 四视图定妆卡（防止切镜头换脸）' : 'Lock Actor Bone Structure & 2×2 Turnaround Sheets',
      whyExplanation: isZh
        ? '直接用文字生成分镜会导致每镜主角长相漂移。先固定骨相描述与 `2×2`（正/侧/45°/背影）定妆母版，后续每镜强制引用同一母版。'
        : 'Locking facial bone prompts and `2×2` turnaround sheets eliminates character face drift between cuts.',
      actionLabel: isZh ? '一键派单生成角色 2×2 定妆图' : 'Queue Cast 2×2 Turnaround Sheets',
    },
    {
      stepNumber: 5,
      phase: 'cast_sets',
      title: isZh ? '绑定 3D 白模房间与东西南北陈设（防止背景乱跳）' : 'Bind 3D Room Template & N/S/E/W Compass Layout',
      whyExplanation: isZh
        ? '明确北墙、西窗、桌面与门口的固定朝向，让正打与反打背后的窗户和霓虹灯永远符合物理空间逻辑。'
        : 'Locking N/S/E/W landmarks ensures reverse-angle backgrounds match physical reality.',
      actionLabel: isZh ? '核对场地模板与方位场记' : 'Check 3D Room & Compass Notes',
    },
    {
      stepNumber: 6,
      phase: 'cast_sets',
      title: isZh ? '提取核心剧情信物与证物特写母版' : 'Isolate Hero Props & Visual Clues',
      whyExplanation: isZh
        ? '涉及推进反转的怀表、旧疤、芯片或合同必须单独锁定材质与细节，避免特写镜头出现形态穿帮。'
        : 'Hero props driving the twist get dedicated visual anchor prompts so insert close-ups stay exact.',
      actionLabel: isZh ? '核对关键道具外观描述' : 'Verify Key Prop Anchors',
    },
    {
      stepNumber: 7,
      phase: 'beats_blocking',
      title: isZh ? '将故事拆解为「一拍一动作」视听节拍流' : 'Break Plot into One-Action-Per-Beat Screenplay Cards',
      whyExplanation: isZh
        ? '每个 `4s` 镜头只承载一个清晰戏剧动作与一句核心台词，避免单镜头塞入过多动作导致 AI 视频崩坏。'
        : 'Keep each ~`4s` beat focused on one clear physical action and one crisp line for clean AI motion.',
      actionLabel: isZh ? '检查逐拍动作与台词节奏' : 'Inspect Beat Action & Dialogue',
    },
    {
      stepNumber: 8,
      phase: 'beats_blocking',
      title: isZh ? '匹配光学焦段（35mm 全景 / 50mm 过肩 / 85mm 特写）' : 'Assign Cinema Optics (35mm Wide / 50mm OTS / 85mm CU)',
      whyExplanation: isZh
        ? '建立空间用 `35mm` 全景，对话交锋用 `50mm` 过肩正反打，反转揭秘切 `85mm` 特写压缩背景突出眼神。'
        : 'Use `35mm` to establish geography, `50mm` for OTS dialogue, and `85mm` close-ups for emotional twists.',
      actionLabel: isZh ? '核对各拍景别与焦段递进' : 'Check Optical Lens Progression',
    },
    {
      stepNumber: 9,
      phase: 'beats_blocking',
      title: isZh ? '自动解算 180° 安全轴线三机位（严防正反打跳轴）' : 'Auto-Solve 180° Safe-Side Camera Rigs',
      whyExplanation: isZh
        ? '所有机位严格保持在双人连线同一安全侧，确保甲看右、乙看左的视线在剪辑切换时绝对连贯。'
        : 'Keeping Master, OTS-A, and OTS-B on the same safe side guarantees seamless eyeline matching.',
      actionLabel: isZh ? '拍板生成分镜台与 180° 3D 舞台' : 'Generate Storyboard & 3D Stage',
    },
    {
      stepNumber: 10,
      phase: 'shoot_deliver',
      title: isZh ? '按 3D 构图底稿生成同构首帧图（必要时加尾帧 B）' : 'Render Identity-Locked Keyframes from 3D Blockouts',
      whyExplanation: isZh
        ? '先出静态首帧确认构图、光影与骨相零穿帮，再送入视频模型，返工成本降低 `90%`。'
        : 'Approving static Frame A/B before video generation cuts wasted takes by `90%`.',
      actionLabel: isZh ? '一键补齐缺失镜头首帧派单' : 'Queue Missing Shot Keyframes',
    },
    {
      stepNumber: 11,
      phase: 'shoot_deliver',
      title: isZh ? '复制五层结构提示词赴 Google Flow (Veo 3.1) 拍片并自动入库' : 'Shoot in Google Flow (Veo 3.1) with Auto-Ingest',
      whyExplanation: isZh
        ? '点击每拍「复制提示词去 Flow 拍片」将同时开启下载目录监听，视频下载完成即自动归入该镜头并分离环境音轨。'
        : 'Copying a beat prompt arms Downloads Focus Auto-Ingest so downloaded MP4s land in the exact shot automatically.',
      actionLabel: isZh ? '复制首拍 Veo 3.1 提示词并开启自动入库' : 'Copy First Beat Flow Prompt',
    },
    {
      stepNumber: 12,
      phase: 'shoot_deliver',
      title: isZh ? '合成角色对白配音，一键导出带字幕样片或剪映/达芬奇工程' : 'Synthesize Dialogue & Export Subtitled MP4 / CapCut / FCPXML',
      whyExplanation: isZh
        ? '自动混合人声对白（`1.0`）与闪避环境音（`0.45`），硬压字幕直出 `24fps` 样片，或无损移交剪映 5.9 与 DaVinci Resolve 精剪。'
        : 'Mix dialogue with ducked ambience and export hardware-encoded MP4, JianYing/CapCut draft, or FCPXML v1.9.',
      actionLabel: isZh ? '打开成片与工程导出面板' : 'Open Final Export Modal',
    },
  ];
}

export function buildAntigravityCoDirectorPrompt(
  projectId: string,
  episodeId: string,
  premise: string,
  genre: string,
  filmStockPrompt: string,
  shotCount: number,
  aspectRatio: AspectRatio,
  isZh: boolean,
): string {
  const cleanPremise =
    premise.trim() ||
    (isZh
      ? '豪门真假千金在深夜街角咖啡馆摊牌，假千金打翻热咖啡露出手腕旧疤'
      : 'Two rivals confront each other in a late-night corner cafe');
  if (isZh) {
    return [
      `请作为 StageCut 首席导演编剧，围绕以下剧情灵感为项目 \`${projectId}\`（分集 \`${episodeId}\`）深度共创完整的四阶段制片蓝图：`,
      `- 剧情核心：${cleanPremise}`,
      `- 题材基调：${genre} · 画幅 \`${aspectRatio}\` · 24fps`,
      `- 锁定视觉色彩与胶片质感：\`${filmStockPrompt}\``,
      `- 目标节拍数：${shotCount} 拍`,
      ``,
      `请直接编写并保存 \`projects/${projectId}/episodes/${episodeId}/story_blueprint.json\`（包含一句话故事核、黄金前3秒钩子、中段反转、集尾悬念、12步工业化 masterSopSteps、演员 2×2 定妆设定、3D 房间模板与逐拍 180° 防跳轴分镜），StageCut 前端将通过 WebSocket 实时热更新呈现！`,
    ].join('\n');
  }
  return [
    `Act as StageCut Co-Director and craft a complete 4-stage StoryBlueprint for project \`${projectId}\` (episode \`${episodeId}\`):`,
    `- Premise: ${cleanPremise}`,
    `- Genre & Spec: ${genre} · Aspect \`${aspectRatio}\` · 24fps`,
    `- Locked Film Stock & Texture: \`${filmStockPrompt}\``,
    `- Target Beats: ${shotCount} beats`,
    ``,
    `Write directly to \`projects/${projectId}/episodes/${episodeId}/story_blueprint.json\` so the StageCut UI live-reloads via WebSocket.`,
  ].join('\n');
}

export function buildGeminiWebMasterPrompt(opts: {
  premise: string;
  genre: string;
  filmStockPrompt: string;
  aspectRatio: AspectRatio;
  shotCount: number;
  targetDurationSec: number;
  isZh: boolean;
}): string {
  const premise =
    opts.premise.trim() ||
    (opts.isZh
      ? '豪门真假千金在深夜街角咖啡馆摊牌，假千金打翻热咖啡露出手腕旧疤'
      : 'Rivals confront each other in a late-night corner cafe');

  if (opts.isZh) {
    return [
      `你现在是好莱坞与顶级短剧工业化 AI 制片总监。我想用「StageCut 本地母版中枢 + 3D 防跳轴预演 + Google Flow (Veo 3.1) 动态运镜」拍一段高质量成片：`,
      ``,
      `- 【故事灵感】：${premise}`,
      `- 【题材类型】：${opts.genre}`,
      `- 【统一技术规格】：画幅 \`${opts.aspectRatio}\`、帧率 \`24fps\`、总时长约 \`${opts.targetDurationSec}s\`（共 \`${opts.shotCount}\` 拍）`,
      `- 【锁定色彩与胶片质感】：\`${opts.filmStockPrompt}\``,
      ``,
      `请分两部分输出（方便我直接粘贴回 StageCut 一键转化为可交互制片流程）：`,
      `1. **工业化分步教学指南（Step 1 – Step 12）**：先写出技术规格锁定说明，再按四大阶段（大纲钩子、四态同构定妆与3D场地、180°防跳轴分镜、首尾帧与Flow实拍交付）逐步讲清「为什么要这样做才能防换脸、防跳轴、防穿帮」。`,
      `2. **结构化 JSON 蓝图代码块（\`\`\`json ... \`\`\`）**：严格包含以下字段：`,
      `\`\`\`json`,
      `{`,
      `  "logline": "一句话故事核",`,
      `  "openingHook3s": "黄金前3秒物理动作钩子",`,
      `  "coreConflict": "核心矛盾递进",`,
      `  "midpointReversal": "中段关键反转",`,
      `  "endingCliffhanger": "集尾悬念卡点",`,
      `  "directorNotes": "导演视听与调度总纲",`,
      `  "filmStockPrompt": "${opts.filmStockPrompt}",`,
      `  "castDrafts": [`,
      `    {`,
      `      "id": "char_1",`,
      `      "name": "角色名",`,
      `      "role": "角色定位",`,
      `      "personalityAndArc": "性格与弧光",`,
      `      "boneStructurePrompt": "英文骨相五官固定描述",`,
      `      "wardrobeVariants": [{ "id": "char_1_v1", "name": "主造型", "wardrobePrompt": "英文服装材质与剪裁描述" }]`,
      `    }`,
      `  ],`,
      `  "locationDrafts": [`,
      `    {`,
      `      "id": "loc_1",`,
      `      "name": "场景名",`,
      `      "roomPreset": "neon_cafe_booth",`,
      `      "lightingMood": "现场主辅光氛围",`,
      `      "compassNotes": "北/南/东/西四向陈设场记",`,
      `      "dramaticFunction": "空间对戏剧的压迫或推动作用"`,
      `    }`,
      `  ],`,
      `  "propDrafts": [`,
      `    { "id": "prop_1", "name": "关键道具名", "category": "token", "anchorPrompt": "英文道具细节锚点", "storySignificance": "剧情反转作用" }`,
      `  ],`,
      `  "beats": [`,
      `    {`,
      `      "index": 1,`,
      `      "beatType": "opening_hook",`,
      `      "sceneTitle": "第一场",`,
      `      "speakerName": "说话角色名",`,
      `      "narrativeText": "本拍具体画面动作",`,
      `      "dialogue": "角色台词（无台词留空）",`,
      `      "subtextAndEmotion": "潜台词与眼神微表情",`,
      `      "shotSize": "MCU",`,
      `      "focalLengthMm": 50,`,
      `      "cameraPreset": "ots_a",`,
      `      "interpolationMode": "single",`,
      `      "durationSec": 4,`,
      `      "blockingSuggestion": "180°安全侧演员站位与视线方向",`,
      `      "soundAndFoley": "环境底噪与动作拟音"`,
      `    }`,
      `  ]`,
      `}`,
      `\`\`\` (roomPreset 可选: interrogation_room | neon_cafe_booth | executive_office | rainy_bedroom | alleyway_corner)`,
    ].join('\n');
  }

  return [
    `You are an AI Film Producer. Design a 12-step industrial SOP + structured StageCut JSON blueprint for:`,
    `- Premise: ${premise}`,
    `- Genre: ${opts.genre}`,
    `- Spec Lock: Aspect \`${opts.aspectRatio}\`, \`24fps\`, ~\`${opts.targetDurationSec}s\` (\`${opts.shotCount}\` beats)`,
    `- Film Stock & Aesthetic Lock: \`${opts.filmStockPrompt}\``,
    ``,
    `Output Part 1: Step 1–12 teaching guide explaining anti-face-drift 2x2 sheets and 180-degree camera blocking.`,
    `Output Part 2: A \`\`\`json code block containing { logline, openingHook3s, coreConflict, midpointReversal, endingCliffhanger, directorNotes, filmStockPrompt, castDrafts, locationDrafts, propDrafts, beats }.`,
  ].join('\n');
}

export function getEffectiveSopSteps(
  blueprint: StoryBlueprint | null,
  projectId: string,
  episodeId: string,
  isZh: boolean,
): MasterSopStep[] {
  if (blueprint?.masterSopSteps && blueprint.masterSopSteps.length > 0) {
    return blueprint.masterSopSteps;
  }
  return buildFallbackMasterSopSteps(projectId, episodeId, isZh);
}
