import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  reporter: 'list',
  use: {
    // Playwright's own Chromium by default (npx playwright install chromium); SC_TEST_BROWSER=msedge (or chrome) uses that installed browser.
    channel: ['msedge', 'chrome'].includes(process.env.SC_TEST_BROWSER) ? process.env.SC_TEST_BROWSER : undefined,
    viewport: { width: 1500, height: 1050 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
});
