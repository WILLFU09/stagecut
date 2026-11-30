(() => {
  'use strict';

  const SCRIPT_VERSION = '2.3.3';
  if (globalThis.__stagecutGeminiScriptVersion === SCRIPT_VERSION) {
    return;
  }
  if (typeof globalThis.__stagecutGeminiCleanup === 'function') {
    try {
      globalThis.__stagecutGeminiCleanup();
    } catch {
      // Ignore cleanup errors from older injected listener
    }
  }
  globalThis.__stagecutGeminiScriptVersion = SCRIPT_VERSION;

  const EDITOR_SELECTORS = [
    'rich-textarea div.ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
    'textarea'
  ];

  const SEND_BUTTON_SELECTORS = [
    'button.send-button',
    'button[data-test-id="send-button"]',
    'button[aria-label*="Send message" i]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="发送"]',
    'button[mattooltip*="Send" i]',
    'button[mattooltip*="发送"]'
  ];

  const STOP_BUTTON_SELECTORS = [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="停止"]',
    'button[data-test-id="stop-button"]',
    '.stop-button',
    'button[mattooltip*="Stop" i]',
    'button[mattooltip*="停止"]'
  ];

  let activeRunAbort = null;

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
    return rect.width > 0 && rect.height > 0;
  }

  function findEditor() {
    for (const selector of EDITOR_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      for (const el of nodes) {
        if (isElementVisible(el)) {
          return el;
        }
      }
    }
    return null;
  }

  function hasSignInCta() {
    const links = document.querySelectorAll('a[href*="accounts.google.com"], button, a[role="button"]');
    for (const el of links) {
      if (!isElementVisible(el)) continue;
      const href = el.getAttribute('href') || '';
      if (href.includes('accounts.google.com/ServiceLogin') || href.includes('accounts.google.com/v3/signin')) {
        return true;
      }
      const txt = (el.textContent || '').trim();
      if (/^(sign\s*in|log\s*in|登录|登\s*录)$/i.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function checkLoginState() {
    const editor = findEditor();
    const signInVisible = hasSignInCta();
    const loggedIn = Boolean(editor) || !signInVisible;
    return {
      loggedIn,
      hasEditor: Boolean(editor),
      signInVisible,
      scriptVersion: SCRIPT_VERSION,
      url: location.href
    };
  }

  async function waitForEditorReady(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const editor = findEditor();
      if (editor) {
        return { ok: true, editor };
      }
      if (Date.now() - start > 3500 && hasSignInCta()) {
        return {
          ok: false,
          errorCode: 'GEMINI_NOT_LOGGED_IN',
          error: 'GEMINI_NOT_LOGGED_IN'
        };
      }
      await sleep(220);
    }
    if (hasSignInCta()) {
      return {
        ok: false,
        errorCode: 'GEMINI_NOT_LOGGED_IN',
        error: 'GEMINI_NOT_LOGGED_IN'
      };
    }
    return {
      ok: false,
      errorCode: 'GEMINI_EDITOR_NOT_FOUND',
      error: 'GEMINI_EDITOR_NOT_FOUND: Could not find Gemini prompt input editor.'
    };
  }

  function base64ToFile(att) {
    const raw = String(att && att.dataBase64 ? att.dataBase64 : '').replace(/^data:[^;]+;base64,/, '');
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const mimeType = (att && att.mimeType) || 'image/png';
    const fileName = (att && att.fileName) || 'reference.png';
    return new File([bytes], fileName, { type: mimeType });
  }

  function countAttachmentPreviews() {
    const selectors = [
      'uploader-file-preview',
      '.file-preview-container img',
      '.attachment-preview',
      '[data-test-id*="image-preview"]',
      'input-area-v2 img[src^="blob:"]',
      'rich-textarea ~ div img[src^="blob:"]',
      'mat-chip img',
      '.image-preview-wrapper'
    ];
    let count = 0;
    for (const sel of selectors) {
      count += document.querySelectorAll(sel).length;
    }
    return count;
  }

  async function injectAttachments(editor, attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) {
      return;
    }

    const files = [];
    for (const att of attachments) {
      if (!att || !att.dataBase64) continue;
      files.push(base64ToFile(att));
    }
    if (files.length === 0) return;

    const baselinePreviews = countAttachmentPreviews();

    // Primary: native ClipboardEvent paste onto focused editor
    editor.focus();
    await sleep(80);
    const dt = new DataTransfer();
    for (const file of files) {
      dt.items.add(file);
    }

    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true
    });
    editor.dispatchEvent(pasteEvent);

    await sleep(550);
    let currentPreviews = countAttachmentPreviews();

    // If multi-file paste only attached 1 or 0, try pasting one-by-one or fallback to file input
    if (currentPreviews <= baselinePreviews) {
      const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
      const preferredInput = fileInputs.find((inp) => (inp.accept || '').includes('image')) || fileInputs[0];
      if (preferredInput) {
        try {
          const inputDt = new DataTransfer();
          for (const file of files) {
            inputDt.items.add(file);
          }
          preferredInput.files = inputDt.files;
          preferredInput.dispatchEvent(new Event('input', { bubbles: true }));
          preferredInput.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(650);
          currentPreviews = countAttachmentPreviews();
        } catch {
          // Ignore protected file input errors
        }
      }
    }

    if (currentPreviews <= baselinePreviews && files.length > 1) {
      for (const file of files) {
        const singleDt = new DataTransfer();
        singleDt.items.add(file);
        editor.focus();
        editor.dispatchEvent(new ClipboardEvent('paste', {
          clipboardData: singleDt,
          bubbles: true,
          cancelable: true
        }));
        await sleep(320);
      }
    }

    // Let attachment thumbnail previews settle
    await sleep(950);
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

  function normalizePromptWhitespace(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim();
  }

  function clearEditorContentPreservingImages(editor, hasEmbeddedImage) {
    if (!hasEmbeddedImage) {
      if (typeof editor.replaceChildren === 'function') {
        editor.replaceChildren();
      } else {
        editor.textContent = '';
      }
      return;
    }
    const children = Array.from(editor.childNodes || []);
    for (const child of children) {
      if (child && child.nodeType === 1 && child.querySelector && child.querySelector('img')) {
        continue;
      }
      if (child && child.nodeType === 1 && String(child.tagName).toUpperCase() === 'IMG') {
        continue;
      }
      if (child && typeof child.remove === 'function') {
        child.remove();
      }
    }
  }

  function placeCaretAtNode(node, collapseToEnd) {
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || typeof document.createRange !== 'function') return;
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(Boolean(collapseToEnd));
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      // Ignore selection API limitations
    }
  }

  async function writePromptToEditor(editor, promptText) {
    const text = String(promptText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    editor.focus();
    await sleep(60);

    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      setNativeTextareaValue(editor, text);
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertFromPaste',
        data: text
      }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // Contenteditable / Quill editor: NEVER invoke legacy insertText editing commands with newlines,
    // because Blink emits insertParagraph on `\n` and Gemini intercepts Enter to submit mid-prompt!
    const hasEmbeddedImage = Boolean(editor.querySelector && editor.querySelector('img'));
    clearEditorContentPreservingImages(editor, hasEmbeddedImage);
    if (!hasEmbeddedImage) {
      const seedP = document.createElement('p');
      seedP.appendChild(document.createElement('br'));
      editor.appendChild(seedP);
      placeCaretAtNode(seedP, false);
    } else {
      placeCaretAtNode(editor, true);
    }

    if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        editor.dispatchEvent(new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        }));
        await sleep(90);
      } catch {
        // Fall through to structured paragraph DOM insertion
      }
    }

    const expectedNorm = normalizePromptWhitespace(text);
    const actualNorm = normalizePromptWhitespace(editor.innerText || editor.textContent || '');
    const pasteSucceeded = expectedNorm.length === 0 || actualNorm === expectedNorm;

    if (!pasteSucceeded) {
      clearEditorContentPreservingImages(editor, hasEmbeddedImage);
      const lines = text.split('\n');
      for (const line of lines) {
        const p = document.createElement('p');
        if (line.length > 0) {
          p.appendChild(document.createTextNode(line));
        } else {
          p.appendChild(document.createElement('br'));
        }
        editor.appendChild(p);
      }
      placeCaretAtNode(editor, true);
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertFromPaste',
        data: text
      }));
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(100);
      return;
    }

    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function isButtonEnabled(btn) {
    if (!btn || !isElementVisible(btn)) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('mattooltip') || ''}`;
    if (/stop|停止/i.test(label) || btn.classList.contains('stop-button')) {
      return false;
    }
    return true;
  }

  function findEnabledSendButton() {
    for (const selector of SEND_BUTTON_SELECTORS) {
      const candidates = document.querySelectorAll(selector);
      for (const btn of candidates) {
        if (isButtonEnabled(btn)) {
          return btn;
        }
      }
    }
    return null;
  }

  async function submitPrompt(editor) {
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline) {
      const btn = findEnabledSendButton();
      if (btn) {
        btn.click();
        return true;
      }
      await sleep(150);
    }

    // Fallback: non-shift Enter on editor
    editor.focus();
    const enterDown = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      shiftKey: false,
      bubbles: true,
      cancelable: true
    });
    editor.dispatchEvent(enterDown);
    const enterUp = new KeyboardEvent('keyup', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      shiftKey: false,
      bubbles: true,
      cancelable: true
    });
    editor.dispatchEvent(enterUp);
    return true;
  }

  function isStopIndicatorActive() {
    for (const selector of STOP_BUTTON_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      for (const btn of nodes) {
        if (isElementVisible(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          return true;
        }
      }
    }
    const busyNodes = document.querySelectorAll('mat-progress-bar, [aria-busy="true"]');
    for (const node of busyNodes) {
      if (!isElementVisible(node)) continue;
      if (node.tagName && node.tagName.toLowerCase() === 'mat-progress-bar') {
        return true;
      }
      const insideConversation =
        typeof node.closest === 'function'
          ? Boolean(node.closest('main, [role="main"], model-response, .conversation-container'))
          : true;
      if (insideConversation) {
        return true;
      }
    }
    return false;
  }

  function isThinkingIndicatorActive() {
    const thoughtSelectors = [
      'model-thoughts',
      '[data-test-id*="thought" i]',
      '[class*="thought-process" i]',
      '[class*="thinking-indicator" i]',
      'mat-progress-spinner',
      '.thinking-spinner'
    ];
    for (const selector of thoughtSelectors) {
      const nodes = document.querySelectorAll(selector);
      for (const el of nodes) {
        if (!isElementVisible(el)) continue;
        const txt = (el.textContent || '').trim();
        if (
          selector === 'mat-progress-spinner' ||
          selector === '.thinking-spinner' ||
          /思考中|正在思考|thinking|show\s*thinking/i.test(txt)
        ) {
          if (isStopIndicatorActive()) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function getResponseContainers() {
    const primary = document.querySelectorAll('model-response');
    if (primary.length > 0) return Array.from(primary);
    const roleModel = document.querySelectorAll('[data-message-author-role="model"]');
    if (roleModel.length > 0) return Array.from(roleModel);
    const respContainers = document.querySelectorAll('.response-container');
    if (respContainers.length > 0) return Array.from(respContainers);
    return Array.from(document.querySelectorAll('message-content'));
  }

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName.toLowerCase();
    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'noscript' ||
      tag === 'svg' ||
      tag === 'button' ||
      tag === 'mat-icon' ||
      tag === 'mat-progress-bar' ||
      tag === 'mat-progress-spinner'
    ) {
      return true;
    }
    if (el.getAttribute('aria-hidden') === 'true') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (
      /\b(response-footer|response-actions|action-buttons|feedback-buttons|tts-button|table-footer|export-sheets-button|cdk-visually-hidden|visually-hidden|thumbs)\b/i.test(cls)
    ) {
      return true;
    }
    return false;
  }

  function serializeInline(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.nodeValue || '').replace(/\s+/g, ' ');
    }
    if (node.nodeType !== Node.ELEMENT_NODE || shouldSkipElement(node)) {
      return '';
    }
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'code') {
      return '`' + (node.textContent || '').replace(/`/g, '\\`').trim() + '`';
    }
    let inner = '';
    for (const child of node.childNodes) {
      inner += serializeInline(child);
    }
    const trimmed = inner.trim();
    if (!trimmed) return '';
    if (tag === 'strong' || tag === 'b') return `**${trimmed}**`;
    if (tag === 'em' || tag === 'i') return `*${trimmed}*`;
    if (tag === 'del' || tag === 's') return `~~${trimmed}~~`;
    if (tag === 'a') {
      const href = node.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        return `[${trimmed}](${href})`;
      }
      return trimmed;
    }
    return inner;
  }

  function serializeTable(tableEl) {
    const rows = Array.from(tableEl.querySelectorAll('tr'));
    if (rows.length === 0) return '';
    const matrix = rows.map((tr) => {
      const cells = Array.from(tr.querySelectorAll('th, td'));
      return cells.map((cell) =>
        serializeInline(cell)
          .replace(/\s*\n+\s*/g, ' ')
          .replace(/\|/g, '\\|')
          .trim()
      );
    }).filter((r) => r.length > 0);
    if (matrix.length === 0) return '';

    const colCount = Math.max(...matrix.map((r) => r.length));
    const padRow = (row) => {
      const copy = row.slice();
      while (copy.length < colCount) copy.push('');
      return `| ${copy.join(' | ')} |`;
    };

    const header = padRow(matrix[0]);
    const separator = `| ${Array(colCount).fill('---').join(' | ')} |`;
    const body = matrix.slice(1).map(padRow);
    return `\n\n${[header, separator, ...body].join('\n')}\n\n`;
  }

  function serializeCodeBlock(el) {
    let lang = '';
    const langEl = el.querySelector('.code-block-decoration span, .code-block-header span, [data-test-id="code-language"]');
    if (langEl) {
      lang = (langEl.textContent || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    }
    const codeEl = el.querySelector('pre code') || el.querySelector('pre') || el.querySelector('code');
    if (!lang && codeEl && typeof codeEl.className === 'string') {
      const m = codeEl.className.match(/language-([a-z0-9_-]+)/i);
      if (m) lang = m[1].toLowerCase();
    }
    const codeText = (codeEl ? codeEl.textContent : el.textContent) || '';
    const cleanCode = codeText.replace(/^\n+|\n+$/g, '');
    return `\n\n\`\`\`${lang}\n${cleanCode}\n\`\`\`\n\n`;
  }

  function serializeList(listEl, depth = 0) {
    const ordered = listEl.tagName.toLowerCase() === 'ol';
    const items = Array.from(listEl.children).filter((ch) => ch.tagName && ch.tagName.toLowerCase() === 'li');
    const lines = [];
    const indent = '  '.repeat(depth);
    let idx = 1;
    for (const li of items) {
      let itemInline = '';
      const nestedBlocks = [];
      for (const child of li.childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          const childTag = child.tagName.toLowerCase();
          if (childTag === 'ul' || childTag === 'ol') {
            nestedBlocks.push(serializeList(child, depth + 1));
            continue;
          }
          if (childTag === 'pre' || childTag === 'code-block') {
            nestedBlocks.push(serializeCodeBlock(child).trim());
            continue;
          }
        }
        itemInline += serializeInline(child);
      }
      const prefix = ordered ? `${idx}. ` : '- ';
      lines.push(`${indent}${prefix}${itemInline.replace(/\s+/g, ' ').trim()}`);
      for (const nested of nestedBlocks) {
        if (nested.trim()) lines.push(nested);
      }
      idx += 1;
    }
    return `${depth === 0 ? '\n\n' : '\n'}${lines.join('\n')}${depth === 0 ? '\n\n' : ''}`;
  }

  function serializeNode(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE || shouldSkipElement(node)) {
      return '';
    }
    const tag = node.tagName.toLowerCase();

    if (tag === 'code-block' || (tag === 'div' && node.classList.contains('code-block'))) {
      return serializeCodeBlock(node);
    }
    if (tag === 'pre') {
      return serializeCodeBlock(node);
    }
    if (tag === 'table') {
      return serializeTable(node);
    }
    if (tag === 'ul' || tag === 'ol') {
      return serializeList(node, 0);
    }
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = serializeInline(node).replace(/\s+/g, ' ').trim();
      return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
    }
    if (tag === 'blockquote') {
      let raw = '';
      for (const child of node.childNodes) {
        raw += serializeNode(child);
      }
      const quoted = raw
        .trim()
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      return quoted ? `\n\n${quoted}\n\n` : '';
    }
    if (tag === 'hr') {
      return '\n\n---\n\n';
    }
    if (tag === 'br') {
      return '\n';
    }
    if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i' || tag === 'del' || tag === 's' || tag === 'code' || tag === 'a') {
      return serializeInline(node);
    }

    let content = '';
    for (const child of node.childNodes) {
      content += serializeNode(child);
    }
    if (tag === 'p') {
      const clean = content.trim();
      return clean ? `\n\n${clean}\n\n` : '';
    }
    if (tag === 'div' || tag === 'section' || tag === 'article') {
      const clean = content.trim();
      return clean ? `\n${clean}\n` : '';
    }
    return content;
  }

  function responseNodeToMarkdown(responseEl) {
    if (!responseEl) return '';
    // Prefer inner markdown container if present, while staying inside responseEl
    const bodyEl =
      responseEl.querySelector('message-content .markdown') ||
      responseEl.querySelector('.markdown') ||
      responseEl.querySelector('message-content') ||
      responseEl;

    const raw = serializeNode(bodyEl);
    return raw
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isLikelyGeneratedImage(img, minDim) {
    if (!img || !img.isConnected) return false;
    const src = img.currentSrc || img.src || '';
    if (!src) return false;
    if (/^(chrome-extension:|about:)/i.test(src)) return false;
    if (/\.svg(\?|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src)) return false;
    if (/gstatic\.com\/lamda\/images\/|lh3\.googleusercontent\.com\/a\//i.test(src)) return false;

    const isAllowedScheme =
      /^https:\/\/([a-z0-9-]+\.)?googleusercontent\.com\//i.test(src) ||
      /^blob:/i.test(src) ||
      /^data:image\//i.test(src) ||
      /^https?:\/\//i.test(src);
    if (!isAllowedScheme) return false;

    if (!img.complete) return false;
    const w = Math.max(img.naturalWidth || 0, img.width || 0);
    const h = Math.max(img.naturalHeight || 0, img.height || 0);
    return w >= minDim && h >= minDim;
  }

  function collectResponseImages(responseEl, minDim = 256) {
    if (!responseEl) return [];
    const scope = responseEl.closest('model-response') || responseEl;
    const imgs = Array.from(scope.querySelectorAll('img'));
    const seen = new Set();
    const valid = [];
    for (const img of imgs) {
      if (!isLikelyGeneratedImage(img, minDim)) continue;
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      seen.add(src);
      valid.push({ img, src });
    }
    return valid;
  }

  async function readDataOrBlobAsBase64(url) {
    if (url.startsWith('data:image/')) {
      const m = url.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        return { mimeType: m[1], dataBase64: m[2] };
      }
    }
    if (url.startsWith('blob:')) {
      const res = await fetch(url);
      const blob = await res.blob();
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('FileReader failed on blob URL'));
        reader.readAsDataURL(blob);
      });
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        return { mimeType: m[1] || blob.type || 'image/png', dataBase64: m[2] };
      }
    }
    return null;
  }

  function safeSendRuntimeMessage(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => {
        // Read lastError so MV3 doesn't warn on transient disconnects
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore if context invalidated
    }
  }

  async function executePromptTurn(params) {
    const {
      requestId,
      projectId,
      episodeId,
      stepNumber,
      prompt,
      attachments,
      expectImage
    } = params;

    if (activeRunAbort) {
      activeRunAbort.aborted = true;
    }
    const runToken = { aborted: false };
    activeRunAbort = runToken;

    try {
      const ready = await waitForEditorReady(15000);
      if (runToken.aborted) return;
      if (!ready.ok) {
        safeSendRuntimeMessage({
          type: 'ext:turn_error',
          requestId,
          error: ready.error
        });
        return;
      }

      const editor = ready.editor;
      const baselineSet = new Set(getResponseContainers());

      if (Array.isArray(attachments) && attachments.length > 0) {
        await injectAttachments(editor, attachments);
        if (runToken.aborted) return;
      }

      await writePromptToEditor(editor, prompt);
      if (runToken.aborted) return;

      const idleWaitDeadline = Date.now() + 12000;
      while (isStopIndicatorActive() && Date.now() < idleWaitDeadline) {
        if (runToken.aborted) return;
        await sleep(250);
      }
      if (runToken.aborted) return;

      await submitPrompt(editor);
      if (runToken.aborted) return;

      // Monitor streaming response via MutationObserver + 220ms polling
      let activeResponseEl = null;
      let lastMarkdown = '';
      let lastSignature = '';
      let lastChangedAt = Date.now();
      let lastStreamSentAt = 0;
      let lastHeartbeatSentAt = 0;
      let imageWaitStartedAt = null;
      const turnStartedAt = Date.now();
      const maxTurnDurationMs = expectImage ? 360000 : 300000;

      let mutationDirty = true;
      const observer = new MutationObserver(() => {
        mutationDirty = true;
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });

      try {
        while (!runToken.aborted) {
          if (Date.now() - turnStartedAt > maxTurnDurationMs) {
            throw new Error('GEMINI_TURN_TIMEOUT: Timed out waiting for Gemini Web response.');
          }

          if (!activeResponseEl || !activeResponseEl.isConnected) {
            const containers = getResponseContainers();
            const fresh = containers.filter((el) => !baselineSet.has(el));
            if (fresh.length > 0) {
              activeResponseEl = fresh[fresh.length - 1];
              mutationDirty = true;
            }
          }

          const now = Date.now();
          let currentMarkdown = lastMarkdown;
          let currentImages = [];

          if (activeResponseEl && (mutationDirty || now - lastStreamSentAt >= 200)) {
            mutationDirty = false;
            currentMarkdown = responseNodeToMarkdown(activeResponseEl);
            currentImages = collectResponseImages(activeResponseEl, expectImage ? 256 : 200);
            const sig = `${currentMarkdown}||${currentImages.map((i) => i.src).join('|')}`;
            if (sig !== lastSignature) {
              lastSignature = sig;
              lastChangedAt = now;
            }
            if (currentMarkdown !== lastMarkdown && now - lastStreamSentAt >= 200) {
              lastMarkdown = currentMarkdown;
              lastStreamSentAt = now;
              safeSendRuntimeMessage({
                type: 'ext:stream_delta',
                requestId,
                projectId,
                episodeId,
                stepNumber,
                markdownSoFar: currentMarkdown,
                conversationUrl: location.href
              });
            }
          }

          const generating = isStopIndicatorActive();
          const thinking = isThinkingIndicatorActive();
          if (generating || thinking) {
            lastChangedAt = now;
            imageWaitStartedAt = null;
            if (now - lastHeartbeatSentAt >= 3000) {
              lastHeartbeatSentAt = now;
              safeSendRuntimeMessage({
                type: 'ext:thinking_heartbeat',
                requestId,
                thinking: Boolean(thinking || currentMarkdown.length === 0),
                statusText: thinking
                  ? 'Gemini 正在深度思考…'
                  : 'Gemini 正在流式生成…'
              });
            }
          } else if (activeResponseEl && now - lastChangedAt >= 1400) {
            // Text and images stopped mutating for >= 1400ms and stop button is gone
            const hasContent = currentMarkdown.length > 0 || currentImages.length > 0;
            if (hasContent) {
              if (!expectImage || currentImages.length > 0) {
                break;
              }
              if (imageWaitStartedAt === null) {
                imageWaitStartedAt = now;
              } else if (now - imageWaitStartedAt >= 45000) {
                // Extra 45s wait for expected generated image elapsed
                break;
              }
            }
          }

          await sleep(220);
        }
      } finally {
        observer.disconnect();
      }

      if (runToken.aborted) return;

      const finalMarkdown = activeResponseEl ? responseNodeToMarkdown(activeResponseEl) : lastMarkdown;
      if (finalMarkdown && finalMarkdown !== lastMarkdown) {
        safeSendRuntimeMessage({
          type: 'ext:stream_delta',
          requestId,
          projectId,
          episodeId,
          stepNumber,
          markdownSoFar: finalMarkdown,
          conversationUrl: location.href
        });
      }

      const finalImages = activeResponseEl
        ? collectResponseImages(activeResponseEl, expectImage ? 256 : 200)
        : [];
      const inlineImages = [];
      const imageUrls = [];

      for (const item of finalImages) {
        if (item.src.startsWith('blob:') || item.src.startsWith('data:image/')) {
          try {
            const decoded = await readDataOrBlobAsBase64(item.src);
            if (decoded) {
              inlineImages.push(decoded);
              continue;
            }
          } catch {
            // Fall through if blob cannot be read
          }
        }
        imageUrls.push(item.src);
      }

      safeSendRuntimeMessage({
        type: 'ext:turn_complete',
        requestId,
        markdown: finalMarkdown,
        conversationUrl: location.href,
        imageUrls,
        inlineImages
      });
    } catch (err) {
      if (!runToken.aborted) {
        safeSendRuntimeMessage({
          type: 'ext:turn_error',
          requestId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    } finally {
      if (activeRunAbort === runToken) {
        activeRunAbort = null;
      }
    }
  }

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== 'object') {
      return false;
    }

    if (message.type === 'ext:ping') {
      sendResponse({ ok: true, page: 'gemini', ...checkLoginState() });
      return false;
    }

    if (message.type === 'ext:check_state') {
      sendResponse({ ok: true, ...checkLoginState() });
      return false;
    }

    if (message.type === 'ext:start_prompt') {
      sendResponse({ accepted: true, requestId: message.requestId });
      void executePromptTurn(message);
      return false;
    }

    if (message.type === 'ext:pull_assets') {
      void (async () => {
        try {
          const containers = getResponseContainers();
          const latest = containers.length > 0 ? containers[containers.length - 1] : null;
          const markdown = latest ? responseNodeToMarkdown(latest) : '';
          const foundImgs = latest ? collectResponseImages(latest, 200) : [];
          const inlineImages = [];
          const imageUrls = [];
          for (const item of foundImgs) {
            if (item.src.startsWith('blob:') || item.src.startsWith('data:image/')) {
              try {
                const decoded = await readDataOrBlobAsBase64(item.src);
                if (decoded) {
                  inlineImages.push(decoded);
                  continue;
                }
              } catch {
                // ignore blob decode error
              }
            }
            imageUrls.push(item.src);
          }
          sendResponse({
            ok: true,
            connector: 'gemini',
            tabUrl: location.href,
            markdown,
            inlineImages,
            imageUrls,
            message: markdown || foundImgs.length > 0
              ? `已吸取 Gemini 最新回复（图片 ${foundImgs.length} 张）`
              : '当前 Gemini 页面尚无可吸取的模型回复'
          });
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

  globalThis.__stagecutGeminiCleanup = () => {
    if (activeRunAbort) {
      activeRunAbort.aborted = true;
      activeRunAbort = null;
    }
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {
      // Ignore if context invalidated
    }
  };
})();
