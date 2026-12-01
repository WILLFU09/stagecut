import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');
const SOURCE_SVG = path.join(
  REPO_ROOT,
  'extensions',
  'stagecut-antigravity-plugin',
  'assets',
  'logo.svg',
);
const OUT_DIR = path.join(REPO_ROOT, 'desktop', 'icons');
const CINDY_ICON_PATH = path.join(
  REPO_ROOT,
  'extensions',
  'stagecut-cindy-plugin',
  'assets',
  'icon.png',
);
const BRIDGE_ICONS_DIR = path.join(
  REPO_ROOT,
  'extensions',
  'stagecut-gemini-bridge',
  'icons',
);
const PUBLIC_FAVICON_SVG = path.join(REPO_ROOT, 'public', 'favicon.svg');
const RENDERER_SCRIPT = path.join(REPO_ROOT, 'tools', '_render_icons_electron.cjs');
const ALL_SIZES = [512, 256, 128, 64, 48, 32, 16];

/**
 * Encodes an array of PNG buffers (sorted or arbitrary square sizes) into a valid
 * multi-size Windows .ico container (PNG-in-ICO format supported by Vista/Win10/Win11 & rcedit).
 */
function buildIcoFromPngBuffers(entries) {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);

  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Icon type
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  for (let i = 0; i < count; i += 1) {
    const { size, png } = entries[i];
    const dirOff = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, dirOff); // 0 represents 256px
    header.writeUInt8(size >= 256 ? 0 : size, dirOff + 1);
    header.writeUInt8(0, dirOff + 2); // Color palette
    header.writeUInt8(0, dirOff + 3); // Reserved
    header.writeUInt16LE(1, dirOff + 4); // Color planes
    header.writeUInt16LE(32, dirOff + 6); // Bits per pixel
    header.writeUInt32LE(png.length, dirOff + 8);
    header.writeUInt32LE(offset, dirOff + 12);
    offset += png.length;
  }

  return Buffer.concat([header, ...entries.map((e) => e.png)]);
}

function findElectronBinary() {
  try {
    const pkgDir = path.dirname(require.resolve('electron/package.json'));
    const pathTxt = path.join(pkgDir, 'path.txt');
    if (!fsSync.existsSync(pathTxt)) {
      return null;
    }
    const relBin = fsSync.readFileSync(pathTxt, 'utf8').trim();
    const absBin = path.join(pkgDir, 'dist', relBin);
    if (relBin && fsSync.existsSync(absBin)) {
      return absBin;
    }
  } catch {
    // Electron binary not installed in this environment
  }
  return null;
}

