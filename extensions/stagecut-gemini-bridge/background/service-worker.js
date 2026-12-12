'use strict';

const EXTENSION_VERSION = '2.5.0';
const DEFAULT_WS_URL = 'ws://127.0.0.1:3210/ws?role=gemini-bridge';
const FALLBACK_WS_URL = 'ws://localhost:3210/ws?role=gemini-bridge';
const KEEPALIVE_ALARM_NAME = 'stagecut-keepalive';
const RECONNECT_ALARM_NAME = 'stagecut-reconnect';
const STORAGE_SETTINGS_KEY = 'stagecut_bridge_settings';
const STORAGE_STATE_KEY = 'stagecut_bridge_state';
const STORAGE_ACTIVITY_KEY = 'stagecut_bridge_activity';
const STORAGE_ACTIVE_SLOT_KEY = 'stagecut_active_slot';

const CONNECTOR_DEFAULTS = {
  flow: 'https://flow.google.com/',
  flow_music: 'https://www.flowmusic.app/?utm_source=flow',
  gemini: 'https://gemini.google.com/app',
  colab: 'https://colab.research.google.com/',
  notebooklm: 'https://notebooklm.google.com/'
};

let activeSlotLeaseCache = null;

let ws = null;
let connectPromise = null;
let connectionRevision = 0;
let activeStudio = null;
const videoReceiptWaiters = new Map();
const videoOwnerPrefix = 'stagecut_video_owner_';
let discoveredStudios = [];
let discoveryInFlight = null;
let reconnectTimerId = null;
let activeTurn = null; // { requestId, tabId, startedAt }
const activeFlowRefFingerprints = new Map(); // requestId -> Array<{ dhash: bigint, rgb: Uint8Array }>
const urlSwFingerprintCache = new Map(); // url -> { dhash: bigint, rgb: Uint8Array } | null

function computeSwImageFingerprintFromRgba(rgba) {
  if (!rgba || rgba.length < 9 * 8 * 4) return null;
  const rgb = new Uint8Array(9 * 8 * 3);
  const luma = new Uint8Array(9 * 8);
  for (let i = 0; i < 9 * 8; i += 1) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    luma[i] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
  }
  let bits = 0n;
  let bitIdx = 0n;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      if (luma[y * 9 + x] > luma[y * 9 + x + 1]) {
        bits |= 1n << bitIdx;
      }
      bitIdx += 1n;
    }
  }
  return { dhash: bits, rgb };
}

async function computeSwImageFingerprintFromBlob(blob) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function' || !blob) {
    return null;
  }
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(9, 8);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, 9, 8);
    const imgData = ctx.getImageData(0, 0, 9, 8);
    return computeSwImageFingerprintFromRgba(imgData.data);
  } catch {
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
    }
  }
}

async function computeSwImageFingerprintFromBase64(dataBase64, mimeType = 'image/png') {
  if (!dataBase64 || typeof atob !== 'function' || typeof Blob !== 'function') return null;
  try {
    const clean = String(dataBase64).replace(/^data:[^;]+;base64,/, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return await computeSwImageFingerprintFromBlob(new Blob([bytes], { type: mimeType || 'image/png' }));
  } catch {
    return null;
  }
}

async function computeSwImageFingerprintFromUrl(url) {
  if (!url) return null;
  if (urlSwFingerprintCache.has(url)) {
    return urlSwFingerprintCache.get(url);
  }
  let fp = null;
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (res.ok) {
      const blob = await res.blob();
      fp = await computeSwImageFingerprintFromBlob(blob);
    }
  } catch {
    fp = null;
  }
  if (urlSwFingerprintCache.size >= 256) {
    const firstKey = urlSwFingerprintCache.keys().next().value;
    if (firstKey) urlSwFingerprintCache.delete(firstKey);
  }
  urlSwFingerprintCache.set(url, fp);
  return fp;
}

function isSwVisualDuplicate(a, b, maxHamming = 6, maxRgbMad = 8.5) {
  if (!a || !b) return false;
  let diff = a.dhash ^ b.dhash;
  let ham = 0;
  while (diff !== 0n) {
    ham += Number(diff & 1n);
    diff >>= 1n;
  }
  if (ham > maxHamming) return false;
  const len = Math.min(a.rgb.length, b.rgb.length);
  if (len === 0) return false;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(a.rgb[i] - b.rgb[i]);
  }
  return sum / len <= maxRgbMad;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function nowIso() {
  return new Date().toISOString();
}

async function getSettings() {
  const data = await chrome.storage.local.get(STORAGE_SETTINGS_KEY);
  const stored = data[STORAGE_SETTINGS_KEY] || {};
  return {
    wsUrl: typeof stored.wsUrl === 'string' && stored.wsUrl.trim() ? stored.wsUrl.trim() : DEFAULT_WS_URL,
    dataRoot: typeof stored.dataRoot === 'string' ? stored.dataRoot : '',
    manualEndpoint: stored.manualEndpoint === true ||
      (stored.manualEndpoint === undefined && stored.wsUrl && ![DEFAULT_WS_URL, FALLBACK_WS_URL].includes(stored.wsUrl)),
    reconnectAttempt: Number.isFinite(stored.reconnectAttempt) ? stored.reconnectAttempt : 0
  };
}

let settingsWrite = Promise.resolve();
function saveSettings(partial, pinIfUnset = '') {
  const update = settingsWrite.then(async () => {
    const current = await getSettings();
    const next = { ...current, ...partial };
    if (pinIfUnset && !next.dataRoot) next.dataRoot = pinIfUnset;
    await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: next });
    return next;
  });
  settingsWrite = update.catch(() => {});
  return update;
}

async function getBridgeState() {
  const data = await chrome.storage.session.get(STORAGE_STATE_KEY);
  const stored = data[STORAGE_STATE_KEY] || {};
  return {
    connected: Boolean(stored.connected),
    activeEndpoint: typeof stored.activeEndpoint === 'string' ? stored.activeEndpoint : DEFAULT_WS_URL,
    version: EXTENSION_VERSION,
    geminiTabOpen: Boolean(stored.geminiTabOpen),
    geminiLoggedIn: Boolean(stored.geminiLoggedIn),
    activeConversationUrl: typeof stored.activeConversationUrl === 'string' ? stored.activeConversationUrl : '',
    flowTabOpen: Boolean(stored.flowTabOpen),
    flowReady: Boolean(stored.flowReady),
    flowActiveUrl: typeof stored.flowActiveUrl === 'string' ? stored.flowActiveUrl : '',
    flowMusicTabOpen: Boolean(stored.flowMusicTabOpen),
    flowMusicReady: Boolean(stored.flowMusicReady),
    flowMusicActiveUrl: typeof stored.flowMusicActiveUrl === 'string' ? stored.flowMusicActiveUrl : '',
    colabTabOpen: Boolean(stored.colabTabOpen),
    colabReady: Boolean(stored.colabReady),
    colabActiveUrl: typeof stored.colabActiveUrl === 'string' ? stored.colabActiveUrl : '',
    colabRuntimeState: typeof stored.colabRuntimeState === 'string' ? stored.colabRuntimeState : 'idle',
    notebookLmTabOpen: Boolean(stored.notebookLmTabOpen),
    notebookLmReady: Boolean(stored.notebookLmReady),
    busy: Boolean(stored.busy),
    activeRequestId: typeof stored.activeRequestId === 'string' ? stored.activeRequestId : '',
    lastError: typeof stored.lastError === 'string' ? stored.lastError : '',
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : nowIso()
  };
}

async function saveBridgeState(partial) {
  const current = await getBridgeState();
  const next = {
    ...current,
    ...partial,
    version: EXTENSION_VERSION,
    updatedAt: nowIso()
  };
  await chrome.storage.session.set({ [STORAGE_STATE_KEY]: next });
  return next;
}

async function appendActivity(text, level = 'info') {
  const data = await chrome.storage.local.get(STORAGE_ACTIVITY_KEY);
  const prev = Array.isArray(data[STORAGE_ACTIVITY_KEY]) ? data[STORAGE_ACTIVITY_KEY] : [];
  const next = [{ time: nowIso(), level, text }, ...prev].slice(0, 18);
  await chrome.storage.local.set({ [STORAGE_ACTIVITY_KEY]: next });
}

function sendWsJson(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

async function sendTabMessageAsync(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    return null;
  }
}

async function ensureScriptInjected(tabId, scriptFile, requiredScriptVersion = '') {
  const pong = await sendTabMessageAsync(tabId, { type: 'ext:ping' });
  if (pong && pong.ok && (!requiredScriptVersion || pong.scriptVersion === requiredScriptVersion)) {
    return pong;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [scriptFile]
    });
  } catch {
    return pong && pong.ok ? pong : null;
  }
  await sleep(240);
  return await sendTabMessageAsync(tabId, { type: 'ext:ping' });
}

function ensureGeminiScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/gemini-content.js', '2.4.0');
}

function ensureFlowScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/flow-content.js', '2.5.0');
}

function ensureFlowMusicScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/flowmusic-content.js', '2.3.3');
}

function ensureColabScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/colab-content.js');
}

function ensureNotebookLmScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/notebooklm-content.js', '2.5.0');
}

async function queryNotebookLmTabs() {
  return (await chrome.tabs.query({ url: 'https://notebooklm.google.com/*' })) || [];
}

async function queryFlowTabs() {
  const tabs = await chrome.tabs.query({
    url: ['https://flow.google.com/*', 'https://*.flow.google.com/*', 'https://labs.google/*']
  });
  return (tabs || []).filter((t) => {
    const u = t.url || '';
    if (u.includes('flow.google.com')) return true;
    return u.includes('/tools/flow');
  });
}

async function queryFlowMusicTabs() {
  return (
    (await chrome.tabs.query({
      url: ['https://www.flowmusic.app/*', 'https://flowmusic.app/*', 'https://*.flowmusic.app/*']
    })) || []
  );
}

async function queryColabTabs() {
  return (await chrome.tabs.query({ url: 'https://colab.research.google.com/*' })) || [];
}

async function inspectAllConnectors() {
  // 1. Gemini
  const geminiTabs = (await chrome.tabs.query({ url: 'https://gemini.google.com/*' })) || [];
  let geminiTabOpen = false;
  let geminiLoggedIn = false;
  let activeConversationUrl = '';

  if (geminiTabs.length > 0) {
    geminiTabOpen = true;
    const sorted = geminiTabs.slice().sort((a, b) => {
      const aApp = (a.url || '').includes('/app/') ? 1 : 0;
      const bApp = (b.url || '').includes('/app/') ? 1 : 0;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return bApp - aApp;
    });
    const primary = sorted[0];
    activeConversationUrl = primary.url || CONNECTOR_DEFAULTS.gemini;
    if (typeof primary.id === 'number') {
      let state = await sendTabMessageAsync(primary.id, { type: 'ext:check_state' });
      if ((!state || state.scriptVersion !== '2.4.0') && primary.status === 'complete') {
        await ensureGeminiScriptInjected(primary.id);
        state = await sendTabMessageAsync(primary.id, { type: 'ext:check_state' });
      }
      geminiLoggedIn =
        state && typeof state.loggedIn === 'boolean'
          ? state.loggedIn
          : activeConversationUrl.includes('gemini.google.com/app');
    }
  }

  // 2. Google Flow (flow.google.com)
  const flowTabs = await queryFlowTabs();
  let flowTabOpen = false;
  let flowReady = false;
  let flowActiveUrl = '';
  if (flowTabs.length > 0) {
    flowTabOpen = true;
    const primaryFlow =
      flowTabs.find((t) => t.active && (t.url || '').includes('flow.google.com')) ||
      flowTabs.find((t) => (t.url || '').includes('flow.google.com')) ||
      flowTabs[0];
    flowActiveUrl = primaryFlow.url || CONNECTOR_DEFAULTS.flow;
    if (typeof primaryFlow.id === 'number') {
      let fState = await sendTabMessageAsync(primaryFlow.id, { type: 'ext:check_state' });
      if ((!fState || fState.scriptVersion !== '2.5.0') && primaryFlow.status === 'complete') {
        await ensureFlowScriptInjected(primaryFlow.id);
        fState = await sendTabMessageAsync(primaryFlow.id, { type: 'ext:check_state' });
      }
      flowReady = fState && typeof fState.ready === 'boolean' ? fState.ready : true;
    }
  }

  // 3. Flow Music (www.flowmusic.app)
  const musicTabs = await queryFlowMusicTabs();
  let flowMusicTabOpen = false;
  let flowMusicReady = false;
  let flowMusicActiveUrl = '';
  if (musicTabs.length > 0) {
    flowMusicTabOpen = true;
    const primaryMusic = musicTabs.find((t) => t.active) || musicTabs[0];
    flowMusicActiveUrl = primaryMusic.url || CONNECTOR_DEFAULTS.flow_music;
    if (typeof primaryMusic.id === 'number') {
      let mState = await sendTabMessageAsync(primaryMusic.id, { type: 'ext:check_state' });
      if (!mState && primaryMusic.status === 'complete') {
        await ensureFlowMusicScriptInjected(primaryMusic.id);
        mState = await sendTabMessageAsync(primaryMusic.id, { type: 'ext:check_state' });
      }
      flowMusicReady = mState && typeof mState.ready === 'boolean' ? mState.ready : true;
    }
  }

  // 4. Google Colab
  const colabTabs = await queryColabTabs();
  let colabTabOpen = false;
  let colabReady = false;
  let colabActiveUrl = '';
  let colabRuntimeState = 'idle';
  if (colabTabs.length > 0) {
    colabTabOpen = true;
    const primaryColab = colabTabs.find((t) => t.active) || colabTabs[0];
    colabActiveUrl = primaryColab.url || CONNECTOR_DEFAULTS.colab;
    if (typeof primaryColab.id === 'number') {
      let cState = await sendTabMessageAsync(primaryColab.id, { type: 'ext:check_state' });
      if (!cState && primaryColab.status === 'complete') {
        await ensureColabScriptInjected(primaryColab.id);
        cState = await sendTabMessageAsync(primaryColab.id, { type: 'ext:check_state' });
      }
      colabReady = true;
      if (cState && typeof cState.colabRuntimeState === 'string') {
        colabRuntimeState = cState.colabRuntimeState;
      }
    }
  }

  // 5. NotebookLM
  const notebookTabs = await queryNotebookLmTabs();
  let notebookLmTabOpen = false;
  let notebookLmReady = false;
  if (notebookTabs.length > 0) {
    notebookLmTabOpen = true;
    const primaryNb = notebookTabs.find((t) => t.active) || notebookTabs[0];
    if (typeof primaryNb.id === 'number') {
      let nState = await sendTabMessageAsync(primaryNb.id, { type: 'ext:check_state' });
      if ((!nState || nState.scriptVersion !== '2.5.0') && primaryNb.status === 'complete') {
        await ensureNotebookLmScriptInjected(primaryNb.id);
        nState = await sendTabMessageAsync(primaryNb.id, { type: 'ext:check_state' });
      }
      notebookLmReady = nState && typeof nState.ready === 'boolean' ? nState.ready : true;
    }
  }

  return {
    geminiTabOpen,
    geminiLoggedIn,
    activeConversationUrl,
    flowTabOpen,
    flowReady,
    flowActiveUrl,
    flowMusicTabOpen,
    flowMusicReady,
    flowMusicActiveUrl,
    colabTabOpen,
    colabReady,
    colabActiveUrl,
    colabRuntimeState,
    notebookLmTabOpen,
    notebookLmReady
  };
}

