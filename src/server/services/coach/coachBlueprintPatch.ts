import { ASPECT_SPECS } from '../../../shared/presets';
import {
  isRoomPresetId,
  normalizeStoryBlueprint,
  type AspectRatio,
  type CoachStepNode,
  type GeminiCoachSession,
  type SeriesBible,
  type StoryBeatItem,
  type StoryBlueprint,
  type Storyboard,
  type StoryCastDraft,
  type StoryLocationDraft,
  type StoryPropDraft,
} from '../../../shared/types';
import * as geminiBridgeHub from '../geminiBridgeHub';
import * as projectStore from '../projectStore';
import {
  advanceStoryPhase,
  getStoryBlueprint,
  materializeBibleFromBlueprintWithMeta,
  saveStoryBlueprint,
} from '../storyDirectorService';
import {
  buildTailoredStepsFromProductionAssets,
  reconcileActionsWithMaterializedAssets,
} from './coachCurriculum';
import {
  buildDynamicStepsFromRoadmapJson,
  parseJsonLenient,
} from './coachMarkdownParser';
import {
  asOptionalString,
  ensureIndustrialDirectories,
  isRecord,
  resolveExpectedColabDrivePath,
} from './coachUtils';

export function extractBlueprintPatchFromMarkdown(
  rawMarkdown: string,
  allowRoadmapFence = false,
): Record<string, unknown> | null {
  const patchMatch = rawMarkdown.match(/```stagecut-blueprint-patch\s*([\s\S]*?)```/i);
  if (patchMatch?.[1]) {
    const parsed = parseJsonLenient(patchMatch[1]);
    return isRecord(parsed) ? parsed : null;
  }
  if (allowRoadmapFence) {
    const roadmapMatch = rawMarkdown.match(/```stagecut-roadmap\s*([\s\S]*?)```/i);
    if (roadmapMatch?.[1]) {
      const parsed = parseJsonLenient(roadmapMatch[1]);
      return isRecord(parsed) ? parsed : null;
    }
  }
  return null;
}

function serializeBlueprintPatchContent(bp: StoryBlueprint): string {
  return JSON.stringify({
    genre: bp.genre,
    tone: bp.tone,
    filmStockPrompt: bp.filmStockPrompt ?? '',
    logline: bp.logline,
    openingHook3s: bp.openingHook3s,
    coreConflict: bp.coreConflict,
    midpointReversal: bp.midpointReversal,
    endingCliffhanger: bp.endingCliffhanger,
    directorNotes: bp.directorNotes,
    castDrafts: bp.castDrafts,
    locationDrafts: bp.locationDrafts,
    propDrafts: bp.propDrafts,
    beats: bp.beats.map((b) => ({
      ...b,
      linkedShotId: undefined,
      needsSync: undefined,
    })),
  });
}

function replaceRenamedEntities(text: string, replacements: ReadonlyArray<[string, string]>): string {
  let next = text;
  for (const [oldName, newName] of replacements) {
    if (!oldName || !newName || oldName === newName) continue;
    next = next.split(oldName).join(newName);
    const shortOld = oldName.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim();
    const shortNew = newName.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim();
    if (shortOld && shortNew && shortOld !== shortNew) {
      next = next.split(shortOld).join(shortNew);
    }
  }
  return next;
}

function cleanEntityShortName(name: string): string {
  return name.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim().toLowerCase();
}

