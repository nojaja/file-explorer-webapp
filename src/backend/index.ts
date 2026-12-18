import './util/suppressSensitiveDebug.ts';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors'; // CORSミドルウェアをインポート
import dotenv from 'dotenv';
import express from 'express';
import session from 'express-session';
import Handlebars from 'handlebars';
import passport from 'passport';
import * as sourceMapSupport from 'source-map-support';
import { gitlabUrlReplaceMiddleware } from './middlewares/gitlabUrlReplace.ts';
import { hydraUrlReplaceMiddleware } from './middlewares/hydraUrlReplace.ts';
import authRouter from './routes/auth.ts';
import deleteRouter from './routes/delete.ts';
import downloadRouter from './routes/download.ts';
import listRouter from './routes/list.ts';
import permissionsRouter from './routes/permissions.ts';
import renameRouter from './routes/rename.ts';
import rootPathsRouter from './routes/rootpaths.ts';
import testAuthRouter from './routes/test-auth.ts';
import uploadRouter from './routes/upload.ts';
import { initializeAuthorization } from './services/authorizationService.ts';
import { initializeAllowedEmails, loginUser } from './services/userService.ts';
import {
  acceptConsentChallenge,
  acceptLoginChallenge,
  getConsentRequest,
  rejectConsentChallenge,
} from './util/hydraTokenHelper.ts';
import { assignRequestId, logger } from './util/logger.ts';

type ProviderSettings = { enabled?: boolean; GITLAB_URL?: string } & Record<string, unknown>;
type ProvidersByHost = Record<string, Record<string, ProviderSettings>>;

const contentTypeHeader = 'Content-Type';

//デバッグ用のsourceMap設定
sourceMapSupport.install();
// .env読込
dotenv.config();

const WEB_ROOT_PATH = (process.env.WEB_ROOT_PATH || '/').replace(/(^\/+|\/+?$)/g, ''); // 先頭・末尾のスラッシュを除去
const rootPrefix = WEB_ROOT_PATH ? `/${WEB_ROOT_PATH}/`.replace(/\/+/g, '/') : '/';
console.log('[WEB_ROOT_PATH] 設定されたWEB_ROOT_PATH:', WEB_ROOT_PATH);

// 認可設定ファイルパス
global.config = {
  authorizationConfigPath:
    process.env.AUTHORIZATION_CONFIG_PATH || path.resolve(process.cwd(), 'conf/authorization-config.json'),
  rootPrefix: rootPrefix,
};

// 認証プロバイダー設定ファイルのパス
const providerConfigPath =
  process.env.AUTHORIZATION_PROVIDER_CONFIG_PATH ||
  path.resolve(process.cwd(), 'conf/authorization-provider-config.json');
let providerConfig: { providers: ProvidersByHost };
try {
  const raw = fs.readFileSync(providerConfigPath, 'utf8');
  providerConfig = JSON.parse(raw);
  providerConfig = _applyProviderConfigOverrides(providerConfig);
} catch (e) {
  logger.error('oauth.config.failed', { error: e });
  providerConfig = { providers: {} };
}

// 新構造: providers: { [fqdn]: { [PROVIDER]: { ... } } }
global.authList = {};
global.authConfig = {}; // authList: 各プロバイダーの有効/無効フラグ
try {
  if (providerConfig.providers && typeof providerConfig.providers === 'object') {
    for (const fqdn of Object.keys(providerConfig.providers)) {
      _processProviderConfigForFqdn(fqdn, providerConfig.providers[fqdn]);
    }
  }
} catch (error) {
  logger.error('oauth.config.failed', { error });
}

/**
 * ホストごとのプロバイダー定義を処理し、認証設定を起動時に確認できるようにする。
 * @param fqdn クライアントがアクセスしたホスト名
 * @param providersObj ホストに紐付くプロバイダーの定義
 */
function _processProviderConfigForFqdn(fqdn: string, providersObj: Record<string, ProviderSettings>) {
  const enabledProviders: Record<string, ProviderSettings> = {};
  for (const [providerName, providerObj] of Object.entries(providersObj || {})) {
    if (providerObj && providerObj.enabled) enabledProviders[providerName] = providerObj;
  }
  logger.info('oauth.config.loaded', { count: Object.keys(enabledProviders).length });
  global.authList[fqdn] = { noAuthRequired: false };
  global.authConfig[fqdn] = {};
  for (const providerName of Object.keys(enabledProviders)) {
    const provConfig = enabledProviders[providerName];
    global.authList[fqdn][providerName] = !!provConfig.enabled;
    global.authConfig[fqdn][providerName] = { ...provConfig };
  }
  global.authList[fqdn].noAuthRequired = Object.keys(enabledProviders).length === 0;
}

