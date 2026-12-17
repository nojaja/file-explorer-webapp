/** @jest-environment node */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const knownRoot = { id: 'work', path: '/work' };
const currentUser = { email: 'reader@example.test' };
const listAccessible = jest.fn();
const authorize = (_req, _res, next) => next();

jest.unstable_mockModule('../../src/backend/middlewares/authMiddleware.js', () => ({ authMiddleware: authorize }));
jest.unstable_mockModule('../../src/backend/services/authorizationService.js', () => ({
  getUserAccessibleRootPaths: listAccessible,
  getDefaultRootPath: () => knownRoot,
}));

const { default: router } = await import('../../src/backend/routes/rootpaths.js');
const app = express();
let session;
app.use(express.json(), (req, _res, next) => {
  if (req.get('X-Test-User')) req.user = currentUser;
  session = {};
  req.session = session;
  next();
});
app.use(router);

const authorized = (method, path) => request(app)[method](path).set('X-Test-User', 'yes');

beforeEach(() => {
  listAccessible.mockReset().mockResolvedValue([knownRoot]);
});

it('一覧は利用者が参照できる保存領域と既定値を返す', async () => {
  const response = await authorized('get', '/').expect(200);
  expect(response.body).toEqual({ rootPaths: [knownRoot], defaultRootPath: knownRoot, userEmail: currentUser.email });
  expect(listAccessible).toHaveBeenCalledWith(currentUser.email);
});

it('保存領域の詳細を返す', async () => {
  const response = await authorized('get', '/work').expect(200);
  expect(response.body.rootPath).toEqual(knownRoot);
});

it('選択できる保存領域を返す', async () => {
  const response = await authorized('post', '/select').send({ rootPathId: knownRoot.id }).expect(200);
  expect(response.body).toMatchObject({ success: true, selectedRootPath: knownRoot });
  expect(session.selectedRootPathId).toBe(knownRoot.id);
});

it.each([
  ['get', '/missing', {}],
  ['post', '/select', { rootPathId: 'missing' }],
])('許可された一覧にない保存領域を拒否する (%s %s)', async (method, path, payload) => {
  const response = await authorized(method, path).send(payload).expect(403);
  expect(response.body.code).toBe('ROOTPATH_ACCESS_DENIED');
});

it.each([['get', '/'], ['get', '/work'], ['post', '/select']])(
  '利用者情報のないリクエストを拒否する (%s %s)', async (method, path) => {
    await request(app)[method](path).send({}).expect(401);
    expect(listAccessible).not.toHaveBeenCalled();
  },
);

it('選択には保存領域 ID を要求する', async () => {
  await authorized('post', '/select').send({}).expect(400);
  expect(listAccessible).not.toHaveBeenCalled();
});

it.each([['get', '/'], ['get', '/work'], ['post', '/select']])(
  '一覧を取得できない場合はエラーを返す (%s %s)', async (method, path) => {
    listAccessible.mockRejectedValueOnce(new Error('一覧取得に失敗'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await authorized(method, path).send({ rootPathId: knownRoot.id }).expect(500);
    } finally {
      log.mockRestore();
    }
  },
);