function mergePartialCastDrafts(
  currentCast: readonly StoryCastDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): {
  merged: StoryCastDraft[];
  idRemap: Map<string, string>;
  replacements: Array<[string, string]>;
} {
  const merged: StoryCastDraft[] = currentCast.map((c) => ({
    ...c,
    wardrobeVariants: c.wardrobeVariants.map((v) => ({ ...v })),
  }));
  const idRemap = new Map<string, string>();
  const replacements: Array<[string, string]> = [];
  const usedExistingIds = new Set<string>();
  const patchRecords = rawPatchList.filter((item): item is Record<string, unknown> => isRecord(item));
  const canIndexReplaceFullCast =
    patchRecords.length === currentCast.length &&
    patchRecords.length > 0 &&
    patchRecords.every((p) => {
      const pid = asOptionalString(p.id);
      const pname = asOptionalString(p.name);
      return (
        (!pid || !currentCast.some((c) => c.id === pid)) &&
        (!pname ||
          !currentCast.some(
            (c) => c.name === pname || cleanEntityShortName(c.name) === cleanEntityShortName(pname),
          ))
      );
    });

  const toDeleteIds = new Set<string>();

  for (let patchIdx = 0; patchIdx < patchRecords.length; patchIdx += 1) {
    const raw = patchRecords[patchIdx]!;
    const rawId = asOptionalString(raw.id);
    const rawName = asOptionalString(raw.name);
    const isDelete = raw._delete === true || raw.removed === true || raw.delete === true;

    let matchIdx = -1;
    if (rawId) {
      matchIdx = merged.findIndex((c) => c.id === rawId);
    }
    if (matchIdx < 0 && rawName) {
      const short = cleanEntityShortName(rawName);
      matchIdx = merged.findIndex(
        (c) => !usedExistingIds.has(c.id) && (c.name === rawName || cleanEntityShortName(c.name) === short),
      );
    }
    if (matchIdx < 0 && canIndexReplaceFullCast && patchIdx < merged.length) {
      const candidate = merged[patchIdx];
      if (candidate && !usedExistingIds.has(candidate.id)) {
        matchIdx = patchIdx;
      }
    }

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      usedExistingIds.add(existing.id);
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }

      const nextId = rawId ?? existing.id;
      const nextName = rawName ?? existing.name;
      if (nextId !== existing.id) {
        idRemap.set(existing.id, nextId);
      }
      if (nextName !== existing.name) {
        replacements.push([existing.name, nextName]);
      }

      let nextVariants = existing.wardrobeVariants;
      if (Array.isArray(raw.wardrobeVariants) && raw.wardrobeVariants.length > 0) {
        const mergedVars = existing.wardrobeVariants.map((v) => ({ ...v }));
        for (let vIdx = 0; vIdx < raw.wardrobeVariants.length; vIdx += 1) {
          const rv = raw.wardrobeVariants[vIdx];
          if (!isRecord(rv)) continue;
          const rvId = asOptionalString(rv.id);
          const rvName = asOptionalString(rv.name);
          const vMatchIdx = mergedVars.findIndex(
            (ev) => (rvId && ev.id === rvId) || (rvName && ev.name === rvName),
          );
          if (vMatchIdx >= 0) {
            const ev = mergedVars[vMatchIdx]!;
            mergedVars[vMatchIdx] = {
              id: rvId ?? ev.id,
              name: rvName ?? ev.name,
              wardrobePrompt: asOptionalString(rv.wardrobePrompt) ?? ev.wardrobePrompt,
            };
          } else if (rvName || asOptionalString(rv.wardrobePrompt)) {
            mergedVars.push({
              id: rvId ?? `var_${nextId}_${mergedVars.length + 1}`,
              name: rvName ?? `造型 ${mergedVars.length + 1}`,
              wardrobePrompt: asOptionalString(rv.wardrobePrompt) ?? 'signature cinematic outfit',
            });
          }
        }
        nextVariants = mergedVars;
      }

      merged[matchIdx] = {
        ...existing,
        id: nextId,
        name: nextName,
        role: asOptionalString(raw.role) ?? existing.role,
        personalityAndArc: asOptionalString(raw.personalityAndArc) ?? existing.personalityAndArc,
        boneStructurePrompt: asOptionalString(raw.boneStructurePrompt) ?? existing.boneStructurePrompt,
        mannequinColor: asOptionalString(raw.mannequinColor) ?? existing.mannequinColor,
        heightCm:
          typeof raw.heightCm === 'number' && Number.isFinite(raw.heightCm)
            ? raw.heightCm
            : existing.heightCm,
        defaultVoice: asOptionalString(raw.defaultVoice) ?? existing.defaultVoice,
        wardrobeVariants: nextVariants,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { castDrafts: [raw] },
        projectId,
        episodeId,
      ).castDrafts[0];
      if (normalizedNew) {
        merged.push(normalizedNew);
      }
    }
  }

  return {
    merged: toDeleteIds.size > 0 ? merged.filter((c) => !toDeleteIds.has(c.id)) : merged,
    idRemap,
    replacements,
  };
}

