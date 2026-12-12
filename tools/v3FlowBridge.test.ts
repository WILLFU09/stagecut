import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { STUDIO_DIRS } from '../src/shared/presets';
import type { ShotItem } from '../src/shared/types';
import { buildFallbackSlatePngBuffer } from '../src/server/exporters/exportHelpers';
import { buildBgmDuckingFilterExpressions } from '../src/server/exporters/ffmpegRoughCutExporter';
import { startStageCutServer } from '../src/server/index';
import {
  clearActiveSlotLease,
  configureCatchPoolDir,
  listCatchPool,
  resetActiveSlotStateForTests,
  setActiveSlotLease,
} from '../src/server/services/activeSlotService';
import {
  assignCatchPoolItemToSlot,
  ingestBinaryFromConnector,
  resetPassiveVideoDedupeCacheForTests,
  routeCapturedMedia,
} from '../src/server/services/externalConnectorService';
import {
  computeRelayExtractTimestampSec,
  relayPreviousShotLastFrame,
} from '../src/server/services/frameRelayService';
import {
  MIN_ISOLATED_NEW_CHAT_EXT_VERSION,
  supportsIsolatedNewChat,
} from '../src/server/services/geminiBridgeHub';
import {
  askNotebookLmForProject,
  buildAndSaveLorePack,
  LORE_PACK_RELATIVE_PATH,
} from '../src/server/services/lorePackService';
import * as projectStore from '../src/server/services/projectStore';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..');

