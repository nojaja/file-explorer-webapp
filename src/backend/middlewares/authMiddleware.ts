// 認証・認可ミドルウェア

import {
  canUserAccess,
  canUserPerformAction,
  getDefaultRootPath,
  getRootPathById,
  getUserPermissions,
} from '../services/authorizationService.ts';
import { getUserByEmail, isEmailAuthorized } from '../services/userService.ts';
import { getHydraUserInfo } from '../util/hydraTokenHelper.ts';
import { logger } from '../util/logger.ts';

const authenticationNotRequiredEvent = 'auth.not_required';
const invalidAuthenticationMessage = '認証情報が不正です。';

// ユーザーEmail抽出ヘルパー（モジュールスコープで共通利用）
/**
 * セッションと認証プロバイダーの情報から、認可に使うメールアドレスを取得する。
 * @param req HTTP リクエスト
 * @returns 認可に使用するメールアドレス。取得できない場合は null
 */
function _extractEmailFromReq(req) {
  if (req.session && req.session.isAuthenticated && req.session.user) {
    if (req.session.user.profile && req.session.user.profile.email) return req.session.user.profile.email;
    if (req.session.user.email) return req.session.user.email;
    return null;
  }
  if (req.user && req.user.email) return req.user.email;
  return null;
}

/**
 * OAuth認証チェックミドルウェア
 * リクエストヘッダーのAuthorizationトークンをチェックして認証状態を確認
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 * @returns 認証できない場合に送信した Express の応答
 */
export async function authMiddleware(req, res, next) {
  if (req.headers.cookie) {
    logger.info('auth.cookie.received', { req, secrets: { cookie: req.headers.cookie } });
  }

  // 認証が無効な場合はスキップ
  if (global.authList.noAuthRequired) {
    logger.info(authenticationNotRequiredEvent, { req, provider: 'none' });
    return next();
  }

  // セッション認証（GitLab, GitHub, Hydraのいずれか）
  if (req.isAuthenticated && req.isAuthenticated()) {
    logger.info('auth.passport.succeeded', { req });
    return next();
  }
  if (req.session && req.session.user) {
    logger.info('auth.session.succeeded', { req });
    req.user = req.session.user;
    return next();
  }

  // Bearerトークン認証（Hydra用）
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    try {
      const userInfo = await getHydraUserInfo(token);
      logger.info('auth.bearer.succeeded', { req, provider: 'hydra' });
      req.user = userInfo;
      req.accessToken = token;
      return next();
    } catch (error) {
      logger.error('auth.bearer.failed', { req, provider: 'hydra', error });
    }
  }

  // どちらもなければ401
  logger.warn('auth.missing', { req, status: 401 });
  return res.status(401).json({
    error: 'Unauthorized',
    message: '認証が必要です。ログインしてください。',
  });
}

/**
 * Email認可チェックミドルウェア
 * ユーザーのEmailアドレスが許可リストに含まれているかチェック
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 * @returns メールアドレスによる認可に失敗した場合の応答
 */
export async function emailAuthorizationMiddleware(req, res, next) {
  // 認証が無効な場合はスキップ
  if (global.authList.noAuthRequired) {
    logger.info(authenticationNotRequiredEvent, { req, provider: 'none' });
    return next();
  }

  // 認証ミドルウェアが先に実行されていることを確認
  if (!req.user) {
    logger.warn('auth.email.unauthenticated', { req, status: 401 });
    return res.status(401).json({
      error: 'Unauthorized',
      message: invalidAuthenticationMessage,
    });
  }

  const userEmail = req.user.email;
  if (!userEmail) {
    logger.warn('auth.email.missing', { req, status: 403 });
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Emailアドレスが設定されていないため、アクセスできません。',
    });
  }

  // Email認可チェック
  const isAuthorized = isEmailAuthorized(userEmail);
  if (!isAuthorized) {
    logger.warn('auth.email.denied', { req, status: 403 });
    return res.status(403).json({
      error: 'Forbidden',
      message: `アクセスが拒否されました。Emailアドレス「${userEmail}」は許可されていません。`,
    });
  }

  logger.info('auth.email.allowed', { req });

  // ローカルユーザー情報も取得してリクエストに追加
  const localUser = getUserByEmail(userEmail);
  if (localUser) {
    req.localUser = localUser;
  }

  next();
}

/**
 * 統合認証ミドルウェア（認証 + Email認可）
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export async function fullAuthMiddleware(req, res, next) {
  await authMiddleware(req, res, async (err) => {
    if (err) return next(err);
    await emailAuthorizationMiddleware(req, res, next);
  });
}

/**
 * 管理者認証ミドルウェア（特定の管理者Emailのみ許可）
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export async function adminAuthMiddleware(req, res, next) {
  await fullAuthMiddleware(req, res, (err) => {
    if (err) return next(err);

    const adminEmails = ['admin@example.com', 'admin@localhost'];

    const userEmail = req.user?.email?.toLowerCase();
    if (!adminEmails.includes(userEmail)) {
      logger.warn('auth.admin.denied', { req, status: 403 });
      return res.status(403).json({
        error: 'Forbidden',
        message: '管理者権限が必要です。',
      });
    }

    logger.info('auth.admin.allowed', { req });
    next();
  });
}

/**
 * 新しい認可システム用ミドルウェア
 */

