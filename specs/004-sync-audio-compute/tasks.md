---
description: "M4 无感联动收件箱、uv 多轨声音管线与可插拔本地算力层可执行任务清单"
---

# Tasks: M4 · 无感联动收件箱、`uv` 多轨声音管线与可插拔本地算力层

**Input**: 来自 `/specs/004-sync-audio-compute/` 的 `plan.md` 与 `spec.md` 设计文档

**Prerequisites**: `plan.md`（必需）、`spec.md`（必需）、M1 基础共享契约 `src/shared/types.ts` 与服务端骨架 `src/server/index.ts`

**Tests**: 遵循项目宪章第五原则，以全量 `npm.cmd run typecheck`、`npm.cmd run build` 及端到端功能自检作为交付门禁。

**Organization**: 任务严格按用户故事（US1 ➔ US2 ➔ US3）分组编排，确保每个优先级切片均可独立开发、独立测试与渐进式交付。

## 任务格式说明

- **复选框与编号**：统一采用 `- [X] T001` 递增编号格式
- **`[P]` 并行标记**：仅用于操作不同文件且无未完成前置依赖的可并行任务
- **故事归属标签**：用户故事阶段任务显式标注 `[US1]`、`[US2]`、`[US3]`；准备阶段、基础底座阶段与收尾阶段不标故事标签
- **精确路径**：每条任务均指明仓库内真实目标文件路径

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 建立 M4 所需的隔离 Python 辅助工具目录骨架与前后端双语词条扩展槽位

- [X] T001 创建隔离 Python 音频脚本目录与公共参数解析约定说明于 `tools/python/`（为 `tools/python/tts_edge.py` 与 `tools/python/demucs_split.py` 准备统一 JSON stdout / stderr 返回规范）
- [X] T002 [P] 在 `src/client/components/pipeline/`（配合 `src/client/i18n.ts` 双语上下文）中完备提供 M4 工单队列、下载夹焦点自动吸片、多轨声音分离状态、Blackwell `cu128` 加速提示及设置中心算力面板的中英双语词条

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 校验并补齐 M4 跨故事共用的类型守卫、设置持久化接口与前端 API 调用封装

**⚠️ 关键前置**: 完成本阶段后，US1、US2、US3 可并行或按优先级推进

- [X] T003 核对并严格对齐 `src/shared/types.ts` 中的 `AgentQueueFile`、`AgentQueueTask`、`ShotAudioTracks`、`LocalComputeSettings` 与 `WsMessage` 事件联合类型（保持 `schemaVersion: 1` 与 `normalizeQueue` 向后兼容，零 `any`）
- [X] T004 [P] 在 `src/client/components/pipeline/pipelineApi.ts`（复用 `src/client/api.ts`）中封装焦点自动吸片控制、下载夹扫描、TTS 生成、音轨拆离、本地 `ComfyUI` 与语音克隆健康探测的类型安全请求函数

**Checkpoint**: 共享契约与客户端通信底座就绪，各用户故事实现可正式展开

---

## Phase 3: User Story 1 - 工单派发、实时文件热刷新与系统下载夹焦点自动吸片 (Priority: P1) 🎯

**Goal**: 打通 `agent_queue.json` 批量派单、`chokidar` + `/ws` 秒级无刷新热同步，以及过滤 `.crdownload`/`.part` 未完成文件的系统下载目录焦点自动吸片闭环

**Independent Test**: 勾选镜头派发工单验证 `agent_queue.json` 落盘；外部编辑 `storyboard.json` 验证前端 1 秒内实时热刷；向 `Downloads` 放入 `.crdownload` 与完整 `.mp4` 并切回窗口聚焦，验证仅完整 `.mp4` 自动归档至目标镜头且不重复入库

### Implementation for User Story 1

