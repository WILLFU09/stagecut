import type {
  ActiveSlotLease,
  CharacterAsset,
  CharacterVariant,
  CoachTargetRole,
  LocationAsset,
  MediaCandidate,
  ProducerGateId,
  PropAsset,
  SeriesBible,
  ShotItem,
  Storyboard,
  VideoCandidate,
} from '../../../shared/types';

export type ActiveSlotLeaseDraft = Omit<ActiveSlotLease, 'leaseId' | 'updatedAt'>;

export interface GateProgressItem {
  id: ProducerGateId;
  index: 1 | 2 | 3;
  done: boolean;
  readyCount: number;
  totalCount: number;
  labelZh: string;
  labelEn: string;
  hintZh: string;
  hintEn: string;
}

export interface ProducerGatesSummary {
  gate1: GateProgressItem;
  gate2: GateProgressItem;
  gate3: GateProgressItem;
  gates: readonly [GateProgressItem, GateProgressItem, GateProgressItem];
  recommendedGate: ProducerGateId;
  passedShotCount: number;
  retakeShotCount: number;
}

const SUPPORTING_ROLE_RE = /(配角|龙套|群演|路人|客串|supporting|extra|minor|background)/i;

export function isLeadCharacter(character: CharacterAsset): boolean {
  const role = character.role?.trim() ?? '';
  if (!role) return true;
  return !SUPPORTING_ROLE_RE.test(role);
}

export function getLeadCharacters(characters: readonly CharacterAsset[]): CharacterAsset[] {
  if (characters.length === 0) return [];
  const leads = characters.filter(isLeadCharacter);
  return leads.length > 0 ? leads : [...characters];
}

export function isCharacterCastReady(character: CharacterAsset): boolean {
  const hasMaster = Boolean(character.masterImage?.trim());
  const hasGrid2x2 = character.variants.some((v) => Boolean(v.gridImage2x2?.trim()));
  return hasMaster && hasGrid2x2;
}

export function isLocationConceptReady(location: LocationAsset): boolean {
  return Boolean(location.conceptImage?.trim());
}

export function isShotKeyframeAReady(shot: ShotItem): boolean {
  return shot.keyframeACandidates.length > 0;
}

export function isShotDialogueDurationLocked(shot: ShotItem): boolean {
  if (!(shot.durationSec > 0)) return false;
  const hasDialogue = shot.dialogue.trim().length > 0;
  if (!hasDialogue) return true;
  const ttsDuration = shot.audioTracks.dialogueDurationSec;
  return Boolean(
    (typeof ttsDuration === 'number' && Number.isFinite(ttsDuration) && ttsDuration > 0) ||
      shot.audioTracks.dialogueTtsPath?.trim(),
  );
}

/**
 * Derives StageCut v3's 3 Producer Gates deterministically from SeriesBible & Storyboard:
 * - Gate 1 (定妆布景): all lead characters have master + 2x2 grid AND all locations have concept art.
 * - Gate 2 (有声故事板 Animatic): every shot has keyframe A AND dialogue duration locked.
 * - Gate 3 (Veo 3.1 样片终审): every shot has `dailiesStatus === 'passed'`.
 */
