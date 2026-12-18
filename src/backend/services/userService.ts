// ユーザー管理サービス（簡易実装）
// 実際のプロダクション環境では、データベースやRedisなどを使用

const users = new Map<string, User>(); // メモリ内ユーザーストレージ
const allowedEmails = new Set<string>(); // 許可されたEmailアドレス

// --- Functional Domain Modeling 型定義 ---
type UserId = `${string}_${number}`;
type Email = string & { readonly brand: 'Email' };
type User = {
  id: UserId;
  username: string;
  email: Email;
  registeredAt: string;
  lastLoginAt: string | null;
};
type Result<T> = { ok: true; value: T } | { ok: false; error: Error };

// --- スマートコンストラクタ: Email検証 ---
/**
 * 入力をメールアドレスとして検証して小文字に正規化し、照合方法を統一する。
 * @param email 利用者のメールアドレス
 * @returns 検証済みメールアドレス、または形式エラー
 */
function createEmail(email: string): Result<Email> {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!email || !emailRegex.test(email)) {
    return { ok: false, error: new Error('有効なメールアドレス形式で入力してください') };
  }
  return { ok: true, value: email.toLowerCase() as Email };
}

// --- スマートコンストラクタ: UserId生成 ---
/**
 * ユーザー名と作成時刻からメモリ内の照合に使う識別子を生成する。
 * @param {string} username ユーザー名
 * @returns {UserId} ユーザー識別子
 */
function createUserId(username: string): UserId {
  return `${username}_${Date.now()}`;
}

// --- 純粋関数: ユーザー生成 ---
/**
 * 検証済みのユーザー情報を組み立て、メモリ内のユーザーストアで使う形式を揃える。
 * @param username 利用者名
 * @param email 利用者のメールアドレス
 * @returns 生成したユーザー情報、または検証エラー
 */
function createUser(username: string, email: string): Result<User> {
  const emailResult = createEmail(email);
  if (!username || !emailResult.ok) {
    return { ok: false, error: new Error('ユーザー名と有効なメールアドレスは必須です') };
  }
  const user: User = {
    id: createUserId(username),
    username,
    email: emailResult.value,
    registeredAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  return { ok: true, value: user };
}

// --- 認可判定の純粋関数化 ---
/**
 * メールアドレスを許可リストと同じ形式で照合する。
 * @param email 利用者のメールアドレス
 * @returns 指定のメールアドレスが許可されているかどうか
 */
function isEmailAuthorizedPure(email) {
  return allowedEmails.has(email.toLowerCase());
}

// --- 許可されたEmailアドレスを設定（初期化）
/** 環境変数の許可リストを読み込み、プロセス内の認可判定を初期化する。 */
export function initializeAllowedEmails() {
  // 環境変数から許可メールアドレスを読み込み
  const allowedEmailsEnv = process.env.ALLOWED_EMAILS || '';
  const emailList = allowedEmailsEnv
    .split(',')
    .map((email) => email.trim())
    .filter((email) => email);
  // デフォルトで管理者メールを追加
  const defaultEmails = [];

  [...defaultEmails, ...emailList].forEach((email) => {
    allowedEmails.add(email.toLowerCase());
  });
}

/**
 * ユーザーを登録する
 * @param {string} username - ユーザー名
 * @param {string} email - メールアドレス
 * @returns {Object} - 登録結果
 */
export function registerUser(username: string, email: string) {
  const userResult = createUser(username, email);
  if (userResult.ok === false) throw userResult.error;
  const user = userResult.value;
  users.set(user.id, user);
  return {
    success: true,
    user,
    isAuthorized: isEmailAuthorizedPure(user.email),
  };
}

/**
 * ユーザーログイン処理
 * @param {string} username - ユーザー名
 * @param {string} email - メールアドレス
 * @returns {Object} - ログイン結果
 */
export function loginUser(username: string, email: string) {
  const emailResult = createEmail(email);
  if (emailResult.ok === false) throw emailResult.error;
  const normalizedEmail = emailResult.value;
  let existingUser = null;
  for (const user of users.values()) {
    if (user.email === normalizedEmail || user.username === username) {
      existingUser = user;
      break;
    }
  }
  if (!existingUser) {
    return registerUser(username, normalizedEmail);
  }
  existingUser.lastLoginAt = new Date().toISOString();
  existingUser.email = normalizedEmail;
  existingUser.username = username;
  return {
    success: true,
    user: existingUser,
    isAuthorized: isEmailAuthorizedPure(normalizedEmail),
  };
}

/**
 * Emailアドレスが認可されているかチェック
 * @param {string} email - メールアドレス
 * @returns {boolean} - 認可されているかどうか
 */
export function isEmailAuthorized(email: string) {
  const normalizedEmail = email.toLowerCase();
  return allowedEmails.has(normalizedEmail);
}

/**
 * ユーザー情報を取得
 * @param {string} userId - ユーザーID
 * @returns {Object|null} - ユーザー情報
 */
export function getUser(userId: string) {
  return users.get(userId) || null;
}

/**
 * Emailでユーザーを検索
 * @param {string} email - メールアドレス
 * @returns {Object|null} - ユーザー情報
 */
export function getUserByEmail(email: string) {
  const normalizedEmail = email.toLowerCase();
  for (const user of users.values()) {
    if (user.email === normalizedEmail) {
      return user;
    }
  }
  return null;
}

/**
 * 全ユーザー一覧を取得（管理用）
 * @returns {Array} - ユーザー一覧
 */
export function getAllUsers() {
  return Array.from(users.values());
}

/**
 * 許可されたEmailアドレス一覧を取得
 * @returns {Array} - 許可されたEmailアドレス一覧
 */
export function getAllowedEmails() {
  return Array.from(allowedEmails);
}

/**
 * 許可されたEmailアドレスを追加
 * @param {string} email - 追加するメールアドレス
 */
export function addAllowedEmail(email: string) {
  const normalizedEmail = email.toLowerCase();
  allowedEmails.add(normalizedEmail);
  console.log('[UserService] 許可Emailアドレス追加:', normalizedEmail);
}

/**
 * 許可されたEmailアドレスを削除
 * @param {string} email - 削除するメールアドレス
 */
export function removeAllowedEmail(email: string) {
  const normalizedEmail = email.toLowerCase();
  allowedEmails.delete(normalizedEmail);
  console.log('[UserService] 許可Emailアドレス削除:', normalizedEmail);
}
