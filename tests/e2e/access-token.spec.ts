import 'dotenv/config';
import { test, expect } from '@playwright/test';
import { loadConfig } from '@docintel/business';

test('local access-code route signs in through the real API and clears the session on reload', async ({
  page,
  request,
}) => {
  const config = loadConfig();
  test.skip(
    config.AUTH_MODE !== 'local' || !config.LOCAL_TOKEN_ACCESS_CODE,
    'Configure the independent local access code to run this workflow',
  );
  const availability = await request.get('/api/v1/auth/access-token');
  expect(availability.status()).toBe(200);
  expect((await availability.json()).enabled).toBe(true);
  await page.goto('/access-token');
  await page.getByLabel('Local access code', { exact: true }).fill('incorrect');
  await page.getByRole('button', { name: 'Generate token and connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Invalid local access code');
  await page.getByLabel('Local access code', { exact: true }).fill(config.LOCAL_TOKEN_ACCESS_CODE);
  await page.getByLabel('Local user role').selectOption('viewer');
  await page.getByRole('button', { name: 'Generate token and connect', exact: true }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(page.locator('.identity')).toContainText('viewer');
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
  await page.reload();
  await expect(page.getByLabel('Access token', { exact: true })).toHaveValue('');
  await expect(page.getByRole('link', { name: 'Get a local access token' })).toHaveAttribute(
    'href',
    '/access-token',
  );
});
