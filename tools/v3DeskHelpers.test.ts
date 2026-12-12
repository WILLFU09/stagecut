import assert from 'node:assert/strict';
import test from 'node:test';
import {
  areLeasePayloadsEqual,
  buildActiveSlotLeasePayload,
  deriveProducerGates,
  formatDailiesReviewBadge,
  formatV3ApiError,
  pickRecommendedCandidate,
  resolveDailiesReviewTargetFromLease,
} from '../src/client/components/v3/v3Helpers';
import {
  SCHEMA_VERSION,
  type CharacterAsset,
  type LocationAsset,
  type MediaCandidate,
  type SeriesBible,
  type ShotItem,
  type Storyboard,
  type VideoCandidate,
} from '../src/shared/types';

function makeChar(id: string, overrides: Partial<CharacterAsset> = {}): CharacterAsset {
  return {
    id,
    name: `角色 ${id}`,
    role: '主角',
    boneStructurePrompt: 'sharp jawline',
    mannequinColor: '#38bdf8',
    heightCm: 178,
    defaultVoice: 'zh-CN-YunxiNeural',
    masterImage: `02_角色与场景母版/${id}_master.png`,
    variants: [
      {
        id: 'v1',
        name: '常服',
        wardrobePrompt: 'black leather jacket',
        gridImage2x2: `02_角色与场景母版/${id}_v1_2x2.png`,
        status: 'ready',
      },
    ],
    ...overrides,
  };
}

function makeLoc(id: string, overrides: Partial<LocationAsset> = {}): LocationAsset {
  return {
    id,
    name: `场景 ${id}`,
    roomPreset: 'alleyway_corner',
    compassNotes: 'N: phone booth',
    lightingMood: 'neon rain noir',
    conceptImage: `02_角色与场景母版/${id}_concept.png`,
    status: 'ready',
    ...overrides,
  };
}

function makeKf(id: string, overrides: Partial<MediaCandidate> = {}): MediaCandidate {
  return {
    id,
    path: `04_同构首尾关键帧/${id}.png`,
    source: 'flow',
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  };
}

function makeShot(id: string, index: number, overrides: Partial<ShotItem> = {}): ShotItem {
  return {
    id,
    sceneId: 'sc01',
    index,
    title: `镜头 ${index}`,
    shotSize: 'MCU',
    focalLengthMm: 85,
    cameraPreset: 'ots_a',
    interpolationMode: 'start_end',
    durationSec: 3.5,
    characterIds: ['c1'],
    variantMap: { c1: 'v1' },
    locationId: 'l1',
    propIds: [],
    actionSummary: '雨中接电话',
    motionDescription: '微微抬头',
    dialogue: '喂？是我。',
    veoPrompt: '85mm MCU',
    cameraRigA: {
      id: 'cam_a',
      name: 'OTS-A',
      preset: 'ots_a',
      focalLengthMm: 85,
      position: [0, 1.5, 3],
      target: [0, 1.5, 0],
    },
    keyframeACandidates: [makeKf(`${id}_a`)],
    keyframeBCandidates: [],
    activeKeyframeAId: `${id}_a`,
    videoCandidates: [],
    audioTracks: {
      dialogueTtsPath: `06_配音与环境音效/${id}_tts.wav`,
      dialogueDurationSec: 2.1,
    },
    ...overrides,
  };
}

function makeBible(characters: CharacterAsset[], locations: LocationAsset[]): SeriesBible {
  return {
    schemaVersion: SCHEMA_VERSION,
    characters,
    locations,
    props: [],
  };
}

function makeStoryboard(shots: ShotItem[]): Storyboard {
  return {
    schemaVersion: SCHEMA_VERSION,
    episodeId: 'ep01',
    title: 'EP01',
    scenes: [
      {
        id: 'sc01',
        index: 1,
        title: '雨夜电话亭',
        locationId: 'l1',
        timeOfDay: 'night',
        summary: '开场电话',
      },
    ],
    shots,
  };
}

test('deriveProducerGates reports all gates incomplete on empty project and recommends gate1', () => {
  const res = deriveProducerGates(makeBible([], []), makeStoryboard([]));
  assert.equal(res.gate1.done, false);
  assert.equal(res.gate2.done, false);
  assert.equal(res.gate3.done, false);
  assert.equal(res.recommendedGate, 'gate1_cast_sets');
});

