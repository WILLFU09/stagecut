# 实施计划：M2 · 分镜主看板、底部多轨预览时间轴与单镜候选对比槽

**Branch**: `002-storyboard-timeline` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: 功能规格说明 `/specs/002-storyboard-timeline/spec.md`

## 概要

本计划负责落地 StageCut 第二里程碑（M2）的核心导演编排界面：
1. **分集 ➔ 场次 ➔ 镜头三级结构化看板**：基于 `src/shared/types.ts` 中的 `Storyboard`、`SceneItem`、`ShotItem` 与 `ASPECT_SPECS` 契约，实现严格锁定 `9:16` / `16:9` / `2.39:1` 画幅的分镜卡片网格、HTML5 原生文件拖拽快速入库（对接 `POST /api/projects/:id/upload`）、防重复批量勾选派单（对接 `/api/projects/:id/queue`）与融合 `SeriesBible` 上下文的 `Veo 3.1` 结构化提示词一键复制。
2. **底部四轨（`V1` / `A1` / `A2` / `S1`）联动预览时间轴**：使用纯前端高精度 `requestAnimationFrame` 主时钟结合 HTML5 `<video>` / `<audio>` 元素实现跨镜头混合媒体（动态视频 + 静态首帧 + 3D 构图草图）无缝连播，支持 `A1` 对白播放时自动对 `A2` 环境音执行音量闪避（Audio Ducking）、`S1` 字幕实时叠层渲染以及拖拽片段边缘实时裁剪 `durationSec`。
3. **单镜精修舱与多版本候选对比槽**：复用 M1 符合现代 Web 标准的原生 `<dialog>` 封装组件 `ModalDialog.tsx`，实现单镜全字段编辑、角色造型子卡 `variantMap` 选择，以及 `Keyframe A`、`Keyframe B`、`Video Take` 三类多版本候选槽的并排对比、激活切换与上传管理。

## 技术上下文

**Language/Version**: TypeScript `^5.7.2`（全栈启用 `"strict": true`，零无保护 `any`）

**Primary Dependencies**: `react` (`^18.3.1`), `react-dom` (`^18.3.1`), `lucide-react` (`^0.468.0`), Vite `^6.0.5`；后端复用 M1 单端口 `express` (`^4.21.2`) + `multer` (`^1.4.5-lts.1`) + `ws` (`^8.18.0`) 接口

**Storage**: 本地文件系统明文 JSON（`projects/<projectId>/episodes/<epId>/storyboard.json`、`projects/<projectId>/agent_queue.json`，均含 `schemaVersion: 1`）与本地静态媒体挂载目录（`/media/...`）

**Testing**: `npm.cmd run typecheck`（`tsc --noEmit`）+ `npm.cmd run build`（`vite build`）静态编译门禁，配合内置 4 镜演示工程《霓虹雨夜：第零号审讯》端到端交互与回放验收

**Target Platform**: Windows / macOS / Linux 本地桌面现代浏览器（Chrome / Edge / Safari，支持独立应用窗口模式 `start_app.bat`）

**Project Type**: 本地优先全栈单端口 Web 工作站（前后端同仓共享类型）

**Performance Goals**: 看板滚动、拖拽悬停反馈与时间轴播放头推进稳定保持 `60fps`；单集 50 镜规模下时长裁剪重算 `< 16ms`；单镜候选版本切换响应 `< 100ms`

**Constraints**: 零外部付费 API 依赖；Tier 0 核显轻薄本完整流畅运行；画幅预览严格对齐 `ASPECT_SPECS`（含 `2.39:1` 对应 `1920×804` / 预览 `1434×600` 偶数尺寸）；原生 `<dialog>` 遵循 `showModal()` 与 `closedby="any"` 规范；原生 `简体中文 / English` 双语支持

**Scale/Scope**: 约 10 个高内聚前端模块与纯函数工具，聚焦 `src/client/components/storyboard/` 与 `src/client/components/timeline/` 目录，与 `App.tsx`、剧集圣经及 M3 双屏 3D 导演台通过标准 Props/回调无耦合衔接

## Constitution Check

*门禁核查：依据 `.specify/memory/constitution.md` v1.0.0 逐条校验，全部通过。*

