import { vi } from 'vitest';
// 削除サービスのユニットテスト
import fs from 'fs/promises';
import path from 'path';
import { useStorageFixture } from './storageFixture.ts';

const batchFolder = 'batch-folder';
const batchFile = 'batch-valid.txt';

const { getRootPathById } = vi.hoisted(() => ({
  getRootPathById: vi.fn(),
}));
vi.mock('../../src/backend/services/authorizationService.ts', () => ({ getRootPathById }));
const deleteService = await import('../../src/backend/services/deleteService.ts');

describe('deleteService', () => {
  let testDir;
  let req, res;
  const fixture = useStorageFixture('storage-delete-', getRootPathById);

  beforeAll(() => {
    testDir = fixture.directory;
  });
  beforeEach(() => {
    req = { query: { rootPathId: 'testroot', path: 'del.txt' }, authorizedRootPathId: 'testroot' };
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      setHeader: vi.fn()
    };
  });
  it('正常系: ファイル削除', async () => {
    await fs.writeFile(path.join(testDir, 'del.txt'), 'del');
    await deleteService.deleteFile(req, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    // ファイルが消えている
    await expect(fs.stat(path.join(testDir, 'del.txt'))).rejects.toThrow();
  });
  it('正常系: 多数のファイルを含むディレクトリ削除', async () => {
    const targetDir = path.join(testDir, 'bulk-delete');
    const nestedDir = path.join(targetDir, 'nested');
    await fs.mkdir(nestedDir, { recursive: true });

    const writeTasks = [];
    for (let index = 0; index < 150; index += 1) {
      writeTasks.push(fs.writeFile(path.join(targetDir, `file-${index}.txt`), 'root'));
      writeTasks.push(fs.writeFile(path.join(nestedDir, `nested-${index}.txt`), 'nested'));
    }
    await Promise.all(writeTasks);

    req.query.path = 'bulk-delete';
    const rmSpy = vi.spyOn(fs, 'rm');

    await deleteService.deleteFile(req, res);

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    await expect(fs.stat(targetDir)).rejects.toThrow();
    expect(rmSpy).not.toHaveBeenCalled();

    rmSpy.mockRestore();
  });
  it('異常系: 不正なパス', async () => {
    req.query.path = '../outside.txt';
    await deleteService.deleteFile(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('800件を複数リクエストで処理しても削除の同時実行数は8件まで', async () => {
    const names = Array.from({ length: 800 }, (_, index) => `batch-${index}.txt`);
    for (let start = 0; start < names.length; start += 32) {
      await Promise.all(names.slice(start, start + 32).map(name => fs.writeFile(path.join(testDir, name), 'delete')));
    }
    let active = 0;
    let peak = 0;
    const unlink = fs.unlink;
    const spy = vi.spyOn(fs, 'unlink').mockImplementation(async (...args) => {
      peak = Math.max(peak, ++active);
      try {
        await new Promise(resolve => setTimeout(resolve, 1));
        await unlink(...args);
      } finally {
        active--;
      }
    });

    try {
      const otherResponse = { ...res, json: vi.fn() };
      await Promise.all([
        deleteService.deleteFiles({ ...req, body: { paths: names.slice(0, 400) } }, res),
        deleteService.deleteFiles({ ...req, body: { paths: names.slice(400) } }, otherResponse)
      ]);
      expect(peak).toBe(8);
      expect(res.json).toHaveBeenCalledWith({ deletedCount: 400, failures: [] });
      expect(otherResponse.json).toHaveBeenCalledWith({ deletedCount: 400, failures: [] });
      expect((await fs.readdir(testDir)).filter(name => name.startsWith('batch-'))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  }, 15000);

  it('ファイルとフォルダをまとめて削除し、失敗したパスと理由を入力順で返す', async () => {
    const target = path.join(testDir, 'batch-ok.txt');
    const folder = path.join(testDir, batchFolder);
    const nested = path.join(folder, 'nested');
    await fs.writeFile(target, 'delete');
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, 'child.txt'), 'delete');
    req.body = { paths: [batchFolder, 'batch-missing.txt', 'batch-ok.txt', '../outside'] };
    await deleteService.deleteFiles(req, res);
    expect(res.json).toHaveBeenCalledWith({
      deletedCount: 2,
      failures: [
        { path: 'batch-missing.txt', status: 404, error: expect.any(String) },
        { path: '../outside', status: 403, error: expect.any(String) }
      ]
    });
    const remaining = await fs.readdir(testDir);
    expect(remaining).not.toContain(batchFolder);
    expect(remaining).not.toContain(path.basename(target));
  });

  it.each([
    null, [], [batchFile, 42], [batchFile, batchFile],
    Array.from({ length: 1001 }, (_, index) => `file-${index}.txt`)
  ].map(paths => [paths]))('不正な一括リクエストを拒否する', async paths => {
    await deleteService.deleteFiles({ ...req, body: { paths } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('4件の一括リクエストを処理中は次の受付を拒否し、完了すると受付を再開する', async () => {
    const batch = { ...req, body: { paths: ['missing.txt'] } };
    const pending = Array.from({ length: 4 }, () => deleteService.deleteFiles(batch, res));
    const busy = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await deleteService.deleteFiles(batch, busy);
    expect(busy.status).toHaveBeenCalledWith(503);
    await Promise.all(pending);
    await deleteService.deleteFiles(batch, res);
    expect(res.json).toHaveBeenCalledTimes(5);
  });

  it('認可済み ID がなければ対象ファイルを保持する', async () => {
    const file = path.join(testDir, 'protected.txt');
    await fs.writeFile(file, 'keep');
    req.query.path = 'protected.txt';
    delete req.authorizedRootPathId;

    await deleteService.deleteFile(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    await expect(fs.readFile(file, 'utf8')).resolves.toBe('keep');
  });

  it('フォルダ削除時はリンク項目を削除し、リンク先を保持する', async () => {
    const folder = path.join(testDir, 'with-link');
    const linked = path.join(testDir, 'linked-dir');
    await fs.mkdir(folder);
    await fs.mkdir(linked);
    await fs.writeFile(path.join(linked, 'retained.txt'), 'keep');
    await fs.symlink(linked, path.join(folder, 'link'), 'junction');
    req.query.path = 'with-link';

    await deleteService.deleteFile(req, res);

    expect(res.json).toHaveBeenCalledWith({ success: true });
    await expect(fs.lstat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(path.join(linked, 'retained.txt'), 'utf8')).resolves.toBe('keep');
  });
});
