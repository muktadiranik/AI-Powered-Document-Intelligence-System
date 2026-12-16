import { test, expect } from '@playwright/test';
test('Google sign-in uses a one-use challenge, denies uninvited accounts, and keeps tokens out of persistent storage', async ({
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
            denied.textContent = 'Use uninvited account (TEST FIXTURE)';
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
  await page
    .getByRole('button', { name: 'Use uninvited account (TEST FIXTURE)', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText('no active invitation');
  await page.reload();
  await page
    .getByRole('button', { name: 'Sign in with Google (TEST FIXTURE)', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
  await expect(page.locator('.identity')).toContainText('viewer');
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
  await expect(
    page.getByRole('heading', { name: 'Sign in with Google', exact: true }),
  ).toBeVisible();
  await page.goto('/access-token');
  await expect(page).toHaveURL(/\/login$/);
});
