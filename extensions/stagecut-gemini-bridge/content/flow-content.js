(() => {
  'use strict';

  const FLOW_SCRIPT_VERSION = '2.5.0';
  if (globalThis.__stagecutFlowContentVersion === FLOW_SCRIPT_VERSION) {
    return;
  }
  if (typeof globalThis.__stagecutFlowCleanup === 'function') {
    try {
      globalThis.__stagecutFlowCleanup();
    } catch {
      // ignore previous cleanup error
    }
  }
  globalThis.__stagecutFlowContentVersion = FLOW_SCRIPT_VERSION;

  const BINARY_CHUNK_BYTES = 4 * 1024 * 1024;
  let activeFlowJobCount = 0;
  let activeDriveSuppressCount = 0;
  const seenPassiveMediaUrls = new Set();
  const knownReferenceMediaUrls = new Set();
  let passiveBaselineReady = false;
  let passiveObserver = null;
  let lateVideo = null;
  let activeSlotLease = null;
  let pendingManualSubmissions = []; // Array<{ leaseId: string, submittedAt: number }>
  let manualSubmitListenersInstalled = false;
  let onManualSubmitClickRef = null;
  let onManualSubmitKeydownRef = null;

  function renderSlotHudPill() {
    if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
      return;
    }
    try {
      let hud = document.getElementById('stagecut-slot-hud');
      if (!activeSlotLease) {
        if (hud && hud.parentNode) hud.parentNode.removeChild(hud);
        return;
      }
      if (!hud) {
        hud = document.createElement('div');
        hud.id = 'stagecut-slot-hud';
        hud.setAttribute('role', 'status');
        hud.style.cssText =
          'position:fixed;top:12px;right:16px;z-index:2147483640;pointer-events:none;' +
          'background:rgba(15,23,42,0.88);color:#f8fafc;border:1px solid rgba(56,189,248,0.45);' +
          'border-radius:999px;padding:5px 12px;font:500 12px/1.3 system-ui,-apple-system,sans-serif;' +
          'box-shadow:0 4px 16px rgba(0,0,0,0.28);backdrop-filter:blur(8px);max-width:340px;' +
          'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        document.body.appendChild(hud);
      }
      const label =
        activeSlotLease.label ||
        activeSlotLease.shotId ||
        activeSlotLease.targetEntityId ||
        activeSlotLease.targetRole;
      hud.textContent = `StageCut 接片中 · ${label}`;
    } catch {
      // Ignore HUD render issues in headless/minimal DOM environments
    }
  }

  function recordManualSubmitEpoch() {
    if (activeDriveSuppressCount > 0 || activeFlowJobCount > 0) return;
    const now = Date.now();
    pendingManualSubmissions = pendingManualSubmissions
      .filter((entry) => now - entry.submittedAt <= 8 * 60_000)
      .slice(-3);
    pendingManualSubmissions.push({
      leaseId: (activeSlotLease && activeSlotLease.leaseId) || '',
      submittedAt: now
    });
  }

  function resolvePassiveLeaseId() {
    const now = Date.now();
    pendingManualSubmissions = pendingManualSubmissions.filter(
      (entry) => now - entry.submittedAt <= 8 * 60_000
    );
    if (pendingManualSubmissions.length > 0) {
      const latest = pendingManualSubmissions[pendingManualSubmissions.length - 1];
      if (latest && latest.leaseId) return latest.leaseId;
    }
    return (activeSlotLease && activeSlotLease.leaseId) || '';
  }

  function bytesToBase64(bytes) {
    const step = 0x4000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
      parts.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(parts.join(''));
  }

  /**
   * Streams a page-scoped `blob:` media asset to the MV3 service worker in 4MB Base64 chunks
   * over `chrome.runtime.connect` Port (Chrome MV3 Port.postMessage uses JSON, not Structured Clone).
   */
  async function streamBlobViaPort(params) {
    const { url, kind, connector = 'flow', leaseId = '', fallbackMime = 'video/mp4', durationSec } = params;
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.connect !== 'function') {
      return false;
    }
    try {
      const res = await fetch(url);
      if (!res.ok) return false;
      const blob = await res.blob();
      const mimeType = blob.type || fallbackMime;
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const totalChunks = Math.max(1, Math.ceil(bytes.length / BINARY_CHUNK_BYTES));
      const transferId = `bin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

      return await new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          try {
            port.disconnect();
          } catch {
            // ignore disconnect error
          }
          resolve(ok);
        };
        const port = chrome.runtime.connect({ name: 'stagecut-binary-stream' });
        const timer = setTimeout(() => finish(false), 45_000);
        port.onMessage.addListener((reply) => {
          if (reply && reply.transferId === transferId && reply.done) {
            clearTimeout(timer);
            finish(Boolean(reply.ok));
          }
        });
        port.onDisconnect.addListener(() => {
          clearTimeout(timer);
          finish(false);
        });
        port.postMessage({
          type: 'chunk_start',
          transferId,
          connector,
          kind,
          mimeType,
          leaseId,
          tabUrl: location.href,
          durationSec,
          totalChunks,
          totalBytes: bytes.length
        });
        for (let idx = 0; idx < totalChunks; idx += 1) {
          const start = idx * BINARY_CHUNK_BYTES;
          const end = Math.min(bytes.length, start + BINARY_CHUNK_BYTES);
          port.postMessage({
            type: 'chunk_data',
            transferId,
            index: idx,
            base64Chunk: bytesToBase64(bytes.subarray(start, end))
          });
        }
        port.postMessage({ type: 'chunk_end', transferId });
      });
    } catch {
      return false;
    }
  }

  function sendRuntimeMessageWithReply(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          void chrome.runtime.lastError;
          resolve(resp || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function markCurrentFlowMediaAsSeen() {
    for (const item of collectPageImages(140)) seenPassiveMediaUrls.add(item.src);
    for (const item of collectPageVideos()) seenPassiveMediaUrls.add(item.src);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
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

  function queryAllDeep(selector, root = document) {
    const results = [];
    const seenNodes = new Set();

    function walk(scope) {
      if (!scope) return;
      try {
        const matched = scope.querySelectorAll(selector);
        for (const el of matched) {
          if (!seenNodes.has(el)) {
            seenNodes.add(el);
            results.push(el);
          }
        }
      } catch {
        // ignore invalid selector
      }
      let all = [];
      try {
        all = scope.querySelectorAll('*');
      } catch {
        return;
      }
      for (const el of all) {
        if (el.shadowRoot) {
          walk(el.shadowRoot);
        }
      }
    }

    walk(root);
    return results;
  }

  function getElementLayoutRect(el, minW = 18, minH = 12, allowPointerEventsNone = false) {
    if (!el || !el.isConnected) return null;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0 ||
      (!allowPointerEventsNone && style.pointerEvents === 'none')
    ) {
      return null;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width >= minW && rect.height >= minH) {
      return rect;
    }
    if (el.parentElement) {
      const pStyle = window.getComputedStyle(el.parentElement);
      if (
        pStyle.display !== 'none' &&
        pStyle.visibility !== 'hidden' &&
        Number(pStyle.opacity) !== 0
      ) {
        const pRect = el.parentElement.getBoundingClientRect();
        if (pRect.width >= Math.max(minW, 40) && pRect.height >= Math.max(minH, 16)) {
          return pRect;
        }
      }
    }
    return null;
  }

  function isElementVisible(el, minW = 18, minH = 12) {
    return Boolean(getElementLayoutRect(el, minW, minH, false));
  }

  /**
   * Checks whether a visual element (such as an `<img>`, `<canvas>`, thumbnail wrapper, or spinner)
   * is visibly rendered on screen — explicitly allowing `pointer-events: none` (standard on Tailwind/Radix
   * thumbnails inside clickable chips) and never falling back to a parent's bounding box.
   */
  function isElementVisuallyRendered(el, minW = 18, minH = 18) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= minW && rect.height >= minH;
  }

  function clickElementDom(el) {
    if (!el || !el.isConnected) return;
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    } catch {
      // fallback if PointerEvent unavailable
    }
    try {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    } catch {
      // ignore synthetic mouse fallback error
    }
    try {
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
    } catch {
      // ignore click failure
    }
  }

  function detectSvgAspectHint(el) {
    if (!el || typeof el.querySelectorAll !== 'function') return '';
    const svgs = Array.from(el.querySelectorAll('svg'));
    for (const svg of svgs) {
      const rects = Array.from(svg.querySelectorAll('rect'));
      for (const rect of rects) {
        const rw = parseFloat(rect.getAttribute('width') || '');
        const rh = parseFloat(rect.getAttribute('height') || '');
        if (Number.isFinite(rw) && Number.isFinite(rh) && rw > 0 && rh > 0) {
          if (rh > rw * 1.15) return '9:16';
          if (rw > rh * 1.15) return '16:9';
        }
      }
      const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/);
      if (vb.length === 4) {
        const vw = parseFloat(vb[2]);
        const vh = parseFloat(vb[3]);
        if (Number.isFinite(vw) && Number.isFinite(vh) && vw > 0 && vh > 0) {
          if (vh > vw * 1.2) return '9:16';
          if (vw > vh * 1.2) return '16:9';
        }
      }
    }
    return '';
  }

  function inferFlowPillMode(probeText, rawText) {
    const combined = `${probeText || ''} ${rawText || ''}`;
    if (/(视频|\bvideos?\b|\bveo\b|720p|1080p|[458]\s*秒)/i.test(combined)) {
      return 'video';
    }
    if (/(图片|图像|\bimages?\b|nano\s*banana|\bimagen\b)/i.test(combined)) {
      return 'image';
    }
    return '';
  }

  function inferFlowPillAspect(el, rawText, ariaText) {
    const combined = `${rawText || ''} ${ariaText || ''}`;
    const hasPortrait = /(9\s*:\s*16|竖屏|纵向|竖向|竖版|portrait|crop_portrait|crop_9_16|stay_current_portrait|smartphone)/i.test(
      combined
    );
    const hasLandscape = /(16\s*:\s*9|横屏|横向|横版|landscape|crop_landscape|crop_16_9|stay_current_landscape)/i.test(
      combined
    );
    if (hasPortrait && !hasLandscape) return '9:16';
    if (hasLandscape && !hasPortrait) return '16:9';
    return detectSvgAspectHint(el);
  }

  function centerOfRect(rect, offsetXRatio = 0.5) {
    return {
      x: Math.round(rect.left + rect.width * offsetXRatio),
      y: Math.round(rect.top + rect.height * 0.5),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      top: Math.round(rect.top),
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom)
    };
  }

  const ICON_LIGATURE_PREFIX_RE =
    /^(add|add_2|add_circle|add_box|arrow_forward|east|edit|image|images|videocam|movie|photo|photo_spark|smart_display|crop_portrait|crop_landscape|crop_16_9|crop_9_16|stay_current_portrait|stay_current_landscape|auto_awesome|spark|check|expand_more|arrow_drop_down|tune|sliders)\b\s*/gi;

  function getCleanHumanText(el) {
    if (!el) return '';
    let acc = '';
    function walkText(node) {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        acc += ` ${node.nodeValue || ''} `;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toLowerCase();
      if (tag === 'svg' || tag === 'style' || tag === 'script' || tag === 'mat-icon' || tag === 'i') {
        return;
      }
      if (node.getAttribute('aria-hidden') === 'true') return;
      const cls = typeof node.className === 'string' ? node.className : '';
      if (/\b(google-symbols|material-icons|material-symbols|icon)\b/i.test(cls)) {
        return;
      }
      for (const child of node.childNodes) {
        walkText(child);
      }
    }
    walkText(el);
    return acc
      .replace(/\s+/g, ' ')
      .trim()
      .replace(ICON_LIGATURE_PREFIX_RE, '')
      .trim();
  }

  function hasSignInGate() {
    const nodes = queryAllDeep('a[href*="accounts.google.com"], button, a[role="button"]');
    for (const el of nodes) {
      if (!isElementVisible(el, 30, 14)) continue;
      const href = el.getAttribute('href') || '';
      if (
        href.includes('accounts.google.com/ServiceLogin') ||
        href.includes('accounts.google.com/v3/signin')
      ) {
        return true;
      }
      const txt = (el.textContent || '').trim();
      if (/^(sign\s*in|sign\s*in\s*with\s*google|登录|使用\s*google\s*账号登录)$/i.test(txt)) {
        return true;
      }
    }
    return false;
  }

  const FLOW_PLACEHOLDER_RE =
    /^(?:您希望创作什么|你想创作什么|输入提示词|what\s*do\s*you\s*want\s*to\s*create|type\s*a\s*prompt|describe\s*what)[？?.…\s]*$/i;

  function readPromptElementText(el) {
    if (!el) return '';
    const raw = (el.value !== undefined ? el.value : el.innerText || el.textContent || '').trim();
    return FLOW_PLACEHOLDER_RE.test(raw) ? '' : raw;
  }

  function resolveFlowPromptElement() {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const bottomThreshold = vh * 0.55;
    const minLeft = vw > 900 ? 180 : 60;

    const editableSelectors = [
      'textarea[placeholder*="创作"]',
      'textarea[placeholder*="提示词"]',
      'textarea[placeholder*="描述"]',
      'textarea[placeholder*="create" i]',
      'textarea[placeholder*="prompt" i]',
      'textarea[placeholder*="describe" i]',
      '[role="textbox"][contenteditable]',
      '[data-slate-editor="true"]',
      '[data-lexical-editor="true"]',
      '.ProseMirror[contenteditable]',
      '[contenteditable="plaintext-only"]',
      '[contenteditable="true"]',
      '[contenteditable=""]',
      'textarea:not([readonly])'
    ];

    for (const sel of editableSelectors) {
      const candidates = [];
      for (const el of queryAllDeep(sel)) {
        if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true') continue;
        if (typeof el.closest === 'function' && el.closest('nav, aside, [role="navigation"]')) continue;
        const r = getElementLayoutRect(el, 2, 10, false);
        if (!r) continue;
        if (r.bottom >= bottomThreshold && r.left >= minLeft && r.right <= vw - 40) {
          candidates.push({ el, rect: r });
        }
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.rect.bottom - a.rect.bottom);
        return { el: candidates[0].el, rect: candidates[0].rect, isPlaceholderWrapper: false };
      }
    }

    // Fallback: locate by visible placeholder text node ("您希望创作什么？" / "What do you want to create?")
    const placeholderMatches = [];
    for (const el of queryAllDeep('div, span, p, textarea, input')) {
      if (typeof el.closest === 'function' && el.closest('nav, aside, [role="navigation"]')) continue;
      const r = getElementLayoutRect(el, 40, 12, true);
      if (!r || r.bottom < bottomThreshold || r.left < minLeft || r.right > vw - 40) continue;
      const txt = `${el.getAttribute('placeholder') || ''} ${el.textContent || ''}`.trim();
      if (FLOW_PLACEHOLDER_RE.test(txt)) {
        placeholderMatches.push({ el, rect: r });
      }
    }

    if (placeholderMatches.length > 0) {
      placeholderMatches.sort((a, b) => a.rect.width - b.rect.width);
      const base = placeholderMatches[0];
      let scope = base.el;
      for (let depth = 0; depth < 3 && scope; depth += 1) {
        const nestedEditable = queryAllDeep(
          'textarea:not([readonly]), [contenteditable="true"], [contenteditable=""], [role="textbox"]',
          scope
        ).find((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true');
        if (nestedEditable) {
          const nr = getElementLayoutRect(nestedEditable, 2, 10, false) || base.rect;
          return { el: nestedEditable, rect: nr, isPlaceholderWrapper: false };
        }
        scope = scope.parentElement;
      }
      return { el: base.el, rect: base.rect, isPlaceholderWrapper: true };
    }

    return null;
  }

  /**
   * Locates Google Flow's bottom floating composer bar & controls in both Chinese & English UIs:
   * `[ + ]  您希望创作什么？ / What do you want to create?  [ 🍌 Nano Banana Pro 📱 x4 | 视频 · 720p · 8 秒 x4 ]  [ → ]`
   */
  function locateFlowComposerTargets(includeRefs = false, skipRefCount = false) {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const bottomThreshold = vh * 0.55;
    const minLeft = vw > 900 ? 180 : 60;

    // 1. Find bottom prompt input or placeholder
    const resolvedPrompt = resolveFlowPromptElement();
    const promptEl = resolvedPrompt ? resolvedPrompt.el : null;
    const promptRect = resolvedPrompt ? resolvedPrompt.rect : null;

    // 2. Locate the combined mode/spec pill button ("视频 · 720p · 8 秒 x4" / "Nano Banana Pro 📱 x4" / "图片 · x4")
    const bottomClickables = queryAllDeep(
      'button, [role="button"], [aria-haspopup], [data-state], div[tabindex], span[tabindex]'
    ).filter((el) => {
      if (typeof el.closest === 'function' && el.closest('nav, aside, [role="navigation"]')) return false;
      if (!isElementVisible(el, 22, 18)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom >= bottomThreshold && r.left >= minLeft && r.width <= 380 && r.height <= 64;
    });

    const bottomButtons = queryAllDeep('button, [role="button"]').filter((el) => {
      if (typeof el.closest === 'function' && el.closest('nav, aside, [role="navigation"]')) return false;
      if (!isElementVisible(el, 22, 20)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom >= bottomThreshold && r.left >= minLeft;
    });

    let specPillEl = null;
    let specPillText = '';
    let specPillMode = '';
    let specPillAspect = '';
    const pillCandidates = [];
    for (const el of bottomClickables) {
      if (el.getAttribute('role') === 'switch') continue;
      const cleanTxt = getCleanHumanText(el);
      const ariaTxt = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const probe = cleanTxt || ariaTxt || rawTxt;
      const hasModelOrMode =
        /(视频|图片|图像|\bvideos?\b|\bimages?\b|nano\s*banana|\bimagen\b|\bveo\b)/i.test(probe) ||
        /(视频|图片|图像|\bvideos?\b|\bimages?\b|nano\s*banana|\bimagen\b|\bveo\b)/i.test(rawTxt);
      const hasCount = /\bx\s*[1-4]\b|×\s*[1-4]/i.test(rawTxt) || /\bx\s*[1-4]\b|×\s*[1-4]/i.test(cleanTxt);
      const hasSpecMeta =
        /(·|720p|1080p|4k|秒|portrait|landscape|9:16|16:9|crop_|nano\s*banana|\bimagen\b|\bveo\b)/i.test(rawTxt) ||
        hasCount;
      const detectedAspect = inferFlowPillAspect(el, rawTxt, ariaTxt);

      if (
        probe.length >= 2 &&
        probe.length <= 64 &&
        ((hasModelOrMode && hasSpecMeta) || (hasCount && detectedAspect && el.getBoundingClientRect().width >= 48))
      ) {
        const r = el.getBoundingClientRect();
        pillCandidates.push({
          el,
          text: cleanTxt || probe,
          rawTxt,
          ariaTxt,
          aspect: detectedAspect,
          mode: inferFlowPillMode(probe, rawTxt),
          hasModelOrMode,
          area: r.width * r.height
        });
      }
    }
    if (pillCandidates.length > 0) {
      pillCandidates.sort((a, b) => {
        if (a.hasModelOrMode !== b.hasModelOrMode) return a.hasModelOrMode ? -1 : 1;
        return a.area - b.area;
      });
      specPillEl = pillCandidates[0].el;
      specPillText = pillCandidates[0].text;
      specPillMode = pillCandidates[0].mode;
      specPillAspect = pillCandidates[0].aspect;
    } else {
      for (const el of bottomClickables) {
        if (el.getAttribute('role') === 'switch') continue;
        const cleanTxt = getCleanHumanText(el);
        const ariaTxt = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
        const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^(视频|图片|图像|video|images?)$/i.test(cleanTxt)) {
          specPillEl = el;
          specPillText = cleanTxt;
          specPillMode = inferFlowPillMode(cleanTxt, rawTxt);
          specPillAspect = inferFlowPillAspect(el, rawTxt, ariaTxt);
          break;
        }
      }
    }

    // 3. Locate the submit button (`→` / Generate / Send) scoped to the composer panel, excluding Toasts ("撤销"/"关闭")
    const TOAST_ANCESTOR_SEL =
      '[role="status"], [role="alert"], [data-sonner-toast], [data-radix-toast-viewport]';
    const NON_SUBMIT_LABEL_RE =
      /^(撤销|撤回|关闭|取消|清除|清空|重置|回收站|在回收站中查看|增强|音频|声音|静音|undo|dismiss|close|cancel|clear|reset|trash|delete|view\s+in\s+trash|enhance|audio|sound|mute|volume)$/i;
    const SUBMIT_SEMANTIC_RE =
      /^(?:→|->|arrow_forward|arrow_upward|(?:发送|生成|创建|提交)(?:图片|图像|视频)?|(?:send|generate|create|submit)(?:\s+(?:image|images|video|videos|prompt))?)$/i;

    // Locate the FULL floating composer card wrapping ref chips + promptEl + specPillEl/toolbar
    const composerContainer = resolveComposerContainer(promptEl, specPillEl, promptRect);

    const isToastOrNonSubmitBtn = (btn) => {
      if (typeof btn.closest === 'function' && btn.closest(TOAST_ANCESTOR_SEL)) return true;
      const clean = getCleanHumanText(btn);
      const aria = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
      const raw = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      return (
        NON_SUBMIT_LABEL_RE.test(clean) ||
        NON_SUBMIT_LABEL_RE.test(aria) ||
        NON_SUBMIT_LABEL_RE.test(raw)
      );
    };

    const hasSubmitSemantics = (btn) => {
      const clean = getCleanHumanText(btn);
      const aria = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
      const raw = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      return (
        SUBMIT_SEMANTIC_RE.test(clean) ||
        SUBMIT_SEMANTIC_RE.test(aria) ||
        SUBMIT_SEMANTIC_RE.test(raw) ||
        btn.getAttribute('type') === 'submit'
      );
    };

    let submitBtnEl = null;
    const composerRefRect = promptRect
      ? promptRect
      : specPillEl
        ? specPillEl.getBoundingClientRect()
        : null;
    const specPillRect = specPillEl ? specPillEl.getBoundingClientRect() : null;
    const composerCardRect = composerContainer ? composerContainer.getBoundingClientRect() : null;
    // Align toolbar buttons (`+` and `→`) against the bottom toolbar row (`specPillRect`), NOT mid-height of a tall expanded prompt!
    const toolbarCenterY = specPillRect
      ? (specPillRect.top + specPillRect.bottom) / 2
      : composerCardRect
        ? composerCardRect.bottom - 28
        : composerRefRect
          ? (composerRefRect.top + composerRefRect.bottom) / 2
          : vh - 40;
    const toolbarLeftBound = composerCardRect
      ? composerCardRect.left
      : composerRefRect
        ? composerRefRect.left
        : 0;

    if (composerRefRect || specPillRect) {
      const scopedButtons = composerContainer
        ? queryAllDeep('button, [role="button"]', composerContainer).filter((el) =>
            isElementVisible(el, 22, 20),
          )
        : [];
      const searchPool = scopedButtons.length > 0 ? scopedButtons : bottomButtons;
      const isRightToolbarSubmitCandidate = (btn) => {
        if (btn === specPillEl || (specPillEl && specPillEl.contains(btn))) return false;
        if (
          btn.getAttribute('role') === 'switch' ||
          btn.hasAttribute('aria-pressed') ||
          btn.hasAttribute('aria-checked')
        ) {
          return false;
        }
        if (isToastOrNonSubmitBtn(btn)) return false;
        const r = btn.getBoundingClientRect();
        const cy = (r.top + r.bottom) / 2;
        return Math.abs(cy - toolbarCenterY) < 60 && r.left > toolbarLeftBound + 60;
      };
      const allRightBtns = searchPool.filter(isRightToolbarSubmitCandidate);
      const strictlyRightOfPill = specPillRect
        ? allRightBtns.filter((btn) => btn.getBoundingClientRect().left >= specPillRect.right - 6)
        : [];
      const rightSideBtns = (strictlyRightOfPill.length > 0 ? strictlyRightOfPill : allRightBtns).sort((a, b) => {
        const aSem = hasSubmitSemantics(a) ? 1 : 0;
        const bSem = hasSubmitSemantics(b) ? 1 : 0;
        if (aSem !== bSem) return bSem - aSem;
        return b.getBoundingClientRect().right - a.getBoundingClientRect().right;
      });

      if (rightSideBtns.length > 0) {
        submitBtnEl = rightSideBtns[0];
      }
    }

    // 4. Locate `+` add-ingredient button on the left of the bottom composer toolbar
    let plusBtnEl = null;
    if (composerRefRect || specPillRect) {
      const leftPool = composerContainer
        ? queryAllDeep('button, [role="button"]', composerContainer).filter((el) =>
            isElementVisible(el, 22, 20),
          )
        : bottomButtons;
      const leftSideBtns = leftPool
        .filter((btn) => {
          if (btn === specPillEl || btn === submitBtnEl) return false;
          if (isToastOrNonSubmitBtn(btn)) return false;
          const r = btn.getBoundingClientRect();
          const cy = (r.top + r.bottom) / 2;
          return Math.abs(cy - toolbarCenterY) < 60 && r.left <= toolbarLeftBound + 72 && r.width <= 60;
        })
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
      if (leftSideBtns.length > 0) {
        plusBtnEl = leftSideBtns[0];
      }
    }

    const generatingIndicatorVisible = queryAllDeep(
      '[role="progressbar"], mat-progress-spinner, mat-progress-bar, [aria-busy="true"]',
    ).some((el) => {
      if (typeof el.closest === 'function' && el.closest(TOAST_ANCESTOR_SEL)) return false;
      return isElementVisuallyRendered(el, 12, 12);
    });

    const currentText = readPromptElementText(promptEl);

    const submitDisabled = submitBtnEl
      ? Boolean(
          submitBtnEl.disabled ||
            submitBtnEl.getAttribute('aria-disabled') === 'true' ||
            submitBtnEl.getAttribute('data-disabled') === 'true' ||
            submitBtnEl.hasAttribute('disabled') ||
            submitBtnEl.hasAttribute('data-disabled')
        )
      : true;

    const submitPoint = submitBtnEl ? centerOfRect(submitBtnEl.getBoundingClientRect(), 0.5) : null;
    let submitObscured = false;
    let submitHitDesc = '';
    const submitLabel = submitBtnEl
      ? (
          getCleanHumanText(submitBtnEl) ||
          submitBtnEl.getAttribute('aria-label') ||
          submitBtnEl.getAttribute('title') ||
          (submitBtnEl.textContent || '').replace(/\s+/g, ' ').trim()
        ).slice(0, 32)
      : '';
    if (submitBtnEl && submitPoint && typeof document.elementFromPoint === 'function') {
      try {
        const hitEl = document.elementFromPoint(submitPoint.x, submitPoint.y);
        if (hitEl) {
          const hitRole = typeof hitEl.getAttribute === 'function' ? hitEl.getAttribute('role') || '' : '';
          const hitText = (hitEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
          submitHitDesc = `${(hitEl.tagName || '').toLowerCase()}${hitRole ? `[${hitRole}]` : ''}${hitText ? `:${hitText}` : ''}`;
          const isSameOrNested =
            hitEl === submitBtnEl ||
            (typeof submitBtnEl.contains === 'function' && submitBtnEl.contains(hitEl)) ||
            (typeof hitEl.contains === 'function' && hitEl.contains(submitBtnEl));
          submitObscured = !isSameOrNested;
        }
      } catch {
        // ignore elementFromPoint failure
      }
    }

    const composerRefs = skipRefCount
      ? { attachedCount: 0, uploadingCount: 0 }
      : countComposerAttachedRefs(composerContainer, composerRefRect, {
          promptEl,
          specPillEl,
          submitBtnEl,
          plusBtnEl
        });

    const payload = {
      ok: true,
      url: location.href,
      inProject: location.pathname.includes('/project/'),
      signInVisible: hasSignInGate(),
      promptPoint: promptRect ? centerOfRect(promptRect, 0.25) : null,
      promptCurrentText: currentText,
      specPillPoint: specPillEl ? centerOfRect(specPillEl.getBoundingClientRect(), 0.5) : null,
      specPillText,
      specPillMode,
      specPillAspect,
      submitPoint,
      submitDisabled,
      submitObscured,
      submitHitDesc,
      submitLabel,
      generatingIndicatorVisible,
      composerRefCount: composerRefs.attachedCount,
      composerUploadingCount: composerRefs.uploadingCount,
      plusPoint: plusBtnEl ? centerOfRect(plusBtnEl.getBoundingClientRect(), 0.5) : null,
      baselineImageCount: collectPageImages(180).length,
      baselineVideoCount: collectPageVideos().length
    };
    if (includeRefs) {
      payload._promptEl = promptEl;
      payload._specPillEl = specPillEl;
      payload._submitBtnEl = submitBtnEl;
      payload._plusBtnEl = plusBtnEl;
      payload._composerContainer = composerContainer;
    }
    return payload;
  }

  /**
   * Locates option buttons inside the opened Flow settings popover (e.g., 图片/图像 vs 视频, 9:16 纵向/竖屏 vs 16:9 横向/横屏).
   * Tests clean human text, aria-label, and Material icon ligatures SEPARATELY so `<button aria-label="图片">图片</button>`
   * or `<button><span class="google-symbols">image</span>图片</button>` always matches cleanly!
   */
  function locatePopoverOptionPoints(mode, aspectRatio, alsoClickDom = false) {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;

    // Exclude the bottom composer bar trigger (`specPillEl`) itself so Radix `[data-state="open"]` on the trigger
    // is never mistaken for the opened popover, while allowing tall/nested popovers inside overlayRoots.
    const composerSnapshot = locateFlowComposerTargets(true, true);
    const specPillEl = composerSnapshot._specPillEl || null;
    const composerContainer = composerSnapshot._composerContainer || null;
    const specBarTop = composerSnapshot.specPillPoint ? composerSnapshot.specPillPoint.top - 4 : vh - 42;

    // Prefer open dialog/menu/popover roots if present
    const overlayRoots = queryAllDeep(
      '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-floating-ui-portal], [popover], .cdk-overlay-pane, [data-state="open"]'
    ).filter((el) => {
      if (specPillEl && (el === specPillEl || (typeof specPillEl.contains === 'function' && specPillEl.contains(el)))) {
        return false;
      }
      if (
        composerContainer &&
        (el === composerContainer || (typeof el.contains === 'function' && el.contains(composerContainer)))
      ) {
        return false;
      }
      if (!isElementVisible(el, 60, 36)) return false;
      const r = el.getBoundingClientRect();
      return r.width < vw * 0.9 && r.height < vh * 0.9;
    });

    const rawCandidates = [];
    const selector =
      'button, [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="combobox"], [data-state], label, div[tabindex], span';

    if (overlayRoots.length > 0) {
      for (const root of overlayRoots) {
        for (const el of queryAllDeep(selector, root)) {
          rawCandidates.push(el);
        }
      }
    }
    for (const el of queryAllDeep(selector)) {
      rawCandidates.push(el);
    }

    const seen = new Set();
    const candidates = [];
    for (const el of rawCandidates) {
      if (seen.has(el) || !isElementVisible(el, 18, 14)) continue;
      if (specPillEl && (el === specPillEl || (typeof specPillEl.contains === 'function' && specPillEl.contains(el)))) {
        continue;
      }
      const inOverlay = overlayRoots.some((root) => root === el || (typeof root.contains === 'function' && root.contains(el)));
      const r = el.getBoundingClientRect();
      if (r.top < 12 || r.width > 460 || r.height > 110) continue;
      if (!inOverlay && r.top >= specBarTop + 4) continue;
      seen.add(el);
      const cleanTxt = getCleanHumanText(el);
      const ariaTxt = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        el.getAttribute('data-value') || '',
        el.getAttribute('value') || ''
      ]
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const isDropdownTrigger =
        el.getAttribute('role') === 'combobox' ||
        Boolean(el.getAttribute('aria-haspopup')) ||
        /expand_more|arrow_drop_down|keyboard_arrow_down|unfold_more/i.test(rawTxt);
      candidates.push({
        el,
        cleanTxt,
        ariaTxt,
        rawTxt,
        inOverlay,
        isDropdownTrigger,
        area: r.width * r.height,
        rect: r
      });
    }

    // Prioritize items INSIDE the opened popover first, then smallest interactive controls first
    candidates.sort((a, b) => {
      if (a.inOverlay !== b.inOverlay) return a.inOverlay ? -1 : 1;
      return a.area - b.area;
    });

    const debugLabels = candidates
      .map((c) => c.cleanTxt || c.ariaTxt)
      .filter((s) => s && s.length <= 28)
      .slice(0, 22);

    let modeItem = null;
    if (mode === 'image' || mode === 'video') {
      const wantImg = mode === 'image';
      const exactRe = wantImg
        ? /^(图片|图像|生图|生成图片|创建图片|文生图|image|images|create\s*images?)$/i
        : /^(视频|生视频|生成视频|创建视频|文生视频|video|videos|create\s*videos?)$/i;
      const containRe = wantImg ? /(图片|图像|\bimages?\b)/i : /(视频|\bvideos?\b)/i;
      const modelContainRe = wantImg ? /(nano\s*banana|\bimagen\b)/i : /(\bveo\b)/i;
      const forbidRe = wantImg ? /(视频|\bvideos?\b|720p|1080p|秒|\bveo\b)/i : /(图片|图像|\bimages?\b|nano\s*banana|\bimagen\b)/i;

      modeItem =
        candidates.find((c) => !c.isDropdownTrigger && (exactRe.test(c.cleanTxt) || exactRe.test(c.ariaTxt))) ||
        candidates.find(
          (c) =>
            !c.isDropdownTrigger &&
            c.cleanTxt.length <= 16 &&
            (containRe.test(c.cleanTxt) || containRe.test(c.ariaTxt)) &&
            !forbidRe.test(c.cleanTxt) &&
            !forbidRe.test(c.ariaTxt)
        ) ||
        candidates.find(
          (c) =>
            !c.isDropdownTrigger &&
            c.cleanTxt.length <= 24 &&
            (modelContainRe.test(c.cleanTxt) || modelContainRe.test(c.ariaTxt)) &&
            !forbidRe.test(c.cleanTxt) &&
            !forbidRe.test(c.ariaTxt)
        );

      if (modeItem && alsoClickDom) {
        clickElementDom(modeItem.el);
      }
    }

    let ratioItem = null;
    let ratioDropdownItem = null;
    if (aspectRatio) {
      const wantPortrait = aspectRatio === '9:16';
      const exactRatioRe = wantPortrait
        ? /^(9\s*:\s*16|竖屏|纵向|竖向|竖版|直向|直屏|portrait|vertical|9\s*:\s*16\s*竖屏|9\s*:\s*16\s*纵向|(?:纵向|竖屏|竖向|竖版|portrait)\s*[(（]?\s*9\s*:\s*16\s*[)）]?)$/i
        : /^(16\s*:\s*9|横屏|横向|横版|landscape|horizontal|16\s*:\s*9\s*横屏|16\s*:\s*9\s*横向|(?:横向|横屏|横版|landscape)\s*[(（]?\s*16\s*:\s*9\s*[)）]?)$/i;
      const looseRatioRe = wantPortrait
        ? /(9\s*:\s*16|竖屏|纵向|竖向|竖版|直向|直屏|portrait|vertical|crop_portrait|crop_9_16|stay_current_portrait|smartphone)/i
        : /(16\s*:\s*9|横屏|横向|横版|landscape|horizontal|crop_landscape|crop_16_9|stay_current_landscape)/i;
      const forbidRatioRe = wantPortrait
        ? /(16\s*:\s*9|横屏|横向|横版|landscape|horizontal|crop_landscape|crop_16_9|stay_current_landscape)/i
        : /(9\s*:\s*16|竖屏|纵向|竖向|竖版|直向|直屏|portrait|vertical|crop_portrait|crop_9_16|stay_current_portrait|smartphone)/i;
      const targetSvgAspect = wantPortrait ? '9:16' : '16:9';

      ratioItem =
        candidates.find((c) => !c.isDropdownTrigger && (exactRatioRe.test(c.cleanTxt) || exactRatioRe.test(c.ariaTxt))) ||
        candidates.find(
          (c) =>
            !c.isDropdownTrigger &&
            c.cleanTxt.length <= 24 &&
            (looseRatioRe.test(c.cleanTxt) || looseRatioRe.test(c.ariaTxt) || looseRatioRe.test(c.rawTxt)) &&
            !forbidRatioRe.test(c.cleanTxt) &&
            !forbidRatioRe.test(c.ariaTxt)
        ) ||
        candidates.find(
          (c) =>
            !c.isDropdownTrigger &&
            c.cleanTxt.length <= 24 &&
            !forbidRatioRe.test(c.cleanTxt) &&
            !forbidRatioRe.test(c.ariaTxt) &&
            !forbidRatioRe.test(c.rawTxt) &&
            detectSvgAspectHint(c.el) === targetSvgAspect
        ) ||
        // Fallback: allow dropdown/combobox-like element ONLY if it literally matches target ratio directly
        candidates.find((c) => exactRatioRe.test(c.cleanTxt) || exactRatioRe.test(c.ariaTxt));

      // If target ratio is hidden inside a nested aspect-ratio dropdown/combobox (or current-value button) inside the popover, locate that trigger!
      if (!ratioItem) {
        const aspectDropdownRe =
          /(宽高比|纵横比|长宽比|画幅|比例|aspect\s*ratio|16\s*:\s*9|9\s*:\s*16|横向|横屏|横版|纵向|竖屏|竖版|landscape|portrait)/i;
        const excludeDropdownRe = /(nano\s*banana|\bimagen\b|\bveo\b|720p|1080p|4k|\bx\s*[1-4]\b|质量|quality|输出数量|outputs?)/i;
        ratioDropdownItem =
          candidates.find(
            (c) =>
              c.isDropdownTrigger &&
              c.cleanTxt.length <= 32 &&
              (aspectDropdownRe.test(c.cleanTxt) || aspectDropdownRe.test(c.ariaTxt)) &&
              !excludeDropdownRe.test(c.cleanTxt) &&
              !excludeDropdownRe.test(c.ariaTxt)
          ) ||
          candidates.find(
            (c) =>
              c.inOverlay &&
              c.cleanTxt.length <= 32 &&
              (forbidRatioRe.test(c.cleanTxt) ||
                forbidRatioRe.test(c.ariaTxt) ||
                /(宽高比|纵横比|长宽比|画幅|aspect\s*ratio)/i.test(c.cleanTxt)) &&
              !excludeDropdownRe.test(c.cleanTxt) &&
              !excludeDropdownRe.test(c.ariaTxt)
          ) ||
          null;
      }

      if (ratioItem && alsoClickDom) {
        clickElementDom(ratioItem.el);
      } else if (!ratioItem && ratioDropdownItem && alsoClickDom) {
        clickElementDom(ratioDropdownItem.el);
      }
    }

    return {
      ok: true,
      modePoint: modeItem ? centerOfRect(modeItem.rect, 0.5) : null,
      ratioPoint: ratioItem ? centerOfRect(ratioItem.rect, 0.5) : null,
      ratioDropdownPoint: ratioDropdownItem ? centerOfRect(ratioDropdownItem.rect, 0.5) : null,
      debugLabels
    };
  }

  /**
   * Locates "New project / 新建项目" CTA (or existing project link fallback) if user is on Flow root instead of `/project/<id>`.
   */
  function locateProjectEntryPoint(alsoClickDom = false) {
    if (location.pathname.includes('/project/') || Boolean(resolveFlowPromptElement())) {
      return { ok: true, inProject: true, signInVisible: false, point: null };
    }
    if (hasSignInGate()) {
      return { ok: true, inProject: false, signInVisible: true, point: null };
    }

    const clickables = queryAllDeep('button, a, [role="button"]').filter((el) => isElementVisible(el, 32, 20));
    const exactNewRe =
      /^(新建项目|创建项目|新项目|\+\s*新建项目?|\+\s*创建|开始创作|开始制作|立即创作|立即开始|开始使用|使用\s*flow\s*创作|用\s*flow\s*创作|进入\s*flow|new\s*project|\+\s*new\s*project|create\s*project|\+\s*new|start\s*creating|create\s*with\s*flow|try\s*flow|open\s*flow)$/i;
    const looseNewRe =
      /(新建项目|创建项目|新项目|开始创作|使用\s*flow\s*创作|用\s*flow\s*创作|new\s*project|create\s*project|start\s*creating|create\s*with\s*flow)/i;

    const extractTexts = (el) => {
      const clean = getCleanHumanText(el);
      const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
      return { clean, aria };
    };

    let targetEl =
      clickables.find((el) => {
        const { clean, aria } = extractTexts(el);
        return exactNewRe.test(clean) || exactNewRe.test(aria);
      }) ||
      clickables.find((el) => {
        const { clean, aria } = extractTexts(el);
        return (
          (clean.length > 0 && clean.length <= 36 && looseNewRe.test(clean)) ||
          (aria.length > 0 && aria.length <= 36 && looseNewRe.test(aria))
        );
      }) ||
      // Fallback: click an existing Flow project card `<a href="/project/...">` if dashboard has no visible New Project CTA
      clickables.find((el) => {
        const href = el.getAttribute('href') || '';
        return /\/project\/[a-z0-9_-]+/i.test(href);
      }) ||
      null;

    const debugLabels = clickables
      .map((el) => {
        const { clean, aria } = extractTexts(el);
        return clean || aria;
      })
      .filter((s) => s && s.length <= 28)
      .slice(0, 16);

    if (targetEl) {
      if (alsoClickDom) {
        clickElementDom(targetEl);
      }
      const { clean, aria } = extractTexts(targetEl);
      return {
        ok: true,
        inProject: false,
        signInVisible: false,
        label: clean || aria || 'project-entry',
        point: centerOfRect(targetEl.getBoundingClientRect(), 0.5),
        debugLabels
      };
    }
    return { ok: true, inProject: false, signInVisible: false, point: null, debugLabels };
  }

  const FLOATING_OVERLAY_SEL =
    '[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper], .cdk-overlay-pane';
  const OVERLAY_POPOVER_SEL =
    '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], .cdk-overlay-pane';
  const TOAST_ONLY_SEL =
    '[role="status"], [role="alert"], [data-sonner-toast], [data-radix-toast-viewport]';
  const TOAST_OR_NAV_SEL =
    '[role="status"], [role="alert"], [data-sonner-toast], [data-radix-toast-viewport], nav, aside, [role="navigation"]';

  function containsLargeGalleryMedia(root) {
    if (!root) return false;
    for (const img of queryAllDeep('img', root)) {
      if (!isElementVisuallyRendered(img, 80, 80)) continue;
      const r = img.getBoundingClientRect();
      if (r.width <= 180 && r.height <= 180) continue;
      const src = img.currentSrc || img.src || '';
      if (!src || /^(chrome-extension:|about:)/i.test(src)) continue;
      if (/\.svg(\?|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src)) continue;
      return true;
    }
    for (const vid of queryAllDeep('video', root)) {
      if (!isElementVisuallyRendered(vid, 80, 80)) continue;
      const r = vid.getBoundingClientRect();
      if (r.width > 180 || r.height > 180) return true;
    }
    return false;
  }

  function resolveComposerContainer(promptEl, specPillEl, promptRect) {
    if (!promptEl) return null;
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const pRect = promptRect || promptEl.getBoundingClientRect();
    const minCardWidth = Math.max((pRect ? pRect.width : 0) - 4, 200);
    let best = null;
    let fallback = null;
    let curr = promptEl.parentElement;

    for (let depth = 0; depth < 14 && curr && curr !== document.body && curr !== document.documentElement; depth += 1) {
      if (typeof curr.closest === 'function' && curr.closest(TOAST_ONLY_SEL)) break;
      const cr = curr.getBoundingClientRect();
      if (cr.width >= vw * 0.94 || cr.height >= vh * 0.88) break;
      if (containsLargeGalleryMedia(curr)) break;

      const containsSpec = Boolean(specPillEl && typeof curr.contains === 'function' && curr.contains(specPillEl));
      const hasButtons = queryAllDeep('button, [role="button"]', curr).some((btn) => {
        if (btn === specPillEl || (specPillEl && specPillEl.contains(btn))) return false;
        if (btn.getAttribute('role') === 'switch') return false;
        return isElementVisible(btn, 20, 18);
      });

      if (containsSpec && hasButtons && cr.width >= minCardWidth) {
        if (!best) {
          best = curr;
        } else {
          // Step up into an outer composer card wrapper (e.g., wrapping top ref-chips row + prompt/toolbar)
          // as long as it remains compact and does not expand into the outer gallery column.
          const bestRect = best.getBoundingClientRect();
          const widthGrowth = cr.width - bestRect.width;
          const heightGrowth = cr.height - bestRect.height;
          if (widthGrowth <= 96 && heightGrowth <= 180) {
            best = curr;
          } else {
            break;
          }
        }
      } else if (!fallback && hasButtons && cr.width >= minCardWidth) {
        fallback = curr;
      }
      curr = curr.parentElement;
    }

    return best || fallback;
  }

  function isExcludedComposerRefNode(el, container = null, promptEl = null) {
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest(TOAST_OR_NAV_SEL)) return true;
    const overlay = el.closest(OVERLAY_POPOVER_SEL);
    if (!overlay) return false;
    if (promptEl && typeof overlay.contains === 'function' && overlay.contains(promptEl)) {
      return false;
    }
    // Allow an inline ARIA `role="listbox"` attachment strip inside the composer card,
    // while strictly excluding floating popovers/dialogs/menus (e.g. the `+` ingredient picker).
    const isFloatingOverlay = Boolean(el.closest(FLOATING_OVERLAY_SEL));
    if (
      !isFloatingOverlay &&
      container &&
      typeof container.contains === 'function' &&
      container.contains(overlay)
    ) {
      return false;
    }
    return true;
  }

  /**
   * Counts real attached reference image thumbnails currently mounted inside Flow's bottom composer
   * (strictly excluding popovers, dialogs, sidebar navigation, toasts, toolbar icons, and main canvas gallery items).
   */
  function countComposerAttachedRefs(composerContainer, composerRect, extraCtx = null) {
    let container = composerContainer || null;
    let rect = composerRect || null;
    let promptEl = (extraCtx && extraCtx.promptEl) || null;
    let specPillEl = (extraCtx && extraCtx.specPillEl) || null;
    let submitBtnEl = (extraCtx && extraCtx.submitBtnEl) || null;
    let plusBtnEl = (extraCtx && extraCtx.plusBtnEl) || null;

    if (!container && !rect && !extraCtx) {
      const snap = locateFlowComposerTargets(true, true);
      container = snap._composerContainer || null;
      promptEl = snap._promptEl || null;
      specPillEl = snap._specPillEl || null;
      submitBtnEl = snap._submitBtnEl || null;
      plusBtnEl = snap._plusBtnEl || null;
      rect = promptEl
        ? promptEl.getBoundingClientRect()
        : specPillEl
          ? specPillEl.getBoundingClientRect()
          : null;
    }

    if (!container && !rect) {
      return { attachedCount: 0, uploadingCount: 0, galleryCount: collectPageImages(140).length };
    }

    const anchorRects = [
      container ? container.getBoundingClientRect() : null,
      rect,
      promptEl ? promptEl.getBoundingClientRect() : null,
      specPillEl ? specPillEl.getBoundingClientRect() : null,
      submitBtnEl ? submitBtnEl.getBoundingClientRect() : null,
      plusBtnEl ? plusBtnEl.getBoundingClientRect() : null
    ].filter(Boolean);

    const unionRect = anchorRects.reduce(
      (acc, r) => ({
        top: Math.min(acc.top, r.top),
        bottom: Math.max(acc.bottom, r.bottom),
        left: Math.min(acc.left, r.left),
        right: Math.max(acc.right, r.right)
      }),
      {
        top: Infinity,
        bottom: -Infinity,
        left: Infinity,
        right: -Infinity
      }
    );

    const bandTop = unionRect.top - 160;
    const bandBottom = unionRect.bottom + 14;
    const bandLeft = unionRect.left - 24;
    const bandRight = unionRect.right + 24;

    const isInsideToolbarControl = (el) =>
      Boolean(
        (specPillEl && (el === specPillEl || (typeof specPillEl.contains === 'function' && specPillEl.contains(el)))) ||
          (submitBtnEl && (el === submitBtnEl || (typeof submitBtnEl.contains === 'function' && submitBtnEl.contains(el)))) ||
          (plusBtnEl && (el === plusBtnEl || (typeof plusBtnEl.contains === 'function' && plusBtnEl.contains(el))))
      );

    const inComposerBand = (el, maxFallbackDim = 120) => {
      if (isExcludedComposerRefNode(el, container, promptEl)) return false;
      if (isInsideToolbarControl(el)) return false;
      if (container && typeof container.contains === 'function' && container.contains(el)) return true;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20 || r.width > maxFallbackDim || r.height > maxFallbackDim) {
        return false;
      }
      return r.top >= bandTop && r.bottom <= bandBottom && r.left >= bandLeft && r.right <= bandRight;
    };

    const matchedKeys = new Set();
    const recordThumb = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 20 || r.width > 180 || r.height > 180) return;
      // Deduplicate stacked DOM layers of the same thumbnail slot while preserving distinct side-by-side chips
      const posKey = `${Math.round(r.left / 12)}_${Math.round(r.top / 12)}`;
      matchedKeys.add(posKey);
    };

    const imgs = queryAllDeep('img');
    for (const img of imgs) {
      if (!isElementVisuallyRendered(img, 20, 20)) continue;
      if (!inComposerBand(img, 120)) continue;
      const src = img.currentSrc || img.src || (typeof img.getAttribute === 'function' ? img.getAttribute('srcset') || '' : '');
      if (!src || /^(chrome-extension:|about:)/i.test(src)) continue;
      if (/\.svg(\?|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src)) continue;
      if (/lh3\.googleusercontent\.com\/a\//i.test(src)) continue;
      recordThumb(img);
    }

    const canvases = queryAllDeep('canvas');
    for (const cv of canvases) {
      if (!isElementVisuallyRendered(cv, 20, 20) || !inComposerBand(cv, 120)) continue;
      recordThumb(cv);
    }

    const svgImages = queryAllDeep('image');
    for (const svgImg of svgImages) {
      if (!isElementVisuallyRendered(svgImg, 20, 20) || !inComposerBand(svgImg, 120)) continue;
      const href =
        (typeof svgImg.getAttribute === 'function'
          ? svgImg.getAttribute('href') || svgImg.getAttribute('xlink:href')
          : '') || '';
      if (!href || /\.svg(\?|$)/i.test(href) || /^data:image\/svg\+xml/i.test(href)) continue;
      recordThumb(svgImg);
    }

    // Also inspect CSS background-image thumbnails (both inline `background`/`background-image` and class-based styles)
    const bgScope = container || document;
    const bgCandidates = container
      ? queryAllDeep('div, span, button, a, figure, li', bgScope)
      : queryAllDeep('[style*="background"]', bgScope);
    for (const el of bgCandidates) {
      if (!isElementVisuallyRendered(el, 20, 20)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 180 || r.height > 180) continue;
      if (!inComposerBand(el, 120)) continue;
      const computed = window.getComputedStyle(el);
      const bg = (computed && computed.backgroundImage) || (el.style && (el.style.backgroundImage || el.style.background)) || '';
      if (
        /url\(/i.test(bg) &&
        !/\.svg(\?|["')\s]|$)/i.test(bg) &&
        !/data:image\/svg\+xml/i.test(bg) &&
        !/lh3\.googleusercontent\.com\/a\//i.test(bg)
      ) {
        recordThumb(el);
      }
    }

    let uploadingCount = 0;
    const progressNodes = queryAllDeep(
      '[role="progressbar"], mat-progress-spinner, mat-progress-bar, [aria-busy="true"]'
    );
    for (const node of progressNodes) {
      if (!isElementVisuallyRendered(node, 10, 10)) continue;
      if (!inComposerBand(node, 180)) continue;
      uploadingCount += 1;
    }

    return {
      attachedCount: matchedKeys.size,
      uploadingCount,
      galleryCount: collectPageImages(140).length
    };
  }

  function locateFlowUploadTrigger() {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const composerSnap = locateFlowComposerTargets();
    const specBarTop = composerSnap.specPillPoint ? composerSnap.specPillPoint.top - 4 : vh - 42;

    const fileInputs = queryAllDeep('input[type="file"]');
    const imgInput = fileInputs.find((inp) => (inp.accept || '').includes('image')) || fileInputs[0] || null;

    const overlayRoots = queryAllDeep(`${OVERLAY_POPOVER_SEL}, [data-state="open"]`).filter((el) => {
      if (!isElementVisible(el, 60, 36)) return false;
      const r = el.getBoundingClientRect();
      return r.width < vw * 0.92 && r.height < vh * 0.92;
    });

    const uploadRe =
      /(上传|上传图片|上传媒体|上传文件|从设备上传|添加图片|本地上传|\bupload\b|upload\s+image|upload\s+media|add\s+image|from\s+device)/i;
    const confirmRe =
      /(裁剪并保存|裁剪|使用此图|添加到提示|确认上传|crop\s+and\s+save|use\s+image|add\s+to\s+prompt)/i;
    const forbidRe = /(回收站|删除|关闭|取消|trash|delete|close|cancel)/i;

    const scanPool = [];
    const selector = 'button, [role="button"], [role="menuitem"], [role="option"], label, a';
    for (const root of overlayRoots) {
      for (const el of queryAllDeep(selector, root)) scanPool.push(el);
    }
    if (scanPool.length === 0) {
      for (const el of queryAllDeep(selector)) scanPool.push(el);
    }

    let uploadEl = null;
    let confirmEl = null;
    const seen = new Set();
    for (const el of scanPool) {
      if (seen.has(el) || !isElementVisible(el, 22, 18)) continue;
      seen.add(el);
      if (typeof el.closest === 'function' && el.closest(TOAST_OR_NAV_SEL)) continue;
      const r = el.getBoundingClientRect();
      if (r.top >= specBarTop && !overlayRoots.some((root) => root.contains(el))) continue;
      const clean = getCleanHumanText(el);
      const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const combined = `${clean} ${aria} ${raw}`.trim();
      if (!combined || combined.length > 80 || forbidRe.test(clean) || forbidRe.test(aria)) continue;
      if (!confirmEl && (confirmRe.test(clean) || confirmRe.test(aria))) {
        confirmEl = el;
      }
      if (!uploadEl && (uploadRe.test(clean) || uploadRe.test(aria) || uploadRe.test(raw))) {
        uploadEl = el;
      }
    }

    return {
      ok: true,
      hasFileInput: Boolean(imgInput),
      uploadPoint: uploadEl ? centerOfRect(uploadEl.getBoundingClientRect(), 0.5) : null,
      confirmPoint: confirmEl ? centerOfRect(confirmEl.getBoundingClientRect(), 0.5) : null,
      _confirmEl: confirmEl
    };
  }

  function base64ToFile(att, idx) {
    const raw = String(att && att.dataBase64 ? att.dataBase64 : '').replace(/^data:[^;]+;base64,/, '');
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const mimeType = (att && att.mimeType) || 'image/png';
    const fileName = (att && att.fileName) || `stagecut_ref_${idx + 1}.png`;
    return new File([bytes], fileName, { type: mimeType });
  }

  function buildFilesFromAttachments(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return [];
    const files = [];
    for (let i = 0; i < attachments.length; i += 1) {
      if (attachments[i] && attachments[i].dataBase64) {
        files.push(base64ToFile(attachments[i], i));
      }
    }
    return files;
  }

  async function waitForComposerAttachProgress(prevCount, targetCount, maxWaitMs = 5200, prevGalleryCount = -1) {
    const started = Date.now();
    let deadline = started + maxWaitMs;
    const expectMultiple = targetCount > prevCount + 1;
    let lastGalleryCount = prevGalleryCount >= 0 ? prevGalleryCount : collectPageImages(140).length;
    let lastAttachedCount = prevCount;
    let lastChangeAt = started;
    let latest = countComposerAttachedRefs();

    while (Date.now() < deadline) {
      const trig = locateFlowUploadTrigger();
      if (trig._confirmEl) {
        clickElementDom(trig._confirmEl);
      }
      latest = countComposerAttachedRefs();
      const now = Date.now();

      if (latest.attachedCount !== lastAttachedCount) {
        lastAttachedCount = latest.attachedCount;
        lastChangeAt = now;
        if (latest.attachedCount < targetCount) {
          deadline = Math.max(deadline, Math.min(started + 16000, now + 3500));
        }
      }
      if (latest.galleryCount > lastGalleryCount) {
        lastGalleryCount = latest.galleryCount;
        lastChangeAt = now;
        // Flow accepted the upload into `所有媒体`; give thumbnails time to finish mounting without duplicate uploads!
        deadline = Math.max(deadline, Math.min(started + 16000, now + 3600));
      }
      if (latest.uploadingCount > 0) {
        deadline = Math.max(deadline, Math.min(started + 16000, now + 3000));
      } else if (latest.attachedCount >= targetCount) {
        await sleep(300);
        return countComposerAttachedRefs();
      } else if (latest.attachedCount > prevCount && now - lastChangeAt >= (expectMultiple ? 3600 : 1400)) {
        return latest;
      }
      await sleep(200);
    }
    return countComposerAttachedRefs();
  }

  function dispatchPasteFiles(targetEl, fileList) {
    if (!targetEl || typeof DataTransfer !== 'function' || typeof ClipboardEvent !== 'function') return false;
    try {
      const dt = new DataTransfer();
      for (const f of fileList) dt.items.add(f);
      const ev = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: dt
      });
      targetEl.dispatchEvent(ev);
      return true;
    } catch {
      return false;
    }
  }

  function dispatchDropFiles(targetEl, fileList) {
    if (!targetEl || typeof DataTransfer !== 'function') return false;
    const EvCtor = typeof DragEvent === 'function' ? DragEvent : Event;
    try {
      const dt = new DataTransfer();
      for (const f of fileList) dt.items.add(f);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        let ev;
        try {
          ev = new EvCtor(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt });
        } catch {
          ev = new Event(type, { bubbles: true, cancelable: true, composed: true });
          try {
            Object.defineProperty(ev, 'dataTransfer', { value: dt });
          } catch {
            // ignore readonly property
          }
        }
        targetEl.dispatchEvent(ev);
      }
      return true;
    } catch {
      return false;
    }
  }

  async function injectFilesIntoFileInputs(files, baselineCount, targetTotal) {
    if (!files || files.length === 0) return { count: countComposerAttachedRefs().attachedCount, used: false };
    const fileInputs = queryAllDeep('input[type="file"]');
    const imgInput = fileInputs.find((inp) => (inp.accept || '').includes('image')) || fileInputs[0];
    if (!imgInput || typeof DataTransfer !== 'function') {
      return { count: countComposerAttachedRefs().attachedCount, used: false };
    }

    const pushBatch = (batch) => {
      const dt = new DataTransfer();
      for (const f of batch) dt.items.add(f);
      imgInput.files = dt.files;
      imgInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      imgInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    };

    try {
      const supportsMultiple = Boolean(imgInput.multiple || imgInput.hasAttribute('multiple'));
      let startIdx = 0;
      if (supportsMultiple || files.length === 1) {
        const before = countComposerAttachedRefs().attachedCount;
        const beforeGal = collectPageImages(140).length;
        pushBatch(files);
        const after = await waitForComposerAttachProgress(before, targetTotal, 5200, beforeGal);
        const galDelta = Math.max(0, after.galleryCount - beforeGal);
        const attachedDelta = Math.max(0, after.attachedCount - before);
        if (after.attachedCount >= targetTotal || galDelta >= files.length) {
          return { count: after.attachedCount, used: true };
        }
        if (attachedDelta > 0 || galDelta > 0) {
          startIdx = Math.max(attachedDelta, galDelta);
        }
      }

      // Single-file input or partial multi-assign: feed only remaining files sequentially
      let curCount = countComposerAttachedRefs().attachedCount;
      for (const file of files.slice(startIdx)) {
        if (curCount >= targetTotal) break;
        const before = curCount;
        const stepBeforeGal = collectPageImages(140).length;
        pushBatch([file]);
        const after = await waitForComposerAttachProgress(before, before + 1, 3500, stepBeforeGal);
        curCount = after.attachedCount;
      }
      return { count: curCount, used: curCount > baselineCount };
    } catch {
      return { count: countComposerAttachedRefs().attachedCount, used: false };
    }
  }

  async function injectAttachmentsIfAny(attachments) {
    const files = buildFilesFromAttachments(attachments);
    if (files.length === 0) {
      return {
        attached: false,
        addedCount: 0,
        attachedCount: 0,
        requestedCount: 0,
        baselineCount: 0,
        afterCount: 0,
        uploadingCount: 0,
        method: 'none'
      };
    }

    const composerSnap = locateFlowComposerTargets(true);
    const baselineCount = composerSnap.composerRefCount || 0;
    const preUploadGalleryUrls = new Set(collectPageImages(140).map((item) => item.src));
    const baselineGalleryCount = preUploadGalleryUrls.size;
    const targetTotal = baselineCount + files.length;
    const promptEl = composerSnap._promptEl || (resolveFlowPromptElement() || {}).el || null;
    const dropTarget = composerSnap._composerContainer || promptEl || document.body;
    let currentCount = baselineCount;
    let currentGalleryCount = baselineGalleryCount;
    let method = 'none';
    let flowAcceptedUpload = false;

    // Strategy 1: Paste image files directly onto focused Flow composer
    if (promptEl && currentCount < targetTotal) {
      focusPromptElementDom();
      const before = currentCount;
      const beforeGal = currentGalleryCount;
      if (dispatchPasteFiles(promptEl, files)) {
        const after = await waitForComposerAttachProgress(before, targetTotal, 5200, beforeGal);
        if (after.attachedCount > currentCount || after.galleryCount > beforeGal) {
          currentCount = after.attachedCount;
          currentGalleryCount = Math.max(currentGalleryCount, after.galleryCount);
          method = 'paste';
          flowAcceptedUpload = true;
          // Only paste remaining files one-by-one if composer got a strict partial subset AND gallery didn't already upload all
          const uploadedDelta = currentGalleryCount - beforeGal;
          if (currentCount < targetTotal && uploadedDelta < files.length && files.length > 1) {
            const addedSoFar = Math.max(currentCount - baselineCount, uploadedDelta);
            for (const f of files.slice(addedSoFar)) {
              if (currentCount >= targetTotal) break;
              const prev = currentCount;
              const prevGal = currentGalleryCount;
              dispatchPasteFiles(promptEl, [f]);
              const next = await waitForComposerAttachProgress(prev, prev + 1, 3500, prevGal);
              currentCount = next.attachedCount;
              currentGalleryCount = Math.max(currentGalleryCount, next.galleryCount);
            }
          }
        }
      }
    }

    // Strategy 2: Existing DOM input[type="file"] (ONLY if Strategy 1 did NOT already upload files into Flow!)
    if (!flowAcceptedUpload && currentCount < targetTotal) {
      const remaining = files.slice(Math.max(0, currentCount - baselineCount));
      const beforeGal = currentGalleryCount;
      const fileRes = await injectFilesIntoFileInputs(remaining, currentCount, targetTotal);
      const afterSnap = countComposerAttachedRefs();
      if (fileRes.count > currentCount || afterSnap.galleryCount > beforeGal) {
        currentCount = Math.max(fileRes.count, afterSnap.attachedCount);
        currentGalleryCount = Math.max(currentGalleryCount, afterSnap.galleryCount);
        method = method === 'none' ? 'file_input' : `${method}+file_input`;
        flowAcceptedUpload = true;
      }
    }

    // Strategy 3: Drag-and-drop directly onto composer container (ONLY if Strategies 1 & 2 did NOT already upload!)
    if (!flowAcceptedUpload && dropTarget && currentCount < targetTotal) {
      const remaining = files.slice(Math.max(0, currentCount - baselineCount));
      const before = currentCount;
      const beforeGal = currentGalleryCount;
      if (dispatchDropFiles(dropTarget, remaining)) {
        const after = await waitForComposerAttachProgress(before, targetTotal, 5200, beforeGal);
        if (after.attachedCount > currentCount || after.galleryCount > beforeGal) {
          currentCount = after.attachedCount;
          currentGalleryCount = Math.max(currentGalleryCount, after.galleryCount);
          method = method === 'none' ? 'drop' : `${method}+drop`;
          flowAcceptedUpload = true;
          const uploadedDelta = currentGalleryCount - beforeGal;
          if (currentCount < targetTotal && uploadedDelta < remaining.length && remaining.length > 1) {
            const newlyAdded = Math.max(currentCount - before, uploadedDelta);
            for (const f of remaining.slice(newlyAdded)) {
              if (currentCount >= targetTotal) break;
              const prev = currentCount;
              const prevGal = currentGalleryCount;
              dispatchDropFiles(dropTarget, [f]);
              const next = await waitForComposerAttachProgress(prev, prev + 1, 3500, prevGal);
              currentCount = next.attachedCount;
              currentGalleryCount = Math.max(currentGalleryCount, next.galleryCount);
            }
          }
        }
      }
    }

    // Mark all newly uploaded reference masters in Flow's gallery as known references so neither
    // active collection, pull, nor passive sniffer EVER mistakes them for newly generated candidates!
    for (const item of collectPageImages(140)) {
      if (!preUploadGalleryUrls.has(item.src)) {
        knownReferenceMediaUrls.add(item.src);
      }
    }
    markCurrentFlowMediaAsSeen();

    const finalState = countComposerAttachedRefs();
    const galleryDelta = Math.max(0, finalState.galleryCount - baselineGalleryCount);
    const addedCount = Math.max(0, finalState.attachedCount - baselineCount);
    // If Flow already had chips from a prior paused run and replaced them (attachedCount >= requested && gallery uploaded them), count as effective!
    const effectiveAddedCount =
      addedCount > 0
        ? addedCount
        : flowAcceptedUpload && finalState.attachedCount >= files.length
          ? files.length
          : 0;
    return {
      attached: effectiveAddedCount > 0,
      addedCount: effectiveAddedCount,
      attachedCount: finalState.attachedCount,
      requestedCount: files.length,
      baselineCount,
      afterCount: finalState.attachedCount,
      galleryDelta,
      flowAcceptedUpload,
      uploadingCount: finalState.uploadingCount,
      method
    };
  }

  function isCandidateFlowImage(img, minDim = 180, excludedContainer = null) {
    if (!img || !img.isConnected || !img.complete) return false;
    const src = img.currentSrc || img.src || '';
    if (!src || /^(chrome-extension:|about:)/i.test(src)) return false;
    if (/\.svg(\?|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src)) return false;
    if (/lh3\.googleusercontent\.com\/a\//i.test(src)) return false; // Google account avatar
    if (typeof img.closest === 'function' && (img.closest(TOAST_OR_NAV_SEL) || img.closest(FLOATING_OVERLAY_SEL))) {
      return false;
    }
    if (excludedContainer && typeof excludedContainer.contains === 'function' && excludedContainer.contains(img)) {
      return false;
    }
    const rect = img.getBoundingClientRect();
    // Strictly reject tiny composer reference thumbnails (e.g. 44x44 chips whose naturalWidth is 1024px!)
    // and left sidebar thumbnails, while allowing real gallery media cards (>= 100x72 rendered).
    if (rect.width > 0 || rect.height > 0) {
      if (rect.width < 100 || rect.height < 72) return false;
      if (rect.left < 100 && rect.width < 130) return false;
    }
    const w = Math.max(img.naturalWidth || 0, img.width || 0);
    const h = Math.max(img.naturalHeight || 0, img.height || 0);
    return w >= minDim && h >= minDim;
  }

  function collectPageImages(minDim = 180) {
    const resolvedPrompt = resolveFlowPromptElement();
    const composerContainer = resolvedPrompt && resolvedPrompt.el
      ? resolveComposerContainer(resolvedPrompt.el, null, resolvedPrompt.rect)
      : null;
    const imgs = queryAllDeep('img');
    const seen = new Set();
    const out = [];
    for (const img of imgs) {
      if (!isCandidateFlowImage(img, minDim, composerContainer)) continue;
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      seen.add(src);
      const rect = img.getBoundingClientRect();
      out.push({ img, src, top: rect.top || 0, left: rect.left || 0 });
    }
    // Sort visually top-to-bottom (row-quantized by 48px), then left-to-right so Flow's newest batch is always first!
    out.sort((a, b) => {
      const rowDiff = Math.round(a.top / 48) - Math.round(b.top / 48);
      if (rowDiff !== 0) return rowDiff;
      return a.left - b.left;
    });
    return out;
  }

  function collectPageVideos() {
    const videos = queryAllDeep('video');
    const seen = new Set();
    const out = [];
    for (const v of videos) {
      if (!v || !v.isConnected) continue;
      let src = v.currentSrc || v.src || '';
      if (!src) {
        const sourceEl = v.querySelector('source[src]');
        if (sourceEl) src = sourceEl.getAttribute('src') || '';
      }
      if (!src || /^(chrome-extension:|about:)/i.test(src) || seen.has(src)) continue;
      const rect = v.getBoundingClientRect();
      if ((v.videoWidth || rect.width || 0) < 150 && (v.videoHeight || rect.height || 0) < 150) {
        continue;
      }
      seen.add(src);
      out.push({
        video: v,
        src,
        durationSec:
          Number.isFinite(v.duration) && v.duration > 0
            ? Math.round(v.duration * 10) / 10
            : undefined
      });
    }
    return out;
  }

  async function readLocalUrlAsBase64(url, fallbackMime) {
    if (url.startsWith('data:')) {
      const m = url.match(/^data:([^;]+);base64,(.+)$/);
      if (m) return { mimeType: m[1] || fallbackMime, dataBase64: m[2] };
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
      if (m) return { mimeType: m[1] || blob.type || fallbackMime, dataBase64: m[2] };
    }
    return null;
  }

  async function packageImageItems(items, limit = 6) {
    const inlineImages = [];
    const imageUrls = [];
    for (const item of items.slice(0, limit)) {
      seenPassiveMediaUrls.add(item.src);
      if (item.src.startsWith('blob:') || item.src.startsWith('data:')) {
        try {
          const decoded = await readLocalUrlAsBase64(item.src, 'image/png');
          if (decoded) {
            inlineImages.push(decoded);
            continue;
          }
        } catch {
          // ignore
        }
      }
      imageUrls.push(item.src);
    }
    return { inlineImages, imageUrls };
  }

  async function packageVideoItems(items, limit = 3) {
    const inlineVideos = [];
    const videoUrls = [];
    for (const item of items.slice(0, limit)) {
      seenPassiveMediaUrls.add(item.src);
      if (item.src.startsWith('blob:') || item.src.startsWith('data:')) {
        try {
          const decoded = await readLocalUrlAsBase64(item.src, 'video/mp4');
          if (decoded) {
            inlineVideos.push({ ...decoded, durationSec: item.durationSec });
            continue;
          }
        } catch {
          // ignore
        }
      }
      videoUrls.push({ url: item.src, durationSec: item.durationSec });
    }
    return { inlineVideos, videoUrls };
  }

  async function waitAndCollectGeneratedImages(params) {
    const { requestId, baselineUrls = [], candidateCount = 4 } = params;
    const baselineSet = new Set(baselineUrls);
    for (const refUrl of knownReferenceMediaUrls) baselineSet.add(refUrl);
    const verifiedGeneratedUrls = new Set();
    const targetBatchCount = Math.max(1, Math.min(4, candidateCount));
    activeFlowJobCount += 1;
    try {
      const startedAt = Date.now();
      const maxWaitMs = 135000;
      let firstNewSeenAt = 0;
      let lastCountChangeAt = Date.now();
      let lastSeenCount = 0;
      let lastProgressAt = 0;

      while (Date.now() - startedAt < maxWaitMs) {
        await sleep(550);
        const now = Date.now();
        const rawFresh = collectPageImages(180).filter((item) => !baselineSet.has(item.src));

        // Visually check any newly spotted gallery URLs against this job's uploaded reference masters via service worker.
        // Prevents a delayed uploaded reference master (whose CDN URL arrives after submit) from fooling the collector!
        const unchecked = rawFresh.filter((item) => !verifiedGeneratedUrls.has(item.src));
        if (unchecked.length > 0) {
          const checkPayload = [];
          for (const item of unchecked.slice(0, 8)) {
            if (item.src.startsWith('blob:') || item.src.startsWith('data:')) {
              const decoded = await readLocalUrlAsBase64(item.src, 'image/png').catch(() => null);
              checkPayload.push({
                url: item.src,
                dataBase64: decoded ? decoded.dataBase64 : '',
                mimeType: decoded ? decoded.mimeType : ''
              });
            } else {
              checkPayload.push({ url: item.src });
            }
          }
          const checkRes = await sendRuntimeMessageWithReply({
            type: 'ext:filter_flow_candidate_urls',
            requestId,
            items: checkPayload
          });
          if (checkRes && checkRes.ok) {
            for (const badUrl of checkRes.rejectedUrls || []) {
              baselineSet.add(badUrl);
              knownReferenceMediaUrls.add(badUrl);
              seenPassiveMediaUrls.add(badUrl);
            }
            for (const goodUrl of checkRes.acceptedUrls || []) {
              verifiedGeneratedUrls.add(goodUrl);
            }
          } else {
            for (const item of unchecked) {
              verifiedGeneratedUrls.add(item.src);
            }
          }
        }

        const fresh = collectPageImages(180).filter((item) => !baselineSet.has(item.src));

        if (fresh.length !== lastSeenCount) {
          lastSeenCount = fresh.length;
          lastCountChangeAt = now;
          if (fresh.length > 0 && firstNewSeenAt === 0) {
            firstNewSeenAt = now;
          }
        }

        if (now - lastProgressAt >= 3000) {
          lastProgressAt = now;
          const sec = Math.round((now - startedAt) / 1000);
          safeSendRuntimeMessage({
            type: 'ext:job_progress',
            requestId,
            statusText:
              fresh.length > 0
                ? `Google Flow 已出 ${fresh.length} 张新候选图，正在校验并拉回选片灯箱…`
                : `Google Flow 正在云端渲染候选图片（已耗时 ${sec}s）…`
          });
        }

        if (fresh.length >= targetBatchCount && now - lastCountChangeAt >= 1800) {
          const packed = await packageImageItems(fresh, 6);
          safeSendRuntimeMessage({
            type: 'ext:flow_images_done',
            requestId,
            ok: true,
            tabUrl: location.href,
            ...packed,
            message: `Google Flow 已生成 ${fresh.length} 张候选图并自动拉回选片灯箱`
          });
          return;
        }

        const stillGenerating = locateFlowComposerTargets(false, true).generatingIndicatorVisible;
        if (
          fresh.length > 0 &&
          firstNewSeenAt > 0 &&
          !stillGenerating &&
          now - startedAt >= 26000 &&
          now - firstNewSeenAt >= 12000 &&
          now - lastCountChangeAt >= 4500
        ) {
          const packed = await packageImageItems(fresh, 6);
          safeSendRuntimeMessage({
            type: 'ext:flow_images_done',
            requestId,
            ok: true,
            tabUrl: location.href,
            ...packed,
            message: `Google Flow 已生成 ${fresh.length} 张候选图并自动拉回选片灯箱`
          });
          return;
        }
      }

      safeSendRuntimeMessage({
        type: 'ext:flow_images_done',
        requestId,
        ok: true,
        openedOnly: true,
        tabUrl: location.href,
        inlineImages: [],
        imageUrls: [],
        message: 'Flow 仍在云端生成中，出图后可点「⚡ 吸取 Flow 新图」纯净拉回。'
      });
    } finally {
      activeFlowJobCount = Math.max(0, activeFlowJobCount - 1);
    }
  }

  // Keep the generated result in its originating tab until the workstation confirms delivery.
  // Retrying a receipt must never submit another generation.
  async function deliverCollectedVideo(payload) {
    const deadline = Date.now() + 100_000;
    do {
      const receipt = await sendRuntimeMessageWithReply(payload);
      if (receipt?.ok || receipt?.terminal) return;
      await sleep(2500);
    } while (Date.now() < deadline);
  }

  async function waitAndCollectGeneratedVideos(params) {
    const { requestId, baselineUrls = [] } = params;
    const baselineSet = new Set(baselineUrls);
    activeFlowJobCount += 1;
    try {
      const startedAt = Date.now();
      const maxWaitMs = 200000;
      let lastProgressAt = 0;

      while (Date.now() - startedAt < maxWaitMs) {
        await sleep(1000);
        const now = Date.now();
        const fresh = collectPageVideos().filter((v) => !baselineSet.has(v.src));
        if (fresh.length > 0) {
          await sleep(1500);
          const settled = collectPageVideos().filter((v) => !baselineSet.has(v.src));
          const packed = await packageVideoItems(settled, 3);
          for (const item of settled) seenPassiveMediaUrls.add(item.src);
          await deliverCollectedVideo({
            type: 'ext:flow_video_done',
            requestId,
            ok: true,
            tabUrl: location.href,
            ...packed,
            message: `Google Flow 已渲染 ${settled.length} 条视频并自动挂载`
          });
          return;
        }

        if (now - lastProgressAt >= 4000) {
          lastProgressAt = now;
          const sec = Math.round((now - startedAt) / 1000);
          safeSendRuntimeMessage({
            type: 'ext:job_progress',
            requestId,
            statusText: `Google Flow 正在渲染视频镜头（已耗时 ${sec}s）…`
          });
        }
      }

      // Mutations after the initial polling window may still deliver the same render.
      // Keep the original request and pre-submit baseline; other gallery videos stay on the page.
      const late = { requestId, baselineSet };
      lateVideo = late;
      safeSendRuntimeMessage({ type: 'ext:job_progress', requestId, statusText: 'Flow 仍在渲染，继续等待原镜头回片。' });
      setTimeout(() => {
        if (lateVideo !== late) return;
        lateVideo = null;
        void deliverCollectedVideo({ type: 'ext:flow_video_done', requestId, ok: true, openedOnly: true,
          message: 'Flow 仍在渲染，完成后可从原镜头点击「吸取当前页视频」。' });
      }, 100_000);
    } finally {
      activeFlowJobCount = Math.max(0, activeFlowJobCount - 1);
    }
  }

  async function pullCurrentFlowAssets() {
    // Exclude known uploaded reference master URLs and pull top 12 newest gallery images so the backend
    // perceptual deduplicator can skip any remaining uploaded masters / prior shots and still get all new frames.
    const imgs = collectPageImages(180).filter((item) => !knownReferenceMediaUrls.has(item.src));
    const vids = collectPageVideos();
    const packedImgs = await packageImageItems(imgs.slice(0, 12), 12);
    const packedVids = await packageVideoItems(vids.slice(0, 3), 3);
    return {
      ok: true,
      connector: 'flow',
      tabUrl: location.href,
      ...packedImgs,
      ...packedVids,
      message: `已扫描 Flow 顶部 ${Math.min(imgs.length, 12)} 张图、${Math.min(vids.length, 3)} 条视频`
    };
  }

  function installPassiveFlowSniffer() {
    if (!manualSubmitListenersInstalled && typeof document.addEventListener === 'function') {
      manualSubmitListenersInstalled = true;
      onManualSubmitClickRef = (ev) => {
        if (activeDriveSuppressCount > 0 || activeFlowJobCount > 0) return;
        const snap = locateFlowComposerTargets(true, true);
        const submitEl = snap._submitBtnEl;
        if (!submitEl) return;
        const target = ev.target;
        const hit =
          target === submitEl ||
          (typeof submitEl.contains === 'function' && submitEl.contains(target)) ||
          (typeof ev.composedPath === 'function' && ev.composedPath().includes(submitEl));
        if (hit && !snap.submitDisabled) {
          recordManualSubmitEpoch();
        }
      };
      onManualSubmitKeydownRef = (ev) => {
        if (activeDriveSuppressCount > 0 || activeFlowJobCount > 0) return;
        if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
        const resolved = resolveFlowPromptElement();
        if (!resolved || !resolved.el) return;
        const target = ev.target;
        if (target === resolved.el || (typeof resolved.el.contains === 'function' && resolved.el.contains(target))) {
          recordManualSubmitEpoch();
        }
      };
      document.addEventListener('click', onManualSubmitClickRef, true);
      document.addEventListener('keydown', onManualSubmitKeydownRef, true);
    }

    // Hydrate current active slot lease from service worker on page mount
    void sendRuntimeMessageWithReply({ type: 'ext:get_active_slot' }).then((resp) => {
      if (resp && resp.ok) {
        activeSlotLease = resp.lease || null;
        renderSlotHudPill();
      }
    });

    setTimeout(() => {
      for (const item of collectPageImages(180)) seenPassiveMediaUrls.add(item.src);
      for (const item of collectPageVideos()) seenPassiveMediaUrls.add(item.src);
      passiveBaselineReady = true;
    }, 3500);

    let debounceTimer = null;
    passiveObserver = new MutationObserver(() => {
      if (!passiveBaselineReady || activeFlowJobCount > 0 || activeDriveSuppressCount > 0) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (activeFlowJobCount > 0 || activeDriveSuppressCount > 0) return;
        void (async () => {
          // 1. Late-arriving video for an explicit timed-out RPC job stays strictly pinned to its requestId
          if (lateVideo) {
            const target = lateVideo;
            const newVids = collectPageVideos().filter((item) => !target.baselineSet.has(item.src));
            if (newVids.length > 0) {
              lateVideo = null;
              const packedVids = await packageVideoItems(newVids, 2);
              await deliverCollectedVideo({
                type: 'ext:flow_video_done',
                requestId: target.requestId,
                ok: true,
                tabUrl: location.href,
                ...packedVids
              });
            }
            return;
          }

          // 2. General v2.5.0 Passive Auto-Catch (manual tweaks / manual -> clicks / light dispatch)
          const freshImages = collectPageImages(180).filter(
            (item) => !seenPassiveMediaUrls.has(item.src) && !knownReferenceMediaUrls.has(item.src)
          );
          const freshVideos = collectPageVideos().filter(
            (item) => !seenPassiveMediaUrls.has(item.src)
          );
          if (freshImages.length === 0 && freshVideos.length === 0) return;

          const leaseId = resolvePassiveLeaseId();

          // Stream blob: videos in 4MB Base64 chunks over Port; send HTTPS video URLs via passive_media
          const httpsVideos = [];
          for (const vid of freshVideos.slice(0, 3)) {
            seenPassiveMediaUrls.add(vid.src);
            if (vid.src.startsWith('blob:')) {
              const streamed = await streamBlobViaPort({
                url: vid.src,
                kind: 'video',
                connector: 'flow',
                leaseId,
                fallbackMime: 'video/mp4',
                durationSec: vid.durationSec
              });
              if (!streamed) {
                httpsVideos.push(vid);
              }
            } else {
              httpsVideos.push(vid);
            }
          }

          const packedImgs = freshImages.length > 0
            ? await packageImageItems(freshImages.slice(0, 6), 6)
            : { inlineImages: [], imageUrls: [] };
          const packedVids = httpsVideos.length > 0
            ? await packageVideoItems(httpsVideos, 3)
            : { inlineVideos: [], videoUrls: [] };

          const totalRemaining =
            packedImgs.inlineImages.length +
            packedImgs.imageUrls.length +
            packedVids.inlineVideos.length +
            packedVids.videoUrls.length;
          if (totalRemaining > 0) {
            safeSendRuntimeMessage({
              type: 'ext:passive_media',
              connector: 'flow',
              leaseId,
              tabUrl: location.href,
              ...packedImgs,
              ...packedVids
            });
          }
        })();
      }, 2200);
    });

    if (document.body) {
      passiveObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
      });
    }
  }

  function blurCompetingControlFocus(targetEl) {
    const active = document.activeElement;
    if (!active || active === document.body || active === targetEl) return;
    if (targetEl && typeof targetEl.contains === 'function' && targetEl.contains(active)) return;
    const role = typeof active.getAttribute === 'function' ? active.getAttribute('role') || '' : '';
    const tag = active.tagName ? active.tagName.toLowerCase() : '';
    if (tag === 'button' || role === 'button' || role === 'menuitem') {
      try {
        if (typeof active.blur === 'function') active.blur();
      } catch {
        // ignore blur failure
      }
    }
  }

  function focusPromptElementDom() {
    let resolved = resolveFlowPromptElement();
    if (!resolved) return null;

    if (resolved.isPlaceholderWrapper) {
      blurCompetingControlFocus(resolved.el);
      clickElementDom(resolved.el);
      resolved = resolveFlowPromptElement() || resolved;
    }

    const el = resolved.el;
    blurCompetingControlFocus(el);
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        // ignore focus error
      }
    }
    clickElementDom(el);

    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && el.isContentEditable && typeof document.createRange === 'function') {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // ignore caret placement error
    }

    return locateFlowComposerTargets();
  }

  function setNativeInputValue(el, value) {
    if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
      try {
        el._valueTracker.setValue('');
      } catch {
        // ignore
      }
    }
    const proto =
      el.tagName && el.tagName.toLowerCase() === 'textarea'
        ? window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement && window.HTMLInputElement.prototype;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function writeEditablePromptDom(el, text) {
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        // ignore
      }
    }

    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && typeof document.createRange === 'function') {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // ignore selection error
    }

    let pasteDispatched = false;
    try {
      el.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: 'insertFromPaste',
          data: text
        })
      );
      if (typeof ClipboardEvent === 'function' && typeof DataTransfer === 'function') {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        const pasteEv = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        el.dispatchEvent(pasteEv);
        pasteDispatched = true;
      }
    } catch {
      // fall through to structural DOM write
    }

    if (!pasteDispatched || !readPromptElementText(el)) {
      if (typeof document.createElement === 'function' && typeof el.replaceChildren === 'function') {
        const lines = String(text || '').split(/\r?\n/);
        const nodes = lines.map((line) => {
          const p = document.createElement('p');
          p.textContent = line;
          return p;
        });
        el.replaceChildren(...nodes);
      } else {
        el.textContent = text;
      }
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      } catch {
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function normalizeFlowCompareText(raw) {
    return String(raw || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function ensureFlowPromptFilledDom(rawPrompt) {
    const targetText = String(rawPrompt || '').trim();
    const initialSnap = locateFlowComposerTargets();
    if (!targetText) {
      return { ok: true, filled: Boolean(initialSnap.promptCurrentText), usedFallback: false, ...initialSnap };
    }
    const expectedFlat = normalizeFlowCompareText(targetText);
    if (normalizeFlowCompareText(initialSnap.promptCurrentText) === expectedFlat) {
      return { ok: true, filled: true, usedFallback: false, ...initialSnap };
    }

    focusPromptElementDom();
    const resolved = resolveFlowPromptElement();
    if (!resolved || !resolved.el) {
      const miss = locateFlowComposerTargets();
      return { ok: true, filled: false, usedFallback: false, ...miss };
    }

    const el = resolved.el;
    if (el.value !== undefined && typeof el.value === 'string') {
      setNativeInputValue(el, targetText);
    } else if (
      el.isContentEditable ||
      (typeof el.getAttribute === 'function' &&
        el.getAttribute('contenteditable') !== null &&
        el.getAttribute('contenteditable') !== 'false')
    ) {
      writeEditablePromptDom(el, targetText);
    }

    const afterSnap = locateFlowComposerTargets();
    return {
      ok: true,
      filled: normalizeFlowCompareText(afterSnap.promptCurrentText) === expectedFlat,
      usedFallback: true,
      ...afterSnap
    };
  }

  let activeSubmitProbe = null;

  function teardownSubmitProbe() {
    if (!activeSubmitProbe) return;
    const prev = activeSubmitProbe;
    activeSubmitProbe = null;
    if (prev.timer) clearTimeout(prev.timer);
    try {
      document.removeEventListener('pointerdown', prev.onPointerDown, true);
      document.removeEventListener('click', prev.onClick, true);
    } catch {
      // ignore
    }
  }

  function describeProbeEventTarget(target) {
    if (!target || target.nodeType !== 1) return '';
    const tag = (target.tagName || '').toLowerCase();
    const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') || '' : '';
    const txt = (target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    return `${tag}${role ? `[${role}]` : ''}${txt ? `:${txt}` : ''}`;
  }

  function armFlowSubmitProbe() {
    teardownSubmitProbe();
    const snap = locateFlowComposerTargets(true, true);
    const submitEl = snap._submitBtnEl || null;
    if (!submitEl || typeof document.addEventListener !== 'function') {
      return { ok: true, armed: false };
    }
    const state = {
      armed: true,
      buttonReceivedClick: false,
      buttonReceivedPointerDown: false,
      anyDocumentClick: false,
      hitTag: '',
      timer: null,
      onPointerDown: null,
      onClick: null
    };
    const matchesSubmit = (ev) => {
      if (typeof ev.composedPath === 'function') {
        const path = ev.composedPath();
        if (Array.isArray(path) && path.includes(submitEl)) return true;
      }
      const t = ev.target;
      return Boolean(t && (t === submitEl || (typeof submitEl.contains === 'function' && submitEl.contains(t))));
    };
    state.onPointerDown = (ev) => {
      if (!state.hitTag) state.hitTag = describeProbeEventTarget(ev.target);
      if (matchesSubmit(ev)) {
        state.buttonReceivedPointerDown = true;
      }
    };
    state.onClick = (ev) => {
      state.anyDocumentClick = true;
      state.hitTag = describeProbeEventTarget(ev.target) || state.hitTag;
      if (matchesSubmit(ev)) {
        state.buttonReceivedClick = true;
      }
    };
    document.addEventListener('pointerdown', state.onPointerDown, true);
    document.addEventListener('click', state.onClick, true);
    state.timer = setTimeout(() => {
      if (activeSubmitProbe === state) teardownSubmitProbe();
    }, 5000);
    activeSubmitProbe = state;
    return { ok: true, armed: true };
  }

  function readAndDisarmFlowSubmitProbe() {
    if (!activeSubmitProbe) {
      return { ok: true, armed: false, buttonReceivedClick: false, buttonReceivedPointerDown: false, anyDocumentClick: false, hitTag: '' };
    }
    const result = {
      ok: true,
      armed: true,
      buttonReceivedClick: activeSubmitProbe.buttonReceivedClick,
      buttonReceivedPointerDown: activeSubmitProbe.buttonReceivedPointerDown,
      anyDocumentClick: activeSubmitProbe.anyDocumentClick,
      hitTag: activeSubmitProbe.hitTag
    };
    teardownSubmitProbe();
    return result;
  }

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'ext:active_slot_update') {
      activeSlotLease = message.lease || null;
      renderSlotHudPill();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'ext:ping' || message.type === 'ext:check_state') {
      const ui = locateFlowComposerTargets();
      sendResponse({
        ok: true,
        page: 'flow',
        scriptVersion: FLOW_SCRIPT_VERSION,
        ready: !ui.signInVisible,
        hasInput: Boolean(ui.promptPoint),
        signInVisible: ui.signInVisible,
        url: location.href
      });
      return false;
    }

    if (message.type === 'ext:locate_flow_ui') {
      sendResponse({
        ...locateFlowComposerTargets(),
        baselineImageUrls: collectPageImages(180).map((i) => i.src),
        baselineVideoUrls: collectPageVideos().map((v) => v.src)
      });
      return false;
    }

    if (message.type === 'ext:focus_flow_prompt') {
      const focused = focusPromptElementDom();
      sendResponse(
        focused || {
          ...locateFlowComposerTargets(),
          baselineImageUrls: collectPageImages(180).map((i) => i.src),
          baselineVideoUrls: collectPageVideos().map((v) => v.src)
        }
      );
      return false;
    }

    if (message.type === 'ext:ensure_flow_prompt_filled') {
      sendResponse(ensureFlowPromptFilledDom(message.prompt));
      return false;
    }

    if (message.type === 'ext:arm_flow_submit_probe') {
      sendResponse(armFlowSubmitProbe());
      return false;
    }

    if (message.type === 'ext:read_flow_submit_probe') {
      sendResponse(readAndDisarmFlowSubmitProbe());
      return false;
    }

    if (message.type === 'ext:click_flow_submit_dom') {
      const snap = locateFlowComposerTargets(true, true);
      const submitEl = snap._submitBtnEl;
      delete snap._promptEl;
      delete snap._specPillEl;
      delete snap._submitBtnEl;
      delete snap._plusBtnEl;
      delete snap._composerContainer;
      if (submitEl && !snap.submitDisabled) {
        clickElementDom(submitEl);
        sendResponse({ ok: true, clicked: true, ...snap });
      } else {
        sendResponse({ ok: true, clicked: false, ...snap });
      }
      return false;
    }

    if (message.type === 'ext:locate_flow_popover') {
      sendResponse(
        locatePopoverOptionPoints(message.mode, message.aspectRatio, Boolean(message.alsoClickDom))
      );
      return false;
    }

    if (message.type === 'ext:locate_flow_project_entry') {
      sendResponse(locateProjectEntryPoint(Boolean(message.alsoClickDom)));
      return false;
    }

    if (message.type === 'ext:attach_flow_files') {
      void (async () => {
        const res = await injectAttachmentsIfAny(message.attachments);
        sendResponse({ ok: true, ...res });
      })();
      return true;
    }

    if (message.type === 'ext:inject_flow_file_input_only') {
      void (async () => {
        const files = buildFilesFromAttachments(message.attachments);
        const before = countComposerAttachedRefs().attachedCount;
        const target = before + files.length;
        const fileRes = await injectFilesIntoFileInputs(files, before, target);
        const finalState = countComposerAttachedRefs();
        sendResponse({
          ok: true,
          attached: finalState.attachedCount > before,
          addedCount: Math.max(0, finalState.attachedCount - before),
          attachedCount: finalState.attachedCount,
          uploadingCount: finalState.uploadingCount,
          used: fileRes.used
        });
      })();
      return true;
    }

    if (message.type === 'ext:locate_flow_upload_trigger') {
      const trig = locateFlowUploadTrigger();
      delete trig._confirmEl;
      sendResponse(trig);
      return false;
    }

    if (message.type === 'ext:flow_drive_start') {
      activeDriveSuppressCount += 1;
      markCurrentFlowMediaAsSeen();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'ext:flow_drive_end') {
      markCurrentFlowMediaAsSeen();
      activeDriveSuppressCount = Math.max(0, activeDriveSuppressCount - 1);
      sendResponse({
        ok: true,
        baselineImageUrls: collectPageImages(180).map((i) => i.src),
        baselineVideoUrls: collectPageVideos().map((v) => v.src)
      });
      return false;
    }

    if (message.type === 'ext:count_flow_composer_refs') {
      sendResponse({ ok: true, ...countComposerAttachedRefs() });
      return false;
    }

    if (message.type === 'ext:wait_flow_images') {
      sendResponse({ accepted: true });
      void waitAndCollectGeneratedImages(message);
      return false;
    }

    if (message.type === 'ext:wait_flow_videos') {
      sendResponse({ accepted: true });
      void waitAndCollectGeneratedVideos(message);
      return false;
    }

    if (message.type === 'ext:pull_assets') {
      void (async () => {
        try {
          sendResponse(await pullCurrentFlowAssets());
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

  installPassiveFlowSniffer();
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  globalThis.__stagecutFlowCleanup = () => {
    teardownSubmitProbe();
    if (manualSubmitListenersInstalled && typeof document.removeEventListener === 'function') {
      if (onManualSubmitClickRef) document.removeEventListener('click', onManualSubmitClickRef, true);
      if (onManualSubmitKeydownRef) document.removeEventListener('keydown', onManualSubmitKeydownRef, true);
      manualSubmitListenersInstalled = false;
    }
    try {
      const hud = typeof document !== 'undefined' && document.getElementById('stagecut-slot-hud');
      if (hud && hud.parentNode) hud.parentNode.removeChild(hud);
    } catch {
      // ignore
    }
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    if (passiveObserver) {
      passiveObserver.disconnect();
      passiveObserver = null;
    }
  };
})();
