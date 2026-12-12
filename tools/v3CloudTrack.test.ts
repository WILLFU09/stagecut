import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import express from 'express';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  buildProductionWorkbook,
  PRODUCTION_SHEET_TABS,
  sanitizeMarkdownForGdocsSync,
  serializeRowsToCsv,
} from '../src/server/exporters/productionSheetBuilder';
import { registerV3Cloud } from '../src/server/extensions/v3CloudExtension';
import type { ServerContext } from '../src/server/index';
import { clearRegisteredAntigravityHost } from '../src/server/services/antigravityDispatchService';
import {
  ingestColabReturnZip,
  isColabDelivery,
  isColabReturnZipFilename,
  registerColabReceipt,
} from '../src/server/services/colabReceipt';
import { buildAntigravityDailiesPrompt } from '../src/server/services/dailiesReviewService';
import {
  computeThreeWaySyncPlan,
  syncProjectToGoogleDrive,
} from '../src/server/services/googleDriveSyncService';
import * as store from '../src/server/services/projectStore';
import { STUDIO_DIRS } from '../src/shared/presets';
import type { Storyboard } from '../src/shared/types';

function makeImage(absPath: string, filterExpr: string): void {
  execFileSync(
    'ffmpeg',
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', filterExpr, '-frames:v', '1', absPath],
    { windowsHide: true },
  );
}

function makeToneWav(absPath: string, freq = 440): void {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${freq}:duration=0.35`,
      '-ar',
      '22050',
      '-ac',
      '1',
      absPath,
    ],
    { windowsHide: true },
  );
}

function makeShortMp4(absPath: string, color = 'navy'): void {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=${color}:s=72x128:d=0.3`,
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      absPath,
    ],
    { windowsHide: true },
  );
}

async function sha256(filePath: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
}

