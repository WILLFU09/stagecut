# StageCut（开源本地 AI 影视剧导演工作台）

**简体中文** | [English](./README.md)

**StageCut** 是一款完全开源（`MIT` 协议）、本地优先（Local-First）的 **AI 影视剧与竖屏短剧导演工作站**。专为 **“零 API Key 消耗包月订阅额度（Antigravity + Google Flow）”** 与 **“大显存本地算力插件扩展”** 双路线设计。

### 核心特性

0. **零打扰剧情启动台 (`Story Launchpad` 四阶 12 步制片导引)**：开箱零冗余样板干扰，直接输入一句话脑洞、粘贴小说片段或从 Gemini 网页版导入方案，系统自动为你命名建剧并按「故事钩子 ➔ 演员四态定妆与场地 ➔ 180° 防跳轴分镜 ➔ 逐拍合成交付」逐步推进。
1. **结构化分镜看板 + 底部预览时间轴**：支持 `9:16`（竖屏短剧）、`16:9`（横屏短片）、`2.39:1`（电影宽银幕）全链路联动。点击任意镜头展开**单镜精修舱**，集中对比多版本首帧图与视频 Take。
2. **三大防穿帮剧集圣经 (`Series Bible`)**：
   - **角色库**：骨相主卡 + 多套服装/战损状态子卡（标准 `2×2` 四宫格三视图）；
   - **场景库**：概念图 + 绑定固定东西南北方位的 **3D 房间白模预设**（跨集不跳轴）；
   - **关键道具卡**：独立锁定重要信物、武器、载具外观。
3. **双屏 React Three Fiber 3D 导演台**：
   - **左屏上帝沙盘**：12 种预设姿态关节木偶（站/坐/俯身/跪/躺/回头等）、视线辅助线、**一键生成 180° 正反打三机位（Master + OTS-A + OTS-B）**、支持读写纯文本 `stage_layout.json`；
   - **右屏真实焦段监视器**：`16mm / 35mm / 50mm / 85mm` 光学焦段 + 构图安全框，一键导出 **单首帧草图** 或 **`A ➔ B` 起止双帧草图** 直接喂给 Google Flow (`Veo 3.1`) 首尾帧插值。
4. **全显卡自适应体检 (`Hardware Profiler`)**：
   - 启动自动探测 N 卡（含 RTX 5060 Ti 16G Blackwell `sm_120`、RTX 4060 8G）/ A 卡 / I 卡 / Mac `MPS` / 核显 CPU 及最优 `FFmpeg` 硬件编码器（`nvenc` / `videotoolbox` / `amf` / `qsv` / `libx264` 自动降级）；
   - **Tier 0（核显）**：WebGL 3D 导演台 + `edge-tts` + 工单队列 + Flow 收件箱；
   - **Tier 1（6G–12G 显存）**：通过 `uv` 自动托管隔离 Python 环境，按需运行本地 `Demucs` 拆离 `Veo 3.1` 原片的【纯净环境音效轨 + 对白干声轨】；
   - **Tier 2（16G+ 大显存）**：自动适配 Blackwell `cu128` 通道，并在设置中心预留标准可插拔接口（挂载本地 `ComfyUI` 与 `CosyVoice / GPT-SoVITS` 语音克隆）。
5. **无感联动与三大后期出口**：
   - 无感联动：勾选镜头写入 `agent_queue.json` 派单 + WebSocket 实时文件热刷 + 系统下载夹 **“焦点自动吸片”** + Chrome/Edge **四端全能外联扩展 v2.3.0**（[extensions/stagecut-gemini-bridge](./extensions/stagecut-gemini-bridge/README.md)，内置 CDP 真鼠键操控 **Google Flow `flow.google.com`** 多选图/Veo 视频、**Flow Music `flowmusic.app`** 电影配乐、**Gemini Web** 异步心跳副驾驶、**Google Colab** 精修回传），配合单卡**多候选选片灯箱（支持拍板定稿与废片删除）**；
   - **五轨时间轴与配乐静音断崖 (`A3 · Flow Music BGM`)**：底部预览时间轴新增第 5 轨 `A3` 背景配乐轨，支持高潮前 `-∞ dB` 静音窗口切口、对白自动闪避（Ducking）与**① 达芬奇 / PR 多轨 `FCPXML`**、**② 剪映 5.9 / CapCut 明文多轨草稿目录**、**③ `FFmpeg` 硬件加速带字幕粗剪 MP4** 三大后期出口。

### 快速启动与多电脑工作台迁移

- **Windows 独立无边框应用窗口（推荐）**：双击 [start_app.bat](./start_app.bat)
- **Windows 常规浏览器**：双击 [start.bat](./start.bat)
- **macOS / Linux**：运行 `chmod +x start.sh && ./start.sh`
- **命令行 / 新电脑初始化**：
  ```powershell
  npm.cmd install
  npm.cmd run build
  npm.cmd run install:plugin   # 在本机一键安装 Antigravity「StageCut 导演台」双入口插件
  npm.cmd run dev
  ```
  浏览器访问 `http://127.0.0.1:3210`，并在 `chrome://extensions` 加载（或刷新）`extensions/stagecut-gemini-bridge`（v2.3.0）。

### 多宿主 AI 编程助手开箱即用

根目录内置 `GEMINI.md`（深度适配 Antigravity 内置 `image-generator` 与原生 MCP 工作台插件 `extensions/stagecut-antigravity-plugin`）、`AGENTS.md`、`CLAUDE.md` 及 `.agents/skills/` 下专职影视剧技能包（剧情导引 Co-Director、一句话/小说剧本拆解、美术圣经、3D 摄影场记与 AI 防穿帮审片）。
