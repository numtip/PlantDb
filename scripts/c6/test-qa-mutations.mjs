#!/usr/bin/env node
/**
 * Does the real-data QA actually fail when something is wrong? Plants one defect at a time in a
 * private copy of the live release and expects the named check to fail.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertOutsideGit, C3, G2, STAGING } from './config.mjs';

assertOutsideGit(STAGING);
const release = join(STAGING, 'current');
const work = join(STAGING, 'mutation');
const data = JSON.parse(readFileSync(join(STAGING, 'export/site-data.json'), 'utf8'));
const source = readFileSync(join(C3, 'normalized/items.normalized.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);

const plant = data.items.find((i) => i.kind === 'plant' && i.detail.sections.some((s) => s.rows.some((r) => r.key === 'agency')));
const page = `plants/${plant.slug}/index.html`;
const unpublished = source.find((i) => Number(i.item_id) === 101);
const mediaPath = readFileSync(join(C3, 'normalized/media.references.classified.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).find((m) => Number(m.is_file_path) === 1).value;
const category = data.categories.find((c) => c.slug === 'horticulture');
const other = source.find((i) => Number(i.item_id) === 111);
const tagRows = readFileSync(join(G2, 'canonical/tags.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const hiddenTag = tagRows.find((t) => t.item_id === 101 && !tagRows.some((o) => o.name === t.name && o.item_id !== 101))?.name;
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const valueOf = (item, key) => item.detail.sections.flatMap((sec) => sec.rows).find((r) => r.key === key)?.entries[0]?.html;
const richPlant = data.items.find((i) => i.kind === 'plant' && /<br|<p>/.test(valueOf(i, 'botanicalTraits') ?? ''));
const rich = `plants/${richPlant.slug}/index.html`;
const foreign = data.items.filter((i) => i.slug !== plant.slug).map((i) => valueOf(i, 'history'))
  .find((v) => v && v.replace(/<[^>]+>/g, '').length > 80 && !JSON.stringify(plant).includes(JSON.stringify(v).slice(1, -1)));
const tree = new Set([category.slug]);
for (let size = 0; size !== tree.size;) { size = tree.size; data.categories.filter((c) => tree.has(c.parentSlug)).forEach((c) => tree.add(c.slug)); }
const inCategory = data.items.find((i) => i.kind === 'plant' && tree.has(i.categorySlug)).slug;
const outsideCategory = data.items.find((i) => i.kind === 'plant' && !tree.has(i.categorySlug)).slug;

const edit = (file, fn) => (dir) => {
  const path = join(dir, file);
  const before = readFileSync(path, 'utf8');
  const after = fn(before);
  if (after === before) throw new Error(`mutation had no effect on ${file}`);
  writeFileSync(path, after);
};
const inValue = (extra) => edit(page, (h) => h.replace(/(<div class="record-value[^>]*data-legacy[^>]*>)/, `$1${extra}`));

const mutations = [
  ['a field value disappears', 'no-silent-loss', edit(page, (h) => h.replace(/(<dd data-field="family"[^>]*>)[\s\S]*?(<\/dd>)/, '$1$2'))],
  ['unpublished record gets a page', 'record-pages', (dir) => cpSync(join(dir, `plants/${plant.slug}`), join(dir, `plants/${unpublished.alias}`), { recursive: true })],
  ['unpublished record gets listed', 'unpublished-hidden', edit('search/index.html', (h) => h.replace(`data-slug="${plant.slug}"`, `data-slug="${unpublished.alias}"`))],
  ['About page loses the source text', 'about-projection', edit('about/index.html', (h) => h.replace(/<div data-legacy[\s\S]*?<\/article>/, '</article>'))],
  ['script injected into legacy text', 'html-safety', inValue('<script>alert(1)</script>')],
  ['event handler in legacy text', 'html-safety', inValue('<em onclick="alert(1)">x</em>')],
  ['markup shown as text', 'html-safety', inValue('&lt;p&gt;x')],
  ['legacy media path leaks', 'no-leaks', inValue(mediaPath)],
  ['raw agency code shown', 'markers-and-codes', edit(page, (h) => h.replace(/(<dd data-field="agency"[^>]*>)[\s\S]*?(<\/dd>)/, '$1<div>1</div>$2'))],
  ['category count drifts', 'category-counts', edit(`plants/category/${category.slug}/index.html`, (h) => h.replace(/(class="cat-hero__count"[^>]*>\D*)\d+/, '$1999'))],
  ['C5 filter bug returns (leaf category only)', 'category-counts', edit(`plants/category/${category.slug}/index.html`, (h) => h.replace(/data-category="[^"]* ([^" ]+)"/g, 'data-category="$1"'))],
  ['staging marking removed', 'localization-provenance', edit(page, (h) => h.replace('class="staging-banner"', 'class="x"'))],
  ['provenance hash removed', 'localization-provenance', edit(page, (h) => h.replaceAll(plant.provenance.note.slice(0, 16), ''))],
  // the ten defects an independent review planted and the earlier checks let through
  ["unpublished 111's name on a record page", 'unpublished-hidden', edit(page, (h) => h.replace('</main>', `<p>${esc(other.name)}</p></main>`))],
  ['unpublished names and tag on the search page', 'unpublished-hidden', edit('search/index.html', (h) => h.replace('</main>', `<p>${esc(unpublished.name)} ${esc(other.name)} ${esc(hiddenTag ?? '')}</p></main>`))],
  ['family and scientific name swapped', 'field-exactness', edit(page, (h) => h.replace('data-field="family"', 'data-field="TMP"').replace('data-field="scientificName"', 'data-field="family"').replace('data-field="TMP"', 'data-field="scientificName"'))],
  ['line breaks and emphasis removed', 'field-exactness', (dir) => edit(rich, (h) => h.replace(/<br\s*\/?>|<\/?(p|em|strong|b|i|u|sub|sup)>/g, ''))(dir)],
  ["another record's text appended", 'field-exactness', inValue(foreign)],
  ["another record's text appended outside the fields", 'field-exactness', edit(page, (h) => h.replace('</main>', `<p>${foreign}</p></main>`))],
  ['wrong record in a category, same count', 'listing-sets', edit(`plants/category/${category.slug}/index.html`, (h) => h.replace(`data-slug="${inCategory}"`, `data-slug="${outsideCategory}"`))],
  ['invented About text', 'about-projection', edit('about/index.html', (h) => h.replace(/(<div[^>]*data-legacy[^>]*>)/, '$1<p>ข้อความที่แต่งขึ้นเพื่อทดสอบ</p>'))],
  ['duplicated About text', 'about-projection', edit('about/index.html', (h) => h.replace(/(<div[^>]*data-legacy[^>]*>[\s\S]*?<\/div>)/, '$1$1'))],
  ['record replaced by a duplicate in a listing', 'listing-sets', edit('plants/index.html', (h) => h.replace(`data-slug="${inCategory}"`, `data-slug="${outsideCategory}"`))],
  ['a card shows another record title', 'listing-sets', edit('plants/index.html', (h) => h.replace(/(class="card__title"[^>]*>\s*<a[^>]*>)[^<]*/, `$1${esc(other.name)}`))],
  ['invented tag on a record page', 'field-exactness', edit(page, (h) => h.replace('</main>', '<p class="detail__tags"><span class="chip">zz-invented</span></p></main>'))],
  ['email address and private IP inserted', 'no-leaks', edit(page, (h) => h.replace('</main>', `<p>someone${'@'}canary.invalid ${[10, 9, 8, 7].join('.')}</p></main>`))],
];

let failures = 0;
for (const [label, expected, mutate] of mutations) {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const dir = join(work, 'dist');
  cpSync(release, dir, { recursive: true, dereference: true });
  mutate(dir);
  let output = '';
  let exit = 0;
  try { output = execFileSync('node', ['scripts/c6/qa-real.mjs', dir, '--no-browser'], { encoding: 'utf8', env: { ...process.env, PLANTDB_STAGING_DIR: work } }); }
  catch (error) { output = String(error.stdout); exit = error.status; }
  const caught = exit === 1 && output.includes(`✗ ${expected}:`);
  if (!caught) failures += 1;
  console.log(`${caught ? '✓ caught' : '✗ MISSED'}  ${label} → ${expected}`);
}
rmSync(work, { recursive: true, force: true });
console.log(failures ? `MUTATION TEST: FAIL (${failures} missed)` : `MUTATION TEST: PASS (${mutations.length}/${mutations.length} detected)`);
process.exit(failures ? 1 : 0);