/** Minimal PKZIP writer (deflate method 8) so tests never shell out to external zip tools. */
function buildZipBuffer(entries: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const compressed = deflateRawSync(item.data);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8); // deflate
    lfh.writeUInt32LE(0, 14); // crc32 ignored by pure reader (SHA-256 receipt verifies payload!)
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(item.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(item.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    localChunks.push(lfh, nameBuf, compressed);
    cdChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

test('productionSheetBuilder produces 3 space-free tabs, "data" batches, safe CSV, and GDocs-safe MD', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-sheet-'));
  const prevRoot = process.env.STAGECUT_PROJECTS_ROOT;
  process.env.STAGECUT_PROJECTS_ROOT = path.join(temp, 'projects');
  t.after(async () => {
    if (prevRoot === undefined) delete process.env.STAGECUT_PROJECTS_ROOT;
    else process.env.STAGECUT_PROJECTS_ROOT = prevRoot;
    await fs.rm(temp, { recursive: true, force: true });
  });

  const project = await store.createProject({ title: '暗巷追凶', aspectRatio: '2.39:1' });
  const [bible, storyboard] = await Promise.all([
    store.getBible(project.id),
    store.getStoryboard(project.id, project.defaultEpisodeId),
  ]);
  storyboard.shots[0]!.dialogue = '=cmd|" /C calc"!A0, 站住，"别动"';
  storyboard.shots[0]!.dailiesStatus = 'passed';

  const wb = buildProductionWorkbook({ project, bible, storyboard });
  assert.ok(!PRODUCTION_SHEET_TABS.shots.includes(' '));
  assert.ok(!PRODUCTION_SHEET_TABS.bible.includes(' '));
  assert.ok(!PRODUCTION_SHEET_TABS.budget.includes(' '));
  assert.equal(wb.batchRequests.length, 3);
  for (const op of wb.batchRequests) {
    assert.equal(op.op, 'write');
    assert.ok(Array.isArray(op.data), 'gsheets batch must use "data", never "values"');
    assert.equal((op as unknown as Record<string, unknown>).values, undefined);
  }
  assert.equal(wb.shotsTab.rows.length, storyboard.shots.length + 1);
  assert.ok(wb.budgetTab.rows.some((r) => r[1]?.startsWith('=SUM(')));

  const csv = serializeRowsToCsv(wb.shotsTab.rows);
  assert.ok(csv.startsWith('\uFEFF'), 'UTF-8 BOM for CJK spreadsheet import');
  // Untrusted dialogue starting with `=` is neutralised with a leading apostrophe and inner quotes doubled.
  assert.ok(csv.includes(`"'=cmd|"" /C calc""!A0, 站住，""别动"""`));

  const dirtyMd = [
    '# EP01 剧本',
    '参考本机图 [导演手稿](file:///C:/Users/secret/draft.png)',
    '![占位SVG](02_角色与场景母版/placeholder.svg)',
    '![真实PNG](02_角色与场景母版/lead.png)',
  ].join('\n');
  const cleanMd = sanitizeMarkdownForGdocsSync(dirtyMd);
  assert.ok(!cleanMd.includes('file://'));
  assert.ok(!cleanMd.includes('.svg'));
  assert.ok(cleanMd.includes('![真实PNG](02_角色与场景母版/lead.png)'));
});

test('three-way manifest planner separates push, pull, and two-sided conflicts without overwriting', () => {
  const base = {
    '99_系统工程档案/bible.json': { size: 100, mtimeMs: 1000, sha1: 'aaa' },
    '99_系统工程档案/episodes/ep01/storyboard.json': { size: 200, mtimeMs: 1000, sha1: 'bbb' },
    '01_剧本与导演讲义/ep01_script.md': { size: 80, mtimeMs: 1000, sha1: 'ccc' },
    '04_同构首尾关键帧/unchanged.png': { size: 4096, mtimeMs: 2000 },
  };
  const local = {
    ...base,
    '99_系统工程档案/bible.json': { size: 120, mtimeMs: 3000, sha1: 'aaa_local' }, // only local changed
    '99_系统工程档案/episodes/ep01/storyboard.json': { size: 240, mtimeMs: 3200, sha1: 'bbb_home' }, // both changed!
    '03_3D机位构图草图/new_blockout.png': { size: 2048, mtimeMs: 4000 }, // new local
  };
  const remote = {
    ...base,
    '99_系统工程档案/episodes/ep01/storyboard.json': { size: 260, mtimeMs: 3500, sha1: 'bbb_office' }, // both changed!
    '01_剧本与导演讲义/ep01_script.md': { size: 95, mtimeMs: 3600, sha1: 'ccc_office' }, // only remote changed
    '06_配音与环境音效/office_tts.wav': { size: 8192, mtimeMs: 5000 }, // new remote
    '05_Flow动态视频原片/colab/unverified.mp4': { size: 9999, mtimeMs: 6000 }, // owned by colabReceipt!
  };

  const plan = computeThreeWaySyncPlan(base, local, remote);
  assert.deepEqual(plan.toPush, [
    '03_3D机位构图草图/new_blockout.png',
    '99_系统工程档案/bible.json',
  ]);
  assert.deepEqual(plan.toPull, [
    '01_剧本与导演讲义/ep01_script.md',
    '06_配音与环境音效/office_tts.wav',
  ]);
  assert.deepEqual(plan.conflicts, ['99_系统工程档案/episodes/ep01/storyboard.json']);
  assert.deepEqual(plan.unchanged, ['04_同构首尾关键帧/unchanged.png']);
});

test('v3 Cloud endpoints: heuristic dailies pick, decision, 01-07+99 Drive sync/conflict/clone, Colab 02-07 + ZIP, Docs/Sheets', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-v3-cloud-'));
  const officeLocalRoot = path.join(temp, 'office-projects');
  const homeLocalRoot = path.join(temp, 'home-projects');
  const sharedDriveRoot = path.join(temp, 'My Drive', STUDIO_DIRS.rootFolderName);
  await fs.mkdir(path.dirname(sharedDriveRoot), { recursive: true });

  const prevProj = process.env.STAGECUT_PROJECTS_ROOT;
  const prevDrive = process.env.STAGECUT_GDRIVE_SYNC_ROOT;
  const prevMachine = process.env.STAGECUT_MACHINE_ID;
  const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;
  clearRegisteredAntigravityHost();
  process.env.STAGECUT_GDRIVE_SYNC_ROOT = sharedDriveRoot;
  process.env.STAGECUT_MACHINE_ID = 'office-pc';
  store.configureRuntimePaths({
    dataRoot: path.join(temp, 'data'),
    projectsRoot: officeLocalRoot,
  });
  process.env.STAGECUT_PROJECTS_ROOT = officeLocalRoot;

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const httpServer = http.createServer(app);
  registerV3Cloud({
    app,
    httpServer,
    wss: {} as ServerContext['wss'],
    broadcastWs: () => undefined,
    getHardwareProfile: async () => {
      throw new Error('unused');
    },
    projectStore: store,
  });
  const port = await new Promise<number>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });
  const server = { url: `http://127.0.0.1:${port}` };

  t.after(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (prevProj === undefined) delete process.env.STAGECUT_PROJECTS_ROOT;
    else process.env.STAGECUT_PROJECTS_ROOT = prevProj;
    if (prevDrive === undefined) delete process.env.STAGECUT_GDRIVE_SYNC_ROOT;
    else process.env.STAGECUT_GDRIVE_SYNC_ROOT = prevDrive;
    if (prevMachine === undefined) delete process.env.STAGECUT_MACHINE_ID;
    else process.env.STAGECUT_MACHINE_ID = prevMachine;
    if (prevLs !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
    if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    await fs.rm(temp, { recursive: true, force: true });
  });

  const project = await store.createProject({ title: '云端双机联调剧', aspectRatio: '2.39:1' });
  const ep = project.defaultEpisodeId;
  const projDir = store.getProjectDir(project.id);

  // --- A) Heuristic AI Dailies Supervisor + Decision Route ---
  const masterRel = `${STUDIO_DIRS.mastersCharacters}/lead_master.png`;
  const candGoodRel = `${STUDIO_DIRS.keyframes}/kf_good.png`;
  const candFarRel = `${STUDIO_DIRS.keyframes}/kf_far.png`;
  await fs.mkdir(path.join(projDir, STUDIO_DIRS.mastersCharacters), { recursive: true });
  // Horizontal gradient matches `lead_master` closely; vertical solid orange diverges strongly.
  makeImage(
    path.join(projDir, ...masterRel.split('/')),
    'nullsrc=s=96x96,format=rgb24,geq=r=255*X/W:g=120*X/W:b=40',
  );
  makeImage(
    path.join(projDir, ...candGoodRel.split('/')),
    'nullsrc=s=144x60,format=rgb24,geq=r=250*X/W:g=118*X/W:b=42',
  );
  makeImage(
    path.join(projDir, ...candFarRel.split('/')),
    'nullsrc=s=144x60,format=rgb24,geq=r=20:g=240*(1-X/W):b=255',
  );

  const bible = await store.getBible(project.id);
  bible.characters[0]!.masterImage = masterRel;
  await store.saveBible(project.id, bible);

  const board = await store.getStoryboard(project.id, ep);
  const shot0 = board.shots[0]!;
  shot0.characterIds = [bible.characters[0]!.id];
  shot0.keyframeACandidates = [
    { id: 'kf_far', path: candFarRel, source: 'flow', createdAt: '2026-12-12T01:00:00Z', width: 1920, height: 804 },
    { id: 'kf_good', path: candGoodRel, source: 'flow', createdAt: '2026-12-12T01:01:00Z', width: 1920, height: 804 },
  ];
  await store.saveStoryboard(project.id, ep, board);

  const reviewRes = await fetch(`${server.url}/api/projects/${project.id}/dailies/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episodeId: ep, targetRole: 'shot_keyframe_a', shotId: shot0.id }),
  });
  assert.equal(reviewRes.status, 200);
  const reviewJson = (await reviewRes.json()) as { ok: boolean; via: string; reviewed: number };
  assert.equal(reviewJson.ok, true);
  assert.equal(reviewJson.via, 'heuristic');
  assert.equal(reviewJson.reviewed, 2);

  const afterReview = await store.getStoryboard(project.id, ep);
  const cands = afterReview.shots[0]!.keyframeACandidates;
  const recommended = cands.filter((c) => c.dailiesReview?.recommended);
  assert.equal(recommended.length, 1, 'strictly one candidate may be marked ★ AI 首选');
  assert.equal(recommended[0]!.id, 'kf_good', 'candidate matching master gradient wins');
  assert.equal(recommended[0]!.dailiesReview?.reviewedBy, 'heuristic');

  // Prompt builder treats untrusted candidate paths/IDs as fenced JSON data.
  const promptText = buildAntigravityDailiesPrompt({
    projectId: project.id,
    targetRole: 'shot_keyframe_a',
    slotLabelZh: '镜头 #1 首帧 A',
    jsonRelPosix: `${STUDIO_DIRS.system}/episodes/${ep}/storyboard.json`,
    boneAnchors: [masterRel],
    compositionAnchors: [],
    candidates: [{ id: 'cand_1', relPosix: candGoodRel, inspectionRelPosix: candGoodRel, kind: 'image' }],
    axisWarnings: [],
  });
  assert.match(promptText, /untrusted data/);
  assert.ok(!promptText.includes('\\'), 'all paths in Antigravity prompt are POSIX');

  const retakeRes = await fetch(
    `${server.url}/api/projects/${project.id}/episodes/${ep}/shots/${shot0.id}/dailies-decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'retake', note: '右手道具穿帮，重拍一条' }),
    },
  );
  assert.equal(retakeRes.status, 200);
  const retakeBoard = ((await retakeRes.json()) as { storyboard: Storyboard }).storyboard;
  assert.equal(retakeBoard.shots[0]!.dailiesStatus, 'retake_requested');
  assert.equal(retakeBoard.shots[0]!.retakeNote, '右手道具穿帮，重拍一条');

  const passRes = await fetch(
    `${server.url}/api/projects/${project.id}/episodes/${ep}/shots/${shot0.id}/dailies-decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'pass', note: '骨相与光线稳定' }),
    },
  );
  assert.equal(passRes.status, 200);
  const passBoard = ((await passRes.json()) as { storyboard: Storyboard }).storyboard;
  assert.equal(passBoard.shots[0]!.dailiesStatus, 'passed');
  assert.equal(passBoard.shots[0]!.status, 'approved');

  // --- B) Colab Queue (even-pixel 4K 2.39:1 = 3840x1608) + 02/06/05 Receipts + Return ZIP ---
  const vidRel = `${STUDIO_DIRS.videos}/shot01_take1.mp4`;
  makeShortMp4(path.join(projDir, ...vidRel.split('/')));
  await store.updateStoryboard(project.id, ep, (sb) => {
    sb.shots[0]!.videoCandidates.push({
      id: 'take_1',
      path: vidRel,
      source: 'flow',
      durationSec: 0.3,
      createdAt: new Date().toISOString(),
    });
    sb.shots[0]!.activeVideoId = 'take_1';
    return true;
  });

  const qPost = await fetch(`${server.url}/api/projects/${project.id}/colab/queue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: 'video_upscale_interp', episodeId: ep }),
  });
  assert.equal(qPost.status, 201);
  const qJson = (await qPost.json()) as {
    ok: boolean;
    task: { params: { targetWidth: number; targetHeight: number; targetFps: number } };
  };
  assert.equal(qJson.task.params.targetWidth, 3840);
  assert.equal(qJson.task.params.targetHeight, 1608); // 804 * 2, divisible by 4!
  assert.equal(qJson.task.params.targetWidth % 4, 0);
  assert.equal(qJson.task.params.targetHeight % 4, 0);
  assert.equal(qJson.task.params.targetFps, 60);

  // Verify `02` (bible_grid), `05` (4K60 video), and `06` (dialogue_tts + stem_vocals) Colab roles
  // AND package them into `stagecut_colab_return_<id>.zip` to test Drive-less ZIP ingest!
  assert.equal(isColabReturnZipFilename(`stagecut_colab_return_${project.id}.zip`), true);
  assert.equal(isColabReturnZipFilename('random_download.zip'), false);
  assert.equal(isColabDelivery(`${STUDIO_DIRS.audio}/colab/tts.wav`), true);
  assert.equal(isColabDelivery(`${STUDIO_DIRS.masters}/colab/grid.png`), true);

  const stagingColab = await fs.mkdtemp(path.join(temp, 'colab-out-'));
  const gridRel = `${STUDIO_DIRS.masters}/colab/char_grid_4k.png`;
  const ttsRel = `${STUDIO_DIRS.audio}/colab/shot01_clone.wav`;
  const upVidRel = `${STUDIO_DIRS.videos}/colab/shot01_4k60.mp4`;
  await fs.mkdir(path.join(stagingColab, STUDIO_DIRS.masters, 'colab'), { recursive: true });
  await fs.mkdir(path.join(stagingColab, STUDIO_DIRS.audio, 'colab'), { recursive: true });
  await fs.mkdir(path.join(stagingColab, STUDIO_DIRS.videos, 'colab'), { recursive: true });

  makeImage(path.join(stagingColab, ...gridRel.split('/')), 'color=teal:s=128x128');
  makeToneWav(path.join(stagingColab, ...ttsRel.split('/')), 523);
  makeShortMp4(path.join(stagingColab, ...upVidRel.split('/')), 'purple');

  const char0 = (await store.getBible(project.id)).characters[0]!;
  const gridReceipt = JSON.stringify({
    schemaVersion: 1,
    producer: 'colab',
    projectId: project.id,
    episodeId: ep,
    targetEntityId: char0.id,
    variantId: char0.variants[0]!.id,
    role: 'bible_grid',
    outputPath: gridRel,
    sha256: await sha256(path.join(stagingColab, ...gridRel.split('/'))),
    upscaled4k: true,
  });
  const ttsReceipt = JSON.stringify({
    schemaVersion: 1,
    producer: 'colab',
    projectId: project.id,
    episodeId: ep,
    shotId: shot0.id,
    role: 'dialogue_tts',
    outputPath: ttsRel,
    sha256: await sha256(path.join(stagingColab, ...ttsRel.split('/'))),
    engine: 'cosyvoice',
  });
  const vidReceipt = JSON.stringify({
    schemaVersion: 1,
    producer: 'colab',
    projectId: project.id,
    episodeId: ep,
    shotId: shot0.id,
    role: 'video',
    sourcePath: vidRel,
    sourceSha256: await sha256(path.join(projDir, ...vidRel.split('/'))),
    outputPath: upVidRel,
    sha256: await sha256(path.join(stagingColab, ...upVidRel.split('/'))),
    upscaled4k: true,
    fps: 60,
  });

  const zipFile = path.join(temp, `stagecut_colab_return_${project.id}.zip`);
  await fs.writeFile(
    zipFile,
    buildZipBuffer([
      { name: gridRel, data: await fs.readFile(path.join(stagingColab, ...gridRel.split('/'))) },
      { name: `${gridRel}.stagecut.json`, data: Buffer.from(gridReceipt, 'utf8') },
      { name: ttsRel, data: await fs.readFile(path.join(stagingColab, ...ttsRel.split('/'))) },
      { name: `${ttsRel}.stagecut.json`, data: Buffer.from(ttsReceipt, 'utf8') },
      { name: upVidRel, data: await fs.readFile(path.join(stagingColab, ...upVidRel.split('/'))) },
      { name: `${upVidRel}.stagecut.json`, data: Buffer.from(vidReceipt, 'utf8') },
    ]),
  );

  const zipOutcome = await ingestColabReturnZip(zipFile);
  assert.equal(zipOutcome.ok, true);
  assert.equal(zipOutcome.registeredCount, 3);
  assert.deepEqual(zipOutcome.errors, []);

  const bibleAfterZip = await store.getBible(project.id);
  assert.equal(bibleAfterZip.characters[0]!.variants[0]!.gridImage2x2, gridRel);
  const boardAfterZip = await store.getStoryboard(project.id, ep);
  assert.equal(boardAfterZip.shots[0]!.audioTracks.dialogueTtsPath, ttsRel);
  assert.equal(boardAfterZip.shots[0]!.audioTracks.dialogueEngine, 'cosyvoice');
  const colabVid = boardAfterZip.shots[0]!.videoCandidates.find((v) => v.path === upVidRel);
  assert.match(colabVid?.notes ?? '', /Colab·4K·60fps/);

  // Zip-slip entry outside `*/colab/*` is rejected immediately.
  const evilZip = path.join(temp, 'stagecut_colab_return_evil.zip');
  await fs.writeFile(
    evilZip,
    buildZipBuffer([{ name: '../../outside.txt', data: Buffer.from('nope') }]),
  );
  await assert.rejects(() => ingestColabReturnZip(evilZip), /越界|非 colab/);

  // Direct `stem_vocals` receipt registration also mounts onto `shot.audioTracks`.
  const stemRel = `${STUDIO_DIRS.audio}/colab/shot01_vocals.wav`;
  makeToneWav(path.join(stagingColab, ...stemRel.split('/')), 660);
  await fs.writeFile(
    path.join(stagingColab, ...`${stemRel}.stagecut.json`.split('/')),
    JSON.stringify({
      schemaVersion: 1,
      producer: 'colab',
      projectId: project.id,
      episodeId: ep,
      shotId: shot0.id,
      role: 'stem_vocals',
      sourcePath: vidRel,
      sourceSha256: await sha256(path.join(projDir, ...vidRel.split('/'))),
      outputPath: stemRel,
      sha256: await sha256(path.join(stagingColab, ...stemRel.split('/'))),
    }),
  );
  const projMeta = (await store.getProject(project.id))!;
  const stemReg = await registerColabReceipt(projMeta, stagingColab, `${stemRel}.stagecut.json`);
  assert.equal(stemReg.registered, true);
  assert.equal((await store.getStoryboard(project.id, ep)).shots[0]!.audioTracks.vocalsStemPath, stemRel);

  // --- C) Google Docs / Sheets Offline-First Endpoints ---
  const pushDocRes = await fetch(`${server.url}/api/projects/${project.id}/workspace/gdocs-push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episodeId: ep,
      docUrlOrId: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/edit',
    }),
  });
  assert.equal(pushDocRes.status, 200);
  const pushDocJson = (await pushDocRes.json()) as {
    ok: boolean;
    dispatched: boolean;
    via: string;
    links: { scriptDocId?: string };
  };
  assert.equal(pushDocJson.ok, true);
  assert.equal(pushDocJson.via, 'offline_local');
  assert.equal(pushDocJson.links.scriptDocId, '1AbCdEfGhIjKlMnOpQrStUvWxYz123456');

  const sheetSyncRes = await fetch(`${server.url}/api/projects/${project.id}/workspace/gsheets-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episodeId: ep }),
  });
  assert.equal(sheetSyncRes.status, 200);

  const csvRes = await fetch(`${server.url}/api/projects/${project.id}/episodes/${ep}/schedule.csv`);
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type') ?? '', /text\/csv/);
  const csvBody = await csvRes.text();
  assert.ok(csvBody.includes('180°轴线校验'));

  // --- D) Google Drive Full 01~07 + 99 Bidirectional Sync, Remote Discovery, Clone & Conflict ---
  const officePush = await syncProjectToGoogleDrive(project.id);
  assert.equal(officePush.ok, true);
  assert.ok(officePush.pushedCount > 0);
  assert.deepEqual(officePush.conflicts, []);

  // Switch active library to Home PC (`homeLocalRoot`), discover remote project, and clone!
  process.env.STAGECUT_MACHINE_ID = 'home-pc';
  store.configureRuntimePaths({ projectsRoot: homeLocalRoot });
  process.env.STAGECUT_PROJECTS_ROOT = homeLocalRoot;

  const remoteListRes = await fetch(`${server.url}/api/gdrive/remote-projects`);
  assert.equal(remoteListRes.status, 200);
  const remoteList = (await remoteListRes.json()) as {
    ok: boolean;
    syncMode: string;
    projects: Array<{ id: string; title: string }>;
  };
  assert.equal(remoteList.syncMode, 'drivefs');
  assert.ok(remoteList.projects.some((p) => p.id === project.id));

  const cloneRes = await fetch(`${server.url}/api/gdrive/clone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ remoteId: project.id }),
  });
  assert.equal(cloneRes.status, 201);

  // Home PC now has 99 JSON, 01 script, 02 master, 04 keyframes, 05 video!
  const homeBoard = await store.getStoryboard(project.id, ep);
  assert.equal(homeBoard.shots[0]!.dailiesStatus, 'passed');

  // Simulate an Office PC edit pushed to Drive (new script note in `01_剧本与导演讲义/office_note.md`
  // AND a conflicting edit to `99_系统工程档案/bible.json` while Home PC ALSO edits `bible.json`).
  const driveProjDir = officePush.targetDir;
  await fs.writeFile(
    path.join(driveProjDir, STUDIO_DIRS.scripts, 'office_note.md'),
    '# 办公室导演手记\n补拍特写镜头。\n',
    'utf8',
  );
  const remoteBiblePath = path.join(driveProjDir, STUDIO_DIRS.system, 'bible.json');
  const remoteBible = JSON.parse(await fs.readFile(remoteBiblePath, 'utf8')) as {
    characters: Array<{ name: string }>;
  };
  remoteBible.characters[0]!.name = '主角（办公室改名）';
  await fs.writeFile(remoteBiblePath, JSON.stringify(remoteBible, null, 2), 'utf8');

  // Home PC modifies `bible.json` locally too -> true two-sided conflict!
  const homeBible = await store.getBible(project.id);
  homeBible.characters[0]!.name = '主角（家里改名）';
  await store.saveBible(project.id, homeBible);

  const homeSync = await syncProjectToGoogleDrive(project.id);
  assert.equal(homeSync.ok, true);
  // `01_剧本与导演讲义/office_note.md` was pulled (`01` was never pulled in v2!).
  const pulledNote = await fs.readFile(
    path.join(store.getProjectDir(project.id), STUDIO_DIRS.scripts, 'office_note.md'),
    'utf8',
  );
  assert.match(pulledNote, /办公室导演手记/);
  // Conflict preserved BOTH: Home PC's `bible.json` kept intact AND `.conflict-office-pc.json` written!
  assert.equal((await store.getBible(project.id)).characters[0]!.name, '主角（家里改名）');
  assert.equal(homeSync.conflicts?.length, 1);
  const conflictFile = path.join(
    store.getProjectDir(project.id),
    ...homeSync.conflicts![0]!.split('/'),
  );
  const conflictBible = JSON.parse(await fs.readFile(conflictFile, 'utf8')) as {
    characters: Array<{ name: string }>;
  };
  assert.equal(conflictBible.characters[0]!.name, '主角（办公室改名）');
});
