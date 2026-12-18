import assert from 'node:assert/strict';
import { vi } from 'vitest';

import fs from 'node:fs';
import { loadAppWithoutListening } from '../fixtures/loadAppWithoutListening.ts';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import oauth, { type oauth2tokenCallback } from 'oauth';
import request from 'supertest';

const exchangePrototype: {
  getOAuthAccessToken(code: string, params: { redirect_uri?: string }, callback: oauth2tokenCallback): void;
} = oauth.OAuth2.prototype;

const authDebugPath = '/audit/auth/debug';

const gitlabTokenPath = '/gitlab/token';

const endpoint = 'https://mock-oauth.example.invalid';
const clientSecret = 'dummy-client-secret-never-in-a-log';
const code = 'dummy-authorization-code-never-in-a-log';
const gitlabStart = '/audit/auth/gitlab';
const gitlabCallback = '/audit/auth/callback';
const tokens = {
  access_token: 'dummy-access-token-actual-value',
  refresh_token: 'dummy-refresh-token-actual-value',
  id_token: 'dummy-id-token-actual-value'
};
const credentials = { clientSecret, clientId: 'dummy', callbackUrl: 'http://localhost' + gitlabCallback };
const hydraCallback = '/audit/auth/hydra/callback';
const hydraFailure = '/audit/?error=hydra_auth';
const providerConfig = {
  gitlab: {
    enabled: true, GITLAB_URL: endpoint, GITLAB_URL_INTERNAL: endpoint,
    GITLAB_TOKEN_URL_INTERNAL: endpoint + gitlabTokenPath,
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
    HYDRA_CALLBACK_URL: 'http://localhost' + hydraCallback
  }
};
const logs = [];
let app;
let dir;
let restoreEnv;
let startupLogs;
let originalOutput;
const debugOutput: string[] = [];
const writeStderr = process.stderr.write;
const originalFetch = global.fetch;
const fetchCalls = [];
let nextFetchResponse;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-explorer-auth-logs-'));
  const config = path.join(dir, 'providers.json');
  fs.writeFileSync(config, JSON.stringify({ providers: { default: providerConfig } }));
  const overrides = {
    AUTHORIZATION_PROVIDER_CONFIG_PATH: config,
    AUTHORIZATION_CONFIG_PATH: path.resolve('conf/authorization-config.json'),
    WEB_ROOT_PATH: '/audit/',
    GITLAB_PUBLIC_URL: endpoint,
    DEBUG: 'express:*,express-session'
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
  process.stderr.write = (...args: [chunk: string | Uint8Array, ...rest: unknown[]]) => {
    debugOutput.push(String(args[0]));
    return Reflect.apply(writeStderr, process.stderr, args);
  };
  app = await loadAppWithoutListening();
  startupLogs = [...logs];
  expect(process.env.DEBUG).toBe('express:*,express-session,-express:router,-express:router:*,-express-session');
  const { authorizationConfig } = await import('../../src/backend/services/authorizationService.ts');
  authorizationConfig.authorization.defaultPermission = 'full';
  global.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, endpoint);
    fetchCalls.push([url, options]);
    if (parsed.pathname === '/hydra/token') return new Response(null, { status: 400 });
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
  fetchCalls.length = 0;
  nextFetchResponse = undefined;
});

afterEach(() => vi.restoreAllMocks());

afterAll(() => {
  process.stderr.write = writeStderr;
  Object.assign(console, originalOutput);
  global.fetch = originalFetch;
  restoreEnv?.();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  expect(debugOutput.join('')).toContain('express:application');
  expect(debugOutput.join('')).not.toMatch(/express:router|express-session/);
});

/**
 * 収集した認証ログにテスト用の秘匿値が含まれていないことを確認する。
 * @param lines 収集したログ行
 * @param values ログに含めてはいけない値の一覧
 */
function expectSecretsAbsent(lines, values) {
  const output = lines.join('\n');
  for (const value of values) {
    assert.ok(!output.includes(value), 'full dummy value appeared in captured output');
    assert.ok(!output.includes(value.slice(0, 10)), '10-character prefix appeared in captured output');
    assert.ok(!output.includes(value.slice(0, 20)), '20-character prefix appeared in captured output');
  }
}

/**
 * 保存した認証セッションで GitLab 用のアプリルートにアクセスする。
 * @param agent セッションを保持する Supertest エージェント
 * @param route テスト対象のアプリルート
 * @returns GitLab の認証用ルートに送る Supertest リクエスト
 */
function requestGitLab(agent, route) {
  return agent.get(route).set('Host', new URL(credentials.callbackUrl).host);
}

