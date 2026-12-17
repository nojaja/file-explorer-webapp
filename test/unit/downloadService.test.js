/** @jest-environment node */
import { jest } from '@jest/globals';
// ダウンロードサービスのユニットテスト
import * as downloadService from '../../src/backend/services/downloadService.js';
import { getRootPathById } from '../../src/backend/services/authorizationService.js';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { Writable } from 'stream';

jest.mock('../../src/backend/services/authorizationService.js');

describe('downloadService', () => {
  let testDir;
  let req, res;

  beforeAll(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-download-'));
    await fs.writeFile(path.join(testDir, 'dl.txt'), 'dl');
    getRootPathById.mockImplementation(id => id === 'testroot' ? testDir : null);
  });
  afterAll(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    req = { query: { rootPathId: 'testroot', path: 'dl.txt' }, authorizedRootPathId: 'testroot' };
    class MockRes extends Writable {
      constructor() {
        super();
        this.chunks = [];
        this.status = jest.fn().mockReturnThis();
        this.json = jest.fn();
        this.setHeader = jest.fn();
      }
      _write(chunk, encoding, callback) {
        this.chunks.push(chunk);
        callback();
      }
    }
    res = new MockRes();
  });
  it('正常系: ファイルダウンロード', async () => {
    await downloadService.downloadFile(req, res);
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition', expect.stringContaining('dl.txt')
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type', 'application/octet-stream'
    );
    expect(Buffer.concat(res.chunks).toString()).toBe('dl');
  });
  it('異常系: 不正なパス', async () => {
    req.query.path = '../outside.txt';
    await downloadService.downloadFile(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('認可済み ID がなければデータを送信しない', async () => {
    delete req.authorizedRootPathId;

    await downloadService.downloadFile(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.chunks).toHaveLength(0);
  });

  it('ZIP は通常の項目を含み、リンク項目を除外する', async () => {
    const folder = path.join(testDir, 'archived');
    const linked = path.join(testDir, 'linked-dir');
    await fs.mkdir(folder);
    await fs.mkdir(linked);
    await fs.writeFile(path.join(folder, 'included.txt'), 'include');
    await fs.writeFile(path.join(linked, 'excluded.txt'), 'exclude');
    await fs.symlink(linked, path.join(folder, 'omitted-link'), 'junction');
    req.query.path = 'archived';

    await downloadService.downloadFolderZip(req, res);

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/zip');
    const zip = Buffer.concat(res.chunks);
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(zip.includes('included.txt')).toBe(true);
    expect(zip.includes('omitted-link')).toBe(false);
    expect(zip.includes('excluded.txt')).toBe(false);
  });
});
