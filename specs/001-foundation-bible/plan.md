# Implementation Plan: M1 底座架构、全显卡体检与三大防穿帮剧集圣经

**Branch**: `001-foundation-bible` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: 来自 `/specs/001-foundation-bible/spec.md` 的功能规格说明书

## Summary

构建 StageCut 的 M1 全栈核心底座：
1. 在 `src/shared/types.ts` 与 `src/shared/presets.ts` 中建立贯穿 M1–M5 的严格 TypeScript 共享类型契约（显式携带 `SCHEMA_VERSION = 1` 与归一化迁移函数）以及 5 套三维房间白模预设、12 种人偶电影姿态、光学垂直 FOV 换算和 180° 轴线正反打三机位解算器；
2. 在 `src/server/` 下构建单端口（`127.0.0.1:3210`）同源 `Express + ws + Vite` 服务，内置跨平台真实显卡与 `FFmpeg` 硬件编码器单帧探测（`hardwareProfiler.ts`）、本地明文工程与媒体存储引擎（`projectStore.ts`），以及首次启动自动生成 4 镜正反打样板戏《霓虹雨夜：第零号审讯》的合成器（`demoGenerator.ts`）；
3. 在 `src/client/` 下构建遵循现代原生 `<dialog>` 与 `color-scheme` 标准的基础样式与模态框组件、中英双语实时切换上下文（`i18n.ts`）、顶栏导航与硬件徽章（`HeaderBar.tsx`）、完整的三大防穿帮剧集圣经工作区（`SeriesBibleView.tsx`），以及为 M2–M5 预留清晰模块化插槽的主应用外壳（`App.tsx`）。

## Technical Context

**Language/Version**: TypeScript 5.7（`"strict": true`，ES2022 Target，ESM 模块体系），Node.js 20+

**Primary Dependencies**:
- 后端：`express` 4.21、`ws` 8.18、`multer` 1.4.5-lts.1、`cors` 2.8、`chokidar` 4.0、`tsx` 4.19
- 前端：`react` 18.3、`react-dom` 18.3、`lucide-react` 0.468、`vite` 6.0、`@vitejs/plugin-react` 4.3（同时在 `package.json` 锁定 `three` 0.169、`@react-three/fiber` 8.17、`@react-three/drei` 9.114 供 M3 直接使用）

**Storage**: 纯本地透明文件夹与明文 JSON / SVG / PNG / MP4 / WAV 文件（`projects/<projectId>/` 与 `config/settings.json`），零外部数据库依赖

**Testing**: `npm.cmd run typecheck`（`tsc --noEmit` 全栈严格类型门禁）、`npm.cmd run build`（`vite build` 生产构建门禁）及服务启动实测校验

**Target Platform**: Windows 10/11（主力验证平台，兼容中文路径与 PowerShell `.cmd` 调用）、macOS（Apple Silicon `MPS` / `VideoToolbox`）及桌面 Linux

**Project Type**: 本地优先单端口全栈 Web 工作站（支持常规浏览器与 Edge/Chrome `--app` 独立无边框窗口模式）

**Performance Goals**: 宿主机显卡与 `FFmpeg` 1 帧编码器探测总耗时 `< 4s`（探测结果内存缓存，支持手动刷新）；中英双语切换与圣经卡片筛选响应 `< 50ms`

**Constraints**: 零商业付费 API Key 依赖；`2.39:1` 画幅必须采用偶数且被 4 整除的分辨率（`1920×804` / 预览 `1434×600`）；原生 `<dialog>` 严禁混用冗余 `role="dialog"`、`aria-modal` 或粗暴锁定 `body` 滚动

