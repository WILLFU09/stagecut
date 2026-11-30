# StageCut

[简体中文](./README.zh-CN.md) | **English**

**StageCut** is an open-source (`MIT`), local-first AI cinema and short-drama director workstation built for **Zero-API-Key Agentic Production** as well as **pluggable local GPU acceleration**.

It combines:
- **Zero-Clutter Story Launchpad (`StoryBlueprint` 4-Phase Co-Director)**: Open straight into a clean Story Launchpad—type a one-line premise, paste a novel scene, or import from Gemini Web to auto-create your project and step through a 12-Step Master Producer SOP (`outline` ➔ `cast_sets` ➔ `beats_blocking` ➔ `shoot_deliver`)
- **Structured Storyboard Kanban + Bottom Multi-Track Timeline** (`9:16`, `16:9`, and `2.39:1` end-to-end aspect lock)
- **Anti-Continuity Series Bible**: Character Bone-Structure Master Cards + Multi-Wardrobe/Battle-Damaged `2×2` Turnaround Grids, Compass-Locked 3D Location Whiteboxes, and Key Props
- **Dual-Screen React Three Fiber 3D Director Stage**: God's-Eye Sandbox with 12-pose articulated mannequins, 180° Line-of-Action solver (1-click Master + OTS-A + OTS-B rig), `stage_layout.json` import/export, and a true `16/35/50/85mm` optical monitor that exports single Keyframe A or `A ➔ B` start/end blockouts for **Veo 3.1** interpolation
- **Hardware Profiler (`Tier 0 / Tier 1 / Tier 2`)**: Auto-detects NVIDIA (including RTX 5060 Ti 16GB Blackwell `sm_120` and RTX 4060 8GB), AMD, Intel, Apple Silicon (`MPS`), and CPU fallback with automatic FFmpeg hardware encoder probing (`h264_nvenc` / `h264_videotoolbox` / `h264_amf` / `h264_qsv` / `libx264`)
- **Seamless Zero-Key Sync & 4-Way Browser Connector (`v2.3.0`)**: `agent_queue.json` dispatch + WebSocket hot-reload + OS Downloads **Focus Auto-Ingest** + Chrome/Edge MV3 bridge (`extensions/stagecut-gemini-bridge`) linking **Google Flow** (`flow.google.com` multi-candidate contact sheet w/ pick & delete), **Flow Music** (`flowmusic.app`), **Gemini Web** (async thinking-heartbeat co-pilot), and **Google Colab**, plus an embeddable **Antigravity Dual-Entry MCP App Plugin** (`extensions/stagecut-antigravity-plugin`)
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
  Then open `http://127.0.0.1:3210` and load/reload `extensions/stagecut-gemini-bridge` (`v2.3.0`) in `chrome://extensions` or `edge://extensions`.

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