/**
 * 実行環境に応じてプロバイダー URL を補正し、デプロイごとの設定を反映する。
 * @param config プロバイダーの設定
 * @param config.providers ホストごとのプロバイダー設定
 * @returns 運用環境の設定を反映したプロバイダー定義
 */
function _applyProviderConfigOverrides(config: { providers: ProvidersByHost }) {
  const gitlabPublicUrl = process.env.GITLAB_PUBLIC_URL;
  if (!gitlabPublicUrl || !config?.providers || typeof config.providers !== 'object') {
    return config;
  }

  for (const providersObj of Object.values(config.providers)) {
    if (!providersObj?.gitlab) {
      continue;
    }
    providersObj.gitlab.GITLAB_URL = gitlabPublicUrl;
  }

  return config;
}

// Handlebarsテンプレートヘルパー関数
const templatesDir = path.resolve('src/templates');

// 認可システムを初期化
initializeAuthorization();
// 初期化
initializeAllowedEmails();
const app = express();
app.use(assignRequestId);
const PORT = Number(process.env.PORT || 3000);

// CORS設定（フロントエンドが同一オリジンでない場合は環境変数で指定）
const allowedOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  }),
);

// セッション
app.set('trust proxy', 1);
app.use(
  session({
    secret: randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: true, // OAuth stateパラメータのためtrueに変更
    cookie: {
      secure: false,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60,
      httpOnly: true, // セキュリティ向上のため追加
      path: '/',
    },
    name: 'file-explorer-session', // セッション名を明示的に設定
    rolling: true, // アクセスごとにセッション期限をリセット
  }),
);

// passport初期化
app.use(passport.initialize());
app.use(passport.session());

// GitLab URL置換ミドルウェア
app.use(gitlabUrlReplaceMiddleware);
// Hydra URL置換ミドルウェア
app.use(hydraUrlReplaceMiddleware);

// dist配下のバンドルを静的配信（catch-allより前に追加）
app.use(`${rootPrefix}dist`, express.static(path.join(process.cwd(), 'dist')));
// assetsパスをdist/assetsに配信（SPA対応）
app.use(`${rootPrefix}assets`, express.static(path.join(process.cwd(), 'dist/assets')));
// index.htmlのみWEB_ROOT_PATHを埋め込んで返す
app.get(`${rootPrefix}`, async (req, res) => {
  const indexPath = path.join(process.cwd(), 'src/frontend/index.html');
  try {
    let html = await fs.promises.readFile(indexPath, 'utf8');
    // __WEB_ROOT_PATH__ を全て置換する（複数箇所に出現する可能性があるため global replace）
    html = html.replace(/__WEB_ROOT_PATH__/g, rootPrefix.replace(/\/$/, ''));
    res.setHeader(contentTypeHeader, 'text/html');
    res.send(html);
  } catch (e) {
    logger.error('http.page.failed', { req, error: e });
    res.status(500).send('index.htmlの配信に失敗しました');
  }
});
// その他静的ファイル
app.use(rootPrefix, express.static(path.join(process.cwd(), 'src/frontend')));
// CSS ファイルの配信（正しいMIMEタイプを設定）
app.use(
  `${rootPrefix}styles`,
  express.static(path.join(process.cwd(), 'src/styles'), {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.css')) {
        res.setHeader(contentTypeHeader, 'text/css');
      }
    },
  }),
);

// アップロードは本文を読み込む前に認証する。
app.use(`${rootPrefix}api/upload`, uploadRouter);
app.use(`${rootPrefix}api/delete`, deleteRouter);

// JSONボディ
app.use(express.json());

// ルーティング
app.use(`${rootPrefix}api/list`, listRouter);
app.use(`${rootPrefix}api/download`, downloadRouter);
app.use(`${rootPrefix}api/rootpaths`, rootPathsRouter);
app.use(`${rootPrefix}api/permissions`, permissionsRouter);
app.use(`${rootPrefix}api/rename`, renameRouter);
app.use(`${rootPrefix}auth`, authRouter);
app.use(`${rootPrefix}test/auth`, testAuthRouter);

// hydra用ログイン画面
app.get(`${rootPrefix}login`, (req, res) => {
  const { login_challenge } = req.query;
  try {
    const html = renderTemplate('login', { login_challenge });
    res.send(html);
  } catch (error) {
    logger.error('oauth.login.template_failed', { req, provider: 'hydra', error });
    res.status(500).send('ログイン画面の表示でエラーが発生しました');
  }
});

