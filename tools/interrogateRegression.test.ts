import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import Reconciler from 'react-reconciler';
import { DefaultEventPriority } from 'react-reconciler/constants';
import {
  clampMuteWindowBounds,
} from '../src/client/components/timeline/timelineMath';
import {
  normalizeGeminiCoachSession,
  normalizeSettings,
  SCHEMA_VERSION,
  type GeminiBridgeStatus,
  type HardwareProfile,
  type SeriesBible,
  type ShotItem,
  type StageCameraRig,
  type Storyboard,
} from '../src/shared/types';

const TINY_PNG_B64 = Buffer.concat([
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
  Buffer.alloc(4096, 0x20),
]).toString('base64');

const DISTINCT_PNG_B64 = Buffer.concat([
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
    'base64',
  ),
  Buffer.alloc(4096, 0x55),
]).toString('base64');

function makeRig(focalLengthMm: 16 | 35 | 50 | 85 = 35): StageCameraRig {
  return {
    id: `cam_${focalLengthMm}`,
    name: `${focalLengthMm}mm`,
    preset: 'master',
    focalLengthMm,
    position: [0, 1.6, 5],
    target: [0, 1.3, 0],
  };
}

function makeShot(
  id: string,
  index: number,
  sceneId = 'sc01',
  extra: Partial<ShotItem> = {},
): ShotItem {
  return {
    id,
    sceneId,
    index,
    title: `镜头 ${index}`,
    shotSize: 'MS',
    cameraPreset: 'master',
    focalLengthMm: 35,
    interpolationMode: 'single',
    durationSec: 4,
    characterIds: ['char_lead_a'],
    variantMap: {},
    locationId: 'loc_01',
    propIds: [],
    actionSummary: `Shot ${index}`,
    motionDescription: '',
    dialogue: '',
    veoPrompt: '',
    cameraRigA: makeRig(35),
    keyframeACandidates: [],
    keyframeBCandidates: [],
    videoCandidates: [],
    audioTracks: {},
    status: 'planned',
    ...extra,
  };
}

