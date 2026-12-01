# StageCut

[简体中文](./README.zh-CN.md) | **English**

**StageCut** is an open-source (`MIT`), local-first AI cinema and short-drama director workstation built for **Zero-API-Key Agentic Production** as well as **pluggable local GPU acceleration**.

It combines:
- **Zero-Clutter Story Launchpad (`StoryBlueprint` 4-Phase Co-Director)**: Open straight into a clean Story Launchpad—type a one-line premise, paste a novel scene, or import from Gemini Web to auto-create your project and step through a 12-Step Master Producer SOP (`outline` ➔ `cast_sets` ➔ `beats_blocking` ➔ `shoot_deliver`)
- **Structured Storyboard Kanban + Bottom Multi-Track Timeline** (`9:16`, `16:9`, and `2.39:1` end-to-end aspect lock)
- **Anti-Continuity Series Bible**: Character Bone-Structure Master Cards + Multi-Wardrobe/Battle-Damaged `2×2` Turnaround Grids, Compass-Locked 3D Location Whiteboxes, and Key Props
- **Dual-Screen React Three Fiber 3D Director Stage**: God's-Eye Sandbox with 12-pose articulated mannequins, 180° Line-of-Action solver (1-click Master + OTS-A + OTS-B rig), `stage_layout.json` import/export, and a true `16/35/50/85mm` optical monitor that exports single Keyframe A or `A ➔ B` start/end blockouts for **Veo 3.1** interpolation
- **Hardware Profiler (`Tier 0 / Tier 1 / Tier 2`)**: Auto-detects NVIDIA (including RTX 5060 Ti 16GB Blackwell `sm_120` and RTX 4060 8GB), AMD, Intel, Apple Silicon (`MPS`), and CPU fallback with automatic FFmpeg hardware encoder probing (`h264_nvenc` / `h264_videotoolbox` / `h264_amf` / `h264_qsv` / `libx264`)
- **Seamless Zero-Key Sync & 4-Way Browser Connector (`v2.4.1`)**: `agent_queue.json` dispatch + WebSocket hot-reload + OS Downloads **Focus Auto-Ingest** + Chrome/Edge MV3 bridge (`extensions/stagecut-gemini-bridge`) linking **Google Flow** (`flow.google.com` multi-candidate contact sheet w/ pick & delete), **Flow Music** (`flowmusic.app`), **Gemini Web** (async thinking-heartbeat co-pilot), and **Google Colab**, plus an embeddable **Antigravity Dual-Entry MCP App Plugin** (`extensions/stagecut-antigravity-plugin`)
- **5-Track Timeline & 3 Native NLE Exporters**: Timeline `V1 / V2 / A1 / A2 / A3 (Flow Music BGM)` supporting `-∞ dB` mute-window drops & dialogue ducking exported consistently across DaVinci Resolve / Premiere `FCPXML v1.9` + `.srt`, JianYing 5.9 / CapCut plain-text drafts, and FFmpeg hardware-accelerated subtitled rough-cut MP4

## Quick Start & Work-PC Sync

- **Windows Standalone App Window (Edge/Chrome `--app`)**: double-click `start_app.bat`
- **Windows Standard Browser**: double-click `start.bat`
- **macOS / Linux**: `chmod +x start.sh && ./start.sh`
- **Manual CLI / Fresh Workstation Setup**:
  ```powershell
  npm.cmd install
  npm.cmd run build
  npm.cmd run install:plugin   # installs the Antigravity dual-pane StageCut plugin locally
  npm.cmd run dev
  ```
  Then open `http://127.0.0.1:3210` and load/reload `extensions/stagecut-gemini-bridge` (`v2.4.1`) in `chrome://extensions` or `edge://extensions`.

## Windows desktop and Cindy

