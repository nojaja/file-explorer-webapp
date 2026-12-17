// Hydra URL置換用ミドルウェア
// ブラウザがhydraコンテナ名で直接アクセスできないため、
// レスポンス内のコンテナURL（hydra:4444/hydra:4445）をブラウザアクセス用URL（localhost:4444/localhost:4445）に置き換える
import { getAuthProviderConfig } from '../authProviderConfig.js';
import { logger } from '../util/logger.js';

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

function _createRedirectOverride(originalRedirect, hydraConfig, req) {
  return function redirectOverride(status, url) {
    try {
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
    return originalRedirect.apply(this, arguments);
  };
}

function _createSendOverride(originalSend, hydraConfig, req) {
  return function sendOverride(body) {
    try {
      const contentType = this.getHeader ? this.getHeader('content-type') : null;
      if (typeof body === 'string' &&
         (contentType?.includes('text/html') || contentType?.includes('application/json') || contentType?.includes('text/plain'))) {
        const { modified, modifiedBody } = _replaceBodyUrls(body, hydraConfig);
        if (modified) return originalSend.call(this, modifiedBody);
      }
    } catch (err) {
      logger.error('oauth.response_url.failed', { req, provider: 'hydra', error: err });
    }
    return originalSend.call(this, body);
  };
}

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
export function hydraUrlReplaceMiddleware(req, res, next) {
  const originalSend = res.send;
  const originalRedirect = res.redirect;

  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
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
