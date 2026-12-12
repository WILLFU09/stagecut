import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectAllProjectMasterReferences,
  inferBeatCharacterIds,
  resolveAutoReferenceItems,
  resolveShotForAction,
} from '../src/shared/referenceResolver';
import {
  normalizeBible,
  SCHEMA_VERSION,
  type CoachStepActionCard,
  type SeriesBible,
  type Storyboard,
} from '../src/shared/types';

function makeFixtureBible(): SeriesBible {
  return {
    schemaVersion: SCHEMA_VERSION,
    characters: [
      {
        id: 'char_lead_a',
        name: 'Arthur Vance（亚瑟·万斯）',
        role: '视觉审查员',
        boneStructurePrompt: '32yo Caucasian male',
        mannequinColor: '#38bdf8',
        heightCm: 183,
        defaultVoice: 'en-US-GuyNeural',
        masterImage: '02_角色与场景母版/演员角色/arthur_master_9x16.webp',
        variants: [
          {
            id: 'var_lead_a_default',
            name: '灰阶审查制服常态',
            wardrobePrompt: 'grey censor uniform',
            gridImage2x2: '02_角色与场景母版/演员角色/arthur_default_2x2.webp',
            status: 'ready',
          },
          {
            id: 'var_lead_a_climax',
            name: '摘镜高潮态',
            wardrobePrompt: 'goggles removed',
            gridImage2x2: '02_角色与场景母版/演员角色/arthur_climax_2x2.webp',
            status: 'ready',
          },
        ],
      },
      {
        id: 'char_lead_b',
        name: 'Viktor Sterling（维克多·斯特林）',
        role: '最高执政官',
        boneStructurePrompt: '56yo Caucasian male silver hair',
        mannequinColor: '#f472b6',
        heightCm: 186,
        defaultVoice: 'zh-CN-YunjianNeural',
        masterImage: '02_角色与场景母版/演员角色/viktor_master.webp',
        variants: [
          {
            id: 'var_lead_b_default',
            name: '纯白执政大衣',
            wardrobePrompt: 'white coat',
            gridImage2x2: '02_角色与场景母版/演员角色/viktor_default_2x2.webp',
            status: 'ready',
          },
        ],
      },
    ],
    locations: [
      {
        id: 'loc_hall',
        name: '灰阶审查监控大厅',
        roomPreset: 'interrogation_room',
        compassNotes: 'North mirror',
        lightingMood: 'cold white',
        conceptImage: '02_角色与场景母版/拍摄场地/hall_master.webp',
        status: 'ready',
      },
      {
        id: 'loc_corridor',
        name: '地下穹顶长廊',
        roomPreset: 'alleyway_corner',
        compassNotes: 'West arch',
        lightingMood: 'dim steel',
        conceptImage: '02_角色与场景母版/拍摄场地/corridor_master.webp',
        status: 'ready',
      },
    ],
    props: [
      {
        id: 'prop_goggles',
        name: '裂纹灰阶护目镜',
        category: 'device',
        anchorPrompt: 'cracked silver goggles',
        referenceImage: '02_角色与场景母版/关键道具/goggles_ref.webp',
        status: 'ready',
      },
      {
        id: 'prop_dagger',
        name: '无关备用道具',
        category: 'weapon',
        anchorPrompt: 'steel blade',
        referenceImage: '02_角色与场景母版/关键道具/dagger_ref.webp',
        status: 'ready',
      },
    ],
  };
}

