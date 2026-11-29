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
  const activity = (payload && Array.isArray(payload.activity)) ? payload.activity : null;

  const badge = $('overall-badge');
  const wsDot = $('ws-dot');
  const wsStatusText = $('ws-status-text');
  const wsEndpointText = $('ws-endpoint-text');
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

  if (connected) {
    wsDot.className = busy ? 'dot dot--busy' : 'dot dot--ok';
    wsStatusText.textContent = busy ? '执行同步中' : '已连接 StageCut';
  } else {
    wsDot.className = 'dot dot--offline';
    wsStatusText.textContent = '等待 StageCut 启动';
  }
  wsEndpointText.textContent = formatEndpointDisplay(state.activeEndpoint || settings.wsUrl || DEFAULT_WS_127);

  if (!geminiOpen) {
    geminiDot.className = 'dot dot--offline';
    geminiStatusText.textContent = '未打开标签页';
    geminiLoginText.textContent = '发指令时自动后台打开';
  } else if (geminiLoggedIn) {
    geminiDot.className = 'dot dot--ok';
    geminiStatusText.textContent = '已就绪（已登录）';
    geminiLoginText.textContent = '可自动发图与流式回传';
  } else {
    geminiDot.className = 'dot dot--warn';
    geminiStatusText.textContent = '需要登录 Google';
    geminiLoginText.textContent = '点击下方按钮完成登录';
  }

  if (connected && busy) {
    badge.className = 'status-pill status-pill--busy';
    badge.textContent = '运行中';
  } else if (connected && (!geminiOpen || geminiLoggedIn)) {
    badge.className = 'status-pill status-pill--ready';
    badge.textContent = '已就绪';
  } else if (connected && geminiOpen && !geminiLoggedIn) {
    badge.className = 'status-pill status-pill--warn';
    badge.textContent = '待登录';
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
        msgSpan.className = item.level === 'error' ? 'activity-item__msg activity-item__msg--error' : 'activity-item__msg';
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

async function refreshStatus() {
  try {
    const res = await sendRuntime({ type: 'popup:get_status' });
    if (res && res.ok) {
      renderStatus(res);
    }
  } catch (err) {
    setToast(err instanceof Error ? err.message : '读取状态失败');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void refreshStatus();

  const pollId = setInterval(() => {
    void refreshStatus();
  }, 2000);
  window.addEventListener('unload', () => {
    clearInterval(pollId);
  });

  $('btn-open-stagecut').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_stagecut' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 StageCut');
      }
    })();
  });

  $('btn-open-gemini').addEventListener('click', () => {
    void (async () => {
      try {
        const res = await sendRuntime({ type: 'popup:open_gemini' });
        if (res && res.state) renderStatus(res);
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Gemini');
      }
    })();
  });

  $('btn-open-flow').addEventListener('click', () => {
    void (async () => {
      try {
        await sendRuntime({ type: 'popup:open_flow' });
        window.close();
      } catch (err) {
        setToast(err instanceof Error ? err.message : '无法打开 Google Flow');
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
        if (res && res.ok) {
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
        if (res && res.ok) {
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