/**
 * 基本アクセス認可ミドルウェア（認証 + アクセス権チェック）
 * 「アクセス不可」ユーザーをブロック
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 * @returns アクセスできない場合に送信した Express の応答
 */
export async function accessAuthorizationMiddleware(req, res, next) {
  // 認証が無効な場合はスキップ
  if (global.authList.noAuthRequired) {
    logger.info(authenticationNotRequiredEvent, { req, provider: 'none' });
    return next();
  }
  const userEmail = _extractEmailFromReq(req);

  // ユーザー情報が見つからない場合
  if (!userEmail) {
    logger.warn('auth.access.unauthenticated', { req, status: 401 });
    return res.status(401).json({
      error: 'Unauthorized',
      message: '認証情報が不正です。再度ログインしてください。',
    });
  }

  // アクセス権チェック（viewアクセス）
  const canAccess = canUserAccess(userEmail);
  if (!canAccess) {
    logger.warn('auth.access.denied', { req, status: 403 });
    return res.status(403).json({
      error: 'Forbidden',
      message: `アクセスが拒否されました。Emailアドレス「${userEmail}」にはアクセス権限がありません。`,
    });
  }

  logger.info('auth.access.allowed', { req });
  req.userPermissions = getUserPermissions(userEmail);
  const localUser = getUserByEmail(userEmail);
  if (localUser) req.localUser = localUser;
  if (!req.user) req.user = req.session.user;
  return next();
}

/**
 * 操作権限チェックミドルウェア生成関数
 * @param {string} action - チェックする操作 (view/download/upload/delete)
 * @returns {Function} - ミドルウェア関数
 */
export function createActionAuthorizationMiddleware(action: string) {
  return async (req, res, next) => {
    // 認証が無効な場合はスキップ
    if (global.authList.noAuthRequired) {
      logger.info(authenticationNotRequiredEvent, { req, provider: 'none' });
      return next();
    }

    const userEmail = _extractEmailFromReq(req);
    if (!userEmail) {
      logger.warn('auth.action.unauthenticated', { req, status: 401 });
      return res.status(401).json({ error: 'Unauthorized', message: invalidAuthenticationMessage });
    }

    const canPerform = canUserPerformAction(userEmail, action);

    if (!canPerform) {
      logger.warn('auth.action.denied', { req, status: 403 });
      return res.status(403).json({
        error: 'Forbidden',
        message: `この操作は許可されていません。権限が不足しています。`,
      });
    }

    logger.info('auth.action.allowed', { req });
    next();
  };
}

/**
 * 統合認証・認可ミドルウェア（認証 + アクセス権限）
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export async function fullAccessAuthMiddleware(req, res, next) {
  await authMiddleware(req, res, async (err) => {
    if (err) return next(err);
    await accessAuthorizationMiddleware(req, res, next);
  });
}

/**
 * 操作と保存領域を組にして判定する Express ミドルウェアを生成する。
 * @param action 判定する操作名
 * @param resolveRootPathId 要求から保存領域 ID を取得する関数
 * @returns 保存領域の指定と操作権限を確認する Express ミドルウェア
 */
export function createRootPathAuthorizationMiddleware(action, resolveRootPathId = _resolveQueryRootPathId) {
  return (req, res, next) => {
    const noAuthRequired = global.authList?.noAuthRequired === true;
    const email = _extractEmailFromReq(req);
    if (!noAuthRequired && (typeof email !== 'string' || !email)) {
      logger.warn('auth.action.unauthenticated', { req, status: 401 });
      return res.status(401).json({ error: 'Unauthorized', message: invalidAuthenticationMessage });
    }

    const rootPathId = resolveRootPathId(req);
    if (!isConfiguredRoot(rootPathId)) {
      return res.status(400).json({ error: '有効な保存領域 ID を指定してください。' });
    }
    if (!noAuthRequired && canUserPerformAction(email, action, rootPathId) !== true) {
      logger.warn('auth.action.denied', { req, status: 403 });
      return res
        .status(403)
        .json({ error: 'Forbidden', message: 'この操作は許可されていません。権限が不足しています。' });
    }

    req.authorizedRootPathId = rootPathId;
    if (noAuthRequired) {
      logger.info(authenticationNotRequiredEvent, { req, provider: 'none' });
    } else {
      logger.info('auth.action.allowed', { req });
    }
    return next();
  };
}

/**
 * クエリ、セッション、既定値の順で、認可判定に使う保存領域 ID を選ぶ。
 * @param req HTTP リクエスト
 * @returns 現在の要求で使う保存領域 ID
 */
function _resolveQueryRootPathId(req) {
  return req.query.rootPathId ?? req.session?.selectedRootPathId ?? getDefaultRootPath()?.id;
}

/**
 * 保存領域 ID の形式と設定を確認し、認可に使える値に絞る。
 * @param {unknown} rootPathId リクエストで指定された保存領域 ID
 * @returns {boolean} 設定された保存領域を指すかどうか
 */
function isConfiguredRoot(rootPathId: unknown) {
  return typeof rootPathId === 'string' && rootPathId.length > 0 && Boolean(getRootPathById(rootPathId));
}
