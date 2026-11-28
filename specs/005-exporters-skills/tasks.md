---
description: "M5 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills 可执行任务清单"
---

# Tasks: M5 · 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills

**Input**: 来自 `/specs/005-exporters-skills/` 的 `plan.md` 与 `spec.md` 设计文档

**Prerequisites**: `plan.md`（必需）、`spec.md`（必需）、M1 基础存储与共享类型契约 `src/shared/types.ts`、M4 音轨管线与工单队列契约

**Tests**: 包含端到端全链路自动化冒烟验证脚本 `tools/smoke_test.ts`，并以 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run test:smoke` 全部零退出码作为最终收官门禁。

**Organization**: 任务按用户故事（US1 ➔ US2 ➔ US3）模块化组织，大量独立文件标记 `[P]` 支持高并发实现。

## 任务格式说明

- **复选框与编号**：统一采用 `- [ ] T001` 递增编号格式
- **`[P]` 并行标记**：仅用于操作不同文件且无未完成前置依赖的可并行任务
- **故事归属标签**：用户故事阶段任务显式标注 `[US1]`、`[US2]`、`[US3]`；准备阶段、基础底座阶段与收尾阶段不标故事标签
- **精确路径**：每条任务均指明仓库内真实目标文件路径

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 准备后期导出器模块目录、技能包目录结构及 M5 双语界面文案

- [ ] T001 创建后端后期导出器目录 `src/server/exporters/` 与专职技能目录 `.agents/skills/stagecut-{idea2drama,novel2drama,series-bible,director-continuity}/`
- [ ] T002 [P] 在 `src/client/i18n.ts` 中新增 M5 三大后期导出器（`FCPXML`、剪映明文草稿、`FFmpeg` 粗剪成片）与双入口剧本工坊（`Idea2Drama`、`Novel2Drama`）的中英双语词条

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 对齐后期导出与剧本工坊的前后端共享类型契约及公共 `.srt` 字幕时间码生成工具

**⚠️ 关键前置**: 完成本阶段后，US1、US2、US3 可全面并行展开

- [ ] T003 核对并在必要时补齐 `src/shared/types.ts` 中的 `ExportFormat`、`ExportRequest`、`ExportResult`、`WorkshopSubmission` 类型定义，确认 `ASPECT_SPECS` 中 `9:16`（`1080×1920`）、`16:9`（`1920×1080`）、`2.39:1`（`1920×804`）偶数像素约束齐备
- [ ] T004 [P] 在 `src/client/api.ts`（或客户端统一请求模块）中封装触发三大导出器与提交双入口剧本工坊任务的类型安全 API 调用函数

**Checkpoint**: 导出与工坊共享类型底座就绪，各用户故事可并行进入开发

---

## Phase 3: User Story 1 - 一键导出专业非编多轨工程：FCPXML v1.9 与剪映 5.9 / CapCut 明文草稿 (Priority: P1) 🎯

**Goal**: 实现达芬奇 / Premiere 多通道 `FCPXML v1.9` + `.srt` 导出器与剪映 5.9 / CapCut 明文 `draft_content.json` + `draft_meta_info.json` 多轨草稿目录导出器，以及统一导出弹窗 `ExportModal.tsx`

**Independent Test**: 针对多镜头剧集分别触发 `FCPXML` 与剪映草稿导出，验证 `.fcpxml` 符合 v1.9 多轨语法且附带 `.srt`，验证剪映草稿目录生成合法的明文双 JSON 文件并准确排布视频轨、字幕轨、角色配音轨与环境音效轨

### Implementation for User Story 1

- [ ] T005 [P] [US1] 实现 `src/server/exporters/fcpxmlExporter.ts`：生成符合 `FCPXML v1.9` 标准的 `.fcpxml` 与同目录 UTF-8 `.srt` 字幕文件，采用 `100/2400s` 有理数帧时长对齐画幅分辨率，排布 `V1` 主画面轨（无视频时自动静帧图兜底）、`lane="-1"` 角色对白轨与 `lane="-2"` 环境音效轨，并严格转义 XML 特殊字符
- [ ] T006 [P] [US1] 实现 `src/server/exporters/jianyingExporter.ts`：生成兼容剪映 5.9 / CapCut 的明文草稿目录（含本地 `assets/` 素材归档、`draft_content.json` 与 `draft_meta_info.json`），使用微秒时间码构建视频、字幕、对白与闪避环境音 4 条轨道，并支持可选同步写入 `settings.jianyingDraftRoot`
- [ ] T007 [P] [US1] 实现 `src/client/components/ExportModal.tsx`：基于 `ModalDialog.tsx` 原生 `<dialog>` 组件展示三大导出出口卡片、当前画幅分辨率与硬件编码器状态、剪映草稿目录提示、导出执行进度及产物路径一键复制反馈
- [ ] T008 [US1] 在 `src/server/index.ts` 中注册导出路由（`POST /api/projects/:id/episodes/:epId/export/fcpxml` 与 `POST /api/projects/:id/episodes/:epId/export/jianying`），并在 `src/client/App.tsx` / `HeaderBar.tsx` 中挂载打开 `ExportModal`

**Checkpoint**: User Story 1 独立闭环可用——导演已可一键导出达芬奇/PR 与剪映/CapCut 专业多轨工程

---

## Phase 4: User Story 2 - 硬件加速、环境音自动闪避与 Windows 中文路径安全的粗剪 MP4 导出 (Priority: P2)

**Goal**: 实现支持硬件加速编码自动降级、角色对白期间环境音自动压低（Ducking），且通过子进程 `cwd` 相对路径彻底免疫 Windows 中文与盘符冒号路径问题的带字幕粗剪 MP4 导出器

**Independent Test**: 在含中文与 `C:` 盘符冒号的 Windows 路径下触发粗剪 MP4 导出，验证输出视频分辨率严格为偶数、内嵌硬字幕、对白与闪避环境音混音正常，且硬件编码器不可用时可自动回退 `libx264` 成功出片

### Implementation for User Story 2

- [ ] T009 [US2] 实现 `src/server/exporters/ffmpegRoughCutExporter.ts`：按 `ASPECT_SPECS` 偶数宽高逐镜归一化视频/静帧兜底与双声道音频（实现 `dialogue` 叠加压低 `ambience` 的 Ducking 混音），在导出目录内写入 `concat_list.txt` 与 UTF-8 `subtitles.srt`，使用 `{ cwd: exportDir }` 执行相对路径 `-vf "subtitles=subtitles.srt"` 字幕烧录，并实现首选硬件编码器向 `libx264` 的自动重试降级
- [ ] T010 [US2] 在 `src/server/index.ts` 与 `src/client/components/ExportModal.tsx` 中连通粗剪 MP4 导出路由（`POST /api/projects/:id/episodes/:epId/export/roughcut`），在导出结果面板展示实际命中的编码器名称、成片预览链接与回退警告

**Checkpoint**: 三大后期导出器（`FCPXML`、剪映明文草稿、`FFmpeg` 硬件加速粗剪 MP4）全部闭环可用

---

## Phase 5: User Story 3 - 双入口剧本工坊、多宿主协同规则、4 大影视专职 Skills 与端到端冒烟自检 (Priority: P3)

**Goal**: 交付双入口剧本工坊 `ScriptWorkshopModal.tsx`、根目录三大宿主规则（`GEMINI.md`、`AGENTS.md`、`CLAUDE.md`）、4 大 `.agents/skills/stagecut-*/SKILL.md` 影视专职技能包与端到端冒烟验证 `tools/smoke_test.ts`

**Independent Test**: 验证 `ScriptWorkshopModal` 双入口可创建分镜骨架并写入 `agent_queue.json`；核验 3 份宿主规则与 4 份 `SKILL.md` 契约完整无占位符；执行 `npm.cmd run test:smoke` 验证全链路冒烟测试以退出码 `0` 通过

### Implementation for User Story 3

- [ ] T011 [P] [US3] 实现 `src/client/components/ScriptWorkshopModal.tsx`（含 `src/server/index.ts` 中配套 `POST /api/projects/:id/workshop` 处理逻辑）：支持“一句话原创（`Idea2Drama`）”与“小说章节改编（`Novel2Drama`）”双模式输入，生成初始分镜草案、向 `agent_queue.json` 入队编剧任务，并提供一键复制宿主技能唤醒指令，挂载至 `src/client/App.tsx`
- [ ] T012 [P] [US3] 编写根目录 `GEMINI.md`：深度定制 Antigravity 宿主协同规范，详述 `bible.json`、`storyboard.json`、`stage_layout.json`、`agent_queue.json` 字段契约，以及调用内置 `image-generator` 零密钥生成角色 `2×2` 四宫格三视图、场景概念图与基于 3D 构图草图的首尾帧回填流程
- [ ] T013 [P] [US3] 编写根目录 `AGENTS.md` 与 `CLAUDE.md`：分别为 Codex / Cursor / Windsurf 与 Claude Code 提供对齐项目宪章的本地 JSON 契约读写规范、Windows `npm.cmd` 命令约定、硬件分级边界及 4 大专职技能调度指南
- [ ] T014 [P] [US3] 编写 `.agents/skills/stagecut-idea2drama/SKILL.md` 与 `.agents/skills/stagecut-novel2drama/SKILL.md`：完整定义一句话原创短剧编剧流程（人物钩子、冲突反转、分场分镜生成）与小说章节脱水影视化改编流程（资产抽取、台词口语化精简、画幅构图映射）
- [ ] T015 [P] [US3] 编写 `.agents/skills/stagecut-series-bible/SKILL.md` 与 `.agents/skills/stagecut-director-continuity/SKILL.md`：完整定义防吃书剧集美术圣经设计规范（骨相锁定词、多套服装/战损 `2×2` 三视图、固定东西南北方位 3D 场景卡、关键道具卡）与 3D 摄影场记调度（180° 轴线、`16/35/50/85mm` 焦段、`A ➔ B` `Veo 3.1` 提示词及跨镜防穿帮审片回写 `continuityAudit`）
- [ ] T016 [US3] 编写端到端全链路冒烟测试脚本 `tools/smoke_test.ts`：自动串联校验硬件探测、4 镜样板戏生成、契约归一化、配音/快速拆轨，以及 `fcpxmlExporter`、`jianyingExporter`、`ffmpegRoughCutExporter` 三大导出产物的真实生成与格式合法性断言

**Checkpoint**: 双入口剧本工坊、多宿主 AI 规则与专职技能生态及全栈冒烟验证全部就绪

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 全仓合规审查、跨平台细节打磨与最终三重门禁验收

- [ ] T017 全面核查三大导出器、多宿主规则与 4 大 `SKILL.md` 是否 100% 满足 `MIT` 纯自研要求、零外部付费 API Key 依赖及 `2.39:1`（`1920×804`）画幅一致性
- [ ] T018 在仓库根目录依次运行 `npm.cmd run typecheck`、`npm.cmd run build` 与 `npm.cmd run test:smoke`，确保类型检查、生产打包与全链路冒烟测试退出码全部为 `0`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**：无前置依赖，可立即启动
- **Foundational (Phase 2)**：依赖 Phase 1，锁定 `ExportResult` 与 `WorkshopSubmission` 共享类型
- **User Story 1 (Phase 3, P1)**：依赖 Phase 2 完成，提供 `FCPXML` 与剪映草稿两大非编工程出口及 `ExportModal`
- **User Story 2 (Phase 4, P2)**：后端 `ffmpegRoughCutExporter.ts` 仅依赖 Phase 2，可与 US1 并行编写，随后挂载至 `ExportModal`
- **User Story 3 (Phase 5, P3)**：`ScriptWorkshopModal.tsx`、多宿主规则与 4 大 Skills 均仅依赖 Phase 2，可与 US1/US2 并行推进；`tools/smoke_test.ts`（`T016`）在三大导出器就绪后完成联调收口
- **Polish (Phase 6)**：依赖 Phase 3–5 全部完成

### User Story Dependencies

- **User Story 1 (P1)**：完全独立可测，直接消费剧集 `storyboard.json` 与本地媒体产出非编工程包
- **User Story 2 (P2)**：核心 `ffmpegRoughCutExporter.ts` 独立可测，前端入口复用 US1 的 `ExportModal.tsx`
- **User Story 3 (P3)**：剧本工坊、宿主规则与 4 大专职技能独立于导出器；`tools/smoke_test.ts` 作为全栈收官回归验证覆盖 US1 + US2 + 前序里程碑

### Parallel Opportunities

- Phase 3 中的 `T005`（`fcpxmlExporter.ts`）、`T006`（`jianyingExporter.ts`）、`T007`（`ExportModal.tsx`）分属独立文件，可三路并行
- Phase 4 中的 `T009`（`ffmpegRoughCutExporter.ts`）可与 Phase 3 的 `T005`/`T006` 同时开发
- Phase 5 中的 `T011`（`ScriptWorkshopModal.tsx`）、`T012`（`GEMINI.md`）、`T013`（`AGENTS.md` + `CLAUDE.md`）、`T014`（编剧双 Skills）、`T015`（美术圣经与导演审片双 Skills）互无文件交集，可五路高并发并行

---

## Parallel Example: User Story 1 & User Story 3

```bash
# 并行实现三大导出器核心模块：
Task T005: "实现 src/server/exporters/fcpxmlExporter.ts"
Task T006: "实现 src/server/exporters/jianyingExporter.ts"
Task T009: "实现 src/server/exporters/ffmpegRoughCutExporter.ts"

