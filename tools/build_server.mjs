import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleNotices } from './bundle_notices.mjs';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');
const OUT_FILE = path.join(REPO_ROOT, 'dist', 'server', 'server.cjs');

async function main() {
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  const result = await build({
    entryPoints: [path.join(REPO_ROOT, 'src', 'server', 'index.ts')],
    outfile: OUT_FILE,
    bundle: true,
    metafile: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    define: { 'process.env.NODE_ENV': '"production"' },
    sourcemap: false,
    minify: false,
    logLevel: 'info',
    external: ['vite', 'electron'],
    banner: {
      js: '/* StageCut bundled production server (zero tsx/vite runtime dependency) */',
    },
  });
  const inputs = Object.values(result.metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([id]) => id));
  await fs.writeFile(path.join(path.dirname(OUT_FILE), 'THIRD-PARTY-NOTICES.txt'), await bundleNotices(inputs));
  const stat = await fs.stat(OUT_FILE);
  console.log(
    `[StageCut] Server CJS bundle built: ${path.relative(REPO_ROOT, OUT_FILE)} (${(stat.size / 1024).toFixed(1)} KiB)`,
  );
}

main().catch((err) => {
  console.error('[StageCut] Failed to bundle server:', err);
  process.exit(1);
});