| 宪章原则 | 核查结果 | 本计划合规保障措施 |
| :--- | :--- | :--- |
| **I. 本地优先与零外部付费 API 依赖** | PASS | 分镜数据读写本地 `storyboard.json`，拖拽媒体存入本地 `projects/<id>/` 目录，派单写入本地 `agent_queue.json`，`Veo 3.1` 提示词通过浏览器原生 Clipboard API 复制，全程零云端商业 API 依赖。 |
| **II. 全栈严格 TypeScript 类型安全** | PASS | 全部组件直接导入 `src/shared/types.ts` 与 `src/shared/presets.ts` 中的 `Storyboard`、`ShotItem`、`MediaCandidate`、`AspectRatio` 等共享契约，严禁重复定义松散对象或使用 `any` / `@ts-ignore`。 |
| **III. 资产与分镜 JSON 契约清晰且向后兼容** | PASS | 保存分镜时完整保留 `schemaVersion: SCHEMA_VERSION`，通过 `normalizeStoryboard` 兜底缺省字段；角色/服装/场景/道具一律通过稳定 ID 引用，上传候选媒体路径统一存储相对路径。 |
| **IV. 硬件自动探测降级与 Tier 0 完整可用** | PASS | 看板与四轨时间轴全部基于标准 DOM 与硬件无关的 HTML5 `<video>` / `<audio>` 构建，在无独显核显轻薄本（Tier 0）及无 `Demucs` 环境下均可流畅连播、拖拽回填与裁剪时长。 |
| **V. 类型检查与构建门禁必过（不可妥协）** | PASS | 任务拆解将 `npm.cmd run typecheck` 与 `npm.cmd run build` 退出码为 `0` 设为最终强制收尾门禁。 |
| **技术栈、开源合规与双语/画幅约束** | PASS | 100% 纯自研 `MIT` 代码；单镜精修舱复用符合 `<dialog>` 规范的 `ModalDialog.tsx`；所有新增文案同步写入 `src/client/i18n.ts` 中英字典；三种画幅比例由 `ASPECT_SPECS` 唯一数据源驱动。 |

## 项目结构

### 本文档套件目录 (`specs/002-storyboard-timeline/`)

```text
specs/002-storyboard-timeline/
├── spec.md                     # 功能规格说明（用户故事、需求、实体、可度量标准）
├── checklists/
│   └── requirements.md         # 已核验通过的规格质量检查单
├── plan.md                     # 实施计划与架构设计（本文件）
└── tasks.md                    # 按依赖排序的可执行任务拆解清单
```

### 源码目录结构（仓库根目录）

```text
src/
├── shared/
│   ├── types.ts                # 复用 M1 统一契约：Storyboard, SceneItem, ShotItem, MediaCandidate, AgentQueueTask
│   └── presets.ts              # 复用 M1 画幅规格常量 ASPECT_SPECS 与焦段/机位枚举名称
├── client/
│   ├── api.ts                  # 调用 storyboard 保存、媒体上传 (/upload) 与队列追加 (/queue) REST 封装
│   ├── i18n.ts                 # 扩展分镜看板、时间轴、精修舱与提示词复制的中英双语词条
│   ├── App.tsx                 # 挂载 StoryboardWorkspace 并衔接 M3 3D 导演台跳转状态
│   └── components/
│       ├── ModalDialog.tsx     # 复用 M1 原生 <dialog> 封装组件
│       ├── storyboard/
│       │   ├── StoryboardWorkspace.tsx   # M2 主工作区编排容器（整合批量工具栏、三级看板、精修舱与底部时间轴）
│       │   ├── BatchActionToolbar.tsx    # 分集/场次导航、缺失资产筛选、全选控制与批量写入 agent_queue.json 工具栏
│       │   ├── SceneSection.tsx          # 场次分组折叠容器（绑定场景信息、场次时长汇总、新建镜头与跳转 3D 舞台按钮）
│       │   ├── ShotCard.tsx              # 画幅锁定的单镜卡片（视频/首帧/草图优先级预览、拖拽媒体入库、复制 Veo 3.1 提示词）
│       │   ├── ShotRefinementModal.tsx   # 单镜精修舱弹窗（全字段表单、角色 variantMap 选择、A➔B 模式切换与防穿帮结论展示）
│       │   ├── CandidateSlotStrip.tsx    # 多版本候选对比槽（承载 Keyframe A / Keyframe B / Video Take 列表、并排对比与激活切换）
│       │   └── promptBuilder.ts          # 纯函数工具：融合 SeriesBible 拼装 Veo 3.1 提示词、校验拖拽文件类型、去重构造队列工单
│       └── timeline/
│           ├── MultiTrackTimeline.tsx    # 底部四轨（V1/A1/A2/S1）时间轴主面板（折叠/展开、横向像素缩放、全局时间轴调度）
│           ├── TimelineMonitor.tsx       # 连播预览监视器与播放传输控制栏（跨镜头视频/静帧无缝切换、S1 字幕叠层、A1/A2 闪避混音）
│           ├── TimelineTrackRow.tsx      # 单条轨道渲染与片段交互组件（V1 边缘拖拽时长裁剪、A1/A2 静音开关、播放头 Scrubbing）
│           └── timelineMath.ts           # 纯函数工具：计算镜头累计时间区间（startSec/endSec）、格式化时间码与播放头命中检索
└── server/
    └── index.ts                # 复用 M1 已暴露的 /storyboard, /upload, /queue, /media 与 /ws 接口
```

