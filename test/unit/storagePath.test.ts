import fs from 'fs/promises';
import path from 'path';
import { vi } from 'vitest';
import { isPathWithinRoot, resolveStorageDirectory } from '../../src/backend/services/storagePath.ts';

const root = path.resolve('storage');
const child = path.join(root, 'folder');
const sibling = path.resolve('storage-archive');

afterEach(() => vi.restoreAllMocks());

test('保存領域とその配下を区別し、同じ接頭辞の別領域を拒否する', () => {
  expect(isPathWithinRoot(root, root)).toBe(true);
  expect(isPathWithinRoot(root, root, { allowRoot: false })).toBe(false);
  expect(isPathWithinRoot(root, child, { allowRoot: false })).toBe(true);
  expect(isPathWithinRoot(root, sibling)).toBe(false);
});

test('実パスが保存領域外のディレクトリを拒否する', async () => {
  vi.spyOn(fs, 'realpath').mockImplementation(async target => target === child ? sibling : String(target));
  await expect(resolveStorageDirectory(root, child)).rejects.toThrow(/不正なパス/);
});

test('保存領域内のディレクトリの実パスを返す', async () => {
  const canonicalChild = path.join(root, 'actual-folder');
  vi.spyOn(fs, 'realpath').mockImplementation(async target => target === child ? canonicalChild : String(target));
  await expect(resolveStorageDirectory(root, child)).resolves.toBe(canonicalChild);
});
