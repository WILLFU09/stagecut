# StageCut 导演台（Cindy 原生插件）

在 Cindy 中打开本机的 **StageCut** 影视与短剧导演工作台。插件会识别本机 3210–3214、13210 和 13211 上的 StageCut 工作台。桌面版 v0.1.1 使用自定义端口时也会提供上述入口。多个库同时打开时，从工具栏选择一次。分屏、原生预览和六个导演工具共用这项选择。

## 核心能力

- **双原生入口**：既支持从左侧主导航打开全屏 StageCut 导演工作台，也支持在任意任务中输入框工具栏 / 标题栏一键打开右侧分屏工作台；同时提供 Cindy 原生预览标签页作为退路。
- **跨模型总导演工具**：内置 `get_studio_state`、`open_stagecut`、`list_projects`、`get_project_bundle`、`get_pending_queue`、`ensure_studio_running` 6 个核心工具与随包导演手册，Claude / Codex / Gemini 等任意模型均可直接读取剧集进度、缺失项诊断与待办队列。
- **双向实时协同**：在任务右侧分屏中，点击 StageCut 内的「⚡ Cindy 直出」「发给 Cindy」可直发当前会话；在左侧导航全局页中，可直接投递至选定项目/任务/伙伴或自动新建可见任务执行。
- **100% 本地优先、零付费 API 密钥**：配合独立 Windows 桌面版（安装版 / 便携版）开箱即用，不含任何个人路径硬编码。

## 快速上手

1. 启动本机 StageCut 桌面端（安装版或便携版），或在仓库运行本地服务。
2. 如使用免安装便携版，可在插件设置中选填 `StageCut-Portable-*.exe` 的完整路径，方便 Cindy 按需自动唤醒。
3. 在 Cindy 左侧导航点击「StageCut 导演台」、在任务工具栏点击「StageCut 分屏」，或在对话中输入 `$stagecut` 开始创作。
