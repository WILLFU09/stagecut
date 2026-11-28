# 功能规范：M4 · 无感联动收件箱、`uv` 多轨声音管线与可插拔本地算力层

**Feature Branch**: `004-sync-audio-compute`

**Created**: 2026-11-28

**Status**: Approved

**Input**: 用户需求描述：构建 M4 无感联动收件箱、`uv` 多轨声音管线与可插拔本地算力层，涵盖 `agent_queue.json` 任务派发、`chokidar` WebSocket 实时文件热刷新、操作系统下载目录焦点自动吸片（忽略 `.crdownload`/`.part`）、Tier 0 `edge-tts` 配音与快速分轨、Tier 1 `uv` 隔离 `Demucs` `htdemucs --two-stems=vocals` 纯净环境音/人声分离（适配 RTX 50 系 Blackwell `sm_120`/`cu128`），以及 Tier 2 设置界面与本地 `ComfyUI`、`CosyVoice`/`GPT-SoVITS` 可插拔算力适配器。

## User Scenarios & Testing *(mandatory)*

### User Story 1 - 工单派发、实时文件热刷新与系统下载夹焦点自动吸片 (Priority: P1)

作为一名使用“零外部付费 API Key”工作流的 AI 短剧导演，我希望在 StageCut 中勾选角色造型卡、场景概念图或分镜首尾帧任务后一键派发到项目本地工单文件 `agent_queue.json`，由多宿主编程助手（如 Antigravity、Claude Code、Cursor）接单生产；当助手修改了磁盘上的 JSON 或图片文件时，浏览器界面无需手动刷新即可实时同步；当我在外部网页（如 Google Flow）生成并下载视频到本地 `Downloads` 文件夹、切回 StageCut 窗口聚焦时，系统能够自动识别已完整下载的视频文件（跳过仍在传输中的 `.crdownload`、`.part` 临时文件），自动归档绑定到目标镜头，同时保留手动拖拽回填方式。

**Why this priority**: 无感联动收件箱与实时文件同步是串联 Web 导演台、多宿主 AI Agent 与外部网页视频生成工具的核心闭环枢纽；没有这一层，创作者将被迫在多个软件和文件夹之间频繁手动复制、重命名与刷新，创作心流完全断裂。

**Independent Test**: 可在未配置任何本地大模型或 GPU 算力的纯核显环境（Tier 0）下独立验证：勾选分镜派发工单并检查 `agent_queue.json` 落盘内容；手动在磁盘外部修改 `storyboard.json` 验证页面在 1 秒内无刷新更新；向监听下载目录依次放入 `.crdownload` 临时文件与完整 `.mp4` 文件并切换窗口焦点，验证仅完整 `.mp4` 被自动吸入镜头候选槽且原手动拖拽上传依然可用。

**Acceptance Scenarios**:

1. **Given** 项目中存在待生成首帧图或提示词精修的分镜与资产条目，**When** 导演在界面勾选目标条目并点击派发工单（或在 `AgentQueueView` 中管理队列状态），**Then** 系统将包含 `schemaVersion`、任务类型、关联镜头/资产标识、输入参考图相对路径及预期输出路径的结构化工单写入 `agent_queue.json`，且支持状态在 `pending`、`running`、`completed`、`failed`、`cancelled` 之间流转。
2. **Given** 导演已打开 StageCut 工作台并建立实时连接，**When** 外部 AI Agent 或文本编辑器修改了项目目录下的 `bible/bible.json`、`episodes/<epId>/storyboard.json`、`scenes/<scId>/stage_layout.json`、`agent_queue.json` 或新增了候选媒体文件，**Then** 系统自动捕获文件变更事件并在防抖校验 JSON 完整性后主动推送实时更新消息，前端界面自动局部刷新对应数据而不丢失当前视图上下文。
3. **Given** 导演已在设置中开启“下载夹焦点自动吸片”并设定了当前待接收视频的目标镜头（或存在等待视频回填的活动镜头），**When** 外部浏览器向系统下载目录写入视频文件且导演切回 StageCut 窗口触发窗口焦点事件（或后台监听检测到新文件写入稳定），**Then** 系统严格忽略 `.crdownload`、`.part`、`.tmp`、`.download` 等未完成文件及字节大小仍在变化的写入中文件，仅将已完成写入的 `.mp4`/`.mov`/`.webm` 复制归档至项目媒体目录，自动挂载为目标镜头的新视频 Take 并触发基础音轨处理。
4. **Given** 自动吸片开关处于关闭状态或导演希望指定历史本地视频文件，**When** 导演直接将本地视频或图片文件拖拽至分镜卡片或候选槽区域，**Then** 系统照常完成多部分上传归档并绑定至对应镜头，与自动吸片机制互不冲突。

