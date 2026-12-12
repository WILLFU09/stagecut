(() => {
  'use strict';

  const SCRIPT_VERSION = '2.3.3';
  if (globalThis.__stagecutFlowMusicScriptVersion === SCRIPT_VERSION) {
    return;
  }
  if (typeof globalThis.__stagecutFlowMusicCleanup === 'function') {
    try {
      globalThis.__stagecutFlowMusicCleanup();
    } catch {
      // Ignore cleanup errors from older injected listener
    }
  }
  globalThis.__stagecutFlowMusicScriptVersion = SCRIPT_VERSION;
  let passiveObserver = null;

  const INPUT_SELECTORS = [
    'textarea[placeholder*="music" i]',
    'textarea[placeholder*="song" i]',
    'textarea[placeholder*="sound" i]',
    'textarea[placeholder*="describe" i]',
    'textarea[placeholder*="prompt" i]',
    'textarea[placeholder*="tell" i]',
    'textarea',
    'div[role="textbox"][contenteditable="true"]',
    'input[type="text"][placeholder*="music" i]',
    'input[type="text"][placeholder*="describe" i]'
  ];

  let activeMusicJobCount = 0;
  const seenPassiveAudioUrls = new Set();
  let passiveBaselineReady = false;
  let activeSlotLease = null;

  function sleep(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  function safeSendRuntimeMessage(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore invalidated extension context
    }
  }

  function isElementVisible(el, minW = 24, minH = 16) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= minW && rect.height >= minH;
  }

  function findMusicInput() {
    for (const selector of INPUT_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      for (const el of nodes) {
        if (isElementVisible(el, 80, 22) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
          return el;
        }
      }
    }
    return null;
  }

  function hasSignInPrompt() {
    const buttons = document.querySelectorAll('button, a');
    for (const el of buttons) {
      if (!isElementVisible(el, 32, 16)) continue;
      const txt = (el.textContent || '').trim();
      if (/^(sign\s*in|log\s*in|continue\s*with\s*google|get\s*started|登录)$/i.test(txt) && !findMusicInput()) {
        return true;
      }
    }
    return false;
  }

  function checkFlowMusicState() {
    const input = findMusicInput();
    const signInVisible = hasSignInPrompt();
    return {
      ok: true,
      page: 'flow_music',
      scriptVersion: SCRIPT_VERSION,
      ready: Boolean(input) || !signInVisible,
      hasInput: Boolean(input),
      signInVisible,
      url: location.href
    };
  }

  async function waitForMusicInput(timeoutMs = 7500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = findMusicInput();
      if (found) return found;
      await sleep(250);
    }
    return null;
  }

  function setNativeInputValue(el, value) {
    const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  async function submitMusicPrompt(inputEl, fullText) {
    inputEl.scrollIntoView({ block: 'center', behavior: 'instant' });
    inputEl.focus();
    await sleep(80);

    const cleanText = String(fullText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
      setNativeInputValue(inputEl, cleanText);
      inputEl.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          data: cleanText
        })
      );
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      if (typeof inputEl.replaceChildren === 'function') {
        inputEl.replaceChildren();
      } else {
        inputEl.textContent = '';
      }

      if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
        try {
          const dt = new DataTransfer();
          dt.setData('text/plain', cleanText);
          inputEl.dispatchEvent(
            new ClipboardEvent('paste', {
              clipboardData: dt,
              bubbles: true,
              cancelable: true
            })
          );
          await sleep(80);
        } catch {
          // Fall through to structured paragraph DOM write
        }
      }

      const expectedNorm = cleanText.replace(/\s+/g, ' ').trim();
      const actualNorm = (inputEl.innerText || inputEl.textContent || '').replace(/\s+/g, ' ').trim();
      const pasteOk = expectedNorm.length === 0 || actualNorm === expectedNorm;

      if (!pasteOk) {
        if (typeof inputEl.replaceChildren === 'function') {
          inputEl.replaceChildren();
        } else {
          inputEl.textContent = '';
        }
        for (const line of cleanText.split('\n')) {
          const p = document.createElement('p');
          if (line.length > 0) {
            p.appendChild(document.createTextNode(line));
          } else {
            p.appendChild(document.createElement('br'));
          }
          inputEl.appendChild(p);
        }
        inputEl.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertFromPaste',
            data: cleanText
          })
        );
      }
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    await sleep(200);
    const scope = inputEl.closest('form') || inputEl.parentElement?.parentElement || document;
    const buttons = Array.from(scope.querySelectorAll('button')).filter(
      (b) => isElementVisible(b, 22, 22) && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
    );
    const sendBtn = buttons.find((b) => {
      const label = `${b.textContent || ''} ${b.getAttribute('aria-label') || ''} ${b.getAttribute('type') || ''}`.trim();
      return /\b(create|generate|send|submit|make|produce|play_arrow|arrow|生成|创作|发送)\b/i.test(label);
    });
    if (sendBtn) {
      sendBtn.click();
      return true;
    }

    inputEl.focus();
    inputEl.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        shiftKey: false,
        bubbles: true,
        cancelable: true
      })
    );
    return true;
  }

  function collectPageAudioTracks() {
    const seen = new Set();
    const out = [];

    const audios = Array.from(document.querySelectorAll('audio'));
    for (const audio of audios) {
      let src = audio.currentSrc || audio.src || '';
      if (!src) {
        const sourceEl = audio.querySelector('source[src]');
        if (sourceEl) src = sourceEl.getAttribute('src') || '';
      }
      if (!src || /^(chrome-extension:|about:)/i.test(src) || seen.has(src)) continue;
      seen.add(src);
      const card = audio.closest('article, li, [class*="track" i], [class*="song" i], [class*="card" i]');
      const titleEl = card ? card.querySelector('h1, h2, h3, h4, [class*="title" i]') : null;
      out.push({
        src,
        title: titleEl ? (titleEl.textContent || '').trim().slice(0, 60) : undefined,
        durationSec:
          Number.isFinite(audio.duration) && audio.duration > 0
            ? Math.round(audio.duration * 10) / 10
            : undefined
      });
    }

    const downloadLinks = Array.from(
      document.querySelectorAll('a[download], a[href$=".mp3"], a[href$=".wav"], a[href*=".mp3?"], a[href*=".wav?"]')
    );
    for (const link of downloadLinks) {
      const href = link.href || link.getAttribute('href') || '';
      if (!href || /^(chrome-extension:|about:|javascript:)/i.test(href) || seen.has(href)) continue;
      seen.add(href);
      out.push({
        src: href,
        title: (link.getAttribute('download') || link.textContent || '').trim().slice(0, 60) || undefined
      });
    }

    return out;
  }

  async function readLocalAudioAsBase64(url) {
    if (url.startsWith('data:')) {
      const m = url.match(/^data:([^;]+);base64,(.+)$/);
      if (m) return { mimeType: m[1] || 'audio/mpeg', dataBase64: m[2] };
    }
    if (url.startsWith('blob:')) {
      const res = await fetch(url);
      const blob = await res.blob();
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('FileReader failed on audio blob'));
        reader.readAsDataURL(blob);
      });
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (m) return { mimeType: m[1] || blob.type || 'audio/mpeg', dataBase64: m[2] };
    }
    return null;
  }

  async function packageTrackItems(items, limit = 4) {
    const inlineTracks = [];
    const trackUrls = [];
    for (const item of items.slice(0, limit)) {
      seenPassiveAudioUrls.add(item.src);
      if (item.src.startsWith('blob:') || item.src.startsWith('data:')) {
        try {
          const decoded = await readLocalAudioAsBase64(item.src);
          if (decoded) {
            inlineTracks.push({
              ...decoded,
              title: item.title,
              durationSec: item.durationSec
            });
            continue;
          }
        } catch {
          // ignore local blob read error
        }
      }
      trackUrls.push({
        url: item.src,
        title: item.title,
        durationSec: item.durationSec
      });
    }
    return { inlineTracks, trackUrls };
  }

  async function executeFlowMusicTurn(params) {
    const { requestId, prompt, lyrics, durationSec } = params;
    activeMusicJobCount += 1;
    try {
      const baselineSrcs = new Set(collectPageAudioTracks().map((t) => t.src));
      const inputEl = await waitForMusicInput(7500);
      if (!inputEl) {
        if (hasSignInPrompt()) {
          safeSendRuntimeMessage({
            type: 'ext:flow_music_done',
            requestId,
            ok: false,
            error: 'FLOW_MUSIC_NOT_READY'
          });
          return;
        }
        safeSendRuntimeMessage({
          type: 'ext:flow_music_done',
          requestId,
          ok: true,
          openedOnly: true,
          tabUrl: location.href,
          inlineTracks: [],
          trackUrls: [],
          message: '已打开 www.flowmusic.app，请在页面进入创作模式后生成配乐（音轨将自动回传）。'
        });
        return;
      }

      const combinedPrompt = [
        String(prompt || '').trim(),
        durationSec ? `(Target duration: ~${durationSec}s)` : '',
        lyrics ? `\nLyrics / Cues:\n${lyrics}` : ''
      ]
        .filter(Boolean)
        .join(' ');

      await submitMusicPrompt(inputEl, combinedPrompt);

      const startedAt = Date.now();
      const maxWaitMs = 155000;
      let lastProgressAt = 0;

      while (Date.now() - startedAt < maxWaitMs) {
        await sleep(800);
        const now = Date.now();
        const freshTracks = collectPageAudioTracks().filter((t) => !baselineSrcs.has(t.src));

        if (freshTracks.length > 0) {
          await sleep(1600);
          const settled = collectPageAudioTracks().filter((t) => !baselineSrcs.has(t.src));
          const packed = await packageTrackItems(settled, 4);
          safeSendRuntimeMessage({
            type: 'ext:flow_music_done',
            requestId,
            ok: true,
            tabUrl: location.href,
            ...packed,
            message: `Flow Music 已生成 ${settled.length} 条候选配乐并回传至 StageCut`
          });
          return;
        }

        if (now - lastProgressAt >= 3500) {
          lastProgressAt = now;
          const elapsed = Math.round((now - startedAt) / 1000);
          safeSendRuntimeMessage({
            type: 'ext:job_progress',
            requestId,
            statusText: `Flow Music 正在编曲与混音（已耗时 ${elapsed}s）…`
          });
        }
      }

      safeSendRuntimeMessage({
        type: 'ext:flow_music_done',
        requestId,
        ok: true,
        openedOnly: true,
        tabUrl: location.href,
        inlineTracks: [],
        trackUrls: [],
        message: '配乐提示词已发送至 Flow Music，合成完毕后将自动回传或可点「吸取页面音轨」。'
      });
    } catch (err) {
      safeSendRuntimeMessage({
        type: 'ext:flow_music_done',
        requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      activeMusicJobCount = Math.max(0, activeMusicJobCount - 1);
    }
  }

  async function pullCurrentMusicAssets() {
    const tracks = collectPageAudioTracks();
    const packed = await packageTrackItems(tracks, 4);
    return {
      ok: true,
      connector: 'flow_music',
      tabUrl: location.href,
      ...packed,
      message:
        tracks.length > 0
          ? `已从 Flow Music 吸取 ${Math.min(tracks.length, 4)} 条音轨`
          : '当前 Flow Music 页面尚未检测到可导出的生成音轨'
    };
  }

  function installPassiveMusicSniffer() {
    setTimeout(() => {
      for (const item of collectPageAudioTracks()) {
        seenPassiveAudioUrls.add(item.src);
      }
      passiveBaselineReady = true;
    }, 4000);

    let debounceTimer = null;
    passiveObserver = new MutationObserver(() => {
      if (!passiveBaselineReady || activeMusicJobCount > 0) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (activeMusicJobCount > 0) return;
        void (async () => {
          const fresh = collectPageAudioTracks().filter((t) => !seenPassiveAudioUrls.has(t.src));
          if (fresh.length === 0) return;
          const packed = await packageTrackItems(fresh, 3);
          safeSendRuntimeMessage({
            type: 'ext:passive_media',
            connector: 'flow_music',
            leaseId: (activeSlotLease && activeSlotLease.leaseId) || '',
            tabUrl: location.href,
            ...packed
          });
        })();
      }, 2200);
    });

    if (document.body) {
      passiveObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href'] });
    }
  }

  installPassiveMusicSniffer();

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'ext:active_slot_update') {
      activeSlotLease = message.lease || null;
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'ext:ping' || message.type === 'ext:check_state') {
      sendResponse(checkFlowMusicState());
      return false;
    }

    if (message.type === 'ext:flow_music_generate') {
      sendResponse({ accepted: true, requestId: message.requestId });
      void executeFlowMusicTurn(message);
      return false;
    }

    if (message.type === 'ext:pull_assets') {
      void (async () => {
        try {
          sendResponse(await pullCurrentMusicAssets());
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      })();
      return true;
    }

    return false;
  }

  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  globalThis.__stagecutFlowMusicCleanup = () => {
    if (passiveObserver) {
      passiveObserver.disconnect();
      passiveObserver = null;
    }
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {
      // Ignore if context invalidated
    }
  };
})();
