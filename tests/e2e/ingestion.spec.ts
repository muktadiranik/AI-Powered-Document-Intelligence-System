import 'dotenv/config';
import { test, expect } from '@playwright/test';
import { loadConfig } from '@docintel/business';
import { testToken } from '../../scripts/test-helpers.js';
test('mixed upload progresses to real results while corrupt input fails independently', async ({
  page,
}) => {
  await page.goto('/upload');
  await page
    .getByLabel('Access token', { exact: true })
    .fill(await testToken(loadConfig(), 'reviewer'));
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page
    .getByLabel('Select multiple files')
    .setInputFiles(['tests/fixtures/digital-invoice.pdf', 'tests/fixtures/corrupted.pdf']);
  await page.getByRole('button', { name: 'Upload selected files', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Batch outcomes', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'digital-invoice.pdf', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Source preview' })).toContainText('INV-0001', {
    timeout: 60000,
  });
  await expect(page.getByRole('heading', { name: 'No saved invoice observations' })).toBeVisible();
  await page.goBack();
  await page.getByRole('link', { name: 'corrupted.pdf', exact: true }).click();
  await page.getByRole('link', { name: 'Processing details', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Run 1 · failed', exact: true })).toBeVisible({
    timeout: 60000,
  });
  await expect(
    page.getByRole('button', { name: 'Retry failed units', exact: true }),
  ).toBeDisabled();
  await page
    .getByLabel('Reason for cancellation or reprocessing')
    .fill('Controlled corrupt source retry');
  await expect(page.getByRole('button', { name: 'Retry failed units', exact: true })).toBeEnabled();
  await page.screenshot({ path: 'test-results/ingestion.png', fullPage: true });
});
