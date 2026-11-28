# 实施计划：M4 · 无感联动收件箱、`uv` 多轨声音管线与可插拔本地算力层

**Branch**: `004-sync-audio-compute` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: 来自 `/specs/004-sync-audio-compute/spec.md` 的功能规范与 `.specify/memory/constitution.md` 项目宪章

## Summary

本计划旨在落地 StageCut 第四里程碑（M4），打通“多宿主 Agent 工单派发 ➔ 磁盘文件实时热刷新 ➔ 浏览器下载夹焦点自动吸片 ➔ 硬件自适应多轨声音合成与分离 ➔ 可插拔本地算力扩展”的完整管线。技术方案上，后端基于 `chokidar` v4 与同源 `ws` 服务构建 `syncHub.ts` 实时同步中枢及 `downloadsIngest.ts` 下载目录稳定态吸片器；声音层通过 `audioService.ts` 编排 `uv` 隔离 Python 脚本（`tools/python/tts_edge.py` 与 `tools/python/demucs_split.py`）和 `FFmpeg` 快速滤波兜底，针对 NVIDIA RTX 50 系 Blackwell（`sm_120`）显卡自动路由 `--index-url https://download.pytorch.org/whl/cu128`；算力扩展层通过 `localComputeService.ts` 提供标准超时受控的 HTTP 适配器对接本地 `ComfyUI` 与 `CosyVoice` / `GPT-SoVITS`；前端提供双语原生的 `AgentQueueView.tsx` 与 `SettingsModal.tsx`。

## Technical Context

**Language/Version**: TypeScript 5.7（`strict: true`，Node.js 20+ ES Module 全栈共享类型）+ Python 3.11+（由 `uv run` 按需隔离托管执行，不污染全局环境）

**Primary Dependencies**:
- 后端：`express` ^4.21.2、`ws` ^8.18.0、`chokidar` ^4.0.3、Node.js 原生 `node:child_process` / `node:fs/promises` / `node:crypto` / `fetch`
- 前端：`react` ^18.3.1、`lucide-react` ^0.468.0、复用 M1 原生 `<dialog>` 封装 `ModalDialog.tsx` 与 `i18n.ts`
- 隔离音频与媒体工具：`ffmpeg` / `ffprobe` CLI、`uv` CLI、`edge-tts`（Python 包）、`demucs` + `torch` / `torchaudio`（Tier 1/2 按需通过 `uv` 拉起，Blackwell `sm_120` 使用 `cu128` 源）

**Storage**: 纯本地文件系统明文持久化——`projects/<projectId>/agent_queue.json`（工单队列）、`projects/<projectId>/episodes/<epId>/storyboard.json`（镜头候选视频与 `audioTracks` 回写）、`projects/<projectId>/media/{videos,audio,keyframes}/`（入库媒体与分轨 `.wav`）、`config/settings.json`（本地算力与下载监听配置）

**Testing**: `npm.cmd run typecheck`（`tsc --noEmit` 严格静态门禁）、`npm.cmd run build`（Vite 生产打包门禁）以及 M5 端到端冒烟验证脚本 `tools/smoke_test.ts` 对工单、配音与分轨契约的联调校验

**Target Platform**: Windows 10/11（重点兼容含中文与空格路径、RTX 50/40 系 CUDA 及核显）、macOS（Apple Silicon `MPS` / Intel）、主流桌面 Linux

**Project Type**: 同源单端口（默认 `127.0.0.1:3210`）本地优先全栈 Web 工作站（Express REST + WebSocket + Vite React SPA + `uv` 辅助子进程）

**Performance Goals**:
- `chokidar` 监听项目文件变更到 `/ws` 推送至前端完成状态同步端到端延迟 `< 500ms`（含 150ms 写入稳定防抖）
- 下载目录焦点自动吸片在文件完成落盘后 `< 1.5s` 内完成稳定性校验（两次间隔 350ms 字节大小一致且文件句柄可读）并入库
- 本地算力健康探测请求严格设置 `2500ms` 超时上限，绝不阻塞 UI 交互线程

**Constraints**:
- 零外部付费商业 API Key 强依赖
- 严禁吸入 `.crdownload`、`.part`、`.tmp`、`.download`、`.opdownload` 等临时下载文件
- Tier 0（无独显、无 `uv` 环境）必须 100% 跑通配音、快速分轨、工单协同与下载吸片，Tier 1/2 任何子进程失败必须自动回退至 Tier 0

