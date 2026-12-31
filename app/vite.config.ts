import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { linuxVm } from '../cloud/web/linux-vm';

export default defineConfig({
  plugins: [react(), linuxVm()],
  base: './',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // Shared with cloud/web so both chats agree on what is maths.
      '@cascade/markdown': resolve(__dirname, '../src/core/markdown/index.ts'),
      '@cascade/follow': resolve(__dirname, '../src/core/markdown/browser/follow.ts'),
      '@cascade/speech': resolve(__dirname, '../src/core/speech/browser/index.ts'),
      '@cascade/key-pages': resolve(__dirname, '../src/providers/key-pages.ts'),
      // The sandboxes a run can work in instead of on this computer: the website's.
      '@cascade/sandbox': resolve(__dirname, '../cloud/web/src/sandbox'),
      '@cascade/preview': resolve(__dirname, '../src/preview/browser/index.ts'),
      '@cascade/steering': resolve(__dirname, '../src/core/steering/standing.ts'),
    },
  },
  // The speech worker finds its WebAssembly through import.meta, which only modules have.
  worker: { format: 'es' },
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
  },
});
