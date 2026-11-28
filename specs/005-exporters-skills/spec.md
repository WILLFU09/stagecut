# 功能规范：M5 · 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills

**Feature Branch**: `005-exporters-skills`

**Created**: 2026-11-28

**Status**: Approved

**Input**: 用户需求描述：构建 M5 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills，涵盖达芬奇 / Premiere 多轨 `FCPXML v1.9` + `.srt` 导出器、剪映 5.9 / CapCut 明文 `draft_content.json` + `draft_meta_info.json` 多轨草稿目录导出器、硬件加速且带环境音闪避与 Windows 中文/盘符冒号安全 `cwd` 字幕烧录的 `FFmpeg` 粗剪 MP4 导出器、双入口剧本工坊 `ScriptWorkshopModal.tsx`（一句话原创 `Idea2Drama` + 小说章节改编 `Novel2Drama`）、多宿主协同规则（`GEMINI.md`、`AGENTS.md`、`CLAUDE.md`）、`.agents/skills/stagecut-*/SKILL.md` 四大专职影视技能包，以及端到端冒烟验证脚本 `tools/smoke_test.ts`。

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 一键导出专业非编多轨工程：FCPXML v1.9 与剪映 5.9 / CapCut 明文草稿 (Priority: P1)

作为一名完成分镜挑选、角色配音与环境音拆离的影视/短剧导演，我希望在导出面板中一键生成可直接导入 DaVinci Resolve / Adobe Premiere Pro 的多轨 `FCPXML v1.9` 时间线工程（附带外挂 `.srt` 字幕），或一键生成剪映专业版 5.9 / CapCut 可直接识别打开的明文多轨草稿目录（包含 `draft_content.json` 与 `draft_meta_info.json`），让视频画面轨、角色对白轨、纯净环境音效轨与台词字幕轨按精确时间码分层对齐，无需在剪辑软件里重新手动拖入几十个零散素材逐一对齐。

**Why this priority**: AI 短剧生产的最后一公里是专业精剪、调色与花字包装；原生支持国际非编标准 `FCPXML` 与国内短剧主力工具“剪映明文多轨草稿”，能够将导演后期组接时间从数小时压缩至数秒。

**Independent Test**: 使用预置 4 镜演示工程或任意含视频/首帧图、对白音轨、环境音轨及台词的剧集，在导出弹窗中分别点击导出 `FCPXML` 与剪映草稿，独立校验生成的 `.fcpxml` 符合 v1.9 多轨道结构且配套 `.srt` 时间轴连续，校验生成的剪映草稿目录同时包含合法的 `draft_content.json` 与 `draft_meta_info.json`，且画幅宽高严格匹配 `9:16`、`16:9` 或 `2.39:1` 偶数分辨率规范。

**Acceptance Scenarios**:

1. **Given** 当前剧集包含至少一个分镜及关联的视频（或激活首帧图）、角色对白音轨、分离环境音轨与台词文本，**When** 导演在导出中心（`ExportModal`）选择导出 `FCPXML v1.9` 工程，**Then** 系统在项目导出目录生成结构合法的 `.fcpxml` 文件与同目录 UTF-8 `.srt` 字幕文件，主故事线放置各镜头画面片段，挂载轨道分别对齐角色对白轨（`A1`）与环境音效轨（`A2`），所有素材引用路径准确可解析。
2. **Given** 当前剧集已设定画幅（`9:16`、`16:9` 或 `2.39:1`）并具备分镜画面、多轨音频与台词，**When** 导演选择导出剪映 5.9 / CapCut 明文多轨草稿，**Then** 系统生成独立草稿目录并写入明文 `draft_content.json` 与 `draft_meta_info.json`（若设置中配置了有效的 `jianyingDraftRoot` 则同步写入剪映草稿根目录），微秒时间轴上分层排布视频轨、台词文本轨、角色配音轨与降噪/闪避后的环境音效轨。
3. **Given** 分镜表中某镜头尚未生成动态视频、仅存在首帧图或纯分镜描述，**When** 导演执行 `FCPXML` 或剪映草稿导出，**Then** 导出器自动以该镜头的激活首帧静帧图（或自动合成的场记占位图）按设定镜头时长填充画面轨，绝不发生时间轴断裂、后续镜头错位或导出崩溃。

---

