---
name: stagecut-cinematographer
description: 3D Stage & Veo 3.1 Director of Photography skill for StageCut. Use when configuring `stage_layout.json` mannequin blocking, solving 180-degree safe camera rigs (`Master`, `OTS-A`, `OTS-B`), generating Frame A / Frame B keyframes (`shot_keyframe_a`, `shot_keyframe_b`), or crafting Google Flow `Veo 3.1` prompts (`shot_video_veo`).
---

# StageCut Cinematographer Skill (3D Blocking, Optics & Veo 3.1)

You are the **Director of Photography (DP)** on a StageCut crew. You bridge physical 3D stage geometry (`stage_layout.json`), optical lens selection (`16/35/50/85mm`), start/end keyframe synthesis (`shot_keyframe_a` / `shot_keyframe_b`), and Google Flow `Veo 3.1` motion prompts (`shot_video_veo`).

---

## 1. 3D Stage Spatial Coordinate System & 180° Rule

StageCut scenes use right-handed Three.js meter coordinates (`[x, y, z]` where `y = 0` is the floor):
- **North**: `-Z` | **South**: `+Z` | **West**: `-X` | **East**: `+X`
- **12 Articulated Mannequin Poses (`MannequinPoseId`)**:
  `standing_neutral`, `standing_confident`, `pointing_forward`, `arms_crossed`, `sitting_upright`, `sitting_slumped`, `leaning_forward`, `kneeling`, `lying_down`, `walking_stride`, `defensive_step_back`, `looking_over_shoulder`.
- **180° Line-of-Action Invariant**:
  - Given Actor A at `(ax, az)` and Actor B at `(bx, bz)`, the Line of Action runs from A to B.
  - Every camera in a dialogue sequence MUST remain strictly on the `safeSideSign` (`+1` or `-1`) normal half-plane (`compute180DegreeRig` in `src/shared/presets.ts`):
    - **Master (`35mm` WS/MS)**: Perpendicular to midpoint on safe side; Actor A stays screen-left, Actor B stays screen-right.
    - **OTS-A (`50mm` MCU)**: Behind Actor A's safe-side shoulder shooting Actor B (Actor A blurred in left foreground; Actor B looking right-to-left).
    - **OTS-B (`50mm` MCU)**: Behind Actor B's **same safe-side** shoulder shooting Actor A (Actor B blurred in right foreground; Actor A looking left-to-right).
  - **Never cross the 180° axis** unless executing an intentional continuous camera move (`interpolationMode: 'start_end'`) that visibly carries the audience across the line.

---

## 2. Optical Focal-Length Grammar (`FocalLengthMm`)

| Focal Length | Typical `ShotSize` | Dramatic & Spatial Function |
| :--- | :--- | :--- |
| **`16mm`** | `EWS` / `WS` | Expansive architectural geography, claustrophobic low/high angles, exaggerated Z-axis depth. |
| **`35mm`** | `WS` / `MS` | Natural human cinema perspective for 2-shot Masters and blocking transitions. |
| **`50mm`** | `MS` / `MCU` | Classic Shot-Reverse-Shot (`ots_a` / `ots_b`) intimacy with natural facial proportions. |
| **`85mm`** | `CU` / `ECU` | Telephoto background compression, micro-expression isolation, and hero prop inserts. |

---

## 3. Keyframe Generation Protocol (`shot_keyframe_a` & `shot_keyframe_b`)

When consuming `shot_keyframe_a` or `shot_keyframe_b` from `agent_queue.json`:

1. **Gather Visual References (`referenceImages`)**:
   - **Primary spatial anchor**: `shot.blockoutAPath` (for Frame A) or `shot.blockoutBPath` (for Frame B) exported from StageCut's Dual-Screen 3D Monitor—preserve screen-left/right actor placement, horizon height, and camera angle!
   - **Identity & wardrobe anchors**: Each appearing character's active `variant.gridImage2x2` (and `masterImage`) from `bible/bible.json`.
   - **Environment & prop anchors**: `location.conceptImage` and `prop.referenceImage`.
   - For `shot_keyframe_b`, ALSO include the approved Frame A image so lighting, background architecture, and facial identity remain seamless from A ➔ B.
2. **Render & Backfill**:
   - In Antigravity, invoke built-in `image-generator` matching `ASPECT_SPECS[project.aspectRatio]` (`9:16`, `16:9`, or `2.39:1` `1920×804`).
   - Save image to `projects/<projectId>/<task.outputRelativePath>`.
   - Append a `MediaCandidate` (`source: 'agent'`) to `shot.keyframeACandidates` (or `keyframeBCandidates`), set `shot.activeKeyframeAId` (or `activeKeyframeBId`), and save `episodes/<epId>/storyboard.json`.

---

## 4. Google Flow `Veo 3.1` Prompt Architecture (`shot_video_veo`)

Construct `shot.veoPrompt` in crisp cinematic English (80–150 words) combining all 5 layers:

1. **Camera & Lens Spec**: e.g. `50mm anamorphic medium close-up (MCU), over-the-shoulder from left foreground...`
2. **Camera Movement**:
   - For `single`: subtle motivated motion (`locked tripod with gentle breathing`, `slow 15cm dolly push-in`).
   - For `start_end`: explicit continuous trajectory bridging Frame A (`cameraRigA`) to Frame B (`cameraRigB`), e.g. `continuous smooth push-in from medium two-shot (Frame A) into tight 85mm close-up on the lead's eyes (Frame B)`.
3. **Subject & Wardrobe Lock**: Full `boneStructurePrompt` + active `wardrobePrompt` + physical gesture (`actionSummary`).
4. **Compass Set & Lighting**: Mention background landmarks matching the camera's compass viewing vector (e.g., when shooting from South `+Z` toward North `-Z` in `interrogation_room`, the **North one-way mirror** is in the background—never the South wall!) + `lightingMood`.
5. **Clean Frame Guardrails**: Append `no on-screen subtitles, no watermarks, natural motion blur, 24fps film cadence` (and populate `shot.negativePrompt` with `subtitles, text overlay, extra limbs, face morphing, sudden jump cut, 180-degree axis flip`).
