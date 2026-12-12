import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../src/shared/entityMatcher';
import type { CharacterAsset, LocationAsset, PropAsset, ShotItem } from '../src/shared/types';

const SAMPLE_CHARACTERS: CharacterAsset[] = [
  {
    id: 'char_lead_a',
    name: '阿杰（年轻 · 26岁）',
    boneStructurePrompt: '26yo East Asian man',
    mannequinColor: '#38bdf8',
    heightCm: 176,
    defaultVoice: 'zh-CN-YunxiNeural',
    variants: [
      {
        id: 'var_lead_a_default',
        name: '暴雨湿透飞行夹克态',
        wardrobePrompt: 'soaked charcoal bomber jacket',
        status: 'draft',
      },
    ],
  },
  {
    id: 'char_lead_b',
    name: '杀手阿杰（未来 · 36岁）',
    boneStructurePrompt: '36yo East Asian man',
    mannequinColor: '#f472b6',
    heightCm: 176,
    defaultVoice: 'zh-CN-YunjianNeural',
    variants: [
      {
        id: 'var_lead_b_default',
        name: '黑伞风衣压迫剪影态',
        wardrobePrompt: 'soaked matte black trench coat',
        status: 'draft',
      },
    ],
  },
];

const SAMPLE_LOCATIONS: LocationAsset[] = [
  {
    id: 'loc_alley',
    name: '暗巷',
    roomPreset: 'alleyway_corner',
    compassNotes: 'N brick wall',
    lightingMood: 'neon rain',
    environmentPrompt: 'wet alley',
    status: 'draft',
  },
  {
    id: 'loc_alley_booth',
    name: '霓虹暗巷电话亭',
    roomPreset: 'neon_cafe_booth',
    compassNotes: 'W glass booth',
    lightingMood: 'magenta tube',
    environmentPrompt: 'glass payphone booth',
    status: 'draft',
  },
];

const SAMPLE_PROPS: PropAsset[] = [
  {
    id: 'prop_phone',
    name: '电话',
    category: 'device',
    anchorPrompt: 'black phone',
    status: 'draft',
  },
  {
    id: 'prop_severed_handset',
    name: '断线公用电话听筒',
    category: 'device',
    anchorPrompt: 'severed black Bakelite handset',
    status: 'draft',
  },
];

const SAMPLE_SHOTS: ShotItem[] = [
  {
    id: 'shot_01',
    sceneId: 'sc01',
    index: 1,
    title: '第一幕 避雨',
    shotSize: 'MS',
    focalLengthMm: 35,
    cameraPreset: 'master',
    interpolationMode: 'start_end',
    durationSec: 4,
    characterIds: ['char_lead_a'],
    variantMap: {},
    locationId: 'loc_alley_booth',
    propIds: [],
    actionSummary: 'a',
    motionDescription: 'm',
    dialogue: '',
    veoPrompt: '',
    cameraRigA: { id: 'c1', name: 'A', preset: 'master', focalLengthMm: 35, position: [0, 1.5, 3], target: [0, 1.4, 0] },
    keyframeACandidates: [],
    keyframeBCandidates: [],
    videoCandidates: [],
    audioTracks: {},
    status: 'planned',
  },
  {
    id: 'shot_02',
    sceneId: 'sc01',
    index: 2,
    title: '第一幕 来电',
    shotSize: 'MCU',
    focalLengthMm: 50,
    cameraPreset: 'closeup_a',
    interpolationMode: 'start_end',
    durationSec: 4,
    characterIds: ['char_lead_a'],
    variantMap: {},
    locationId: 'loc_alley_booth',
    propIds: [],
    actionSummary: 'a2',
    motionDescription: 'm2',
    dialogue: '',
    veoPrompt: '',
    cameraRigA: { id: 'c2', name: 'A', preset: 'closeup_a', focalLengthMm: 50, position: [0, 1.5, 2], target: [0, 1.5, 0] },
    keyframeACandidates: [],
    keyframeBCandidates: [],
    videoCandidates: [],
    audioTracks: {},
    status: 'planned',
  },
];

test('exact targetEntityId for char_lead_b is never hijacked by char_lead_a short-name substring "阿杰"', () => {
  const matched = resolveCharacterTarget(SAMPLE_CHARACTERS, {
    targetEntityId: 'char_lead_b',
    actionId: 'act_char_master_char_lead_b',
    targetFileName: '02_角色与场景母版/演员角色/CHAR_lead_b_Master.png',
    title: '生成「杀手阿杰（未来 · 36岁）」骨相定妆母版图',
  });
  assert.equal(matched?.id, 'char_lead_b');
});

test('missing targetEntityId still resolves longer character name "杀手阿杰" over shorter "阿杰"', () => {
  const matched = resolveCharacterTarget(SAMPLE_CHARACTERS, {
    title: '生成「杀手阿杰（未来 · 36岁）」2×2 四态同构定妆表',
  });
  assert.equal(matched?.id, 'char_lead_b');

  const matchedYoung = resolveCharacterTarget(SAMPLE_CHARACTERS, {
    title: '生成「阿杰（年轻 · 26岁）」2×2 四态同构定妆表',
  });
  assert.equal(matchedYoung?.id, 'char_lead_a');
});

