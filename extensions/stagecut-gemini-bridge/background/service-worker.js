'use strict';

const EXTENSION_VERSION = '2.3.0';
const DEFAULT_WS_URL = 'ws://127.0.0.1:3210/ws?role=gemini-bridge';
const FALLBACK_WS_URL = 'ws://localhost:3210/ws?role=gemini-bridge';
const KEEPALIVE_ALARM_NAME = 'stagecut-keepalive';
const RECONNECT_ALARM_NAME = 'stagecut-reconnect';
const STORAGE_SETTINGS_KEY = 'stagecut_bridge_settings';
const STORAGE_STATE_KEY = 'stagecut_bridge_state';
const STORAGE_ACTIVITY_KEY = 'stagecut_bridge_activity';

const CONNECTOR_DEFAULTS = {
  flow: 'https://flow.google.com/',
  flow_music: 'https://www.flowmusic.app/?utm_source=flow',
  gemini: 'https://gemini.google.com/app',
  colab: 'https://colab.research.google.com/'
};

let ws = null;
let connectPromise = null;
let reconnectTimerId = null;
let activeTurn = null; // { requestId, tabId, startedAt }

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
    reconnectAttempt: Number.isFinite(stored.reconnectAttempt) ? stored.reconnectAttempt : 0
  };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [STORAGE_SETTINGS_KEY]: next });
  return next;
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
  return ensureScriptInjected(tabId, 'content/gemini-content.js');
}

function ensureFlowScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/flow-content.js', '2.3.0');
}

function ensureFlowMusicScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/flowmusic-content.js');
}

