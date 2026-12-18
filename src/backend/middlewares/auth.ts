/**
 * Passport の認証状態を確認し、未認証リクエストを後続の処理から除外する。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 * @returns 拒否時に送信した Express の応答
 */
export function ensureAuthenticated(req, res, next) {
  // グローバル認証設定を参照
  // 認証なしモードの場合は常にアクセス許可
  if (global.authList && global.authList.noAuthRequired) {
    return next();
  }

  if (process.env.NODE_ENV === 'test') {
    // テスト環境では認証バイパス
    return next();
  }

  // カスタムセッション認証チェック
  if (req.session?.isAuthenticated) {
    return next();
  }

  // 通常のPassport認証チェック
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }

  res.status(401).json({ error: '認証が必要です' });
}
