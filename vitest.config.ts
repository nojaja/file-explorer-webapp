import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environmentOptions: { jsdom: { url: 'http://localhost/' } },
    include: ['test/unit/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      thresholds: { branches: 50, functions: 50, lines: 50, statements: 50 },
    },
  },
});
