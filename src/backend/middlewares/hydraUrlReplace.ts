// Hydra URL置換用ミドルウェア
// ブラウザがhydraコンテナ名で直接アクセスできないため、
// レスポンス内のコンテナURL（hydra:4444/hydra:4445）をブラウザアクセス用URL（localhost:4444/localhost:4445）に置き換える
import { getAuthProviderConfig } from '../authProviderConfig.ts';
import { logger } from '../util/logger.ts';
import { getRequestHost } from '../util/oauthRequest.ts';
import { isTextResponse } from './textResponse.ts';

/**
 * 設定された Hydra URL の組を適用し、ブラウザ用のリンクに変換する。
 * @param url URL の文字列
 * @param hydraConfig 現在のホストの Hydra 設定
 * @returns 利用者向け URL に変換した文字列
 */
function _processUrl(url, hydraConfig) {
  if (!url) return url;
  let processedUrl = url;
  const authContainer = hydraConfig.HYDRA_AUTH_URL_INTERNAL;
  const authBrowser = hydraConfig.HYDRA_AUTH_URL;
  const adminContainer = hydraConfig.HYDRA_ADMIN_URL_INTERNAL;
  const adminBrowser = hydraConfig.HYDRA_ADMIN_URL;

  if (authContainer && processedUrl.includes(authContainer)) {
    processedUrl = processedUrl.replace(new RegExp(authContainer, 'g'), authBrowser);
  }

  if (adminContainer && processedUrl.includes(adminContainer)) {
    processedUrl = processedUrl.replace(new RegExp(adminContainer, 'g'), adminBrowser);
  }

  return processedUrl;
}

/**
 * リダイレクト先を変換する関数を作り、Express の両方の呼び出し形式を維持する。
 * @param originalRedirect Express の元のリダイレクト関数
 * @param hydraConfig 現在のホストの Hydra 設定
 * @param req HTTP リクエスト
 * @returns 公開 URL にリダイレクトする関数
 */
function _createRedirectOverride(originalRedirect, hydraConfig, req) {
  return function redirectOverride(...args) {
    try {
      const [status, url] = args;
      let redirectUrl = url;
      let redirectStatus = status;
      if (typeof status === 'string') {
        redirectUrl = status;
        redirectStatus = 302;
      }
      const modifiedUrl = _processUrl(redirectUrl, hydraConfig);
      if (modifiedUrl !== redirectUrl) {
        logger.info('oauth.redirect_url.rewritten', { req, provider: 'hydra' });
        return originalRedirect.call(this, redirectStatus, modifiedUrl);
      }
    } catch (err) {
      logger.error('oauth.redirect_url.failed', { req, provider: 'hydra', error: err });
    }
    return originalRedirect.apply(this, args);
  };
}

/**
 * テキスト応答の Hydra URL を変換する関数を作り、元の応答送信に渡す。
 * @param originalSend Express の元の応答送信関数
 * @param hydraConfig 現在のホストの Hydra 設定
 * @param req HTTP リクエスト
 * @returns テキスト応答を書き換えて送る関数
 */
function _createSendOverride(originalSend, hydraConfig, req) {
  return function sendOverride(body) {
    try {
      const contentType = this.getHeader ? this.getHeader('content-type') : null;
      if (typeof body === 'string' && isTextResponse(contentType)) {
        const { modified, modifiedBody } = _replaceBodyUrls(body, hydraConfig);
        if (modified) return originalSend.call(this, modifiedBody);
      }
    } catch (err) {
      logger.error('oauth.response_url.failed', { req, provider: 'hydra', error: err });
    }
    return originalSend.call(this, body);
  };
}

/**
 * 応答本文の認証用と管理用の URL を置き換え、変更の有無を送信側に返す。
 * @param body HTTP 応答の本文
 * @param hydraConfig 現在のホストの Hydra 設定
 * @returns 変換結果の本文と変更の有無
 */
function _replaceBodyUrls(body, hydraConfig) {
  let modifiedBody = body;
  let modified = false;
  const authContainer = hydraConfig.HYDRA_AUTH_URL_INTERNAL;
  const authBrowser = hydraConfig.HYDRA_AUTH_URL;
  const adminContainer = hydraConfig.HYDRA_ADMIN_URL_INTERNAL;
  const adminBrowser = hydraConfig.HYDRA_ADMIN_URL;
  if (authContainer && body.includes(authContainer)) {
    modifiedBody = modifiedBody.replace(new RegExp(authContainer, 'g'), authBrowser);
    modified = true;
  }
  if (adminContainer && body.includes(adminContainer)) {
    modifiedBody = modifiedBody.replace(new RegExp(adminContainer, 'g'), adminBrowser);
    modified = true;
  }
  return { modified, modifiedBody };
}

// Hydra URL置換用ミドルウェア
/**
 * Hydra の内部 URL をリクエストと応答に合わせて公開 URL に置き換える。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export function hydraUrlReplaceMiddleware(req, res, next) {
  const originalSend = res.send;
  const originalRedirect = res.redirect;

  const fqdn = getRequestHost(req, 'default');
  const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
  if (!hydraConfig) {
    next();
    return;
  }

  const originalUrl = req.url;
  req.url = _processUrl(originalUrl, hydraConfig);
  if (req.url !== originalUrl) logger.info('oauth.request_url.rewritten', { req, provider: 'hydra' });

  res.redirect = _createRedirectOverride(originalRedirect, hydraConfig, req);
  res.send = _createSendOverride(originalSend, hydraConfig, req);

  next();
}