async function buildAndPushState(eventType = 'bridge:state_update') {
  const info = await inspectAllConnectors();
  const state = await saveBridgeState({
    connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
    ...info
  });

  sendWsJson({
    type: eventType,
    version: EXTENSION_VERSION,
    geminiTabOpen: state.geminiTabOpen,
    geminiLoggedIn: state.geminiLoggedIn,
    activeConversationUrl: state.activeConversationUrl || undefined,
    flowTabOpen: state.flowTabOpen,
    flowReady: state.flowReady,
    flowActiveUrl: state.flowActiveUrl || undefined,
    flowMusicTabOpen: state.flowMusicTabOpen,
    flowMusicReady: state.flowMusicReady,
    flowMusicActiveUrl: state.flowMusicActiveUrl || undefined,
    colabTabOpen: state.colabTabOpen,
    colabReady: state.colabReady,
    colabActiveUrl: state.colabActiveUrl || undefined,
    colabRuntimeState: state.colabRuntimeState || 'idle',
    notebookLmTabOpen: state.notebookLmTabOpen,
    notebookLmReady: state.notebookLmReady,
    lastError: state.lastError || ''
  });
  return state;
}

async function waitForTabComplete(tabId, timeoutMs = 18000) {
  let current = null;
  try {
    current = await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
  if (current && current.status === 'complete') {
    await sleep(400);
    return current;
  }

  return await new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      try {
        resolve(await chrome.tabs.get(tabId));
      } catch {
        resolve(null);
      }
    }, timeoutMs);

    function onUpdated(updatedId, changeInfo, tab) {
      if (updatedId === tabId && changeInfo.status === 'complete' && !settled) {
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        setTimeout(() => resolve(tab), 450);
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

function normalizeUrlForCompare(raw) {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return String(raw || '').trim();
  }
}

function isFreshGeminiAppUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.origin !== 'https://gemini.google.com') return false;
    const pathname = u.pathname.replace(/\/+$/, '');
    return pathname === '' || pathname === '/app' || /^\/u\/\d+\/app$/.test(pathname);
  } catch {
    return false;
  }
}

async function resolveOrOpenGeminiTab(
  conversationUrl,
  focusTab = false,
  waitTimeoutMs = 20000,
  forceNewChat = false,
  activateTab = false
) {
  const requestedUrl =
    !forceNewChat &&
    typeof conversationUrl === 'string' &&
    conversationUrl.startsWith('https://gemini.google.com/')
      ? conversationUrl.trim()
      : '';
  const targetUrl = requestedUrl || CONNECTOR_DEFAULTS.gemini;
  const shouldActivate = Boolean(focusTab || activateTab);

  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  if (tabs.length > 0) {
    let targetTab = null;

    if (forceNewChat) {
      // Never hijack or leak prompts into an existing project conversation tab (/app/<chatId>).
      targetTab =
        tabs.find((t) => isFreshGeminiAppUrl(t.url) && (!activeTurn || activeTurn.tabId !== t.id)) ||
        null;
    } else if (requestedUrl) {
      targetTab =
        tabs.find((t) => normalizeUrlForCompare(t.url) === normalizeUrlForCompare(targetUrl)) ||
        tabs.find((t) => isFreshGeminiAppUrl(t.url) && (!activeTurn || activeTurn.tabId !== t.id)) ||
        null;
    } else {
      targetTab = tabs.find((t) => t.active) || tabs[0];
    }

    if (targetTab) {
      const needsNav =
        Boolean(requestedUrl) &&
        normalizeUrlForCompare(targetTab.url) !== normalizeUrlForCompare(targetUrl);
      const needsActivate = shouldActivate && !targetTab.active;

      if (needsNav || needsActivate || focusTab) {
        const updateProps = {};
        if (needsNav) updateProps.url = targetUrl;
        if (needsActivate || focusTab) updateProps.active = true;
        if (Object.keys(updateProps).length > 0) {
          await chrome.tabs.update(targetTab.id, updateProps);
        }
        if (focusTab && typeof targetTab.windowId === 'number') {
          await chrome.windows.update(targetTab.windowId, { focused: true });
        }
      }
      if (waitTimeoutMs <= 0) return targetTab;
      const settled = await waitForTabComplete(targetTab.id, waitTimeoutMs);
      return settled || targetTab;
    }
  }

  // Activate newly created automation tabs inside their browser window (without focusing the OS window
  // unless focusTab=true) so Chromium does not freeze rAF/Quill hydration on a never-shown background tab.
  const created = await chrome.tabs.create({ url: targetUrl, active: shouldActivate });
  if (focusTab && typeof created.windowId === 'number') {
    await chrome.windows.update(created.windowId, { focused: true });
  }
  if (waitTimeoutMs <= 0) return created;
  const settled = await waitForTabComplete(created.id, waitTimeoutMs);
  return settled || created;
}

async function focusBrowserWindow(windowId) {
  if (typeof windowId !== 'number') return;
  try {
    const win = await chrome.windows.get(windowId);
    if (win && win.state === 'minimized') {
      await chrome.windows.update(windowId, { state: 'normal', focused: true });
    } else {
      await chrome.windows.update(windowId, { focused: true });
    }
  } catch {
    // Ignore window focus failure
  }
}

async function resolveOrOpenConnectorTab(connector, customUrl, focusTab = true, waitTimeoutMs = 8000) {
  if (connector === 'gemini') {
    return await resolveOrOpenGeminiTab(customUrl, focusTab, waitTimeoutMs);
  }

  const defaultUrl = CONNECTOR_DEFAULTS[connector] || CONNECTOR_DEFAULTS.flow;
  const targetUrl = typeof customUrl === 'string' && customUrl.startsWith('http') ? customUrl : defaultUrl;

  let existingTabs = [];
  if (connector === 'flow') {
    existingTabs = await queryFlowTabs();
  } else if (connector === 'flow_music') {
    existingTabs = await queryFlowMusicTabs();
  } else if (connector === 'colab') {
    existingTabs = await queryColabTabs();
  }

  if (existingTabs.length > 0) {
    const preferred =
      (connector === 'flow'
        ? existingTabs.find((t) => (t.url || '').includes('flow.google.com/project/')) ||
          existingTabs.find((t) => (t.url || '').includes('flow.google.com'))
        : null) ||
      existingTabs.find((t) => t.active) ||
      existingTabs[0];

    if (preferred && typeof preferred.id === 'number') {
      const updateProps = {};
      if (focusTab) updateProps.active = true;
      if (connector === 'flow' && !(preferred.url || '').includes('flow.google.com')) {
        updateProps.url = CONNECTOR_DEFAULTS.flow;
      }
      if (Object.keys(updateProps).length > 0) {
        await chrome.tabs.update(preferred.id, updateProps);
      }
      if (focusTab) {
        await focusBrowserWindow(preferred.windowId);
      }
      if (waitTimeoutMs <= 0) return preferred;
      const settled = await waitForTabComplete(preferred.id, waitTimeoutMs);
      return settled || preferred;
    }
  }

  const created = await chrome.tabs.create({ url: targetUrl, active: focusTab });
  if (focusTab) {
    await focusBrowserWindow(created.windowId);
  }
  if (waitTimeoutMs <= 0) return created;
  const settled = await waitForTabComplete(created.id, waitTimeoutMs);
  return settled || created;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x4000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return btoa(parts.join(''));
}

async function fetchBinaryAsBase64(mediaUrl, defaultMime = 'application/octet-stream') {
  const response = await fetch(mediaUrl, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${mediaUrl}`);
  }
  const contentType = response.headers.get('content-type') || defaultMime;
  const mimeType = contentType.split(';')[0].trim() || defaultMime;
  const buffer = await response.arrayBuffer();
  return {
    mimeType,
    dataBase64: arrayBufferToBase64(buffer)
  };
}

async function hydrateMediaPackToBase64(pack) {
  const imagesBase64 = [];
  const videosBase64 = [];
  const tracksBase64 = [];

  if (Array.isArray(pack.inlineImages)) {
    for (const img of pack.inlineImages) {
      if (img && img.dataBase64) {
        imagesBase64.push({
          mimeType: img.mimeType || 'image/png',
          dataBase64: img.dataBase64
        });
      }
    }
  }
  if (Array.isArray(pack.imageUrls)) {
    for (const urlItem of pack.imageUrls) {
      const url = typeof urlItem === 'string' ? urlItem : urlItem && urlItem.url;
      if (!url) continue;
      try {
        imagesBase64.push(await fetchBinaryAsBase64(url, 'image/png'));
      } catch (err) {
        await appendActivity(`图片拉取跳过: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
  }

  if (Array.isArray(pack.inlineVideos)) {
    for (const vid of pack.inlineVideos) {
      if (vid && vid.dataBase64) {
        videosBase64.push({
          mimeType: vid.mimeType || 'video/mp4',
          dataBase64: vid.dataBase64,
          durationSec: vid.durationSec
        });
      }
    }
  }
  if (Array.isArray(pack.videoUrls)) {
    for (const vidItem of pack.videoUrls) {
      const url = typeof vidItem === 'string' ? vidItem : vidItem && vidItem.url;
      if (!url) continue;
      try {
        const dl = await fetchBinaryAsBase64(url, 'video/mp4');
        videosBase64.push({
          ...dl,
          durationSec: typeof vidItem === 'object' && vidItem ? vidItem.durationSec : undefined
        });
      } catch (err) {
        await appendActivity(`视频拉取跳过: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
  }

  if (Array.isArray(pack.inlineTracks)) {
    for (const trk of pack.inlineTracks) {
      if (trk && trk.dataBase64) {
        tracksBase64.push({
          mimeType: trk.mimeType || 'audio/mpeg',
          dataBase64: trk.dataBase64,
          title: trk.title,
          durationSec: trk.durationSec
        });
      }
    }
  }
  if (Array.isArray(pack.trackUrls)) {
    for (const trkItem of pack.trackUrls) {
      const url = typeof trkItem === 'string' ? trkItem : trkItem && trkItem.url;
      if (!url) continue;
      try {
        const dl = await fetchBinaryAsBase64(url, 'audio/mpeg');
        tracksBase64.push({
          ...dl,
          title: typeof trkItem === 'object' && trkItem ? trkItem.title : undefined,
          durationSec: typeof trkItem === 'object' && trkItem ? trkItem.durationSec : undefined
        });
      } catch (err) {
        await appendActivity(`音频拉取跳过: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
    }
  }

  return { imagesBase64, videosBase64, tracksBase64 };
}

async function handleSendPromptCommand(cmd) {
  const {
    requestId,
    projectId,
    episodeId,
    stepNumber,
    conversationUrl,
    newChat,
    prompt,
    attachments,
    expectImage
  } = cmd;

  if (!requestId) return;

  await saveBridgeState({
    busy: true,
    activeRequestId: requestId,
    lastError: ''
  });
  await appendActivity(`Gemini 第 ${stepNumber || '?'} 步启动 (${expectImage ? '生图' : '对话'})`);

  try {
    const requestedConversationUrl =
      typeof conversationUrl === 'string' && conversationUrl.startsWith('https://gemini.google.com/')
        ? conversationUrl.trim()
        : '';
    const shouldStartNewChat = Boolean(newChat) || !requestedConversationUrl;
    let tab = await resolveOrOpenGeminiTab(
      shouldStartNewChat ? '' : requestedConversationUrl,
      false,
      20000,
      shouldStartNewChat,
      true
    );
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('Failed to open or locate Gemini Web tab');
    }

    let injected = await ensureGeminiScriptInjected(tab.id);
    if (!injected || !injected.ok) {
      throw new Error('Failed to inject gemini-content.js into Gemini Web tab');
    }

    // TOCTOU pre-send guard: re-verify the tab's live URL right before sending so a tab that
    // navigated into another project's /app/<id> thread while loading can never receive the prompt.
    let verifiedTab = await chrome.tabs.get(tab.id).catch(() => null);
    if (shouldStartNewChat) {
      if (!verifiedTab || !isFreshGeminiAppUrl(verifiedTab.url)) {
        const freshCreated = await chrome.tabs.create({
          url: CONNECTOR_DEFAULTS.gemini,
          active: true
        });
        const settledFresh = await waitForTabComplete(freshCreated.id, 20000);
        tab = settledFresh || freshCreated;
        injected = await ensureGeminiScriptInjected(tab.id);
        if (!injected || !injected.ok) {
          throw new Error('Failed to inject gemini-content.js into isolated fresh Gemini tab');
        }
        verifiedTab = await chrome.tabs.get(tab.id).catch(() => null);
        if (!verifiedTab || !isFreshGeminiAppUrl(verifiedTab.url)) {
          throw new Error('GEMINI_NEW_CHAT_ISOLATION_FAILED: Target tab did not remain on a fresh Gemini chat');
        }
      }
    } else if (requestedConversationUrl) {
      if (
        !verifiedTab ||
        normalizeUrlForCompare(verifiedTab.url) !== normalizeUrlForCompare(requestedConversationUrl)
      ) {
        throw new Error('GEMINI_CONVERSATION_URL_MISMATCH: Target tab navigated away from requested conversation');
      }
    }

    activeTurn = {
      requestId,
      tabId: tab.id,
      startedAt: Date.now()
    };

    const ack = await sendTabMessageAsync(tab.id, {
      type: 'ext:start_prompt',
      requestId,
      projectId,
      episodeId,
      stepNumber,
      prompt,
      attachments: Array.isArray(attachments) ? attachments : [],
      expectImage: Boolean(expectImage)
    });

    if (!ack || !ack.accepted) {
      throw new Error('Gemini content script did not accept prompt turn');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    activeTurn = null;
    await saveBridgeState({ busy: false, activeRequestId: '', lastError: msg });
    await appendActivity(`Gemini 错误: ${msg}`, 'error');
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:turn_error',
      requestId,
      error: msg
    });
  }
}

