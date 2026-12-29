#!/usr/bin/env node
/**
 * Requests every address found on the legacy site from a server that runs the new configuration, and
 * follows it: each must end on a working new page (or "gone" for template samples) in one redirect.
 * Usage: PLANTDB_BASE=/path check-redirects.mjs <origin>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { G2, STAGING } from '../c6/config.mjs';
import { GONE, MENU } from './legacy-pages.mjs';

const origin = process.argv[2];
const BASE = process.env.PLANTDB_BASE;
const LEGACY = process.env.PLANTDB_LEGACY_BASE ?? '/dbplant';
const index = JSON.parse(readFileSync(join(STAGING, 'live/pages.json'), 'utf8'));
const { items } = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8'));
const SEG = { plant: 'plants', animal: 'animals', research: 'research' };
const pageOf = new Map(items.map((i) => [i.slug, `/${SEG[i.kind]}/${i.slug}/`]));
const problems = [];
const tally = {};
const get = (url) => fetch(url, { redirect: 'manual' });
const count = (k) => { tally[k] = (tally[k] ?? 0) + 1; };

async function expect(path, kind, test) {
  const res = await get(origin + path);
  const to = res.headers.get('location')?.replace(origin, '') ?? '';
  count(kind);
  if (kind === 'gone') { if (res.status !== 410) problems.push(`${path}: ${res.status}, expected 410`); return; }
  if (kind === 'hidden') { if (res.status !== 404) problems.push(`${path}: ${res.status}, expected 404`); return; }
  if (path === to || (res.status === 200 && kind === 'home')) return;
  if (res.status !== 301) { problems.push(`${path}: ${res.status}, expected a permanent redirect`); return; }
  if (!to.startsWith(`${BASE}/`) || !test(to.slice(BASE.length))) { problems.push(`${path}: goes to ${to}`); return; }
  const final = await get(origin + to);
  if (final.status !== 200) problems.push(`${path}: its target answers ${final.status}`);
}

const jobs = [];
for (const url of Object.keys(index)) {
  const path = new URL(url).pathname;
  const inner = decodeURIComponent(path.slice(LEGACY.length)).replace(/^\/(index\.php)?\/?/, '');
  const record = inner.match(/\/item\/([^/]+)$/)?.[1];
  const tag = inner.match(/\/tag\/([^/]+)$/)?.[1];
  if (record) jobs.push([path, 'record', (to) => to === pageOf.get(record)]);
  else if (tag) jobs.push([path, 'tag', (to) => new URLSearchParams(to.split('?')[1]).get('q') === tag]);
  else if (/\/category\//.test(inner)) jobs.push([path, 'category', (to) => /^\/(plants|animals)\/category\/|^\/research\/$/.test(to)]);
  else if (inner === '') jobs.push([path, 'home', (to) => to === '/']);
  else {
    const menu = MENU[inner] ?? MENU[inner.replace(/\/\d+$/, '')];
    if (menu !== undefined) jobs.push([path, 'menu', (to) => to === `/${menu}`]);
    else if (GONE.some((g) => inner.startsWith(g))) jobs.push([path, 'gone']);
    else problems.push(`${path}: no rule for this address`);
  }
}
// addresses with a query string, and the two unpublished records, which must not be revealed
for (const i of items.slice(0, 20)) jobs.push([`${LEGACY}/index.php?option=com_zoo&task=item&item_id=${i.legacyId}&Itemid=1`, 'item_id', (to) => to === pageOf.get(i.slug)]);
jobs.push([`${LEGACY}/index.php/smartsearch?q=mango&Itemid=9`, 'search', (to) => to === '/search/?q=mango']);
for (const line of readFileSync(join(G2, 'canonical/items.jsonl'), 'utf8').split('\n').filter(Boolean)) {
  const i = JSON.parse(line);
  if (Number(i.state) === 0) jobs.push([`${LEGACY}/index.php/horticulture/item/${i.alias}`, 'hidden'], [`${LEGACY}/index.php?option=com_zoo&item_id=${i.id}`, 'home', (to) => to === '/']);
}
const queue = [...jobs];
await Promise.all(Array.from({ length: 8 }, async () => { for (let j = queue.shift(); j; j = queue.shift()) await expect(...j); }));

// headers, not-found pages and files
const head = async (path) => { const r = await get(origin + BASE + path); await r.arrayBuffer(); return r; };
const [home, en404, th404, dot] = await Promise.all(['/', '/en/none/', '/none/', '/.env'].map(head));
const html = await (await get(`${origin}${BASE}/`)).text();
const asset = await get(origin + html.match(/\/[^"]*\/_astro\/[^"]+\.css/)[0]);
const photo = await get(origin + html.match(/\/[^"\s]*\/media\/[^"\s]+\.webp/)[0]);
const want = (ok, text) => { if (!ok) problems.push(text); };
want(/script-src 'self';/.test(home.headers.get('content-security-policy') ?? ''), 'no content security policy');
want(home.headers.get('cache-control') === 'no-cache', 'pages should be revalidated');
want(/immutable/.test(asset.headers.get('cache-control') ?? '') && /immutable/.test(photo.headers.get('cache-control') ?? ''), 'assets should be cached');
want(photo.headers.get('content-type') === 'image/webp', 'photographs have the wrong type');
want(en404.status === 404 && th404.status === 404, 'unknown pages should answer 404');
want(/<html lang="en"/.test(await (await get(`${origin}${BASE}/en/none/`)).text()), 'English not-found page missing');
want([403, 404].includes(dot.status), 'dot files are reachable');
want(!/<script(?![^>]*(src=|application\/json))/.test(html), 'inline script: the security policy would block it');

console.log('old addresses checked:', Object.entries(tally).map(([k, n]) => `${k} ${n}`).join(', '));
for (const p of problems.slice(0, 20)) console.log('  ✗', p);
console.log(problems.length ? `REDIRECTS AND HEADERS: FAIL (${problems.length})` : 'REDIRECTS AND HEADERS: PASS');
process.exit(problems.length ? 1 : 0);
