<!--
Sync Impact Report
- Version change: N/A (initial template) → 1.0.0
- Modified principles:
  - [PRINCIPLE_1_NAME] → I. 本地优先与零外部付费 API 依赖 (Local-First & Zero Paid API Keys)
  - [PRINCIPLE_2_NAME] → II. 全栈严格 TypeScript 类型安全 (End-to-End Strict TypeScript Safety)
  - [PRINCIPLE_3_NAME] → III. 资产与分镜 JSON 契约清晰且向后兼容 (Clear & Backward-Compatible JSON Schemas)
  - [PRINCIPLE_4_NAME] → IV. 硬件自动探测降级与 Tier 0 完整可用 (Hardware Auto-Tiering & Tier 0 Baseline)
  - [PRINCIPLE_5_NAME] → V. 类型检查与构建门禁必过（不可妥协）(Mandatory Typecheck & Build Gate — NON-NEGOTIABLE)
- Added sections:
  - 技术栈与开源合规约束 (Tech Stack & Open-Source Compliance)
  - 开发工作流与交付门禁 (Development Workflow & Quality Gates)
- Removed sections: None
- Follow-up TODOs: None
-->

# StageCut Constitution

## Core Principles

### I. 本地优先与零外部付费 API 依赖 (Local-First & Zero Paid API Keys)

- 所有剧集工程、角色/场景/道具资产、分镜表、3D 舞台布局与导出产物必须（MUST）以透明本地目录与明文文件（JSON / Markdown / 标准媒体格式）存储在本地磁盘，严禁依赖云端专有数据库或强制联网账号体系。
- 系统核心运行链路必须（MUST）保持零外部付费 API Key 强依赖，严禁在默认业务流中硬编码或强制要求 `OpenAI`、`fal.ai`、`ElevenLabs`、`Runway` 等商业计费接口密钥。
- AI 编剧、首帧生图与动态视频生产必须（MUST）优先通过多宿主文件队列（`agent_queue.json` 对接 Antigravity 内置 `image-generator` 等宿主能力）与本地收件箱桥接（Google Flow 下载目录监听 / 手动拖拽）闭环完成；本地算力扩展（如 `ComfyUI`、`CosyVoice` / `GPT-SoVITS`）仅作为用户显式配置的可插拔接口。
- **理由**：彻底消除意外 API 账单风险与云端供应商锁定，确保个人创作者与开源社区用户在零密钥条件下即可跑通完整 AI 影视制作闭环。

### II. 全栈严格 TypeScript 类型安全 (End-to-End Strict TypeScript Safety)

- 前端（`Vite 6` + `React 18` + `React Three Fiber` / `Three.js`）与后端（`Node.js` + `Express` + `ws`）必须（MUST）统一启用 `tsconfig.json` 中的 `"strict": true` 模式。
- 前后端共享的数据模型、REST 接口载荷、WebSocket 事件消息以及落盘 JSON 结构必须（MUST）统一收敛至共享类型模块（如 `src/shared/`），严禁前后端各自维护互不校验的重复结构定义。
- 业务代码中严禁（MUST NOT）无故使用 `any` 或 `@ts-ignore` 掩盖类型错误；确因浏览器实验性原生属性（如 HTML `<dialog closedby>`）需要类型断言时，必须收敛在独立封装组件边界内并附简明注释。
- **理由**：StageCut 同时横跨 3D 空间矩阵、多轨音视频时间轴与多格式剪辑工程导出（`FCPXML` / 剪映草稿），严格编译期类型约束是防止坐标错位、时间码精度丢失与跨端字段失配的第一道防线。

### III. 资产与分镜 JSON 契约清晰且向后兼容 (Clear & Backward-Compatible JSON Schemas)

- `Series Bible`（`bible.json`：含角色骨相主卡与多造型 `2×2` 子卡、绑定固定方位 3D 白模的场景卡、关键道具卡）、分镜脚本（`storyboard.json`）、3D 舞台配置（`stage_layout.json`）及任务队列（`agent_queue.json`）必须（MUST）采用人类可读、语义自解释的 JSON 字段命名，并显式携带 `schemaVersion` 字段。
- 对上述持久化 JSON 结构进行迭代扩展时，必须（MUST）保证向后兼容：新增字段必须提供合理的默认值或设为可选字段，读取旧版项目文件时必须通过解析层自动补齐缺省值（Graceful Migration），严禁因版本升级导致既有本地剧集目录无法打开或丢失资产引用。
- 跨镜头引用（如 `characterId`、`variantId`、`locationId`、`propId`）必须（MUST）使用稳定的唯一标识符，媒体文件路径一律使用相对于项目根目录的规范化相对路径（导出时再由后端按目标平台解析绝对路径）。
- **理由**：在“本地文件夹即数据库”且由人类导演、Web 前端与多宿主 AI Agent 共同读写的架构下，清晰且向后兼容的 JSON 契约是防止跨集吃书与工程损坏的核心保障。

### IV. 硬件自动探测降级与 Tier 0 完整可用 (Hardware Auto-Tiering & Tier 0 Baseline)

