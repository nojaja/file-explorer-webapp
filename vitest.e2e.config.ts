import { defineConfig } from 'vitest/config';
import './test/e2e/helpers/getBaseUrl.ts';

const browsers = ['chromium', 'firefox', 'webkit'] as const;
const baseUrl = process.env.E2E_BASE_URL || process.env.BASE_URL || '';

export default defineConfig({
  test: {
    globalSetup: ['./test/e2e/server.ts'],
    // The API suites write to the same storage directory.
    maxWorkers: 1,
    projects: browsers.map((browserName) => ({
      test: {
        name: browserName,
        include: ['test/e2e/**/*.test.ts', 'test/e2e/**/*.spec.ts'],
        provide: { browserName },
        env: { E2E_BASE_URL: baseUrl },
        testTimeout: 30_000,
        hookTimeout: 30_000,
        retry: process.env.CI ? 2 : 0,
        allowOnly: !process.env.CI,
      },
    })),
  },
});
