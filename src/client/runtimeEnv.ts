import type { RuntimeMode } from '../shared/types';

export type StageCutHostEnv = 'desktop' | 'web' | 'cindy' | 'antigravity';

export interface DesktopPreferences {
  minimizeToTray: boolean;
  launchAtLogin: boolean;
  extensionDirPath?: string;
  dataRoot?: string;
  projectsRoot?: string;
}

export interface StageCutDesktopBridge {
  readonly isElectron: true;
  readonly platform: string;
  readonly runtimeMode: Extract<RuntimeMode, 'desktop-installed' | 'desktop-portable'>;
  readonly appVersion: string;
  selectDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<string | null>;
  openPath: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
  getDesktopPreferences: () => Promise<DesktopPreferences>;
  updateDesktopPreferences: (
    patch: Partial<Pick<DesktopPreferences, 'minimizeToTray' | 'launchAtLogin'>>,
  ) => Promise<DesktopPreferences>;
  restartEngine: () => Promise<{ ok: boolean; url?: string; error?: string }>;
}

declare global {
  interface Window {
    stagecutDesktop?: StageCutDesktopBridge;
  }
}

export function getDesktopBridge(): StageCutDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.stagecutDesktop;
  return bridge && bridge.isElectron === true ? bridge : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}

export function detectHostEnv(): StageCutHostEnv {
  if (typeof window === 'undefined') return 'web';

  if (isDesktopApp()) return 'desktop';
  if (window.parent === window) return 'web';
  try {
    const params = new URLSearchParams(window.location.search);
    const embed = (params.get('embed') ?? '').trim().toLowerCase();
    if (embed === 'cindy') return 'cindy';
    if (embed === 'antigravity') return 'antigravity';
  } catch {
    // Ignore malformed query string
  }

  return 'web';
}

export function isEmbeddedInCindy(): boolean {
  return detectHostEnv() === 'cindy';
}

export function isEmbeddedInAntigravityHost(): boolean {
  return detectHostEnv() === 'antigravity';
}

export function hasAgentChatHost(): boolean {
  const env = detectHostEnv();
  return env === 'cindy' || env === 'antigravity';
}

export function getAgentHostName(): 'Cindy' | 'Antigravity' | null {
  const env = detectHostEnv();
  if (env === 'cindy') return 'Cindy';
  if (env === 'antigravity') return 'Antigravity';
  return null;
}

export function openExternalUrl(url: string): void {
  const desktop = getDesktopBridge();
  if (desktop) {
    void desktop.openExternal(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
    return;
  }
  const env = detectHostEnv();
  if (env === 'cindy') {
    try {
      window.parent.postMessage({ type: 'stagecut:host_open_external', host: env, url }, '*');
      return;
    } catch {
      // Fall through to window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
