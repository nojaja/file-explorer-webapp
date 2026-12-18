// GitLabのURL置換用ミドルウェア
// ブラウザがgitlabコンテナ名で直接アクセスできないため、
// レスポンス内のコンテナURL（gitlab:8929）をブラウザアクセス用URL（localhost:8929）に置き換える
import { getAuthProviderConfig } from '../authProviderConfig.ts';
import { logger } from '../util/logger.ts';
import { getRequestHost } from '../util/oauthRequest.ts';
import { isTextResponse } from './textResponse.ts';

// GitLabのURL置換用ミドルウェア
/**
 * GitLab の内部 URL をブラウザから到達可能な公開 URL に置き換える。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export function gitlabUrlReplaceMiddleware(req, res, next) {
  const originalSend = res.send;
  const originalRedirect = res.redirect;

  // FQDNごとのGitLab URLの情報を取得
  const fqdn = getRequestHost(req, 'default');
  const gitlabConfig = getAuthProviderConfig(fqdn, 'gitlab');
  if (!gitlabConfig) {
    next();
    return;
  }
  const gitlabContainerUrl = gitlabConfig.GITLAB_URL_INTERNAL;
  const gitlabBrowserUrl = gitlabConfig.GITLAB_URL;

  // クエリパラメータの処理
  const processUrl = (url) => {
    if (!url) return url;

    let processedUrl = url;
    // Hydra Authの置換
    if (gitlabContainerUrl && processedUrl.includes(gitlabContainerUrl)) {
      processedUrl = processedUrl.replace(new RegExp(gitlabContainerUrl, 'g'), gitlabBrowserUrl);
      logger.info('oauth.request_url.rewritten', { req, provider: 'gitlab' });
    }

    return processedUrl;
  };

  // リクエストURLの処理
  if (req.url) {
    req.url = processUrl(req.url);
  }

  // レスポンスリダイレクトをオーバーライド
  res.redirect = function (...args) {
    try {
      const [status, url] = args;
      // status引数がオプションの場合の処理
      let redirectUrl = url;
      let redirectStatus = status;

      if (typeof status === 'string') {
        redirectUrl = status;
        redirectStatus = 302; // デフォルトステータスコード
      }
      if (redirectUrl && gitlabContainerUrl && redirectUrl.includes(gitlabContainerUrl)) {
        const modifiedUrl = redirectUrl.replace(new RegExp(gitlabContainerUrl, 'g'), gitlabBrowserUrl);
        logger.info('oauth.redirect_url.rewritten', { req, provider: 'gitlab' });
        return originalRedirect.call(this, redirectStatus, modifiedUrl);
      }
    } catch (err) {
      logger.error('oauth.redirect_url.failed', { req, provider: 'gitlab', error: err });
    }

    // 元のredirect関数を呼び出す
    return originalRedirect.apply(this, args);
  };

  // レスポンスボディを処理するオーバーライド関数
  res.send = function (body) {
    try {
      // レスポンスがHTMLまたはJSONの場合のみ処理
      const contentType = res.getHeader('content-type');

      if (typeof body === 'string' && isTextResponse(contentType)) {
        // GitLabのコンテナURLをブラウザアクセス用URLに置換
        if (gitlabContainerUrl && body.includes(gitlabContainerUrl)) {
          // URLを置換
          const modifiedBody = body.replace(new RegExp(gitlabContainerUrl, 'g'), gitlabBrowserUrl);

          // 修正されたボディで元のsend関数を呼び出す
          return originalSend.call(this, modifiedBody);
        }
      }
    } catch (err) {
      logger.error('oauth.response_url.failed', { req, provider: 'gitlab', error: err });
    }

    // 元のsend関数を呼び出す
    return originalSend.call(this, body);
  };

  next();
}