app.post(`${rootPrefix}login`, express.urlencoded({ extended: false }), async (req, res) => {
  const { login_challenge, username, email } = req.body;
  logger.info('oauth.login.received', { req, provider: 'hydra', secrets: { login_challenge } });

  // 入力検証
  const invalid = _validateLoginInput(login_challenge, username);
  if (invalid)
    return _renderError(req, res, {
      title: '入力エラー',
      message: invalid.message,
      backLink: `/login?login_challenge=${login_challenge}`,
      status: invalid.status,
    });

  // Email 正規化
  const finalEmail = _computeFinalEmail(username, email);

  try {
    const result = loginUser(username, finalEmail);
    if (!result.isAuthorized)
      return _renderError(req, res, {
        title: 'アクセス拒否',
        message: `申し訳ございません。お使いのメールアドレス「${finalEmail}」はこのシステムにアクセスする権限がありません。`,
        backLink: `/login?login_challenge=${login_challenge}`,
        status: 403,
      });

    // セッションに保存
    req.session.users = req.session.users || {};
    req.session.users[username] = result.user;

    // Hydra による accept
    const subject = JSON.stringify({
      username: result.user.username,
      email: result.user.email,
      userId: result.user.id,
    });
    const acceptData = await acceptLoginChallenge(req, login_challenge, subject);
    logger.info('oauth.login.accepted', { req, provider: 'hydra' });
    if (acceptData.redirect_to) return res.redirect(acceptData.redirect_to);
    return res.status(500).send('hydra login accept失敗');
  } catch (err) {
    logger.error('oauth.login.failed', { req, provider: 'hydra', error: err });
    return _renderError(req, res, {
      title: '認証エラー',
      message: '認証処理中にエラーが発生しました',
      backLink: `/login?login_challenge=${login_challenge}`,
      status: 500,
    });
  }
});

// --- helpers for login ---
/**
 * フォームの必須項目を検証し、ユーザー登録や外部呼び出しを行う前に入力不足を返す。
 * @param login_challenge Hydra のログインチャレンジ
 * @param username 利用者名
 * @returns 不足項目のエラー情報。検証に成功した場合は null
 */
function _validateLoginInput(login_challenge, username) {
  if (!login_challenge || !username) return { message: 'ユーザー名とlogin_challengeは必須項目です。', status: 400 };
  return null;
}

/**
 * ログインフォームのメールアドレスを解決し、ユーザー登録と認可で同じ値を使う。
 * @param username 利用者名
 * @param email 利用者のメールアドレス
 * @returns 登録または認可に使うメールアドレス
 */
function _computeFinalEmail(username, email) {
  if (email) return email;
  if (username === 'testuser') return 'testuser@example.com';
  return `${username}@example.com`;
}

/**
 * 共通テンプレートでエラー応答を返し、テンプレート生成に失敗した場合も状態コードを維持する。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param {{title: string, message: string, backLink?: string | null, status?: number}} errorView エラー画面に渡す表示項目
 * @returns 状態コードと本文を送信した Express の応答
 */
function _renderError(
  req,
  res,
  {
    title,
    message,
    backLink = null,
    status = 500,
  }: { title: string; message: string; backLink?: string | null; status?: number },
) {
  try {
    const html = renderTemplate('error', { title, message, backLink });
    return res.status(status).send(html);
  } catch (err) {
    logger.error('oauth.error_template.failed', { req, provider: 'hydra', error: err });
    return res.status(status).send(message);
  }
}

app.get(`${rootPrefix}consent`, async (req, res) => {
  const { consent_challenge } = req.query;
  if (typeof consent_challenge !== 'string' || !consent_challenge) {
    return res.status(400).send('不正なリクエスト');
  }
  try {
    // hydraTokenHelperを使用してコンセントリクエスト情報を取得
    const data = await getConsentRequest(req, consent_challenge);

    // ユーザー情報をsubjectから取得
    let userInfo = null;
    try {
      userInfo = JSON.parse(data.subject || '{}');
    } catch {
      // subjectがJSON形式でない場合はそのまま使用
      userInfo = { username: data.subject, email: '' };
    }

    // スコープの説明を準備
    const scopeDesc = {
      openid: 'OpenID Connect - ログイン認証',
      profile: 'プロフィール情報（ユーザー名等）',
      email: 'メールアドレス',
    };

    const scopes = (data.requested_scope || []).map((scope) => ({
      name: scope,
      description: scopeDesc[scope] || scope,
    }));

    const html = renderTemplate('consent', {
      consent_challenge,
      user: userInfo,
      scopes: scopes,
    });
    res.send(html);
  } catch (error) {
    logger.error('oauth.consent_request.failed', { req, provider: 'hydra', error });
    try {
      const html = renderTemplate('error', {
        title: 'コンセント情報取得エラー',
        message: 'コンセント情報の取得に失敗しました',
        backLink: null,
      });
      res.status(500).send(html);
    } catch (templateError) {
      logger.error('oauth.consent.template_failed', { req, provider: 'hydra', error: templateError });
      res.status(500).send('コンセント情報の取得でエラーが発生しました');
    }
  }
});

