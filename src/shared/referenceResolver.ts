import { resolveCharacterTarget, resolveShotTarget } from './entityMatcher';
import { STUDIO_DIRS } from './presets';
import type {
  CharacterAsset,
  CoachStepActionCard,
  SeriesBible,
  ShotItem,
  Storyboard,
} from './types';

export type ResolvedReferenceKind =
  | 'frame_a'
  | 'character_grid'
  | 'character_master'
  | 'location'
  | 'prop'
  | 'custom';

export interface ResolvedReferenceItem {
  path: string;
  kind: ResolvedReferenceKind;
  labelZh: string;
  labelEn: string;
  entityId?: string;
}

const ROLE_STOPWORDS = new Set([
  '主角',
  '女主',
  '男主',
  '反派',
  '配角',
  '真千金',
  '假千金',
  '对手',
  'lead',
  'protagonist',
  'antagonist',
  'character',
]);

const MULTI_ACTOR_CUES_RE =
  /双人|两人|二人|双方|同框|隔桌|对面|对视|相对而坐|互相|彼此|一分为二|分屏|左右两侧|\bboth\b|\btwo leads\b|\beach other\b|\bface to face\b/i;

export function isRasterImageRelPath(rel?: string): boolean {
  return Boolean(rel && /\.(png|jpe?g|webp)$/i.test(rel.trim()));
}

export function normalizeRelMediaPath(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

export function shortenAssetDisplayName(name: string, maxLen = 14): string {
  const cleaned = name.trim();
  if (!cleaned) return '';
  const zhInside = cleaned.match(/[（(]([^）)]+)[）)]/)?.[1]?.trim();
  const beforeParen = cleaned.replace(/[（(][^）)]*[）)]/g, '').trim();
  const primary = zhInside && /[\u4e00-\u9fa5]/.test(zhInside) && !ROLE_STOPWORDS.has(zhInside)
    ? zhInside
    : beforeParen || cleaned;
  return Array.from(primary).length > maxLen
    ? `${Array.from(primary).slice(0, maxLen - 1).join('')}…`
    : primary;
}

/**
 * Extracts distinctive Chinese and English name tokens from a character's display name,
 * e.g. `"Arthur Vance（亚瑟·万斯）"` -> `["arthur vance", "arthur", "vance", "亚瑟·万斯", "亚瑟", "万斯"]`.
 */
export function extractCharacterNameTokens(rawName: string): string[] {
  const tokens = new Set<string>();
  const addToken = (raw: string): void => {
    const cleaned = raw.trim().toLowerCase();
    if (!cleaned || ROLE_STOPWORDS.has(cleaned)) return;
    const hasCjk = /[\u4e00-\u9fa5]/.test(cleaned);
    if (hasCjk ? Array.from(cleaned).length >= 2 : cleaned.length >= 3) {
      tokens.add(cleaned);
    }
  };

  addToken(rawName);

  // Split outer vs parenthetical aliases
  const segments = rawName
    .split(/[（()）/\-|｜]/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    addToken(seg);
    // Split multi-part CJK middle-dot names ("亚瑟·万斯") or English space-separated names ("Arthur Vance")
    for (const part of seg.split(/[·•.\s]+/)) {
      addToken(part);
    }
  }

  return Array.from(tokens);
}

function textMentionsToken(haystackLower: string, token: string): boolean {
  if (!token) return false;
  if (/[\u4e00-\u9fa5]/.test(token)) {
    return haystackLower.includes(token);
  }
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(haystackLower);
}