function ensureColabScriptInjected(tabId) {
  return ensureScriptInjected(tabId, 'content/colab-content.js');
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
      if (!state && primary.status === 'complete') {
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
      if (!fState && primaryFlow.status === 'complete') {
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
    colabRuntimeState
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

async function resolveOrOpenGeminiTab(conversationUrl, focusTab = false, waitTimeoutMs = 20000) {
  const targetUrl =
    conversationUrl && conversationUrl.startsWith('https://gemini.google.com/')
      ? conversationUrl
      : CONNECTOR_DEFAULTS.gemini;

  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  if (tabs.length > 0) {
    let targetTab = conversationUrl
      ? tabs.find((t) => normalizeUrlForCompare(t.url) === normalizeUrlForCompare(targetUrl))
      : null;
    if (!targetTab) {
      targetTab = tabs.find((t) => t.active) || tabs[0];
    }

    const needsNav =
      Boolean(conversationUrl) &&
      normalizeUrlForCompare(targetTab.url) !== normalizeUrlForCompare(targetUrl);

    if (needsNav || focusTab) {
      const updateProps = {};
      if (needsNav) updateProps.url = targetUrl;
      if (focusTab) updateProps.active = true;
      await chrome.tabs.update(targetTab.id, updateProps);
      if (focusTab && typeof targetTab.windowId === 'number') {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
    }
    if (waitTimeoutMs <= 0) return targetTab;
    const settled = await waitForTabComplete(targetTab.id, waitTimeoutMs);
    return settled || targetTab;
  }

  const created = await chrome.tabs.create({ url: targetUrl, active: focusTab });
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
    const tab = await resolveOrOpenGeminiTab(conversationUrl, false);
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('Failed to open or locate Gemini Web tab');
    }

    const injected = await ensureGeminiScriptInjected(tab.id);
    if (!injected || !injected.ok) {
      throw new Error('Failed to inject gemini-content.js into Gemini Web tab');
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
      throw new Error(`CDP 真鼠键驱动附加失败（请在 chrome://extensions 刷新一次扩展以生效 debugger 权限）：${msg}`);
    }
  }

  try {
    await cdpSendSafe(tabId, 'Page.bringToFront').catch(() => {});

    // 1. If on Flow root page instead of `/project/<id>`, click "新建项目 / New project"
    const projEntry = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_project_entry' });
    if (projEntry && !projEntry.inProject && projEntry.point) {
      await cdpRealMouseClick(tabId, projEntry.point.x, projEntry.point.y);
      await sleep(2200);
    }

    // 2. Wait up to 7s for bottom composer bar (`您希望创作什么？`) to mount
    let ui = null;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 7000) {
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

    const baselineImageUrls = ui.baselineImageUrls || [];
    const baselineVideoUrls = ui.baselineVideoUrls || [];

    // 3. Open combined parameter pill (`视频 · 720p · 8 秒 x4`) and verify mode + aspect ratio switch!
    if (ui.specPillPoint) {
      const pillTxt = ui.specPillText || '';
      const needSwitchToImage = mode === 'image' && /(视频|video)/i.test(pillTxt);
      const needSwitchToVideo = mode === 'video' && /(图片|图像|image)/i.test(pillTxt);

      if (needSwitchToImage || needSwitchToVideo || aspectRatio) {
        await cdpRealMouseClick(tabId, ui.specPillPoint.x, ui.specPillPoint.y);
        await sleep(480);

        const pop1 = await sendTabMessageAsync(tabId, {
          type: 'ext:locate_flow_popover',
          mode,
          aspectRatio,
          alsoClickDom: false
        });
        if (pop1 && pop1.modePoint) {
          await cdpRealMouseClick(tabId, pop1.modePoint.x, pop1.modePoint.y);
          await sleep(380);
        } else if ((needSwitchToImage || needSwitchToVideo) && pop1 && Array.isArray(pop1.debugLabels)) {
          await appendActivity(`Flow 菜单项检测: [${pop1.debugLabels.join(' | ')}]`, 'info');
        }

        // Re-locate aspect ratio inside the updated image/video popover
        const pop2 = await sendTabMessageAsync(tabId, {
          type: 'ext:locate_flow_popover',
          mode,
          aspectRatio,
          alsoClickDom: false
        });
        if (pop2 && pop2.ratioPoint) {
          await cdpRealMouseClick(tabId, pop2.ratioPoint.x, pop2.ratioPoint.y);
          await sleep(280);
        }

        // Click prompt area once to close popover & verify the pill actually switched!
        await cdpRealMouseClick(tabId, ui.promptPoint.x, ui.promptPoint.y);
        await sleep(260);

        const uiVerify = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
        const verifiedText = (uiVerify && uiVerify.specPillText) || '';

        // Second-chance fallback using DOM `.click()` if popover stayed in Video when Image was requested
        if (mode === 'image' && /(视频|video)/i.test(verifiedText) && uiVerify && uiVerify.specPillPoint) {
          await cdpRealMouseClick(tabId, uiVerify.specPillPoint.x, uiVerify.specPillPoint.y);
          await sleep(480);
          const popRetry = await sendTabMessageAsync(tabId, {
            type: 'ext:locate_flow_popover',
            mode: 'image',
            aspectRatio,
            alsoClickDom: true
          });
          if (popRetry && popRetry.modePoint) {
            await cdpRealMouseClick(tabId, popRetry.modePoint.x, popRetry.modePoint.y);
            await sleep(360);
          }
          await cdpRealMouseClick(tabId, ui.promptPoint.x, ui.promptPoint.y);
          await sleep(240);
        }
      }
    }

    // Hard credit-protection guard: NEVER click Generate in Video mode if the user requested Image mode!
    const uiGuard = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
    if (mode === 'image' && uiGuard && /(视频|video)/i.test(uiGuard.specPillText || '')) {
      const ptGuard = (uiGuard && uiGuard.promptPoint) || ui.promptPoint;
      await cdpSelectAllAndInsertText(tabId, ptGuard.x, ptGuard.y, prompt);
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls,
        message: `提示词已填入输入框！为保护您的视频点数，检测到胶囊仍停在「${uiGuard.specPillText}」，请手动切一次「图片」后再点 →（切过一次后后续会自动保持图片档位）。`
      };
    }

    // 4. Attach reference files if any
    if (Array.isArray(attachments) && attachments.length > 0) {
      await sendTabMessageAsync(tabId, {
        type: 'ext:attach_flow_files',
        attachments
      });
      await sleep(450);
    }

    // 5. Re-measure prompt box coordinates & type prompt via hardware-level `Input.insertText`
    const uiBeforeType = (await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' })) || ui;
    const pt = uiBeforeType.promptPoint || ui.promptPoint;
    await cdpSelectAllAndInsertText(tabId, pt.x, pt.y, prompt);
    await sleep(360);

    if (!autoSubmit) {
      return {
        ok: true,
        submitted: false,
        injected: true,
        baselineImageUrls,
        baselineVideoUrls
      };
    }

    // 6. Re-measure `→` submit button and click via hardware mouse event!
    const uiAfterType = await sendTabMessageAsync(tabId, { type: 'ext:locate_flow_ui' });
    if (uiAfterType && uiAfterType.submitPoint && !uiAfterType.submitDisabled) {
      await cdpRealMouseClick(tabId, uiAfterType.submitPoint.x, uiAfterType.submitPoint.y);
    } else {
      await cdpPressEnter(tabId);
    }
    await sleep(450);

    return {
      ok: true,
      submitted: true,
      injected: true,
      baselineImageUrls,
      baselineVideoUrls
    };
  } finally {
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

    await sendTabMessageAsync(tab.id, {
      type: 'ext:wait_flow_images',
      requestId,
      baselineUrls: driven.baselineImageUrls || [],
      candidateCount: candidateCount || 4
    });
  } catch (err) {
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

async function handleFlowGenerateVideoCommand(cmd) {
  const { requestId, targetUrl, prompt, aspectRatio, attachments, shotId } = cmd;
  if (!requestId) return;
  await appendActivity(`CDP 真鼠键驱动 Google Flow 视频 (${shotId || 'shot'})…`);
  try {
    const tab = await resolveOrOpenConnectorTab('flow', targetUrl || CONNECTOR_DEFAULTS.flow, true, 8000);
    if (!tab || typeof tab.id !== 'number') {
      throw new Error('无法打开 Google Flow 标签页');
    }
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
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:flow_video_done',
        requestId,
        ok: true,
        openedOnly: true,
        tabUrl: tab.url,
        videosBase64: [],
        message: '已打开 Google Flow，请先进入项目画布再触发视频生成。'
      });
      return;
    }

    await sendTabMessageAsync(tab.id, {
      type: 'ext:wait_flow_videos',
      requestId,
      baselineUrls: driven.baselineVideoUrls || []
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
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

    let tab = tabs.find((t) => t.active) || tabs[0];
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
      await handleFlowGenerateVideoCommand(msg);
      return;
    case 'server:flow_music_generate':
      await handleFlowMusicGenerateCommand(msg);
      return;
    case 'server:pull_page_assets':
      await handlePullPageAssetsCommand(msg);
      return;
    default:
      return;
  }
}

async function resolveConnectEndpoint() {
  const settings = await getSettings();
  const configured = settings.wsUrl;
  if (configured !== DEFAULT_WS_URL && configured !== FALLBACK_WS_URL) {
    return configured;
  }

  const probes = [
    { health: 'http://127.0.0.1:3210/api/health', ws: DEFAULT_WS_URL },
    { health: 'http://localhost:3210/api/health', ws: FALLBACK_WS_URL }
  ];
  for (const probe of probes) {
    try {
      const res = await fetch(probe.health, {
        method: 'GET',
        signal: AbortSignal.timeout(1200)
      });
      if (res.ok) {
        return probe.ws;
      }
    } catch {
      // Try next probe
    }
  }
  return configured;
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
  if (forceReconnect && ws) {
    try {
      ws.close(1000, 'manual_reconnect');
    } catch {
      // ignore
    }
    ws = null;
  }

  if (ws && ws.readyState === WebSocket.OPEN) {
    return true;
  }
  if (ws && ws.readyState === WebSocket.CONNECTING && connectPromise) {
    return await connectPromise;
  }
  if (connectPromise) {
    return await connectPromise;
  }

  connectPromise = (async () => {
    const endpoint = await resolveConnectEndpoint();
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
        void (async () => {
          await saveSettings({ reconnectAttempt: 0 });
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
        if (typeof event.data === 'string') {
          void handleServerMessage(event.data);
        }
      });

      socket.addEventListener('error', () => {
        void saveBridgeState({
          connected: false,
          lastError: `WebSocket 连接失败 (${endpoint})`
        });
      });

      socket.addEventListener('close', () => {
        clearTimeout(connectTimeout);
        if (ws === socket) {
          ws = null;
        }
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
    return await connectPromise;
  } finally {
    connectPromise = null;
  }
}

async function ensureKeepaliveAlarm() {
  const existing = await chrome.alarms.get(KEEPALIVE_ALARM_NAME);
  if (!existing) {
    await chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.5 });
  }
}

async function bootstrapServiceWorker() {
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  if (message.type === 'ext:thinking_heartbeat') {
    void (async () => {
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:thinking_heartbeat',
        requestId: message.requestId,
        thinking: Boolean(message.thinking),
        statusText: message.statusText || 'Gemini 正在思考…'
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

  if (message.type === 'ext:flow_images_done') {
    void (async () => {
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
    void (async () => {
      if (message.ok === false) {
        await appendActivity(`Flow 视频异常: ${message.error || 'unknown'}`, 'error');
        await ensureWebSocketConnected();
        sendWsJson({
          type: 'bridge:flow_video_done',
          requestId: message.requestId,
          ok: false,
          error: message.error || 'Flow 视频失败'
        });
        sendResponse({ ok: true });
        return;
      }
      const hydrated = await hydrateMediaPackToBase64(message);
      await appendActivity(`Flow 回传视频 ${hydrated.videosBase64.length} 条`);
      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:flow_video_done',
        requestId: message.requestId,
        ok: true,
        openedOnly: Boolean(message.openedOnly),
        tabUrl: message.tabUrl,
        message: message.message,
        videosBase64: hydrated.videosBase64
      });
      await buildAndPushState('bridge:state_update');
      sendResponse({ ok: true });
    })();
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

  if (message.type === 'ext:passive_media') {
    void (async () => {
      const hydrated = await hydrateMediaPackToBase64(message);
      const total =
        hydrated.imagesBase64.length + hydrated.videosBase64.length + hydrated.tracksBase64.length;
      if (total > 0) {
        await appendActivity(`自动捕获 ${message.connector || 'flow'} 新媒体 (${total})`);
        await ensureWebSocketConnected();
        sendWsJson({
          type: 'bridge:passive_media_captured',
          connector: message.connector || 'flow',
          tabUrl: message.tabUrl,
          ...hydrated
        });
      }
      sendResponse({ ok: true });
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
      sendResponse({ ok: true, state, settings, activity });
    })();
    return true;
  }

  if (message.type === 'popup:reconnect') {
    void (async () => {
      if (typeof message.wsUrl === 'string' && message.wsUrl.trim()) {
        await saveSettings({ wsUrl: message.wsUrl.trim(), reconnectAttempt: 0 });
      } else {
        await saveSettings({ reconnectAttempt: 0 });
      }
      await ensureWebSocketConnected(true);
      const state = await buildAndPushState('bridge:state_update');
      const settings = await getSettings();
      sendResponse({ ok: true, state, settings });
    })();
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
      const settings = await getSettings();
      let baseOrigin = 'http://127.0.0.1:3210';
      try {
        const u = new URL(settings.wsUrl);
        const proto = u.protocol === 'wss:' ? 'https:' : 'http:';
        baseOrigin = `${proto}//${u.host}`;
      } catch {
        // Default origin
      }
      const existing = await chrome.tabs.query({
        url: ['http://127.0.0.1:3210/*', 'http://localhost:3210/*']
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
    })();
    return true;
  }

  return false;
});

void bootstrapServiceWorker();