test('deriveProducerGates passes gate1 when lead cast has master+2x2 and locations have concept (ignoring supporting cast)', () => {
  const bible = makeBible(
    [
      makeChar('lead1', { role: '主角' }),
      makeChar('extra1', { role: '路人配角', masterImage: undefined, variants: [] }),
    ],
    [makeLoc('loc1')],
  );
  const sb = makeStoryboard([
    makeShot('sh01', 1, { keyframeACandidates: [], audioTracks: {} }),
  ]);
  const res = deriveProducerGates(bible, sb);
  assert.equal(res.gate1.done, true);
  assert.equal(res.gate2.done, false);
  assert.equal(res.recommendedGate, 'gate2_animatic');
});

test('deriveProducerGates requires 2x2 grid AND location concept for gate1', () => {
  const missing2x2 = makeBible(
    [makeChar('lead1', { variants: [{ id: 'v1', name: '常服', wardrobePrompt: 'x', status: 'draft' }] })],
    [makeLoc('loc1')],
  );
  assert.equal(deriveProducerGates(missing2x2, makeStoryboard([])).gate1.done, false);

  const missingLoc = makeBible([makeChar('lead1')], [makeLoc('loc1', { conceptImage: undefined })]);
  assert.equal(deriveProducerGates(missingLoc, makeStoryboard([])).gate1.done, false);
});

test('deriveProducerGates passes gate2 when every shot has keyframe A and dialogue duration locked (silent shots allowed without TTS)', () => {
  const bible = makeBible([makeChar('lead1')], [makeLoc('loc1')]);
  const sb = makeStoryboard([
    makeShot('sh01', 1),
    makeShot('sh02', 2, { dialogue: '', audioTracks: {}, durationSec: 2.8 }),
  ]);
  const res = deriveProducerGates(bible, sb);
  assert.equal(res.gate1.done, true);
  assert.equal(res.gate2.done, true);
  assert.equal(res.gate3.done, false);
  assert.equal(res.recommendedGate, 'gate3_dailies');

  // Spoken shot without TTS/dialogueDurationSec must hold gate2 back
  const unlockedSb = makeStoryboard([
    makeShot('sh01', 1, { dialogue: '这句还没配音', audioTracks: {} }),
  ]);
  assert.equal(deriveProducerGates(bible, unlockedSb).gate2.done, false);
});

test('deriveProducerGates passes gate3 only when all shots have dailiesStatus === passed and tracks retake count', () => {
  const bible = makeBible([makeChar('lead1')], [makeLoc('loc1')]);
  const mixed = makeStoryboard([
    makeShot('sh01', 1, { dailiesStatus: 'passed' }),
    makeShot('sh02', 2, { dailiesStatus: 'retake_requested', retakeNote: '左手穿帮' }),
  ]);
  const resMixed = deriveProducerGates(bible, mixed);
  assert.equal(resMixed.gate3.done, false);
  assert.equal(resMixed.passedShotCount, 1);
  assert.equal(resMixed.retakeShotCount, 1);

  const allPassed = makeStoryboard([
    makeShot('sh01', 1, { dailiesStatus: 'passed' }),
    makeShot('sh02', 2, { dailiesStatus: 'passed' }),
  ]);
  const resPassed = deriveProducerGates(bible, allPassed);
  assert.equal(resPassed.gate3.done, true);
  assert.equal(resPassed.passedShotCount, 2);
});

test('buildActiveSlotLeasePayload produces contract-compliant payloads for Gate 1, 2, 3 and BGM', () => {
  const master = buildActiveSlotLeasePayload('proj_1', 'ep01', {
    kind: 'character_master',
    character: { id: 'c1', name: '阿杰' },
  });
  assert.deepEqual(master, {
    projectId: 'proj_1',
    episodeId: 'ep01',
    gate: 'gate1_cast_sets',
    targetRole: 'character_master',
    targetEntityId: 'c1',
    label: '阿杰 · 定妆主图',
  });

  const grid = buildActiveSlotLeasePayload('proj_1', 'ep01', {
    kind: 'character_grid',
    character: { id: 'c1', name: '阿杰' },
    variant: { id: 'v2', name: '雨衣战损' },
  });
  assert.equal(grid?.targetRole, 'character_grid');
  assert.equal(grid?.variantId, 'v2');

  const kfA = buildActiveSlotLeasePayload('proj_1', 'ep01', {
    kind: 'shot_keyframe_a',
    shot: { id: 'sh04', index: 4, title: '回眸' },
  });
  assert.equal(kfA?.gate, 'gate2_animatic');
  assert.equal(kfA?.targetRole, 'shot_keyframe_a');
  assert.equal(kfA?.shotId, 'sh04');
  assert.equal(kfA?.label, 'SC-04 · 首帧 A');

  const video = buildActiveSlotLeasePayload('proj_1', 'ep01', {
    kind: 'shot_video',
    shot: { id: 'sh04', index: 4, title: '回眸' },
  });
  assert.equal(video?.gate, 'gate3_dailies');
  assert.equal(video?.targetRole, 'general');
  assert.equal(video?.shotId, 'sh04');
  assert.equal(video?.label, 'SC-04 · 视频 Take');

  assert.equal(buildActiveSlotLeasePayload('', 'ep01', { kind: 'episode_bgm' }), null);
});