export function inferBeatCharacterIds(params: {
  casts: ReadonlyArray<{ id: string; name: string }>;
  narrativeText: string;
  dialogue?: string;
  speakerName?: string;
  blockingSuggestion?: string;
  cameraPreset?: string;
  fallbackIds?: readonly string[];
}): string[] {
  const { casts, narrativeText, dialogue, speakerName, blockingSuggestion, cameraPreset, fallbackIds } =
    params;
  const fallback =
    fallbackIds && fallbackIds.length > 0
      ? [...fallbackIds]
      : casts.slice(0, 2).map((c) => c.id);
  if (casts.length <= 1) {
    return casts.map((c) => c.id);
  }

  const visualText = `${narrativeText ?? ''} ${blockingSuggestion ?? ''}`.toLowerCase();
  const fullText = `${visualText} ${dialogue ?? ''}`.toLowerCase();

  if (
    cameraPreset === 'ots_a' ||
    cameraPreset === 'ots_b' ||
    MULTI_ACTOR_CUES_RE.test(visualText)
  ) {
    return fallback;
  }

  const matchedIds = new Set<string>();
  for (const c of casts) {
    const tokens = extractCharacterNameTokens(c.name);
    if (tokens.some((tok) => textMentionsToken(visualText, tok))) {
      matchedIds.add(c.id);
    }
  }

  // If narrative didn't name anyone explicitly, check speakerName & dialogue
  if (matchedIds.size === 0) {
    if (speakerName?.trim()) {
      const spLower = speakerName.trim().toLowerCase();
      for (const c of casts) {
        const tokens = extractCharacterNameTokens(c.name);
        if (tokens.some((tok) => textMentionsToken(spLower, tok))) {
          matchedIds.add(c.id);
        }
      }
    }
    for (const c of casts) {
      const tokens = extractCharacterNameTokens(c.name);
      if (tokens.some((tok) => textMentionsToken(fullText, tok))) {
        matchedIds.add(c.id);
      }
    }
  }

  if (matchedIds.size === 0) {
    return fallback;
  }

  return casts.filter((c) => matchedIds.has(c.id)).map((c) => c.id);
}

export function resolveShotForAction(
  action: CoachStepActionCard,
  storyboard: Storyboard | null | undefined,
): ShotItem | null {
  if (!storyboard || storyboard.shots.length === 0) return null;
  if (
    action.targetRole &&
    action.targetRole !== 'shot_keyframe_a' &&
    action.targetRole !== 'shot_keyframe_b' &&
    action.kind !== 'flow_video'
  ) {
    return null;
  }
  return (
    resolveShotTarget(storyboard.shots, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
      allowFallbackWhenUnspecified: !action.targetEntityId,
    }) ?? null
  );
}

export function resolveActiveShotCharacters(
  shot: ShotItem | null,
  bible: SeriesBible,
): CharacterAsset[] {
  const scoped =
    shot && shot.characterIds.length > 0
      ? bible.characters.filter((c) => shot.characterIds.includes(c.id))
      : bible.characters;

  const baseList = scoped.length > 0 ? scoped : bible.characters;
  if (!shot || baseList.length <= 1) {
    return baseList;
  }

  // Over-the-shoulder shots inherently keep both actors in frame
  if (shot.cameraPreset === 'ots_a' || shot.cameraPreset === 'ots_b') {
    return baseList;
  }

  const visualText = `${shot.actionSummary ?? ''} ${shot.motionDescription ?? ''}`.toLowerCase();
  if (!visualText.trim() || MULTI_ACTOR_CUES_RE.test(visualText)) {
    return baseList;
  }

  // Only narrow down using distinctive tokens that are NOT contained inside another candidate's name
  // (e.g. `"阿杰"` is shared by both `"阿杰（年轻 · 26岁）"` and `"杀手阿杰（未来 · 36岁）"`, so it
  // must NEVER cause `"苍老阿杰"` to drop `char_lead_b`!).
  const loweredNames = baseList.map((ch) => ({
    id: ch.id,
    nameLower: ch.name.trim().toLowerCase(),
  }));
  const explicitlyNamed = baseList.filter((ch) => {
    const tokens = extractCharacterNameTokens(ch.name).filter(
      (tok) => !loweredNames.some((other) => other.id !== ch.id && other.nameLower.includes(tok)),
    );
    return tokens.some((tok) => textMentionsToken(visualText, tok));
  });

  if (explicitlyNamed.length > 0 && explicitlyNamed.length < baseList.length) {
    // Protect closeup_b: if camera explicitly frames actor B, never silently drop actor B
    // unless actor B itself was resolved.
    if (
      shot.cameraPreset === 'closeup_b' &&
      baseList[1] &&
      !explicitlyNamed.some((ch) => ch.id === baseList[1]!.id)
    ) {
      return baseList;
    }
    return explicitlyNamed;
  }

  return baseList;
}

