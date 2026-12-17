/** @jest-environment ./test/jest-environment-dom.js */
import fs from 'node:fs';
import { jest } from '@jest/globals';
import { FileManager } from '../../src/frontend/js/file.js';
import router from '../../src/frontend/js/router.js';

const nextPageId = 'file-page-next';
const deleteSelectedId = 'file-delete-selected';
const deleteResultId = 'file-delete-result';
const previousPageId = 'file-page-prev';
const firstFileName = 'file-001.txt';

const root = { id: 'root A', name: 'Root A' };

/**
 * 一覧のページ切り替えと選択を検証するため連番付きファイルを生成する。
 * @param count 生成するファイルの件数
 * @returns 一覧検証用の連番付きファイル情報
 */
function makeFiles(count) {
  return Array.from({ length: count }, (_, index) => {
    const name = `file-${String(index + 1).padStart(3, '0')}.txt`;
    return { name, path: name, type: 'file', size: 12, mtime: '2026-12-17T00:00:00.000Z' };
  });
}

const rows = () => [...document.querySelectorAll('#file-list tr')];
const button = id => document.getElementById(id);
const listCalls = () => fetch.mock.calls.filter(([url]) => url.startsWith('./api/list'));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * ページ切り替えの操作を実行し、描画の完了をテストから待てるようにする。
 * @param id 操作対象の要素 ID
 */
async function clickPage(id) {
  button(id)?.click();
  await settle();
}

