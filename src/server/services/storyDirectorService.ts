import fs from 'node:fs/promises';
import path from 'node:path';
import { compute180DegreeRig, ROOM_PRESETS, STUDIO_DIRS } from '../../shared/presets';
import { inferBeatCharacterIds } from '../../shared/referenceResolver';
import {
  isFocalLengthMm,
  isRoomPresetId,
  isStoryBeatKind,
  isStoryPhaseId,
  normalizeStoryBlueprint,
  SCHEMA_VERSION,
  type AspectRatio,
  type CameraPresetType,
  type CharacterAsset,
  type CharacterVariant,
  type FocalLengthMm,
  type InterpolationMode,
  type LocationAsset,
  type MannequinPoseId,
  type MasterSopStep,
  type MediaCandidate,
  type ProjectMeta,
  type PropAsset,
  type PropCategory,
  type RoomPresetId,
  type SceneItem,
  type SeriesBible,
  type ShotItem,
  type ShotSize,
  type StageActorState,
  type StageCameraRig,
  type StageLayout,
  type StoryBeatItem,
  type StoryBeatKind,
  type StoryBlueprint,
  type Storyboard,
  type StoryCastDraft,
  type StoryLocationDraft,
  type StoryPhaseId,
  type StoryPropDraft,
  type StorySopSpecRow,
} from '../../shared/types';
import * as projectStore from './projectStore';

export const DEFAULT_OLLAMA_URL = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
export const DEFAULT_FILM_STOCK = '随剧情自动匹配画面光影与色调';

export interface OllamaStatusResult {
  available: boolean;
  models: string[];
  preferredModel?: string;
  url: string;
}

export interface GenerateStoryBlueprintOptions {
  episodeId?: string;
  rawPremise: string;
  genre?: string;
  tone?: string;
  filmStockPrompt?: string;
  targetDurationSec?: number;
  shotCount?: number;
  preferOllama?: boolean;
  dispatchToAgentQueue?: boolean;
  /** When false, return the normalized draft in memory without writing story_blueprint.json or queuing tasks. */
  persist?: boolean;
}

export interface AdvanceStoryPhaseOptions {
  episodeId?: string;
  approvePhase: StoryPhaseId;
  blueprint?: unknown;
}

export interface AdvanceStoryPhaseResult {
  blueprint: StoryBlueprint;
  bible: SeriesBible;
  storyboard: Storyboard;
  stageLayout: StageLayout;
}

export interface SyncStoryBeatOptions {
  episodeId?: string;
  beatId: string;
  beatPatch?: Partial<StoryBeatItem>;
}

export interface SyncStoryBeatResult {
  blueprint: StoryBlueprint;
  storyboard: Storyboard;
}

export interface ImportStoryMarkdownOptions {
  episodeId?: string;
  rawMarkdownOrJson: string;
  rawPremise?: string;
  genre?: string;
  filmStockPrompt?: string;
}

const MANNEQUIN_COLORS = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb7185'];
const FEMALE_VOICES = ['zh-CN-XiaoyiNeural', 'zh-CN-XiaoxiaoNeural'];
const MALE_VOICES = ['zh-CN-YunxiNeural', 'zh-CN-YunjianNeural'];

const NAME_STOPWORDS = new Set([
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
  '豪门',
  '雨夜',
  '咖啡',
  '咖啡馆',
  '手腕',
  '旧疤',
  '摊牌',
  '真相',
  '总裁',
  '警局',
  '审讯',
  '审讯室',
  '卧室',
  '小巷',
  '天台',
  '镜头',
  '画面',
  '特写',
  '全景',
  '近景',
  '突然',
  '此刻',
  '随后',
  '但是',
  '因为',
  '如果',
  '虽然',
  '一个',
  '一场',
  '第一',
  '第二',
  '第三',
  'Step',
  'Shot',
]);

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanDisplayCharName(name: string): string {
  return name.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim() || name.trim();
}

function toAsciiCodeSlug(raw: string, fallback: string): string {
  const stripped = raw.replace(/^(?:char|loc|prop|cast)_+/i, '');
  const ascii = stripped
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);
  return ascii || fallback;
}

// ============================================================================
// Crisp SVG Placeholder Card Builders (Zero Broken Links on Stage 2 Advance)
// ============================================================================

function buildCharacterMasterSvg(char: StoryCastDraft): string {
  const title = escapeXml(char.name);
  const subtitle = escapeXml(`${char.role} · ${char.heightCm}cm`);
  const desc = escapeXml(char.boneStructurePrompt.slice(0, 88));
  const accent = char.mannequinColor || '#38bdf8';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <rect x="28" y="28" width="904" height="484" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.5" stroke-width="2"/>
  <circle cx="480" cy="204" r="84" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="3"/>
  <circle cx="480" cy="182" r="36" fill="${accent}" fill-opacity="0.88"/>
  <path d="M414 268 C414 226, 546 226, 546 268" fill="${accent}" fill-opacity="0.68"/>
  <text x="480" y="348" text-anchor="middle" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="30" font-weight="700">${title}</text>
  <text x="480" y="388" text-anchor="middle" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="18">${subtitle}</text>
  <text x="480" y="432" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="13">${desc}</text>
</svg>
`;
}

function buildTurnaround2x2Svg(params: {
  charName: string;
  variantName: string;
  primaryColor: string;
  heightCm: number;
}): string {
  const charName = escapeXml(params.charName);
  const variantName = escapeXml(params.variantName);
  const accent = params.primaryColor || '#38bdf8';
  const quadrants = [
    { x: 24, y: 24, label: 'FRONT 正面全身', yaw: '0° Ortho' },
    { x: 524, y: 24, label: '3/4 VIEW 斜侧半身', yaw: '45° Cinema' },
    { x: 24, y: 524, label: 'SIDE 正侧轮廓', yaw: '90° Profile' },
    { x: 524, y: 524, label: 'BACK 背面结构', yaw: '180° Rear' },
  ];
  const panels = quadrants
    .map(
      (q, idx) => `
    <g transform="translate(${q.x}, ${q.y})">
      <rect width="476" height="476" rx="14" fill="#0f172a" stroke="${accent}" stroke-opacity="0.45" stroke-width="2"/>
      <line x1="238" y1="44" x2="238" y2="436" stroke="#334155" stroke-dasharray="6 6"/>
      <circle cx="238" cy="128" r="34" fill="${accent}" fill-opacity="0.88"/>
      <rect x="${idx === 2 ? 215 : 190}" y="172" width="${idx === 2 ? 46 : 96}" height="136" rx="18" fill="#1e293b" stroke="${accent}" stroke-width="2"/>
      <rect x="200" y="314" width="32" height="104" rx="10" fill="#334155"/>
      <rect x="244" y="314" width="32" height="104" rx="10" fill="#334155"/>
      <text x="20" y="36" fill="#e2e8f0" font-family="system-ui, sans-serif" font-size="16" font-weight="700">${q.label}</text>
      <text x="456" y="36" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="13">${q.yaw}</text>
      <text x="20" y="454" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="14">${charName} · ${variantName} (${params.heightCm}cm)</text>
    </g>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect width="1024" height="1024" fill="#090d16"/>
  ${panels}
</svg>
`;
}

function buildConceptCardSvg(title: string, subtitle: string, note: string, accent: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <defs>
    <linearGradient id="envBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#090d16"/>
      <stop offset="100%" stop-color="#172554"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#envBg)"/>
  <rect x="28" y="28" width="904" height="484" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.55" stroke-width="2"/>
  <line x1="120" y1="320" x2="840" y2="320" stroke="${accent}" stroke-opacity="0.35" stroke-width="2"/>
  <rect x="330" y="148" width="300" height="148" rx="14" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-width="2.5"/>
  <text x="480" y="378" text-anchor="middle" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="28" font-weight="700">${escapeXml(title)}</text>
  <text x="480" y="416" text-anchor="middle" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="17">${escapeXml(subtitle.slice(0, 66))}</text>
  <text x="480" y="452" text-anchor="middle" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="14">${escapeXml(note.slice(0, 76))}</text>
</svg>
`;
}

// ============================================================================
// Optional Free Local Ollama Probe & JSON Breakdown Adapter
// ============================================================================

export async function probeOllamaStatus(
  baseUrl: string = DEFAULT_OLLAMA_URL,
  timeoutMs = 700,
): Promise<OllamaStatusResult> {
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cleanUrl}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { available: false, models: [], url: cleanUrl };
    }
    const data = (await res.json()) as unknown;
    const rec = isRecord(data) ? data : {};
    const rawModels = Array.isArray(rec.models) ? rec.models : [];
    const models = rawModels
      .map((m) => (isRecord(m) && typeof m.name === 'string' ? m.name : ''))
      .filter((name) => name.length > 0);
    const chatModels = models.filter(
      (m) => !/(embed|nomic-embed|bge-|all-minilm|snowflake-arctic-embed)/i.test(m),
    );
    return {
      available: true,
      models,
      preferredModel: chatModels[0] ?? models[0],
      url: cleanUrl,
    };
  } catch {
    return { available: false, models: [], url: cleanUrl };
  } finally {
    clearTimeout(timer);
  }
}

async function tryGenerateWithOllama(params: {
  ollamaUrl: string;
  model: string;
  rawPremise: string;
  genre: string;
  tone: string;
  filmStockPrompt: string;
  shotCount: number;
}): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const prompt = [
      '你是好莱坞与精品短剧导演制片统筹。请将以下故事创意拆解为严格 JSON 对象（不要任何额外解释）：',
      `故事创意：${params.rawPremise}`,
      `题材类型：${params.genre}`,
      `视听基调：${params.tone}`,
      `胶片质感锚点：${params.filmStockPrompt}`,
      `目标分镜拍数：${params.shotCount}`,
      '返回 JSON 字段：logline, openingHook3s, coreConflict, midpointReversal, endingCliffhanger, directorNotes, castDrafts (含 id, name, role, personalityAndArc, boneStructurePrompt, wardrobeVariants[{id,name,wardrobePrompt}], heightCm), locationDrafts (含 id, name, roomPreset 限 interrogation_room|neon_cafe_booth|executive_office|rainy_bedroom|alleyway_corner, lightingMood, compassNotes, dramaticFunction), propDrafts (含 id, name, category, anchorPrompt, storySignificance), beats (含 index, beatType, sceneTitle, speakerName, narrativeText, dialogue, subtextAndEmotion, shotSize, focalLengthMm 限 16|35|50|85, cameraPreset 限 master|ots_a|ots_b|closeup_a|closeup_b, interpolationMode 限 single|start_end, durationSec, blockingSuggestion, soundAndFoley)。',
    ].join('\n');

    const res = await fetch(`${params.ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        prompt,
        stream: false,
        format: 'json',
      }),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as unknown;
    if (!isRecord(payload) || typeof payload.response !== 'string') return null;
    const parsed = JSON.parse(payload.response) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// Master Producer 12-Step Industrial SOP Builder (Screenshot Editorial Style)
// ============================================================================

export function buildMasterProducerSop(params: {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  filmStockPrompt: string;
  castDrafts: StoryCastDraft[];
  locationDrafts: StoryLocationDraft[];
  beatCount: number;
  allCompleted?: boolean;
}): { masterSopSteps: MasterSopStep[]; sopMarkdown: string } {
  const {
    projectId,
    episodeId,
    aspectRatio,
    filmStockPrompt,
    castDrafts,
    locationDrafts,
    beatCount,
    allCompleted = false,
  } = params;

  const charA = castDrafts[0];
  const charB = castDrafts[1] ?? castDrafts[0];
  const locMain = locationDrafts[0];

  const charASlug = toAsciiCodeSlug(charA?.id ?? 'LeadA', 'LeadA');
  const charBSlug = toAsciiCodeSlug(charB?.id ?? 'LeadB', 'LeadB');
  const locSlug = toAsciiCodeSlug(locMain?.roomPreset ?? 'MainSet', 'MainSet');

  const specRows: StorySopSpecRow[] = [
    {
      folderOrKey: `${STUDIO_DIRS.scripts}`,
      purpose: '存放分场拍摄剧本、导演总讲义 Markdown 与全片技术规格锁',
      namingExample: `${episodeId}_分场剧本.md 、 ${episodeId}_导演总讲义.md`,
    },
    {
      folderOrKey: `${STUDIO_DIRS.mastersCharacters}`,
      purpose: '存放演员角色骨相母版与 2×2 四态同构定妆图',
      namingExample: `CHAR_${charASlug}_2x2.png 、 CHAR_${charBSlug}_2x2.png`,
    },
    {
      folderOrKey: `${STUDIO_DIRS.mastersLocations}`,
      purpose: '存放东南西北方位锁定的拍摄场地空景母版图',
      namingExample: `ENV_${locSlug}_Master.png`,
    },
    {
      folderOrKey: `${STUDIO_DIRS.blockouts}`,
      purpose: '存放 3D 舞台防跳轴导出的起止构图参考帧',
      namingExample: `${episodeId}_shot_01_机位草图_A.png`,
    },
    {
      folderOrKey: `${STUDIO_DIRS.keyframes}`,
      purpose: '存放色彩与人物锁死后的同构首尾关键帧',
      namingExample: 'KF_Shot01_A.png 、 KF_Shot03_B.png',
    },
    {
      folderOrKey: `${STUDIO_DIRS.videos}`,
      purpose: '存放从 Google Flow (Veo 3.1) 自动捕获或导出的动态原片',
      namingExample: 'RAW_Shot01_Take1.mp4 、 RAW_Shot02_Take1.mp4',
    },
    {
      folderOrKey: `${STUDIO_DIRS.audio}`,
      purpose: '存放角色对白 TTS 配音、字幕与 Demucs / FFmpeg 分离的环境音效',
      namingExample: `${episodeId}_shot_01_tts.mp3 、 ${episodeId}_shot_01_ambience.wav`,
    },
    {
      folderOrKey: `${STUDIO_DIRS.exports}`,
      purpose: '存放达芬奇 FCPXML、剪映草稿与 24fps 合成样片',
      namingExample: `${projectId}_${episodeId}_roughcut.mp4`,
    },
  ];

  const steps: MasterSopStep[] = [
    {
      stepNumber: 1,
      phase: 'outline',
      title: '建立本地防丢工程目录与标准资产命名规范',
      whyExplanation:
        '云端临时会话或散落在下载目录的文件极易丢失与串镜。StageCut 将全部母版、分镜首尾帧与音视频按固定子目录落盘实时读写，保证跨日重开与多软件交接零断连。',
      actionLabel: '工程目录已自动就绪',
      specRows,
      completed: true,
    },
    {
      stepNumber: 2,
      phase: 'outline',
      title: '锁定全片统一画幅、帧率与胶片色彩母版',
      whyExplanation: `在生成任何一张画面前，必须先锁死画幅 ${aspectRatio}（4 像素对齐防硬件编码色度报错）、帧率 24fps 与色彩锚点「${filmStockPrompt}」，避免不同镜头出现塑料数码感或色温跳变。`,
      actionLabel: '应用全片技术与胶片规格锁',
      completed: allCompleted,
    },
    {
      stepNumber: 3,
      phase: 'outline',
      title: '对齐黄金前 3 秒钩子、中段反转与集尾卡点',
      whyExplanation:
        '好电影与高留存短剧绝不能平铺直叙开场。先拍板「0–3s 视觉异变钩子 ➔ 权力拉锯 ➔ 实物反转 ➔ 悬念断章」戏剧脊椎，后续每一个机位才真正服务于戏眼。',
      actionLabel: '确认故事核并解锁定妆',
      completed: allCompleted,
    },
    {
      stepNumber: 4,
      phase: 'cast_sets',
      title: '锁死主角骨相母版与“四态同构” 2×2 定妆图',
      whyExplanation:
        'AI 视频最大的穿帮来自切镜换脸与衣领乱变。为每位角色建立骨相描述与「正面 0° / 斜侧 45° / 正侧 90° / 背面 180°」四格同构母版（含日常态与剧情冲突/战损变体），喂给后续全部镜头作 Ingredients 锚点。',
      actionLabel: '写入角色定妆母版库',
      completed: allCompleted,
    },
    {
      stepNumber: 5,
      phase: 'cast_sets',
      title: '绑定 3D 白模房间与东南西北（N/S/E/W）方位光影',
      whyExplanation:
        '若不锁死哪一面墙是落地雨窗、哪一面墙是吧台或观察镜，正反打切镜时背景窗户就会左右乱跳。将剧情空间绑定到精确米制 3D 白模预设，从源头杜绝空间错乱。',
      actionLabel: '锁定 3D 场地与方位光',
      completed: allCompleted,
    },
    {
      stepNumber: 6,
      phase: 'cast_sets',
      title: '建立关键叙事信物微距母版（防跨镜变形）',
      whyExplanation:
        '打翻的咖啡杯、手腕旧疤信物、加密芯片或合同在全景与 85mm 大特写之间频繁交接，提前独立锚定材质与尺度描述，确保特写切入时严丝合缝。',
      actionLabel: '同步关键道具卡至资产库',
      completed: allCompleted,
    },
    {
      stepNumber: 7,
      phase: 'beats_blocking',
      title: `拆解 ${beatCount} 拍可视化动作、潜台词与呼吸感对白`,
      whyExplanation:
        '把抽象心理描写全部转化为摄影机拍得到的肢体微动作（前倾撑桌、缩手遮腕、视线回避），并将单拍对白控制在 3–5 秒自然呼吸长度内。',
      actionLabel: '逐拍核对台词与表演细节',
      completed: allCompleted,
    },
    {
      stepNumber: 8,
      phase: 'beats_blocking',
      title: '自动解算 180° 安全轴线三机位（Master / OTS-A / OTS-B）',
      whyExplanation:
        '双人对峙时一旦摄影机越过两人连线（180° 轴线），左右视线就会瞬间撞车。系统自动将全部机位锁定在同一安全半区：35mm 全景建置 ➔ 50mm 过肩正反打 ➔ 85mm 浅景深特写。',
      actionLabel: '一键布设 3D 人偶与防跳轴机位',
      completed: allCompleted,
    },
    {
      stepNumber: 9,
      phase: 'beats_blocking',
      title: '编译五层结构化 Veo 3.1 运镜提示词与 A➔B 起止轨',
      whyExplanation:
        '将「光学焦段景别 + 180° 运镜轨迹 + 人物骨相服装锚点 + 房间方位色温 + 物理动作与环境音效」合成为可直接投入 Google Flow 的英文工业级 Prompt。',
      actionLabel: '生成分镜表与剧本文件',
      completed: allCompleted,
    },
    {
      stepNumber: 10,
      phase: 'shoot_deliver',
      title: '渲染 3D 构图锁死的同构首尾关键帧（Frame A / Frame B）',
      whyExplanation:
        '对需要大幅度推轨或肢体爆发的核心拍次（如推近震惊瞳孔、打翻杯子露疤），先锁死起幅 A 与落幅 B 两张同构关键帧，彻底驯服动态抽卡随机性。',
      actionLabel: '按拍派单生成首尾关键帧',
      completed: allCompleted,
    },
    {
      stepNumber: 11,
      phase: 'shoot_deliver',
      title: 'Google Flow (Veo 3.1) 实拍导出与焦点自动入库',
      whyExplanation:
        '点击复制本拍提示词前往 Flow 生成视频，浏览器一点下载，StageCut 后台焦点监听自动将 MP4 归档进对应分镜并挂载预览，无需手动改名拖拽。',
      actionLabel: '复制 Flow 提示词并开启自动入库',
      completed: allCompleted,
    },
    {
      stepNumber: 12,
      phase: 'shoot_deliver',
      title: '对白配音、环境声干声分离与 NLE 成片交付',
      whyExplanation:
        '逐拍合成角色配音并分离纯净环境底噪，最终在底部四轨时间线（V1 画面 / A1 对白 / A2 环境 / S1 字幕）一键直出 MP4 样片、剪映草稿或达芬奇 FCPXML v1.9。',
      actionLabel: '合成多轨样片或导出剪映/达芬奇',
      completed: allCompleted,
    },
  ];

  const mdLines: string[] = [
    `全片制作采用“**StageCut 本地母版中枢 + 3D 防跳轴空间预演 + Google Flow (Veo 3.1) 动态表演与运镜**”的工业化管线，按顺序分为 **12 个标准执行步**，单人即可完成电影级叙事短片闭环。`,
    ``,
    `在生成任何画面前，先锁定全片统一技术规格：画幅 \`${aspectRatio}\` 原生生成、帧率 \`24fps\`、色彩风格锚定 \`${filmStockPrompt}\`。`,
    ``,
    `### 第一阶段：本地母版中枢搭建与故事核锁死（Step 1–3）`,
    `| 文件夹路径 | 用途说明 | 文件命名规范示例 |`,
    `| :--- | :--- | :--- |`,
    ...specRows.map((r) => `| \`${r.folderOrKey}\` | ${r.purpose} | \`${r.namingExample}\` |`),
    ``,
    ...steps.map(
      (s) => `**Step ${s.stepNumber}: ${s.title}**\n${s.whyExplanation}`,
    ),
  ];

  return {
    masterSopSteps: steps,
    sopMarkdown: mdLines.join('\n\n'),
  };
}