---

### User Story 2 - 自适应多轨声音管线：Tier 0 配音快拆与 Tier 1 Demucs 纯净分轨 (Priority: P2)

作为一名追求影视级后期可控性的导演，我希望为每个镜头的角色台词一键生成角色专属对白配音，并将外部视频生成工具（如 `Veo 3.1`）产出的单轨混音视频拆分为独立的【纯净环境音效轨 `ambience.wav`】与【原片人声干声轨 `vocals.wav`】，以便在时间轴预览和剪辑导出时用清晰的角色配音替换原片含糊人声、同时完整保留雨声、脚步声与环境氛围音；无论我使用的是无独显轻薄本（Tier 0）还是搭载 RTX 40/50 系显卡的工作站（Tier 1/Tier 2），声音管线都能自动匹配最优方案并在异常时无感降级。

**Why this priority**: AI 生成视频往往自带高质量空间环境音效，但伴随口型错乱或口音不符的伪人声；只有实现“配音合成 + 环境音与人声分离”双轨闭环，导演出片的音画质感才能从玩具级跨入可交付短剧级。

**Independent Test**: 为单条包含台词与候选视频的镜头触发“生成配音”与“音轨拆离”操作：在 Tier 0 环境下验证生成可播放的对白音频并利用快速滤波产出双轨 `.wav`；在安装有 `uv` 的 Tier 1/Tier 2 环境下验证自动拉起隔离环境执行 `htdemucs --two-stems=vocals` 产出 `ambience.wav` 与 `vocals.wav`，并回写至镜头 `audioTracks` 列表供前端独立静音/试听。

**Acceptance Scenarios**:

1. **Given** 某镜头已填写台词文本且绑定了发言角色（角色卡配置了 `defaultVoice` 音色标识），**When** 导演点击“生成对白配音”且未启用本地语音克隆服务，**Then** 系统在不消耗任何付费 API 密钥的前提下调用 `edge-tts` 合成清晰语音文件，保存至项目音频目录并挂载为该镜头的 `dialogue` 音轨。
2. **Given** 宿主机处于 Tier 0（核显 / `< 6GB` 显存或未安装 `uv`），**When** 新视频入库触发自动拆音轨或导演手动点击“快速拆离音轨”，**Then** 系统通过本地音视频工具链快速提取并经过频段滤波拆出基础人声轨 `vocals.wav` 与环境伴音轨 `ambience.wav`，全程不阻塞主流程。
3. **Given** 宿主机处于 Tier 1 或 Tier 2（`6GB+` 显存且 `uv` 可用），**When** 导演触发高精音轨分离，**Then** 系统通过 `uv` 托管的独立隔离环境按需运行 `Demucs`（`htdemucs --two-stems=vocals`），输出高纯净度的 `ambience.wav`（无台词残响的环境音效）与 `vocals.wav`（原片人声干声），并更新镜头 `audioTracks` 元数据。
4. **Given** 宿主机搭载 NVIDIA RTX 50 系 Blackwell 架构显卡（计算能力 `sm_120`），**When** 系统首次通过 `uv` 准备并执行 `Demucs` 推理任务，**Then** 管线自动识别 `isBlackwell` / `sm_120` 标记并匹配兼容 CUDA 12.8（`cu128`）的运行时依赖；若因离线断网或显存瞬时不足导致高阶分离失败，系统自动回退至 Tier 0 快速拆轨方案并在界面给出明确中文/英文状态提示。

---

### User Story 3 - Tier 2 设置中心与本地 ComfyUI / 语音克隆可插拔算力层 (Priority: P3)

作为一名拥有 16GB+ 大显存显卡（如 RTX 5060 Ti 16G / RTX 4090）或局域网推理服务器的进阶创作者，我希望在统一的设置弹窗中查看当前硬件自适应体检详情，自由调整下载夹监听路径、编码器偏好，并按需填入本地 `ComfyUI` 服务地址以及 `CosyVoice` 或 `GPT-SoVITS` 语音克隆服务地址；测试连通后，我可以直接使用本地工作流渲染首帧图，或利用角色卡绑定的参考音频一键克隆专属角色声线。