function hasFfmpegAvailable(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('server write/delete boundaries: no arbitrary file deletion, no shot_video fallback, no orphan PNG on unknown explicit ID', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-reg-srv-'));
  const prevRoot = process.env.STAGECUT_PROJECTS_ROOT;
  process.env.STAGECUT_PROJECTS_ROOT = tmpRoot;

  try {
    const projectStore = await import('../src/server/services/projectStore');
    const extConn = await import('../src/server/services/externalConnectorService');
    const coachSvc = await import('../src/server/services/geminiCoachService');

    const proj = await projectStore.createProject({ title: 'GateProj', aspectRatio: '16:9' });
    const epId = proj.episodes[0]!.id;
    const projDir = projectStore.getProjectDir(proj.id);

    const bible = await projectStore.getBible(proj.id);
    bible.characters = [
      {
        id: 'char_lead_a',
        name: '阿杰（年轻 · 26岁）',
        boneStructurePrompt: '26yo man',
        mannequinColor: '#38bdf8',
        heightCm: 176,
        defaultVoice: 'zh-CN-YunxiNeural',
        masterImage: '02_角色与场景母版/演员角色/CHAR_lead_a_Master_orig.png',
        masterCandidates: [
          {
            id: 'cand_a1',
            path: '02_角色与场景母版/演员角色/CHAR_lead_a_Master_orig.png',
            source: 'agent',
            createdAt: new Date().toISOString(),
          },
        ],
        variants: [{ id: 'v1', name: '默认', wardrobePrompt: '', status: 'draft' }],
      },
    ];
    await projectStore.saveBible(proj.id, bible);

    const scriptRel = '01_剧本/ep01_分场剧本.md';
    const scriptAbs = path.join(projDir, scriptRel);
    const charAPngAbs = path.join(projDir, '02_角色与场景母版/演员角色/CHAR_lead_a_Master_orig.png');
    const vidRel = '06_动态成片/RAW_Shot01.mp4';
    const vidAbs = path.join(projDir, vidRel);

    await fs.mkdir(path.dirname(scriptAbs), { recursive: true });
    await fs.mkdir(path.dirname(charAPngAbs), { recursive: true });
    await fs.mkdir(path.dirname(vidAbs), { recursive: true });
    await fs.writeFile(scriptAbs, '# Precious Screenplay');
    await fs.writeFile(charAPngAbs, Buffer.from(TINY_PNG_B64, 'base64'));
    await fs.writeFile(vidAbs, Buffer.from('fake-mp4-bytes'));

    const sb = await projectStore.getStoryboard(proj.id, epId);
    sb.shots = [
      makeShot('shot_01', 1, 'sc01', {
        videoCandidates: [
          {
            id: 'vid_1',
            path: vidRel,
            source: 'flow',
            durationSec: 4,
            hasEmbeddedAudio: false,
            createdAt: new Date().toISOString(),
          },
          {
            id: 'vid_2',
            path: '06_动态成片/RAW_Shot01_v2.mp4',
            source: 'flow',
            durationSec: 4,
            hasEmbeddedAudio: false,
            createdAt: new Date().toISOString(),
          },
        ],
        activeVideoId: 'vid_1',
      }),
    ];
    await projectStore.saveStoryboard(proj.id, epId, sb);

    // 1. Unknown explicit targetEntityId must NOT delete unrelated unreferenced project files
    const delScript = await extConn.deleteAssetCandidate(proj.id, {
      episodeId: epId,
      role: 'character_master',
      targetEntityId: 'char_missing_99',
      candidatePath: scriptRel,
    });
    assert.equal(delScript.ok, false);
    assert.equal(
      await fs.stat(scriptAbs).then(() => true).catch(() => false),
      true,
      'screenplay markdown must remain intact',
    );

    // 2. Unknown explicit targetEntityId must NOT hijack char_lead_a via filename
    const delHijack = await extConn.deleteAssetCandidate(proj.id, {
      episodeId: epId,
      role: 'character_master',
      targetEntityId: 'char_deleted_npc',
      candidatePath: '02_角色与场景母版/演员角色/CHAR_lead_a_Master_orig.png',
    });
    assert.equal(delHijack.ok, false);
    assert.equal(
      await fs.stat(charAPngAbs).then(() => true).catch(() => false),
      true,
      'char_lead_a png must remain intact',
    );

    // 3. shot_video branch must NOT fall back to shots[0] when shotId is unknown
    const selVidMiss = await extConn.selectAssetCandidate(proj.id, {
      episodeId: epId,
      role: 'shot_video',
      shotId: 'shot_99_missing',
      candidateId: 'vid_2',
    });
    assert.equal(selVidMiss.ok, false);
    const sbAfterSel = await projectStore.getStoryboard(proj.id, epId);
    assert.equal(sbAfterSel.shots[0]?.activeVideoId, 'vid_1');

    const delVidMiss = await extConn.deleteAssetCandidate(proj.id, {
      episodeId: epId,
      role: 'shot_video',
      shotId: 'shot_99_missing',
      candidateId: 'vid_1',
    });
    assert.equal(delVidMiss.ok, false);
    assert.equal(await fs.stat(vidAbs).then(() => true).catch(() => false), true);

    // 4. saveAndMountImageCandidates with unknown explicit targetEntityId rejects BEFORE writing orphan file
    await coachSvc.saveCoachSession(
      normalizeGeminiCoachSession(
        {
          schemaVersion: SCHEMA_VERSION,
          projectId: proj.id,
          episodeId: epId,
          currentStepNumber: 3,
          steps: [
            {
              stepNumber: 3,
              title: '角色定妆',
              summary: '',
              stageGroup: '二、角色与方位母版库',
              status: 'active',
              lessonMarkdown: '',
              acceptanceCriteria: [],
              turns: [],
              actions: [
                {
                  id: 'act_char_master_char_ghost_99',
                  kind: 'flow_image',
                  title: '生成幽灵角色',
                  targetRole: 'character_master',
                  targetEntityId: 'char_ghost_99',
                  targetFileName: '02_角色与场景母版/演员角色/CHAR_ghost_99_Master.png',
                  promptOrCode: 'ghost',
                  status: 'idle',
                },
              ],
            },
          ],
          updatedAt: new Date().toISOString(),
        },
        proj.id,
        epId,
      ),
    );

    await assert.rejects(
      () =>
        extConn.saveAndMountImageCandidates({
          projectId: proj.id,
          episodeId: epId,
          stepNumber: 3,
          actionId: 'act_char_master_char_ghost_99',
          role: 'character_master',
          targetEntityId: 'char_ghost_99',
          targetFileNameHint: '02_角色与场景母版/演员角色/CHAR_ghost_99_Master.png',
          images: [{ dataBase64: DISTINCT_PNG_B64, mimeType: 'image/png' }],
          source: 'flow',
        }),
      /未找到目标归档实体/,
    );
    const charFiles = await fs.readdir(path.join(projDir, '02_角色与场景母版/演员角色'));
    assert.equal(
      charFiles.some((f) => f.includes('ghost_99')),
      false,
      'must not write orphan PNG for missing targetEntityId',
    );
    const coachAfter = await coachSvc.getCoachSession(proj.id, epId);
    assert.equal(coachAfter?.steps[0]?.actions[0]?.status, 'idle');
  } finally {
    if (prevRoot === undefined) delete process.env.STAGECUT_PROJECTS_ROOT;
    else process.env.STAGECUT_PROJECTS_ROOT = prevRoot;
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('exporters invariants: FCPXML/JianYing mute windows never overlap or overflow, FFmpeg never loops trimmed-out footage', async (t) => {
  if (!hasFfmpegAvailable()) {
    t.skip('ffmpeg not available on PATH');
    return;
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-reg-exp-'));
  const prevRoot = process.env.STAGECUT_PROJECTS_ROOT;
  process.env.STAGECUT_PROJECTS_ROOT = tmpRoot;

  try {
    const projectStore = await import('../src/server/services/projectStore');
    const { exportEpisodeFcpxml } = await import('../src/server/exporters/fcpxmlExporter');
    const { exportEpisodeJianying } = await import('../src/server/exporters/jianyingExporter');
    const { exportEpisodeRoughCutMp4 } = await import(
      '../src/server/exporters/ffmpegRoughCutExporter'
    );

    const proj = await projectStore.createProject({ title: 'ExpGate', aspectRatio: '16:9' });
    const epId = proj.episodes[0]!.id;
    const projDir = projectStore.getProjectDir(proj.id);

    const vidRel = '06_动态成片/src_4s.mp4';
    const vidAbs = path.join(projDir, vidRel);
    const bgmRel = '07_音频与配乐/bgm_10s.wav';
    const bgmAbs = path.join(projDir, bgmRel);
    await fs.mkdir(path.dirname(vidAbs), { recursive: true });
    await fs.mkdir(path.dirname(bgmAbs), { recursive: true });

    // 4.0s MP4: 0..2s RED (trimmed-out), 2..3s GREEN, 3..4s BLUE
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=320x180:d=2:r=24',
        '-f',
        'lavfi',
        '-i',
        'color=c=green:s=320x180:d=1:r=24',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=320x180:d=1:r=24',
        '-filter_complex',
        '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        vidAbs,
      ],
      { stdio: 'pipe' },
    );
    execFileSync(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-ar', '48000', '-ac', '2', bgmAbs],
      { stdio: 'pipe' },
    );

    const bible = await projectStore.getBible(proj.id);
    const sb = await projectStore.getStoryboard(proj.id, epId);
    // Deliberately feed legacy over-extended trimOutSec=8.0 on 4.0s video + narrow boundary mute windows
    sb.shots = [
      makeShot('shot_01', 1, 'sc01', {
        durationSec: 6.0,
        trimInSec: 2.0,
        trimOutSec: 8.0,
        videoCandidates: [
          {
            id: 'v1',
            path: vidRel,
            source: 'flow',
            durationSec: 4.0,
            hasEmbeddedAudio: false,
            createdAt: new Date().toISOString(),
          },
        ],
        activeVideoId: 'v1',
      }),
    ];
    sb.bgmCandidates = [
      {
        id: 'bgm1',
        path: bgmRel,
        title: 'GateBGM',
        durationSec: 10,
        source: 'flow_music',
        createdAt: new Date().toISOString(),
      },
    ];
    sb.bgmSettings = {
      activeBgmId: 'bgm1',
      volumeDb: -8,
      duckUnderDialogue: true,
      muteWindows: [
        clampMuteWindowBounds({ id: 'm1', label: 'M1', startSec: 0.1, endSec: 0.3 }, 0.1, 0.3, 6.0),
        clampMuteWindowBounds({ id: 'm2', label: 'M2', startSec: 1.7, endSec: 1.9 }, 1.7, 1.9, 6.0),
      ],
    };
    await projectStore.saveStoryboard(proj.id, epId, sb);

    // 1. FCPXML invariants: physical video asset duration (4.0s = 9600/2400s), non-overlapping & bounded lane="-3" clips
    const fcpxmlOut = await exportEpisodeFcpxml({ project: proj, storyboard: sb, bible });
    const xml = await fs.readFile(fcpxmlOut.outputPath, 'utf-8');
    const parseFrames = (rat: string): number => {
      if (rat === '0s') return 0;
      const m = rat.match(/^(\d+)\/2400s$/);
      assert.ok(m, `unexpected rational ${rat}`);
      return Number.parseInt(m[1]!, 10) / 100;
    };
    const videoAssetDur = xml.match(/<asset[^>]*name="src_4s\.mp4"[^>]*duration="([^"]+)"/)?.[1];
    assert.equal(videoAssetDur, '9600/2400s', 'video <asset> must declare true physical 4.0s duration');

    const seqDurFrames = parseFrames(xml.match(/<sequence[^>]*duration="([^"]+)"/)?.[1] ?? '0s');
    const bgmClips = Array.from(
      xml.matchAll(
        /<asset-clip name="bgm_[^"]+" lane="-3" offset="([^"]+)" ref="[^"]+" duration="([^"]+)" start="([^"]+)"/g,
      ),
    ).map((m) => ({
      offsetFrames: parseFrames(m[1]!),
      durFrames: parseFrames(m[2]!),
      startFrames: parseFrames(m[3]!),
    }));
    assert.ok(bgmClips.length >= 2, 'should emit unmuted BGM segments around mute windows');
    for (let i = 0; i < bgmClips.length; i += 1) {
      const cur = bgmClips[i]!;
      assert.ok(cur.durFrames >= 1);
      assert.ok(cur.startFrames + cur.durFrames <= seqDurFrames, 'BGM clip must not overflow sequence duration');
      if (i > 0) {
        const prev = bgmClips[i - 1]!;
        assert.ok(
          prev.offsetFrames + prev.durFrames <= cur.offsetFrames,
          `lane="-3" clips must never overlap (prev end ${prev.offsetFrames + prev.durFrames} > cur start ${cur.offsetFrames})`,
        );
      }
    }

    // 2. JianYing invariants: physical material duration & bounded BGM tail
    const jySb: Storyboard = {
      ...sb,
      bgmSettings: {
        ...sb.bgmSettings,
        muteWindows: [{ id: 'm_tail', label: 'Tail', startSec: 5.7, endSec: 5.91 }],
      },
    };
    const fakeSettings = {
      ...normalizeSettings({}),
      jianyingDraftRoot: path.join(tmpRoot, 'jy_mirror'),
    };
    const jyOut = await exportEpisodeJianying({
      project: proj,
      storyboard: jySb,
      bible,
      settings: fakeSettings,
    });
    const jyDraft = JSON.parse(
      await fs.readFile(path.join(jyOut.outputPath, 'draft_content.json'), 'utf-8'),
    ) as {
      duration: number;
      materials: { videos: Array<{ duration: number }> };
      tracks: Array<{
        type: string;
        segments: Array<{
          source_timerange: { start: number; duration: number };
          target_timerange: { start: number; duration: number };
        }>;
      }>;
    };
    assert.equal(jyDraft.materials.videos[0]?.duration, 4_000_000);
    const jyVidSeg = jyDraft.tracks[0]?.segments[0];
    assert.ok(jyVidSeg);
    assert.ok(
      jyVidSeg.source_timerange.start + jyVidSeg.source_timerange.duration <= 4_000_000,
      'JianYing source_timerange must not exceed physical 4s video',
    );
    const jyBgmTrack = jyDraft.tracks.find((tr) => tr.type === 'audio' && tr.segments.length >= 2);
    assert.ok(jyBgmTrack);
    for (const seg of jyBgmTrack.segments) {
      assert.ok(
        seg.target_timerange.start + seg.target_timerange.duration <= jyDraft.duration,
        'JianYing BGM segment must not overflow draft.duration',
      );
    }

    // 3. FFmpeg Rough-Cut: extending trimmed shot past 4.0s freezes BLUE last frame and NEVER loops trimmed-out RED!
    const fakeHw: HardwareProfile = {
      gpuName: 'CPU',
      vramMb: 0,
      vendor: 'cpu',
      computeBackend: 'cpu',
      isBlackwell: false,
      cudaArch: 'none',
      preferredEncoder: 'libx264',
      availableEncoders: ['libx264'],
      ffmpegAvailable: true,
      uvAvailable: false,
      tier: 'tier0',
      summaryZh: 'CPU',
      summaryEn: 'CPU',
    };
    const mp4Out = await exportEpisodeRoughCutMp4({
      project: proj,
      storyboard: sb,
      bible,
      hardware: fakeHw,
      settings: fakeSettings,
      encoderOverride: 'libx264',
    });
    for (const ts of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]) {
      const raw = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          String(ts),
          '-i',
          mp4Out.outputPath,
          '-vframes',
          '1',
          '-vf',
          'format=rgb24,crop=1:1:160:90',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          '-',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const r = raw[0]!;
      const b = raw[2]!;
      assert.ok(r < 80, `t=${ts}s must NOT loop trimmed-out RED footage (got R=${r})`);
      if (ts >= 1.5) {
        assert.ok(b > 180, `t=${ts}s must freeze BLUE final frame (got B=${b})`);
      }
    }
  } finally {
    if (prevRoot === undefined) delete process.env.STAGECUT_PROJECTS_ROOT;
    else process.env.STAGECUT_PROJECTS_ROOT = prevRoot;
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('React 18 UI state regressions: CoachActionCardItem blockout toggle & project switch, CoachBatchRunnerBar openedOnly & cancel', async () => {
  const memStorage = new Map<string, string>();
  const globalObj = globalThis as Record<string, unknown>;
  const prevWindow = globalObj.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevDocument = globalObj.document;
  const prevFetch = globalThis.fetch;

  globalObj.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => memStorage.set(k, v),
      removeItem: (k: string) => memStorage.delete(k),
    },
    location: { href: 'http://127.0.0.1:3210/' },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    configurable: true,
  });
  globalObj.document = { documentElement: { lang: 'zh-CN' }, createElement: () => ({}) };

  interface HostNode {
    type: string;
    props: Record<string, unknown>;
    children: Array<HostNode | string>;
  }

  const reconciler = Reconciler({
    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,
    isPrimaryRenderer: true,
    noTimeout: -1,
    createInstance(type: string, props: Record<string, unknown>): HostNode {
      return { type, props: { ...props }, children: [] };
    },
    createTextInstance(text: string): string {
      return text;
    },
    appendInitialChild(parent: HostNode, child: HostNode | string) {
      parent.children.push(child);
    },
    appendChild(parent: HostNode, child: HostNode | string) {
      parent.children.push(child);
    },
    appendChildToContainer(container: HostNode, child: HostNode | string) {
      container.children.push(child);
    },
    insertBefore(parent: HostNode, child: HostNode | string, before: HostNode | string) {
      const idx = parent.children.indexOf(before);
      if (idx >= 0) parent.children.splice(idx, 0, child);
      else parent.children.push(child);
    },
    insertInContainerBefore(container: HostNode, child: HostNode | string, before: HostNode | string) {
      const idx = container.children.indexOf(before);
      if (idx >= 0) container.children.splice(idx, 0, child);
      else container.children.push(child);
    },
    removeChild(parent: HostNode, child: HostNode | string) {
      const idx = parent.children.indexOf(child);
      if (idx >= 0) parent.children.splice(idx, 1);
    },
    removeChildFromContainer(container: HostNode, child: HostNode | string) {
      const idx = container.children.indexOf(child);
      if (idx >= 0) container.children.splice(idx, 1);
    },
    commitUpdate(
      instance: HostNode,
      _payload: unknown,
      _type: string,
      _oldProps: Record<string, unknown>,
      newProps: Record<string, unknown>,
    ) {
      instance.props = { ...newProps };
    },
    commitTextUpdate() {},
    prepareUpdate() {
      return true;
    },
    finalizeInitialChildren() {
      return false;
    },
    getRootHostContext() {
      return {};
    },
    getChildHostContext() {
      return {};
    },
    shouldSetTextContent() {
      return false;
    },
    prepareForCommit() {
      return null;
    },
    resetAfterCommit() {},
    clearContainer(container: HostNode) {
      container.children = [];
    },
    getPublicInstance(inst: HostNode) {
      return inst;
    },
    preparePortalMount() {},
    scheduleTimeout: setTimeout,
    cancelTimeout: clearTimeout,
    getCurrentEventPriority() {
      return DefaultEventPriority;
    },
    getInstanceFromNode() {
      return null;
    },
    beforeActiveInstanceBlur() {},
    afterActiveInstanceBlur() {},
    prepareScopeUpdate() {},
    getInstanceFromScope() {
      return null;
    },
    detachDeletedInstance() {},
    resetTextContent() {},
    hideInstance() {},
    unhideInstance() {},
    hideTextInstance() {},
    unhideTextInstance() {},
  } as unknown as Parameters<typeof Reconciler>[0]);

  const createMount = () => {
    const rootNode: HostNode = { type: 'ROOT', props: {}, children: [] };
    const container = reconciler.createContainer(rootNode, 0, null, false, null, '', () => {}, null);
    return {
      rootNode,
      render(el: React.ReactNode) {
        reconciler.updateContainer(el, container, null, null);
      },
      unmount() {
        reconciler.updateContainer(null, container, null, null);
      },
    };
  };

  const findAll = (
    node: HostNode | string,
    pred: (n: HostNode) => boolean,
    out: HostNode[] = [],
  ): HostNode[] => {
    if (typeof node === 'string') return out;
    if (pred(node)) out.push(node);
    for (const ch of node.children) findAll(ch, pred, out);
    return out;
  };
  const getText = (node: HostNode | string): string =>
    typeof node === 'string' ? node : node.children.map(getText).join('');
  const flush = () => new Promise((r) => setTimeout(r, 25));

  try {
    const { I18nProvider } = await import('../src/client/i18n');
    const { ImageZoomProvider } = await import('../src/client/components/ImageZoomLightbox');
    const { CoachActionCardItem } = await import('../src/client/components/story/CoachActionCardItem');
    const { CoachBatchRunnerBar } = await import('../src/client/components/story/CoachBatchRunnerBar');

    const wrap = (el: React.ReactElement) =>
      React.createElement(I18nProvider, null, React.createElement(ImageZoomProvider, null, el));

    // 1. CoachActionCardItem: unchecking Frame A must NOT snap back or wipe Frame B
    const m1 = createMount();
    const bible1: SeriesBible = {
      schemaVersion: SCHEMA_VERSION,
      characters: [
        {
          id: 'c1',
          name: '主角',
          boneStructurePrompt: '',
          mannequinColor: '#38bdf8',
          heightCm: 175,
          defaultVoice: 'zh',
          variants: [{ id: 'v1', name: 'd', wardrobePrompt: '', gridImage2x2: '02_角色与场景母版/演员角色/c1.png', status: 'ready' }],
        },
      ],
      locations: [],
      props: [],
    };
    const sb1: Storyboard = {
      schemaVersion: SCHEMA_VERSION,
      episodeId: 'ep01',
      title: 'EP1',
      scenes: [{ id: 'sc01', index: 1, title: 'S1', locationId: 'l1', timeOfDay: '夜', summary: '' }],
      shots: [
        makeShot('shot_01', 1, 'sc01', {
          blockoutAPath: '04_3D导演台构图草图/BLK_Shot01_A.png',
          blockoutBPath: '04_3D导演台构图草图/BLK_Shot01_B.png',
        }),
      ],
    };
    const action1 = {
      id: 'act_kf_a_shot_01',
      kind: 'flow_image' as const,
      title: 'Shot 1 Frame A',
      targetRole: 'shot_keyframe_a' as const,
      targetEntityId: 'shot_01',
      promptOrCode: 'test',
      status: 'idle' as const,
    };
    const bridgeOk: GeminiBridgeStatus = {
      connected: true,
      geminiTabOpen: true,
      geminiLoggedIn: true,
      flowTabOpen: true,
      flowReady: true,
      busy: false,
      extensionDirPath: 'extensions/stagecut-gemini-bridge',
      updatedAt: new Date().toISOString(),
    };
    const makeCardProps = (projectId: string, prefix: string) => ({
      projectId,
      episodeId: 'ep01',
      stepNumber: 8,
      action: action1,
      bridgeStatus: bridgeOk,
      bible: {
        ...bible1,
        locations: [
          {
            id: 'l1',
            name: '场景',
            roomPreset: 'alleyway_corner' as const,
            compassNotes: '',
            lightingMood: '',
            conceptImage: `02_角色与场景母版/拍摄场地/${prefix}_loc1.png`,
            status: 'ready' as const,
          },
        ],
      },
      storyboard: sb1,
      availableBlockouts: [
        {
          shotIndex: 1,
          shotLabel: 'Shot 1',
          label: 'Shot 1 A',
          path: '04_3D导演台构图草图/BLK_Shot01_A.png',
          shotId: 'shot_01',
          slot: 'A' as const,
        },
        {
          shotIndex: 1,
          shotLabel: 'Shot 1',
          label: 'Shot 1 B',
          path: '04_3D导演台构图草图/BLK_Shot01_B.png',
          shotId: 'shot_01',
          slot: 'B' as const,
        },
      ],
      isRunning: false,
      onExecuteFlowImage: async () => {},
      onExecuteAntigravityImage: () => {},
      onPullFlowImage: async () => {},
      onResetAction: async () => {},
      onExecuteImage: async () => {},
      onExecuteFlow: async () => {},
      onCandidateSelected: () => {},
      onOpenBridgeModal: () => {},
      onJumpToTab: () => {},
      onNotify: () => {},
    });

    m1.render(wrap(React.createElement(CoachActionCardItem, makeCardProps('proj_A', 'projA'))));
    await flush();
    const cbs = () => findAll(m1.rootNode, (n) => n.type === 'input' && n.props.type === 'checkbox');
    (cbs()[2]!.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    await flush();
    (cbs()[1]!.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    await flush();
    assert.deepEqual(
      cbs().map((c) => Boolean(c.props.checked)),
      [true, false, true],
      'unchecking Frame A must keep Frame B checked and never snap Frame A back to true',
    );

    // 2. Switching projectId with same action.id resets customRefPaths and attach3dBlockout
    const removeBtns = findAll(
      m1.rootNode,
      (n) => n.type === 'button' && String(n.props.className ?? '').includes('remove'),
    );
    if (removeBtns[0]) (removeBtns[0].props.onClick as () => void)();
    (cbs()[0]!.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    await flush();
    m1.render(wrap(React.createElement(CoachActionCardItem, makeCardProps('proj_B', 'projB'))));
    await flush();
    const imgsB = findAll(m1.rootNode, (n) => n.type === 'img').map((n) => String(n.props.src));
    assert.equal(imgsB.some((s) => s.includes('projA_')), false, 'proj_A refs must not leak into proj_B');
    assert.equal(Boolean(cbs()[0]!.props.checked), true, 'proj_B attach3dBlockout must reset to true');
    m1.unmount();

    // 3. CoachBatchRunnerBar: openedOnly:true stops after 1st dispatch with 0 succeeded; mid-batch project switch cancels & never cross-writes
    let mode: 'openedOnly' | 'gated' = 'openedOnly';
    let releaseFirst!: () => void;
    let calls = 0;
    const calledUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/connectors/flow-image')) {
        calls += 1;
        if (mode === 'gated' && calls === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
          return new Response(
            JSON.stringify({ ok: true, savedPaths: ['05_重打光关键帧/kf1.png'], job: { status: 'completed' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, openedOnly: true, message: 'Opened Flow page only' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/coach?')) {
        const pid = url.match(/\/projects\/([^/]+)\//)?.[1] ?? 'unknown';
        return new Response(
          JSON.stringify({
            schemaVersion: SCHEMA_VERSION,
            projectId: pid,
            episodeId: 'ep01',
            mode: 'gemini_web',
            currentStepNumber: 8,
            steps: [],
            updatedAt: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/bible')) {
        return new Response(
          JSON.stringify({ schemaVersion: SCHEMA_VERSION, characters: [], locations: [], props: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ schemaVersion: SCHEMA_VERSION, episodeId: 'ep01', title: 'EP1', scenes: [], shots: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const step8 = {
      stepNumber: 8,
      title: '重打光关键帧',
      summary: '',
      stageGroup: '四、Flow 实拍与音画交付',
      status: 'active' as const,
      lessonMarkdown: '',
      acceptanceCriteria: [],
      turns: [],
      actions: [
        { id: 'act_kf_a_shot_01', kind: 'flow_image' as const, title: 'Shot 1 A', targetRole: 'shot_keyframe_a' as const, targetEntityId: 'shot_01', promptOrCode: 'p1', status: 'idle' as const },
        { id: 'act_kf_a_shot_02', kind: 'flow_image' as const, title: 'Shot 2 A', targetRole: 'shot_keyframe_a' as const, targetEntityId: 'shot_02', promptOrCode: 'p2', status: 'idle' as const },
        { id: 'act_kf_a_shot_03', kind: 'flow_image' as const, title: 'Shot 3 A', targetRole: 'shot_keyframe_a' as const, targetEntityId: 'shot_03', promptOrCode: 'p3', status: 'idle' as const },
      ],
    };
    const emptyBible: SeriesBible = { schemaVersion: SCHEMA_VERSION, characters: [], locations: [], props: [] };
    const sb3: Storyboard = {
      schemaVersion: SCHEMA_VERSION,
      episodeId: 'ep01',
      title: 'EP1',
      scenes: [],
      shots: [makeShot('shot_01', 1), makeShot('shot_02', 2), makeShot('shot_03', 3)],
    };

    // 3a: openedOnly:true stops after 1 call and never claims "全部成功"
    const m2 = createMount();
    const toasts: string[] = [];
    m2.render(
      React.createElement(CoachBatchRunnerBar, {
        projectId: 'proj_A',
        episodeId: 'ep01',
        activeStep: step8,
        bridgeStatus: bridgeOk,
        bible: emptyBible,
        storyboard: sb3,
        isZh: true,
        onActiveBatchActionChange: () => {},
        onSessionChange: () => {},
        onOpenBridgeModal: () => {},
        onJumpToTab: () => {},
        onNotify: (msg) => toasts.push(msg),
      }),
    );
    await flush();
    const btnFlow = findAll(m2.rootNode, (n) => n.type === 'button' && getText(n).includes('Flow'))[0]!;
    (btnFlow.props.onClick as () => void)();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(calls, 1, 'openedOnly:true must halt batch immediately instead of blasting all 3 cards');
    assert.equal(
      toasts.some((msg) => msg.includes('全部 3 张已归档')),
      false,
      'must not report false success when openedOnly:true',
    );
    m2.unmount();

    // 3b: mid-batch switch proj_A -> proj_B cancels loop & emits zero cross-project session writes
    mode = 'gated';
    calls = 0;
    calledUrls.length = 0;
    let currentProject = 'proj_A';
    const crossWrites: string[] = [];
    const m3 = createMount();
    const batchBase = {
      episodeId: 'ep01',
      activeStep: step8,
      bridgeStatus: bridgeOk,
      bible: emptyBible,
      storyboard: sb3,
      isZh: true,
      onActiveBatchActionChange: () => {},
      onSessionChange: (next: { projectId: string }) => {
        if (next.projectId !== currentProject) {
          crossWrites.push(`${next.projectId}->${currentProject}`);
        }
      },
      onOpenBridgeModal: () => {},
      onJumpToTab: () => {},
      onNotify: () => {},
    };
    m3.render(React.createElement(CoachBatchRunnerBar, { ...batchBase, projectId: 'proj_A' }));
    await flush();
    const btnFlow2 = findAll(m3.rootNode, (n) => n.type === 'button' && getText(n).includes('Flow'))[0]!;
    (btnFlow2.props.onClick as () => void)();
    await flush();
    currentProject = 'proj_B';
    m3.render(React.createElement(CoachBatchRunnerBar, { ...batchBase, projectId: 'proj_B' }));
    await flush();
    releaseFirst();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(calls, 1, 'must not dispatch further proj_A cards after switching to proj_B');
    assert.deepEqual(crossWrites, [], 'must never write proj_A coachSession into proj_B UI');
    m3.unmount();
  } finally {
    globalObj.window = prevWindow;
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    }
    globalObj.document = prevDocument;
    globalThis.fetch = prevFetch;
  }
});
