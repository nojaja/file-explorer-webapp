/** @jest-environment node */
import { jest } from '@jest/globals';
import fs from 'fs/promises';
import path from 'path';
import * as storagePath from '../../src/backend/services/storagePath.js';

const root = path.resolve('fixture-root');
const canonical = path.resolve('canonical-root');
const external = path.resolve('other-root');
let realpath;

beforeEach(() => {
  realpath = jest.spyOn(fs, 'realpath').mockResolvedValueOnce(canonical);
});

afterEach(() => jest.restoreAllMocks());

it('ダウンロード対象の正規化済み実パスを返す', async () => {
  const file = path.join(canonical, 'file.txt');
  realpath.mockResolvedValueOnce(file);

  await expect(storagePath.resolveStorageTarget(root, '/file.txt')).resolves.toBe(file);
  expect(realpath).toHaveBeenNthCalledWith(2, path.join(root, 'file.txt'));
});

it('領域外に解決されたダウンロード対象を拒否する', async () => {
  realpath.mockResolvedValueOnce(external);

  await expect(storagePath.resolveStorageTarget(root, 'file.txt')).rejects.toThrow(/不正なパス/);
});

it('削除では領域内の実親ディレクトリにある項目を選び、末尾のリンクは解決しない', async () => {
  const parent = path.join(canonical, 'subdir');
  realpath.mockResolvedValueOnce(parent);

  await expect(storagePath.resolveStorageTarget(root, 'subdir/link', { resolveParent: true }))
    .resolves.toBe(path.join(parent, 'link'));
  expect(realpath).toHaveBeenCalledTimes(2);
  expect(realpath).toHaveBeenNthCalledWith(2, path.join(root, 'subdir'));
});

it('親ディレクトリが領域外に解決された削除対象を拒否する', async () => {
  realpath.mockResolvedValueOnce(external);

  await expect(storagePath.resolveStorageTarget(root, 'subdir/file.txt', { resolveParent: true }))
    .rejects.toThrow(/不正なパス/);
});

it.each(['/', '.', 'subdir/..'])('領域自体を指す削除対象 %s を拒否する', async relativePath => {
  await expect(storagePath.resolveStorageTarget(root, relativePath, { resolveParent: true }))
    .rejects.toThrow(/不正なパス/);
  expect(realpath).not.toHaveBeenCalled();
});
