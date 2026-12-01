import { test, expect } from './fixtures.js';
import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { INDEX_URL } from './urls.js';

const WEBSITE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../website');

test.describe('Homepage', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_URL);
  });

  test('page loads with the front-door headline', async ({ page }) => {
    expect((await page.title()).toLowerCase()).toContain('agent maturity');
    await expect(page.locator('h1')).toHaveText('See what your AI agent really does_');
    await expect(page.locator('.footer-tagline')).toContainText('Evidence over claims.');
  });

  test('desktop and mobile navigation point to existing sections', async ({ page }) => {
    const desktop = page.locator('nav .nav-links a[href^="#"]');
    expect(await desktop.evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(['#paths', '#pricing']);
    await expect(page.locator('nav .nav-links a[href="a4.html"]')).toHaveCount(1);
    const mobile = page.locator('.nav-mobile a[href^="#"]');
    expect(await mobile.evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(['#paths', '#install', '#capabilities', '#pricing', '#desktop', '#domains']);
    await expect(page.locator('.nav-mobile a[href="a4.html"]')).toHaveCount(1);
    const navLinks = page.locator('nav a[href^="#"], .nav-mobile a[href^="#"], .footer a[href^="#"]');
    const count = await navLinks.count();
    for (let i = 0; i < count; i++) {
      const href = await navLinks.nth(i).getAttribute('href');
      if (href && href.length > 1) await expect(page.locator(`[id="${href.slice(1)}"]`)).toHaveCount(1);
    }
  });

  test('every industry card links to its page and states the registry counts', async ({ page }) => {
    // The home page lists the industries as cards linking to each industry's page; their counts come from the pack registry.
    const data = JSON.parse(readFileSync(resolve(WEBSITE_DIR, 'industry-packs.json'), 'utf8'));
    const stations = new Map<string, { packs: { questions: number }[] }>(data.stations.map((station: { id: string }) => [station.id, station]));
    await expect(page.locator('#domains h2')).toContainText(`${stations.size} stations. ${data.packCount} packs.`);
    const cards = page.locator('#domains a.station-card');
    await expect(cards).toHaveCount(stations.size);
    const seen = new Set<string>();
    for (const card of await cards.all()) {
      const href = await card.getAttribute('href');
      expect(href).toMatch(/^station-[a-z]+\.html$/);
      expect(existsSync(resolve(WEBSITE_DIR, href!)), href!).toBe(true);
      const id = href!.slice('station-'.length, -'.html'.length);
      const station = stations.get(id);
      expect(station, id).toBeDefined();
      const questions = station!.packs.reduce((total, pack) => total + pack.questions, 0);
      await expect(card.locator('.station-card-meta')).toHaveText(`${station!.packs.length} packs · ${questions} questions`);
      seen.add(id);
    }
    expect([...seen].sort()).toEqual([...stations.keys()].sort());
  });

  test('install section gives the source build first and the older release installers second', async ({ page }) => {
    const commands = page.locator('#install .install-command');
    await expect(commands).toHaveCount(2);
    await expect(commands.nth(0)).toContainText('curl -fsSL https://agentmaturity.co/install-source.sh | sh');
    await expect(commands.nth(1)).toContainText('curl -fsSL https://agentmaturity.co/install.sh | sh');
    await expect(commands.nth(1)).toContainText('irm https://agentmaturity.co/install.ps1 | iex');
    await expect(page.locator('#install .pricing-card').nth(1)).toContainText('1.1.1');
  });

  test('every command block shows its whole command at 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const blocks = await page.locator('pre.hero-install, .install-command').evaluateAll(nodes =>
      nodes.map(node => ({ text: node.textContent?.trim() ?? '', clientWidth: node.clientWidth, scrollWidth: node.scrollWidth })));
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) expect(block.scrollWidth, block.text).toBeLessThanOrEqual(block.clientWidth);
  });

  test('FAQ expands one answer at a time and can close it', async ({ page }) => {
    const questions = page.locator('.faq-q');
    await questions.nth(0).click();
    await expect(questions.nth(0)).toHaveAttribute('aria-expanded', 'true');
    await questions.nth(1).click();
    await expect(questions.nth(0)).toHaveAttribute('aria-expanded', 'false');
    await expect(questions.nth(1)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.faq-item.open')).toHaveCount(1);
    await questions.nth(1).click();
    await expect(questions.nth(1)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.faq-item.open')).toHaveCount(0);
  });

  test('footer links are valid', async ({ page }) => {
    const footerLinks = page.locator('footer a[href]');
    const count = await footerLinks.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) expect(await footerLinks.nth(i).getAttribute('href')).toBeTruthy();
  });

  test('images declare their size so the page does not shift as they load', async ({ page }) => {
    const sizes = await page.locator('main img').evaluateAll(images => images.map(image => [image.getAttribute('width'), image.getAttribute('height')]));
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) {
      expect(Number(size[0])).toBeGreaterThan(0);
      expect(Number(size[1])).toBeGreaterThan(0);
    }
  });

  test('skip-to-content link moves keyboard focus to main', async ({ page }) => {
    await page.keyboard.press('Tab');
    await expect(page.locator('.skip-link')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
  });
});