**Scale/Scope**: 单剧集工程支持数十集、每集 20–100 个镜头、工单队列数百条任务并发追踪与本地多版本媒体归档

## Constitution Check

*门禁核验：规划阶段逐条对照 `.specify/memory/constitution.md` 五大核心原则（设计前初审与架构落定后复审均已通过）。*

| 宪章原则 | 合规状态 | M4 设计对齐说明 |
| :--- | :--- | :--- |
| **I. 本地优先与零外部付费 API 依赖** | 通过 | 工单存储于本地 `agent_queue.json`，配音默认采用免费免密钥的 `edge-tts`（离线支持静音/系统兜底），`ComfyUI` 与 `CosyVoice`/`GPT-SoVITS` 均为纯本地/局域网可选自建端点，无任何商业付费 API 密钥逻辑。 |
| **II. 全栈严格 TypeScript 类型安全** | 通过 | 所有同步消息 `WsMessage`、工单结构 `AgentQueueFile`、算力设置 `LocalComputeSettings` 及音轨实体统一引用 `src/shared/types.ts`，前后端均开启 `"strict": true`，零 `any` 与零违规 `@ts-ignore`。 |
| **III. 资产与分镜 JSON 契约清晰且向后兼容** | 通过 | `agent_queue.json` 显式携带 `schemaVersion: 1` 并经由 `normalizeQueue` 读写兜底；所有写入 `storyboard.json` 与 `agent_queue.json` 的媒体及音频路径统一采用相对项目根目录的正斜杠规范化路径。 |
| **IV. 硬件自动探测降级与 Tier 0 完整可用** | 通过 | `audioService.ts` 依据 `HardwareProfile` 动态路由：Tier 0 采用 `edge-tts` + `FFmpeg` 双频段滤波快拆；Tier 1/2 且 `uvAvailable` 时启用 `uv` 隔离 `Demucs`（针对 `isBlackwell` / `sm_120` 自动注入 `cu128` PyTorch 索引），一旦失败立即无缝降级至 Tier 0 `FFmpeg` 快拆。 |
| **V. 类型检查与构建门禁必过（不可妥协）** | 通过 | 所有新增前后端模块与类型均纳入根目录 `tsconfig.json` 与 Vite 打包图谱，交付前强制执行 `npm.cmd run typecheck` 与 `npm.cmd run build` 确保零错误退出。 |

## Project Structure

### Documentation (this feature)

```text
specs/004-sync-audio-compute/
├── spec.md                      # M4 功能规范（用户故事、需求、实体与量化成功标准）
├── checklists/
│   └── requirements.md          # 已全部通过核验的规范质量检查清单
├── plan.md                      # 本实施计划（架构、接口契约与宪章门禁核查）
└── tasks.md                     # 按用户故事分组且带并行标记的可执行任务清单
```

### Source Code (repository root)

```text
src/
├── shared/
│   └── types.ts                         # 复用并严格对齐 AgentQueueFile, LocalComputeSettings, WsMessage, ShotAudioTrack 等共享类型
├── server/
│   ├── index.ts                         # 挂载 M4 队列/音频/吸片/本地算力 REST 路由，绑定 syncHub WebSocket 广播
│   └── services/
│       ├── syncHub.ts                   # Chokidar 项目目录监听（150ms 防抖 + JSON 完整性校验）与 /ws 客户端连接池广播中枢
│       ├── downloadsIngest.ts           # 系统 Downloads 目录监听 + 窗口 focus 主动扫描 + .crdownload/.part 过滤 + 字节稳定校验与幂等入库
│       ├── audioService.ts              # 对白配音调度（本地克隆 -> edge-tts -> 静音兜底）与多轨分离调度（Tier 1/2 uv Demucs sm_120/cu128 -> Tier 0 FFmpeg 快拆）
│       └── localComputeService.ts       # 可插拔本地算力 HTTP 适配器：ComfyUI 健康探测与生图工作流提交、CosyVoice / GPT-SoVITS 语音克隆调用
└── client/
    ├── App.tsx                          # 注入 /ws 实时监听重拉钩子、window focus 触发吸片扫描钩子，挂载 AgentQueueView 与 SettingsModal
    ├── i18n.ts                          # 补充 M4 工单、音轨管线、下载吸片与本地算力中英双语词条
    └── components/
        ├── AgentQueueView.tsx           # 工单队列看板（状态过滤、批量派单、宿主提示词复制、重试/取消/清空已完成）
        └── SettingsModal.tsx            # 基于原生 ModalDialog 的设置中心（硬件体检铭牌、Downloads 监听配置、编码器覆盖、ComfyUI 与语音克隆可插拔面板）

tools/
└── python/
    ├── tts_edge.py                      # 独立 Python CLI 脚本：接收文本、音色、语速与输出路径，调用 edge-tts 输出音频文件
    └── demucs_split.py                  # 独立 Python CLI 脚本：封装 htdemucs --two-stems=vocals，输出规范命名的 vocals.wav 与 ambience.wav，自动选择 cuda/mps/cpu
```

