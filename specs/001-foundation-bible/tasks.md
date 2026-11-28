---
description: "M1 底座架构、全显卡体检与三大防穿帮剧集圣经实施任务清单"
---

# Tasks: M1 底座架构、全显卡体检与三大防穿帮剧集圣经

**Input**: 来自 `/specs/001-foundation-bible/` 的规格文档（`spec.md`、`plan.md`）

**Prerequisites**: `plan.md`、`spec.md`、`checklists/requirements.md`

**Organization**: 任务按基础架构阶段与三大用户故事分组组织，标有 `[P]` 的任务涉及不同文件，可并行开发。

## Format: `TaskID [P] [Story] Description`

- **`[P]`**: 不同文件且无未完成前置依赖，可并行执行
- **`[Story]`**: 所属用户故事标识（`US1`、`US2`、`US3`）

---

## Phase 1: Setup (项目依赖与工程初始化)

**Purpose**: 安装全栈依赖并确认编译与目录基线

- [X] T001 在仓库根目录执行 `npm.cmd install` 安装前后端及类型依赖，验证 `package.json`、`tsconfig.json` 与 `vite.config.ts` 配置就绪
- [X] T002 [P] 建立 `src/shared/`、`src/server/services/`、`src/client/styles/` 与 `src/client/components/` 源码目录结构

---

## Phase 2: Foundational (M1–M5 全栈共享契约与预设算法库)

**Purpose**: 构建前后端及后续所有里程碑（M1–M5）共同依赖的零 `any` 类型定义、归一化迁移函数与三维光学数学预设

- [X] T003 在 `src/shared/types.ts` 中实现 `SCHEMA_VERSION = 1`、`AspectRatio`、`HardwareTier`、`HardwareProfile`、`LocalComputeSettings`、`SeriesBible`（含角色骨相主卡与多造型 `2×2` 子卡、场景卡、道具卡）、`StageLayout`、`Storyboard`、`AgentQueueFile`、`ExportResult`、`WsMessage` 及五大归一化迁移函数（`normalizeProject`、`normalizeBible`、`normalizeStoryboard`、`normalizeStageLayout`、`normalizeQueue`）
- [X] T004 在 `src/shared/presets.ts` 中实现 `ASPECT_SPECS`（含 `2.39:1 -> 1920x804 / 1434x600` 4 倍数偶数分辨率）、5 套固定方位三维房间白模预设（`ROOM_PRESETS`）、12 种电影级人偶姿态参数（`MANNEQUIN_POSES`）、光学焦段垂直视场角函数 `computeVerticalFovDeg(focalMm, aspectNum)` 以及 180° 轴线正反打三机位解算器 `compute180DegreeRig(actorA, actorB, safeSideSign)`

**Checkpoint**: 共享契约与空间预设就绪，前后端业务模块可并行推进

---

## Phase 3: User Story 1 - 开箱即用的硬件自适应工作站与样板剧集体验 (Priority: P1) 🎯 MVP

**Goal**: 实现真实显卡与编码器分级探测、本地明文工程存储服务、开箱 4 镜正反打样板戏自动合成以及单端口同源服务器

**Independent Test**: 启动后端服务并请求 `/api/health`、`/api/hardware`、`/api/projects` 与 `/api/projects/neon-rain-interrogation/bible`，返回真实硬件档位画像以及自动生成的《霓虹雨夜：第零号审讯》全套圣经、分镜、三维布局与可访问音视频媒体。

### Implementation for User Story 1

- [X] T005 [P] [US1] 在 `src/server/services/hardwareProfiler.ts` 中实现跨平台 GPU 探测（`nvidia-smi` 显存与 RTX 50 Blackwell `sm_120` 识别、macOS `MPS`、Windows CIM/WMI 与 Linux 回退）、`FFmpeg` `256×256` 真实单帧 H.264 编码器降级探测（`h264_nvenc -> h264_videotoolbox -> h264_amf -> h264_qsv -> libx264`）、`uv` 探测及 Tier 0/1/2 分级摘要
- [X] T006 [P] [US1] 在 `src/server/services/projectStore.ts` 中实现 `config/settings.json` 与 `projects/<id>/` 下 `project.json`、`bible/bible.json`、`episodes/<epId>/storyboard.json`、`episodes/<epId>/scenes/<scId>/stage_layout.json`、`agent_queue.json` 的归一化读写、多部分表单文件上传及 Base64 PNG 草图快照保存
- [X] T007 [US1] 在 `src/server/services/demoGenerator.ts` 中实现首次运行自动合成 `projects/neon-rain-interrogation`（《霓虹雨夜：第零号审讯》），生成 2 名带 `2×2` 四宫格设定图的角色、2 处绑定三维白模的场景、2 件道具、`stage_layout.json`、4 镜正反打 `storyboard.json` 以及通过 `ffmpeg` 合成的 4 条真实可播 `.mp4` 样片与 `.wav` 音轨（无 `ffmpeg` 时安全降级）
- [X] T008 [US1] 在 `src/server/index.ts` 中实现单端口（默认 `127.0.0.1:3210`，支持 `PORT` 环境变量覆盖）HTTP + Express REST 路由、`/media` 静态媒体挂载、`/ws` WebSocket 实时广播通道、开发态 Vite 中间件 / `--prod` 生产静态托管，并导出模块化扩展钩子供 M4 与 M5 接入

**Checkpoint**: 后端全套接口、硬件体检与样板剧集自动生成能力独立可用

---

