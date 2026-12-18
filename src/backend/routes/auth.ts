import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import passport from 'passport';
import OAuth2Strategy from 'passport-oauth2';
import * as sourceMapSupport from 'source-map-support';
import { getAuthProviderConfig } from '../authProviderConfig.ts';
import { getUserPermissions } from '../services/authorizationService.ts';
import { getGitLabToken, getGitLabUserInfo } from '../util/gitlabTokenHelper.ts';
import { acceptConsentChallenge, acceptLoginChallenge } from '../util/hydraTokenHelper.ts';
import { logger } from '../util/logger.ts';
import { getRequestHost } from '../util/oauthRequest.ts';

const unavailableSessionEvent = 'oauth.session.unavailable';
const unavailableSessionMessage = 'セッション初期化エラー';
const unavailableProviderConfigEvent = 'oauth.config.unavailable';
const authorizationStartedEvent = 'oauth.authorization.started';

//デバッグ用のsourceMap設定
sourceMapSupport.install();
const router = express.Router();
const gitlabStateLifetimeMs = 10 * 60 * 1000;
const gitlabCallbacksInProgress = new Set();

// ユーザー情報正規化ヘルパー群（モジュールスコープに移動して route 内の複雑度を下げる）
/**
 * Hydra のプロフィールを認証状態 API で扱う共通の形式に変換する。
 * @param u プロバイダーから取得した利用者情報
 * @returns 共通形式に変換した Hydra の利用者情報
 */
function _normalizeHydra(u) {
  // u is expected to have .profile
  return {
    email: u.profile.email || null,
    username: u.profile.preferred_username || u.profile.name || null,
    displayName: u.profile.name || u.profile.preferred_username || null,
    avatar: u.profile.picture || null,
  };
}

/**
 * GitLab のプロフィールを認証状態 API で扱う共通の形式に変換する。
 * @param u プロバイダーから取得した利用者情報
 * @returns 共通形式に変換した GitLab の利用者情報
 */
function _normalizeGitLabJson(u) {
  return {
    email: u._json.email || null,
    username: u._json.username || null,
    displayName: u._json.name || u._json.username || null,
    avatar: u._json.avatar_url || null,
  };
}

/**
 * 一般的なプロフィールから表示に必要な項目を取り出す。
 * @param u プロバイダーから取得した利用者情報
 * @returns 共通形式に変換した利用者情報
 */
function _normalizeGeneric(u) {
  return {
    email: u.email || null,
    username: u.username || u.name || null,
    displayName: u.name || u.username || null,
    avatar: u.avatar_url || null,
  };
}

/**
 * プロフィールの形式に応じて変換方法を選び、表示側のプロバイダー依存を減らす。
 * @param u プロバイダーから取得した利用者情報
 * @returns 表示に使用する共通形式の利用者情報
 */
function normalizeUser(u) {
  if (!u) return { email: null, username: null, displayName: null, avatar: null };
  if (u.profile) return _normalizeHydra(u);
  if (u._json) return _normalizeGitLabJson(u);
  return _normalizeGeneric(u);
}

// Github認証開始
router.get('/github', (req, res, next) => {
  if (!req.session) {
    logger.error(unavailableSessionEvent, { req, provider: 'github', status: 500 });
    return res.status(500).send(unavailableSessionMessage);
  }
  if (!req.session.oauth2) {
    req.session.oauth2 = {};
  }
  // FQDNからGithub認証設定を取得
  const fqdn = getRequestHost(req, 'default');
  const githubConfig = getAuthProviderConfig(fqdn, 'github');
  if (!githubConfig || !githubConfig.enabled) {
    logger.warn(unavailableProviderConfigEvent, { req, provider: 'github', status: 403 });
    return res.status(403).send('Github認証はこのFQDNで利用できません');
  }
  // 必要なら他の設定値もセッションに保存可能
  req.session.githubAuthConfig = githubConfig;
  logger.info(authorizationStartedEvent, { req, provider: 'github' });
  passport.authenticate('github', {
    scope: ['user:email'],
  })(req, res, next);
});
// Gitlab認証開始
router.get('/gitlab', (req, res) => {
  if (req.query.code !== undefined) return res.sendStatus(400);
  if (!req.session) {
    logger.error(unavailableSessionEvent, { req, provider: 'gitlab', status: 500 });
    return res.status(500).send(unavailableSessionMessage);
  }
  const fqdn = req.headers.host;
  const gitlabConfig = getAuthProviderConfig(fqdn, 'gitlab');
  if (!gitlabConfig?.enabled) {
    logger.warn(unavailableProviderConfigEvent, { req, provider: 'gitlab', status: 403 });
    return res.status(403).send('GitLab認証はこのFQDNで利用できません');
  }
  const state = randomBytes(32).toString('base64url');
  const authorization = new URL(`${gitlabConfig.GITLAB_URL.replace(/\/+$/, '')}/oauth/authorize`);
  authorization.search = new URLSearchParams({
    response_type: 'code',
    client_id: gitlabConfig.GITLAB_CLIENT_ID,
    redirect_uri: gitlabConfig.GITLAB_CALLBACK_URL,
    scope: 'read_user',
    state,
  }).toString();
  req.session.gitlabLogin = {
    state,
    host: fqdn,
    expiresAt: Date.now() + gitlabStateLifetimeMs,
  };
  logger.info(authorizationStartedEvent, { req, provider: 'gitlab' });
  return res.redirect(authorization.href);
});

