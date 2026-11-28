---
description: "M4 无感联动收件箱、uv 多轨声音管线与可插拔本地算力层可执行任务清单"
---

# Tasks: M4 · 无感联动收件箱、`uv` 多轨声音管线与可插拔本地算力层

**Input**: 来自 `/specs/004-sync-audio-compute/` 的 `plan.md` 与 `spec.md` 设计文档

**Prerequisites**: `plan.md`（必需）、`spec.md`（必需）、M1 基础共享契约 `src/shared/types.ts` 与服务端骨架 `src/server/index.ts`

**Tests**: 遵循项目宪章第五原则，以全量 `npm.cmd run typecheck`、`npm.cmd run build` 及端到端功能自检作为交付门禁。

**Organization**: 任务严格按用户故事（US1 ➔ US2 ➔ US3）分组编排，确保每个优先级切片均可独立开发、独立测试与渐进式交付。

## 任务格式说明

- **复选框与编号**：统一采用 `- [ ] T001` 递增编号格式
- **`[P]` 并行标记**：仅用于操作不同文件且无未完成前置依赖的可并行任务
- **故事归属标签**：用户故事阶段任务显式标注 `[US1]`、`[US2]`、`[US3]`；准备阶段、基础底座阶段与收尾阶段不标故事标签
- **精确路径**：每条任务均指明仓库内真实目标文件路径

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 建立 M4 所需的隔离 Python 辅助工具目录骨架与前后端双语词条扩展槽位

- [ ] T001 创建隔离 Python 音频脚本目录与公共参数解析约定说明于 `tools/python/`（为 `tools/python/tts_edge.py` 与 `tools/python/demucs_split.py` 准备统一 JSON stdout / stderr 返回规范）
- [ ] T002 [P] 在 `src/client/i18n.ts` 中新增 M4 工单队列、下载夹焦点自动吸片、多轨声音分离状态、Blackwell `cu128` 加速提示及设置中心算力面板的中英双语词条

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 校验并补齐 M4 跨故事共用的类型守卫、设置持久化接口与前端 API 调用封装

**⚠️ 关键前置**: 完成本阶段后，US1、US2、US3 可并行或按优先级推进

- [ ] T003 核对并在必要时扩展 `src/shared/types.ts` 中的 `AgentQueueFile`、`AgentTaskItem`、`ShotAudioTrack`、`LocalComputeSettings`、`LocalEndpointHealth` 与 `WsMessage` 事件联合类型（保持 `schemaVersion: 1` 与 `normalizeQueue` 向后兼容，零 `any`）
- [ ] T004 [P] 在 `src/client/api.ts`（或客户端统一请求模块）中封装工单队列 CRUD、下载夹吸片扫描、TTS 生成、音轨拆离、设置保存及本地算力健康探测的类型安全请求函数与 `/ws` 自动重连订阅器

**Checkpoint**: 共享契约与客户端通信底座就绪，各用户故事实现可正式展开

---

## Phase 3: User Story 1 - 工单派发、实时文件热刷新与系统下载夹焦点自动吸片 (Priority: P1) 🎯

**Goal**: 打通 `agent_queue.json` 批量派单、`chokidar` + `/ws` 秒级无刷新热同步，以及过滤 `.crdownload`/`.part` 未完成文件的系统下载目录焦点自动吸片闭环

**Independent Test**: 勾选镜头派发工单验证 `agent_queue.json` 落盘；外部编辑 `storyboard.json` 验证前端 1 秒内实时热刷；向 `Downloads` 放入 `.crdownload` 与完整 `.mp4` 并切回窗口聚焦，验证仅完整 `.mp4` 自动归档至目标镜头且不重复入库

### Implementation for User Story 1

- [ ] T005 [P] [US1] 实现 `src/server/services/syncHub.ts`：基于 `chokidar` 监听 `projects/` 下 JSON 与媒体目录变更（含 150ms 写入稳定防抖与半包 JSON 重试校验），管理 `/ws` 连接池并广播类型安全的 `WsMessage`
- [ ] T006 [P] [US1] 实现 `src/server/services/downloadsIngest.ts`：默认解析系统 `Downloads` 目录，严格拦截 `.crdownload`、`.part`、`.tmp`、`.download`、`.opdownload` 后缀，执行双次间隔字节大小稳定校验与幂等指纹去重，自动归档视频并回写目标镜头 `videoCandidates`
- [ ] T007 [P] [US1] 实现 `src/client/components/AgentQueueView.tsx`：提供工单列表筛选（按 `pending` / `running` / `completed` / `failed` / `cancelled`）、单条/批量状态流转、失败重试、清空已完成工单及一键复制多宿主 Agent 派单指令交互
- [ ] T008 [US1] 在 `src/server/index.ts` 中挂载工单入队/状态更新接口（`GET/PUT /api/projects/:id/queue`、`POST /api/projects/:id/queue/enqueue`）与下载夹扫描控制接口（`POST /api/projects/:id/ingest/scan`），并将 `syncHub` 与 `downloadsIngest` 接入服务生命周期
- [ ] T009 [US1] 在 `src/client/App.tsx` 中接入 `/ws` 实时消息分发（收到圣经、分镜、舞台、工单与吸片事件后局部无感刷新状态）及 `window` `focus` / `visibilitychange` 焦点自动吸片触发逻辑，并挂载 `AgentQueueView` 视图槽位

