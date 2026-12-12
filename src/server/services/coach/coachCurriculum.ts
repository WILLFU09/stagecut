import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../../../shared/entityMatcher';
import { ASPECT_SPECS, ROOM_PRESETS, STUDIO_DIRS } from '../../../shared/presets';
import type {
  AspectRatio,
  CoachStepActionCard,
  CoachStepNode,
  SeriesBible,
  StoryBlueprint,
  Storyboard,
  StorySopSpecRow,
} from '../../../shared/types';
import { buildColorMatchSnippet } from '../colabColorMatch';
import * as projectStore from '../projectStore';
import { inferTargetRoleFromContext } from './coachMarkdownParser';
import { isRasterImagePath, toAsciiCodeSlug } from './coachUtils';

export function buildTailoredStepsFromProductionAssets(params: {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  filmStockPrompt: string;
  blueprint: StoryBlueprint;
  bible: SeriesBible;
  storyboard: Storyboard;
  directorySpec: StorySopSpecRow[];
  colabDrivePath?: string;
}): CoachStepNode[] {
  const {
    projectId,
    episodeId,
    aspectRatio,
    fps,
    filmStockPrompt,
    blueprint,
    bible,
    storyboard,
    directorySpec,
    colabDrivePath,
  } = params;
  const spec = ASPECT_SPECS[aspectRatio];
  const charA = bible.characters[0];
  const charB = bible.characters[1];
  const locMain = bible.locations[0];
  const propMain = bible.props[0];

  const charMasterActions: CoachStepActionCard[] = bible.characters.map((ch, idx) => {
    const slug = toAsciiCodeSlug(ch.id, `Char${idx + 1}`);
    return {
      id: `act_char_master_${ch.id}`,
      kind: 'gemini_image',
      title: `生成「${ch.name}」骨相定妆母版图`,
      targetFileName: `${STUDIO_DIRS.mastersCharacters}/CHAR_${slug}_Master.png`,
      targetRole: 'character_master',
      targetEntityId: ch.id,
      promptOrCode: [
        `Ultra-detailed cinema character master portrait of ${ch.name} (${ch.boneStructurePrompt}),`,
        `neutral dark slate studio background, sharp key light highlighting facial bone structure and natural skin pores,`,
        `wearing ${ch.variants[0]?.wardrobePrompt ?? 'signature contemporary outfit'},`,
        `shot on 85mm prime lens, ${filmStockPrompt}, photorealistic film still, zero text or watermarks.`,
      ].join(' '),
      status: isRasterImagePath(ch.masterImage) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(ch.masterImage) ? ch.masterImage : undefined,
    };
  });

  const charGridActions: CoachStepActionCard[] = bible.characters.map((ch, idx) => {
    const slug = toAsciiCodeSlug(ch.id, `Char${idx + 1}`);
    const v0 = ch.variants[0];
    return {
      id: `act_char_grid_${ch.id}`,
      kind: 'gemini_image',
      title: `生成「${ch.name}」2×2 四态同构定妆表`,
      targetFileName: `${STUDIO_DIRS.mastersCharacters}/CHAR_${slug}_2x2.png`,
      targetRole: 'character_grid',
      targetEntityId: ch.id,
      referencePaths: isRasterImagePath(ch.masterImage) ? [ch.masterImage!] : undefined,
      promptOrCode: [
        `Strict 2x2 orthogonal character turnaround reference sheet of ${ch.name} (${ch.boneStructurePrompt}),`,
        `preserving exact identical face, hairline, and proportions across all 4 quadrants on neutral dark studio backdrop:`,
        `Top-Left: Front 0-degree full-body view; Top-Right: 45-degree 3/4 medium view;`,
        `Bottom-Left: 90-degree side profile; Bottom-Right: 180-degree back structure view.`,
        `Wardrobe: ${v0?.wardrobePrompt ?? 'tailored cinema wardrobe'}. ${filmStockPrompt}, crisp detail, no text labels.`,
      ].join(' '),
      status: isRasterImagePath(v0?.gridImage2x2) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(v0?.gridImage2x2) ? v0?.gridImage2x2 : undefined,
    };
  });

  const locationActions: CoachStepActionCard[] = bible.locations.map((loc, idx) => {
    const slug = toAsciiCodeSlug(loc.roomPreset || loc.id, `Set${idx + 1}`);
    const presetSpec = ROOM_PRESETS[loc.roomPreset];
    return {
      id: `act_loc_master_${loc.id}`,
      kind: 'gemini_image',
      title: `生成「${loc.name}」方位锁定场景母版`,
      targetFileName: `${STUDIO_DIRS.mastersLocations}/ENV_${slug}_Master.png`,
      targetRole: 'location_master',
      targetEntityId: loc.id,
      promptOrCode: [
        `Empty architectural cinema master set establishing shot of ${loc.name} (${presetSpec.nameEn}),`,
        `compass-locked spatial geometry: ${presetSpec.compassSummaryEn},`,
        `lighting design: ${presetSpec.lightingDefaultEn} (${loc.lightingMood}),`,
        `aspect ratio ${aspectRatio}, shot on 24mm anamorphic wide lens, ${filmStockPrompt}, no characters in frame, zero text.`,
      ].join(' '),
      status: isRasterImagePath(loc.conceptImage) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(loc.conceptImage) ? loc.conceptImage : undefined,
    };
  });

  const propActions: CoachStepActionCard[] =
    bible.props.length > 0
      ? bible.props.map((pr, idx) => {
          const slug = toAsciiCodeSlug(pr.id, `Prop${idx + 1}`);
          return {
            id: `act_prop_master_${pr.id}`,
            kind: 'gemini_image',
            title: `生成「${pr.name}」关键道具微距母版`,
            targetFileName: `${STUDIO_DIRS.mastersProps}/PROP_${slug}_Ref.png`,
            targetRole: 'prop_master',
            targetEntityId: pr.id,
            promptOrCode: [
              `Isolated hero cinema prop macro studio reference of ${pr.name} (${pr.anchorPrompt}),`,
              `resting on dark matte charcoal velvet surface, crisp rim lighting showing tactile surface scratches and material grain,`,
              `85mm macro prime lens, ${filmStockPrompt}, zero text or scale rulers.`,
            ].join(' '),
            status: isRasterImagePath(pr.referenceImage) ? 'done' : 'idle',
            resultRelativePath: isRasterImagePath(pr.referenceImage) ? pr.referenceImage : undefined,
          };
        })
      : [
          {
            id: 'act_prop_note_empty',
            kind: 'copy_prompt',
            title: '本集关键视觉线索确认',
            targetRole: 'general',
            promptOrCode: `本集聚焦人物心理交锋，如剧情涉及特定证物/信物，可在「设定集」随时追加道具并锁定微距材质。`,
            status: 'idle',
          },
        ];

  const keyframeActions: CoachStepActionCard[] = [];
  const flowActions: CoachStepActionCard[] = [];

  for (const shot of storyboard.shots) {
    const shotCode = `Shot${String(shot.index).padStart(2, '0')}`;
    const kfAReady = shot.keyframeACandidates.find((c) => isRasterImagePath(c.path));
    keyframeActions.push({
      id: `act_kf_a_${shot.id}`,
      kind: 'gemini_image',
      title: `生成 ${shotCode} 起幅首帧 (Frame A · ${shot.shotSize})`,
      targetFileName: `${STUDIO_DIRS.keyframes}/KF_${shotCode}_A.png`,
      targetRole: 'shot_keyframe_a',
      targetEntityId: shot.id,
      promptOrCode: [
        `Cinematic film frame A for ${shotCode} (${shot.title ?? shot.id}),`,
        `strictly preserving exact facial identity and wardrobe from attached character reference sheets and exact spatial layout from attached environment master and 3D blockout:`,
        shot.veoPrompt,
        `Aspect ratio ${aspectRatio}, ${filmStockPrompt}, single pristine movie frame, zero subtitles.`,
      ].join(' '),
      status: kfAReady ? 'done' : 'idle',
      resultRelativePath: kfAReady?.path,
    });

    if (shot.interpolationMode === 'start_end') {
      const kfBReady = shot.keyframeBCandidates.find((c) => isRasterImagePath(c.path));
      keyframeActions.push({
        id: `act_kf_b_${shot.id}`,
        kind: 'gemini_image',
        title: `生成 ${shotCode} 落幅尾帧 (Frame B · ${shot.shotSize})`,
        targetFileName: `${STUDIO_DIRS.keyframes}/KF_${shotCode}_B.png`,
        targetRole: 'shot_keyframe_b',
        targetEntityId: shot.id,
        promptOrCode: [
          `Cinematic film end frame B for ${shotCode}, continuous physical culmination following Frame A (${shot.motionDescription}):`,
          `identical lighting temperature, identical actor wardrobe and location geometry with zero 180-degree axis flip,`,
          `${shot.veoPrompt}. Aspect ratio ${aspectRatio}, ${filmStockPrompt}, zero subtitles.`,
        ].join(' '),
        status: kfBReady ? 'done' : 'idle',
        resultRelativePath: kfBReady?.path,
      });
    }

    flowActions.push({
      id: `act_flow_${shot.id}`,
      kind: 'flow_video',
      title: `发送 ${shotCode} 运镜词至 Google Flow (Veo 3.1)`,
      targetFileName: `${STUDIO_DIRS.videos}/RAW_${shotCode}_Take1.mp4`,
      targetRole: 'general',
      targetEntityId: shot.id,
      promptOrCode: shot.veoPrompt,
      status: 'idle',
    });
  }

  const projectDir = projectStore.getProjectDir(projectId);
  const colabDriveDir = colabDrivePath ?? projectStore.toColabDrivePath(projectDir);
  const colabRelightSnippet = buildColorMatchSnippet(projectId, episodeId, colabDriveDir);

  const dirSpecTable = [
    '| 标准目录路径 | 用途说明 | 推荐命名规范 |',
    '| :--- | :--- | :--- |',
    ...directorySpec.map((r) => `| \`${r.folderOrKey}\` | ${r.purpose} | \`${r.namingExample}\` |`),
  ].join('\n');

  return [
    {
      stepNumber: 1,
      title: '建立本地极速工程目录与全片技术规格锁',
      summary: `锁死 ${aspectRatio} (${spec.width}×${spec.height}) · ${fps}fps · ${filmStockPrompt}`,
      status: 'active',
      stageGroup: '一、筹备与规格锁死',
      lessonMarkdown: [
        `### Step 1：建立本地极速工程目录与全片规格锁`,
        `已为项目 **${projectId}** 在本地工作区自动创建 7 大全中文生产目录与 \`${STUDIO_DIRS.system}/\` 系统档案库，全部媒体资产按 01~07 编号本地极速归档；随时可在界面点击「同步到 G 盘」，于 Google Drive 生成完全一致的 \`01~07\` 中文规范文件夹。`,
        ``,
        `- **画幅与像素锁**：\`${aspectRatio}\` → \`${spec.width} × ${spec.height}\`（4 像素整除对齐，确保硬件编码零色彩偏移）`,
        `- **帧率与时间基**：\`${fps}fps\` 电影标准帧率`,
        `- **全片胶片母版**：\`${filmStockPrompt}\``,
        ``,
        dirSpecTable,
      ].join('\n'),
      acceptanceCriteria: [
        '确认 01~07 中文标准文件夹与 99_系统工程档案 已自动创建完毕',
        `确认画幅 ${aspectRatio} 与胶片质感「${filmStockPrompt.slice(0, 32)}」无误`,
      ],
      actions: [
        {
          id: 'step1_spec_copy',
          kind: 'copy_prompt',
          title: '复制全片摄影规格锚点词（随手粘贴校验）',
          targetRole: 'general',
          promptOrCode: `Aspect Ratio: ${aspectRatio} (${spec.width}x${spec.height}), ${fps}fps, Color Anchor: ${filmStockPrompt}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 2,
      title: '拍板全片故事核与黄金 3 秒戏剧脊椎',
      summary: blueprint.logline || blueprint.rawPremise.slice(0, 90),
      status: 'locked',
      stageGroup: '一、筹备与规格锁死',
      lessonMarkdown: [
        `### Step 2：戏剧脊椎与情绪节拍拍板`,
        `- **一句话故事核 (Logline)**：${blueprint.logline}`,
        `- **黄金前 3 秒钩子**：${blueprint.openingHook3s}`,
        `- **中段核心冲突与反转**：${blueprint.coreConflict} ➔ ${blueprint.midpointReversal}`,
        `- **集尾悬念卡点**：${blueprint.endingCliffhanger}`,
      ].join('\n'),
      acceptanceCriteria: [
        '开场前 3 秒具有强视觉反差或情绪悬念',
        '中段物理反转可被摄影机直观拍到（非纯心理旁白）',
      ],
      actions: [
        {
          id: 'step2_logline_copy',
          kind: 'copy_prompt',
          title: '复制本集故事核与导演阐述',
          targetRole: 'general',
          promptOrCode: `${blueprint.logline}\n反转：${blueprint.midpointReversal}\n悬念：${blueprint.endingCliffhanger}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 3,
      title: '生成主演面部骨相母版图（防切镜换脸第一步）',
      summary: `为 ${bible.characters.map((c) => c.name).join('、')} 锁定中性光骨相母版`,
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 3：锁定角色骨相母版（Character Master Portraits）`,
        `切镜换脸的根源在于没有统一的“人脸上帝档案”。请点击下方行动卡，让网页 Gemini 在中性影棚光下生成每位主演的正面骨相母版，结果将自动保存至 \`${STUDIO_DIRS.mastersCharacters}/\` 并回填至「设定集」。`,
      ].join('\n'),
      acceptanceCriteria: [
        `每位主演（${charA?.name ?? '主角A'}${charB ? `、${charB.name}` : ''}）均已生成清晰骨相母版 PNG`,
        '五官特征、发型轮廓与肤质符合剧集时代设定',
      ],
      actions: charMasterActions,
      turns: [],
    },
    {
      stepNumber: 4,
      title: '生成 2×2 四态同构角色定妆表（正面/斜侧/正侧/背面）',
      summary: '基于骨相母版一键派生正侧背四视角同构资产',
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 4：生成 2×2 四态同构定妆表`,
        `服务端会自动把 Step 3 生成的角色母版图作为参考附件粘贴喂给网页 Gemini，强制生成「左上正面 0° / 右上 45° / 左下 90° 正侧 / 右下 180° 背面」四格同构参考表。`,
      ].join('\n'),
      acceptanceCriteria: [
        '四格内服装领口、配饰、发型高度一致',
        '已自动回填至「设定集」角色变体 `gridImage2x2`',
      ],
      actions: charGridActions,
      turns: [],
    },
    {
      stepNumber: 5,
      title: '生成东南西北方位锁定的空景场景母版',
      summary: `锁定「${locMain?.name ?? '主场景'}」空间坐标与光源色温`,
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 5：空间方位与空景环境母版（Location Master）`,
        `先生成一张**无人空镜建筑空间图**，锁定门窗、桌椅和光源的绝对方位（${locMain?.compassNotes ?? '北侧主景，南侧摄影区'}），避免后续正反打切镜时背景窗户左右瞬移。`,
      ].join('\n'),
      acceptanceCriteria: [
        '空景图中无多余路人穿帮',
        '光源方向与冷暖色温已作为全片空间基准锁定',
      ],
      actions: locationActions,
      turns: [],
    },
    {
      stepNumber: 6,
      title: '生成关键叙事道具微距参考母版',
      summary: propMain ? `锁定「${propMain.name}」材质纹理与尺度` : '确认场景关键细节物料',
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 6：关键道具微距母版（Prop Macro Anchor）`,
        `当 85mm 特写镜头切向关键信物、文件或杯盏时，预先锁定道具材质与破损细节，能彻底消除 AI 随机涂改纹理的问题。`,
      ].join('\n'),
      acceptanceCriteria: [
        '核心道具外观材质已清晰独立定稿并回填设定集',
      ],
      actions: propActions,
      turns: [],
    },
    {
      stepNumber: 7,
      title: '核对 3D 导演台站位与 180° 防跳轴三机位草图',
      summary: `已自动部署 ${storyboard.shots.length} 拍防跳轴机位，可导出至 ${STUDIO_DIRS.blockouts}`,
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 7：3D 舞台站位调度与 180° 轴线锁定`,
        `系统已同步在 **3D 导演台** 与 **分镜台** 铺开 \`${storyboard.shots.length}\` 拍调度。所有机位严格锁定在两人连线的同一安全半区（Master / OTS-A / OTS-B）。`,
        ``,
        `> **提示**：进入「3D 导演台」点击「一键导出本场全部镜头 A/B 草图」（自动保存至 \`${STUDIO_DIRS.blockouts}/\`），进入 Step 8 后每拍生图卡将自动挂载对应构图草图！`,
      ].join('\n'),
      acceptanceCriteria: [
        '3D 导演台中双人视线方向（Eyeline）不撞车',
        '本场镜头已批量导出 3D 构图草图',
      ],
      actions: [
        {
          id: 'step7_blocking_summary',
          kind: 'copy_prompt',
          title: '复制本集机位调度与焦段总表',
          targetRole: 'general',
          promptOrCode: storyboard.shots
            .map((s) => `Shot ${s.index} [${s.shotSize} ${s.focalLengthMm}mm ${s.cameraPreset}]: ${s.actionSummary}`)
            .join('\n'),
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 8,
      title: '参考母版与 3D 草图生成同构首尾关键帧 (Frame A / B)',
      summary: `自动挂载角色 2×2、场景母版与 3D 构图草图，支持一键串行批处理`,
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 8：多图参考生成同构首尾关键帧`,
        `支持一键串行批量生成或逐拍微调：StageCut 会自动打包 \`${STUDIO_DIRS.masters}/\` 里的角色 2×2 表、场地空景图（以及 \`${STUDIO_DIRS.blockouts}/*.png\` 本镜 3D 构图草图）送入 Flow/Gemini 生成高清首尾帧，每拍 A 帧落盘后自动链入 B 帧参考！`,
      ].join('\n'),
      acceptanceCriteria: [
        '核心拍次均已生成面部、衣着、环境光影高度统一的首尾关键帧',
        '分镜台对应镜头状态已更新为 keyframe_ready',
      ],
      actions: keyframeActions,
      turns: [],
    },
    {
      stepNumber: 9,
      title: '可选：用 Colab 统一相邻镜头的色调',
      summary: '针对反差不一致的帧提供轻量级色彩/阴影统一脚本',
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 9：可选光影统一与影调微调`,
        '选用要校色的关键帧并同步到 G 盘。在「更多工具」下载 Colab 校色笔记本，用 Colab 打开并运行。也可以直接复制下方脚本到 Colab。处理完成后再同步一次，校色图会登记为各自镜头的候选版本。',
      ].join('\n'),
      acceptanceCriteria: [
        '相邻镜头人物肤色明暗与背景色温视觉连贯',
      ],
      actions: [
        {
          id: 'step9_colab_script',
          kind: 'colab_code',
          title: '按参考镜头校色并回填候选图',
          targetRole: 'general',
          promptOrCode: colabRelightSnippet,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 10,
      title: '一键发送五层 Veo 3.1 运镜词至 Google Flow 实拍',
      summary: '在 Google Flow 投入首尾帧 + 5 层结构化运镜词，支持顺序批量实拍与自动入库',
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 10：Google Flow (Veo 3.1) 动态表演与运镜实拍`,
        `点击上方串行队列或单镜卡片即可直接唤醒浏览器打开 \`https://flow.google.com/\` 并自动挂载首尾关键帧与 5 层结构化英文运镜 Prompt。视频渲染完成或点击下载后，将自动回传挂载到对应镜头候选槽！`,
      ].join('\n'),
      acceptanceCriteria: [
        '所有镜头均在 Google Flow 完成 Veo 3.1 动态生成',
        'MP4 素材已自动归档至对应镜头的 videoCandidates',
      ],
      actions: flowActions,
      turns: [],
    },
    {
      stepNumber: 11,
      title: '逐拍合成对白 TTS 与 Demucs/FFmpeg 环境声干声分离',
      summary: '在底部四轨时间线对齐 A1 对白与 A2 纯净环境音',
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 11：角色配音与双轨音频分离`,
        `前往「分镜台 / 时间线」为有台词的拍次一键生成 \`edge-tts\`（或本地语音克隆）对白，并对 Flow 导出的视频执行干声分离，避免原声杂音掩盖人声对白。`,
      ].join('\n'),
      acceptanceCriteria: [
        '所有对白镜头已完成 TTS 对白与环境声底噪分离',
        'A1 人声与 A2 环境音比例平衡无破音',
      ],
      actions: [
        {
          id: 'step11_dialogue_sheet',
          kind: 'copy_prompt',
          title: '复制全集对白与拟音 (Foley) 清单',
          targetRole: 'general',
          promptOrCode: storyboard.shots
            .map((s) => `Shot ${s.index}: ${s.dialogue ? `“${s.dialogue}”` : '(纯动作反应拍)'} | 拟音: ${s.motionDescription}`)
            .join('\n'),
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 12,
      title: '导出达芬奇 FCPXML / 剪映 5.9 草稿或 24fps 多轨样片',
      summary: `完成粗剪交付至 ${STUDIO_DIRS.exports}`,
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 12：全流程成片合成与 NLE 工业交接`,
        `在右上角或底部时间线导出面板中，一键生成 **${aspectRatio} ${fps}fps 粗剪样片 MP4**、**剪映 5.9 纯文本草稿** 或 **DaVinci Resolve FCPXML v1.9**（附 UTF-8 字幕文件），完成全片交付闭环！`,
      ].join('\n'),
      acceptanceCriteria: [
        '已完成至少一种成片或 NLE 工程导出（MP4 / 剪映 / FCPXML）',
        '画面、字幕、音轨全程音画同步且无黑场/奇数分辨率报错',
      ],
      actions: [
        {
          id: 'step12_export_checklist',
          kind: 'copy_prompt',
          title: '复制最终母版交付参数校验表',
          targetRole: 'general',
          promptOrCode: `Project: ${projectId} (${episodeId}) | Resolution: ${spec.width}x${spec.height} (${aspectRatio}) | Frame Rate: ${fps}fps | Stock: ${filmStockPrompt}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
  ];
}

function extractQuotedEntityLabel(title: string): string | undefined {
  const m = title.match(/[「『"]([^「」『』"]{1,48})[」』"]/);
  return m?.[1]?.trim() || undefined;
}

function isCanonicalManagedActionId(actionId: string): boolean {
  return /^(?:act_char_master|act_char_grid|act_loc_master|act_prop_master|act_kf_a|act_kf_b|act_veo)_/i.test(
    actionId.trim(),
  );
}

export function reconcileActionsWithMaterializedAssets(
  steps: CoachStepNode[],
  bible: SeriesBible,
  storyboard: Storyboard,
): CoachStepNode[] {
  return steps.map((step) => {
    const updatedActions = step.actions.map((action, aIdx) => {
      if (action.kind !== 'gemini_image') {
        return action;
      }

      let targetEntityId = action.targetEntityId;
      const role = action.targetRole ?? inferTargetRoleFromContext(
        `${action.title} ${action.promptOrCode}`,
        action.targetFileName,
      );
      const isCanonical = isCanonicalManagedActionId(action.id);
      const quotedLabel = extractQuotedEntityLabel(action.title);
      const allowLlmAliasReconcile = Boolean(targetEntityId && !isCanonical);

      if (role === 'character_master' || role === 'character_grid') {
        let matched = resolveCharacterTarget(bible.characters, {
          targetEntityId,
          actionId: action.id,
          targetFileName: action.targetFileName,
          title: action.title,
          fallbackIndex: targetEntityId ? undefined : aIdx,
        });
        if (!matched && allowLlmAliasReconcile) {
          const fuzzy = resolveCharacterTarget(bible.characters, {
            targetFileName: action.targetFileName,
            title: action.title,
          });
          if (fuzzy) {
            const fuzzyShort = (fuzzy.name.split(/[（(]/)[0] ?? fuzzy.name).trim().toLowerCase();
            const quotedShort = quotedLabel
              ? (quotedLabel.split(/[（(]/)[0] ?? quotedLabel).trim().toLowerCase()
              : undefined;
            if (!quotedShort || fuzzyShort === quotedShort || fuzzy.name.trim().toLowerCase() === quotedLabel!.toLowerCase()) {
              matched = fuzzy;
            }
          }
        }
        if (matched) {
          targetEntityId = matched.id;
        }
      } else if (role === 'location_master') {
        let matched = resolveLocationTarget(bible.locations, {
          targetEntityId,
          actionId: action.id,
          targetFileName: action.targetFileName,
          title: action.title,
          allowFallbackWhenUnspecified: !targetEntityId,
        });
        if (!matched && allowLlmAliasReconcile) {
          matched = resolveLocationTarget(bible.locations, {
            targetFileName: action.targetFileName,
            title: action.title,
          });
        }
        targetEntityId = matched?.id ?? targetEntityId;
      } else if (role === 'prop_master') {
        let matched = resolvePropTarget(bible.props, {
          targetEntityId,
          actionId: action.id,
          targetFileName: action.targetFileName,
          title: action.title,
          allowFallbackWhenUnspecified: !targetEntityId,
        });
        if (!matched && allowLlmAliasReconcile) {
          matched = resolvePropTarget(bible.props, {
            targetFileName: action.targetFileName,
            title: action.title,
          });
        }
        targetEntityId = matched?.id ?? targetEntityId;
      } else if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
        let matched = resolveShotTarget(storyboard.shots, {
          targetEntityId,
          actionId: action.id,
          targetFileName: action.targetFileName,
          title: action.title,
          fallbackIndex: targetEntityId ? undefined : aIdx,
        });
        if (!matched && allowLlmAliasReconcile) {
          matched = resolveShotTarget(storyboard.shots, {
            targetFileName: action.targetFileName,
            title: action.title,
          });
        }
        if (matched) {
          targetEntityId = matched.id;
        }
      }

      return {
        ...action,
        targetRole: role,
        targetEntityId,
      };
    });

    return {
      ...step,
      actions: updatedActions,
    };
  });
}