### User Story 2 - 硬件加速、环境音自动闪避与 Windows 中文路径安全的粗剪 MP4 导出 (Priority: P2)

作为一名需要快速向制片人、编剧或团队群组发送样片审看的导演，我希望无需打开大型非编软件，即可直接在 StageCut 内利用本机探测到的最优硬件编码器一键合成带硬字幕烧录、角色对白清晰且环境音效自动压低（闪避）的完整粗剪 `.mp4` 成片；即使我的项目存放在包含中文字符、空格与盘符冒号的 Windows 目录（例如 `C:\Users\...\综合\stagecut`）下，字幕烧录与音画合成也必须一次成功。

**Why this priority**: 即时审片样片（Rough Cut）是导演验证分镜节奏、对白口吻与轴线连贯性的最快手段；而 Windows 平台带盘符冒号与中文目录导致字幕滤镜报错是桌面音视频工具最常见的高频痛点，必须在架构层彻底根除。

**Independent Test**: 在包含中文目录名与盘符冒号的 Windows 工作区下，对多镜头剧集执行“导出带字幕粗剪 MP4”操作，验证产出的 `.mp4` 视频分辨率与工程画幅严格一致（含 `2.39:1` 的 `1920×804` 偶数尺寸）、内嵌烧录中英字幕、对白期间环境音效自动压低，且当硬件编码器不可用时可自动降级至软件编码顺利产出成片。

**Acceptance Scenarios**:

1. **Given** 剧集包含多个分镜视频（或首帧静帧兜底）、角色配音轨 `dialogue`、纯净环境音轨 `ambience` 及台词文本，**When** 导演点击导出粗剪 MP4，**Then** 系统自动按镜头归一化分辨率与帧率，在对白发声区间对环境音效执行音量闪避（Ducking）混音，拼接全片并烧录清晰字幕，输出标准可播放的 H.264 `.mp4` 文件。
2. **Given** 项目运行在带有盘符冒号与中文字符路径的操作系统环境中（如 `C:\Users\caesa\Desktop\综合\stagecut`），**When** 粗剪导出器执行 `.srt` 字幕烧录滤镜，**Then** 系统通过切换子进程工作目录（`cwd`）并使用纯相对文件名引用字幕文件，100% 规避路径冒号转义冲突与中文字符乱码/找不到文件错误。
3. **Given** 硬件体检已选出首选硬件编码器（如 `h264_nvenc`、`h264_videotoolbox`、`h264_amf`、`h264_qsv`）或用户在设置中指定了编码器覆盖，**When** 执行粗剪视频编码渲染，**Then** 系统优先采用目标硬件编码器加速输出；若硬件编码器因驱动并发限制或参数不兼容返回非零状态，系统自动无感回退至 `libx264` 完成渲染并交付成片。

---

### User Story 3 - 双入口剧本工坊、多宿主协同规则、4 大影视专职 Skills 与端到端冒烟自检 (Priority: P3)

作为一名从零构思新剧或手握网文小说准备影视化改编的创作者，我希望打开内置的“双入口剧本工坊（`ScriptWorkshopModal`）”，既能输入一句话灵感（`Idea2Drama`）快速搭建新集分镜骨架与派发编剧工单，也能粘贴整章小说原文（`Novel2Drama`）自动提炼角色/场景/道具草案并派发改编任务；同时，无论我在 Antigravity、Claude Code 还是 Cursor / Codex 中打开本仓库，都能即刻唤醒内置的根目录多宿主规则（`GEMINI.md`、`CLAUDE.md`、`AGENTS.md`）与 `.agents/skills/stagecut-*/SKILL.md` 四大专职技能包完成生图、3D 场记与防穿帮审片，并通过一键冒烟测试验证整座工作站从建库到导出的全链路健康度。

**Why this priority**: 将前期剧本孵化、多宿主 AI 编程助手的领域专业化指令体系（尤其是 Antigravity 内置零密钥生图桥接）与自动化全链路冒烟测试合拢，使 StageCut 真正成为开箱即用、可自证稳定的开源 AI 导演工作站。

**Independent Test**: 在前端打开 `ScriptWorkshopModal` 分别体验“一句话原创”与“小说章节改编”双入口创建分镜/工单流程；检查根目录三大宿主规则文件与 4 个 `stagecut-*` 技能包结构完整性；在命令行运行 `npm.cmd run test:smoke` 验证端到端测试脚本以退出码 `0` 跑通全部核心链路。

