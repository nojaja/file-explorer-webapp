import { cp } from 'node:fs/promises';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  publicDir: false,
  build: {
    lib: {
      entry: 'src/frontend/js/index.ts',
      name: 'FileExplorer',
      formats: ['iife'],
      fileName: () => 'frontend.bundle.js',
    },
  },
  plugins: [{
    name: 'copy-handlebars-templates',
    async writeBundle() {
      await cp('src/frontend/assets', 'dist/assets', { recursive: true });
    },
  }],
});