// ============================================================================
// Intelligent Local Dramaturgy & Cinematography Breakdown Engine (<50ms, 0 Keys)
// ============================================================================

interface ExtractedCastPair {
  casts: StoryCastDraft[];
  hasScarOrSpillTwist: boolean;
}

function detectGenreAndTone(rawPremise: string, explicitGenre?: string, explicitTone?: string): {
  genre: string;
  tone: string;
} {
  if (explicitGenre?.trim() && explicitTone?.trim()) {
    return { genre: explicitGenre.trim(), tone: explicitTone.trim() };
  }
  const text = rawPremise.toLowerCase();
  if (/千金|豪门|婚约|前妻|总裁|契约|继承|替身|revenge|heiress/.test(text)) {
    return {
      genre: explicitGenre?.trim() || '豪门悬疑反转短剧',
      tone: explicitTone?.trim() || '暖金台灯与冷青街景反差 · 压抑克制下的骤然失控',
    };
  }
  if (/审讯|警局|刑警|黑客|凶手|证物|卧底|记忆|detective|noir|cyber/.test(text)) {
    return {
      genre: explicitGenre?.trim() || '新黑色赛博刑侦悬疑',
      tone: explicitTone?.trim() || '冷白顶光与青色边缘光高反差 · 心理高压正反打',
    };
  }
  if (/古风|师尊|将军|世子|宫廷|江湖|剑/.test(text)) {
    return {
      genre: explicitGenre?.trim() || '东方宿命感古装短剧',
      tone: explicitTone?.trim() || '烛火暖金与夜雨冷青交织 · 极简留白张力',
    };
  }
  return {
    genre: explicitGenre?.trim() || '电影感高张力悬疑短片',
    tone: explicitTone?.trim() || '高反差电影级冷暖光影 · 浅景深情绪聚焦',
  };
}

function detectRoomPresetFromPlot(rawPremise: string, genre = ''): {
  preset: RoomPresetId;
  customName: string;
  dramaticFunction: string;
} {
  const text = `${rawPremise} ${genre}`.toLowerCase();
  // Check specific interior venues BEFORE generic weather words like "雨夜"
  if (/咖啡馆|咖啡厅|咖啡|卡座|茶馆|甜品|酒馆|酒吧|cafe|coffee|diner|booth/.test(text)) {
    return {
      preset: 'neon_cafe_booth',
      customName: /雨夜|暴雨|rain/.test(text) ? '深夜街角咖啡馆卡座' : '街角复古皮质咖啡卡座',
      dramaticFunction:
        '半封闭双人对坐桌面构成天然谈判对峙擂台；西侧落地玻璃窗提供情绪侧逆光，狭小桌面放大打翻杯盏与手部细节。',
    };
  }
  if (/审讯|问询|警局|重案|拘留|单向镜|铁门|interrogation|police|detective/.test(text)) {
    return {
      preset: 'interrogation_room',
      customName: '地下冷光审讯室',
      dramaticFunction:
        '无处遁形的金属长桌与北墙单向观察镜制造绝对心理压迫，南侧 180° 安全区锁定冷峻正反打视线。',
    };
  }
  if (/总裁|办公室|会议室|董事会|顶层|摩天|集团|签约|office|ceo|executive|boardroom/.test(text)) {
    return {
      preset: 'executive_office',
      customName: '摩天楼顶层全景总裁办',
      dramaticFunction:
        '北侧城市夜景落地窗形成权力剪影背光，宽大黑胡桃办公桌拉开身份阶层纵深。',
    };
  }
  if (/卧室|公寓|房间|床边|医院|病房|家中|客厅|bedroom|apartment|hospital|room/.test(text)) {
    return {
      preset: 'rainy_bedroom',
      customName: '雨夜私密公寓内室',
      dramaticFunction:
        '东侧雨滴投影飘窗与微弱床头暖光营造私密防线被击穿的不安氛围。',
    };
  }
  if (/后巷|小巷|暗巷|街头|巷口|天台|码头|追逐|alley|street|rooftop|chase/.test(text)) {
    return {
      preset: 'alleyway_corner',
      customName: '潮湿暗巷拐角',
      dramaticFunction:
        '逼仄高墙与地面积水镜面反光压缩逃生退路，强化悬念追击与身份揭晓张力。',
    };
  }
  if (/雨夜|rain/.test(text)) {
    return {
      preset: 'neon_cafe_booth',
      customName: '深夜街角临窗卡座',
      dramaticFunction: '雨水玻璃幕墙与室内暖灯形成内外隔绝的对峙场域。',
    };
  }
  return {
    preset: 'neon_cafe_booth',
    customName: ROOM_PRESETS.neon_cafe_booth.nameZh,
    dramaticFunction: '经典双人隔桌交锋空间，兼顾环境纵深与近景眼神拉锯。',
  };
}