**Why this priority**: 在严守“默认零付费密钥、Tier 0 完整可用”底线的同时，为高配开源玩家打开本地算力天花板，实现“零配置开箱即用，高算力插电即飞”的渐进式增强体验。

**Independent Test**: 打开设置中心修改监听目录与本地算力开关并保存，重启页面验证配置持久化；启动模拟或真实本地 HTTP 端点，点击“连通性测试”验证状态反馈；触发本地语音克隆与本地生图请求验证文件归档及服务不可达时的安全回退提示。

**Acceptance Scenarios**:

1. **Given** 导演点击顶部导航栏打开设置中心（`SettingsModal`），**When** 查看硬件与算力面板，**Then** 界面清晰展示当前显卡名称、显存容量、计算后端、Blackwell `sm_120` 架构标识、可用硬件编码器列表及当前所处硬件层级（Tier 0 / Tier 1 / Tier 2），并支持编辑持久化保存 `downloadsWatchDir`、`autoIngestDownloads`、`jianyingDraftRoot`、`preferredEncoderOverride`、`comfyuiUrl`、`comfyuiEnabled`、`voiceCloneEngine`、`voiceCloneUrl` 与 `voiceCloneEnabled`。
2. **Given** 导演在设置中心填入了本地 `ComfyUI` 或 `CosyVoice` / `GPT-SoVITS` 的服务 URL，**When** 点击“测试连接”按钮，**Then** 系统在限定超时时间内探测目标服务健康状态，明确返回在线延迟或离线错误原因，绝不因目标端口未响应而挂起界面。
3. **Given** 已启用本地语音克隆且发言角色卡配置了参考音频 `voiceCloneRefAudio`（及可选参考文本 `voiceClonePromptText`），**When** 导演为该角色的镜头点击生成配音，**Then** 可插拔算力层优先调用所选 `cosyvoice` 或 `gpt-sovits` 本地接口生成角色克隆语音并挂载至镜头 `dialogue` 音轨；若角色未提供参考音频或本地克隆端点不可达，则自动回退至 `edge-tts` 完成配音并提示降级原因。
4. **Given** 已启用本地 `ComfyUI` 服务且连通正常，**When** 导演在单镜或工单界面触发本地首帧渲染，**Then** 可插拔算力层将提示词、画幅分辨率与 3D 舞台导出的构图参考草图提交至本地 `ComfyUI` 队列，完成后自动取回图片并写入对应镜头的首帧候选槽。

---

### Edge Cases