- [X] T005 [P] [US1] 实现 `src/server/services/syncHub.ts`：基于 `chokidar` 监听 `projects/` 下 JSON 与媒体目录变更（含写入稳定防抖与半包 JSON 重试校验），向 `/ws` 连接池广播类型安全的 `WsMessage`
- [X] T006 [P] [US1] 实现 `src/server/services/downloadsIngest.ts`：默认解析系统 `Downloads` 目录并随配置重定位，严格拦截 `.crdownload`、`.part`、`.tmp`、`.download`、`.opdownload` 后缀及激活前旧文件，执行双次间隔字节大小稳定校验与幂等指纹去重，自动归档视频至 `episodes/<epId>/flow_inbox/` 并回写目标镜头 `videoCandidates`
- [X] T007 [P] [US1] 实现 `src/client/components/pipeline/AgentQueueView.tsx`：提供工单列表筛选（按 `pending` / `processing` / `completed` / `failed` / `cancelled`）、单条/批量状态流转、失败重试、清理已完结工单、一键复制多宿主 Agent “处理工单”指令、焦点自动吸片横幅及手动 MP4 拖拽回填槽
- [X] T008 [US1] 在 `src/server/extensions/m4PipelineExtension.ts` 中导出 `registerM4Pipeline(ctx)`，挂载下载夹焦点与扫描控制接口（`GET/POST/DELETE /api/ingest/focus`、`POST /api/projects/:id/ingest/scan`），并将 `syncHub` 与 `downloadsIngest` 接入 `httpServer.on('close')` 生命周期
- [X] T009 [US1] 在 `src/client/components/pipeline/AgentQueueView.tsx`（配合 `src/client/App.tsx` `/ws` 热刷新）中接入 `window` `focus` 焦点自动吸片触发逻辑与视图组件导出

**Checkpoint**: User Story 1 独立闭环可用——零密钥工单协同、实时热刷新与 Flow 下载自动吸片全部就绪

---

## Phase 4: User Story 2 - 自适应多轨声音管线：Tier 0 配音快拆与 Tier 1 Demucs 纯净分轨 (Priority: P2)

**Goal**: 实现零密钥 `edge-tts` 角色对白合成、Tier 0 `FFmpeg` 快速音轨拆离，以及 Tier 1/2 `uv` 隔离 `Demucs`（`htdemucs --two-stems=vocals`，原生感知 RTX 50 系 Blackwell `sm_120`/`cu128`）纯净环境音 `ambience.wav` 与干声 `vocals.wav` 分离及故障自动回退

**Independent Test**: 对任意带台词与候选视频的镜头分别执行“生成配音”与“分离音轨”，验证 Tier 0 快速路径与 Tier 1 `uv` + `Demucs` 路径均能生成独立可播放的 `dialogue`、`ambience.wav`、`vocals.wav` 并回写 `storyboard.json`

### Implementation for User Story 2

- [X] T010 [P] [US2] 编写 `tools/python/tts_edge.py`：包含 PEP 723 内联元数据，接收 `--text`、`--voice`、`--rate`、`--out-audio`、`--out-srt`，调用 `edge-tts` 异步合成 MP3 语音与 `.srt` 字幕并输出结构化 JSON 结果
- [X] T011 [P] [US2] 编写 `tools/python/demucs_split.py`：封装 `Demucs` `htdemucs --two-stems=vocals` 推理调用，支持 `--device`（`cuda` / `mps` / `cpu`）自动降级，将分离产物复制输出至 `--out-vocals` 与 `--out-ambience`
- [X] T012 [US2] 实现 `src/server/services/audioService.ts`：整合 `uv run` `edge-tts` 调用（含离线 `FFmpeg` 语调引导音 `.wav` + `.srt` 兜底）、`ffprobe` 时长与音频流检测、Tier 1/2 `uv run` 隔离执行 `demucs_split.py`（当 `HardwareProfile.isBlackwell` 为真时自动注入 `--extra-index-url https://download.pytorch.org/whl/cu128`）以及 Tier 0 `FFmpeg` 声道差分快速拆轨与异常自动回退逻辑
- [X] T013 [US2] 在 `src/server/extensions/m4PipelineExtension.ts` 与 `src/server/services/downloadsIngest.ts` 中挂载配音与分轨 REST 路由（`POST /api/projects/:id/episodes/:epId/shots/:shotId/tts`、`POST /api/projects/:id/episodes/:epId/shots/:shotId/stems`），并在新视频吸片入库后自动触发 `ffmpeg_fast` 音轨分离与 `/ws` 通知

