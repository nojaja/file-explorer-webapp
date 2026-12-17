// Hydraトークン取得処理のカスタムヘルパー
import { logger } from './logger.js';

/**
 * HydraからOAuth2トークンを取得するカスタム関数
 * @param {string} code - 認可コード
 * @param {string} clientId - クライアントID
 * @param {string} clientSecret - クライアントシークレット
 * @param {string} callbackUrl - コールバックURL
 * @param {string} state - CSRF保護用のstate値（必要な場合）
 * @returns {Promise<Object>} - トークン情報
 */
export async function getHydraToken(options) {
    const { req, code, clientId, clientSecret, callbackUrl, state = null } = options || {};
    try {
        // 内部通信用のHydra URLを使用

        // FQDNごとの設定取得
        const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraTokenUrl = hydraConfig?.HYDRA_TOKEN_URL_INTERNAL;
        const tokenEndpoint = `${hydraTokenUrl}`;

        logger.info('oauth.token_exchange.started', { req, provider: 'hydra', secrets: { code, clientSecret, state } });
        const response = await fetch(tokenEndpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: new URLSearchParams({
                'client_id': clientId,
                'client_secret': clientSecret,
                'code': code,
                'grant_type': 'authorization_code',
                'redirect_uri': callbackUrl,
                ...(state && { 'state': state })
            }).toString()
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.token_exchange.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`トークン取得失敗: ${response.status}`);
        }

        const tokenData = await response.json();
        logger.info('oauth.token_exchange.succeeded', { req, provider: 'hydra', status: response.status, secrets: tokenData });
        return tokenData;
    } catch (error) {
        logger.error('oauth.token_exchange.failed', { req, provider: 'hydra', error });
        throw error;
    }
}

/**
 * Hydraトークンを使用してユーザー情報を取得するカスタム関数
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object>} - ユーザー情報
 */
export async function getHydraUserInfo(accessToken, req) {
    try {
        // Hydra UserInfo エンドポイント（内部通信用）
        // FQDNごとの設定取得
        const fqdn = req && req.headers && req.headers.host ? req.headers.host : (typeof window !== 'undefined' ? window.location.host : 'localhost');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraUserInfoUrl = hydraConfig?.HYDRA_USERINFO_URL_INTERNAL;
        const userInfoUrl = `${hydraUserInfoUrl}`;

        const response = await fetch(userInfoUrl, {
            headers: {
                'Authorization': `Bearer ${accessToken}`
            }
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.userinfo.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`ユーザー情報取得失敗: ${response.status}`);
        }

        const userData = await response.json();
        return userData;
    } catch (error) {
        logger.error('oauth.userinfo.failed', { req, provider: 'hydra', error });
        throw error;
    }
}

/**
 * Hydraの管理APIを使ってログインチャレンジを受け入れる関数
 * @param {string} loginChallenge - ログインチャレンジ
 * @param {string} subject - ユーザーID
 * @returns {Promise<Object>} - 受け入れレスポンス
 */
export async function acceptLoginChallenge(req, loginChallenge, subject = 'test-user') {
    try {
        // FQDNごとの設定取得
        const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'localhost');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraAdminUrl = hydraConfig?.HYDRA_ADMIN_URL_INTERNAL;// 'http://hydra:4445'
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
                acr: '1'
            })
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.login_accept.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`ログインチャレンジ受け入れ失敗: ${response.status}`);
        }

        const acceptData = await response.json();
        return acceptData;
    } catch (error) {
        logger.error('oauth.login_accept.failed', { req, provider: 'hydra', error });
        throw error;
    }
}

/**
 * Hydraの管理APIを使ってコンセントチャレンジを受け入れる関数
 * @param {string} consentChallenge - コンセントチャレンジ
 * @param {Array<string>} scopes - 承認するスコープ
 * @param {Object} userInfo - ユーザー情報（username, emailを含む）
 * @returns {Promise<Object>} - 受け入れレスポンス
 */
