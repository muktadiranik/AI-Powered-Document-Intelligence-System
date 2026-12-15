import 'dotenv/config';
import { test, expect } from '@playwright/test';
import { loadConfig } from '@docintel/business';
import { testToken } from '../../scripts/test-helpers.js';
test('browser connects to Express, completes a durable worker check, and clears session data', async ({
  page,
}) => {
  await page.goto('/activity');
  await expect(page.getByText('API ready', { exact: true })).toBeVisible({ timeout: 30000 });
  await page
    .getByLabel('Access token', { exact: true })
    .fill(await testToken(loadConfig(), 'reviewer'));
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Activity & history' })).toBeVisible();
  await page.getByRole('button', { name: 'Run infrastructure check' }).click();
  await expect(
    page.getByText('Worker and infrastructure connections verified.', { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByLabel('Access token', { exact: true })).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Activity & history' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/foundation.png', fullPage: true });
});
