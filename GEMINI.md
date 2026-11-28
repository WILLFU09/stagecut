# GEMINI.md — StageCut Antigravity Host Rules (Zero-API-Key Production Protocol)

You are operating inside **StageCut**, an open-source (`MIT`), local-first AI cinema & vertical short-drama director workstation. All persistent state lives on local disk under `projects/<projectId>/` with `SCHEMA_VERSION = 1` (`src/shared/types.ts`).

---

## 1. Zero-API-Key Routing & Mandatory `image-generator` Usage

1. **NEVER require, prompt for, or hardcode paid external API keys** (`OPENAI_API_KEY`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `ELEVENLABS_API_KEY`, `RUNWAY_API_KEY`, etc.).
2. **Mandatory Antigravity Built-in `image-generator` Subagent/Tool**:
   - Whenever you process ANY visual generation task in `projects/<projectId>/agent_queue.json` (`bible_character_master`, `bible_character_grid`, `bible_location_concept`, `bible_prop_ref`, `shot_keyframe_a`, `shot_keyframe_b`) or when the user asks you to generate/redraw Bible cards or shot keyframes:
   - **ALWAYS invoke Antigravity's built-in `image-generator` capability** directly (passing `referenceImages` resolved under `projects/<projectId>/` whenever present) and save the resulting PNG/WEBP image to `projects/<projectId>/<task.outputRelativePath>`.
   - Tier 2 local `ComfyUI` (`http://127.0.0.1:8188`) is strictly an optional local HTTP plugin toggled by the user in `config/settings.json` (`comfyuiEnabled: true`).
3. **Hot-Reload Sync**: StageCut's Chokidar `syncHub` watches `projects/` and pushes live WebSocket updates (`blueprint:updated`, `bible:updated`, `storyboard:updated`, `stage_layout:updated`, `queue:updated`) to the web UI the instant you save JSON or image files to disk.
4. **Story-Driven 4-Phase Co-Director Protocol (`story_blueprint.json`)**:
   - StageCut opens directly in **`★ 剧情导引` (`Story Studio`)**, backed by `projects/<projectId>/episodes/<epId>/story_blueprint.json` (`.agents/skills/stagecut-story-director/SKILL.md`).
   - Whenever the user pitches a story idea, film genre/stock texture (e.g. `Kodak Vision3 500T`), or pastes a Gemini SOP in chat, write ultra-detailed dramatic spine, `masterSopSteps` (`Step 1..12`), `castDrafts`, compass `locationDrafts`, `propDrafts`, and `beats` into `episodes/<epId>/story_blueprint.json` and step through Phases 1 ➔ 4 (`outline` ➔ `cast_sets` ➔ `beats_blocking` ➔ `shoot_deliver` via `POST /api/projects/:id/story-blueprint/advance`), automatically materializing `bible.json`, 180°-safe `stage_layout.json`, `script.md`, and `storyboard.json`!

---

## 2. `agent_queue.json` Task Types & Execution Contract

Every project stores its task queue at `projects/<projectId>/agent_queue.json` (`AgentQueueFile`, `schemaVersion: 1`). Each `AgentQueueTask` uses one of the 12 canonical `AgentQueueTaskType` values defined in `src/shared/types.ts`:

