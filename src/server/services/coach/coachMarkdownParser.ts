import { ASPECT_SPECS } from '../../../shared/presets';
import {
  isCoachActionKind,
  isCoachTargetRole,
  type AspectRatio,
  type CoachActionKind,
  type CoachStepActionCard,
  type CoachStepNode,
  type CoachTargetRole,
  type GeminiCoachSession,
  type SeriesBible,
  type StoryBlueprint,
  type StorySopSpecRow,
} from '../../../shared/types';
import {
  asOptionalString,
  asString,
  isRecord,
  normalizeTargetArchivePath,
} from './coachUtils';

export function parseJsonLenient(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    try {
      const noTrailingCommas = trimmed.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(noTrailingCommas) as unknown;
    } catch {
      return null;
    }
  }
}

export function inferActionKindFromText(lang: string, contextText: string): CoachActionKind {
  const combined = `${lang} ${contextText}`.toLowerCase();
  if (
    lang.toLowerCase() === 'python' ||
    /\bcolab\b|\bic-light\b|\bdiffusers\b|\btorch\b|\.py\b/.test(combined)
  ) {
    return 'colab_code';
  }
  if (
    /\braw_shot|\bgoogle\s*flow\b|\bveo\s*3\.1\b|\.mp4\b|运镜提示词|视频生成/.test(combined)
  ) {
    return 'flow_video';
  }
  if (
    /\b(char|env|prop|kf)_[a-z0-9_]+\.(png|jpg|webp)\b/i.test(contextText) ||
    /2[×x]2|四态|定妆|首帧|尾帧|关键帧|场景图|母版图|生图|frame\s*[ab]/i.test(combined)
  ) {
    return 'gemini_image';
  }
  return 'copy_prompt';
}

export function inferTargetRoleFromContext(
  contextText: string,
  targetFileName?: string,
): CoachTargetRole {
  const text = `${targetFileName ?? ''} ${contextText}`.toLowerCase();
  if (/2[×x]2|turnaround|四态|四宫格/.test(text)) return 'character_grid';
  if (/^char_|character.*master|骨相母版|角色母版|定妆母版/.test(text)) {
    return 'character_master';
  }
  if (/^env_|location|场景母版|空间母版|方位图/.test(text)) return 'location_master';
  if (/^prop_|道具|信物/.test(text)) return 'prop_master';
  if (/_b\b|frame\s*b|尾帧|落幅/.test(text)) return 'shot_keyframe_b';
  if (/^kf_|frame\s*a|首帧|起幅|关键帧/.test(text)) return 'shot_keyframe_a';
  return 'general';
}

export function inferTargetFileName(contextText: string): string | undefined {
  const match = contextText.match(
    /\b((?:CHAR|ENV|PROP|KF|BLK|RAW|FINAL)_[A-Za-z0-9_-]+\.(?:png|jpg|jpeg|webp|mp4))\b/i,
  );
  return match?.[1];
}

