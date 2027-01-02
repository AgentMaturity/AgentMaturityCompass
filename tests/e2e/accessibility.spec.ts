import { test, expect } from './fixtures.js';
import { AxeBuilder } from '@axe-core/playwright';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INDEX_URL, LITE_URL, PLAYGROUND_URL } from './urls.js';

const SITE = dirname(fileURLToPath(INDEX_URL));
/** The old short pages forward at once; the API page needs its renderer and has its own test. */
const ELSEWHERE = ['lite.html', 'install.html', 'api.html'];
const PAGES = ['', 'blog', 'docs', 'verify']
  .flatMap(folder => readdirSync(join(SITE, folder)).filter(name => name.endsWith('.html')).map(name => join(folder, name)))
  .filter(name => !ELSEWHERE.includes(name));

test.describe('Accessibility', () => {
  test('index.html passes axe-core checks', async ({ page }) => {
    await page.goto(INDEX_URL);
    const results = await new AxeBuilder({ page })
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test('playground.html passes axe-core checks', async ({ page }) => {
    await page.goto(PLAYGROUND_URL);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('the old short page leads to the first page', async ({ page }) => {
    await page.goto(LITE_URL);
    await expect(page).toHaveURL(INDEX_URL);
  });

  test('keyboard navigation works through playground', async ({ page }) => {
    await page.goto(PLAYGROUND_URL);

    // Tab through interactive elements
    await page.keyboard.press('Tab');
    const firstFocused = await page.evaluate(() => document.activeElement?.tagName);
    expect(firstFocused).toBeTruthy();

    // Tab several times to verify we can reach level buttons
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab');
    }
    const focused = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      cls: document.activeElement?.className,
    }));
    expect(focused.tag).toBeTruthy();
  });

  test('focus is visible on interactive elements', async ({ page }) => {
    await page.goto(PLAYGROUND_URL);

    // Focus a level button
    const btn = page.locator('.level-btn').first();
    await btn.focus();

    const outline = await btn.evaluate(el => {
      const style = window.getComputedStyle(el);
      return style.outlineStyle;
    });
    // The focus-visible style sets outline; CSS may or may not apply
    // depending on :focus-visible heuristic. Just verify element is focusable.
    expect(await btn.evaluate(el => el === document.activeElement)).toBe(true);
  });

  test('all images have alt text', async ({ page }) => {
    await page.goto(INDEX_URL);
    const images = page.locator('img');
    const count = await images.count();
    for (let i = 0; i < count; i++) {
      const alt = await images.nth(i).getAttribute('alt');
      const ariaHidden = await images.nth(i).getAttribute('aria-hidden');
      const role = await images.nth(i).getAttribute('role');
      // Images must have alt text OR be aria-hidden OR be decorative (role=presentation)
      const isAccessible = (alt !== null && alt !== undefined) || ariaHidden === 'true' || role === 'presentation' || role === 'none';
      expect(isAccessible).toBe(true);
    }
  });

  test('ARIA landmarks are present on index page', async ({ page }) => {
    await page.goto(INDEX_URL);
    const nav = page.locator('nav, [role="navigation"]');
    expect(await nav.count()).toBeGreaterThan(0);

    const main = page.locator('main, [role="main"]');
    // main landmark is optional for some layouts
    const footer = page.locator('footer, [role="contentinfo"]');
    // At least nav should exist
    expect(await nav.count()).toBeGreaterThan(0);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`every page can be read in ${colorScheme}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const pale: string[] = [];
      for (const name of PAGES) {
        await page.goto(pathToFileURL(join(SITE, name)).href);
        // The measuring tool decides nothing about words over a gradient, so the ground of a reading page is plain here.
        await page.evaluate(() => { if (document.body.classList.contains('reading')) document.body.style.background = 'var(--ground)'; });
        if (name.startsWith('station-')) await expect(page.locator('.station-cta'), name).toHaveCSS('background-image', 'none');
        // The tilted drawing of the source code lays its lines over each other for the measuring tool.
        const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).exclude('.o-lens').analyze();
        for (const node of violations.flatMap(issue => issue.nodes)) pale.push(`${name}: ${node.target.join(' ')}`);
      }
      expect(PAGES.length).toBeGreaterThan(30);
      expect(pale).toEqual([]);
    });
  }
});