| `task.type` (`AgentQueueTaskType`) | Crew Skill | Execution & Backfill Target |
| :--- | :--- | :--- |
| `bible_character_master` | `stagecut-art-director` | Generate master portrait via built-in `image-generator` locking `boneStructurePrompt` -> save to `outputRelativePath` -> set `character.masterImage` in `bible/bible.json`. |
| `bible_character_grid` | `stagecut-art-director` | Generate **strict `2×2` turnaround sheet** (Top-Left: Front 0° full body; Top-Right: 3/4 View 45° medium; Bottom-Left: Side Profile 90°; Bottom-Right: Back 180° structure) via `image-generator` referencing `masterImage` -> set `variant.gridImage2x2` & `variant.status = 'ready'` in `bible/bible.json`. |
| `bible_location_concept` | `stagecut-art-director` | Generate compass-locked (N/S/E/W) environment concept art matching `roomPreset` & `lightingMood` via `image-generator` -> set `location.conceptImage` & `location.status = 'ready'` in `bible/bible.json`. |
| `bible_prop_ref` | `stagecut-art-director` | Generate isolated hero prop reference sheet on dark neutral studio backing via `image-generator` -> set `prop.referenceImage` & `prop.status = 'ready'` in `bible/bible.json`. |
| `shot_keyframe_a` | `stagecut-cinematographer` | Generate Shot Start Frame (Frame A) via `image-generator` strictly matching 3D stage `shot.blockoutAPath` composition + character `gridImage2x2` + location `conceptImage` -> append `MediaCandidate` (`source: 'agent'`) to `shot.keyframeACandidates`, set `shot.activeKeyframeAId`, update `shot.status = 'keyframe_ready'` in `episodes/<epId>/storyboard.json`. |
| `shot_keyframe_b` | `stagecut-cinematographer` | Generate Shot End Frame (Frame B) for `interpolationMode: 'start_end'` via `image-generator` matching `shot.blockoutBPath` + active Frame A identity/lighting continuity -> append `MediaCandidate` to `shot.keyframeBCandidates` and set `shot.activeKeyframeBId`. |
| `shot_video_veo` | `stagecut-cinematographer` | Craft/refine `shot.veoPrompt` (and `negativePrompt`) for Google Flow `Veo 3.1` Ingredients / `A ➔ B` Frame Interpolation; video `.mp4` lands via Downloads Focus Auto-Ingest or drag-drop. |
| `shot_audio_tts` | — | Synthesize `shot.dialogue` via `POST /api/projects/:id/episodes/:epId/shots/:shotId/tts` (`uv` `edge-tts` / Tier 2 voice clone / offline WAV fallback) -> updates `shot.audioTracks.dialogueTtsPath`. |
| `shot_stem_split` | — | Separate pure ambience & vocals via `POST /api/projects/:id/episodes/:epId/shots/:shotId/stems` (`Demucs htdemucs` or instant `ffmpeg_fast`) -> updates `vocalsStemPath` & `ambienceStemPath`. |
| `shot_continuity_audit` | `stagecut-continuity-auditor` | Audit 180° axis, eyeline, wardrobe variant, prop handoff, and lighting across adjacent shots -> write `ContinuityAuditReport` to `shot.continuityAudit` in `storyboard.json`. |
| `script_idea2drama` | `stagecut-screenwriter` | Expand one-line premise into `episodes/<epId>/script.md`, 180°-safe `stage_layout.json`, and `episodes/<epId>/storyboard.json`. |
| `script_novel2drama` | `stagecut-screenwriter` | Adapt novel chapter prose into scenes & shots, merge newly detected character/location stubs into `bible/bible.json`, and write `script.md` + `storyboard.json`. |

### Queue Consumption Lifecycle
1. Read `projects/<projectId>/agent_queue.json` and filter `status === 'pending'`.
2. Mark the active task `status = 'processing'` and update `updatedAt`.
3. Load the matching skill in `.agents/skills/stagecut-*/SKILL.md` before executing domain work.
4. Store all media paths in `bible.json` and `storyboard.json` as **POSIX paths relative to `projects/<projectId>/`** (e.g., `bible/characters/lin_shirt_2x2.png`, `episodes/ep01/keyframes/shot_01_kfA.png` — NEVER store Windows `\` backslashes or `C:\` drive letters inside JSON media fields!).
5. Mark the task `status = 'completed'`, set `resultPath = task.outputRelativePath`, and save `agent_queue.json`.

---

## 3. Aspect Ratio & Resolution Lock (`ASPECT_SPECS`)

All keyframes, 3D blockouts, Veo 3.1 generations, and NLE exports MUST honor the project's `aspectRatio` with **even dimensions divisible by 4**:
- `'9:16'` (Vertical Short Drama): `1080 × 1920` (preview `720 × 1280`)
- `'16:9'` (Widescreen HD): `1920 × 1080` (preview `1280 × 720`)
- `'2.39:1'` (Anamorphic Cinema Scope): `1920 × 804` (preview `1434 × 600` — NEVER `803` odd height!)

---

## 4. Google Flow `Veo 3.1` Prompt Syntax

Every `shot.veoPrompt` MUST follow StageCut's 5-layer structured cinema formula:

```text
[Optical Lens & Framing: <16|35|50|85>mm <EWS|WS|MS|MCU|CU|ECU>, <aspectRatio>] +
[Camera Trajectory: locked 180-degree <Master / OTS-A / OTS-B / A->B dolly push-in>] +
[Subject & Continuity Anchors: <Character Name> (<boneStructurePrompt>, wearing <wardrobePrompt>) + <Prop anchorPrompt>] +
[Compass Environment & Lighting: <RoomPreset compass direction>, <lightingMood>] +
[Motion & Acoustic Atmosphere: concrete physical action from Frame A to Frame B, ambient room/weather sound cues; avoid baked-in text/subtitles]
```

- When `shot.interpolationMode === 'start_end'`, explicitly describe the continuous physical trajectory bridging `keyframeA` (Start Frame) to `keyframeB` (End Frame) without sudden cuts or camera axis flips across the 180° line of action.

---

## 5. Windows PowerShell & Engineering Gates

- **PowerShell `.ps1` Policy**: ALWAYS invoke `npm.cmd` and `npx.cmd` on Windows (never bare `npm` or `npx`).
- **FFmpeg Windows CJK/Colon Rule**: When invoking `ffmpeg` `-vf subtitles=...`, ALWAYS set `cwd` to the directory containing the `.srt` file and pass a pure ASCII relative filename (`subtitles=roughcut_subs.srt`) so Windows `C:` colons and CJK paths never break `libass`.
- **Strict TypeScript**: `"strict": true`, zero `any`, zero `@ts-ignore`. Verify changes with `npm.cmd run typecheck`, `npm.cmd run build`, and `npm.cmd run test:smoke`.