function makeFixtureStoryboard(): Storyboard {
  return {
    schemaVersion: SCHEMA_VERSION,
    episodeId: 'ep01',
    title: '视觉平权法案',
    scenes: [
      {
        id: 'sc01',
        index: 1,
        title: '第一场',
        locationId: 'loc_hall',
        timeOfDay: '夜',
        summary: '开篇',
      },
    ],
    shots: [
      {
        id: 'shot_01',
        sceneId: 'sc01',
        index: 1,
        title: 'Shot 01 独角戏',
        shotSize: 'WS',
        focalLengthMm: 35,
        cameraPreset: 'master',
        interpolationMode: 'single',
        durationSec: 4,
        // Even if storyboard still listed both leads, narrative clearly only has Arthur
        characterIds: ['char_lead_a', 'char_lead_b'],
        variantMap: {
          char_lead_a: 'var_lead_a_default',
          char_lead_b: 'var_lead_b_default',
        },
        locationId: 'loc_hall',
        propIds: ['prop_goggles'],
        actionSummary: '全黑白审查大厅内，Arthur Vance 戴着裂纹护目镜独自站在控制台前抹除异常色彩。',
        motionDescription: '35mm slow push-in toward Arthur at console',
        speakerCharacterId: 'char_lead_a',
        dialogue: '全区恢复绝对灰阶。',
        veoPrompt: '35mm WS',
        cameraRigA: {
          id: 'cam_1',
          name: 'Master',
          preset: 'master',
          focalLengthMm: 35,
          position: [0, 1.5, 3],
          target: [0, 1.4, 0],
        },
        keyframeACandidates: [],
        keyframeBCandidates: [],
        videoCandidates: [],
        audioTracks: { ambienceGainDb: -6 },
        status: 'planned',
      },
      {
        id: 'shot_05',
        sceneId: 'sc01',
        index: 5,
        title: 'Shot 05 高潮双人对峙',
        shotSize: 'MS',
        focalLengthMm: 35,
        cameraPreset: 'master',
        interpolationMode: 'start_end',
        durationSec: 5,
        characterIds: ['char_lead_a', 'char_lead_b'],
        variantMap: {
          char_lead_a: 'var_lead_a_climax',
          char_lead_b: 'var_lead_b_default',
        },
        locationId: 'loc_hall',
        propIds: ['prop_goggles'],
        actionSummary: 'Arthur 扯下护目镜直视 Viktor 的胸口猩红衬里。',
        motionDescription: '35mm lateral move across Arthur and Viktor',
        speakerCharacterId: 'char_lead_a',
        dialogue: '你的心脏下面全是红色。',
        veoPrompt: '35mm MS',
        cameraRigA: {
          id: 'cam_5',
          name: 'Master',
          preset: 'master',
          focalLengthMm: 35,
          position: [0, 1.5, 3],
          target: [0, 1.4, 0],
        },
        keyframeACandidates: [
          {
            id: 'kf_a_5',
            path: '04_同构首尾关键帧/KF_Shot05_A.webp',
            source: 'flow',
            createdAt: new Date().toISOString(),
          },
        ],
        activeKeyframeAId: 'kf_a_5',
        keyframeBCandidates: [],
        videoCandidates: [],
        audioTracks: { ambienceGainDb: -6 },
        status: 'keyframe_ready',
      },
    ],
  };
}

test('resolveAutoReferenceItems scopes by shot characters, active variant 2x2 (no redundant portrait), shot location & props', () => {
  const bible = makeFixtureBible();
  const storyboard = makeFixtureStoryboard();

  const shot1Action: CoachStepActionCard = {
    id: 'act_kf_a_shot_01',
    kind: 'gemini_image',
    title: '生成 Shot01 起幅首帧',
    targetRole: 'shot_keyframe_a',
    targetEntityId: 'shot_01',
    promptOrCode: 'Shot 01 prompt',
    status: 'idle',
  };

  const refs1 = resolveAutoReferenceItems({ action: shot1Action, bible, storyboard });
  const paths1 = refs1.map((r) => r.path);

  assert.deepEqual(paths1, [
    '02_角色与场景母版/演员角色/arthur_default_2x2.webp',
    '02_角色与场景母版/拍摄场地/hall_master.webp',
    '02_角色与场景母版/关键道具/goggles_ref.webp',
  ]);
  assert.equal(paths1.includes('02_角色与场景母版/演员角色/arthur_master_9x16.webp'), false);
  assert.equal(paths1.includes('02_角色与场景母版/演员角色/viktor_default_2x2.webp'), false);
  assert.equal(paths1.includes('02_角色与场景母版/拍摄场地/corridor_master.webp'), false);
  assert.equal(paths1.includes('02_角色与场景母版/关键道具/dagger_ref.webp'), false);
});

