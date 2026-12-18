import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import listRouter from '../../src/backend/routes/list.ts';
import { authorizationConfig, initializeAuthorization } from '../../src/backend/services/authorizationService.ts';

const app = express();
app.use('/list', listRouter);
let workspace: string;

beforeAll(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'file-find-'));
  const root = path.join(workspace, 'root');
  const outside = path.join(workspace, 'outside');
  initializeAuthorization();
  authorizationConfig.rootPaths = [{ id: 'find', path: root, isDefault: true }];
  for (const folder of ['2025-old', '2026-a', '2026-b']) {
    const directory = path.join(root, 'var/log', folder);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'access.log'), '');
    await fs.writeFile(path.join(directory, 'access.txt'), '');
  }
  const recursive = path.join(root, 'var/recursive');
  for (const directory of [
    'recursive/Foo', 'recursive/nested/deep/Foo', 'recursive/nested/deep/foo-cache',
    'recursive/nested/myfoodir', 'patterns/top/foo/foo/deep',
  ]) {
    await fs.mkdir(path.join(root, 'var', directory), { recursive: true });
  }
  for (const name of [
    'recursive/Foo.txt', 'recursive/root.log', 'recursive/root-footxt', 'recursive/nested/Foo',
    'recursive/nested/Foo.txt', 'recursive/nested/filefootxt', 'recursive/nested/deep/deep.log',
    'patterns/bar', 'patterns/top/foo/bar', 'patterns/top/foo/foo/deep/bar',
  ]) {
    await fs.writeFile(path.join(root, 'var', name), '');
  }
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'access.log'), '');
  await fs.symlink(outside, path.join(root, 'var/log/2026-link'), 'junction');
  await fs.symlink(outside, path.join(recursive, 'outside-link'), 'junction');
});

afterAll(async () => {
  if (workspace) await fs.rm(workspace, { recursive: true, force: true });
});

test.each([
  ['/var/log/*/access.log', ['2025-old', '2026-a', '2026-b']],
  ['/var/log/2026*/*.log', ['2026-a', '2026-b']],
  ['/var/log/2*6*/access*.log', ['2026-a', '2026-b']],
  ['/var/log/*/*.missing', []],
])('検索起点からの表示名と保存領域からの操作パスを返す (%s)', async (pattern, folders) => {
  const { body } = await request(app).get('/list').query({ rootPathId: 'find', pattern }).expect(200);
  expect(body.path).toBe('var/log');
  expect(body.files.map(({ name, path }) => [name, path])).toEqual(
    folders.map(folder => [folder + '/access.log', 'var/log/' + folder + '/access.log']),
  );
});

test('固定部分に領域外へのリンクがある場合も走査しない', async () => {
  const { body } = await request(app).get('/list').query({ pattern: '/var/log/2026-link/*' }).expect(400);
  expect(body.error).toEqual(expect.any(String));
});

test.each([
  ['**/Foo.txt', ['Foo.txt', 'nested/Foo.txt']],
  ['**/*foo*txt', ['nested/filefootxt', 'root-footxt']],
  ['**/Foo/', ['Foo', 'nested/deep/Foo']],
  ['**/*foo*/', ['nested/deep/foo-cache', 'nested/myfoodir']],
  ['**/*.log', ['nested/deep/deep.log', 'root.log']],
])('再帰検索は表示名と操作パスを返す (%s)', async (suffix, names) => {
  const base = 'var/recursive';
  const pattern = '/' + base + '/' + suffix;
  const { body } = await request(app).get('/list').query({ pattern }).expect(200);
  expect(body.path).toBe(base);
  expect(body.files.map(file => [file.name, file.path])).toEqual(names.map(name => [name, base + '/' + name]));
});

test.each([
  ['**/foo/**/bar', ['top/foo/bar', 'top/foo/foo/deep/bar']],
  ['**/**/bar', ['bar', 'top/foo/bar', 'top/foo/foo/deep/bar']],
  ['**/', ['top', 'top/foo', 'top/foo/foo', 'top/foo/foo/deep']],
])('複数の階層に一致しても同じ項目は1回だけ返す (%s)', async (suffix, names) => {
  const { body } = await request(app).get('/list').query({ pattern: '/var/patterns/' + suffix }).expect(200);
  expect(body.files.map(file => file.name)).toEqual(names);
});

test('通常一覧のフォルダを開くときも検索と同じ区切りのパスを返す', async () => {
  const { body } = await request(app).get('/list').query({ path: 'var/log' }).expect(200);
  expect(body.files.find(file => file.name === '2026-a').path).toBe('var/log/2026-a');
});

test.each([
  { pattern: '/var/log/*/../*.log' },
  { pattern: '/var/recursive/**/../*.log' },
  { pattern: '/var/recursive/**/Foo//' },
  { pattern: '/var/log/./*' },
  { pattern: '/var/log\\*' },
  { pattern: 'C:/var/log/*' },
  { pattern: '//var/log/*' },
  { pattern: '/var/log/\0*' },
  { pattern: '/var/log/*', path: 'var/log' },
  { pattern: ['/var/log/*', '/var/*'] },
])('不正な検索要求を拒否する (%j)', async query => {
  await request(app).get('/list').query(query).expect(400);
});
