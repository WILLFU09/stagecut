import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RuntimeMode } from '../../shared/types';

export interface RuntimePathsConfig {
  runtimeMode?: RuntimeMode;
  appRoot?: string;
  resourcesRoot?: string;
  extensionDirPath?: string;
  clientDistRoot?: string;
  dataRoot?: string;
  projectsRoot?: string;
}

export interface ResolvedRuntimePaths {
  runtimeMode: RuntimeMode;
  appRoot: string;
  resourcesRoot: string;
  clientDistRoot: string;
  dataRoot: string;
  configRoot: string;
  settingsFile: string;
  defaultProjectsRoot: string;
  extensionDirPath: string;
  pythonToolsDir: string;
}

function isExistingDirSync(dirPath: string): boolean {
  try {
    return fsSync.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFileSync(filePath: string): boolean {
  try {
    return fsSync.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectoryWritableSync(dirPath: string): boolean {
  try {
    fsSync.mkdirSync(dirPath, { recursive: true });
    const probeFile = path.join(
      dirPath,
      `.stagecut_write_probe_${process.pid}_${Date.now()}.tmp`,
    );
    fsSync.writeFileSync(probeFile, 'ok', 'utf8');
    fsSync.rmSync(probeFile, { force: true });
    return true;
  } catch {
    return false;
  }
}

function detectCurrentModuleDir(): string {
  // Compatible with both CJS (esbuild desktop bundle) and ESM (tsx dev/start)
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // Fallback below
  }
  return process.cwd();
}

function inferAppRootFromFs(): string {
  const envAppRoot = process.env.STAGECUT_APP_ROOT?.trim();
  if (envAppRoot) {
    return path.resolve(envAppRoot);
  }

  const startDir = detectCurrentModuleDir();
  let cursor = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const pkgFile = path.join(cursor, 'package.json');
    if (
      isExistingFileSync(pkgFile) &&
      (isExistingDirSync(path.join(cursor, 'src')) ||
        isExistingDirSync(path.join(cursor, 'dist')))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  // Fallback matching original `src/server/services/projectStore.ts` layout
  return path.resolve(startDir, '../../..');
}

function inferDefaultUserDataDir(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'StageCut');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'StageCut');
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdgConfig, 'StageCut');
}

function parseRuntimeMode(raw: string | undefined): RuntimeMode | undefined {
  if (
    raw === 'desktop-installed' ||
    raw === 'desktop-portable' ||
    raw === 'web-prod' ||
    raw === 'web-dev'
  ) {
    return raw;
  }
  return undefined;
}

function inferRuntimeMode(): RuntimeMode {
  const envMode = parseRuntimeMode(process.env.STAGECUT_RUNTIME_MODE?.trim());
  if (envMode) return envMode;

  if (process.env.PORTABLE_EXECUTABLE_DIR?.trim()) {
    return 'desktop-portable';
  }
  if (process.env.STAGECUT_DESKTOP === '1' || typeof (process as NodeJS.Process & { versions?: Record<string, string> }).versions?.electron === 'string') {
    return 'desktop-installed';
  }
  if (process.argv.includes('--prod') || process.env.NODE_ENV === 'production') {
    return 'web-prod';
  }
  return 'web-dev';
}

function inferDataRoot(mode: RuntimeMode, appRoot: string): string {
  const envDataRoot = process.env.STAGECUT_DATA_ROOT?.trim();
  if (envDataRoot) {
    return path.resolve(envDataRoot);
  }

  if (mode === 'desktop-portable') {
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR?.trim();
    if (portableDir) {
      const candidate = path.join(path.resolve(portableDir), 'StageCutData');
      if (isDirectoryWritableSync(candidate)) {
        return candidate;
      }
    }
    return inferDefaultUserDataDir();
  }

  if (mode === 'desktop-installed') {
    return inferDefaultUserDataDir();
  }

  // Web dev / Web prod modes preserve 100% backward-compatible repo-local storage
  return appRoot;
}

function inferResourcesRoot(appRoot: string): string {
  const envResources = process.env.STAGECUT_RESOURCES_ROOT?.trim();
  if (envResources) {
    return path.resolve(envResources);
  }
  const electronResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (
    typeof electronResources === 'string' &&
    electronResources.trim().length > 0 &&
    (isExistingDirSync(path.join(electronResources, 'extensions', 'stagecut-gemini-bridge')) ||
      isExistingDirSync(path.join(electronResources, 'tools', 'python')))
  ) {
    return path.resolve(electronResources);
  }
  return appRoot;
}

function resolveSubResourcePath(
  resourcesRoot: string,
  appRoot: string,
  segments: readonly string[],
): string {
  const inResources = path.join(resourcesRoot, ...segments);
  if (isExistingDirSync(inResources) || isExistingFileSync(inResources)) {
    return inResources;
  }
  const inApp = path.join(appRoot, ...segments);
  if (isExistingDirSync(inApp) || isExistingFileSync(inApp)) {
    return inApp;
  }
  return inResources;
}

function buildResolvedRuntimePaths(overrides: RuntimePathsConfig = {}): ResolvedRuntimePaths {
  const appRoot = overrides.appRoot ? path.resolve(overrides.appRoot) : inferAppRootFromFs();
  const runtimeMode = overrides.runtimeMode ?? inferRuntimeMode();
  const resourcesRoot = overrides.resourcesRoot
    ? path.resolve(overrides.resourcesRoot)
    : inferResourcesRoot(appRoot);
  const clientDistRoot = overrides.clientDistRoot
    ? path.resolve(overrides.clientDistRoot)
    : process.env.STAGECUT_CLIENT_DIST_ROOT?.trim()
      ? path.resolve(process.env.STAGECUT_CLIENT_DIST_ROOT.trim())
      : path.join(appRoot, 'dist', 'client');
  const dataRoot = overrides.dataRoot
    ? path.resolve(overrides.dataRoot)
    : inferDataRoot(runtimeMode, appRoot);
  const configRoot = path.join(dataRoot, 'config');
  const settingsFile = path.join(configRoot, 'settings.json');
  const defaultProjectsRoot = overrides.projectsRoot?.trim()
    ? path.resolve(overrides.projectsRoot.trim())
    : path.join(dataRoot, 'projects');
  const extensionDirPath = overrides.extensionDirPath ?? resolveSubResourcePath(resourcesRoot, appRoot, [
    'extensions',
    'stagecut-gemini-bridge',
  ]);
  const pythonToolsDir = resolveSubResourcePath(resourcesRoot, appRoot, ['tools', 'python']);

  return {
    runtimeMode,
    appRoot,
    resourcesRoot,
    clientDistRoot,
    dataRoot,
    configRoot,
    settingsFile,
    defaultProjectsRoot,
    extensionDirPath,
    pythonToolsDir,
  };
}

let activePaths: ResolvedRuntimePaths = buildResolvedRuntimePaths();

export function configureRuntimePaths(overrides: RuntimePathsConfig = {}): ResolvedRuntimePaths {
  activePaths = buildResolvedRuntimePaths(overrides);
  return activePaths;
}

export function getRuntimePaths(): ResolvedRuntimePaths {
  return activePaths;
}

export function getRuntimeMode(): RuntimeMode {
  return activePaths.runtimeMode;
}

export function getAppRoot(): string {
  return activePaths.appRoot;
}

export function getResourcesRoot(): string {
  return activePaths.resourcesRoot;
}

export function getClientDistRoot(): string {
  return activePaths.clientDistRoot;
}

export function getDataRoot(): string {
  return activePaths.dataRoot;
}

export function getConfigRoot(): string {
  return activePaths.configRoot;
}

export function getSettingsFile(): string {
  return activePaths.settingsFile;
}

export function getExtensionDirPath(): string {
  return activePaths.extensionDirPath;
}

export function getPythonToolsDir(): string {
  return activePaths.pythonToolsDir;
}
