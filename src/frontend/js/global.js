import { AuthManager } from './auth.js';
import { FileManager } from './file.js';

let authManager = null;
let fileManager = null;

/**
 * グローバル関数をexportして、HTMLからの呼び出しを可能にする
 */
export function exportGlobalFunctions() {
  // インスタンスの初期化
  if (!authManager) authManager = AuthManager.getInstance();
  if (!fileManager) fileManager = FileManager.getInstance();

  // ROOT_PATH選択
  window.selectRootPath = async (rootPathId) => await fileManager.selectRootPath(rootPathId);

  // ディレクトリ遷移
  window.changeDir = async (path) => await fileManager.changeDir(path);

  // ファイル削除
  window.deleteFile = async (path) => await fileManager.deleteFile(path);

  // ログアウト
  window.logout = async () => await authManager.logout();

  // 認証状態更新
  window.updateLoginStatus = async () => await authManager.updateLoginStatus();

  // ファイル一覧取得
  window.fetchFiles = async (path) => await fileManager.fetchFiles(path);

  // ROOT_PATH一覧取得
  window.fetchRootPaths = async () => await fileManager.fetchRootPaths();

  // アップロード領域表示制御
  window.updateUploadAreaVisibility = () => fileManager.updateUploadAreaVisibility();

  // アップロード処理
  window.handleUpload = async (files) => await fileManager.handleUpload(files);

  console.log('[Global] グローバル関数の公開完了');
}
