import { getBaseUrl } from './e2e/helpers/getBaseUrl.ts';
// Node.js 18の組み込みfetch APIを使用

describe('Hydra認証フロー', () => {
  const base = getBaseUrl().replace(/\/$/, '');

  test('ログイン画面が表示される', async () => {
    const res = await fetch(`${base}/login?login_challenge=test_challenge`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('ユーザー名');
    expect(html).toContain('ログイン');
  });

  test('不正なリクエストで400が返る', async () => {
    const res = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'login_challenge=&username='
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('不正なリクエスト');
  });
});
