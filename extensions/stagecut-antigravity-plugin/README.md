# StageCut Antigravity 导演工作台插件

将本地优先的 **StageCut 导演工作台 (`127.0.0.1:3210`)** 嵌入 Antigravity，同时注册双入口：
- 左侧导航栏全屏入口 (`global`)
- 对话右侧分屏入口 (`aux_pane`)

## 在新电脑一键安装

在仓库根目录执行：

```powershell
npm.cmd install
npm.cmd run build
npm.cmd run install:plugin
```

（macOS / Linux 将 `npm.cmd` 换为 `npm` 即可。）

脚本会自动读取当前电脑的 Node 路径与仓库目录，生成 `~/.gemini/config/plugins/stagecut/` 及对应 `mcp_config.json`；安装后在 Antigravity 刷新插件/MCP 即可出现「StageCut 导演台」。
