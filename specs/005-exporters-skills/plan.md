# 实施计划：M5 · 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills

**Branch**: `005-exporters-skills` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: 来自 `/specs/005-exporters-skills/spec.md` 的功能规范与 `.specify/memory/constitution.md` 项目宪章

## Summary

本计划旨在落地 StageCut 收官里程碑（M5），完成全链路的“前期剧本孵化 + 多宿主 AI 制片技能生态 + 专业非编与成片后期交付 + 端到端自动化冒烟验证”。技术实现上，后端在 `src/server/exporters/` 下构建三大纯自研导出器：`fcpxmlExporter.ts`（输出达芬奇/PR 多轨 `FCPXML v1.9` 与 `.srt`）、`jianyingExporter.ts`（输出剪映 5.9 / CapCut 微秒时间轴明文 `draft_content.json` 与 `draft_meta_info.json`）及 `ffmpegRoughCutExporter.ts`（硬件加速编码 + 环境音自动闪避混音 + 通过 `cwd` 相对路径彻底解决 Windows 中文与盘符冒号字幕烧录难题）；前端构建基于原生 `<dialog>` 的 `ExportModal.tsx` 与双入口 `ScriptWorkshopModal.tsx`（`Idea2Drama` + `Novel2Drama`）；仓库根目录与 `.agents/skills/` 补齐 `GEMINI.md`、`AGENTS.md`、`CLAUDE.md` 与 4 大 `stagecut-*` 专职影视技能包，并通过 `tools/smoke_test.ts` 实现全栈端到端自动化冒烟门禁。

## Technical Context

**Language/Version**: TypeScript 5.7（`strict: true`，Node.js 20+ ES Module 全栈共享类型）+ Markdown / YAML Frontmatter（多宿主规则与 `.agents/skills/` 技能包）

**Primary Dependencies**:
- 后端：`express` ^4.21.2、Node.js 原生 `node:fs/promises` / `node:path` / `node:url`（`pathToFileURL`）/ `node:child_process` / `node:crypto`、`ffmpeg` / `ffprobe` CLI
- 前端：`react` ^18.3.1、`lucide-react` ^0.468.0、复用 `ModalDialog.tsx` 与 `i18n.ts`
- 测试与运行器：`tsx` ^4.19.2（驱动 `tools/smoke_test.ts`）

**Storage**: 本地工程目录——导出产物统一落盘于 `projects/<projectId>/exports/{fcpxml,jianying,roughcut}/`（剪映草稿在配置了有效 `jianyingDraftRoot` 时额外镜像输出一份），剧本工坊源稿与任务写入 `projects/<projectId>/episodes/` 及 `agent_queue.json`

**Testing**: `npm.cmd run typecheck`、`npm.cmd run build` 及端到端全链路自动化验证 `npm.cmd run test:smoke`（`tsx tools/smoke_test.ts`）

**Target Platform**: Windows 10/11（重点保障含中文目录名与 `C:` 盘符冒号路径下的 `FFmpeg` `libass` 字幕烧录与 `file://` URL 编码）、macOS、Linux

**Project Type**: 同源本地优先全栈 Web 导演工作站 + 多宿主 AI Agent 技能与规则套件

**Performance Goals**:
- `FCPXML v1.9` 与剪映明文多轨草稿纯本地文件组装耗时 `< 1s`（含本地媒体元数据读取）
- 4 镜演示样板戏《霓虹雨夜：第零号审讯》硬件加速（或 `libx264` `veryfast`）带字幕粗剪 MP4 端到端合成耗时 `< 15s`
- `tools/smoke_test.ts` 全流程自动化冒烟测试在 `< 30s` 内跑完并干净退出

**Constraints**:
- 100% `MIT` 纯自研实现（Clean-Room Implementation），严禁引用任何传染性开源协议代码或外部加密私有 SDK
- `9:16`（`1080×1920`）、`16:9`（`1920×1080`）、`2.39:1`（`1920×804`）三种画幅必须在所有导出器中保持完全一致的偶数分辨率
- `FFmpeg` 字幕滤镜严禁直接拼接带 Windows 盘符冒号的绝对路径，必须通过子进程 `cwd` 锁定工作目录并传入纯相对文件名 `subtitles=subtitles.srt`

**Scale/Scope**: 3 个后端导出器、2 个前端核心业务弹窗、3 份根目录多宿主规则文档、4 套 `.agents/skills/stagecut-*/SKILL.md` 专职技能包与 1 套全栈冒烟测试套件

## Constitution Check

*门禁核验：规划阶段逐条对照 `.specify/memory/constitution.md` 五大核心原则及开源合规约束（初审与详细设计后复审均已通过）。*

