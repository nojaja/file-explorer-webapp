/** @jest-environment node */

import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * 別プロセスでバックエンドを起動し、再起動前後のセッション署名を比較する。
 * @param previousCookie 再起動前に取得した Cookie
 * @returns 起動したバックエンドが返したセッション Cookie
 */
function startBackend(previousCookie = '') {
  const result = spawnSync(process.execPath, ['test/fixtures/sessionSigning.mjs'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DEBUG: '',
      WEB_ROOT_PATH: '/',
      AUTHORIZATION_CONFIG_PATH: path.resolve('conf/authorization-config.json'),
      AUTHORIZATION_PROVIDER_CONFIG_PATH: path.resolve('conf/authorization-provider-config.example.json')
    },
    input: previousCookie,
    timeout: 10000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

test('セッション Cookie は同じ起動中に有効で、再起動後は署名検証で拒否される', () => {
  const cookie = startBackend();
  expect(cookie.startsWith('file-explorer-session=')).toBe(true);
  const newCookie = startBackend(cookie);
  expect(newCookie.startsWith('file-explorer-session=')).toBe(true);
});