**Structure Decision**: 严格延续 StageCut 单仓前后端同源架构，所有后端核心能力模块化封装在 `src/server/services/` 下独立职责文件中，Python 隔离脚本收敛于 `tools/python/` 并通过命令行参数与 JSON 标准输出同 Node.js 通信，前端交互收敛于 `src/client/components/{AgentQueueView,SettingsModal}.tsx`，避免跨模块耦合。

## Core Module & Interface Design

### 1. 实时同步与工单队列 (`syncHub.ts` + `AgentQueueView.tsx`)

- **文件监听策略**：`syncHub.ts` 使用 `chokidar.watch` 监听 `projects/` 目录下的 `*.json` 与 `media/**/*`，启用 `awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }`。对 `.json` 文件在广播前先尝试 `JSON.parse` 校验，若遇到外部 Agent 瞬时半写入则延迟 120ms 重试最多 3 次，确认合法后通过 `/ws` 向所有在线客户端发送类型安全的 `WsMessage`（如 `project:updated`、`bible:updated`、`storyboard:updated`、`stage:updated`、`queue:updated`、`media:ingested`、`audio:completed`）。
- **工单派发接口**：
  - `GET /api/projects/:id/queue`：读取并经 `normalizeQueue` 规范化返回 `AgentQueueFile`。
  - `PUT /api/projects/:id/queue`：全量或批量更新队列状态。
  - `POST /api/projects/:id/queue/enqueue`：根据前端勾选的角色造型卡、场景卡、道具卡或分镜镜头自动组装标准 `AgentTaskItem`（去重同目标 `pending` 任务）追加至 `agent_queue.json`，并广播 `queue:updated`。

### 2. 下载目录焦点自动吸片 (`downloadsIngest.ts`)

- **双触发机制**：
  1. 当 `settings.autoIngestDownloads === true` 时，`chokidar` 后台监听 `settings.downloadsWatchDir`（默认 `path.join(os.homedir(), 'Downloads')`）的新增视频文件（`.mp4`、`.mov`、`.webm`）；
  2. 前端监听浏览器 `window` 的 `focus` 与 `visibilitychange` 事件，切回 StageCut 时调用 `POST /api/projects/:id/ingest/scan`（可携带当前聚焦/待回填的 `targetEpisodeId` 与 `targetShotId`）执行一次即时增量扫描（仅考察开启会话后或最近时间窗口内新增的未处理文件，防止误吸用户数月前的旧下载文件）。
- **完整性与幂等保障**：
  - 扩展名黑名单：直接跳过以 `.crdownload`、`.part`、`.tmp`、`.download`、`.opdownload` 结尾或文件名以 `.` / `~$` 开头的文件；
  - 稳定态校验：间隔 `350ms` 连续两次执行 `fs.stat` 比对 `size > 0` 且两次 `size` 与 `mtimeMs` 完全一致，再以只读文件描述符尝试打开读取文件头字节确认未被独占锁死；
  - 幂等指纹：基于 `${fullPath}|${stat.size}|${Math.floor(stat.mtimeMs)}` 维护已入库集合，确保同一文件绝不重复入库；
  - 自动后处理：入库复制到 `projects/<id>/media/videos/` 后，自动写入目标镜头 `videoCandidates` 并设为 `activeVideoId`，随即异步触发默认音轨快速提取/分离。

