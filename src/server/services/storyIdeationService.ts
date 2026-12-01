import { randomUUID } from 'node:crypto';
import {
  isAspectRatio,
  type AspectRatio,
  type StoryIdeationMode,
  type StoryIdeationResult,
  type StoryPitchOption,
} from '../../shared/types';
import * as geminiBridgeHub from './geminiBridgeHub';

export type StoryIdeationErrorCode =
  | 'GEMINI_NOT_LOGGED_IN'
  | 'GEMINI_BRIDGE_BUSY'
  | 'GEMINI_TIMEOUT'
  | 'GEMINI_EXTENSION_OUTDATED';

export class StoryIdeationError extends Error {
  readonly code: StoryIdeationErrorCode;
  readonly httpStatus: number;

  constructor(code: StoryIdeationErrorCode, httpStatus: number, message: string) {
    super(message);
    this.name = 'StoryIdeationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface BrainstormStoryPitchesOptions {
  seedIdea?: string;
  mode: StoryIdeationMode;
  aspectRatio?: AspectRatio;
  shotCount?: number;
  filmStockPrompt?: string;
  conversationUrl?: string;
  /** When true, strictly start a fresh Gemini chat instead of reusing an existing conversation tab. */
  newChat?: boolean;
  excludeTitles?: string[];
  lang?: 'zh' | 'en';
  preferGeminiWeb?: boolean;
  /** Optional injection hooks for deterministic unit tests */
  sendPromptFn?: (
    opts: geminiBridgeHub.SendPromptToGeminiWebOptions,
  ) => Promise<geminiBridgeHub.GeminiWebTurnResult>;
  isBridgeConnectedFn?: () => boolean;
  isGeminiLoggedInFn?: () => boolean;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function normalizeTitleKey(raw: string): string {
  return raw
    .trim()
    .replace(/^[《「『"']+|[》」』"']+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function clampShotCount(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(4, Math.min(12, Math.round(n)));
}

function parseJsonLenient(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const cleaned = trimmed.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

function classifyIdeationBridgeError(err: unknown, isZh: boolean): StoryIdeationError | null {
  if (err instanceof StoryIdeationError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/GEMINI_EXTENSION_OUTDATED/i.test(message)) {
    return new StoryIdeationError('GEMINI_EXTENSION_OUTDATED', 409, message);
  }
  if (/GEMINI_NOT_LOGGED_IN|尚未登录|未登录/i.test(message)) {
    return new StoryIdeationError(
      'GEMINI_NOT_LOGGED_IN',
      409,
      isZh
        ? '浏览器扩展已联机，但网页 Gemini 尚未登录。请先登录 gemini.google.com 后重试。'
        : 'The browser extension is connected, but Gemini Web is not signed in yet. Please sign in and retry.',
    );
  }
  if (/正在处理上一条指令|busy/i.test(message)) {
    return new StoryIdeationError(
      'GEMINI_BRIDGE_BUSY',
      409,
      isZh
        ? '网页 Gemini 正在处理上一条指令，请等当前回复完成后再试。'
        : 'Gemini Web is currently busy with another request. Please wait a moment and try again.',
    );
  }
  if (/超过上限|超时|timed out|timeout/i.test(message)) {
    return new StoryIdeationError(
      'GEMINI_TIMEOUT',
      504,
      isZh
        ? '网页 Gemini 响应超时，请稍后重试或切到 Gemini 页面查看状态。'
        : 'Gemini Web timed out. Please retry or check your Gemini tab.',
    );
  }
  return null;
}

export function buildStoryIdeationPrompt(opts: {
  seedIdea: string;
  mode: StoryIdeationMode;
  aspectRatio: AspectRatio;
  shotCount: number;
  filmStockPrompt?: string;
  excludeTitles?: string[];
  lang: 'zh' | 'en';
}): string {
  const isZh = opts.lang === 'zh';
  const excludeList = (opts.excludeTitles ?? []).map((t) => t.trim()).filter(Boolean);
  const excludeLine =
    excludeList.length > 0
      ? isZh
        ? `\n- 避开已经出现过的方向与片名：${excludeList.join('、')}，请给出完全不同的新切入点。`
        : `\n- Avoid repeating prior titles/concepts: ${excludeList.join(', ')}; give completely fresh angles.`
      : '';

  const styleHint = opts.filmStockPrompt?.trim()
    ? isZh
      ? `\n- 用户期望的视觉/胶片风格参考：${opts.filmStockPrompt.trim()}`
      : `\n- Preferred visual/film-stock reference: ${opts.filmStockPrompt.trim()}`
    : '';

  if (opts.mode === 'polish') {
    if (isZh) {
      return [
        '你现在是电影级 AI 短片/短剧总编剧。用户写下了一段故事草稿、随手灵感或小说片段，请你帮他提炼润色为 **1 套可直接进入分镜开拍的高概念故事核**。',
        '',
        `用户原始草稿：\n"""\n${opts.seedIdea}\n"""`,
        '',
        '要求：',
        `- 默认参考画幅为 ${opts.aspectRatio}、预计 ${opts.shotCount} 镜（如果题材更适合 9:16 竖屏短剧、16:9 横屏短片或 2.39:1 宽银幕，请主动推荐最匹配画幅）。${styleHint}`,
        '- 保留用户原文最抓人的核心设定，砍掉拖沓铺垫，让开头 3 秒有视觉冲击、结尾有反转或余韵。',
        '- 严禁废话寒暄，严格只输出一个 ```stagecut-pitches JSON 代码块（`pitches` 数组里放 1 个对象）：',
        '```stagecut-pitches',
        '{',
        '  "pitches": [',
        '    {',
        '      "title": "片名（简短有力，不带书名号）",',
        '      "genre": "题材标签（如：科幻悬疑 / 都市反转 / 黑色电影）",',
        '      "hook": "黄金 3 秒开场画面与钩子（1 句话）",',
        '      "premise": "可直接用于分镜开拍的紧凑剧情梗概（80~160 字，含主角、冲突、场景与核心动作）",',
        '      "twist": "高潮反转或情绪爆点（1 句话）",',
        '      "aspectRatio": "9:16 或 16:9 或 2.39:1",',
        '      "filmStockPrompt": "英文胶片与光影色调锚定词（如 Kodak Vision3 500T, moody rain reflections, 35mm anamorphic）",',
        '      "shotCount": 6',
        '    }',
        '  ]',
        '}',
        '```',
      ].join('\n');
    }
    return [
      'You are an executive AI cinema screenwriter. Polish and distill the user’s rough premise or novel excerpt into **1 tight, shoot-ready high-concept story pitch**.',
      '',
      `User draft:\n"""\n${opts.seedIdea}\n"""`,
      '',
      `Default framing: ${opts.aspectRatio}, target ~${opts.shotCount} shots.${styleHint}`,
      'Output strictly ONE ```stagecut-pitches JSON block with a 1-item `pitches` array:',
      '```stagecut-pitches',
      '{ "pitches": [{ "title": "...", "genre": "...", "hook": "...", "premise": "...", "twist": "...", "aspectRatio": "16:9", "filmStockPrompt": "...", "shotCount": 6 }] }',
      '```',
    ].join('\n');
  }

  const isSurprise = opts.mode === 'surprise' || !opts.seedIdea.trim();
  if (isZh) {
    return [
      '你现在是电影节级 AI 短片/爆款短剧总导演兼编剧，正在 StageCut 的「故事构想」阶段陪导演头脑风暴。',
      isSurprise
        ? '用户现在还没有定好题材，请你直接构想 **3 个风格迥异、视觉极具冲击力、单场/双场即可高效拍出的电影级短片点子**（例如 1 个高概念科幻/悬疑、1 个强反转都市/情绪短剧、1 个东方美学/风格化寓言）。'
        : `用户给出了一个初步灵感：\n"""\n${opts.seedIdea}\n"""\n请围绕这个核心灵感，衍生出 **3 个视角、氛围和结局完全不同的故事方向**（比如不同类型切口、不同反转走向或不同视觉气质），方便导演挑选拍板。`,
      '',
      '约束条件：',
      `- 参考画幅 ${opts.aspectRatio}、预计 ${opts.shotCount} 镜（每个方向可根据气质推荐最合适的 \`9:16\` / \`16:9\` / \`2.39:1\` 与 5~8 镜数）。${styleHint}${excludeLine}`,
      '- 每个方向都要做到「黄金 3 秒抓眼球 + 强视觉场景锚点 + 清晰反转」，且适合 1~2 位核心角色在少场景内拍出高级质感。',
      '- 严禁多余解释，严格只输出一个 ```stagecut-pitches JSON 代码块（`pitches` 数组固定 3 个对象）：',
      '```stagecut-pitches',
      '{',
      '  "pitches": [',
      '    {',
      '      "title": "片名（简短有记忆点，不带书名号）",',
      '      "genre": "题材标签",',
      '      "hook": "黄金 3 秒开场视觉钩子（1 句话）",',
      '      "premise": "可直接用于开拍的完整剧情梗概（80~150 字，交代人物、封闭空间/场景、冲突推进与具体动作）",',
      '      "twist": "核心反转或结尾情绪余韵（1 句话）",',
      '      "aspectRatio": "9:16 或 16:9 或 2.39:1",',
      '      "filmStockPrompt": "英文胶片与光影色调锚定词（如 Kodak Double-X 5222 / Kodak Vision3 500T 等）",',
      '      "shotCount": 6',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n');
  }

  return [
    'You are an award-winning AI cinema co-director brainstorming in StageCut’s Story Concept studio.',
    isSurprise
      ? 'Generate **3 visually striking, distinct short-film / short-drama story pitches** achievable in 1-2 locations.'
      : `Expand this seed idea into **3 radically distinct story directions** with different genre angles and twists:\n"""\n${opts.seedIdea}\n"""`,
    `Reference framing: ${opts.aspectRatio}, target ~${opts.shotCount} shots.${styleHint}${excludeLine}`,
    'Output strictly ONE ```stagecut-pitches JSON block with 3 objects inside `pitches`:',
    '```stagecut-pitches',
    '{ "pitches": [{ "title": "...", "genre": "...", "hook": "...", "premise": "...", "twist": "...", "aspectRatio": "16:9", "filmStockPrompt": "...", "shotCount": 6 }] }',
    '```',
  ].join('\n');
}

function normalizePitchRecord(
  raw: Record<string, unknown>,
  index: number,
  fallbackAspect: AspectRatio,
  fallbackShotCount: number,
): StoryPitchOption | null {
  const title = asTrimmedString(raw.title).replace(/^[《「『"']+|[》」』"']+$/g, '');
  const rawPremise =
    asTrimmedString(raw.premise) ||
    asTrimmedString(raw.synopsis) ||
    asTrimmedString(raw.logline) ||
    asTrimmedString(raw.summary);
  const hook = asTrimmedString(raw.hook) || asTrimmedString(raw.openingHook);

  // Reject hollow title-only records without substantive story body (never backfill premise from title).
  const effectivePremise = rawPremise || (hook.length >= 16 ? hook : '');
  if (effectivePremise.length < 12) return null;

  const rawAspect = asTrimmedString(raw.aspectRatio);
  const aspectRatio: AspectRatio = isAspectRatio(rawAspect) ? rawAspect : fallbackAspect;

  return {
    id: `pitch_${index + 1}_${randomUUID().slice(0, 6)}`,
    title: title || `方向 ${index + 1}`,
    genre: asTrimmedString(raw.genre) || '电影短片',
    hook: hook || effectivePremise.slice(0, 48),
    premise: effectivePremise,
    twist: asTrimmedString(raw.twist) || asTrimmedString(raw.climax),
    aspectRatio,
    filmStockPrompt:
      asTrimmedString(raw.filmStockPrompt) ||
      asTrimmedString(raw.stylePrompt) ||
      'Kodak Vision3 500T, natural cinematic lighting, subtle 35mm film grain',
    shotCount: clampShotCount(raw.shotCount, fallbackShotCount),
  };
}

function extractPitchListFromParsed(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed.filter(isRecord);
  }
  if (isRecord(parsed)) {
    const candidate = parsed.pitches ?? parsed.options ?? parsed.directions ?? parsed.ideas;
    if (Array.isArray(candidate)) {
      return candidate.filter(isRecord);
    }
    if (typeof parsed.premise === 'string' || typeof parsed.synopsis === 'string' || typeof parsed.logline === 'string') {
      return [parsed];
    }
  }
  return [];
}

function parseMarkdownSectionsFallback(
  rawMarkdown: string,
  fallbackAspect: AspectRatio,
  fallbackShotCount: number,
  maxItems: number,
): StoryPitchOption[] {
  const cleaned = rawMarkdown
    .replace(/```[\s\S]*?```/g, '')
    .trim();
  if (!cleaned) return [];

  const blocks = cleaned
    .split(/\n(?=(?:#{1,4}\s+|(?:\*\*|【)?(?:方向|方案|故事|点子|Option|Pitch)\s*[123一二三]))/i)
    .map((b) => b.trim())
    .filter((b) => b.length >= 24);

  const results: StoryPitchOption[] = [];
  for (const block of blocks) {
    if (results.length >= maxItems) break;
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const rawHead = lines[0]!.replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').trim();
    const titleMatch = rawHead.match(/《([^》]+)》/);
    const title = (
      titleMatch?.[1] ??
      rawHead.replace(/^(?:方向|方案|故事|点子|Option|Pitch)\s*[123一二三\d.:：\-—\s]+/i, '')
    ).trim();
    const body = lines.slice(1).join(' ').replace(/\*\*/g, '').trim();
    if (body.length < 12) continue;

    results.push({
      id: `pitch_md_${results.length + 1}_${randomUUID().slice(0, 6)}`,
      title: title.slice(0, 28) || `故事方向 ${results.length + 1}`,
      genre: 'Gemini 构想',
      hook: body.slice(0, 52),
      premise: body.slice(0, 260),
      twist: '',
      aspectRatio: fallbackAspect,
      filmStockPrompt: 'Kodak Vision3 500T, natural cinematic lighting, subtle 35mm film grain',
      shotCount: fallbackShotCount,
    });
  }
  return results;
}

export function parseStoryPitchesFromMarkdown(
  rawMarkdown: string,
  fallbackAspect: AspectRatio = '16:9',
  fallbackShotCount = 6,
  mode: StoryIdeationMode = 'expand_3',
): StoryPitchOption[] {
  const maxItems = mode === 'polish' ? 1 : 3;
  const fencedCandidates = [
    ...Array.from(rawMarkdown.matchAll(/```stagecut-pitches\s*([\s\S]*?)```/gi)).map((m) => m[1] ?? ''),
    ...Array.from(rawMarkdown.matchAll(/```json\s*([\s\S]*?)```/gi)).map((m) => m[1] ?? ''),
    ...Array.from(rawMarkdown.matchAll(/```\s*(\{[\s\S]*?\}|\[[\s\S]*?\])\s*```/g)).map((m) => m[1] ?? ''),
  ];

  for (const block of fencedCandidates) {
    const parsed = parseJsonLenient(block);
    const records = extractPitchListFromParsed(parsed);
    const normalized = records
      .map((rec, idx) => normalizePitchRecord(rec, idx, fallbackAspect, fallbackShotCount))
      .filter((item): item is StoryPitchOption => item !== null);
    if (normalized.length > 0) {
      return normalized.slice(0, maxItems);
    }
  }

  const firstBrace = rawMarkdown.indexOf('{');
  const lastBrace = rawMarkdown.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const parsed = parseJsonLenient(rawMarkdown.slice(firstBrace, lastBrace + 1));
    const records = extractPitchListFromParsed(parsed);
    const normalized = records
      .map((rec, idx) => normalizePitchRecord(rec, idx, fallbackAspect, fallbackShotCount))
      .filter((item): item is StoryPitchOption => item !== null);
    if (normalized.length > 0) {
      return normalized.slice(0, maxItems);
    }
  }

  return parseMarkdownSectionsFallback(rawMarkdown, fallbackAspect, fallbackShotCount, maxItems);
}

function buildOfflineCatalog(
  seedIdea: string,
  aspectRatio: AspectRatio,
  shotCount: number,
  isZh: boolean,
): StoryPitchOption[] {
  const cleanSeed = seedIdea.trim();
  const shortSeed = cleanSeed.slice(0, 6).replace(/[，。！？,.!?\s]+$/g, '');

  if (isZh) {
    const topic = cleanSeed ? `围绕「${cleanSeed.slice(0, 26)}」` : '在雨夜封闭空间中';
    return [
      // Batch 1
      {
        id: `pitch_local_1_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 暗室版` : '末班渡轮名单',
        genre: '高概念悬疑',
        hook: '冷荧光灯骤闪，主角在熟悉的物件上发现了一个不该存在的名字。',
        premise: `${topic}，主角在午夜独处值班时收到一份异常档案。随着监控画面与现实细节逐一错位，他意识到自己正在审查的并非陌生人，而是三小时后的自己。`,
        twist: '最后一镜玻璃倒影里，他手腕上的时间比房间挂钟整整快了三小时。',
        aspectRatio: '16:9',
        filmStockPrompt: 'Kodak Vision3 500T, cold fluorescent cyan contrast, rain streaks, 35mm lens',
        shotCount,
      },
      {
        id: `pitch_local_2_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 强反转` : '十秒撤回',
        genre: '都市强反转短剧',
        hook: '手机屏幕亮起一条已发送的语音，倒计时只剩最后 3 秒可撤回。',
        premise: `${topic}，两位表面默契的搭档在深夜办公室对峙。看似占据上风的一方步步紧逼，却没察觉对面桌下的录音笔早已接通了整栋楼的广播。`,
        twist: '真正按下发送键的人，从头到尾都在等对方亲口说出真相。',
        aspectRatio: '9:16',
        filmStockPrompt: 'ARRI Alexa Mini LF, crisp warm-key vs steel-blue city bokeh, 50mm portrait',
        shotCount: Math.max(5, shotCount),
      },
      {
        id: `pitch_local_3_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 视觉寓言` : '灰阶里的红花',
        genre: '风格化视觉寓言',
        hook: '全黑白单色世界里，唯一一抹猩红突然在镜头边缘悄然蔓延。',
        premise: `${topic}，在一切情绪都被抹平的秩序空间里，主角负责每日擦除残存的“违禁色彩”。当一片不肯褪色的红光落在他指尖，机械重复的日常骤然失控。`,
        twist: '他摘下滤镜的瞬间，整座灰白大厅在镜头前轰然恢复鲜活色彩。',
        aspectRatio: '2.39:1',
        filmStockPrompt: 'Kodak Double-X 5222 monochrome with selective crimson accent, anamorphic scope',
        shotCount,
      },
      // Batch 2
      {
        id: `pitch_local_4_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 密室博弈` : '单向镜后的证词',
        genre: '心理惊悚',
        hook: '审讯桌上的金属怀表突然倒转，单向镜里映出的却是审讯官自己的惊恐侧脸。',
        premise: `${topic}，资深调查员在封闭审讯室盘问唯一目击者。每追问出一个隐秘细节，房间里的物件便少了一件，直到对方递出与他笔迹完全相同的认罪书。`,
        twist: '门外走廊亮起红灯，原来被锁在审讯室里的从来只有调查员自己。',
        aspectRatio: '16:9',
        filmStockPrompt: 'Kodak Vision3 500T, hard overhead sodium tungsten vs deep emerald shadows, 35mm',
        shotCount,
      },
      {
        id: `pitch_local_5_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 宿命重逢` : '凌晨三点的旧车票',
        genre: '温情奇幻短剧',
        hook: '自动售票机吐出一张十年前已停运列车的纸质车票，油墨还带着余温。',
        premise: `${topic}，失意建筑师在暴雨夜躲进即将拆除的旧车站，遇见一名坚持等待末班车的陌生女孩。两人隔着雾蒙蒙的候车窗聊完未寄出的信，才发现彼此身处同一座站台的不同年份。`,
        twist: '清晨第一束阳光照进站台，长椅上只留下一把写着他名字的旧伞。',
        aspectRatio: '9:16',
        filmStockPrompt: 'Fujifilm Eterna 250D, soft sodium streetlight mist, gentle halation, 50mm lens',
        shotCount: Math.max(5, shotCount),
      },
      {
        id: `pitch_local_6_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 赛博黑色` : '记忆典当行',
        genre: '近未来黑色电影',
        hook: '全息天平一端放着一枚沾雪的铜钥匙，另一端跳动着七年记忆的估值数字。',
        premise: `${topic}，在雨雾笼罩的地下典当铺，主角只想典当一段最痛苦的回忆换取船票。当当铺老板把记忆抽离成胶片回放，主角却在画面角落看见老板年轻时的身影。`,
        twist: '老板默默退回铜钥匙——他等了二十年，只为确认当年的孩子活着离开了这座城。',
        aspectRatio: '2.39:1',
        filmStockPrompt: 'Kodak Vision3 500T, teal-amber wet neon reflections, anamorphic oval bokeh, 2.39:1',
        shotCount,
      },
      // Batch 3
      {
        id: `pitch_local_7_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 荒诞喜剧` : '电梯停在 13.5 层',
        genre: '黑色荒诞喜剧',
        hook: '赶着提离职的社畜和来裁员的老板被同时困在电梯里，楼层屏跳出了“13.5”。',
        premise: `${topic}，停电的写字楼电梯里，两人被迫共享仅剩 3% 电量的手机和一盒冷掉的煎饺。在以为救援遥遥无期的坦白局里，双方把藏了三年的底牌和秘密全都抖了个干净。`,
        twist: '电梯门“叮”一声打开，外面站着刚听完对讲机直播的全公司同事。',
        aspectRatio: '9:16',
        filmStockPrompt: 'ARRI Alexa 35, crisp fluorescent elevator realism, punchy skin tones, 35mm lens',
        shotCount: Math.max(5, shotCount),
      },
      {
        id: `pitch_local_8_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 东方悬案` : '雨打琉璃灯',
        genre: '新中式悬疑美学',
        hook: '檐下暴雨倾盆，古宅正堂的七盏长明灯唯独最中央那一盏逆风燃起青焰。',
        premise: `${topic}，奉命清点旧宅遗物的修复师在屏风后发现半幅未落款的工笔夜宴图。随着烛影摇曳，画中宾客的站位竟与屋外逼近的脚步声一一对应。`,
        twist: '修复师蘸水洗去屏风落灰，画卷最后空出的席位题的正是今夜的日期。',
        aspectRatio: '2.39:1',
        filmStockPrompt: 'East Asian rain-soaked courtyard noir, warm lantern candlelight vs slate indigo mist, 2.39:1',
        shotCount,
      },
      {
        id: `pitch_local_9_${randomUUID().slice(0, 6)}`,
        title: shortSeed ? `${shortSeed} · 孤岛科幻` : '静默信标 04',
        genre: '硬核微科幻',
        hook: '深空监听站沉默了四百天，今夜收到的第一段摩斯电码却与站长的心跳完全同频。',
        premise: `${topic}，独守雪原监听塔的工程师破译出一段来自近地轨道的求救波形，追踪坐标却步步逼近窗外的风雪。当他推开气闸门，只看见一台写着自己编号的备用通信舱。`,
        twist: '舱门屏幕弹出时间戳：信号不是从太空发来，而是来自下一次值班轮换后的明天。',
        aspectRatio: aspectRatio,
        filmStockPrompt: 'IMAX 65mm aesthetic, icy blue snowstorm exterior vs warm amber console glow, 35mm',
        shotCount,
      },
    ];
  }

  const enTopic = cleanSeed || 'inside a rain-soaked closed room';
  return [
    // Batch 1
    {
      id: `pitch_local_1_${randomUUID().slice(0, 6)}`,
      title: 'The Last Ferry Manifest',
      genre: 'High-Concept Thriller',
      hook: 'Under flickering dock lights, she spots her own signature on tonight’s passenger manifest.',
      premise: `Built around ${enTopic}, a night dispatcher reviews an unscheduled arrival and uncovers CCTV frames showing herself boarding three hours from now.`,
      twist: 'The reflection in the ticket window wears the coat she has not put on yet.',
      aspectRatio: '16:9',
      filmStockPrompt: 'Kodak Vision3 500T, moody harbor fog, tungsten highlights, 35mm lens',
      shotCount,
    },
    {
      id: `pitch_local_2_${randomUUID().slice(0, 6)}`,
      title: 'Three Seconds to Unsend',
      genre: 'Vertical Twist Drama',
      hook: 'A sent voice memo ticks down its final three seconds while two rivals lock eyes across a glass table.',
      premise: `Built around ${enTopic}, a calm junior partner traps an arrogant director into confessing on a live intercom line disguised as a dead phone.`,
      twist: 'She never intended to press unsend—the whole floor was already listening.',
      aspectRatio: '9:16',
      filmStockPrompt: 'ARRI Alexa Mini LF, crisp neon reflections, shallow 50mm bokeh',
      shotCount: Math.max(5, shotCount),
    },
    {
      id: `pitch_local_3_${randomUUID().slice(0, 6)}`,
      title: 'Crimson in Monochrome',
      genre: 'Stylized Visual Fable',
      hook: 'Inside a stark black-and-white bureau, a single crimson petal refuses to desaturate.',
      premise: `Built around ${enTopic}, an inspector tasked with erasing forbidden hues discovers an anomaly glowing behind his own cracked filter goggles.`,
      twist: 'The moment he removes the goggles, the entire concrete hall floods with living color.',
      aspectRatio: '2.39:1',
      filmStockPrompt: 'Kodak Double-X 5222 monochrome with selective surgical crimson, 2.39:1 anamorphic',
      shotCount,
    },
    // Batch 2
    {
      id: `pitch_local_4_${randomUUID().slice(0, 6)}`,
      title: 'Behind the One-Way Glass',
      genre: 'Psychological Thriller',
      hook: 'A steel pocket watch ticks backward as the reflection in the interrogation mirror flinches first.',
      premise: `Built around ${enTopic}, a veteran detective grills a quiet witness until every clue on the desk points to the detective’s own handwriting.`,
      twist: 'The corridor lock turns red—only the detective was ever locked inside.',
      aspectRatio: '16:9',
      filmStockPrompt: 'Kodak Vision3 500T, overhead fluorescent harshness vs deep emerald shadows, 35mm',
      shotCount,
    },
    {
      id: `pitch_local_5_${randomUUID().slice(0, 6)}`,
      title: 'The 3 AM Platform Ticket',
      genre: 'Bittersweet Fantasy',
      hook: 'An unplugged ticket kiosk prints a warm paper pass for a train line closed ten years ago.',
      premise: `Built around ${enTopic}, a weary architect shelters from a storm in a condemned station and meets a traveler waiting for the last train of another decade.`,
      twist: 'At dawn, only an old umbrella bearing his own name rests on the bench.',
      aspectRatio: '9:16',
      filmStockPrompt: 'Fujifilm Eterna 250D, sodium mist, soft lens halation, 50mm portrait',
      shotCount: Math.max(5, shotCount),
    },
    {
      id: `pitch_local_6_${randomUUID().slice(0, 6)}`,
      title: 'The Memory Pawnshop',
      genre: 'Neo-Noir Sci-Fi',
      hook: 'On a holographic scale, one snow-dusted brass key outweighs seven years of recollection.',
      premise: `Built around ${enTopic}, a courier tries to pawn a painful memory for passage out of the city, only to recognize the pawnbroker inside the projected reel.`,
      twist: 'The broker slides the key back—he waited twenty years just to know the kid survived.',
      aspectRatio: '2.39:1',
      filmStockPrompt: 'Kodak Vision3 500T, wet teal-amber neon noir, anamorphic flares, 2.39:1',
      shotCount,
    },
    // Batch 3
    {
      id: `pitch_local_7_${randomUUID().slice(0, 6)}`,
      title: 'Stuck on Floor 13.5',
      genre: 'Dark Workplace Comedy',
      hook: 'An employee carrying a resignation letter and the boss about to fire him stall between floors.',
      premise: `Built around ${enTopic}, two corporate adversaries share a dying phone and cold dumplings in a pitch-black elevator, confessing every secret they hid for three years.`,
      twist: 'The doors ding open to the entire office, who heard every word over the live intercom.',
      aspectRatio: '9:16',
      filmStockPrompt: 'ARRI Alexa 35, crisp fluorescent realism, natural skin tones, 35mm',
      shotCount: Math.max(5, shotCount),
    },
    {
      id: `pitch_local_8_${randomUUID().slice(0, 6)}`,
      title: 'Lantern in the Rain',
      genre: 'Period Mystery',
      hook: 'Beneath a torrential courtyard storm, the center lantern burns with a quiet blue flame against the wind.',
      premise: `Built around ${enTopic}, an art restorer cataloging an estate uncovers a midnight banquet scroll whose painted guests match the footsteps approaching outside.`,
      twist: 'Brushing dust off the final empty seat reveals tonight’s exact date.',
      aspectRatio: '2.39:1',
      filmStockPrompt: 'Rain-soaked courtyard noir, warm lantern gold vs slate indigo mist, 2.39:1',
      shotCount,
    },
    {
      id: `pitch_local_9_${randomUUID().slice(0, 6)}`,
      title: 'Silent Beacon 04',
      genre: 'Intimate Sci-Fi',
      hook: 'After 400 quiet days, an arctic relay tower receives a distress pulse synced to its operator’s heartbeat.',
      premise: `Built around ${enTopic}, a lone engineer decodes an orbital SOS whose coordinates lead straight outside his airlock into the blizzard.`,
      twist: 'The timestamp on the battered beacon outside is from tomorrow’s shift.',
      aspectRatio,
      filmStockPrompt: 'IMAX 65mm aesthetic, icy blue whiteout exterior vs warm amber console glow, 35mm',
      shotCount,
    },
  ];
}

function buildLocalFallbackPitches(
  seedIdea: string,
  mode: StoryIdeationMode,
  aspectRatio: AspectRatio,
  shotCount: number,
  isZh: boolean,
  excludeTitles?: string[],
): { options: StoryPitchOption[]; hasMoreOffline: boolean } {
  const excludedSet = new Set((excludeTitles ?? []).map(normalizeTitleKey).filter(Boolean));
  const cleanSeed = seedIdea.trim();

  if (mode === 'polish' && cleanSeed) {
    const baseTitle = isZh
      ? cleanSeed.slice(0, 10).replace(/[，。！？,.!?\s]+$/g, '') || '未命名新片'
      : 'Polished Concept';
    const polishPool: StoryPitchOption[] = isZh
      ? [
          {
            id: `pitch_local_polish_1_${randomUUID().slice(0, 6)}`,
            title: baseTitle,
            genre: '电影短片',
            hook: `开场 3 秒直接切入核心异常：${cleanSeed.slice(0, 38)}`,
            premise: cleanSeed,
            twist: '结尾回扣开场关键道具，完成立场与情绪反转。',
            aspectRatio,
            filmStockPrompt: 'Kodak Vision3 500T, natural motivated lighting, 35mm anamorphic',
            shotCount,
          },
          {
            id: `pitch_local_polish_2_${randomUUID().slice(0, 6)}`,
            title: `${baseTitle} · 紧迫切口`,
            genre: '强节奏短剧',
            hook: `倒计时压迫下直接引爆矛盾：${cleanSeed.slice(0, 36)}`,
            premise: `省去前情铺垫，以极短时间窗切入「${cleanSeed}」的核心对峙，通过两次视线与道具交错快速推高张力。`,
            twist: '揭晓真正布局者并非台前主角，而是沉默旁观的另一方。',
            aspectRatio,
            filmStockPrompt: 'ARRI Alexa Mini LF, high-contrast directional rim light, 50mm lens',
            shotCount,
          },
          {
            id: `pitch_local_polish_3_${randomUUID().slice(0, 6)}`,
            title: `${baseTitle} · 情绪余韵`,
            genre: '作者短片',
            hook: `静默特写中暗藏裂痕：${cleanSeed.slice(0, 36)}`,
            premise: `围绕「${cleanSeed}」，用克制的环境声与空间反差呈现主角内心崩塌前的最后三分钟。`,
            twist: '镜头缓缓拉远，主角留下的微小痕迹反证了一切早有预兆。',
            aspectRatio,
            filmStockPrompt: 'Fujifilm Eterna 250D, understated atmospheric haze, 35mm lens',
            shotCount,
          },
        ]
      : [
          {
            id: `pitch_local_polish_1_${randomUUID().slice(0, 6)}`,
            title: baseTitle,
            genre: 'Short Film',
            hook: `Open straight into tension: ${cleanSeed.slice(0, 48)}`,
            premise: cleanSeed,
            twist: 'Final beat mirrors the opening prop with a sharp reversal.',
            aspectRatio,
            filmStockPrompt: 'Kodak Vision3 500T, natural motivated lighting, 35mm anamorphic',
            shotCount,
          },
          {
            id: `pitch_local_polish_2_${randomUUID().slice(0, 6)}`,
            title: `${baseTitle} — Tight Cut`,
            genre: 'High-Tempo Drama',
            hook: `Start mid-confrontation on a ticking clock: ${cleanSeed.slice(0, 42)}`,
            premise: `Trim all exposition and launch straight into the central standoff of "${cleanSeed}" using two escalating prop reveals.`,
            twist: 'The quiet observer turns out to have engineered the standoff all along.',
            aspectRatio,
            filmStockPrompt: 'ARRI Alexa Mini LF, crisp directional rim light, 50mm lens',
            shotCount,
          },
        ];

    const unseen = polishPool.filter((p) => !excludedSet.has(normalizeTitleKey(p.title)));
    const picked = unseen.slice(0, 1);
    return {
      options: picked,
      hasMoreOffline: unseen.length > picked.length,
    };
  }

  const catalog = buildOfflineCatalog(cleanSeed, aspectRatio, shotCount, isZh);
  const unseen = catalog.filter((p) => !excludedSet.has(normalizeTitleKey(p.title)));
  const picked = unseen.slice(0, 3);
  return {
    options: picked,
    hasMoreOffline: unseen.length > picked.length,
  };
}

export async function brainstormStoryPitches(
  opts: BrainstormStoryPitchesOptions,
): Promise<StoryIdeationResult> {
  const aspectRatio: AspectRatio = isAspectRatio(opts.aspectRatio) ? opts.aspectRatio : '16:9';
  const shotCount = clampShotCount(opts.shotCount, 6);
  const lang: 'zh' | 'en' = opts.lang === 'en' ? 'en' : 'zh';
  const isZh = lang === 'zh';
  const seedIdea = (opts.seedIdea ?? '').trim();

  const checkConnected = opts.isBridgeConnectedFn ?? geminiBridgeHub.isBridgeConnected;
  const sendPrompt = opts.sendPromptFn ?? geminiBridgeHub.sendPromptToGeminiWeb;
  const bridgeConnected = checkConnected();
  const geminiLoggedIn = opts.isGeminiLoggedInFn
    ? bridgeConnected && opts.isGeminiLoggedInFn()
    : opts.isBridgeConnectedFn
      ? bridgeConnected
      : bridgeConnected && Boolean(geminiBridgeHub.getBridgeStatus().geminiLoggedIn);

  const wantsGeminiWeb = opts.preferGeminiWeb !== false;
  const shouldUseGeminiWeb = wantsGeminiWeb && bridgeConnected && geminiLoggedIn;

  if (shouldUseGeminiWeb) {
    const prompt = buildStoryIdeationPrompt({
      seedIdea,
      mode: opts.mode,
      aspectRatio,
      shotCount,
      filmStockPrompt: opts.filmStockPrompt,
      excludeTitles: opts.excludeTitles,
      lang,
    });

    const effectiveConversationUrl = opts.newChat ? undefined : opts.conversationUrl;
    const shouldStartNewChat = Boolean(opts.newChat) || !effectiveConversationUrl;

    let webResult: geminiBridgeHub.GeminiWebTurnResult;
    try {
      webResult = await sendPrompt({
        projectId: '_ideation',
        episodeId: 'draft',
        stepNumber: 0,
        conversationUrl: effectiveConversationUrl,
        newChat: shouldStartNewChat,
        prompt,
        expectImage: false,
        timeoutMs: 110_000,
      });
    } catch (err) {
      const classified = classifyIdeationBridgeError(err, isZh);
      throw classified ?? err;
    }

    const parsed = parseStoryPitchesFromMarkdown(
      webResult.markdown,
      aspectRatio,
      shotCount,
      opts.mode,
    );
    const conversationUrl = webResult.conversationUrl || effectiveConversationUrl || undefined;

    if (parsed.length > 0) {
      const partialNote =
        opts.mode !== 'polish' && parsed.length < 3
          ? isZh
            ? `已从网页 Gemini 回复中提取 ${parsed.length} 个完整方向（其余片段缺少正文已自动过滤）。`
            : `Extracted ${parsed.length} complete directions from Gemini Web (incomplete fragments were filtered).`
          : undefined;
      return {
        source: 'gemini_web',
        mode: opts.mode,
        options: parsed,
        conversationUrl,
        ...(partialNote ? { note: partialNote } : {}),
      };
    }

    const rawStripped = webResult.markdown.replace(/```[\s\S]*?```/g, '').trim();
    const lookedLikeStructuredPayload =
      /```(?:stagecut-pitches|json)/i.test(webResult.markdown) ||
      /^[\[{]/.test(rawStripped) ||
      /"pitches"\s*:/.test(rawStripped);

    if (lookedLikeStructuredPayload) {
      return {
        source: 'gemini_web',
        mode: opts.mode,
        options: [],
        conversationUrl,
        note: isZh
          ? '网页 Gemini 返回了不完整或无正文的空壳结构，已自动拦截未采纳；请点击「换一批」重试。'
          : 'Gemini Web returned an incomplete or hollow JSON payload (rejected automatically). Please retry.',
      };
    }

    if (rawStripped.length >= 12) {
      return {
        source: 'gemini_web',
        mode: opts.mode,
        options: [
          {
            id: `pitch_freeform_${randomUUID().slice(0, 6)}`,
            title: isZh ? 'Gemini 定制构想' : 'Gemini Story Concept',
            genre: isZh ? 'AI 共创方案' : 'Gemini Co-Write',
            hook: rawStripped.slice(0, 56),
            premise: rawStripped.slice(0, 320),
            twist: '',
            aspectRatio,
            filmStockPrompt:
              opts.filmStockPrompt?.trim() ||
              'Kodak Vision3 500T, natural cinematic lighting, subtle 35mm film grain',
            shotCount,
          },
        ],
        conversationUrl,
        note:
          opts.mode !== 'polish'
            ? isZh
              ? '网页 Gemini 返回了自由文本构想，已整理为 1 套可执行草案；可点「换一批」要求它输出 3 个方向。'
              : 'Gemini Web replied in freeform prose, wrapped into 1 actionable draft.'
            : undefined,
      };
    }

    return {
      source: 'gemini_web',
      mode: opts.mode,
      options: [],
      conversationUrl,
      note: isZh
        ? '网页 Gemini 返回内容为空，请点击「换一批」重新生成。'
        : 'Gemini Web returned an empty response. Please try again.',
    };
  }

  const localPack = buildLocalFallbackPitches(
    seedIdea,
    opts.mode,
    aspectRatio,
    shotCount,
    isZh,
    opts.excludeTitles,
  );
  const fallbackReason: NonNullable<StoryIdeationResult['fallbackReason']> =
    !wantsGeminiWeb
      ? 'manual_offline'
      : bridgeConnected && !geminiLoggedIn
        ? 'not_logged_in'
        : 'offline';

  let note: string;
  if (localPack.options.length === 0) {
    note = isZh
      ? '本机离线灵感样板已全部浏览完；登录并连接网页 Gemini 即可无限发散，或换一句新关键词再试。'
      : 'All local offline starter templates have been shown. Connect & sign into Gemini Web for unlimited pitches, or try a new seed idea.';
  } else if (fallbackReason === 'not_logged_in') {
    note = isZh
      ? '浏览器扩展已联机，但网页 Gemini 尚未登录，已先展示本机灵感样板；登录网页 Gemini 后即可实时生成定制脑洞。'
      : 'Browser extension is connected, but Gemini Web is not signed in yet — showing local starter pitches until you sign in.';
  } else if (fallbackReason === 'manual_offline') {
    note = isZh
      ? '已在本机离线生成灵感样板。'
      : 'Generated local offline starter pitches.';
  } else {
    note = isZh
      ? '网页 Gemini 扩展暂未联机，已先为你提供本机灵感样板；连接浏览器扩展后即可实时共创。'
      : 'Web Gemini extension is not connected yet — showing local starter pitches.';
  }

  return {
    source: 'local_fallback',
    mode: opts.mode,
    options: localPack.options,
    fallbackReason,
    hasMoreOffline: localPack.hasMoreOffline,
    note,
  };
}