function mergePartialLocationDrafts(
  currentLocs: readonly StoryLocationDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): {
  merged: StoryLocationDraft[];
  idRemap: Map<string, string>;
  replacements: Array<[string, string]>;
} {
  const merged: StoryLocationDraft[] = currentLocs.map((l) => ({ ...l }));
  const idRemap = new Map<string, string>();
  const replacements: Array<[string, string]> = [];
  const usedExistingIds = new Set<string>();
  const patchRecords = rawPatchList.filter((item): item is Record<string, unknown> => isRecord(item));
  const canIndexReplaceFull =
    patchRecords.length === currentLocs.length &&
    patchRecords.length > 0 &&
    patchRecords.every((p) => {
      const pid = asOptionalString(p.id);
      const pname = asOptionalString(p.name);
      return (!pid || !currentLocs.some((l) => l.id === pid)) && (!pname || !currentLocs.some((l) => l.name === pname));
    });
  const toDeleteIds = new Set<string>();

  for (let patchIdx = 0; patchIdx < patchRecords.length; patchIdx += 1) {
    const raw = patchRecords[patchIdx]!;
    const rawId = asOptionalString(raw.id);
    const rawName = asOptionalString(raw.name);
    const isDelete = raw._delete === true || raw.removed === true || raw.delete === true;

    let matchIdx = -1;
    if (rawId) matchIdx = merged.findIndex((l) => l.id === rawId);
    if (matchIdx < 0 && rawName) {
      matchIdx = merged.findIndex((l) => !usedExistingIds.has(l.id) && l.name === rawName);
    }
    if (matchIdx < 0 && canIndexReplaceFull && patchIdx < merged.length) {
      const cand = merged[patchIdx];
      if (cand && !usedExistingIds.has(cand.id)) matchIdx = patchIdx;
    }

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      usedExistingIds.add(existing.id);
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }
      const nextId = rawId ?? existing.id;
      const nextName = rawName ?? existing.name;
      if (nextId !== existing.id) idRemap.set(existing.id, nextId);
      if (nextName !== existing.name) replacements.push([existing.name, nextName]);
      merged[matchIdx] = {
        ...existing,
        id: nextId,
        name: nextName,
        roomPreset: isRoomPresetId(raw.roomPreset) ? raw.roomPreset : existing.roomPreset,
        lightingMood: asOptionalString(raw.lightingMood) ?? existing.lightingMood,
        compassNotes: asOptionalString(raw.compassNotes) ?? existing.compassNotes,
        dramaticFunction: asOptionalString(raw.dramaticFunction) ?? existing.dramaticFunction,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { locationDrafts: [raw] },
        projectId,
        episodeId,
      ).locationDrafts[0];
      if (normalizedNew) merged.push(normalizedNew);
    }
  }

  return {
    merged: toDeleteIds.size > 0 ? merged.filter((l) => !toDeleteIds.has(l.id)) : merged,
    idRemap,
    replacements,
  };
}

