(() => {
  'use strict';

  const NOTEBOOKLM_SCRIPT_VERSION = '2.5.0';
  if (globalThis.__stagecutNotebookLmVersion === NOTEBOOKLM_SCRIPT_VERSION) {
    return;
  }
  if (typeof globalThis.__stagecutNotebookLmCleanup === 'function') {
    try {
      globalThis.__stagecutNotebookLmCleanup();
    } catch {
      // ignore previous cleanup failure
    }
  }
  globalThis.__stagecutNotebookLmVersion = NOTEBOOKLM_SCRIPT_VERSION;

  const INPUT_SELECTORS = [
    'textarea.query-box-input',
    'textarea[aria-label*="query" i]',
    'textarea[aria-label*="ask" i]',
    'textarea[placeholder*="Start typing" i]',
    'textarea[placeholder*="开始输入"]',
    'textarea[placeholder*="提问"]',
    'textarea[placeholder*="Ask" i]',
    'textarea:not([readonly])',
    '[role="textbox"][contenteditable="true"]'
  ];

  const RESPONSE_SELECTORS = [
    'chat-message .message-text-content',
    'chat-message .to-user-container',
    '.chat-message-pair .to-user-container',
    '[data-test-id*="model-response"]',
    'mat-card.to-user-message-card-content',
    '.to-user-container'
  ];

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isVisible(el, minW = 20, minH = 14) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width >= minW && r.height >= minH;
  }

  function findComposerInput() {
    for (const sel of INPUT_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        if (isVisible(el, 80, 20)) return el;
      }
    }
    return null;
  }

  function hasSignInCta() {
    const nodes = document.querySelectorAll('a[href*="accounts.google.com"], button');
    for (const el of nodes) {
      if (!isVisible(el, 32, 16)) continue;
      const href = el.getAttribute('href') || '';
      if (href.includes('accounts.google.com/ServiceLogin') || href.includes('accounts.google.com/v3/signin')) {
        return true;
      }
      const txt = (el.textContent || '').trim();
      if (/^(sign\s*in|try\s*notebooklm|登录)$/i.test(txt) && !findComposerInput()) {
        return true;
      }
    }
    return false;
  }

  function checkNotebookLmState() {
    const input = findComposerInput();
    const signInVisible = hasSignInCta();
    const inNotebook = /\/notebook\/[a-z0-9_-]+/i.test(location.pathname);
    return {
      ok: true,
      page: 'notebooklm',
      scriptVersion: NOTEBOOKLM_SCRIPT_VERSION,
      ready: Boolean(input) || (inNotebook && !signInVisible),
      inNotebook,
      hasInput: Boolean(input),
      signInVisible,
      url: location.href
    };
  }

  function collectResponseContainers() {
    for (const sel of RESPONSE_SELECTORS) {
      const found = Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el, 40, 14));
      if (found.length > 0) return found;
    }
    return [];
  }

  function extractAnswerAndCitations(container) {
    if (!container) return { markdown: '', citations: [] };
    const citations = [];
    const seenCites = new Set();
    const citeNodes = container.querySelectorAll(
      'button.citation-marker, span.citation-marker, [aria-label*="citation" i], [aria-label*="引用"], sup button, button[class*="citation" i]'
    );
    for (const node of citeNodes) {
      const label = (
        node.getAttribute('aria-label') ||
        node.getAttribute('title') ||
        node.textContent ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (label && !seenCites.has(label)) {
        seenCites.add(label);
        citations.push(label);
      }
    }
    const markdown = (container.innerText || container.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { markdown, citations };
  }

  function setInputText(el, text) {
    el.focus();
    const clean = String(text || '').trim();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(el, clean);
      else el.value = clean;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: clean }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    el.textContent = clean;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: clean }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findSubmitButton(inputEl) {
    const scope = inputEl.closest('form, .query-box, query-box, .chat-input-container') || document;
    const buttons = Array.from(scope.querySelectorAll('button')).filter(
      (b) => isVisible(b, 20, 20) && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
    );
    return (
      buttons.find((b) => {
        const label = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`;
        return /\b(submit|send|arrow_forward|ask|发送|提交)\b/i.test(label);
      }) || null
    );
  }

  function isGenerating() {
    const busy = document.querySelectorAll(
      'mat-progress-spinner, mat-progress-bar, [aria-busy="true"], button[aria-label*="Stop" i], button[aria-label*="停止"]'
    );
    for (const el of busy) {
      if (isVisible(el, 12, 12)) return true;
    }
    return false;
  }

  async function askNotebookLmQuestion(params) {
    const { requestId, question } = params;
    const deadlineWait = Date.now() + 12000;
    let inputEl = findComposerInput();
    while (!inputEl && Date.now() < deadlineWait) {
      await sleep(250);
      inputEl = findComposerInput();
    }
    if (!inputEl) {
      return {
        ok: false,
        requestId,
        error: hasSignInCta()
          ? 'NOTEBOOKLM_NOT_LOGGED_IN: 请先在浏览器登录 notebooklm.google.com 并打开绑定笔记本。'
          : 'NOTEBOOKLM_INPUT_NOT_FOUND: 未在当前 NotebookLM 页面找到提问输入框，请先点进项目对应的笔记本。'
      };
    }

    const baselineNodes = new Set(collectResponseContainers());
    const baselineCount = baselineNodes.size;
    setInputText(inputEl, question);
    await sleep(180);

    const submitBtn = findSubmitButton(inputEl);
    if (submitBtn) {
      submitBtn.click();
    } else {
      inputEl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })
      );
    }

    const startedAt = Date.now();
    const maxWaitMs = 150000;
    let targetEl = null;
    let lastText = '';
    let lastChangedAt = Date.now();

    while (Date.now() - startedAt < maxWaitMs) {
      await sleep(450);
      const all = collectResponseContainers();
      const fresh = all.filter((el) => !baselineNodes.has(el));
      if (fresh.length > 0) {
        targetEl = fresh[fresh.length - 1];
      } else if (all.length > baselineCount) {
        targetEl = all[all.length - 1];
      }
      if (targetEl) {
        const extracted = extractAnswerAndCitations(targetEl);
        if (extracted.markdown && extracted.markdown !== lastText) {
          lastText = extracted.markdown;
          lastChangedAt = Date.now();
        }
        if (lastText && !isGenerating() && Date.now() - lastChangedAt >= 1800) {
          return {
            ok: true,
            requestId,
            markdown: extracted.markdown,
            citations: extracted.citations,
            tabUrl: location.href
          };
        }
      }
    }

    if (targetEl && lastText) {
      const extracted = extractAnswerAndCitations(targetEl);
      return {
        ok: true,
        requestId,
        markdown: extracted.markdown,
        citations: extracted.citations,
        tabUrl: location.href
      };
    }
    return {
      ok: false,
      requestId,
      error: 'NOTEBOOKLM_TIMEOUT: 提问已填入 NotebookLM，请切至该标签页查看结果或手动复制。'
    };
  }

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== 'object') return false;
    if (message.type === 'ext:ping' || message.type === 'ext:check_state') {
      sendResponse(checkNotebookLmState());
      return false;
    }
    if (message.type === 'ext:notebooklm_ask') {
      void askNotebookLmQuestion(message).then(
        (res) => sendResponse(res),
        (err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
      );
      return true;
    }
    if (message.type === 'ext:pull_assets') {
      const containers = collectResponseContainers();
      const latest = containers.length > 0 ? containers[containers.length - 1] : null;
      const extracted = extractAnswerAndCitations(latest);
      sendResponse({
        ok: true,
        connector: 'notebooklm',
        tabUrl: location.href,
        markdown: extracted.markdown,
        citations: extracted.citations,
        inlineImages: [],
        imageUrls: [],
        inlineVideos: [],
        videoUrls: [],
        inlineTracks: [],
        trackUrls: []
      });
      return false;
    }
    return false;
  }

  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  globalThis.__stagecutNotebookLmCleanup = () => {
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {
      // ignore invalidated context
    }
  };
})();
