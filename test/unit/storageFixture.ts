import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Mock } from 'vitest';

/**
 * 一時ディレクトリを認可済み保存領域として登録し、スイート終了時に片付ける。
 * @param {string} prefix ディレクトリ名の接頭辞
 * @param {Function} resolveRoot モック化した保存領域の解決関数
 * @returns {{ directory: string }} テスト用の保存領域
 */
export function useStorageFixture(prefix: string, resolveRoot: Mock<(id: string) => string | null>) {
  const fixture = { directory: '' };
  beforeAll(async () => {
    fixture.directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    resolveRoot.mockImplementation((id) => id === 'testroot' ? fixture.directory : null);
  });
  afterAll(async () => {
    if (fixture.directory) await fs.rm(fixture.directory, { recursive: true, force: true });
  });
  return fixture;
}