function mergePartialPropDrafts(
  currentProps: readonly StoryPropDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): StoryPropDraft[] {
  const merged: StoryPropDraft[] = currentProps.map((p) => ({ ...p }));
  const validCategories = new Set(['weapon', 'token', 'document', 'device', 'vehicle', 'other']);
  const toDeleteIds = new Set<string>();

  for (const item of rawPatchList) {
    if (!isRecord(item)) continue;
    const rawId = asOptionalString(item.id);
    const rawName = asOptionalString(item.name);
    const isDelete = item._delete === true || item.removed === true || item.delete === true;
    let matchIdx = -1;
    if (rawId) matchIdx = merged.findIndex((p) => p.id === rawId);
    if (matchIdx < 0 && rawName) matchIdx = merged.findIndex((p) => p.name === rawName);

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }
      const rawCat = asOptionalString(item.category);
      merged[matchIdx] = {
        ...existing,
        id: rawId ?? existing.id,
        name: rawName ?? existing.name,
        category:
          rawCat && validCategories.has(rawCat)
            ? (rawCat as StoryPropDraft['category'])
            : existing.category,
        anchorPrompt: asOptionalString(item.anchorPrompt) ?? existing.anchorPrompt,
        storySignificance: asOptionalString(item.storySignificance) ?? existing.storySignificance,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { propDrafts: [item] },
        projectId,
        episodeId,
      ).propDrafts[0];
      if (normalizedNew) merged.push(normalizedNew);
    }
  }

  return toDeleteIds.size > 0 ? merged.filter((p) => !toDeleteIds.has(p.id)) : merged;
}