async function handleOpenGeminiCommand(cmd) {
  const { requestId, conversationUrl } = cmd;
  try {
    const tab = await resolveOrOpenGeminiTab(conversationUrl, true, 4000);
    const tabUrl = (tab && tab.url) || conversationUrl || CONNECTOR_DEFAULTS.gemini;
    await buildAndPushState('bridge:state_update');
    sendWsJson({
      type: 'bridge:open_gemini_done',
      requestId,
      ok: true,
      tabUrl
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendWsJson({
      type: 'bridge:open_gemini_done',
      requestId,
      ok: false,
      error: msg
    });
  }
}

async function handleOpenConnectorCommand(cmd) {
  const { requestId, connector = 'flow', targetUrl } = cmd;
  try {
    const tab = await resolveOrOpenConnectorTab(connector, targetUrl, true, 4500);
    const state = await buildAndPushState('bridge:state_update');
    const resolvedUrl = (tab && tab.url) || targetUrl || CONNECTOR_DEFAULTS[connector] || CONNECTOR_DEFAULTS.flow;
    await appendActivity(`已打开外联: ${connector}`);
    sendWsJson({
      type: 'bridge:open_connector_done',
      requestId,
      ok: true,
      connector,
      tabUrl: resolvedUrl,
      ...state
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendWsJson({
      type: 'bridge:open_connector_done',
      requestId,
      ok: false,
      connector,
      error: msg
    });
  }
}

async function cdpSendSafe(tabId, method, params = {}) {
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

async function cdpRealMouseClick(tabId, x, y) {
  await cdpSendSafe(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y
  });
  await sleep(35);
  await cdpSendSafe(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1
  });
  await sleep(45);
  await cdpSendSafe(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1
  });
}

async function cdpSelectAllAndInsertText(tabId, x, y, text) {
  await cdpRealMouseClick(tabId, x, y);
  await sleep(140);
  // Select all (Ctrl+A on Windows/Linux, Meta+A on Mac -> send Ctrl+A modifiers:2)
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers: 2,
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65
  });
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers: 2,
    key: 'a',
    code: 'KeyA',
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65
  });
  await sleep(40);
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8
  });
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Backspace',
    code: 'Backspace',
    windowsVirtualKeyCode: 8,
    nativeVirtualKeyCode: 8
  });
  await sleep(90);
  // Hardware-level IME text insertion — recognized 100% by React, Slate, Lexical & ProseMirror!
  await cdpSendSafe(tabId, 'Input.insertText', { text: String(text || '') });
}

async function cdpPressEnter(tabId) {
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });
  await sleep(40);
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });
}

async function cdpPressEscape(tabId) {
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27
  });
  await sleep(35);
  await cdpSendSafe(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27
  });
}

async function waitFlowComposerUploadsSettled(tabId, baselineCount, targetTotal, maxWaitMs = 5500) {
  const started = Date.now();
  let deadline = started + maxWaitMs;
  const expectMultiple = targetTotal > baselineCount + 1;
  let lastAttachedCount = baselineCount;
  let lastGalleryCount = -1;
  let lastChangeAt = started;
  let latest = { attachedCount: baselineCount, uploadingCount: 0, galleryCount: 0 };
  while (Date.now() < deadline) {
    const trig = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_upload_trigger' });
    if (trig && trig.confirmPoint) {
      await cdpRealMouseClick(tabId, trig.confirmPoint.x, trig.confirmPoint.y);
      await sleep(320);
    }
    const snap = await sendTabMessageAsync(tabId, { type: 'ext:count_flow_composer_refs' });
    if (!snap || typeof snap.attachedCount !== 'number') {
      break;
    }
    const now = Date.now();
    const galleryCount = Number(snap.galleryCount || 0);
    latest = {
      attachedCount: snap.attachedCount,
      uploadingCount: Number(snap.uploadingCount || 0),
      galleryCount
    };
    if (latest.attachedCount !== lastAttachedCount) {
      lastAttachedCount = latest.attachedCount;
      lastChangeAt = now;
      if (latest.attachedCount < targetTotal) {
        deadline = Math.max(deadline, Math.min(started + 16000, now + 3400));
      }
    }
    if (lastGalleryCount < 0) {
      lastGalleryCount = galleryCount;
    } else if (galleryCount > lastGalleryCount) {
      lastGalleryCount = galleryCount;
      lastChangeAt = now;
      deadline = Math.max(deadline, Math.min(started + 16000, now + 3400));
    }
    if (latest.uploadingCount > 0) {
      deadline = Math.max(deadline, Math.min(started + 16000, now + 3000));
    } else if (latest.attachedCount >= targetTotal) {
      return latest;
    } else if (
      latest.attachedCount > baselineCount &&
      now - lastChangeAt >= (expectMultiple ? 3200 : 1200)
    ) {
      return latest;
    }
    await sleep(220);
  }
  return latest;
}

/**
 * Multi-strategy verified reference attachment for Google Flow:
 * 1. Content-script Paste -> DOM file input -> Drop directly onto composer
 * 2. CDP click `+` -> `Upload` with `Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles` using local paths
 * 3. Strictly verifies added thumbnail count inside composer before allowing submit!
 */
async function attachFlowReferencesVerified(tabId, attachments, uiSnap) {
  const requestedCount = Array.isArray(attachments) ? attachments.length : 0;
  if (requestedCount === 0) {
    return {
      requestedCount: 0,
      baselineRefCount: 0,
      afterRefCount: 0,
      addedCount: 0,
      method: 'none'
    };
  }

  // Phase 1: Paste -> existing DOM input[type=file] -> Drop onto composer
  const domRes = await sendTabMessageAsync(tabId, {
    type: 'ext:attach_flow_files',
    attachments
  });

  const baselineRefCount =
    domRes && typeof domRes.baselineCount === 'number'
      ? domRes.baselineCount
      : Number((uiSnap && uiSnap.composerRefCount) || 0);
  let afterRefCount =
    domRes && typeof domRes.afterCount === 'number' ? domRes.afterCount : baselineRefCount;
  let addedCount =
    domRes && typeof domRes.addedCount === 'number'
      ? domRes.addedCount
      : Math.max(0, afterRefCount - baselineRefCount);
  let method = (domRes && domRes.method) || 'none';
  const flowAcceptedUpload = Boolean(domRes && domRes.flowAcceptedUpload);

  // Phase 2: CDP `+` -> Upload button with native FileChooser interception (`DOM.setFileInputFiles`)
  // Only trigger if Phase 1 did NOT already upload files into Flow (prevents duplicate uploads!)
  const plusPoint = (uiSnap && uiSnap.plusPoint) || null;
  if (!flowAcceptedUpload && addedCount < requestedCount && plusPoint) {
    const hasOnEvent = Boolean(chrome.debugger && chrome.debugger.onEvent);
    let interceptorArmed = false;
    let pendingLocalPaths = [];
    let chooserTriggeredCount = 0;
    let lastChooserMode = 'selectMultiple';
    let chooserHandledPromise = Promise.resolve();

    const onDebuggerEvent = (source, eventMethod, eventParams) => {
      if (!source || source.tabId !== tabId || eventMethod !== 'Page.fileChooserOpened') return;
      chooserTriggeredCount += 1;
      lastChooserMode = (eventParams && eventParams.mode) || 'selectMultiple';
      const backendNodeId = eventParams && eventParams.backendNodeId;
      if (typeof backendNodeId === 'number' && pendingLocalPaths.length > 0) {
        const filesToSend =
          lastChooserMode === 'selectSingle' ? [pendingLocalPaths[0]] : pendingLocalPaths.slice();
        chooserHandledPromise = cdpSendSafe(tabId, 'DOM.setFileInputFiles', {
          backendNodeId,
          files: filesToSend
        }).catch(() => {});
      }
    };

    try {
      await cdpSendSafe(tabId, 'Page.enable').catch(() => {});
      await cdpSendSafe(tabId, 'DOM.enable').catch(() => {});
      if (hasOnEvent) {
        chrome.debugger.onEvent.addListener(onDebuggerEvent);
        await cdpSendSafe(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true })
          .then(() => {
            interceptorArmed = true;
          })
          .catch(() => {});
      }

      const maxAttempts = Math.min(requestedCount, 6);
      for (let attempt = 0; attempt < maxAttempts && addedCount < requestedCount; attempt += 1) {
        const remaining = attachments.slice(addedCount);
        pendingLocalPaths = remaining
          .map((a) => (a && typeof a.localPath === 'string' && a.localPath.trim() ? a.localPath.trim() : ''))
          .filter(Boolean);

        const prevTriggers = chooserTriggeredCount;
        const prevCount = afterRefCount;
        const targetTotal = baselineRefCount + requestedCount;

        // Refresh `+` location in case composer shifted vertically after previous attach
        const freshUi = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
        const curPlus = (freshUi && freshUi.plusPoint) || plusPoint;
        if (!curPlus) break;

        await cdpRealMouseClick(tabId, curPlus.x, curPlus.y);
        await sleep(480);

        if (chooserTriggeredCount > prevTriggers) {
          await chooserHandledPromise;
          const settled = await waitFlowComposerUploadsSettled(
            tabId,
            prevCount,
            lastChooserMode === 'selectSingle' ? prevCount + 1 : targetTotal,
            4500
          );
          if (settled.attachedCount > afterRefCount) {
            afterRefCount = settled.attachedCount;
            addedCount = Math.max(0, afterRefCount - baselineRefCount);
            method = method === 'none' ? 'cdp_file_chooser' : `${method}+cdp_file_chooser`;
            continue;
          }
        }

        // `+` opened a popover menu: look for an Upload button or newly revealed file input
        const trig = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_upload_trigger' });
        let progressed = false;

        if (trig && trig.uploadPoint && interceptorArmed && pendingLocalPaths.length > 0) {
          const preUploadTriggers = chooserTriggeredCount;
          await cdpRealMouseClick(tabId, trig.uploadPoint.x, trig.uploadPoint.y);
          await sleep(480);
          if (chooserTriggeredCount > preUploadTriggers) {
            await chooserHandledPromise;
            const settled = await waitFlowComposerUploadsSettled(
              tabId,
              prevCount,
              lastChooserMode === 'selectSingle' ? prevCount + 1 : targetTotal,
              5000
            );
            if (settled.attachedCount > afterRefCount) {
              afterRefCount = settled.attachedCount;
              addedCount = Math.max(0, afterRefCount - baselineRefCount);
              method = method === 'none' ? 'cdp_plus_upload' : `${method}+cdp_plus_upload`;
              progressed = true;
            }
          }
        }

        if (!progressed && trig && trig.hasFileInput) {
          const inpRes = await sendTabMessageAsync(tabId, {
            type: 'ext:inject_flow_file_input_only',
            attachments: remaining
          });
          if (inpRes && typeof inpRes.attachedCount === 'number' && inpRes.attachedCount > afterRefCount) {
            afterRefCount = inpRes.attachedCount;
            addedCount = Math.max(0, afterRefCount - baselineRefCount);
            method = method === 'none' ? 'plus_file_input' : `${method}+plus_file_input`;
            progressed = true;
          }
        }

        if (!progressed) {
          // Close popover cleanly and stop looping if no upload mechanism responded
          await cdpPressEscape(tabId).catch(() => {});
          await sleep(180);
          break;
        }
      }
    } finally {
      if (hasOnEvent) {
        try {
          chrome.debugger.onEvent.removeListener(onDebuggerEvent);
        } catch {
          // ignore
        }
      }
      if (interceptorArmed) {
        await cdpSendSafe(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      }
    }
  }

  // Phase 3: Final settle check while any upload progress spinner is active in the composer
  const finalSettled = await waitFlowComposerUploadsSettled(
    tabId,
    baselineRefCount,
    baselineRefCount + requestedCount,
    1200
  );
  if (finalSettled.attachedCount > afterRefCount) {
    afterRefCount = finalSettled.attachedCount;
    addedCount = Math.max(0, afterRefCount - baselineRefCount);
  }

  return {
    requestedCount,
    baselineRefCount,
    afterRefCount,
    addedCount,
    galleryDelta: Number((domRes && domRes.galleryDelta) || 0),
    flowAcceptedUpload,
    method
  };
}

