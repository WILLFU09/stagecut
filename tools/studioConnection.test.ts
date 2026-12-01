import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, type RawData } from 'ws';
import { startStageCutServer } from '../src/server/index';
import * as store from '../src/server/services/projectStore';

function waitForFrame(socket: WebSocket, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', read);
      reject(new Error('Timed out waiting for ' + type));
    }, 15_000);
    function read(data: RawData): void {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message.type !== type) return;
      clearTimeout(timer);
      socket.off('message', read);
      resolve(message);
    }
    socket.on('message', read);
  });
}

test('a reconnected Flow result is saved once to its original episode and shot', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-link-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const clip = path.join(dir, 'take.mp4');
  const encoded = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=10:d=0.3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip], { windowsHide: true });
  if ((encoded.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    t.skip('FFmpeg is required for the real MP4 round trip'); return;
  }
  assert.equal(encoded.status, 0, String(encoded.stderr));
  const bytes = await fs.readFile(clip);
  const server = await startStageCutServer({
    host: '127.0.0.1', port: 0, isProd: true, quiet: true, dataRoot: dir, projectsRoot: path.join(dir, 'films'),
    runtimeMode: 'desktop-portable', providePluginEndpoint: true,
  });
  const sockets: WebSocket[] = [];
  try {
    const manifest = JSON.parse(await fs.readFile('extensions/stagecut-cindy-plugin/ghost.json', 'utf8')) as {
      network: { hosts: string[] }; mcpApps: { ui: { resources: { csp: { frameDomains: string[] } }[] } };
    };
    const origins = manifest.network.hosts.filter(value => value.startsWith('http://127.0.0.1:'));
    const services = await Promise.all(origins.map(async origin => {
      try {
        const res = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(2500) });
        return res.ok && (await res.json()).dataRoot === dir ? origin : null;
      } catch { return null; }
    }));
    const origin = services.find((item): item is string => item !== null);
    assert.ok(origin, 'the custom port studio has a working, declared integration address');
    assert.notEqual(origin, server.url);
    assert.ok(manifest.mcpApps.ui.resources[0].csp.frameDomains.includes(origin.replace('127.0.0.1', 'stagecut.localhost')));
    assert.equal((await fetch(origin + '/api/projects?studioRoot=other')).status, 409);
    assert.equal((await fetch(origin + '/api/projects', { headers: { 'X-StageCut-Root': 'other' } })).status, 409);
    const project = await store.createProject({ title: 'Link test', aspectRatio: '16:9' });
    await store.updateProject(project.id, { episodes: [...project.episodes, { id: 'ep02', title: 'Two', index: 2 }] });
    const board = await store.getStoryboard(project.id, 'ep01');
    const original = board.shots[0];
    board.episodeId = 'ep02';
    board.shots = [original, { ...structuredClone(original), id: 'target', index: 2 }];
    await store.saveStoryboard(project.id, 'ep02', board);
    async function connect(base: string): Promise<WebSocket> {
      const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws?role=gemini-bridge');
      sockets.push(socket);
      await once(socket, 'open');
      socket.send(JSON.stringify({ type: 'bridge:hello', extensionVersion: '2.4.1' }));
      return socket;
    }
    const first = await connect(origin);
    const submit = (shotId: string) => fetch(server.url + '/api/projects/' + project.id + '/connectors/flow-video', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeId: 'ep02', shotId, prompt: 'A musician takes a breath.', async: true }),
    });
    assert.equal((await submit('removed-shot')).status, 404);
    const dispatched = waitForFrame(first, 'server:flow_generate_video');
    assert.equal((await submit('target')).status, 202);
    const command = await dispatched;
    assert.equal(command.shotId, 'target');
    assert.equal(command.episodeId, 'ep02');
    const disconnected = once(first, 'close');
    first.close();
    await disconnected;
    await store.updateStoryboard(project.id, 'ep02', current => { current.shots[0].title = 'Edited meanwhile'; return true; });
    const resumed = await connect(server.url);
    const result = JSON.stringify({ type: 'bridge:flow_video_done', requestId: command.requestId, ok: true,
      videosBase64: [{ fileName: 'take.mp4', mimeType: 'video/mp4', dataBase64: bytes.toString('base64') }] });
    for (let attempt = 0; attempt < 2; attempt++) {
      const receipt = waitForFrame(resumed, 'server:flow_video_receipt');
      resumed.send(result);
      assert.equal((await receipt).status, 'saved');
    }
    const after = await store.getStoryboard(project.id, 'ep02');
    assert.equal(after.shots[0].title, 'Edited meanwhile');
    assert.equal(after.shots[0].videoCandidates.length, 0);
    assert.equal(after.shots[1].videoCandidates.length, 1);
    assert.deepEqual(await fs.readFile(path.join(store.getProjectDir(project.id), after.shots[1].videoCandidates[0].path)), bytes);
    assert.equal((await store.getStoryboard(project.id, 'ep01')).shots[0].videoCandidates.length, 0);
  } finally {
    for (const socket of sockets) socket.terminate();
    await server.close();
  }
});