- **浏览器未完成下载文件拦截**：当 Chrome / Edge / Firefox 正在下载体积较大的视频时，目录中会出现 `.crdownload`、`.part`、`.download`、`.tmp` 后缀文件，或在重命名瞬间文件句柄尚未释放、文件字节数仍在增长；自动吸片器必须同时通过扩展名黑名单与文件大小稳定窗口双重校验，确保绝不吸入半截损坏视频。
- **重复吸片幂等去重**：导演多次在浏览器与 StageCut 窗口之间来回切换焦点时，同一已入库的下载夹视频文件不得被重复吸入生成冗余候选记录（须基于文件路径、修改时间与字节指纹记录已处理清单）。
- **无目标镜头时的吸片归属策略**：若自动吸片触发时导演尚未显式选中某个待回填镜头，系统应优先匹配当前分镜表中首个缺少激活视频（或处于排队等待视频状态）的镜头，若全部已有视频则放入待分配收件箱列表供导演一键指派。
- **高频外部文件写入防抖与半包容错**：外部 AI Agent 连续写入 `agent_queue.json` 或 `storyboard.json` 时，若读取瞬间遇到未闭合的半截 JSON，同步中枢必须自动延迟重试而不能向前端广播解析失败异常或覆盖清空既有数据。
- **无音轨纯画面视频处理**：当吸入或上传的 MP4 视频本身不包含任何音频流（`audio stream` 为空）时，音轨拆离流程必须自动检测并生成静音兜底或跳过分离、正常返回成功状态，严禁因无音频流导致子进程报错中断入库。
- **RTX 50 系 Blackwell 环境与离线降级**：在搭载 `sm_120` 显卡但宿主机未安装 `uv` 或外网无法拉取 `cu128` 依赖包的极端场景下，系统必须捕获初始化失败并无缝降级至本地快速滤波拆轨，保证剪辑主链路不断裂。

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: 系统必须（MUST）提供面向项目的本地工单队列读写与任务派发能力，将待生成的角色造型图、场景概念图、关键道具图、分镜首尾帧及剧本/审片任务以携带 `schemaVersion` 的明文结构持久化至 `projects/<projectId>/agent_queue.json`。
- **FR-002**: 系统必须（MUST）提供工单队列管理视图（`AgentQueueView`），支持按状态（`pending` / `running` / `completed` / `failed` / `cancelled`）与任务类型筛选、批量派发、重试失败任务、取消排队任务及一键复制面向宿主 Agent 的执行指令。
- **FR-003**: 服务端必须（MUST）对当前打开项目的 JSON 契约文件与媒体子目录建立实时文件监听，在检测到外部变更并通过防抖与结构完整性校验后，通过同源实时消息通道向客户端广播增量刷新事件。
- **FR-004**: 系统必须（MUST）支持操作系统下载目录（默认自动解析当前系统用户的 `Downloads` 路径，且允许用户在设置中自定义）监听与窗口焦点触发的“焦点自动吸片”机制，自动捕获最新落盘的视频媒体文件并归档至项目目录。
- **FR-005**: 下载目录吸片器必须（MUST）严格过滤 `.crdownload`、`.part`、`.tmp`、`.download`、`.opdownload` 等未完成临时文件以及 0 字节文件，并通过连续采样确认文件字节大小稳定且可读后才执行入库，同时维护去重指纹防止重复吸入。
- **FR-006**: 系统必须（MUST）在启用或禁用自动吸片时均完整保留手动文件拖拽与选择器上传能力，入库视频自动挂载至目标镜头的 `videoCandidates` 并按需设为当前激活视频。
- **FR-007**: 系统必须（MUST）内置零付费密钥的 Tier 0 对白配音能力，支持读取镜头台词与发言角色的默认音色配置，通过 `uv` 或本地 Python 环境调用 `edge-tts` 生成角色语音音频文件（若网络离线或不可用则支持生成标准时长静音占位轨或本地系统语音兜底），并写入镜头 `audioTracks`。
- **FR-008**: 系统必须（MUST）内置 Tier 0 快速音轨拆离能力，在无独显或未安装深度学习依赖的设备上，利用本地音视频滤波管线从原片视频中快速提取基础人声轨 `vocals.wav` 与环境伴音轨 `ambience.wav`。
- **FR-009**: 当宿主机满足 Tier 1 / Tier 2 条件且检测到 `uv` 可用时，系统必须（MUST）支持在 `uv` 隔离环境中按需调用 `Demucs`（固定采用 `htdemucs --two-stems=vocals` 双轨模式）分离原片音频，产出纯净环境音效轨 `ambience.wav` 与人声干声轨 `vocals.wav`。
- **FR-010**: `uv` 托管的 `Demucs` 执行器必须（MUST）感知硬件探测结果中的 NVIDIA RTX 50 系 Blackwell 架构标识（`isBlackwell` / `sm_120`），自动切换至兼容 CUDA 12.8（`cu128`）的依赖索引源，并在 Apple Silicon 上优先启用 `mps`、普通 NVIDIA 显卡启用标准 `cuda`、无加速环境回退 `cpu`。
- **FR-011**: 当 Tier 1 `Demucs` 执行超时、显存溢出或依赖拉取失败时，声音管线必须（MUST）自动捕获错误并透明回退至 Tier 0 快速拆轨方案完成 `ambience.wav` 与 `vocals.wav` 交付，同时向前端推送可读的降级说明。
- **FR-012**: 系统必须（MUST）提供符合现代原生 `<dialog>` 规范的设置弹窗（`SettingsModal`），支持双语（简体中文 / English）展示硬件体检档案（含显卡、显存、编码器、Tier 分级），并编辑持久化全局本地算力与收件箱配置 `config/settings.json`。
- **FR-013**: 系统必须（MUST）提供可插拔的本地 `ComfyUI` 适配接口，包含端点健康检查（连接测试）与基于标准 API 工作流的首帧图像渲染提交、轮询取回及本地媒体入库。
- **FR-014**: 系统必须（MUST）提供可插拔的本地语音克隆适配接口，同时兼容 `cosyvoice` 与 `gpt-sovits` 两种主流开源本地推理引擎协议，支持读取角色圣经中的参考音频 `voiceCloneRefAudio` 与参考文本 `voiceClonePromptText` 合成角色配音，并在服务不可达时自动降级回 `edge-tts`。
- **FR-015**: M4 全链路核心功能必须（MUST）严格遵守零外部商业付费 API Key 约束，所有外部网络交互仅限用户本机回环/局域网自建算力端点及免费公共语音合成通道。