// ヘルパー: userInfo をパースし id_token claims を作成
function _buildIdTokenClaims(userInfo, req) {
    const defaultClaims = {
        name: 'test-user',
        email: 'testuser@example.com',
        email_verified: true
    };

    if (!userInfo) return defaultClaims;

    try {
        const parsed = typeof userInfo === 'string' ? JSON.parse(userInfo) : userInfo;
        return {
            name: parsed.username || 'unknown',
            preferred_username: parsed.username || 'unknown',
            email: parsed.email || 'testuser@example.com',
            email_verified: true
        };
    } catch (e) {
        logger.error('oauth.userinfo.parse_failed', { req, provider: 'hydra', error: e });
        return {
            ...defaultClaims,
            name: userInfo.toString(),
            email: 'testuser@example.com'
        };
    }
}

// ヘルパー: accept body を作成
function _createAcceptBody(scopes, idTokenClaims) {
    return JSON.stringify({
        grant_scope: scopes,
        grant_access_token_audience: [],
        remember: false,
        remember_for: 0,
        session: {
            id_token: idTokenClaims
        }
    });
}

export async function acceptConsentChallenge(req, consentChallenge, scopes = ['openid', 'profile', 'email'], userInfo = null) {
    try {
        const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'localhost');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraAdminUrl = hydraConfig?.HYDRA_ADMIN_URL_INTERNAL;
        const acceptUrl = `${hydraAdminUrl}/admin/oauth2/auth/requests/consent/accept`;

        const idTokenClaims = _buildIdTokenClaims(userInfo, req);
        const body = _createAcceptBody(scopes, idTokenClaims);

        const response = await fetch(`${acceptUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
            },
            body
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.consent_accept.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`コンセントチャレンジ受け入れ失敗: ${response.status}`);
        }

        const acceptData = await response.json();
        return acceptData;
    } catch (error) {
        logger.error('oauth.consent_accept.failed', { req, provider: 'hydra', error });
        throw error;
    }
}

/**
 * Hydraの管理APIを使ってコンセントチャレンジを拒否する関数
 * @param {string} consentChallenge - コンセントチャレンジ
 * @param {string} error - エラーコード
 * @param {string} errorDescription - エラーの説明
 * @returns {Promise<Object>} - 拒否レスポンス
 */
export async function rejectConsentChallenge(req, consentChallenge, error = 'access_denied', errorDescription = 'ユーザーが拒否しました') {
    try {
        // FQDNごとの設定取得
        const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'localhost');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraAdminUrl = hydraConfig?.HYDRA_ADMIN_URL_INTERNAL;// 'http://hydra:4445'
        const rejectUrl = `${hydraAdminUrl}/oauth2/auth/requests/consent/reject`;

        const response = await fetch(`${rejectUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                error,
                error_description: errorDescription
            })
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.consent_reject.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`コンセントチャレンジ拒否失敗: ${response.status}`);
        }

        const rejectData = await response.json();
        return rejectData;
    } catch (error) {
        logger.error('oauth.consent_reject.failed', { req, provider: 'hydra', error });
        throw error;
    }
}

/**
 * Hydra管理APIを使用してコンセントリクエストの詳細を取得する
 * @param {string} consentChallenge - コンセントチャレンジ
 * @returns {Promise<Object>} - コンセントリクエスト情報
 */
export async function getConsentRequest(req, consentChallenge) {
    try {
        // FQDNごとの設定取得
        const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'localhost');
        const { getAuthProviderConfig } = await import('../authProviderConfig.js');
        const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
        const hydraAdminUrl = hydraConfig?.HYDRA_ADMIN_URL_INTERNAL;// 'http://hydra:4445'
        const requestUrl = `${hydraAdminUrl}/oauth2/auth/requests/consent`;

        const response = await fetch(`${requestUrl}?consent_challenge=${encodeURIComponent(consentChallenge)}`);

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            logger.warn('oauth.consent_request.rejected', { req, provider: 'hydra', status: response.status });
            throw new Error(`コンセントリクエスト取得失敗: ${response.status}`);
        }

        const requestData = await response.json();
        return requestData;
    } catch (error) {
        logger.error('oauth.consent_request.failed', { req, provider: 'hydra', error });
        throw error;
    }
}