/**
 * GitLab の認証開始応答からコールバックに必要なテスト情報を取得する。
 * @param agent セッションを保持する Supertest エージェント
 * @returns GitLab 認証のコールバックに渡す state
 */
async function startGitLab(agent) {
  const start = await requestGitLab(agent, gitlabStart).expect(302);
  const authorization = new URL(start.headers.location);
  assert.equal(authorization.origin + authorization.pathname, endpoint + '/oauth/authorize');
  assert.equal(authorization.searchParams.get('response_type'), 'code');
  assert.equal(authorization.searchParams.get('client_id'), providerConfig.gitlab.GITLAB_CLIENT_ID);
  assert.equal(authorization.searchParams.get('redirect_uri'), providerConfig.gitlab.GITLAB_CALLBACK_URL);
  assert.equal(authorization.searchParams.get('scope'), 'read_user');
  const state = authorization.searchParams.get('state');
  assert.ok(state, 'GitLab authorization must include state');
  return state;
}

test('GitLab rejects missing or malformed state before exchanging a code', async () => {
  for (const state of [undefined, 'different-state', ['first', 'second']]) {
    const agent = request.agent(app);
    await requestGitLab(agent, gitlabStart).expect(302);
    nextFetchResponse = new Response(null, { status: 400 });
    const response = await requestGitLab(agent, gitlabCallback).query({ code, state });
    assert.equal(fetchCalls.length, 0, 'invalid state must not reach GitLab');
    assert.equal(response.status, 400);
    const debug = await agent.get(authDebugPath).expect(200);
    assert.equal(debug.body.isAuthenticated, false);
  }
});

test('GitLab binds state to the current login and browser session', async () => {
  const agent = request.agent(app);
  const otherAgent = request.agent(app);
  const oldState = await startGitLab(agent);
  const state = await startGitLab(agent);
  assert.notEqual(oldState, state);
  await startGitLab(otherAgent);
  await requestGitLab(otherAgent, gitlabCallback).query({ code, state }).expect(400);
  await requestGitLab(agent, gitlabCallback).query({ code, state: oldState }).expect(400);
  await requestGitLab(agent, gitlabCallback).set('Host', 'other.example.invalid').query({ code, state }).expect(400);
  assert.equal(fetchCalls.length, 0);
  await requestGitLab(agent, gitlabCallback).query({ code, state }).expect(302).expect('Location', '/audit/');
});

test('GitLab rejects expired state before exchanging a code', async () => {
  const agent = request.agent(app);
  const state = await startGitLab(agent);
  const future = Date.now() + 10 * 60 * 1000;
  vi.spyOn(Date, 'now').mockReturnValue(future);
  await requestGitLab(agent, gitlabCallback).query({ code, state }).expect(400);
  assert.equal(fetchCalls.length, 0);
});

test('GitLab login start rejects callback parameters without exchanging a code', async () => {
  const exchange = vi.spyOn(exchangePrototype, 'getOAuthAccessToken').mockImplementation((...args) => {
    args[2](new Error('unexpected token exchange'));
  });
  const response = await requestGitLab(request(app), gitlabStart).query({ code });
  assert.equal(exchange.mock.calls.length, 0);
  assert.equal(fetchCalls.length, 0);
  assert.equal(response.status, 400);
});