function pickPreferredCharacterReference(
  ch: CharacterAsset,
  shot: ShotItem | null,
): ResolvedReferenceItem | null {
  const shortName = shortenAssetDisplayName(ch.name) || ch.id;
  const mappedVariantId = shot?.variantMap?.[ch.id];
  const mappedVariant = mappedVariantId
    ? ch.variants.find((v) => v.id === mappedVariantId)
    : undefined;

  const preferredGridVariant =
    (mappedVariant && isRasterImageRelPath(mappedVariant.gridImage2x2) ? mappedVariant : undefined) ??
    ch.variants.find((v) => isRasterImageRelPath(v.gridImage2x2));

  // Prefer the active 2x2 turnaround grid (locks both face + full-body + wardrobe in project aspect ratio)
  // rather than simultaneously crowding slots with both portrait master and 2x2 grid.
  if (preferredGridVariant && isRasterImageRelPath(preferredGridVariant.gridImage2x2)) {
    return {
      path: normalizeRelMediaPath(preferredGridVariant.gridImage2x2!),
      kind: 'character_grid',
      labelZh: `${shortName} · 四视图`,
      labelEn: `${shortName} · 2×2 Sheet`,
      entityId: ch.id,
    };
  }

  if (isRasterImageRelPath(ch.masterImage)) {
    return {
      path: normalizeRelMediaPath(ch.masterImage!),
      kind: 'character_master',
      labelZh: `${shortName} · 主定妆`,
      labelEn: `${shortName} · Master`,
      entityId: ch.id,
    };
  }

  return null;
}

export function resolveAutoReferenceItems(params: {
  action: CoachStepActionCard;
  bible: SeriesBible;
  storyboard?: Storyboard | null;
  maxCount?: number;
}): ResolvedReferenceItem[] {
  const { action, bible, storyboard, maxCount = 6 } = params;
  const items: ResolvedReferenceItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: ResolvedReferenceItem | null | undefined): void => {
    if (!item) return;
    const norm = normalizeRelMediaPath(item.path);
    if (!isRasterImageRelPath(norm) || seen.has(norm)) return;
    seen.add(norm);
    items.push({ ...item, path: norm });
  };

  const role = action.targetRole ?? 'general';
  const matchedShot =
    role === 'shot_keyframe_a' || role === 'shot_keyframe_b'
      ? resolveShotForAction(action, storyboard)
      : null;

  // Priority #1 for Frame B: active Frame A of the SAME shot (never dropped by maxCount)
  if (role === 'shot_keyframe_b' && matchedShot) {
    const activeA =
      matchedShot.keyframeACandidates.find((c) => c.id === matchedShot.activeKeyframeAId) ??
      matchedShot.keyframeACandidates[0];
    if (activeA && isRasterImageRelPath(activeA.path)) {
      const shotCode = `Shot${String(matchedShot.index).padStart(2, '0')}`;
      pushUnique({
        path: activeA.path,
        kind: 'frame_a',
        labelZh: `${shotCode} 首帧 A`,
        labelEn: `${shotCode} Frame A`,
        entityId: matchedShot.id,
      });
    }
  }

  // Explicit pinned references on the action card (excluding 3D blockouts handled by separate checkbox)
  for (const rawPath of action.referencePaths ?? []) {
    const norm = normalizeRelMediaPath(rawPath);
    if (
      isRasterImageRelPath(norm) &&
      !norm.includes('/blockouts/') &&
      !norm.startsWith(STUDIO_DIRS.blockouts)
    ) {
      const fileName = norm.split('/').pop() ?? norm;
      pushUnique({
        path: norm,
        kind: 'custom',
        labelZh: fileName,
        labelEn: fileName,
      });
    }
  }

  // Step 4: character 2x2 turnaround ONLY mounts that specific character's master portrait
  if (role === 'character_grid') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
    });
    if (ch && isRasterImageRelPath(ch.masterImage)) {
      const shortName = shortenAssetDisplayName(ch.name) || ch.id;
      pushUnique({
        path: ch.masterImage!,
        kind: 'character_master',
        labelZh: `${shortName} · 主定妆`,
        labelEn: `${shortName} · Master`,
        entityId: ch.id,
      });
    }
  }

  // Step 8: shot-scoped character grids/masters, shot location, and shot props
  if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
    const activeChars = resolveActiveShotCharacters(matchedShot, bible);
    for (const ch of activeChars) {
      pushUnique(pickPreferredCharacterReference(ch, matchedShot));
    }

    const activeLoc =
      (matchedShot?.locationId
        ? bible.locations.find((l) => l.id === matchedShot.locationId)
        : undefined) ?? bible.locations[0];
    if (activeLoc && isRasterImageRelPath(activeLoc.conceptImage)) {
      const shortLoc = shortenAssetDisplayName(activeLoc.name, 12) || activeLoc.id;
      pushUnique({
        path: activeLoc.conceptImage!,
        kind: 'location',
        labelZh: `${shortLoc} · 场景`,
        labelEn: `${shortLoc} · Set`,
        entityId: activeLoc.id,
      });
    }

    const activeProps =
      matchedShot && matchedShot.propIds.length > 0
        ? bible.props.filter((p) => matchedShot.propIds.includes(p.id))
        : matchedShot
          ? []
          : bible.props;
    for (const prop of activeProps) {
      if (isRasterImageRelPath(prop.referenceImage)) {
        const shortProp = shortenAssetDisplayName(prop.name, 12) || prop.id;
        pushUnique({
          path: prop.referenceImage!,
          kind: 'prop',
          labelZh: `${shortProp} · 道具`,
          labelEn: `${shortProp} · Prop`,
          entityId: prop.id,
        });
      }
    }
  }

  return items.slice(0, maxCount);
}