export function extractActionsFromMarkdown(
  markdown: string,
  stepNumber: number,
): CoachStepActionCard[] {
  const cards: CoachStepActionCard[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  let idx = 0;

  for (const match of markdown.matchAll(fenceRegex)) {
    const lang = (match[1] ?? '').trim();
    const body = (match[2] ?? '').trim();
    if (!body) continue;
    if (
      /^(stagecut-roadmap|stagecut-actions|stagecut-blueprint-patch|json|bash|sh|zsh|powershell|ps1|cmd|bat|console|shell)$/i.test(
        lang,
      )
    ) {
      continue;
    }
    if (/^(?:mkdir\s|\$p\s*=)/i.test(body)) {
      continue;
    }

    idx += 1;
    const matchIndex = match.index ?? 0;
    const preceding = markdown.slice(Math.max(0, matchIndex - 260), matchIndex);
    const headingLine =
      preceding
        .split('\n')
        .map((l) => l.replace(/^#+\s*|\*+/g, '').trim())
        .filter((l) => l.length > 2)
        .pop() ?? `执行提示词 #${idx}`;

    const kind = inferActionKindFromText(lang, `${preceding}\n${body}`);
    const rawTargetFileName = inferTargetFileName(`${preceding}\n${body}`);
    const targetRole =
      kind === 'gemini_image'
        ? inferTargetRoleFromContext(`${preceding}\n${body}`, rawTargetFileName)
        : undefined;
    const targetFileName = rawTargetFileName
      ? normalizeTargetArchivePath(rawTargetFileName, targetRole)
      : undefined;

    cards.push({
      id: `step${stepNumber}_md_act_${idx}`,
      kind,
      title: headingLine.slice(0, 64),
      targetFileName,
      targetRole,
      promptOrCode: body,
      status: 'idle',
    });
  }

  return cards;
}

export function parseRawActionList(rawList: unknown, stepNumber: number): CoachStepActionCard[] {
  if (!Array.isArray(rawList)) return [];
  const result: CoachStepActionCard[] = [];
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const item = rawList[idx];
    if (!isRecord(item)) continue;
    const promptOrCode =
      asOptionalString(item.promptOrCode) ??
      asOptionalString(item.prompt) ??
      asOptionalString(item.code) ??
      '';
    if (!promptOrCode) continue;

    const rawKind = item.kind;
    const kind: CoachActionKind = isCoachActionKind(rawKind)
      ? rawKind
      : inferActionKindFromText('', `${asString(item.title)} ${asString(item.targetFileName)} ${promptOrCode}`);

    const rawTargetFileName = asOptionalString(item.targetFileName);
    const targetRole: CoachTargetRole | undefined = isCoachTargetRole(item.targetRole)
      ? item.targetRole
      : kind === 'gemini_image'
        ? inferTargetRoleFromContext(
            `${asString(item.title)} ${promptOrCode}`,
            rawTargetFileName,
          )
        : undefined;
    const targetFileName = rawTargetFileName
      ? normalizeTargetArchivePath(rawTargetFileName, targetRole)
      : undefined;

    result.push({
      id: asOptionalString(item.id) ?? `step${stepNumber}_act_${idx + 1}`,
      kind,
      title: asOptionalString(item.title) ?? `行动指令 ${idx + 1}`,
      targetFileName,
      targetRole,
      targetEntityId: asOptionalString(item.targetEntityId),
      promptOrCode,
      referencePaths: Array.isArray(item.referencePaths)
        ? item.referencePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined,
      status: 'idle',
    });
  }
  return result;
}

export function stripTechnicalBlocks(markdown: string): string {
  return markdown
    .replace(/```stagecut-roadmap[\s\S]*?```/gi, '')
    .replace(/```stagecut-actions[\s\S]*?```/gi, '')
    .replace(/```stagecut-blueprint-patch[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function splitOverviewAndStepOne(cleanMarkdown: string): {
  overviewMarkdown: string;
  step1Markdown: string;
} {
  const stepOneMatch = cleanMarkdown.match(
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*1\b|第\s*1\s*步|第一步)/i,
  );
  if (!stepOneMatch || stepOneMatch.index === undefined) {
    return {
      overviewMarkdown: cleanMarkdown,
      step1Markdown: cleanMarkdown,
    };
  }

  const splitIdx = stepOneMatch.index;
  const overviewPart = cleanMarkdown.slice(0, splitIdx).trim();
  const restPart = cleanMarkdown.slice(splitIdx).trim();
  return {
    overviewMarkdown: overviewPart || cleanMarkdown.slice(0, 600),
    step1Markdown: restPart || cleanMarkdown,
  };
}

export function parseStepsFromMarkdownHeadings(markdown: string): CoachStepNode[] {
  const nodes: CoachStepNode[] = [];
  const stepRegex =
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*(\d+)|第\s*(\d+)\s*步)\s*[：:.\-—]?\s*([^\n*]+)(?:\*\*)?\n([\s\S]*?)(?=(?:\n\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*\d+|第\s*\d+\s*步)\b)|$)/gi;

  for (const match of markdown.matchAll(stepRegex)) {
    const num = Number.parseInt(match[1] || match[2] || '0', 10) || nodes.length + 1;
    const rawTitle = (match[3] ?? '').replace(/\*+/g, '').trim();
    const cleanTitle =
      rawTitle.replace(/^(?:Step\s*\d+|第\s*\d+\s*步)\s*[：:.\-—]?\s*/i, '').trim() ||
      `执行步骤 ${num}`;
    const body = (match[4] ?? '').trim();
    const firstSentence =
      body
        .split('\n')
        .map((l) => l.replace(/[#*`>-]/g, '').trim())
        .find((l) => l.length >= 10) ?? cleanTitle;

    const actions = extractActionsFromMarkdown(body, num);

    nodes.push({
      stepNumber: num,
      title: cleanTitle,
      summary: firstSentence.slice(0, 120),
      status: num === 1 ? 'active' : 'locked',
      stageGroup:
        num <= 3
          ? '一、筹备与规格锁死'
          : num <= 6
            ? '二、角色与方位母版库'
            : num <= 9
              ? '三、3D 舞台与分镜关键帧'
              : '四、Flow 实拍与音画交付',
      lessonMarkdown: body,
      acceptanceCriteria: [
        `核对 Step ${num} 输出产物命名与规范目录一致`,
        '确认画幅与胶片色彩质感与全片锁死标准统一',
      ],
      actions,
      turns: [],
    });
  }

  return nodes;
}

