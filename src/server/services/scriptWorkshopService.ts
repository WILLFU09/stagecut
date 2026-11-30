import fs from 'node:fs/promises';
import path from 'node:path';
import { compute180DegreeRig, ROOM_PRESETS, STUDIO_DIRS } from '../../shared/presets';
import {
  isAspectRatio,
  SCHEMA_VERSION,
  type AgentQueueTask,
  type AspectRatio,
  type CameraPresetType,
  type CharacterAsset,
  type FocalLengthMm,
  type LocationAsset,
  type ProjectMeta,
  type RoomPresetId,
  type SceneItem,
  type SeriesBible,
  type ShotItem,
  type ShotSize,
  type StageActorState,
  type StageCameraRig,
  type StageLayout,
  type Storyboard,
} from '../../shared/types';
import { cascadeProjectAspectRatioChange } from './geminiCoachService';
import * as projectStore from './projectStore';

export type WorkshopMode = 'idea2drama' | 'novel2drama';

export interface ScriptWorkshopInput {
  projectId: string;
  mode: WorkshopMode;
  sourceText: string;
  episodeTitle?: string;
  episodeId?: string;
  createNewEpisode?: boolean;
  genre?: string;
  targetShotCount?: number;
  aspectRatio?: AspectRatio;
}

export interface ScriptWorkshopResult {
  mode: WorkshopMode;
  projectId: string;
  episodeId: string;
  episodeTitle: string;
  scriptRelativePath: string;
  sceneCount: number;
  shotCount: number;
  addedCharacters: string[];
  addedLocations: string[];
  queuedTask: AgentQueueTask;
  agentCommandPrompt: string;
  project: ProjectMeta;
  bible: SeriesBible;
  storyboard: Storyboard;
}

interface ParsedNovelBeat {
  sceneHint?: string;
  speakerName?: string;
  dialogue: string;
  action: string;
}

const SPEAKER_STOPWORDS = new Set([
  '他们',
  '她们',
  '我们',
  '你们',
  '自己',
  '众人',
  '大家',
  '有人',
  '男人',
  '女人',
  '少年',
  '少女',
  '这人',
  '那人',
  '对方',
  '什么',
  '没有',
  '突然',
  '此时',
  '此刻',
  '随后',
  '接着',
  '然而',
  '但是',
  '因为',
  '如果',
  '虽然',
  '空气',
  '声音',
  '目光',
  '眼神',
  '嘴角',
  '心里',
  '屋内',
  '门外',
  '窗外',
  '雨夜',
  '第一',
  '第二',
  '第三',
]);

const MANNEQUIN_PALETTE = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb7185'];
const VOICE_PALETTE = [
  'zh-CN-YunxiNeural',
  'zh-CN-XiaoyiNeural',
  'zh-CN-YunjianNeural',
  'zh-CN-XiaoxiaoNeural',
];

function inferRoomPreset(text: string, genre = ''): RoomPresetId {
  const combined = `${text} ${genre}`.toLowerCase();
  if (/审讯|警局|铁门|观察镜|证人|interrogation|detective|police/.test(combined)) {
    return 'interrogation_room';
  }
  if (/总裁|办公|会议|大厦|摩天|天际|office|ceo|executive|boardroom/.test(combined)) {
    return 'executive_office';
  }
  if (/卧室|公寓|床头|房间|家|bedroom|apartment|home/.test(combined)) {
    return 'rainy_bedroom';
  }
  if (/后巷|巷口|街头|天台|垃圾箱|追逐|alley|street|chase|cyber/.test(combined)) {
    return 'alleyway_corner';
  }
  return 'neon_cafe_booth';
}

function inferLocationTitle(preset: RoomPresetId, rawHint?: string): string {
  if (rawHint && rawHint.trim().length >= 2) {
    return rawHint.trim().slice(0, 24);
  }
  return ROOM_PRESETS[preset].nameZh;
}

function normalizeCharacterBaseName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*/g, '').trim();
}