test('GitLab consumes state once even when callbacks arrive concurrently', async () => {
  const agent = request.agent(app);
  const state = await startGitLab(agent);
  const query = { code, state };
  const responses = await Promise.all([
    requestGitLab(agent, gitlabCallback).query(query),
    requestGitLab(agent, gitlabCallback).query(query)
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [302, 400]);
  await requestGitLab(agent, gitlabCallback).query(query).expect(400);
  assert.equal(fetchCalls.filter(([url]) => url.endsWith(gitlabTokenPath)).length, 1);
  const debug = await agent.get(authDebugPath).expect(200);
  assert.equal(debug.body.isAuthenticated, true);
});

test('GitLab masks credentials and retains a server-generated correlation ID', async () => {
  const agent = request.agent(app);
  const state = await startGitLab(agent);
  const response = await requestGitLab(agent, gitlabCallback)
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
  const tokenRequest = fetchCalls.find(([url]) => url.endsWith(gitlabTokenPath));
  const tokenBody = JSON.parse(tokenRequest[1].body);
  assert.equal(tokenBody.code, code);
  assert.equal(tokenBody.client_secret, clientSecret);
  assert.equal(tokenBody.redirect_uri, providerConfig.gitlab.GITLAB_CALLBACK_URL);
});

/**
 * Hydra の認証開始応答からコールバックに必要なテスト情報を取得する。
 * @param agent セッションを保持する Supertest エージェント
 * @returns Hydra 認証のコールバックに渡す state
 */
async function startHydra(agent) {
  const start = await agent.get('/audit/auth/hydra').expect(302);
  const authorization = new URL(start.headers.location);
  assert.equal(authorization.searchParams.get('redirect_uri'), providerConfig.hydra.HYDRA_CALLBACK_URL);
  const loginState = authorization.searchParams.get('state');
  assert.ok(loginState);
  return loginState;
}

test('the shared callback rejects Hydra and makes no upstream request', async () => {
  const agent = request.agent(app);
  const loginState = await startHydra(agent);
  const response = await agent.get(gitlabCallback).query({ code, state: loginState });
  assert.equal(fetchCalls.length, 0, 'the shared callback must not contact Hydra');
  assert.equal(response.status, 400);
});

test('Hydra rejects invalid state before token exchange', async () => {
  const exchange = vi.spyOn(exchangePrototype, 'getOAuthAccessToken').mockImplementation((...args) => {
    args[2](new Error('unexpected token exchange'));
  });
  for (const invalidState of [undefined, 'different-state', ['first', 'second']]) {
    const agent = request.agent(app);
    await startHydra(agent);
    await agent.get(hydraCallback).query({ code, state: invalidState }).expect(302).expect('Location', hydraFailure);
    const debug = await agent.get(authDebugPath).expect(200);
    assert.equal(debug.body.isAuthenticated, false);
  }
  const loginState = await startHydra(request.agent(app));
  await request.agent(app).get(hydraCallback).query({ code, state: loginState }).expect(302).expect('Location', hydraFailure);
  assert.equal(exchange.mock.calls.length, 0);
  assert.equal(fetchCalls.length, 0);
});

test('Hydra consumes state on successful login and keeps credentials out of logs', async () => {
  const exchange = vi.spyOn(exchangePrototype, 'getOAuthAccessToken').mockImplementation((_code, _params, done) => {
    done(null, tokens.access_token, tokens.refresh_token, tokens);
  });
  const agent = request.agent(app);
  const querySecret = 'qRoot-98f4e-permissions-query-dummy-secret';
  const loginState = await startHydra(agent);
  const query = { code, state: loginState };
  const login = await agent.get(hydraCallback).query(query).expect(302).expect('Location', '/audit/');
  await agent.get(hydraCallback).query(query).expect(302).expect('Location', hydraFailure);
  assert.equal(exchange.mock.calls.length, 1);
  const [exchangedCode, params] = exchange.mock.calls[0];
  assert.equal(exchangedCode, code);
  assert.equal(params.redirect_uri, providerConfig.hydra.HYDRA_CALLBACK_URL);
  await agent.get('/audit/api/permissions').query({ rootPathId: querySecret }).expect(200);
  await agent.get('/audit/api/rootpaths');
  const status = await agent.get('/audit/auth/status').expect(200);
  assert.equal(status.body.user.email, 'audit@example.invalid');
  const debug = await agent.get(authDebugPath).expect(200);
  assert.deepEqual(debug.body, { sessionExists: true, isAuthenticated: true });
  expectSecretsAbsent(logs, [code, loginState, querySecret, ...Object.values(tokens)]);
  assert.ok(!logs.join('\n').includes(login.headers['set-cookie'][0].split(';')[0]));
});

test('Hydra token endpoint errors leave the session unauthenticated and redact upstream data', async () => {
  const upstreamSecret = 'hydra-upstream-response-secret';
  vi.spyOn(exchangePrototype, 'getOAuthAccessToken').mockImplementation((_code, _params, done) => {
    done({ statusCode: 400, data: JSON.stringify({ error: 'invalid_grant', error_description: upstreamSecret }) });
  });
  const agent = request.agent(app);
  const loginState = await startHydra(agent);
  const response = await agent.get(hydraCallback).query({ code, state: loginState }).expect(500);
  expectSecretsAbsent([...logs, response.text], [code, loginState, upstreamSecret]);
  const debug = await agent.get(authDebugPath).expect(200);
  assert.equal(debug.body.isAuthenticated, false);
  assert.equal(fetchCalls.length, 0);
});

test('upstream failures, malformed JSON and URL query strings do not log raw data', async () => {
  const echoedSecret = 'upstream-response-contains-this-secret';
  const malformedSecret = 'malformed-json-contains-this-secret';
  const urlSecret = 'static-query-contains-this-secret';
  const agent = request.agent(app);
  const state = await startGitLab(agent);
  nextFetchResponse = new Response(echoedSecret, { status: 400 });
  await requestGitLab(agent, gitlabCallback).query({ code, state });
  await requestGitLab(agent, gitlabCallback).query({ code, state }).expect(400);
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
