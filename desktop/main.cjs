'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} = require('electron');

const PREFERRED_PORT = Number.parseInt(process.env.STAGECUT_PORT || '3210', 10) || 3210;
const HOST = '127.0.0.1';
const SMOKE_CHECK_FILE = (process.env.STAGECUT_SMOKE_CHECK_FILE || '').trim();
const IS_SMOKE_MODE = SMOKE_CHECK_FILE.length > 0;

function isWritableDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.join(dirPath, `.sc_probe_${process.pid}_${Date.now()}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

function resolveDesktopRuntime() {
  const appRoot = app.getAppPath();
  const isPackaged = app.isPackaged;
  const resourcesRoot = isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const clientDistRoot = path.join(appRoot, 'dist', 'client');

  const portableDir = (process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
  const isPortable = portableDir.length > 0;
  let runtimeMode = isPortable ? 'desktop-portable' : 'desktop-installed';
  if (
    process.env.STAGECUT_RUNTIME_MODE === 'desktop-portable' ||
    process.env.STAGECUT_RUNTIME_MODE === 'desktop-installed'
  ) {
    runtimeMode = process.env.STAGECUT_RUNTIME_MODE;
  }

  let dataRoot = (process.env.STAGECUT_DATA_ROOT || '').trim();
  if (dataRoot) {
    dataRoot = path.resolve(dataRoot);
    fs.mkdirSync(dataRoot, { recursive: true });
  } else if (runtimeMode === 'desktop-portable' && portableDir) {
    const portableData = path.join(path.resolve(portableDir), 'StageCutData');
    if (isWritableDir(portableData)) {
      dataRoot = portableData;
    } else {
      dataRoot = app.getPath('userData');
      fs.mkdirSync(dataRoot, { recursive: true });
    }
  } else {
    dataRoot = app.getPath('userData');
    fs.mkdirSync(dataRoot, { recursive: true });
  }

  const extensionDirInRes = path.join(resourcesRoot, 'extensions', 'stagecut-gemini-bridge');
  const extensionDirPath = isPortable
    ? path.join(dataRoot, 'extensions', 'stagecut-gemini-bridge')
    : extensionDirInRes;

  return {
    appRoot,
    resourcesRoot,
    clientDistRoot,
    dataRoot,
    runtimeMode,
    extensionDirPath,
    prefsFile: path.join(dataRoot, 'config', 'desktop_prefs.json'),
  };
}

function loadDesktopPrefs(prefsFile) {
  const defaults = {
    minimizeToTray: true,
    launchAtLogin: false,
    windowBounds: { width: 1380, height: 880 },
  };
  try {
    const raw = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        minimizeToTray:
          typeof raw.minimizeToTray === 'boolean' ? raw.minimizeToTray : defaults.minimizeToTray,
        launchAtLogin:
          typeof raw.launchAtLogin === 'boolean' ? raw.launchAtLogin : defaults.launchAtLogin,
        windowBounds:
          raw.windowBounds &&
          typeof raw.windowBounds.width === 'number' &&
          typeof raw.windowBounds.height === 'number'
            ? {
                width: Math.max(960, Math.round(raw.windowBounds.width)),
                height: Math.max(640, Math.round(raw.windowBounds.height)),
              }
            : defaults.windowBounds,
      };
    }
  } catch {
    // Use defaults on first boot
  }
  return defaults;
}

function saveDesktopPrefs(prefsFile, prefs) {
  try {
    fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
    fs.writeFileSync(prefsFile, `${JSON.stringify(prefs, null, 2)}\n`, 'utf8');
  } catch (err) {
    console.warn('[StageCut Desktop] Failed to persist desktop prefs:', err);
  }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function fetchLocalJson(url, timeoutMs = 900) {
  return new Promise((resolve) => {
    let settled = false;
    const req = http.get(url, (res) => {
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
            resolve(JSON.parse(body));
          } catch {
            resolve(null);
          }
        } else {
          resolve(null);
        }
      });
    });
    req.setTimeout(timeoutMs, () => {
      if (settled) return;
      settled = true;
      req.destroy();
      resolve(null);
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve(null);
    });
  });
}

function pathsMatch(a, b) {
  if (!a || !b) return false;
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function loadIconImage(fileName) {
  const candidates = [
    path.join(__dirname, 'icons', fileName),
    path.join(app.getAppPath(), 'desktop', 'icons', fileName),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      const img = nativeImage.createFromPath(cand);
      if (!img.isEmpty()) return img;
    }
  }
  return nativeImage.createEmpty();
}

app.setName('StageCut');
const runtime = resolveDesktopRuntime();
app.setPath('userData', runtime.dataRoot);
app.setPath('sessionData', runtime.dataRoot);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
let desktopPrefs = null;
let startedServer = null;
let studioUrl = `http://${HOST}:${PREFERRED_PORT}`;
let reusingExternalServer = false;
let mainWindow = null;
let tray = null;
let isQuitting = false;
let shownTrayHintOnce = false;

function isSameStudioOrigin(rawUrl) {
  try {
    const target = new URL(rawUrl);
    const base = new URL(studioUrl);
    return target.origin === base.origin;
  } catch {
    return false;
  }
}

function loadServerModule() {
  const bundlePath = path.join(runtime.appRoot, 'dist', 'server', 'server.cjs');
  if (!fs.existsSync(bundlePath)) {
    throw new Error(`Missing bundled server: ${bundlePath}. Run npm.cmd run build:server first.`);
  }
  return require(bundlePath);
}

async function startOrAttachEngine() {
  // 1. Check if preferred port already hosts a healthy StageCut instance
  const existingHealth = await fetchLocalJson(
    `http://${HOST}:${PREFERRED_PORT}/api/health`,
    850,
  );
  if (
    existingHealth &&
    existingHealth.ok === true &&
    existingHealth.name === 'stagecut' &&
    !IS_SMOKE_MODE &&
    pathsMatch(existingHealth.dataRoot, runtime.dataRoot)
  ) {
    reusingExternalServer = true;
    startedServer = null;
    studioUrl = `http://${HOST}:${PREFERRED_PORT}`;
    return { url: studioUrl, reused: true };
  }

  const serverMod = loadServerModule();
  const baseOptions = {
    isProd: true,
    providePluginEndpoint: true,
    host: HOST,
    runtimeMode: runtime.runtimeMode,
    appRoot: runtime.appRoot,
    resourcesRoot: runtime.resourcesRoot,
    clientDistRoot: runtime.clientDistRoot,
    dataRoot: runtime.dataRoot,
    extensionDirPath: runtime.extensionDirPath,
    quiet: IS_SMOKE_MODE,
  };

  // Try preferred port first; if busy, try nearby ports, then ephemeral 0
  const candidatePorts = [];
  if (!existingHealth) {
    candidatePorts.push(PREFERRED_PORT);
  }
  for (let p = PREFERRED_PORT + 1; p <= PREFERRED_PORT + 15; p += 1) {
    candidatePorts.push(p);
  }
  candidatePorts.push(0);

  let lastErr = null;
  for (const port of candidatePorts) {
    try {
      startedServer = await serverMod.startStageCutServer({ ...baseOptions, port });
      reusingExternalServer = false;
      studioUrl = startedServer.url;
      return { url: studioUrl, reused: false };
    } catch (err) {
      lastErr = err;
      const code = err && typeof err === 'object' ? err.code : '';
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new Error('Failed to bind StageCut local server port');
}

async function resolveCurrentProjectsRoot() {
  const health = await fetchLocalJson(`${studioUrl}/api/health`, 1200);
  if (health && typeof health.projectsRoot === 'string' && health.projectsRoot.trim()) {
    return path.resolve(health.projectsRoot.trim());
  }
  return path.join(runtime.dataRoot, 'projects');
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function applyLoginItemSetting(enabled) {
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    });
  } catch (err) {
    console.warn('[StageCut Desktop] Failed to update login item setting:', err);
  }
}

let restartPromise;
function restartInternalEngine() {
  restartPromise ??= restartEngine().finally(() => { restartPromise = undefined; });
  return restartPromise;
}

async function restartEngine() {
  if (reusingExternalServer) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
    return { ok: true, url: studioUrl };
  }
  if (startedServer) {
    await startedServer.close().catch(() => undefined);
    startedServer = null;
  }
  await startOrAttachEngine();
  rebuildTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(studioUrl);
  }
  return { ok: true, url: studioUrl };
}

function rebuildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    {
      label: '打开 StageCut 导演工作台',
      click: () => showMainWindow(),
    },
    {
      label: '在外部浏览器打开',
      click: () => {
        void shell.openExternal(studioUrl);
      },
    },
    {
      label: '打开剧集文件夹',
      click: () => {
        void resolveCurrentProjectsRoot().then((dir) => {
          fs.mkdirSync(dir, { recursive: true });
          void shell.openPath(dir);
        });
      },
    },
    {
      label: '复制 Chrome 四端扩展路径',
      click: () => {
        clipboard.writeText(runtime.extensionDirPath);
        if (process.platform === 'win32' && tray && !tray.isDestroyed()) {
          tray.displayBalloon({
            title: 'StageCut',
            content: `已复制扩展路径：${runtime.extensionDirPath}`,
          });
        }
      },
    },
    { type: 'separator' },
    {
      label: '重启本地引擎',
      click: () => {
        void restartInternalEngine().catch((err) => {
          console.error('[StageCut Desktop] Engine restart failed:', err);
        });
      },
    },
    {
      label: '关闭时最小化到托盘',
      type: 'checkbox',
      checked: desktopPrefs.minimizeToTray,
      click: (item) => {
        desktopPrefs.minimizeToTray = Boolean(item.checked);
        saveDesktopPrefs(runtime.prefsFile, desktopPrefs);
      },
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: desktopPrefs.launchAtLogin,
      click: (item) => {
        desktopPrefs.launchAtLogin = Boolean(item.checked);
        applyLoginItemSetting(desktopPrefs.launchAtLogin);
        saveDesktopPrefs(runtime.prefsFile, desktopPrefs);
      },
    },
    { type: 'separator' },
    {
      label: '退出 StageCut',
      click: () => {
        void quitCleanly(0);
      },
    },
  ]);
  tray.setToolTip(
    `StageCut 导演工作台 (${runtime.runtimeMode === 'desktop-portable' ? '便携版' : '安装版'}) · ${studioUrl}`,
  );
  tray.setContextMenu(menu);
}