function extractNovelCharactersAndLocations(rawText: string): {
  characterNames: string[];
  locationHints: Array<{ name: string; preset: RoomPresetId }>;
} {
  const charCounts = new Map<string, number>();

  // Pattern 1: Dialogue script prefix e.g. `沈知意：“...”` or `顾沉舟: ...`
  const colonRegex = /(?:^|\n)\s*([\u4e00-\u9fa5]{2,4}|[A-Z][a-zA-Z]{2,14})\s*[：:]\s*[“"「']?/g;
  for (const m of rawText.matchAll(colonRegex)) {
    const candidate = (m[1] ?? '').trim();
    if (candidate && !SPEAKER_STOPWORDS.has(candidate)) {
      charCounts.set(candidate, (charCounts.get(candidate) ?? 0) + 3);
    }
  }

  // Pattern 2: Narrative speech verbs e.g. `沈知意冷笑一声：“...”` / `顾沉舟低声道`
  const speechVerbRegex =
    /([\u4e00-\u9fa5]{2,3})(?:冷笑|低声|沉声|轻声|缓缓|猛地|抬头|转身|皱眉|咬牙|微微笑|淡淡)?(?:说道|问道|喝道|答道|开口|低语|冷冷道|道|说)[：:，“"「]/g;
  for (const m of rawText.matchAll(speechVerbRegex)) {
    const candidate = (m[1] ?? '').trim();
    if (candidate && !SPEAKER_STOPWORDS.has(candidate)) {
      charCounts.set(candidate, (charCounts.get(candidate) ?? 0) + 2);
    }
  }

  const sortedChars = [...charCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)
    .slice(0, 5);

  const locationMap = new Map<RoomPresetId, string>();
  const locMatchers: Array<{ regex: RegExp; preset: RoomPresetId; label: string }> = [
    { regex: /(审讯室|问询室|重案组|拘留室)/, preset: 'interrogation_room', label: '地下审讯室' },
    { regex: /(咖啡馆|咖啡厅|卡座|酒吧|茶馆)/, preset: 'neon_cafe_booth', label: '街角咖啡馆' },
    { regex: /(总裁办|办公室|会议室|顶层大厦|书房)/, preset: 'executive_office', label: '高空摩天楼办公室' },
    { regex: /(卧室|公寓|房间|床边|客厅)/, preset: 'rainy_bedroom', label: '雨夜公寓卧房' },
    { regex: /(后巷|暗巷|巷口|街头|胡同|弄堂)/, preset: 'alleyway_corner', label: '潮湿霓虹后巷' },
  ];

  for (const item of locMatchers) {
    const hit = rawText.match(item.regex);
    if (hit?.[1]) {
      locationMap.set(item.preset, hit[1]);
    }
  }

  const locationHints = [...locationMap.entries()].map(([preset, name]) => ({ name, preset }));
  return { characterNames: sortedChars, locationHints };
}

function parseNovelIntoBeats(rawText: string, targetCount: number): ParsedNovelBeat[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  const paragraphs = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^第[零一二三四五六七八九十百千万0-9]+[章节回]/.test(line));

  const rawBeats: ParsedNovelBeat[] = [];
  let pendingSceneHint: string | undefined;

  for (const para of paragraphs) {
    if (/^(?:\*{3,}|-{3,}|场景[一二三四五0-9]+|【.+】)$/.test(para)) {
      pendingSceneHint = para.replace(/[*#\-【】]/g, '').trim() || undefined;
      continue;
    }

    // Check explicit `Name: dialogue` format
    const prefixMatch = para.match(/^([\u4e00-\u9fa5]{2,4}|[A-Z][a-zA-Z]{2,14})\s*[：:]\s*(.+)$/);
    if (prefixMatch) {
      const speaker = prefixMatch[1]!.trim();
      const spoken = prefixMatch[2]!.replace(/^[“"「]+|[”"」]+$/g, '').trim();
      rawBeats.push({
        sceneHint: pendingSceneHint,
        speakerName: SPEAKER_STOPWORDS.has(speaker) ? undefined : speaker,
        dialogue: spoken.slice(0, 68),
        action: `${speaker}目光凝视对方，语气克制却暗藏锋芒。`,
      });
      pendingSceneHint = undefined;
      continue;
    }

    // Extract quoted dialogue inside narrative paragraph
    const quoteMatch = para.match(/[“「"]([^”」"]{2,90})[”」"]/);
    if (quoteMatch) {
      const dialogue = quoteMatch[1]!.trim();
      const actionPart = para.replace(quoteMatch[0], '').replace(/[，。：:\s]+$/g, '').trim();
      let speakerName: string | undefined;
      const beforeQuote = para.slice(0, quoteMatch.index ?? 0);
      const spkMatch = beforeQuote.match(/([\u4e00-\u9fa5]{2,3})[^，。；！？]{0,8}$/);
      if (spkMatch?.[1] && !SPEAKER_STOPWORDS.has(spkMatch[1])) {
        speakerName = spkMatch[1];
      }

      rawBeats.push({
        sceneHint: pendingSceneHint,
        speakerName,
        dialogue: dialogue.slice(0, 68),
        action:
          actionPart.length >= 4
            ? actionPart.slice(0, 96)
            : `${speakerName ?? '角色'}在光影交错间缓步上前开口。`,
      });
      pendingSceneHint = undefined;
      continue;
    }

    rawBeats.push({
      sceneHint: pendingSceneHint,
      dialogue: '',
      action: para.slice(0, 110),
    });
    pendingSceneHint = undefined;
  }

  if (rawBeats.length === 0) {
    return [
      {
        dialogue: '',
        action: normalized.slice(0, 100) || '夜色笼罩主场景，人物在沉默中展开对峙。',
      },
    ];
  }

  // Resample / group beats to align cleanly with `targetCount`
  if (rawBeats.length === targetCount) {
    return rawBeats;
  }

  if (rawBeats.length > targetCount) {
    const condensed: ParsedNovelBeat[] = [];
    for (let i = 0; i < targetCount; i += 1) {
      const startIdx = Math.floor((i * rawBeats.length) / targetCount);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) * rawBeats.length) / targetCount));
      const slice = rawBeats.slice(startIdx, endIdx);
      const firstWithDlg = slice.find((b) => b.dialogue.length > 0);
      const mergedAction = slice
        .map((b) => b.action)
        .filter(Boolean)
        .join('；')
        .slice(0, 110);
      condensed.push({
        sceneHint: slice.find((b) => b.sceneHint)?.sceneHint,
        speakerName: firstWithDlg?.speakerName ?? slice[0]?.speakerName,
        dialogue: firstWithDlg?.dialogue ?? '',
        action: mergedAction || '镜头推进捕捉人物细微表情变化。',
      });
    }
    return condensed;
  }

  // Expand beats if novel snippet is shorter than targetShotCount
  const expanded = [...rawBeats];
  const reactionTemplates = [
    '对手眼神骤然收紧，指节在桌面轻轻叩击，空气瞬间凝固。',
    '窗外光影掠过侧脸，特写定格在欲言又止的微表情与关键信物上。',
    '镜头缓慢横移拉开空间纵深，两人隔着光影边界形成无声压迫。',
    '转身走向门口又突然停步回眸，留下悬念卡点。',
  ];
  let tplIdx = 0;
  while (expanded.length < targetCount) {
    expanded.push({
      dialogue: '',
      action: reactionTemplates[tplIdx % reactionTemplates.length]!,
    });
    tplIdx += 1;
  }
  return expanded;
}

