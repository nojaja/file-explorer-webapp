/** @jest-environment ./test/jest-environment-dom.js */
import fs from 'node:fs';
import { jest } from '@jest/globals';
import { FileManager } from '../../src/frontend/js/file.js';
import { renderTemplate } from '../../src/frontend/js/view.js';

describe('リネームUI', () => {
  const file = { name: 'foo.txt', path: 'foo.txt', type: 'file', size: 1, mtime: 'now' };
  const input = () => document.querySelector('.rename-input');
  const click = selector => document.querySelector(selector).click();
  let alert;

  beforeEach(async () => {
    FileManager._instance = null;
    const manager = FileManager.getInstance();
    manager.uiState.selectedRootPath = { id: 'rootA', name: 'Root A' };
    alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (url.startsWith('./assets/')) {
        return { ok: true, text: async () => fs.readFileSync(`src/frontend/${url.slice(2)}`, 'utf8') };
      }
      if (url.startsWith('./api/list')) {
        return { ok: true, json: async () => ({ rootPathId: 'rootA', files: [file] }) };
      }
      if (url.startsWith('./api/permissions')) {
        return { ok: true, json: async () => ({ permissions: { canDelete: true } }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    document.body.innerHTML = await renderTemplate('file-card');
    await manager.fetchFiles();
    click('[data-action="rename"]');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('リネームボタン押下で編集inputが表示される', () => {
    expect(input().value).toBe(file.name);
    expect(document.activeElement).toBe(input());
  });

  it('空文字でバリデーションエラー', () => {
    input().value = '';
    click('[title="確定"]');
    expect(alert).toHaveBeenCalledWith('ファイル名は空にできません');
    expect(input()).toBeTruthy();
  });

  it('不正文字でバリデーションエラー', () => {
    input().value = 'a/b.txt';
    click('[title="確定"]');
    expect(alert).toHaveBeenCalledWith('ファイル名に不正な文字が含まれています');
    expect(input()).toBeTruthy();
  });

  it('キャンセルで元に戻る', () => {
    click('[title="キャンセル"]');
    expect(input()).toBeNull();
    expect(document.querySelector('#file-list td').textContent).toContain(file.name);
  });
});
