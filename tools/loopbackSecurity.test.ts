import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { startStageCutServer } from '../src/server/index';
import {
  clearRegisteredAntigravityHost,
  evaluateRegisterHostRequest,
} from '../src/server/services/antigravityDispatchService';
import * as store from '../src/server/services/projectStore';
import {
  normalizeActiveSlotLease,
  normalizeColabQueue,
  normalizeDriveSyncManifest,
  normalizeStoryboard,
  normalizeWorkspaceLinks,
} from '../src/shared/types';

const SECRET_TOKEN = 'SECRET_CSRF_DO_NOT_LEAK_9f3a7b2c1d8e';
const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

interface StageCutMcpModule {
  maybeRegisterAntigravityHost: (
    studioOrigin?: string,
    env?: Record<string, string | undefined>,
  ) => Promise<boolean>;
}

async function loadMcpModule(): Promise<StageCutMcpModule> {
  const script = path.resolve(
    process.cwd(),
    'extensions',
    'stagecut-antigravity-plugin',
    'bin',
    'stagecut-mcp-server.mjs',
  );
  return (await import(pathToFileURL(script).href)) as StageCutMcpModule;
}

interface RawHttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawRequest(
  port: number,
  options: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    const payload = options.body ?? '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method,
        path: options.path,
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('loopback guard blocks cross-site Origins, DNS-rebound Hosts, and extension agent calls', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-sec-'));
  clearRegisteredAntigravityHost();
  const server = await startStageCutServer({
    host: '127.0.0.1',
    port: 0,
    isProd: true,
    quiet: true,
    dataRoot: path.join(temp, 'data'),
    projectsRoot: path.join(temp, 'projects'),
  });

  try {
    const regPayload = JSON.stringify({
      lsAddress: '127.0.0.1:43123',
      csrfToken: SECRET_TOKEN,
      projectId: 'proj_stagecut',
    });

    // 1) Foreign Origin is actively rejected with 403 *before* any route runs (no side effects).
    const foreignCreate = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/projects',
      headers: { Origin: 'https://evil.example' },
      body: JSON.stringify({ title: 'ShouldNeverExist' }),
    });
    assert.equal(foreignCreate.status, 403);
    assert.equal(foreignCreate.headers['access-control-allow-origin'], undefined);
    assert.equal((await store.listProjects()).length, 0, 'rejected request did not create a project');

    const foreignReg = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/antigravity/register-host',
      headers: { Origin: 'https://evil.example' },
      body: regPayload,
    });
    assert.equal(foreignReg.status, 403);
    assert.ok(!foreignReg.body.includes(SECRET_TOKEN));

    // 2) DNS rebinding: a non-loopback `Host` header is rejected even with no `Origin` header.
    const rebound = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/antigravity/register-host',
      headers: { Host: `attacker.rebind.test:${server.port}` },
      body: regPayload,
    });
    assert.equal(rebound.status, 403);
    assert.ok(!rebound.body.includes(SECRET_TOKEN));

    const reboundRead = await rawRequest(server.port, {
      method: 'GET',
      path: '/api/projects',
      headers: { Host: 'attacker.rebind.test' },
    });
    assert.equal(reboundRead.status, 403);

    // 3) Non-loopback socket address on `register-host` is rejected with 403 and leaks no token.
    const lanSocket = evaluateRegisterHostRequest({
      remoteAddress: '192.168.1.44',
      origin: undefined,
      body: { lsAddress: '127.0.0.1:43123', csrfToken: SECRET_TOKEN },
    });
    assert.equal(lanSocket.status, 403);
    assert.ok(!JSON.stringify(lanSocket.body).includes(SECRET_TOKEN));

    // 4) Even a loopback browser Origin cannot call `register-host` (only local Node/MCP can).
    const browserReg = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/antigravity/register-host',
      headers: { Origin: server.url },
      body: regPayload,
    });
    assert.equal(browserReg.status, 403);
    assert.ok(!browserReg.body.includes(SECRET_TOKEN));

    // 5) Chrome extensions can probe `/api/health` (port discovery) but NEVER `/api/antigravity/*`.
    const extHealth = await rawRequest(server.port, {
      method: 'GET',
      path: '/api/health',
      headers: { Origin: EXT_ORIGIN },
    });
    assert.equal(extHealth.status, 200);
    assert.equal(extHealth.headers['access-control-allow-origin'], EXT_ORIGIN);

    const extDispatch = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/antigravity/dispatch',
      headers: { Origin: EXT_ORIGIN },
      body: JSON.stringify({ prompt: 'hijack attempt' }),
    });
    assert.equal(extDispatch.status, 403);

    // 6) MCP shell liveness probe (`GET /api/health` from a custom iframe origin) gets minimal
    //    liveness ONLY — never filesystem paths like `dataRoot` or `projectsRoot`.
    const shellHealth = await rawRequest(server.port, {
      method: 'GET',
      path: '/api/health',
      headers: { Origin: 'vscode-webview://antigravity-mcp-app' },
    });
    assert.equal(shellHealth.status, 200);
    const shellJson = JSON.parse(shellHealth.body) as Record<string, unknown>;
    assert.equal(shellJson.ok, true);
    assert.equal(shellJson.dataRoot, undefined);
    assert.equal(shellJson.projectsRoot, undefined);

    // 7) Legitimate MCP registration: loopback socket, no Origin, loopback `lsAddress`.
    //    When env vars are absent, `maybeRegisterAntigravityHost` silently returns `false`.
    const { maybeRegisterAntigravityHost } = await loadMcpModule();
    assert.equal(await maybeRegisterAntigravityHost(server.url, {}), false);

    // Off-box `lsAddress` is rejected so registration cannot become an SSRF primitive.
    const ssrfAttempt = await rawRequest(server.port, {
      method: 'POST',
      path: '/api/antigravity/register-host',
      body: JSON.stringify({ lsAddress: '10.0.0.5:9000', csrfToken: SECRET_TOKEN }),
    });
    assert.equal(ssrfAttempt.status, 400);
    assert.ok(!ssrfAttempt.body.includes(SECRET_TOKEN));

    const registered = await maybeRegisterAntigravityHost(server.url, {
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:43123',
      ANTIGRAVITY_CSRF_TOKEN: SECRET_TOKEN,
      ANTIGRAVITY_PROJECT_ID: 'proj_stagecut',
    });
    assert.equal(registered, true);

    const statusRes = await rawRequest(server.port, {
      method: 'GET',
      path: '/api/antigravity/status',
      headers: { Origin: server.url },
    });
    assert.equal(statusRes.status, 200);
    assert.ok(!statusRes.body.includes(SECRET_TOKEN), 'status endpoint never echoes the token');
    const statusJson = JSON.parse(statusRes.body) as Record<string, unknown>;
    assert.equal(statusJson.available, true);
    assert.equal(statusJson.hasProjectId, true);
    assert.equal(statusJson.source, 'register_host');
  } finally {
    clearRegisteredAntigravityHost();
    await server.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('v3 shared normalizers keep legacy JSON compatible and validate new contracts', () => {
  const legacyBoard = normalizeStoryboard({
    episodeId: 'ep01',
    title: 'Legacy',
    scenes: [{ id: 'sc01', index: 1, title: 'S1', locationId: 'loc_1', timeOfDay: 'Night', summary: '' }],
    shots: [
      {
        id: 'shot_01',
        sceneId: 'sc01',
        index: 1,
        keyframeACandidates: [
          {
            id: 'kf_1',
            path: '04_同构首尾关键帧/kf1.png',
            source: 'flow',
            createdAt: '2026-12-12T00:00:00.000Z',
            dailiesReview: {
              score: 94.4,
              boneMatchScore: 96,
              compositionScore: 91,
              recommended: true,
              passed: true,
              warnings: [],
              summary: '骨相与 180° 轴线完全吻合',
              reviewedBy: 'antigravity',
              reviewedAt: '2026-12-12T00:01:00.000Z',
            },
          },
          { id: 'kf_legacy', path: '04_同构首尾关键帧/kf2.png', source: 'agent' },
        ],
        dailiesStatus: 'passed',
        retakeNote: '保留第 1 条',
      },
    ],
  });

  assert.equal(legacyBoard.shots[0]!.keyframeACandidates[0]!.dailiesReview?.score, 94);
  assert.equal(legacyBoard.shots[0]!.keyframeACandidates[0]!.dailiesReview?.recommended, true);
  assert.equal(legacyBoard.shots[0]!.keyframeACandidates[1]!.dailiesReview, undefined);
  assert.equal(legacyBoard.shots[0]!.dailiesStatus, 'passed');

  assert.equal(normalizeActiveSlotLease(null), null);
  assert.equal(normalizeActiveSlotLease({ projectId: 'p1' }), null);
  const lease = normalizeActiveSlotLease({
    leaseId: 'lease_1',
    projectId: 'p1',
    episodeId: 'ep01',
    gate: 'gate3_dailies',
    targetRole: 'shot_keyframe_a',
    shotId: 'shot_02',
    updatedAt: '2026-12-12T00:00:00.000Z',
  });
  assert.equal(lease?.shotId, 'shot_02');

  const queue = normalizeColabQueue(
    { tasks: [{ id: 't1', operator: 'video_upscale_interp', shotIds: ['shot_01'], inputRelativePaths: ['05\\a.mp4'], outputRelativeDir: '05\\colab' }] },
    'p1',
  );
  assert.equal(queue.tasks[0]!.inputRelativePaths[0], '05/a.mp4');
  assert.equal(normalizeWorkspaceLinks({}).schemaVersion, 1);
  const manifest = normalizeDriveSyncManifest({
    projectId: 'p1',
    files: { '99_系统工程档案\\bible.json': { size: 512, mtimeMs: 1000 }, '../escape': { size: 1, mtimeMs: 1 } },
  });
  assert.equal(manifest.files['99_系统工程档案/bible.json']?.size, 512);
  assert.equal(manifest.files['../escape'], undefined);
});