**Structure Decision**: 采用单仓前后端分离目录（`src/shared` + `src/client` + `src/server`），将 M2 界面严格模块化至 `src/client/components/storyboard/` 与 `src/client/components/timeline/` 两个职责清晰的子目录中，并将提示词拼装与时间轴数学计算抽离为无副作用的纯 TypeScript 工具模块（`promptBuilder.ts`、`timelineMath.ts`），既便于独立校验类型安全，也避免与 M3（`src/client/components/stage3d/`）、M4、M5 产生文件级合并冲突。

## 核心交互与数据流设计

1. **拖拽回填与多版本候选流**：
   - 用户将本地媒体文件拖入 `ShotCard.tsx` 或 `CandidateSlotStrip.tsx` ➔ `promptBuilder.ts` 前置校验扩展名与非空大小（拦截 `.crdownload` / `.part` 等未完成文件）➔ 调用 `POST /api/projects/:id/upload` 获取相对路径 ➔ 构造新的 `MediaCandidate` 追加至 `keyframeACandidates`（或 `keyframeBCandidates` / `videoCandidates`），更新 `activeKeyframeAId` / `activeVideoId` ➔ 调用 `PUT /api/projects/:id/episodes/:epId/storyboard` 持久化并触发时间轴同步刷新。
2. **`Veo 3.1` 提示词上下文聚合流**：
   - `buildVeoPrompt(shot, bible, aspectRatio)` 读取 `shot.characterIds` 及其在 `shot.variantMap` 中选定的 `CharacterVariant`，提取骨相 `boneStructurePrompt` 与服装 `wardrobePrompt`；结合 `LocationAsset` 的 `compassNotes` / `lightingMood`、`PropAsset` 的 `anchorPrompt`、镜头 `shotSize` + `focalLengthMm` + `motionDescription` + `dialogue`，以及 `interpolationMode === 'start_end'` 时的起止帧过渡指令，输出可直接粘贴进 Google Flow 的高精度提示词。
3. **混合媒体四轨时间轴主时钟同步**：
   - `timelineMath.ts` 将有序 `ShotItem[]` 映射为精确的 `[startSec, endSec)` 连续时间片数组。
   - 播放启动时，以主时钟 `playheadSec` 驱动当前命中镜头：若命中镜头存在激活视频，则将其 `<video>` 对齐至片内偏移 `offset = playheadSec - slice.startSec`（超出视频自然时长则停留在尾帧等待 `slice.endSec`）；若仅有静态图则稳定展示首帧/草图；同时按区间触发 `A1` 对白 `<audio>` 与 `A2` 环境音 `<audio>`（当 `A1` 在播且未静音时，将 `A2` 增益平滑压低至 `0.25`，否则恢复 `0.85`），并在 `TimelineMonitor.tsx` 底部渲染 `S1` 角色名与台词字幕。

## 复杂度跟踪

> 本计划完全遵循 StageCut 宪章五大核心原则与既有技术栈约束，无任何违规豁免项。

| 违规项 | 必要性说明 | 拒绝更简方案的原因 |
| :--- | :--- | :--- |
| 无 | 不适用 | 直接采用原生 HTML5 媒体与标准 React 受控状态即可优雅满足全部需求，无需引入第三方重型状态库或非编引擎依赖 |