test('resolveAutoReferenceItems prioritizes active Frame A at index 0 for Frame B and respects climax variantMap', () => {
  const bible = makeFixtureBible();
  const storyboard = makeFixtureStoryboard();

  const shot5BAction: CoachStepActionCard = {
    id: 'act_kf_b_shot_05',
    kind: 'gemini_image',
    title: '生成 Shot05 落幅尾帧',
    targetRole: 'shot_keyframe_b',
    targetEntityId: 'shot_05',
    promptOrCode: 'Shot 05 Frame B prompt',
    status: 'idle',
  };

  const refs5B = resolveAutoReferenceItems({ action: shot5BAction, bible, storyboard });
  const paths5B = refs5B.map((r) => r.path);

  assert.equal(
    paths5B[0],
    '04_同构首尾关键帧/KF_Shot05_A.webp',
    'Frame A must ALWAYS be slot #1 for Frame B and never dropped by maxCount',
  );
  assert.equal(
    paths5B.includes('02_角色与场景母版/演员角色/arthur_climax_2x2.webp'),
    true,
    'Shot 05 must pick Arthur climax variant from variantMap',
  );
  assert.equal(
    paths5B.includes('02_角色与场景母版/演员角色/arthur_default_2x2.webp'),
    false,
    'Shot 05 must not simultaneously attach conflicting default wardrobe grid',
  );
  assert.equal(
    paths5B.includes('02_角色与场景母版/演员角色/viktor_default_2x2.webp'),
    true,
    'Two-character confrontation shot must attach Viktor 2x2 grid',
  );

  // Also verify collectAllProjectMasterReferences surfaces portrait masters for manual opt-in
  const allMasters = collectAllProjectMasterReferences({ bible, storyboard, action: shot5BAction });
  assert.ok(allMasters.some((m) => m.path === '02_角色与场景母版/演员角色/arthur_master_9x16.webp'));
  assert.equal(allMasters[0]?.kind, 'frame_a');
});

test('resolveAutoReferenceItems isolates character_grid and character_master from cross-character pollution', () => {
  const bible = makeFixtureBible();
  const storyboard = makeFixtureStoryboard();

  const gridB = resolveAutoReferenceItems({
    action: {
      id: 'act_grid_b',
      kind: 'gemini_image',
      title: 'Viktor 2x2',
      targetRole: 'character_grid',
      targetEntityId: 'char_lead_b',
      promptOrCode: 'Viktor 2x2',
      status: 'idle',
    },
    bible,
    storyboard,
  });
  assert.deepEqual(
    gridB.map((r) => r.path),
    ['02_角色与场景母版/演员角色/viktor_master.webp'],
  );

  const masterB = resolveAutoReferenceItems({
    action: {
      id: 'act_master_b',
      kind: 'gemini_image',
      title: 'Viktor Master',
      targetRole: 'character_master',
      targetEntityId: 'char_lead_b',
      promptOrCode: 'Viktor Master',
      status: 'idle',
    },
    bible,
    storyboard,
  });
  assert.deepEqual(masterB, []);
});