**Acceptance Scenarios**:

1. **Given** 导演打开双入口剧本工坊弹窗（`ScriptWorkshopModal`），**When** 在“一句话原创（`Idea2Drama`）”入口输入故事核心脑洞、题材风格、目标画幅与预计镜头数并提交，**Then** 系统生成初始化剧集/分镜骨架或结构化编剧工单写入 `agent_queue.json`，并提供一键复制唤醒宿主 `stagecut-idea2drama` 技能的执行指令。
2. **Given** 导演在剧本工坊切换至“小说章节改编（`Novel2Drama`）”入口，**When** 粘贴小说章节正文并提交改编配置，**Then** 系统保存章节源文本、提取基础场次草案并向 `agent_queue.json` 写入关联 `stagecut-novel2drama` 技能的改编与资产提取工单。
3. **Given** 开发者或导演使用 Antigravity、Claude Code 或 Cursor / Codex 打开 StageCut 仓库根目录，**When** 宿主加载项目规则与技能目录，**Then** 根目录存在内容详实且契约严格对齐的 `GEMINI.md`（深度集成 Antigravity 内置 `image-generator` 消费 `agent_queue.json` 回填 `2×2` 角色设定图与首尾帧）、`AGENTS.md`、`CLAUDE.md`，以及 `.agents/skills/` 下 4 个 `stagecut-*` 专职技能包（覆盖一句话原创、小说章节改编、剧集美术圣经、3D 摄影场记与 AI 防穿帮审片）。
4. **Given** 全仓模块组装完成，**When** 执行端到端冒烟验证脚本 `tools/smoke_test.ts`，**Then** 脚本自动依次验证硬件自适应体检、样板戏《霓虹雨夜：第零号审讯》生成与契约校验、工单与音轨管线、以及 `FCPXML`、剪映明文草稿、`FFmpeg` 带字幕粗剪 MP4 三大导出产物非空有效，全部断言通过并以状态码 `0` 退出。

---

### Edge Cases

