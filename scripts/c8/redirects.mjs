#!/usr/bin/env node
/**
 * Writes the redirect tables for the web server into <out-dir> (private: they contain record addresses).
 *   pages.map    legacy page → new page        records.map  legacy record alias → new page
 *   ids.map      legacy item_id → new page     categories.map  legacy category alias → new page
 * Usage: redirects.mjs <out-dir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertOutsideGit, STAGING } from '../c6/config.mjs';
import { MENU } from './legacy-pages.mjs';

const out = resolve(process.argv[2] ?? '');
assertOutsideGit(out);
mkdirSync(out, { recursive: true });
const { items, categories } = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8'));
const SEG = { plant: 'plants', animal: 'animals', research: 'research' };
const write = (name, pairs) => {
  const keys = new Set();
  for (const [key, to] of pairs) {
    if (keys.has(key) || /\s/.test(key + to)) throw new Error(`${name}: duplicate or unusable key`);
    keys.add(key);
  }
  writeFileSync(join(out, name), `${pairs.map((p) => p.join(' ')).join('\n')}\n`);
  return `${name} ${pairs.length}`;
};
const at = (path) => `/${path}`;
console.log([
  write('pages.map', Object.entries(MENU).filter(([k]) => k).map(([k, to]) => [k, at(to)])),
  write('records.map', items.map((i) => [i.slug, at(`${SEG[i.kind]}/${i.slug}/`)])),
  write('ids.map', [...items.map((i) => [String(i.legacyId), at(`${SEG[i.kind]}/${i.slug}/`)]), ['198', at('about/')]]),
  write('categories.map', categories.map((c) => [c.slug, at(c.kind === 'research' ? 'research/' : `${SEG[c.kind]}/category/${c.slug}/`)])),
].join(' · '));
