import express from 'express';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { vi } from 'vitest';
import request from 'supertest';
import { receiveUpload } from '../../src/backend/services/uploadStream.ts';

const uploadApi = '/api/upload';

const { getRootPathById, getUserPermissions } = vi.hoisted(() => ({
  getRootPathById: vi.fn(),
  getUserPermissions: vi.fn(),
}));
vi.mock('../../src/backend/services/authorizationService.ts', () => ({
  getRootPathById,
  getUserPermissions,
}));
const { default: uploadRouter } = await import('../../src/backend/routes/upload.ts');

const app = express();
app.use((req, res, next) => {
  if (req.get('X-Test-Login') === 'yes') req.user = { profile: { email: 'test@example.com' } };
  next();
});
app.use(uploadApi, uploadRouter);

let workspace;
let stagingRoot;
let storageRoot;

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'upload-test-'));
  stagingRoot = path.join(workspace, 'staging');
  storageRoot = path.join(workspace, 'storage');
  await Promise.all([fs.mkdir(stagingRoot), fs.mkdir(storageRoot)]);
  vi.spyOn(os, 'tmpdir').mockReturnValue(stagingRoot);
  getRootPathById.mockReturnValue(storageRoot);
  getUserPermissions.mockClear();
  getUserPermissions.mockReturnValue({ canUpload: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(workspace, { recursive: true, force: true });
});

/**
 * アップロードルートへの要求にテストの認証状態を付ける。
 * @returns 認証済みのアップロード要求
 */
function authenticatedUpload() {
  return request(app).post(uploadApi).set('X-Test-Login', 'yes');
}

/**
 * 非同期の後始末を確認するため、条件が成立するまで期限付きで待機する。
 * @param check 完了を判定する関数
 */
async function eventually(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await delay(20);
  }
  throw new Error('アップロード処理の状態が変化しませんでした');
}

test('ログインしていなければ multipart の解析前に 401 を返す', async () => {
  await request(app).post(uploadApi).set('Content-Type', 'multipart/form-data')
    .send('invalid form').expect(401, { error: '未認証です' });
  expect(getUserPermissions).not.toHaveBeenCalled();
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('ファイルが保存先 ID より先に届いても複数ファイルを保存する', async () => {
  await authenticatedUpload()
    .attach('files', Buffer.from('first'), 'a.txt')
    .attach('files', Buffer.from('second'), '資料.txt')
    .field('rootPathId', 'main').field('path', 'nested')
    .expect(200, { success: true, uploaded: ['a.txt', '資料.txt'] });
  expect(getUserPermissions).toHaveBeenCalledWith('test@example.com', 'main');
  expect(await fs.readFile(path.join(storageRoot, 'nested', 'a.txt'), 'utf8')).toBe('first');
  expect(await fs.readFile(path.join(storageRoot, 'nested', '資料.txt'), 'utf8')).toBe('second');
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('権限がなければ保存先に書き込まずに一時領域を片付ける', async () => {
  getUserPermissions.mockReturnValue({ canUpload: false });
  await authenticatedUpload().attach('files', Buffer.from('first'), 'a.txt')
    .field('rootPathId', 'main').field('path', 'denied').expect(403);
  expect(await fs.readdir(storageRoot)).toEqual([]);
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('フォームの項目が上限を超えた場合は 413 を返して一時領域を片付ける', async () => {
  await authenticatedUpload().attach('files', Buffer.from('first'), 'a.txt')
    .field('rootPathId', 'main').field('path', 'a'.repeat(8193)).expect(413);
  expect(await fs.readdir(storageRoot)).toEqual([]);
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('保存に失敗しても一時領域を片付ける', async () => {
  await fs.mkdir(path.join(storageRoot, 'a.txt'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await authenticatedUpload().attach('files', Buffer.from('first'), 'a.txt')
    .field('rootPathId', 'main').expect(500);
  expect(log).toHaveBeenCalled();
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('異なるファイルシステムにもコピー完了後に保存する', async () => {
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementationOnce(async () => {
    throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' });
  }).mockImplementation(rename);
  await authenticatedUpload().attach('files', Buffer.from('content'), 'a.txt')
    .field('rootPathId', 'main').expect(200, { success: true, uploaded: ['a.txt'] });
  expect(await fs.readFile(path.join(storageRoot, 'a.txt'), 'utf8')).toBe('content');
  expect(await fs.readdir(storageRoot)).toEqual(['a.txt']);
  expect(await fs.readdir(stagingRoot)).toEqual([]);
});

test('Content-Length がない場合も実際に受信したバイト数を制限する', async () => {
  const incoming = Object.assign(new PassThrough(), {
    headers: { 'content-type': 'multipart/form-data; boundary=test-boundary' },
  });
  const part = '--test-boundary\r\nContent-Disposition: form-data; name="rootPathId"\r\n\r\nmain\r\n';
  const pending = receiveUpload(incoming, stagingRoot, new AbortController(), Buffer.byteLength(part));
  incoming.write(part);
  incoming.end('--test-boundary--\r\n');
  await expect(pending).rejects.toMatchObject({ status: 413 });
});

test('受信中に一時ファイルへ書き込み、通信切断時に削除する', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  const upload = http.request({
    host: '127.0.0.1', port: address.port, path: uploadApi, method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=test-boundary', 'X-Test-Login': 'yes' }
  });
  upload.on('error', () => {});
  try {
    upload.write('--test-boundary\r\nContent-Disposition: form-data; name="files"; filename="a.txt"\r\n\r\n');
    upload.write('streamed data');
    await eventually(async () => {
      const [directory] = await fs.readdir(stagingRoot);
      if (!directory) return false;
      const [file] = await fs.readdir(path.join(stagingRoot, directory));
      return file && (await fs.stat(path.join(stagingRoot, directory, file))).size > 0;
    });
    expect(await fs.readdir(storageRoot)).toEqual([]);
    upload.destroy();
    await eventually(async () => (await fs.readdir(stagingRoot)).length === 0);
    expect(getUserPermissions).not.toHaveBeenCalled();
  } finally {
    upload.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});