- **Windows 盘符冒号与中文目录导致的字幕烧录崩溃**：`FFmpeg` 的 `subtitles`（`libass`）滤镜在解析形如 `C:\Users\caesa\Desktop\综合\...` 的绝对路径时会把 `C:` 中的冒号误判为滤镜参数分隔符，且易受系统非 UTF-8 代码页影响；必须通过在导出目录内写入 UTF-8 `subtitles.srt` 并将子进程 `cwd` 设为该导出目录、仅传入 `subtitles=subtitles.srt` 相对文件名来彻底规避。
- **`2.39:1` 宽银幕画幅奇数像素陷阱**：`1920 / 2.39 ≈ 803.3`，若四舍五入为奇数高度会导致全部硬件 H.264 编码器与部分非编时间线报错；三大导出器必须严格复用共享画幅常量 `1920×804`（4 的整数倍偶数宽高）。
- **缺省媒体与缺省音轨混合编排**：同一集中可能部分镜头已有生成视频与三轨音频、部分镜头仅有 3D 构图草图或首帧图且无配音；导出器必须逐镜归一化为统一编码参数（同分辨率、同帧率、同采样率双声道音轨，无音轨镜头补齐静音轨），严禁拼接时产生音画不同步或花屏。
- **台词内含特殊符号转义**：镜头台词包含 `<`、`>`、`&`、`"`、换行符或双语混排标点时，`FCPXML` 必须执行严格 XML 实体转义，剪映 JSON 必须保证合法序列化，`.srt` 时间码与序号必须严格递增且空台词镜头自动跳过字幕块而不生成空白黑底框。
- **剪映草稿目录未配置或不可写**：当用户未配置外部 `jianyingDraftRoot` 或配置路径不存在/无写入权限时，剪映导出器必须稳定将完整明文草稿输出至项目内 `projects/<projectId>/exports/jianying/` 目录，并在结果中返回可直接复制或打开的本地路径，不因外部目录缺失报错失败。

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: 系统必须（MUST）提供统一的导出中心界面（`ExportModal`），支持用户针对当前剧集选择并触发三大导出器（`FCPXML v1.9` 非编工程、剪映 5.9 / CapCut 明文草稿目录、`FFmpeg` 硬件加速带字幕粗剪 MP4），实时展示导出状态、输出文件/目录路径、耗时及使用的编码器信息。
- **FR-002**: `FCPXML` 导出器（`fcpxmlExporter.ts`）必须（MUST）生成符合 `FCPXML v1.9` 规范的 `.fcpxml` 工程文件及配套 UTF-8 `.srt` 外挂字幕文件，准确映射工程画幅分辨率与 24fps 时间基准，将镜头主画面排布于主轨道（`V1`），并将角色对白轨（`A1`）与分离环境音效轨（`A2`）作为挂载连接音轨与画面精确同步。
- **FR-003**: 剪映导出器（`jianyingExporter.ts`）必须（MUST）生成兼容剪映专业版 5.9 与 CapCut 的明文多轨草稿目录，同时输出结构完整的 `draft_content.json` 与 `draft_meta_info.json`，使用微秒级（`1,000,000` 微秒/秒）整数时间码排布视频轨、字幕文本轨、角色配音轨与环境音效轨，并支持同步复制至用户配置的 `jianyingDraftRoot`。
- **FR-004**: 三大导出器必须（MUST）具备缺省画面兜底能力：当某镜头缺少激活视频片段时，自动降级使用该镜头的激活首帧图（依次回退首帧图、3D 构图草图或自动生成的场记黑场图）按镜头 `durationSec` 维持时间轴连续。
- **FR-005**: `FFmpeg` 粗剪导出器（`ffmpegRoughCutExporter.ts`）必须（MUST）支持多轨音频自动混音与环境音闪避（Ducking）：当某镜头同时存在角色对白轨与环境音效轨时，自动压低环境音效增益以突出清晰人声对白；无独立音轨时安全回退至原片音轨或标准静音轨。
- **FR-006**: `FFmpeg` 粗剪导出器在烧录 `.srt` 字幕时，必须（MUST）采用子进程工作目录（`cwd`）隔离与相对文件名引用策略，确保在包含中文字符、空格及盘符冒号（如 `C:\`）的 Windows 路径下 100% 稳定运行。
- **FR-007**: `FFmpeg` 粗剪导出器必须（MUST）优先调用硬件体检或用户覆盖设置指定的硬件 H.264 编码器（`h264_nvenc` / `h264_videotoolbox` / `h264_amf` / `h264_qsv`），并在编码子进程失败时自动降级至 `libx264` 重试直至成片输出，同时严格强制全画幅（含 `2.39:1` 的 `1920×804`）偶数像素输出。
- **FR-008**: 系统必须（MUST）提供基于原生 `<dialog>` 规范的双入口剧本工坊弹窗（`ScriptWorkshopModal.tsx`），内置“一句话原创（`Idea2Drama`）”与“小说章节改编（`Novel2Drama`）”两个独立交互模式，支持中英双语切换。
- **FR-009**: 双入口剧本工坊必须（MUST）在纯本地无付费 API Key 条件下，支持将用户的创意梗概或小说章节文本转化为初始剧集/场景/分镜草案或标准结构化工单写入 `agent_queue.json`，并生成可直接复制给宿主 AI Agent 执行的标准化提示指令。
- **FR-010**: 仓库根目录必须（MUST）内置针对主流 AI 编程助手定制的三份宿主规则文件：`GEMINI.md`（深度适配 Antigravity，明确指导如何读取本地 JSON 契约并调用内置 `image-generator` 零密钥生成角色 `2×2` 四宫格设定图、场景图与基于 3D 草图的首尾帧）、`AGENTS.md`（面向 Codex / Cursor / Windsurf）与 `CLAUDE.md`（面向 Claude Code）。
- **FR-011**: 仓库 `.agents/skills/` 目录下必须（MUST）内置 4 个 100% 纯自研（`MIT` 合规）的 StageCut 影视专职技能包：
  1. `stagecut-idea2drama/SKILL.md`（一句话灵感扩写为人物关系、分场大纲与高张力短剧分镜脚本）；
  2. `stagecut-novel2drama/SKILL.md`（小说章节脱水提炼资产清单、钩子卡点与视听化改编分镜表）；
  3. `stagecut-series-bible/SKILL.md`（防吃书剧集美术圣经构建：角色骨相主卡、多套服装/战损 `2×2` 三视图、固定东西南北方位 3D 场景卡与关键道具卡）；
  4. `stagecut-director-continuity/SKILL.md`（3D 舞台 180° 轴线机位调度、`Veo 3.1` 首尾双帧插值提示词精修与跨镜头 AI 防穿帮连续性审片回写 `continuityAudit`）。
- **FR-012**: 仓库必须（MUST）提供端到端自动化冒烟验证脚本 `tools/smoke_test.ts`（绑定 `npm run test:smoke`），在不依赖人工点击的情况下验证硬件体检、样板戏初始化、数据契约规范化、配音/快速拆轨以及三大导出器实际产物生成与结构合法性。

### Key Entities

- **导出结果契约 (`ExportResult`)**：每次后期导出操作返回的标准结构，包含导出器类别（`fcpxml` / `jianying` / `roughcut`）、是否成功、主产物绝对与相对路径、配套附属文件路径列表（如 `.srt`、`draft_meta_info.json`）、实际采用的编码器名称、总时长与警告提示信息。
- **FCPXML 时间线工程包 (`FcpxmlExportBundle`)**：由 `.fcpxml`（v1.9 规范文档，含 `<resources>` 格式与媒体资产声明及 `<spine>` 多通道时间线片段）与同目录 `.srt` 字幕文件组成的专业非编交付包。
- **剪映明文草稿包 (`JianyingDraftBundle`)**：由 `draft_content.json`（含 `canvas_config`、`materials` 素材库与多轨微秒级 `tracks`）和 `draft_meta_info.json`（含草稿名称、根目录与媒体元信息）组成的剪映 5.9 / CapCut 即开即用目录结构。
- **剧本工坊任务草案 (`WorkshopSubmission`)**：封装用户在双入口工坊提交的创作载荷，区分入口模式（`idea2drama` 或 `novel2drama`）、源文本内容、题材调性、目标画幅、目标镜头数及生成的工单标识。
- **多宿主规则与专职技能套件 (`StageCutAgentSuite`)**：由根目录 `GEMINI.md`、`AGENTS.md`、`CLAUDE.md` 及 `.agents/skills/stagecut-{idea2drama,novel2drama,series-bible,director-continuity}/SKILL.md` 组成的声明式 Agent 制片规范集合，与本地 JSON `schemaVersion: 1` 契约严格对齐。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 针对包含 4 个及以上镜头的标准剧集（如内置演示样板戏），导演可在单次点击后 5 秒内完成 `FCPXML v1.9` + `.srt` 或剪映 5.9 / CapCut 明文多轨草稿的导出，生成的 XML 与 JSON 结构语法合法率达 100%，画面、对白、环境音与字幕四类轨道时间起点误差为 0 帧。
- **SC-002**: 在包含中文字符与盘符冒号的 Windows 目录路径下，带硬字幕烧录与环境音闪避的粗剪 `.mp4` 导出一次成功率达 100%；在硬件编码器受限场景下自动降级软件编码的成片交付成功率达 100%。
- **SC-003**: `9:16`、`16:9`、`2.39:1` 三种画幅在三大导出产物中的输出分辨率 100% 保持偶数像素且与分镜设定完全一致，零奇数像素编码报错。
- **SC-004**: 创作者可在 30 秒内通过双入口剧本工坊完成“一句话原创”或“小说章节改编”立项派单，且四大专职技能包与三大宿主规则文件 100% 覆盖从剧本孵化、资产圣经、3D 调度、`Veo 3.1` 提示词到防穿帮审片的完整制片生命周期。
- **SC-005**: 端到端冒烟测试命令在全新检出并完成依赖安装的环境中可独立运行并以状态码 `0` 全部通过，自动校验覆盖率涵盖全部 3 类后期导出器。

## Assumptions

- 剪映专业版用户若需免加密直接识别外部导入的明文草稿，采用业界通用的剪映 5.9 系列或国际版 CapCut 桌面端草稿规范（剪映 6.0+ 对私有加密草稿做了格式封闭，本系统明文草稿严格对齐开放可读的 5.9 / CapCut 明文多轨结构）。
- 宿主机运行粗剪 MP4 导出时具备包含基础 `subtitles`（`libass`）滤镜与 `libx264` 兜底编码器的标准 `ffmpeg` 可执行文件；若极端精简版 `ffmpeg` 编译时裁掉了 `libass`，粗剪导出器将在保留外挂 `.srt` 文件的同时正常输出音画混音成片并给出清晰提示，绝不中断交付。
