import { expect } from 'playwright/test';

/**
 * Hydra認証フローを通過してログイン状態にするユーティリティ
 * @param {import('playwright').Page} page
 * @param {string} baseUrl
 */
export async function hydraLogin(page: import('playwright').Page, baseUrl: string /* options not used */) {
    await page.goto(baseUrl).catch(() => {
        throw new Error('Hydra認証の開始ページを開けませんでした');
    });

    // 可能ならログインボタンをクリックする（無ければフォールバック）
    try {
        const hydraLoginBtn = page.locator('#hydra-login-btn');
        await expect(hydraLoginBtn).toBeVisible();
        console.log('✅ Hydraログインボタン確認');

        if (await hydraLoginBtn.count() > 0) {
            await hydraLoginBtn.click();
        }
    } catch {
        console.warn('Hydraログインボタンをクリックできなかったため、認証完了を待機します');
    }

    // 認証完了を待つ（認証が完了するとログアウトボタンが表示される）
    const logoutBtn = page.locator('#logout-btn');
    await expect(logoutBtn).toBeVisible({ timeout: 5000 }).catch(() => {
        throw new Error('Hydra認証完了後にログアウトボタンが表示されませんでした');
    });
    console.log('✅ 認証完了後のホーム画面に到達');

}

export default hydraLogin;
