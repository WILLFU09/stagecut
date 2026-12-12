#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const APP_RESOURCE_URI = 'ui://stagecut/app.html';
const STUDIO_PORT = Number(process.env.STAGECUT_PORT || 3210);
const STUDIO_ORIGIN = `http://127.0.0.1:${STUDIO_PORT}`;
const REPO_ROOT =
  process.env.STAGECUT_REPO_ROOT || path.resolve(__dirname, '..', '..', '..');
const APP_HTML_PATH =
  process.env.STAGECUT_APP_HTML || path.join(PLUGIN_ROOT, 'ui', 'app.html');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonSafe(url, timeoutMs = 2000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function isStudioHealthy() {
  const health = await fetchJsonSafe(`${STUDIO_ORIGIN}/api/health`, 1400);
  return Boolean(health && (health.ok || health.status === 'ok'));
}

let startingStudioPromise = null;

/**
 * Resolve single-process Node launch arguments for StageCut's backend server.
 * Avoids `tsx/dist/cli.mjs`, whose intermediate wrapper spawns a child `node.exe`
 * without `windowsHide: true` on Windows and pops up a visible console window.
 */
export function resolveStudioServerLaunchArgs(repoRoot = REPO_ROOT) {
  const serverEntry = path.join(repoRoot, 'src', 'server', 'index.ts');
  const tsxLoader = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
  const tsxPreflight = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'preflight.cjs');
  const serverBundle = path.join(repoRoot, 'dist', 'server', 'server.cjs');

  if (fsSync.existsSync(serverEntry) && fsSync.existsSync(tsxLoader)) {
    const args = [];
    if (fsSync.existsSync(tsxPreflight)) {
      args.push('--require', tsxPreflight);
    }
    args.push('--import', pathToFileURL(tsxLoader).href, serverEntry, '--prod');
    return {
      mode: 'tsx-loader',
      args,
    };
  }

  if (fsSync.existsSync(serverBundle)) {
    return {
      mode: 'bundle',
      args: [serverBundle, '--prod'],
    };
  }

  throw new Error(
    `StageCut server entrypoint not found under ${repoRoot} (missing src/server/index.ts + tsx loader and dist/server/server.cjs).`
  );
}

let lastRegisteredFingerprint = '';

/**
 * Hands this MCP process's Antigravity session (if present in env) to a studio server that
 * was started earlier from `start_app.bat` / a standalone terminal, so external Chrome/Edge
 * windows can dispatch Antigravity tasks too. Silently skipped when the host did not inject
 * `ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN` — `ui/message` continues to work as usual.
 */
export async function maybeRegisterAntigravityHost(
  studioOrigin = STUDIO_ORIGIN,
  env = process.env
) {
  const lsAddress = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddress || !csrfToken) return false;
  const projectId = String(env.ANTIGRAVITY_PROJECT_ID || env.STAGECUT_AGY_PROJECT_ID || '').trim();
  const fingerprint = `${studioOrigin}|${lsAddress}|${csrfToken}|${projectId}`;
  if (fingerprint === lastRegisteredFingerprint) return true;
  try {
    const res = await fetch(`${studioOrigin}/api/antigravity/register-host`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lsAddress,
        csrfToken,
        ...(projectId ? { projectId } : {})
      }),
      signal: AbortSignal.timeout(1500)
    });
    if (res.ok) {
      lastRegisteredFingerprint = fingerprint;
      return true;
    }
  } catch {
    // Non-fatal: keep the active-chat `ui/message` path working without noisy errors.
  }
  return false;
}

async function ensureStudioServerRunning() {
  if (await isStudioHealthy()) {
    await maybeRegisterAntigravityHost();
    return true;
  }

  if (startingStudioPromise) {
    return startingStudioPromise;
  }

  startingStudioPromise = (async () => {
    let spawnFailed = false;
    try {
      const { args } = resolveStudioServerLaunchArgs(REPO_ROOT);
      const child = spawn(process.execPath, args, {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: String(STUDIO_PORT)
        },
        detached: true,
        windowsHide: true,
        stdio: 'ignore'
      });
      child.once('error', () => {
        spawnFailed = true;
      });
      child.unref();
    } catch {
      return false;
    }

    for (let i = 0; i < 16; i += 1) {
      if (spawnFailed) return false;
      await sleep(350);
      if (await isStudioHealthy()) {
        await maybeRegisterAntigravityHost();
        return true;
      }
    }
    return false;
  })().finally(() => {
    startingStudioPromise = null;
  });

  return startingStudioPromise;
}

