import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

type LogContext = { req?: object; provider?: string; status?: number };
type LogFields = LogContext & { count?: number; secrets?: Record<string, unknown>; error?: unknown };
type LogRecord = {
  event: string;
  requestId?: string;
  provider?: string;
  status?: number;
  count?: number;
  reason?: string;
};

const requestIds = new WeakMap<object, string>();
const providers = new Set(['gitlab', 'hydra', 'github', 'none']);
const secretFields = new Map(
  Object.entries({
    accesstoken: 'access_token',
    refreshtoken: 'refresh_token',
    idtoken: 'id_token',
    token: 'token',
    authorization: 'authorization',
    cookie: 'cookie',
    setcookie: 'set_cookie',
    sessionid: 'session_id',
    clientsecret: 'client_secret',
    gitlabclientsecret: 'client_secret',
    hydraclientsecret: 'client_secret',
    githubclientsecret: 'client_secret',
    code: 'code',
    state: 'state',
    oauth2states: 'state',
    loginchallenge: 'login_challenge',
    consentchallenge: 'consent_challenge',
  }),
);

/**
 * 要求と応答に同じ識別子を付けて、ログをリクエスト単位で追跡できるようにする。
 * @param req HTTP リクエスト
 * @param res HTTP 応答
 * @param next 後続の Express ハンドラー
 */
export function assignRequestId(req: Request, res: Response, next: NextFunction) {
  const requestId = randomUUID();
  requestIds.set(req, requestId);
  res.setHeader('X-Request-Id', requestId);
  next();
}

/**
 * 秘密情報のキーだけを使用し、認証ログに値を載せない。
 * @param secrets ログ出力前にマスクする値
 * @returns キーごとの秘匿表示を格納したレコード
 */
function maskSecrets(secrets?: Record<string, unknown>) {
  const masked: Record<string, string> = {};
  for (const [name, value] of Object.entries(secrets ?? {})) {
    const field = secretFields.get(name.toLowerCase().replace(/[-_]/g, ''));
    if (field && value !== null && value !== undefined) masked[field] = '*****';
  }
  return masked;
}

/**
 * ログの状態コードが HTTP の範囲にあることを確認する。
 * @param status HTTP 状態コード
 * @returns HTTP 状態コードとして記録できるかどうか
 */
function isHttpStatus(status: unknown): status is number {
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599;
}

/**
 * OAuth ログの共通項目を組み立て、プロバイダー間で出力形式を揃える。
 * @param event 処理対象のイベント
 * @param {{req?: {id?: string}, provider?: string, status?: number}} context ログレコードの参照情報
 * @returns 認証ログの共通項目を持つレコード
 */
function createRecord(event: string, { req, provider, status }: LogContext) {
  const record: LogRecord = { event };
  const requestId = requestIds.get(req);
  if (requestId) record.requestId = requestId;
  if (providers.has(provider)) record.provider = provider;
  if (isHttpStatus(status)) record.status = status;
  return record;
}

/**
 * エラーの種類だけをログに含めるための分類を返す。
 * @param error 失敗理由
 * @returns ログ用に分類したエラーの種類
 */
function classifyError(error: unknown) {
  if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.parse.failed')
    return 'invalid_request_body';
  if (error instanceof SyntaxError) return 'invalid_json';
  return 'operation_failed';
}

// Project only the supported fields onto the record before serialization.
/**
 * ログの項目を抽出し、秘匿値を含まない JSON に変換する。
 * @param event 処理対象のイベント
 * @param fields フォームの項目またはログに渡す追加情報
 * @returns 構造化した認証ログの JSON 文字列
 */
function serialize(event: string, fields: LogFields = {}) {
  const { req, provider, status, count, secrets, error } = fields;
  const errorStatus = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  const record = createRecord(event, {
    req,
    provider,
    status: status ?? (isHttpStatus(errorStatus) ? errorStatus : undefined),
  });
  if (Number.isSafeInteger(count) && count >= 0) record.count = count;
  if (Object.hasOwn(fields, 'error')) record.reason = classifyError(error);
  return JSON.stringify({ ...record, ...maskSecrets(secrets) });
}

export const logger = {
  info(event: string, fields?: LogFields) {
    console.log(serialize(event, fields));
  },
  warn(event: string, fields?: LogFields) {
    console.warn(serialize(event, fields));
  },
  error(event: string, fields?: LogFields) {
    console.error(serialize(event, fields));
  },
};
