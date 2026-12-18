import { renderTemplate } from './view.ts';

const FILE_PAGE_SIZE = 100;
const MAX_DELETE_SELECTION = 1000;

type FileEntry = {
  name: string;
  type: 'dir' | 'file';
  size: number | undefined;
  mtime: string;
  path: string;
};
type RootPath = {
  id: string;
  name: string;
  path?: string;
  description?: string;
  permission?: string;
  isDefault?: boolean;
  diskSpace?: { total: number; free: number; used: number };
};
type Permission = {
  canView: boolean;
  canDownload: boolean;
  canUpload: boolean;
  canDelete: boolean;
};
type UIState = {
  selectedRootPath: RootPath | null;
  currentPath: string;
  userPermissions: Permission | null;
  rootPaths: RootPath[];
};
type ListResponse = { rootPathId?: string; path?: string; files: FileEntry[] };
type Directory = { path: string; pattern?: string; rootPathId: string; canDelete: boolean };
type FileListState = Directory & { files: FileEntry[]; selectedPaths: Set<string> };
type ListRequest = {
  controller: AbortController;
  rootPathId?: string;
  path: string;
  pattern?: string;
  searchPending: boolean;
};
type RenameTarget = {
  file: FileEntry;
  cell: HTMLTableCellElement;
  nodes: ChildNode[];
  input: HTMLInputElement;
  pending?: boolean;
};

/**
 * ファイル管理クラス
 */
export class FileManager {
  static _instance: FileManager | undefined;
  readonly uiState: UIState;
  rootPaths: RootPath[];
  fileList: (FileListState & { page: number }) | null;
  listRequest: ListRequest | null;
  renameTarget: RenameTarget | null;
  deleteInProgress: boolean;

  constructor() {
    // --- UI状態の初期化 ---
    this.uiState = {
      selectedRootPath: null,
      currentPath: '',
      userPermissions: null,
      rootPaths: [], // ROOT_PATH一覧を追加
    };

    this.rootPaths = []; // 利用可能なROOT_PATH一覧
    this.fileList = null;
    this.listRequest = null;
    this.renameTarget = null;
    this.deleteInProgress = false;

    window.rootPaths = this.rootPaths;
    window.fileManager = this;
  }
  /**
   * シングルトン取得
   * @returns {FileManager}
   */
  static getInstance() {
    FileManager._instance ??= new FileManager();
    return FileManager._instance;
  }

  /**
   * 指定ROOT_PATHのユーザー権限を取得
   * @param {string} rootPathId
   * @returns {Promise<Object>} 権限オブジェクト
   */
  async fetchUserPermissionsForRootPath(rootPathId: string): Promise<Permission | null> {
    if (!rootPathId) return null;

    try {
      const url = `./api/permissions?rootPathId=${encodeURIComponent(rootPathId)}`;
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error('権限情報の取得に失敗しました');
      const data = await res.json();
      return data.permissions;
    } catch (error) {
      console.error('[FileManager] 権限取得エラー:', error);
      return null;
    }
  }

