import { AuthManager } from './auth.ts';
import { FileManager } from './file.ts';
import { exportGlobalFunctions } from './global.ts';
import router from './router.ts';

const uploadDragClass = 'dragover-upload';

/**
 * アプリケーションのメインエントリーポイント
 */
class App {
  readonly authManager: AuthManager;
  readonly fileManager: FileManager;

  constructor() {
    this.authManager = AuthManager.getInstance();
    this.fileManager = FileManager.getInstance();
    this.init();
  }

  /** 認証とファイル一覧を初期化し、URL で指定された画面を起動時に復元する。 */
  async init() {
    try {
      console.log('[App] アプリケーション初期化開始');

      // 1. 認証設定の読み込み
      await this.authManager.loadAuthConfig();

      // 2. SPAルーティングの開始（メインページ描画）
      await router.pageGen('main');

      // 3. 認証状態の更新
      await this.authManager.updateLoginStatus();

      // 4. ROOT_PATH情報の取得（認証済みの場合）
      if (this.authManager.isAuthenticated) {
        await this.fileManager.fetchRootPaths();
        await this.restoreInitialFiles();
      }

      // 6. UIイベントリスナーの設定
      this.setupEventListeners();

      console.log('[App] アプリケーション初期化完了');
    } catch (error) {
      console.error('[App] 初期化エラー:', error);
      await router.handleError(error);
    }
  }

  /** 画面初期化時に URL の保存領域とパスを復元し、該当する一覧を表示する。 */
  async restoreInitialFiles() {
    const { rootPathId, path } = router.getHashRoute();
    if (!rootPathId) {
      await this.fileManager.fetchFiles('');
      return;
    }

    const selectedRootPath = this.fileManager.uiState.rootPaths?.find((rootPath) => rootPath.id === rootPathId);
    if (!selectedRootPath) {
      await this.fileManager.fetchFiles('');
      return;
    }

    if (this.fileManager.uiState.selectedRootPath?.id !== selectedRootPath.id) {
      await this.fileManager.selectRootPath(selectedRootPath.id, { skipFetch: true });
    }

    await this.fileManager.fetchFiles(path);
  }

  /**
   * UIイベントリスナーの設定
   */
  setupEventListeners() {
    // ファイルツールバーのボタンイベント
    const parentBtn = document.getElementById('parent-btn');
    const refreshBtn = document.getElementById('refresh-btn');

    if (parentBtn) {
      parentBtn.onclick = () => {
        if (!this.fileManager.uiState.currentPath) return;
        const parts = this.fileManager.uiState.currentPath.split('/').filter(Boolean);
        if (parts.length === 0) return;
        parts.pop();
        const parentPath = parts.join('/');
        this.fileManager.changeDir(parentPath);
      };
    }

    if (refreshBtn) {
      refreshBtn.onclick = () => this.fileManager.fetchFiles(this.fileManager.uiState.currentPath);
    }

    // ファイルアップロード関連のイベント
    this.setupUploadEvents();
  }

  /**
   * ファイルアップロード関連のイベント設定
   */
  setupUploadEvents() {
    const fileInput = document.getElementById('file-input');
    const uploadBtn = document.getElementById('upload-btn');
    const fileTable = document.getElementById('file-table');

    if (uploadBtn && fileInput) {
      uploadBtn.onclick = () => fileInput.click();
    }

    if (fileInput instanceof HTMLInputElement) {
      fileInput.onchange = () => {
        if (fileInput.files && fileInput.files.length > 0) {
          this.fileManager.handleUpload(fileInput.files);
          fileInput.value = '';
        }
      };
    }

    if (fileTable) {
      fileTable.ondragover = (evt) => {
        evt.preventDefault();
        fileTable.classList.add(uploadDragClass);
      };

      fileTable.ondragleave = (evt) => {
        evt.preventDefault();
        if (!(evt.relatedTarget instanceof Node && fileTable.contains(evt.relatedTarget))) {
          fileTable.classList.remove(uploadDragClass);
        }
      };

      fileTable.ondrop = (evt) => {
        evt.preventDefault();
        fileTable.classList.remove(uploadDragClass);
        if (evt.dataTransfer.files && evt.dataTransfer.files.length > 0) {
          this.fileManager.handleUpload(evt.dataTransfer.files);
        }
      };
    }
  }
}

// アプリケーション開始
window.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
});

// グローバル関数の公開（HTMLからの呼び出し用）
exportGlobalFunctions();