describe('ファイル一覧のページ分割', () => {
  let manager;
  let files;
  let respondToList;
  let permissions;
  let respondToBatch;

  beforeEach(() => {
    FileManager._instance = null;
    manager = FileManager.getInstance();
    manager.uiState.selectedRootPath = root;
    router.fileManager = manager;
    history.replaceState({}, '', '/');
    document.body.innerHTML = '<div id="app"></div>';
    files = makeFiles(800);
    respondToList = url => ({
      ok: true,
      json: async () => ({ rootPathId: new URL(url, location.href).searchParams.get('rootPathId'), files })
    });
    permissions = { canDelete: true };
    respondToBatch = () => { throw new Error('Unexpected batch request'); };
    jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      if (url.startsWith('./assets/')) {
        return { ok: true, text: async () => fs.readFileSync(`src/frontend/${url.slice(2)}`, 'utf8') };
      }
      if (url.startsWith('./api/list')) return respondToList(url);
      if (url.startsWith('./api/delete/batch')) return respondToBatch(url, options);
      if (url.startsWith('./api/permissions')) {
        return { ok: true, json: async () => ({ permissions }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('800件を1回のリクエストで削除し、部分失敗後に一覧を1回更新する', async () => {
    const paths = files.map(file => file.path);
    const failed = files[0];
    let complete;
    const pending = new Promise(resolve => { complete = resolve; });
    respondToBatch = jest.fn(() => pending);
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await router.pageGen('main');
    await manager.fetchFiles('folder');
    button('file-select-all').click();
    await clickPage(nextPageId);
    expect(rows()[0].querySelector('[data-file-select]').checked).toBe(true);
    button(deleteSelectedId).click();
    expect(button(deleteSelectedId).disabled).toBe(true);
    expect(respondToBatch).toHaveBeenCalledTimes(1);
    const [url, options] = respondToBatch.mock.calls[0];
    expect(new URL(url, location.href).searchParams.get('rootPathId')).toBe(root.id);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ paths });

    files = [failed];
    complete({ ok: true, json: async () => ({
      deletedCount: 799,
      failures: [{ path: failed.path, status: 500, error: '削除できませんでした' }]
    }) });
    await settle();
    expect(listCalls()).toHaveLength(2);
    expect(rows()).toHaveLength(1);
    expect(button(deleteResultId).textContent).toContain('799件');
    expect(button(deleteResultId).textContent).toContain(failed.path);
    expect(button(deleteResultId).textContent).toContain('削除できませんでした');
  });

  it('削除待ちの間にフォルダを移動した場合は移動先の一覧を更新しない', async () => {
    let complete;
    respondToBatch = () => new Promise(resolve => { complete = resolve; });
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await router.pageGen('main');
    await manager.fetchFiles('old');
    rows()[0].querySelector('[data-file-select]').click();
    button(deleteSelectedId).click();
    await manager.fetchFiles('new');
    complete({ ok: true, json: async () => ({ deletedCount: 1, failures: [] }) });
    await settle();
    expect(listCalls()).toHaveLength(2);
    expect(manager.uiState.currentPath).toBe('new');
    expect(button(deleteResultId).textContent).toBe('');
    expect(button(deleteSelectedId).disabled).toBe(true);
  });

  it('画面の枠を描画した後、一覧を1回取得して800件を順に8ページで表示する', async () => {
    await router.pageGen('main');
    expect(listCalls()).toHaveLength(0);
    await manager.fetchFiles('folder');
    const hash = location.hash;
    const table = button('file-table');
    const names = [];

    expect(button(previousPageId)).toHaveProperty('disabled', true);
    for (let page = 1; page <= 8; page++) {
      expect(rows()).toHaveLength(100);
      names.push(...rows().map(row => row.cells[0].textContent.trim().split(/\s+/).at(-1)));
      await clickPage(nextPageId);
    }
    expect(names).toEqual(files.map(file => file.name));
    expect(button(nextPageId)).toHaveProperty('disabled', true);
    expect(button('file-page-status').textContent).toContain('701–800 / 800件');
    await clickPage(previousPageId);
    expect(rows()[0].textContent).toContain('file-601.txt');
    expect(button('file-table')).toBe(table);
    expect(location.hash).toBe(hash);
    expect(listCalls()).toHaveLength(1);
  });

  it('同じフォルダの更新ではページを維持し、件数減少時に最終ページに移る', async () => {
    await router.pageGen('main');
    await manager.fetchFiles('folder');
    await clickPage(nextPageId);
    await manager.fetchFiles('folder');
    expect(rows()[0].textContent).toContain('file-101.txt');

    files = makeFiles(100);
    await manager.fetchFiles('folder');
    expect(rows()[0].textContent).toContain(firstFileName);
    expect(button('file-pagination')).toHaveProperty('hidden', true);

    files = [];
    await manager.fetchFiles('folder');
    expect(rows()).toHaveLength(0);
    expect(button('file-pagination')).toHaveProperty('hidden', true);
    expect(listCalls()).toHaveLength(4);
  });

  it('フォルダや保存領域が変わると先頭ページに戻り、後続ページの操作にも対象パスを使う', async () => {
    const target = { name: "次の'項目", path: "folder/次の'項目", type: 'dir' };
    files[100] = target;
    permissions = { canDelete: false };
    await router.pageGen('main');
    await manager.fetchFiles('folder');
    await clickPage(nextPageId);

    const row = rows()[0];
    const download = new URL(row.querySelector('a').href);
    expect(download.pathname).toBe('/api/download/folder');
    expect(download.searchParams.get('rootPathId')).toBe(root.id);
    expect(download.searchParams.get('path')).toBe(target.path);
    expect(row.querySelector('[title="削除"]')).toBeNull();
    const changeDir = jest.spyOn(manager, 'changeDir');
    row.querySelector('[data-action="open"]').click();
    await settle();
    expect(changeDir).toHaveBeenCalledWith(target.path);
    expect(rows()[0].textContent).toContain(firstFileName);

    await clickPage(nextPageId);
    manager.uiState.selectedRootPath = { id: 'other', name: 'Other' };
    await manager.fetchFiles(target.path);
    expect(rows()[0].textContent).toContain(firstFileName);
  });

  it('遅れて返った取得結果で新しいフォルダの一覧を上書きしない', async () => {
    let resolveOldList;
    respondToList = url => {
      const isOld = url.includes('path=old');
      if (isOld && !resolveOldList) return new Promise(resolve => { resolveOldList = resolve; });
      return { ok: true, json: async () => ({ rootPathId: root.id, files: makeFiles(isOld ? 3 : 1) }) };
    };
    await router.pageGen('main');
    const oldLoad = manager.fetchFiles('old');
    await manager.fetchFiles('new');
    resolveOldList({ ok: true, json: async () => ({ rootPathId: root.id, files: makeFiles(3) }) });
    await oldLoad;
    expect(rows()).toHaveLength(1);
    expect(manager.uiState.currentPath).toBe('new');
  });

  it('別ページとの同名変更を拒否し、ページ切り替えで名称変更を閉じる', async () => {
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
    await router.pageGen('main');
    await manager.fetchFiles();
    await clickPage(nextPageId);

    rows()[0].querySelector('[data-action="rename"]').click();
    document.querySelector('.rename-input').value = firstFileName;
    rows()[0].querySelector('[title="確定"]').click();
    expect(alert).toHaveBeenCalledWith('同名のファイルが既に存在します');
    expect(fetch.mock.calls.some(([url]) => url === './api/rename')).toBe(false);

    await clickPage(previousPageId);
    expect(document.querySelector('.rename-input')).toBeNull();
  });
});