| 宪章原则 | 合规状态 | M5 设计对齐说明 |
| :--- | :--- | :--- |
| **I. 本地优先与零外部付费 API 依赖** | 通过 | 三大导出器均在本地磁盘生成标准明文工程（XML / JSON / SRT / MP4）；双入口剧本工坊与 4 大 Skills 通过本地 `agent_queue.json` 及 Antigravity 内置 `image-generator` 等宿主能力协同，零外部商业 API Key。 |
| **II. 全栈严格 TypeScript 类型安全** | 通过 | 导出请求与返回结构 `ExportResult`、剧本工坊载荷等统一声明于 `src/shared/types.ts`，导出器与弹窗组件全面启用 `strict: true`，零 `any` 与零违规类型屏蔽。 |
| **III. 资产与分镜 JSON 契约清晰且向后兼容** | 通过 | 剧本工坊产出的分镜与工单严格遵循 `schemaVersion: 1` 与规范化相对路径；根目录规则文件与 4 大 Skills 文档内嵌的字段契约示例与 `src/shared/types.ts` 100% 对齐。 |
| **IV. 硬件自动探测降级与 Tier 0 完整可用** | 通过 | `ffmpegRoughCutExporter.ts` 自动读取 `HardwareProfile.preferredEncoder`（或用户设置覆盖），硬件编码失败时无缝回退至 `libx264`；即使 `ffmpeg` 缺少 `libass` 滤镜也具备不烧录硬字幕但保留 `.srt` 正常出片的二级兜底，确保 Tier 0 100% 可用。 |
| **V. 类型检查与构建门禁必过（不可妥协）** | 通过 | 除强制通过 `npm.cmd run typecheck` 与 `npm.cmd run build` 外，新增 `tools/smoke_test.ts` 对从 M1 到 M5 的真实运行链路执行自动化回归断言。 |

## Project Structure

### Documentation (this feature)

```text
specs/005-exporters-skills/
├── spec.md                      # M5 功能规范（三大导出器、剧本工坊、多宿主规则与 4 大 Skills）
├── checklists/
│   └── requirements.md          # 已全部通过核验的规范质量检查清单
├── plan.md                      # 本实施计划（导出器算法细节、跨平台路径方案与文件结构）
└── tasks.md                     # 按用户故事分组且带并行标记的可执行任务清单
```

### Source Code (repository root)

```text
src/
├── shared/
│   └── types.ts                                 # 复用并校验 ExportResult、剧本工坊请求载荷及画幅常量 ASPECT_SPECS
├── server/
│   ├── index.ts                                 # 挂载三大导出器 REST 路由与双入口剧本工坊立项/派单路由
│   └── exporters/
│       ├── fcpxmlExporter.ts                    # 达芬奇 / Premiere 多通道 FCPXML v1.9 + UTF-8 .srt 导出器
│       ├── jianyingExporter.ts                  # 剪映 5.9 / CapCut 明文 draft_content.json + draft_meta_info.json 多轨草稿目录导出器
│       └── ffmpegRoughCutExporter.ts            # 硬件加速编码 + 环境音闪避 + Windows cwd 安全字幕烧录粗剪 MP4 导出器
└── client/
    ├── App.tsx                                  # 连通顶部工具栏与 ExportModal、ScriptWorkshopModal 状态及项目刷新
    ├── i18n.ts                                  # 补充 M5 导出中心与双入口剧本工坊完整中英双语词条
    └── components/
        ├── ExportModal.tsx                      # 三大后期导出卡片面板（参数预览、一键导出、编码器回显、产物路径复制）
        └── ScriptWorkshopModal.tsx              # 双入口剧本工坊弹窗（Tab 1: Idea2Drama 一句话原创；Tab 2: Novel2Drama 小说章节改编）

.agents/
└── skills/
    ├── stagecut-idea2drama/
    │   └── SKILL.md                             # 专职技能 1：一句话脑洞扩写剧集圣经草案与高钩子短剧分镜表
    ├── stagecut-novel2drama/
    │   └── SKILL.md                             # 专职技能 2：网文/小说章节脱水提炼资产卡与视听化分镜改编
    ├── stagecut-series-bible/
    │   └── SKILL.md                             # 专职技能 3：防吃书角色骨相主卡 + 2×2 多造型三视图 + 固定方位 3D 场景卡与道具卡生产
    └── stagecut-director-continuity/
        └── SKILL.md                             # 专职技能 4：3D 舞台 180° 摄影调度、Veo 3.1 首尾帧提示词精修与 AI 防穿帮连续性审片

GEMINI.md                                        # Antigravity 专属宿主工作流规则（深度对接内置 image-generator 与 agent_queue.json）
AGENTS.md                                        # Codex / Cursor / Windsurf 通用多宿主工作流规则
CLAUDE.md                                        # Claude Code 专属宿主工作流规则

tools/
└── smoke_test.ts                                # 端到端全链路自动化冒烟验证脚本（硬件体检 -> 样板戏 -> 配音/拆轨 -> 三大导出器断言）
```

