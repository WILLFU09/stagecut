import type {
  CharacterAsset,
  LocationAsset,
  PropAsset,
  ShotItem,
} from './types';

export interface EntityMatchHints {
  targetEntityId?: string;
  actionId?: string;
  targetFileName?: string;
  title?: string;
  prompt?: string;
  fallbackIndex?: number;
  allowFallbackWhenUnspecified?: boolean;
}

export interface ShotMatchHints extends EntityMatchHints {
  shotId?: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractShortName(name: string): string {
  return (name.split(/[（(]/)[0] ?? name).trim();
}

const GENERIC_SLUG_TOKENS = new Set([
  'master',
  'grid',
  'shot',
  'env',
  'prop',
  'char',
  'cast',
  'loc',
  'default',
  'asset',
  'ref',
  'kf',
  'raw',
]);

function toEntityAsciiSlug(raw: string): string {
  return raw
    .replace(
      /^(?:char|cast|loc|prop|act_char_master|act_char_grid|act_loc_master|act_prop_master)_/i,
      '',
    )
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function fileStemMatchesToken(fileName: string, token: string): boolean {
  const cleanToken = token.trim().toLowerCase();
  if (cleanToken.length < 2 || GENERIC_SLUG_TOKENS.has(cleanToken)) return false;
  const base = fileName
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.[a-zA-Z0-9]+$/, '')
    .toLowerCase();
  if (!base) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(cleanToken)}(?:$|[^a-z0-9])`, 'i');
  return re.test(base);
}

function textMatchesEntityKey(haystackLower: string, rawKey: string): boolean {
  const keyLower = rawKey.trim().toLowerCase();
  if (!keyLower) return false;
  const hasCjk = /[\u4e00-\u9fa5]/.test(keyLower);
  if (hasCjk) {
    if (Array.from(keyLower).length < 2) return false;
    return haystackLower.includes(keyLower);
  }
  if (keyLower.length < 2) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(keyLower)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystackLower);
}

function matchByNamedEntity<T extends { id: string; name: string }>(
  entities: readonly T[],
  hints: EntityMatchHints,
  extraSlugs?: (entity: T) => readonly string[],
  unspecifiedFallbackPick?: (entities: readonly T[]) => T | undefined,
): T | undefined {
  if (entities.length === 0) return undefined;

  const explicitId = hints.targetEntityId?.trim();

  // Pass 1: Strict exact ID match — if the caller explicitly specified a targetEntityId,
  // NEVER penetrate into fuzzy Pass 2/3/4/5 and hijack another entity when that ID is missing.
  if (explicitId) {
    return entities.find((e) => e.id === explicitId);
  }

  // Pass 2: Embedded ID suffix inside canonical actionId (e.g. `act_char_master_char_lead_b`)
  const actionId = hints.actionId?.trim();
  if (actionId) {
    const byActionId = [...entities]
      .sort((a, b) => b.id.length - a.id.length)
      .find((e) => actionId === e.id || actionId.endsWith(`_${e.id}`));
    if (byActionId) return byActionId;
  }

  // Pass 3: Filename token match with boundary check (longest slug first so `lead_b` never collides with `lead`)
  const fileHint = hints.targetFileName?.trim();
  if (fileHint) {
    const tokenPairs: Array<{ entity: T; token: string }> = [];
    for (const entity of entities) {
      const candidates = new Set<string>([
        entity.id.toLowerCase(),
        toEntityAsciiSlug(entity.id),
        ...(extraSlugs ? extraSlugs(entity) : []),
      ]);
      for (const tok of candidates) {
        const cleaned = tok.trim().toLowerCase();
        if (cleaned.length >= 2 && !GENERIC_SLUG_TOKENS.has(cleaned)) {
          tokenPairs.push({ entity, token: cleaned });
        }
      }
    }
    tokenPairs.sort((a, b) => b.token.length - a.token.length);
    for (const pair of tokenPairs) {
      if (fileStemMatchesToken(fileHint, pair.token)) {
        return pair.entity;
      }
    }
  }

  // Pass 4: Title / prompt text matching — full name first, then short name sorted by descending length
  // so `"杀手阿杰"` (length 4) always beats `"阿杰"` (length 2), with ASCII word-boundary protection.
  const title = hints.title?.trim() ?? '';
  const searchTexts = [title, hints.prompt?.trim() ?? ''].filter((s) => s.length > 0);
  for (const haystack of searchTexts) {
    const haystackLower = haystack.toLowerCase();

    const fullNameMatches = entities
      .map((entity) => ({ entity, key: entity.name.trim().toLowerCase() }))
      .filter((entry) => textMatchesEntityKey(haystackLower, entry.key))
      .sort((a, b) => b.key.length - a.key.length);
    if (fullNameMatches[0]) {
      return fullNameMatches[0].entity;
    }

    const shortNameMatches = entities
      .map((entity) => ({ entity, key: extractShortName(entity.name).toLowerCase() }))
      .filter((entry) => textMatchesEntityKey(haystackLower, entry.key))
      .sort((a, b) => b.key.length - a.key.length);
    if (shortNameMatches[0]) {
      return shortNameMatches[0].entity;
    }
  }

  if (typeof hints.fallbackIndex === 'number' && Number.isFinite(hints.fallbackIndex)) {
    const idx = Math.abs(Math.trunc(hints.fallbackIndex)) % entities.length;
    return entities[idx];
  }

  if (hints.allowFallbackWhenUnspecified) {
    return unspecifiedFallbackPick ? unspecifiedFallbackPick(entities) : entities[0];
  }

  return undefined;
}

export function resolveCharacterTarget(
  characters: readonly CharacterAsset[],
  hints: EntityMatchHints,
  unspecifiedFallbackPick?: (entities: readonly CharacterAsset[]) => CharacterAsset | undefined,
): CharacterAsset | undefined {
  return matchByNamedEntity(characters, hints, undefined, unspecifiedFallbackPick);
}

export function resolveLocationTarget(
  locations: readonly LocationAsset[],
  hints: EntityMatchHints,
  unspecifiedFallbackPick?: (entities: readonly LocationAsset[]) => LocationAsset | undefined,
): LocationAsset | undefined {
  // Only expose roomPreset as a Pass 3 filename slug when it uniquely identifies a single location;
  // when multiple locations share the same roomPreset, defer to Pass 4 title matching.
  const presetCounts = new Map<string, number>();
  for (const loc of locations) {
    if (loc.roomPreset) {
      presetCounts.set(loc.roomPreset, (presetCounts.get(loc.roomPreset) ?? 0) + 1);
    }
  }
  return matchByNamedEntity(
    locations,
    hints,
    (loc) =>
      loc.roomPreset && presetCounts.get(loc.roomPreset) === 1
        ? [loc.roomPreset, toEntityAsciiSlug(loc.roomPreset)]
        : [],
    unspecifiedFallbackPick,
  );
}

export function resolvePropTarget(
  props: readonly PropAsset[],
  hints: EntityMatchHints,
  unspecifiedFallbackPick?: (entities: readonly PropAsset[]) => PropAsset | undefined,
): PropAsset | undefined {
  return matchByNamedEntity(props, hints, undefined, unspecifiedFallbackPick);
}

export function resolveShotTarget(
  shots: readonly ShotItem[],
  hints: ShotMatchHints,
): ShotItem | undefined {
  if (shots.length === 0) return undefined;

  const explicitId = hints.shotId?.trim() || hints.targetEntityId?.trim();

  // Pass 1: Strict exact shot ID match — never penetrate into Pass 2/3/4 and hijack another shot
  // when the caller explicitly requested a missing/deleted shotId.
  if (explicitId) {
    return shots.find((s) => s.id === explicitId);
  }

  // Pass 2: Canonical actionId suffix match (e.g. `act_kf_a_shot_03`)
  const actionId = hints.actionId?.trim();
  if (actionId) {
    const byActionId = [...shots]
      .sort((a, b) => b.id.length - a.id.length)
      .find((s) => actionId === s.id || actionId.endsWith(`_${s.id}`));
    if (byActionId) return byActionId;
  }

  // Pass 3: Parse shot number from filename / title (`KF_1999_Shot02_A.png`, `KF_Shot03_A.png`, `RAW_Shot03`).
  // Prefer explicit `shot<N>` token before `kf/raw<N>` so year numbers like `KF_1999_Shot02` extract `2`.
  // Prefer matching canonical shot ID (e.g. `shot_01`) before `shot.index` so timeline reordering never misroutes filenames.
  const probeText = `${hints.targetFileName ?? ''} ${hints.title ?? ''}`;
  const shotTokenMatch = probeText.match(/(?:^|[^a-z0-9])shot[_\s-]*0*(\d+)(?:$|[^a-z0-9])/i);
  const genericTokenMatch = shotTokenMatch
    ? null
    : probeText.match(/(?:^|[^a-z0-9])(?:kf|raw)[_\s-]*0*(\d+)(?:$|[^a-z0-9])/i);
  const numStr = shotTokenMatch?.[1] ?? genericTokenMatch?.[1];
  if (numStr) {
    const num = Number.parseInt(numStr, 10);
    if (Number.isFinite(num) && num > 0) {
      const byCanonicalId = shots.find((s) => {
        const idNumMatch = s.id.match(/(?:^|_)0*(\d+)$/);
        return idNumMatch?.[1] ? Number.parseInt(idNumMatch[1], 10) === num : false;
      });
      if (byCanonicalId) return byCanonicalId;

      const byIdx = shots.find((s) => s.index === num);
      if (byIdx) return byIdx;
    }
  }

  if (typeof hints.fallbackIndex === 'number' && Number.isFinite(hints.fallbackIndex)) {
    const idx = Math.abs(Math.trunc(hints.fallbackIndex)) % shots.length;
    return shots[idx];
  }

  if (hints.allowFallbackWhenUnspecified) {
    return shots[0];
  }

  return undefined;
}
