(() => {
  'use strict';

  if (globalThis.__stagecutColabContentInstalled) {
    return;
  }
  globalThis.__stagecutColabContentInstalled = true;

  function detectColabRuntimeState() {
    const runningNodes = document.querySelectorAll(
      'colab-run-button[running], .cell.running, [aria-label*="Interrupt execution" i], [title*="Interrupt execution" i]'
    );
    if (runningNodes.length > 0) {
      return 'running';
    }
    const errNodes = document.querySelectorAll('.cell.code.error, .output_error');
    if (errNodes.length > 0) {
      return 'error';
    }
    const completedCells = document.querySelectorAll('colab-run-button[executed], .output_subarea img');
    if (completedCells.length > 0) {
      return 'completed';
    }
    return 'idle';
  }

  function checkColabState() {
    return {
      ok: true,
      page: 'colab',
      ready: true,
      colabRuntimeState: detectColabRuntimeState(),
      url: location.href
    };
  }

  async function readDataOrBlobAsBase64(url, fallbackMime) {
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
        reader.onerror = () => reject(new Error('FileReader failed on Colab blob'));
        reader.readAsDataURL(blob);
      });
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (m) return { mimeType: m[1] || blob.type || fallbackMime, dataBase64: m[2] };
    }
    return null;
  }

  async function pullColabOutputAssets() {
    const imgs = Array.from(
      document.querySelectorAll('.output_area img, .output-content img, colab-static-output-renderer img, img')
    );
    const seen = new Set();
    const inlineImages = [];
    const imageUrls = [];

    for (const img of imgs) {
      if (!img || !img.complete) continue;
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      if (/lh3\.googleusercontent\.com\/a\/|\.svg(\?|$)/i.test(src)) continue;
      const w = Math.max(img.naturalWidth || 0, img.width || 0);
      const h = Math.max(img.naturalHeight || 0, img.height || 0);
      if (w < 240 || h < 240) continue;
      seen.add(src);
      if (src.startsWith('data:') || src.startsWith('blob:')) {
        try {
          const decoded = await readDataOrBlobAsBase64(src, 'image/png');
          if (decoded) {
            inlineImages.push(decoded);
            if (inlineImages.length + imageUrls.length >= 6) break;
            continue;
          }
        } catch {
          // ignore
        }
      }
      imageUrls.push(src);
      if (inlineImages.length + imageUrls.length >= 6) break;
    }

    return {
      ok: true,
      connector: 'colab',
      colabState: detectColabRuntimeState(),
      tabUrl: location.href,
      inlineImages,
      imageUrls,
      message:
        inlineImages.length + imageUrls.length > 0
          ? `已从 Colab 输出单元格吸取 ${inlineImages.length + imageUrls.length} 张精修图`
          : '当前 Colab 页面尚未检测到高分辨率输出图片'
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'ext:ping' || message.type === 'ext:check_state') {
      sendResponse(checkColabState());
      return false;
    }

    if (message.type === 'ext:pull_assets') {
      void (async () => {
        try {
          sendResponse(await pullColabOutputAssets());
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
  });
})();
