/**
 * アップロードと権限照会で同じ優先順を使い、リクエストから利用者の識別子を取得する。
 * @param {import('express').Request} req 認証情報を含むリクエスト
 * @returns {string | null} 利用者の識別子
 */
export function extractRequestEmail(req: import('express').Request) {
  const session = req.session;
  const user = req.user || getSessionUser(session);
  const { profile, email, username } = user || {};
  return profile?.email || email || username || session?.email || null;
}

/**
 * Passport と直接認証の保存形式を吸収して、セッションに保存された利用者を返す。
 * @param {import('express').Request['session']} session セッション
 * @returns {Express.User | null | undefined} 保存された利用者
 */
function getSessionUser(session: import('express').Request['session']) {
  return session?.passport?.user?.profile || session?.user;
}
