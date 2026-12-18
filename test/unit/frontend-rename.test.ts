// @vitest-environment jsdom
import fs from 'node:fs';
import { vi } from 'vitest';
import { FileManager } from '../../src/frontend/js/file.ts';
import { renderTemplate } from '../../src/frontend/js/view.ts';

describe('リネームUI', () => {
  const file = { name: 'foo.txt', path: 'foo.txt', type: 'file', size: 1, mtime: 'now' };
  const input = () => document.querySelector<HTMLInputElement>('.rename-input');
  const click = selector => document.querySelector<HTMLButtonElement>(selector).click();
  let alert;

  beforeEach(async () => {
    FileManager._instance = null;
    const manager = FileManager.getInstance();
    manager.uiState.selectedRootPath = { id: 'rootA', name: 'Root A' };
    alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.startsWith('./assets/')) {
        return new Response(fs.readFileSync(`src/frontend/${url.slice(2)}`, 'utf8'));
      }
      if (url.startsWith('./api/list')) {
        return Response.json({ rootPathId: 'rootA', files: [file] });
      }
      if (url.startsWith('./api/permissions')) {
        return Response.json({ permissions: { canDelete: true } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    document.body.innerHTML = await renderTemplate('file-card');
    await manager.fetchFiles();
    click('[data-action="rename"]');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('リネームボタン押下で編集inputが表示される', () => {
    expect(input().value).toBe(file.name);
    expect(document.activeElement).toBe(input());
  });

  it.each([
    ['空文字', '', 'ファイル名は空にできません'],
    ['不正文字', 'a/b.txt', 'ファイル名に不正な文字が含まれています'],
  ])('%sでバリデーションエラー', (_scenario, name, message) => {
    input().value = name;
    click('[title="確定"]');
    expect(alert).toHaveBeenCalledWith(message);
    expect(input()).toBeTruthy();
  });

  it('キャンセルで元に戻る', () => {
    click('[title="キャンセル"]');
    expect(input()).toBeNull();
    expect(document.querySelector('#file-list td:nth-child(2)').textContent).toContain(file.name);
  });
});
