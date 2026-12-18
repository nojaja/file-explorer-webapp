import { FileManager } from './file.ts';
import { renderTemplate } from './view.ts';

/**
 * SPAルーティング管理
 */
class Router {
  readonly routes = new Map<string, () => void>();
  currentRoute: { page: string; id: string | null } | null = null;
  fileManager: FileManager;

  constructor() {
    this.fileManager = FileManager.getInstance();
    window.router = this;
    this.init();
  }

  /** URL の変更を監視し、ブラウザの履歴操作と画面の一覧を同期させる。 */
  init() {
    window.addEventListener('popstate', this.onRoute.bind(this));
  }

  /**
   * ルートを登録
   * @param {string} path
   * @param {Function} handler
   */
  register(path: string, handler: () => void) {
    this.routes.set(path, handler);
  }

  /**
   * ページ遷移（pageGen相当）
   * @param {string} pagename
   * @param {string|null} id
   */
  async pageGen(pagename: string, id: string | null = null) {
    try {
      // 2. テンプレートファイルの取得
      const templateName = this.getTemplateName(pagename);

      // 3. データ取得（Model層の実行）
      const context = await this.fetchPageData(pagename);
      console.log(`[Router.pageGen] templateName: ${templateName}, context:  `, context);
      // 4. テンプレートレンダリング・画面の描画
      const html = await renderTemplate(templateName, context);
      // app要素に描画
      const appElement = document.getElementById('app');
      if (!appElement) {
        throw new Error('app要素が見つかりません');
      }
      appElement.innerHTML = html;

      this.currentRoute = { page: pagename, id };
    } catch (error) {
      console.error('[Router] pageGen エラー:', error);
      await this.handleError(error);
    }
  }

  /**
   * URL変化時のルート処理
   */
  async onRoute() {
    try {
      const { rootPathId, path } = this.getHashRoute();
      if (!rootPathId) {
        return;
      }

      await this.applyHashRoute(rootPathId, path);
    } catch (error) {
      console.error('[Router] onRoute エラー:', error);
      await this.handleError(error);
    }
  }

  /**
   * 現在の hash から ROOT_PATH と path を取得する
   * @param {string} hash
   * @returns {{rootPathId: string, path: string}}
   */
  getHashRoute(hash: string = location.hash) {
    const raw = (hash || '').replace(/^#/, '');
    if (!raw) {
      return { rootPathId: '', path: '' };
    }

    const segments = raw.split('/');
    const rootPathId = decodeURIComponent(segments.shift() || '').trim();
    const path = segments.length > 0 ? decodeURIComponent(segments.join('/')) : '';
    return { rootPathId, path };
  }

  /**
   * hash の内容を UI 状態に反映する
   * @param {string} rootPathId
   * @param {string} path
   * @param {{ renderShell?: boolean }} [options]
   * @param options.renderShell 操作画面を先に描画するかどうか
   * @returns ハッシュが指定する保存領域に移動できたかどうか
   */
  async applyHashRoute(rootPathId: string, path: string = '', options: { renderShell?: boolean } = {}) {
    const renderShell = options.renderShell ?? false;
    const targetRootPath = this._findRootPath(rootPathId);

    if (!targetRootPath) {
      console.warn('[Router] hash に一致する ROOT_PATH が見つかりません:', rootPathId);
      return false;
    }

    if (this.fileManager.uiState.selectedRootPath?.id !== targetRootPath.id) {
      await this.fileManager.selectRootPath(targetRootPath.id, { skipFetch: true });
    }

    if (renderShell) {
      await this.pageGen('main', path);
    }

    await this.fileManager.fetchFiles(path);
    return true;
  }

  /**
   * ハッシュの保存領域 ID を解決し、表示用の一覧が先に利用できる場合はそれを使う。
   * @param {string} id 保存領域 ID
   * @returns {object | undefined} 一致した保存領域
   */
  _findRootPath(id: string) {
    const matchesId = (rootPath: FileManager['rootPaths'][number]) => rootPath.id === id;
    return this.fileManager.uiState.rootPaths?.find(matchesId) || this.fileManager.rootPaths?.find(matchesId);
  }

  /**
   * テンプレート名の決定
   * @param {string} pagename
   * @returns {string}
   */
  getTemplateName(pagename: string) {
    const templateMap = {
      main: 'main',
      file: 'main', // ファイル表示も同じテンプレート
      error: 'error',
    };
    return templateMap[pagename] || 'main';
  }

  /**
   * ページデータの取得
   * @param {string} pagename
   * @returns {Promise<Object>}
   */
  async fetchPageData(pagename: string) {
    switch (pagename) {
      case 'main':
      case 'file':
        return await this.fetchMainPageData();
      default:
        return {};
    }
  }

  /**
   * メインページのデータ取得
   * @returns {Promise<Object>}
   */
  async fetchMainPageData() {
    const sidebarData = await this.fetchSidebarData();
    return {
      sidebar: await renderTemplate('sidebar', sidebarData),
      fileCard: await renderTemplate('file-card'),
    };
  }

  /**
   * サイドバーデータの取得
   * @returns {Promise<Object>}
   */
  async fetchSidebarData() {
    // 既存の認証状態とROOT_PATH情報を取得
    return {
      authenticated: window.isAuthenticated || false,
      rootPaths: window.rootPaths || [],
      selectedRootPath: this.fileManager.uiState?.selectedRootPath || null,
    };
  }

  /**
   * エラーハンドリング
   * @param {Error} error
   */
  async handleError(error: Error) {
    try {
      const context = {
        sidebar: await renderTemplate('sidebar', {}),
        error: error.message,
      };
      const html = await renderTemplate('main', context);
      // app要素に描画
      const appElement = document.getElementById('app');
      if (!appElement) {
        throw new Error('app要素が見つかりません');
      }
      appElement.innerHTML = html;
    } catch (renderError) {
      console.error('[Router] エラーレンダリング失敗:', renderError);
      // Handlebarsテンプレートでエラー表示
      try {
        const errorHtml = await renderTemplate('error', { message: error.message });
        document.getElementById('app').innerHTML = errorHtml;
      } catch (errorTemplateError) {
        console.error('[Router] エラーテンプレートレンダリング失敗:', errorTemplateError);
        // テンプレート取得失敗時も最低限のエラー表示
        const fallbackHtml = await renderTemplate('error', { message: error.message });
        document.getElementById('app').innerHTML = fallbackHtml;
      }
    }
  }
}

export const router = new Router();
export default router;
