/** @jest-environment node */

import { spawnSync } from 'node:child_process';

test('OAuth log redaction through the native ESM backend', () => {
  const result = spawnSync(process.execPath, ['--test', 'test/fixtures/authLogging.mjs'], {
    encoding: 'utf8',
    env: { ...process.env, DEBUG: 'express:*,express-session' },
    timeout: 20000
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  if (result.status !== 0) throw new Error(output);
  expect(output).toContain('express:application');
  expect(output).not.toMatch(/express:router|express-session/);
});
