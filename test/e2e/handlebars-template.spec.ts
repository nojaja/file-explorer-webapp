import { describe, expect } from 'vitest';
import { test } from './fixtures.ts';

describe('Handlebarsテンプレート動作確認', () => {
  test('テンプレートファイルがすべて取得可能であること', async ({ page }) => {
    const templateFiles = [
      'auth-status.tmp',
      'breadcrumb.tmp',
      'error.tmp',
      'file-row.tmp',
      'main.tmp',
      'root-path-list.tmp',
      'sidebar.tmp'
    ];

    for (const file of templateFiles) {
      const response = await page.request.get(`assets/${file}`);
      expect(response.status()).toBe(200);
      const content = await response.text();
      expect(content.length).toBeGreaterThan(0);
    }
  });
});