function buildIdeaBeats(
  premise: string,
  genre: string,
  leadA: CharacterAsset,
  leadB: CharacterAsset,
  loc: LocationAsset,
  shotCount: number,
): ParsedNovelBeat[] {
  const nameA = normalizeCharacterBaseName(leadA.name) || '主角A';
  const nameB = normalizeCharacterBaseName(leadB.name) || '主角B';
  const cleanPremise = premise.trim();

  const templates: ParsedNovelBeat[] = [
    {
      speakerName: nameA,
      action: `【3秒黄金开篇钩子】${loc.name}内高反差光影骤亮，${nameA}直面${nameB}，围绕“${cleanPremise.slice(0, 38)}”抛出第一记重锤。`,
      dialogue: '别再试探了，今晚我们当中只有一个人能带着真相走出去。',
    },
    {
      speakerName: nameB,
      action: `过${nameA}肩正打${nameB}（OTS-A），${nameB}非但没有退缩，反而微微前倾迎上视线。`,
      dialogue: '你以为局是你布的？看看时间，真正的好戏才刚开始。',
    },
    {
      speakerName: nameA,
      action: `反打${nameA}近景（OTS-B），${nameA}眼神微凛，将关键证物推至灯光中心，气氛升至冰点。`,
      dialogue: '那你解释一下，为什么这份记录里偏偏抹掉了你的名字？',
    },
    {
      dialogue: '',
      action: `85mm 大特写切入桌面信物与微颤指尖，环境低频嗡鸣与呼吸声交织（${genre || '电影级悬疑'}调性）。`,
    },
    {
      speakerName: nameB,
      action: `${nameB}缓缓站起身，逆光轮廓笼罩全场，揭开令${nameA}措手不及的身份反转。`,
      dialogue: '因为从三天前起，站在你面前的就已经不是原来的那个人了。',
    },
    {
      speakerName: nameA,
      action: `【集尾高能悬念卡点】镜头从双人对峙急速推近至${nameA}震惊瞳孔（A➔B 起止双帧推轨），远处警报或雷声炸响。`,
      dialogue: '锁死所有出口——谁也别动！',
    },
  ];

  if (shotCount <= templates.length) {
    return templates.slice(0, shotCount);
  }

  const out = [...templates];
  const extraReactions = [
    `侧面跟拍${nameA}绕过桌角逼近，光影在地面拉出修长剪影。`,
    `特写${nameB}嘴角一闪而过的冷峻笑意，视线投向门外暗处。`,
  ];
  let i = 0;
  while (out.length < shotCount) {
    out.splice(out.length - 1, 0, {
      dialogue: '',
      action: extraReactions[i % extraReactions.length]!,
    });
    i += 1;
  }
  return out;
}