**Checkpoint**: User Story 1 独立闭环可用——零密钥工单协同、实时热刷新与 Flow 下载自动吸片全部就绪

---

## Phase 4: User Story 2 - 自适应多轨声音管线：Tier 0 配音快拆与 Tier 1 Demucs 纯净分轨 (Priority: P2)

**Goal**: 实现零密钥 `edge-tts` 角色对白合成、Tier 0 `FFmpeg` 快速音轨拆离，以及 Tier 1/2 `uv` 隔离 `Demucs`（`htdemucs --two-stems=vocals`，原生感知 RTX 50 系 Blackwell `sm_120`/`cu128`）纯净环境音 `ambience.wav` 与干声 `vocals.wav` 分离及故障自动回退

**Independent Test**: 对任意带台词与候选视频的镜头分别执行“生成配音”与“分离音轨”，验证 Tier 0 快速路径与 Tier 1 `uv` + `Demucs` 路径均能生成独立可播放的 `dialogue`、`ambience.wav`、`vocals.wav` 并回写 `storyboard.json`

### Implementation for User Story 2

- [ ] T010 [P] [US2] 编写 `tools/python/tts_edge.py`：接收命令行参数 `--text`、`--voice`、`--rate`、`--output`，调用 `edge-tts` 异步合成语音文件并输出结构化 JSON 执行结果
- [ ] T011 [P] [US2] 编写 `tools/python/demucs_split.py`：封装 `Demucs` `htdemucs --two-stems=vocals` 推理调用，支持 `--device`（`cuda` / `mps` / `cpu`）自动降级，将分离产物整理输出为标准 `vocals.wav` 与 `ambience.wav`
- [ ] T012 [US2] 实现 `src/server/services/audioService.ts`：整合 `edge-tts` 调用（含离线 `FFmpeg` 静音轨兜底）、`ffprobe` 无音频流检测、Tier 1/2 `uv run` 隔离执行 `demucs_split.py`（当 `HardwareProfile.isBlackwell` 为真时自动注入 `--index-url https://download.pytorch.org/whl/cu128`）以及 Tier 0 `FFmpeg` 频段/声道差分快速拆轨与异常自动回退逻辑
- [ ] T013 [US2] 在 `src/server/index.ts` 与 `src/server/services/downloadsIngest.ts` 中挂载配音与分轨 REST 路由（`POST /api/projects/:id/episodes/:epId/shots/:shotId/tts`、`POST /api/projects/:id/episodes/:epId/shots/:shotId/split-stems`），并在新视频吸片入库后自动触发非阻塞音轨提取与 `/ws` 进度通知

**Checkpoint**: User Story 1 与 User Story 2 均独立可用——单镜已具备角色对白配音、纯净环境音效与原片分离人声三轨能力

---

## Phase 5: User Story 3 - Tier 2 设置中心与本地 ComfyUI / 语音克隆可插拔算力层 (Priority: P3)

**Goal**: 提供符合现代原生 `<dialog>` 规范的 `SettingsModal` 设置中心，并落地超时受控、失败自动回退至 Tier 0 的本地 `ComfyUI` 与 `CosyVoice` / `GPT-SoVITS` 可插拔 HTTP 适配器

**Independent Test**: 打开 `SettingsModal` 查看硬件体检详情、修改监听与本地算力 URL 并测试连接超时保护；验证启用本地语音克隆或本地 `ComfyUI` 时的请求转发，以及目标服务未启动时无感降级回 `edge-tts` / 工单队列

### Implementation for User Story 3