- 服务启动时必须（MUST）自动探测宿主机显卡型号、显存容量、计算后端（NVIDIA `CUDA` 含 RTX 50 系 Blackwell `sm_120`、Apple Silicon `MPS`、AMD / Intel 加速与纯 `CPU`）以及实际可用的 `FFmpeg` 编码器（通过真实帧编码校验按 `h264_nvenc` / `h264_videotoolbox` / `h264_amf` / `h264_qsv` 顺序平滑降级至 `libx264`）。
- **Tier 0（核显 / 无独显轻薄本）必须（MUST）完整跑通全部核心制片闭环**：包括双屏 WebGL 3D 导演台（人偶摆位、180° 正反打三机位、`A ➔ B` 起止帧快照导出）、`Series Bible` 管理、`edge-tts` 配音、Agent 工单与收件箱联动、快速音轨处理，以及三大后期工程/视频导出（`FCPXML`、剪映 5.9 / CapCut 明文草稿、`FFmpeg` 粗剪 MP4）。
- **Tier 1（6G–12G 显存，按需 `uv` 隔离运行 `Demucs`）** 与 **Tier 2（16G+ 大显存，可插拔挂载本地 `ComfyUI` 与本地语音克隆）** 必须（MUST）作为渐进增强能力存在：当高阶算力环境未安装、显存不足或外部本地服务离线时，系统必须给出清晰状态提示并自动回退至 Tier 0 可用路径，严禁阻塞主流程或导致服务崩溃。
- **理由**：作为面向全球开源（`MIT`）的导演工具，必须同时兼顾轻薄核显笔记本外出创作与大显存台式工作站重度生产的无缝切换体验。

### V. 类型检查与构建门禁必过（不可妥协）(Mandatory Typecheck & Build Gate — NON-NEGOTIABLE)

- 任何功能模块、接口改动或缺陷修复在宣告交付前，必须（MUST）在项目根目录完整执行并通过 `npm run typecheck`（Windows PowerShell 环境下为 `npm.cmd run typecheck`）与 `npm run build`（`npm.cmd run build`），退出码必须全部为 `0`。
- 严禁（MUST NOT）跳过门禁验证、修改构建脚本屏蔽报错，或在存在未解决编译/打包错误的状態で提交功能交付。
- **理由**：前后端同仓共享类型与 Vite 生产打包能够即时捕获悬空引用、SSR/浏览器全局对象误用与 Three.js 资源导入异常，确保每一次迭代均处于随时可启动、可分发的稳定状态。

## 技术栈与开源合规约束

- **许可证纯净性**：全仓遵循 `MIT` 开源协议，所有业务代码、前端组件、后端导出器与 `.agents/skills/` 技能文档必须（MUST）保持 100% 纯自研（Clean-Room Implementation），严禁拷贝任何 `AGPL-3.0` 或其他传染性协议源码。
- **核心技术栈锁定**：
  - 前端：`Vite 6` + `React 18`（保障与 `@react-three/fiber` v8 及 `@react-three/drei` v9 的稳定兼容）+ `Three.js` + 原生语义化现代 Web 标准（`<dialog>`、`color-scheme` 等）。
  - 后端：`Node.js` + `Express` + `ws` + `chokidar` 单端口同源托管服务，消除 WebGL 画布截图与本地媒体预览的跨域（CORS）污染。
  - 辅助隔离工具链：Python 音频处理脚本（`edge-tts`、`Demucs`）统一通过 `uv` 托管隔离环境按需调用，不污染宿主全局 Python 环境。
- **原生双语支持**：用户界面文案与核心说明文档必须（MUST）原生维护 `简体中文 / English` 双语映射，支持运行时一键无刷新切换。
- **画幅全链路一致性**：`9:16`、`16:9`、`2.39:1` 三种画幅必须在 3D 取景器、首尾帧快照、分镜预览与三大导出器中严格对齐分辨率，且所有视频编码输出宽高必须为偶数（如 `2.39:1` 采用 `1920×804`），防止硬件编码器报错。

## 开发工作流与交付门禁

- **规格驱动开发（Spec-Driven Workflow）**：新特性开发遵循 `.specify/` 规范流程（`constitution` ➔ `specify` ➔ `plan` ➔ `tasks` ➔ `implement`），设计文档与任务拆解必须逐项核对本宪法中的五大核心原则。
- **分层渐进验证**：
  1. 静态门禁：每次代码变更后必跑 `npm run typecheck` 与 `npm run build`；
  2. 接口与导出验证：涉及存储契约、硬件探测或后期导出器改动时，需验证 `FCPXML`、剪映明文草稿 JSON 与 `FFmpeg` 成片输出的格式有效性；
  3. Windows 路径兼容性：涉及 `FFmpeg` 字幕滤镜（`libass`）或文件监听逻辑时，必须确保包含中文字符与盘符冒号的工作目录路径正常运行。

## Governance

- 本宪法为 StageCut 项目的最高架构与工程准则，优先级高于局部实现习惯与临时变通方案；所有多宿主规则文件（`GEMINI.md`、`AGENTS.md`、`CLAUDE.md`）及代码评审均须与本宪法保持一致。
- **修订流程**：对核心原则的删减、重新定义或技术栈重大变更，必须通过 `speckit-constitution` 流程更新 `.specify/memory/constitution.md`，同步评估对既有模板与本地项目数据结构的兼容性影响，并记录修订说明。
- **版本演进策略**：遵循语义化版本号 `MAJOR.MINOR.PATCH`：
  - `MAJOR`：移除核心原则、引入不向后兼容的治理/数据契约变更或更改开源协议约束；
  - `MINOR`：新增核心原则章节或实质性扩充工程门禁与架构约束；
  - `PATCH`：措辞澄清、排版修正或不影响规范本意的细节补充。
- **合规审查**：每个特性在规划（Plan）阶段须通过 Constitution Check 校验，在实施（Implement）收尾阶段须出示 `npm run typecheck` 与 `npm run build` 通过凭证。

**Version**: 1.0.0 | **Ratified**: 2026-11-28 | **Last Amended**: 2026-11-28