# 并行编写多宿主规则与 4 大影视专职 Skills：
Task T012: "编写 GEMINI.md Antigravity 深度协同规则"
Task T013: "编写 AGENTS.md 与 CLAUDE.md 多宿主规则"
Task T014: "编写 stagecut-idea2drama 与 stagecut-novel2drama SKILL.md"
Task T015: "编写 stagecut-series-bible 与 stagecut-director-continuity SKILL.md"
```

---

## Implementation Strategy

### MVP First (优先落地 User Story 1 非编工程导出)

1. 完成 Phase 1 与 Phase 2 共享类型核对
2. 完成 Phase 3（`FCPXML v1.9` + 剪映 5.9 明文多轨草稿 + `ExportModal`）
3. 独立验证非编工程输出格式与时间码对齐精度

### Incremental Delivery (全栈收官交付)

1. 交付 US1 ➔ 打通专业非编（达芬奇 / PR / 剪映 / CapCut）多轨工程一键移交
2. 叠加 US2 ➔ 打通硬件加速、环境音闪避且兼容 Windows 中文路径的硬字幕粗剪 MP4 直出
3. 叠加 US3 ➔ 补齐双入口剧本工坊、三大宿主规则、4 大影视专职 Skills 与 `tools/smoke_test.ts` 全链路自动化验收
4. 执行 Phase 6 三重门禁（`typecheck` + `build` + `test:smoke`）完成整仓收官
