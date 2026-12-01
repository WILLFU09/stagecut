import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { bundleNotices } from './tools/bundle_notices.mjs';

export default defineConfig({
  plugins: [react(), {
    name: 'stagecut-distribution-notices',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const included = Object.values(bundle).flatMap((item) => item.type === 'chunk'
        ? Object.keys(item.modules).filter((id) => item.modules[id].renderedLength > 0)
        : []);
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.txt', source: await bundleNotices(included) });
    },
  }],
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    target: 'esnext',
  },
  server: {
    hmr: {
      port: 3211,
    },
  },
});