- [ ] T014 [P] [US3] 实现 `src/server/services/localComputeService.ts`：封装 `2500ms` 超时受控的端点健康检查、本地 `ComfyUI` 首帧图工作流提交与结果拉取归档，以及兼容 `cosyvoice` 与 `gpt-sovits` 双引擎协议的角色参考音频克隆合成适配器
- [ ] T015 [P] [US3] 实现 `src/client/components/SettingsModal.tsx`：基于 `ModalDialog.tsx` 原生 `<dialog>` 组件展示 `HardwareProfile`（显卡型号、显存、Blackwell `sm_120` 标记、编码器、Tier 徽章），提供 `LocalComputeSettings` 表单编辑、本地端点一键“测试连接”反馈与持久化保存
- [ ] T016 [US3] 在 `src/server/services/audioService.ts` 与 `src/server/index.ts` 中串联本地算力路由（`GET/PUT /api/settings`、`POST /api/local-compute/ping`、`POST /api/projects/:id/local-compute/comfy-image`），实现启用语音克隆时优先走 `localComputeService`、失败自动回退 `edge-tts` 的渐进增强闭环，并在 `src/client/App.tsx` / `HeaderBar.tsx` 连通设置弹窗开关

**Checkpoint**: 全部三个用户故事（P1、P2、P3）均已独立就绪并完成渐进式算力降级串联

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 跨故事健壮性加固、Windows 中文路径兼容核查与宪章强制构建门禁验证

- [ ] T017 核查 Windows 含中文与空格路径（如 `C:\Users\...\综合\stagecut`）下 `chokidar` 监听、`uv run` 子进程参数转义及 `ffmpeg` 音频路径读写兼容性，补齐 `src/server/services/{audioService,downloadsIngest,syncHub}.ts` 的异常边界日志
- [ ] T018 在仓库根目录执行 `npm.cmd run typecheck` 与 `npm.cmd run build`，修复所有严格模式类型或打包告警直至退出码均为 `0`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**：无前置依赖，可立即启动
- **Foundational (Phase 2)**：依赖 Phase 1，为全部用户故事提供统一类型与请求封装底座
- **User Story 1 (Phase 3, P1)**：依赖 Phase 2 完成，不依赖 US2 / US3，构成 M4 最小可行协同闭环
- **User Story 2 (Phase 4, P2)**：依赖 Phase 2 完成，可与 US1 并行开发后端音频脚本，完成后与 US1 的自动吸片挂钩触发自动拆轨
- **User Story 3 (Phase 5, P3)**：依赖 Phase 2 完成，其语音克隆适配器作为渐进增强插件挂载至 US2 的 `audioService.ts`
- **Polish (Phase 6)**：依赖 Phase 3–5 全部完成

### User Story Dependencies

- **User Story 1 (P1)**：独立可测，仅依赖 M1 基础存储与 Phase 2 通信底座
- **User Story 2 (P2)**：核心配音与音轨拆离 API 完全独立可测；与 US1 组合后额外解锁吸片即自动拆轨体验
- **User Story 3 (P3)**：设置中心与本地算力连通性独立可测；与 US2 组合后解锁角色参考音频克隆自动优先与无感回退

### Parallel Opportunities

- Phase 1 中的 `T001` 与 `T002` 操作不同目录，可完全并行
- Phase 3 中的 `T005`（`syncHub.ts`）、`T006`（`downloadsIngest.ts`）、`T007`（`AgentQueueView.tsx`）互不触碰同一文件，可三路并行开发
- Phase 4 中的 `T010`（`tts_edge.py`）与 `T011`（`demucs_split.py`）可并行编写
- Phase 5 中的 `T014`（`localComputeService.ts`）与 `T015`（`SettingsModal.tsx`）可前后端并行推进

---

## Parallel Example: User Story 1

```bash
# 并行开发 US1 的三个独立核心模块（互无文件冲突）：
Task T005: "实现 src/server/services/syncHub.ts WebSocket 实时文件同步中枢"
Task T006: "实现 src/server/services/downloadsIngest.ts 下载夹稳定态焦点吸片器"
Task T007: "实现 src/client/components/AgentQueueView.tsx 工单队列管理视图"
```

---

## Implementation Strategy

### MVP First (优先打通 User Story 1)

1. 完成 Phase 1 与 Phase 2 契约对齐
2. 完成 Phase 3（US1 工单队列 + WebSocket 热刷新 + 下载夹焦点自动吸片）
3. 独立验证零密钥派单与未完成下载文件拦截能力

### Incremental Delivery (渐进增强交付)

1. 交付 US1 ➔ 打通多宿主 Agent 与外部网页视频工具的无感文件流转
2. 叠加 US2 ➔ 解锁角色对白配音与 `Veo 3.1` 原片环境音效/人声双轨分离（Tier 0 快拆 + Tier 1 `Demucs` Blackwell 适配）
3. 叠加 US3 ➔ 解锁硬件体检设置面板与 Tier 2 本地 `ComfyUI` / `CosyVoice` / `GPT-SoVITS` 算力直连
4. 执行 Phase 6 全量类型检查与生产构建门禁收口
