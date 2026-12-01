import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startStageCutServer } from '../src/server/index';
import * as store from '../src/server/services/projectStore';
import { STUDIO_DIRS } from '../src/shared/presets';
import type { SystemOverviewResponse } from '../src/shared/types';

test('desktop paths, poster diagnostics and directory access follow the active library', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-runtime-'));
  const library = path.join(temp, '剧集库');
  const data = path.join(temp, 'settings');
  const previousRoot = process.env.STAGECUT_PROJECTS_ROOT;
  const previousSuppress = process.env.STAGECUT_SUPPRESS_EXPLORER;
  delete process.env.STAGECUT_PROJECTS_ROOT;
  process.env.STAGECUT_SUPPRESS_EXPLORER = '1';
  try {
    const server = await startStageCutServer({
      host: '127.0.0.1', port: 0, isProd: true, quiet: true, runtimeMode: 'desktop-installed',
      dataRoot: data, projectsRoot: library,
    });
    try {
      const project = await store.createProject({ title: 'Two episodes', aspectRatio: '9:16' });
      await store.updateProject(project.id, {
        episodes: [...project.episodes, { id: 'ep02', title: 'Second episode', index: 2 }],
      });
      await store.saveBible(project.id, { characters: [], locations: [], props: [] });
      const firstBoard = await store.getStoryboard(project.id, 'ep01');
      const secondBoard = structuredClone(firstBoard);
      secondBoard.episodeId = 'ep02';
      await store.saveStoryboard(project.id, 'ep02', secondBoard);
      const cover = STUDIO_DIRS.keyframes + '/poster.png';
      await fs.copyFile(path.resolve('desktop/icons/tray.png'), path.join(library, project.id, cover));
      firstBoard.shots[0].keyframeACandidates = [
        { id: 'cover', path: cover, source: 'agent', createdAt: project.createdAt },
      ];
      await store.saveStoryboard(project.id, 'ep01', firstBoard);

      const response = await fetch(server.url + '/api/system/overview');
      assert.equal(response.status, 200);
      const overview = (await response.json()) as SystemOverviewResponse;
      assert.equal(overview.paths.dataRoot, data);
      assert.equal(overview.paths.projectsRoot, library);
      const [card] = overview.projects;
      assert.equal(card.episodeCount, 2);
      assert.equal(card.stats.keyframeReadyCount, 1);
      assert.equal(card.primaryAction.episodeId, 'ep02');
      assert.equal(card.diagnostics.find((issue) => issue.code === 'missing_keyframes')?.episodeId, 'ep02');
      assert.equal(card.coverRelativePath, cover);
      assert.equal((await fetch(server.url + card.coverUrl)).status, 200);

      const openPath = (body: { path?: string; target?: string }) => fetch(server.url + '/api/system/open-path', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const opened = await openPath({ target: 'projectsRoot' });
      assert.equal(opened.status, 200);
      assert.equal((await opened.json()).targetPath, await fs.realpath(library));
      assert.equal((await openPath({ path: temp })).status, 403);
    } finally {
      await server.close();
    }
    assert.equal(server.ctx.httpServer.listening, false);
  } finally {
    if (previousRoot === undefined) delete process.env.STAGECUT_PROJECTS_ROOT;
    else process.env.STAGECUT_PROJECTS_ROOT = previousRoot;
    if (previousSuppress === undefined) delete process.env.STAGECUT_SUPPRESS_EXPLORER;
    else process.env.STAGECUT_SUPPRESS_EXPLORER = previousSuppress;
    await fs.rm(temp, { recursive: true, force: true });
  }
});