export async function applyBlueprintPatchFromReply(params: {
  projectId: string;
  projectTitle: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  session: GeminiCoachSession;
  rawMarkdown: string;
  allowRoadmapFence?: boolean;
}): Promise<{
  rebuiltSteps: CoachStepNode[];
  overviewMarkdown: string;
  filmStockPrompt: string;
  genre: string;
  invalidatedCharacterIds: string[];
  invalidatedVariantKeys: string[];
  outlineOnly: boolean;
} | null> {
  const patchObj = extractBlueprintPatchFromMarkdown(
    params.rawMarkdown,
    Boolean(params.allowRoadmapFence),
  );
  if (!patchObj) return null;

  const hasCastPatch = Array.isArray(patchObj.castDrafts) && patchObj.castDrafts.length > 0;
  const hasLocPatch = Array.isArray(patchObj.locationDrafts) && patchObj.locationDrafts.length > 0;
  const hasPropPatch = Array.isArray(patchObj.propDrafts) && patchObj.propDrafts.length > 0;
  const hasBeatsPatch = Array.isArray(patchObj.beats) && patchObj.beats.length > 0;

  const hasPatchField =
    hasCastPatch ||
    hasLocPatch ||
    hasPropPatch ||
    hasBeatsPatch ||
    Boolean(asOptionalString(patchObj.logline)) ||
    Boolean(asOptionalString(patchObj.openingHook3s)) ||
    Boolean(asOptionalString(patchObj.coreConflict)) ||
    Boolean(asOptionalString(patchObj.midpointReversal)) ||
    Boolean(asOptionalString(patchObj.endingCliffhanger)) ||
    Boolean(asOptionalString(patchObj.directorNotes)) ||
    Boolean(asOptionalString(patchObj.filmStockPrompt)) ||
    Boolean(asOptionalString(patchObj.genre)) ||
    Boolean(asOptionalString(patchObj.tone));

  if (!hasPatchField) return null;

  const currentBlueprint = await getStoryBlueprint(params.projectId, params.episodeId);

  const castMerge = hasCastPatch
    ? mergePartialCastDrafts(
        currentBlueprint.castDrafts,
        patchObj.castDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : { merged: currentBlueprint.castDrafts, idRemap: new Map<string, string>(), replacements: [] };

  const locMerge = hasLocPatch
    ? mergePartialLocationDrafts(
        currentBlueprint.locationDrafts,
        patchObj.locationDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : { merged: currentBlueprint.locationDrafts, idRemap: new Map<string, string>(), replacements: [] };

  const mergedCastDrafts = castMerge.merged;
  const mergedLocationDrafts = locMerge.merged;
  const mergedPropDrafts = hasPropPatch
    ? mergePartialPropDrafts(
        currentBlueprint.propDrafts,
        patchObj.propDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : currentBlueprint.propDrafts;

  const replacements: Array<[string, string]> = [
    ...castMerge.replacements,
    ...locMerge.replacements,
  ].sort((a, b) => b[0].length - a[0].length);

  let mergedBeats: StoryBeatItem[];
  if (hasBeatsPatch) {
    mergedBeats = normalizeStoryBlueprint(
      {
        castDrafts: mergedCastDrafts,
        locationDrafts: mergedLocationDrafts,
        beats: patchObj.beats,
      },
      params.projectId,
      params.episodeId,
    ).beats;
  } else {
    mergedBeats = currentBlueprint.beats.map((b) => {
      const nextCharIds = b.characterDraftIds.map((cid) => castMerge.idRemap.get(cid) ?? cid);
      const nextLocId = locMerge.idRemap.get(b.locationDraftId) ?? b.locationDraftId;
      return {
        ...b,
        locationDraftId: nextLocId,
        characterDraftIds: nextCharIds,
        sceneTitle:
          replacements.length > 0
            ? replaceRenamedEntities(b.sceneTitle, replacements)
            : b.sceneTitle,
        speakerName:
          b.speakerName && replacements.length > 0
            ? replaceRenamedEntities(b.speakerName, replacements)
            : b.speakerName,
        narrativeText:
          replacements.length > 0
            ? replaceRenamedEntities(b.narrativeText, replacements)
            : b.narrativeText,
        blockingSuggestion:
          replacements.length > 0
            ? replaceRenamedEntities(b.blockingSuggestion, replacements)
            : b.blockingSuggestion,
      };
    });
  }

  const nextGenre = asOptionalString(patchObj.genre) ?? currentBlueprint.genre;
  const nextFilmStock =
    asOptionalString(patchObj.filmStockPrompt) ??
    currentBlueprint.filmStockPrompt ??
    params.session.filmStockPrompt;
  const hasFilmStockChange =
    Boolean(asOptionalString(patchObj.filmStockPrompt)) &&
    nextFilmStock !== (currentBlueprint.filmStockPrompt ?? params.session.filmStockPrompt);

  const maybeReplace = (fieldVal: unknown, currentVal: string): string => {
    const explicit = asOptionalString(fieldVal);
    if (explicit) return explicit;
    return replacements.length > 0
      ? replaceRenamedEntities(currentVal, replacements)
      : currentVal;
  };

  const mergedBlueprint = normalizeStoryBlueprint(
    {
      ...currentBlueprint,
      genre: nextGenre,
      tone: asOptionalString(patchObj.tone) ?? currentBlueprint.tone,
      filmStockPrompt: nextFilmStock,
      logline: maybeReplace(patchObj.logline, currentBlueprint.logline),
      openingHook3s: maybeReplace(patchObj.openingHook3s, currentBlueprint.openingHook3s),
      coreConflict: maybeReplace(patchObj.coreConflict, currentBlueprint.coreConflict),
      midpointReversal: maybeReplace(patchObj.midpointReversal, currentBlueprint.midpointReversal),
      endingCliffhanger: maybeReplace(patchObj.endingCliffhanger, currentBlueprint.endingCliffhanger),
      directorNotes: maybeReplace(patchObj.directorNotes, currentBlueprint.directorNotes),
      generatedBy: 'agent_co_director',
      castDrafts: mergedCastDrafts,
      locationDrafts: mergedLocationDrafts,
      propDrafts: mergedPropDrafts,
      beats: mergedBeats,
    },
    params.projectId,
    params.episodeId,
  );

  // Skip rebuilding coach steps when a repeated full roadmap introduces zero actual changes
  if (
    serializeBlueprintPatchContent(currentBlueprint) ===
    serializeBlueprintPatchContent(mergedBlueprint)
  ) {
    return null;
  }

  const savedBlueprint = await saveStoryBlueprint(params.projectId, mergedBlueprint, params.episodeId);
  const hasAssetChanges = hasCastPatch || hasLocPatch || hasPropPatch;
  const outlineOnly = !hasAssetChanges && !hasBeatsPatch && !hasFilmStockChange;

  let activeBlueprint = savedBlueprint;
  let activeBible: SeriesBible;
  let activeStoryboard: Storyboard;
  let invalidatedCharacterIds: string[] = [];
  let invalidatedVariantKeys: string[] = [];

  if (hasBeatsPatch) {
    const bibleMeta = await materializeBibleFromBlueprintWithMeta(params.projectId, savedBlueprint);
    invalidatedCharacterIds = bibleMeta.invalidatedCharacterIds;
    invalidatedVariantKeys = bibleMeta.invalidatedVariantKeys;
    const materialized = await advanceStoryPhase(params.projectId, {
      episodeId: params.episodeId,
      approvePhase: 'beats_blocking',
      blueprint: savedBlueprint,
    });
    activeBlueprint = materialized.blueprint;
    activeBible = materialized.bible;
    activeStoryboard = materialized.storyboard;
    geminiBridgeHub.broadcastServerWs({
      type: 'stage_layout:updated',
      projectId: params.projectId,
      episodeId: params.episodeId,
      sceneId: materialized.stageLayout.sceneId,
    });
  } else if (hasAssetChanges || hasFilmStockChange) {
    const bibleMeta = await materializeBibleFromBlueprintWithMeta(params.projectId, savedBlueprint);
    activeBible = bibleMeta.bible;
    invalidatedCharacterIds = bibleMeta.invalidatedCharacterIds;
    invalidatedVariantKeys = bibleMeta.invalidatedVariantKeys;

    // Update existing storyboard shots in-place without collapsing manual multi-scene layouts
    const sbChanged = await projectStore.updateStoryboard(
      params.projectId,
      params.episodeId,
      (board) => {
        let changed = false;
        for (const shot of board.shots) {
          if (castMerge.idRemap.size > 0) {
            const nextChars = shot.characterIds.map((cid) => castMerge.idRemap.get(cid) ?? cid);
            if (nextChars.join(',') !== shot.characterIds.join(',')) {
              shot.characterIds = nextChars;
              changed = true;
            }
          }
          if (shot.locationId && locMerge.idRemap.has(shot.locationId)) {
            shot.locationId = locMerge.idRemap.get(shot.locationId)!;
            changed = true;
          }
          if (replacements.length > 0) {
            const nextTitle = shot.title ? replaceRenamedEntities(shot.title, replacements) : shot.title;
            const nextSummary = replaceRenamedEntities(shot.actionSummary, replacements);
            const nextDialogue = replaceRenamedEntities(shot.dialogue, replacements);
            const nextVeo = replaceRenamedEntities(shot.veoPrompt, replacements);
            if (
              nextTitle !== shot.title ||
              nextSummary !== shot.actionSummary ||
              nextDialogue !== shot.dialogue ||
              nextVeo !== shot.veoPrompt
            ) {
              shot.title = nextTitle;
              shot.actionSummary = nextSummary;
              shot.dialogue = nextDialogue;
              shot.veoPrompt = nextVeo;
              changed = true;
            }
          }
        }
        return changed;
      },
    );
    activeStoryboard = await projectStore.getStoryboard(params.projectId, params.episodeId);

    // Update actor characterId/label in-place on existing stage layouts without moving actor positions
    if (castMerge.idRemap.size > 0 || replacements.length > 0) {
      const sceneIds = Array.from(
        new Set(activeStoryboard.scenes.length > 0 ? activeStoryboard.scenes.map((s) => s.id) : ['sc01']),
      );
      for (const scId of sceneIds) {
        const layout = await projectStore.getStageLayout(params.projectId, params.episodeId, scId);
        let layoutChanged = false;
        const nextActors = layout.actors.map((actor) => {
          const nextCid = castMerge.idRemap.get(actor.characterId) ?? actor.characterId;
          const nextLabel =
            replacements.length > 0 ? replaceRenamedEntities(actor.label, replacements) : actor.label;
          if (nextCid !== actor.characterId || nextLabel !== actor.label) {
            layoutChanged = true;
            return { ...actor, characterId: nextCid, label: nextLabel };
          }
          return actor;
        });
        if (layoutChanged) {
          await projectStore.saveStageLayout(params.projectId, params.episodeId, scId, {
            ...layout,
            actors: nextActors,
          });
          geminiBridgeHub.broadcastServerWs({
            type: 'stage_layout:updated',
            projectId: params.projectId,
            episodeId: params.episodeId,
            sceneId: scId,
          });
        }
      }
    }

    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: params.projectId,
    });
    if (sbChanged) {
      geminiBridgeHub.broadcastServerWs({
        type: 'storyboard:updated',
        projectId: params.projectId,
        episodeId: params.episodeId,
      });
    }
  } else {
    // Outline/text-only update: NEVER overwrite bible, storyboard, or stage_layout!
    activeBible = await projectStore.getBible(params.projectId);
    activeStoryboard = await projectStore.getStoryboard(params.projectId, params.episodeId);
  }

  const directorySpec =
    params.session.directorySpec.length > 0
      ? params.session.directorySpec
      : await ensureIndustrialDirectories(params.projectId);
  const colabDrivePath = await resolveExpectedColabDrivePath(params.projectId);

  const scaffoldSteps = buildTailoredStepsFromProductionAssets({
    projectId: params.projectId,
    episodeId: params.episodeId,
    aspectRatio: params.aspectRatio,
    fps: params.fps,
    filmStockPrompt: nextFilmStock,
    blueprint: activeBlueprint,
    bible: activeBible,
    storyboard: activeStoryboard,
    directorySpec,
    colabDrivePath,
  });

  const rawSteps =
    Array.isArray(patchObj.steps) && patchObj.steps.length > 0
      ? buildDynamicStepsFromRoadmapJson(patchObj.steps, scaffoldSteps)
      : scaffoldSteps;

  const rebuiltSteps = reconcileActionsWithMaterializedAssets(
    rawSteps,
    activeBible,
    activeStoryboard,
  );

  const spec = ASPECT_SPECS[params.aspectRatio];
  const overviewMarkdown = [
    `## 《${params.projectTitle}》 · StageCut 全链路制片总览`,
    ``,
    `> **全片规格锁死**：画幅 \`${params.aspectRatio}\` (${spec.width}×${spec.height}) · 帧率 \`${params.fps}fps\` · 胶片与影调 \`${nextFilmStock}\``,
    ``,
    `- **一句话故事核 (Logline)**：${activeBlueprint.logline}`,
    `- **黄金前 3 秒钩子**：${activeBlueprint.openingHook3s}`,
    `- **核心人物**：${activeBible.characters.map((c) => `${c.name}（${c.role ?? '主演'}）`).join('、')}`,
    `- **主拍摄空间**：${activeBible.locations.map((l) => l.name).join('、')}`,
  ].join('\n');

  geminiBridgeHub.broadcastServerWs({
    type: 'blueprint:updated',
    projectId: params.projectId,
    episodeId: params.episodeId,
  });
  if (hasBeatsPatch) {
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: params.projectId,
    });
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: params.projectId,
      episodeId: params.episodeId,
    });
  }

  return {
    rebuiltSteps,
    overviewMarkdown,
    filmStockPrompt: nextFilmStock,
    genre: nextGenre,
    invalidatedCharacterIds,
    invalidatedVariantKeys,
    outlineOnly,
  };
}
