'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync, spawn } = require('node:child_process');

const STUDIO_HOST = '127.0.0.1';
const STUDIO_PORT = 3210;
const HEALTH_URL = `http://${STUDIO_HOST}:${STUDIO_PORT}/api/health`;

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeStudioHealth(timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    const req = http.get(HEALTH_URL, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) {
          try {
            const parsed = JSON.parse(body);
            if (parsed && parsed.ok === true && parsed.name === 'stagecut') {
              resolve({ online: true, health: parsed });
              return;
            }
          } catch {
            // Fall through
          }
        }
        resolve({ online: false, health: null });
      });
    });
    req.setTimeout(timeoutMs, () => {
      if (settled) return;
      settled = true;
      req.destroy();
      resolve({ online: false, health: null });
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({ online: false, health: null });
    });
  });
}

function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolves a local StageCut desktop executable strictly from explicit user config
 * or standard OS install locations (zero personal hardcoded paths, never uses process.execPath).
 */
function findStageCutExecutable(configuredPath, env) {
  const candidates = [];
  if (typeof configuredPath === 'string' && configuredPath.trim().length > 0) {
    const selected = configuredPath.trim();
    if (!path.isAbsolute(selected) ||
        (process.platform === 'win32' &&
          (!/^[a-z]:[\\/]/i.test(selected) || !/^StageCut(?:-Portable(?:-[\w.-]+)?)?\.exe$/i.test(path.basename(selected))))) {
      throw new Error('请选择本机安装的 StageCut.exe 或 StageCut-Portable-*.exe。');
    }
    candidates.push(selected);
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const programFiles = env.ProgramFiles;
    const programFilesX86 = env['ProgramFiles(x86)'];
    candidates.push(
      path.join(localAppData, 'Programs', 'StageCut', 'StageCut.exe'),
    );
    if (programFiles) candidates.push(path.join(programFiles, 'StageCut', 'StageCut.exe'));
    if (programFilesX86) {
      candidates.push(path.join(programFilesX86, 'StageCut', 'StageCut.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/StageCut.app',
      path.join(os.homedir(), 'Applications', 'StageCut.app'),
    );
  } else {
    candidates.push(
      '/usr/bin/stagecut',
      '/usr/local/bin/stagecut',
      path.join(os.homedir(), '.local', 'bin', 'stagecut'),
    );
  }

  for (const cand of candidates) {
    if (process.platform === 'darwin' && cand.endsWith('.app')) {
      if (dirExists(cand)) return { path: cand, kind: 'macos-app' };
    } else if (fileExists(cand)) {
      return { path: cand, kind: 'binary' };
    }
  }
  return null;
}

function desktopEnvironment() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform === 'win32' && (!env.ProgramFiles || !env.ProgramData) && env.SystemRoot) {
    // NVML needs ProgramFiles. Get Windows' actual known folders without inheriting Host secrets.
    const powershell = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; @([Environment]::GetFolderPath('ProgramFiles'), [Environment]::GetFolderPath('CommonApplicationData')) | ConvertTo-Json -Compress"],
      { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const [programFiles, programData] = JSON.parse(output.trim().replace(/^\uFEFF/, ''));
    env.ProgramFiles ||= programFiles;
    env.ProgramData ||= programData;
    env.SystemDrive ||= path.parse(env.SystemRoot).root.replace(/\\$/, '');
  }
  return env;
}

async function launchExecutable(target, env) {
  await new Promise((resolve, reject) => {
    const macApp = target.kind === 'macos-app';
    const child = spawn(macApp ? '/usr/bin/open' : target.path, macApp ? ['-a', target.path] : [], {
      cwd: path.dirname(target.path),
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function handleEnsureRunning(params) {
  const initial = await probeStudioHealth(1000);
  if (initial.online) {
    return {
      ok: true,
      running: true,
      launched: false,
      url: `http://${STUDIO_HOST}:${STUDIO_PORT}`,
      health: initial.health,
      message: '本机 StageCut 导演引擎已在运行中。',
    };
  }

  const configuredPath =
    params && typeof params.executablePath === 'string' ? params.executablePath.trim() : '';
  const env = desktopEnvironment();
  const found = findStageCutExecutable(configuredPath, env);

  if (!found) {
    return {
      ok: false,
      running: false,
      launched: false,
      needsSetup: true,
      url: `http://${STUDIO_HOST}:${STUDIO_PORT}`,
      message:
        '未检测到运行中的 StageCut 引擎，也未在默认安装目录找到 StageCut 桌面端。请先手动启动 StageCut（安装版 / 便携版 / npm run start），或在插件设置中填写 StageCut.exe 路径。',
    };
  }

  try {
    await launchExecutable(found, env);
  } catch (err) {
    return {
      ok: false,
      running: false,
      launched: false,
      url: `http://${STUDIO_HOST}:${STUDIO_PORT}`,
      message: `尝试启动本机 StageCut 失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Wait up to 14 seconds for the local HTTP server to become healthy
  const deadline = Date.now() + 14_000;
  while (Date.now() < deadline) {
    await sleep(500);
    const probe = await probeStudioHealth(900);
    if (probe.online) {
      return {
        ok: true,
        running: true,
        launched: true,
        url: `http://${STUDIO_HOST}:${STUDIO_PORT}`,
        health: probe.health,
        message: '已自动唤醒本机 StageCut 桌面端并连接本地引擎。',
      };
    }
  }

  return {
    ok: false,
    running: false,
    launched: true,
    url: `http://${STUDIO_HOST}:${STUDIO_PORT}`,
    message:
      '已尝试启动本机 StageCut 桌面端，但 127.0.0.1:3210 在 14 秒内仍未响应，请稍候刷新重试或检查窗口状态。',
  };
}

let starting;
const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!req || typeof req !== 'object' || req.id === undefined || req.id === null) {
    return;
  }

  try {
    if (req.method === 'stagecut/ensure_running') {
      starting ??= handleEnsureRunning(req.params || {}).finally(() => { starting = undefined; });
      const result = await starting;
      sendJsonRpc({ jsonrpc: '2.0', id: req.id, result });
      return;
    }

    if (req.method === 'stagecut/probe') {
      const probed = await probeStudioHealth(1000);
      sendJsonRpc({ jsonrpc: '2.0', id: req.id, result: probed });
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${String(req.method)}` },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id: req.id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
});