### 3. 自适应多轨声音管线 (`audioService.ts` + `tools/python/{tts_edge.py,demucs_split.py}`)

- **对白配音链路 (`POST /api/projects/:id/episodes/:epId/shots/:shotId/tts`)**：
  1. 若 `settings.voiceCloneEnabled` 为真且对应发言角色具备 `voiceCloneRefAudio`，优先委托 `localComputeService.synthesizeClonedVoice(...)`；
  2. 若未启用克隆或本地克隆调用失败，优先通过 `uv run --with edge-tts python tools/python/tts_edge.py`（若无 `uv` 则探测系统 `python` / `npx edge-tts` 可用路径）合成 MP3/WAV 对白文件；
  3. 若处于纯离线环境导致在线免费 TTS 不可达，自动调用 `ffmpeg -f lavfi -i anullsrc=r=24000:cl=mono` 按台词字数估算时长生成有效静音占位 WAV，保证下游时间轴与剪辑工程导出绝不断裂。
- **原片音轨拆离链路 (`POST /api/projects/:id/episodes/:epId/shots/:shotId/split-stems`)**：
  1. 先用 `ffprobe` 检查源视频是否包含音频流；若无音频流，生成同长静音 `ambience.wav` 并安全返回；
  2. 先提取 44.1kHz 双声道无损源音轨 `source_audio.wav`；
  3. **Tier 1 / Tier 2 高精路径**（当 `mode !== 'fast'` 且 `hardware.tier !== 'tier0'` 且 `hardware.uvAvailable`）：
     - 读取 `HardwareProfile`：若 `hardware.isBlackwell`（即 `sm_120` 架构），为 `uv run` 动态附加 `--index-url https://download.pytorch.org/whl/cu128 --extra-index-url https://pypi.org/simple` 以安装原生支持 Blackwell 的 PyTorch 2.7+ `cu128` 轮子；
     - 调用 `tools/python/demucs_split.py --input <source_audio.wav> --out-dir <outDir> --device <cuda|mps|cpu>`，内部执行 `htdemucs --two-stems=vocals`，直接整理输出 `vocals.wav` 与 `ambience.wav`（对应 Demucs 的 `no_vocals.wav` 重命名归档）；
  4. **Tier 0 快速路径与自动回退路径**（当处于 Tier 0、用户指定快速模式或 `Demucs` 子进程非零退出/超时）：
     - 使用单次或双路 `FFmpeg` 音频滤镜：中置人声频段提取（`pan=mono|c0=0.5*c0+0.5*c1,highpass=f=220,lowpass=f=3800`）输出 `vocals.wav`，侧向立体声差分与环境频段保留（`pan=stereo|c0=c0-0.75*c1|c1=c1-0.75*c0` 结合柔和高低通补偿）输出 `ambience.wav`，毫秒级完成双轨交付。

### 4. 可插拔本地算力层 (`localComputeService.ts` + `SettingsModal.tsx`)

- **连通性探测 (`POST /api/local-compute/ping`)**：使用 `AbortSignal.timeout(2500)` 探测 `ComfyUI` 的 `GET /system_stats` 与 `CosyVoice` / `GPT-SoVITS` 的根路径或健康端点，返回结构化 `{ ok, latencyMs, detail }`。
- **ComfyUI 图像渲染适配 (`POST /api/projects/:id/local-compute/comfy-image`)**：支持将镜头提示词、目标画幅宽高（对齐 `ASPECT_SPECS`）及可选首帧参考草图提交至 `POST /prompt`，轮询 `/history/:promptId` 获取生成图片并下载写入镜头 `keyframeACandidates` / `keyframeBCandidates`。
- **本地语音克隆适配**：
  - `cosyvoice` 模式：适配标准 zero-shot / `/inference_zero_shot`（multipart 表单携带 `tts_text`、`prompt_text`、`prompt_wav`）或 JSON API，保存返回的 WAV 音频流；
  - `gpt-sovits` 模式：适配标准 GPT-SoVITS v2 `GET/POST /tts`（携带 `text`、`text_lang`、`ref_audio_path`、`prompt_text`、`prompt_lang`），保存返回的 WAV 音频流。

## Complexity Tracking

> 本特性设计完全符合 `.specify/memory/constitution.md` 全部五项核心原则，无任何违规豁免项。