export function deriveProducerGates(
  bible: SeriesBible | null | undefined,
  storyboard: Storyboard | null | undefined,
): ProducerGatesSummary {
  const characters = bible?.characters ?? [];
  const locations = bible?.locations ?? [];
  const leadChars = getLeadCharacters(characters);
  const readyChars = leadChars.filter(isCharacterCastReady).length;
  const readyLocs = locations.filter(isLocationConceptReady).length;
  const gate1Total = leadChars.length + locations.length;
  const gate1Ready = readyChars + readyLocs;
  const gate1Done =
    leadChars.length > 0 &&
    readyChars === leadChars.length &&
    locations.length > 0 &&
    readyLocs === locations.length;

  const shots = storyboard?.shots ?? [];
  const gate2Ready = shots.filter(
    (shot) => isShotKeyframeAReady(shot) && isShotDialogueDurationLocked(shot),
  ).length;
  const gate2Done = shots.length > 0 && gate2Ready === shots.length;

  const passedShotCount = shots.filter((shot) => shot.dailiesStatus === 'passed').length;
  const retakeShotCount = shots.filter((shot) => shot.dailiesStatus === 'retake_requested').length;
  const gate3Done = shots.length > 0 && passedShotCount === shots.length;

  const gate1: GateProgressItem = {
    id: 'gate1_cast_sets',
    index: 1,
    done: gate1Done,
    readyCount: gate1Ready,
    totalCount: gate1Total,
    labelZh: '定妆布景',
    labelEn: 'Cast & Sets',
    hintZh:
      gate1Total === 0
        ? '先创建主角定妆照（主图 + 2×2 四视图）与拍摄场地概念图'
        : gate1Done
          ? `主演 (${readyChars}/${leadChars.length}) 与场景 (${readyLocs}/${locations.length}) 已全部定妆`
          : `主演定妆 ${readyChars}/${leadChars.length} · 场景概念 ${readyLocs}/${locations.length}`,
    hintEn:
      gate1Total === 0
        ? 'Add lead characters (master + 2x2) and location concept art'
        : gate1Done
          ? `Cast (${readyChars}/${leadChars.length}) and locations (${readyLocs}/${locations.length}) locked`
          : `Cast ${readyChars}/${leadChars.length} · Locations ${readyLocs}/${locations.length}`,
  };

  const gate2: GateProgressItem = {
    id: 'gate2_animatic',
    index: 2,
    done: gate2Done,
    readyCount: gate2Ready,
    totalCount: shots.length,
    labelZh: '有声故事板 Animatic',
    labelEn: 'Audio Animatic',
    hintZh:
      shots.length === 0
        ? '拆解分镜后生成每镜首帧 A 并锁定对白时长'
        : gate2Done
          ? `全部 ${shots.length} 镜已完成首帧 A 与对白时长锁定`
          : `首帧与对白时长就绪 ${gate2Ready}/${shots.length} 镜`,
    hintEn:
      shots.length === 0
        ? 'Add shots, generate Frame A, and lock dialogue durations'
        : gate2Done
          ? `All ${shots.length} shots have Frame A & locked timing`
          : `${gate2Ready}/${shots.length} shots ready with Frame A & timing`,
  };

  const gate3: GateProgressItem = {
    id: 'gate3_dailies',
    index: 3,
    done: gate3Done,
    readyCount: passedShotCount,
    totalCount: shots.length,
    labelZh: 'Veo 3.1 样片终审',
    labelEn: 'Veo 3.1 Dailies',
    hintZh:
      shots.length === 0
        ? '完成故事板后在此逐镜审阅 Veo 3.1 样片并定稿'
        : gate3Done
          ? `全部 ${shots.length} 镜样片已过审定稿，可直接导出成片`
          : retakeShotCount > 0
            ? `已过审 ${passedShotCount}/${shots.length} 镜 · ${retakeShotCount} 镜待重拍`
            : `已过审 ${passedShotCount}/${shots.length} 镜`,
    hintEn:
      shots.length === 0
        ? 'Review Veo 3.1 takes and approve shots here'
        : gate3Done
          ? `All ${shots.length} shots approved and ready to export`
          : retakeShotCount > 0
            ? `${passedShotCount}/${shots.length} passed · ${retakeShotCount} retake`
            : `${passedShotCount}/${shots.length} shots passed`,
  };

  const recommendedGate: ProducerGateId = !gate1Done
    ? 'gate1_cast_sets'
    : !gate2Done
      ? 'gate2_animatic'
      : 'gate3_dailies';

  return {
    gate1,
    gate2,
    gate3,
    gates: [gate1, gate2, gate3],
    recommendedGate,
    passedShotCount,
    retakeShotCount,
  };
}

export function formatShotCode(index: number): string {
  const safe = Number.isFinite(index) && index > 0 ? Math.round(index) : 1;
  return `SC-${String(safe).padStart(2, '0')}`;
}

