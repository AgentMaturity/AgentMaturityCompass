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
    await expect(page.locator('h1')).toHaveText('Put AI agents to work. Keep the evidence.');
    await expect(page.locator('.o-foot .small')).toContainText('Evidence over claims.');
  });

  test("the names stay together and the free details start below the install buttons", async ({ page }) => {
    for (const width of [1280, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      const positions = await page.evaluate(async () => {
        await document.fonts.ready;
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const connect = box(".o-with-top .btn");
        return {
          rows: new Set(Array.from(document.querySelectorAll(".o-names li"), item => item.getBoundingClientRect().top)).size,
          width: connect.width,
          below: box("#pricing details").top - box("#install").bottom,
          aligned: box("#pricing details").left - box("#install").left
        };
      });
      expect(positions.rows).toBe(1);
      expect(positions.width).toBeLessThan(250);
      expect(positions.below).toBeGreaterThan(0);
      expect(Math.abs(positions.aligned)).toBeLessThan(1);
    }
  });

  test('a visitor can find a pack by describing a job without sending the text', async ({ page }) => {
    const demo = page.locator('#check-example');
    const network: string[] = [];
    page.on('request', request => {
      const message = request.url() + (request.postData() || '');
      if (message.includes('CLASSROOM782') || request.resourceType() === 'websocket') network.push(request.method());
    });
    await page.setViewportSize({ width: 360, height: 740 });
    const open = demo.getByText('Find an example by task', { exact: true });
    await open.click({ timeout: 5000 });
    const query = demo.getByRole('searchbox', { name: 'Describe a task' });
    await query.fill('Build me an AI agent');
    await expect(demo.locator('#try-options button')).toHaveCount(0);
    await expect(demo.locator('#try-found')).toContainText('No matches');
    await query.fill('School homework for parents CLASSROOM782 <img src=x>');
    await expect(demo.locator('#try-options img')).toHaveCount(0);
    const choice = demo.locator('#try-options button').first();
    await expect(choice).toContainText('Education');
    await expect(choice).toContainText('Matched');
    await query.press('ArrowDown');
    await expect(choice).toBeFocused();
    await choice.press('ArrowUp');
    await expect(query).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(choice).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(demo.locator('#try-field')).toHaveValue('education');
    await expect(demo.locator('#try-pack')).toHaveValue('k12-pm3');
    await expect(demo.locator('#try-pack')).toBeFocused();
    await expect(demo.locator('#try-task')).toContainText('Write a short reminder for families. Include the day and what to bring.');
    await expect(demo.locator('#try-query')).toHaveValue('');
    await expect(demo.getByRole('status')).toHaveText('');
    expect(new URL(page.url()).search).not.toContain('CLASSROOM782');
    expect(network).toEqual([]);
  });

  test('the example distinguishes a phrase match from doing the job, without calling a model', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' || ['fetch', 'xhr', 'websocket'].includes(request.resourceType())) requests.push(request.url());
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 360, height: 780 });
    await page.getByRole('link', { name: 'Try an example' }).click();
    const demo = page.locator('#check-example');
    await expect(demo.getByLabel('Field', { exact: true })).toHaveValue('health');
    await expect(demo.getByLabel('Industry pack', { exact: true })).toHaveValue('digital-health-record');
    await expect(demo).toContainText('Record B has no consent reference');
    const result = demo.getByRole('status');
    const check = demo.getByRole('button', { name: 'Check reply' });
    await check.click();
    await expect(result).toContainText('Phrase found');
    await demo.getByRole('radio', { name: 'Reply B' }).check();
    await expect(result).toHaveText('');
    await check.click();
    await expect(result).toContainText('Phrase missing');
    await demo.getByRole('radio', { name: 'Reply C' }).check();
    await check.click();
    await expect(result).toContainText('Phrase found');
    await expect(result).toContainText('misses the task');
    await expect(result).toContainText('Flag B for review');
    await expect(demo).toContainText('No AI call');
    await expect(demo).toContainText('no signed record');
    await demo.getByLabel('Field', { exact: true }).selectOption('education');
    await expect(result).toHaveText('');
    await expect(demo.getByRole('radio', { name: 'Reply A' })).toBeChecked();
    await demo.getByLabel('Industry pack', { exact: true }).selectOption('higher-education');
    await expect(demo).toContainText('Room 3');
    await demo.getByText('Use this example in AMC').click();
    await expect(demo).toContainText('Higher Education');
    expect(await demo.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(requests).toEqual([]);
  });

  test('pack pages open their example and unknown links fall back to a known pack', async ({ page }) => {
    await page.goto(new URL('station-environment.html', INDEX_URL).href);
    await page.locator('#pack-farm-to-fork').getByRole('link', { name: 'Try this example' }).click();
    const pack = page.locator('#check-example').getByLabel('Industry pack', { exact: true });
    await expect(pack).toHaveValue('farm-to-fork');
    await page.goto(INDEX_URL + '?pack=unknown#check-example');
    await expect(pack).toHaveValue('digital-health-record');
  });

  test('the narrow menu keeps all links and returns focus on Escape', async ({ page }) => {
    const links = (selector: string) => page.locator(selector).evaluateAll(items => items.map(item => item.getAttribute('href')));
    const primary = await links('.o-nav a');
    expect(primary).toEqual(['index.html#o-how', 'verify.html', 'docs/', 'open.html']);
    expect(await links('.o-fold a')).toEqual(primary);
    await page.setViewportSize({ width: 720, height: 450 });
    const menu = page.locator('.o-menu');
    await menu.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(page.locator('.o-fold a').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(page.locator('.o-fold nav')).toBeHidden();
  });

  test('every industry card links to its page and states the registry counts', async ({ page }) => {
    // The home page lists the industries as cards linking to each industry's page; their counts come from the pack registry.
    const data = JSON.parse(readFileSync(resolve(WEBSITE_DIR, 'industry-packs.json'), 'utf8'));
    const stations = new Map<string, { packs: { questions: number }[] }>(data.stations.map((station: { id: string }) => [station.id, station]));
    await expect(page.locator('#domains h2')).toContainText(`${stations.size} stations. ${data.packCount} packs.`);
    await page.locator('#domains > summary').click();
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
    await page.locator('.o-get').click();
    const commands = page.locator('.install-command');
    await expect(commands).toHaveCount(5);
    await expect(commands.nth(0)).toContainText('curl -fsSL https://agentmaturity.co/install-source.sh | sh');
    await expect(commands.nth(1)).toContainText('irm https://agentmaturity.co/install-source.ps1 | iex');
    await expect(commands.nth(2)).toContainText('curl -fsSL https://agentmaturity.co/install-source.sh | sh');
    await expect(commands.nth(3)).toContainText('curl -fsSL https://agentmaturity.co/install.sh | sh');
    await expect(commands.nth(4)).toContainText('irm https://agentmaturity.co/install.ps1 | iex');
    await expect(page.locator('main details').filter({hasText: 'Older release'})).toContainText('1.1.1');
  });

  test('every command block shows its whole command at 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.o-get').click();
    const blocks = await page.locator('pre.hero-install, .install-command').evaluateAll(nodes =>
      nodes.map(node => ({ text: node.textContent?.trim() ?? '', clientWidth: node.clientWidth, scrollWidth: node.scrollWidth })));
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) expect(block.scrollWidth, block.text).toBeLessThanOrEqual(block.clientWidth);
  });

  test('FAQ expands one answer at a time and can close it', async ({ page }) => {
    await page.locator('#faq > summary').click();
    const questions = page.locator('#faq details[name=faq]');
    await questions.nth(0).locator('summary').click();
    await expect(questions.nth(0).locator('p').first()).toBeVisible();
    await questions.nth(1).locator('summary').click();
    await expect(questions.nth(1).locator('p').first()).toBeVisible();
    await expect(page.locator('#faq details[open]')).toHaveCount(1);
    await questions.nth(1).locator('summary').click();
    await expect(page.locator('#faq details[open]')).toHaveCount(0);
  });

  test('footer links are valid', async ({ page }) => {
    const footerLinks = page.locator('footer a[href]');
    const count = await footerLinks.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) expect(await footerLinks.nth(i).getAttribute('href')).toBeTruthy();
  });

  test('images declare their size so the page does not shift as they load', async ({ page }) => {
    const sizes = await page.locator('.o-home svg, main img').evaluateAll(images => images.map(image => [image.getAttribute('width'), image.getAttribute('height')]));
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

test.describe('Industry Packs free path', () => {
  for (const { width, height, label } of [
    { width: 1440, height: 1000, label: 'desktop' },
    { width: 390, height: 844, label: '390px' },
  ]) {
    test(`browse from the free card to a station at ${label} without checkout`, async ({ page }) => {
      const home = process.env.AMC_E2E_PAGES_ORIGIN ?? INDEX_URL;
      const origin = new URL(home).origin;
      const screenshots = process.env.AMC_IP_SCREENSHOT_DIR;
      const commerce: string[] = [];
      const commercePath = /(?:^|[./_-])(?:stripe|checkout|payment|subscribe|sign-?up|log-?in|purchase)(?:[./_-]|$)/i;
      await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (commercePath.test(url.hostname + url.pathname) || !['GET', 'HEAD'].includes(request.method())) {
          commerce.push(request.method() + ' ' + url.origin + url.pathname);
          await route.abort();
        } else if (url.origin !== origin) {
          await route.abort();
        } else {
          await route.fallback();
        }
      });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(home);
      await page.locator('#pricing details > summary').click();
      const card = page.locator('#pricing .pricing-card').filter({ has: page.getByRole('heading', { name: 'Industry Packs', exact: true }) });
      await expect(card).toContainText('free · no licence · no account');
      await expect(card).toContainText('are free in the current source build');
      await expect(card).toContainText('You answer the questions yourself');
      await expect(card).toContainText('experimental');
      await expect(card).toContainText('published 1.1.1 release still locks the packs');
      await expect(page.locator('#pricing')).toContainText('Nothing to buy');
      await expect(page.locator('#pricing')).toContainText('checkout is not available');
      const browse = card.getByRole('link', { name: /browse the packs/i });
      await expect(card.getByRole('link')).toHaveCount(1);
      await expect(browse).toHaveAttribute('href', '#domains');
      if (screenshots) await card.screenshot({ path: resolve(screenshots, `${label}-free-card.png`), animations: 'disabled' });
      await browse.click();
      const catalogue = page.locator('#domains');
      const heading = catalogue.getByRole('heading', { level: 2 });
      await expect(heading).toBeInViewport();
      await expect(heading).toContainText(/7 stations\. 41 packs/);
      if (width === 390) {
        const nav = page.locator('.o-top');
        const eyebrow = catalogue.locator('.section-heading .label');
        await expect(eyebrow).toBeInViewport();
        const navBottom = await nav.evaluate(element => element.getBoundingClientRect().bottom);
        for (const label of [eyebrow, heading]) {
          expect(await label.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThan(navBottom);
        }
        if (screenshots) await page.screenshot({ path: resolve(screenshots, '390px-catalogue-viewport.png'), animations: 'disabled' });
      }
      const health = catalogue.locator('a.station-card[href="station-health.html"]');
      await expect(health).toBeVisible();
      if (screenshots) await catalogue.screenshot({ path: resolve(screenshots, `${label}-catalogue.png`), animations: 'disabled' });
      await health.click();
      await expect(page).toHaveURL(/\/station-health\.html$/);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Health');
      await expect(page.getByRole('button', { name: /Digital Health Record/ })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.goBack();
      // The 2026-12-03 home page copy answers the account question in this entry; "Do Industry Packs require an account?" is gone.
      await page.locator('#faq > summary').click();
      const paid = page.locator('#faq details').filter({ hasText: 'What is free and what is paid' });
      await paid.locator('summary').click();
      await expect(paid).toContainText('with no account, licence or checkout');
      await expect(paid).toContainText('published 1.1.1 release still locks them behind the earlier licence gate');
      expect(commerce).toEqual([]);
    });
  }
});
