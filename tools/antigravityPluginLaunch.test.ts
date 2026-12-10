import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

interface LaunchPlan {
  mode: 'tsx-loader' | 'bundle';
  args: string[];
}

interface StageCutMcpModule {
  resolveStudioServerLaunchArgs: (repoRoot?: string) => LaunchPlan;
}

const MCP_SERVER_SCRIPT = path.resolve(
  process.cwd(),
  'extensions',
  'stagecut-antigravity-plugin',
  'bin',
  'stagecut-mcp-server.mjs',
);

async function loadMcpModule(): Promise<StageCutMcpModule> {
  return (await import(pathToFileURL(MCP_SERVER_SCRIPT).href)) as StageCutMcpModule;
}

test('resolveStudioServerLaunchArgs prefers single-process tsx loader and never spawns tsx cli.mjs', async (t) => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-plugin-launch-'));
  t.after(() => fs.rm(tmpRepo, { recursive: true, force: true }));

  await fs.mkdir(path.join(tmpRepo, 'src', 'server'), { recursive: true });
  await fs.mkdir(path.join(tmpRepo, 'node_modules', 'tsx', 'dist'), { recursive: true });
  await fs.writeFile(path.join(tmpRepo, 'src', 'server', 'index.ts'), 'export {};\n');
  await fs.writeFile(path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'loader.mjs'), 'export {};\n');
  await fs.writeFile(path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'preflight.cjs'), '');

  const mod = await loadMcpModule();
  const plan = mod.resolveStudioServerLaunchArgs(tmpRepo);

  assert.equal(plan.mode, 'tsx-loader');
  assert.ok(plan.args.every((arg) => !arg.replace(/\\/g, '/').includes('tsx/dist/cli.mjs')));
  assert.deepEqual(plan.args, [
    '--require',
    path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'preflight.cjs'),
    '--import',
    pathToFileURL(path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href,
    path.join(tmpRepo, 'src', 'server', 'index.ts'),
    '--prod',
  ]);
});

test('resolveStudioServerLaunchArgs omits --require when preflight.cjs is absent', async (t) => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-plugin-nopreflight-'));
  t.after(() => fs.rm(tmpRepo, { recursive: true, force: true }));

  await fs.mkdir(path.join(tmpRepo, 'src', 'server'), { recursive: true });
  await fs.mkdir(path.join(tmpRepo, 'node_modules', 'tsx', 'dist'), { recursive: true });
  await fs.writeFile(path.join(tmpRepo, 'src', 'server', 'index.ts'), 'export {};\n');
  await fs.writeFile(path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'loader.mjs'), 'export {};\n');

  const mod = await loadMcpModule();
  const plan = mod.resolveStudioServerLaunchArgs(tmpRepo);

  assert.equal(plan.mode, 'tsx-loader');
  assert.deepEqual(plan.args, [
    '--import',
    pathToFileURL(path.join(tmpRepo, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href,
    path.join(tmpRepo, 'src', 'server', 'index.ts'),
    '--prod',
  ]);
});

test('resolveStudioServerLaunchArgs falls back to compiled bundle when tsx loader is unavailable', async (t) => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-plugin-bundle-'));
  t.after(() => fs.rm(tmpRepo, { recursive: true, force: true }));

  await fs.mkdir(path.join(tmpRepo, 'dist', 'server'), { recursive: true });
  const bundlePath = path.join(tmpRepo, 'dist', 'server', 'server.cjs');
  await fs.writeFile(bundlePath, '');

  const mod = await loadMcpModule();
  const plan = mod.resolveStudioServerLaunchArgs(tmpRepo);

  assert.equal(plan.mode, 'bundle');
  assert.deepEqual(plan.args, [bundlePath, '--prod']);
});

test('resolveStudioServerLaunchArgs throws descriptive error when no entrypoint exists', async (t) => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-plugin-empty-'));
  t.after(() => fs.rm(tmpRepo, { recursive: true, force: true }));

  const mod = await loadMcpModule();
  assert.throws(
    () => mod.resolveStudioServerLaunchArgs(tmpRepo),
    /StageCut server entrypoint not found/,
  );
});