export function formatCameraPresetShort(preset: ShotItem['cameraPreset']): string {
  switch (preset) {
    case 'master':
      return 'Master';
    case 'ots_a':
      return 'OTS-A';
    case 'ots_b':
      return 'OTS-B';
    case 'closeup_a':
      return 'CU-A';
    case 'closeup_b':
      return 'CU-B';
    case 'low_angle':
      return 'Low';
    case 'high_angle':
      return 'High';
    case 'tracking':
      return 'Track';
    case 'custom':
    default:
      return 'Custom';
  }
}

export type ActiveSlotFocusTarget =
  | { kind: 'character_master'; character: Pick<CharacterAsset, 'id' | 'name'> }
  | {
      kind: 'character_grid';
      character: Pick<CharacterAsset, 'id' | 'name'>;
      variant: Pick<CharacterVariant, 'id' | 'name'>;
    }
  | { kind: 'location_master'; location: Pick<LocationAsset, 'id' | 'name'> }
  | { kind: 'prop_master'; prop: Pick<PropAsset, 'id' | 'name'> }
  | {
      kind: 'shot_keyframe_a' | 'shot_keyframe_b';
      shot: Pick<ShotItem, 'id' | 'index' | 'title'>;
      gate?: ProducerGateId;
    }
  | { kind: 'shot_video'; shot: Pick<ShotItem, 'id' | 'index' | 'title'> }
  | { kind: 'episode_bgm' };

export function buildActiveSlotLeasePayload(
  projectId: string,
  episodeId: string,
  target: ActiveSlotFocusTarget,
): ActiveSlotLeaseDraft | null {
  const pid = projectId.trim();
  const epId = episodeId.trim();
  if (!pid || !epId) return null;

  switch (target.kind) {
    case 'character_master':
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate1_cast_sets',
        targetRole: 'character_master',
        targetEntityId: target.character.id,
        label: `${target.character.name} · 定妆主图`,
      };
    case 'character_grid':
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate1_cast_sets',
        targetRole: 'character_grid',
        targetEntityId: target.character.id,
        variantId: target.variant.id,
        label: `${target.character.name} · ${target.variant.name} 2×2`,
      };
    case 'location_master':
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate1_cast_sets',
        targetRole: 'location_master',
        targetEntityId: target.location.id,
        label: `${target.location.name} · 场地概念`,
      };
    case 'prop_master':
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate1_cast_sets',
        targetRole: 'prop_master',
        targetEntityId: target.prop.id,
        label: `${target.prop.name} · 核心道具`,
      };
    case 'shot_keyframe_a':
      return {
        projectId: pid,
        episodeId: epId,
        gate: target.gate ?? 'gate2_animatic',
        targetRole: 'shot_keyframe_a',
        shotId: target.shot.id,
        label: `${formatShotCode(target.shot.index)} · 首帧 A`,
      };
    case 'shot_keyframe_b':
      return {
        projectId: pid,
        episodeId: epId,
        gate: target.gate ?? 'gate2_animatic',
        targetRole: 'shot_keyframe_b',
        shotId: target.shot.id,
        label: `${formatShotCode(target.shot.index)} · 尾帧 B`,
      };
    case 'shot_video':
      // Per flow-bridge contract (#21): any video routes to shotId regardless of role,
      // while 'general' ensures unrelated images land in the Catch Pool instead of clobbering keyframes.
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate3_dailies',
        targetRole: 'general',
        shotId: target.shot.id,
        label: `${formatShotCode(target.shot.index)} · 视频 Take`,
      };
    case 'episode_bgm':
      return {
        projectId: pid,
        episodeId: epId,
        gate: 'gate2_animatic',
        targetRole: 'episode_bgm',
        label: `${epId.toUpperCase()} · 配乐 BGM`,
      };
  }
}

export function areLeasePayloadsEqual(
  a: ActiveSlotLeaseDraft | null | undefined,
  b: ActiveSlotLeaseDraft | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.projectId === b.projectId &&
    a.episodeId === b.episodeId &&
    a.gate === b.gate &&
    a.targetRole === b.targetRole &&
    (a.targetEntityId ?? '') === (b.targetEntityId ?? '') &&
    (a.variantId ?? '') === (b.variantId ?? '') &&
    (a.shotId ?? '') === (b.shotId ?? '') &&
    (a.actionId ?? '') === (b.actionId ?? '')
  );
}