// hydra認証開始
router.get('/hydra', (req, res, next) => {
  if (!req.session) {
    logger.error(unavailableSessionEvent, { req, provider: 'hydra', status: 500 });
    return res.status(500).send(unavailableSessionMessage);
  }
  const hydraConfig = getAuthProviderConfig(req.headers.host, 'hydra');
  if (!hydraConfig || !hydraConfig.enabled) {
    logger.warn(unavailableProviderConfigEvent, { req, provider: 'hydra', status: 403 });
    return res.status(403).send('Hydra認証はこのFQDNで利用できません');
  }
  logger.info(authorizationStartedEvent, { req, provider: 'hydra' });
  return passport.authenticate(_createHydraStrategy(hydraConfig), {
    scope: 'openid profile email',
  })(req, res, next);
});

/**
 * リクエストに対応する Hydra 設定で Passport ストラテジーを作る。
 * @param hydraConfig 現在のホストの Hydra 設定
 * @returns 現在のホストで使用する OAuth ストラテジー
 */
function _createHydraStrategy(hydraConfig) {
  return new OAuth2Strategy(
    {
      authorizationURL: hydraConfig.HYDRA_AUTH_URL, // ブラウザアクセス用URL
      tokenURL: hydraConfig.HYDRA_TOKEN_URL_INTERNAL, // Docker環境ではhydra:4444を優先
      clientID: hydraConfig.HYDRA_CLIENT_ID,
      clientSecret: hydraConfig.HYDRA_CLIENT_SECRET,
      callbackURL: hydraConfig.HYDRA_CALLBACK_URL,
      scope: hydraConfig.HYDRA_SCOPE || ['openid', 'profile', 'email'],
      skipUserProfile: false, // UserProfile取得を有効化してemailなどの情報を取得
      state: true, // CSRF保護を有効化
      passReqToCallback: true, // reqオブジェクトをコールバックに渡す
    },
    async (req, accessToken, refreshToken, profile, done) => {
      // ユーザー情報をuserinfoエンドポイントから手動取得（profileが空の場合の対策）
      if (!profile || !profile.email) {
        try {
          const userInfoResponse = await fetch(hydraConfig.HYDRA_USERINFO_URL_INTERNAL, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          });
          if (userInfoResponse.ok) {
            const userInfo = await userInfoResponse.json();
            profile = userInfo;
          }
        } catch (error) {
          logger.error('oauth.userinfo.failed', { req, provider: 'hydra', error });
        }
      }
      logger.info('oauth.passport.succeeded', { req, provider: 'hydra', secrets: { accessToken, refreshToken } });
      return done(null, { accessToken, refreshToken, profile });
    },
  );
}

// Hydra login challenge handler
router.get('/login', async (req, res) => {
  const loginChallenge = req.query.login_challenge;

  if (typeof loginChallenge !== 'string' || !loginChallenge) {
    return res.status(400).send('login_challenge parameter is required');
  }

  try {
    // 簡易実装: 自動的にログインを受け入れる
    // 実際の実装では、ここでユーザー認証を行う
    const acceptData = await acceptLoginChallenge(req, loginChallenge, 'test-user');

    return res.redirect(acceptData.redirect_to);
  } catch (error) {
    logger.error('oauth.login.failed', { req, provider: 'hydra', error });
    return res.status(500).send('ログイン処理に失敗しました');
  }
});