## Phase 4: User Story 3 - 多剧集工程管理、画幅锁定与中英双语无障碍工作台 (Priority: P3，前置 UI 基座)

**Goal**: 构建现代原生样式系统、无障碍 `<dialog>` 模态框、中英双语实时切换上下文、REST 客户端封装与顶栏导航外壳

**Independent Test**: 打开前端页面，验证深浅色自适应表单控件、顶栏项目新建与切换、中英文一键无刷新切换以及模态对话框 `Esc` / 外部点击安全关闭与滚动隔离正常运作。

### Implementation for User Story 3

- [X] T009 [P] [US3] 在 `src/client/styles/global.css` 中编写工作台全局样式，严格落实 `:root { color-scheme: dark light }`、`accent-color` + `@supports not` 降级、`scrollbar-color`（无 transition）+ `@supports not` WebKit 降级，以及 `dialog[open]`、`dialog:modal { overscroll-behavior: contain }` 与 `dialog::backdrop { overflow: hidden; overscroll-behavior: contain }` 规范
- [X] T010 [P] [US3] 在 `src/client/components/ModalDialog.tsx` 中实现基于原生 `<dialog>` + `showModal()` + `closedby="any"` + 指针按下/抬起同在矩形外安全关闭降级的通用模态框组件（零冗余 `role="dialog"` / `aria-modal` / `body` 滚动锁）
- [X] T011 [P] [US3] 在 `src/client/i18n.ts` 中实现覆盖顶栏、硬件体检、剧集圣经、新建项目弹窗及各模块导航插槽的 `zh` / `en` 双语词典与 React Context Provider
- [X] T012 [P] [US3] 在 `src/client/api.ts` 中封装类型安全的前端 REST 请求客户端（硬件体检、设置、项目 CRUD、圣经保存、分镜与舞台读取、工单队列追加、本地媒体上传与草图保存）
- [X] T013 [US3] 在 `src/client/components/HeaderBar.tsx` 中实现顶栏组件，包含品牌标识、剧集下拉切换与新建工程入口、当前画幅分辨率徽章、显卡 Tier 0/1/2 体检状态徽章、核心模块导航标签页及中英文一键切换按钮

**Checkpoint**: 前端设计系统、原生弹窗、双语上下文与顶栏外壳就绪

---

## Phase 5: User Story 2 - 三大防穿帮剧集圣经（Series Bible）全生命周期管理 (Priority: P2)

**Goal**: 交付完整的角色（骨相主卡 + 多造型 `2×2` 子卡）、方位锁定场景与关键道具可视化管理、图片上传及 Agent 派单界面，并在主应用中完成全链路装配

**Independent Test**: 在“剧集圣经”工作区查看样板剧集设定，新增/编辑/删除角色及其多造型子卡、三维预设绑定场景与关键道具，上传参考图并点击派单写入 `agent_queue.json`，通过 WebSocket 或重刷验证持久化无误。

### Implementation for User Story 2

- [X] T014 [US2] 在 `src/client/components/SeriesBibleView.tsx` 中实现完整的三大防穿帮圣经视图：角色骨相主卡与多服装/战损状态 `2×2` 四宫格子卡管理、绑定 `RoomPresetId` 固定方位白模的场景卡管理、关联归属角色的关键道具卡管理、本地图片上传回填以及一键写入 `agent_queue.json` 派单按钮
- [X] T015 [US2] 在 `src/client/App.tsx` 与 `src/client/main.tsx` 中完成主应用装配：初始化加载硬件画像、设置、项目列表与当前剧集圣经/分镜/队列，建立 `/ws` 实时状态同步，集成新建剧集弹窗与 `SeriesBibleView`，并为分镜与时间轴（M2）、双屏三维导演台（M3）、工单收件箱与设置（M4）、后期导出与剧本工坊（M5）提供清晰可扩展的模块化视图插槽

**Checkpoint**: M1 前后端核心闭环完整打通

---

## Phase 6: Polish & Cross-Cutting Concerns (门禁验证与交付收尾)

**Purpose**: 执行严格静态类型检查、生产打包构建与运行期冒烟核验

- [X] T016 执行 `npm.cmd run typecheck` 验证全栈 TypeScript 严格模式零报错、零 `any`
- [X] T017 执行 `npm.cmd run build` 验证 Vite 前端生产包（`dist/client`）编译通过且退出码为 `0`
- [X] T018 运行一次性校验脚本确认 `hardwareProfiler` 与 `demoGenerator` 正常输出硬件画像与《霓虹雨夜：第零号审讯》样板工程，并更新本 `tasks.md` 全部完成勾选状态

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 立即启动，安装依赖并建立目录结构。
- **Foundational (Phase 2)**: 依赖 Phase 1 完成，锁定 `src/shared/types.ts` 与 `src/shared/presets.ts`，作为后续所有模块的唯一共享契约。
- **User Stories (Phase 3–5)**: 均依赖 Phase 2 完成后展开；其中后端（Phase 3）与前端基础组件（Phase 4）互不阻塞，可并行编写，最后在 Phase 5 汇合装配。
- **Polish (Phase 6)**: 在全部源码落地后统一执行 `typecheck`、`build` 与实测验证。

### Parallel Opportunities

- `T005`（`hardwareProfiler.ts`）与 `T006`（`projectStore.ts`）可并行实现；
- `T009`（`global.css`）、`T010`（`ModalDialog.tsx`）、`T011`（`i18n.ts`）、`T012`（`api.ts`）涉及完全独立的前端文件，可一次性并行创建。