[Windows installer](https://github.com/WILLFU09/stagecut/releases/download/v0.1.1/StageCut-Setup-0.1.1.exe) · [Portable Windows app](https://github.com/WILLFU09/stagecut/releases/download/v0.1.1/StageCut-Portable-0.1.1.exe)

[Download the Cindy plugin](https://github.com/WILLFU09/stagecut/releases/download/v0.1.1/stagecut-1.0.1.cindy) · [Download the Chrome/Edge extension](https://github.com/WILLFU09/stagecut/releases/download/v0.1.1/StageCut-Chrome-Bridge-2.4.1.zip)

On Windows x64, run `StageCut-Setup-<version>.exe` for a per-user installation, or double-click `StageCut-Portable-<version>.exe` from a writable folder. Desktop builds include the local engine and web interface. Open a project to plan shots, compare takes and export a rough cut. Use **Settings** to choose a projects folder.

| Launch mode | Default project storage |
| --- | --- |
| Installed desktop | `%APPDATA%\StageCut\projects` |
| Portable desktop | `StageCutData\projects` beside the executable, falling back to the installed data location if the folder is read-only |
| Web development or production | `projects/` in the repository, with the existing settings and `STAGECUT_PROJECTS_ROOT` overrides |

Use the tray to reopen the window, restart the engine, or copy the unpacked Chrome extension path. Portable builds keep a persistent copy of the extension in `StageCutData`. To export MP4, install the system FFmpeg CLI and make `ffmpeg` and `ffprobe` available on PATH. The library's hardware card shows detection results. FCPXML and JianYing drafts also work without the FFmpeg CLI.

To build both executables on Windows, run `npm.cmd ci` followed by `npm.cmd run dist:win`. Outputs go to `release/`. The desktop backend is bundled with esbuild. Neither Node.js nor a development server needs to be installed on the recipient's computer. StageCut is MIT-licensed. Redistribute the complete installer or portable executable with the included Electron, Chromium and dependency notices intact. Local builds are unsigned unless you configure signing.

Install the **StageCut** `.cindy` package in Cindy Desktop 0.1.150 or later. Its left navigation entry opens the global workstation. The task toolbar and header open it beside the current conversation. Cindy and the Chrome extension check the local StageCut connection addresses. With several studios open, select the library in the split view or extension popup. Both remember the selected library across reconnects. The global view lets you select a task, project or teammate for a brief. The task view sends to the active conversation and can attach project context. **Native preview** opens the full studio in a separate Cindy preview tab. Chrome users can also unzip the separate extension download and load its folder from the extensions page.

For a portable executable, set its absolute path in the plugin's executable setting. Build the plugin from [its source directory](./extensions/stagecut-cindy-plugin) using Cindy's `ghost_forge_pack`. Use `ghost_forge_install` to install a local development copy. See the [director's manual](./extensions/stagecut-cindy-plugin/manual/stagecut-director/MANUAL.md) for the six tools and image-generation routes.

## Hardware Adaptive Tiers

| Tier | Detected GPU / VRAM | Unlocked Local Capabilities |
| :--- | :--- | :--- |
| **Tier 0** | iGPU / CPU / `< 6 GB` VRAM | WebGL 3D Stage, `edge-tts`, Agent Queue, Flow Downloads Auto-Ingest, FFmpeg fast stems & HW/x264 rough cut |
| **Tier 1** | `6 GB – 14.9 GB` VRAM (e.g. RTX 4060 8GB) | Unlocks `uv`-managed isolated `Demucs` stem splitting (`vocals` + `ambience`) |
| **Tier 2** | `15 GB+` VRAM (e.g. RTX 5060 Ti 16GB Blackwell `sm_120`) | Auto-enables CUDA 12.8 (`cu128`) routing + highlights pluggable local **ComfyUI** & **CosyVoice / GPT-SoVITS** voice-cloning slots in Settings |

## Multi-Agent Compatibility

Open this folder in **Antigravity** (`GEMINI.md` deeply integrated with built-in `image-generator`), **Claude Code** (`CLAUDE.md`), **Cursor / Codex / Windsurf** (`AGENTS.md`), and use the 4 specialized skills under `.agents/skills/`.

## License

MIT — 100% clean-room implementation.
