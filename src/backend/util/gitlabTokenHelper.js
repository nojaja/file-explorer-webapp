// GitLabトークン取得処理のカスタムヘルパー
import { logger } from './logger.js';

/**
 * GitLabからOAuth2トークンを取得するカスタム関数
 * @param {string} code - 認可コード
 * @param {string} clientId - クライアントID
 * @param {string} clientSecret - クライアントシークレット
 * @param {string} callbackUrl - コールバックURL
 * @returns {Promise<Object>} - トークン情報
 */

export async function getGitLabToken(options) {
  const { code, clientId, clientSecret, callbackUrl, req } = options || {};
  const context = { req, provider: 'gitlab' };
  try {
    // 内部通信用のGitLab URLを使用
    // FQDNごとの設定取得
    // テスト時にglobal.authConfigが設定されている場合はそれを優先する
    const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
    const gitlabConfig = await _resolveGitLabConfig(fqdn, context);
    const tokenEndpoint = gitlabConfig?.GITLAB_TOKEN_URL_INTERNAL || gitlabConfig?.GITLAB_TOKEN_URL || gitlabConfig?.GITLAB_TOKEN_URL_PUBLIC;
    if (!tokenEndpoint) throw new Error('GitLab token endpoint が見つかりません');

    const requestBody = {
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl
    };
    logger.info('oauth.token_exchange.started', { ...context, secrets: { code, clientSecret } });

    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      logger.warn('oauth.token_exchange.rejected', { ...context, status: response.status });
      throw new Error(`トークン取得失敗: ${response.status}`);
    }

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
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object>} - ユーザー情報
 */
export async function getGitLabUserInfo(req, accessToken) {
  const context = { req, provider: 'gitlab' };
  try {
    // GitLabのユーザー情報エンドポイント（内部通信用）
    // FQDNごとの設定取得
    const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'localhost');
    const gitlabConfig = await _resolveGitLabConfig(fqdn, context);
    const userInfoUrl = gitlabConfig?.GITLAB_USERINFO_URL_INTERNAL || gitlabConfig?.GITLAB_USERINFO_URL || gitlabConfig?.GITLAB_USERINFO_URL_PUBLIC;
    if (!userInfoUrl) throw new Error('GitLab userinfo endpoint が見つかりません');
    const response = await fetch(userInfoUrl, {
      headers: {
        'Authorization': `Bearer ${accessToken}`
      }
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      logger.warn('oauth.userinfo.rejected', { ...context, status: response.status });
      throw new Error(`ユーザー情報取得失敗: ${response.status}`);
    }

    const userData = await response.json();
    return userData;
  } catch (error) {
    logger.error('oauth.userinfo.failed', { ...context, error });
    throw error;
  }
}

async function _resolveGitLabConfig(fqdn, context) {
  let gitlabConfig = null;
  try {
    const { getAuthProviderConfig } = await import('../authProviderConfig.js');
    gitlabConfig = await getAuthProviderConfig(fqdn, 'gitlab');
  } catch (e) {
    logger.error('oauth.config.failed', { ...context, error: e });
  }
  if (global.authConfig && global.authConfig.gitlab) {
    gitlabConfig = global.authConfig.gitlab;
  }
  return gitlabConfig || {};
}
