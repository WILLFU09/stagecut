import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { STUDIO_DIRS } from '../src/shared/presets';

test('Drive receipts attach to the exact shot, survive retries and preserve existing takes', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-colab-receipts-'));
  process.env.STAGECUT_PROJECTS_ROOT = path.join(temp, 'local');
  process.env.STAGECUT_GDRIVE_SYNC_ROOT = path.join(temp, 'drive');
  t.after(async () => { await fs.rm(temp, { recursive: true, force: true }); });
  const store = await import('../src/server/services/projectStore');
  const { syncProjectToGoogleDrive: sync } = await import('../src/server/services/googleDriveSyncService');
  const project = await store.createProject({ title: '原始双镜', aspectRatio: '9:16' });
  const ep = project.defaultEpisodeId;
  const local = store.getProjectDir(project.id);
  const board = await store.getStoryboard(project.id, ep);
  const first = board.shots[0];
  const second = { ...structuredClone(first), id: 'shot_02', index: 2 };
  board.shots.push(second);
  const sourcePath = STUDIO_DIRS.keyframes + '/approved.png';
  const source = path.join(local, sourcePath);
  const generate = (file: string, color: string): void => {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':s=72x128',
      '-frames:v', '1', '-threads', '1', file], { windowsHide: true });
  };
  generate(source, 'blue');
  second.keyframeACandidates = [{ id: 'original', path: sourcePath, source: 'agent', createdAt: new Date().toISOString() }];
  second.activeKeyframeAId = 'original';
  await store.saveStoryboard(project.id, ep, board);
  const drive = (await sync(project.id)).targetDir;
  const prefix = STUDIO_DIRS.keyframes + '/colab/';
  const outputPath = prefix + 'graded.png';
  const remoteOutput = path.join(drive, outputPath);
  await fs.mkdir(path.dirname(remoteOutput), { recursive: true });
  generate(remoteOutput, 'red');
  const sha = async (name: string) => createHash('sha256').update(await fs.readFile(name)).digest('hex');
  const receipt = {
    schemaVersion: 1, producer: 'colab', projectId: project.id, episodeId: ep, shotId: second.id, role: 'keyframe_a',
    sourcePath, sourceSha256: await sha(source), outputPath, sha256: await sha(remoteOutput),
  };
  const writeReceipt = (rel: string, fields: Record<string, unknown>) =>
    fs.writeFile(path.join(drive, rel + '.stagecut.json'), JSON.stringify({ ...receipt, outputPath: rel, ...fields }));
  assert.equal((await sync(project.id)).pulledCount, 0, 'incomplete deliveries stay in Drive');
  await writeReceipt(outputPath, {});
  const [result, secondResult] = await Promise.all([sync(project.id), sync(project.id)]);
  assert.equal(result.registeredCount, 1);
  assert.equal(secondResult, result);
  assert.deepEqual(result.receiptErrors, []);
  const received = await store.getStoryboard(project.id, ep);
  assert.equal(received.shots[0].keyframeACandidates.length, 0);
  assert.equal(received.shots[1].activeKeyframeAId, 'original');
  assert.equal(received.shots[1].keyframeBCandidates.length, 0);
  assert.equal(received.shots[1].keyframeACandidates[1].path, outputPath);
  assert.equal(received.shots[1].keyframeACandidates[1].source, 'colab');
  assert.equal(await sha(source), receipt.sourceSha256);
  assert.equal(await sha(path.join(local, outputPath)), receipt.sha256);
  assert.equal((await sync(project.id)).registeredCount, 0);

  for (const [name, invalid] of Object.entries({
    'wrong-shot.png': { shotId: first.id }, 'wrong-episode.png': { episodeId: 'missing' },
    'wrong-side.png': { role: 'keyframe_b' }, 'wrong-project.png': { projectId: 'another' },
    'wrong-output.png': { outputPath: '../outside.png' }, 'wrong-source.png': { sourceSha256: '0'.repeat(64) },
    'wrong-digest.png': { sha256: '0'.repeat(64) },
  })) {
    await fs.copyFile(remoteOutput, path.join(drive, prefix + name));
    await writeReceipt(prefix + name, invalid);
  }
  const rejected = await sync(project.id);
  assert.equal(rejected.registeredCount, 0);
  assert.equal(rejected.receiptErrors.length, 7);
  assert.deepEqual((await fs.readdir(path.dirname(path.join(local, outputPath)))).sort(),
    ['graded.png', 'graded.png.stagecut.json']);
  assert.equal((await store.getStoryboard(project.id, ep)).shots[1].keyframeACandidates.length, 2);

  // Project stored directly in My Drive: the video already exists locally, but still needs registration.
  process.env.STAGECUT_GDRIVE_SYNC_ROOT = path.dirname(local);
  const sourceVideo = STUDIO_DIRS.videos + '/original.mp4';
  const gradedVideo = STUDIO_DIRS.videos + '/colab/graded.mp4';
  await fs.mkdir(path.dirname(path.join(local, gradedVideo)), { recursive: true });
  for (const [file, color] of [[sourceVideo, 'blue'], [gradedVideo, 'red']]) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':s=72x128:d=0.25',
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(local, file)], { windowsHide: true });
  }
  await store.updateStoryboard(project.id, ep, (sb) => {
    sb.shots[1].videoCandidates.push({ id: 'flow-take', path: sourceVideo, source: 'flow_auto_ingest',
      createdAt: new Date().toISOString(), durationSec: 0.25 });
    sb.shots[1].activeVideoId = 'flow-take';
    return true;
  });
  await fs.writeFile(path.join(local, gradedVideo + '.stagecut.json'), JSON.stringify({
    ...receipt, role: 'video', outputPath: gradedVideo, sourcePath: sourceVideo,
    sha256: await sha(path.join(local, gradedVideo)), sourceSha256: await sha(path.join(local, sourceVideo)),
  }));
  const sameRoot = await sync(project.id);
  assert.equal(sameRoot.pulledCount, 0);
  assert.equal(sameRoot.registeredCount, 1);
  const gradedShot = (await store.getStoryboard(project.id, ep)).shots[1];
  assert.equal(gradedShot.activeVideoId, 'flow-take');
  assert.equal(gradedShot.videoCandidates[1].path, gradedVideo);
  assert.equal(gradedShot.videoCandidates[1].width, 72);
  assert.ok(gradedShot.videoCandidates[1].durationSec > 0);
  assert.equal((await sync(project.id)).registeredCount, 0);
});