function stripMarkdownToPlain(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ParsedStructuredProposal {
  logline?: string;
  openingHook3s?: string;
  coreConflict?: string;
  midpointReversal?: string;
  endingCliffhanger?: string;
  lightingArcNotes?: string;
  soundDesignNotes?: string;
  customRoomName?: string;
  roomPreset?: RoomPresetId;
  casts: StoryCastDraft[];
  props: StoryPropDraft[];
  acts: Array<{
    title: string;
    durationSec?: number;
    body: string;
  }>;
}

function parseMarkdownCastTable(rawText: string): StoryCastDraft[] {
  const normalizedTableText = rawText.replace(
    /<br\s*\/?>[\s\r\n]*(?:<br\s*\/?>[\s\r\n]*)*/gi,
    ' ',
  );
  const lines = normalizedTableText.split(/\r?\n/);
  const casts: StoryCastDraft[] = [];

  for (let i = 0; i < lines.length - 2; i += 1) {
    const header = lines[i]!.trim();
    const sep = lines[i + 1]!.trim();
    if (!header.startsWith('|') || !/^\|[\s:|-]+\|$/.test(sep)) continue;
    if (!/角色|人物|姓名|character|name/i.test(header)) continue;

    let rowIdx = i + 2;
    while (rowIdx < lines.length) {
      const rowLine = lines[rowIdx]!.trim();
      if (!rowLine.startsWith('|')) break;
      const cols = rowLine
        .split('|')
        .slice(1, -1)
        .map((c) => stripMarkdownToPlain(c));

      if (cols.length >= 2 && cols[0]) {
        const rawNameCol = cols[0];
        const ageMatch = rawNameCol.match(/(\d{1,2})\s*岁|(\d{1,2})\s*yo\b/i);
        const age = ageMatch ? Number.parseInt(ageMatch[1] || ageMatch[2] || '30', 10) : 30;
        const enNameMatch = rawNameCol.match(/\(([A-Za-z][A-Za-z\s.-]{2,32})[,，]/);
        const enName = enNameMatch?.[1]?.trim();
        const displayName = rawNameCol.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim() || rawNameCol;

        const roleCol = cols[1] || '核心角色';
        const visualCol = cols[2] || '';
        const arcCol = cols[3] || cols[1] || '';

        const idx = casts.length;
        const slug = `char_${toAsciiCodeSlug(enName || displayName, `cast_${idx + 1}`).toLowerCase()}`;
        const isFemale = /女儿|母亲|妻子|少女|女|玛雅|Maya|Elena|Aria/i.test(`${rawNameCol} ${roleCol}`);
        const isChild = age <= 13 || /儿童|小学生|孩|女童|男童/.test(`${rawNameCol} ${roleCol}`);
        const isElderly = ageMatch
          ? age >= 65
          : /祖父|祖母|爷爷|奶奶|老人|老者|老翁|老妇/.test(`${rawNameCol} ${roleCol}`);

        const heightCm = isChild ? 128 : isElderly ? 168 : isFemale ? 167 : 178;
        const defaultVoice = isFemale
          ? FEMALE_VOICES[idx % FEMALE_VOICES.length]!
          : isElderly
            ? 'zh-CN-YunjianNeural'
            : 'zh-CN-YunxiNeural';

        const visualClauses = visualCol
          .split(/[；;。]/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        const primaryStateZh = visualClauses[0] || `${displayName}主场景常态造型`;
        const secondaryStateZh = visualClauses[1] || `${displayName}戏剧高潮/光影反转状态`;

        const ageEn = isChild
          ? `${age}-year-old young child`
          : isElderly
            ? `${age}-year-old frail elderly man`
            : `${age}-year-old adult`;

        casts.push({
          id: slug,
          name: displayName,
          role: roleCol,
          personalityAndArc: arcCol,
          boneStructurePrompt: `${ageEn} (${enName || displayName}, ${roleCol}), ${primaryStateZh}, realistic cinematic facial bone structure, natural skin texture, film still`,
          wardrobeVariants: [
            {
              id: `${slug}_primary`,
              name: primaryStateZh.slice(0, 24),
              wardrobePrompt: `${primaryStateZh}, authentic lived-in texture, cinematic lighting`,
            },
            {
              id: `${slug}_secondary`,
              name: secondaryStateZh.slice(0, 24),
              wardrobePrompt: `${secondaryStateZh}, high dramatic tension continuity state`,
            },
          ],
          mannequinColor: MANNEQUIN_COLORS[idx % MANNEQUIN_COLORS.length]!,
          heightCm,
          defaultVoice,
        });
      }
      rowIdx += 1;
    }
    if (casts.length > 0) break;
  }

  return casts;
}

function parseStructuredMarkdownProposal(rawText: string): ParsedStructuredProposal {
  const casts = parseMarkdownCastTable(rawText);

  const loglineMatch = rawText.match(
    /(?:一句话故事|一句话高概念|故事核|Logline)[*_\s]*(?:[（(][^）)]*[）)][*_\s]*)?[：:]\s*([^\n]+)/i,
  );
  const logline = loglineMatch?.[1] ? stripMarkdownToPlain(loglineMatch[1]) : undefined;

  // Parse numbered or bulleted Acts / Stages (e.g., 第一幕..第四幕 with optional 00:00–00:15 timecodes)
  const acts: ParsedStructuredProposal['acts'] = [];
  const actRegex =
    /(?:^|\n)\s*(?:[*+-]|\d+\.|#{2,4})?\s*(?:\*\*)?(第[一二三四五六1-6]幕[：:｜|\s]*[^\n*]*)(?:\*\*)?\n+([\s\S]*?)(?=(?:\n\s*(?:[*+-]|\d+\.|#{2,4})?\s*(?:\*\*)?第[一二三四五六1-6]幕|\n\s*---|\n\s*#{2,3}\s)|$)/g;

  for (const m of rawText.matchAll(actRegex)) {
    const rawHead = stripMarkdownToPlain(m[1] ?? '');
    const rawBody = stripMarkdownToPlain(m[2] ?? '');
    if (!rawBody) continue;
    let durationSec: number | undefined;
    const tcMatch = rawHead.match(/(\d{1,2}):(\d{2})\s*[–—\-~至]\s*(\d{1,2}):(\d{2})/);
    if (tcMatch) {
      const startS = Number.parseInt(tcMatch[1]!, 10) * 60 + Number.parseInt(tcMatch[2]!, 10);
      const endS = Number.parseInt(tcMatch[3]!, 10) * 60 + Number.parseInt(tcMatch[4]!, 10);
      if (endS > startS) durationSec = endS - startS;
    }
    acts.push({
      title: rawHead,
      durationSec,
      body: rawBody,
    });
  }

  // Extract optical / lighting arc & sound-visual counterpoint sections if present
  const opticalMatch = rawText.match(
    /(?:光学闭环|光影设计|色彩与光影|世界观与物理光学闭环)[^\n]*\n([\s\S]*?)(?=\n\s*(?:---|\#{2,3}\s)|$)/i,
  );
  const lightingArcNotes = opticalMatch?.[1]
    ? stripMarkdownToPlain(opticalMatch[1]).slice(0, 320)
    : undefined;

  const soundMatch = rawText.match(
    /(?:声画对位|空间声学|声音设计)[^：:\n]*[：:]\s*([\s\S]*?)(?=\n\s*(?:---|\#{2,3}\s|\d+\.\s*\*\*|目前这一)|$)/i,
  );
  const soundDesignNotes = soundMatch?.[1]
    ? stripMarkdownToPlain(soundMatch[1]).slice(0, 320)
    : undefined;

  // Extract concrete story props from vivid nouns if present
  const props: StoryPropDraft[] = [];
  if (/电焊护目镜|泳镜|氧气面罩/.test(rawText)) {
    props.push({
      id: 'prop_welding_goggles',
      name: '黑胶带缠补工业电焊护目镜与涂黑儿童泳镜',
      category: 'other',
      anchorPrompt:
        'heavily worn industrial dark welding goggles wrapped with black electrical tape on nose bridge beside child swim goggles blackened with permanent marker, harsh red-blue LED reflections',
      storySignificance: '一家人在 41°C 双向工业 LED 强光污染中维持基本生存的视觉防具符号。',
    });
  }
  if (/铅封|断线钳|航空插头|电控盒/.test(rawText)) {
    props.push({
      id: 'prop_tamper_seal_plug',
      name: '红色 DO NOT TAMPER 防拆铅封与重型工业航空插头',
      category: 'device',
      anchorPrompt:
        'wall-mounted municipal electrical control box locked with crimson DO NOT TAMPER lead wire seal and heavy-duty scorching industrial aviation power plug, insulated bolt cutters',
      storySignificance: '制度禁令与乔纳斯剪封拔电换取十秒清凉月光的反抗引爆点。',
    });
  }
  if (/无人机|探照灯/.test(rawText)) {
    props.push({
      id: 'prop_floodlight_drone',
      name: '市政重型四轴复眼氙气探照灯无人机',
      category: 'vehicle',
      anchorPrompt:
        'massive 3-meter wingspan municipal heavy quadcopter drone hovering outside apartment steel window, belly-mounted compound-eye 100,000-lumen xenon searchlight array blasting blinding pure white light',
      storySignificance: '以礼貌“免费外部补光服务”将底层家庭轰成过曝白色像素的终极反讽机器。',
    });
  }

  // Detect custom room setting
  let customRoomName: string | undefined;
  let roomPreset: RoomPresetId | undefined;
  if (/筒子楼|14-04|LED\s*格栅|窄室|窄客厅/i.test(rawText)) {
    roomPreset = 'rainy_bedroom';
    customRoomName = '14-04 焊死工业LED格栅窄室';
  }

  return {
    logline,
    openingHook3s: acts[0] ? `【开篇视觉奇观】${acts[0].body.slice(0, 140)}` : undefined,
    coreConflict: acts[1]?.body.slice(0, 160),
    midpointReversal: acts[2] ? `【中段关键转折】${acts[2].body.slice(0, 160)}` : undefined,
    endingCliffhanger: acts[3]
      ? `【终幕高潮留白】${acts[3].body.slice(0, 180)}`
      : acts.length >= 2
        ? acts[acts.length - 1]!.body.slice(0, 180)
        : undefined,
    lightingArcNotes,
    soundDesignNotes,
    customRoomName,
    roomPreset,
    casts,
    props,
    acts,
  };
}

function extractCharactersFromPlot(rawPremise: string, genre: string): ExtractedCastPair {
  const hasScarOrSpillTwist =
    /(?:打翻|泼)[^。！？\n]{0,18}(?:咖啡|茶|袖口)[^。！？\n]{0,24}(?:旧疤|疤痕|伤疤)|真假千金[^。！？\n]{0,30}(?:咖啡|旧疤)/i.test(
      rawPremise,
    );
  const structuredCasts = parseMarkdownCastTable(rawPremise);
  if (structuredCasts.length > 0) {
    return {
      casts: structuredCasts,
      hasScarOrSpillTwist: false,
    };
  }
  const isMostlyEnglish =
    rawPremise.replace(/[\s0-9.,!?;:'"()-]/g, '').length > 0 &&
    !/[\u4e00-\u9fa5]/.test(rawPremise);

  // 1. Check explicit role pair: 真假千金
  if (/真假千金|(真千金.*假千金)|(假千金.*真千金)/.test(rawPremise)) {
    return {
      hasScarOrSpillTwist,
      casts: [
        {
          id: 'char_shen_zhiyi',
          name: '沈知意（真千金）',
          role: '豪门归来真千金 · 设局摊牌者',
          personalityAndArc:
            '外表清冷克制、言辞一针见血；手握当年调包铁证赴约，从平静试探一步步逼出对手破绽。',
          boneStructurePrompt:
            '24-year-old East Asian noblewoman, sculpted high cheekbones, calm piercing dark phoenix eyes, sleek black low chignonヘア, luminous porcelain skin with natural pores, poised jawline',
          wardrobeVariants: [
            {
              id: 'var_zhiyi_coat',
              name: '黑金极简羊绒大衣（赴约态）',
              wardrobePrompt:
                'tailored charcoal-black double-breasted cashmere coat over ivory silk turtleneck, minimalist pearl stud earrings, sharp silhouette',
            },
            {
              id: 'var_zhiyi_rain',
              name: '微湿肩线冷冽摊牌态',
              wardrobePrompt:
                'black cashmere coat with subtle rain mist droplets on shoulders, crisp cuffs, cold composed expression',
            },
          ],
          mannequinColor: '#38bdf8',
          heightCm: 171,
          defaultVoice: 'zh-CN-XiaoyiNeural',
        },
        {
          id: 'char_shen_mingzhu',
          name: '沈明珠（假千金）',
          role: '盛装伪装假千金 · 腕疤秘密持有者',
          personalityAndArc:
            '初登场维持名媛骄矜体面，在步步紧逼下失手打翻热咖啡，缩手拭袖时意外暴露手腕旧疤，心理防线瞬间崩塌。',
          boneStructurePrompt:
            '24-year-old East Asian socialite, delicate oval face, expressive almond eyes hiding anxiety, soft wavy dark chestnut hair, refined nose bridge, realistic skin texture',
          wardrobeVariants: [
            {
              id: 'var_mingzhu_couture',
              name: '米白高定丝绸长袖衬衫（体面伪装态）',
              wardrobePrompt:
                'haute couture cream-white silk blouse with buttoned long cuffs concealing right wrist, diamond tennis bracelet, elegant makeup',
            },
            {
              id: 'var_mingzhu_scar',
              name: '咖啡渍袖口与腕间旧疤显露态（失控反转态）',
              wardrobePrompt:
                'cream silk cuff soaked with dark espresso coffee stains, right sleeve pulled back exposing a distinct pale crescent healed scar on inner wrist, shaken eyes',
            },
          ],
          mannequinColor: '#f472b6',
          heightCm: 166,
          defaultVoice: 'zh-CN-XiaoxiaoNeural',
        },
      ],
    };
  }

  // 2. Scan explicit named dialogue / narrative speakers in Chinese or English
  const detectedNames: string[] = [];
  const pushUnique = (candidate: string): void => {
    const cleaned = candidate.trim();
    if (
      cleaned.length >= 2 &&
      cleaned.length <= 12 &&
      !NAME_STOPWORDS.has(cleaned) &&
      !detectedNames.includes(cleaned)
    ) {
      detectedNames.push(cleaned);
    }
  };

  for (const m of rawPremise.matchAll(
    /(?:^|\n)\s*([\u4e00-\u9fa5]{2,4}|[A-Z][a-zA-Z]{2,12})\s*[：:]/g,
  )) {
    if (m[1]) pushUnique(m[1]);
  }
  for (const m of rawPremise.matchAll(
    /([\u4e00-\u9fa5]{2,3})(?:冷笑|低声|沉声|猛地|缓缓|抬头|转身|咬牙)?(?:说道|问道|冷道|开口|喝道|低语|说|道)[：:，“"「]/g,
  )) {
    if (m[1]) pushUnique(m[1]);
  }
  if (isMostlyEnglish) {
    for (const m of rawPremise.matchAll(/\b([A-Z][a-z]{2,11})\b/g)) {
      const word = m[1] ?? '';
      if (!/^(The|When|Inside|Night|Rain|Cafe|Room|Office|After|Before|Suddenly|Under)$/.test(word)) {
        pushUnique(word);
      }
    }
  }

  if (detectedNames.length >= 2) {
    const casts: StoryCastDraft[] = detectedNames.slice(0, 4).map((name, idx) => {
      const slug = `char_${idx + 1}_${toAsciiCodeSlug(name, `p${idx + 1}`).toLowerCase()}`;
      const isFemale = /晚|清|瑶|雪|意|珠|夏|薇|琳|妍|Elena|Aria|Maya|Chloe/i.test(name) || idx === 1;
      return {
        id: slug,
        name,
        role: idx === 0 ? '第一叙事主角 · 破局者' : idx === 1 ? '核心对手戏角色' : '关键见证角色',
        personalityAndArc:
          idx === 0
            ? `${name}带着明确追查目标切入现场，在对话交锋中掌控节奏推向真相。`
            : `${name}表面镇定防守，随核心证物与细节暴露迎来情绪转折。`,
        boneStructurePrompt: isFemale
          ? `25-year-old cinematic female character (${name}), defined cheekbones, expressive eyes, dark layered hair, realistic skin texture and film lighting`
          : `29-year-old cinematic male character (${name}), sharp jawline, deep focused eyes, short dark hair, realistic skin pores and dramatic contrast`,
        wardrobeVariants: [
          {
            id: `${slug}_default`,
            name: '主场景登场造型',
            wardrobePrompt:
              idx === 0
                ? 'tailored dark charcoal coat over minimalist shirt, clean structured collar'
                : 'structured urban jacket with subtle metallic accents, sleek silhouette',
          },
          {
            id: `${slug}_conflict`,
            name: hasScarOrSpillTwist && idx === 1 ? '咖啡渍/旧痕暴露冲突态' : '雨夜高压冲突变体',
            wardrobePrompt:
              hasScarOrSpillTwist && idx === 1
                ? 'stained cuff pulled back revealing a pale healed wrist scar, tense breathing'
                : 'damp collar with rain droplets, slightly disheveled cuff under high tension',
          },
        ],
        mannequinColor: MANNEQUIN_COLORS[idx % MANNEQUIN_COLORS.length]!,
        heightCm: isFemale ? 168 : 180,
        defaultVoice: isFemale
          ? FEMALE_VOICES[idx % FEMALE_VOICES.length]!
          : MALE_VOICES[idx % MALE_VOICES.length]!,
      };
    });
    return { casts, hasScarOrSpillTwist };
  }

  // 3. Role-archetype smart fallback (CEO, Detective, English, or Urban Suspense)
  if (isMostlyEnglish) {
    return {
      hasScarOrSpillTwist,
      casts: [
        {
          id: 'char_julian',
          name: 'Julian Vance',
          role: 'Protagonist · Investigator',
          personalityAndArc: 'Composed and relentless; corners the counterpart using concrete physical evidence.',
          boneStructurePrompt:
            '31-year-old male lead, sharp cheekbones, intense hazel-dark eyes, damp dark hair, natural skin texture',
          wardrobeVariants: [
            {
              id: 'var_julian_coat',
              name: 'Charcoal Trench Look',
              wardrobePrompt: 'rain-darkened charcoal wool trench coat over black knit shirt',
            },
            {
              id: 'var_julian_shirtsleeve',
              name: 'Confrontation Rolled-Sleeve Look',
              wardrobePrompt: 'dark slate dress shirt with rolled cuffs and steel wristwatch',
            },
          ],
          mannequinColor: '#38bdf8',
          heightCm: 182,
          defaultVoice: 'en-US-GuyNeural',
        },
        {
          id: 'char_elena',
          name: 'Elena Cross',
          role: 'Counterpart · Keeper of the Secret',
          personalityAndArc: 'Cool facade cracks at the midpoint when physical proof surfaces on the table.',
          boneStructurePrompt:
            '27-year-old female lead, sculpted jawline, piercing amber eyes, sleek dark bob cut, realistic skin pores',
          wardrobeVariants: [
            {
              id: 'var_elena_silk',
              name: 'Structured Evening Jacket',
              wardrobePrompt: 'tailored midnight-blue blazer over ivory silk camisole',
            },
            {
              id: 'var_elena_reveal',
              name: 'Midpoint Reveal Variant',
              wardrobePrompt: 'disheveled cuff with rain/coffee stain, tense shaken expression',
            },
          ],
          mannequinColor: '#f472b6',
          heightCm: 169,
          defaultVoice: 'en-US-AriaNeural',
        },
      ],
    };
  }

  if (/总裁|霸总|前妻|婚约|秘书|董事会/.test(`${rawPremise} ${genre}`)) {
    return {
      hasScarOrSpillTwist,
      casts: [
        {
          id: 'char_lin_wanxing',
          name: '林晚星',
          role: '清醒破局女主',
          personalityAndArc: '不再隐忍退让，带着底牌当面拆穿谎言，逆转全场主动权。',
          boneStructurePrompt:
            '26-year-old East Asian female lead, clean swan neck, cool resolute eyes, low bun black hair, natural luminous skin',
          wardrobeVariants: [
            {
              id: 'var_wanxing_suit',
              name: '冷感剪裁西装风衣',
              wardrobePrompt: 'tailored slate-grey trench blazer over silk shirt, silver watch',
            },
            {
              id: 'var_wanxing_rain',
              name: '雨夜决绝离场态',
              wardrobePrompt: 'damp trench shoulders with neon rim reflections, sharp gaze',
            },
          ],
          mannequinColor: '#38bdf8',
          heightCm: 169,
          defaultVoice: 'zh-CN-XiaoyiNeural',
        },
        {
          id: 'char_gu_chenzhou',
          name: '顾沉舟',
          role: '集团掌权人 · 对手戏男主',
          personalityAndArc: '惯于掌控全局，却在真相揭开的瞬间方寸大乱。',
          boneStructurePrompt:
            '30-year-old East Asian male CEO, sharp jawline, deep-set dark eyes, neat dark hair, realistic skin texture',
          wardrobeVariants: [
            {
              id: 'var_chenzhou_bespoke',
              name: '高定三件套暗纹西装',
              wardrobePrompt: 'bespoke charcoal three-piece suit, burgundy silk tie, platinum cufflinks',
            },
            {
              id: 'var_chenzhou_unbuttoned',
              name: '领口微敞失控态',
              wardrobePrompt: 'loosened tie, unbuttoned collar, stained cuff under dramatic shadow',
            },
          ],
          mannequinColor: '#f472b6',
          heightCm: 184,
          defaultVoice: 'zh-CN-YunjianNeural',
        },
      ],
    };
  }

  const firstName = detectedNames[0] ?? '主角 A';
  const secondName = detectedNames[1] ?? '对手角色 B';
  return {
    hasScarOrSpillTwist,
    casts: [
      {
        id: 'char_lead_a',
        name: firstName,
        role: '第一叙事主角',
        personalityAndArc: '围绕故事核心目标展开行动，在关键冲突节点做出破局抉择。',
        boneStructurePrompt:
          '28-year-old East Asian lead character, distinct facial bone structure, expressive focused eyes, natural skin texture, cinematic lighting',
        wardrobeVariants: [
          {
            id: 'var_lead_a_default',
            name: '主场景常态造型',
            wardrobePrompt: 'authentic contemporary silhouette matching story setting, realistic fabric texture',
          },
          {
            id: 'var_lead_a_climax',
            name: '高潮冲突状态造型',
            wardrobePrompt: 'high-tension weathered state matching climax lighting and physical action',
          },
        ],
        mannequinColor: '#38bdf8',
        heightCm: 178,
        defaultVoice: 'zh-CN-YunxiNeural',
      },
      {
        id: 'char_lead_b',
        name: secondName,
        role: '核心对手戏 / 见证角色',
        personalityAndArc: '与主角形成直接戏剧张力与情感对照，推动中段局势转折。',
        boneStructurePrompt:
          '25-year-old East Asian co-lead character, expressive eyes, realistic skin pores, cinematic film lighting',
        wardrobeVariants: [
          {
            id: 'var_lead_b_default',
            name: '主场景常态造型',
            wardrobePrompt: 'distinctive character wardrobe matching scene atmosphere, clean silhouette',
          },
          {
            id: 'var_lead_b_climax',
            name: '转折后情绪状态造型',
            wardrobePrompt: 'emotionally charged continuity state under dramatic contrast lighting',
          },
        ],
        mannequinColor: '#f472b6',
        heightCm: 168,
        defaultVoice: 'zh-CN-XiaoyiNeural',
      },
    ],
  };
}

function extractPropsFromPlot(rawPremise: string): StoryPropDraft[] {
  const props: StoryPropDraft[] = [];

  if (/咖啡|茶杯|酒杯|水杯|打翻|coffee|cup|glass/i.test(rawPremise)) {
    props.push({
      id: 'prop_coffee_cup',
      name: '白瓷热美式咖啡杯（翻洒态）',
      category: 'other',
      anchorPrompt:
        'thick white porcelain espresso cup tipped over on dark wood booth table, dark hot coffee spilling toward table edge with rising steam droplets',
      storySignificance:
        '摊牌高潮被打翻的导火索道具，迫使角色本能缩手擦拭，顺势带出袖口下的隐藏旧疤。',
    });
  }

  if (/旧疤|疤痕|手腕|胎记|手链|手镯|戒指|怀表|项链|scar|wrist|ring|watch/i.test(rawPremise)) {
    props.push({
      id: 'prop_wrist_token',
      name: '腕间月牙旧疤与银质细链',
      category: 'token',
      anchorPrompt:
        'close-up inner wrist detail with a pale healed crescent burn scar beside a thin tarnished silver chain clasp, wet espresso droplets on skin',
      storySignificance:
        '无法伪造的身体身份铁证，一秒击碎口头狡辩，完成中段硬核视觉反转。',
    });
  }

  if (/鉴定|合同|协议|档案|照片|信封|日记|病历|contract|file|photo|letter/i.test(rawPremise)) {
    props.push({
      id: 'prop_dossier',
      name: '牛皮纸密封证据档案袋',
      category: 'document',
      anchorPrompt:
        'unsealed kraft paper forensic dossier with red wax stamp and glossy monochrome photograph sliding halfway out on dark table',
      storySignificance: '开场摆上桌面的视觉定时炸弹，持续制造心理倒计时。',
    });
  }

  if (/芯片|录音|U盘|手机|终端|密钥|chip|recorder|phone|drive/i.test(rawPremise)) {
    props.push({
      id: 'prop_cipher_device',
      name: '暗光加密存储终端',
      category: 'device',
      anchorPrompt:
        'brushed titanium pocket recorder / encrypted drive with glowing red status LED on wet table surface',
      storySignificance: '记录全场口供或藏有核心机密的争夺焦点。',
    });
  }

  if (props.length === 0) {
    props.push({
      id: 'prop_key_evidence',
      name: '桌面核心摊牌信物（密封火漆函）',
      category: 'token',
      anchorPrompt:
        'matte black envelope sealed with crimson wax emblem resting under warm table lamp light, sharp macro texture',
      storySignificance: '连接双人视线与镜头特写切入点的叙事锚点道具。',
    });
  }

  return props.slice(0, 3);
}

function buildLocalDramaturgyBlueprint(params: {
  project: ProjectMeta;
  episodeId: string;
  rawPremise: string;
  genre?: string;
  tone?: string;
  filmStockPrompt?: string;
  targetDurationSec?: number;
  shotCount?: number;
}): StoryBlueprint {
  const cleanPremise = params.rawPremise.trim();
  const plainSummary = stripMarkdownToPlain(cleanPremise);
  const structured = parseStructuredMarkdownProposal(cleanPremise);
  const { genre, tone } = detectGenreAndTone(cleanPremise, params.genre, params.tone);
  const filmStockPrompt = params.filmStockPrompt?.trim() || DEFAULT_FILM_STOCK;

  const { casts, hasScarOrSpillTwist } = extractCharactersFromPlot(cleanPremise, genre);
  const roomDetectedBase = detectRoomPresetFromPlot(cleanPremise, genre);
  const roomPreset: RoomPresetId = structured.roomPreset ?? roomDetectedBase.preset;
  const customRoomName = structured.customRoomName ?? roomDetectedBase.customName;
  const presetSpec = ROOM_PRESETS[roomPreset];

  const locationDrafts: StoryLocationDraft[] = [
    {
      id: `loc_${roomPreset}`,
      name: customRoomName,
      roomPreset,
      lightingMood: structured.lightingArcNotes || presetSpec.lightingDefaultZh,
      compassNotes: presetSpec.compassSummaryZh,
      dramaticFunction: roomDetectedBase.dramaticFunction,
    },
  ];

  const propDrafts =
    structured.props.length > 0 ? structured.props : extractPropsFromPlot(cleanPremise);
  const leadA = casts[0]!;
  const leadB = casts[1] ?? casts[0]!;
  const nameA = cleanDisplayCharName(leadA.name);
  const nameB = cleanDisplayCharName(leadB.name);
  const primaryProp = propDrafts[0]!;
  const secondaryProp = propDrafts[1] ?? primaryProp;

  const requestedBeats = Math.max(4, Math.min(12, Math.round(params.shotCount ?? 5)));
  const totalActDur = structured.acts.reduce((acc, a) => acc + (a.durationSec ?? 0), 0);
  const targetDurationSec =
    params.targetDurationSec ?? (totalActDur > 0 ? totalActDur : Math.max(16, requestedBeats * 4));

  // Extract quoted lines from rawPremise if user pasted multi-line novel text
  const userQuotes = [...cleanPremise.matchAll(/[“「"]([^”」"]{3,54})[”」"]/g)].map((m) =>
    stripMarkdownToPlain(m[1]!),
  );

  const shortPremiseHook = plainSummary.slice(0, 48);

  const logline =
    structured.logline ||
    (hasScarOrSpillTwist
      ? `${customRoomName}内，${leadA.name}就“${shortPremiseHook}”与${leadB.name}当面摊牌；一杯失手打翻的热咖啡浸湿袖口，意外揭开${nameB}手腕旧疤背后的惊人真相。`
      : `${customRoomName}内，围绕「${shortPremiseHook}」，${leadA.name}与${leadB.name}在高反差光影下直面核心冲突，随着「${primaryProp.name}」触发局势剧变，推向震撼结局。`);

  const openingHook3s =
    structured.openingHook3s ||
    (hasScarOrSpillTwist
      ? `【0–3s 强留存视觉钩子】窗外霓虹雨水滑落玻璃，${nameA}指尖将一纸凭证推至桌心，滚烫黑咖啡杯口腾起白雾，${nameB}涂着精致甲油的指节骤然攥紧袖口！`
      : `【0–3s 强留存视觉钩子】${customRoomName}强反差主光切入，${nameA}携「${primaryProp.name}」直击冲突核心，前三秒建立强烈视觉悬念！`);

  const coreConflict =
    structured.coreConflict ||
    (hasScarOrSpillTwist
      ? `${nameA}字字诛心追问当年雨夜真相，${nameB}试图用体面名媛姿态否认到底，两人隔着不足一米的木桌展开极近距离心理压迫。`
      : `${nameA}与${nameB}围绕核心生存/真相危机正面交锋，外部环境压力逐秒升级。`);

  const midpointReversal =
    structured.midpointReversal ||
    (hasScarOrSpillTwist
      ? `【中段硬核物理反转】${nameB}情绪失控起身欲走，手肘猛地撞翻滚烫美式咖啡！深褐咖啡泼上米白丝绸袖口，她本能缩手挽袖的刹那——腕间那道月牙形旧疤赫然暴露在台灯下！`
      : `【中段硬核物理反转】${nameA}果断启用「${secondaryProp.name}」打破僵局（A➔B 推轨），瞬间扭转现场光影与权力关系！`);

  const endingCliffhanger =
    structured.endingCliffhanger ||
    (hasScarOrSpillTwist
      ? `【集尾高能悬念卡点】85mm 镜头从腕间旧疤急速摇移推至${nameB}煞白瞳孔，${nameA}一把扣住她的手腕冷声低语：“这道疤，明明只有当年火灾里活下来的那个人才有——你到底是谁？！”`
      : `【集尾高能悬念卡点】85mm 特写与全景反差交错推向极致，留下直击人心的终极画面余韵！`);

  const directorNotes = [
    `全片采用「StageCut 原生工作台 + 3D 防跳轴预演 + Google Flow (flow.google.com) 生图选片与动态实拍 + Flow Music (flowmusic.app) 声画合成」闭环管线，画幅锁定 ${params.project.aspectRatio} @ 24fps，视觉锚点「${filmStockPrompt}」。`,
    `空间调度严守 ${presetSpec.compassSummaryZh}：${casts.map((c) => cleanDisplayCharName(c.name)).join('、')} 保持 180° 安全轴线，按全景奇观建置 ➔ 中近景冲突推进 ➔ 长焦特写与反差高潮收束。`,
  ].join(' ');

  const baseBeats: Array<Omit<StoryBeatItem, 'id' | 'index' | 'locationDraftId' | 'characterDraftIds'>> = [
    {
      beatType: 'opening_hook',
      sceneTitle: `第一场 · ${customRoomName}`,
      speakerName: nameA,
      narrativeText: hasScarOrSpillTwist
        ? `窗外暴雨冲刷霓虹玻璃窗，${nameA}端坐卡座左侧，将冒着热气的美式咖啡推向桌心，目光如炬直刺对面的${nameB}。`
        : `${customRoomName}冷暖光影交界处，${nameA}将「${primaryProp.name}」推至桌面中央，目光锁死对面的${nameB}。`,
      dialogue:
        userQuotes[0] ??
        (hasScarOrSpillTwist
          ? `${nameB}，顶着我的名字活了二十年，今晚该连本带利算清楚了。`
          : `别再试探了，这件东西出现在这儿，你就已经没有退路了。`),
      subtextAndEmotion: '表面平静寒暄，实则第一秒直接亮剑施压，试探对手手部微动作。',
      shotSize: 'MS',
      focalLengthMm: 35,
      cameraPreset: 'master',
      interpolationMode: 'single',
      durationSec: 4,
      blockingSuggestion: `35mm 双人全景主镜（Master）：${nameA}居左端坐，${nameB}居右迎视，桌面居画面下三分之一构图。`,
      soundAndFoley: '窗外闷雷与密集雨点敲击玻璃声 + 瓷杯底滑过木桌的细微摩擦声。',
    },
    {
      beatType: 'escalation',
      sceneTitle: `第一场 · ${customRoomName}`,
      speakerName: nameB,
      narrativeText: hasScarOrSpillTwist
        ? `过${nameA}左前景虚化肩廓正打${nameB}，${nameB}强作镇定冷笑抬眸，右手却不自然地向下拽了拽遮住手腕的丝绸长袖口。`
        : `过${nameA}肩正打${nameB}近景，${nameB}微微侧首避开直射顶光，嘴角勾起防御性冷笑。`,
      dialogue:
        userQuotes[1] ??
        (hasScarOrSpillTwist
          ? `凭你空口白话？沈家大小姐的位置，可不是靠几句疯话就能抢走的。`
          : `你以为拿到这一样东西，就能翻开全部底牌？未免太天真了。`),
      subtextAndEmotion: '嘴上强势反击，下意识护住袖口/信物的微表情暴露内心心虚。',
      shotSize: 'MCU',
      focalLengthMm: 50,
      cameraPreset: 'ots_a',
      interpolationMode: 'single',
      durationSec: 4,
      blockingSuggestion: `50mm 过肩正打（OTS-A）：左前景保留${nameA}虚化肩线，焦点锐利锁死右侧${nameB}微颤睫毛与手腕。`,
      soundAndFoley: '室内低频冰柜/灯管嗡鸣 + 丝绸袖口摩挲声，环境雨声压低 -6dB。',
    },
    {
      beatType: 'turn',
      sceneTitle: `第一场 · ${customRoomName}`,
      speakerName: nameA,
      narrativeText: hasScarOrSpillTwist
        ? `同侧反打：${nameA}突然身体前倾双手撑桌逼近，${nameB}惊慌后仰时手肘猛地撞翻桌面咖啡杯，深褐热咖啡瞬间泼洒浸湿她的右腕白袖！`
        : `同侧反打（A➔B 双帧推轨）：${nameA}由端坐猛然前倾撑桌施压，一字一句点破关键时间差，逼得${nameB}失手碰落桌面信物！`,
      dialogue:
        userQuotes[2] ??
        (hasScarOrSpillTwist
          ? `是吗？那你敢不敢把右手袖子挽起来，看看那道不该存在的疤！`
          : `那你解释一下——为什么偏偏在你出现的那三分钟，所有记录全断了？！`),
      subtextAndEmotion: '攻势骤然提速，利用突发物理碰撞打破对手精心维持的伪装姿态。',
      shotSize: 'MCU',
      focalLengthMm: 50,
      cameraPreset: 'ots_b',
      interpolationMode: 'start_end',
      durationSec: 4,
      blockingSuggestion: `50mm 过肩反打推轨（OTS-B A➔B）：从起幅端坐中近景平滑推近至落幅撑桌紧逼，严守 180° 同侧轴线。`,
      soundAndFoley: '瓷杯猛烈倾倒脆响 + 热咖啡泼溅桌面与布料的清晰 Foley 实录声！',
    },
    {
      beatType: 'climax',
      sceneTitle: `第一场 · ${customRoomName}`,
      narrativeText: hasScarOrSpillTwist
        ? `85mm 极浅景深大特写：滚烫咖啡沿着白瓷杯口滴落，${nameB}吃痛缩手扯开湿透的丝绸袖口，暖黄台灯精准照亮她手腕内侧狰狞的月牙旧疤！`
        : `85mm 浅景深微距特写（A➔B）：镜头从桌面「${secondaryProp.name}」平滑摇移对焦至${nameB}骤然颤抖的指尖，关键细节纤毫毕现！`,
      dialogue: '',
      subtextAndEmotion: '无声胜有声的视觉铁证暴击，让观众在 85mm 特写里亲眼见证反转。',
      shotSize: 'CU',
      focalLengthMm: 85,
      cameraPreset: 'closeup_b',
      interpolationMode: 'start_end',
      durationSec: 4,
      blockingSuggestion: `85mm 长焦特写（CU A➔B）：起幅聚焦翻倒咖啡杯与污渍袖口，落幅定格腕间旧疤与微颤指尖，背景霓虹散景虚化。`,
      soundAndFoley: '急促倒吸冷气声 + 咖啡液滴落地板的慢速放大水滴声 + 心跳重低音。',
    },
    {
      beatType: 'cliffhanger',
      sceneTitle: `第一场 · ${customRoomName}`,
      speakerName: nameA,
      narrativeText: hasScarOrSpillTwist
        ? `${nameA}探身一把扣住${nameB}暴露旧疤的手腕，镜头从交握的手腕急速上摇推至两人呼吸交错的极近景，窗外一道惨白闪电劈亮全屋！`
        : `镜头从双人紧绷对峙急速推近至${nameA}锋利瞳孔（A➔B 推轨），${nameB}嘴角反常扬起一抹神秘笑意，留下悬念断章！`,
      dialogue:
        userQuotes[3] ??
        (hasScarOrSpillTwist
          ? `这道火场旧疤……你根本不是被抱错的假千金，你是当年纵火的人！`
          : `游戏才刚开始——你以为锁住这扇门，外面的真相就进不来了吗？`),
      subtextAndEmotion: '在身份二次反转的最高潮戛然而止，拉满下一集追更冲动。',
      shotSize: 'CU',
      focalLengthMm: 85,
      cameraPreset: 'closeup_a',
      interpolationMode: 'start_end',
      durationSec: 4,
      blockingSuggestion: `85mm 悬念推轨特写（CU A➔B）：起幅中近景扣腕对峙，落幅极近景锁死瞳孔高光后硬切黑场。`,
      soundAndFoley: '窗外惊雷炸响 + 高频悬疑弦乐骤停（Hard Cut Silence）。',
    },
  ];

  // Adjust beat count if requestedBeats !== 5
  const selectedTemplates =
    requestedBeats <= baseBeats.length
      ? [
          ...baseBeats.slice(0, requestedBeats - 1),
          baseBeats[baseBeats.length - 1]!,
        ]
      : [
          ...baseBeats.slice(0, baseBeats.length - 1),
          ...Array.from({ length: requestedBeats - baseBeats.length }, (_, extraIdx) => ({
            beatType: 'escalation' as StoryBeatKind,
            sceneTitle: `第一场 · ${customRoomName}`,
            speakerName: extraIdx % 2 === 0 ? nameB : nameA,
            narrativeText:
              extraIdx % 2 === 0
                ? `侧面跟拍${nameB}试图起身离席，却被窗外骤亮的霓虹冷光拉长孤立剪影。`
                : `反打${nameA}冷静抬眸，指尖轻叩桌面给出最后三秒通牒。`,
            dialogue:
              userQuotes[4 + extraIdx] ??
              (extraIdx % 2 === 0 ? '现在收手，对你我都是体面。' : '体面是留给没撒谎的人的。'),
            subtextAndEmotion: '中段拉锯再加一重心理砝码，延展空间呼吸节奏。',
            shotSize: 'MCU' as ShotSize,
            focalLengthMm: 50 as FocalLengthMm,
            cameraPreset: (extraIdx % 2 === 0 ? 'ots_a' : 'ots_b') as CameraPresetType,
            interpolationMode: 'single' as InterpolationMode,
            durationSec: 4,
            blockingSuggestion: '50mm 同侧安全轴线正反打衔接，保持人物左右视线零跳轴。',
            soundAndFoley: '皮质座椅摩擦声与窗外车流掠过低频雨声。',
          })),
          baseBeats[baseBeats.length - 1]!,
        ];

  const locId = locationDrafts[0]!.id;
  const charIds = casts.map((c) => c.id);

  const actBeats: StoryBeatItem[] =
    structured.acts.length >= 2
      ? structured.acts.flatMap((act, actIdx) => {
          const sentences = act.body
            .split(/[；。！？]/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 10);
          const pairCount = requestedBeats >= structured.acts.length * 2 && sentences.length >= 2 ? 2 : 1;
          const chunks =
            pairCount === 2
              ? [
                  sentences.slice(0, Math.ceil(sentences.length / 2)).join('；'),
                  sentences.slice(Math.ceil(sentences.length / 2)).join('；'),
                ]
              : [act.body];
          return chunks.map((chunkText, subIdx): StoryBeatItem => {
            const globalIdx = actIdx * pairCount + subIdx + 1;
            const quoteInChunk = chunkText.match(/[“「*]([^”」*]{3,48})[”」*]/);
            const beatKind: StoryBeatKind =
              actIdx === 0 && subIdx === 0
                ? 'opening_hook'
                : actIdx === structured.acts.length - 1 && subIdx === chunks.length - 1
                  ? 'cliffhanger'
                  : actIdx === structured.acts.length - 2
                    ? 'turn'
                    : actIdx === structured.acts.length - 1
                      ? 'climax'
                      : 'escalation';
            const shotSize: ShotSize =
              actIdx === 0 && subIdx === 0
                ? 'EWS'
                : beatKind === 'turn' || beatKind === 'climax'
                  ? 'CU'
                  : subIdx % 2 === 0
                    ? 'MS'
                    : 'MCU';
            const focalLengthMm: FocalLengthMm =
              shotSize === 'EWS' ? 16 : shotSize === 'CU' ? 85 : shotSize === 'MS' ? 35 : 50;
            const cameraPreset: CameraPresetType =
              shotSize === 'EWS' || shotSize === 'MS'
                ? 'master'
                : beatKind === 'turn'
                  ? 'closeup_a'
                  : beatKind === 'climax' || beatKind === 'cliffhanger'
                    ? 'closeup_b'
                    : subIdx % 2 === 0
                      ? 'ots_a'
                      : 'ots_b';
            return {
              id: `beat_${String(globalIdx).padStart(2, '0')}`,
              index: globalIdx,
              beatType: beatKind,
              sceneTitle: act.title || `第 ${actIdx + 1} 场 · ${customRoomName}`,
              locationDraftId: locId,
              characterDraftIds: inferBeatCharacterIds({
                casts,
                narrativeText: chunkText,
                dialogue: quoteInChunk?.[1] ?? '',
                speakerName: casts[actIdx % casts.length]?.name,
                cameraPreset,
                fallbackIds: charIds,
              }),
              speakerName: casts[actIdx % casts.length]?.name,
              narrativeText: chunkText.slice(0, 220),
              dialogue: quoteInChunk?.[1] ?? '',
              subtextAndEmotion: `${act.title}核心戏剧动作与光影反差推进`,
              shotSize,
              focalLengthMm,
              cameraPreset,
              interpolationMode:
                beatKind === 'opening_hook' || beatKind === 'turn' || beatKind === 'cliffhanger'
                  ? 'start_end'
                  : 'single',
              durationSec: act.durationSec
                ? Math.max(4, Math.min(12, Math.round(act.durationSec / chunks.length)))
                : 5,
              blockingSuggestion: `${focalLengthMm}mm ${shotSize} 严守 180° 安全轴线与同构起止帧调度`,
              soundAndFoley:
                structured.soundDesignNotes?.slice(0, 96) ||
                '真实环境空间底噪与关键物理动作 Foley 声效对位',
              needsSync: false,
            };
          });
        })
      : [];

  const beats: StoryBeatItem[] =
    actBeats.length > 0
      ? actBeats.map((b, idx) => ({
          ...b,
          id: `beat_${String(idx + 1).padStart(2, '0')}`,
          index: idx + 1,
        }))
      : selectedTemplates.map((tpl, idx) => ({
          ...tpl,
          id: `beat_${String(idx + 1).padStart(2, '0')}`,
          index: idx + 1,
          locationDraftId: locId,
          characterDraftIds: inferBeatCharacterIds({
            casts,
            narrativeText: tpl.narrativeText,
            dialogue: tpl.dialogue,
            speakerName: tpl.speakerName,
            blockingSuggestion: tpl.blockingSuggestion,
            cameraPreset: tpl.cameraPreset,
            fallbackIds: charIds.slice(0, 2),
          }),
          needsSync: false,
        }));

  const sop = buildMasterProducerSop({
    projectId: params.project.id,
    episodeId: params.episodeId,
    aspectRatio: params.project.aspectRatio,
    filmStockPrompt,
    castDrafts: casts,
    locationDrafts,
    beatCount: beats.length,
    allCompleted: false,
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: params.project.id,
    episodeId: params.episodeId,
    rawPremise: cleanPremise,
    genre,
    tone,
    filmStockPrompt,
    targetDurationSec,
    currentPhase: 'outline',
    phaseStatuses: {
      outline: 'active',
      cast_sets: 'locked',
      beats_blocking: 'locked',
      shoot_deliver: 'locked',
    },
    logline,
    openingHook3s,
    coreConflict,
    midpointReversal,
    endingCliffhanger,
    directorNotes,
    lightingArcNotes: structured.lightingArcNotes,
    soundDesignNotes: structured.soundDesignNotes,
    sopMarkdown: sop.sopMarkdown,
    masterSopSteps: sop.masterSopSteps,
    generatedBy: 'local_dramaturgy',
    castDrafts: casts,
    locationDrafts,
    propDrafts,
    beats,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// Seed Synthesis for Existing Projects
// ============================================================================

function synthesizeSeedBlueprintFromExisting(params: {
  project: ProjectMeta;
  episodeId: string;
  bible: SeriesBible;
  storyboard: Storyboard;
}): StoryBlueprint {
  const { project, episodeId, bible, storyboard } = params;
  const filmStockPrompt = project.stylePrompt?.trim() || DEFAULT_FILM_STOCK;

  const castDrafts: StoryCastDraft[] = bible.characters.map((c, idx) => ({
    id: c.id,
    name: c.name,
    role: c.role ?? (idx === 0 ? '第一主角' : '核心对手角色'),
    personalityAndArc: `${c.name}在主场景冲突中承担核心叙事推进任务。`,
    boneStructurePrompt: c.boneStructurePrompt,
    wardrobeVariants: c.variants.map((v) => ({
      id: v.id,
      name: v.name,
      wardrobePrompt: v.wardrobePrompt,
    })),
    mannequinColor: c.mannequinColor,
    heightCm: c.heightCm,
    defaultVoice: c.defaultVoice,
  }));

  const locationDrafts: StoryLocationDraft[] = bible.locations.map((l) => ({
    id: l.id,
    name: l.name,
    roomPreset: l.roomPreset,
    lightingMood: l.lightingMood,
    compassNotes: l.compassNotes,
    dramaticFunction: `${l.name}承载核心戏剧交锋与空间光影叙事。`,
  }));

  const propDrafts: StoryPropDraft[] = bible.props.map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    anchorPrompt: p.anchorPrompt,
    storySignificance: `${p.name}作为跨镜头视线与特写锚点。`,
  }));

  const charById = new Map(bible.characters.map((c) => [c.id, c]));
  const beatKinds: StoryBeatKind[] = ['opening_hook', 'escalation', 'turn', 'cliffhanger'];

  const beats: StoryBeatItem[] = storyboard.shots.map((shot, idx) => {
    const spk = shot.speakerCharacterId ? charById.get(shot.speakerCharacterId) : undefined;
    const beatType: StoryBeatKind =
      idx === 0
        ? 'opening_hook'
        : idx === storyboard.shots.length - 1
          ? 'cliffhanger'
          : beatKinds[idx % beatKinds.length] ?? 'escalation';

    return {
      id: `beat_${String(idx + 1).padStart(2, '0')}`,
      index: idx + 1,
      beatType,
      sceneTitle: storyboard.scenes.find((sc) => sc.id === shot.sceneId)?.title ?? '第一场 · 核心交锋',
      locationDraftId: shot.locationId || locationDrafts[0]?.id || 'loc_1',
      characterDraftIds:
        shot.characterIds.length > 0
          ? shot.characterIds
          : castDrafts.slice(0, 2).map((c) => c.id),
      speakerName: spk ? cleanDisplayCharName(spk.name) : undefined,
      narrativeText: shot.actionSummary,
      dialogue: shot.dialogue,
      subtextAndEmotion: shot.motionDescription,
      shotSize: shot.shotSize,
      focalLengthMm: shot.focalLengthMm,
      cameraPreset: shot.cameraPreset,
      interpolationMode: shot.interpolationMode,
      durationSec: shot.durationSec,
      blockingSuggestion:
        shot.cameraPreset === 'master'
          ? '35mm 安全半区全景主镜（Master），左右人物视线轴线锁死。'
          : shot.cameraPreset === 'ots_a'
            ? '50mm 过左前景肩正打右侧角色（OTS-A），浅景深聚焦面部微表情。'
            : shot.cameraPreset === 'ots_b'
              ? '50mm 同侧过右前景肩反打左侧角色（OTS-B A➔B 前倾推轨）。'
              : '85mm 微距浅景深特写聚焦桌面核心信物与指尖动作。',
      soundAndFoley: '室内环境底噪与动作同步细微拟音。',
      linkedShotId: shot.id,
      needsSync: false,
    };
  });

  const allReady = storyboard.shots.length >= 2;
  const sop = buildMasterProducerSop({
    projectId: project.id,
    episodeId,
    aspectRatio: project.aspectRatio,
    filmStockPrompt,
    castDrafts,
    locationDrafts,
    beatCount: Math.max(1, beats.length),
    allCompleted: allReady,
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: project.id,
    episodeId,
    rawPremise: project.synopsis || project.title,
    genre: '电影感叙事短剧',
    tone: '电影级冷暖反差光影',
    filmStockPrompt,
    targetDurationSec: beats.reduce((acc, b) => acc + b.durationSec, 0) || 16,
    currentPhase: allReady ? 'shoot_deliver' : 'outline',
    phaseStatuses: allReady
      ? {
          outline: 'approved',
          cast_sets: 'approved',
          beats_blocking: 'approved',
          shoot_deliver: 'approved',
        }
      : {
          outline: 'active',
          cast_sets: 'locked',
          beats_blocking: 'locked',
          shoot_deliver: 'locked',
        },
    logline: project.synopsis || `围绕《${project.title}》核心冲突展开的电影化叙事篇章。`,
    openingHook3s: beats[0]?.narrativeText || '主场景高反差光影切入，主角亮出核心矛盾。',
    coreConflict: '双方围绕核心秘密与桌面信物展开高密度正反打交锋。',
    midpointReversal: beats[Math.floor(beats.length / 2)]?.narrativeText || '中段关键证物亮出，攻守态势瞬间反转。',
    endingCliffhanger: beats[beats.length - 1]?.narrativeText || '集尾高潮推至极近景特写，留下未解悬念。',
    directorNotes: sop.sopMarkdown.split('\n')[0] ?? '',
    sopMarkdown: sop.sopMarkdown,
    masterSopSteps: sop.masterSopSteps,
    generatedBy: 'seed',
    castDrafts,
    locationDrafts,
    propDrafts,
    beats,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// Persistence CRUD (`99_系统工程档案/episodes/<epId>/story_blueprint.json` w/ Legacy Fallback)
// ============================================================================

function getEpisodeBlueprintPath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getSystemDir(projectId), 'episodes', safeEp, 'story_blueprint.json');
}

function getLegacyEpisodeBlueprintPath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getProjectDir(projectId), 'episodes', safeEp, 'story_blueprint.json');
}

function getLegacyRootBlueprintMirrorPath(projectId: string): string {
  return path.join(projectStore.getProjectDir(projectId), 'story_blueprint.json');
}

export async function getStoryBlueprint(
  projectId: string,
  episodeId?: string,
): Promise<StoryBlueprint> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const safeEp = projectStore.sanitizeSlug(episodeId || project.defaultEpisodeId || 'ep01', 'ep01');
  const epPath = getEpisodeBlueprintPath(project.id, safeEp);
  const legacyEpPath = getLegacyEpisodeBlueprintPath(project.id, safeEp);
  const legacyMirrorPath = getLegacyRootBlueprintMirrorPath(project.id);

  let raw = await readJsonSafe(epPath);
  if (raw === null) {
    raw = await readJsonSafe(legacyEpPath);
  }
  if (raw === null && safeEp === project.defaultEpisodeId) {
    raw = await readJsonSafe(legacyMirrorPath);
  }

  if (raw !== null) {
    return normalizeStoryBlueprint(raw, project.id, safeEp);
  }

  const [bible, storyboard] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, safeEp),
  ]);

  const synthesized = synthesizeSeedBlueprintFromExisting({
    project,
    episodeId: safeEp,
    bible,
    storyboard,
  });

  await projectStore.writeJsonAtomic(epPath, synthesized);
  return synthesized;
}

export async function saveStoryBlueprint(
  projectId: string,
  blueprintInput: unknown,
  episodeId?: string,
): Promise<StoryBlueprint> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const rec = isRecord(blueprintInput) ? blueprintInput : {};
  const resolvedEp = projectStore.sanitizeSlug(
    episodeId || (typeof rec.episodeId === 'string' ? rec.episodeId : '') || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const normalized = normalizeStoryBlueprint(
    {
      ...rec,
      projectId: project.id,
      episodeId: resolvedEp,
      updatedAt: new Date().toISOString(),
    },
    project.id,
    resolvedEp,
  );

  const epPath = getEpisodeBlueprintPath(project.id, resolvedEp);
  await projectStore.writeJsonAtomic(epPath, normalized);
  return normalized;
}

// ============================================================================
// Generate New Plot-Driven StoryBlueprint (Ollama Optional + Instant Local)
// ============================================================================

export async function generateStoryBlueprint(
  projectId: string,
  opts: GenerateStoryBlueprintOptions,
): Promise<StoryBlueprint> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const rawPremise = opts.rawPremise.trim();
  if (!rawPremise) {
    throw new Error('Story premise is required / 请输入故事创意或剧情段落');
  }

  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  // Always build deterministic local dramaturgy blueprint first (<5ms) as rich foundation
  const localBlueprint = buildLocalDramaturgyBlueprint({
    project,
    episodeId,
    rawPremise,
    genre: opts.genre,
    tone: opts.tone,
    filmStockPrompt: opts.filmStockPrompt,
    targetDurationSec: opts.targetDurationSec,
    shotCount: opts.shotCount,
  });

  const ollama = await probeOllamaStatus();
  let finalBlueprint: StoryBlueprint = {
    ...localBlueprint,
    ollamaAvailable: ollama.available,
    ollamaModel: ollama.preferredModel,
  };

  if (opts.preferOllama !== false && ollama.available && ollama.preferredModel) {
    const llmRaw = await tryGenerateWithOllama({
      ollamaUrl: ollama.url,
      model: ollama.preferredModel,
      rawPremise,
      genre: localBlueprint.genre,
      tone: localBlueprint.tone,
      filmStockPrompt: localBlueprint.filmStockPrompt ?? DEFAULT_FILM_STOCK,
      shotCount: localBlueprint.beats.length,
    });

    if (llmRaw) {
      const merged = normalizeStoryBlueprint(
        {
          ...localBlueprint,
          ...llmRaw,
          projectId: project.id,
          episodeId,
          rawPremise,
          filmStockPrompt: localBlueprint.filmStockPrompt,
          currentPhase: 'outline',
          phaseStatuses: {
            outline: 'active',
            cast_sets: 'locked',
            beats_blocking: 'locked',
            shoot_deliver: 'locked',
          },
          generatedBy: 'local_ollama',
          ollamaAvailable: true,
          ollamaModel: ollama.preferredModel,
          castDrafts:
            Array.isArray(llmRaw.castDrafts) && llmRaw.castDrafts.length > 0
              ? llmRaw.castDrafts
              : localBlueprint.castDrafts,
          locationDrafts:
            Array.isArray(llmRaw.locationDrafts) && llmRaw.locationDrafts.length > 0
              ? llmRaw.locationDrafts
              : localBlueprint.locationDrafts,
          propDrafts:
            Array.isArray(llmRaw.propDrafts) && llmRaw.propDrafts.length > 0
              ? llmRaw.propDrafts
              : localBlueprint.propDrafts,
          beats:
            Array.isArray(llmRaw.beats) && llmRaw.beats.length > 0
              ? llmRaw.beats
              : localBlueprint.beats,
        },
        project.id,
        episodeId,
      );
      // Preserve explicit shotCount requested by the director even when local Ollama returns fewer/more beats.
      const targetShotCount = localBlueprint.beats.length;
      let alignedBeats = merged.beats;
      if (typeof opts.shotCount === 'number' && Number.isFinite(opts.shotCount)) {
        if (merged.beats.length > targetShotCount) {
          alignedBeats = merged.beats
            .slice(0, targetShotCount)
            .map((b, i) => ({ ...b, index: i + 1 }));
        } else if (merged.beats.length < targetShotCount) {
          const extra = localBlueprint.beats.slice(merged.beats.length, targetShotCount);
          alignedBeats = [...merged.beats, ...extra].map((b, i) => ({
            ...b,
            id: b.id || `beat_${String(i + 1).padStart(2, '0')}`,
            index: i + 1,
          }));
        }
      }
      const alignedMerged: StoryBlueprint = {
        ...merged,
        beats: alignedBeats,
      };
      const refreshedSop = buildMasterProducerSop({
        projectId: project.id,
        episodeId,
        aspectRatio: project.aspectRatio,
        filmStockPrompt: alignedMerged.filmStockPrompt ?? DEFAULT_FILM_STOCK,
        castDrafts: alignedMerged.castDrafts,
        locationDrafts: alignedMerged.locationDrafts,
        beatCount: alignedMerged.beats.length,
        allCompleted: false,
      });
      finalBlueprint = {
        ...alignedMerged,
        masterSopSteps: refreshedSop.masterSopSteps,
        sopMarkdown: refreshedSop.sopMarkdown,
      };
    }
  }

  if (opts.persist === false) {
    return normalizeStoryBlueprint(
      {
        ...finalBlueprint,
        projectId: project.id,
        episodeId,
        updatedAt: new Date().toISOString(),
      },
      project.id,
      episodeId,
    );
  }

  const saved = await saveStoryBlueprint(project.id, finalBlueprint, episodeId);

  if (opts.dispatchToAgentQueue) {
    const bpRelPath = `${STUDIO_DIRS.system}/episodes/${episodeId}/story_blueprint.json`;
    await projectStore.enqueueTasks(project.id, [
      {
        type: 'script_idea2drama',
        episodeId,
        aspectRatio: project.aspectRatio,
        title: `AI 联合导演深化剧情蓝图 (${episodeId})`,
        prompt: [
          `请读取并深化精修 ${project.id}/${bpRelPath}（遵循 stagecut-story-director 技能）：`,
          `原始剧情：${rawPremise}`,
          `胶片质感锚点：${saved.filmStockPrompt ?? DEFAULT_FILM_STOCK}`,
        ].join('\n'),
        referenceImages: [],
        outputRelativePath: bpRelPath,
      },
    ]);
  }

  return saved;
}

// ============================================================================
// Materialization Helpers: Bible + 180° 3D Stage + 5-Layer Veo Storyboard
// ============================================================================

export interface MaterializeBibleResult {
  bible: SeriesBible;
  invalidatedCharacterIds: string[];
  invalidatedVariantKeys: string[];
}

function isRasterAssetPath(rel?: string): boolean {
  return Boolean(rel && /\.(png|jpe?g|webp)$/i.test(rel.trim()));
}

function normalizeAppearanceSpec(raw?: string): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function archiveAssetCandidate(
  existingList: MediaCandidate[] | undefined,
  relPath: string,
  notes: string,
): MediaCandidate[] {
  const base = existingList ? [...existingList] : [];
  if (base.some((c) => c.path === relPath)) {
    return base;
  }
  base.push({
    id: `hist_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    path: relPath,
    source: 'agent',
    createdAt: new Date().toISOString(),
    notes,
  });
  return base;
}

export async function materializeBibleFromBlueprintWithMeta(
  projectId: string,
  blueprint: StoryBlueprint,
): Promise<MaterializeBibleResult> {
  const projectDir = projectStore.getProjectDir(projectId);
  const existingBible = await projectStore.getBible(projectId);

  await projectStore.ensureProjectDirectoryTree(projectId);

  const invalidatedCharacterIds: string[] = [];
  const invalidatedVariantKeys: string[] = [];

  const materializedChars: CharacterAsset[] = [];
  for (let idx = 0; idx < blueprint.castDrafts.length; idx += 1) {
    const draft = blueprint.castDrafts[idx]!;
    const cleanDraftName = cleanDisplayCharName(draft.name);
    const existing =
      existingBible.characters.find((c) => c.id === draft.id) ??
      existingBible.characters.find(
        (c) => cleanDisplayCharName(c.name) === cleanDraftName || c.name === draft.name,
      );

    const charId = existing?.id ?? draft.id;
    const boneChanged = Boolean(
      existing &&
        normalizeAppearanceSpec(draft.boneStructurePrompt).length > 0 &&
        normalizeAppearanceSpec(existing.boneStructurePrompt) !==
          normalizeAppearanceSpec(draft.boneStructurePrompt),
    );

    let masterCandidates = existing?.masterCandidates ? [...existing.masterCandidates] : undefined;
    let masterImage = existing?.masterImage;
    if (boneChanged && masterImage && isRasterAssetPath(masterImage)) {
      masterCandidates = archiveAssetCandidate(
        masterCandidates,
        masterImage,
        '历史定妆母版（角色骨相已更新）',
      );
      masterImage = undefined;
      invalidatedCharacterIds.push(charId);
    }
    if (!masterImage || !(await pathExists(path.join(projectDir, ...masterImage.split('/'))))) {
      const relMaster = `${STUDIO_DIRS.mastersCharacters}/${projectStore.sanitizeSlug(charId, `char_${idx + 1}`)}_master.svg`;
      await fs.writeFile(
        path.join(projectDir, ...relMaster.split('/')),
        buildCharacterMasterSvg({ ...draft, id: charId }),
        'utf8',
      );
      masterImage = relMaster;
    }

    const variants: CharacterVariant[] = [];
    for (let vIdx = 0; vIdx < draft.wardrobeVariants.length; vIdx += 1) {
      const vDraft = draft.wardrobeVariants[vIdx]!;
      const existingVar =
        existing?.variants.find((ev) => ev.id === vDraft.id) ??
        existing?.variants.find((ev) => ev.name === vDraft.name);
      const varId = existingVar?.id ?? vDraft.id;
      const wardrobeChanged = Boolean(
        existingVar &&
          normalizeAppearanceSpec(vDraft.wardrobePrompt).length > 0 &&
          normalizeAppearanceSpec(existingVar.wardrobePrompt) !==
            normalizeAppearanceSpec(vDraft.wardrobePrompt),
      );
      let gridCandidates = existingVar?.gridCandidates ? [...existingVar.gridCandidates] : undefined;
      let gridImage2x2 = existingVar?.gridImage2x2;
      let variantStatus: CharacterVariant['status'] = existingVar?.status ?? 'ready';
      if ((boneChanged || wardrobeChanged) && gridImage2x2 && isRasterAssetPath(gridImage2x2)) {
        gridCandidates = archiveAssetCandidate(
          gridCandidates,
          gridImage2x2,
          '历史四视图造型（角色外貌或服装已更新）',
        );
        gridImage2x2 = undefined;
        variantStatus = 'draft';
        invalidatedVariantKeys.push(`${charId}::${varId}`);
      }
      if (
        !gridImage2x2 ||
        !(await pathExists(path.join(projectDir, ...gridImage2x2.split('/'))))
      ) {
        const relGrid = `${STUDIO_DIRS.mastersCharacters}/${projectStore.sanitizeSlug(charId, `char_${idx + 1}`)}_${projectStore.sanitizeSlug(varId, `v${vIdx + 1}`)}_2x2.svg`;
        await fs.writeFile(
          path.join(projectDir, ...relGrid.split('/')),
          buildTurnaround2x2Svg({
            charName: draft.name,
            variantName: vDraft.name,
            primaryColor: draft.mannequinColor || MANNEQUIN_COLORS[idx % MANNEQUIN_COLORS.length]!,
            heightCm: draft.heightCm,
          }),
          'utf8',
        );
        gridImage2x2 = relGrid;
      }

      variants.push({
        id: varId,
        name: vDraft.name,
        wardrobePrompt: vDraft.wardrobePrompt,
        gridImage2x2,
        gridCandidates,
        status: variantStatus,
      });
    }

    // Sync draft ID back if matched existing character ID
    draft.id = charId;

    materializedChars.push({
      id: charId,
      name: draft.name,
      role: draft.role,
      boneStructurePrompt: draft.boneStructurePrompt,
      mannequinColor: draft.mannequinColor || existing?.mannequinColor || '#38bdf8',
      heightCm: draft.heightCm || existing?.heightCm || 175,
      defaultVoice: draft.defaultVoice || existing?.defaultVoice || 'zh-CN-YunxiNeural',
      voiceCloneRefAudio: existing?.voiceCloneRefAudio,
      voiceClonePromptText: existing?.voiceClonePromptText,
      masterImage,
      masterCandidates,
      variants,
    });
  }

  const materializedLocs: LocationAsset[] = [];
  for (let idx = 0; idx < blueprint.locationDrafts.length; idx += 1) {
    const lDraft = blueprint.locationDrafts[idx]!;
    const existingLoc =
      existingBible.locations.find((l) => l.id === lDraft.id) ??
      existingBible.locations.find((l) => l.name === lDraft.name);
    const locId = existingLoc?.id ?? lDraft.id;
    let conceptImage = existingLoc?.conceptImage;
    if (
      !conceptImage ||
      !(await pathExists(path.join(projectDir, ...conceptImage.split('/'))))
    ) {
      const relConcept = `${STUDIO_DIRS.mastersLocations}/${projectStore.sanitizeSlug(locId, `loc_${idx + 1}`)}.svg`;
      await fs.writeFile(
        path.join(projectDir, ...relConcept.split('/')),
        buildConceptCardSvg(
          lDraft.name,
          `3D 房间: ${lDraft.roomPreset} · ${lDraft.lightingMood}`,
          lDraft.compassNotes,
          '#ec4899',
        ),
        'utf8',
      );
      conceptImage = relConcept;
    }

    lDraft.id = locId;
    const presetSpec = ROOM_PRESETS[lDraft.roomPreset];
    materializedLocs.push({
      id: locId,
      name: lDraft.name,
      roomPreset: lDraft.roomPreset,
      compassNotes: lDraft.compassNotes || presetSpec.compassSummaryZh,
      lightingMood: lDraft.lightingMood || presetSpec.lightingDefaultZh,
      environmentPrompt:
        existingLoc?.environmentPrompt ??
        `${presetSpec.nameEn}, ${presetSpec.lightingDefaultEn}, ${lDraft.dramaticFunction}`,
      conceptImage,
      conceptCandidates: existingLoc?.conceptCandidates ? [...existingLoc.conceptCandidates] : undefined,
      customFixtures: existingLoc?.customFixtures,
      status: existingLoc?.status ?? 'ready',
    });
  }

  const materializedProps: PropAsset[] = [];
  for (let idx = 0; idx < blueprint.propDrafts.length; idx += 1) {
    const pDraft = blueprint.propDrafts[idx]!;
    const existingProp =
      existingBible.props.find((p) => p.id === pDraft.id) ??
      existingBible.props.find((p) => p.name === pDraft.name);
    const propId = existingProp?.id ?? pDraft.id;
    let referenceImage = existingProp?.referenceImage;
    if (
      !referenceImage ||
      !(await pathExists(path.join(projectDir, ...referenceImage.split('/'))))
    ) {
      const relProp = `${STUDIO_DIRS.mastersProps}/${projectStore.sanitizeSlug(propId, `prop_${idx + 1}`)}.svg`;
      await fs.writeFile(
        path.join(projectDir, ...relProp.split('/')),
        buildConceptCardSvg(
          pDraft.name,
          `关键道具 (${pDraft.category})`,
          pDraft.storySignificance || pDraft.anchorPrompt,
          '#22d3ee',
        ),
        'utf8',
      );
      referenceImage = relProp;
    }

    pDraft.id = propId;
    materializedProps.push({
      id: propId,
      name: pDraft.name,
      category: pDraft.category,
      anchorPrompt: pDraft.anchorPrompt,
      referenceImage,
      refCandidates: existingProp?.refCandidates ? [...existingProp.refCandidates] : undefined,
      ownerCharacterId: existingProp?.ownerCharacterId ?? materializedChars[0]?.id,
      status: existingProp?.status ?? 'ready',
    });
  }

  const savedBible = await projectStore.saveBible(projectId, {
    schemaVersion: SCHEMA_VERSION,
    characters: materializedChars,
    locations: materializedLocs,
    props: materializedProps,
  });

  return {
    bible: savedBible,
    invalidatedCharacterIds,
    invalidatedVariantKeys,
  };
}

async function materializeBibleFromBlueprint(
  projectId: string,
  blueprint: StoryBlueprint,
): Promise<SeriesBible> {
  const res = await materializeBibleFromBlueprintWithMeta(projectId, blueprint);
  return res.bible;
}

function computeRoomActorPlacement(
  roomPreset: RoomPresetId,
  characters: CharacterAsset[],
): StageActorState[] {
  const leadA = characters[0];
  const leadB = characters[1];
  if (!leadA) return [];

  const placementByPreset: Record<
    RoomPresetId,
    {
      posA: [number, number, number];
      yawA: number;
      poseA: MannequinPoseId;
      posB: [number, number, number];
      yawB: number;
      poseB: MannequinPoseId;
    }
  > = {
    neon_cafe_booth: {
      posA: [-1.2, 0, -0.55],
      yawA: 0,
      poseA: 'sitting_upright',
      posB: [-1.2, 0, 0.95],
      yawB: 180,
      poseB: 'sitting_upright',
    },
    interrogation_room: {
      posA: [-1.15, 0, 0],
      yawA: 90,
      poseA: 'sitting_upright',
      posB: [1.15, 0, 0],
      yawB: -90,
      poseB: 'sitting_slumped',
    },
    executive_office: {
      posA: [-0.95, 0, -0.8],
      yawA: 90,
      poseA: 'standing_confident',
      posB: [0.95, 0, -0.8],
      yawB: -90,
      poseB: 'standing_neutral',
    },
    rainy_bedroom: {
      posA: [-0.9, 0, 0.3],
      yawA: 90,
      poseA: 'standing_neutral',
      posB: [0.9, 0, 0.3],
      yawB: -90,
      poseB: 'defensive_step_back',
    },
    alleyway_corner: {
      posA: [-0.95, 0, 0.25],
      yawA: 90,
      poseA: 'walking_stride',
      posB: [0.95, 0, -0.15],
      yawB: -90,
      poseB: 'looking_over_shoulder',
    },
  };

  const spec = placementByPreset[roomPreset];
  const actors: StageActorState[] = [
    {
      characterId: leadA.id,
      variantId: leadA.variants[0]?.id,
      label: leadA.name,
      color: leadA.mannequinColor,
      heightCm: leadA.heightCm,
      position: spec.posA,
      bodyYawDeg: spec.yawA,
      pose: spec.poseA,
      headYawDeg: 0,
      headPitchDeg: 0,
      lookAtTarget: leadB ? [spec.posB[0], 1.25, spec.posB[2]] : [0, 1.3, 0],
    },
  ];

  if (leadB) {
    actors.push({
      characterId: leadB.id,
      variantId: leadB.variants[0]?.id,
      label: leadB.name,
      color: leadB.mannequinColor,
      heightCm: leadB.heightCm,
      position: spec.posB,
      bodyYawDeg: spec.yawB,
      pose: spec.poseB,
      headYawDeg: 0,
      headPitchDeg: 0,
      lookAtTarget: [spec.posA[0], 1.25, spec.posA[2]],
    });
  }

  for (let i = 2; i < characters.length; i += 1) {
    const extra = characters[i]!;
    actors.push({
      characterId: extra.id,
      variantId: extra.variants[0]?.id,
      label: extra.name,
      color: extra.mannequinColor,
      heightCm: extra.heightCm,
      position: [1.8, 0, 1.2 + (i - 2) * 0.7],
      bodyYawDeg: -135,
      pose: 'standing_neutral',
      headYawDeg: 0,
      headPitchDeg: 0,
    });
  }

  return actors;
}

function solveCameraRigsForBeat(params: {
  beat: StoryBeatItem;
  shotId: string;
  rig180: ReturnType<typeof compute180DegreeRig>;
  actors: StageActorState[];
}): { cameraRigA: StageCameraRig; cameraRigB?: StageCameraRig } {
  const { beat, shotId, rig180, actors } = params;
  const actorA = actors[0];
  const actorB = actors[1] ?? actors[0];

  let baseA: StageCameraRig;
  if (beat.cameraPreset === 'master') {
    baseA = {
      ...rig180.master,
      id: `${shotId}_cam_a`,
      focalLengthMm: beat.focalLengthMm,
    };
  } else if (beat.cameraPreset === 'ots_a') {
    baseA = {
      ...rig180.otsA,
      id: `${shotId}_cam_a`,
      focalLengthMm: beat.focalLengthMm,
    };
  } else if (beat.cameraPreset === 'ots_b') {
    baseA = {
      ...rig180.otsB,
      id: `${shotId}_cam_a`,
      focalLengthMm: beat.focalLengthMm,
    };
  } else if (beat.cameraPreset === 'closeup_a' && actorA) {
    const eyeY = Number(((actorA.heightCm / 100) * 0.82).toFixed(3));
    baseA = {
      id: `${shotId}_cam_a`,
      name: `CU ${beat.focalLengthMm}mm 主角特写`,
      preset: 'closeup_a',
      focalLengthMm: beat.focalLengthMm,
      position: [
        Number((actorA.position[0] + rig180.safeNormal[0] * 1.15).toFixed(3)),
        eyeY,
        Number((actorA.position[2] + rig180.safeNormal[2] * 1.15).toFixed(3)),
      ],
      target: [actorA.position[0], eyeY - 0.04, actorA.position[2]],
    };
  } else if (actorB) {
    const eyeY = Number(((actorB.heightCm / 100) * 0.76).toFixed(3));
    baseA = {
      id: `${shotId}_cam_a`,
      name: `CU ${beat.focalLengthMm}mm 细节/反应特写`,
      preset: beat.cameraPreset,
      focalLengthMm: beat.focalLengthMm,
      position: [
        Number((rig180.midpoint[0] + rig180.safeNormal[0] * 1.18).toFixed(3)),
        eyeY,
        Number((rig180.midpoint[2] + rig180.safeNormal[2] * 1.18).toFixed(3)),
      ],
      target: [rig180.midpoint[0], Math.max(0.78, eyeY - 0.28), rig180.midpoint[2]],
    };
  } else {
    baseA = {
      ...rig180.master,
      id: `${shotId}_cam_a`,
      preset: beat.cameraPreset,
      focalLengthMm: beat.focalLengthMm,
    };
  }

  if (beat.interpolationMode !== 'start_end') {
    return { cameraRigA: baseA };
  }

  const cameraRigB: StageCameraRig = {
    ...baseA,
    id: `${shotId}_cam_b`,
    name: `${baseA.name} ➔ 推轨落幅 (Frame B)`,
    focalLengthMm: beat.focalLengthMm === 35 ? 50 : 85,
    position: [
      Number(((baseA.position[0] + baseA.target[0]) * 0.56).toFixed(3)),
      Number((baseA.position[1] + 0.02).toFixed(3)),
      Number(((baseA.position[2] + baseA.target[2]) * 0.56).toFixed(3)),
    ],
    target: baseA.target,
  };

  return { cameraRigA: baseA, cameraRigB };
}

export function buildStructuredVeoPrompt(params: {
  aspectRatio: AspectRatio;
  filmStockPrompt: string;
  beat: StoryBeatItem;
  characters: CharacterAsset[];
  variantMap: Record<string, string>;
  location: LocationAsset;
  props: PropAsset[];
}): string {
  const { aspectRatio, filmStockPrompt, beat, characters, variantMap, location, props } = params;
  const presetSpec = ROOM_PRESETS[location.roomPreset];

  const charAnchors = characters
    .map((c) => {
      const activeVar = c.variants.find((v) => v.id === variantMap[c.id]) ?? c.variants[0];
      return `${c.name} (${c.boneStructurePrompt}; wearing ${activeVar?.wardrobePrompt ?? 'signature outfit'})`;
    })
    .join(' and ');

  const propAnchors =
    props.length > 0
      ? ` Key props in frame: ${props.map((p) => `${p.name} (${p.anchorPrompt})`).join('; ')}.`
      : '';

  const trajectoryDesc =
    beat.interpolationMode === 'start_end'
      ? `continuous smooth A->B camera push-in along locked 180-degree ${beat.cameraPreset} axis (${beat.blockingSuggestion})`
      : `locked 180-degree ${beat.cameraPreset} cinema framing with subtle organic breathing (${beat.blockingSuggestion})`;

  return [
    `[Optical Lens & Film Stock: ${beat.focalLengthMm}mm cinema prime ${beat.shotSize}, ${aspectRatio} 24fps, ${filmStockPrompt}]`,
    `[Camera Trajectory: ${trajectoryDesc}]`,
    `[Subject & Continuity Anchors: ${charAnchors}.${propAnchors}]`,
    `[Compass Environment & Lighting: ${presetSpec.nameEn} (${presetSpec.compassSummaryEn}), ${presetSpec.lightingDefaultEn}]`,
    `[Motion & Acoustic Atmosphere: ${beat.narrativeText} ${beat.subtextAndEmotion ? `(${beat.subtextAndEmotion})` : ''}. Sound cues: ${beat.soundAndFoley || 'natural room tone and crisp Foley'}; clean cinema frame, avoid baked-in text or subtitles]`,
  ].join(' + ');
}

function buildEpisodeScreenplayMarkdown(params: {
  project: ProjectMeta;
  blueprint: StoryBlueprint;
  bible: SeriesBible;
  storyboard: Storyboard;
}): string {
  const { project, blueprint, bible, storyboard } = params;
  const charMap = new Map(bible.characters.map((c) => [c.id, c]));
  const lines: string[] = [
    `# 《${project.title}》 · 剧情导引标准拍摄脚本 (${blueprint.episodeId})`,
    ``,
    `> **工业管线规格锁**：画幅 \`${project.aspectRatio}\` · 帧率 \`24fps\` · 色彩母版 \`${blueprint.filmStockPrompt ?? DEFAULT_FILM_STOCK}\``,
    ``,
    `## 一、故事核与戏剧脊椎`,
    `- **一句话故事核 (Logline)**: ${blueprint.logline}`,
    `- **黄金前 3 秒钩子**: ${blueprint.openingHook3s}`,
    `- **核心冲突递进**: ${blueprint.coreConflict}`,
    `- **中段物理反转**: ${blueprint.midpointReversal}`,
    `- **集尾悬念卡点**: ${blueprint.endingCliffhanger}`,
    ``,
    `## 二、定妆角色与 3D 方位场景 (Series Bible)`,
    ...bible.characters.map(
      (c) => `- **${c.name}** (\`${c.id}\` · ${c.heightCm}cm · \`${c.defaultVoice}\`): ${c.boneStructurePrompt}`,
    ),
    ...bible.locations.map(
      (l) => `- **场景：${l.name}** (\`${l.roomPreset}\`): ${l.compassNotes} | 光影：${l.lightingMood}`,
    ),
    ``,
    `## 三、逐拍防跳轴分镜与台词表`,
    ``,
  ];

  for (const shot of storyboard.shots) {
    const spk = shot.speakerCharacterId ? charMap.get(shot.speakerCharacterId)?.name : undefined;
    lines.push(
      `### 拍次 #${String(shot.index).padStart(2, '0')} · ${shot.title ?? shot.id} [\`${shot.shotSize}\` · \`${shot.focalLengthMm}mm\` · \`${shot.cameraPreset}\` · \`${shot.interpolationMode}\`]`,
    );
    lines.push(`- **剧情动作**: ${shot.actionSummary}`);
    if (shot.dialogue) {
      lines.push(`- **角色台词 (${spk ?? '角色'})**: “${shot.dialogue}”`);
    }
    lines.push(`- **运镜与表演调度**: ${shot.motionDescription}`);
    lines.push(`- **Veo 3.1 提示词**: \`${shot.veoPrompt}\``);
    lines.push(``);
  }

  return `${lines.join('\n')}\n`;
}

// ============================================================================
// Step-by-Step Phase Alignment Engine (`advanceStoryPhase`)
// ============================================================================

export async function advanceStoryPhase(
  projectId: string,
  opts: AdvanceStoryPhaseOptions,
): Promise<AdvanceStoryPhaseResult> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  const currentBlueprint = opts.blueprint
    ? normalizeStoryBlueprint(opts.blueprint, project.id, episodeId)
    : await getStoryBlueprint(project.id, episodeId);

  const markStepsCompletedForPhases = (phases: readonly StoryPhaseId[]): void => {
    if (!currentBlueprint.masterSopSteps) return;
    const phaseSet = new Set(phases);
    currentBlueprint.masterSopSteps = currentBlueprint.masterSopSteps.map((step) =>
      phaseSet.has(step.phase) ? { ...step, completed: true } : step,
    );
  };

  let bible = await projectStore.getBible(project.id);
  let storyboard = await projectStore.getStoryboard(project.id, episodeId);
  let stageLayout = await projectStore.getStageLayout(project.id, episodeId, 'sc01');

  if (opts.approvePhase === 'outline') {
    await projectStore.updateProject(project.id, {
      synopsis: currentBlueprint.logline || project.synopsis,
      stylePrompt: currentBlueprint.filmStockPrompt || project.stylePrompt,
    });
    currentBlueprint.phaseStatuses.outline = 'approved';
    if (currentBlueprint.phaseStatuses.cast_sets === 'locked') {
      currentBlueprint.phaseStatuses.cast_sets = 'active';
    }
    currentBlueprint.currentPhase = 'cast_sets';
    markStepsCompletedForPhases(['outline']);
  } else if (opts.approvePhase === 'cast_sets') {
    bible = await materializeBibleFromBlueprint(project.id, currentBlueprint);
    currentBlueprint.phaseStatuses.outline = 'approved';
    currentBlueprint.phaseStatuses.cast_sets = 'approved';
    if (currentBlueprint.phaseStatuses.beats_blocking === 'locked') {
      currentBlueprint.phaseStatuses.beats_blocking = 'active';
    }
    currentBlueprint.currentPhase = 'beats_blocking';
    markStepsCompletedForPhases(['outline', 'cast_sets']);
  } else if (opts.approvePhase === 'beats_blocking' || opts.approvePhase === 'shoot_deliver') {
    // Ensure Bible assets exist & match cast/location/prop drafts
    if (currentBlueprint.castDrafts.length > 0 || currentBlueprint.locationDrafts.length > 0) {
      bible = await materializeBibleFromBlueprint(project.id, currentBlueprint);
    }

    const primaryLoc =
      bible.locations.find((l) => l.id === currentBlueprint.locationDrafts[0]?.id) ??
      bible.locations[0] ?? {
        id: 'loc_main',
        name: ROOM_PRESETS.neon_cafe_booth.nameZh,
        roomPreset: 'neon_cafe_booth' as RoomPresetId,
        compassNotes: ROOM_PRESETS.neon_cafe_booth.compassSummaryZh,
        lightingMood: ROOM_PRESETS.neon_cafe_booth.lightingDefaultZh,
        status: 'ready' as const,
      };

    // Solve 180°-safe 3D Stage Layout (`sc01`)
    const actors = computeRoomActorPlacement(primaryLoc.roomPreset, bible.characters);
    const actorA = actors[0] ?? { position: [-1, 0, 0] as [number, number, number], heightCm: 178 };
    const actorB = actors[1] ?? { position: [1, 0, 0] as [number, number, number], heightCm: 168 };
    const rig180 = compute180DegreeRig(actorA, actorB, 1, { roomPreset: primaryLoc.roomPreset, aspectRatio: project.aspectRatio });

    stageLayout = await projectStore.saveStageLayout(project.id, episodeId, 'sc01', {
      schemaVersion: SCHEMA_VERSION,
      sceneId: 'sc01',
      roomPreset: primaryLoc.roomPreset,
      safeSideSign: 1,
      actors,
      fixtures: ROOM_PRESETS[primaryLoc.roomPreset].fixtures,
      cameras: rig180.cameras,
    });

    // Materialize/sync Storyboard shots from StoryBeatItems while preserving existing renders
    const existingShotsById = new Map(storyboard.shots.map((s) => [s.id, s]));
    const scenes: SceneItem[] = [
      {
        id: 'sc01',
        index: 1,
        title: currentBlueprint.beats[0]?.sceneTitle || `第一场 · ${primaryLoc.name}`,
        locationId: primaryLoc.id,
        timeOfDay: /清晨|午后|阳光|白天/.test(currentBlueprint.rawPremise)
          ? '日 / Day'
          : '雨夜 / Night',
        summary: currentBlueprint.logline || currentBlueprint.rawPremise.slice(0, 120),
      },
    ];

    const filmStock = currentBlueprint.filmStockPrompt ?? DEFAULT_FILM_STOCK;
    const beatKindTitleZh: Record<StoryBeatKind, string> = {
      opening_hook: '黄金3秒钩子',
      escalation: '冲突递进',
      turn: '物理反转',
      climax: '情绪峰值特写',
      cliffhanger: '集尾悬念卡点',
    };

    const projectDir = projectStore.getProjectDir(project.id);
    const existsRelativeMedia = async (rel?: string): Promise<string | undefined> => {
      if (!rel || !rel.trim()) return undefined;
      const ok = await pathExists(path.join(projectDir, ...rel.split('/')));
      return ok ? rel : undefined;
    };

    const nextShots: ShotItem[] = [];
    for (let idx = 0; idx < currentBlueprint.beats.length; idx += 1) {
      const beat = currentBlueprint.beats[idx]!;
      const hadExplicitLink = Boolean(beat.linkedShotId);
      const shotId = beat.linkedShotId || `shot_${String(idx + 1).padStart(2, '0')}`;
      const prevShot = hadExplicitLink ? existingShotsById.get(shotId) : undefined;

      const matchedChars = bible.characters.filter((c) => beat.characterDraftIds.includes(c.id));
      const shotChars = matchedChars.length > 0 ? matchedChars : bible.characters.slice(0, 2);

      const useConflictVariant =
        beat.beatType === 'climax' ||
        beat.beatType === 'cliffhanger' ||
        /打翻|泼|旧疤|疤|湿|血|伤/.test(`${beat.narrativeText} ${beat.dialogue}`);

      const variantMap: Record<string, string> = {};
      if (prevShot) {
        for (const c of shotChars) {
          if (prevShot.variantMap[c.id]) {
            variantMap[c.id] = prevShot.variantMap[c.id]!;
          }
        }
      }
      for (const c of shotChars) {
        if (!variantMap[c.id]) {
          const chosenVar =
            useConflictVariant && c.variants[1] ? c.variants[1] : c.variants[0];
          if (chosenVar) {
            variantMap[c.id] = chosenVar.id;
          }
        }
      }

      const speakerChar = beat.speakerName
        ? bible.characters.find((c) => {
            const cleanC = cleanDisplayCharName(c.name);
            const cleanSpk = cleanDisplayCharName(beat.speakerName ?? '');
            return cleanC === cleanSpk || c.name.includes(cleanSpk) || cleanSpk.includes(cleanC);
          })
        : undefined;

      const rigs = solveCameraRigsForBeat({
        beat,
        shotId,
        rig180,
        actors,
      });

      const veoPrompt = buildStructuredVeoPrompt({
        aspectRatio: project.aspectRatio,
        filmStockPrompt: filmStock,
        beat,
        characters: shotChars,
        variantMap,
        location: primaryLoc,
        props: bible.props,
      });

      // Validate reused media candidates & audio tracks on disk so stale/deleted files never 404
      const validKfA: ShotItem['keyframeACandidates'] = [];
      for (const cand of prevShot?.keyframeACandidates ?? []) {
        if (await existsRelativeMedia(cand.path)) {
          validKfA.push(cand);
        }
      }
      const validKfB: ShotItem['keyframeBCandidates'] = [];
      for (const cand of prevShot?.keyframeBCandidates ?? []) {
        if (await existsRelativeMedia(cand.path)) {
          validKfB.push(cand);
        }
      }
      const validVideos: ShotItem['videoCandidates'] = [];
      for (const vid of prevShot?.videoCandidates ?? []) {
        if (await existsRelativeMedia(vid.path)) {
          validVideos.push(vid);
        }
      }

      const [blockoutAPath, blockoutBPath, dlgTtsPath, vocalsPath, ambiencePath, sfxPath] =
        await Promise.all([
          existsRelativeMedia(prevShot?.blockoutAPath),
          existsRelativeMedia(prevShot?.blockoutBPath),
          existsRelativeMedia(prevShot?.audioTracks.dialogueTtsPath),
          existsRelativeMedia(prevShot?.audioTracks.vocalsStemPath),
          existsRelativeMedia(prevShot?.audioTracks.ambienceStemPath),
          existsRelativeMedia(prevShot?.audioTracks.sfxPath),
        ]);

      const activeKeyframeAId =
        prevShot?.activeKeyframeAId && validKfA.some((c) => c.id === prevShot.activeKeyframeAId)
          ? prevShot.activeKeyframeAId
          : validKfA[0]?.id;
      const activeKeyframeBId =
        prevShot?.activeKeyframeBId && validKfB.some((c) => c.id === prevShot.activeKeyframeBId)
          ? prevShot.activeKeyframeBId
          : validKfB[0]?.id;
      const activeVideoId =
        prevShot?.activeVideoId && validVideos.some((v) => v.id === prevShot.activeVideoId)
          ? prevShot.activeVideoId
          : validVideos[0]?.id;

      const audioTracks: ShotItem['audioTracks'] = {
        dialogueTtsPath: dlgTtsPath,
        dialogueDurationSec: dlgTtsPath ? prevShot?.audioTracks.dialogueDurationSec : undefined,
        dialogueEngine: dlgTtsPath ? prevShot?.audioTracks.dialogueEngine : undefined,
        vocalsStemPath: vocalsPath,
        ambienceStemPath: ambiencePath,
        ambienceGainDb: prevShot?.audioTracks.ambienceGainDb ?? -6,
        sfxPath,
        stemMode: vocalsPath || ambiencePath ? prevShot?.audioTracks.stemMode : undefined,
      };

      const computedStatus: ShotItem['status'] = !prevShot
        ? 'planned'
        : prevShot.status === 'approved' && validVideos.length > 0
          ? 'approved'
          : validVideos.length > 0
            ? 'video_ready'
            : validKfA.length > 0
              ? 'keyframe_ready'
              : blockoutAPath
                ? 'blockout_ready'
                : 'planned';

      beat.linkedShotId = shotId;
      beat.needsSync = false;

      nextShots.push({
        id: shotId,
        sceneId: 'sc01',
        index: idx + 1,
        title: `${beatKindTitleZh[beat.beatType]} · ${beat.shotSize} ${beat.focalLengthMm}mm`,
        shotSize: beat.shotSize,
        focalLengthMm: beat.focalLengthMm,
        cameraPreset: beat.cameraPreset,
        interpolationMode: beat.interpolationMode,
        durationSec: beat.durationSec,
        trimInSec: prevShot?.trimInSec,
        trimOutSec: prevShot?.trimOutSec,
        characterIds: shotChars.map((c) => c.id),
        variantMap,
        locationId: primaryLoc.id,
        propIds: bible.props.map((p) => p.id),
        actionSummary: beat.narrativeText,
        motionDescription: [beat.blockingSuggestion, beat.subtextAndEmotion]
          .filter(Boolean)
          .join(' · '),
        speakerCharacterId: speakerChar?.id,
        dialogue: beat.dialogue,
        veoPrompt,
        negativePrompt:
          prevShot?.negativePrompt ??
          'subtitles, baked-in text, watermark, face drift, costume change, 180-degree axis jump',
        cameraRigA: rigs.cameraRigA,
        cameraRigB: rigs.cameraRigB,
        blockoutAPath,
        blockoutBPath,
        keyframeACandidates: validKfA,
        keyframeBCandidates: validKfB,
        activeKeyframeAId,
        activeKeyframeBId,
        videoCandidates: validVideos,
        activeVideoId,
        audioTracks,
        continuityAudit: prevShot?.continuityAudit,
        status: computedStatus,
      });
    }

    storyboard = await projectStore.saveStoryboard(project.id, episodeId, {
      schemaVersion: SCHEMA_VERSION,
      episodeId,
      title: `第 1 集 · ${project.title}`,
      scenes,
      shots: nextShots,
    });

    // Write formatted screenplay `01_剧本与导演讲义/<epId>_分场剧本.md`
    const scriptMdPath = path.join(
      projectStore.getProjectDir(project.id),
      STUDIO_DIRS.scripts,
      `${episodeId}_分场剧本.md`,
    );
    await projectStore.ensureDirSafe(path.dirname(scriptMdPath));
    await fs.writeFile(
      scriptMdPath,
      buildEpisodeScreenplayMarkdown({
        project,
        blueprint: currentBlueprint,
        bible,
        storyboard,
      }),
      'utf8',
    );

    currentBlueprint.phaseStatuses.outline = 'approved';
    currentBlueprint.phaseStatuses.cast_sets = 'approved';
    currentBlueprint.phaseStatuses.beats_blocking = 'approved';
    if (opts.approvePhase === 'shoot_deliver') {
      currentBlueprint.phaseStatuses.shoot_deliver = 'approved';
      markStepsCompletedForPhases(['outline', 'cast_sets', 'beats_blocking', 'shoot_deliver']);
    } else {
      if (currentBlueprint.phaseStatuses.shoot_deliver === 'locked') {
        currentBlueprint.phaseStatuses.shoot_deliver = 'active';
      }
      markStepsCompletedForPhases(['outline', 'cast_sets', 'beats_blocking']);
    }
    currentBlueprint.currentPhase = 'shoot_deliver';
  }

  const savedBlueprint = await saveStoryBlueprint(project.id, currentBlueprint, episodeId);
  return {
    blueprint: savedBlueprint,
    bible,
    storyboard,
    stageLayout,
  };
}

// ============================================================================
// Single-Beat Live Sync (`syncStoryBeat`)
// ============================================================================

export async function syncStoryBeat(
  projectId: string,
  opts: SyncStoryBeatOptions,
): Promise<SyncStoryBeatResult> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  const blueprint = await getStoryBlueprint(project.id, episodeId);
  const beatIdx = blueprint.beats.findIndex((b) => b.id === opts.beatId);
  if (beatIdx < 0) {
    throw new Error(`Beat not found: ${opts.beatId}`);
  }

  const existingBeat = blueprint.beats[beatIdx]!;
  const patch = opts.beatPatch ?? {};
  const mergedBeat: StoryBeatItem = {
    ...existingBeat,
    ...patch,
    id: existingBeat.id,
    index: typeof patch.index === 'number' ? patch.index : existingBeat.index,
    focalLengthMm: isFocalLengthMm(patch.focalLengthMm)
      ? patch.focalLengthMm
      : existingBeat.focalLengthMm,
    needsSync: false,
  };

  const [bible, storyboard, stageLayout] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    projectStore.getStageLayout(project.id, episodeId, 'sc01'),
  ]);

  const targetShotId =
    mergedBeat.linkedShotId || `shot_${String(beatIdx + 1).padStart(2, '0')}`;
  mergedBeat.linkedShotId = targetShotId;
  blueprint.beats[beatIdx] = mergedBeat;

  const actorA = stageLayout.actors[0] ?? {
    position: [-1.1, 0, 0] as [number, number, number],
    heightCm: 178,
  };
  const actorB = stageLayout.actors[1] ?? {
    position: [1.1, 0, 0] as [number, number, number],
    heightCm: 168,
  };
  const rig180 = compute180DegreeRig(actorA, actorB, stageLayout.safeSideSign, { ...stageLayout, aspectRatio: project.aspectRatio });
  const rigs = solveCameraRigsForBeat({
    beat: mergedBeat,
    shotId: targetShotId,
    rig180,
    actors: stageLayout.actors,
  });

  const speakerChar = mergedBeat.speakerName
    ? bible.characters.find((c) => {
        const cleanC = cleanDisplayCharName(c.name);
        const cleanSpk = cleanDisplayCharName(mergedBeat.speakerName ?? '');
        return cleanC === cleanSpk || c.name.includes(cleanSpk) || cleanSpk.includes(cleanC);
      })
    : undefined;

  const primaryLoc =
    bible.locations.find((l) => l.id === mergedBeat.locationDraftId) ??
    bible.locations[0] ?? {
      id: 'loc_main',
      name: ROOM_PRESETS.neon_cafe_booth.nameZh,
      roomPreset: 'neon_cafe_booth' as RoomPresetId,
      compassNotes: ROOM_PRESETS.neon_cafe_booth.compassSummaryZh,
      lightingMood: ROOM_PRESETS.neon_cafe_booth.lightingDefaultZh,
    };

  const shotIdx = storyboard.shots.findIndex((s) => s.id === targetShotId);
  if (shotIdx >= 0) {
    const prev = storyboard.shots[shotIdx]!;
    const shotChars = bible.characters.filter((c) => prev.characterIds.includes(c.id));
    const veoPrompt = buildStructuredVeoPrompt({
      aspectRatio: project.aspectRatio,
      filmStockPrompt: blueprint.filmStockPrompt ?? DEFAULT_FILM_STOCK,
      beat: mergedBeat,
      characters: shotChars.length > 0 ? shotChars : bible.characters.slice(0, 2),
      variantMap: prev.variantMap,
      location: primaryLoc,
      props: bible.props,
    });

    storyboard.shots[shotIdx] = {
      ...prev,
      shotSize: mergedBeat.shotSize,
      focalLengthMm: mergedBeat.focalLengthMm,
      cameraPreset: mergedBeat.cameraPreset,
      interpolationMode: mergedBeat.interpolationMode,
      durationSec: mergedBeat.durationSec,
      actionSummary: mergedBeat.narrativeText,
      motionDescription: [mergedBeat.blockingSuggestion, mergedBeat.subtextAndEmotion]
        .filter(Boolean)
        .join(' · '),
      speakerCharacterId: speakerChar?.id ?? prev.speakerCharacterId,
      dialogue: mergedBeat.dialogue,
      cameraRigA: rigs.cameraRigA,
      cameraRigB: rigs.cameraRigB,
      veoPrompt,
    };
  } else {
    const shotChars = bible.characters.slice(0, 2);
    const variantMap: Record<string, string> = {};
    for (const c of shotChars) {
      if (c.variants[0]) variantMap[c.id] = c.variants[0].id;
    }
    const veoPrompt = buildStructuredVeoPrompt({
      aspectRatio: project.aspectRatio,
      filmStockPrompt: blueprint.filmStockPrompt ?? DEFAULT_FILM_STOCK,
      beat: mergedBeat,
      characters: shotChars,
      variantMap,
      location: primaryLoc,
      props: bible.props,
    });

    storyboard.shots.push({
      id: targetShotId,
      sceneId: storyboard.scenes[0]?.id ?? 'sc01',
      index: storyboard.shots.length + 1,
      title: `拍次 #${mergedBeat.index} · ${mergedBeat.shotSize} ${mergedBeat.focalLengthMm}mm`,
      shotSize: mergedBeat.shotSize,
      focalLengthMm: mergedBeat.focalLengthMm,
      cameraPreset: mergedBeat.cameraPreset,
      interpolationMode: mergedBeat.interpolationMode,
      durationSec: mergedBeat.durationSec,
      characterIds: shotChars.map((c) => c.id),
      variantMap,
      locationId: primaryLoc.id,
      propIds: bible.props.map((p) => p.id),
      actionSummary: mergedBeat.narrativeText,
      motionDescription: [mergedBeat.blockingSuggestion, mergedBeat.subtextAndEmotion]
        .filter(Boolean)
        .join(' · '),
      speakerCharacterId: speakerChar?.id,
      dialogue: mergedBeat.dialogue,
      veoPrompt,
      cameraRigA: rigs.cameraRigA,
      cameraRigB: rigs.cameraRigB,
      keyframeACandidates: [],
      keyframeBCandidates: [],
      videoCandidates: [],
      audioTracks: { ambienceGainDb: -6 },
      status: 'planned',
    });
  }

  const [savedBlueprint, savedStoryboard] = await Promise.all([
    saveStoryBlueprint(project.id, blueprint, episodeId),
    projectStore.saveStoryboard(project.id, episodeId, storyboard),
  ]);

  return {
    blueprint: savedBlueprint,
    storyboard: savedStoryboard,
  };
}

// ============================================================================
// Gemini Web (`gemini.google.com`) Markdown / JSON Smart Importer
// ============================================================================

function parseMarkdownSopSteps(markdown: string): MasterSopStep[] {
  const steps: MasterSopStep[] = [];
  const stepRegex =
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*(\d+)|第\s*(\d+)\s*步)\s*[：:.\-—]?\s*([^\n*]+)(?:\*\*)?\n([\s\S]*?)(?=(?:\n\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*\d+|第\s*\d+\s*步)\b)|$)/gi;

  for (const match of markdown.matchAll(stepRegex)) {
    const num = Number.parseInt(match[1] || match[2] || '0', 10) || steps.length + 1;
    const rawTitle = (match[3] ?? '').replace(/\*+/g, '').trim();
    const body = (match[4] ?? '').trim();

    const phase: StoryPhaseId =
      num <= 3
        ? 'outline'
        : num <= 6
          ? 'cast_sets'
          : num <= 9
            ? 'beats_blocking'
            : 'shoot_deliver';

    // Extract optional 3-column Markdown table rows if present inside this step
    const tableLines = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('|') && l.endsWith('|') && !/^\|[\s:|-]+\|$/.test(l));

    let specRows: StorySopSpecRow[] | undefined;
    if (tableLines.length >= 2) {
      specRows = tableLines.slice(1).map((row) => {
        const cols = row
          .split('|')
          .slice(1, -1)
          .map((c) => c.replace(/`/g, '').trim());
        return {
          folderOrKey: cols[0] ?? '',
          purpose: cols[1] ?? '',
          namingExample: cols[2] ?? '',
        };
      });
    }

    const proseLines = body
      .split('\n')
      .filter((l) => !l.trim().startsWith('|') && !l.trim().startsWith('```'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    const cleanTitle = rawTitle
      .replace(/^(?:Step\s*\d+|第\s*\d+\s*步)\s*[：:.\-—]?\s*/i, '')
      .trim();

    steps.push({
      stepNumber: num,
      phase,
      title: cleanTitle || '工业化标准执行步',
      whyExplanation: proseLines.slice(0, 280) || '遵循全片统一母版规格与 180° 防跳轴空间调度。',
      actionLabel:
        phase === 'outline'
          ? '确认规格与大纲'
          : phase === 'cast_sets'
            ? '同步至资产母版库'
            : phase === 'beats_blocking'
              ? '铺开分镜与 3D 舞台'
              : '进入逐拍生成与合成',
      specRows,
      completed: false,
    });
  }

  return steps;
}

export async function importStoryFromMarkdown(
  projectId: string,
  opts: ImportStoryMarkdownOptions,
): Promise<StoryBlueprint> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const rawInput = opts.rawMarkdownOrJson.trim();
  if (!rawInput) {
    throw new Error('Pasted Gemini Markdown or JSON content is empty / 粘贴内容不能为空');
  }

  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  // Detect Film Stock mention inside Gemini output (e.g. Kodak Vision3 500T, Arri Alexa, etc.)
  const stockMatch = rawInput.match(
    /(Kodak\s*Vision3\s*[0-9A-Za-z]+[^，。\n`]*|Arri\s*Alexa[^，。\n`]*|2\.39:1[^，。\n`]*|王家卫[^，。\n`]*|胶片颗粒质感)/i,
  );
  const detectedStock =
    opts.filmStockPrompt?.trim() ||
    (stockMatch?.[1] ? stockMatch[1].trim() : DEFAULT_FILM_STOCK);

  const fallbackPremise =
    opts.rawPremise?.trim() ||
    rawInput
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#*|`>-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260) ||
    project.title;

  const baseBlueprint = buildLocalDramaturgyBlueprint({
    project,
    episodeId,
    rawPremise: fallbackPremise,
    genre: opts.genre,
    filmStockPrompt: detectedStock,
  });

  // 1. Check if input is raw JSON or embeds a ```json ... ``` code block from Gemini
  const fencedJsonMatch = rawInput.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const candidateJsonStr = fencedJsonMatch?.[1] ?? (rawInput.startsWith('{') ? rawInput : null);

  let jsonRecord: Record<string, unknown> | null = null;
  if (candidateJsonStr) {
    try {
      const parsed = JSON.parse(candidateJsonStr) as unknown;
      if (isRecord(parsed)) {
        jsonRecord = parsed;
      }
    } catch {
      jsonRecord = null;
    }
  }

  const parsedMdSteps = parseMarkdownSopSteps(rawInput);

  if (jsonRecord) {
    const normalized = normalizeStoryBlueprint(
      {
        ...baseBlueprint,
        ...jsonRecord,
        projectId: project.id,
        episodeId,
        filmStockPrompt:
          typeof jsonRecord.filmStockPrompt === 'string' && jsonRecord.filmStockPrompt.trim()
            ? jsonRecord.filmStockPrompt.trim()
            : detectedStock,
        sopMarkdown: rawInput,
        masterSopSteps:
          Array.isArray(jsonRecord.masterSopSteps) && jsonRecord.masterSopSteps.length > 0
            ? jsonRecord.masterSopSteps
            : parsedMdSteps.length > 0
              ? parsedMdSteps
              : baseBlueprint.masterSopSteps,
        currentPhase: isStoryPhaseId(jsonRecord.currentPhase)
          ? jsonRecord.currentPhase
          : 'outline',
        generatedBy: 'gemini_import',
        castDrafts:
          Array.isArray(jsonRecord.castDrafts) && jsonRecord.castDrafts.length > 0
            ? jsonRecord.castDrafts
            : baseBlueprint.castDrafts,
        locationDrafts:
          Array.isArray(jsonRecord.locationDrafts) && jsonRecord.locationDrafts.length > 0
            ? jsonRecord.locationDrafts
            : baseBlueprint.locationDrafts,
        propDrafts:
          Array.isArray(jsonRecord.propDrafts) && jsonRecord.propDrafts.length > 0
            ? jsonRecord.propDrafts
            : baseBlueprint.propDrafts,
        beats:
          Array.isArray(jsonRecord.beats) && jsonRecord.beats.length > 0
            ? jsonRecord.beats
            : baseBlueprint.beats,
      },
      project.id,
      episodeId,
    );
    return saveStoryBlueprint(project.id, normalized, episodeId);
  }

  // 2. Pure Markdown / Editorial SOP Guidebook mode (like user's Gemini screenshot)
  const shotBlocks = [
    ...rawInput.matchAll(
      /(?:Shot\s*0?(\d+)|镜头\s*#?0?(\d+)|拍次\s*#?0?(\d+))[：:.\s-]*([^\n]+)\n?([\s\S]*?)(?=(?:Shot\s*0?\d+|镜头\s*#?0?\d+|拍次\s*#?0?\d+|#{2,3}\s)|$)/gi,
    ),
  ];

  const customBeats: StoryBeatItem[] =
    shotBlocks.length >= 2
      ? shotBlocks.slice(0, 12).map((m, idx) => {
          const heading = (m[4] ?? '').replace(/\*+/g, '').trim();
          const detail = (m[5] ?? '').replace(/\s+/g, ' ').trim();
          const dlgMatch = `${heading} ${detail}`.match(/[“「"]([^”」"]{2,64})[”」"]/);
          const focal: FocalLengthMm = /85\s*mm/i.test(`${heading} ${detail}`)
            ? 85
            : /50\s*mm/i.test(`${heading} ${detail}`)
              ? 50
              : /16\s*mm/i.test(`${heading} ${detail}`)
                ? 16
                : idx === 0
                  ? 35
                  : 50;
          const preset: CameraPresetType = /ots[_-\s]*b|反打/i.test(`${heading} ${detail}`)
            ? 'ots_b'
            : /ots[_-\s]*a|过肩|正打/i.test(`${heading} ${detail}`)
              ? 'ots_a'
              : focal === 85
                ? 'closeup_b'
                : idx === 0
                  ? 'master'
                  : idx % 2 === 1
                    ? 'ots_a'
                    : 'ots_b';
          const beatKind: StoryBeatKind =
            idx === 0
              ? 'opening_hook'
              : idx === shotBlocks.length - 1
                ? 'cliffhanger'
                : idx === Math.floor(shotBlocks.length / 2)
                  ? 'turn'
                  : 'escalation';

          return {
            id: `beat_${String(idx + 1).padStart(2, '0')}`,
            index: idx + 1,
            beatType: isStoryBeatKind(beatKind) ? beatKind : 'escalation',
            sceneTitle: baseBlueprint.beats[0]?.sceneTitle ?? '第一场 · 核心空间',
            locationDraftId: baseBlueprint.locationDrafts[0]?.id ?? 'loc_1',
            characterDraftIds: baseBlueprint.castDrafts.slice(0, 2).map((c) => c.id),
            speakerName:
              baseBlueprint.castDrafts[idx % Math.max(1, baseBlueprint.castDrafts.length)]?.name,
            narrativeText: `${heading}${detail ? ` — ${detail.slice(0, 140)}` : ''}`,
            dialogue: dlgMatch?.[1] ?? '',
            subtextAndEmotion: '承接 Gemini 制片方案的视听情绪节点。',
            shotSize: focal === 85 ? 'CU' : focal === 35 ? 'WS' : 'MCU',
            focalLengthMm: focal,
            cameraPreset: preset,
            interpolationMode:
              /起止|首尾|A\s*->\s*B|A➔B|推轨/i.test(`${heading} ${detail}`) ||
              idx === shotBlocks.length - 1
                ? 'start_end'
                : 'single',
            durationSec: 4,
            blockingSuggestion: '严守 180° 安全摄影半区与同构首尾帧光影基准。',
            soundAndFoley: '环境空间底噪与动作同步 Foley 细节声。',
            needsSync: false,
          };
        })
      : baseBlueprint.beats;

  const firstPara =
    rawInput
      .split(/\n{2,}/)
      .map((p) => p.replace(/[#*`>]/g, '').trim())
      .find((p) => p.length >= 18) ?? baseBlueprint.directorNotes;

  const importedBlueprint: StoryBlueprint = {
    ...baseBlueprint,
    filmStockPrompt: detectedStock,
    directorNotes: firstPara.slice(0, 320),
    sopMarkdown: rawInput,
    masterSopSteps: parsedMdSteps.length > 0 ? parsedMdSteps : baseBlueprint.masterSopSteps,
    beats: customBeats,
    generatedBy: 'gemini_import',
    updatedAt: new Date().toISOString(),
  };

  // Detect room override if Gemini Markdown mentioned a room preset keyword
  const detectedPreset = detectRoomPresetFromPlot(rawInput);
  if (isRoomPresetId(detectedPreset.preset) && importedBlueprint.locationDrafts[0]) {
    importedBlueprint.locationDrafts[0] = {
      ...importedBlueprint.locationDrafts[0],
      name: detectedPreset.customName,
      roomPreset: detectedPreset.preset,
      compassNotes: ROOM_PRESETS[detectedPreset.preset].compassSummaryZh,
      lightingMood: ROOM_PRESETS[detectedPreset.preset].lightingDefaultZh,
      dramaticFunction: detectedPreset.dramaticFunction,
    };
  }

  return saveStoryBlueprint(project.id, importedBlueprint, episodeId);
}
