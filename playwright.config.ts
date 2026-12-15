import 'dotenv/config';
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results/browser',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: `http://127.0.0.1:${process.env['WEB_PORT'] ?? '15173'}`,
    browserName: 'chromium',
    actionTimeout: 15000,
    navigationTimeout: 30000,
    trace: 'off',
  },
  reporter: 'list',
});
