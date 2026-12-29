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
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) say(false, `${label}: ${m.text().slice(0, 160)}`); });
  const go = (path) => page.goto(`${base}/${path}`, { waitUntil: 'networkidle0' });
  const shown = () => page.$$eval('.explorer__slot', (n) => n.filter((x) => !x.hidden).length);
  try { await steps({ page, go, shown, ok: (c, t) => say(c, `${label}: ${t}`) }); } catch (e) { say(false, `${label}: ${e.message.split('\n')[0]}`); }
  await browser.close();
}

/** owner requirements C8: exact header title, official logo, back to top */
async function header({ page, go, ok }) {
  for (const [path, want] of [['', 'ฐานข้อมูลพันธุ์พืชและพันธุ์สัตว์ : มหาวิทยาลัยแม่โจ้'], ['en/', 'Plant and Animal Varieties Database: Maejo University']]) {
    await go(path);
    const got = await page.$eval('.brand__title', (n) => n.textContent.replace(/\s+/g, ' ').trim());
    ok(got === want, `header title is exactly “${want}”`);
    const fits = await page.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const [header, brand, logo] = [box('.site-header'), box('.brand__title'), box('.brand__logo')];
      const tools = [...document.querySelectorAll('.site-header .header__tool, .site-header .nav a')].map((n) => n.getBoundingClientRect()).filter((r) => r.width);
      const img = document.querySelector('.brand__logo');
      return { loaded: img.naturalWidth > 0, alt: img.alt, ratio: Math.abs(logo.width / logo.height - 1446 / 1342), inside: brand.top >= header.top && brand.bottom <= header.bottom, clear: tools.every((r) => r.left >= brand.right || r.top >= header.bottom) };
    });
    ok(fits.loaded && fits.alt && fits.ratio < 0.03, 'logo loads, undistorted, with a text alternative');
    ok(fits.inside && fits.clear, 'title stays inside the header and clear of the menu');
  }
}
async function toTop({ page, go, ok }) {
  await go('plants/');
  const shown = () => page.$eval('[data-to-top]', (n) => getComputedStyle(n).visibility === 'visible');
  const settle = () => new Promise((r) => setTimeout(r, 350));
  ok(!await shown(), 'back-to-top is hidden at the top');
  await page.evaluate(() => scrollTo({ top: 4000, behavior: 'instant' })); await settle();
  const box = await page.$eval('[data-to-top]', (n) => { const r = n.getBoundingClientRect(); return { w: r.width, h: r.height, right: innerWidth - r.right, bottom: innerHeight - r.bottom, name: n.textContent.trim() }; });
  ok(await shown() && box.w >= 44 && box.h >= 44 && box.right >= 8 && box.bottom >= 8 && box.name, `back-to-top appears (${Math.round(box.w)}×${Math.round(box.h)} px, named “${box.name}”)`);
  // smooth: still on the way shortly after the click
  await page.focus('[data-to-top]'); await page.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 60));
  const midway = await page.evaluate(() => scrollY);
  await page.waitForFunction(() => scrollY === 0, { timeout: 4000 }); await settle();
  ok(midway > 0 && midway < 4000, `it scrolls smoothly (${Math.round(midway)} px after 60 ms)`);
  ok(!await shown() && await page.evaluate(() => document.activeElement.id === 'main'), 'then it hides, and the keyboard continues from the top');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.evaluate(() => scrollTo({ top: 4000, behavior: 'instant' })); await settle();
  const jump = await page.evaluate(() => { document.querySelector('[data-to-top]').click(); return scrollY; });
  ok(jump === 0, 'with reduced motion it jumps without animation');
}

await Promise.all([
  session('phone 360', { width: 360, height: 740, isMobile: true, hasTouch: true }, async (s) => { await header(s); await toTop(s); }),
  session('tablet 1024', { width: 1024, height: 768 }, header),
  session('desktop 1440', { width: 1440, height: 900 }, async (s) => { await header(s); await toTop(s); }),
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
