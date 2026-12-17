import { jest } from '@jest/globals';
// 削除サービスのユニットテスト
import * as deleteService from '../../src/backend/services/deleteService.js';
import { getRootPathById } from '../../src/backend/services/authorizationService.js';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

jest.mock('../../src/backend/services/authorizationService.js');

describe('deleteService', () => {
  let testDir;
  let req, res;

  beforeAll(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-delete-'));
    getRootPathById.mockImplementation(id => id === 'testroot' ? testDir : null);
  });
  afterAll(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    req = { query: { rootPathId: 'testroot', path: 'del.txt' }, authorizedRootPathId: 'testroot' };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn()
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
    const rmSpy = jest.spyOn(fs, 'rm');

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
