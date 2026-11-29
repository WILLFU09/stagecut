import { ASPECT_SPECS, ROOM_PRESETS, SHOT_SIZE_OPTIONS, STUDIO_DIRS } from '../../../shared/presets';
import type {
  AgentQueueFile,
  AgentQueueTaskType,
  AspectRatio,
  ContinuityAuditIssue,
  ContinuityAuditReport,
  SeriesBible,
  ShotItem,
  StageLayout,
} from '../../../shared/types';
import type { EnqueueTaskDraft } from '../../api';
import type { Locale } from '../../i18n';

export type DroppedMediaKind = 'image' | 'video';

export type MediaValidationResult =
  | { ok: true; kind: DroppedMediaKind }
  | { ok: false; errorKey: 'errDropTempFile' | 'errDropEmptyFile' | 'errDropInvalidExt' };

const TEMP_EXTENSIONS = ['.crdownload', '.part', '.tmp', '.download', '.partial'] as const;
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.svg'] as const;
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v'] as const;

export function validateDroppedMediaFile(file: File): MediaValidationResult {
  const lower = file.name.trim().toLowerCase();
  if (TEMP_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: false, errorKey: 'errDropTempFile' };
  }
  if (file.size <= 0) {
    return { ok: false, errorKey: 'errDropEmptyFile' };
  }
  if (IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: true, kind: 'image' };
  }
  if (VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: true, kind: 'video' };
  }
  if (file.type.startsWith('image/')) {
    return { ok: true, kind: 'image' };
  }
  if (file.type.startsWith('video/')) {
    return { ok: true, kind: 'video' };
  }
  return { ok: false, errorKey: 'errDropInvalidExt' };
}

/**
 * Assembles a complete Google Flow / Veo 3.1 cinematic prompt grounded in SeriesBible:
 * - Aspect ratio & optical focal length perspective
 * - Bound characters' bone-structure anchors + selected 2x2 wardrobe variant prompts
 * - Bound location's N/S/E/W compass notes & lighting mood
 * - Bound key props' visual anchors
 * - Action summary, camera motion, dialogue emotion, and A -> B start/end frame directive
 */
