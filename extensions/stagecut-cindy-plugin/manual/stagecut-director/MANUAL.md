# StageCut 跨模型总导演协同手册

本手册说明在 Cindy 中以总导演身份协同操作本机 StageCut 工作台的标准流程、双 UI 入口分工与跨引擎生图路由策略。

## 1. 标准开工检查顺序

1. 先调用 `get_studio_state` 查看选中工作台的连接状态。若同时有多个库且尚未选定，请用户在分屏的「选择本机剧集库」中选择，并读取当前运行模式（安装版 / 便携版 / 开发版）、剧集总数与环境自检（FFmpeg、显卡编码器、Chrome 四端扩展状态）。
2. 若返回离线，调用 `ensure_studio_running` 唤醒本机 StageCut。使用便携版时，可在插件的「StageCut 桌面端路径」设置中选择填写可执行文件的完整路径，也可以双击启动。
3. 需要让用户边看画面边改稿时，调用 `open_stagecut` 打开内嵌导演工作台；若 iframe 预览受限，可传 `useNativePreview: true` 退回 Cindy 右侧原生预览页签。

## 2. 双 UI 入口与派活分工

- **任务右侧分屏（`composer.toolbar` / `session.header` 入口）**：与当前 Cindy 对话直接绑定。用户在分屏内点击「⚡ Cindy 直出」或「发给 Cindy」时，指令会直接送入当前会话；点击「附加上下文」会把当前剧集快照挂载给模型。
- **左侧导航全局工作台（`sidebar.navigation` 入口）**：跨任务常驻的大屏工作台。用户在全局页发起修改或出图时，可从顶部目标下拉框投递至指定项目/任务/伙伴，或自动创建一条可见普通任务执行。

## 3. 读取工程与检查缺口

- 调用 `list_projects` 获取全部剧集海报墙进度与缺失项诊断（缺角色定妆图、缺场景概念图、缺分镜首帧、待生视频、可导出成片）。
- 调用 `get_project_bundle({ projectId, episodeId })` 一次性掌握故事核、角色四视图状态、场地设定与分镜表。
- 调用 `get_pending_queue({ projectId })` 获取 `agent_queue.json` 中尚未完成的 `pending` / `processing` 任务。

## 4. 跨引擎生图与成片路由策略

处理角色定妆（`bible_character_master`）、四视图（`bible_character_grid`）、场景概念（`bible_location_concept`）、分镜首尾帧（`shot_keyframe_a` / `shot_keyframe_b`）时，按以下优先级协作：

1. **优先路由 A — Cindy Core `media` 工具直出**：若当前会话具备 Cindy 媒体生图能力，直接用 `media` 生成高一致性图像，将图片落盘至对应剧集目录的 `outputRelativePath`，并同步更新 `bible.json` / `storyboard.json` 与 `agent_queue.json`（StageCut 的 Chokidar 文件监听会在 1 秒内热更新前端画面）。
2. **优先路由 B — Chrome 四端外联扩展（Google Flow / Gemini Web / Flow Music）**：当 `get_studio_state` 显示 `bridgeConnected: true` 时，可在 StageCut 界面点击动作卡由 Google Flow 批量生成多张候选图或 Veo 3.1 视频并自动回传选片灯箱。
3. **可选路由 C — 本机 ComfyUI / 语音克隆**：若用户在 StageCut 设置中开启了本机 `ComfyUI` 或 `CosyVoice` / `GPT-SoVITS`，可直接走本地显卡推理，全程零外部付费 API 密钥。

## 5. 落盘与热更新红线

- 写入 `bible.json`、`storyboard.json`、`agent_queue.json` 的媒体相对路径必须统一使用 POSIX 正斜杠（例如 `02_角色与场景母版/角色/lead_a.png`），不得写入 Windows 反斜杠或盘符绝对路径。
- 完成任务后将 `agent_queue.json` 中对应任务标记为 `completed` 并填写 `resultPath`，切勿修改用户其他无关剧集目录。
