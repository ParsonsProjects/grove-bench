import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    outDir: 'dist/preload',
    lib: {
      entry: {
        preload: path.resolve('src/main/preload.ts'),
        // Your page's in the Preview tab. Sandboxed preloads can't load other
        // files, so the two can't share code: Vite would split it off.
        'preview-preload': path.resolve('src/main/preview-preload.ts'),
      },
      formats: ['cjs'],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: ['electron', /^node:/],
    },
    minify: false,
    emptyOutDir: true,
  },
});
