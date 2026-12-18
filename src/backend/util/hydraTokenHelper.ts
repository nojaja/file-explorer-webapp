// Hydraのユーザー情報取得とチャレンジ処理
import { getAuthProviderConfig } from '../authProviderConfig.ts';
import { logger } from './logger.ts';
import { assertOAuthResponse, fetchOAuthUserInfo, getRequestHost, type RequestWithHost } from './oauthRequest.ts';

const defaultClaimsEmail = 'testuser@example.com';

/**
 * Hydraトークンを使用してユーザー情報を取得するカスタム関数
 * @param {string} accessToken - アクセストークン
 * @param req HTTP リクエスト
 * @returns {Promise<Object>} - ユーザー情報
 */
export async function getHydraUserInfo(accessToken: string, req?: RequestWithHost) {
  try {
    // Hydra UserInfo エンドポイント（内部通信用）
    // FQDNごとの設定取得
    const fqdn = getRequestHost(req, 'localhost');
    const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
    const hydraUserInfoUrl = hydraConfig?.HYDRA_USERINFO_URL_INTERNAL;
    const userInfoUrl = `${hydraUserInfoUrl}`;

    return await fetchOAuthUserInfo(userInfoUrl, accessToken, { req, provider: 'hydra' });
  } catch (error) {
    logger.error('oauth.userinfo.failed', { req, provider: 'hydra', error });
    throw error;
  }
}

/**
 * Hydraの管理APIを使ってログインチャレンジを受け入れる関数
 * @param req HTTP リクエスト
 * @param {string} loginChallenge - ログインチャレンジ
 * @param {string} subject - ユーザーID
 * @returns {Promise<Object>} - 受け入れレスポンス
 */
export async function acceptLoginChallenge(req, loginChallenge: string, subject: string = 'test-user') {
  try {
    // FQDNごとの設定取得
    const hydraAdminUrl = getHydraAdminUrl(req);
    const acceptUrl = `${hydraAdminUrl}/admin/oauth2/auth/requests/login/accept`;

    const response = await fetch(`${acceptUrl}?login_challenge=${encodeURIComponent(loginChallenge)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject,
        remember: false,
        remember_for: 0,
        acr: '1',
      }),
    });

    await assertOAuthResponse(
      response,
      { req, provider: 'hydra' },
      'oauth.login_accept.rejected',
      'ログインチャレンジ受け入れ失敗',
    );

    const acceptData = await response.json();
    return acceptData;
  } catch (error) {
    logger.error('oauth.login_accept.failed', { req, provider: 'hydra', error });
    throw error;
  }
}

/**
 * Hydra に渡す ID トークンのクレームを作成し、入力形式の違いを吸収する。
 * @param {object|string|null} userInfo ユーザー情報
 * @param {RequestWithHost} req ログに関連付けるリクエスト
 * @returns {object} ID トークンのクレーム
 */
// ヘルパー: userInfo をパースし id_token claims を作成
function _buildIdTokenClaims(userInfo: object | string | null, req: RequestWithHost) {
  const defaultClaims = {
    name: 'test-user',
    email: defaultClaimsEmail,
    email_verified: true,
  };

  if (!userInfo) return defaultClaims;

  try {
    const parsed = typeof userInfo === 'string' ? JSON.parse(userInfo) : userInfo;
    return {
      name: parsed.username || 'unknown',
      preferred_username: parsed.username || 'unknown',
      email: parsed.email || defaultClaimsEmail,
      email_verified: true,
    };
  } catch (e) {
    logger.error('oauth.userinfo.parse_failed', { req, provider: 'hydra', error: e });
    return {
      ...defaultClaims,
      name: userInfo.toString(),
      email: defaultClaimsEmail,
    };
  }
}

// ヘルパー: accept body を作成
/**
 * 承認スコープとクレームから Hydra のコンセント承認リクエストを作る。
 * @param scopes 利用者が承認するスコープ
 * @param idTokenClaims ID トークンに含めるクレーム
 * @returns コンセント承認 API に渡す JSON 文字列
 */
function _createAcceptBody(scopes, idTokenClaims) {
  return JSON.stringify({
    grant_scope: scopes,
    grant_access_token_audience: [],
    remember: false,
    remember_for: 0,
    session: {
      id_token: idTokenClaims,
    },
  });
}

/**
 * Hydra の管理 API でコンセントを承認し、認可フローを継続する。
 * @param {RequestWithHost} req リクエスト
 * @param {string} consentChallenge コンセントチャレンジ
 * @param {string[]} [scopes] 承認するスコープ
 * @param {object|string|null} [userInfo] ユーザー情報
 * @returns {Promise<object>} 承認結果
 */
export async function acceptConsentChallenge(
  req: RequestWithHost,
  consentChallenge: string,
  scopes: string[] = ['openid', 'profile', 'email'],
  userInfo: object | string | null = null,
) {
  try {
    const hydraAdminUrl = getHydraAdminUrl(req);
    const acceptUrl = `${hydraAdminUrl}/admin/oauth2/auth/requests/consent/accept`;

    const idTokenClaims = _buildIdTokenClaims(userInfo, req);
    const body = _createAcceptBody(scopes, idTokenClaims);

    const response = await fetch(`${acceptUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body,
    });

    await assertOAuthResponse(
      response,
      { req, provider: 'hydra' },
      'oauth.consent_accept.rejected',
      'コンセントチャレンジ受け入れ失敗',
    );

    const acceptData = await response.json();
    return acceptData;
  } catch (error) {
    logger.error('oauth.consent_accept.failed', { req, provider: 'hydra', error });
    throw error;
  }
}

