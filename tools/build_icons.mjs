import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const RENDERER_SCRIPT = path.join(REPO_ROOT, 'tools', '_render_icons_electron.cjs');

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

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const svgText = await fs.readFile(SOURCE_SVG, 'utf8');
  const electronBinary = require('electron');

  // Temporary helper script executed by Electron to rasterize logo.svg cleanly at exact DPI sizes
  const helperCode = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const outDir = process.env.SC_ICON_OUT_DIR;
const svgBase64 = process.env.SC_ICON_SVG_B64;
const sizes = [512, 256, 128, 64, 48, 32, 16];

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
      const child = spawn(String(electronBinary), [RENDERER_SCRIPT], {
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

  // Clean up intermediate per-size files so desktop/icons stays tidy
  for (const size of [512, 256, 128, 64, 48, 32, 16]) {
    await fs.rm(path.join(OUT_DIR, `icon-${size}.png`), { force: true }).catch(() => undefined);
  }

  console.log(
    `[StageCut] Icons generated in ${path.relative(REPO_ROOT, OUT_DIR)} (icon.ico=${(icoBuf.length / 1024).toFixed(1)} KiB, icon.png 512px, tray.png 32px)`,
  );
}

main().catch((err) => {
  console.error('[StageCut] Icon build failed:', err);
  process.exit(1);
});