**Structure Decision**: 将三大导出器独立置于 `src/server/exporters/` 目录，保持纯函数式输入（项目快照 + 分镜快照 + 硬件与设置配置）与明确的文件系统产物输出，既便于 `src/server/index.ts` 通过 HTTP 调用，也便于 `tools/smoke_test.ts` 直接或在集成测试中确定性校验。

## Core Module & Technical Design

### 1. 达芬奇 / Premiere 多轨导出器 (`src/server/exporters/fcpxmlExporter.ts`)

- **格式标准**：输出标准 UTF-8 XML 声明与 `<!DOCTYPE fcpxml><fcpxml version="1.9">`，严格执行 `escapeXml` 转义所有项目名、角色名、路径与台词。
- **时间基准与分辨率**：采用 24fps 有理数帧时长 `frameDuration="100/2400s"`，`<format>` 宽高直接取自 `ASPECT_SPECS[project.aspectRatio]`（如 `2.39:1` 为 `width="1920" height="804"`）；每个镜头的 `duration` 与累计 `offset` 统一换算为精确整数帧 `N*100/2400s`，杜绝浮点时间码漂移。
- **多通道轨道映射**：
  - 主故事线 `<spine>`（对应 `V1`）：按序写入 `<asset-clip>`（有视频时）或静帧 `<video>`（回退首帧图/草图时），若原片视频自带混杂人声且已拆出独立音轨，则将原片内置音频静音或分拆，避免与独立音轨叠音；
  - 挂载音轨 `lane="-1"`（对应 `A1` 角色对白轨）：挂载镜头 `dialogue` 音频资产；
  - 挂载音轨 `lane="-2"`（对应 `A2` 纯净环境音轨）：挂载镜头 `ambience` 音频资产，并在存在对白时附加 `<adjust-volume amount="-9dB"/>` 音量衰减标记；
  - 字幕交付：同步生成同名前缀 `.srt` 标准字幕文件，并在 XML 中附带基础 `<title>` 字幕层以便导入即见。

### 2. 剪映 5.9 / CapCut 明文多轨草稿导出器 (`src/server/exporters/jianyingExporter.ts`)

- **目录与双文件结构**：在 `projects/<id>/exports/jianying/<safeProjectId>_<epId>/` 下创建 `assets/` 本地媒体副本子目录（复制引用的视频、首帧图与 WAV/MP3 音轨，确保草稿文件夹整体迁移至剪映草稿根目录后路径零失效），并生成明文 `draft_content.json` 与 `draft_meta_info.json`；若 `settings.jianyingDraftRoot` 已配置且目录存在可写，自动同步写入一份同名草稿文件夹。
- **微秒时间轴计算**：时间单位统一为整数微秒（`Math.round(seconds * 1_000_000)`）。
- **`draft_content.json` 多轨布局**：
  - `canvas_config`：`{ width, height, ratio }` 对齐 `ASPECT_SPECS`；
  - `materials`：分别组装 `videos`（含类型 `video` 或 `photo`、宽高、微秒时长、绝对路径）、`audios`（对白与环境音素材）、`texts`（台词富文本 JSON 内容与字号描边样式）、`speeds`、`canvases`；
  - `tracks` 数组包含 4 条标准轨道：
    1. `video` 主画面轨（连续排布各镜头 `target_timerange`）；
    2. `text` 台词字幕轨（仅在镜头 `dialogue` 非空时生成对应时间段字幕块）；
    3. `audio` 角色对白轨（`volume: 1.0`）；
    4. `audio` 环境音效轨（有对白时自动设为 `volume: 0.35` 实现闪避，无对白时 `volume: 0.85`）。

### 3. 硬件加速与 Windows 路径安全粗剪导出器 (`src/server/exporters/ffmpegRoughCutExporter.ts`)

