import { vi } from 'vitest';
import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { authorizationConfig, initializeAuthorization } from '../../src/backend/services/authorizationService.ts';

const { deleteFile, deleteFiles, downloadFile, downloadFolderZip } = vi.hoisted(() => ({
  deleteFile: vi.fn(),
  deleteFiles: vi.fn(),
  downloadFile: vi.fn(),
  downloadFolderZip: vi.fn(),
}));
vi.mock('../../src/backend/services/deleteService.ts', () => ({ deleteFile, deleteFiles }));
vi.mock('../../src/backend/services/downloadService.ts', () => ({ downloadFile, downloadFolderZip }));
const { default: deleteRouter } = await import('../../src/backend/routes/delete.ts');
const { default: downloadRouter } = await import('../../src/backend/routes/download.ts');

const email = 'storage-user@example.test';
const operations = [
  ['get', '/api/download/file', 'downloadOnly', downloadFile],
  ['get', '/api/download/folder', 'downloadOnly', downloadFolderZip],
  ['delete', '/api/delete/file', 'deleteOnly', deleteFile],
  ['post', '/api/delete/batch', 'deleteOnly', deleteFiles]
] as const;

let fixtureDir;
let configPath;
let app;
let session;

beforeAll(async () => {
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-action-auth-'));
  configPath = path.join(fixtureDir, 'authorization.json');
  await fs.writeFile(configPath, JSON.stringify({
    rootPaths: [
      { id: 'default', path: path.join(fixtureDir, 'default'), isDefault: true },
      { id: 'target', path: path.join(fixtureDir, 'target') },
      { id: '', path: path.join(fixtureDir, 'invalid') }
    ],
    authorization: {
      defaultPermission: 'denied',
      permissions: {
        full: { canDownload: true, canDelete: true },
        downloadOnly: { canDownload: true, canDelete: false },
        deleteOnly: { canDownload: false, canDelete: true },
        denied: { canDownload: false, canDelete: false }
      },
      rules: [{ email, rootPathPermissions: {} }]
    }
  }));
  global.config = { authorizationConfigPath: configPath };
  initializeAuthorization();

  app = express();
  app.use((req, res, next) => {
    req.session = session;
    next();
  });
  app.use('/api/delete', deleteRouter);
  app.use('/api/download', downloadRouter);
});

afterAll(async () => {
  await fs.unlink(configPath);
  await fs.rmdir(fixtureDir);
});

beforeEach(() => {
  global.authList = { noAuthRequired: false };
  session = { isAuthenticated: true, user: { email } };
  setPermissions('full', 'denied');
  for (const [, , , handler] of operations) {
    handler.mockReset().mockImplementation((req, res) => {
      res.json({ rootPathId: req.authorizedRootPathId });
    });
  }
});

/**
 * 既定および対象保存領域のテスト権限を設定し、操作の許可範囲を切り替える。
 * @param defaultPermission 既定の保存領域の権限
 * @param targetPermission 操作対象の保存領域の権限
 */
function setPermissions(defaultPermission, targetPermission) {
  authorizationConfig.authorization.rules[0].rootPathPermissions = {
    default: defaultPermission,
    target: targetPermission
  };
}

describe.each(operations)('%s %s', (method, url, allowedPermission, handler) => {
  const call = (query = {}) => request(app)[method](url).query({ path: 'item', ...query });

  it('対象領域の権限がなければファイル操作を呼ばない', async () => {
    const res = await call({ rootPathId: 'target' });
    expect(res.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('クエリの対象領域に操作権限があれば認可済み ID を渡す', async () => {
    setPermissions('denied', allowedPermission);
    session.selectedRootPathId = 'default';
    const res = await call({ rootPathId: 'target' });
    expect(res.status).toBe(200);
    expect(res.body.rootPathId).toBe('target');
  });

  it('セッションで選択した領域の操作権限を毎回確認する', async () => {
    session.selectedRootPathId = 'target';
    setPermissions('full', allowedPermission);
    const allowed = await call();
    expect(allowed.status).toBe(200);
    expect(allowed.body.rootPathId).toBe('target');

    setPermissions('full', 'denied');
    handler.mockClear();
    expect((await call()).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('領域指定を省略した場合は既定領域を認可する', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.body.rootPathId).toBe('default');
  });

  it.each([[''], ['unknown'], [['default', 'target']]])('無効な領域 ID %j を拒否する', async (rootPathId) => {
    expect((await call({ rootPathId })).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('未認証の場合は拒否する', async () => {
    session = {};
    expect((await call()).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('認証不要モードでも有効な領域 ID を操作に渡す', async () => {
    global.authList.noAuthRequired = true;
    session = {};
    const res = await call({ rootPathId: 'target' });
    expect(res.status).toBe(200);
    expect(res.body.rootPathId).toBe('target');
  });
});

it.each([
  ['{', 400],
  [JSON.stringify({ paths: ['x'.repeat(2 * 1024 * 1024)] }), 413]
])('一括削除の不正なJSONまたは容量超過を拒否する', async (body, status) => {
  const res = await request(app).post('/api/delete/batch').type('json').send(body);
  expect(res.status).toBe(status);
  expect(deleteFiles).not.toHaveBeenCalled();
});
