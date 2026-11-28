---
description: "M5 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills 可执行任务清单"
---

# Tasks: M5 · 三大后期工程导出器、双入口剧本工坊、多宿主规则与 4 大专职 Skills

**Input**: 来自 `/specs/005-exporters-skills/` 的 `plan.md` 与 `spec.md` 设计文档

**Prerequisites**: `plan.md`（必需）、`spec.md`（必需）、M1 基础存储与共享类型契约 `src/shared/types.ts`、M4 音轨管线与工单队列契约

**Tests**: 包含端到端全链路自动化冒烟验证脚本 `tools/smoke_test.ts`，并以 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run test:smoke` 全部零退出码作为最终收官门禁。

**Organization**: 任务按用户故事（US1 ➔ US2 ➔ US3）模块化组织，大量独立文件标记 `[P]` 支持高并发实现。

## 任务格式说明

- **复选框与编号**：统一采用 `- [X] T001` 递增编号格式
- **`[P]` 并行标记**：仅用于操作不同文件且无未完成前置依赖的可并行任务
- **故事归属标签**：用户故事阶段任务显式标注 `[US1]`、`[US2]`、`[US3]`；准备阶段、基础底座阶段与收尾阶段不标故事标签
- **精确路径**：每条任务均指明仓库内真实目标文件路径

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 准备后期导出器模块目录、技能包目录结构及 M5 双语界面文案

- [X] T001 创建后端后期导出器目录 `src/server/exporters/` 与专职技能目录 `.agents/skills/stagecut-{screenwriter,art-director,cinematographer,continuity-auditor}/`
- [X] T002 [P] 在 `src/client/components/exporters/` 中提供 M5 三大后期导出器（`FCPXML`、剪映明文草稿、`FFmpeg` 粗剪成片）与双入口剧本工坊（`Idea2Drama`、`Novel2Drama`）完整中英双语词条与样式 `exporters.css`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 对齐后期导出与剧本工坊的前后端共享类型契约及公共 `.srt` 字幕时间码生成工具

**⚠️ 关键前置**: 完成本阶段后，US1、US2、US3 可全面并行展开

- [X] T003 核对 `src/shared/types.ts` 中的 `ExportFormat`、`ExportResult`、`AgentQueueTaskType` 类型定义及 `ASPECT_SPECS` 中 `9:16`（`1080×1920`）、`16:9`（`1920×1080`）、`2.39:1`（`1920×804`）偶数像素约束，并实现 `src/server/exporters/exportHelpers.ts`
- [X] T004 [P] 在 `src/client/components/exporters/exportersApi.ts` 中封装触发三大导出器、查询导出历史与提交双入口剧本工坊任务的类型安全 API 调用函数

**Checkpoint**: 导出与工坊共享类型底座就绪，各用户故事可并行进入开发

---

## Phase 3: User Story 1 - 一键导出专业非编多轨工程：FCPXML v1.9 与剪映 5.9 / CapCut 明文草稿 (Priority: P1) 🎯

**Goal**: 实现达芬奇 / Premiere 多通道 `FCPXML v1.9` + `.srt` 导出器与剪映 5.9 / CapCut 明文 `draft_content.json` + `draft_meta_info.json` 多轨草稿目录导出器，以及统一导出弹窗 `ExportModal.tsx`

**Independent Test**: 针对多镜头剧集分别触发 `FCPXML` 与剪映草稿导出，验证 `.fcpxml` 符合 v1.9 多轨语法且附带 `.srt`，验证剪映草稿目录生成合法的明文双 JSON 文件并准确排布视频轨、字幕轨、角色配音轨与环境音效轨

### Implementation for User Story 1

- [X] T005 [P] [US1] 实现 `src/server/exporters/fcpxmlExporter.ts`：生成符合 `FCPXML v1.9` 标准的 `.fcpxml` 与同目录 UTF-8 `.srt` 字幕文件，采用 `100/2400s` 有理数帧时长对齐画幅分辨率，排布 `V1` 主画面轨（无视频时自动静帧图兜底）、`lane="1"` 字幕层、`lane="-1"` 角色对白轨与 `lane="-2"` 环境音效轨，并严格转义 XML 特殊字符
- [X] T006 [P] [US1] 实现 `src/server/exporters/jianyingExporter.ts`：生成兼容剪映 5.9 / CapCut 的明文草稿目录（含本地 `assets/` 素材归档、`draft_content.json` 与 `draft_meta_info.json`），使用微秒时间码构建视频、字幕、对白与闪避环境音 4 条轨道，并支持可选同步写入 `settings.jianyingDraftRoot`
- [X] T007 [P] [US1] 实现 `src/client/components/exporters/ExportModal.tsx`：基于 `ModalDialog.tsx` 原生 `<dialog>` 组件展示三大导出出口卡片、当前画幅分辨率与硬件编码器状态、剪映草稿目录提示、导出执行进度及产物路径一键复制与下载预览反馈
- [X] T008 [US1] 在 `src/server/extensions/m5ExportersExtension.ts` 中封装导出路由注册器 `registerM5Exporters`（`POST /api/projects/:id/episodes/:epId/export/fcpxml`、`POST /api/projects/:id/episodes/:epId/export/jianying`、`GET /api/projects/:id/episodes/:epId/exports`），供 `src/server/index.ts` 与 `src/client/App.tsx` 模块化挂载

**Checkpoint**: User Story 1 独立闭环可用——导演已可一键导出达芬奇/PR 与剪映/CapCut 专业多轨工程

---

## Phase 4: User Story 2 - 硬件加速、环境音自动闪避与 Windows 中文路径安全的粗剪 MP4 导出 (Priority: P2)

**Goal**: 实现支持硬件加速编码自动降级、角色对白期间环境音自动压低（Ducking），且通过子进程 `cwd` 相对路径彻底免疫 Windows 中文与盘符冒号路径问题的带字幕粗剪 MP4 导出器

**Independent Test**: 在含中文与 `C:` 盘符冒号的 Windows 路径下触发粗剪 MP4 导出，验证输出视频分辨率严格为偶数、内嵌硬字幕、对白与闪避环境音混音正常，且硬件编码器不可用时可自动回退 `libx264` 成功出片

### Implementation for User Story 2

- [X] T009 [US2] 实现 `src/server/exporters/ffmpegRoughCutExporter.ts`：按 `ASPECT_SPECS` 偶数宽高逐镜归一化视频/静帧兜底与 `48000Hz` 双声道音频（实现 `dialogue` 1.0 叠加压低 `ambience` 0.45 的 Ducking 混音），在导出目录内写入 `concat_list.txt` 与 UTF-8 `roughcut_subs.srt`，使用 `{ cwd: exportDir }` 执行纯 ASCII 相对路径字幕烧录，并实现首选硬件编码器向 `libx264` 的自动重试降级
- [X] T010 [US2] 在 `src/server/extensions/m5ExportersExtension.ts` 与 `src/client/components/exporters/ExportModal.tsx` 中连通粗剪 MP4 导出路由（`POST /api/projects/:id/episodes/:epId/export/roughcut`），在导出结果面板展示实际命中的编码器名称、内嵌 `<video>` 成片预览与回退警告

**Checkpoint**: 三大后期导出器（`FCPXML`、剪映明文草稿、`FFmpeg` 硬件加速粗剪 MP4）全部闭环可用

---

## Phase 5: User Story 3 - 双入口剧本工坊、多宿主协同规则、4 大影视专职 Skills 与端到端冒烟自检 (Priority: P3)

**Goal**: 交付双入口剧本工坊 `ScriptWorkshopModal.tsx`、根目录三大宿主规则（`GEMINI.md`、`AGENTS.md`、`CLAUDE.md`）、4 大 `.agents/skills/stagecut-*/SKILL.md` 影视专职技能包与端到端冒烟验证 `tools/smoke_test.ts`

**Independent Test**: 验证 `ScriptWorkshopModal` 双入口可创建分镜骨架并写入 `agent_queue.json`；核验 3 份宿主规则与 4 份 `SKILL.md` 契约完整无占位符；执行 `npm.cmd run test:smoke` 验证全链路冒烟测试以退出码 `0` 通过

### Implementation for User Story 3

- [X] T011 [P] [US3] 实现 `src/server/services/scriptWorkshopService.ts` 与 `src/client/components/exporters/ScriptWorkshopModal.tsx`（含 `POST /api/projects/:id/script/workshop` 路由）：支持“一句话灵感原创（`Idea2Drama`）”与“小说章节改编（`Novel2Drama`）”双模式输入，生成 `script.md`、`storyboard.json`、180° 安全 `stage_layout.json`、安全合并 `bible.json` 角色/场景草案，并向 `agent_queue.json` 入队编剧任务与提供一键复制宿主唤醒指令
- [X] T012 [P] [US3] 编写根目录 `GEMINI.md`：深度定制 Antigravity 宿主协同规范，详述零 API Key 原则、强制使用内置 `image-generator` 生成 `2×2` 四宫格三视图与首尾帧、12 类 `AgentQueueTaskType` 契约及 Google Flow `Veo 3.1` 提示词语法
- [X] T013 [P] [US3] 编写根目录 `AGENTS.md`（含现代浏览器支持策略与渐进回退规范）与 `CLAUDE.md`：分别为 Codex / Cursor / Windsurf 与 Claude Code 提供对齐项目宪章的本地 JSON 契约读写规范、Windows `npm.cmd` 命令约定、硬件分级边界及 4 大专职技能调度指南
- [X] T014 [P] [US3] 编写 `.agents/skills/stagecut-screenwriter/SKILL.md` 与 `.agents/skills/stagecut-art-director/SKILL.md`：完整定义双入口原创/小说拆集编剧规范及防吃书剧集美术圣经（骨相锁定词、多套服装/战损 `2×2` 三视图、固定方位 3D 场景卡与关键道具卡）规范
- [X] T015 [P] [US3] 编写 `.agents/skills/stagecut-cinematographer/SKILL.md` 与 `.agents/skills/stagecut-continuity-auditor/SKILL.md`：完整定义 3D 舞台 180° 轴线机位调度、`16/35/50/85mm` 光学焦段、`A ➔ B` `Veo 3.1` 提示词及跨镜 5 维防穿帮连续性审片回写 `continuityAudit` 规范
- [X] T016 [US3] 对齐端到端全链路冒烟测试 `tools/smoke_test.ts` 调用契约（`registerM5Exporters`、`fcpxmlExporter`、`jianyingExporter`、`ffmpegRoughCutExporter` 及 `scriptWorkshopService`）

**Checkpoint**: 双入口剧本工坊、多宿主 AI 规则与专职技能生态及全栈冒烟验证契约全部就绪

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 全仓合规审查、跨平台细节打磨与最终三重门禁验收

- [X] T017 全面核查三大导出器、多宿主规则与 4 大 `SKILL.md` 100% 满足 `MIT` 纯自研要求、零外部付费 API Key 依赖、零 `any` 类型及 `2.39:1`（`1920×804`）画幅一致性
- [X] T018 运行 `npm.cmd run typecheck` 验证 M5 全模块严格类型检查零报错通过（并移交 Wave 2 集成节点汇总执行 `npm.cmd run build` 与 `npm.cmd run test:smoke`）
