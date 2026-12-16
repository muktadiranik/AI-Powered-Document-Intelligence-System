import { test, expect } from '@playwright/test';
test('Google sessions persist beyond fifteen minutes and reloads, and explicit logout revokes access', async ({
  page,
}) => {
  test.skip(
    process.env.GOOGLE_AUTH_FIXTURE !== '1',
    'Run npm run test:google-auth; Google SDK and issuer are explicit controlled fixtures',
  );
  await page.addInitScript(() => {
    type Configuration = { nonce: string; callback: (value: { credential: string }) => void };
    let current: Configuration;
    let uninvited = false;
    window.google = {
      accounts: {
        id: {
          initialize: (value) => {
            current = value;
          },
          renderButton: (container) => {
            const button = document.createElement('button');
            button.textContent = 'Sign in with Google (TEST FIXTURE)';
            button.onclick = () => {
              void fetch('/__test/credential', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nonce: current.nonce, uninvited }),
              })
                .then((r) => r.json())
                .then((value) => current.callback(value));
            };
            container.append(button);
            const denied = document.createElement('button');
            denied.textContent = 'Use new account (TEST FIXTURE)';
            denied.onclick = () => {
              uninvited = true;
              button.click();
            };
            container.append(denied);
          },
          disableAutoSelect: () => {
            uninvited = false;
          },
        },
      },
    };
  });
  await page.goto('/login');
  await expect(page.getByLabel('Access token', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Local user role')).toHaveCount(0);
  await page.getByRole('button', { name: 'Use new account (TEST FIXTURE)', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(page.locator('.identity')).toContainText('admin');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Sign in with Google', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Sign in with Google (TEST FIXTURE)', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(page.locator('.identity')).toContainText('viewer');
  const remembered = (await page.context().cookies()).find((c) => c.name === 'docintel_session');
  expect(remembered?.httpOnly).toBe(true);
  expect(remembered?.sameSite).toBe('Lax');
  expect(await page.evaluate(() => document.cookie.includes('docintel_session'))).toBe(false);
  await page.clock.install();
  await page.clock.fastForward(16 * 60 * 1000);
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Sign in with Google', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Sign in with Google (TEST FIXTURE)', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Sign in with Google', exact: true }),
  ).toBeVisible();
  await page.goto('/access-token');
  await expect(page).toHaveURL(/\/login$/);
});
