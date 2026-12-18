import { expect as expectLocator } from 'playwright/test';
import { describe, expect } from 'vitest';
import { test } from './fixtures.ts';
import { waitForSidebarOrLogin } from './helpers/waitForSidebar.ts';
import { getBaseUrl } from './helpers/getBaseUrl.ts';
import { hydraLogin } from './helpers/hydraLogin.ts';

describe('ファイルエクスプローラUI', () => {
  const baseUrl = getBaseUrl();
  test('トップ画面が表示される', async ({ page }) => {
    await page.goto(baseUrl);
    // サイドバーやログインボタンの初期描画を待機
    await waitForSidebarOrLogin(page, { timeout: 15000 });
    await page.waitForSelector('header');
    await expectLocator(page.locator('header')).toHaveText(/ファイルエクスプローラ/);
    // ボタン数は環境や認証状態によって変わるため、最低1個存在することを確認する
    const btnCount = await page.locator('button').count();
    expect(btnCount).toBeGreaterThanOrEqual(1);
  });

  test('ファイル一覧テーブルが表示される', async ({ page }) => {
    await page.goto(baseUrl);
    // サイドバーやログインボタンの初期描画を待機
    await waitForSidebarOrLogin(page, { timeout: 15000 });
    await page.waitForSelector('header');


    // Hydraログインフローを共通ヘルパーで実行
    await hydraLogin(page, baseUrl);

    // テーブルが表示されることを確認
    await page.waitForSelector('table#file-table');
    await expectLocator(page.locator('table#file-table')).toBeVisible();
    await expectLocator(page.locator('th')).toContainText(['名前', '種類', 'サイズ', '更新日時', '操作']);
  });
});
