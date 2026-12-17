import { renderTemplate } from './view.js';

const FILE_PAGE_SIZE = 100;
const MAX_DELETE_SELECTION = 1000;

// --- Functional Domain Modeling 型定義 ---
/** @typedef {string & { readonly brand: 'RootPathId' }} RootPathId */
/** @typedef {string & { readonly brand: 'RelPath' }} RelPath */
/**
 * ファイルエントリ型
 * @typedef {Object} FileEntry
 * @property {string} name
 * @property {'dir'|'file'} type
 * @property {number|undefined} size
 * @property {string} mtime
 * @property {string} path
 */
/**
 * ROOT_PATH型
 * @typedef {Object} RootPath
 * @property {RootPathId} id
 * @property {string} name
 * @property {string} path
 * @property {string} [description]
 * @property {string} [permission]
 */
/**
 * 権限型
 * @typedef {Object} Permission
 * @property {boolean} canView
 * @property {boolean} canDownload
 * @property {boolean} canUpload
 * @property {boolean} canDelete
 */
/**
 * UI状態型
 * @typedef {Object} UIState
 * @property {RootPath|null} selectedRootPath
 * @property {string} currentPath
 * @property {Permission|null} userPermissions
 * @property {RootPath[]} rootPaths
 */
/**
 * 成功/失敗を表すResult型
 * @template T
 * @typedef {{ ok: true, value: T } | { ok: false, error: Error }} Result
 */


/**
 * ファイル管理クラス
 */
export class FileManager {
  constructor() {
    // シングルトン: 既にインスタンスがあればそれを返す
    if (FileManager._instance) return FileManager._instance;
    // --- UI状態の初期化 ---
    /** @type {UIState} */
    this.uiState = {
      selectedRootPath: null,
      currentPath: '',
      userPermissions: null,
      rootPaths: [] // ROOT_PATH一覧を追加
    };
    
    this.rootPaths = []; // 利用可能なROOT_PATH一覧
    this.fileList = null;
    this.listRequest = null;
    this.renameTarget = null;
    this.deleteInProgress = false;
    
    window.rootPaths = this.rootPaths;
    window.fileManager = this;
    // シングルトン登録
    FileManager._instance = this;
  }
  /**
   * シングルトン取得
   * @returns {FileManager}
   */
  static getInstance() {
    return FileManager._instance || new FileManager();
  }

