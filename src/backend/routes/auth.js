import express from "express";
import GitLabStrategy from "passport-gitlab2";
import OAuth2Strategy from "passport-oauth2";
import passport from "passport";
import { getGitLabToken, getGitLabUserInfo } from "../util/gitlabTokenHelper.js";
import { getHydraToken, getHydraUserInfo, acceptLoginChallenge, acceptConsentChallenge } from "../util/hydraTokenHelper.js";
import { getUserPermissions } from "../services/authorizationService.js";
import { getAuthProviderConfig } from "../authProviderConfig.js";
import * as sourceMapSupport from 'source-map-support'
import { logger } from '../util/logger.js';

//デバッグ用のsourceMap設定
sourceMapSupport.install();
const router = express.Router();

// ユーザー情報正規化ヘルパー群（モジュールスコープに移動して route 内の複雑度を下げる）
function _normalizeHydra(u) {
  // u is expected to have .profile
  return {
    email: u.profile.email || null,
    username: u.profile.preferred_username || u.profile.name || null,
    displayName: u.profile.name || u.profile.preferred_username || null,
    avatar: u.profile.picture || null
  };
}

function _normalizeGitLabJson(u) {
  return {
    email: u._json.email || null,
    username: u._json.username || null,
    displayName: u._json.name || u._json.username || null,
    avatar: u._json.avatar_url || null
  };
}

function _normalizeGeneric(u) {
  return {
    email: u.email || null,
    username: u.username || u.name || null,
    displayName: u.name || u.username || null,
    avatar: u.avatar_url || null
  };
}

function normalizeUser(u) {
  if (!u) return { email: null, username: null, displayName: null, avatar: null };
  if (u.profile) return _normalizeHydra(u);
  if (u._json) return _normalizeGitLabJson(u);
  return _normalizeGeneric(u);
}

// Github認証開始
router.get("/github", (req, res, next) => {
  if (!req.session) {
    logger.error('oauth.session.unavailable', { req, provider: 'github', status: 500 });
    return res.status(500).send('セッション初期化エラー');
  }
  if (!req.session.oauth2) {
    req.session.oauth2 = {};
  }
  // FQDNからGithub認証設定を取得
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
  const githubConfig = getAuthProviderConfig(fqdn, 'github');
  if (!githubConfig || !githubConfig.enabled) {
    logger.warn('oauth.config.unavailable', { req, provider: 'github', status: 403 });
    return res.status(403).send('Github認証はこのFQDNで利用できません');
  }
  // 必要なら他の設定値もセッションに保存可能
  req.session.githubAuthConfig = githubConfig;
  logger.info('oauth.authorization.started', { req, provider: 'github' });
  passport.authenticate("github", {
    scope: ['user:email']
  })(req, res, next);
});
// Gitlab認証開始
router.get("/gitlab", (req, res, next) => {
  // セッションを初期化（必要な場合）
  if (!req.session) {
    logger.error('oauth.session.unavailable', { req, provider: 'gitlab', status: 500 });
    return res.status(500).send('セッション初期化エラー');
  }
  
  // passport-oauth2が期待する形式でsessionにoauth2オブジェクトを初期化
  if (!req.session.oauth2) {
    req.session.oauth2 = {};
  }
  // FQDNからGitLab認証設定を取得
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
  const gitlabConfig = getAuthProviderConfig(fqdn, 'gitlab');
  if (!gitlabConfig || !gitlabConfig.enabled) {
    logger.warn('oauth.config.unavailable', { req, provider: 'gitlab', status: 403 });
    return res.status(403).send('GitLab認証はこのFQDNで利用できません');
  }
  // セッションにGitLab URL情報を保存
  req.session.gitlabUrls = {
    gitlabInternalUrl: gitlabConfig.GITLAB_URL_INTERNAL,
    gitlabBrowserUrl: gitlabConfig.GITLAB_URL
  };
  // 必要なら他の設定値もセッションに保存可能
  req.session.gitlabAuthConfig = gitlabConfig;
  logger.info('oauth.authorization.started', { req, provider: 'gitlab' });

  // Strategyを都度登録（FQDNごとに設定値が異なるため）
  passport.use("gitlab", new GitLabStrategy({
    clientID: gitlabConfig.GITLAB_CLIENT_ID,
    clientSecret: gitlabConfig.GITLAB_CLIENT_SECRET,
    callbackURL: gitlabConfig.GITLAB_CALLBACK_URL,
    baseURL: gitlabConfig.GITLAB_URL,
    tokenURL: gitlabConfig.GITLAB_URL_INTERNAL + "/oauth/token",
    authorizationURL: gitlabConfig.GITLAB_URL + "/oauth/authorize",
    scope: ["read_user"]
  }, (accessToken, refreshToken, profile, done) => {
    logger.info('oauth.passport.succeeded', { provider: 'gitlab', secrets: { accessToken, refreshToken } });
    return done(null, profile);
  }));

  passport.authenticate("gitlab", {
    scope: ['read_user']
  })(req, res, next);
});

