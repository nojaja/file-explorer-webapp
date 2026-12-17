import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

import fs from 'node:fs';
import { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import request from 'supertest';

const endpoint = 'https://mock-oauth.example.invalid';
const clientSecret = 'dummy-client-secret-never-in-a-log';
const code = 'dummy-authorization-code-never-in-a-log';
const state = 'dummy-oauth-state-never-in-a-log';
const tokens = {
  access_token: 'dummy-access-token-actual-value',
  refresh_token: 'dummy-refresh-token-actual-value',
  id_token: 'dummy-id-token-actual-value'
};
const credentials = { clientSecret, clientId: 'dummy', callbackUrl: 'http://localhost/audit/auth/callback' };
const providerConfig = {
  gitlab: {
    enabled: true, GITLAB_URL: endpoint, GITLAB_URL_INTERNAL: endpoint,
    GITLAB_TOKEN_URL_INTERNAL: endpoint + '/gitlab/token',
    GITLAB_USERINFO_URL_INTERNAL: endpoint + '/gitlab/userinfo',
    GITLAB_CLIENT_ID: credentials.clientId, GITLAB_CLIENT_SECRET: credentials.clientSecret,
    GITLAB_CALLBACK_URL: credentials.callbackUrl
  },
  hydra: {
    enabled: true,
    HYDRA_AUTH_URL_INTERNAL: 'https://internal-hydra.example.invalid',
    HYDRA_AUTH_URL: 'https://public-hydra.example.invalid',
    HYDRA_TOKEN_URL_INTERNAL: endpoint + '/hydra/token',
    HYDRA_USERINFO_URL_INTERNAL: endpoint + '/hydra/userinfo',
    HYDRA_CLIENT_ID: credentials.clientId, HYDRA_CLIENT_SECRET: credentials.clientSecret,
    HYDRA_CALLBACK_URL: credentials.callbackUrl
  }
};
const logs = [];
let app;
let dir;
let restoreEnv;
let startupLogs;
let originalOutput;
const originalFetch = global.fetch;
const fetchCalls = [];
let nextFetchResponse;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-explorer-auth-logs-'));
  const config = path.join(dir, 'providers.json');
  fs.writeFileSync(config, JSON.stringify({ providers: { default: providerConfig } }));
  const overrides = {
    AUTHORIZATION_PROVIDER_CONFIG_PATH: config,
    AUTHORIZATION_CONFIG_PATH: path.resolve('conf/authorization-config.json'),
    WEB_ROOT_PATH: '/audit/',
    GITLAB_PUBLIC_URL: endpoint
  };
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  restoreEnv = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  Object.assign(process.env, overrides);
  const levels = ['log', 'warn', 'error'];
  originalOutput = Object.fromEntries(levels.map(level => [level, console[level]]));
  for (const level of levels) console[level] = (...args) => logs.push(format(...args));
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
  startupLogs = [...logs];
  const { authorizationConfig } = await import('../../src/backend/services/authorizationService.js');
  authorizationConfig.authorization.defaultPermission = 'full';
  global.fetch = async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, endpoint);
    fetchCalls.push([url, options]);
    if (nextFetchResponse) {
      const response = nextFetchResponse;
      nextFetchResponse = undefined;
      return response;
    }
    return Response.json(parsed.pathname.endsWith('/token')
      ? { ...tokens, nested: { credential: 'dummy-unknown-field' } }
      : { email: 'audit@example.invalid', name: 'Audit' });
  };
});

beforeEach(() => {
  logs.length = 0;
});

after(() => {
  Object.assign(console, originalOutput);
  global.fetch = originalFetch;
  restoreEnv?.();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function expectSecretsAbsent(lines, values) {
  const output = lines.join('\n');
  for (const value of values) {
    assert.ok(!output.includes(value), 'full dummy value appeared in captured output');
    assert.ok(!output.includes(value.slice(0, 10)), '10-character prefix appeared in captured output');
    assert.ok(!output.includes(value.slice(0, 20)), '20-character prefix appeared in captured output');
  }
}

test('GitLab masks credentials and retains a server-generated correlation ID', async () => {
  const agent = request.agent(app);
  await agent.get('/audit/auth/gitlab').expect(302);
  const response = await agent.get('/audit/auth/callback')
    .query({ code, state })
    .set('X-Request-Id', 'forged-request-id')
    .expect(302);
  expectSecretsAbsent([...startupLogs, ...logs], [clientSecret, code, state, ...Object.values(tokens), 'dummy-unknown-field']);
  const event = logs.map(line => {
    try { return JSON.parse(line); } catch { return {}; }
  }).find(record => record.event === 'oauth.token_exchange.succeeded');
  assert.deepEqual(event, {
    event: 'oauth.token_exchange.succeeded', provider: 'gitlab', status: 200, requestId: response.headers['x-request-id'],
    access_token: '*****', refresh_token: '*****', id_token: '*****'
  });
  assert.match(event.requestId, /^[a-f0-9-]{36}$/);
  const tokenRequest = fetchCalls.find(([url]) => url.endsWith('/gitlab/token'));
  const tokenBody = JSON.parse(tokenRequest[1].body);
  assert.equal(tokenBody.code, code);
  assert.equal(tokenBody.client_secret, clientSecret);
});

test('Hydra tokens and the session cookie stay out of permissions, rootpaths and debug output', async () => {
  const agent = request.agent(app);
  const querySecret = 'qRoot-98f4e-permissions-query-dummy-secret';
  const login = await agent.get('/audit/auth/callback').query({ code, state }).expect(302);
  await agent.get('/audit/api/permissions').query({ rootPathId: querySecret }).expect(200);
  await agent.get('/audit/api/rootpaths');
  const debug = await agent.get('/audit/auth/debug').expect(200);
  assert.deepEqual(debug.body, { sessionExists: true, isAuthenticated: true });
  expectSecretsAbsent(logs, [code, state, querySecret, ...Object.values(tokens)]);
  assert.ok(!logs.join('\n').includes(login.headers['set-cookie'][0].split(';')[0]));
});

test('upstream failures, malformed JSON and URL query strings do not log raw data', async () => {
  const echoedSecret = 'upstream-response-contains-this-secret';
  const malformedSecret = 'malformed-json-contains-this-secret';
  const urlSecret = 'static-query-contains-this-secret';
  nextFetchResponse = new Response(echoedSecret, { status: 400 });
  await request(app).get('/audit/auth/callback').query({ code, state });
  await request(app).post('/audit/api/rename').type('json')
    .send(`{"access_token":"${malformedSecret}"`).expect(500);
  await request(app).get(`/audit/styles/base.css?redirect=${providerConfig.hydra.HYDRA_AUTH_URL_INTERNAL}&access_token=${urlSecret}`)
    .expect(200).expect('Content-Type', /text\/css/);
  expectSecretsAbsent(logs, [echoedSecret, malformedSecret, urlSecret]);
  const output = logs.join('\n');
  assert.ok(output.includes('"event":"oauth.token_exchange.rejected"'));
  assert.ok(output.includes('"status":400'));
  assert.ok(output.includes('"reason":"invalid_request_body"'));
  assert.ok(output.includes('"event":"oauth.request_url.rewritten"'));
});
