import { test, expect } from '@playwright/test';

test('Help opens before sign-in, renders the guide, and preserves section deep links on reload', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Help', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Help', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle('Help · Document Intelligence');
  const missingAnchors = await page
    .locator('.help-content a[href^="/help#"]')
    .evaluateAll((links) =>
      links
        .filter(
          (link) =>
            !document.getElementById(decodeURIComponent((link as HTMLAnchorElement).hash.slice(1))),
        )
        .map((link) => link.textContent),
    );
  expect(missingAnchors).toEqual([]);
  await page.getByRole('link', { name: 'Approve or reject an invoice', exact: true }).click();
  const approval = page.getByRole('heading', { name: 'Approve or reject an invoice' });
  await expect(approval).toBeInViewport();
  await expect(approval).toBeFocused();
  await page.reload();
  await expect(approval).toBeInViewport();
  await expect(approval).toBeFocused();
  await expect(page.getByRole('link', { name: /^README/ })).toHaveAttribute(
    'href',
    /github\.com\/.*\/README.md#start-locally$/,
  );
  await page.getByRole('link', { name: 'Compare a PDF invoice with Excel', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Compare a PDF invoice with Excel' }),
  ).toBeInViewport();
  await page.screenshot({ path: 'test-results/help-desktop.png' });
});

test('Help stays readable in dark mode on mobile while API calls fail', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/**', (route) => route.abort());
  await page.goto('/help#guide-compare-a-pdf-invoice-with-excel');
  await expect(page.getByRole('heading', { name: 'Help', level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(
    page.getByRole('heading', { name: 'Compare a PDF invoice with Excel' }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const table = page
    .getByRole('region', { name: 'User guide table' })
    .filter({ has: page.getByRole('columnheader', { name: 'Example column header' }) });
  await expect(table).toBeVisible();
  await page.screenshot({ path: 'test-results/help-dark-mobile.png' });
});