// hydra認証開始
router.get("/hydra", (req, res, next) => {
  // セッションを初期化（必要な場合）
  if (!req.session) {
    logger.error('oauth.session.unavailable', { req, provider: 'hydra', status: 500 });
    return res.status(500).send('セッション初期化エラー');
  }
  
  // passport-oauth2が期待する形式でsessionにoauth2オブジェクトを初期化
  if (!req.session.oauth2) {
    req.session.oauth2 = {};
  }

  // FQDNごとのHydra認証設定を取得
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
  const hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
  if (!hydraConfig || !hydraConfig.enabled) {
    logger.warn('oauth.config.unavailable', { req, provider: 'hydra', status: 403 });
    return res.status(403).send('Hydra認証はこのFQDNで利用できません');
  }
  req.session.hydraAuthConfig = hydraConfig;
  logger.info('oauth.authorization.started', { req, provider: 'hydra' });

  // Strategyを都度登録（FQDNごとに設定値が異なるため）
  passport.use("hydra", new OAuth2Strategy({
    authorizationURL: hydraConfig.HYDRA_AUTH_URL, // ブラウザアクセス用URL
    tokenURL: hydraConfig.HYDRA_TOKEN_URL_INTERNAL,// Docker環境ではhydra:4444を優先
    clientID: hydraConfig.HYDRA_CLIENT_ID,
    clientSecret: hydraConfig.HYDRA_CLIENT_SECRET,
    callbackURL: hydraConfig.HYDRA_CALLBACK_URL,
    scope: hydraConfig.HYDRA_SCOPE || ["openid", "profile", "email"],
    skipUserProfile: false,// UserProfile取得を有効化してemailなどの情報を取得
    state: true,// CSRF保護を有効化
    passReqToCallback: true, // reqオブジェクトをコールバックに渡す
    userProfileURL: hydraConfig.HYDRA_USERINFO_URL_INTERNAL // ユーザー情報取得エンドポイント
  // このコールバックは外部ライブラリが要求する署名のため max-params を許容する
  /* eslint-disable-next-line max-params */
  }, async (req, accessToken, refreshToken, profile, done) => {
    // ユーザー情報をuserinfoエンドポイントから手動取得（profileが空の場合の対策）
    if (!profile || !profile.email) {
      try {
        const userInfoResponse = await fetch(hydraConfig.HYDRA_USERINFO_URL_INTERNAL, {
          headers: {
            'Authorization': `Bearer ${accessToken}`
          }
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
  }));

  // passport認証を開始
  passport.authenticate("hydra", {
    scope: 'openid profile email'
  })(req, res, next);
});

// Hydra login challenge handler
router.get("/login", async (req, res) => {
  const loginChallenge = req.query.login_challenge;
  
  if (!loginChallenge) {
    return res.status(400).send("login_challenge parameter is required");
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
router.get("/consent", async (req, res) => {
  const consentChallenge = req.query.consent_challenge;
  
  if (!consentChallenge) {
    return res.status(400).send("consent_challenge parameter is required");
  }
  try {
    // テストユーザー情報を準備
    const testUserInfo = {
      username: 'testuser',
      email: 'testuser@example.com'
    };
    
    // コンセントチャレンジを受け入れる
    const acceptData = await acceptConsentChallenge(req, consentChallenge, ['openid', 'profile', 'email'], testUserInfo);
        
    return res.redirect(acceptData.redirect_to);
  } catch (error) {
    logger.error('oauth.consent.failed', { req, provider: 'hydra', error });
    return res.status(500).send('コンセント処理に失敗しました');
  }
});

// OAUTHコールバック
router.get("/callback", async (req, res, next) => {
  try {
    const handled = await _processOAuthCallback(req, res);
    if (!handled) return next();
    return undefined;
  } catch (err) {
    return next(err);
  }
});

// delegate 実装: 実際の処理を別関数に移動して callback の複雑度を下げる
async function _processOAuthCallback(req, res) {
  const code = req.query.code;
  const state = req.query.state;
  const isGitLabCallback = req.session?.gitlabUrls && code;
  const isHydraCallback = code && !isGitLabCallback; // GitLabでなければHydraと判断

  if (isGitLabCallback) return await _processGitLabCallback(req, res, code);
  if (isHydraCallback) return await _processHydraCallback(req, res, code, state);
  return false;
}

// helper: GitLab callback 専用ラッパー
async function _processGitLabCallback(req, res, code) {
  try {
    const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
    let gitlabConfig = req.session.gitlabAuthConfig;
    if (!gitlabConfig) gitlabConfig = getAuthProviderConfig(fqdn, 'gitlab');
    if (!gitlabConfig) {
      logger.warn('oauth.config.unavailable', { req, provider: 'gitlab' });
      const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
      res.redirect(prefix + "/?error=gitlab_config");
      return true;
    }
    const handled = await _handleGitLabCallback(req, res, code, gitlabConfig);
    return !!handled;
  } catch (error) {
    logger.error('oauth.callback.failed', { req, provider: 'gitlab', error });
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(prefix +"/?error=gitlab_auth");
    return true;
  }
}

// helper: Hydra callback 専用ラッパー
async function _processHydraCallback(req, res, code, state) {
  try {
    const handled = await _handleHydraCallback(req, res, code, state);
    return !!handled;
  } catch (e) {
    logger.error('oauth.callback.failed', { req, provider: 'hydra', error: e });
    return false;
  }
}

// Hydra認証コールバック専用
router.get("/hydra/callback", passport.authenticate("hydra", {
  failureRedirect: (global?.config?.rootPrefix || '/')+"/?error=hydra_auth"
}), (req, res) => {
  logger.info('oauth.callback.succeeded', { req, provider: 'hydra', status: 302 });
  
  // セッションにユーザー情報を保存
  req.session.user = req.user.profile;
  req.session.accessToken = req.user.accessToken;
  req.session.idToken = req.user.idToken;
  req.session.isAuthenticated = true;
  //rootPrefixをredirect先に設定
  const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
  res.redirect(prefix + "/");
});

// ログアウト
router.get("/logout", (req, res) => {
  // カスタム認証セッションをクリア
  if (req.session) {
    req.session.isAuthenticated = false;
    req.session.user = null;
    req.session.accessToken = null;
  }
  
  // Passport認証をログアウト
  req.logout(() => {
    //rootPrefixをredirect先に設定
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(prefix + "/");
  });
});

// ログイン状態確認API
router.get("/status", (req, res) => {
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');

  const currentAuthConfig = _resolveAuthConfigForFqdn(fqdn);
  if (currentAuthConfig.noAuthRequired) return res.json(_guestAuthResponse(currentAuthConfig));

  const user = _determineCurrentUser(req);
  const userInfo = normalizeUser(user);
  const email = userInfo.email || (userInfo.username ? userInfo.username + '@example.com' : null);
  const permissions = email ? getUserPermissions(email) : null;

  if (email) return res.json({ authenticated: true, user: userInfo, provider: _guessProvider(user), authConfig: currentAuthConfig, permissions });
  return res.json({ authenticated: false, user: userInfo, provider: null, authConfig: currentAuthConfig, permissions: null });
});

function _resolveAuthConfigForFqdn(fqdn) {
  return global.authList[fqdn] || global.authList['default'] || {};
}

function _guestAuthResponse(currentAuthConfig) {
  return {
    authenticated: true,
    user: { email: null, username: 'guest', displayName: 'ゲスト', avatar: null },
    provider: 'none',
    authConfig: currentAuthConfig,
    permissions: { level: 'full', description: 'フルアクセス（認証なしモード）', canView: true, canDownload: true, canUpload: true, canDelete: true }
  };
}

function _determineCurrentUser(req) {
  if (req.session?.isAuthenticated && req.session?.user) return req.session.user;
  if (req.isAuthenticated && req.isAuthenticated()) return req.user;
  return null;
}

function _guessProvider(user) {
  return user && user.provider ? user.provider : (user && user.profile ? 'hydra' : 'gitlab');
}

// 認証設定取得API
// 認証プロバイダー詳細設定を返すAPI
router.get('/config', (req, res) => {
  // global.authConfigはindex.jsでJSONから初期化済み
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
  const ret = global.authList[fqdn] || global.authList["default"] || {};
  logger.info('oauth.config.read', { req });
  res.json(ret);
});

// デバッグ用セッション情報API
router.get("/debug", (req, res) => {
  res.json({
    sessionExists: !!req.session,
    isAuthenticated: !!(req.session?.isAuthenticated || req.isAuthenticated?.())
  });
});

export default router;

// GitLab コールバック処理を分離
async function _handleGitLabCallback(req, res, code, gitlabConfig) {
  try {
    const tokenData = await getGitLabToken({
      code,
      clientId: gitlabConfig.GITLAB_CLIENT_ID,
      clientSecret: gitlabConfig.GITLAB_CLIENT_SECRET,
      callbackUrl: gitlabConfig.GITLAB_CALLBACK_URL,
      req
    });
    const userData = await getGitLabUserInfo(req, tokenData.access_token);

    req.session.user = userData;
    req.session.accessToken = tokenData.access_token;
    req.session.isAuthenticated = true;

    logger.info('oauth.callback.succeeded', { req, provider: 'gitlab', status: 302 });
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(prefix + "/");
    return true;
  } catch (err) {
    logger.error('oauth.callback.failed', { req, provider: 'gitlab', error: err });
    return false;
  }
}

// Hydra コールバック処理を分離
async function _handleHydraCallback(req, res, code, state) {
  // 分割されたヘルパーで処理を簡潔化
  try {
    const hydraConfig = _resolveHydraConfig(req);
    if (!hydraConfig) {
      logger.warn('oauth.config.unavailable', { req, provider: 'hydra' });
      const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
      res.redirect(prefix + "/?error=hydra_config");
      return true;
    }

    const tokenData = await _exchangeHydraToken(req, code, hydraConfig, state);
    const userData = await getHydraUserInfo(tokenData.access_token);
    const profileUser = _buildHydraProfile(userData, tokenData);
    _saveHydraSession(req, profileUser, tokenData, hydraConfig);

    logger.info('oauth.callback.succeeded', { req, provider: 'hydra', status: 302 });
    const prefix = (global?.config?.rootPrefix || '/').replace(/\/+$/, '');
    res.redirect(prefix + "/");
    return true;
  } catch (error) {
    logger.error('oauth.callback.failed', { req, provider: 'hydra', error });
    return false;
  }
}

// helper: hydra 設定を解決
function _resolveHydraConfig(req) {
  const fqdn = req?.headers?.host || (typeof window !== 'undefined' ? window.location.host : 'default');
  let hydraConfig = req.session?.hydraAuthConfig;
  if (!hydraConfig) hydraConfig = getAuthProviderConfig(fqdn, 'hydra');
  return hydraConfig || null;
}

// helper: トークンエクスチェンジ
async function _exchangeHydraToken(req, code, hydraConfig, state) {
  return getHydraToken({
    req,
    code,
    clientId: hydraConfig.HYDRA_CLIENT_ID,
    clientSecret: hydraConfig.HYDRA_CLIENT_SECRET,
    callbackUrl: hydraConfig.HYDRA_CALLBACK_URL,
    state
  });
}

// helper: profile を作成
function _buildHydraProfile(userData, tokenData) {
  return {
    profile: userData,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    idToken: tokenData.id_token
  };
}

// helper: セッションに保存
function _saveHydraSession(req, profileUser, tokenData, hydraConfig) {
  req.session.user = profileUser;
  req.session.accessToken = tokenData.access_token;
  req.session.refreshToken = tokenData.refresh_token;
  req.session.idToken = tokenData.id_token;
  req.session.isAuthenticated = true;
  req.session.hydraAuthConfig = hydraConfig;
  req.user = profileUser;
}
