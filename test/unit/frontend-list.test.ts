// @vitest-environment jsdom
import fs from 'node:fs';
import filesystem from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { vi } from 'vitest';
import deleteRouter from '../../src/backend/routes/delete.ts';
import listRouter from '../../src/backend/routes/list.ts';
import { authorizationConfig, initializeAuthorization } from '../../src/backend/services/authorizationService.ts';
import { FileManager } from '../../src/frontend/js/file.ts';
import router from '../../src/frontend/js/router.ts';

const nextPageId = 'file-page-next';
const deleteSelectedId = 'file-delete-selected';
const fileSelectSelector = '[data-file-select]';
const deleteResultId = 'file-delete-result';
const previousPageId = 'file-page-prev';
const firstFileName = 'file-001.txt';
const searchStatusId = 'file-search-status';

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

const rows = () => [...document.querySelectorAll<HTMLTableRowElement>('#file-list tr')];
const button = id => document.querySelector<HTMLButtonElement>(`#${id}`);
const listCalls = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('./api/list'));

/**
 * ページ切り替えの操作を実行し、描画の完了をテストから待てるようにする。
 * @param id 操作対象の要素 ID
 * @param manager 表示中の一覧を持つファイルマネージャー
 */
async function clickPage(id: string, manager: FileManager) {
  const changePage = vi.spyOn(manager, '_changeFilePage');
  try {
    button(id)?.click();
    await changePage.mock.results[0]?.value;
  } finally {
    changePage.mockRestore();
  }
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
    vi.spyOn(global, 'fetch').mockImplementation(async (input, options): Promise<Response> => {
      const url = String(input);
      if (url.startsWith('./assets/')) {
        return new Response(fs.readFileSync(`src/frontend/${url.slice(2)}`, 'utf8'));
      }
      if (String(url).startsWith('./api/list')) return respondToList(url);
      if (url.startsWith('./api/delete/batch')) return respondToBatch(url, options);
      if (url.startsWith('./api/permissions')) {
        return Response.json({ permissions });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('パンくずから検索して相対表示名と操作用パスを使い、更新でも条件を維持する', async () => {
    const pattern = '/var/log/2026*/*.log';
    const name = '2026-a/access.log';
    const path = 'var/log/2026-a/access.log';
    respondToList = url => {
      const params = new URL(url, location.href).searchParams;
      return Response.json(params.has('pattern')
        ? { path: 'var/log', files: [{ ...files[0], name, path }] }
        : { files });
    };
    await router.pageGen('main');
    await manager.fetchFiles('');
    const input = document.querySelector<HTMLInputElement>('#main-content #breadcrumb #file-path-input');
    input.value = pattern;
    input.form.requestSubmit();
    await vi.waitFor(() => expect(rows()[0].cells[1].textContent).toContain(name));
    expect(input.value).toBe(pattern);
    expect(document.getElementById(searchStatusId).textContent).toBe(`検索結果 ${pattern}（1件）`);
    expect(manager.uiState.currentPath).toBe('var/log');
    const download = rows()[0].querySelector<HTMLAnchorElement>('.download-link');
    expect(new URL(download.href).searchParams.get('path')).toBe(path);
    await manager.refreshFiles();
    expect(new URL(String(listCalls().at(-1)[0]), location.href).searchParams.get('pattern')).toBe(pattern);
    document.querySelector<HTMLButtonElement>('#breadcrumb .current').click();
    await vi.waitFor(() => expect(input.value).toBe('/var/log'));
    expect(document.getElementById(searchStatusId).textContent).toBe('');
    expect(new URL(String(listCalls().at(-1)[0]), location.href).searchParams.has('pattern')).toBe(false);

    input.value = '**/*foo*/';
    input.form.requestSubmit();
    await vi.waitFor(() => expect(input.value).toBe('/var/log/**/*foo*/'));
    expect(new URL(String(listCalls().at(-1)[0]), location.href).searchParams.get('pattern')).toBe('/var/log/**/*foo*/');
  });

  it.each([200, 400])('検索完了まで一覧と再送信を抑止し、応答後に操作を戻す (%s)', async (statusCode) => {
    await router.pageGen('main');
    await manager.fetchFiles('');
    const response = Promise.withResolvers<Response>();
    respondToList = () => response.promise;
    const input = document.querySelector<HTMLInputElement>('#file-path-input');
    const results = document.getElementById('file-results');
    const status = document.getElementById(searchStatusId);
    const submit = button('file-path-submit');
    const pattern = '/**/2026*/';
    input.value = pattern;
    input.form.requestSubmit();
    expect(submit.disabled).toBe(true);
    expect(results.hidden).toBe(true);
    expect(status.textContent).toBe(`検索中… ${pattern}`);
    input.form.requestSubmit();
    expect(listCalls()).toHaveLength(2);

    const error = '検索範囲が上限を超えました。';
    response.resolve(Response.json(statusCode === 200 ? { files: [] } : { error }, { status: statusCode }));
    await vi.waitFor(() => expect(submit.disabled).toBe(false));
    expect(results.hidden).toBe(false);
    expect(status.textContent).toBe(
      statusCode === 200 ? `検索結果 ${pattern}（0件） 一致する項目がありません。` : '',
    );
    expect(document.getElementById('error').textContent).toBe(statusCode === 400 ? error : '');
  });

  it('検索結果から親フォルダと配下のファイルを含めて一括削除する', async () => {
    const workspace = await filesystem.mkdtemp(path.join(os.tmpdir(), 'search-batch-delete-'));
    try {
      const primary = path.join(workspace, 'primary');
      const secondary = path.join(workspace, 'secondary');
      const folder = '2026-a/archive.log';
      const displayNames = ['2026-a/access.log', `${folder}/child.log`, '2026-b/nested/access.log'];
      const targets = [folder, ...displayNames].map(name => `logs/${name}`);
      const survivors = [
        path.join(primary, 'logs/2025-a/access.log'),
        path.join(primary, 'logs/2026-a/access.txt'),
        path.join(primary, displayNames[0]),
        path.join(secondary, targets[1]),
      ];
      const targetFiles = [...targets.slice(1), `logs/${folder}/unmatched.txt`].map(target => path.join(primary, target));
      for (const file of [...targetFiles, ...survivors]) {
        await filesystem.mkdir(path.dirname(file), { recursive: true });
        await filesystem.writeFile(file, 'original');
      }
      initializeAuthorization();
      authorizationConfig.rootPaths = [
        { id: root.id, path: primary, isDefault: true },
        { id: 'secondary', path: secondary },
      ];

      const app = express();
      app.use('/api/list', listRouter);
      app.use('/api/delete', deleteRouter);
      respondToList = async url => {
        const { pathname, search } = new URL(url, location.href);
        const response = await request(app).get(pathname + search);
        return Response.json(response.body, { status: response.status });
      };
      const batch = vi.fn(async (url, options) => {
        const { pathname, search } = new URL(url, location.href);
        const response = await request(app).post(pathname + search).type('json').send(options.body);
        return Response.json(response.body, { status: response.status });
      });
      respondToBatch = batch;
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      await router.pageGen('main');
      await manager.fetchFiles('');
      const input = document.querySelector<HTMLInputElement>('#file-path-input');
      input.value = '/logs/2026*/**/*.log';
      input.form.requestSubmit();
      await vi.waitFor(() => expect(rows()).toHaveLength(4));
      expect(rows().map(row => row.cells[1].textContent.trim())).toEqual([
        expect.stringContaining(folder),
        ...displayNames.map(name => expect.stringContaining(name)),
      ]);

      const folderCheckbox = rows()[0].querySelector<HTMLInputElement>(fileSelectSelector);
      expect(folderCheckbox).not.toBeNull();
      folderCheckbox.click();
      expect(button(deleteSelectedId).disabled).toBe(false);
      button('file-select-all').click();
      button(deleteSelectedId).click();
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('フォルダ内の項目も削除'));
      await vi.waitFor(() => expect(button(deleteResultId).textContent).toBe('4件を削除しました。'));
      expect(batch).toHaveBeenCalledTimes(1);
      const [url, options] = batch.mock.calls[0];
      expect(new URL(url, location.href).searchParams.get('rootPathId')).toBe(root.id);
      expect(options.method).toBe('POST');
      expect(JSON.parse(options.body)).toEqual({ paths: targets });
      expect(rows()).toHaveLength(0);
      await expect(filesystem.lstat(path.join(primary, targets[0]))).rejects.toMatchObject({ code: 'ENOENT' });
      for (const file of targetFiles) {
        await expect(filesystem.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      for (const file of survivors) {
        await expect(filesystem.readFile(file, 'utf8')).resolves.toBe('original');
      }
    } finally {
      await filesystem.rm(workspace, { recursive: true, force: true });
    }
  });

  it('800件を1回のリクエストで削除し、部分失敗後に一覧を1回更新する', async () => {
    const paths = files.map(file => file.path);
    const failed = files[0];
    let complete;
    const pending = new Promise(resolve => { complete = resolve; });
    respondToBatch = vi.fn(() => pending);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await router.pageGen('main');
    await manager.fetchFiles('folder');
    const selectAll = button('file-select-all');
    expect(selectAll.closest('th')).toBe(document.querySelector('#file-table thead th:first-child'));
    expect(selectAll.title).toBe('すべての項目を選択');
    selectAll.click();
    await clickPage(nextPageId, manager);
    expect(rows()[0].cells[0].querySelector<HTMLInputElement>(fileSelectSelector).checked).toBe(true);
    const deletion = vi.spyOn(manager, '_deleteSelectedFiles');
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
    await deletion.mock.results[0].value;
    expect(listCalls()).toHaveLength(2);
    expect(rows()).toHaveLength(1);
    expect(button(deleteResultId).textContent).toContain('799件');
    expect(button(deleteResultId).textContent).toContain(failed.path);
    expect(button(deleteResultId).textContent).toContain('削除できませんでした');
  });

  it('削除待ちの間にフォルダを移動した場合は移動先の一覧を更新しない', async () => {
    let complete;
    respondToBatch = () => new Promise(resolve => { complete = resolve; });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await router.pageGen('main');
    await manager.fetchFiles('old');
    rows()[0].querySelector<HTMLInputElement>(fileSelectSelector).click();
    const deletion = vi.spyOn(manager, '_deleteSelectedFiles');
    button(deleteSelectedId).click();
    await manager.fetchFiles('new');
    complete({ ok: true, json: async () => ({ deletedCount: 1, failures: [] }) });
    await deletion.mock.results[0].value;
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
      names.push(...rows().map(row => row.cells[1].textContent.trim().split(/\s+/).at(-1)));
      await clickPage(nextPageId, manager);
    }
    expect(names).toEqual(files.map(file => file.name));
    expect(button(nextPageId)).toHaveProperty('disabled', true);
    expect(button('file-page-status').textContent).toContain('701–800 / 800件');
    await clickPage(previousPageId, manager);
    expect(rows()[0].textContent).toContain('file-601.txt');
    expect(button('file-table')).toBe(table);
    expect(location.hash).toBe(hash);
    expect(listCalls()).toHaveLength(1);
  });

  it('同じフォルダの更新ではページを維持し、件数減少時に最終ページに移る', async () => {
    await router.pageGen('main');
    await manager.fetchFiles('folder');
    await clickPage(nextPageId, manager);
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
    await clickPage(nextPageId, manager);

    const row = rows()[0];
    const download = new URL(row.querySelector<HTMLAnchorElement>('a').href);
    expect(download.pathname).toBe('/api/download/folder');
    expect(download.searchParams.get('rootPathId')).toBe(root.id);
    expect(download.searchParams.get('path')).toBe(target.path);
    expect(row.querySelector<HTMLButtonElement>('[title="削除"]')).toBeNull();
    const changeDir = vi.spyOn(manager, 'changeDir');
    row.querySelector<HTMLButtonElement>('[data-action="open"]').click();
    await changeDir.mock.results[0].value;
    expect(changeDir).toHaveBeenCalledWith(target.path);
    expect(rows()[0].textContent).toContain(firstFileName);

    await clickPage(nextPageId, manager);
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
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    await router.pageGen('main');
    await manager.fetchFiles();
    await clickPage(nextPageId, manager);

    rows()[0].querySelector<HTMLButtonElement>('[data-action="rename"]').click();
    document.querySelector<HTMLInputElement>('.rename-input').value = firstFileName;
    rows()[0].querySelector<HTMLButtonElement>('[title="確定"]').click();
    expect(alert).toHaveBeenCalledWith('同名のファイルが既に存在します');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === './api/rename')).toBe(false);

    await clickPage(previousPageId, manager);
    expect(document.querySelector<HTMLInputElement>('.rename-input')).toBeNull();
  });
});