test('inferBeatCharacterIds narrows solo beats while keeping two-character and OTS beats intact', () => {
  const casts = [
    { id: 'char_lead_a', name: 'Arthur Vance（亚瑟·万斯）' },
    { id: 'char_lead_b', name: 'Viktor Sterling（维克多·斯特林）' },
  ];

  assert.deepEqual(
    inferBeatCharacterIds({
      casts,
      narrativeText: '全黑白审查大厅内，Arthur Vance 站在控制台前抹除异常黄花。',
      speakerName: 'Arthur Vance（亚瑟·万斯）',
      cameraPreset: 'master',
    }),
    ['char_lead_a'],
  );

  assert.deepEqual(
    inferBeatCharacterIds({
      casts,
      narrativeText: 'Viktor 撑桌逼近，冷笑着凝视桌面。',
      speakerName: 'Viktor Sterling（维克多·斯特林）',
      cameraPreset: 'ots_b',
    }),
    ['char_lead_a', 'char_lead_b'],
  );

  assert.deepEqual(
    inferBeatCharacterIds({
      casts,
      narrativeText: 'Arthur 扯下护目镜直视 Viktor 的胸口。',
      cameraPreset: 'master',
    }),
    ['char_lead_a', 'char_lead_b'],
  );
});

test('shared-base-name characters (阿杰 vs 杀手阿杰) keep char_lead_b on dual & closeup_b shots, and normalizeBible ignores .svg placeholders', () => {
  const bible = normalizeBible({
    characters: [
      {
        id: 'char_lead_a',
        name: '阿杰（年轻 · 26岁）',
        variants: [
          {
            id: 'v_a',
            name: '默认',
            wardrobePrompt: 'bomber jacket',
            gridImage2x2: '02_角色与场景母版/演员角色/char_lead_a_2x2.svg',
            status: 'draft',
          },
        ],
      },
      {
        id: 'char_lead_b',
        name: '杀手阿杰（未来 · 36岁）',
        masterImage: '02_角色与场景母版/演员角色/CHAR_lead_b_Master.webp',
        variants: [
          {
            id: 'v_b',
            name: '默认',
            wardrobePrompt: 'black trench coat',
            gridImage2x2: '02_角色与场景母版/演员角色/CHAR_lead_b_2x2.webp',
            status: 'ready',
          },
        ],
      },
    ],
    locations: [],
    props: [],
  });

  // SVG placeholder must NOT revert draft status to ready
  assert.equal(bible.characters[0]?.variants[0]?.status, 'draft');
  assert.equal(bible.characters[1]?.variants[0]?.status, 'ready');

  const sb = makeFixtureStoryboard();
  sb.shots = [
    {
      ...sb.shots[0]!,
      id: 'shot_07',
      cameraPreset: 'master',
      characterIds: ['char_lead_a', 'char_lead_b'],
      actionSummary: '玻璃门居画幅正中将时空一分为二：左侧亭内年轻阿杰坠入青蓝暗影僵立，右侧黑伞逼近。',
      motionDescription: '双人对峙',
    },
    {
      ...sb.shots[0]!,
      id: 'shot_08',
      index: 2,
      cameraPreset: 'closeup_b',
      characterIds: ['char_lead_a', 'char_lead_b'],
      actionSummary: '85mm 极近景急速推近枪口击锤与苍老阿杰泪光闪烁的瞳孔。',
      motionDescription: '极近景推近',
    },
  ];

  for (const sid of ['shot_07', 'shot_08']) {
    const refs = resolveAutoReferenceItems({
      action: {
        id: `act_kf_a_${sid}`,
        kind: 'flow_image',
        title: sid,
        targetRole: 'shot_keyframe_a',
        targetEntityId: sid,
        promptOrCode: '',
        status: 'idle',
      },
      bible,
      storyboard: sb,
      maxCount: 6,
    });
    assert.ok(
      refs.some((r) => r.entityId === 'char_lead_b'),
      `${sid} must retain char_lead_b reference instead of returning 0 character refs`,
    );
  }

  // Non-shot role must never leak shots[0] via resolveShotForAction
  const leaked = resolveShotForAction(
    {
      id: 'act_custom_char',
      kind: 'flow_image',
      title: '生成角色定妆',
      targetRole: 'character_master',
      promptOrCode: '',
      status: 'idle',
    },
    sb,
  );
  assert.equal(leaked, null);
});