app.post(`${rootPrefix}consent`, express.urlencoded({ extended: false }), async (req, res) => {
  const { consent_challenge, accept } = req.body;
  if (!consent_challenge) return res.status(400).send('不正なリクエスト');

  try {
    // コンセントリクエスト情報を取得してユーザー情報を抽出
    const consentRequestData = await getConsentRequest(req, consent_challenge);
    let userInfo = null;
    try {
      userInfo = JSON.parse(consentRequestData.subject || '{}');
    } catch {
      userInfo = { username: consentRequestData.subject, email: '' };
    }

    let data: { redirect_to: string };
    if (accept === '1') {
      // 許可: hydraTokenHelperを使用してコンセント受け入れ（ユーザー情報付き）
      data = await acceptConsentChallenge(req, consent_challenge, ['openid', 'profile', 'email'], userInfo);
      logger.info('oauth.consent.accepted', { req, provider: 'hydra' });
    } else {
      // 拒否: hydraTokenHelperを使用してコンセント拒否
      data = await rejectConsentChallenge(req, consent_challenge);
    }

    // リダイレクト処理
    if (data.redirect_to) return res.redirect(data.redirect_to);
    return res.status(500).send(`hydra consent ${accept === '1' ? 'accept' : 'reject'}失敗`);
  } catch (error) {
    logger.error('oauth.consent.failed', { req, provider: 'hydra', error });
    try {
      const html = renderTemplate('error', {
        title: 'コンセント処理エラー',
        message: 'コンセント処理に失敗しました',
        backLink: `/consent?consent_challenge=${consent_challenge}`,
      });
      return res.status(500).send(html);
    } catch (templateError) {
      logger.error('oauth.consent.template_failed', { req, provider: 'hydra', error: templateError });
      return res.status(500).send('コンセント処理でエラーが発生しました');
    }
  }
});

// 静的ファイル配信

// Handlebarsテンプレートディレクトリとレンダリング関数を定義
// Handlebarsヘルパーを登録（改行をHTMLの<br>に変換）
Handlebars.registerHelper('nl2br', (text) => {
  if (!text) return '';
  return new Handlebars.SafeString(text.replace(/\n/g, '<br>'));
});

/**
 * サーバー側テンプレートを描画する。
 * @param templateName テンプレート名
 * @param data 描画に使うデータ
 * @returns 表示用の HTML
 */
function renderTemplate(templateName: string, data: object = {}) {
  const templatePath = path.join(templatesDir, `${templateName}.hbs`);
  const templateContent = fs.readFileSync(templatePath, 'utf8');
  const template = Handlebars.compile(templateContent);
  return template(data).replace(/__WEB_ROOT_PATH__/g, rootPrefix.replace(/\/$/, ''));
}

// --- パスポート戦略のグローバル初期化はFQDNごとの設定に対応できないためコメントアウト ---
// 必要に応じてauth.js側でFQDNごとにStrategyを登録してください

passport.serializeUser((user, done) => {
  done(null, user);
});
passport.deserializeUser((user, done) => {
  done(null, user);
});

// エラーハンドリング
app.use((err, req, res, next) => {
  logger.error('http.request.failed', { req, error: err });
  if (res.headersSent) return next(new Error('サーバ内部エラーが発生しました'));
  return res.status(500).json({ error: 'サーバ内部エラーが発生しました' });
});

// SPA用catch-all（静的ファイルに該当しない場合のみindex.htmlを返す）
// 注意: 未マッチルートでは SPA の index.html を返すが、__WEB_ROOT_PATH__ プレースホルダを
// 置換して返すようにする（複数の場所で index を返すため統一して置換処理を行う）
app.get('*', async (req, res) => {
  try {
    const indexPath = path.resolve(process.cwd(), 'src/frontend/index.html');
    let html = await fs.promises.readFile(indexPath, 'utf8');
    html = html.replace(/__WEB_ROOT_PATH__/g, rootPrefix.replace(/\/$/, ''));
    res.setHeader(contentTypeHeader, 'text/html');
    return res.send(html);
  } catch (err) {
    logger.error('http.page.failed', { req, error: err });
    return res.status(500).send('index.html の配信に失敗しました');
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`サーバ起動: http://0.0.0.0:${PORT}`);
});