export function buildVeoPrompt(
  shot: ShotItem,
  bible: SeriesBible,
  aspectRatio: AspectRatio,
  stylePrompt?: string,
): string {
  const aspectSpec = ASPECT_SPECS[aspectRatio];
  const shotSizeSpec = SHOT_SIZE_OPTIONS.find((opt) => opt.id === shot.shotSize);
  const shotSizeLabel = shotSizeSpec?.labelEn ?? shot.shotSize;

  const segments: string[] = [];

  segments.push(
    `[Veo 3.1 · ${aspectSpec.ratio} (${aspectSpec.width}x${aspectSpec.height}) · ${shotSizeLabel} · ${shot.focalLengthMm}mm Full-Frame Cinema Lens · Preset: ${shot.cameraPreset}]`,
  );

  if (shot.interpolationMode === 'start_end') {
    segments.push(
      '[Interpolation: A ➔ B Start-to-End Frame Locked Transition — preserve exact actor identity, screen direction, and spatial continuity from Keyframe A into Keyframe B]',
    );
  }

  // Location context
  const loc = bible.locations.find((l) => l.id === shot.locationId);
  if (loc) {
    const presetName = ROOM_PRESETS[loc.roomPreset]?.nameEn ?? loc.roomPreset;
    const envBits = [
      `Setting: ${loc.name} (${presetName})`,
      loc.compassNotes ? `Compass Continuity: ${loc.compassNotes}` : '',
      loc.lightingMood ? `Lighting: ${loc.lightingMood}` : '',
      loc.environmentPrompt ? loc.environmentPrompt : '',
    ]
      .filter(Boolean)
      .join('; ');
    segments.push(envBits);
  }

  // Character & Wardrobe Variant anchors
  const castLines: string[] = [];
  for (const charId of shot.characterIds) {
    const ch = bible.characters.find((c) => c.id === charId);
    if (!ch) continue;
    const selectedVarId = shot.variantMap[charId];
    const variant =
      ch.variants.find((v) => v.id === selectedVarId) ?? ch.variants[0] ?? undefined;
    const bone = ch.boneStructurePrompt.trim();
    const wardrobe = variant?.wardrobePrompt.trim() ?? '';
    const details = [
      bone ? `face/physique: ${bone}` : '',
      variant ? `wardrobe (${variant.name}): ${wardrobe}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    castLines.push(`${ch.name}${details ? ` [${details}]` : ''}`);
  }
  if (castLines.length > 0) {
    segments.push(`Cast & Wardrobe Lock: ${castLines.join(' | ')}`);
  }

  // Key Props
  const propLines: string[] = [];
  for (const propId of shot.propIds) {
    const prop = bible.props.find((p) => p.id === propId);
    if (!prop) continue;
    propLines.push(
      `${prop.name}${prop.anchorPrompt ? ` (${prop.anchorPrompt.trim()})` : ''}`,
    );
  }
  if (propLines.length > 0) {
    segments.push(`Key Props: ${propLines.join('; ')}`);
  }

  // Action & Camera Motion
  if (shot.actionSummary.trim()) {
    segments.push(`Action: ${shot.actionSummary.trim()}`);
  }
  if (shot.motionDescription.trim()) {
    segments.push(`Camera Motion: ${shot.motionDescription.trim()} (${shot.durationSec.toFixed(1)}s)`);
  }

  // Dialogue performance cue
  if (shot.dialogue.trim()) {
    const speaker = shot.speakerCharacterId
      ? bible.characters.find((c) => c.id === shot.speakerCharacterId)?.name
      : undefined;
    segments.push(
      `Lip-Sync / Performance Line${speaker ? ` (${speaker})` : ''}: "${shot.dialogue.trim()}"`,
    );
  }

  if (stylePrompt?.trim()) {
    segments.push(`Visual Style: ${stylePrompt.trim()}`);
  }

  return segments.join('\n');
}

/**
 * Builds the clipboard text copied by "Shoot in Flow", combining the active Veo 3.1 prompt
 * with a crisp Ingredients checklist (2x2 character grids, location concept, keyframe A/B paths)
 * so the director can immediately drop the matching reference images into Google Flow.
 */
export function buildFlowClipboardPackage(
  shot: ShotItem,
  bible: SeriesBible,
  aspectRatio: AspectRatio,
  stylePrompt?: string,
): string {
  const basePrompt = shot.veoPrompt.trim() || buildVeoPrompt(shot, bible, aspectRatio, stylePrompt);
  const ingredients: string[] = [];

  const activeKfA = shot.keyframeACandidates.find((c) => c.id === shot.activeKeyframeAId);
  const activeKfB = shot.keyframeBCandidates.find((c) => c.id === shot.activeKeyframeBId);
  if (activeKfA?.path) {
    ingredients.push(`- Start Frame (A): ${activeKfA.path}`);
  } else if (shot.blockoutAPath) {
    ingredients.push(`- Start Blockout (A): ${shot.blockoutAPath}`);
  }
  if (shot.interpolationMode === 'start_end') {
    if (activeKfB?.path) {
      ingredients.push(`- End Frame (B): ${activeKfB.path}`);
    } else if (shot.blockoutBPath) {
      ingredients.push(`- End Blockout (B): ${shot.blockoutBPath}`);
    }
  }

  for (const charId of shot.characterIds) {
    const ch = bible.characters.find((c) => c.id === charId);
    if (!ch) continue;
    const variant =
      ch.variants.find((v) => v.id === shot.variantMap[charId]) ?? ch.variants[0];
    const refPath = variant?.gridImage2x2 ?? ch.masterImage ?? '(pending 2x2 grid)';
    ingredients.push(`- Character Ingredient [${ch.name} · ${variant?.name ?? 'Default'}]: ${refPath}`);
  }

  const loc = bible.locations.find((l) => l.id === shot.locationId);
  if (loc) {
    ingredients.push(
      `- Location Ingredient [${loc.name}]: ${loc.conceptImage ?? ROOM_PRESETS[loc.roomPreset]?.nameEn ?? loc.roomPreset}`,
    );
  }

  for (const propId of shot.propIds) {
    const prop = bible.props.find((p) => p.id === propId);
    if (prop) {
      ingredients.push(
        `- Prop Ingredient [${prop.name}]: ${prop.referenceImage ?? prop.anchorPrompt}`,
      );
    }
  }

  if (ingredients.length === 0) {
    return basePrompt;
  }

  return `${basePrompt}\n\n--- Google Flow Ingredients Reference (${shot.id}) ---\n${ingredients.join('\n')}`;
}

export function collectShotReferenceImages(shot: ShotItem, bible: SeriesBible, slot: 'A' | 'B' = 'A'): string[] {
  const refs: string[] = [];
  const blockout = slot === 'B' ? shot.blockoutBPath : shot.blockoutAPath;
  if (blockout) refs.push(blockout);

  if (slot === 'B') {
    const activeA = shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId);
    if (activeA?.path) refs.push(activeA.path);
  }

  for (const charId of shot.characterIds) {
    const ch = bible.characters.find((c) => c.id === charId);
    if (!ch) continue;
    const variant =
      ch.variants.find((v) => v.id === shot.variantMap[charId]) ?? ch.variants[0];
    if (variant?.gridImage2x2) refs.push(variant.gridImage2x2);
    else if (ch.masterImage) refs.push(ch.masterImage);
  }

  const loc = bible.locations.find((l) => l.id === shot.locationId);
  if (loc?.conceptImage) refs.push(loc.conceptImage);

  for (const propId of shot.propIds) {
    const prop = bible.props.find((p) => p.id === propId);
    if (prop?.referenceImage) refs.push(prop.referenceImage);
  }

  return Array.from(new Set(refs));
}

export type BatchShotTaskType =
  | 'shot_keyframe_a'
  | 'shot_keyframe_b'
  | 'shot_video_veo'
  | 'shot_audio_tts'
  | 'shot_continuity_audit';

export function buildDeduplicatedShotQueueDrafts(params: {
  episodeId: string;
  aspectRatio: AspectRatio;
  stylePrompt?: string;
  shots: readonly ShotItem[];
  taskType: BatchShotTaskType;
  bible: SeriesBible;
  existingQueue: AgentQueueFile | null;
}): EnqueueTaskDraft[] {
  const { episodeId, aspectRatio, stylePrompt, shots, taskType, bible, existingQueue } = params;
  const activeExisting = new Set<string>();
  for (const t of existingQueue?.tasks ?? []) {
    if ((t.status === 'pending' || t.status === 'processing') && t.shotId) {
      activeExisting.add(`${t.type}::${t.episodeId ?? ''}::${t.shotId}`);
    }
  }

  const drafts: EnqueueTaskDraft[] = [];
  const ts = Date.now();

  for (const shot of shots) {
    if (taskType === 'shot_keyframe_b' && shot.interpolationMode !== 'start_end') {
      continue;
    }
    const dedupKey = `${taskType}::${episodeId}::${shot.id}`;
    if (activeExisting.has(dedupKey)) {
      continue;
    }

    const fullPrompt =
      shot.veoPrompt.trim() || buildVeoPrompt(shot, bible, aspectRatio, stylePrompt);

    let outputRelativePath = `${STUDIO_DIRS.keyframes}/${shot.id}_kfA_${ts}.png`;
    let title = `#${shot.index} ${shot.title ?? shot.id} · Keyframe A`;
    let prompt = fullPrompt;
    let referenceImages = collectShotReferenceImages(shot, bible, 'A');

    if (taskType === 'shot_keyframe_b') {
      outputRelativePath = `${STUDIO_DIRS.keyframes}/${shot.id}_kfB_${ts}.png`;
      title = `#${shot.index} ${shot.title ?? shot.id} · Keyframe B (End)`;
      prompt = `${fullPrompt}\n[Target: End Keyframe B matching 3D Blockout B composition]`;
      referenceImages = collectShotReferenceImages(shot, bible, 'B');
    } else if (taskType === 'shot_video_veo') {
      outputRelativePath = `${STUDIO_DIRS.videos}/${shot.id}_veo_${ts}.mp4`;
      title = `#${shot.index} ${shot.title ?? shot.id} · Video Take`;
    } else if (taskType === 'shot_audio_tts') {
      outputRelativePath = `${STUDIO_DIRS.audio}/${shot.id}_tts_${ts}.mp3`;
      title = `#${shot.index} ${shot.title ?? shot.id} · Dialogue TTS`;
      prompt = shot.dialogue.trim() || shot.actionSummary;
      referenceImages = [];
    } else if (taskType === 'shot_continuity_audit') {
      outputRelativePath = `${STUDIO_DIRS.system}/episodes/${episodeId}/storyboard.json`;
      title = `#${shot.index} ${shot.title ?? shot.id} · Continuity Audit`;
    }

    drafts.push({
      type: taskType as AgentQueueTaskType,
      episodeId,
      sceneId: shot.sceneId,
      shotId: shot.id,
      aspectRatio,
      title,
      prompt,
      referenceImages,
      outputRelativePath,
    });
  }

  return drafts;
}

/**
 * Deterministic instant local preflight continuity audit checking:
 * - Bound location validity & compass notes
 * - Character & wardrobe variant binding validity
 * - 180-degree OTS camera side consistency vs StageLayout safeSideSign
 * - Missing speaker assignment when dialogue is present
 */
export function runLocalContinuityCheck(
  shot: ShotItem,
  bible: SeriesBible,
  stageLayout: StageLayout | null | undefined,
  lang: Locale,
): ContinuityAuditReport {
  const issues: ContinuityAuditIssue[] = [];

  const loc = bible.locations.find((l) => l.id === shot.locationId);
  if (!loc) {
    issues.push({
      severity: 'warning',
      category: 'lighting',
      message:
        lang === 'zh'
          ? `未找到绑定的剧集圣经场景 (${shot.locationId || '空'})，跨镜光影与东南西北方位可能漂移。`
          : `Bound Bible location (${shot.locationId || 'empty'}) is missing; spatial compass & lighting may drift.`,
    });
  } else if (!loc.compassNotes.trim()) {
    issues.push({
      severity: 'info',
      category: 'lighting',
      message:
        lang === 'zh'
          ? `场景「${loc.name}」尚未填写固定方位场记。`
          : `Location "${loc.name}" has empty compass continuity notes.`,
    });
  }

  for (const charId of shot.characterIds) {
    const ch = bible.characters.find((c) => c.id === charId);
    if (!ch) {
      issues.push({
        severity: 'error',
        category: 'wardrobe',
        message:
          lang === 'zh'
            ? `镜头引用的角色 ID (${charId}) 已不在剧集圣经中。`
            : `Referenced character (${charId}) no longer exists in Series Bible.`,
      });
      continue;
    }
    const varId = shot.variantMap[charId];
    if (varId && !ch.variants.some((v) => v.id === varId)) {
      issues.push({
        severity: 'warning',
        category: 'wardrobe',
        message:
          lang === 'zh'
            ? `角色「${ch.name}」指定的造型子卡 (${varId}) 不存在，已回退默认造型。`
            : `Wardrobe variant (${varId}) for "${ch.name}" was not found; falling back to default look.`,
      });
    }
  }

  for (const propId of shot.propIds) {
    if (!bible.props.some((p) => p.id === propId)) {
      issues.push({
        severity: 'warning',
        category: 'prop',
        message:
          lang === 'zh'
            ? `引用的关键道具 (${propId}) 未在圣经中定义。`
            : `Referenced key prop (${propId}) is missing from Series Bible.`,
      });
    }
  }

  if (stageLayout && stageLayout.actors.length >= 2) {
    const a = stageLayout.actors[0];
    const b = stageLayout.actors[1];
    if (a && b) {
      const dx = b.position[0] - a.position[0];
      const dz = b.position[2] - a.position[2];
      const nx = stageLayout.safeSideSign * -dz;
      const nz = stageLayout.safeSideSign * dx;
      const midX = (a.position[0] + b.position[0]) * 0.5;
      const midZ = (a.position[2] + b.position[2]) * 0.5;
      const camVecX = shot.cameraRigA.position[0] - midX;
      const camVecZ = shot.cameraRigA.position[2] - midZ;
      const dot = camVecX * nx + camVecZ * nz;
      if (dot < -0.15) {
        issues.push({
          severity: 'error',
          category: 'axis_180',
          message:
            lang === 'zh'
              ? '机位 A 跨越了本场 180° 安全轴线（越轴告警），正反打剪辑时人物视线方向将发生翻转！'
              : 'Camera Rig A crosses the 180° Line of Action; screen direction and eyelines will flip on cut!',
        });
      }
    }
  }

  if (shot.interpolationMode === 'start_end') {
    const hasB = shot.keyframeBCandidates.length > 0 || Boolean(shot.blockoutBPath);
    if (!hasB) {
      issues.push({
        severity: 'warning',
        category: 'framing',
        message:
          lang === 'zh'
            ? '当前镜头已开启 A ➔ B 双帧插值模式，但尚未准备尾帧 (Frame B) 候选图或 3D 尾帧草图。'
            : 'Shot is in A ➔ B Start/End mode, but neither Keyframe B nor Blockout B is set yet.',
      });
    }
  }

  if (shot.dialogue.trim() && !shot.speakerCharacterId) {
    issues.push({
      severity: 'info',
      category: 'framing',
      message:
        lang === 'zh'
          ? '本镜包含对白文本但未指定说话人角色，时间轴字幕将以旁白显示。'
          : 'Dialogue is present without an assigned speaker character; S1 subtitle will render as narration.',
    });
  }

  const penalty = issues.reduce(
    (acc, item) => acc + (item.severity === 'error' ? 35 : item.severity === 'warning' ? 15 : 5),
    0,
  );
  const score = Math.max(0, 100 - penalty);
  const passed = !issues.some((i) => i.severity === 'error' || i.severity === 'warning');

  return {
    passed,
    score,
    checkedAt: new Date().toISOString(),
    issues,
  };
}