/**
 * Drives Google Flow (`flow.google.com/project/...`) via Chrome DevTools Protocol (Computer-Use mode):
 * 1. Opens spec pill (`视频 · 720p · 8 秒 x4`) and switches to `图片` (`image`) or `视频` (`video`) + `9:16` / `16:9`
 * 2. Attaches reference images if provided
 * 3. Clicks `您希望创作什么？` and types prompt via `Input.insertText`
 * 4. Clicks the enabled `→` submit button (or presses Enter), then immediately detaches debugger!
 */
async function driveFlowTabViaComputerUse(tabId, opts) {
  const { mode = 'image', prompt = '', aspectRatio = '9:16', attachments = [], autoSubmit = true } = opts;

  let attachedDebugger = false;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedDebugger = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Another debugger is already attached/i.test(msg)) {
      attachedDebugger = true;
    } else {
      // v2.5.0 Light Dispatch fallback: fill prompt + attach refs via pure DOM without failing!
      if (Array.isArray(attachments) && attachments.length > 0) {
        await sendTabMessageAsync(tabId, { type: 'ext:attach_flow_files', attachments }).catch(() => {});
      }
      const domFill = await sendTabMessageAsync(tabId, {
        type: 'ext:ensure_flow_prompt_filled',
        prompt
      }).catch(() => null);
      return {
        ok: true,
        submitted: false,
        injected: Boolean(domFill && domFill.filled),
        baselineImageUrls: (domFill && domFill.baselineImageUrls) || [],
        baselineVideoUrls: (domFill && domFill.baselineVideoUrls) || [],
        message: '已进入轻派发模式填入提示词与参考图，请在 Flow 页面确认参数后点 →，出图/出片将自动回流至当前槽位。'
      };
    }
  }

  let driveSuppressActive = false;
  try {
    await cdpSendSafe(tabId, 'Page.bringToFront').catch(() => {});
    await sendTabMessageAsync(tabId, { type: 'ext:flow_drive_start' }).catch(() => {});
    driveSuppressActive = true;

    // 1. If on Flow landing/dashboard instead of `/project/<id>`, poll and step through up to 2 hops
    //    (e.g. landing CTA "使用 Flow 创作" -> project dashboard "+ 新建项目" -> `/project/<id>` canvas)
    for (let entryAttempt = 0; entryAttempt < 2; entryAttempt += 1) {
      let projEntry = null;
      const entryPollStart = Date.now();
      const pollBudgetMs = entryAttempt === 0 ? 6000 : 3500;
      while (Date.now() - entryPollStart < pollBudgetMs) {
        projEntry = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_project_entry' });
        if (projEntry && (projEntry.inProject || projEntry.signInVisible || projEntry.point)) {
          break;
        }
        await sleep(300);
      }
      if (projEntry && projEntry.signInVisible) {
        return { ok: false, error: 'FLOW_NOT_LOGGED_IN' };
      }
      if (!projEntry || projEntry.inProject) {
        break;
      }
      if (!projEntry.point) {
        if (Array.isArray(projEntry.debugLabels) && projEntry.debugLabels.length > 0) {
          await appendActivity(`Flow 首页未匹配入口按钮，当前可见: [${projEntry.debugLabels.join(' | ')}]`, 'info');
        }
        break;
      }
      await appendActivity(`自动进入 Flow 项目画布 (${projEntry.label || '新建项目'})…`);
      await cdpRealMouseClick(tabId, projEntry.point.x, projEntry.point.y);
      const navWaitStart = Date.now();
      let entered = false;
      while (Date.now() - navWaitStart < 3500) {
        await sleep(350);
        const check = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_project_entry' });
        if (check && check.inProject) {
          entered = true;
          break;
        }
        // If page navigated to a new screen with a different CTA (e.g. splash -> dashboard "+ 新建项目"), advance immediately
        if (check && check.point && check.label && check.label !== projEntry.label) {
          break;
        }
      }
      if (entered) {
        break;
      }
      if (entryAttempt === 0) {
        const recheck = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_project_entry' });
        if (recheck && recheck.inProject) break;
        if (recheck && recheck.point && recheck.label === projEntry.label) {
          await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_project_entry', alsoClickDom: true });
          await sleep(1400);
        }
      }
    }

    // 2. Wait up to 10s for bottom composer bar (`您希望创作什么？`) to mount
    let ui = null;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 10000) {
      ui = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
      if (ui && ui.signInVisible) {
        return { ok: false, error: 'FLOW_NOT_LOGGED_IN' };
      }
      if (ui && ui.promptPoint) break;
      await sleep(300);
    }

    if (!ui || !ui.promptPoint) {
      return {
        ok: true,
        submitted: false,
        baselineImageUrls: (ui && ui.baselineImageUrls) || [],
        baselineVideoUrls: (ui && ui.baselineVideoUrls) || [],
        reason: 'COMPOSER_NOT_FOUND'
      };
    }

    let baselineImageUrls = ui.baselineImageUrls || [];
    let baselineVideoUrls = ui.baselineVideoUrls || [];

    // 3. Open combined parameter pill (`视频 · 720p · 8 秒 x4` / `🍌 Nano Banana Pro 📱 x4`) and verify mode + aspect ratio switch!
    const targetFlowAspect = aspectRatio === '9:16' ? '9:16' : '16:9';
    if (ui.specPillPoint) {
      const pillTxt = ui.specPillText || '';
      const pillMode = ui.specPillMode || '';
      const pillAspect = ui.specPillAspect || '';
      const needSwitchToImage =
        mode === 'image' && (pillMode === 'video' || (/(视频|video|\bveo\b)/i.test(pillTxt) && pillMode !== 'image'));
      const needSwitchToVideo =
        mode === 'video' &&
        (pillMode === 'image' || (/(图片|图像|image|nano\s*banana|\bimagen\b)/i.test(pillTxt) && pillMode !== 'video'));
      const needModeSwitch = needSwitchToImage || needSwitchToVideo;
      const needSwitchAspect = Boolean(aspectRatio) && pillAspect !== targetFlowAspect;

      if (needModeSwitch || needSwitchAspect) {
        await cdpRealMouseClick(tabId, ui.specPillPoint.x, ui.specPillPoint.y);
        await sleep(480);

        // ONLY click mode tab when mode actually needs to switch; otherwise clicking a mode/model button can hijack or close the popover!
        if (needModeSwitch) {
          const pop1 = await sendTabMessageAsync(tabId, {
            type: 'ext:locate_flow_popover',
            mode,
            aspectRatio: '',
            alsoClickDom: false
          });
          if (pop1 && pop1.modePoint) {
            await cdpRealMouseClick(tabId, pop1.modePoint.x, pop1.modePoint.y);
            await sleep(420);
          } else if (pop1 && Array.isArray(pop1.debugLabels)) {
            await appendActivity(`Flow 模式菜单项检测: [${pop1.debugLabels.join(' | ')}]`, 'info');
          }
        }

        // Locate target aspect ratio inside the opened settings popover (including nested aspect-ratio combobox!)
        if (needSwitchAspect || needModeSwitch) {
          const pop2 = await sendTabMessageAsync(tabId, {
            type: 'ext:locate_flow_popover',
            mode: '',
            aspectRatio: targetFlowAspect,
            alsoClickDom: false
          });
          if (pop2 && pop2.ratioPoint) {
            await cdpRealMouseClick(tabId, pop2.ratioPoint.x, pop2.ratioPoint.y);
            await sleep(280);
          } else if (pop2 && pop2.ratioDropdownPoint) {
            await cdpRealMouseClick(tabId, pop2.ratioDropdownPoint.x, pop2.ratioDropdownPoint.y);
            await sleep(360);
            const pop2Sub = await sendTabMessageAsync(tabId, {
              type: 'ext:locate_flow_popover',
              mode: '',
              aspectRatio: targetFlowAspect,
              alsoClickDom: false
            });
            if (pop2Sub && pop2Sub.ratioPoint) {
              await cdpRealMouseClick(tabId, pop2Sub.ratioPoint.x, pop2Sub.ratioPoint.y);
              await sleep(280);
            } else if (pop2Sub && Array.isArray(pop2Sub.debugLabels)) {
              await appendActivity(`Flow 二级画幅项检测: [${pop2Sub.debugLabels.join(' | ')}]`, 'info');
            }
          } else if (pop2 && Array.isArray(pop2.debugLabels)) {
            await appendActivity(`Flow 画幅菜单项检测: [${pop2.debugLabels.join(' | ')}]`, 'info');
          }
        }

        // Click prompt area once to close popover & verify the pill actually switched!
        await cdpRealMouseClick(tabId, ui.promptPoint.x, ui.promptPoint.y);
        await sleep(260);

        const uiVerify = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
        const verifiedText = (uiVerify && uiVerify.specPillText) || '';
        const verifiedMode = (uiVerify && uiVerify.specPillMode) || '';
        const verifiedAspect = (uiVerify && uiVerify.specPillAspect) || '';
        const modeMismatch =
          (mode === 'image' && (verifiedMode === 'video' || /(视频|video|\bveo\b)/i.test(verifiedText))) ||
          (mode === 'video' && (verifiedMode === 'image' || /(图片|图像|image|nano\s*banana|\bimagen\b)/i.test(verifiedText)));
        const aspectMismatch = Boolean(verifiedAspect) && verifiedAspect !== targetFlowAspect;

        // Second-chance fallback using DOM `.click()` if popover stayed in wrong mode or wrong aspect ratio
        if ((modeMismatch || aspectMismatch) && uiVerify && uiVerify.specPillPoint) {
          await cdpRealMouseClick(tabId, uiVerify.specPillPoint.x, uiVerify.specPillPoint.y);
          await sleep(480);
          const popRetry = await sendTabMessageAsync(tabId, {
            type: 'ext:locate_flow_popover',
            mode: modeMismatch ? mode : '',
            aspectRatio: aspectMismatch ? targetFlowAspect : '',
            alsoClickDom: true
          });
          if (modeMismatch && popRetry && popRetry.modePoint) {
            await cdpRealMouseClick(tabId, popRetry.modePoint.x, popRetry.modePoint.y);
            await sleep(340);
          }
          if (aspectMismatch && popRetry && popRetry.ratioPoint) {
            await cdpRealMouseClick(tabId, popRetry.ratioPoint.x, popRetry.ratioPoint.y);
            await sleep(280);
          } else if (aspectMismatch && popRetry && popRetry.ratioDropdownPoint) {
            await cdpRealMouseClick(tabId, popRetry.ratioDropdownPoint.x, popRetry.ratioDropdownPoint.y);
            await sleep(360);
            const popRetrySub = await sendTabMessageAsync(tabId, {
              type: 'ext:locate_flow_popover',
              mode: '',
              aspectRatio: targetFlowAspect,
              alsoClickDom: true
            });
            if (popRetrySub && popRetrySub.ratioPoint) {
              await cdpRealMouseClick(tabId, popRetrySub.ratioPoint.x, popRetrySub.ratioPoint.y);
              await sleep(280);
            }
          }
          await cdpRealMouseClick(tabId, ui.promptPoint.x, ui.promptPoint.y);
          await sleep(240);
        }
      }
    }

    // Hard credit- & spec-protection guards: NEVER submit if mode OR confirmed aspect ratio mismatches!
    const uiGuard = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
    const guardIsVideoMode =
      Boolean(uiGuard) &&
      (uiGuard.specPillMode === 'video' || /(视频|video|\bveo\b)/i.test(uiGuard.specPillText || ''));
    const guardIsImageMode =
      Boolean(uiGuard) &&
      (uiGuard.specPillMode === 'image' ||
        /(图片|图像|image|nano\s*banana|\bimagen\b)/i.test(uiGuard.specPillText || ''));
    const guardAspectMismatch =
      Boolean(aspectRatio) &&
      Boolean(uiGuard && uiGuard.specPillAspect) &&
      uiGuard.specPillAspect !== targetFlowAspect;

    const fillPromptOnlyAndGuard = async (guardMessage) => {
      const focusedGuard = await sendTabMessageAsync(tabId, { type: 'ext:focus_flow_prompt' });
      const ptGuard =
        (focusedGuard && focusedGuard.promptPoint) ||
        (uiGuard && uiGuard.promptPoint) ||
        ui.promptPoint;
      await cdpSelectAllAndInsertText(tabId, ptGuard.x, ptGuard.y, prompt);
      await sleep(200);
      const ensuredGuard = await sendTabMessageAsync(tabId, {
        type: 'ext:ensure_flow_prompt_filled',
        prompt
      });
      return {
        ok: true,
        submitted: false,
        injected: Boolean(ensuredGuard && ensuredGuard.filled),
        baselineImageUrls,
        baselineVideoUrls,
        message: guardMessage
      };
    };

    if (mode === 'image' && guardIsVideoMode) {
      return await fillPromptOnlyAndGuard(
        `提示词已填入输入框！为保护您的视频点数，检测到胶囊仍停在「${uiGuard.specPillText}」，请手动切一次「图片」后再点 →（切过一次后后续会自动保持图片档位）。`
      );
    }
    if (mode === 'video' && guardIsImageMode) {
      return await fillPromptOnlyAndGuard(
        `提示词已填入输入框！检测到胶囊仍停在图片档「${uiGuard.specPillText}」，为避免误出静图已暂停自动提交，请切至「视频」后再点 →。`
      );
    }
    if (guardAspectMismatch) {
      return await fillPromptOnlyAndGuard(
        `提示词已填入输入框！检测到 Flow 当前画幅仍为 ${uiGuard.specPillAspect}（目标 ${targetFlowAspect}），为避免浪费点数已暂停提交，请在 Flow 胶囊切好画幅后点 →。`
      );
    }

    // 4. Attach reference files via multi-strategy cascade AND strictly verify thumbnails mounted in Flow composer!
    let attachedRefCount = 0;
    const requestedRefCount = Array.isArray(attachments) ? attachments.length : 0;
    if (requestedRefCount > 0) {
      const attachOutcome = await attachFlowReferencesVerified(tabId, attachments, uiGuard || ui);
      attachedRefCount = attachOutcome.addedCount;
      if (attachedRefCount < requestedRefCount) {
        await appendActivity(
          `Flow 参考图仅挂入 ${attachedRefCount}/${requestedRefCount} 张 (${attachOutcome.method}, base=${attachOutcome.baselineRefCount}, after=${attachOutcome.afterRefCount}, gal+${attachOutcome.galleryDelta || 0})，已暂停提交保护点数`,
          'warn'
        );
        const guardMsg =
          attachedRefCount === 0
            ? `提示词已填入 Flow！但未能自动将 ${requestedRefCount} 张母版参考图挂入 Flow 输入框，为避免纯文生图浪费点数已暂停提交。请点 StageCut「打开母版夹」把母版图拖进 Flow 输入框（或点 Flow 左下角 + 上传）后，再手动点 → 生成。`
            : `提示词已填入 Flow！仅检测到 ${attachedRefCount}/${requestedRefCount} 张母版参考图挂入 Flow，为避免漏参考已暂停自动提交。请在 Flow 核对补齐参考图后点 → 生成。`;
        const guarded = await fillPromptOnlyAndGuard(guardMsg);
        return {
          ...guarded,
          attachedRefCount,
          requestedRefCount
        };
      }
      await appendActivity(
        `Flow 已确认挂入 ${attachedRefCount}/${requestedRefCount} 张母版参考图 (${attachOutcome.method})`
      );
      await sleep(300);
      // CRITICAL: Refresh gallery baseline AFTER attaching reference masters so newly uploaded masters
      // in Flow's `所有媒体` grid are NEVER mistaken for newly generated Shot candidates!
      const postAttachUi = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
      if (postAttachUi) {
        if (Array.isArray(postAttachUi.baselineImageUrls)) {
          baselineImageUrls = postAttachUi.baselineImageUrls;
        }
        if (Array.isArray(postAttachUi.baselineVideoUrls)) {
          baselineVideoUrls = postAttachUi.baselineVideoUrls;
        }
      }
    }

    // 5. Explicitly focus composer (clearing blurred Trash toast focus), insert via CDP, and verify full text via DOM!
    const focusedUi = await sendTabMessageAsync(tabId, { type: 'ext:focus_flow_prompt' });
    await sleep(100);
    const uiBeforeType = focusedUi || (await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' })) || ui;
    const pt = uiBeforeType.promptPoint || ui.promptPoint;
    await cdpSelectAllAndInsertText(tabId, pt.x, pt.y, prompt);
    await sleep(220);

    const ensured = await sendTabMessageAsync(tabId, {
      type: 'ext:ensure_flow_prompt_filled',
      prompt
    });
    if (!ensured || !ensured.filled) {
      return {
        ok: true,
        submitted: false,
        injected: false,
        baselineImageUrls,
        baselineVideoUrls,
        message: '未能自动完整写入 Google Flow 输入框，请点一下 Flow 底部输入框后重试或直接粘贴提示词。'
      };
    }
    await sleep(180);

    if (!autoSubmit) {
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls
      };
    }

    // 6. Wait up to 2000ms for submit button to become enabled. If still disabled, NEVER claim submitted=true!
    let uiAfterType = ensured;
    const enableWaitStart = Date.now();
    while ((!uiAfterType || uiAfterType.submitDisabled) && Date.now() - enableWaitStart < 2000) {
      await sleep(160);
      uiAfterType = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
    }

    if (!uiAfterType || uiAfterType.submitDisabled) {
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls,
        message: '提示词已完整填入 Flow，但生成按钮仍处于禁用态（可能页面正在处理或缺少素材），未执行提交，请检查 Flow 页面后点 →。'
      };
    }

    // Refresh gallery baseline AND wait for `submitPoint` to finish settling after composer expansion
    // (critical on an empty canvas after deleting prior images, where a multi-line prompt expands downward!)
    let settledSubmitUi = uiAfterType;
    let prevPt = uiAfterType.submitPoint || null;
    for (let settleIdx = 0; settleIdx < 4; settleIdx += 1) {
      const freshUi = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
      if (freshUi) {
        if (Array.isArray(freshUi.baselineImageUrls)) {
          baselineImageUrls = Array.from(new Set([...baselineImageUrls, ...freshUi.baselineImageUrls]));
        }
        if (Array.isArray(freshUi.baselineVideoUrls)) {
          baselineVideoUrls = Array.from(new Set([...baselineVideoUrls, ...freshUi.baselineVideoUrls]));
        }
        settledSubmitUi = freshUi;
        const curPt = freshUi.submitPoint || null;
        if (
          curPt &&
          prevPt &&
          Math.abs(curPt.x - prevPt.x) <= 2 &&
          Math.abs(curPt.y - prevPt.y) <= 2
        ) {
          break;
        }
        prevPt = curPt;
      }
      if (settleIdx < 3) {
        await sleep(160);
      }
    }

    if (settledSubmitUi && settledSubmitUi.submitDisabled) {
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls,
        message: '提示词已完整填入 Flow，但生成按钮仍处于禁用态（可能页面正在处理或缺少素材），未执行提交，请检查 Flow 页面后点 →。'
      };
    }

    const finalSubmitPoint = (settledSubmitUi && settledSubmitUi.submitPoint) || uiAfterType.submitPoint;
    const submitObscured = Boolean(settledSubmitUi && settledSubmitUi.submitObscured);

    // Execute AT MOST ONE real click on `→` so we never double-charge generation credits!
    // If a Trash/Undo toast physically covers `→`, click the real button DOM directly underneath instead of clicking the toast.
    // Otherwise arm a one-shot DOM click hit-probe before CDP click; ONLY if the probe proves with 100% certainty
    // that the CDP click MISSED the button completely (0 hits on `→`) do we fire a single DOM click fallback.
    let probeArmed = false;
    let usedDomFallback = false;
    if (finalSubmitPoint && !submitObscured) {
      const armRes = await sendTabMessageAsync(tabId, { type: 'ext:arm_flow_submit_probe' });
      probeArmed = Boolean(armRes && armRes.armed === true);
      await cdpRealMouseClick(tabId, finalSubmitPoint.x, finalSubmitPoint.y);
    } else {
      usedDomFallback = true;
      if (submitObscured) {
        await appendActivity(
          `检测到 Flow 提示条遮挡提交按钮 (${settledSubmitUi.submitHitDesc || 'overlay'})，已改用 DOM 直点提交…`
        );
      }
      await sendTabMessageAsync(tabId, { type: 'ext:click_flow_submit_dom' });
    }

    const isSubmissionConfirmed = (snap) => {
      if (!snap) return false;
      if (!snap.promptCurrentText) return true;
      if (snap.submitDisabled) return true;
      if (snap.generatingIndicatorVisible) return true;
      if (attachedRefCount > 0 && typeof snap.composerRefCount === 'number' && snap.composerRefCount === 0) {
        return true;
      }
      if ((snap.baselineImageCount || 0) > baselineImageUrls.length) return true;
      if ((snap.baselineVideoCount || 0) > baselineVideoUrls.length) return true;
      return false;
    };

    let uiCheck = null;
    let probeResult = null;
    for (const [idx, waitMs] of [350, 450, 500, 500].entries()) {
      await sleep(waitMs);
      uiCheck = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
      if (isSubmissionConfirmed(uiCheck)) break;

      if (idx === 0 && probeArmed && !usedDomFallback) {
        probeResult = await sendTabMessageAsync(tabId, { type: 'ext:read_flow_submit_probe' });
        probeArmed = false;
        if (
          probeResult &&
          probeResult.armed === true &&
          probeResult.buttonReceivedClick === false &&
          probeResult.buttonReceivedPointerDown === false &&
          uiCheck &&
          !uiCheck.submitDisabled &&
          uiCheck.promptCurrentText &&
          !uiCheck.generatingIndicatorVisible
        ) {
          usedDomFallback = true;
          await appendActivity(
            `Flow CDP 坐标点击未命中提交按钮 (实击=${probeResult.hitTag || 'none'})，执行 DOM 直点兜底…`,
            'info'
          );
          await sendTabMessageAsync(tabId, { type: 'ext:click_flow_submit_dom' });
        }
      }
    }
    if (probeArmed) {
      probeResult = await sendTabMessageAsync(tabId, { type: 'ext:read_flow_submit_probe' }).catch(() => null);
    }

    if (!isSubmissionConfirmed(uiCheck)) {
      await appendActivity(
        `Flow 提交未确认 (pt=${finalSubmitPoint ? `${finalSubmitPoint.x},${finalSubmitPoint.y}` : 'none'}, obscured=${submitObscured}, label=${(settledSubmitUi && settledSubmitUi.submitLabel) || ''}, hit=${(probeResult && probeResult.hitTag) || (settledSubmitUi && settledSubmitUi.submitHitDesc) || ''})`,
        'warn'
      );
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls,
        message: '已向 Flow 发起一次提交但暂未检测到启动信号（为防止重复扣点数不会二次点击），请查看 Flow 标签页确认，未启动直接点 → 即可。'
      };
    }

    return {
      ok: true,
      submitted: true,
      injected: true,
      attachedRefCount,
      requestedRefCount,
      baselineImageUrls,
      baselineVideoUrls
    };
  } finally {
    if (driveSuppressActive) {
      await sendTabMessageAsync(tabId, { type: 'ext:flow_drive_end' }).catch(() => {});
    }
    if (attachedDebugger) {
      await chrome.debugger.detach({ tabId }).catch(() => {});
    }
  }
}

