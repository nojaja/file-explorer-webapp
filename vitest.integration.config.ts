import { defineConfig } from 'vitest/config';
import './test/e2e/helpers/getBaseUrl.ts';

export default defineConfig({
  test: {
    globals: true,
    env: { E2E_BASE_URL: process.env.E2E_BASE_URL || process.env.BASE_URL || '' },
    include: [
      'test/api.test.ts',
      'test/authorization.test.ts',
      'test/authorization-integration.test.ts',
      'test/hydra-login.test.ts',
      'test/hydra-login-success.test.ts',
    ],
  },
});