// Hydra consent challenge handler
router.get('/consent', async (req, res) => {
  const consentChallenge = req.query.consent_challenge;

  if (typeof consentChallenge !== 'string' || !consentChallenge) {
    return res.status(400).send('consent_challenge parameter is required');
  }
  try {
    // テストユーザー情報を準備
    const testUserInfo = {
      username: 'testuser',
      email: 'testuser@example.com',
    };

    // コンセントチャレンジを受け入れる
    const acceptData = await acceptConsentChallenge(
      req,
      consentChallenge,
      ['openid', 'profile', 'email'],
      testUserInfo,
    );

    return res.redirect(acceptData.redirect_to);
  } catch (error) {
    logger.error('oauth.consent.failed', { req, provider: 'hydra', error });
    return res.status(500).send('コンセント処理に失敗しました');
  }
});

// GitLab認証コールバック
router.get('/callback', async (req, res, next) => {
  const { code, state } = req.query;
  if (code === undefined) return next();
  if (!hasCallbackParameter(code)) return res.sendStatus(400);
  const sessionId = req.sessionID;
  if (!canStartGitLabCallback(req, sessionId)) return res.sendStatus(400);

  gitlabCallbacksInProgress.add(sessionId);
  try {
    if (!(await _consumeGitLabState(req, state))) return res.sendStatus(400);
    const gitlabConfig = getAuthProviderConfig(req.headers.host, 'gitlab');
    if (!gitlabConfig?.enabled) return res.sendStatus(403);

    const handled = await _handleGitLabCallback(req, res, code, gitlabConfig);
    if (!handled) return next();
    return undefined;
  } catch (err) {
    return next(err);
  } finally {
    gitlabCallbacksInProgress.delete(sessionId);
  }
});

/**
 * コールバックの並行処理を防ぎ、開始時に保留中のログインがあるセッションだけを通す。
 * @param {import('express').Request} req HTTP リクエスト
 * @param {string} sessionId 現在のセッション ID
 * @returns {boolean} コールバックの処理を開始できるかどうか
 */
function canStartGitLabCallback(req: import('express').Request, sessionId: string) {
  return Boolean(req.session?.gitlabLogin) && !gitlabCallbacksInProgress.has(sessionId);
}

/**
 * 保存済みの OAuth state を検証し、再利用を防ぐためセッションから取り除く。
 * @param req HTTP リクエスト
 * @param state 検証する OAuth state
 * @returns OAuth state の検証とセッション更新が成功したかどうか
 */
async function _consumeGitLabState(req, state) {
  if (!hasCallbackParameter(state)) return false;

  // 並行リクエストは同じセッションの古いコピーを持つことがある。
  await promisify(req.session.reload).call(req.session);
  const login = req.session.gitlabLogin;
  if (!login || login.host !== req.headers.host || login.expiresAt <= Date.now() || login.state !== state) return false;

  delete req.session.gitlabLogin;
  await promisify(req.session.save).call(req.session);
  return true;
}

// Hydra認証コールバック専用
router.get(
  '/hydra/callback',
  (req, res, next) => {
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    const failureRedirect = `${prefix}/?error=hydra_auth`;
    const { code, state } = req.query;
    if (!req.session || !hasCallbackParameter(code) || !hasCallbackParameter(state)) {
      return res.redirect(failureRedirect);
    }

    const hydraConfig = getAuthProviderConfig(req.headers.host, 'hydra');
    if (!hydraConfig?.enabled) return res.redirect(failureRedirect);

    return passport.authenticate(_createHydraStrategy(hydraConfig), { failureRedirect })(req, res, next);
  },
  (req, res) => {
    logger.info('oauth.callback.succeeded', { req, provider: 'hydra', status: 302 });

    // セッションにユーザー情報を保存
    req.session.user = req.user.profile;
    req.session.accessToken = req.user.accessToken;
    req.session.idToken = req.user.idToken;
    req.session.isAuthenticated = true;
    //rootPrefixをredirect先に設定
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(`${prefix}/`);
  },
);

/**
 * OAuth コールバックのクエリ値を確認し、重複キーや空文字を受け付けない。
 * @param {unknown} value コールバックのクエリ値
 * @returns {value is string} 必須項目として使えるかどうか
 */
function hasCallbackParameter(value: unknown) {
  return typeof value === 'string' && value.length > 0;
}

// ログアウト
router.get('/logout', (req, res) => {
  // カスタム認証セッションをクリア
  if (req.session) {
    req.session.isAuthenticated = false;
    req.session.user = null;
    req.session.accessToken = null;
    delete req.session.gitlabLogin;
  }

  // Passport認証をログアウト
  req.logout(() => {
    //rootPrefixをredirect先に設定
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(`${prefix}/`);
  });
});