async function handleOpenFlowCommand(cmd) {
  const { requestId, prompt, aspectRatio, attachments, mode } = cmd;
  try {
    const tab = await resolveOrOpenConnectorTab('flow', CONNECTOR_DEFAULTS.flow, true, 5000);
    let injectedPrompt = false;
    if (tab && typeof tab.id === 'number' && prompt) {
      const ping = await ensureFlowScriptInjected(tab.id);
      if (ping && ping.ok) {
        const res = await driveFlowTabViaComputerUse(tab.id, {
          mode: mode || 'video',
          prompt,
          aspectRatio: aspectRatio || '9:16',
          attachments: Array.isArray(attachments) ? attachments : [],
          autoSubmit: false
        });
        injectedPrompt = Boolean(res && res.injected);
      }
    }
    await buildAndPushState('bridge:state_update');
    await appendActivity(`打开 Google Flow (CDP真输入=${injectedPrompt})`);
    sendWsJson({
      type: 'bridge:flow_done',
      requestId,
      ok: true,
      injected: injectedPrompt
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendWsJson({
      type: 'bridge:flow_done',
      requestId,
      ok: true,
      injected: false,
      error: msg
    });
  }
}

async function handleFlowGenerateImagesCommand(cmd) {
  const { requestId, targetUrl, prompt, aspectRatio, attachments, candidateCount } = cmd;
  if (!requestId) return;
  await appendActivity('CDP 真鼠键驱动 Google Flow 生图…');
  try {
    const tab = await resolveOrOpenConnectorTab('flow', targetUrl || CONNECTOR_DEFAULTS.flow, true, 8000);
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('无法打开 Google Flow 标签页');
    }
    const ping = await ensureFlowScriptInjected(tab.id);
    if (!ping || !ping.ok) {
      throw new Error('无法注入 Flow 内容脚本，请确认已授权 flow.google.com');
    }

    const driven = await driveFlowTabViaComputerUse(tab.id, {
      mode: 'image',
      prompt,
      aspectRatio: aspectRatio || '9:16',
      attachments: Array.isArray(attachments) ? attachments : [],
      autoSubmit: true
    });

    if (!driven.ok) {
      throw new Error(driven.error || 'FLOW_DRIVE_FAILED');
    }

    if (!driven.submitted) {
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:flow_images_done',
        requestId,
        ok: true,
        openedOnly: true,
        tabUrl: tab.url,
        imagesBase64: [],
        message:
          driven.message ||
          '已打开 Google Flow，请先点进一个项目画布（如 NEON SKIN）再点击生图。'
      });
      return;
    }

    // Compute perceptual fingerprints of uploaded reference images so waitAndCollectGeneratedImages
    // ignores any bounced / delayed reference master in Flow's `所有媒体` gallery!
    const refFps = [];
    if (Array.isArray(attachments) && attachments.length > 0) {
      for (const att of attachments) {
        if (att && att.dataBase64) {
          const fp = await computeSwImageFingerprintFromBase64(att.dataBase64, att.mimeType || 'image/png');
          if (fp) refFps.push(fp);
        }
      }
    }
    if (refFps.length > 0) {
      activeFlowRefFingerprints.set(requestId, refFps);
    }

    await sendTabMessageAsync(tab.id, {
      type: 'ext:wait_flow_images',
      requestId,
      baselineUrls: driven.baselineImageUrls || [],
      candidateCount: candidateCount || 4
    });
  } catch (err) {
    activeFlowRefFingerprints.delete(requestId);
    const msg = err instanceof Error ? err.message : String(err);
    await appendActivity(`Flow 生图异常: ${msg}`, 'error');
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:flow_images_done',
      requestId,
      ok: false,
      error: msg
    });
  }
}

