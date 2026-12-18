import dotenv from 'dotenv';

// .env を読み込む
dotenv.config();

/**
 * テスト実行時の設定から、サブパスを含むアプリの基準 URL を取得する。
 * @returns テスト対象アプリの基準 URL
 */
export function getBaseUrl() {
  const port = process.env.PORT || '3000';
  const legacyUrl = process.env.BASE_URL;
  const base = process.env.E2E_BASE_URL || (legacyUrl?.startsWith('http') ? legacyUrl : `http://localhost:${port}`);
  const webRoot = (process.env.WEB_ROOT_PATH || '').replace(/^\//, '').replace(/\/$/, '');
  return new URL(webRoot ? `${webRoot}/` : './', `${base.replace(/\/+$/, '')}/`).href;
}
