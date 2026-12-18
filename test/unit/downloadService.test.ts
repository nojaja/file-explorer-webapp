import { vi } from 'vitest';
// ダウンロードサービスのユニットテスト
import fs from 'fs/promises';
import path from 'path';
import { Writable } from 'stream';
import { useStorageFixture } from './storageFixture.ts';

const { getRootPathById } = vi.hoisted(() => ({
  getRootPathById: vi.fn(),
}));
vi.mock('../../src/backend/services/authorizationService.ts', () => ({ getRootPathById }));
const downloadService = await import('../../src/backend/services/downloadService.ts');

describe('downloadService', () => {
  let testDir;
  let req, res;
  const fixture = useStorageFixture('storage-download-', getRootPathById);

  beforeAll(async () => {
    testDir = fixture.directory;
    await fs.writeFile(path.join(testDir, 'dl.txt'), 'dl');
  });
  beforeEach(() => {
    req = { query: { rootPathId: 'testroot', path: 'dl.txt' }, authorizedRootPathId: 'testroot' };
    /** ダウンロードの応答を模擬し、ヘッダーと書き込まれたデータをテストに公開する。 */
    class MockRes extends Writable {
      chunks: Buffer[];
      status: ReturnType<typeof vi.fn>;
      json: ReturnType<typeof vi.fn>;
      setHeader: ReturnType<typeof vi.fn>;
      constructor() {
        super();
        this.chunks = [];
        this.status = vi.fn().mockReturnThis();
        this.json = vi.fn();
        this.setHeader = vi.fn();
      }
      /**
       * 応答の書き込み内容を保持し、ダウンロード結果の検証に使えるようにする。
       * @param chunk 書き込まれたデータ
       * @param encoding 書き込みデータのエンコーディング
       * @param callback 書き込み完了通知
       */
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