test('filename slug boundary match distinguishes CHAR_lead_b_2x2 from char_lead_a', () => {
  const matched = resolveCharacterTarget(SAMPLE_CHARACTERS, {
    targetFileName: '02_角色与场景母版/演员角色/CHAR_lead_b_2x2.png',
    title: '生成角色四视图',
  });
  assert.equal(matched?.id, 'char_lead_b');
});

test('unknown explicit targetEntityId never silently falls back to characters[0]', () => {
  const matched = resolveCharacterTarget(SAMPLE_CHARACTERS, {
    targetEntityId: 'char_deleted_npc',
    allowFallbackWhenUnspecified: true,
  });
  assert.equal(matched, undefined);
});

test('location and prop match prefer longer specific names and exact IDs', () => {
  const loc = resolveLocationTarget(SAMPLE_LOCATIONS, {
    title: '生成「霓虹暗巷电话亭」空景母版',
  });
  assert.equal(loc?.id, 'loc_alley_booth');

  const prop = resolvePropTarget(SAMPLE_PROPS, {
    title: '生成「断线公用电话听筒」微距参考图',
  });
  assert.equal(prop?.id, 'prop_severed_handset');
});

test('shot resolver never silently overwrites shot_01 when explicit shotId is missing', () => {
  assert.equal(
    resolveShotTarget(SAMPLE_SHOTS, { shotId: 'shot_99', allowFallbackWhenUnspecified: true }),
    undefined,
  );
  assert.equal(
    resolveShotTarget(SAMPLE_SHOTS, { targetFileName: '04_同构首尾关键帧/KF_Shot02_A.png' })?.id,
    'shot_02',
  );
});

test('unknown explicit targetEntityId or shotId hard-stops before fuzzy Pass 2/3/4', () => {
  const onlyLeadA = [SAMPLE_CHARACTERS[0]!];
  assert.equal(
    resolveCharacterTarget(onlyLeadA, {
      targetEntityId: 'char_lead_b',
      actionId: 'act_char_master_char_lead_b',
      targetFileName: 'CHAR_lead_a_Master_orig.png',
      title: '生成「杀手阿杰（未来 · 36岁）」定妆母版',
    }),
    undefined,
  );

  assert.equal(
    resolveShotTarget(SAMPLE_SHOTS, {
      shotId: 'shot_01_deleted',
      targetFileName: 'KF_Shot01_A.png',
      title: '第一幕 避雨',
    }),
    undefined,
  );
});

test('Pass 3 handles year-prefixed shot filenames and post-reorder canonical IDs', () => {
  assert.equal(
    resolveShotTarget(SAMPLE_SHOTS, {
      targetFileName: '05_重打光关键帧/KF_1999_Shot02_A.png',
      allowFallbackWhenUnspecified: true,
    })?.id,
    'shot_02',
  );

  const reorderedShots: ShotItem[] = [
    { ...SAMPLE_SHOTS[1]!, id: 'shot_03', index: 1 },
    { ...SAMPLE_SHOTS[0]!, id: 'shot_01', index: 2 },
    { ...SAMPLE_SHOTS[1]!, id: 'shot_02', index: 3 },
  ];
  assert.equal(
    resolveShotTarget(reorderedShots, {
      targetFileName: '05_重打光关键帧/KF_Shot01_A.png',
    })?.id,
    'shot_01',
  );
});

test('Pass 4 enforces ASCII word boundaries and shared roomPreset defers to title', () => {
  const chars: CharacterAsset[] = [
    { ...SAMPLE_CHARACTERS[0]!, id: 'c_lin', name: 'Lin' },
    { ...SAMPLE_CHARACTERS[0]!, id: 'c_k', name: 'K' },
    { ...SAMPLE_CHARACTERS[0]!, id: 'c_su', name: '苏晚（女主 · 24岁）' },
  ];
  assert.equal(
    resolveCharacterTarget(chars, {
      prompt: '苏晚 wearing dark coat, clean hairline, Kodak Vision3 500T',
    })?.id,
    'c_su',
  );

  const sharedPresetLocs: LocationAsset[] = [
    { ...SAMPLE_LOCATIONS[0]!, id: 'loc_01', name: '雨夜暗巷', roomPreset: 'alleyway_corner' },
    { ...SAMPLE_LOCATIONS[0]!, id: 'loc_02', name: '老旧货铺后门', roomPreset: 'alleyway_corner' },
  ];
  assert.equal(
    resolveLocationTarget(sharedPresetLocs, {
      targetFileName: '02_角色与场景母版/拍摄场地/ENV_alleyway_corner_Master.png',
      title: '生成「老旧货铺后门」方位锁定场景母版',
    })?.id,
    'loc_02',
  );
});
