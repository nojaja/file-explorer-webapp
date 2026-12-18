// GitLabトークン取得処理のカスタムヘルパー
import { logger } from './logger.ts';
import { assertOAuthResponse, fetchOAuthUserInfo, getRequestHost } from './oauthRequest.ts';

/**
 * GitLabからOAuth2トークンを取得するカスタム関数
 * @param {{ code: string, clientId: string, clientSecret: string, callbackUrl: string, req?: import('express').Request }} options トークン交換に必要な入力
 * @param options.code 認可コード
 * @param options.clientId OAuth クライアント ID
 * @param options.clientSecret OAuth クライアントのシークレット
 * @param options.callbackUrl 認証後のリダイレクト先
 * @param options.req 認証を開始したリクエスト
 * @returns {Promise<Object>} - トークン情報
 */
export async function getGitLabToken(options: {
  code: string;
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  req?: import('express').Request;
}) {
  const { code, clientId, clientSecret, callbackUrl, req } = options || {};
  const context = { req, provider: 'gitlab' };
  try {
    // 内部通信用のGitLab URLを使用
    // FQDNごとの設定取得
    // テスト時にglobal.authConfigが設定されている場合はそれを優先する
    const fqdn = getRequestHost(req, 'default');
    const gitlabConfig = await _resolveGitLabConfig(fqdn, context);
    const tokenEndpoint =
      gitlabConfig?.GITLAB_TOKEN_URL_INTERNAL ||
      gitlabConfig?.GITLAB_TOKEN_URL ||
      gitlabConfig?.GITLAB_TOKEN_URL_PUBLIC;
    if (!tokenEndpoint) throw new Error('GitLab token endpoint が見つかりません');

    const requestBody = {
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl,
    };
    logger.info('oauth.token_exchange.started', { ...context, secrets: { code, clientSecret } });

    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    await assertOAuthResponse(response, context, 'oauth.token_exchange.rejected', 'トークン取得失敗');

    const tokenData = await response.json();
    logger.info('oauth.token_exchange.succeeded', { ...context, status: response.status, secrets: tokenData });
    return tokenData;
  } catch (error) {
    logger.error('oauth.token_exchange.failed', { ...context, error });
    throw error;
  }
}

/**
 * GitLabトークンを使用してユーザー情報を取得するカスタム関数
 * @param req HTTP リクエスト
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object>} - ユーザー情報
 */
export async function getGitLabUserInfo(req, accessToken: string) {
  const context = { req, provider: 'gitlab' };
  try {
    // GitLabのユーザー情報エンドポイント（内部通信用）
    // FQDNごとの設定取得
    const fqdn = getRequestHost(req, 'localhost');
    const gitlabConfig = await _resolveGitLabConfig(fqdn, context);
    const userInfoUrl =
      gitlabConfig?.GITLAB_USERINFO_URL_INTERNAL ||
      gitlabConfig?.GITLAB_USERINFO_URL ||
      gitlabConfig?.GITLAB_USERINFO_URL_PUBLIC;
    if (!userInfoUrl) throw new Error('GitLab userinfo endpoint が見つかりません');
    return await fetchOAuthUserInfo(userInfoUrl, accessToken, context);
  } catch (error) {
    logger.error('oauth.userinfo.failed', { ...context, error });
    throw error;
  }
}

/**
 * ホストに対応する GitLab 設定を取得し、設定読み込み失敗を記録する。
 * @param fqdn クライアントがアクセスしたホスト名
 * @param context ログに添付するリクエスト情報
 * @returns ホストに適用する GitLab 設定
 */
async function _resolveGitLabConfig(fqdn, context) {
  let gitlabConfig = null;
  try {
    const { getAuthProviderConfig } = await import('../authProviderConfig.ts');
    gitlabConfig = await getAuthProviderConfig(fqdn, 'gitlab');
  } catch (e) {
    logger.error('oauth.config.failed', { ...context, error: e });
  }
  if (global.authConfig && global.authConfig.gitlab) {
    gitlabConfig = global.authConfig.gitlab;
  }
  return gitlabConfig || {};
}
