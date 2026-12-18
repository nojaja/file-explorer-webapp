import { vi } from 'vitest';
import express from 'express';
import fs from 'fs/promises';
import path from 'path';
import request from 'supertest';
import listRouter from '../../src/backend/routes/list.ts';
import renameRouter from '../../src/backend/routes/rename.ts';
import { authorizationConfig, initializeAuthorization } from '../../src/backend/services/authorizationService.ts';

const selectedRootHeader = 'test-selected-root';
const mainUserEmail = 'main@example.test';
const editorEmail = 'editor@example.test';

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const email = req.get('test-user');
  if (email) req.user = { email };
  req.session = { selectedRootPathId: req.get(selectedRootHeader) } as typeof req.session;
  next();
});
app.use('/list', listRouter);
app.use('/rename', renameRouter);

const main = path.resolve('test-storage/main');
const secondary = path.resolve('test-storage/secondary');
const requestBody = { rootPathId: 'secondary', path: 'document.txt', newName: 'updated.txt' };

beforeEach(() => {
  global.authList = { noAuthRequired: false };
  global.config = { authorizationConfigPath: path.resolve('test/test-authorization-config.json') };
  initializeAuthorization();
  authorizationConfig.rootPaths = [
    { id: 'main', path: main, isDefault: true },
    { id: 'secondary', path: secondary }
  ];
  authorizationConfig.authorization = {
    defaultPermission: 'denied',
    permissions: {
      full: { canView: true },
      readonly: { canView: true },
      restricted: { canView: true, canRename: false },
      denied: { canView: false }
    },
    rules: [
      { email: mainUserEmail, rootPathPermissions: { main: 'full' } },
      { email: 'reader@example.test', rootPathPermissions: { main: 'full', secondary: 'readonly' } },
      { email: editorEmail, rootPathPermissions: { secondary: 'full' } },
      { email: 'restricted@example.test', rootPathPermissions: { main: 'full', secondary: 'restricted' } }
    ]
  };
  vi.spyOn(fs, 'realpath').mockImplementation(async target => String(target));
  vi.spyOn(fs, 'readdir').mockResolvedValue([]);
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  vi.spyOn(fs, 'lstat').mockRejectedValue(missing);
  vi.spyOn(fs, 'rename').mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

test.each([{}, { pattern: '/logs/*' }])('一覧取得はクエリの領域をセッションより優先して認可する (%j)', async query => {
  await request(app).get('/list').query({ ...query, rootPathId: 'secondary' })
    .set('test-user', mainUserEmail).set(selectedRootHeader, 'main').expect(403);
  expect(fs.realpath).not.toHaveBeenCalled();
  expect(fs.readdir).not.toHaveBeenCalled();
});

test('一覧取得はセッションまたは既定の領域を認可する', async () => {
  await request(app).get('/list').set('test-user', editorEmail).expect(403);
  expect(fs.readdir).not.toHaveBeenCalled();
  const selected = await request(app).get('/list').set('test-user', editorEmail)
    .set(selectedRootHeader, 'secondary').expect(200);
  expect(selected.body.rootPathId).toBe('secondary');
  const fallback = await request(app).get('/list').set('test-user', mainUserEmail).expect(200);
  expect(fallback.body.rootPathId).toBe('main');
});

test('未認証および不明な領域では一覧取得を実行しない', async () => {
  await request(app).get('/list').expect(401);
  await request(app).get('/list').query({ rootPathId: 'unknown' }).set('test-user', mainUserEmail).expect(400);
  expect(fs.readdir).not.toHaveBeenCalled();
});

test.each(['main', 'reader', 'restricted'])('対象領域で名称変更できない利用者を拒否する (%s)', async user => {
  await request(app).post('/rename').set('test-user', `${user}@example.test`).send(requestBody).expect(403);
  expect(fs.realpath).not.toHaveBeenCalled();
  expect(fs.rename).not.toHaveBeenCalled();
});

test('既定領域の権限がなくても対象領域で許可された名称変更を実行する', async () => {
  await request(app).post('/rename').set('test-user', editorEmail).send(requestBody).expect(200);
  expect(fs.rename).toHaveBeenCalledWith(path.join(secondary, 'document.txt'), path.join(secondary, 'updated.txt'));
});

test('full に明示した名称変更の拒否を優先する', async () => {
  authorizationConfig.authorization.permissions.full.canRename = false;
  await request(app).post('/rename').set('test-user', editorEmail).send(requestBody).expect(403);
  expect(fs.rename).not.toHaveBeenCalled();
});

test('保存領域自体と特殊な名前への変更を拒否する', async () => {
  const editor = editorEmail;
  await request(app).post('/rename').set('test-user', editor).send({ ...requestBody, path: '/' }).expect(400);
  await request(app).post('/rename').set('test-user', editor).send({ ...requestBody, newName: '..' }).expect(400);
  expect(fs.realpath).not.toHaveBeenCalled();
  expect(fs.rename).not.toHaveBeenCalled();
});

test('親または一覧対象の実パスが領域外の場合はファイル操作を実行しない', async () => {
  const editor = editorEmail;
  const linkedDirectory = path.join(secondary, 'linked-directory');
  vi.mocked(fs.realpath).mockImplementation(async target => target === linkedDirectory ? main : String(target));
  await request(app).get('/list').set('test-user', editor)
    .query({ rootPathId: 'secondary', path: 'linked-directory' }).expect(400);
  await request(app).post('/rename').set('test-user', editor)
    .send({ ...requestBody, path: 'linked-directory/document.txt' }).expect(400);
  expect(fs.readdir).not.toHaveBeenCalled();
  expect(fs.lstat).not.toHaveBeenCalled();
  expect(fs.rename).not.toHaveBeenCalled();
});

test('一覧内のリンクはリンク自身の情報を取得する', async () => {
  vi.mocked(fs.readdir).mockResolvedValue([{ name: 'link', isDirectory: () => false, isFile: () => false }] as unknown as Awaited<ReturnType<typeof fs.readdir>>);
  vi.mocked(fs.lstat).mockResolvedValue({ mtime: new Date('2025-01-01T00:00:00Z') } as Awaited<ReturnType<typeof fs.lstat>>);
  const stat = vi.spyOn(fs, 'stat').mockRejectedValue(new Error('link target'));
  const response = await request(app).get('/list').set('test-user', mainUserEmail).expect(200);
  expect(response.body.files).toHaveLength(1);
  expect(fs.lstat).toHaveBeenCalledWith(path.join(main, 'link'));
  expect(stat).not.toHaveBeenCalled();
});
