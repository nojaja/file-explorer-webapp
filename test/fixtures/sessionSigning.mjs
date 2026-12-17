import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Server } from 'node:http';
import session from 'express-session';
import request from 'supertest';

const previousCookie = readFileSync(0, 'utf8');
console.log = console.error;

let app;
const listen = Server.prototype.listen;
Server.prototype.listen = function () {
  app = this.listeners('request')[0];
  return this;
};
try {
  await import('../../src/backend/index.js');
} finally {
  Server.prototype.listen = listen;
}

// 署名が有効な Cookie だけがセッションストアの検索に進む。
let sessionLookups = 0;
const get = session.MemoryStore.prototype.get;
session.MemoryStore.prototype.get = function (...args) {
  sessionLookups += 1;
  return get.apply(this, args);
};

const firstRequest = request(app).get('/auth/debug');
if (previousCookie) firstRequest.set('Cookie', previousCookie);
const response = await firstRequest.expect(200);
assert.equal(sessionLookups, 0, '再起動前の Cookie は署名検証で拒否される');

const cookie = response.headers['set-cookie'][0].split(';')[0];
const nextResponse = await request(app).get('/auth/debug').set('Cookie', cookie).expect(200);
assert.equal(sessionLookups, 1, '同じ起動中の Cookie は署名検証に成功する');
assert.ok(nextResponse.headers['set-cookie'][0].startsWith(`${cookie};`), '同じセッションが継続する');
process.stdout.write(cookie);