let videoClaim = Promise.resolve();
function claimVideoTab(owner, requestId, tabId) {
  const claim = videoClaim.then(async () => {
    const entries = await chrome.storage.session.get(null);
    const busy = Object.entries(entries).some(([key, value]) => key.startsWith(videoOwnerPrefix) &&
      value.tabId === tabId && value.expiresAt > Date.now());
    if (busy) throw new Error('这个 Flow 标签页正在为另一个镜头渲染，请等待原镜头回片后再发送。');
    await chrome.storage.session.set({ [videoOwnerPrefix + requestId]: {
      dataRoot: owner.dataRoot, projectsRoot: owner.projectsRoot, tabId, expiresAt: Date.now() + 10 * 60_000
    } });
  });
  videoClaim = claim.catch(() => {});
  return claim;
}

async function handleFlowGenerateVideoCommand(cmd, owner) {
  const { requestId, targetUrl, prompt, aspectRatio, attachments, shotId } = cmd;
  if (!requestId) return;
  await appendActivity(`CDP 真鼠键驱动 Google Flow 视频 (${shotId || 'shot'})…`);
  try {
    const tab = await resolveOrOpenConnectorTab('flow', targetUrl || CONNECTOR_DEFAULTS.flow, true, 8000);
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('无法打开 Google Flow 标签页');
    }
    if (!owner) throw new Error('原工作台连接已中断');
    await claimVideoTab(owner, requestId, tab.id);
    const ping = await ensureFlowScriptInjected(tab.id);
    if (!ping || !ping.ok) {
      throw new Error('无法注入 Flow 内容脚本');
    }

    const driven = await driveFlowTabViaComputerUse(tab.id, {
      mode: 'video',
      prompt,
      aspectRatio: aspectRatio || '9:16',
      attachments: Array.isArray(attachments) ? attachments : [],
      autoSubmit: true
    });

    if (!driven.ok) {
      throw new Error(driven.error || 'FLOW_DRIVE_FAILED');
    }

    if (!driven.submitted) {
      sendWsJson({ type: 'bridge:job_progress', requestId,
        statusText: driven.message || '请在 Flow 页面完成生成。工作台正等待这个镜头的回片。' });
    }
    const watch = await sendTabMessageAsync(tab.id, {
      type: 'ext:wait_flow_videos',
      requestId,
      baselineUrls: driven.baselineVideoUrls || []
    });
    if (!watch?.accepted) throw new Error('Flow 页面已切换，请在原镜头使用「吸取当前页视频」。');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await chrome.storage.session.remove(videoOwnerPrefix + requestId);
    await appendActivity(`Flow 视频异常: ${msg}`, 'error');
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:flow_video_done',
      requestId,
      ok: false,
      error: msg
    });
  }
}

async function handleFlowMusicGenerateCommand(cmd) {
  const { requestId, targetUrl, prompt, lyrics, durationSec } = cmd;
  if (!requestId) return;
  await appendActivity('启动 Flow Music 配乐生成…');
  try {
    const tab = await resolveOrOpenConnectorTab(
      'flow_music',
      targetUrl || CONNECTOR_DEFAULTS.flow_music,
      true,
      8000
    );
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('无法打开 Flow Music 标签页');
    }
    const ping = await ensureFlowMusicScriptInjected(tab.id);
    if (!ping || !ping.ok) {
      throw new Error('无法注入 Flow Music 内容脚本');
    }
    const ack = await sendTabMessageAsync(tab.id, {
      type: 'ext:flow_music_generate',
      requestId,
      prompt,
      lyrics,
      durationSec
    });
    if (!ack || !ack.accepted) {
      throw new Error('Flow Music 页面未响应配乐指令');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:flow_music_done',
      requestId,
      ok: false,
      error: msg
    });
  }
}

async function handlePullPageAssetsCommand(cmd) {
  const { requestId, connector = 'flow', targetUrl } = cmd;
  if (!requestId) return;
  try {
    let tabs = [];
    if (connector === 'flow') tabs = await queryFlowTabs();
    else if (connector === 'flow_music') tabs = await queryFlowMusicTabs();
    else if (connector === 'colab') tabs = await queryColabTabs();
    else tabs = (await chrome.tabs.query({ url: 'https://gemini.google.com/*' })) || [];

    let tab = null;
    if (connector === 'gemini' && typeof targetUrl === 'string' && targetUrl.startsWith('https://gemini.google.com/')) {
      const targetNorm = normalizeUrlForCompare(targetUrl);
      tab = tabs.find((t) => normalizeUrlForCompare(t.url) === targetNorm) || null;
    }
    if (!tab) {
      tab = tabs.find((t) => t.active) || tabs[0];
    }
    if (!tab) {
      tab = await resolveOrOpenConnectorTab(connector, targetUrl, true, 6500);
    }
    if (!tab || typeof tab.id !== 'number') {
      throw new Error(`未找到已打开的 ${connector} 标签页`);
    }

    if (connector === 'flow') await ensureFlowScriptInjected(tab.id);
    else if (connector === 'flow_music') await ensureFlowMusicScriptInjected(tab.id);
    else if (connector === 'colab') await ensureColabScriptInjected(tab.id);
    else await ensureGeminiScriptInjected(tab.id);

    const rawRes = await sendTabMessageAsync(tab.id, { type: 'ext:pull_assets' });
    if (!rawRes || rawRes.ok === false) {
      throw new Error((rawRes && rawRes.error) || `无法从 ${connector} 页面读取产物`);
    }

    const hydrated = await hydrateMediaPackToBase64(rawRes);
    await appendActivity(
      `吸取 ${connector}: 图${hydrated.imagesBase64.length} / 视${hydrated.videosBase64.length} / 音${hydrated.tracksBase64.length}`
    );
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:pull_assets_done',
      requestId,
      ok: true,
      connector,
      tabUrl: rawRes.tabUrl || tab.url,
      markdown: rawRes.markdown,
      colabState: rawRes.colabState,
      message: rawRes.message,
      ...hydrated
    });
    await buildAndPushState('bridge:state_update');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:pull_assets_done',
      requestId,
      ok: false,
      connector,
      error: msg
    });
  }
}

function sendVideoWithReceipt(payload, studio) {
  if (!studio.videoReceipts) return Promise.resolve({ ok: sendWsJson(payload) });
  const existing = videoReceiptWaiters.get(payload.requestId);
  if (existing) return existing.promise;
  let finish;
  const promise = new Promise(resolve => { finish = resolve; });
  const timer = setTimeout(() => { videoReceiptWaiters.delete(payload.requestId); finish({ ok: false }); }, 8000);
  const settle = result => { clearTimeout(timer); videoReceiptWaiters.delete(payload.requestId); finish(result); };
  videoReceiptWaiters.set(payload.requestId, { promise, settle, dataRoot: studio.dataRoot });
  if (!sendWsJson(payload)) settle({ ok: false });
  return promise;
}

async function deliverFlowVideo(message, tabId) {
  const key = videoOwnerPrefix + message.requestId;
  const owner = (await chrome.storage.session.get(key))[key];
  if (!owner || owner.tabId !== tabId || owner.expiresAt < Date.now()) {
    return { ok: false, terminal: true, error: '原视频任务已过期，请在原镜头吸取页面视频。' };
  }
  await ensureWebSocketConnected();
  const studio = activeStudio;
  if (!studio || studio.dataRoot !== owner.dataRoot || studio.projectsRoot !== owner.projectsRoot) return { ok: false };
  const hydrated = message.ok === false ? null : await hydrateMediaPackToBase64(message);
  if (studio !== activeStudio) return { ok: false };
  if (message.ok !== false && !message.openedOnly && !hydrated?.videosBase64?.length) {
    return { ok: false, error: '无法读取视频，正在等待页面素材。' };
  }
  const result = await sendVideoWithReceipt({
    type: 'bridge:flow_video_done', requestId: message.requestId, ok: message.ok !== false,
    openedOnly: Boolean(message.openedOnly), tabUrl: message.tabUrl, message: message.message,
    error: message.error, videosBase64: hydrated?.videosBase64 || []
  }, studio);
  if (result.ok || result.terminal) {
    await chrome.storage.session.remove(key);
    await appendActivity(result.ok ? '原镜头已收到视频任务回执' : '原镜头未能接收视频，可从 Flow 页面重新吸取',
      result.ok ? 'info' : 'error');
  }
  return result;
}

async function handleServerMessage(rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'connected':
      return;
    case 'server:flow_video_receipt': {
      const waiter = videoReceiptWaiters.get(msg.requestId);
      if (waiter && waiter.dataRoot === activeStudio?.dataRoot && msg.status !== 'saving') {
        waiter.settle({ ok: ['saved', 'finished'].includes(msg.status), terminal: true, status: msg.status });
      }
      return;
    }
    case 'server:ping':
      await buildAndPushState('bridge:pong');
      return;
    case 'server:send_prompt':
      await handleSendPromptCommand(msg);
      return;
    case 'server:open_gemini':
      await handleOpenGeminiCommand(msg);
      return;
    case 'server:open_connector':
      await handleOpenConnectorCommand(msg);
      return;
    case 'server:open_flow':
      await handleOpenFlowCommand(msg);
      return;
    case 'server:flow_generate_images':
      await handleFlowGenerateImagesCommand(msg);
      return;
    case 'server:flow_generate_video':
      await handleFlowGenerateVideoCommand(msg, activeStudio);
      return;
    case 'server:flow_music_generate':
      await handleFlowMusicGenerateCommand(msg);
      return;
    case 'server:pull_page_assets':
      await handlePullPageAssetsCommand(msg);
      return;
    case 'server:active_slot':
      await handleActiveSlotUpdate(msg.lease || null);
      return;
    case 'server:notebooklm_ask':
      await handleNotebookLmAskCommand(msg);
      return;
    default:
      return;
  }
}

