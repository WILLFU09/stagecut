(() => {
  'use strict';

  if (globalThis.__stagecutFlowContentInstalled) {
    return;
  }
  globalThis.__stagecutFlowContentInstalled = true;

  const INPUT_SELECTORS = [
    'textarea[placeholder*="prompt" i]',
    'textarea[aria-label*="prompt" i]',
    'textarea',
    'div[role="textbox"][contenteditable="true"]',
    'div[contenteditable="true"]'
  ];

  function sleep(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 40 && rect.height >= 20;
  }

  function findFlowPromptInput() {
    for (const selector of INPUT_SELECTORS) {
      const candidates = document.querySelectorAll(selector);
      for (const el of candidates) {
        if (isElementVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
          return el;
        }
      }
    }
    return null;
  }

  async function waitForFlowInput(timeoutMs = 5500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = findFlowPromptInput();
      if (found) return found;
      await sleep(250);
    }
    return null;
  }

  function setNativeTextareaValue(el, value) {
    const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  async function injectPromptIntoFlow(promptText) {
    const text = typeof promptText === 'string' ? promptText.trim() : '';
    if (!text) {
      return { ok: true, injected: false, reason: 'EMPTY_PROMPT' };
    }

    const inputEl = await waitForFlowInput(5500);
    if (!inputEl) {
      return { ok: true, injected: false, reason: 'INPUT_NOT_FOUND' };
    }

    try {
      inputEl.scrollIntoView({ block: 'center', behavior: 'instant' });
      inputEl.focus();
      await sleep(80);

      if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
        setNativeTextareaValue(inputEl, text);
        inputEl.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text
        }));
        inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, injected: inputEl.value.trim().length > 0 };
      }

      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      const inserted = document.execCommand('insertText', false, text);
      if (!inserted || !inputEl.textContent || inputEl.textContent.trim().length === 0) {
        inputEl.textContent = text;
        inputEl.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text
        }));
      }
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, injected: (inputEl.textContent || '').trim().length > 0 };
    } catch (err) {
      return {
        ok: true,
        injected: false,
        reason: err instanceof Error ? err.message : String(err)
      };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') {
      return false;
    }

    if (message.type === 'ext:ping') {
      sendResponse({ ok: true, page: 'flow', url: location.href });
      return false;
    }

    if (message.type === 'ext:inject_flow_prompt') {
      void (async () => {
        const result = await injectPromptIntoFlow(message.prompt || '');
        sendResponse(result);
      })();
      return true;
    }

    return false;
  });
})();