- **两阶段稳健合成管线**：
  1. **第一阶段：逐镜标准化切片（Per-Shot Normalization）**：
     - 对每个镜头生成统一规格的临时片段 `seg_001.ts` / `seg_001.mp4`（统一目标宽高 `W×H`：`scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=24,format=yuv420p`，音频统一为 `44100Hz` 立体声 `aac`）；
     - 若镜头无激活视频，若有激活首帧图或 3D 构图草图则通过 `-loop 1 -t <durationSec> -i <imgPath>` 转成同长视频流；若连图片也缺失则通过 `-f lavfi -i color=c=0x111622:s=WxH:r=24:d=<durationSec>` 生成深色场记占位画面；
     - 音频混音与自动闪避（Ducking）：当同时存在 `dialogue` 与 `ambience` 音轨时，通过 `-filter_complex "[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=1.0[dlg];[2:a]aresample=44100,aformat=channel_layouts=stereo,volume=0.28[amb];[dlg][amb]amix=inputs=2:duration=first:dropout_transition=0[aout]"` 实现稳定对白突出与环境音压低；仅有单轨时归一化为双声道，无音轨时接入 `anullsrc=r=44100:cl=stereo`；
  2. **第二阶段：全片拼接与 `cwd` 安全字幕烧录**：
     - 在导出专属目录 `exportDir`（如 `projects/<id>/exports/roughcut/<epId>/`）下写入纯相对文件名的 `concat_list.txt`（每行 `file 'seg_001.mp4'`）以及 UTF-8 编码的 `subtitles.srt`；
     - 以 `{ cwd: exportDir, windowsHide: true }` 启动 `ffmpeg`，命令行传入 `-f concat -safe 0 -i concat_list.txt` 与 `-vf "subtitles=subtitles.srt"`（完全不含盘符 `C:` 与任何中文父级目录字符！），从根源上消除 Windows `libass` 路径解析崩溃；
     - 编码器调度与双层兜底：首选 `preferredEncoder`（如 `h264_nvenc`），若子进程返回非零退出码则自动使用 `libx264` 重试；若极端环境下因缺少 `libass` 滤镜仍失败，则回退为无滤镜直出 `roughcut.mp4` 并保留同目录 `subtitles.srt`，在 `ExportResult.warnings` 中明确告知用户。

### 4. 双入口剧本工坊 (`ScriptWorkshopModal.tsx`) 与多宿主 Skills 生态

- **后端支撑路由 (`POST /api/projects/:id/workshop`)**：
  - 接收 `{ mode: 'idea2drama' | 'novel2drama', title, sourceText, genre, targetShotCount, aspectRatio, createNewEpisode }`；
  - 本地确定性解析器即刻按目标镜头数或小说自然段落切分出立即可编辑的初始 `Episode` / `Scene` / `ShotItem[]` 骨架（自动绑定现有角色/场景或创建待补全占位卡），同时向 `agent_queue.json` 写入一条携带完整上下文与目标技能名（`stagecut-idea2drama` 或 `stagecut-novel2drama`）的高优工单，使创作者在零等待下即可进入导演台，亦可让宿主 AI Agent 深度精修。
- **多宿主规则与 4 大专职 Skills 对齐矩阵**：
  - `GEMINI.md`：重点声明 Antigravity 宿主工作流——读取 `agent_queue.json` 中 `pending` 任务 ➔ 针对图像类任务调用内置 `image-generator` 工具（传入角色骨相锁定词、`2×2` 四宫格排版约束或 3D 舞台 `blockoutAPath`/`blockoutBPath` 构图参考）➔ 将生成图片存入 `projects/<id>/media/` ➔ 回写 `bible.json` / `storyboard.json` 并标记工单 `completed`（由 M4 `syncHub` 自动热刷新前端界面）。
  - `AGENTS.md` 与 `CLAUDE.md`：面向 Codex / Cursor / Windsurf 与 Claude Code 声明一致的项目目录拓扑、JSON `schemaVersion: 1` 读写红线、Windows `npm.cmd` 命令规范及 4 大 `.agents/skills/stagecut-*/SKILL.md` 调用入口。

### 5. 端到端全链路冒烟测试 (`tools/smoke_test.ts`)

- 独立脚本检验清单：
  1. 调用 `hardwareProfiler` 验证返回合法 `HardwareProfile` 与可用编码器（至少包含 `libx264`）；
  2. 初始化临时或演示工程目录，调用 `demoGenerator` 验证 4 镜样板戏《霓虹雨夜：第零号审讯》（角色 `2×2` 图、场景白模预设、道具、`stage_layout.json`、`storyboard.json` 及演示媒体）完整落盘且通过 `normalize*` 校验；
  3. 验证工单入队与 M4 快速音轨拆离 / 配音兜底生成有效 `.wav` 音轨；
  4. 依次调用 `fcpxmlExporter`、`jianyingExporter`、`ffmpegRoughCutExporter` 导出全套后期产物，断言 `.fcpxml` 包含 `<fcpxml version="1.9">`、`.srt` 非空、`draft_content.json` 与 `draft_meta_info.json` `JSON.parse` 成功且包含 4 条轨道、粗剪 `.mp4` 文件字节数 `> 10KB` 且 `ffprobe` 校验分辨率与视频/音频流合法。

## Complexity Tracking

> 本特性设计完全符合 `.specify/memory/constitution.md` 全部五项核心原则与 `MIT` 开源纯净性约束，无任何违规豁免项。