function localEndpoint(raw) {
  try {
    const url = new URL(raw);
    if (!['ws:', 'wss:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname) ||
        url.username || url.password || url.pathname !== '/ws' || url.hash) return null;
    url.search = '?role=gemini-bridge';
    return url;
  } catch { return null; }
}

async function probeEndpoint(raw) {
  const endpoint = localEndpoint(raw);
  if (!endpoint) return null;
  const origin = (endpoint.protocol === 'wss:' ? 'https://' : 'http://') + endpoint.host;
  try {
    const res = await fetch(origin + '/api/health', {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(1400)
    });
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null;
    const health = await res.json();
    if (health.name !== 'stagecut' || health.ok !== true ||
        typeof health.dataRoot !== 'string' || !health.dataRoot ||
        typeof health.projectsRoot !== 'string' || !health.projectsRoot) return null;
    return { wsUrl: endpoint.href, origin, dataRoot: health.dataRoot, projectsRoot: health.projectsRoot, videoReceipts: health.videoDeliveryReceipts === true };
  } catch { return null; }
}

function discoverStudios() {
  if (!discoveryInFlight) {
    const ports = [...Array.from({ length: 16 }, (_, index) => 3210 + index), 13210, 13211];
    const endpoints = ports.map(port => 'ws://127.0.0.1:' + port + '/ws');
    discoveryInFlight = Promise.all(endpoints.map(probeEndpoint)).then(results => {
      discoveredStudios = results.filter((item, index) => item && results.findIndex(other => other?.dataRoot === item.dataRoot) === index);
      return discoveredStudios;
    }).finally(() => { discoveryInFlight = null; });
  }
  return discoveryInFlight;
}

async function resolveStudio() {
  const settings = await getSettings();
  const studios = settings.manualEndpoint ? [await probeEndpoint(settings.wsUrl)].filter(Boolean) : await discoverStudios();
  const match = settings.dataRoot ? studios.find(item => item.dataRoot === settings.dataRoot) : studios.length === 1 && studios[0];
  if (match) return match;
  if (settings.dataRoot) throw new Error('所选剧集库未在线，恢复原工作台或从扩展菜单选择其他剧集库。');
  if (studios.length > 1) throw new Error('检测到多个本机工作台，请在扩展菜单选择剧集库。');
  throw new Error('等待本机 StageCut 启动。');
}

async function scheduleReconnect() {
  if (reconnectTimerId !== null) {
    clearTimeout(reconnectTimerId);
    reconnectTimerId = null;
  }

  const settings = await getSettings();
  const attempt = settings.reconnectAttempt + 1;
  await saveSettings({ reconnectAttempt: Math.min(attempt, 10) });

  const backoffMs = Math.min(30000, Math.round(1500 * Math.pow(2, Math.min(attempt - 1, 4))));
  await chrome.alarms.create(RECONNECT_ALARM_NAME, { delayInMinutes: 0.5 });

  if (backoffMs < 30000) {
    reconnectTimerId = setTimeout(() => {
      reconnectTimerId = null;
      void ensureWebSocketConnected();
    }, backoffMs);
  }
}

async function ensureWebSocketConnected(forceReconnect = false) {
  if (forceReconnect) {
    ++connectionRevision;
    const old = ws;
    ws = null;
    activeStudio = null;
    connectPromise = null;
    if (old) old.close(1000, 'manual_reconnect');
  }
  if (ws?.readyState === WebSocket.OPEN && activeStudio) return true;
  if (connectPromise) return connectPromise;

  const revision = connectionRevision;
  const attempt = (async () => {
    let studio;
    try {
      studio = await resolveStudio();
    } catch (err) {
      if (revision === connectionRevision) {
        await saveBridgeState({ connected: false, lastError: err.message });
        void scheduleReconnect();
      }
      return false;
    }
    if (revision !== connectionRevision) return false;
    const endpoint = studio.wsUrl;
    return await new Promise((resolve) => {
      let settled = false;
      let socket;
      try {
        socket = new WebSocket(endpoint);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void saveBridgeState({ connected: false, lastError: msg });
        void scheduleReconnect();
        resolve(false);
        return;
      }

      ws = socket;

      const connectTimeout = setTimeout(() => {
        if (!settled && socket.readyState !== WebSocket.OPEN) {
          settled = true;
          try {
            socket.close();
          } catch {
            // ignore
          }
          resolve(false);
        }
      }, 6000);

      socket.addEventListener('open', () => {
        clearTimeout(connectTimeout);
        if (ws !== socket || revision !== connectionRevision) { socket.close(); resolve(false); return; }
        activeStudio = studio;
        void (async () => {
          const settings = await saveSettings({ reconnectAttempt: 0 }, studio.dataRoot);
          if (ws !== socket || settings.dataRoot !== studio.dataRoot) { socket.close(); resolve(false); return; }
          await saveBridgeState({
            connected: true,
            activeEndpoint: endpoint,
            lastError: ''
          });
          await appendActivity(`已连接 StageCut (${endpoint})`);
          await buildAndPushState('bridge:hello');
          if (!settled) {
            settled = true;
            resolve(true);
          }
        })();
      });

      socket.addEventListener('message', (event) => {
        if (ws === socket && typeof event.data === 'string') {
          void handleServerMessage(event.data);
        }
      });

      socket.addEventListener('error', () => {
        if (ws !== socket) return;
        void saveBridgeState({
          connected: false,
          lastError: `WebSocket 连接失败 (${endpoint})`
        });
      });

      socket.addEventListener('close', () => {
        clearTimeout(connectTimeout);
        if (ws !== socket) { resolve(false); return; }
        ws = null;
        activeStudio = null;
        void saveBridgeState({ connected: false });
        void scheduleReconnect();
        if (!settled) {
          settled = true;
          resolve(false);
        }
      });
    });
  })();

  try {
    connectPromise = attempt;
    return await attempt;
  } finally {
    if (connectPromise === attempt) connectPromise = null;
  }
}

async function ensureKeepaliveAlarm() {
  const existing = await chrome.alarms.get(KEEPALIVE_ALARM_NAME);
  if (!existing) {
    await chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.5 });
  }
}

async function bootstrapServiceWorker() {
  const entries = await chrome.storage.session.get(null);
  const expired = Object.keys(entries).filter(key => key.startsWith(videoOwnerPrefix) && entries[key].expiresAt < Date.now());
  if (expired.length) await chrome.storage.session.remove(expired);
  await ensureKeepaliveAlarm();
  await ensureWebSocketConnected();
}

chrome.runtime.onInstalled.addListener(() => {
  void bootstrapServiceWorker();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrapServiceWorker();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM_NAME) {
    void (async () => {
      const ok = await ensureWebSocketConnected();
      if (ok) {
        await buildAndPushState('bridge:state_update');
      }
    })();
    return;
  }
  if (alarm.name === RECONNECT_ALARM_NAME) {
    void ensureWebSocketConnected();
  }
});