  /**
   * 指定ROOT_PATHのユーザー権限を取得
   * @param {string} rootPathId
   * @returns {Promise<Object>} 権限オブジェクト
   */
  async fetchUserPermissionsForRootPath(rootPathId) {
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
   */
  async selectRootPath(rootPathId, options = {}) {
    try {
      const url = `./api/rootpaths/select`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ rootPathId }),
        credentials: 'include'
      });
      
      if (!res.ok) throw new Error('ROOT_PATH選択に失敗しました');
      
      const data = await res.json();
      this.uiState.selectedRootPath = data.selectedRootPath;
      
      // ROOT_PATHデータの状態保持
      if (!this.uiState.rootPaths || this.uiState.rootPaths.length === 0) {
        if (this.rootPaths && this.rootPaths.length > 0) {
          this.uiState.rootPaths = this.rootPaths;
        } else {
          await this.fetchRootPaths();
        }
      }
      
      console.log('[FileManager] ROOT_PATH選択完了:', this.uiState.selectedRootPath);
      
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
   * ファイル一覧を取得
   * @param {string} path 
   */
  async fetchFiles(path = '') {
    this.listRequest?.controller.abort();
    const controller = new AbortController();
    const rootPathId = this.uiState.selectedRootPath?.id;
    const request = { controller, path, rootPathId };
    this.listRequest = request;
    try {
      const url = this._buildListUrl(path);
      console.log('[FileManager] fetchFiles リクエスト:', url);

      const res = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!res.ok) throw new Error('ファイル一覧取得に失敗しました');
      const data = await res.json();

      await this._applyListResponse(data, path, rootPathId, controller.signal);
    } catch (e) {
      if (!controller.signal.aborted && this.uiState.selectedRootPath?.id === rootPathId) {
        this._handleFetchFilesError(e);
      }
    } finally {
      if (this.listRequest === request) this.listRequest = null;
    }
  }

  /**
   * list API の URL を組み立てる
   * @param {string} path
   * @returns {string}
   */
  _buildListUrl(path = '') {
    let url = `./api/list`;
    const params = new URLSearchParams();
    if (path) params.append('path', path);
    if (this.uiState.selectedRootPath && this.uiState.selectedRootPath.id) {
      params.append('rootPathId', this.uiState.selectedRootPath.id);
    }
    if (params.toString()) url += '?' + params.toString();
    return url;
  }

  /**
   * API レスポンスを UI に適用する一連の処理
   * @param {any} data
   * @param {string} path
   */
  async _applyListResponse(data, path, selectedRootPathId, signal) {
    const isCurrent = () => !signal.aborted && this.uiState.selectedRootPath?.id === selectedRootPathId;
    if (!isCurrent()) return;

    const rootPathId = data.rootPathId ?? selectedRootPathId;
    const permissions = rootPathId ? await this.fetchUserPermissionsForRootPath(rootPathId) : null;
    const previous = this.fileList;
    const sameDirectory = previous?.rootPathId === rootPathId && previous?.path === path;
    const page = sameDirectory ? previous.page : 1;
    const list = {
      files: data.files, path, rootPathId, canDelete: permissions?.canDelete ?? true,
      selectableCount: data.files.filter(file => file.type !== 'dir').length,
      selectedPaths: sameDirectory ? previous.selectedPaths : new Set()
    };
    if (!await this._renderFilePage(list, page, isCurrent)) return;

    this.uiState.currentPath = path;
    this.uiState.userPermissions = permissions;
    this._syncLocationHash();
    this.updateUploadAreaVisibility();
    this.renderParentButton();
    this._showFileTable();
    window.app?.setupEventListeners?.();
    await this.renderBreadcrumb(path ? path.split('/') : [], isCurrent);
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
   * 現在の ROOT_PATH と path を URL hash に反映する
   */
  _syncLocationHash() {
    const rootPathId = this.uiState.selectedRootPath?.id;
    if (!rootPathId || typeof history === 'undefined' || typeof location === 'undefined') {
      return;
    }

    const path = this.uiState.currentPath || '';
    const encodedPath = path
      ? path.split('/').map((segment) => encodeURIComponent(segment)).join('/')
      : '';
    const hash = path
      ? `#${encodeURIComponent(rootPathId)}/${encodedPath}`
      : `#${encodeURIComponent(rootPathId)}`;

    if ((location.hash || '') === hash) {
      return;
    }

    const nextUrl = new URL(location.href);
    nextUrl.hash = hash;
    history.replaceState(
      { rootPathId, path },
      '',
      nextUrl
    );
  }

  /**
   * fetchFiles のエラー処理を集中させる
   * @param {Error} e
   */
  _handleFetchFilesError(e) {
    console.error('[FileManager] fetchFiles エラー:', e);
    this._showError(e.message);
  }

  async _renderFilePage(list, requestedPage, isCurrent) {
    const rowContainer = document.getElementById('file-list');
    if (!rowContainer) return false;

    const total = list.files.length;
    const pageCount = Math.max(1, Math.ceil(total / FILE_PAGE_SIZE));
    const page = Math.min(requestedPage, pageCount);
    const start = (page - 1) * FILE_PAGE_SIZE;
    const rootPathId = encodeURIComponent(list.rootPathId);
    const files = list.files.slice(start, start + FILE_PAGE_SIZE).map(file => {
      const isDir = file.type === 'dir';
      const endpoint = isDir ? 'folder' : 'file';
      return {
        ...file,
        isDir,
        downloadUrl: './api/download/' + endpoint + '?rootPathId=' + rootPathId + '&path=' + encodeURIComponent(file.path)
      };
    });
    const html = await renderTemplate('file-row', { files, canDelete: list.canDelete });
    if (!isCurrent() || !rowContainer.isConnected) return false;

    this.renameTarget = null;
    this._reconcileFileSelection(list);
    this.fileList = { ...list, page };
    rowContainer.innerHTML = html;
    rowContainer.onclick = event => this._onFileRowClick(event);
    rowContainer.onchange = event => this._onFileSelectionChange(event);
    this._bindDeleteControls(list);
    this._updatePagination(page, pageCount, total);
    return true;
  }

  _reconcileFileSelection(list) {
    if (this.fileList?.selectedPaths !== list.selectedPaths) {
      document.getElementById('file-delete-result')?.replaceChildren();
    }
    if (list.selectedPaths.size && this.fileList?.files !== list.files) {
      const available = new Set(list.files.filter(file => file.type !== 'dir').map(file => file.path));
      for (const selectedPath of list.selectedPaths) {
        if (!list.canDelete || !available.has(selectedPath)) list.selectedPaths.delete(selectedPath);
      }
    }
  }

  _bindDeleteControls(list) {
    const selectAll = document.getElementById('file-select-all');
    selectAll.onchange = () => this._selectAllFiles(selectAll.checked);
    document.getElementById('file-delete-selected').onclick = () => this._deleteSelectedFiles();
    document.getElementById('file-batch-controls').hidden = !list.canDelete || !list.selectableCount;
    this._updateDeleteControls();
  }

  _updatePagination(page, pageCount, total) {
    const pagination = document.getElementById('file-pagination');
    const previous = document.getElementById('file-page-prev');
    const next = document.getElementById('file-page-next');
    pagination.hidden = pageCount === 1;
    const first = (page - 1) * FILE_PAGE_SIZE + 1;
    const last = Math.min(page * FILE_PAGE_SIZE, total);
    document.getElementById('file-page-status').textContent = total ? `${first}–${last} / ${total}件` : '';
    previous.disabled = page === 1;
    next.disabled = page === pageCount;
    previous.onclick = () => this._changeFilePage(page - 1);
    next.onclick = () => this._changeFilePage(page + 1);
  }

  async _changeFilePage(page) {
    const currentList = this.fileList;
    const isCurrent = () => currentList === this.fileList;
    try {
      await this._renderFilePage(currentList, page, isCurrent);
    } catch (error) {
      if (isCurrent()) this._handleFetchFilesError(error);
    }
  }

  _onFileRowClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const row = button.closest('tr');
    const { path, rootPathId } = this.fileList;
    const selectedRoot = this.uiState.selectedRootPath;
    if (selectedRoot && selectedRoot.id !== rootPathId) return;
    const file = this._fileForRow(row);
    switch (button.dataset.action) {
      case 'open':
        this.changeDir(path ? path + '/' + file.name : file.name);
        break;
      case 'delete':
        this.deleteFile(file.path);
        break;
      case 'rename':
        if (!this.deleteInProgress) this._startRename(file, row.cells[0]);
        break;
    }
  }

  _fileForRow(row) {
    const { files, page } = this.fileList;
    return files[(page - 1) * FILE_PAGE_SIZE + Number(row.dataset.fileIndex)];
  }

  _onFileSelectionChange(event) {
    const checkbox = event.target;
    const list = this.fileList;
    if (!checkbox.matches('[data-file-select]') || this.deleteInProgress ||
        !list.canDelete || !this._isDisplayedList(list)) return;

    const file = this._fileForRow(checkbox.closest('tr'));
    if (checkbox.checked) list.selectedPaths.add(file.path);
    else list.selectedPaths.delete(file.path);
    this._updateDeleteControls();
  }

  _selectAllFiles(checked) {
    const list = this.fileList;
    if (this.deleteInProgress || !list.canDelete || !this._isDisplayedList(list)) return;
    list.selectedPaths.clear();
    if (checked) {
      for (const file of list.files) {
        if (file.type !== 'dir') list.selectedPaths.add(file.path);
      }
    }
    this._updateDeleteControls();
  }

  _updateDeleteControls() {
    const selectAll = document.getElementById('file-select-all');
    if (!selectAll || !this.fileList) return;
    const { selectedPaths, selectableCount } = this.fileList;
    const count = selectedPaths.size;
    const overLimit = count > MAX_DELETE_SELECTION;
    selectAll.checked = count > 0 && count === selectableCount;
    selectAll.indeterminate = count > 0 && count < selectableCount;
    selectAll.disabled = this.deleteInProgress;
    document.getElementById('file-delete-selected').disabled = !this._canDeleteSelection(this.fileList);
    const countElement = document.getElementById('file-selection-count');
    countElement.textContent = overLimit ? `${count}件選択中。1,000件以下に減らしてください。` : `${count}件選択中`;

    for (const checkbox of document.querySelectorAll('#file-list [data-file-select]')) {
      checkbox.checked = selectedPaths.has(this._fileForRow(checkbox.closest('tr')).path);
      checkbox.disabled = this.deleteInProgress;
    }
    for (const button of document.querySelectorAll('#file-list [data-action="delete"], #file-list [data-action="rename"]')) {
      button.disabled = this.deleteInProgress;
    }
  }

  async _deleteSelectedFiles() {
    const list = this.fileList;
    if (!this._canDeleteSelection(list)) return;
    const count = list.selectedPaths.size;
    if (!confirm(`選択したファイル ${count}件を削除しますか？`)) return;

    const result = document.getElementById('file-delete-result');
    const isCurrent = () => result.isConnected && this._isDeleteResultCurrent(list);
    this._cancelRename();
    this.deleteInProgress = true;
    this._updateDeleteControls();
    result.textContent = `${count}件のファイルを削除中です。`;
    try {
      const response = await fetch(`./api/delete/batch?rootPathId=${encodeURIComponent(list.rootPathId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: [...list.selectedPaths] })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '一括削除に失敗しました。');
      if (!isCurrent()) return;

      list.selectedPaths.clear();
      for (const failure of data.failures) list.selectedPaths.add(failure.path);
      await this.fetchFiles(list.path);
      if (isCurrent()) this._showDeleteResult(result, data);
    } catch (error) {
      if (isCurrent()) result.textContent = error.message;
    } finally {
      this.deleteInProgress = false;
      this._updateDeleteControls();
    }
  }

  _canDeleteSelection(list) {
    const count = list.selectedPaths.size;
    return list.canDelete && !this.deleteInProgress && !this.renameTarget?.pending &&
      count > 0 && count <= MAX_DELETE_SELECTION && this._isDeleteResultCurrent(list);
  }

  _isDeleteResultCurrent(list) {
    const requested = this.listRequest ?? list;
    return this._isDisplayedList(list) && this.fileList.selectedPaths === list.selectedPaths &&
      requested.path === list.path && requested.rootPathId === list.rootPathId;
  }

  _showDeleteResult(container, { deletedCount, failures }) {
    container.textContent = `${deletedCount}件を削除しました。`;
    if (!failures.length) return;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `削除に失敗したファイル ${failures.length}件`;
    const items = document.createElement('ul');
    for (const failure of failures) {
      const item = document.createElement('li');
      item.textContent = `${failure.path} — ${failure.error}`;
      items.append(item);
    }
    details.append(summary, items);
    container.append(details);
  }

  _startRename(file, cell) {
    this._cancelRename();
    const nodes = Array.from(cell.childNodes);
    cell.innerHTML = '<input type="text" class="rename-input" aria-label="新しい名前" style="width:70%">'
      + '<button type="button" class="icon-btn" title="確定"><span class="material-icons">check</span></button>'
      + '<button type="button" class="icon-btn" title="キャンセル"><span class="material-icons">close</span></button>';
    const input = cell.querySelector('input');
    const [confirmButton, cancelButton] = cell.querySelectorAll('button');
    input.value = file.name;
    this.renameTarget = { file, cell, nodes, input };
    confirmButton.onclick = () => this._confirmRename();
    cancelButton.onclick = () => this._cancelRename();
    input.onkeydown = event => {
      if (event.key === 'Enter') this._confirmRename();
      if (event.key === 'Escape') this._cancelRename();
    };
    input.focus();
  }

  _cancelRename() {
    if (!this.renameTarget) return;
    const { cell, nodes } = this.renameTarget;
    cell.replaceChildren(...nodes);
    this.renameTarget = null;
  }

  async _confirmRename() {
    const target = this.renameTarget;
    const list = this.fileList;
    if (!target || target.pending) return;
    const { file, input } = target;
    const newName = input.value.trim();
    if (!newName) return alert('ファイル名は空にできません');
    if (/[/\\:*?"<>|]/.test(newName)) return alert('ファイル名に不正な文字が含まれています');
    if (list.files.some(entry => entry !== file && entry.name === newName)) {
      return alert('同名のファイルが既に存在します');
    }
    target.pending = true;
    this._updateDeleteControls();
    try {
      const res = await fetch('./api/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: file.path, newName, rootPathId: list.rootPathId }),
        credentials: 'include'
      });
      if (!res.ok) throw new Error('リネームに失敗しました');
      if (this._isDisplayedList(list)) await this.fetchFiles(list.path);
    } catch (error) {
      alert(error.message);
      if (this.renameTarget === target) this._cancelRename();
    } finally {
      target.pending = false;
      this._updateDeleteControls();
    }
  }

  _isDisplayedList(list) {
    return this.fileList?.path === list.path && this.fileList?.rootPathId === list.rootPathId
      && (!this.uiState.selectedRootPath || this.uiState.selectedRootPath.id === list.rootPathId);
  }


  /**
   * パンくずリストをレンダリング
   * @param {Array} pathArr 
   */
  async renderBreadcrumb(pathArr, isCurrent = () => true) {
    const bc = document.getElementById('breadcrumb');
    if (!bc) return;
    
    // パンくずリスト用のデータを準備
    const breadcrumbs = [];
    
    // ROOT_PATH名を最初に追加
    if (this.uiState.selectedRootPath) {
      breadcrumbs.push({
        name: this.uiState.selectedRootPath.name || 'root',
        path: '',
        isRootPath: true
      });
    }
    
    // パス要素を追加
    let currentPath = '';
    pathArr.forEach((p, i) => {
      currentPath += (i > 0 ? '/' : '') + p;
      breadcrumbs.push({
        name: p || 'root',
        path: currentPath,
        isRootPath: false
      });
    });
    
    try {
      const html = await renderTemplate('breadcrumb', { breadcrumbs });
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
    if ((!this.uiState.rootPaths || this.uiState.rootPaths.length === 0) && this.rootPaths && this.rootPaths.length > 0) {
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
    const templateData = this.uiState.rootPaths.map(rp => {
      // ディスク容量表示用
      let diskInfo = '';
      if (rp.diskSpace) {
        const { total, free } = rp.diskSpace; // 'used' は未使用のため除去
        // 単位変換（バイト→GB）
        const toGB = v => v != null ? (v / (1024 ** 3)).toFixed(1) : '?';
        diskInfo = `空き: ${toGB(free)}GB / 総容量: ${toGB(total)}GB`;
      }
      
      const isSelected = this.uiState.selectedRootPath && this.uiState.selectedRootPath.id === rp.id;
      
      return {
        id: rp.id,
        displayName: rp.name || rp.path || String(rp),
        description: rp.description || rp.name,
        isDefault: rp.isDefault,
        selected: isSelected,
        diskInfo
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
  async changeDir(path) {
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
  async deleteFile(path) {
    if (this.deleteInProgress) return;
    // 削除権限チェック
    if (this.uiState.userPermissions && !this.uiState.userPermissions.canDelete) {
      alert('削除権限がありません。');
      return;
    }
    
    if (!confirm(`${path} を削除しますか？`)) return;
    
    try {
      const url = this._buildDeleteUrl(path);
      const res = await fetch(url, { method: 'DELETE' });
      if (res.ok) {
        await this.fetchFiles(this.uiState.currentPath);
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
  _buildDeleteUrl(path) {
    const params = new URLSearchParams();
    params.append('path', path);
    if (this.uiState.selectedRootPath && this.uiState.selectedRootPath.id) {
      params.append('rootPathId', this.uiState.selectedRootPath.id);
    }
    return './api/delete/file?' + params.toString();
  }

  /**
   * エラーメッセージを画面に表示するユーティリティ
   * @param {string} message
   */
  _showError(message) {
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
  }

  /**
   * 親ボタンの描画
   */
  renderParentButton() {
    // 親ボタンは現在パスが空の場合は無効化、それ以外は有効にする簡易実装
    const parentBtn = document.getElementById('parent-btn');
    if (!parentBtn) return;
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
   * @param {FileList} files 
   */
  async handleUpload(files) {
  if (!this._validateUploadPreconditions()) return;

  const uploadProgress = document.getElementById('upload-progress');
  this._setUploadProgress(uploadProgress, 'アップロード中...');

    const formData = this._buildUploadFormData(files);

    try {
      const res = await this._performUpload(formData);
      await this._processUploadResponse(res, uploadProgress);
    } catch (e) {
      console.error('[FileManager] handleUpload エラー:', e);
      if (uploadProgress) uploadProgress.textContent = 'アップロード失敗: ' + e.message;
    } finally {
      if (uploadProgress) setTimeout(() => { uploadProgress.style.display = 'none'; }, 2000);
    }
  }

  /**
   * アップロード前の前提条件検証
   * @param {HTMLElement|null} uploadProgress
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
  async _processUploadResponse(res, uploadProgress) {
    const data = await res.json();
    if (res.ok && data.success) {
      this._setUploadProgress(uploadProgress, 'アップロード完了: ' + data.uploaded.join(', '));
      await this.fetchFiles(this.uiState.currentPath);
    } else {
      this._setUploadProgress(uploadProgress, 'アップロード失敗: ' + (data.error || '不明なエラー'));
    }
  }

  /**
   * FormData を組み立てる
   * @param {FileList} files
   * @returns {FormData}
   */
  _buildUploadFormData(files) {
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
   */
  _performUpload(formData) {
    return fetch('./api/upload', {
      method: 'POST',
      body: formData,
      credentials: 'include'
    });
  }

  /**
   * uploadProgress 要素の表示/テキスト更新を行う
   * @param {HTMLElement|null} el
   * @param {string} text
   */
  _setUploadProgress(el, text) {
    if (!el) return;
    el.style.display = '';
    el.textContent = text;
  }
}