function setupTray() {
  if (IS_SMOKE_MODE) return;
  const trayImg = loadIconImage('tray.png');
  const fallbackImg = trayImg.isEmpty() ? loadIconImage('icon.png') : trayImg;
  tray = new Tray(fallbackImg);
  tray.on('double-click', () => showMainWindow());
  tray.on('click', () => showMainWindow());
  rebuildTrayMenu();
}

function createMainWindow() {
  const winIcon = loadIconImage(process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const bounds = desktopPrefs.windowBounds || { width: 1380, height: 880 };

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'StageCut · 导演工作台',
    backgroundColor: '#f5f5f7',
    icon: winIcon.isEmpty() ? undefined : winIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--stagecut-runtime-mode=${runtime.runtimeMode}`,
        `--stagecut-app-version=${app.getVersion()}`,
      ],
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isSameStudioOrigin(url)) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (!IS_SMOKE_MODE && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.on('resize', () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized()) return;
    const [width, height] = mainWindow.getSize();
    desktopPrefs.windowBounds = { width, height };
    saveDesktopPrefs(runtime.prefsFile, desktopPrefs);
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && !IS_SMOKE_MODE && desktopPrefs.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
      if (!shownTrayHintOnce && process.platform === 'win32' && tray && !tray.isDestroyed()) {
        shownTrayHintOnce = true;
        tray.displayBalloon({
          title: 'StageCut 已在后台运行',
          content: 'Chrome 扩展连接与下载自动入库保持在线，双击托盘图标可随时唤回窗口。',
        });
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(studioUrl);
}

function handleStudioIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        !frame || frame !== event.sender.mainFrame || !isSameStudioOrigin(frame.url) ||
        new URL(frame.url).pathname !== '/') {
      throw new Error('Open this control in the StageCut workstation.');
    }
    return handler(event, ...args);
  });
}

function registerIpcHandlers() {
  handleStudioIpc('stagecut:select-directory', async (_event, options) => {
    const title =
      options && typeof options.title === 'string' && options.title.trim()
        ? options.title.trim()
        : '选择文件夹';
    const defaultPath =
      options && typeof options.defaultPath === 'string' && options.defaultPath.trim()
        ? options.defaultPath.trim()
        : undefined;
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title,
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  handleStudioIpc('stagecut:open-path', async (_event, targetPath) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      return { ok: false, error: 'Empty path' };
    }
    const resolved = path.resolve(targetPath.trim());
    try {
      if (!fs.existsSync(resolved)) {
        return { ok: false, error: `Directory does not exist: ${resolved}` };
      }
      if (!fs.statSync(resolved).isDirectory()) {
        return { ok: false, error: 'Only directories can be opened via stagecut:open-path' };
      }
      const errMsg = await shell.openPath(resolved);
      if (errMsg) {
        return { ok: false, error: errMsg };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handleStudioIpc('stagecut:open-external', async (_event, rawUrl) => {
    if (typeof rawUrl !== 'string' || !isAllowedExternalUrl(rawUrl)) {
      return { ok: false, error: 'Unsupported external URL protocol' };
    }
    await shell.openExternal(rawUrl);
    return { ok: true };
  });

  handleStudioIpc('stagecut:get-desktop-prefs', async () => {
    const projectsRoot = await resolveCurrentProjectsRoot();
    return {
      minimizeToTray: desktopPrefs.minimizeToTray,
      launchAtLogin: desktopPrefs.launchAtLogin,
      extensionDirPath: runtime.extensionDirPath,
      dataRoot: runtime.dataRoot,
      projectsRoot,
    };
  });

  handleStudioIpc('stagecut:update-desktop-prefs', async (_event, patch) => {
    if (patch && typeof patch === 'object') {
      if (typeof patch.minimizeToTray === 'boolean') {
        desktopPrefs.minimizeToTray = patch.minimizeToTray;
      }
      if (typeof patch.launchAtLogin === 'boolean') {
        desktopPrefs.launchAtLogin = patch.launchAtLogin;
        applyLoginItemSetting(desktopPrefs.launchAtLogin);
      }
      saveDesktopPrefs(runtime.prefsFile, desktopPrefs);
      rebuildTrayMenu();
    }
    const projectsRoot = await resolveCurrentProjectsRoot();
    return {
      minimizeToTray: desktopPrefs.minimizeToTray,
      launchAtLogin: desktopPrefs.launchAtLogin,
      extensionDirPath: runtime.extensionDirPath,
      dataRoot: runtime.dataRoot,
      projectsRoot,
    };
  });

  handleStudioIpc('stagecut:restart-engine', async () => {
    try {
      return await restartInternalEngine();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

async function quitCleanly(exitCode = 0) {
  if (isQuitting) return;
  isQuitting = true;

  try {
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
  } catch {
    // Ignore tray cleanup failure
  }

  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
      mainWindow = null;
    }
  } catch {
    // Ignore window cleanup failure
  }

  if (startedServer) {
    try {
      await startedServer.close();
    } catch {
      // Ignore server close error on shutdown
    }
    startedServer = null;
  }

  app.exit(exitCode);
}

async function runDesktopSmokeCheck() {
  const rendererErrors = [];
  const win = mainWindow;
  if (!win) {
    throw new Error('Main window missing during smoke check');
  }

  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') rendererErrors.push(details.message);
  });
  win.webContents.on('preload-error', (_event, _file, error) => rendererErrors.push(error.message));

  win.webContents.on('render-process-gone', (_event, details) => {
    rendererErrors.push(`render-process-gone: ${details.reason}`);
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Smoke check page load timeout')), 20000);
    win.webContents.once('did-fail-load', (_e, code, desc) => {
      clearTimeout(timer);
      reject(new Error(`did-fail-load (${code}): ${desc}`));
    });
    win.webContents.once('did-finish-load', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  async function exerciseWorkstation() {
    async function waitFor(selector) {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const element = document.querySelector(selector);
        if (element) return element;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Window did not reach ' + selector);
    }
    await waitFor('.sc-workspace-panel');
    const hasAgyBtn = [...document.querySelectorAll('button')].some((b) =>
      /Antigravity/i.test(b.innerText));
    (await waitFor('.sc-library-nav-btn')).click();
    await waitFor('.sc-library-empty, .sc-poster-card');
    const envCards = [...document.querySelectorAll('.sc-env-card')];
    if (envCards.length !== 4) throw new Error('Missing library environment cards');
    envCards[3].click();
    const directory = await waitFor('dialog[open] input[placeholder="./projects"]');
    const controls = [...directory.parentElement.querySelectorAll('button')].map((b) => b.innerText.trim());
    if (controls.length < 2) throw new Error('Missing desktop folder controls');
    const prefs = await window.stagecutDesktop.getDesktopPreferences();
    (await waitFor('dialog[open] .sc-dialog__close')).click();
    (await waitFor('.sc-brand-btn')).click();
    await waitFor('.sc-workspace-panel');
    return {
      title: document.title, ready: true, hasAgyBtn,
      hasDesktopBridge: window.stagecutDesktop.isElectron,
      runtimeModeFromPreload: window.stagecutDesktop.runtimeMode,
      environmentCards: envCards.length, folderControls: controls, projectsRoot: prefs.projectsRoot,
    };
  }
  const domSnapshot = await win.webContents.executeJavaScript(`(${exerciseWorkstation.toString()})()`);

  const health = await fetchLocalJson(`${studioUrl}/api/health`, 3000);
  const overview = await fetchLocalJson(`${studioUrl}/api/system/overview`, 4000);

  const report = {
    ok:
      Boolean(health && health.ok) &&
      Boolean(overview && overview.ok) &&
      Boolean(domSnapshot && domSnapshot.ready && domSnapshot.hasDesktopBridge && !domSnapshot.hasAgyBtn) &&
      rendererErrors.length === 0,
    studioUrl,
    runtimeMode: runtime.runtimeMode,
    dataRoot: runtime.dataRoot,
    resourcesRoot: runtime.resourcesRoot,
    extensionDirExists: fs.existsSync(runtime.extensionDirPath),
    pythonToolsExists: Boolean(
      overview && overview.paths && fs.existsSync(overview.paths.pythonToolsDir),
    ),
    health,
    overviewPaths: overview ? overview.paths : null,
    overviewEnv: overview ? overview.environment : null,
    domSnapshot,
    rendererErrors,
    timestamp: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(SMOKE_CHECK_FILE), { recursive: true });
  fs.writeFileSync(SMOKE_CHECK_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await quitCleanly(report.ok ? 0 : 1);
}

app.on('second-instance', () => {
  if (mainWindow) showMainWindow();
});

app.on('window-all-closed', () => {
  if (!desktopPrefs || !desktopPrefs.minimizeToTray || isQuitting || IS_SMOKE_MODE) {
    void quitCleanly(0);
  }
});

app.on('before-quit', (event) => {
  if (isQuitting) return;
  event.preventDefault();
  void quitCleanly(0);
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  desktopPrefs = loadDesktopPrefs(runtime.prefsFile);
  registerIpcHandlers();

  try {
    if (!pathsMatch(runtime.extensionDirPath, path.join(runtime.resourcesRoot, 'extensions', 'stagecut-gemini-bridge'))) {
      // A sideloaded Chrome extension must survive removal of the portable launcher's temporary resources.
      fs.cpSync(path.join(runtime.resourcesRoot, 'extensions', 'stagecut-gemini-bridge'), runtime.extensionDirPath, { recursive: true });
    }
    await startOrAttachEngine();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[StageCut Desktop] Failed to boot engine:', err);
    if (IS_SMOKE_MODE) {
      fs.mkdirSync(path.dirname(SMOKE_CHECK_FILE), { recursive: true });
      fs.writeFileSync(
        SMOKE_CHECK_FILE,
        `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`,
        'utf8',
      );
      await quitCleanly(1);
      return;
    }
    dialog.showErrorBox('StageCut 启动失败', `无法启动本地导演引擎：\n${message}`);
    await quitCleanly(1);
    return;
  }

  setupTray();
  createMainWindow();

  if (IS_SMOKE_MODE) {
    try {
      await runDesktopSmokeCheck();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      fs.mkdirSync(path.dirname(SMOKE_CHECK_FILE), { recursive: true });
      fs.writeFileSync(
        SMOKE_CHECK_FILE,
        `${JSON.stringify({ ok: false, error: message, studioUrl }, null, 2)}\n`,
        'utf8',
      );
      await quitCleanly(1);
    }
  }
});