// ログイン状態確認API
router.get('/status', (req, res) => {
  const fqdn = getRequestHost(req, 'default');

  const currentAuthConfig = _resolveAuthConfigForFqdn(fqdn);
  if (currentAuthConfig.noAuthRequired) return res.json(_guestAuthResponse(currentAuthConfig));

  const user = _determineCurrentUser(req);
  const userInfo = normalizeUser(user);
  const email = userInfo.email || (userInfo.username ? `${userInfo.username}@example.com` : null);
  const permissions = email ? getUserPermissions(email) : null;

  if (email)
    return res.json({
      authenticated: true,
      user: userInfo,
      provider: _guessProvider(user),
      authConfig: currentAuthConfig,
      permissions,
    });
  return res.json({
    authenticated: false,
    user: userInfo,
    provider: null,
    authConfig: currentAuthConfig,
    permissions: null,
  });
});

/**
 * アクセス先ホストの公開認証設定を画面表示用に取得する。
 * @param fqdn クライアントがアクセスしたホスト名
 * @returns 指定されたホストの認証設定
 */
function _resolveAuthConfigForFqdn(fqdn) {
  return global.authList[fqdn] || global.authList.default || {};
}

/**
 * 未認証状態の応答を組み立て、画面で利用できる認証方式を知らせる。
 * @param currentAuthConfig 現在のホストの認証設定
 * @returns 未認証の画面に渡す認証状態
 */
function _guestAuthResponse(currentAuthConfig) {
  return {
    authenticated: true,
    user: { email: null, username: 'guest', displayName: 'ゲスト', avatar: null },
    provider: 'none',
    authConfig: currentAuthConfig,
    permissions: {
      level: 'full',
      description: 'フルアクセス（認証なしモード）',
      canView: true,
      canDownload: true,
      canUpload: true,
      canDelete: true,
    },
  };
}

/**
 * セッションと Passport から現在の利用者を判定する。
 * @param req HTTP リクエスト
 * @returns 認証済みの利用者情報。未認証の場合は null
 */
function _determineCurrentUser(req) {
  if (req.session?.isAuthenticated && req.session?.user) return req.session.user;
  if (req.isAuthenticated && req.isAuthenticated()) return req.user;
  return null;
}

/**
 * 利用者データの形式から画面に表示する認証プロバイダーを選ぶ。
 * @param user 現在の利用者情報
 * @returns 認証プロバイダーの識別子
 */
function _guessProvider(user) {
  return user && user.provider ? user.provider : user && user.profile ? 'hydra' : 'gitlab';
}

// 認証設定取得API
// 認証プロバイダー詳細設定を返すAPI
router.get('/config', (req, res) => {
  // global.authConfig はサーバー起動時に JSON から初期化済み
  const fqdn = getRequestHost(req, 'default');
  const ret = global.authList[fqdn] || global.authList.default || {};
  logger.info('oauth.config.read', { req });
  res.json(ret);
});

// デバッグ用セッション情報API
router.get('/debug', (req, res) => {
  res.json({
    sessionExists: !!req.session,
    isAuthenticated: !!(req.session?.isAuthenticated || req.isAuthenticated?.()),
  });
});

export default router;

// GitLab コールバック処理を分離
/**
 * GitLab の認可コードを利用者情報と交換し、認証済みセッションに保存する。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param code OAuth 認可コード
 * @param gitlabConfig 現在のホストの GitLab 設定
 * @returns コールバックの応答を送信済みかどうか
 */
async function _handleGitLabCallback(req, res, code, gitlabConfig) {
  try {
    const tokenData = await getGitLabToken({
      code,
      clientId: gitlabConfig.GITLAB_CLIENT_ID,
      clientSecret: gitlabConfig.GITLAB_CLIENT_SECRET,
      callbackUrl: gitlabConfig.GITLAB_CALLBACK_URL,
      req,
    });
    const userData = await getGitLabUserInfo(req, tokenData.access_token);

    await promisify(req.session.reload).call(req.session);
    req.session.user = userData;
    req.session.accessToken = tokenData.access_token;
    req.session.isAuthenticated = true;

    logger.info('oauth.callback.succeeded', { req, provider: 'gitlab', status: 302 });
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(`${prefix}/`);
    return true;
  } catch (err) {
    logger.error('oauth.callback.failed', { req, provider: 'gitlab', error: err });
    return false;
  }
}
