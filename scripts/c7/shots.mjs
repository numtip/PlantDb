#!/usr/bin/env node
/**
 * Real-browser visual pass: screenshots plus layout checks (sideways overflow, touch-target size,
 * small text, broken or over-enlarged images) at the owner's five widths, in both languages.
 *
 * Usage: node scripts/c7/shots.mjs <base-url> <out-dir> [--widths=360,390] [--pages=id,id] [--full]
 */
import { mkdirSync, readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { STAGING } from '../c6/config.mjs';

const [base, out] = process.argv.slice(2);
const opt = Object.fromEntries(process.argv.slice(4).map((a) => a.replace(/^--/, '').split('=')));
const widths = (opt.widths ?? '360,390,768,1024,1440').split(',').map(Number);
const PAGES = {
  home: '', plants: 'plants/', orchid: 'plants/category/orchid/', animals: 'animals/', research: 'research/', search: 'search/?q=mango',
  about: 'about/', notfound: '404.html',
};
// record pages by legacy id, resolved from the private export so no record name is written here
const exported = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8')).items;
for (const [id, legacyId] of [['orchiddetail', 20], ['longan', 344], ['fish', 208], ['beanvariety', 370], ['researchitem', 335]]) {
  const item = exported.find((i) => i.legacyId === legacyId);
  PAGES[id] = `${{ plant: 'plants', animal: 'animals', research: 'research' }[item.kind]}/${item.slug}/`;
}
const extra = (opt.extra ?? '').split(',').filter(Boolean).map((p, i) => [`extra${i}`, p]);
const pages = [...Object.entries(PAGES).filter(([id]) => !opt.pages || opt.pages.split(',').includes(id)), ...extra];
const cache = join(homedir(), '.cache/ms-playwright');
const chrome = readdirSync(cache).filter((d) => d.startsWith('chromium-')).map((d) => join(cache, d, 'chrome-linux64/chrome')).filter(existsSync).pop();
mkdirSync(out, { recursive: true });

// one browser per worker: a tab in the background stops rendering, so lazy images would stay blank
const launch = () => puppeteer.launch({ executablePath: chrome, args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
const jobs = pages.flatMap(([id, path]) => ['th', 'en'].flatMap((locale) => widths.map((width) => ({ id, path, locale, width }))));
const report = [];
async function worker() {
  const browser = await launch();
  const page = await browser.newPage();
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const phone = job.width < 768;
    await page.setViewport({ width: job.width, height: phone ? 780 : job.width < 1100 ? 1024 : 900, isMobile: phone, hasTouch: job.width < 1100, deviceScaleFactor: 1 });
    const errors = [];
    const onError = (e) => errors.push(String(e.message ?? e.text?.() ?? e));
    page.on('pageerror', onError);
    const url = `${base.replace(/\/$/, '')}/${job.locale === 'en' ? 'en/' : ''}${job.path}`;
    const response = await page.goto(url, { waitUntil: 'networkidle0', timeout: 45000 });
    await page.evaluate(async () => { // trigger lazy images, then return to the top
      document.querySelectorAll('.reveal').forEach((n) => n.classList.add('is-in'));
      for (let y = 0; y < Math.min(document.body.scrollHeight, 9000); y += 700) { scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 25)); }
      scrollTo({ top: 0, behavior: 'instant' });
      await document.fonts.ready;
      await new Promise((r) => setTimeout(r, 60));
      const inView = [...document.images].filter((i) => { const b = i.getBoundingClientRect(); return i.currentSrc && b.width && b.top < innerHeight * 1.5; });
      await Promise.race([Promise.all(inView.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 4000))]);
    });
    const found = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const seen = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && !el.closest('.visually-hidden, [hidden], .skip-link'); };
      const name = (el) => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).split(/\s+/)[0]}`;
      const inScroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX) && p !== document.body && p !== document.documentElement) return true; return false; };
      const uniq = (list) => [...new Set(list)].slice(0, 8);
      const all = [...document.body.querySelectorAll('*')].filter(seen);
      const inline = (el) => getComputedStyle(el).display === 'inline';
      return {
        overflow: document.documentElement.scrollWidth - vw,
        wide: uniq(all.filter((el) => el.getBoundingClientRect().right > vw + 1 && !inScroller(el)).map(name)),
        smallTargets: uniq(all.filter((el) => el.matches('a, button, select, input, summary') && !(el.matches('a') && inline(el))).filter((el) => { const r = el.getBoundingClientRect(); return r.height < 40 || r.width < 24; }).map((el) => `${name(el)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`)),
        smallText: uniq(all.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).filter((el) => parseFloat(getComputedStyle(el).fontSize) < 13).map((el) => `${name(el)} ${getComputedStyle(el).fontSize}`)),
        brokenImages: [...document.images].filter((i) => i.getAttribute('src') && i.complete && !i.naturalWidth).length,
        enlarged: uniq([...document.images].filter((i) => i.naturalWidth && i.dataset.w && i.getBoundingClientRect().width > Number(i.dataset.w) * 1.6).map((i) => `${i.dataset.w}→${Math.round(i.getBoundingClientRect().width)}`)),
      };
    });
    const file = `${job.id}-${job.locale}-${job.width}.png`;
    await page.screenshot({ path: join(out, file), fullPage: 'full' in opt });
    page.off('pageerror', onError);
    report.push({ ...job, status: response.status(), errors, ...found });
  }
  await browser.close();
}
await Promise.all(Array.from({ length: 5 }, worker));
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1));
const bad = report.filter((r) => r.overflow > 0 || r.errors.length || r.brokenImages || (r.width < 1100 && r.smallTargets.length) || r.smallText.length || r.enlarged.length);
for (const r of bad) console.log(`${r.id}-${r.locale}-${r.width}`, JSON.stringify({ overflow: r.overflow || undefined, wide: r.overflow > 0 ? r.wide : undefined, targets: r.width < 1100 && r.smallTargets.length ? r.smallTargets : undefined, text: r.smallText.length ? r.smallText : undefined, broken: r.brokenImages || undefined, enlarged: r.enlarged.length ? r.enlarged : undefined, errors: r.errors.length ? r.errors : undefined }));
console.log(`${report.length} page views, ${bad.length} with findings`);