async function collectStudioSnapshot(requestedProjectId) {
  const online = await ensureStudioServerRunning();
  if (!online) {
    return {
      serverOnline: false,
      studioUrl: `${STUDIO_ORIGIN}/?embed=antigravity`,
      projects: [],
      activeProjectId: '',
      activeProjectTitle: '',
      summaryMarkdown: `StageCut 本地服务 (${STUDIO_ORIGIN}) 尚未响应，请检查工作区目录 ${REPO_ROOT}。`
    };
  }

  const projectsRaw = await fetchJsonSafe(`${STUDIO_ORIGIN}/api/projects`, 2500);
  const projects = Array.isArray(projectsRaw)
    ? projectsRaw
    : projectsRaw && Array.isArray(projectsRaw.projects)
      ? projectsRaw.projects
      : [];

  const bridgeRaw = await fetchJsonSafe(`${STUDIO_ORIGIN}/api/gemini-bridge/status`, 2000);
  const chosenProject =
    (requestedProjectId ? projects.find((p) => p.id === requestedProjectId) : null) ||
    projects[0] ||
    null;

  let blueprintLogline = '';
  if (chosenProject && chosenProject.id) {
    const bpRes = await fetchJsonSafe(
      `${STUDIO_ORIGIN}/api/projects/${encodeURIComponent(chosenProject.id)}/story-blueprint?episodeId=ep01`,
      2000
    );
    const bp = bpRes && bpRes.blueprint ? bpRes.blueprint : bpRes;
    if (bp && typeof bp.logline === 'string') {
      blueprintLogline = bp.logline;
    }
  }

  const summaryLines = [
    `### StageCut 导演工作台实时快照`,
    `- 本地引擎：\`${STUDIO_ORIGIN}\`（在线）`,
    `- 剧集工程数：${projects.length} 个`,
    chosenProject
      ? `- 当前激活剧集：**${chosenProject.title}** (\`projects/${chosenProject.id}\`, 画幅 \`${chosenProject.aspectRatio}\`)`
      : `- 当前激活剧集：暂无工程`,
    blueprintLogline ? `- 本集故事核 (Logline)：${blueprintLogline}` : '',
    bridgeRaw
      ? `- 浏览器四端连接器：${bridgeRaw.connected ? '扩展已联机' : '扩展待联机'} (Flow=${Boolean(bridgeRaw.flowTabOpen)}, FlowMusic=${Boolean(bridgeRaw.flowMusicTabOpen)}, Gemini=${Boolean(bridgeRaw.geminiTabOpen)}, Colab=${Boolean(bridgeRaw.colabTabOpen)})`
      : ''
  ].filter(Boolean);

  return {
    serverOnline: true,
    studioUrl: `${STUDIO_ORIGIN}/?embed=antigravity`,
    projects: projects.map((p) => ({
      id: p.id,
      title: p.title,
      aspectRatio: p.aspectRatio
    })),
    activeProjectId: chosenProject ? chosenProject.id : '',
    activeProjectTitle: chosenProject ? chosenProject.title : '',
    bridgeConnected: Boolean(bridgeRaw && bridgeRaw.connected),
    summaryMarkdown: summaryLines.join('\n')
  };
}

const TOOLS = [
  {
    name: 'open_stagecut',
    title: 'StageCut 导演台',
    description:
      '打开 StageCut 导演工作台（支持左侧全屏工作台与右侧分屏双入口），自动确保本地 127.0.0.1:3210 服务在线并返回当前剧集快照。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: '可选：指定聚焦的项目 ID'
        }
      }
    },
    _meta: {
      ui: {
        resourceUri: APP_RESOURCE_URI,
        visibility: ['model', 'app']
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'StageCut 导演台' },
          { type: 'global', title: 'StageCut 导演台' }
        ]
      }
    }
  },
  {
    name: 'get_studio_state',
    title: '读取 StageCut 剧集与四端外联状态',
    description: '获取当前本地 StageCut 工作台在线状态、剧集列表、本集故事核与四端浏览器连接器状态。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: '可选：查询指定项目 ID 的蓝图摘要'
        }
      }
    },
    _meta: {
      ui: {
        visibility: ['model', 'app']
      }
    }
  },
  {
    name: 'ensure_studio_server',
    title: '确保 StageCut 本地引擎运行',
    description: '检查并按需在后台启动本地 StageCut 127.0.0.1:3210 服务。',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    _meta: {
      ui: {
        visibility: ['app']
      }
    }
  },
  {
    name: 'dispatch_antigravity_task',
    title: '唤醒 Antigravity 后台导演会话',
    description: '在左侧全屏视图无绑定对话时，通过官方 ConversationService 直接创建同项目 Antigravity 会话并送入导演指令。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '发送给 Antigravity 的导演执行指令' },
        title: { type: 'string', description: '可选：新会话标题' }
      },
      required: ['text']
    },
    _meta: {
      ui: {
        visibility: ['app']
      }
    }
  }
];

