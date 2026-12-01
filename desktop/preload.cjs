'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function readArgValue(prefix, fallback) {
  const hit = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const runtimeMode = readArgValue('--stagecut-runtime-mode=', 'desktop-installed');
const appVersion = readArgValue('--stagecut-app-version=', '0.1.0');

const desktopBridge = Object.freeze({
  isElectron: true,
  platform: process.platform,
  runtimeMode,
  appVersion,
  selectDirectory: (options) => ipcRenderer.invoke('stagecut:select-directory', options || {}),
  openPath: (targetPath) => ipcRenderer.invoke('stagecut:open-path', targetPath),
  openExternal: (url) => ipcRenderer.invoke('stagecut:open-external', url),
  getDesktopPreferences: () => ipcRenderer.invoke('stagecut:get-desktop-prefs'),
  updateDesktopPreferences: (patch) =>
    ipcRenderer.invoke('stagecut:update-desktop-prefs', patch || {}),
  restartEngine: () => ipcRenderer.invoke('stagecut:restart-engine'),
});

contextBridge.exposeInMainWorld('stagecutDesktop', desktopBridge);
