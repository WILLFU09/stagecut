(() => {
  'use strict';

  const FLOW_SCRIPT_VERSION = '2.3.0';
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

  let activeFlowJobCount = 0;
  const seenPassiveMediaUrls = new Set();
  let passiveBaselineReady = false;
  let passiveObserver = null;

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

  function isElementVisible(el, minW = 18, minH = 12) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.pointerEvents === 'none' ||
      Number(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= minW && rect.height >= minH;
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
    /^(image|images|videocam|movie|photo|photo_spark|smart_display|crop_portrait|crop_landscape|crop_16_9|crop_9_16|stay_current_portrait|stay_current_landscape|auto_awesome|spark|check|expand_more|arrow_drop_down|tune|sliders)\b\s*/gi;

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

  /**
   * Locates Google Flow's bottom floating composer bar & controls in both Chinese & English UIs:
   * `[ + ]  您希望创作什么？ / What do you want to create?  [ 视频 · 720p · 8 秒 x4 ]  [🍌]  [ → ]`
   */
  function locateFlowComposerTargets() {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const bottomThreshold = vh * 0.55;

    // 1. Find bottom prompt input or placeholder ("您希望创作什么？" / "What do you want to create?" / textarea / contenteditable)
    let promptEl = null;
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
      const candidates = queryAllDeep(sel).filter((el) => {
        if (!isElementVisible(el, 40, 12)) return false;
        const r = el.getBoundingClientRect();
        // STRICTLY bottom half of viewport — never match the top 🔍 search bar!
        return r.bottom >= bottomThreshold && r.left >= 80 && r.right <= vw - 40;
      });
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
        promptEl = candidates[0];
        break;
      }
    }

    // Fallback: locate by visible placeholder text node ("您希望创作什么？" / "What do you want to create?")
    if (!promptEl) {
      const allBottomEls = queryAllDeep('div, span, p, textarea, input').filter((el) => {
        if (!isElementVisible(el, 40, 12)) return false;
        const r = el.getBoundingClientRect();
        if (r.bottom < bottomThreshold) return false;
        const txt = `${el.getAttribute('placeholder') || ''} ${el.textContent || ''}`.trim();
        return /^(您希望创作什么|你想创作什么|输入提示词|what\s*do\s*you\s*want\s*to\s*create|type\s*a\s*prompt|describe\s*what)/i.test(
          txt
        );
      });
      if (allBottomEls.length > 0) {
        allBottomEls.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
        promptEl = allBottomEls[0];
      }
    }

    // 2. Locate the combined mode/spec pill button ("视频 · 720p · 8 秒 x4" / "图片 · x4" / "图像 · x4")
    const bottomClickables = queryAllDeep(
      'button, [role="button"], [aria-haspopup], [data-state], div[tabindex], span[tabindex]'
    ).filter((el) => {
      if (!isElementVisible(el, 22, 18)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom >= bottomThreshold && r.width <= 360 && r.height <= 64;
    });

    const bottomButtons = queryAllDeep('button, [role="button"]').filter((el) => {
      if (!isElementVisible(el, 22, 20)) return false;
      const r = el.getBoundingClientRect();
      return r.bottom >= bottomThreshold;
    });

    let specPillEl = null;
    let specPillText = '';
    const pillCandidates = [];
    for (const el of bottomClickables) {
      const cleanTxt = getCleanHumanText(el);
      const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const probe = cleanTxt || rawTxt;
      if (
        probe.length >= 2 &&
        probe.length <= 48 &&
        /(视频|图片|图像|video|image)/i.test(probe) &&
        /(·|720p|1080p|4k|秒|\bx[1-4]\b|portrait|landscape|9:16|16:9|crop_)/i.test(rawTxt)
      ) {
        const r = el.getBoundingClientRect();
        pillCandidates.push({ el, text: cleanTxt || probe, area: r.width * r.height });
      }
    }
    if (pillCandidates.length > 0) {
      pillCandidates.sort((a, b) => a.area - b.area);
      specPillEl = pillCandidates[0].el;
      specPillText = pillCandidates[0].text;
    } else {
      for (const el of bottomClickables) {
        const cleanTxt = getCleanHumanText(el);
        if (/^(视频|图片|图像|video|images?)$/i.test(cleanTxt)) {
          specPillEl = el;
          specPillText = cleanTxt;
          break;
        }
      }
    }

    // 3. Locate the rightmost circular submit arrow button (`→` / Generate / Send) on the composer bar
    let submitBtnEl = null;
    const composerRefRect = promptEl
      ? promptEl.getBoundingClientRect()
      : specPillEl
        ? specPillEl.getBoundingClientRect()
        : null;

    if (composerRefRect) {
      const refCenterY = (composerRefRect.top + composerRefRect.bottom) / 2;
      const rightSideBtns = bottomButtons
        .filter((btn) => {
          if (btn === specPillEl) return false;
          const r = btn.getBoundingClientRect();
          const cy = (r.top + r.bottom) / 2;
          // Exclude toggle switch `[role="switch"]` (`🍌` switch)
          if (btn.getAttribute('role') === 'switch') return false;
          return Math.abs(cy - refCenterY) < 52 && r.left > composerRefRect.left + 40;
        })
        .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);

      if (rightSideBtns.length > 0) {
        submitBtnEl = rightSideBtns[0];
      }
    }

    // 4. Locate `+` add-ingredient button on the left of the composer bar
    let plusBtnEl = null;
    if (composerRefRect) {
      const refCenterY = (composerRefRect.top + composerRefRect.bottom) / 2;
      const leftSideBtns = bottomButtons
        .filter((btn) => {
          const r = btn.getBoundingClientRect();
          const cy = (r.top + r.bottom) / 2;
          return Math.abs(cy - refCenterY) < 52 && r.right <= composerRefRect.left + 48 && r.width <= 56;
        })
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
      if (leftSideBtns.length > 0) {
        plusBtnEl = leftSideBtns[0];
      }
    }

    const currentText = promptEl
      ? (promptEl.value !== undefined ? promptEl.value : promptEl.innerText || promptEl.textContent || '').trim()
      : '';
    const isPlaceholderOnly = /^(您希望创作什么[？?]?|你想创作什么[？?]?|what\s*do\s*you\s*want\s*to\s*create\??)$/i.test(
      currentText
    );

    const submitDisabled = submitBtnEl
      ? Boolean(
          submitBtnEl.disabled ||
            submitBtnEl.getAttribute('aria-disabled') === 'true' ||
            submitBtnEl.hasAttribute('disabled')
        )
      : true;

    return {
      ok: true,
      url: location.href,
      inProject: location.pathname.includes('/project/'),
      signInVisible: hasSignInGate(),
      promptPoint: promptEl ? centerOfRect(promptEl.getBoundingClientRect(), 0.25) : null,
      promptCurrentText: isPlaceholderOnly ? '' : currentText,
      specPillPoint: specPillEl ? centerOfRect(specPillEl.getBoundingClientRect(), 0.5) : null,
      specPillText,
      submitPoint: submitBtnEl ? centerOfRect(submitBtnEl.getBoundingClientRect(), 0.5) : null,
      submitDisabled,
      plusPoint: plusBtnEl ? centerOfRect(plusBtnEl.getBoundingClientRect(), 0.5) : null,
      baselineImageCount: collectPageImages(180).length,
      baselineVideoCount: collectPageVideos().length
    };
  }

  /**
   * Locates option buttons inside the opened Flow settings popover (e.g., 图片/图像 vs 视频, 9:16 纵向/竖屏 vs 16:9 横向/横屏).
   * Tests clean human text, aria-label, and Material icon ligatures SEPARATELY so `<button aria-label="图片">图片</button>`
   * or `<button><span class="google-symbols">image</span>图片</button>` always matches cleanly!
   */
  function locatePopoverOptionPoints(mode, aspectRatio, alsoClickDom = false) {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;

    // Exclude the bottom composer bar itself (`specPillEl`) so we click inside the opened popover above it!
    const composerSnapshot = locateFlowComposerTargets();
    const specBarTop = composerSnapshot.specPillPoint ? composerSnapshot.specPillPoint.top - 4 : vh - 42;

    // Prefer open dialog/menu/popover roots if present
    const overlayRoots = queryAllDeep(
      '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], .cdk-overlay-pane, [data-state="open"]'
    ).filter((el) => {
      if (!isElementVisible(el, 80, 44)) return false;
      const r = el.getBoundingClientRect();
      return r.width < vw * 0.85 && r.height < vh * 0.85;
    });

    const rawCandidates = [];
    const selector =
      'button, [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemradio"], [data-state], label, div[tabindex], span';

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
      const r = el.getBoundingClientRect();
      if (r.top < vh * 0.12 || r.top >= specBarTop || r.width > 280 || r.height > 84) continue;
      seen.add(el);
      const cleanTxt = getCleanHumanText(el);
      const ariaTxt = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      candidates.push({
        el,
        cleanTxt,
        ariaTxt,
        rawTxt,
        area: r.width * r.height,
        rect: r
      });
    }

    // Sort smallest interactive elements first (inner `<button>图片</button>` before outer wrapper `<div>图片 视频</div>`)
    candidates.sort((a, b) => a.area - b.area);

    const debugLabels = candidates
      .map((c) => c.cleanTxt || c.ariaTxt)
      .filter((s) => s && s.length <= 24)
      .slice(0, 18);

    let modeItem = null;
    if (mode === 'image' || mode === 'video') {
      const wantImg = mode === 'image';
      const exactRe = wantImg
        ? /^(图片|图像|生图|生成图片|创建图片|文生图|image|images|create\s*images?)$/i
        : /^(视频|生视频|生成视频|创建视频|文生视频|video|videos|create\s*videos?)$/i;
      const containRe = wantImg ? /(图片|图像|\bimages?\b)/i : /(视频|\bvideos?\b)/i;
      const forbidRe = wantImg ? /(视频|\bvideos?\b|720p|1080p|秒)/i : /(图片|图像|\bimages?\b)/i;

      modeItem =
        candidates.find((c) => exactRe.test(c.cleanTxt) || exactRe.test(c.ariaTxt)) ||
        candidates.find(
          (c) =>
            c.cleanTxt.length <= 16 &&
            (containRe.test(c.cleanTxt) || containRe.test(c.ariaTxt)) &&
            !forbidRe.test(c.cleanTxt) &&
            !forbidRe.test(c.ariaTxt)
        );

      if (modeItem && alsoClickDom) {
        try {
          modeItem.el.click();
        } catch {
          // ignore
        }
      }
    }

    let ratioItem = null;
    if (aspectRatio) {
      const wantPortrait = aspectRatio === '9:16';
      const exactRatioRe = wantPortrait
        ? /^(9\s*:\s*16|竖屏|纵向|竖向|竖版|portrait|vertical|9:16\s*竖屏|纵向\s*\(?9:16\)?)$/i
        : /^(16\s*:\s*9|横屏|横向|横版|landscape|horizontal|16:9\s*横屏|横向\s*\(?16:9\)?)$/i;
      const looseRatioRe = wantPortrait
        ? /(9\s*:\s*16|竖屏|纵向|竖向|portrait|crop_portrait|crop_9_16|stay_current_portrait)/i
        : /(16\s*:\s*9|横屏|横向|landscape|crop_landscape|crop_16_9|stay_current_landscape)/i;
      const forbidRatioRe = wantPortrait
        ? /(16\s*:\s*9|横屏|横向|landscape|crop_landscape|crop_16_9)/i
        : /(9\s*:\s*16|竖屏|纵向|portrait|crop_portrait|crop_9_16)/i;

      ratioItem =
        candidates.find((c) => exactRatioRe.test(c.cleanTxt) || exactRatioRe.test(c.ariaTxt)) ||
        candidates.find(
          (c) =>
            c.cleanTxt.length <= 20 &&
            (looseRatioRe.test(c.cleanTxt) || looseRatioRe.test(c.ariaTxt) || looseRatioRe.test(c.rawTxt)) &&
            !forbidRatioRe.test(c.cleanTxt) &&
            !forbidRatioRe.test(c.ariaTxt)
        );

      if (ratioItem && alsoClickDom) {
        try {
          ratioItem.el.click();
        } catch {
          // ignore
        }
      }
    }

    return {
      ok: true,
      modePoint: modeItem ? centerOfRect(modeItem.rect, 0.5) : null,
      ratioPoint: ratioItem ? centerOfRect(ratioItem.rect, 0.5) : null,
      debugLabels
    };
  }

  /**
   * Locates "New project / 新建项目 / NEON SKIN" card if user is on Flow root instead of `/project/<id>`.
   */
  function locateProjectEntryPoint() {
    if (location.pathname.includes('/project/')) {
      return { ok: true, inProject: true, point: null };
    }
    const clickables = queryAllDeep('button, a, [role="button"]').filter((el) => isElementVisible(el, 36, 20));
    const newBtn = clickables.find((el) => {
      const txt = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.replace(/\s+/g, ' ').trim();
      return /^(新建项目|\+\s*新建|创建项目|new\s*project|\+\s*new\s*project|\+\s*new|start\s*creating)$/i.test(txt);
    });
    if (newBtn) {
      return { ok: true, inProject: false, point: centerOfRect(newBtn.getBoundingClientRect(), 0.5) };
    }
    return { ok: true, inProject: false, point: null };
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

  async function injectAttachmentsIfAny(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return false;
    const files = [];
    for (let i = 0; i < attachments.length; i += 1) {
      if (attachments[i] && attachments[i].dataBase64) {
        files.push(base64ToFile(attachments[i], i));
      }
    }
    if (files.length === 0) return false;

    const fileInputs = queryAllDeep('input[type="file"]');
    const imgInput = fileInputs.find((inp) => (inp.accept || '').includes('image')) || fileInputs[0];
    if (imgInput) {
      try {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(f);
        imgInput.files = dt.files;
        imgInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        imgInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        await sleep(600);
        return true;
      } catch {
        // ignore protected file input
      }
    }
    return false;
  }

  function isCandidateFlowImage(img, minDim = 180) {
    if (!img || !img.isConnected || !img.complete) return false;
    const src = img.currentSrc || img.src || '';
    if (!src || /^(chrome-extension:|about:)/i.test(src)) return false;
    if (/\.svg(\?|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src)) return false;
    if (/lh3\.googleusercontent\.com\/a\//i.test(src)) return false; // Google account avatar
    const rect = img.getBoundingClientRect();
    // Ignore tiny icons or left sidebar thumbnails (x < 110)
    if (rect.width > 0 && rect.left < 100 && rect.width < 120) return false;
    const w = Math.max(img.naturalWidth || 0, img.width || 0);
    const h = Math.max(img.naturalHeight || 0, img.height || 0);
    return w >= minDim && h >= minDim;
  }

  function collectPageImages(minDim = 180) {
    const imgs = queryAllDeep('img');
    const seen = new Set();
    const out = [];
    for (const img of imgs) {
      if (!isCandidateFlowImage(img, minDim)) continue;
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      seen.add(src);
      out.push({ img, src });
    }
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
                ? `Google Flow 已出 ${fresh.length} 张候选图，正在拉回选片灯箱…`
                : `Google Flow 正在云端渲染候选图片（已耗时 ${sec}s）…`
          });
        }

        if (
          fresh.length >= Math.max(1, Math.min(4, candidateCount)) &&
          now - lastCountChangeAt >= 1800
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

        if (
          fresh.length > 0 &&
          firstNewSeenAt > 0 &&
          now - firstNewSeenAt >= 8000 &&
          now - lastCountChangeAt >= 2400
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
        message: 'Flow 仍在云端生成中，出图后将自动监听回传，也可点「⚡ 吸取 Flow 新图」拉回。'
      });
    } finally {
      activeFlowJobCount = Math.max(0, activeFlowJobCount - 1);
    }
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
          safeSendRuntimeMessage({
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

      safeSendRuntimeMessage({
        type: 'ext:flow_video_done',
        requestId,
        ok: true,
        openedOnly: true,
        tabUrl: location.href,
        inlineVideos: [],
        videoUrls: [],
        message: 'Flow 视频仍在渲染中，完成后会自动捕获入镜。'
      });
    } finally {
      activeFlowJobCount = Math.max(0, activeFlowJobCount - 1);
    }
  }

  async function pullCurrentFlowAssets() {
    const imgs = collectPageImages(180);
    const vids = collectPageVideos();
    const packedImgs = await packageImageItems(imgs.slice(0, 6), 6);
    const packedVids = await packageVideoItems(vids.slice(0, 3), 3);
    return {
      ok: true,
      connector: 'flow',
      tabUrl: location.href,
      ...packedImgs,
      ...packedVids,
      message: `已从 Flow 画布吸取 ${imgs.slice(0, 6).length} 张图、${vids.slice(0, 3).length} 条视频`
    };
  }

  function installPassiveFlowSniffer() {
    setTimeout(() => {
      for (const item of collectPageImages(180)) seenPassiveMediaUrls.add(item.src);
      for (const item of collectPageVideos()) seenPassiveMediaUrls.add(item.src);
      passiveBaselineReady = true;
    }, 3500);

    let debounceTimer = null;
    passiveObserver = new MutationObserver(() => {
      if (!passiveBaselineReady || activeFlowJobCount > 0) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (activeFlowJobCount > 0) return;
        void (async () => {
          const newImgs = collectPageImages(200).filter((i) => !seenPassiveMediaUrls.has(i.src));
          const newVids = collectPageVideos().filter((v) => !seenPassiveMediaUrls.has(v.src));
          if (newImgs.length === 0 && newVids.length === 0) return;
          const packedImgs = await packageImageItems(newImgs, 4);
          const packedVids = await packageVideoItems(newVids, 2);
          safeSendRuntimeMessage({
            type: 'ext:passive_media',
            connector: 'flow',
            tabUrl: location.href,
            ...packedImgs,
            ...packedVids
          });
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

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (!message || typeof message !== 'object') return false;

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

    if (message.type === 'ext:locate_flow_popover') {
      sendResponse(
        locatePopoverOptionPoints(message.mode, message.aspectRatio, Boolean(message.alsoClickDom))
      );
      return false;
    }

    if (message.type === 'ext:locate_flow_project_entry') {
      sendResponse(locateProjectEntryPoint());
      return false;
    }

    if (message.type === 'ext:attach_flow_files') {
      void (async () => {
        const attached = await injectAttachmentsIfAny(message.attachments);
        sendResponse({ ok: true, attached });
      })();
      return true;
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
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    if (passiveObserver) {
      passiveObserver.disconnect();
      passiveObserver = null;
    }
  };
})();