export function parseStepReplyMarkdown(
  rawMarkdown: string,
  stepNumber: number,
): { cleanMarkdown: string; parsedActions: CoachStepActionCard[] } {
  let parsedActions: CoachStepActionCard[] = [];

  const actionFence = rawMarkdown.match(/```stagecut-actions\s*([\s\S]*?)```/i);
  if (actionFence?.[1]) {
    const parsed = parseJsonLenient(actionFence[1]);
    if (Array.isArray(parsed)) {
      parsedActions = parseRawActionList(parsed, stepNumber);
    } else if (isRecord(parsed) && Array.isArray(parsed.actions)) {
      parsedActions = parseRawActionList(parsed.actions, stepNumber);
    }
  }

  const cleanMarkdown = stripTechnicalBlocks(rawMarkdown);
  if (parsedActions.length === 0) {
    parsedActions = extractActionsFromMarkdown(cleanMarkdown, stepNumber);
  }

  return {
    cleanMarkdown,
    parsedActions,
  };
}

export function buildGeminiInitMasterPrompt(params: {
  projectTitle: string;
  projectId: string;
  episodeId: string;
  rawPremise: string;
  hook?: string;
  twist?: string;
  genre: string;
  hasExplicitGenre?: boolean;
  aspectRatio: AspectRatio;
  fps: number;
  filmStockPrompt: string;
  hasExplicitFilmStock?: boolean;
  shotCount: number;
  directorySpec: StorySopSpecRow[];
}): string {
  const spec = ASPECT_SPECS[params.aspectRatio];
  const dirList = params.directorySpec
    .map((d) => `- \`${d.folderOrKey}\`：${d.purpose}（示例：\`${d.namingExample}\`）`)
    .join('\n');
  const genreLine = params.hasExplicitGenre
    ? `- 题材定位：${params.genre}`
    : `- 题材定位：未预设，请根据上面剧情内容自动精准判断最贴合的题材与戏剧基调（暂定参考：${params.genre}）`;
  const styleLine = params.hasExplicitFilmStock
    ? `- 色彩与视觉质感母版：\`${params.filmStockPrompt}\``
    : `- 色彩与视觉质感母版：未指定，请根据剧情氛围自选最匹配的摄影色彩质感与打光风格，并写入 \`filmStockPrompt\``;
  const pitchAnchors = [
    params.hook?.trim() ? `- 锁定黄金 3 秒开场钩子：${params.hook.trim()}` : '',
    params.twist?.trim() ? `- 锁定高潮反转/情绪爆点：${params.twist.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    `你是好莱坞工业级 AI 电影制片总监兼「StageCut」实时总导演导师。我现在启动新片制作，请作为我的 1 对 1 工业制片总导演全程带我按步骤实操，绝不跳步、绝不废话。`,
    ``,
    `【本片原始剧情与创意】`,
    params.rawPremise,
    ...(pitchAnchors ? [pitchAnchors] : []),
    ``,
    `【全片强制锁定技术规格】`,
    `- 片名 / 工程：${params.projectTitle} (\`${params.projectId}\` / \`${params.episodeId}\`)`,
    genreLine,
    `- 锁定画幅与像素：\`${params.aspectRatio}\` (${spec.width} × ${spec.height})，帧率 \`${params.fps}fps\``,
    styleLine,
    `- 预期核心分镜拍数：约 ${params.shotCount} 拍（可根据戏剧张力微调）`,
    ``,
    `【StageCut 标准 7 大全中文生产目录】`,
    dirList,
    ``,
    `【本轮回复严格纪律（首轮轻量化，极速首屏）】`,
    `1. 用精炼有力的制片总监口吻，只输出 **全片规格锁死总表（简表）+ \`Step 1\` 核心教学与验收清单**，控制在 **500~900 字** 内，并在 Step 1 停住等我拍板。`,
    `2. **严禁在本轮展开 Step 2~12 的长篇讲义，严禁在 JSON 的 \`steps\` 中编写 \`actions\` 数组或任何生图/视频英文长提示词**（如 \`promptOrCode\`、\`KF_Shot*_A\`、\`CHAR_*\` 等——这些会由 StageCut 根据你的设定草案自动秒级装配，并在进入对应步骤时再按需找你精修）。`,
    `3. 在整篇回复最末尾，附上精简的 \`\`\`stagecut-roadmap\`\`\` JSON 代码块（严格按下面骨架输出，保持高信息密度、零冗余）：`,
    '```json',
    `{`,
    `  "genre": "由你为本片定调的题材定位",`,
    `  "filmStockPrompt": "Concise English color & cinematography texture lock (<= 20 words)",`,
    `  "logline": "一句话故事核",`,
    `  "openingHook3s": "黄金前3秒视觉钩子",`,
    `  "coreConflict": "核心冲突",`,
    `  "midpointReversal": "中段物理反转",`,
    `  "endingCliffhanger": "集尾悬念卡点",`,
    `  "directorNotes": "总导演视听定调（2~3句）",`,
    `  "castDrafts": [`,
    `    {`,
    `      "id": "char_lead_a",`,
    `      "name": "角色中文名",`,
    `      "role": "角色定位",`,
    `      "personalityAndArc": "性格与弧光（1句）",`,
    `      "boneStructurePrompt": "concise English face/age/hair anchor (<= 25 words)",`,
    `      "wardrobeVariants": [{ "id": "var_a_1", "name": "主造型", "wardrobePrompt": "concise English wardrobe (<= 20 words)" }],`,
    `      "heightCm": 175,`,
    `      "defaultVoice": "zh-CN-YunxiNeural"`,
    `    }`,
    `  ],`,
    `  "locationDrafts": [`,
    `    {`,
    `      "id": "loc_main",`,
    `      "name": "场景中文名",`,
    `      "roomPreset": "neon_cafe_booth | interrogation_room | executive_office | rainy_bedroom | alleyway_corner",`,
    `      "lightingMood": "光影情绪说明（1句）",`,
    `      "compassNotes": "东南西北方位布局（1句）",`,
    `      "dramaticFunction": "空间戏剧功能（1句）"`,
    `    }`,
    `  ],`,
    `  "propDrafts": [`,
    `    {`,
    `      "id": "prop_1",`,
    `      "name": "关键道具名",`,
    `      "category": "token | document | device | weapon | vehicle | other",`,
    `      "anchorPrompt": "concise English macro prop prompt (<= 20 words)",`,
    `      "storySignificance": "叙事意义（1句）"`,
    `    }`,
    `  ],`,
    `  "beats": [`,
    `    {`,
    `      "index": 1,`,
    `      "beatType": "opening_hook | escalation | turn | climax | cliffhanger",`,
    `      "sceneTitle": "场次标题",`,
    `      "locationDraftId": "loc_main",`,
    `      "characterDraftIds": ["char_lead_a"],`,
    `      "speakerName": "说话角色名",`,
    `      "narrativeText": "本拍视觉动作（1~2句）",`,
    `      "dialogue": "台词",`,
    `      "subtextAndEmotion": "潜台词",`,
    `      "shotSize": "WS | MS | MCU | CU | ECU",`,
    `      "focalLengthMm": 35,`,
    `      "cameraPreset": "master | ots_a | ots_b | closeup_a | closeup_b",`,
    `      "interpolationMode": "single | start_end",`,
    `      "durationSec": 4,`,
    `      "blockingSuggestion": "180度安全轴线调度（1句）",`,
    `      "soundAndFoley": "环境音效"`,
    `    }`,
    `  ],`,
    `  "steps": [`,
    `    {`,
    `      "stepNumber": 1,`,
    `      "stageGroup": "一、筹备与规格锁死",`,
    `      "title": "步骤标题",`,
    `      "summary": "一句话目标",`,
    `      "acceptanceCriteria": ["验收点1", "验收点2"]`,
    `    }`,
    `  ]`,
    `}`,
    '```',
    `请将 \`steps\` 控制在 **8~12 步**（按 1规格锁死 → 2故事核与节拍 → 3主角骨相母版 → 4四态定妆表 → 5场景母版 → 6道具母版 → 7 3D机位 → 8首尾关键帧 → 9可选Colab调色 → 10 Flow视频实拍 → 11配音配乐 → 12成片导出 排布），每个 step 只保留 \`stepNumber / stageGroup / title / summary / acceptanceCriteria\` 五个轻量字段，**绝对不要在 \`steps\` 里输出 \`actions\`**！现在请直接输出精简的 \`Step 1\` 教学与末尾的 \`\`\`stagecut-roadmap\`\`\`。`,
  ].join('\n');
}

export function buildGeminiNextStepPrompt(params: {
  session: GeminiCoachSession;
  completedStep: CoachStepNode;
  nextStep: CoachStepNode;
  userNote?: string;
}): string {
  const { session, completedStep, nextStep, userNote } = params;
  const spec = ASPECT_SPECS[session.aspectRatio];
  const noteLine = userNote?.trim()
    ? `导演补充拍板意见：${userNote.trim()}`
    : `我已验收确认完成 Step ${completedStep.stepNumber}（${completedStep.title}）。`;

  return [
    noteLine,
    ``,
    `现在请作为 StageCut 总导演导师，**只详细讲解下一步：\`Step ${nextStep.stepNumber}：${nextStep.title}\`**（目标概要：${nextStep.summary}）。`,
    `全片锚定规格保持不变：画幅 \`${session.aspectRatio}\` (${spec.width}×${spec.height}) · \`${session.fps}fps\` · 胶片质感 \`${session.filmStockPrompt}\`。`,
    ``,
    `请在本轮回答中精准给出：`,
    `1. **防换脸 / 防跳轴 / 色彩一致性核心原理解析**（为什么这一步要这么做）。`,
    `2. **本步标准文件命名与本地归档目录**。`,
    `3. **可直接执行的工业级行动卡指令**（若本步需生成人物/场地/关键帧图像，请给出高精英文生图 Prompt；若为重打光步骤可给 Colab 脚本；若为动态镜头可给 Google Flow Veo 3.1 运镜词）。`,
    `4. **本步验收清单**，讲完即停在 Step ${nextStep.stepNumber} 等待我执行与汇报！`,
    ``,
    `并在末尾附一个 \`\`\`stagecut-actions\`\`\` JSON 数组，列出本步每一张可一键执行的行动卡（每项含 \`id\`, \`kind\` [\`gemini_image\`|\`flow_video\`|\`colab_code\`|\`copy_prompt\`], \`title\`, \`targetFileName\`, \`targetRole\` [\`character_master\`|\`character_grid\`|\`location_master\`|\`prop_master\`|\`shot_keyframe_a\`|\`shot_keyframe_b\`|\`general\`], \`targetEntityId\`, \`promptOrCode\`）。`,
  ].join('\n');
}

export function buildGeminiAskPrompt(params: {
  session: GeminiCoachSession;
  step: CoachStepNode;
  question: string;
  blueprint?: StoryBlueprint | null;
  bible?: SeriesBible | null;
}): string {
  const { session, step, question, blueprint, bible } = params;
  const spec = ASPECT_SPECS[session.aspectRatio];

  const charList =
    bible && bible.characters.length > 0
      ? bible.characters.map(
          (c) =>
            `[id: ${c.id}] ${c.name}（${c.role ?? '角色'}：${c.boneStructurePrompt.replace(/\s+/g, ' ').trim().slice(0, 80)}）`,
        )
      : (blueprint?.castDrafts ?? []).map(
          (c) =>
            `[id: ${c.id}] ${c.name}（${c.role}：${c.boneStructurePrompt.replace(/\s+/g, ' ').trim().slice(0, 80)}）`,
        );

  const locList =
    bible && bible.locations.length > 0
      ? bible.locations.map((l) => `[id: ${l.id}] ${l.name}`)
      : (blueprint?.locationDrafts ?? []).map((l) => `[id: ${l.id}] ${l.name}`);

  const premiseExcerpt = session.rawPremise.replace(/\s+/g, ' ').trim().slice(0, 420);

  return [
    `【导演最新修改指令 / 现场追问】`,
    question,
    ``,
    `【本片故事与当前设定基准】`,
    `- 原始故事创意：${premiseExcerpt || session.overviewMarkdown.slice(0, 240)}`,
    charList.length > 0 ? `- 当前角色名单：${charList.join('；')}` : '',
    locList.length > 0 ? `- 当前拍摄空间：${locList.join('、')}` : '',
    `- 当前所在制作工位：Step ${step.stepNumber}：${step.title}（画幅 \`${session.aspectRatio}\` ${spec.width}×${spec.height} · ${session.fps}fps · \`${session.filmStockPrompt}\`）`,
    ``,
    `【执行纪律（务必严格遵守）】`,
    `1. 请**第一优先直接执行或回答上面的导演最新修改指令**；严禁无视追问重跑通用 Step 1 建表流程，**严禁输出任何 \`mkdir\` / \`bash\` / \`PowerShell\` 终端建文件夹命令**（StageCut 已自动建好 \`01~07\` 标准中文目录）。`,
    `2. 若本次指令涉及**角色替换/国籍/人名/外貌服装、场景空间、核心道具或剧情/分镜拍次改动**，请在回复最末尾附上一个 \`\`\`stagecut-blueprint-patch\`\`\` JSON 代码块（仅包含需要更新的字段，修改已有角色/场景时请务必保留原有 \`id\`；仅改动部分角色时只提交该角色即可，系统将按 \`id\` 局部合并而不覆盖其他角色），StageCut 将自动同步更新设定集、分镜台与后续全部 Step 2..12 生图提示词！`,
    `3. 若仅新增或微调当前 Step ${step.stepNumber} 的动作卡 / 生图 Prompt / Flow 运镜词 / Colab 脚本，请在末尾附上 \`\`\`stagecut-actions\`\`\` JSON 数组；无结构改动则无需附 JSON。`,
  ]
    .filter((line) => line !== undefined)
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

export function buildDynamicStepsFromRoadmapJson(
  rawSteps: unknown[],
  scaffoldSteps: CoachStepNode[],
  step1MarkdownOverride?: string,
): CoachStepNode[] {
  return rawSteps
    .filter((s): s is Record<string, unknown> => isRecord(s))
    .slice(0, 15)
    .map((s, idx) => {
      const stepNumber =
        typeof s.stepNumber === 'number' && Number.isFinite(s.stepNumber)
          ? Math.max(1, Math.round(s.stepNumber))
          : idx + 1;
      const parsedActions = parseRawActionList(s.actions, stepNumber);
      const criteria = Array.isArray(s.acceptanceCriteria)
        ? s.acceptanceCriteria.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      const matchingScaffold = scaffoldSteps.find((sc) => sc.stepNumber === stepNumber);
      return {
        stepNumber,
        title: asOptionalString(s.title) ?? matchingScaffold?.title ?? `Step ${stepNumber}`,
        summary: asOptionalString(s.summary) ?? matchingScaffold?.summary ?? '',
        status: stepNumber === 1 ? 'active' : 'locked',
        stageGroup: asOptionalString(s.stageGroup) ?? matchingScaffold?.stageGroup,
        lessonMarkdown:
          stepNumber === 1 && step1MarkdownOverride
            ? step1MarkdownOverride
            : matchingScaffold?.lessonMarkdown ??
              `### Step ${stepNumber}：${asOptionalString(s.title) ?? ''}\n\n${asOptionalString(s.summary) ?? ''}`,
        acceptanceCriteria:
          criteria.length > 0 ? criteria : matchingScaffold?.acceptanceCriteria ?? [],
        actions: parsedActions.length > 0 ? parsedActions : matchingScaffold?.actions ?? [],
        turns: [],
      };
    });
}
