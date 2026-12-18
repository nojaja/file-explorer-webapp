/**
 * ブラウザの認証セッションでマルチパートのアップロード要求を送る。
 * @param page 対象ページ
 * @param upload アップロード先とファイルの設定
 * @param upload.url URL の文字列
 * @param upload.rootPathId 保存領域 ID
 * @param upload.path 保存領域からの相対パス
 * @param upload.fileName アップロードするファイル名
 * @param upload.fileContent アップロードするファイルの本文
 * @returns アップロードの HTTP 状態と本文。通信失敗時はエラー情報
 */
export async function uploadFileInPage(page, { url, rootPathId, path, fileName, fileContent = 'Playwright upload test content' }) {
    // page.evaluate で使うシリアライズ可能な関数を構築して実行
    const payload = { url, rootPathId, path, fileName, fileContent };
    return await page.evaluate(async ({ url, rootPathId, path, fileName, fileContent }) => {
        try {
            const file = new File([fileContent], fileName, { type: 'text/plain' });
            const formData = new FormData();
            // サーバ側は 'files' または 'file' どちらでも受け取る可能性があるため 'files' を使用
            formData.append('files', file, fileName);
            formData.append('rootPathId', rootPathId);
            formData.append('path', `${path}`);
            const resp = await fetch(url, {
                method: 'POST',
                body: formData,
                credentials: 'same-origin'
            });
            const status = resp.status;
            const text = await resp.text();
            return { status, text };
        } catch (err) {
            return { error: String(err) };
        }
    }, payload);
}
