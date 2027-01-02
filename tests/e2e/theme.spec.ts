import { test, expect } from './fixtures.js';
import { INDEX_URL, PLAYGROUND_URL } from './urls.js';

test('Auto follows system changes until the visitor chooses a theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(INDEX_URL);
  const picker = page.getByRole('combobox', { name: 'Appearance' });
  await expect(picker).toHaveValue('auto');
  const background = () => page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor);
  const dark = await background();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(background).not.toBe(dark);
  await picker.selectOption('dark');
  await expect.poll(background).toBe(dark);
});

test('Playground changes appearance even when storage is blocked', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('Storage unavailable', 'SecurityError'); }
  }));
  await page.goto(PLAYGROUND_URL);
  const picker = page.locator('#o-theme');
  await picker.selectOption('dark');
  const background = () => page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor);
  const dark = await background();
  await picker.selectOption('light');
  await expect(picker).toHaveValue('light');
  await expect.poll(background).not.toBe(dark);
});

test('switching back to dark persists across reload', async ({ page }) => {
  await page.goto(PLAYGROUND_URL);
  const picker = page.locator('#o-theme');
  await picker.selectOption('light');
  await picker.selectOption('dark');
  expect(await page.evaluate(() => localStorage.getItem('amc-theme'))).toBe('dark');
  await page.reload();
  await expect(page.locator('body')).not.toHaveClass(/clean-theme/);
  await expect(picker).toHaveValue('dark');
});
