import type { Request } from 'express';
import { logger } from './logger.ts';

export type RequestWithHost = Pick<Request, 'headers'>;
type OAuthContext = { req?: RequestWithHost; provider: string };

/**
 * プロバイダー設定の検索に使うホストを取得し、テスト時にも同じ優先順を適用する。
 * @param {import('express').Request | undefined} req HTTP リクエスト
 * @param {string} fallback ホストがない場合の設定キー
 * @returns {string} 設定の検索キー
 */
export function getRequestHost(req: RequestWithHost | undefined, fallback: string) {
  return req?.headers?.host || globalThis.window?.location.host || fallback;
}

/**
 * OAuth プロバイダーから受けた拒否を記録し、失敗時にもレスポンスのストリームを解放する。
 * @param {Response} response プロバイダーのレスポンス
 * @param {{ req: import('express').Request, provider: string }} context ログの識別情報
 * @param {string} event 拒否イベント名
 * @param {string} message 呼び出し側に渡すエラーの説明
 * @returns {Promise<void>}
 */
export async function assertOAuthResponse(response: Response, context: OAuthContext, event: string, message: string) {
  if (response.ok) return;
  await response.body?.cancel().catch(() => {});
  logger.warn(event, { ...context, status: response.status });
  throw new Error(`${message}: ${response.status}`);
}

/**
 * アクセストークンを付けてユーザー情報を取得し、プロバイダー間の通信処理を統一する。
 * @param {string} url ユーザー情報の URL
 * @param {string} accessToken アクセストークン
 * @param {{ req: import('express').Request, provider: string }} context ログの識別情報
 * @returns {Promise<object>} プロバイダーが返したユーザー情報
 */
export async function fetchOAuthUserInfo(url: string, accessToken: string, context: OAuthContext) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  await assertOAuthResponse(response, context, 'oauth.userinfo.rejected', 'ユーザー情報取得失敗');
  return response.json();
}