function findChromiumBinary() {
  const candidates = [
    process.env.SC_CHROME_BIN,
    process.env.CHROME_PATH,
    // Windows Chrome & Edge
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')
      : '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    // Linux
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function renderWithElectron(electronBinary, svgText) {
  const helperCode = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const outDir = process.env.SC_ICON_OUT_DIR;
const svgBase64 = process.env.SC_ICON_SVG_B64;
const sizes = ${JSON.stringify(ALL_SIZES)};

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false },
  });

  const html = \`<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">
    <canvas id="c" width="512" height="512"></canvas>
    <script>
      window.renderSize = (size, dataUrl) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.getElementById('c');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.clearRect(0, 0, size, size);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, size, size);
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = reject;
        img.src = dataUrl;
      });
    </script>
  </body></html>\`;

  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  const dataUrl = 'data:image/svg+xml;base64,' + svgBase64;

  for (const size of sizes) {
    const pngDataUrl = await win.webContents.executeJavaScript(
      \`window.renderSize(\${size}, \${JSON.stringify(dataUrl)})\`
    );
    const base64 = pngDataUrl.replace(/^data:image\\/png;base64,/, '');
    fs.writeFileSync(path.join(outDir, \`icon-\${size}.png\`), Buffer.from(base64, 'base64'));
  }

  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
`;

  await fs.writeFile(RENDERER_SCRIPT, helperCode, 'utf8');
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(electronBinary, [RENDERER_SCRIPT], {
        env: {
          ...process.env,
          SC_ICON_OUT_DIR: OUT_DIR,
          SC_ICON_SVG_B64: Buffer.from(svgText, 'utf8').toString('base64'),
        },
        stdio: 'inherit',
        windowsHide: true,
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Electron icon renderer exited with code ${code}`));
      });
    });
  } finally {
    await fs.rm(RENDERER_SCRIPT, { force: true }).catch(() => undefined);
  }
}

async function renderWithChromiumHeadless(chromiumBinary, svgText) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-icon-render-'));
  const htmlPath = path.join(tmpDir, 'render.html');
  const svgBase64 = Buffer.from(svgText, 'utf8').toString('base64');

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:transparent;">
<pre id="out"></pre>
<script>
(() => {
  const sizes = ${JSON.stringify(ALL_SIZES)};
  const dataUrl = 'data:image/svg+xml;base64,${svgBase64}';
  const img = new Image();
  img.onload = () => {
    const result = {};
    // Render high-res supersampled master first for silky downscaling on small icon sizes
    const master = document.createElement('canvas');
    master.width = 1024;
    master.height = 1024;
    const mctx = master.getContext('2d');
    mctx.clearRect(0, 0, 1024, 1024);
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(img, 0, 0, 1024, 1024);

    for (const size of sizes) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (size >= 128) {
        ctx.drawImage(img, 0, 0, size, size);
      } else {
        // Two-step supersample downscale keeps 16px/32px/48px ultra crisp
        let src = master;
        let cur = 1024;
        while (cur / 2 >= size * 2) {
          const next = cur / 2;
          const step = document.createElement('canvas');
          step.width = next;
          step.height = next;
          const sctx = step.getContext('2d');
          sctx.imageSmoothingEnabled = true;
          sctx.imageSmoothingQuality = 'high';
          sctx.drawImage(src, 0, 0, next, next);
          src = step;
          cur = next;
        }
        ctx.drawImage(src, 0, 0, size, size);
      }
      result[String(size)] = canvas.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '');
    }
    document.getElementById('out').textContent = JSON.stringify(result);
  };
  img.onerror = () => {
    document.getElementById('out').textContent = JSON.stringify({ error: 'SVG load failed' });
  };
  img.src = dataUrl;
})();
</script>
</body>
</html>`;

  try {
    await fs.writeFile(htmlPath, html, 'utf8');
    const stdout = await new Promise((resolve, reject) => {
      const child = spawn(
        chromiumBinary,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--virtual-time-budget=3000',
          '--dump-dom',
          pathToFileURL(htmlPath).href,
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        err += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`Chromium headless exited with code ${code}: ${err.slice(0, 400)}`));
      });
    });

    const match = stdout.match(/<pre id="out">([\s\S]*?)<\/pre>/i);
    if (!match || !match[1]) {
      throw new Error('Chromium headless returned empty icon output');
    }
    const decodedJson = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    const map = JSON.parse(decodedJson);
    if (map.error) {
      throw new Error(map.error);
    }

    for (const size of ALL_SIZES) {
      const b64 = map[String(size)];
      if (typeof b64 !== 'string' || b64.length < 32) {
        throw new Error(`Missing rendered PNG for size ${size}`);
      }
      await fs.writeFile(path.join(OUT_DIR, `icon-${size}.png`), Buffer.from(b64, 'base64'));
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.mkdir(path.dirname(CINDY_ICON_PATH), { recursive: true });
  await fs.mkdir(BRIDGE_ICONS_DIR, { recursive: true });
  await fs.mkdir(path.dirname(PUBLIC_FAVICON_SVG), { recursive: true });

  const svgText = await fs.readFile(SOURCE_SVG, 'utf8');
  const electronBinary = findElectronBinary();
  let engineLabel = 'electron';

  if (electronBinary) {
    await renderWithElectron(electronBinary, svgText);
  } else {
    const chromiumBinary = findChromiumBinary();
    if (!chromiumBinary) {
      throw new Error(
        'Neither Electron binary nor Chrome/Edge headless binary was found to rasterize logo.svg.',
      );
    }
    engineLabel = path.basename(chromiumBinary);
    await renderWithChromiumHeadless(chromiumBinary, svgText);
  }

  const icoSizes = [256, 128, 64, 48, 32, 16];
  const icoEntries = [];
  for (const size of icoSizes) {
    const png = await fs.readFile(path.join(OUT_DIR, `icon-${size}.png`));
    icoEntries.push({ size, png });
  }

  const icoBuf = buildIcoFromPngBuffers(icoEntries);
  await fs.writeFile(path.join(OUT_DIR, 'icon.ico'), icoBuf);
  await fs.copyFile(path.join(OUT_DIR, 'icon-512.png'), path.join(OUT_DIR, 'icon.png'));
  await fs.copyFile(path.join(OUT_DIR, 'icon-32.png'), path.join(OUT_DIR, 'tray.png'));

  // Sync Cindy plugin icon, Chrome/Edge extension icons, and web favicon from the same single source
  await fs.copyFile(path.join(OUT_DIR, 'icon-512.png'), CINDY_ICON_PATH);
  await fs.copyFile(path.join(OUT_DIR, 'icon-128.png'), path.join(BRIDGE_ICONS_DIR, 'icon-128.png'));
  await fs.copyFile(path.join(OUT_DIR, 'icon-48.png'), path.join(BRIDGE_ICONS_DIR, 'icon-48.png'));
  await fs.copyFile(path.join(OUT_DIR, 'icon-16.png'), path.join(BRIDGE_ICONS_DIR, 'icon-16.png'));
  await fs.writeFile(PUBLIC_FAVICON_SVG, svgText, 'utf8');

  // Clean up intermediate per-size files so desktop/icons stays tidy
  for (const size of ALL_SIZES) {
    await fs.rm(path.join(OUT_DIR, `icon-${size}.png`), { force: true }).catch(() => undefined);
  }

  console.log(
    `[StageCut] Icons generated via ${engineLabel}: desktop/icons (icon.ico=${(icoBuf.length / 1024).toFixed(1)} KiB, icon.png 512px, tray.png 32px), cindy icon.png, bridge icons (16/48/128px), public/favicon.svg`,
  );
}

main().catch((err) => {
  console.error('[StageCut] Icon build failed:', err);
  process.exit(1);
});
