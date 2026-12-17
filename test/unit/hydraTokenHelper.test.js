import { jest } from '@jest/globals';

const hydraHost = { headers: { host: 'localhost' } };
const redirect = { redirect_to: 'http://example.com' };
const user = { email: 'test@example.com' };

jest.unstable_mockModule('../../src/backend/authProviderConfig.js', () => ({
  getAuthProviderConfig: () => ({
    HYDRA_USERINFO_URL_INTERNAL: 'http://hydra:4444/userinfo',
    HYDRA_ADMIN_URL_INTERNAL: 'http://hydra:4445',
  }),
}));

const {
  getHydraUserInfo,
  acceptLoginChallenge,
  acceptConsentChallenge,
  rejectConsentChallenge,
  getConsentRequest,
} = await import('../../src/backend/util/hydraTokenHelper.js');

beforeEach(() => {
  jest.spyOn(globalThis, 'fetch');
});
afterEach(() => jest.restoreAllMocks());

const calls = [
  {
    name: 'ユーザー情報取得',
    call: () => getHydraUserInfo('dummy-token', hydraHost),
    result: { ...user, sub: 'user1' },
    failure: /ユーザー情報取得失敗/,
  },
  {
    name: 'ログインチャレンジ承認',
    call: () => acceptLoginChallenge(hydraHost, 'challenge', 'user'),
    result: redirect,
    failure: /ログインチャレンジ受け入れ失敗/,
  },
  {
    name: 'コンセントチャレンジ承認',
    call: () => acceptConsentChallenge(hydraHost, 'challenge', ['openid'], user),
    result: redirect,
    failure: /コンセントチャレンジ受け入れ失敗/,
  },
  {
    name: 'コンセントチャレンジ拒否',
    call: () => rejectConsentChallenge(hydraHost, 'challenge'),
    result: redirect,
    failure: /コンセントチャレンジ拒否失敗/,
  },
  {
    name: 'コンセント情報取得',
    call: () => getConsentRequest(hydraHost, 'challenge'),
    result: { subject: 'user1', requested_scope: ['openid'] },
    failure: /コンセントリクエスト取得失敗/,
  },
];

it.each(calls)('$name が成功した場合は JSON を返す', async ({ call, result }) => {
  globalThis.fetch.mockResolvedValueOnce({ ok: true, json: async () => result });
  await expect(call()).resolves.toEqual(result);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it.each(calls)('$name が失敗した場合は応答を解放してエラーを返す', async ({ call, failure }) => {
  const cancel = jest.fn().mockResolvedValue(undefined);
  globalThis.fetch.mockResolvedValueOnce({ ok: false, status: 400, body: { cancel } });
  await expect(call()).rejects.toThrow(failure);
  expect(cancel).toHaveBeenCalledTimes(1);
});