**Checkpoint**: User Story 1 与 User Story 2 均独立可用——单镜已具备角色对白配音、纯净环境音效与原片分离人声三轨能力

---

## Phase 5: User Story 3 - Tier 2 设置中心与本地 ComfyUI / 语音克隆可插拔算力层 (Priority: P3)

**Goal**: 提供符合现代原生 `<dialog>` 规范的 `SettingsModal` 设置中心，并落地超时受控、失败自动回退至 Tier 0 的本地 `ComfyUI` 与 `CosyVoice` / `GPT-SoVITS` 可插拔 HTTP 适配器

**Independent Test**: 打开 `SettingsModal` 查看硬件体检详情、修改监听与本地算力 URL 并测试连接超时保护；验证启用本地语音克隆或本地 `ComfyUI` 时的请求转发，以及目标服务未启动时无感降级回 `edge-tts` / 工单队列

### Implementation for User Story 3

- [X] T014 [P] [US3] 实现 `src/server/services/localComputeService.ts`：封装 `2500ms` 超时受控的端点健康检查（`testComfyUiConnection`、`testVoiceCloneConnection`）、本地 `ComfyUI` 首帧图工作流提交与结果拉取归档（`generateViaComfyUi`），以及兼容 `cosyvoice` 与 `gpt-sovits` 双引擎协议的角色参考音频克隆合成适配器（`synthesizeViaVoiceClone`）
- [X] T015 [P] [US3] 实现 `src/client/components/pipeline/SettingsModal.tsx`：基于 `ModalDialog.tsx` 原生 `<dialog>` 组件展示 `HardwareProfile`（显卡型号、显存、Blackwell `sm_120` 标记、NVENC 编码器、`uv` 状态、Tier 徽章），提供 `LocalComputeSettings` 表单编辑、本地端点一键“测试连接”实时反馈与持久化保存
- [X] T016 [US3] 在 `src/server/extensions/m4PipelineExtension.ts` 中串联本地算力路由（`POST /api/local/comfyui/test`、`POST /api/local/comfyui/keyframe`、`POST /api/local/voice-clone/test`、`POST /api/local/voice-clone/synthesize`），实现启用语音克隆时优先走 `localComputeService`、失败自动回退 `edge-tts` 的渐进增强闭环

**Checkpoint**: 全部三个用户故事（P1、P2、P3）均已独立就绪并完成渐进式算力降级串联

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 跨故事健壮性加固、Windows 中文路径兼容核查与宪章强制构建门禁验证

- [X] T017 核查 Windows 含中文与空格路径（如 `C:\Users\...\综合\stagecut`）下 `chokidar` 监听、`uv run` 子进程 `PYTHONUTF8=1` 数组传参及 `ffmpeg` 音频路径读写兼容性，补齐 `src/server/services/{audioService,downloadsIngest,syncHub}.ts` 的异常边界处理
- [X] T018 在仓库根目录执行 `npm.cmd run typecheck` 验证 M4 全模块严格模式零类型错误与零 `any`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**：无前置依赖，可立即启动
- **Foundational (Phase 2)**：依赖 Phase 1，为全部用户故事提供统一类型与请求封装底座
- **User Story 1 (Phase 3, P1)**：依赖 Phase 2 完成，不依赖 US2 / US3，构成 M4 最小可行协同闭环
- **User Story 2 (Phase 4, P2)**：依赖 Phase 2 完成，可与 US1 并行开发后端音频脚本，完成后与 US1 的自动吸片挂钩触发自动拆轨
- **User Story 3 (Phase 5, P3)**：依赖 Phase 2 完成，其语音克隆适配器作为渐进增强插件挂载至 US2 的配音管线
- **Polish (Phase 6)**：依赖 Phase 3–5 全部完成