  /**
   * ROOT_PATH一覧を取得
   */
  async fetchRootPaths() {
    try {
      const url = `./api/rootpaths`;
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        if (res.status === 401) {
          console.log('[FileManager] 認証が必要です');
          return;
        }
        throw new Error('ROOT_PATH一覧取得に失敗しました');
      }

      const data = await res.json();
      this.rootPaths = data.rootPaths || [];
      this.uiState.rootPaths = data.rootPaths || []; // uiStateにも保存
      window.rootPaths = this.rootPaths;

      // デフォルトROOT_PATHを設定
      if (this.rootPaths.length > 0 && !this.uiState.selectedRootPath) {
        const defaultRootPath = data.defaultRootPath || this.rootPaths[0];
        this.uiState.selectedRootPath = defaultRootPath;
      }

      console.log('[FileManager] ROOT_PATH一覧取得完了:', this.rootPaths);
      await this.renderRootPathList();
    } catch (e) {
      console.error('[FileManager] ROOT_PATH取得エラー:', e);
      // ROOT_PATH取得エラーの場合は非表示にする
    }
  }

  /**
   * ROOT_PATHを選択
   * @param {string} rootPathId
   * @param options 操作時のオプション
   * @param options.skipFetch 選択直後の一覧取得を省略するかどうか
   */
  async selectRootPath(rootPathId: string, options: { skipFetch?: boolean } = {}) {
    try {
      const url = `./api/rootpaths/select`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ rootPathId }),
        credentials: 'include',
      });

      if (!res.ok) throw new Error('ROOT_PATH選択に失敗しました');

      const data = await res.json();
      this.uiState.selectedRootPath = data.selectedRootPath;

      // ROOT_PATHデータの状態保持
      await this._ensureRootPaths();

      // 権限を取得し直す
      this.uiState.userPermissions = await this.fetchUserPermissionsForRootPath(this.uiState.selectedRootPath.id);
      this.updateUploadAreaVisibility();

      console.log('[FileManager] ROOT_PATH選択完了:', this.uiState.selectedRootPath);

      // ROOT_PATH一覧の表示を更新
      try {
        await this.renderRootPathList();
      } catch (error) {
        console.error('[FileManager] renderRootPathListエラー:', error);
      }

      // ファイル一覧を再取得（ルートディレクトリから）
      this.uiState.currentPath = '';
      if (!options.skipFetch) {
        await this.fetchFiles('');
      }
    } catch (e) {
      console.error('[FileManager] ROOT_PATH選択エラー:', e);
      const errorDiv = document.getElementById('error');
      if (errorDiv) {
        errorDiv.textContent = e.message;
        errorDiv.style.display = '';
      }
    }
  }

  /**
   * 保存領域一覧を補い、すでに取得済みのデータを再利用する。
   * @returns {Promise<void>}
   */
  async _ensureRootPaths() {
    if (this.uiState.rootPaths?.length) return;
    if (this.rootPaths?.length) {
      this.uiState.rootPaths = this.rootPaths;
      return;
    }
    await this.fetchRootPaths();
  }

  /**
   * ファイル一覧を取得
   * @param {string} path
   * @param {string} [pattern] 保存領域のルートからの検索パターン
   */
  async fetchFiles(path: string = '', pattern?: string) {
    this._bindPathForm();
    const searchPending = pattern !== undefined || Boolean(this.listRequest?.searchPending);
    this.listRequest?.controller.abort();
    const controller = new AbortController();
    const rootPathId = this.uiState.selectedRootPath?.id;
    const request = { controller, path, pattern, rootPathId, searchPending };
    this.listRequest = request;
    if (searchPending) this._startSearchPending(pattern);
    try {
      const url = this._buildListUrl(path, pattern);
      console.log('[FileManager] fetchFiles リクエスト:', url);

      const data = await this._requestFileList(url, request);
      await this._applyListResponse(data, request);
    } catch (e) {
      if (this._isCurrentRequest(request)) {
        this._handleFetchFilesError(e);
      }
    } finally {
      this._finishListRequest(request);
    }
  }

  /**
   * 最新の要求が完了したときだけ操作を再開する。
   * @param request 完了した要求
   */
  _finishListRequest(request: ListRequest) {
    if (this.listRequest !== request) return;
    this.listRequest = null;
    if (request.searchPending) this._setSearchPending(false);
  }

  /**
   * 検索中は入力済みのパターンを使い、それ以外は現在のフォルダを更新する。
   * @returns 一覧の更新を待つ Promise
   */
  refreshFiles() {
    const pendingSearch = this.listRequest;
    if (pendingSearch?.pattern && this._isCurrentRequest(pendingSearch)) {
      return this.fetchFiles(pendingSearch.path, pendingSearch.pattern);
    }
    const list = this.fileList;
    if (list?.pattern && this._isDisplayedList(list)) return this.fetchFiles(list.path, list.pattern);
    return this.fetchFiles(this.uiState.currentPath);
  }

  /** パス入力を現在の保存領域内の移動または検索に接続する。 */
  _bindPathForm() {
    const form = document.querySelector<HTMLFormElement>('#file-path-form');
    const input = document.querySelector<HTMLInputElement>('#file-path-input');
    if (!form || !input) return;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (this.listRequest?.searchPending) return;
      const value = input.value || '/';
      const directory = this.uiState.currentPath.split('/').filter(Boolean).join('/');
      const path = value.startsWith('/') ? value : [directory, value].filter(Boolean).join('/');
      if (path.includes('*')) {
        const pattern = path.startsWith('/') ? path : `/${path}`;
        void this.fetchFiles(directory, pattern);
      } else {
        void this.changeDir(path.replace(/^\/|\/$/gu, ''));
      }
    };
  }

  /**
   * 検索の開始を知らせ、結果が確定するまで既存の一覧を隠す。
   * @param pattern 実行中のパターン。通常一覧への移動に切り替わった場合は未指定
   */
  _startSearchPending(pattern?: string) {
    this._setSearchPending(true);
    this._setSearchStatus(pattern ? `検索中… ${pattern}` : '一覧を読み込み中…');
    const error = document.getElementById('error');
    if (error) error.style.display = 'none';
  }

  /**
   * 一覧の表示と検索ボタンの利用可否を切り替える。
   * @param pending 一覧を切り替えている間は true
   */
  _setSearchPending(pending: boolean) {
    const submit = document.querySelector<HTMLButtonElement>('#file-path-submit');
    const results = document.getElementById('file-results');
    if (submit) submit.disabled = pending;
    if (results) {
      results.hidden = pending;
      results.setAttribute('aria-busy', String(pending));
    }
  }

  /**
   * list API の URL を組み立てる
   * @param {string} path
   * @param {string} [pattern] ワイルドカード検索時のパターン
   * @returns {string}
   */
  _buildListUrl(path: string = '', pattern?: string) {
    let url = `./api/list`;
    const params = new URLSearchParams();
    if (pattern !== undefined) params.append('pattern', pattern);
    else if (path) params.append('path', path);
    if (this.uiState.selectedRootPath && this.uiState.selectedRootPath.id) {
      params.append('rootPathId', this.uiState.selectedRootPath.id);
    }
    if (params.toString()) url += `?${params.toString()}`;
    return url;
  }

  /**
   * 一覧を要求し、検索エラーでは API のメッセージを表示できるようにする。
   * @param url 一覧 API の URL
   * @param request 要求の状態
   * @returns 一覧 API の応答
   */
  async _requestFileList(url: string, request: ListRequest): Promise<ListResponse> {
    const response = await fetch(url, { credentials: 'include', signal: request.controller.signal });
    if (response.ok) return response.json();
    const error = request.pattern ? await response.json().catch(() => null) : null;
    throw new Error(error?.error || 'ファイル一覧取得に失敗しました');
  }

  /**
   * 要求開始後に別の一覧や保存領域へ移動していないかを確認する。
   * @param request 要求の状態
   * @returns 応答を現在の一覧に反映できるかどうか
   */
  _isCurrentRequest(request: ListRequest) {
    return !request.controller.signal.aborted && this.uiState.selectedRootPath?.id === request.rootPathId;
  }

  /**
   * API レスポンスを UI に適用する一連の処理
   * @param data 一覧 API の応答
   * @param request 一覧を要求した時点の情報
   */
  async _applyListResponse(data: ListResponse, request: ListRequest) {
    const { pattern, rootPathId: selectedRootPathId } = request;
    const path = pattern ? (data.path ?? '') : request.path;
    const isCurrent = () => this._isCurrentRequest(request);
    if (!isCurrent()) return;

    const rootPathId = data.rootPathId ?? selectedRootPathId;
    const permissions = rootPathId ? await this.fetchUserPermissionsForRootPath(rootPathId) : null;
    const { list, page } = this._buildFileList(data.files, {
      path,
      pattern,
      rootPathId,
      canDelete: permissions?.canDelete ?? true,
    });
    if (!(await this._renderFilePage(list, page, isCurrent))) return;

    this.uiState.currentPath = path;
    this.uiState.userPermissions = permissions;
    await this._updateListNavigation(list, isCurrent);
  }

  /**
   * 一覧の適用後にパス表示と移動のための操作を更新する。
   * @param list 表示中の一覧
   * @param isCurrent 最新の要求を表示しているか確認する関数
   */
  async _updateListNavigation(list: FileListState, isCurrent: () => boolean) {
    this._syncLocationHash();
    this.updateUploadAreaVisibility();
    this.renderParentButton();
    this._showFileTable();
    this._showSearchState(list);
    window.app?.setupEventListeners?.();
    await this.renderBreadcrumb(list.path ? list.path.split('/') : [], isCurrent);
  }

  /**
   * 一覧状態を更新し、同じディレクトリを再表示する場合はページと選択を引き継ぐ。
   * @param {FileEntry[]} files 一覧の項目
   * @param {{ path: string, rootPathId: string, canDelete: boolean }} directory ディレクトリの表示情報
   * @returns {{ list: object, page: number }} 一覧状態と表示ページ
   */
  _buildFileList(files: FileEntry[], directory: Directory) {
    const previous = this.fileList;
    const sameDirectory =
      previous?.rootPathId === directory.rootPathId &&
      previous?.path === directory.path &&
      previous?.pattern === directory.pattern;
    const list = {
      ...directory,
      files,
      selectedPaths: sameDirectory ? previous.selectedPaths : new Set<string>(),
    };
    return { list, page: sameDirectory ? previous.page : 1 };
  }

  /**
   * ファイルテーブル表示をオンにする
   */
  _showFileTable() {
    const main = document.getElementById('main-content');
    const fileTable = document.getElementById('file-table');
    const errorDiv = document.getElementById('error');
    if (main) main.style.display = '';
    if (fileTable) fileTable.style.display = '';
    if (errorDiv) errorDiv.style.display = 'none';
  }

  /**
   * パス入力と検索結果のメッセージを一覧に合わせる。
   * @param list 表示中のファイル一覧
   */
  _showSearchState(list: FileListState) {
    const input = document.querySelector<HTMLInputElement>('#file-path-input');
    if (input) input.value = list.pattern ?? `/${list.path.replace(/^\//u, '')}`;
    if (!list.pattern) {
      this._setSearchStatus('');
      return;
    }
    const count = list.files.length;
    const emptyMessage = count ? '' : ' 一致する項目がありません。';
    this._setSearchStatus(`検索結果 ${list.pattern}（${count.toLocaleString('ja-JP')}件）${emptyMessage}`);
  }

  /**
   * 一覧の状態を画面と支援技術に伝える。
   * @param message 検索中または検索結果を示すテキスト
   */
  _setSearchStatus(message: string) {
    const status = document.getElementById('file-search-status');
    if (status) status.textContent = message;
  }

  /**
   * 現在の ROOT_PATH と path を URL hash に反映する
   */
  _syncLocationHash() {
    const rootPathId = this.uiState.selectedRootPath?.id;
    if (!rootPathId || typeof history === 'undefined' || typeof location === 'undefined') {
      return;
    }

    const path = this.uiState.currentPath || '';
    const encodedPath = path
      ? path
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/')
      : '';
    const hash = path ? `#${encodeURIComponent(rootPathId)}/${encodedPath}` : `#${encodeURIComponent(rootPathId)}`;

    if ((location.hash || '') === hash) {
      return;
    }

    const nextUrl = new URL(location.href);
    nextUrl.hash = hash;
    history.replaceState({ rootPathId, path }, '', nextUrl);
  }

  /**
   * fetchFiles のエラー処理を集中させる
   * @param {Error} e
   */
  _handleFetchFilesError(e: Error) {
    console.error('[FileManager] fetchFiles エラー:', e);
    this._showError(e.message);
  }

  /**
   * 一覧の対象ページを描画し、古い要求の描画で新しい一覧を上書きしないようにする。
   * @param list 画面のファイル一覧状態
   * @param requestedPage 表示するページ番号
   * @param isCurrent 画面が現在の要求を表示しているか確認する関数
   * @returns 一覧のページを画面に適用できたかどうか
   */
  async _renderFilePage(list: FileListState, requestedPage: number, isCurrent: () => boolean) {
    const rowContainer = document.getElementById('file-list');
    if (!rowContainer) return false;

    const total = list.files.length;
    const pageCount = Math.max(1, Math.ceil(total / FILE_PAGE_SIZE));
    const page = Math.min(requestedPage, pageCount);
    const start = (page - 1) * FILE_PAGE_SIZE;
    const rootPathId = encodeURIComponent(list.rootPathId);
    const files = list.files.slice(start, start + FILE_PAGE_SIZE).map((file) => {
      const isDir = file.type === 'dir';
      const endpoint = isDir ? 'folder' : 'file';
      return {
        ...file,
        isDir,
        downloadUrl: `./api/download/${endpoint}?rootPathId=${rootPathId}&path=${encodeURIComponent(file.path)}`,
      };
    });
    const html = await renderTemplate('file-row', { files, canDelete: list.canDelete });
    if (!isCurrent() || !rowContainer.isConnected) return false;

    this.renameTarget = null;
    this._reconcileFileSelection(list);
    this.fileList = { ...list, page };
    rowContainer.innerHTML = html;
    rowContainer.onclick = (event) => this._onFileRowClick(event);
    rowContainer.onchange = (event) => this._onFileSelectionChange(event);
    this._bindDeleteControls(list);
    this._updatePagination(page, pageCount, total);
    return true;
  }

  /**
   * 更新後の一覧に残っている項目だけを選択状態に保持する。
   * @param list 画面のファイル一覧状態
   */
  _reconcileFileSelection(list: FileListState) {
    if (this.fileList?.selectedPaths !== list.selectedPaths) {
      document.getElementById('file-delete-result')?.replaceChildren();
    }
    if (list.selectedPaths.size && this.fileList?.files !== list.files) {
      const available = new Set(list.files.map((file) => file.path));
      for (const selectedPath of list.selectedPaths) {
        if (!list.canDelete || !available.has(selectedPath)) list.selectedPaths.delete(selectedPath);
      }
    }
  }

  /**
   * 一覧の削除権限と項目に合わせて操作欄のイベントを設定する。
   * @param list 画面のファイル一覧状態
   */
  _bindDeleteControls(list: FileListState) {
    const selectAll = document.getElementById('file-select-all') as HTMLInputElement;
    selectAll.onchange = () => this._selectAllFiles(selectAll.checked);
    document.getElementById('file-delete-selected').onclick = () => this._deleteSelectedFiles();
    const hideBatchControls = !list.canDelete || !list.files.length;
    selectAll.hidden = hideBatchControls;
    document.getElementById('file-batch-controls').hidden = hideBatchControls;
    this._updateDeleteControls();
  }

  /**
   * ページ範囲と前後ボタンの状態を現在の一覧に合わせる。
   * @param page 対象ページ
   * @param pageCount 一覧の総ページ数
   * @param total 一覧の総項目数
   */
  _updatePagination(page: number, pageCount: number, total: number) {
    const pagination = document.getElementById('file-pagination');
    const previous = document.getElementById('file-page-prev') as HTMLButtonElement;
    const next = document.getElementById('file-page-next') as HTMLButtonElement;
    pagination.hidden = pageCount === 1;
    const first = (page - 1) * FILE_PAGE_SIZE + 1;
    const last = Math.min(page * FILE_PAGE_SIZE, total);
    document.getElementById('file-page-status').textContent = total ? `${first}–${last} / ${total}件` : '';
    previous.disabled = page === 1;
    next.disabled = page === pageCount;
    previous.onclick = () => this._changeFilePage(page - 1);
    next.onclick = () => this._changeFilePage(page + 1);
  }

  /**
   * 取得済みの一覧から指定ページを描画し、最新の一覧が表示されている場合だけ適用する。
   * @param page 対象ページ
   */
  async _changeFilePage(page: number) {
    const currentList = this.fileList;
    const isCurrent = () => currentList === this.fileList;
    try {
      await this._renderFilePage(currentList, page, isCurrent);
    } catch (error) {
      if (isCurrent()) this._handleFetchFilesError(error);
    }
  }

  /**
   * クリックされた操作の種類を判定し、削除または名前変更の処理に渡す。
   * @param event 処理対象のイベント
   */
  _onFileRowClick(event: MouseEvent) {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-action]') : null;
    if (!button) return;
    const row = button.closest('tr');
    const { path, rootPathId } = this.fileList;
    const selectedRoot = this.uiState.selectedRootPath;
    if (selectedRoot && selectedRoot.id !== rootPathId) return;
    const file = this._fileForRow(row);
    switch (button.dataset.action) {
      case 'open':
        this.changeDir(path ? `${path}/${file.name}` : file.name);
        break;
      case 'delete':
        this.deleteFile(file.path);
        break;
      case 'rename':
        if (!this.deleteInProgress) this._startRename(file, row.cells[1]);
        break;
    }
  }

  /**
   * 描画した行を元のファイル項目に結び付け、操作対象を解決する。
   * @param row 操作対象の表行
   * @returns 指定された行に対応するファイル情報
   */
  _fileForRow(row: HTMLTableRowElement) {
    const { files, page } = this.fileList;
    return files[(page - 1) * FILE_PAGE_SIZE + Number(row.dataset.fileIndex)];
  }

  /**
   * 行のチェック状態を一覧の選択集合に反映する。
   * @param event 処理対象のイベント
   */
  _onFileSelectionChange(event: Event) {
    const checkbox = event.target;
    const list = this.fileList;
    if (
      !(checkbox instanceof HTMLInputElement) ||
      !checkbox.matches('[data-file-select]') ||
      this.deleteInProgress ||
      !list.canDelete ||
      !this._isDisplayedList(list)
    )
      return;

    const file = this._fileForRow(checkbox.closest('tr'));
    if (checkbox.checked) list.selectedPaths.add(file.path);
    else list.selectedPaths.delete(file.path);
    this._updateDeleteControls();
  }

  /**
   * 一覧の項目をページに関係なくまとめて選択または解除する。
   * @param checked チェックボックスの状態
   */
  _selectAllFiles(checked: boolean) {
    const list = this.fileList;
    if (this.deleteInProgress || !list.canDelete || !this._isDisplayedList(list)) return;
    list.selectedPaths.clear();
    if (checked) {
      for (const file of list.files) {
        list.selectedPaths.add(file.path);
      }
    }
    this._updateDeleteControls();
  }

  /** 選択数、削除権限、実行中の状態を削除ボタンと行の操作欄に反映する。 */
  _updateDeleteControls() {
    const selectAll = document.getElementById('file-select-all') as HTMLInputElement;
    if (!selectAll || !this.fileList) return;
    const { selectedPaths, files } = this.fileList;
    const count = selectedPaths.size;
    const overLimit = count > MAX_DELETE_SELECTION;
    selectAll.checked = count > 0 && count === files.length;
    selectAll.indeterminate = count > 0 && count < files.length;
    selectAll.disabled = this.deleteInProgress;
    const deleteSelected = document.getElementById('file-delete-selected') as HTMLButtonElement;
    deleteSelected.disabled = !this._canDeleteSelection(this.fileList);
    const countElement = document.getElementById('file-selection-count');
    countElement.textContent = overLimit ? `${count}件選択中。1,000件以下に減らしてください。` : `${count}件選択中`;

    const checkboxes = document.querySelectorAll('#file-list [data-file-select]') as NodeListOf<HTMLInputElement>;
    for (const checkbox of checkboxes) {
      checkbox.checked = selectedPaths.has(this._fileForRow(checkbox.closest('tr')).path);
      checkbox.disabled = this.deleteInProgress;
    }
    const actionButtons = document.querySelectorAll(
      '#file-list [data-action="delete"], #file-list [data-action="rename"]',
    ) as NodeListOf<HTMLButtonElement>;
    for (const button of actionButtons) {
      button.disabled = this.deleteInProgress;
    }
  }

  /** 選択した項目の一括削除を実行し、完了後に一覧と結果を更新する。 */
  async _deleteSelectedFiles() {
    const list = this.fileList;
    if (!this._canDeleteSelection(list)) return;
    const count = list.selectedPaths.size;
    if (!confirm(`選択した項目 ${count}件を削除しますか？\nフォルダ内の項目も削除されます。`)) return;

    const result = document.getElementById('file-delete-result');
    const isCurrent = () => result.isConnected && this._isCurrentList(list);
    this._cancelRename();
    this.deleteInProgress = true;
    this._updateDeleteControls();
    result.textContent = `${count}件の項目を削除中です。`;
    try {
      const response = await fetch(`./api/delete/batch?rootPathId=${encodeURIComponent(list.rootPathId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: [...list.selectedPaths] }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '一括削除に失敗しました。');
      if (!isCurrent()) return;

      list.selectedPaths.clear();
      for (const failure of data.failures) list.selectedPaths.add(failure.path);
      await this.refreshFiles();
      if (isCurrent()) this._showDeleteResult(result, data);
    } catch (error) {
      if (isCurrent()) result.textContent = error.message;
    } finally {
      this.deleteInProgress = false;
      this._updateDeleteControls();
    }
  }

  /**
   * 権限と選択数をもとに一括削除を実行できるかを判定する。
   * @param list 画面のファイル一覧状態
   * @returns 選択を一括削除できるかどうか
   */
  _canDeleteSelection(list: FileListState | null): list is FileListState {
    const count = list.selectedPaths.size;
    return (
      list.canDelete &&
      !this.deleteInProgress &&
      !this.renameTarget?.pending &&
      count > 0 &&
      count <= MAX_DELETE_SELECTION &&
      this._isCurrentList(list)
    );
  }

  /**
   * ファイル操作の応答が表示中の一覧と取得中の要求に対応するかを確認する。
   * @param list 画面のファイル一覧状態
   * @returns 操作結果を現在の一覧に反映できるかどうか
   */
  _isCurrentList(list: FileListState) {
    const requested = this.listRequest ?? list;
    return (
      this._isDisplayedList(list) &&
      this.fileList.selectedPaths === list.selectedPaths &&
      (list.pattern ? requested.pattern === list.pattern : !requested.pattern && requested.path === list.path) &&
      requested.rootPathId === list.rootPathId
    );
  }

  /**
   * 削除件数と失敗項目を一覧の結果欄に表示する。
   * @param container 結果を表示する要素
   * @param {{deletedCount: number, failures: {path: string, error: string}[]}} result 一括削除 API の処理結果
   */
  _showDeleteResult(
    container: HTMLElement,
    { deletedCount, failures }: { deletedCount: number; failures: { path: string; error: string }[] },
  ) {
    container.textContent = `${deletedCount}件を削除しました。`;
    if (!failures.length) return;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `削除に失敗した項目 ${failures.length}件`;
    const items = document.createElement('ul');
    for (const failure of failures) {
      const item = document.createElement('li');
      item.textContent = `${failure.path} — ${failure.error}`;
      items.append(item);
    }
    details.append(summary, items);
    container.append(details);
  }

  /**
   * 操作対象の行に入力欄と確定・取消ボタンを表示して名前変更を開始する。
   * @param file 操作対象のファイル
   * @param cell 操作対象の表セル
   */
  _startRename(file: FileEntry, cell: HTMLTableCellElement) {
    this._cancelRename();
    const nodes = Array.from(cell.childNodes);
    cell.innerHTML =
      '<input type="text" class="rename-input" aria-label="新しい名前" style="width:70%">' +
      '<button type="button" class="icon-btn" title="確定"><span class="material-icons">check</span></button>' +
      '<button type="button" class="icon-btn" title="キャンセル"><span class="material-icons">close</span></button>';
    const input = cell.querySelector('input');
    const [confirmButton, cancelButton] = cell.querySelectorAll('button');
    input.value = file.name.split('/').at(-1);
    this.renameTarget = { file, cell, nodes, input };
    confirmButton.onclick = () => this._confirmRename();
    cancelButton.onclick = () => this._cancelRename();
    input.onkeydown = (event) => {
      if (event.key === 'Enter') this._confirmRename();
      if (event.key === 'Escape') this._cancelRename();
    };
    input.focus();
  }

  /** 編集中の名前を破棄し、行の元の表示を復元する。 */
  _cancelRename() {
    if (!this.renameTarget) return;
    const { cell, nodes } = this.renameTarget;
    cell.replaceChildren(...nodes);
    this.renameTarget = null;
  }

  /**
   * 入力した名前で変更を要求し、現在の一覧に対象が残る場合だけ結果を反映する。
   * @returns 名前変更後に一覧の再取得を待つ Promise
   */
  async _confirmRename() {
    const target = this.renameTarget;
    const list = this.fileList;
    if (!target || target.pending) return;
    const { file, input } = target;
    const newName = input.value.trim();
    if (!newName) return alert('ファイル名は空にできません');
    if (/[/\\:*?"<>|]/.test(newName)) return alert('ファイル名に不正な文字が含まれています');
    const parent = file.name.slice(0, file.name.lastIndexOf('/') + 1);
    if (list.files.some((entry) => entry !== file && entry.name === parent + newName)) {
      return alert('同名のファイルが既に存在します');
    }
    target.pending = true;
    this._updateDeleteControls();
    try {
      const res = await fetch('./api/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: file.path, newName, rootPathId: list.rootPathId }),
        credentials: 'include',
      });
      if (!res.ok) throw new Error('リネームに失敗しました');
      if (this._isCurrentList(list)) await this.refreshFiles();
    } catch (error) {
      alert(error.message);
      if (this.renameTarget === target) this._cancelRename();
    } finally {
      target.pending = false;
      this._updateDeleteControls();
    }
  }

  /**
   * 非同期処理が開始時と同じ一覧を参照しているかを確認する。
   * @param list 画面のファイル一覧状態
   * @returns 同じ一覧が現在も表示されているかどうか
   */
  _isDisplayedList(list: FileListState) {
    return (
      this.fileList?.path === list.path &&
      this.fileList?.pattern === list.pattern &&
      this.fileList?.rootPathId === list.rootPathId &&
      (!this.uiState.selectedRootPath || this.uiState.selectedRootPath.id === list.rootPathId)
    );
  }

  /**
   * パンくずリストをレンダリング
   * @param {Array} pathArr
   * @param isCurrent 画面が現在の要求を表示しているか確認する関数
   */
  async renderBreadcrumb(pathArr: string[], isCurrent = () => true) {
    const bc = document.getElementById('breadcrumb-links');
    if (!bc) return;
    bc.onclick = (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-path]');
      if (button && !button.disabled) void this.changeDir(button.dataset.path);
    };

    // パンくずリスト用のデータを準備
    const breadcrumbs = [];

    // ROOT_PATH名を最初に追加
    if (this.uiState.selectedRootPath) {
      breadcrumbs.push({
        name: this.uiState.selectedRootPath.name || 'root',
        path: '',
        isRootPath: true,
      });
    }

    // パス要素を追加
    let currentPath = '';
    pathArr.forEach((p, i) => {
      currentPath += (i > 0 ? '/' : '') + p;
      breadcrumbs.push({
        name: p || 'root',
        path: currentPath,
        isRootPath: false,
      });
    });

    try {
      const html = await renderTemplate('breadcrumb', { breadcrumbs, searching: Boolean(this.fileList?.pattern) });
      if (isCurrent()) bc.innerHTML = html;
    } catch (error) {
      console.error('パンくずリストテンプレートレンダリングエラー:', error);
      const html = await renderTemplate('error', { message: 'パンくずリストの表示でエラーが発生しました' });
      if (isCurrent()) bc.innerHTML = html;
    }
  }

  /**
   * ROOT_PATH一覧をレンダリング
   */
  async renderRootPathList() {
    // ROOT_PATHデータの復元・再取得処理
    if (
      (!this.uiState.rootPaths || this.uiState.rootPaths.length === 0) &&
      this.rootPaths &&
      this.rootPaths.length > 0
    ) {
      this.uiState.rootPaths = this.rootPaths;
    }

    // ★再取得ループを防止: rootPathsが空でも再取得しない
    // if ((!this.uiState.rootPaths || this.uiState.rootPaths.length === 0) && (!this.rootPaths || this.rootPaths.length === 0)) {
    //   try {
    //     await this.fetchRootPaths();
    //   } catch (error) {
    //     console.error('[FileManager] ROOT_PATH再取得エラー:', error);
    //   }
    // }

    if (!this.uiState.rootPaths || this.uiState.rootPaths.length === 0) {
      // 空の場合は何も表示しない or メッセージ表示
      const container = document.getElementById('root-path-list-container');
      if (container) {
        container.innerHTML = '<div class="empty-root-path">利用可能なROOT_PATHがありません</div>';
        container.style.display = 'block';
      }
      return;
    }

    // containerの取得
    const container = document.getElementById('root-path-list-container');
    if (!container) {
      console.warn('[FileManager] root-path-list-container要素が見つかりません');
      return;
    }

    // テンプレート用のデータを準備
    const templateData = this.uiState.rootPaths.map((rp) => {
      // ディスク容量表示用
      let diskInfo = '';
      if (rp.diskSpace) {
        const { total, free } = rp.diskSpace; // 'used' は未使用のため除去
        // 単位変換（バイト→GB）
        const toGB = (v) => (v != null ? (v / 1024 ** 3).toFixed(1) : '?');
        diskInfo = `空き: ${toGB(free)}GB / 総容量: ${toGB(total)}GB`;
      }

      const isSelected = this.uiState.selectedRootPath && this.uiState.selectedRootPath.id === rp.id;

      return {
        id: rp.id,
        displayName: rp.name || rp.path || String(rp),
        description: rp.description || rp.name,
        isDefault: rp.isDefault,
        selected: isSelected,
        diskInfo,
      };
    });

    try {
      const html = await renderTemplate('root-path-list', { rootPaths: templateData });
      container.innerHTML = html;
      container.style.display = 'block';
    } catch (error) {
      console.error('ROOT_PATH一覧テンプレートレンダリングエラー:', error);
      const html = await renderTemplate('error', { message: 'ROOT_PATH一覧の表示でエラーが発生しました' });
      container.innerHTML = html;
      container.style.display = 'block';
    }
  }

  /**
   * ディレクトリ遷移
   * @param {string} path
   */
  async changeDir(path: string) {
    // changeDir は fetchFiles を再利用して処理を単純化する
    try {
      await this.fetchFiles(path);
    } catch (e) {
      console.error('[FileManager] changeDir エラー:', e);
      this._handleFetchFilesError(e);
    }
  }

  /**
   * ファイル削除
   * @param {string} path
   */
  async deleteFile(path: string) {
    if (this.deleteInProgress) return;
    // 削除権限チェック
    if (this.uiState.userPermissions && !this.uiState.userPermissions.canDelete) {
      alert('削除権限がありません。');
      return;
    }

    if (!confirm(`${path} を削除しますか？`)) return;

    const list = this.fileList;
    try {
      const url = this._buildDeleteUrl(path);
      const res = await fetch(url, { method: 'DELETE' });
      if (res.ok) {
        if (list && this._isCurrentList(list)) await this.refreshFiles();
        return;
      }
      const err = await res.json();
      this._showError(err.error || '削除に失敗しました');
    } catch (error) {
      console.error('[FileManager.deleteFile] deleteFile エラー:', error);
      this._showError('削除処理でエラーが発生しました');
    }
  }

  /**
   * delete API の URL を組み立てる
   * @param {string} path
   * @returns {string}
   */
  _buildDeleteUrl(path: string) {
    const params = new URLSearchParams();
    params.append('path', path);
    if (this.uiState.selectedRootPath && this.uiState.selectedRootPath.id) {
      params.append('rootPathId', this.uiState.selectedRootPath.id);
    }
    return `./api/delete/file?${params.toString()}`;
  }

  /**
   * エラーメッセージを画面に表示するユーティリティ
   * @param {string} message
   */
  _showError(message: string) {
    const errorDiv = document.getElementById('error');
    if (errorDiv) {
      errorDiv.textContent = message;
      errorDiv.style.display = '';
    }
    const fileTable = document.getElementById('file-table');
    if (fileTable) fileTable.style.display = 'none';
    const pagination = document.getElementById('file-pagination');
    if (pagination) pagination.hidden = true;
    const batchControls = document.getElementById('file-batch-controls');
    if (batchControls) batchControls.hidden = true;
    this._setSearchStatus('');
  }

  /**
   * 親ボタンの描画
   */
  renderParentButton() {
    // 親ボタンは現在パスが空の場合は無効化、それ以外は有効にする簡易実装
    const parentBtn = document.getElementById('parent-btn');
    if (!(parentBtn instanceof HTMLButtonElement)) return;
    if (!this.uiState.currentPath || this.uiState.currentPath === '') {
      parentBtn.disabled = true;
      parentBtn.classList.add('disabled');
    } else {
      parentBtn.disabled = false;
      parentBtn.classList.remove('disabled');
    }
  }

  /**
   * アップロード領域の表示制御
   */
  updateUploadAreaVisibility() {
    // upload-area削除済みのため何もしない（既存実装と同じ）
  }

  /**
   * ファイルアップロード処理
   * @param {FileList | File[]} files
   */
  async handleUpload(files: FileList | File[]) {
    if (!this._validateUploadPreconditions()) return;

    const uploadProgress = document.getElementById('upload-progress');
    this._setUploadProgress(uploadProgress, 'アップロード中...');

    const formData = this._buildUploadFormData(files);

    try {
      const res = await this._performUpload(formData);
      await this._processUploadResponse(res, uploadProgress);
    } catch (e) {
      console.error('[FileManager] handleUpload エラー:', e);
      if (uploadProgress) uploadProgress.textContent = `アップロード失敗: ${e.message}`;
    } finally {
      if (uploadProgress)
        setTimeout(() => {
          uploadProgress.style.display = 'none';
        }, 2000);
    }
  }

  /**
   * アップロード前の前提条件検証
   * @returns {boolean}
   */
  _validateUploadPreconditions() {
    if (!this.uiState.userPermissions || !this.uiState.userPermissions.canUpload) {
      alert('アップロード権限がありません');
      return false;
    }
    if (!this.uiState.selectedRootPath || !this.uiState.selectedRootPath.id) {
      alert('アップロード先ROOT_PATHが未選択です');
      return false;
    }
    return true;
  }

  /**
   * upload API のレスポンスを処理する
   * @param {Response} res
   * @param {HTMLElement|null} uploadProgress
   */
  async _processUploadResponse(res: Response, uploadProgress: HTMLElement | null) {
    const data = await res.json();
    if (res.ok && data.success) {
      this._setUploadProgress(uploadProgress, `アップロード完了: ${data.uploaded.join(', ')}`);
      await this.refreshFiles();
    } else {
      this._setUploadProgress(uploadProgress, `アップロード失敗: ${data.error || '不明なエラー'}`);
    }
  }

  /**
   * FormData を組み立てる
   * @param {FileList | File[]} files
   * @returns {FormData}
   */
  _buildUploadFormData(files: FileList | File[]) {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }
    formData.append('rootPathId', this.uiState.selectedRootPath.id);
    formData.append('path', this.uiState.currentPath || '');
    return formData;
  }

  /**
   * 実際の upload API を呼ぶ
   * @param {FormData} formData
   * @returns アップロード API の応答
   */
  _performUpload(formData: FormData) {
    return fetch('./api/upload', {
      method: 'POST',
      body: formData,
      credentials: 'include',
    });
  }

  /**
   * uploadProgress 要素の表示/テキスト更新を行う
   * @param {HTMLElement|null} el
   * @param {string} text
   */
  _setUploadProgress(el: HTMLElement | null, text: string) {
    if (!el) return;
    el.style.display = '';
    el.textContent = text;
  }
}