async function dispatchAntigravityTask(text, title) {
  const promptText = String(text || '').trim();
  if (!promptText) {
    return { ok: false, error: 'Missing prompt text' };
  }
  const cleanTitle = String(title || 'StageCut 导演任务').trim().slice(0, 80);

  const lsAddress = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const projectId = String(
    process.env.ANTIGRAVITY_PROJECT_ID || process.env.STAGECUT_AGY_PROJECT_ID || ''
  ).trim();

  if (lsAddress && csrfToken) {
    try {
      const res = await fetch(
        `http://${lsAddress}/product.v1.ConversationService/CreateConversation`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrfToken
          },
          body: JSON.stringify({
            ...(projectId ? { projectId } : {}),
            title: cleanTitle,
            model: 'pro',
            tags: ['stagecut'],
            prompt: [{ text: promptText }]
          }),
          signal: AbortSignal.timeout(10000)
        }
      );
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const conv = data && data.conversation;
        if (conv && conv.id) {
          return {
            ok: true,
            conversationId: conv.id,
            title: (conv.annotations && conv.annotations.title) || cleanTitle,
            runState: (conv.state && conv.state.runState) || 'RUN_STATE_RUNNING',
            via: 'conversation_service'
          };
        }
      }
    } catch {
      // Fall through to StageCut backend proxy
    }
  }

  try {
    const res = await fetch(`${STUDIO_ORIGIN}/api/antigravity/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: promptText, title: cleanTitle }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      return data;
    }
    return { ok: false, error: (data && data.error) || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function writeJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleRpcRequest(req) {
  if (!req || typeof req !== 'object') return;
  const { id, method, params } = req;

  // Notifications have no `id`
  if (typeof id === 'undefined' || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const clientVersion =
        params && typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : '2025-06-18';
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: 'stagecut-workstation',
            version: '2.0.0'
          }
        }
      });
      return;
    }

    if (method === 'ping') {
      writeJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS }
      });
      return;
    }

    if (method === 'resources/list') {
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_RESOURCE_URI,
              name: 'StageCut 导演工作台视图',
              description: '内嵌 StageCut 本地导演工作台与四端外联面板',
              mimeType: 'text/html;profile=mcp-app',
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    frameDomains: ['http://127.0.0.1:3210', 'http://localhost:3210'],
                    connectDomains: [
                      'http://127.0.0.1:3210',
                      'ws://127.0.0.1:3210',
                      'http://localhost:3210',
                      'ws://localhost:3210'
                    ],
                    resourceDomains: ['http://127.0.0.1:3210', 'http://localhost:3210']
                  }
                }
              }
            }
          ]
        }
      });
      return;
    }

    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri !== APP_RESOURCE_URI) {
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${String(uri)}` }
        });
        return;
      }
      const htmlText = await fs.readFile(APP_HTML_PATH, 'utf8');
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: APP_RESOURCE_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: htmlText,
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    frameDomains: ['http://127.0.0.1:3210', 'http://localhost:3210'],
                    connectDomains: [
                      'http://127.0.0.1:3210',
                      'ws://127.0.0.1:3210',
                      'http://localhost:3210',
                      'ws://localhost:3210'
                    ],
                    resourceDomains: ['http://127.0.0.1:3210', 'http://localhost:3210']
                  }
                }
              }
            }
          ]
        }
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};

      if (toolName === 'dispatch_antigravity_task') {
        const dispatchRes = await dispatchAntigravityTask(
          toolArgs.text || toolArgs.prompt,
          toolArgs.title
        );
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: dispatchRes.ok
                  ? `已创建 Antigravity 会话 (${dispatchRes.conversationId})`
                  : `派发失败: ${dispatchRes.error || 'unknown'}`
              }
            ],
            structuredContent: dispatchRes,
            ...(dispatchRes.ok ? {} : { isError: true })
          }
        });
        return;
      }

      if (
        toolName === 'open_stagecut' ||
        toolName === 'get_studio_state' ||
        toolName === 'ensure_studio_server'
      ) {
        const snapshot = await collectStudioSnapshot(toolArgs.projectId);
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: snapshot.summaryMarkdown
              }
            ],
            structuredContent: snapshot
          }
        });
        return;
      }

      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${String(toolName)}` }
      });
      return;
    }

    writeJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` }
    });
  } catch (err) {
    writeJsonRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err)
      }
    });
  }
}

function resolveComparablePath(targetPath) {
  const resolved = path.resolve(targetPath);
  let canonical = resolved;
  try {
    canonical = fsSync.realpathSync.native(resolved);
  } catch {
    canonical = resolved;
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function isDirectCliEntry() {
  if (!process.argv[1]) return false;
  return resolveComparablePath(process.argv[1]) === resolveComparablePath(__filename);
}

if (isDirectCliEntry()) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Content-Length:')) return;
    try {
      const parsed = JSON.parse(trimmed);
      void handleRpcRequest(parsed);
    } catch {
      // Ignore malformed stdin line
    }
  });
}
