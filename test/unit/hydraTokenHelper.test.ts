import { vi } from 'vitest';

const hydraHost = { headers: { host: 'localhost' } };
const redirect = { redirect_to: 'http://example.com' };
const user = { email: 'test@example.com' };

vi.mock('../../src/backend/authProviderConfig.ts', () => ({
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
} = await import('../../src/backend/util/hydraTokenHelper.ts');

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch');
});
afterEach(() => vi.restoreAllMocks());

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
  vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(result));
  await expect(call()).resolves.toEqual(result);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it.each(calls)('$name が失敗した場合は応答を解放してエラーを返す', async ({ call, failure }) => {
  const cancel = vi.fn().mockResolvedValue(undefined);
  const response = new Response(new ReadableStream({ cancel }), { status: 400 });
  vi.mocked(globalThis.fetch).mockResolvedValueOnce(response);
  await expect(call()).rejects.toThrow(failure);
  expect(cancel).toHaveBeenCalledTimes(1);
});
