'use strict';

const DEFAULT_WS_127 = 'ws://127.0.0.1:3210/ws?role=gemini-bridge';
const DEFAULT_WS_LOCALHOST = 'ws://localhost:3210/ws?role=gemini-bridge';

function $(id) {
  return document.getElementById(id);
}

function sendRuntime(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

function setToast(text) {
  const el = $('toast-line');
  if (!el) return;
  el.textContent = text || '';
}

function formatEndpointDisplay(wsUrl) {
  try {
    const u = new URL(wsUrl);
    return u.host;
  } catch {
    return wsUrl || '127.0.0.1:3210';
  }
}

function formatShortTime(iso) {
  try {
    const d = new Date(iso);
    return d.toTimeString().slice(0, 8);
  } catch {
    return '';
  }
}

function renderStatus(payload) {
  const state = (payload && payload.state) || {};
  const settings = (payload && payload.settings) || {};
  const activity = payload && Array.isArray(payload.activity) ? payload.activity : null;

  const badge = $('overall-badge');
  const wsDot = $('ws-dot');
  const wsStatusText = $('ws-status-text');
  const wsEndpointText = $('ws-endpoint-text');

  const flowDot = $('flow-dot');
  const flowStatusText = $('flow-status-text');
  const flowMetaText = $('flow-meta-text');

  const musicDot = $('music-dot');
  const musicStatusText = $('music-status-text');
  const musicMetaText = $('music-meta-text');

  const geminiDot = $('gemini-dot');
  const geminiStatusText = $('gemini-status-text');
  const geminiLoginText = $('gemini-login-text');

  const errorBanner = $('error-banner');
  const errorText = $('error-text');
  const convBanner = $('conv-banner');
  const convUrlText = $('conv-url-text');
  const wsUrlInput = $('ws-url-input');

  const connected = Boolean(state.connected);
  const busy = Boolean(state.busy);
  const geminiOpen = Boolean(state.geminiTabOpen);
  const geminiLoggedIn = Boolean(state.geminiLoggedIn);
  const flowOpen = Boolean(state.flowTabOpen);
  const flowReady = Boolean(state.flowReady);
  const musicOpen = Boolean(state.flowMusicTabOpen);
  const musicReady = Boolean(state.flowMusicReady);
  const colabOpen = Boolean(state.colabTabOpen);
  const colabRuntime = state.colabRuntimeState || 'idle';

  if (connected) {
    wsDot.className = busy ? 'dot dot--busy' : 'dot dot--ok';
    wsStatusText.textContent = busy ? '执行任务中' : '已联机';
  } else {
    wsDot.className = 'dot dot--offline';
    wsStatusText.textContent = '等待导演台启动';
  }
  wsEndpointText.textContent = formatEndpointDisplay(state.activeEndpoint || settings.wsUrl || DEFAULT_WS_127);

  if (flowOpen) {
    flowDot.className = flowReady ? 'dot dot--ok' : 'dot dot--warn';
    flowStatusText.textContent = flowReady ? '已就绪' : '待登录';
    flowMetaText.textContent = 'flow.google.com';
  } else {
    flowDot.className = 'dot dot--offline';
    flowStatusText.textContent = '按需自动打开';
    flowMetaText.textContent = 'flow.google.com';
  }

  if (musicOpen) {
    musicDot.className = musicReady ? 'dot dot--ok' : 'dot dot--warn';
    musicStatusText.textContent = musicReady ? '已就绪' : '待进入创作台';
    musicMetaText.textContent = 'www.flowmusic.app';
  } else {
    musicDot.className = 'dot dot--offline';
    musicStatusText.textContent = '按需自动打开';
    musicMetaText.textContent = 'www.flowmusic.app';
  }

  if (!geminiOpen) {
    geminiDot.className = colabOpen ? 'dot dot--ok' : 'dot dot--offline';
    geminiStatusText.textContent = 'Gemini 待机';
  } else if (geminiLoggedIn) {
    geminiDot.className = 'dot dot--ok';
    geminiStatusText.textContent = 'Gemini 已登录';
  } else {
    geminiDot.className = 'dot dot--warn';
    geminiStatusText.textContent = 'Gemini 待登录';
  }
  geminiLoginText.textContent = colabOpen
    ? `Colab: ${colabRuntime === 'running' ? '算力运行中' : '已打开'}`
    : 'Colab: 按需打开';

  if (connected && busy) {
    badge.className = 'status-pill status-pill--busy';
    badge.textContent = '同步中';
  } else if (connected) {
    badge.className = 'status-pill status-pill--ready';
    const readyCount = [flowReady, musicReady, geminiLoggedIn, state.colabReady].filter(Boolean).length;
    badge.textContent = '已联机 · ' + readyCount + '/4 就绪';
  } else {
    badge.className = 'status-pill status-pill--offline';
    badge.textContent = '未连接';
  }

  if (state.lastError) {
    errorBanner.hidden = false;
    errorText.textContent = state.lastError;
  } else {
    errorBanner.hidden = true;
    errorText.textContent = '';
  }

  if (state.activeConversationUrl) {
    convBanner.hidden = false;
    convUrlText.textContent = state.activeConversationUrl;
  } else {
    convBanner.hidden = true;
    convUrlText.textContent = '';
  }

  if (wsUrlInput && document.activeElement !== wsUrlInput && settings.wsUrl) {
    wsUrlInput.value = settings.wsUrl;
  }

  if (activity) {
    const list = $('activity-list');
    list.innerHTML = '';
    if (activity.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'activity-empty';
      emptyLi.textContent = '暂无同步记录';
      list.appendChild(emptyLi);
    } else {
      for (const item of activity.slice(0, 5)) {
        const li = document.createElement('li');
        li.className = 'activity-item';

        const msgSpan = document.createElement('span');
        msgSpan.className =
          item.level === 'error'
            ? 'activity-item__msg activity-item__msg--error'
            : 'activity-item__msg';
        msgSpan.textContent = item.text || '';
        msgSpan.title = item.text || '';

        const timeSpan = document.createElement('span');
        timeSpan.className = 'activity-item__time mono';
        timeSpan.textContent = formatShortTime(item.time);

        li.appendChild(msgSpan);
        li.appendChild(timeSpan);
        list.appendChild(li);
      }
    }
  }
}

function showLibraries(studios, activeRoot) {
  if (!Array.isArray(studios)) return;
  const select = $('studio-library');
  const show = studios.length > 1 || (studios.length === 1 && studios[0].dataRoot !== activeRoot);
  select.hidden = !show;
  $('studio-library-label').hidden = !show;
  if (document.activeElement === select) return;
  select.replaceChildren(new Option('选择工作台…', ''));
  for (const item of studios) select.add(new Option(item.projectsRoot + ' · ' + new URL(item.origin).port, item.dataRoot));
  select.value = activeRoot || '';
}

async function refreshStatus() {
  try {
    const res = await sendRuntime({ type: 'popup:get_status' });
    if (res && res.ok) {
      renderStatus(res);
      showLibraries(res.studios, res.activeRoot);
    }
  } catch (err) {
    setToast(err instanceof Error ? err.message : '读取状态失败');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void refreshStatus();
  void sendRuntime({ type: 'popup:list_studios' }).then(result => showLibraries(result?.studios, result?.activeRoot));
  $('studio-library').addEventListener('change', async event => {
    if (!event.target.value) return;
    const result = await sendRuntime({ type: 'popup:reconnect', dataRoot: event.target.value });
    setToast(result?.ok ? '已连接所选剧集库' : result?.error || '连接失败');
    await refreshStatus();
  });

  const pollId = setInterval(() => {
    void refreshStatus();
  }, 2000);
  window.addEventListener('unload', () => {
    clearInterval(pollId);
  });

  $('btn-open-stagecut').addEventListener('click', () => {
    void (async () => {
      try {
        const result = await sendRuntime({ type: 'popup:open_stagecut' });
        if (!result?.ok) throw new Error(result?.error || '工作台未连接');
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 StageCut');
      }
    })();
  });

  $('btn-open-flow').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_connector', connector: 'flow' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Google Flow');
      }
    })();
  });

  $('btn-open-music').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_connector', connector: 'flow_music' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Flow Music');
      }
    })();
  });

  $('btn-open-gemini').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_gemini' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Gemini');
      }
    })();
  });

  $('btn-open-colab').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_connector', connector: 'colab' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Google Colab');
      }
    })();
  });

  $('btn-reconnect').addEventListener('click', () => {
    void (async () => {
      const btn = $('btn-reconnect');
      btn.disabled = true;
      btn.textContent = '正在刷新重连…';
      try {
        const res = await sendRuntime({ type: 'popup:reconnect' });
        if (!res?.ok) throw new Error(res?.error || '所选工作台尚未连接');
        if (res) {
          renderStatus(res);
          setToast(res.state && res.state.connected ? '已连上 StageCut' : '重连尝试已发出');
        }
      } catch (err) {
        setToast(err instanceof Error ? err.message : '重连失败');
      } finally {
        btn.disabled = false;
        btn.textContent = '立即刷新并重连';
      }
    })();
  });

  $('btn-preset-127').addEventListener('click', () => {
    $('ws-url-input').value = DEFAULT_WS_127;
    setToast('已填入 127.0.0.1 默认地址，点击保存生效');
  });

  $('btn-preset-localhost').addEventListener('click', () => {
    $('ws-url-input').value = DEFAULT_WS_LOCALHOST;
    setToast('已填入 localhost 地址，点击保存生效');
  });

  $('btn-save-url').addEventListener('click', () => {
    void (async () => {
      const raw = ($('ws-url-input').value || '').trim();
      if (!/^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(raw)) {
        setToast('仅允许连接本地 127.0.0.1 或 localhost');
        return;
      }
      const btn = $('btn-save-url');
      btn.disabled = true;
      try {
        const res = await sendRuntime({ type: 'popup:reconnect', wsUrl: raw });
        if (!res?.ok) throw new Error(res?.error || '所选工作台尚未连接');
        if (res) {
          renderStatus(res);
          setToast(res.state && res.state.connected ? '地址已保存并连接成功' : '已保存，等待 StageCut 响应');
        }
      } catch (err) {
        setToast(err instanceof Error ? err.message : '保存失败');
      } finally {
        btn.disabled = false;
      }
    })();
  });
});