function buildShotCameraPattern(
  shotIndexZero: number,
  totalShots: number,
  rig: ReturnType<typeof compute180DegreeRig>,
): {
  shotSize: ShotSize;
  focalLengthMm: FocalLengthMm;
  preset: CameraPresetType;
  interpolationMode: 'single' | 'start_end';
  cameraRigA: StageCameraRig;
  cameraRigB?: StageCameraRig;
  motionEn: string;
} {
  const isFirst = shotIndexZero === 0;
  const isLast = shotIndexZero === totalShots - 1 && totalShots >= 2;

  if (isFirst) {
    return {
      shotSize: 'WS',
      focalLengthMm: 35,
      preset: 'master',
      interpolationMode: 'single',
      cameraRigA: { ...rig.master, id: `cam_s${shotIndexZero + 1}_master` },
      motionEn: 'Slow controlled establishing dolly-in within 180-degree safe camera zone',
    };
  }

  if (isLast) {
    const startCam: StageCameraRig = {
      ...rig.otsB,
      id: `cam_s${shotIndexZero + 1}_a`,
      focalLengthMm: 50,
    };
    const endCam: StageCameraRig = {
      ...rig.otsB,
      id: `cam_s${shotIndexZero + 1}_b`,
      name: 'Climax Push-In CU (Frame B)',
      preset: 'closeup_a',
      focalLengthMm: 85,
      position: [
        Number(((rig.otsB.position[0] + rig.otsB.target[0]) * 0.5).toFixed(3)),
        Number((rig.otsB.position[1] + 0.03).toFixed(3)),
        Number(((rig.otsB.position[2] + rig.otsB.target[2]) * 0.5).toFixed(3)),
      ],
      target: rig.otsB.target,
    };
    return {
      shotSize: 'CU',
      focalLengthMm: 85,
      preset: 'closeup_a',
      interpolationMode: 'start_end',
      cameraRigA: startCam,
      cameraRigB: endCam,
      motionEn: 'Smooth dramatic push-in from Frame A medium close-up to Frame B intense tight close-up',
    };
  }

  const mod = shotIndexZero % 3;
  if (mod === 1) {
    return {
      shotSize: 'MCU',
      focalLengthMm: 50,
      preset: 'ots_a',
      interpolationMode: 'single',
      cameraRigA: { ...rig.otsA, id: `cam_s${shotIndexZero + 1}_ots_a` },
      motionEn: 'Subtle handheld breathing motion over foreground shoulder, crisp focus on right subject',
    };
  }
  if (mod === 2) {
    return {
      shotSize: 'MCU',
      focalLengthMm: 50,
      preset: 'ots_b',
      interpolationMode: 'single',
      cameraRigA: { ...rig.otsB, id: `cam_s${shotIndexZero + 1}_ots_b` },
      motionEn: 'Locked 180-degree reverse over-the-shoulder angle, shallow depth of field',
    };
  }

  return {
    shotSize: 'CU',
    focalLengthMm: 85,
    preset: 'closeup_b',
    interpolationMode: 'single',
    cameraRigA: {
      id: `cam_s${shotIndexZero + 1}_cu`,
      name: 'Insert / Reaction 85mm CU',
      preset: 'closeup_b',
      focalLengthMm: 85,
      position: [
        Number((rig.midpoint[0] + rig.safeNormal[0] * 1.35).toFixed(3)),
        Number(rig.midpoint[1].toFixed(3)),
        Number((rig.midpoint[2] + rig.safeNormal[2] * 1.35).toFixed(3)),
      ],
      target: rig.midpoint,
    },
    motionEn: '85mm telephoto shallow-DOF detail focus, atmospheric rim light bokeh',
  };
}