/**
 * Hydraの管理APIを使ってコンセントチャレンジを拒否する関数
 * @param req HTTP リクエスト
 * @param {string} consentChallenge - コンセントチャレンジ
 * @param {string} error - エラーコード
 * @param {string} errorDescription - エラーの説明
 * @returns {Promise<Object>} - 拒否レスポンス
 */
export async function rejectConsentChallenge(
  req,
  consentChallenge: string,
  error: string = 'access_denied',
  errorDescription: string = 'ユーザーが拒否しました',
) {
  try {
    // FQDNごとの設定取得
    const hydraAdminUrl = getHydraAdminUrl(req);
    const rejectUrl = `${hydraAdminUrl}/oauth2/auth/requests/consent/reject`;

    const response = await fetch(`${rejectUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        error,
        error_description: errorDescription,
      }),
    });

    await assertOAuthResponse(
      response,
      { req, provider: 'hydra' },
      'oauth.consent_reject.rejected',
      'コンセントチャレンジ拒否失敗',
    );

    const rejectData = await response.json();
    return rejectData;
  } catch (error) {
    logger.error('oauth.consent_reject.failed', { req, provider: 'hydra', error });
    throw error;
  }
}

/**
 * Hydra管理APIを使用してコンセントリクエストの詳細を取得する
 * @param req HTTP リクエスト
 * @param {string} consentChallenge - コンセントチャレンジ
 * @returns {Promise<Object>} - コンセントリクエスト情報
 */
export async function getConsentRequest(req, consentChallenge: string) {
  try {
    // FQDNごとの設定取得
    const hydraAdminUrl = getHydraAdminUrl(req);
    const requestUrl = `${hydraAdminUrl}/oauth2/auth/requests/consent`;

    const response = await fetch(`${requestUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`);

    await assertOAuthResponse(
      response,
      { req, provider: 'hydra' },
      'oauth.consent_request.rejected',
      'コンセントリクエスト取得失敗',
    );

    const requestData = await response.json();
    return requestData;
  } catch (error) {
    logger.error('oauth.consent_request.failed', { req, provider: 'hydra', error });
    throw error;
  }
}

/**
 * リクエストのホストに対応する Hydra 管理 API の URL を取得する。
 * @param {RequestWithHost} req HTTP リクエスト
 * @returns {string | undefined} 管理 API の内部 URL
 */
function getHydraAdminUrl(req: RequestWithHost) {
  const hydraConfig = getAuthProviderConfig(getRequestHost(req, 'localhost'), 'hydra');
  return hydraConfig?.HYDRA_ADMIN_URL_INTERNAL;
}