function isTrackedExternalUrl(url) {
  if (typeof url !== 'string') return false;
  return (
    url.startsWith('https://gemini.google.com/') ||
    url.startsWith('https://notebooklm.google.com/') ||
    url.includes('flow.google.com') ||
    url.includes('labs.google/fx/tools/flow') ||
    url.includes('flowmusic.app') ||
    url.startsWith('https://colab.research.google.com/')
  );
}

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab && isTrackedExternalUrl(tab.url)) {
    if (changeInfo.status === 'complete' || typeof changeInfo.url === 'string') {
      void (async () => {
        await ensureWebSocketConnected();
        await buildAndPushState('bridge:state_update');
      })();
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    if (activeTurn && activeTurn.tabId === tabId) {
      const reqId = activeTurn.requestId;
      activeTurn = null;
      await saveBridgeState({
        busy: false,
        activeRequestId: '',
        lastError: 'Gemini 标签页在生成期间被关闭'
      });
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:turn_error',
        requestId: reqId,
        error: 'Gemini Web tab was closed before turn completion'
      });
    }
    await buildAndPushState('bridge:state_update');
  })();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  if (message.type === 'ext:ensure_tab_awake') {
    void (async () => {
      try {
        const tabId =
          (sender && sender.tab && typeof sender.tab.id === 'number' && sender.tab.id) ||
          (activeTurn && typeof activeTurn.tabId === 'number' ? activeTurn.tabId : null);
        if (typeof tabId === 'number') {
          const liveTab = await chrome.tabs.get(tabId).catch(() => null);
          if (liveTab) {
            if (!liveTab.active) {
              await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
            }
            if (typeof liveTab.windowId === 'number') {
              const win = await chrome.windows.get(liveTab.windowId).catch(() => null);
              if (win && win.state === 'minimized') {
                await chrome.windows
                  .update(liveTab.windowId, { state: 'normal', focused: false })
                  .catch(() => undefined);
              }
            }
          }
        }
      } catch {
        // Best-effort tab wake
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:thinking_heartbeat') {
    void (async () => {
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:thinking_heartbeat',
        requestId: message.requestId,
        thinking: Boolean(message.thinking),
        statusText: message.statusText || 'Gemini 正在思考…',
        ...(message.conversationUrl ? { conversationUrl: message.conversationUrl } : {})
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:job_progress') {
    void (async () => {
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:job_progress',
        requestId: message.requestId,
        statusText: message.statusText || '正在生成…'
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:stream_delta') {
    void (async () => {
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:stream_delta',
        requestId: message.requestId,
        projectId: message.projectId,
        episodeId: message.episodeId,
        stepNumber: message.stepNumber,
        markdownSoFar: message.markdownSoFar || '',
        conversationUrl: message.conversationUrl || ''
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:turn_complete') {
    void (async () => {
      activeTurn = null;
      const hydrated = await hydrateMediaPackToBase64(message);
      await saveBridgeState({
        busy: false,
        activeRequestId: '',
        activeConversationUrl: message.conversationUrl || '',
        lastError: ''
      });
      await appendActivity(`Gemini 完成 (图片 ${hydrated.imagesBase64.length} 张)`);

      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:turn_complete',
        requestId: message.requestId,
        markdown: message.markdown || '',
        conversationUrl: message.conversationUrl || '',
        imagesBase64: hydrated.imagesBase64
      });
      await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:turn_error') {
    void (async () => {
      activeTurn = null;
      const errText = String(message.error || 'Unknown Gemini Web error');
      await saveBridgeState({
        busy: false,
        activeRequestId: '',
        ...(errText === 'GEMINI_NOT_LOGGED_IN' ? { geminiLoggedIn: false } : {}),
        lastError: errText
      });
      await appendActivity(`Gemini 异常: ${errText}`, 'error');
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:turn_error',
        requestId: message.requestId,
        error: errText
      });
      await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:filter_flow_candidate_urls') {
    void (async () => {
      const refFps = activeFlowRefFingerprints.get(message.requestId) || [];
      const items = Array.isArray(message.items) ? message.items : [];
      if (refFps.length === 0 || items.length === 0) {
        sendResponse({
          ok: true,
          rejectedUrls: [],
          acceptedUrls: items.map((it) => it && it.url).filter(Boolean)
        });
        return;
      }
      const rejectedUrls = [];
      const acceptedUrls = [];
      for (const item of items) {
        if (!item || !item.url) continue;
        const fp = item.dataBase64
          ? await computeSwImageFingerprintFromBase64(item.dataBase64, item.mimeType || 'image/png')
          : await computeSwImageFingerprintFromUrl(item.url);
        if (fp && refFps.some((rf) => isSwVisualDuplicate(fp, rf))) {
          rejectedUrls.push(item.url);
        } else {
          acceptedUrls.push(item.url);
        }
      }
      if (rejectedUrls.length > 0) {
        await appendActivity(`Flow 采集已自动忽略 ${rejectedUrls.length} 张上传参考母版图`);
      }
      sendResponse({ ok: true, rejectedUrls, acceptedUrls });
    })();
    return true;
  }

  if (message.type === 'ext:flow_images_done') {
    void (async () => {
      activeFlowRefFingerprints.delete(message.requestId);
      if (message.ok === false) {
        await appendActivity(`Flow 生图异常: ${message.error || 'unknown'}`, 'error');
        await ensureWebSocketConnected();
        sendWsJson({
          type: 'bridge:flow_images_done',
          requestId: message.requestId,
          ok: false,
          error: message.error || 'Flow 生图失败'
        });
        sendResponse({ ok: true });
        return;
      }
      const hydrated = await hydrateMediaPackToBase64(message);
      await appendActivity(`Flow 回传候选图 ${hydrated.imagesBase64.length} 张`);
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:flow_images_done',
        requestId: message.requestId,
        ok: true,
        openedOnly: Boolean(message.openedOnly),
        tabUrl: message.tabUrl,
        message: message.message,
        imagesBase64: hydrated.imagesBase64
      });
      await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:flow_video_done') {
    void deliverFlowVideo(message, sender?.tab?.id).then(sendResponse, err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'ext:flow_music_done') {
    void (async () => {
      if (message.ok === false) {
        await appendActivity(`Flow Music 异常: ${message.error || 'unknown'}`, 'error');
        await ensureWebSocketConnected();
        sendWsJson({
          type: 'bridge:flow_music_done',
          requestId: message.requestId,
          ok: false,
          error: message.error || 'Flow Music 生成失败'
        });
        sendResponse({ ok: true });
        return;
      }
      const hydrated = await hydrateMediaPackToBase64(message);
      await appendActivity(`Flow Music 回传配乐 ${hydrated.tracksBase64.length} 首`);
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:flow_music_done',
        requestId: message.requestId,
        ok: true,
        openedOnly: Boolean(message.openedOnly),
        tabUrl: message.tabUrl,
        message: message.message,
        tracksBase64: hydrated.tracksBase64
      });
      await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ext:get_active_slot') {
    void (async () => {
      const lease = await getStoredActiveSlotLease();
      sendResponse({ ok: true, lease });
    })();
    return true;
  }

  if (message.type === 'ext:passive_media') {
    void (async () => {
      const connector = message.connector || 'flow';
      const storedLease = await getStoredActiveSlotLease();
      const leaseId =
        (typeof message.leaseId === 'string' && message.leaseId.trim()) ||
        (storedLease && storedLease.leaseId) ||
        '';
      await ensureWebSocketConnected();

      // Stream videos directly via binary HTTP POST to avoid large Base64 WS JSON spikes
      const remainingInlineVideos = [];
      const remainingVideoUrls = [];
      let streamedVideos = 0;

      if (activeStudio && activeStudio.origin) {
        if (Array.isArray(message.videoUrls)) {
          for (const vidItem of message.videoUrls) {
            const url = typeof vidItem === 'string' ? vidItem : vidItem && vidItem.url;
            if (!url) continue;
            try {
              const res = await fetch(url, { credentials: 'include' });
              if (res.ok) {
                const mimeType = (res.headers.get('content-type') || 'video/mp4').split(';')[0].trim();
                const bytes = new Uint8Array(await res.arrayBuffer());
                const posted = await postBinaryToStudio(bytes, {
                  connector,
                  kind: 'video',
                  mimeType,
                  leaseId,
                  tabUrl: message.tabUrl,
                  durationSec: typeof vidItem === 'object' && vidItem ? vidItem.durationSec : undefined
                });
                if (posted) {
                  streamedVideos += 1;
                  continue;
                }
              }
            } catch {
              // Fall back to WS hydration below
            }
            remainingVideoUrls.push(vidItem);
          }
        }
        if (Array.isArray(message.inlineVideos)) {
          for (const vid of message.inlineVideos) {
            if (!vid || !vid.dataBase64) continue;
            try {
              const bytes = decodeBase64ToBytes(vid.dataBase64);
              const posted = await postBinaryToStudio(bytes, {
                connector,
                kind: 'video',
                mimeType: vid.mimeType || 'video/mp4',
                leaseId,
                tabUrl: message.tabUrl,
                durationSec: vid.durationSec
              });
              if (posted) {
                streamedVideos += 1;
                continue;
              }
            } catch {
              // Fall back to WS below
            }
            remainingInlineVideos.push(vid);
          }
        }
      } else {
        if (Array.isArray(message.videoUrls)) remainingVideoUrls.push(...message.videoUrls);
        if (Array.isArray(message.inlineVideos)) remainingInlineVideos.push(...message.inlineVideos);
      }

      const hydrated = await hydrateMediaPackToBase64({
        inlineImages: message.inlineImages,
        imageUrls: message.imageUrls,
        inlineVideos: remainingInlineVideos,
        videoUrls: remainingVideoUrls,
        inlineTracks: message.inlineTracks,
        trackUrls: message.trackUrls
      });
      const total =
        streamedVideos +
        hydrated.imagesBase64.length +
        hydrated.videosBase64.length +
        hydrated.tracksBase64.length;
      if (total > 0) {
        await appendActivity(`自动捕获 ${connector} 新媒体 (${total})`);
      }
      if (
        hydrated.imagesBase64.length > 0 ||
        hydrated.videosBase64.length > 0 ||
        hydrated.tracksBase64.length > 0
      ) {
        sendWsJson({
          type: 'bridge:passive_media_captured',
          connector,
          leaseId,
          tabUrl: message.tabUrl,
          ...hydrated
        });
      }
      sendResponse({ ok: true, streamedVideos });
    })();
    return true;
  }

  if (message.type === 'popup:get_status') {
    void (async () => {
      await ensureKeepaliveAlarm();
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        await ensureWebSocketConnected();
      }
      const state = await buildAndPushState('bridge:state_update');
      const settings = await getSettings();
      const actData = await chrome.storage.local.get(STORAGE_ACTIVITY_KEY);
      const activity = Array.isArray(actData[STORAGE_ACTIVITY_KEY]) ? actData[STORAGE_ACTIVITY_KEY] : [];
      sendResponse({ ok: true, state, settings, activity, studios: discoveredStudios, activeRoot: activeStudio?.dataRoot });
    })();
    return true;
  }

  if (message.type === 'popup:list_studios') {
    void discoverStudios().then(studios => sendResponse({ ok: true, studios, activeRoot: activeStudio?.dataRoot }));
    return true;
  }

  if (message.type === 'popup:reconnect') {
    void (async () => {
      if (typeof message.wsUrl === 'string') {
        const endpoint = localEndpoint(message.wsUrl);
        if (!endpoint) throw new Error('请选择本机 StageCut 的 WebSocket 地址。');
        const studio = await probeEndpoint(endpoint.href);
        if (!studio) throw new Error('这个地址没有在线的 StageCut 工作台。');
        await saveSettings({ wsUrl: endpoint.href, dataRoot: studio.dataRoot, manualEndpoint: true, reconnectAttempt: 0 });
      } else if (typeof message.dataRoot === 'string') {
        const studio = (await discoverStudios()).find(item => item.dataRoot === message.dataRoot);
        if (!studio) throw new Error('所选工作台已离线，请刷新。');
        await saveSettings({ dataRoot: studio.dataRoot, manualEndpoint: false, reconnectAttempt: 0 });
      }
      const connected = await ensureWebSocketConnected(true);
      const state = await buildAndPushState('bridge:state_update');
      const settings = await getSettings();
      sendResponse({ ok: connected, state, settings, studios: discoveredStudios,
        activeRoot: activeStudio?.dataRoot, error: connected ? '' : state.lastError });
    })().catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'popup:open_gemini') {
    void (async () => {
      const tab = await resolveOrOpenGeminiTab(message.conversationUrl, true);
      const state = await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true, tabUrl: tab && tab.url, state });
    })();
    return true;
  }

  if (message.type === 'popup:open_flow') {
    void (async () => {
      await handleOpenConnectorCommand({ requestId: `popup-${Date.now()}`, connector: 'flow' });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'popup:open_connector') {
    void (async () => {
      await handleOpenConnectorCommand({
        requestId: `popup-${Date.now()}`,
        connector: message.connector || 'flow'
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'popup:open_stagecut') {
    void (async () => {
      const studio = activeStudio || await resolveStudio();
      const baseOrigin = studio.origin;
      const existing = (await chrome.tabs.query({})).filter(tab => {
        try { return new URL(tab.url).origin === baseOrigin; } catch { return false; }
      });
      if (existing.length > 0 && typeof existing[0].id === 'number') {
        await chrome.tabs.update(existing[0].id, { active: true });
        if (typeof existing[0].windowId === 'number') {
          await chrome.windows.update(existing[0].windowId, { focused: true });
        }
      } else {
        await chrome.tabs.create({ url: baseOrigin, active: true });
      }
      sendResponse({ ok: true });
    })().catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});

function decodeBase64ToBytes(rawBase64) {
  const clean = String(rawBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!clean) return new Uint8Array(0);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Reassembles ordered Base64 string slices streamed over a Chrome MV3 Port into a contiguous Uint8Array.
 */
function reassembleBase64Chunks(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) return new Uint8Array(0);
  const parts = [];
  let totalLength = 0;
  for (const slice of chunks) {
    const bytes = decodeBase64ToBytes(slice);
    parts.push(bytes);
    totalLength += bytes.length;
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

async function getStoredActiveSlotLease() {
  if (activeSlotLeaseCache !== null) return activeSlotLeaseCache;
  try {
    const data = await chrome.storage.session.get(STORAGE_ACTIVE_SLOT_KEY);
    activeSlotLeaseCache = data[STORAGE_ACTIVE_SLOT_KEY] || null;
  } catch {
    activeSlotLeaseCache = null;
  }
  return activeSlotLeaseCache;
}

async function handleActiveSlotUpdate(lease) {
  activeSlotLeaseCache = lease || null;
  try {
    await chrome.storage.session.set({ [STORAGE_ACTIVE_SLOT_KEY]: activeSlotLeaseCache });
  } catch {
    // ignore storage failure in minimal test harnesses
  }
  const flowTabs = await queryFlowTabs().catch(() => []);
  const musicTabs = await queryFlowMusicTabs().catch(() => []);
  for (const tab of [...flowTabs, ...musicTabs]) {
    if (tab && typeof tab.id === 'number') {
      await sendTabMessageAsync(tab.id, { type: 'ext:active_slot_update', lease: activeSlotLeaseCache });
    }
  }
}

async function postBinaryToStudio(bytes, meta = {}) {
  if (!activeStudio || !activeStudio.origin || !bytes || bytes.length === 0) return false;
  try {
    const mimeType = meta.mimeType || 'application/octet-stream';
    const headers = {
      'Content-Type': mimeType,
      'X-StageCut-Connector': meta.connector || 'flow',
      'X-StageCut-Kind': meta.kind || 'video',
      'X-StageCut-Root': encodeURIComponent(activeStudio.dataRoot || '')
    };
    if (meta.leaseId) headers['X-StageCut-Lease-Id'] = String(meta.leaseId);
    if (meta.fileName) headers['X-StageCut-FileName'] = encodeURIComponent(String(meta.fileName));
    if (meta.tabUrl) headers['X-StageCut-Tab-Url'] = encodeURIComponent(String(meta.tabUrl));
    if (typeof meta.durationSec === 'number' && Number.isFinite(meta.durationSec)) {
      headers['X-StageCut-Duration-Sec'] = String(meta.durationSec);
    }
    const body = typeof Blob === 'function' ? new Blob([bytes], { type: mimeType }) : bytes;
    const res = await fetch(`${activeStudio.origin}/api/connectors/ingest-binary`, {
      method: 'POST',
      headers,
      body
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function handleNotebookLmAskCommand(cmd) {
  const { requestId, notebookUrl, question } = cmd;
  if (!requestId) return;
  try {
    const targetUrl =
      typeof notebookUrl === 'string' && notebookUrl.startsWith('https://notebooklm.google.com/')
        ? notebookUrl.trim()
        : CONNECTOR_DEFAULTS.notebooklm;
    const existing = await queryNotebookLmTabs();
    const exactNorm = normalizeUrlForCompare(targetUrl);
    let tab =
      existing.find((t) => normalizeUrlForCompare(t.url) === exactNorm) ||
      existing.find((t) => (t.url || '').includes('/notebook/')) ||
      existing[0] ||
      null;
    if (tab && typeof tab.id === 'number') {
      const updateProps = { active: true };
      if (targetUrl.includes('/notebook/') && normalizeUrlForCompare(tab.url) !== exactNorm) {
        updateProps.url = targetUrl;
      }
      await chrome.tabs.update(tab.id, updateProps);
      await focusBrowserWindow(tab.windowId);
      tab = (await waitForTabComplete(tab.id, 15000)) || tab;
    } else {
      tab = await chrome.tabs.create({ url: targetUrl, active: true });
      await focusBrowserWindow(tab.windowId);
      tab = (await waitForTabComplete(tab.id, 15000)) || tab;
    }
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('无法打开 NotebookLM 标签页');
    }
    const ping = await ensureNotebookLmScriptInjected(tab.id);
    if (!ping || !ping.ok) {
      throw new Error('无法注入 NotebookLM 内容脚本，请刷新扩展后重试。');
    }
    const reply = await sendTabMessageAsync(tab.id, {
      type: 'ext:notebooklm_ask',
      requestId,
      question
    });
    await ensureWebSocketConnected();
    if (!reply || reply.ok === false) {
      sendWsJson({
        type: 'bridge:notebooklm_done',
        requestId,
        ok: false,
        error: (reply && reply.error) || 'NotebookLM 未返回有效回答'
      });
      return;
    }
    await appendActivity(`NotebookLM 返回引用考据 (${(reply.citations || []).length} 条引用)`);
    sendWsJson({
      type: 'bridge:notebooklm_done',
      requestId,
      ok: true,
      markdown: reply.markdown || '',
      citations: Array.isArray(reply.citations) ? reply.citations : [],
      tabUrl: reply.tabUrl || tab.url
    });
    await buildAndPushState('bridge:state_update');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ensureWebSocketConnected();
    sendWsJson({
      type: 'bridge:notebooklm_done',
      requestId,
      ok: false,
      error: msg
    });
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== 'stagecut-binary-stream') return;
    const transfers = new Map();
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'chunk_start' && msg.transferId) {
        transfers.set(msg.transferId, {
          meta: msg,
          chunks: new Array(Math.max(1, Number(msg.totalChunks) || 1)).fill('')
        });
        return;
      }
      if (msg.type === 'chunk_data' && msg.transferId) {
        const state = transfers.get(msg.transferId);
        if (state && typeof msg.index === 'number' && msg.index >= 0) {
          state.chunks[msg.index] = String(msg.base64Chunk || '');
        }
        return;
      }
      if (msg.type === 'chunk_end' && msg.transferId) {
        const state = transfers.get(msg.transferId);
        transfers.delete(msg.transferId);
        void (async () => {
          let ok = false;
          try {
            if (state) {
              await ensureWebSocketConnected();
              const merged = reassembleBase64Chunks(state.chunks);
              const storedLease = await getStoredActiveSlotLease();
              const leaseId =
                (typeof state.meta.leaseId === 'string' && state.meta.leaseId.trim()) ||
                (storedLease && storedLease.leaseId) ||
                '';
              ok = await postBinaryToStudio(merged, {
                connector: state.meta.connector || 'flow',
                kind: state.meta.kind || 'video',
                mimeType: state.meta.mimeType || 'video/mp4',
                leaseId,
                tabUrl: state.meta.tabUrl,
                durationSec: state.meta.durationSec
              });
              if (ok) {
                await appendActivity(`分块流式回传 ${state.meta.connector || 'flow'} 视频 (${(merged.length / (1024 * 1024)).toFixed(1)} MB)`);
              }
            }
          } catch {
            ok = false;
          }
          try {
            port.postMessage({ transferId: msg.transferId, done: true, ok });
          } catch {
            // port may already be closed
          }
        })();
      }
    });
  });
}

globalThis.__stagecutSwExports = {
  EXTENSION_VERSION,
  driveFlowTabViaComputerUse,
  reassembleBase64Chunks,
  handleActiveSlotUpdate
};

if (!globalThis.__STAGECUT_TEST_NO_BOOTSTRAP) {
  void bootstrapServiceWorker();
}