export interface DailiesBadgeDisplay {
  tone: 'recommended' | 'warning' | 'neutral';
  textZh: string;
  textEn: string;
  detail: string;
}

export function formatDailiesReviewBadge(
  candidate: Pick<MediaCandidate | VideoCandidate, 'dailiesReview'> | null | undefined,
): DailiesBadgeDisplay | null {
  const review = candidate?.dailiesReview;
  if (!review) return null;

  const boneScore =
    typeof review.boneMatchScore === 'number' && Number.isFinite(review.boneMatchScore)
      ? Math.round(review.boneMatchScore)
      : Math.round(review.score);

  if (review.recommended) {
    return {
      tone: 'recommended',
      textZh: `★ AI 首选 · 骨相 ${boneScore}%`,
      textEn: `★ AI Pick · Bone ${boneScore}%`,
      detail: review.summary || (review.warnings.length > 0 ? review.warnings.join('；') : ''),
    };
  }

  if (review.warnings.length > 0 || !review.passed) {
    const firstWarn = review.warnings[0] || review.summary || '存在画面连戏风险';
    return {
      tone: 'warning',
      textZh: '⚠ 穿帮提示',
      textEn: '⚠ Continuity',
      detail: firstWarn,
    };
  }

  return {
    tone: 'neutral',
    textZh: `AI ${Math.round(review.score)}分`,
    textEn: `AI ${Math.round(review.score)}`,
    detail: review.summary || '',
  };
}

export function pickRecommendedCandidate<
  T extends Pick<MediaCandidate | VideoCandidate, 'dailiesReview'>,
>(candidates: readonly T[]): T | null {
  if (candidates.length === 0) return null;
  const explicit = candidates.find((item) => item.dailiesReview?.recommended);
  if (explicit) return explicit;
  const scored = candidates.filter((item) => Boolean(item.dailiesReview));
  if (scored.length === 0) return null;
  return [...scored].sort(
    (a, b) => (b.dailiesReview?.score ?? 0) - (a.dailiesReview?.score ?? 0),
  )[0] ?? null;
}

export function getActiveShotMedia(shot: ShotItem): {
  activeVideo: VideoCandidate | null;
  activeKeyframeA: MediaCandidate | null;
  activeKeyframeB: MediaCandidate | null;
} {
  const activeVideo =
    shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0] ?? null;
  const activeKeyframeA =
    shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId) ??
    shot.keyframeACandidates[0] ??
    null;
  const activeKeyframeB =
    shot.keyframeBCandidates.find((k) => k.id === shot.activeKeyframeBId) ??
    shot.keyframeBCandidates[0] ??
    null;
  return { activeVideo, activeKeyframeA, activeKeyframeB };
}

export function formatV3ApiError(
  status: number | undefined,
  rawMessage: string,
  featureZh: string,
  featureEn: string,
  isZh: boolean,
): string {
  if (status === 404 || status === 501) {
    return isZh
      ? `${featureZh}服务尚未就绪（HTTP ${status}），待对应后端模块上线后即可自动启用。`
      : `${featureEn} endpoint is not available yet (HTTP ${status}).`;
  }
  const clean = rawMessage
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) {
    return isZh ? `${featureZh}暂时失败，请稍后重试。` : `${featureEn} failed; please try again.`;
  }
  return isZh ? `${featureZh}：${clean.slice(0, 180)}` : `${featureEn}: ${clean.slice(0, 180)}`;
}

export function resolveDailiesReviewTargetFromLease(
  lease: ActiveSlotLeaseDraft | ActiveSlotLease | null | undefined,
  fallbackShotId: string | null | undefined,
): { targetRole: CoachTargetRole; targetEntityId?: string; shotId?: string } | null {
  if (lease) {
    if (lease.shotId) {
      return {
        targetRole: lease.targetRole,
        shotId: lease.shotId,
      };
    }
    if (lease.targetEntityId) {
      return {
        targetRole: lease.targetRole,
        targetEntityId: lease.targetEntityId,
      };
    }
  }
  if (fallbackShotId) {
    return {
      targetRole: 'shot_keyframe_a',
      shotId: fallbackShotId,
    };
  }
  return null;
}
