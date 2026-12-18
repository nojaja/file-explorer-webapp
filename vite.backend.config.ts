import { isBuiltin } from 'node:module';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'src/backend/index.ts',
    outDir: 'build',
    target: 'node24',
    sourcemap: true,
    rolldownOptions: {
      external: isBuiltin,
      output: {
        format: 'cjs',
        entryFileNames: 'bundle.cjs',
        codeSplitting: false,
      },
    },
  },
});