test('areLeasePayloadsEqual deduplicates identical slots and detects slot changes', () => {
  const a = buildActiveSlotLeasePayload('p1', 'ep01', {
    kind: 'shot_video',
    shot: { id: 'sh01', index: 1 },
  });
  const b = buildActiveSlotLeasePayload('p1', 'ep01', {
    kind: 'shot_video',
    shot: { id: 'sh01', index: 1 },
  });
  const c = buildActiveSlotLeasePayload('p1', 'ep01', {
    kind: 'shot_keyframe_a',
    shot: { id: 'sh01', index: 1 },
  });
  assert.equal(areLeasePayloadsEqual(a, b), true);
  assert.equal(areLeasePayloadsEqual(a, c), false);
  assert.equal(areLeasePayloadsEqual(null, null), true);
  assert.equal(areLeasePayloadsEqual(a, null), false);
});

test('formatDailiesReviewBadge and pickRecommendedCandidate render AI Pick & warning pills accurately', () => {
  const v1: VideoCandidate = {
    id: 'vid_1',
    path: '05_Flow动态视频原片/v1.mp4',
    source: 'flow',
    durationSec: 4,
    createdAt: '2026-12-12T10:00:00Z',
    dailiesReview: {
      score: 94,
      boneMatchScore: 96,
      recommended: true,
      passed: true,
      warnings: [],
      summary: '骨相与霓虹光影匹配最佳',
      reviewedBy: 'antigravity',
      reviewedAt: '2026-12-12T10:01:00Z',
    },
  };
  const v2: VideoCandidate = {
    id: 'vid_2',
    path: '05_Flow动态视频原片/v2.mp4',
    source: 'flow',
    durationSec: 4,
    createdAt: '2026-12-12T10:00:00Z',
    dailiesReview: {
      score: 62,
      recommended: false,
      passed: false,
      warnings: ['右手握持话筒出现穿帮'],
      summary: '手指畸变',
      reviewedBy: 'antigravity',
      reviewedAt: '2026-12-12T10:01:00Z',
    },
  };

  const b1 = formatDailiesReviewBadge(v1);
  assert.equal(b1?.tone, 'recommended');
  assert.equal(b1?.textZh, '★ AI 首选 · 骨相 96%');

  const b2 = formatDailiesReviewBadge(v2);
  assert.equal(b2?.tone, 'warning');
  assert.equal(b2?.textZh, '⚠ 穿帮提示');
  assert.equal(b2?.detail, '右手握持话筒出现穿帮');

  assert.equal(pickRecommendedCandidate([v2, v1])?.id, 'vid_1');
});

test('formatV3ApiError handles 404/501 gracefully in Chinese without raw HTML', () => {
  const msg404 = formatV3ApiError(404, '<html>Not Found</html>', 'AI 审片场记', 'AI Review', true);
  assert.match(msg404, /尚未就绪/);
  assert.doesNotMatch(msg404, /<html>/);

  const msg500 = formatV3ApiError(500, '<b>FFmpeg missing</b>', '截尾帧', 'Relay', true);
  assert.match(msg500, /FFmpeg missing/);
  assert.doesNotMatch(msg500, /<b>/);
});

test('resolveDailiesReviewTargetFromLease prefers leased entity/shot and falls back to selected shot', () => {
  const locLease = buildActiveSlotLeasePayload('p1', 'ep01', {
    kind: 'location_master',
    location: { id: 'loc_9', name: '雨夜电话亭' },
  });
  assert.deepEqual(resolveDailiesReviewTargetFromLease(locLease, 'sh01'), {
    targetRole: 'location_master',
    targetEntityId: 'loc_9',
  });
  assert.deepEqual(resolveDailiesReviewTargetFromLease(null, 'sh03'), {
    targetRole: 'shot_keyframe_a',
    shotId: 'sh03',
  });
  assert.equal(resolveDailiesReviewTargetFromLease(null, null), null);
});
