'use strict';

const EXTENSION_VERSION = '1.0.0';
const DEFAULT_WS_URL = 'ws://127.0.0.1:3210/ws?role=gemini-bridge';
const FALLBACK_WS_URL = 'ws://localhost:3210/ws?role=gemini-bridge';
const KEEPALIVE_ALARM_NAME = 'stagecut-keepalive';
const RECONNECT_ALARM_NAME = 'stagecut-reconnect';
const STORAGE_SETTINGS_KEY = 'stagecut_bridge_settings';
const STORAGE_STATE_KEY = 'stagecut_bridge_state';
const STORAGE_ACTIVITY_KEY = 'stagecut_bridge_activity';

// Ephemeral socket handle & turn trackers (all persistent state lives in chrome.storage)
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
  const next = [{ time: nowIso(), level, text }, ...prev].slice(0, 15);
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

async function ensureGeminiScriptInjected(tabId) {
  const pong = await sendTabMessageAsync(tabId, { type: 'ext:ping' });
  if (pong && pong.ok) {
    return pong;
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/gemini-content.js']
  });
  await sleep(240);
  return await sendTabMessageAsync(tabId, { type: 'ext:ping' });
}

async function ensureFlowScriptInjected(tabId) {
  const pong = await sendTabMessageAsync(tabId, { type: 'ext:ping' });
  if (pong && pong.ok) {
    return pong;
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/flow-content.js']
  });
  await sleep(240);
  return await sendTabMessageAsync(tabId, { type: 'ext:ping' });
}

async function inspectGeminiTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  if (!tabs || tabs.length === 0) {
    return {
      geminiTabOpen: false,
      geminiLoggedIn: false,
      activeConversationUrl: ''
    };
  }

  // Prefer the active tab or one pointing to /app/<id>
  const sorted = tabs.slice().sort((a, b) => {
    const aApp = (a.url || '').includes('/app/') ? 1 : 0;
    const bApp = (b.url || '').includes('/app/') ? 1 : 0;
    if (a.active !== b.active) return a.active ? -1 : 1;
    return bApp - aApp;
  });

  const primaryTab = sorted[0];
  let geminiLoggedIn = false;
  const activeConversationUrl = primaryTab.url || 'https://gemini.google.com/app';

  if (typeof primaryTab.id === 'number') {
    let state = await sendTabMessageAsync(primaryTab.id, { type: 'ext:check_state' });
    if (!state && primaryTab.status === 'complete') {
      try {
        await ensureGeminiScriptInjected(primaryTab.id);
        state = await sendTabMessageAsync(primaryTab.id, { type: 'ext:check_state' });
      } catch {
        // Tab may still be loading or restricted
      }
    }
    if (state && typeof state.loggedIn === 'boolean') {
      geminiLoggedIn = state.loggedIn;
    } else {
      // If tab is already on /app/<id> and not redirected to Sign-In, assume logged in until verified
      geminiLoggedIn = (primaryTab.url || '').includes('gemini.google.com/app');
    }
  }

  return {
    geminiTabOpen: true,
    geminiLoggedIn,
    activeConversationUrl
  };
}

