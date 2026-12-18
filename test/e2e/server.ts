import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { getBaseUrl } from './helpers/getBaseUrl.ts';

const run = promisify(execFile);

/**
 * E2E の対象 URL が HTTP リクエストを受け付けるか確認する。
 * @param baseUrl アプリの基準 URL
 * @returns アプリから成功応答を受け取れた場合は true
 */
async function isReady(baseUrl: string) {
  try {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout(2_000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** Compose でアプリを起動し、ブラウザーテストの実行前に HTTP 応答を待つ。 */
export default async function setup() {
  const baseUrl = getBaseUrl();
  const externalUrl = process.env.E2E_BASE_URL || process.env.BASE_URL?.startsWith('http');
  if ((!process.env.CI || externalUrl) && await isReady(baseUrl)) return;

  const deadline = Date.now() + 120_000;
  if (!externalUrl) {
    await run('docker', ['compose', 'up', '-d', '--force-recreate', '--build', 'app'], { timeout: 120_000 });
  }
  while (Date.now() < deadline) {
    if (await isReady(baseUrl)) return;
    await delay(500);
  }
  throw new Error(`E2E サーバーが応答しません: ${baseUrl}`);
}