/** Builds a visually distinct RGBA PNG (different spatial luminance gradients so dHash differs). */
function makeDistinctPngBuffer(pattern: 'left_bright' | 'right_bright' | 'checker'): Buffer {
  const w = 64;
  const h = 64;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const px = row + 1 + x * 4;
      if (pattern === 'left_bright') {
        raw[px] = Math.max(0, 250 - x * 4);
        raw[px + 1] = 40;
        raw[px + 2] = Math.min(255, x * 4);
      } else if (pattern === 'right_bright') {
        raw[px] = 20;
        raw[px + 1] = Math.min(255, x * 4);
        raw[px + 2] = Math.max(0, 250 - y * 4);
      } else {
        const on = (((x >> 3) + (y >> 3)) & 1) === 0;
        raw[px] = on ? 240 : 15;
        raw[px + 1] = on ? 220 : 25;
        raw[px + 2] = on ? 30 : 210;
      }
      raw[px + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = (crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeMinimalShot(overrides: Partial<ShotItem> = {}): ShotItem {
  return {
    id: 'shot_01',
    sceneId: 'sc01',
    index: 1,
    shotSize: 'MS',
    focalLengthMm: 35,
    cameraPreset: 'master',
    interpolationMode: 'single',
    durationSec: 4,
    characterIds: ['char_01'],
    variantMap: { char_01: 'v_01' },
    locationId: 'loc_01',
    propIds: [],
    actionSummary: 'Actor walks in',
    motionDescription: 'Slow dolly in',
    dialogue: '你好',
    veoPrompt: '35mm MS',
    cameraRigA: {
      id: 'cam_a',
      name: 'Master',
      preset: 'master',
      focalLengthMm: 35,
      position: [0, 1.5, 4],
      target: [0, 1.4, 0],
    },
    keyframeACandidates: [],
    keyframeBCandidates: [],
    videoCandidates: [],
    audioTracks: {},
    ...overrides,
  };
}

test('v2.5.0 extension version gates, manifest NotebookLM permissions, and legacy server compatibility', async () => {
  const extRoot = path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge');
  const manifest = JSON.parse(await fs.readFile(path.join(extRoot, 'manifest.json'), 'utf8')) as {
    version: string;
    host_permissions: string[];
    content_scripts: Array<{ matches: string[]; js: string[] }>;
  };
  const swScript = await fs.readFile(path.join(extRoot, 'background', 'service-worker.js'), 'utf8');
  const flowScript = await fs.readFile(path.join(extRoot, 'content', 'flow-content.js'), 'utf8');
  const nbScript = await fs.readFile(path.join(extRoot, 'content', 'notebooklm-content.js'), 'utf8');

  assert.equal(manifest.version, '2.5.0');
  assert.ok(manifest.host_permissions.includes('https://notebooklm.google.com/*'));
  assert.ok(
    manifest.content_scripts.some(
      (cs) =>
        cs.matches.includes('https://notebooklm.google.com/*') &&
        cs.js.includes('content/notebooklm-content.js'),
    ),
  );
  assert.match(swScript, /EXTENSION_VERSION\s*=\s*['"]2\.5\.0['"]/);
  assert.match(swScript, /ensureScriptInjected\(tabId,\s*'content\/flow-content\.js',\s*'2\.5\.0'\)/);
  assert.match(swScript, /ensureScriptInjected\(tabId,\s*'content\/notebooklm-content\.js',\s*'2\.5\.0'\)/);
  assert.match(swScript, /fState\.scriptVersion\s*!==\s*'2\.5\.0'/);
  assert.match(flowScript, /FLOW_SCRIPT_VERSION\s*=\s*['"]2\.5\.0['"]/);
  assert.match(nbScript, /NOTEBOOKLM_SCRIPT_VERSION\s*=\s*['"]2\.5\.0['"]/);
  // Server legacy gate stays >= 2.3.8
  assert.equal(MIN_ISOLATED_NEW_CHAT_EXT_VERSION, '2.3.8');
  assert.equal(supportsIsolatedNewChat('2.3.8'), true);
  assert.equal(supportsIsolatedNewChat('2.5.0'), true);
  assert.equal(supportsIsolatedNewChat('2.3.7'), false);
});

test('service-worker chunk reassembly (4MB Base64 slices) and light-dispatch fallback when debugger attach fails', async () => {
  const swScript = await fs.readFile(
    path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge', 'background', 'service-worker.js'),
    'utf8',
  );
  const sandbox: Record<string, unknown> = {
    __STAGECUT_TEST_NO_BOOTSTRAP: true,
    atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
    btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
    Uint8Array,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
      },
      alarms: {
        get: async () => null,
        create: async () => {},
        onAlarm: { addListener() {} },
      },
      runtime: {
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener() {} },
        onConnect: { addListener() {} },
      },
      windows: { get: async () => ({ state: 'normal' }), update: async () => {} },
      debugger: {
        attach: async () => {
          throw new Error('Debugger permission denied by policy');
        },
        detach: async () => {},
        sendCommand: async () => ({}),
      },
      tabs: {
        onUpdated: { addListener() {}, removeListener() {} },
        onRemoved: { addListener() {} },
        sendMessage: async (_tabId: number, payload: Record<string, unknown>) => {
          if (payload.type === 'ext:ensure_flow_prompt_filled') {
            return {
              ok: true,
              filled: true,
              baselineImageUrls: ['https://example.com/old.png'],
              baselineVideoUrls: [],
            };
          }
          return { ok: true };
        },
      },
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    Date,
    Math,
    Promise,
    Error,
    Array,
    Set,
    Map,
    RegExp,
    JSON,
    String,
    Number,
    Boolean,
    Object,
    URL,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(swScript, sandbox);

  const exportsObj = sandbox.__stagecutSwExports as {
    EXTENSION_VERSION: string;
    reassembleBase64Chunks: (chunks: string[]) => Uint8Array;
    driveFlowTabViaComputerUse: (
      tabId: number,
      opts: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };

  assert.equal(exportsObj.EXTENSION_VERSION, '2.5.0');

  // 1. Multi-chunk binary reassembly preserves exact bytes across uneven slice sizes
  const original = Buffer.alloc(131_077);
  for (let i = 0; i < original.length; i += 1) {
    original[i] = (i * 31 + 17) & 0xff;
  }
  const chunkSize = 40_000;
  const chunks: string[] = [];
  for (let offset = 0; offset < original.length; offset += chunkSize) {
    chunks.push(original.subarray(offset, Math.min(original.length, offset + chunkSize)).toString('base64'));
  }
  const merged = exportsObj.reassembleBase64Chunks(chunks);
  assert.equal(merged.length, original.length);
  assert.equal(
    createHash('sha256').update(merged).digest('hex'),
    createHash('sha256').update(original).digest('hex'),
  );

  // 2. Light dispatch fallback when CDP debugger attach is unavailable never throws
  const light = await exportsObj.driveFlowTabViaComputerUse(7, {
    mode: 'image',
    prompt: '35mm neon interrogation room',
    aspectRatio: '9:16',
    attachments: [{ fileName: 'ref.png', mimeType: 'image/png', dataBase64: 'AAAA' }],
    autoSubmit: true,
  });
  assert.equal(light.ok, true);
  assert.equal(light.submitted, false);
  assert.equal(light.injected, true);
  assert.match(String(light.message ?? ''), /轻派发/);
});

test('lease routing (auto + manual submit-time pin, no-lease -> catch pool, zero cross-shot pollution) & binary HTTP ingest', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-v3-flow-'));
  const dataRoot = path.join(tmpRoot, 'data');
  const projectsRoot = path.join(tmpRoot, 'projects');
  const poolDir = path.join(dataRoot, 'flow_catch_pool');

  resetActiveSlotStateForTests();
  resetPassiveVideoDedupeCacheForTests();
  configureCatchPoolDir(poolDir);

  const started = await startStageCutServer({
    host: '127.0.0.1',
    port: 0,
    isProd: true,
    dataRoot,
    projectsRoot,
    quiet: true,
  });

  try {
    const project = await projectStore.createProject({
      title: 'v3 Lease Routing Test',
      aspectRatio: '16:9',
      fps: 24,
    });
    const epId = project.defaultEpisodeId;
    const bible = await projectStore.saveBible(project.id, {
      schemaVersion: 1,
      characters: [
        {
          id: 'char_lin',
          name: '林默',
          boneStructurePrompt: 'lean jawline',
          mannequinColor: '#38bdf8',
          heightCm: 178,
          defaultVoice: 'zh-CN-YunxiNeural',
          variants: [{ id: 'v_default', name: '常态', wardrobePrompt: 'dark coat', status: 'draft' }],
        },
      ],
      locations: [],
      props: [],
    });
    const firstChar = bible.characters[0]!;
    const sb = await projectStore.saveStoryboard(project.id, epId, {
      schemaVersion: 1,
      episodeId: epId,
      title: 'EP01',
      scenes: [{ id: 'sc01', index: 1, title: 'Scene 1', locationId: 'loc_01', timeOfDay: 'night', summary: '' }],
      shots: [
        makeMinimalShot({ id: 'shot_01', index: 1 }),
        makeMinimalShot({ id: 'shot_02', index: 2 }),
      ],
    });
    const shot1 = sb.shots[0]!;
    const shot2 = sb.shots[1]!;

    const pngA = makeDistinctPngBuffer('left_bright');
    const pngB = makeDistinctPngBuffer('right_bright');
    const pngC = makeDistinctPngBuffer('checker');
    const fakeMp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

    // A. No active lease -> passive capture goes to Catch Pool (NEVER guessed into projects[0]!)
    clearActiveSlotLease();
    const unleased = await routeCapturedMedia({
      connector: 'flow',
      images: [{ mimeType: 'image/png', dataBase64: pngA.toString('base64'), fileName: 'unleased.png' }],
    });
    assert.equal(unleased.routed, 'pool');
    assert.equal(unleased.savedPaths.length, 0);
    assert.equal(unleased.pooledItems.length, 1);
    const poolList = await listCatchPool();
    assert.equal(poolList.length, 1);

    // Verify GET /api/connectors/catch-pool + preview endpoint + assign endpoint
    const poolHttp = await fetch(`${started.url}/api/connectors/catch-pool`);
    assert.equal(poolHttp.status, 200);
    const poolJson = (await poolHttp.json()) as { ok: boolean; items: Array<{ id: string; previewUrl: string }> };
    assert.equal(poolJson.ok, true);
    assert.equal(poolJson.items.length, 1);
    const fileRes = await fetch(`${started.url}${poolJson.items[0]!.previewUrl}`);
    assert.equal(fileRes.status, 200);
    assert.equal(Buffer.from(await fileRes.arrayBuffer()).equals(pngA), true);

    // Assign pooled image to Gate 1 character_master
    const assigned = await assignCatchPoolItemToSlot(poolJson.items[0]!.id, {
      projectId: project.id,
      episodeId: epId,
      gate: 'gate1_cast_sets',
      targetRole: 'character_master',
      targetEntityId: firstChar.id,
      label: `${firstChar.name} · 定妆母版`,
    });
    assert.equal(assigned.ok, true);
    assert.equal(assigned.savedPaths.length, 1);
    assert.equal((await listCatchPool()).length, 0);

    // B. Submit-time lease pin prevents cross-shot pollution:
    // Arm Shot #01 for Keyframe A -> record lease1 -> switch live focus to Shot #02 -> deliver image tagged with lease1
    const putLease1 = await fetch(`${started.url}/api/connectors/active-slot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        episodeId: epId,
        gate: 'gate3_dailies',
        targetRole: 'shot_keyframe_a',
        shotId: shot1.id,
        targetEntityId: shot1.id,
        label: '镜 #01 · 首帧 A',
      }),
    });
    assert.equal(putLease1.status, 200);
    const { lease: lease1 } = (await putLease1.json()) as { ok: boolean; lease: { leaseId: string } };

    // Director now focuses Shot #02 while Shot #01 is still rendering in Flow
    setActiveSlotLease({
      projectId: project.id,
      episodeId: epId,
      gate: 'gate3_dailies',
      targetRole: 'shot_keyframe_a',
      shotId: shot2.id,
      targetEntityId: shot2.id,
      label: '镜 #02 · 首帧 A',
    });

    const delivered = await routeCapturedMedia({
      connector: 'flow',
      leaseId: lease1.leaseId,
      images: [{ mimeType: 'image/png', dataBase64: pngB.toString('base64'), fileName: 'shot1_kf.png' }],
    });
    assert.equal(delivered.routed, 'slot');
    const sbAfter = await projectStore.getStoryboard(project.id, epId);
    const s1After = sbAfter.shots.find((s) => s.id === shot1.id)!;
    const s2After = sbAfter.shots.find((s) => s.id === shot2.id)!;
    assert.equal(s1After.keyframeACandidates.length, 1, 'Shot #01 must receive its submitted batch');
    assert.equal(s2After.keyframeACandidates.length, 0, 'Shot #02 must NOT be polluted by Shot #01 render');

    // B2. Bounced reference master (pngA already archived in char_lin) MUST be blocked by dHash filter
    const bounced = await routeCapturedMedia({
      connector: 'flow',
      leaseId: lease1.leaseId,
      images: [{ mimeType: 'image/png', dataBase64: pngA.toString('base64'), fileName: 'bounced_ref.png' }],
    });
    assert.equal(bounced.routed, 'skipped');
    assert.equal(bounced.skippedDuplicateCount, 1);

    // C. Binary HTTP ingest (`POST /api/connectors/ingest-binary`) allows extension Origin, blocks foreign Origin
    const vidLease = setActiveSlotLease({
      projectId: project.id,
      episodeId: epId,
      gate: 'gate3_dailies',
      targetRole: 'general',
      shotId: shot2.id,
      label: '镜 #02 · 视频 Take',
    });

    const foreignRes = await fetch(`${started.url}/api/connectors/ingest-binary`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'video/mp4',
      },
      body: fakeMp4,
    });
    assert.equal(foreignRes.status, 403);

    const extRes = await fetch(`${started.url}/api/connectors/ingest-binary`, {
      method: 'POST',
      headers: {
        Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'Content-Type': 'video/mp4',
        'X-StageCut-Connector': 'flow',
        'X-StageCut-Kind': 'video',
        'X-StageCut-Lease-Id': vidLease.leaseId,
        'X-StageCut-FileName': encodeURIComponent('veo_take.mp4'),
      },
      body: fakeMp4,
    });
    assert.equal(extRes.status, 200);
    const extJson = (await extRes.json()) as { ok: boolean; routed: string; savedPaths: string[] };
    assert.equal(extJson.ok, true);
    assert.equal(extJson.routed, 'slot');
    assert.equal(extJson.savedPaths.length, 1);

    // Also test ingestBinaryFromConnector direct image to incompatible general+shotId lease -> Catch Pool
    const imgWhileVideoArmed = await ingestBinaryFromConnector({
      buffer: pngC,
      kind: 'image',
      mimeType: 'image/png',
      connector: 'flow',
      leaseId: vidLease.leaseId,
      fileName: 'extra.png',
    });
    assert.equal(imgWhileVideoArmed.routed, 'pool');
  } finally {
    await started.close();
    configureCatchPoolDir(null);
    resetActiveSlotStateForTests();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('frame relay timestamp math (cut_point vs physical_end) and dedupe bypass when tail matches prev Keyframe B', async () => {
  // 1. Pure timestamp calculations aligned with exportHelpers.getEffectiveShotFrames
  const shotShort = makeMinimalShot({ durationSec: 4, trimInSec: 0 });
  assert.equal(computeRelayExtractTimestampSec(shotShort, 8.0, 'cut_point'), 3.958);
  assert.equal(computeRelayExtractTimestampSec(shotShort, 8.0, 'physical_end'), 7.958);

  const shotTrimmed = makeMinimalShot({ durationSec: 8, trimInSec: 1.5, trimOutSec: 5.5 });
  assert.equal(computeRelayExtractTimestampSec(shotTrimmed, 8.0, 'cut_point'), 5.458);
  assert.equal(computeRelayExtractTimestampSec(shotTrimmed, 8.0, 'physical_end'), 7.958);

  const shotTiny = makeMinimalShot({ durationSec: 0.02 });
  assert.ok(computeRelayExtractTimestampSec(shotTiny, 0.02, 'cut_point') >= 0);

  // 2. Dedupe bypass: relayed PNG is byte-identical to Shot #01's archived Keyframe B,
  //    yet MUST still land in Shot #02 keyframeACandidates without being rejected by perceptual dedupe!
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-v3-relay-'));
  const dataRoot = path.join(tmpRoot, 'data');
  const projectsRoot = path.join(tmpRoot, 'projects');
  projectStore.configureRuntimePaths({ dataRoot, projectsRoot });

  try {
    await projectStore.ensureProjectsRoot();
    const project = await projectStore.createProject({
      title: 'v3 Frame Relay Test',
      aspectRatio: '2.39:1',
      fps: 24,
    });
    const epId = project.defaultEpisodeId;
    const projectDir = projectStore.getProjectDir(project.id);
    const sb = await projectStore.saveStoryboard(project.id, epId, {
      schemaVersion: 1,
      episodeId: epId,
      title: 'EP01',
      scenes: [{ id: 'sc01', index: 1, title: 'Scene 1', locationId: 'loc_01', timeOfDay: 'night', summary: '' }],
      shots: [
        makeMinimalShot({ id: 'shot_01', index: 1, durationSec: 4 }),
        makeMinimalShot({ id: 'shot_02', index: 2, durationSec: 4 }),
      ],
    });
    const shot1 = sb.shots[0]!;
    const shot2 = sb.shots[1]!;

    // Seed Shot #01 with Keyframe B + active video
    const identicalPng = buildFallbackSlatePngBuffer(1920, 804, 9);
    const kfBRel = path.posix.join(STUDIO_DIRS.keyframes, 'shot1_kfB.png');
    const vidRel = path.posix.join(STUDIO_DIRS.videos, 'shot1_take.mp4');
    await fs.mkdir(path.join(projectDir, STUDIO_DIRS.keyframes), { recursive: true });
    await fs.mkdir(path.join(projectDir, STUDIO_DIRS.videos), { recursive: true });
    await fs.writeFile(path.join(projectDir, ...kfBRel.split('/')), identicalPng);
    await fs.writeFile(path.join(projectDir, ...vidRel.split('/')), Buffer.from('fake-mp4-bytes'));

    await projectStore.updateStoryboard(project.id, epId, (board) => {
      const s1 = board.shots.find((s) => s.id === shot1.id)!;
      s1.durationSec = 4;
      s1.interpolationMode = 'start_end';
      s1.keyframeBCandidates.push({
        id: 'cand_s1_b',
        path: kfBRel,
        source: 'flow',
        createdAt: new Date().toISOString(),
      });
      s1.activeKeyframeBId = 'cand_s1_b';
      s1.videoCandidates.push({
        id: 'vid_s1',
        path: vidRel,
        source: 'flow',
        durationSec: 8,
        createdAt: new Date().toISOString(),
      });
      s1.activeVideoId = 'vid_s1';
      return true;
    });

    let capturedExtractAt = -1;
    let capturedDims: [number, number] = [0, 0];
    const relay = await relayPreviousShotLastFrame({
      projectId: project.id,
      episodeId: epId,
      shotId: shot2.id,
      mode: 'cut_point',
      probeDurationFn: async () => 8.0,
      extractFrameFn: async (input) => {
        capturedExtractAt = input.extractAtSec;
        capturedDims = [input.width, input.height];
        await fs.mkdir(input.outDirAbs, { recursive: true });
        // Write byte-identical PNG to Shot #01's Keyframe B to prove perceptual dedupe is bypassed
        await fs.writeFile(path.join(input.outDirAbs, input.outFileName), identicalPng);
      },
    });

    assert.equal(relay.ok, true);
    assert.equal(relay.sourceShotId, shot1.id);
    assert.equal(capturedExtractAt, 3.958);
    assert.deepEqual(capturedDims, [1920, 804], '2.39:1 must stay divisible by 4 (1920x804)');
    assert.ok(relay.candidate.path.startsWith(`${STUDIO_DIRS.keyframes}/RELAY_`));
    const updatedShot2 = relay.storyboard.shots.find((s) => s.id === shot2.id)!;
    assert.equal(updatedShot2.activeKeyframeAId, relay.candidate.id);
    assert.equal(updatedShot2.keyframeACandidates.some((c) => c.id === relay.candidate.id), true);
    assert.equal(updatedShot2.status, 'keyframe_ready');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('A3 BGM dialogue-interval envelope ducking uses dialogueDurationSec, ramps smoothly, preserves BgmMuteWindow, and validates in FFmpeg', () => {
  const filters = buildBgmDuckingFilterExpressions({
    items: [
      // 6s shot with only 1.8s of actual spoken dialogue -> must duck [2.000, 3.800], NOT [2.000, 8.000]!
      { startSec: 2.0, durationSec: 6.0, dialogueAbsPath: '/tmp/a.mp3', dialogueDurationSec: 1.8 },
      // Adjacent dialogue within attack+release gap (starts at 4.1s, prev ended 3.8s -> gap 0.3s <= 0.5s) -> merges!
      { startSec: 4.1, durationSec: 2.0, dialogueAbsPath: '/tmp/b.mp3', dialogueDurationSec: 1.2 },
      // Separate later dialogue
      { startSec: 9.0, durationSec: 3.0, dialogueText: '单独台词', dialogueDurationSec: 1.5 },
    ],
    totalDurationSec: 14.0,
    baseLinearGain: 0.4,
    duckUnderDialogue: true,
    muteWindows: [{ startSec: 6.5, endSec: 7.5 }],
  });

  const duckFilters = filters.filter((f) => f.includes(':eval=frame'));
  assert.equal(duckFilters.length, 2, 'Overlapping ramp windows must merge into 1 envelope + 1 separate');
  // Merged window 1: [2.000, 5.300] with attack [1.850, 2.000] and release [5.300, 5.650]
  assert.match(duckFilters[0]!, /between\(t,2\.000,5\.300\),0\.30/);
  assert.match(duckFilters[0]!, /between\(t,1\.850,2\.000\),1-0\.70\*\(t-1\.850\)\/0\.150/);
  assert.match(duckFilters[0]!, /between\(t,5\.300,5\.650\),0\.30\+0\.70\*\(t-5\.300\)\/0\.350/);
  // Window 2: [9.000, 10.500]
  assert.match(duckFilters[1]!, /between\(t,9\.000,10\.500\),0\.30/);
  // BgmMuteWindow preserved verbatim
  assert.ok(filters.includes("volume=0:enable='between(t,6.50,7.50)'"));
  // Ensure old whole-shot hard step is gone
  assert.equal(filters.some((f) => f.includes("volume=0.30:enable=")), false);

  // If FFmpeg is installed on this host, prove FFmpeg parses & executes the exact filtergraph cleanly!
  const probe = spawnSync('ffmpeg', ['-version'], { windowsHide: true });
  if (probe.status === 0) {
    const run = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-t',
        '14',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-af',
        filters.join(','),
        '-f',
        'null',
        '-',
      ],
      { windowsHide: true, encoding: 'utf8' },
    );
    assert.equal(run.status, 0, `FFmpeg rejected ducking filtergraph: ${run.stderr}`);
  }
});

test('NotebookLM lorePackService builds canonical Lore Pack Markdown and degrades cleanly offline', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-v3-lore-'));
  const dataRoot = path.join(tmpRoot, 'data');
  const projectsRoot = path.join(tmpRoot, 'projects');
  projectStore.configureRuntimePaths({ dataRoot, projectsRoot });

  try {
    await projectStore.ensureProjectsRoot();
    const project = await projectStore.createProject({
      title: '雨夜谜案',
      synopsis: '审讯室内的三分钟反转',
      aspectRatio: '9:16',
    });

    const built = await buildAndSaveLorePack(project.id);
    assert.equal(built.ok, true);
    assert.equal(built.relativePath, LORE_PACK_RELATIVE_PATH);
    const absPack = path.join(projectStore.getProjectDir(project.id), ...built.relativePath.split('/'));
    const md = await fs.readFile(absPack, 'utf8');
    assert.match(md, /雨夜谜案/);
    assert.match(md, /角色骨相与服装变体圣经/);
    assert.match(md, /场地罗盘与光效圣经/);
    assert.match(md, /分镜连戏台账/);

    // Offline NotebookLM ask returns dispatched:false gracefully without throwing or needing API keys
    const askRes = await askNotebookLmForProject({
      projectId: project.id,
      question: '主角此刻手里拿着什么道具？',
    });
    assert.equal(askRes.ok, true);
    assert.equal(askRes.dispatched, false);
    assert.ok(askRes.message.length > 0);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('downloadsIngest routes image downloads to Gate 1 Bible slot and audio downloads to episode BGM via ActiveSlotLease', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-v3-dl-'));
  const dataRoot = path.join(tmpRoot, 'data');
  const projectsRoot = path.join(tmpRoot, 'projects');
  const downloadsDir = path.join(tmpRoot, 'Downloads');
  await fs.mkdir(downloadsDir, { recursive: true });

  resetActiveSlotStateForTests();
  configureCatchPoolDir(path.join(dataRoot, 'flow_catch_pool'));

  const started = await startStageCutServer({
    host: '127.0.0.1',
    port: 0,
    isProd: true,
    dataRoot,
    projectsRoot,
    quiet: true,
  });

  try {
    await projectStore.saveSettings({
      downloadsWatchDir: downloadsDir,
      autoIngestDownloads: true,
    });
    const project = await projectStore.createProject({
      title: 'v3 Downloads Lease Test',
      aspectRatio: '9:16',
    });
    const epId = project.defaultEpisodeId;
    await projectStore.saveBible(project.id, {
      schemaVersion: 1,
      characters: [
        {
          id: 'char_lead',
          name: '苏晴',
          boneStructurePrompt: 'sharp brow',
          mannequinColor: '#f43f5e',
          heightCm: 168,
          defaultVoice: 'zh-CN-XiaoxiaoNeural',
          variants: [{ id: 'v_01', name: '常服', wardrobePrompt: 'trench coat', status: 'draft' }],
        },
      ],
      locations: [],
      props: [],
    });

    // 1. Arm Gate 1 Bible slot -> drop PNG in Downloads -> scan -> mounts into character_master
    setActiveSlotLease({
      projectId: project.id,
      episodeId: epId,
      gate: 'gate1_cast_sets',
      targetRole: 'character_master',
      targetEntityId: 'char_lead',
      label: '苏晴 · 母版',
    });
    await fs.writeFile(path.join(downloadsDir, 'flow_suqing_master.png'), makeDistinctPngBuffer('left_bright'));

    const scanImgRes = await fetch(`${started.url}/api/projects/${project.id}/ingest/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeId: epId }),
    });
    assert.equal(scanImgRes.status, 200);
    const scanImgJson = (await scanImgRes.json()) as { ok: boolean; ingestedCount: number };
    assert.equal(scanImgJson.ok, true);
    assert.equal(scanImgJson.ingestedCount, 1);

    const bibleAfter = await projectStore.getBible(project.id);
    assert.ok(bibleAfter.characters[0]?.masterImage?.includes('flow_suqing_master'));

    // 2. Arm Gate 2 BGM slot -> drop WAV in Downloads -> scan -> mounts into bgmCandidates
    setActiveSlotLease({
      projectId: project.id,
      episodeId: epId,
      gate: 'gate2_animatic',
      targetRole: 'episode_bgm',
      label: 'EP01 · 配乐',
    });
    // Minimal 44-byte WAV header + 160 bytes silence
    const wavBuf = Buffer.alloc(204);
    wavBuf.write('RIFF', 0, 'ascii');
    wavBuf.writeUInt32LE(196, 4);
    wavBuf.write('WAVEfmt ', 8, 'ascii');
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(1, 22);
    wavBuf.writeUInt32LE(16000, 24);
    wavBuf.writeUInt32LE(32000, 28);
    wavBuf.writeUInt16LE(2, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36, 'ascii');
    wavBuf.writeUInt32LE(160, 40);
    await fs.writeFile(path.join(downloadsDir, 'flowmusic_noir_theme.wav'), wavBuf);

    const scanBgmRes = await fetch(`${started.url}/api/projects/${project.id}/ingest/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeId: epId }),
    });
    assert.equal(scanBgmRes.status, 200);
    const scanBgmJson = (await scanBgmRes.json()) as { ok: boolean; ingestedCount: number };
    assert.equal(scanBgmJson.ok, true);
    assert.equal(scanBgmJson.ingestedCount, 1);

    const sbAfter = await projectStore.getStoryboard(project.id, epId);
    assert.ok((sbAfter.bgmCandidates?.length ?? 0) >= 1);
  } finally {
    await started.close();
    configureCatchPoolDir(null);
    resetActiveSlotStateForTests();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