function buildMarkdownScript(params: {
  projectTitle: string;
  episodeId: string;
  episodeTitle: string;
  mode: WorkshopMode;
  genre: string;
  aspectRatio: AspectRatio;
  sourceText: string;
  characters: CharacterAsset[];
  scenes: SceneItem[];
  shots: ShotItem[];
}): string {
  const {
    projectTitle,
    episodeId,
    episodeTitle,
    mode,
    genre,
    aspectRatio,
    sourceText,
    characters,
    scenes,
    shots,
  } = params;

  const charById = new Map(characters.map((c) => [c.id, c]));
  const lines: string[] = [
    `# 《${projectTitle}》 · ${episodeTitle} (${episodeId})`,
    ``,
    `- **创作入口**: ${mode === 'idea2drama' ? 'Idea2Drama 一句话灵感原创' : 'Novel2Drama 小说章节拆集改编'}`,
    `- **题材调性**: ${genre}`,
    `- **目标画幅**: \`${aspectRatio}\`（24fps · 严守 180° 安全机位轴线）`,
    ``,
    `## 原始创意 / 章节摘录`,
    ``,
    `> ${sourceText.replace(/\r?\n/g, '\n> ').slice(0, 800)}${sourceText.length > 800 ? ' ...' : ''}`,
    ``,
    `## 出场角色锁定 (Series Bible)`,
    ``,
    ...characters.map(
      (c) =>
        `- **${c.name}** (\`${c.id}\`, ${c.heightCm}cm, 配音 \`${c.defaultVoice}\`): ${
          c.boneStructurePrompt || '待补充骨相锚点'
        }`,
    ),
    ``,
  ];

  for (const scene of scenes) {
    lines.push(`## 第 ${scene.index} 场 · ${scene.title} (\`${scene.id}\` · ${scene.timeOfDay})`);
    lines.push(``);
    lines.push(`*场记梗概：${scene.summary}*`);
    lines.push(``);

    const sceneShots = shots.filter((s) => s.sceneId === scene.id);
    for (const shot of sceneShots) {
      const spk = shot.speakerCharacterId ? charById.get(shot.speakerCharacterId)?.name : undefined;
      lines.push(
        `### 镜头 #${shot.index} · ${shot.title ?? shot.id} [\`${shot.shotSize}\` · \`${shot.focalLengthMm}mm\` · \`${shot.durationSec}s\` · \`${shot.interpolationMode}\`]`,
      );
      lines.push(`- **画面动作**: ${shot.actionSummary}`);
      if (shot.dialogue) {
        lines.push(`- **角色台词** (${spk ?? '旁白/角色'}): “${shot.dialogue}”`);
      }
      lines.push(`- **Veo 3.1 提示词**: \`${shot.veoPrompt}\``);
      lines.push(``);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Dual-Entry Script Workshop (`Idea2Drama` & `Novel2Drama`):
 * - Deterministically builds local `script.md`, `storyboard.json`, and 180°-safe `stage_layout.json`
 * - Safely merges newly discovered character/location stubs into `bible.json` (in `novel2drama` or empty bible)
 * - Dispatches `script_idea2drama` or `script_novel2drama` into `agent_queue.json` for deep host AI Agent polish
 */
export async function runScriptWorkshop(
  input: ScriptWorkshopInput,
): Promise<ScriptWorkshopResult> {
  const project = await projectStore.getProject(input.projectId);
  if (!project) {
    throw new Error(`Project not found: ${input.projectId}`);
  }

  const mode: WorkshopMode = input.mode === 'novel2drama' ? 'novel2drama' : 'idea2drama';
  const sourceText = input.sourceText.trim();
  if (!sourceText) {
    throw new Error(
      mode === 'idea2drama'
        ? 'One-line premise is required / 请输入一句话故事核心灵感'
        : 'Novel chapter text is required / 请粘贴小说章节正文',
    );
  }

  const targetShotCount = Math.max(3, Math.min(16, Math.round(input.targetShotCount ?? 6)));
  const genre =
    input.genre?.trim() ||
    (mode === 'idea2drama' ? '高张力悬疑反转短剧' : '影视化精品短剧改编');
  const effectiveAspect: AspectRatio = isAspectRatio(input.aspectRatio)
    ? input.aspectRatio
    : project.aspectRatio;

  // 1. Load & safely enrich Series Bible (`bible.json`)
  const currentBible = await projectStore.getBible(project.id);
  const nextCharacters: CharacterAsset[] = [...currentBible.characters];
  const nextLocations: LocationAsset[] = [...currentBible.locations];
  const addedCharacters: string[] = [];
  const addedLocations: string[] = [];

  if (mode === 'novel2drama') {
    const extracted = extractNovelCharactersAndLocations(sourceText);

    for (const detectedName of extracted.characterNames) {
      const alreadyExists = nextCharacters.some((existing) => {
        const cleanExisting = normalizeCharacterBaseName(existing.name);
        return cleanExisting === detectedName || existing.name.includes(detectedName);
      });
      if (!alreadyExists) {
        const idx = nextCharacters.length;
        const charSlug = `char_novel_${Date.now().toString(36)}_${idx + 1}`;
        const createdChar: CharacterAsset = {
          id: charSlug,
          name: detectedName,
          role: idx === 0 ? '原著核心角色' : '章节出场角色',
          boneStructurePrompt: `East Asian character ${detectedName}, distinct cinematic facial bone structure, expressive gaze, natural skin texture`,
          mannequinColor: MANNEQUIN_PALETTE[idx % MANNEQUIN_PALETTE.length]!,
          heightCm: idx % 2 === 0 ? 178 : 168,
          defaultVoice: VOICE_PALETTE[idx % VOICE_PALETTE.length]!,
          variants: [
            {
              id: `${charSlug}_default`,
              name: '章节初始造型',
              wardrobePrompt: 'signature story-accurate outfit matching novel chapter atmosphere',
              status: 'draft',
            },
          ],
        };
        nextCharacters.push(createdChar);
        addedCharacters.push(detectedName);
      }
    }

    for (const locHint of extracted.locationHints) {
      const alreadyHasPresetOrName = nextLocations.some(
        (l) => l.name.includes(locHint.name) || l.roomPreset === locHint.preset,
      );
      if (!alreadyHasPresetOrName) {
        const presetSpec = ROOM_PRESETS[locHint.preset];
        const locSlug = `loc_novel_${locHint.preset}_${nextLocations.length + 1}`;
        nextLocations.push({
          id: locSlug,
          name: locHint.name,
          roomPreset: locHint.preset,
          compassNotes: presetSpec.compassSummaryZh,
          lightingMood: presetSpec.lightingDefaultZh,
          environmentPrompt: `${presetSpec.nameEn}, ${presetSpec.lightingDefaultEn}, cinematic atmospheric depth`,
          status: 'draft',
        });
        addedLocations.push(locHint.name);
      }
    }
  }

  // Ensure at least 2 characters & 1 location exist so 180° rig & shots always bind cleanly
  if (nextCharacters.length === 0) {
    nextCharacters.push({
      id: 'char_ws_lead_a',
      name: '沈砚 (Shen Yan)',
      role: '第一主角',
      boneStructurePrompt:
        '29-year-old East Asian lead, sharp jawline, calm intense eyes, realistic skin texture',
      mannequinColor: '#38bdf8',
      heightCm: 180,
      defaultVoice: 'zh-CN-YunxiNeural',
      variants: [
        {
          id: 'var_ws_lead_a_default',
          name: '主造型',
          wardrobePrompt: 'tailored dark charcoal coat over minimalist shirt',
          status: 'draft',
        },
      ],
    });
    addedCharacters.push('沈砚 (Shen Yan)');
  }
  if (nextCharacters.length === 1) {
    nextCharacters.push({
      id: 'char_ws_lead_b',
      name: '顾清 (Gu Qing)',
      role: '对手戏主角',
      boneStructurePrompt:
        '26-year-old East Asian co-lead, high cheekbones, cool perceptive eyes, sleek dark hair',
      mannequinColor: '#f472b6',
      heightCm: 168,
      defaultVoice: 'zh-CN-XiaoyiNeural',
      variants: [
        {
          id: 'var_ws_lead_b_default',
          name: '主造型',
          wardrobePrompt: 'structured trench jacket, subtle silver metallic accent',
          status: 'draft',
        },
      ],
    });
    addedCharacters.push('顾清 (Gu Qing)');
  }

  const preferredPreset = inferRoomPreset(sourceText, genre);
  if (nextLocations.length === 0) {
    const presetSpec = ROOM_PRESETS[preferredPreset];
    const locName = inferLocationTitle(preferredPreset);
    nextLocations.push({
      id: `loc_${preferredPreset}`,
      name: locName,
      roomPreset: preferredPreset,
      compassNotes: presetSpec.compassSummaryZh,
      lightingMood: presetSpec.lightingDefaultZh,
      environmentPrompt: `${presetSpec.nameEn}, ${presetSpec.lightingDefaultEn}, cinematic film still`,
      status: 'draft',
    });
    addedLocations.push(locName);
  }

  const savedBible = await projectStore.saveBible(project.id, {
    schemaVersion: SCHEMA_VERSION,
    characters: nextCharacters,
    locations: nextLocations,
    props: currentBible.props,
  });

  // 2. Resolve target episode ID & update project episodes if needed
  let targetEpisodeId: string;
  const existingEpisodeIds = new Set(project.episodes.map((e) => e.id));

  if (input.createNewEpisode) {
    if (input.episodeId && !existingEpisodeIds.has(projectStore.sanitizeSlug(input.episodeId))) {
      targetEpisodeId = projectStore.sanitizeSlug(input.episodeId);
    } else {
      let nextNum = project.episodes.length + 1;
      targetEpisodeId = `ep${String(nextNum).padStart(2, '0')}`;
      while (existingEpisodeIds.has(targetEpisodeId)) {
        nextNum += 1;
        targetEpisodeId = `ep${String(nextNum).padStart(2, '0')}`;
      }
    }
  } else {
    targetEpisodeId = projectStore.sanitizeSlug(
      input.episodeId || project.defaultEpisodeId || 'ep01',
      'ep01',
    );
  }

  const defaultEpIndex = existingEpisodeIds.has(targetEpisodeId)
    ? (project.episodes.find((e) => e.id === targetEpisodeId)?.index ?? project.episodes.length)
    : project.episodes.length + 1;

  const episodeTitle =
    input.episodeTitle?.trim() ||
    (mode === 'idea2drama'
      ? `第 ${defaultEpIndex} 集 · ${sourceText.slice(0, 14)}`
      : `第 ${defaultEpIndex} 集 · 章节改编`);

  const nextEpisodes = existingEpisodeIds.has(targetEpisodeId)
    ? project.episodes.map((ep) =>
        ep.id === targetEpisodeId ? { ...ep, title: episodeTitle } : ep,
      )
    : [
        ...project.episodes,
        {
          id: targetEpisodeId,
          title: episodeTitle,
          index: defaultEpIndex,
        },
      ];

  const updatedProject =
    (await projectStore.updateProject(project.id, {
      aspectRatio: effectiveAspect,
      episodes: nextEpisodes,
      defaultEpisodeId: targetEpisodeId,
    })) ?? project;

  if (effectiveAspect !== project.aspectRatio) {
    await cascadeProjectAspectRatioChange(updatedProject.id);
  }

  // Ensure clean 01~07 + 99_系统工程档案 directories exist sequentially (Google DriveFS safe)
  await projectStore.ensureProjectDirectoryTree(project.id, targetEpisodeId, 'sc01');

  // 3. Build scenes, 180°-safe stage layout, and structured shots
  const leadA = savedBible.characters[0]!;
  const leadB = savedBible.characters[1] ?? leadA;
  const primaryLocation =
    savedBible.locations.find((l) => l.roomPreset === preferredPreset) ??
    savedBible.locations[0]!;

  const beats =
    mode === 'idea2drama'
      ? buildIdeaBeats(sourceText, genre, leadA, leadB, primaryLocation, targetShotCount)
      : parseNovelIntoBeats(sourceText, targetShotCount);

  const sceneCount = mode === 'novel2drama' && beats.length >= 6 && savedBible.locations.length > 1 ? 2 : 1;
  const scenes: SceneItem[] = [];

  for (let sIdx = 0; sIdx < sceneCount; sIdx += 1) {
    const scId = `sc${String(sIdx + 1).padStart(2, '0')}`;
    const loc = savedBible.locations[sIdx % savedBible.locations.length] ?? primaryLocation;
    scenes.push({
      id: scId,
      index: sIdx + 1,
      title:
        sIdx === 0
          ? `${loc.name} · 核心交锋`
          : `${loc.name} · 局势反转`,
      locationId: loc.id,
      timeOfDay: /清晨|白天|午后|阳光/.test(sourceText) ? '日 / Day' : '夜 / Night',
      summary:
        sIdx === 0
          ? sourceText.slice(0, 90)
          : '承接上一场悬念，冲突在第二空间进一步升级卡点。',
    });
  }

  // Build and save 180°-safe StageLayout for each scene
  const rigBySceneId = new Map<string, ReturnType<typeof compute180DegreeRig>>();

  for (const scene of scenes) {
    const loc = savedBible.locations.find((l) => l.id === scene.locationId) ?? primaryLocation;
    const isSittingPreset =
      loc.roomPreset === 'interrogation_room' || loc.roomPreset === 'neon_cafe_booth';

    const actorA: StageActorState = {
      characterId: leadA.id,
      variantId: leadA.variants[0]?.id,
      label: leadA.name,
      color: leadA.mannequinColor,
      heightCm: leadA.heightCm,
      position: [-1.1, 0, 0],
      bodyYawDeg: 90,
      pose: isSittingPreset ? 'sitting_upright' : 'standing_confident',
      headYawDeg: 0,
      headPitchDeg: 0,
      lookAtTarget: [1.1, 1.3, 0],
    };

    const actorB: StageActorState = {
      characterId: leadB.id,
      variantId: leadB.variants[0]?.id,
      label: leadB.name,
      color: leadB.mannequinColor,
      heightCm: leadB.heightCm,
      position: [1.1, 0, 0],
      bodyYawDeg: -90,
      pose: isSittingPreset ? 'sitting_slumped' : 'arms_crossed',
      headYawDeg: 0,
      headPitchDeg: 0,
      lookAtTarget: [-1.1, 1.3, 0],
    };

    const rig = compute180DegreeRig(actorA, actorB, 1, {
      roomPreset: loc.roomPreset, fixtures: loc.customFixtures ?? ROOM_PRESETS[loc.roomPreset].fixtures, aspectRatio: project.aspectRatio,
    });
    rigBySceneId.set(scene.id, rig);

    const layout: StageLayout = {
      schemaVersion: SCHEMA_VERSION,
      sceneId: scene.id,
      roomPreset: loc.roomPreset,
      safeSideSign: 1,
      actors: [actorA, actorB],
      fixtures: loc.customFixtures ?? ROOM_PRESETS[loc.roomPreset].fixtures,
      cameras: rig.cameras,
    };

    await projectStore.saveStageLayout(project.id, targetEpisodeId, scene.id, layout);
  }

  // Construct structured shots
  const shots: ShotItem[] = beats.map((beat, idx) => {
    const sceneIdx = sceneCount > 1 && idx >= Math.ceil(beats.length / 2) ? 1 : 0;
    const scene = scenes[sceneIdx] ?? scenes[0]!;
    const loc = savedBible.locations.find((l) => l.id === scene.locationId) ?? primaryLocation;
    const rig = rigBySceneId.get(scene.id)!;
    const camSpec = buildShotCameraPattern(idx, beats.length, rig);

    // Match speaker to Bible character
    let speakerChar: CharacterAsset | undefined;
    if (beat.speakerName) {
      speakerChar = savedBible.characters.find((c) => {
        const base = normalizeCharacterBaseName(c.name);
        return base === beat.speakerName || c.name.includes(beat.speakerName!);
      });
    }
    if (!speakerChar && beat.dialogue) {
      speakerChar = idx % 2 === 0 ? leadA : leadB;
    }

    const activeChars = [leadA, leadB].filter(
      (c, cIdx, arr) => arr.findIndex((x) => x.id === c.id) === cIdx,
    );
    const variantMap: Record<string, string> = {};
    for (const ch of activeChars) {
      if (ch.variants[0]?.id) {
        variantMap[ch.id] = ch.variants[0].id;
      }
    }

    const charPromptSummary = activeChars
      .map((ch) => {
        const wardrobe = ch.variants[0]?.wardrobePrompt ?? '';
        return `${ch.name} (${ch.boneStructurePrompt}${wardrobe ? `, wearing ${wardrobe}` : ''})`;
      })
      .join('; ');

    const veoPrompt = [
      `${camSpec.focalLengthMm}mm ${camSpec.shotSize} cinema shot (${effectiveAspect})`,
      `${camSpec.motionEn}`,
      `inside ${ROOM_PRESETS[loc.roomPreset].nameEn} (${loc.lightingMood})`,
      charPromptSummary,
      `Action: ${beat.action}`,
      updatedProject.stylePrompt,
    ].join('. ');

    const estDuration = beat.dialogue
      ? Math.max(3, Math.min(8, Math.ceil(beat.dialogue.length / 5.5) + 1))
      : 4;

    return {
      id: `shot_${String(idx + 1).padStart(2, '0')}`,
      sceneId: scene.id,
      index: idx + 1,
      title:
        idx === 0
          ? '开篇建立钩子主镜 (Master)'
          : idx === beats.length - 1
            ? '集尾反转卡点推进 (Climax)'
            : `第 ${idx + 1} 镜 · ${camSpec.preset.toUpperCase()}`,
      shotSize: camSpec.shotSize,
      focalLengthMm: camSpec.focalLengthMm,
      cameraPreset: camSpec.preset,
      interpolationMode: camSpec.interpolationMode,
      durationSec: estDuration,
      characterIds: activeChars.map((c) => c.id),
      variantMap,
      locationId: loc.id,
      propIds: savedBible.props.slice(0, 1).map((p) => p.id),
      actionSummary: beat.action,
      motionDescription: camSpec.motionEn,
      speakerCharacterId: speakerChar?.id,
      dialogue: beat.dialogue,
      veoPrompt,
      cameraRigA: camSpec.cameraRigA,
      cameraRigB: camSpec.cameraRigB,
      keyframeACandidates: [],
      keyframeBCandidates: [],
      videoCandidates: [],
      audioTracks: { ambienceGainDb: -6 },
      status: 'planned',
    };
  });

  const savedStoryboard = await projectStore.saveStoryboard(project.id, targetEpisodeId, {
    schemaVersion: SCHEMA_VERSION,
    episodeId: targetEpisodeId,
    title: episodeTitle,
    scenes,
    shots,
  });

  // 4. Write readable screenplay inside `01_剧本与导演讲义/<epId>_分场剧本.md`
  const scriptRelPosix = path.posix.join(STUDIO_DIRS.scripts, `${targetEpisodeId}_分场剧本.md`);
  const scriptAbsPath = path.join(
    projectStore.getProjectDir(project.id),
    ...scriptRelPosix.split('/'),
  );
  const scriptMarkdown = buildMarkdownScript({
    projectTitle: updatedProject.title,
    episodeId: targetEpisodeId,
    episodeTitle,
    mode,
    genre,
    aspectRatio: effectiveAspect,
    sourceText,
    characters: savedBible.characters,
    scenes,
    shots: savedStoryboard.shots,
  });
  await fs.writeFile(scriptAbsPath, scriptMarkdown, 'utf8');

  // 5. Enqueue `script_idea2drama` or `script_novel2drama` task into `99_系统工程档案/agent_queue.json`
  const queueTaskType = mode === 'idea2drama' ? 'script_idea2drama' : 'script_novel2drama';
  const storyboardRelPath = path.posix.join(
    STUDIO_DIRS.system,
    'episodes',
    targetEpisodeId,
    'storyboard.json',
  );
  const bibleRelPath = path.posix.join(STUDIO_DIRS.system, 'bible.json');
  const queueRelPath = path.posix.join(STUDIO_DIRS.system, 'agent_queue.json');
  const taskPrompt = [
    `Invoke skill \`.agents/skills/stagecut-screenwriter/SKILL.md\` (${mode}).`,
    `Project: ${project.id} | Episode: ${targetEpisodeId} (${episodeTitle}) | Genre: ${genre} | Aspect: ${effectiveAspect} | Target Shots: ${targetShotCount}.`,
    `Read \`${scriptRelPosix}\`, \`${bibleRelPath}\`, and \`${storyboardRelPath}\`.`,
    mode === 'idea2drama'
      ? `Deep-polish the 3-second opening hook, subtext-rich dialogue, 180°-safe camera progression, and Google Flow Veo 3.1 prompts for premise: "${sourceText}".`
      : `Refine the novel-to-drama adaptation, enrich newly extracted Bible character/location anchors, tighten spoken lines (<24 chars/shot), and sharpen Veo 3.1 visual prompts.`,
  ].join(' ');

  const queueFile = await projectStore.enqueueTasks(project.id, [
    {
      type: queueTaskType,
      episodeId: targetEpisodeId,
      sceneId: scenes[0]?.id ?? 'sc01',
      aspectRatio: effectiveAspect,
      title:
        mode === 'idea2drama'
          ? `[Idea2Drama] 编剧精修 · ${episodeTitle}`
          : `[Novel2Drama] 小说拆集精修 · ${episodeTitle}`,
      prompt: taskPrompt,
      referenceImages: [],
      outputRelativePath: storyboardRelPath,
    },
  ]);

  const queuedTask = queueFile.tasks[queueFile.tasks.length - 1]!;
  const agentCommandPrompt = `请加载 .agents/skills/stagecut-screenwriter/SKILL.md 技能，读取并执行工程「${project.id}」内 ${queueRelPath} 中的工单 ${queuedTask.id}（${queueTaskType}），精修 ${scriptRelPosix} 与 ${storyboardRelPath} 后将工单标记为 completed。`;

  return {
    mode,
    projectId: project.id,
    episodeId: targetEpisodeId,
    episodeTitle,
    scriptRelativePath: scriptRelPosix,
    sceneCount: scenes.length,
    shotCount: savedStoryboard.shots.length,
    addedCharacters,
    addedLocations,
    queuedTask,
    agentCommandPrompt,
    project: updatedProject,
    bible: savedBible,
    storyboard: savedStoryboard,
  };
}