/**
 * Lists all ready raster master assets in the project (including Frame A when on Frame B),
 * so the UI can display friendly labels/thumbnails and let directors add/remove any master per shot.
 */
export function collectAllProjectMasterReferences(params: {
  bible: SeriesBible;
  storyboard?: Storyboard | null;
  action?: CoachStepActionCard;
}): ResolvedReferenceItem[] {
  const { bible, storyboard, action } = params;
  const items: ResolvedReferenceItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: ResolvedReferenceItem): void => {
    const norm = normalizeRelMediaPath(item.path);
    if (!isRasterImageRelPath(norm) || seen.has(norm)) return;
    seen.add(norm);
    items.push({ ...item, path: norm });
  };

  if (action && action.targetRole === 'shot_keyframe_b') {
    const matchedShot = resolveShotForAction(action, storyboard);
    const activeA =
      matchedShot?.keyframeACandidates.find((c) => c.id === matchedShot.activeKeyframeAId) ??
      matchedShot?.keyframeACandidates[0];
    if (matchedShot && activeA && isRasterImageRelPath(activeA.path)) {
      const shotCode = `Shot${String(matchedShot.index).padStart(2, '0')}`;
      pushUnique({
        path: activeA.path,
        kind: 'frame_a',
        labelZh: `${shotCode} 首帧 A`,
        labelEn: `${shotCode} Frame A`,
        entityId: matchedShot.id,
      });
    }
  }

  for (const ch of bible.characters) {
    const shortName = shortenAssetDisplayName(ch.name) || ch.id;
    for (const v of ch.variants) {
      if (isRasterImageRelPath(v.gridImage2x2)) {
        const vLabel = ch.variants.length > 1 ? `四视图(${shortenAssetDisplayName(v.name, 6)})` : '四视图';
        pushUnique({
          path: v.gridImage2x2!,
          kind: 'character_grid',
          labelZh: `${shortName} · ${vLabel}`,
          labelEn: `${shortName} · 2×2`,
          entityId: ch.id,
        });
      }
    }
    if (isRasterImageRelPath(ch.masterImage)) {
      pushUnique({
        path: ch.masterImage!,
        kind: 'character_master',
        labelZh: `${shortName} · 主定妆`,
        labelEn: `${shortName} · Master`,
        entityId: ch.id,
      });
    }
  }

  for (const loc of bible.locations) {
    if (isRasterImageRelPath(loc.conceptImage)) {
      const shortLoc = shortenAssetDisplayName(loc.name, 12) || loc.id;
      pushUnique({
        path: loc.conceptImage!,
        kind: 'location',
        labelZh: `${shortLoc} · 场景`,
        labelEn: `${shortLoc} · Set`,
        entityId: loc.id,
      });
    }
  }

  for (const prop of bible.props) {
    if (isRasterImageRelPath(prop.referenceImage)) {
      const shortProp = shortenAssetDisplayName(prop.name, 12) || prop.id;
      pushUnique({
        path: prop.referenceImage!,
        kind: 'prop',
        labelZh: `${shortProp} · 道具`,
        labelEn: `${shortProp} · Prop`,
        entityId: prop.id,
      });
    }
  }

  return items;
}
