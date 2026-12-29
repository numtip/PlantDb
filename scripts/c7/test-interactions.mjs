#!/usr/bin/env node
/** Clicks through the staging site as a visitor would, on a phone and a desktop. Usage: test-interactions.mjs <base-url> */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { STAGING } from '../c6/config.mjs';

const base = process.argv[2].replace(/\/$/, '');
const cache = join(homedir(), '.cache/ms-playwright');
const executablePath = readdirSync(cache).filter((d) => d.startsWith('chromium-')).map((d) => join(cache, d, 'chrome-linux64/chrome')).filter(existsSync).pop();
const { items } = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8'));
const multi = items.find((i) => i.kind === 'plant' && i.photos.length > 2 && !i.photos[0].whole);
let failed = 0;
const say = (ok, text) => { if (!ok) failed += 1; console.log(`${ok ? '✓' : '✗'} ${text}`); };

async function session(label, viewport, steps) {
  const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => say(false, `${label}: script error ${e.message}`));
  const go = (path) => page.goto(`${base}/${path}`, { waitUntil: 'networkidle0' });
  const shown = () => page.$$eval('.explorer__slot', (n) => n.filter((x) => !x.hidden).length);
  try { await steps({ page, go, shown, ok: (c, t) => say(c, `${label}: ${t}`) }); } catch (e) { say(false, `${label}: ${e.message.split('\n')[0]}`); }
  await browser.close();
}

await Promise.all([
  session('phone', { width: 390, height: 780, isMobile: true, hasTouch: true }, async ({ page, go, shown, ok }) => {
    await go('en/');
    await page.tap('[data-nav-toggle]');
    ok(await page.$eval('#primary-nav', (n) => getComputedStyle(n).display === 'block'), 'menu opens');
    ok(await page.$eval('#primary-nav a', (n) => n.getBoundingClientRect().height >= 44), 'menu links are at least 44px tall');
    await page.keyboard.press('Escape');
    ok(await page.$eval('#primary-nav', (n) => getComputedStyle(n).display === 'none'), 'Escape closes the menu');
    await page.type('#hero-q', 'mango');
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.keyboard.press('Enter')]);
    const mango = await shown();
    ok(page.url().includes('/en/search/') && mango >= 14, `home search finds mangoes (${mango})`);
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.tap('[data-locale-switch]')]);
    ok(!page.url().includes('/en/') && page.url().includes('q=mango') && await shown() === mango, 'language switch keeps the search');
    await go('plants/');
    await page.$eval('[data-cat="orchid"]', (n) => n.click());
    ok(await shown() === 23, `orchid filter shows its 23 records (${await shown()})`);
    await page.select('[data-explorer-sort]', 'scientific');
    const order = await page.$$eval('.explorer__slot', (n) => n.filter((x) => !x.hidden).map((x) => x.dataset.scientific.toLowerCase()));
    ok(order.join('|') === [...order].sort((a, b) => a.localeCompare(b, 'th')).join('|'), 'sort by scientific name works');
    await go(`plants/${multi.slug}/`);
    await page.$eval('[data-thumb]:not([aria-current])', (n) => n.click());
    ok(await page.$$eval('[data-main]', (n) => n.findIndex((x) => !x.hidden)) === 1, 'gallery thumbnail changes the photograph');
    await page.$$eval('[data-main]', (n) => n.find((x) => !x.hidden).click());
    await page.waitForFunction(() => { const i = document.querySelector('[data-viewer][open] img'); return i?.complete && i.naturalWidth; }, { timeout: 5000 });
    ok(true, 'photograph opens at full size');
    await page.tap('[data-close]');
    ok(await page.$eval('[data-viewer]', (n) => !n.open), 'viewer closes');
  }),
  session('desktop', { width: 1440, height: 900 }, async ({ page, go, shown, ok }) => {
    await go('en/search/');
    ok(await shown() === items.length, `search lists all ${items.length} records`);
    await page.type('#q', 'zzzzqq');
    ok(await shown() === 0 && await page.$eval('[data-explorer-empty]', (n) => !n.hidden), 'no match shows the empty state');
    await go(`en/plants/${multi.slug}/`);
    const summary = await page.$('.rec__source summary');
    await summary.click();
    ok(await page.$eval('.rec__source', (n) => n.open && /[\u0E00-\u0E7F]/.test(n.querySelector('[data-legacy]').textContent)), 'the Thai original opens under a translated field');
    await go('en/');
    await page.keyboard.press('Tab');
    ok(await page.evaluate(() => document.activeElement.classList.contains('skip-link')), 'first Tab reaches the skip link');
    const wall = await page.$('.wall a');
    await wall.hover();
    await new Promise((r) => setTimeout(r, 300));
    ok(await page.$eval('.wall__name', (n) => getComputedStyle(n).opacity === '1'), 'wall photograph shows its name on hover');
  }),
]);
console.log(failed ? `INTERACTIONS: FAIL (${failed})` : 'INTERACTIONS: PASS');
process.exit(failed ? 1 : 0);