**Scale/Scope**: 单机管理数十部短剧工程、每部剧集数十名角色/多套造型与上百个分镜候选版本；M1 直接交付约 12 个核心源码模块并为 M2–M5 锁定全部接口边界

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **原则 I — 本地优先与零外部付费 API 依赖**：**通过**。所有工程元数据、剧集圣经、舞台布局、分镜与工单队列全部以明文 JSON 存入 `projects/<id>/` 与 `config/settings.json`，生图与生视频任务通过 `agent_queue.json` 派发，不包含任何商业 API SDK 或密钥校验。
- **原则 II — 全栈严格 TypeScript 类型安全**：**通过**。`tsconfig.json` 开启 `"strict": true` 并覆盖 `src` 与 `tools`；前后端共享模型全部收敛于 `src/shared/types.ts` 与 `src/shared/presets.ts`，业务代码零 `any`、零 `@ts-ignore`（`<dialog>` 实验性 `closedby` 属性收敛在 `ModalDialog.tsx` 组件内部通过标准 `setAttribute` 或受控属性类型声明安全挂载）。
- **原则 III — 资产与分镜 JSON 契约清晰且向后兼容**：**通过**。`ProjectMeta`、`SeriesBible`、`Storyboard`、`StageLayout`、`AgentQueueFile` 统一携带 `schemaVersion: 1`，并在 `src/shared/types.ts` 中提供 `normalizeProject`、`normalizeBible`、`normalizeStoryboard`、`normalizeStageLayout`、`normalizeQueue` 纯函数自动补齐历史缺省字段。
- **原则 IV — 硬件自动探测降级与 Tier 0 完整可用**：**通过**。`hardwareProfiler.ts` 支持 NVIDIA `nvidia-smi`（含 RTX 50 系 Blackwell `compute_cap >= 12.0` / `sm_120` 识别）、macOS `MPS`、Windows CIM/WMI 与 Linux 回退，并对 `h264_nvenc -> h264_videotoolbox -> h264_amf -> h264_qsv -> libx264` 逐一跑 `256×256` 真实 1 帧编码测试；无独显甚至无 `ffmpeg` 时平滑回退至 Tier 0，绝不阻断圣经管理与服务运行。
- **原则 V — 类型检查与构建门禁必过（不可妥协）**：**通过**。交付前在根目录执行 `npm.cmd run typecheck` 与 `npm.cmd run build`，确保双门禁退出码均为 `0`。

## Project Structure

### Documentation (this feature)

```text
specs/001-foundation-bible/
├── spec.md              # M1 功能规格说明书
├── checklists/
│   └── requirements.md  # 规格质量核验清单（已全部通过）
├── plan.md              # M1 技术实现规划与宪法合规审查
└── tasks.md             # 按依赖排序的可执行实施任务清单
```

### Source Code (repository root)

```text
src/
├── shared/
│   ├── types.ts                     # M1-M5 全栈统一数据模型、REST/WS 契约与 JSON 归一化函数
│   └── presets.ts                   # 画幅常量、5 套 3D 房间预设、12 种人偶姿态、光学 FOV 与 180° 三机位算法
├── server/
│   ├── index.ts                     # 单端口 Express + WebSocket + Vite/静态托管入口与模块化路由注册钩子
│   └── services/
│       ├── hardwareProfiler.ts      # 跨平台 GPU/VRAM/Blackwell 探测、FFmpeg 真实单帧编码器探测与 Tier 分级
│       ├── projectStore.ts          # 剧集目录 CRUD、圣经/分镜/舞台/队列/设置读写、文件上传与草图落盘
│       └── demoGenerator.ts         # 《霓虹雨夜：第零号审讯》4 镜正反打样板工程与 SVG/MP4/WAV 自动合成器
└── client/
    ├── main.tsx                     # React 18 根节点挂载与全局样式引入
    ├── App.tsx                      # 工作台主状态容器、WebSocket 实时同步与 M1-M5 模块化视图插槽
    ├── api.ts                       # 类型安全的本地 REST 接口客户端封装
    ├── i18n.ts                      # 简体中文 / English 双语词典与 React Context 即时切换
    ├── styles/
    │   └── global.css               # 现代暗色导演台设计系统、color-scheme、accent-color、scrollbar 与原生 dialog 样式
    └── components/
        ├── ModalDialog.tsx          # 原生 <dialog showModal> + closedby="any" + 外部点击安全降级封装
        ├── HeaderBar.tsx            # 顶栏项目切换器、画幅徽章、硬件分级徽章、工作区导航与双语切换
        └── SeriesBibleView.tsx      # 角色骨相+2x2 多造型子卡、3D 方位场景卡、关键道具卡完整管理与派单视图
```

**Structure Decision**: 采用同仓单包全栈架构（`src/shared` + `src/server` + `src/client`），前后端直接复用同一份 `tsconfig.json` 与 `src/shared/*` 纯类型及数学预设模块，由单端口 Node 服务同源挂载 `/api`、`/media`、`/ws` 与前端页面，彻底消除本地媒体读取与后续 WebGL 截图导出的跨域问题，并为 Wave 2 的 M2–M5 模块预留无冲突的独立文件边界。

## Complexity Tracking

本特性完全符合项目宪法全部五大原则，无任何违规豁免项。
