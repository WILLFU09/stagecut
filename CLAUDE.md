# CLAUDE.md — StageCut Guide for Claude Code

This file configures Claude Code when working on **StageCut** (open-source `MIT` local-first AI cinema & short-drama director workstation).

---

## Quick Commands (Windows PowerShell Safe)

On Windows PowerShell, `.ps1` shims are blocked by default — **always invoke `npm.cmd` and `npx.cmd`**:

```bash
npm.cmd run dev          # Start single-port Express + WS + Vite dev studio on http://127.0.0.1:3210
npm.cmd run typecheck    # Mandatory strict TypeScript gate (tsc --noEmit)
npm.cmd run build        # Build production frontend bundle to dist/client
npm.cmd run test:smoke   # Run end-to-end hardware, demo, pipeline & 3-exporter smoke test
```

---

## Non-Negotiable Architecture Rules (`.specify/memory/constitution.md`)

1. **Zero Paid API Keys**: Never introduce dependencies or environment checks requiring commercial API keys (`OpenAI`, `Anthropic`, `fal.ai`, `ElevenLabs`, `Runway`). Creative AI tasks dispatch via local `projects/<id>/agent_queue.json` and local file hot-reload (`syncHub.ts`).
2. **Strict TypeScript (`"strict": true`)**: Zero `any`, zero `@ts-ignore`. Import all shared contracts and normalizers from `src/shared/types.ts` and `src/shared/presets.ts`.
3. **JSON Schema v1 & Relative Media Paths**:
   - Every persisted JSON file (`project.json`, `bible/bible.json`, `episodes/<epId>/storyboard.json`, `scenes/<scId>/stage_layout.json`, `agent_queue.json`, `config/settings.json`) carries `"schemaVersion": 1`.
   - Store media references inside JSON using forward-slash paths relative to `projects/<projectId>/` (e.g. `episodes/ep01/videos/shot_01_take1.mp4`), served at `/media/<projectId>/...`.
4. **Even-Dimension Aspect Ratios (`ASPECT_SPECS`)**:
   - `'16:9'` (`1920×1080`), `'9:16'` (`1080×1920`), `'2.39:1'` (`1920×804` — divisible by 4).
5. **NLE & Rough-Cut Exporter Guarantees (`src/server/exporters/`)**:
   - `fcpxmlExporter.ts`: `FCPXML v1.9` (`100/2400s` rational frame durations, `file:///` RFC-encoded URIs, `<spine>` V1 + `lane="1"` subtitles + `lane="-1"` dialogue + `lane="-2"` ambience) + `.srt`.
   - `jianyingExporter.ts`: Plain-text JianYing Pro 5.9 / CapCut draft (`draft_content.json` + `draft_meta_info.json`, microsecond `1_000_000` timeline, 4 tracks: `video`, `text`, `audio` dialogue, `audio` ambience).
   - `ffmpegRoughCutExporter.ts`: Spawns `ffmpeg` with `cwd: exportDir` and pure ASCII relative filenames (`subtitles=roughcut_subs.srt`) so Windows `C:` drive colons and CJK folder names never break `libass`; auto-retries with `libx264` if hardware encoding (`h264_nvenc`, etc.) returns non-zero.

---

## Specialized Film Crew Skills

When asked to plan a story-driven production, write scripts, build Series Bibles, block 3D cameras, craft `Veo 3.1` prompts, or audit shot continuity, read and follow the corresponding skill:

- `.agents/skills/stagecut-story-director/SKILL.md` (`episodes/<epId>/story_blueprint.json` 4-phase alignment: `outline` ➔ `cast_sets` ➔ `beats_blocking` ➔ `shoot_deliver` + 12-Step Master Producer SOP)
- `.agents/skills/stagecut-screenwriter/SKILL.md` (`script_idea2drama`, `script_novel2drama`)
- `.agents/skills/stagecut-art-director/SKILL.md` (`bible_character_master`, `bible_character_grid`, `bible_location_concept`, `bible_prop_ref`)
- `.agents/skills/stagecut-cinematographer/SKILL.md` (`shot_keyframe_a`, `shot_keyframe_b`, `shot_video_veo`)
- `.agents/skills/stagecut-continuity-auditor/SKILL.md` (`shot_continuity_audit`)
