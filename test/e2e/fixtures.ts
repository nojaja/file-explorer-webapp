import { chromium, devices, firefox, webkit } from 'playwright';
import { inject, test as base } from 'vitest';
import { getBaseUrl } from './helpers/getBaseUrl.ts';

const browsers = { chromium, firefox, webkit };
const desktop = { chromium: 'Desktop Chrome', firefox: 'Desktop Firefox', webkit: 'Desktop Safari' };

declare module 'vitest' {
  interface ProvidedContext {
    browserName: keyof typeof browsers;
  }
}

export const test = base
  .extend('browserName', { scope: 'file' }, () => inject('browserName'))
  .extend('browser', { scope: 'file' }, async ({ browserName }, { onCleanup }) => {
    const browser = await browsers[browserName].launch();
    onCleanup(() => browser.close());
    return browser;
  })
  .extend('page', async ({ browser, browserName }, { onCleanup }) => {
    const context = await browser.newContext({
      ...devices[desktop[browserName]],
      baseURL: getBaseUrl(),
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    });
    onCleanup(() => context.close());
    return context.newPage();
  });