async function buildAndPushState(eventType = 'bridge:state_update') {
  const info = await inspectGeminiTabs();
  const state = await saveBridgeState({
    connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
    geminiTabOpen: info.geminiTabOpen,
    geminiLoggedIn: info.geminiLoggedIn,
    activeConversationUrl: info.activeConversationUrl
  });

  sendWsJson({
    type: eventType,
    version: EXTENSION_VERSION,
    geminiTabOpen: state.geminiTabOpen,
    geminiLoggedIn: state.geminiLoggedIn,
    activeConversationUrl: state.activeConversationUrl || undefined,
    lastError: state.lastError || ''
  });
  return state;
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  let current = null;
  try {
    current = await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
  if (current && current.status === 'complete') {
    await sleep(450);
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
  const targetUrl = conversationUrl && conversationUrl.startsWith('https://gemini.google.com/')
    ? conversationUrl
    : 'https://gemini.google.com/app';

  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  if (tabs.length > 0) {
    // Prefer matching exact conversation URL if provided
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
    if (waitTimeoutMs <= 0) {
      return targetTab;
    }
    const settled = await waitForTabComplete(targetTab.id, waitTimeoutMs);
    return settled || targetTab;
  }

  const created = await chrome.tabs.create({
    url: targetUrl,
    active: focusTab
  });
  if (focusTab && typeof created.windowId === 'number') {
    await chrome.windows.update(created.windowId, { focused: true });
  }
  if (waitTimeoutMs <= 0) {
    return created;
  }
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

async function fetchImageAsBase64(imgUrl) {
  const response = await fetch(imgUrl, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching image ${imgUrl}`);
  }
  const contentType = response.headers.get('content-type') || 'image/png';
  const mimeType = contentType.split(';')[0].trim() || 'image/png';
  const buffer = await response.arrayBuffer();
  return {
    mimeType,
    dataBase64: arrayBufferToBase64(buffer)
  };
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
  await appendActivity(`Running Step ${stepNumber || '?'} (${expectImage ? 'image' : 'text'})`);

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
    await appendActivity(`Error: ${msg}`, 'error');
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
    const tabUrl = (tab && tab.url) || conversationUrl || 'https://gemini.google.com/app';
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

async function handleOpenFlowCommand(cmd) {
  const { requestId, prompt } = cmd;
  const targetFlowUrl = 'https://labs.google/fx/tools/flow';
  try {
    const flowTabs = await chrome.tabs.query({ url: 'https://labs.google/*' });
    let tab = flowTabs.find((t) => (t.url || '').includes('/tools/flow')) || flowTabs[0];

    if (tab && typeof tab.id === 'number') {
      const updateProps = { active: true };
      if (!(tab.url || '').includes('/tools/flow')) {
        updateProps.url = targetFlowUrl;
      }
      await chrome.tabs.update(tab.id, updateProps);
      if (typeof tab.windowId === 'number') {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      tab = await waitForTabComplete(tab.id, 4500);
    } else {
      tab = await chrome.tabs.create({ url: targetFlowUrl, active: true });
      if (typeof tab.windowId === 'number') {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      tab = await waitForTabComplete(tab.id, 5000);
    }

    let injectedPrompt = false;
    if (tab && typeof tab.id === 'number' && prompt) {
      const ping = await ensureFlowScriptInjected(tab.id);
      if (ping && ping.ok) {
        const res = await sendTabMessageAsync(tab.id, {
          type: 'ext:inject_flow_prompt',
          prompt
        });
        injectedPrompt = Boolean(res && res.injected);
      }
    }

    await appendActivity(`Opened Google Flow (injected=${injectedPrompt})`);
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

async function handleServerMessage(rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'connected') {
    // Ignore welcome frame cleanly
    return;
  }

  if (msg.type === 'server:ping') {
    await buildAndPushState('bridge:pong');
    return;
  }

  if (msg.type === 'server:send_prompt') {
    await handleSendPromptCommand(msg);
    return;
  }

  if (msg.type === 'server:open_gemini') {
    await handleOpenGeminiCommand(msg);
    return;
  }

  if (msg.type === 'server:open_flow') {
    await handleOpenFlowCommand(msg);
  }
}

async function resolveConnectEndpoint() {
  const settings = await getSettings();
  const configured = settings.wsUrl;
  if (configured !== DEFAULT_WS_URL && configured !== FALLBACK_WS_URL) {
    return configured;
  }

  // Probe HTTP health on 127.0.0.1:3210 and localhost:3210 for seamless compatibility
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
      // Probe failed, try next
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

  // Alarm guarantees wakeup >= 0.5 min even if Service Worker suspends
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
      // Ignore close error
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
            // Ignore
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
          await appendActivity(`Connected to ${endpoint}`);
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
          lastError: `WebSocket connection failed (${endpoint})`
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

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab && typeof tab.url === 'string' && tab.url.startsWith('https://gemini.google.com/')) {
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
        lastError: 'Gemini tab was closed during active generation'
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
      const imagesBase64 = [];

      if (Array.isArray(message.inlineImages)) {
        for (const img of message.inlineImages) {
          if (img && img.dataBase64) {
            imagesBase64.push({
              mimeType: img.mimeType || 'image/png',
              dataBase64: img.dataBase64
            });
          }
        }
      }

      if (Array.isArray(message.imageUrls)) {
        for (const imgUrl of message.imageUrls) {
          try {
            const downloaded = await fetchImageAsBase64(imgUrl);
            imagesBase64.push(downloaded);
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            await appendActivity(`Image fetch warning: ${errMsg}`, 'warn');
          }
        }
      }

      await saveBridgeState({
        busy: false,
        activeRequestId: '',
        activeConversationUrl: message.conversationUrl || '',
        lastError: ''
      });
      await appendActivity(`Turn complete (${imagesBase64.length} image(s))`);

      await ensureWebSocketConnected();
      sendWsJson({
        type: 'bridge:turn_complete',
        requestId: message.requestId,
        markdown: message.markdown || '',
        conversationUrl: message.conversationUrl || '',
        imagesBase64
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
      await appendActivity(`Turn error: ${errText}`, 'error');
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
      await handleOpenFlowCommand({ requestId: `popup-${Date.now()}`, prompt: '' });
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
      const existing = await chrome.tabs.query({ url: [`http://127.0.0.1:3210/*`, `http://localhost:3210/*`] });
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
