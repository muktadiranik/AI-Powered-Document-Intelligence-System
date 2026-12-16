import { test, expect } from '@playwright/test';

test('light and dark choices persist across reloads and route changes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/login');
  const theme = page.getByRole('combobox', { name: 'Color theme' });
  await expect(theme).toHaveValue('system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const light = await page.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor);
  await theme.selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(
    await page.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe(light);
  await page.reload();
  await expect(theme).toHaveValue('dark');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await expect(theme).toHaveValue('dark');
  await theme.selectOption('light');
  await page.reload();
  await expect(theme).toHaveValue('light');
  await expect(page.locator('html')).toHaveCSS('background-color', light);
});

test('system mode follows OS changes while manual choice overrides them and syncs across tabs', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('combobox', { name: 'Color theme' }).selectOption('dark');
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: 'light' });
  await other.goto('/login');
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark');
  await other.getByRole('combobox', { name: 'Color theme' }).selectOption('light');
  await expect(page.getByRole('combobox', { name: 'Color theme' })).toHaveValue('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('theme remains usable with blocked storage and on small screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    });
  });
  await page.goto('/login');
  const theme = page.getByRole('combobox', { name: 'Color theme' });
  await theme.selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(theme).toBeInViewport();
  await expect(
    page.getByRole('heading', { name: /Sign in with Google|Connect your account/ }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/theme-dark-mobile.png', fullPage: true });
  await theme.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(theme).toHaveValue('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