### Key Entities

- **工单队列文件 (`AgentQueueFile` / `AgentTaskItem`)**：存储在项目根目录 `agent_queue.json` 的协同契约实体，包含 `schemaVersion`、更新时间及任务数组；单条任务记录唯一标识、任务种类（角色三视图、场景概念图、道具图、首尾帧生图、连续性审片等）、关联实体标识、提示词载荷、参考图相对路径、预期输出相对路径、当前执行状态与错误信息。
- **实时同步事件 (`WsMessage`)**：服务端向前端广播的增量通知实体，描述变更类别（圣经更新、分镜更新、舞台布局更新、工单状态变更、下载夹新片吸入、音轨处理完成、算力降级提示）、所属项目标识、关联镜头标识及时间戳。
- **自动吸片记录 (`IngestedMediaRecord`)**：下载目录监听器的幂等追踪实体，记录源文件名、字节大小、修改时间戳、指纹摘要、绑定的项目与镜头标识以及入库后的项目相对路径。
- **镜头音轨条目 (`ShotAudioTrack`)**：挂载于分镜 `ShotItem.audioTracks` 下的多轨声音实体，区分轨道角色（`dialogue` 角色配音轨、`ambience` 纯净环境音效轨、`vocals` 原片分离人声轨）、音频文件相对路径、时长、音量增益、来源引擎（`edge-tts`、`cosyvoice`、`gpt-sovits`、`demucs-htdemucs`、`ffmpeg-fast`）及静音开关。
- **本地算力与监听配置 (`LocalComputeSettings`)**：持久化于 `config/settings.json` 的用户偏好实体，涵盖下载监听目录、自动吸片开关、剪映草稿根目录、首选硬件编码器覆盖、`ComfyUI` 地址与启用开关、语音克隆引擎类型（`cosyvoice` / `gpt-sovits`）及其地址与启用开关。

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 导演勾选任意数量镜头并派发工单后，`agent_queue.json` 在 500 毫秒内完成落盘更新；当外部助手修改项目 JSON 或回填图片后，导演浏览器界面在 1 秒内自动同步最新内容，全程无需手动点击浏览器刷新。
- **SC-002**: 开启下载夹焦点自动吸片后，已完成下载的视频文件在窗口重新获得焦点或写入稳定后的 2 秒内自动入库并绑定至目标镜头；针对 `.crdownload`、`.part`、`.tmp` 等未完成文件的误吸入率为 0%，同一文件重复切换焦点时的重复入库率为 0%。
- **SC-003**: 在零付费 API Key 且无独立显卡的 Tier 0 设备上，导演可 100% 跑通“工单派发 ➔ 视频自动吸片 ➔ 对白配音生成 ➔ 环境音与人声双轨分离”全流程，无任何强制密钥弹窗或阻断性报错。
- **SC-004**: 在具备合格显存与隔离工具链的 Tier 1 / Tier 2 设备（含 RTX 50 系 Blackwell 显卡）上，单条 5 秒镜头的纯净环境音与人声分离任务可稳定产出独立的 `ambience.wav` 与 `vocals.wav` 双文件；当人为模拟高阶分离异常或断网时，系统 100% 自动回退至快速拆轨方案并在 3 秒内给出清晰状态反馈。
- **SC-005**: 本地算力端点的连通性探测在目标服务未启动时均能在 3 秒超时上限内返回明确离线提示，且启用本地算力但服务中途离线时，配音与生图流程可平滑降级而不丢失用户当前编辑进度。

## Assumptions

- 宿主机运行环境已安装基础命令行 `ffmpeg` 与 `ffprobe`（若缺失，系统将依据硬件体检结果禁用音轨分离并在界面给出安装指引，但不阻塞工单派发与图片/视频文件归档）。
- Tier 1 `Demucs` 首次按需运行时，宿主机具备访问公共 Python 包索引与模型权重源的网络条件以由 `uv` 自动构建隔离缓存环境；首次拉取完成后后续调用直接复用本地缓存，若离线则自动触发 Tier 0 快速拆轨兜底。
- 用户使用本地 `ComfyUI`、`CosyVoice` 或 `GPT-SoVITS` 时，由用户自行在本机或局域网启动对应开源服务端，StageCut 仅通过标准无鉴权本地 HTTP 接口与其通信，不在仓库内捆绑庞大的第三方模型权重文件。
