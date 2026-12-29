#!/usr/bin/env node
/** Lighthouse on the private staging site. SEO is skipped: staging is noindex on purpose. Usage: lighthouse-real.mjs <base-url> */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { STAGING } from '../c6/config.mjs';

const base = process.argv[2].replace(/\/$/, '');
const out = join(STAGING, 'reports/c7/lighthouse');
mkdirSync(out, { recursive: true });
const cache = join(homedir(), '.cache/ms-playwright');
const CHROME_PATH = readdirSync(cache).filter((d) => d.startsWith('chromium-')).map((d) => join(cache, d, 'chrome-linux64/chrome')).filter(existsSync).pop();
const { items } = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8'));
const record = items.find((i) => i.kind === 'plant' && i.photos.length > 2 && !i.photos[0].whole);
const jobs = [['home-th', ''], ['home-en', 'en/'], ['plants-en', 'en/plants/'], ['record-en', `en/plants/${record.slug}/`], ['search-th', 'search/']].flatMap(([id, p]) => [[id, p, 'mobile'], [id, p, 'desktop']]);
let low = 0;
// one at a time: parallel runs would compete for the processor and understate performance
for (const [id, path, form] of jobs) {
  const file = join(out, `${id}-${form}.json`);
  await promisify(execFile)('npx', ['lighthouse', `${base}/${path}`, '--quiet', '--output=json', `--output-path=${file}`, '--only-categories=performance,accessibility,best-practices', ...(form === 'desktop' ? ['--preset=desktop'] : []), '--chrome-flags=--headless=new --no-sandbox --disable-gpu'], { env: { ...process.env, CHROME_PATH } });
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const s = Object.values(r.categories).map((c) => Math.round(c.score * 100));
  if (Math.min(...s) < 90) low += 1;
  console.log(`${id} ${form}: performance ${s[0]}, accessibility ${s[1]}, best practices ${s[2]} | LCP ${r.audits['largest-contentful-paint'].displayValue}, CLS ${r.audits['cumulative-layout-shift'].displayValue}, TBT ${r.audits['total-blocking-time'].displayValue}`);
}
console.log(low ? `${low} run(s) below 90` : 'all runs 90 or above');
