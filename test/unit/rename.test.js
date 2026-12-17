import request from 'supertest';
import express from 'express';
import renameRouter from '../../src/backend/routes/rename.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initializeAuthorization } from '../../src/backend/services/authorizationService.js';

const renameApi = '/api/rename';

describe(renameApi, () => {
  const app = express();
  app.use(express.json());
  app.use(renameApi, renameRouter);
  let testDir;
  let storage;

  beforeAll(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-rename-'));
    storage = path.join(testDir, 'files');
    await fs.mkdir(storage);
    const authorizationConfigPath = path.join(testDir, 'authorization.json');
    await fs.writeFile(authorizationConfigPath, JSON.stringify({
      rootPaths: [{ id: 'main', path: storage }],
      authorization: { rules: [] },
    }));
    globalThis.config = { authorizationConfigPath };
    initializeAuthorization();
  });
  afterAll(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it('正常系: ファイル名変更', async () => {
    await fs.writeFile(path.join(storage, 'foo.txt'), 'dummy');
    const res = await request(app)
      .post(renameApi)
      .send({ path: 'foo.txt', newName: 'bar.txt', rootPathId: 'main' });
    expect(res.status).toBe(200);
    expect(await fs.readFile(path.join(storage, 'bar.txt'), 'utf8')).toBe('dummy');
  });

  it.each([
    ['不正文字', 'bar.txt', 'a/b.txt', /不正な文字/],
    ['空文字', 'bar.txt', '', /空にできません/],
    ['保存領域の範囲外', '../foo.txt', 'baz.txt', /パストラバーサル/],
  ])('異常系: %s', async (_label, file, newName, error) => {
    const res = await request(app).post(renameApi).send({ path: file, newName, rootPathId: 'main' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(error);
  });

  it('異常系: 重複', async () => {
    await fs.writeFile(path.join(storage, 'baz.txt'), 'dummy2');
    await fs.writeFile(path.join(storage, 'bar.txt'), 'dummy3');
    const res = await request(app)
      .post(renameApi)
      .send({ path: 'bar.txt', newName: 'baz.txt', rootPathId: 'main' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/既に存在/);
  });
});
