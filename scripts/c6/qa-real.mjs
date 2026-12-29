#!/usr/bin/env node
/**
 * Real-data QA of a staging build. It reads the frozen G2/C3 evidence directly — not the database,
 * the export or the field map — so a mapping or transform mistake cannot confirm itself.
 *
 * Usage: node scripts/c6/qa-real.mjs <dist-dir> [--no-browser]
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { decodeHTML } from 'entities';
import { DomUtils, parseDocument, Parser } from 'htmlparser2';
import { C3, G2, STAGING } from './config.mjs';

const dist = resolve(process.argv[2] ?? '');
if (!existsSync(join(dist, 'index.html'))) { console.error('usage: qa-real.mjs <dist-dir>'); process.exit(2); }
const browser = !process.argv.includes('--no-browser');
const SITE = (process.env.PLANTDB_SITE ?? 'https://numtip.github.io').replace(/\/$/, '');
const BASE = process.env.PLANTDB_BASE ?? '/PlantDb';
/** a release build must carry no staging marks; a preview must carry them all */
const PUBLIC = process.env.PLANTDB_PUBLIC === '1';
// where the photographs and translation files live, even when reports go elsewhere (mutation test)
const STAGING_SOURCE = process.env.PLANTDB_CONTENT_DIR ?? STAGING;

const results = [];
function check(name, failures, summary) {
  results.push({ name, status: failures.length ? 'FAIL' : 'PASS', summary, failures: failures.slice(0, 20), count: failures.length });
}

// ---------- evidence ----------
const jsonl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const source = jsonl(join(C3, 'normalized/items.normalized.jsonl'));
const g2items = new Map(jsonl(join(G2, 'canonical/items.jsonl')).map((i) => [Number(i.id), i]));
const g2cats = jsonl(join(G2, 'canonical/categories.jsonl'));
const relations = jsonl(join(G2, 'canonical/category_item.jsonl'));
const tags = jsonl(join(G2, 'canonical/tags.jsonl'));
const media = jsonl(join(C3, 'normalized/media.references.classified.jsonl')).filter((m) => Number(m.is_file_path) === 1);
const optionLabels = new Map();
for (const [type, group] of [['plant-ani', 'product'], ['plant-animal', 'product'], ['research', 'cookbook']]) {
  const config = JSON.parse(readFileSync(join(G2, `canonical/type-configs/media/zoo/applications/${group}/types/${type}.config`), 'utf8'));
  for (const [uuid, el] of Object.entries(config.elements)) {
    for (const o of Object.values(el.option ?? {})) if (o.value !== '') optionLabels.set(`${type}|${uuid}|${o.value}`, o.name);
  }
}

const id = (i) => Number(i.item_id);
const isPublic = (i) => Number(i.state) === 1 && Number(i.access) === 1;
const publicItems = source.filter((i) => isPublic(i) && id(i) !== 198);
const hidden = source.filter((i) => !isPublic(i));
const about = source.find((i) => id(i) === 198);
const SEG = { 1: 'plants', 2: 'animals', 3: 'research' };
const TEXT_TYPES = new Set(['text', 'textarea', 'select']);

// ---------- text helpers (deliberately separate from the exporter's transform) ----------
const squash = (s) => decodeHTML(s).normalize('NFC').replace(/[\s\u00a0\u200b]+/g, '');
const sourceText = (v) => squash(String(v).replace(/<\/?[a-zA-Z!][^>]*>/g, ''));
const pageText = (html) => squash(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ''));
const mainOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));

const walk = (dir) => readdirSync(dir).flatMap((e) => (statSync(join(dir, e)).isDirectory() ? walk(join(dir, e)) : [join(dir, e)]));
const files = walk(dist);
const pages = new Map(files.filter((f) => f.endsWith('.html')).map((f) => ['/' + relative(dist, f), readFileSync(f, 'utf8')]));
const pageOf = (locale, path) => pages.get(`${locale === 'en' ? '/en' : ''}/${path}/index.html`);
const LOCALES = ['th', 'en'];
const eachDetail = (fn) => {
  for (const item of publicItems) for (const locale of LOCALES) {
    const html = pageOf(locale, `${SEG[item.application_id]}/${item.alias}`);
    if (html) fn(item, locale, html);
  }
};

// ---------- structural comparison: text lines + emphasis and links, from a parsed tree ----------
const BLOCK = new Set(['p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'table', 'blockquote']);
const INLINE = new Set(['em', 'strong', 'i', 'b', 'u', 'sub', 'sup', 'a']);
const tight = (s) => s.normalize('NFC').replace(/[\s\u00a0\u200b]+/g, ''); // for already-decoded text
const textOf = (n) => (n.type === 'text' ? n.data : ['script', 'style'].includes(n.name) ? '' : (n.children ?? []).map(textOf).join(''));

function shape(root, isHtml) {
  let text = '';
  const marks = [];
  const visit = (n) => {
    if (n.type === 'text') { text += isHtml ? n.data.replace(/\s+/g, ' ') : n.data; return; }
    if (!n.name || n.name === 'script' || n.name === 'style') return;
    if (n.name === 'br') { text += '\n'; return; }
    if (BLOCK.has(n.name)) text += '\n';
    if (INLINE.has(n.name)) {
      const inner = tight(textOf(n));
      const href = n.name === 'a' ? n.attribs.href ?? '' : '';
      if (inner && (n.name !== 'a' || /^https?:\/\//i.test(href))) marks.push(`${n.name}|${inner}|${href}`);
    }
    for (const c of n.children ?? []) visit(c);
    if (BLOCK.has(n.name)) text += '\n';
  };
  for (const c of root.children ?? []) visit(c);
  return { lines: text.split('\n').map(tight).filter(Boolean), marks };
}
const keyOf = ({ lines, marks }) => JSON.stringify([lines, [...marks].sort()]);
const sourceShape = (v) => shape(parseDocument(String(v).replace(/\r\n?/g, '\n')), /<\/?[a-z][^>]*>/i.test(String(v)));
const elements = (root, test) => DomUtils.findAll(test, root.children);
const hasClass = (n, c) => (n.attribs.class ?? '').split(/\s+/).includes(c);
const parsed = new Map();
const domOf = (path) => {
  if (!parsed.has(path)) parsed.set(path, parseDocument(pages.get(path)));
  return parsed.get(path);
};
const pathOf = (locale, path) => `${locale === 'en' ? '/en' : ''}/${path}/index.html`;

// which legacy fields (by their label) each page row may show — written independently of field-map.mjs
const ROWS = {
  varietyNameTh: ['ชื่อพันธุ์'], varietyNameEn: ['ชื่อพันธุ์(Eng)'], titleTh: ['ชื่อเรื่อง(ไทย)'], titleEn: ['ชื่อเรื่อง(Eng)'],
  commonName: ['ชื่อสามัญ'], scientificName: ['ชื่อวิทยาศาสตร์'], family: ['วงศ์'], agency: ['หน่วยงาน'], abstract: ['บทคัดย่อ', 'Abstract'],
  botanicalTraits: ['ลักษณะทางพฤกษศาสตร์', 'ลักษณะทางพฤษศาสตร์'], varietyTraits: ['ลักษณะประจำพันธุ์'], agronomicTraits: ['ลักษณะทางเกษตรศาสตร์'],
  leafTraits: ['ลักษณะใบ'], floretCount: ['จำนวนดอกย่อย'], fruitTraits: ['ลักษณะผล'], history: ['แหล่งที่มา/ประวัติ'],
  nameOrigin: ['ที่มาของชื่อพันธุ์ และความใกล้ชิดกับพันธุ์อื่น'], certificationDate: ['วันที่รับรองพันธุ์'], recommendedArea: ['พื้นที่แนะนำ'],
  researchers: ['ชื่อผู้วิจัย(ไทย)', 'ชื่อผู้วิจัย(Eng)'], discoverer: ['ผู้ค้นพบ'], collector: ['ผู้รวบรวมพันธุ์'], improver: ['ผู้ปรับปรงพันธุ์'],
  developer: ['ผู้พัฒนาพันธุ์'], limitations: ['ข้อจำกัด'], importance: ['ความสำคัญ', 'หมายเหตุ/ความสำคัญ'],
};
const KEY_OF_LABEL = new Map(Object.entries(ROWS).flatMap(([k, labels]) => labels.map((l) => [l, k])));
const LABEL_LOCALE = { 'บทคัดย่อ': 'th', Abstract: 'en', 'ชื่อผู้วิจัย(ไทย)': 'th', 'ชื่อผู้วิจัย(Eng)': 'en' };

function valuesOf(item) {
  const out = [];
  for (const field of item.fields) {
    if (!TEXT_TYPES.has(field.field_type)) continue;
    const label = field.field_name.trim();
    for (const leaf of field.leaves_nonempty) {
      let value = leaf.value;
      if (field.field_type === 'select') {
        if (!leaf.path.startsWith('option')) continue;
        value = optionLabels.get(`${item.type}|${field.field_uuid}|${leaf.value}`);
        if (!value) continue;
      }
      const s = sourceShape(value);
      // a lone dash is the legacy form's "nothing here": kept in the database, not shown as a value
      if (s.lines.length && !/^[-–—]$/.test(s.lines.join(''))) out.push({ key: KEY_OF_LABEL.get(label), label, shape: s });
    }
  }
  return out;
}
const sourceValues = new Map(source.map((i) => [id(i), valuesOf(i)]));
// English copies: read from the translation files themselves, not from the database or the export
const lineText = (html) => sourceShape(html).lines.join('');
const english = new Map(); // source line → its English copy
// one Thai line can occur both with and without bold and be filed twice; both English forms count as one
const sameCopy = new Map();
{
  const dir = join(STAGING_SOURCE, 'translations');
  const segments = new Map(JSON.parse(readFileSync(join(dir, 'segments.json'), 'utf8')).map((s) => [s.n, s.text]));
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.tsv'))) for (const row of readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)) {
    const [thai, copy] = [lineText(segments.get(Number(row.slice(0, row.indexOf('\t'))))), lineText(row.slice(row.indexOf('\t') + 1))];
    if (english.has(thai)) sameCopy.set(copy, english.get(thai)); else english.set(thai, copy);
  }
}
const isThai = (x) => /[\u0E00-\u0E7F]/.test(x);
/** expected English lines for a source value; undefined when a Thai line has no English copy */
const englishLines = (lines) => { const out = lines.map((l) => (isThai(l) ? english.get(l) : l)); return out.includes(undefined) ? undefined : out; };
const manifest = JSON.parse(readFileSync(join(STAGING_SOURCE, 'media/manifest.json'), 'utf8'));
const photoIds = (item) => [...new Set((manifest.records[id(item)]?.photos ?? []).map((p) => manifest.files[p.path].sha256.slice(0, 16)))];
const NAME_KEYS = new Set(['varietyNameTh', 'varietyNameEn', 'titleTh', 'titleEn']);
const namesOf = (item, locale) => {
  const names = [tight(decodeHTML(item.name)), ...sourceValues.get(id(item)).filter((v) => NAME_KEYS.has(v.key)).map((v) => v.shape.lines.join(''))];
  return new Set([...names, ...(locale === 'en' ? names.map((n) => english.get(n)).filter(Boolean) : [])]);
};

// ---------- A. exactly the public records have pages ----------
{
  const failures = [];
  const expected = new Set(publicItems.flatMap((i) => LOCALES.map((l) => `${l === 'en' ? '/en' : ''}/${SEG[i.application_id]}/${i.alias}/index.html`)));
  const actual = [...pages.keys()].filter((p) => /^(\/en)?\/(plants|animals|research)\/[^/]+\/index\.html$/.test(p));
  for (const p of expected) if (!pages.has(p)) failures.push(`missing ${p}`);
  for (const p of actual) if (!expected.has(p)) failures.push(`unexpected ${p}`);
  check('record-pages', failures, `${publicItems.length} public records × 2 locales = ${expected.size} pages (expected 163 × 2)`);
  if (publicItems.length !== 163) check('public-count', [`public records ${publicItems.length} ≠ 163`], 'C4 acceptance count');
}

// ---------- B. unpublished records appear nowhere ----------
{
  const failures = [];
  const publicText = [
    ...[...publicItems, about].flatMap((i) => [tight(decodeHTML(i.name)), ...sourceValues.get(id(i)).map((v) => v.shape.lines.join(''))]),
    ...g2cats.map((c) => tight(c.name)), ...tags.filter((t) => !hidden.some((h) => id(h) === t.item_id)).map((t) => tight(t.name)),
  ].join('|');
  const samples = hidden.flatMap((i) => [
    { item: id(i), kind: 'name', text: tight(decodeHTML(i.name)), min: 4 },
    ...tags.filter((t) => t.item_id === id(i)).map((t) => ({ item: id(i), kind: 'tag', text: tight(t.name), min: 4 })),
    ...sourceValues.get(id(i)).map((v) => ({ item: id(i), kind: 'value', text: v.shape.lines.join(''), min: 12 })),
  ]).filter((x) => x.text.length >= x.min && !publicText.includes(x.text));
  for (const file of files.filter((f) => /\.(html|xml|json|js|mjs|txt)$/.test(f))) {
    const raw = readFileSync(file, 'utf8');
    const haystacks = [squash(raw), pageText(raw)];
    for (const i of hidden) {
      if (new RegExp(`/${i.alias}/|data-slug="${i.alias}"`).test(raw)) failures.push(`${relative(dist, file)} references unpublished item ${id(i)}`);
      if (new RegExp(`legacy:item:${id(i)}(?!\\d)`).test(raw)) failures.push(`${relative(dist, file)} carries provenance of ${id(i)}`);
    }
    for (const x of samples) if (haystacks.some((h) => h.includes(x.text))) failures.push(`${relative(dist, file)} contains a ${x.kind} of unpublished item ${x.item}`);
  }
  if (hidden.map(id).sort().join() !== '101,111') failures.push(`hidden set is ${hidden.map(id)}`);
  check('unpublished-hidden', failures, `items ${hidden.map(id).join(', ')} absent from every file (${samples.length} names, tags and values searched)`);
}

// ---------- C. item 198 is the About page, not a catalogue record ----------
{
  const failures = [];
  const shapes = sourceValues.get(198).length ? sourceValues.get(198).map((v) => v.shape)
    : about.fields.filter((f) => TEXT_TYPES.has(f.field_type)).flatMap((f) => f.leaves_nonempty.map((l) => sourceShape(l.value)));
  const expected = keyOf({ lines: shapes.flatMap((x) => x.lines), marks: shapes.flatMap((x) => x.marks) });
  for (const locale of LOCALES) {
    const regions = elements(domOf(pathOf(locale, 'about')), (n) => 'data-legacy' in n.attribs);
    if (regions.length !== 1) { failures.push(`${locale} about page has ${regions.length} legacy regions`); continue; }
    if (keyOf(shape(regions[0], true)) !== expected) failures.push(`${locale} about text is not exactly the source text`);
    const siblings = regions[0].parent.children.filter((n) => n.name && n !== regions[0]);
    if (!hasClass(regions[0].parent, 'about__source') || siblings.some((n) => !(n.name === 'p' && elements(n, (c) => hasClass(c, 'badge')).length === 1))) failures.push(`${locale} about source block holds text besides the source`);
    const copies = elements(domOf(pathOf(locale, 'about')), (n) => 'data-translation' in n.attribs);
    if (locale === 'th' ? copies.length : copies.length !== 1 || shape(copies[0], true).lines.join('|') !== englishLines(shapes.flatMap((x) => x.lines))?.join('|')) failures.push(`${locale} about page: English copy differs from the translation file`);
  }
  for (const [path, html] of pages) if (html.includes(`data-slug="${about.alias}"`) || path.includes(`/${about.alias}/`)) failures.push(`${path} lists item 198`);
  check('about-projection', failures, 'About pages hold exactly the item 198 text, which is listed in no catalogue');
}

// ---------- D. no silent loss: every source value is on the page ----------
{
  const failures = [];
  let asserted = 0;
  const localeOnly = { 'บทคัดย่อ': 'th', Abstract: 'en', 'ชื่อผู้วิจัย(ไทย)': 'th', 'ชื่อผู้วิจัย(Eng)': 'en' };
  const catName = new Map(g2cats.map((c) => [c.id, c.name]));
  eachDetail((item, locale, html) => {
    const text = pageText(mainOf(html));
    const expect = (value, label) => {
      const v = sourceText(value);
      if (!v) return;
      asserted += 1;
      if (!text.includes(v)) failures.push(`item ${id(item)} ${locale}: ${label} not on page`);
    };
    expect(item.name, 'record title');
    for (const t of tags.filter((t) => t.item_id === id(item))) expect(locale === 'en' ? english.get(tight(t.name)) ?? t.name : t.name, 'tag');
    for (const r of relations.filter((r) => r.item_id === id(item) && r.category_id)) { const c = catName.get(r.category_id); expect(locale === 'en' ? english.get(tight(c)) ?? c : c, 'category'); }
    for (const field of item.fields) {
      if (!TEXT_TYPES.has(field.field_type)) continue;
      if (localeOnly[field.field_name] && localeOnly[field.field_name] !== locale) continue;
      for (const leaf of field.leaves_nonempty) {
        if (field.field_type === 'select') {
          if (!leaf.path.startsWith('option')) continue;
          const label = optionLabels.get(`${item.type}|${field.field_uuid}|${leaf.value}`);
          if (label) expect(label, field.field_name);
        } else expect(leaf.value, field.field_name);
      }
    }
  });
  check('no-silent-loss', failures, `${asserted} source values found on their record pages`);
}

// ---------- D2. each row shows exactly its own field's values, with the same lines and emphasis ----------
{
  const failures = [];
  let regions = 0;
  const longText = publicItems.flatMap((i) => i.fields.filter((f) => f.field_type === 'textarea' && f.field_name !== 'ชื่อวิทยาศาสตร์')
    .flatMap((f) => f.leaves_nonempty.map((l) => ({ item: id(i), text: sourceShape(l.value).lines[0] ?? '' })))).filter((x) => x.text.length >= 40);
  for (const item of publicItems) for (const v of sourceValues.get(id(item))) if (!v.key) failures.push(`item ${id(item)}: a text field has no row (${v.label})`);
  eachDetail((item, locale) => {
    const dom = domOf(pathOf(locale, `${SEG[item.application_id]}/${item.alias}`));
    const where = `item ${id(item)} ${locale}`;
    const rows = new Map(elements(dom, (n) => n.name === 'dd' && 'data-field' in n.attribs)
      .map((dd) => [dd.attribs['data-field'], elements(dd, (n) => 'data-legacy' in n.attribs).map((n) => keyOf(shape(n, true)))]));
    const all = sourceValues.get(id(item));
    for (const key of new Set([...rows.keys(), ...all.map((v) => v.key)])) {
      let want = all.filter((v) => v.key === key);
      if (['researchers', 'abstract'].includes(key)) {
        const own = want.filter((v) => LABEL_LOCALE[v.label] === locale);
        if (own.length) want = own;
      }
      const expected = want.map((v) => keyOf(v.shape));
      const shown = rows.get(key) ?? [];
      regions += shown.length;
      const count = (list, x) => list.filter((y) => y === x).length;
      if (expected.some((x) => !shown.includes(x))) failures.push(`${where}: ${key} lacks a source value or its formatting`);
      if (shown.some((x) => count(shown, x) > count(expected, x))) failures.push(`${where}: ${key} shows text that is not that field's value`);
    }
    if (elements(dom, (n) => 'data-legacy' in n.attribs).length !== [...rows.values()].flat().length) failures.push(`${where}: legacy content outside a field row`);
    const names = namesOf(item, locale);
    const chipNodes = elements(dom, (n) => hasClass(n, 'detail__tags')).flatMap((n) => elements(n, (c) => hasClass(c, 'chip')));
    const chips = chipNodes.map((c) => tight(c.attribs['data-tag'] ?? textOf(c)));
    if (chipNodes.some((c) => { const src = tight(c.attribs['data-tag'] ?? ''); return tight(textOf(c)) !== (locale === 'en' && isThai(src) ? english.get(src) : src); })) failures.push(`${where}: a tag is not its source text or English copy`);
    const tagged = new Set(tags.filter((t) => t.item_id === id(item)).map((t) => tight(t.name)));
    if ([...new Set(chips)].sort().join('|') !== [...tagged].sort().join('|')) failures.push(`${where}: tags differ from the source`);
    for (const h of elements(dom, (n) => n.name === 'h1' || hasClass(n, 'detail__alt'))) if (!names.has(tight(textOf(h)))) failures.push(`${where}: heading is not one of the record's names`);
    const scientific = all.filter((v) => v.key === 'scientificName').map((v) => v.shape.lines.join(' '));
    for (const h of elements(dom, (n) => hasClass(n, 'detail__sci'))) {
      let rest = tight(textOf(h));
      for (const v of scientific) rest = rest.replace(tight(v), '');
      if (rest.replace(/·/g, '')) failures.push(`${where}: header scientific name differs from the source`);
    }
    const html = pageOf(locale, `${SEG[item.application_id]}/${item.alias}`);
    const outside = parseDocument(mainOf(html));
    for (const n of elements(outside, (x) => 'data-legacy' in x.attribs || 'data-translation' in x.attribs)) DomUtils.removeElement(n);
    const rest = tight(textOf(outside));
    const own = all.map((v) => v.shape.lines.join('')).join('|');
    for (const x of longText) if (x.item !== id(item) && !own.includes(x.text) && rest.includes(x.text)) failures.push(`${where}: carries text of item ${x.item}`);
  });
  check('field-exactness', failures, `${regions} field regions equal their source field (text, line breaks, emphasis, links)`);
}

// ---------- E. form markers and codes are not shown as data ----------
{
  const failures = [];
  const codes = new Set([...optionLabels.keys()].map((k) => k.split('|')[2]));
  let agencyRows = 0;
  eachDetail((item, locale, html) => {
    const rows = new Map([...html.matchAll(/<dd data-field="([a-zA-Z]+)"[^>]*>([\s\S]*?)<\/dd>/g)].map((m) => [m[1], pageText(m[2])]));
    const has = (name) => item.fields.filter((f) => f.field_name === name).some((f) => f.leaves_nonempty.some((l) =>
      f.field_type === 'select' ? l.path.startsWith('option') && optionLabels.has(`${item.type}|${f.field_uuid}|${l.value}`) : sourceText(l.value) !== ''));
    for (const [key, name] of [['agency', 'หน่วยงาน'], ['collector', 'ผู้รวบรวมพันธุ์']]) {
      if (rows.has(key) !== has(name)) failures.push(`item ${id(item)} ${locale}: ${key} row ${rows.has(key) ? 'shown without' : 'missing despite'} source data`);
    }
    if (rows.has('agency')) agencyRows += 1;
    for (const [key, value] of rows) {
      if (['agency', 'collector'].includes(key) && (value === '1' || codes.has(value) || /^\d+$/.test(value))) failures.push(`item ${id(item)} ${locale}: ${key} shows raw code "${value}"`);
    }
  });
  check('markers-and-codes', failures, `agency rows on ${agencyRows} pages, only where the source holds a real value`);
}

// ---------- F. legacy HTML is safe ----------
{
  const failures = [];
  const allowed = new Set(['p', 'br', 'em', 'strong', 'i', 'b', 'u', 'ul', 'ol', 'li', 'sub', 'sup', 'a', 'div']);
  let regions = 0;
  for (const [path, html] of pages) {
    let depth = 0;
    const parser = new Parser({
      onopentag(tag, attrs) {
        for (const [name, value] of Object.entries(attrs)) {
          if (/^on/.test(name)) failures.push(`${path}: event handler ${name} on <${tag}>`);
          if (/^\s*(javascript|data|vbscript):/i.test(value) && (name === 'href' || name === 'src')) failures.push(`${path}: unsafe ${name} on <${tag}>`);
        }
        if (['iframe', 'object', 'embed', 'base'].includes(tag)) failures.push(`${path}: <${tag}> present`);
        if (tag === 'img' && (depth > 0 || !(new RegExp(`^${BASE}/media/[0-9a-f]{16}-\\d+\\.webp$`).test(attrs.src ?? '') || new RegExp(`^${BASE}/logorae-\\d+\\.webp$`).test(attrs.src ?? '') || 'data-viewer-img' in attrs))) failures.push(`${path}: image from an unexpected source`);
        if (depth > 0) {
          depth += tag === 'br' ? 0 : 1;
          if (!allowed.has(tag)) failures.push(`${path}: <${tag}> inside legacy content`);
          const bad = Object.keys(attrs).filter((a) => !(tag === 'a' && (a === 'href' || a === 'rel')) && !a.startsWith('data-astro'));
          if (bad.length) failures.push(`${path}: attribute ${bad} on <${tag}> inside legacy content`);
          if (tag === 'a' && !/^https?:\/\//.test(attrs.href ?? '')) failures.push(`${path}: non-web link inside legacy content`);
        } else if ('data-legacy' in attrs || 'data-translation' in attrs) { depth = 1; regions += 1; }
      },
      onclosetag(tag) { if (depth > 0 && tag !== 'br') depth -= 1; },
    });
    parser.end(html);
    const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '');
    if (/&lt;\/?(p|br|em|strong|span|div|a|h\d)\b/i.test(visible)) failures.push(`${path}: markup shown to the reader as text`);
    if (/&amp;(nbsp|amp|quot|lt|gt);/.test(visible)) failures.push(`${path}: double-encoded entity shown`);
  }
  check('html-safety', failures, `${regions} legacy content regions parsed; allow-listed tags only`);
}

// ---------- G. no legacy media, hosts or foreign links leak ----------
{
  const failures = [];
  const paths = [...new Set(media.map((m) => m.value))];
  const sourceAll = readFileSync(join(C3, 'normalized/items.normalized.jsonl'), 'utf8');
  // the legacy server's host name, read from the evidence so it never appears in this repository
  const host = readFileSync(join(G2, 'raw/host-facts.txt'), 'utf8').match(/^target_hostname=(\S+)/m)?.[1] ?? '';
  const hosts = [host, host.split('.')[0]].filter((h) => h.length >= 5);
  if (!hosts.length) failures.push('host name not found in evidence');
  for (const file of files.filter((f) => /\.(html|xml|js|mjs|json|txt|css)$/.test(f))) {
    const raw = readFileSync(file, 'utf8');
    if (paths.some((p) => raw.includes(p))) failures.push(`${relative(dist, file)}: legacy media path`);
    const inSource = (x) => sourceAll.includes(x);
    if (/\b(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+\b|\/var\/www|\/home\/\w/.test(raw) || hosts.some((h) => raw.includes(h))) failures.push(`${relative(dist, file)}: internal host or path`);
    if ((raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? []).some((x) => !inSource(x))) failures.push(`${relative(dist, file)}: email address not in source`);
    if (!file.endsWith('.html')) continue;
    for (const m of raw.matchAll(/href="(https?:\/\/[^"]+)"/g)) {
      const url = decodeHTML(m[1]);
      if (!url.startsWith(SITE) && !sourceAll.includes(url.replace(/\/$/, ''))) failures.push(`${relative(dist, file)}: link not found in source`);
    }
  }
  check('no-leaks', failures, `${paths.length} legacy media paths absent; external links only if present in the source text`);
}

// ---------- H. category counts ----------
const children = (cid) => [cid, ...g2cats.filter((c) => c.parent === cid).flatMap((c) => children(c.id))];
const publicIds = new Set(publicItems.map(id));
const expectedCount = (c) => {
  const tree = new Set(children(c.id));
  return new Set(relations.filter((r) => tree.has(r.category_id) && publicIds.has(r.item_id)).map((r) => r.item_id)).size;
};
const browsable = g2cats.filter((c) => c.application_id !== 3);
{
  const failures = [];
  for (const c of browsable) for (const locale of LOCALES) {
    const html = pageOf(locale, `${SEG[c.application_id]}/category/${c.alias}`);
    if (!html) { failures.push(`no ${locale} page for category ${c.id}`); continue; }
    const shown = Number(html.match(/class="cat-hero__count"[^>]*>\D*(\d+)/)?.[1]);
    const matching = [...html.matchAll(/<div class="explorer__slot"[^>]*data-category="([^"]*)"/g)].filter((m) => m[1].split(' ').includes(c.alias)).length;
    if (shown !== expectedCount(c)) failures.push(`category ${c.alias} ${locale}: header ${shown}, source ${expectedCount(c)}`);
    if (matching !== expectedCount(c)) failures.push(`category ${c.alias} ${locale}: list holds ${matching}, source ${expectedCount(c)}`);
  }
  check('category-counts', failures, `${browsable.length} categories × 2 locales match the source tree`);
}

// ---------- H2. every listing holds exactly the right records, once each, under the right name ----------
{
  const failures = [];
  const bySlug = new Map(publicItems.map((i) => [i.alias, i]));
  const slotsOf = (path) => elements(domOf(path), (n) => hasClass(n, 'explorer__slot'));
  let listings = 0;
  const compare = (path, slots, expected) => {
    listings += 1;
    const got = slots.map((n) => n.attribs['data-slug']).sort();
    if (got.join('\n') !== [...expected].sort().join('\n')) failures.push(`${path}: lists ${got.length} records (${new Set(got).size} distinct), source expects ${expected.length}`);
  };
  for (const locale of LOCALES) {
    for (const app of [1, 2, 3]) {
      const path = pathOf(locale, SEG[app]);
      compare(path, slotsOf(path), publicItems.filter((i) => Number(i.application_id) === app).map((i) => i.alias));
    }
    const search = pathOf(locale, 'search');
    compare(search, slotsOf(search), publicItems.map((i) => i.alias));
    for (const c of browsable) {
      const path = pathOf(locale, `${SEG[c.application_id]}/category/${c.alias}`);
      const tree = new Set(children(c.id));
      const expected = [...new Set(relations.filter((r) => tree.has(r.category_id) && publicIds.has(r.item_id)).map((r) => r.item_id))]
        .map((i) => publicItems.find((p) => id(p) === i).alias);
      const slots = slotsOf(path);
      if (new Set(slots.map((n) => n.attribs['data-slug'])).size !== slots.length) failures.push(`${path}: a record is listed twice`);
      compare(path, slots.filter((n) => n.attribs['data-category'].split(' ').includes(c.alias)), expected);
    }
  }
  for (const path of pages.keys()) for (const n of slotsOf(path)) {
    const item = bySlug.get(n.attribs['data-slug']);
    if (!item) { failures.push(`${path}: lists a record that is not public`); continue; }
    const link = elements(n, (c) => c.name === 'a' && 'href' in c.attribs)[0];
    if (!link?.attribs.href.endsWith(`/${item.alias}/`)) failures.push(`${path}: card for ${id(item)} links elsewhere`);
    const titles = [n.attribs['data-name'] ?? '', ...elements(n, (c) => hasClass(c, 'card__title')).map(textOf)];
    if (titles.length < 2 || titles.some((x) => !namesOf(item, path.startsWith('/en/') ? 'en' : 'th').has(tight(x)))) failures.push(`${path}: card for ${id(item)} carries another name`);
  }
  check('listing-sets', failures, `${listings} listings hold exactly their source records`);
}

// ---------- I. localization and provenance ----------
{
  const failures = [];
  eachDetail((item, locale, html) => {
    if (!html.includes(`<html lang="${locale}"`)) failures.push(`item ${id(item)} ${locale}: wrong lang`);
    if (!html.includes(`legacy:item:${id(item)}<`)) failures.push(`item ${id(item)} ${locale}: provenance id missing`);
    if (!html.includes(g2items.get(id(item)).elements_sha256.slice(0, 16))) failures.push(`item ${id(item)} ${locale}: source hash missing`);
    const thaiTitle = /[\u0E00-\u0E7F]/.test(item.name);
    const hasEnglishName = item.fields.some((f) => ['ชื่อพันธุ์(Eng)', 'ชื่อเรื่อง(Eng)'].includes(f.field_name) && f.leaves_nonempty.length);
    const notice = /<p class="detail__notice"[^>]*data-unreviewed/.test(html);
    if (locale === 'en' && thaiTitle && !hasEnglishName && !notice) failures.push(`item ${id(item)} en: translated name without the unreviewed notice`);
    if (locale === 'th' && /data-translation|data-unreviewed/.test(html)) failures.push(`item ${id(item)} th: translation shown on the Thai page`);
  });
  for (const [path, html] of pages) {
    if (/demo-fixture|demo:item:|ข้อมูลตัวอย่างเพื่อการออกแบบ|Demo content for design review|design preview/.test(html)) failures.push(`${path}: demo wording on real data`);
    const marked = html.includes('class="staging-banner"') && /content="noindex, nofollow"/.test(html);
    if (PUBLIC ? /staging-banner|data-staging|noindex, nofollow|ระบบทดสอบภายใน|Internal (staging|preview)/.test(html) : !marked) failures.push(`${path}: ${PUBLIC ? 'staging marks in a release build' : 'missing staging banner or noindex'}`);
    const wanted = path.startsWith('/en/') ? 'Plant and Animal Varieties Database: Maejo University' : 'ฐานข้อมูลพันธุ์พืชและพันธุ์สัตว์ : มหาวิทยาลัยแม่โจ้';
    const brand = elements(domOf(path), (n) => hasClass(n, 'brand__title')).map((n) => textOf(n).replace(/\s+/g, ' ').trim());
    if (brand.join('|') !== wanted) failures.push(`${path}: header title is not the owner's wording`);
  }
  check('localization-provenance', failures, `lang, fallback badge, provenance id + hash, staging marking on ${pages.size} pages`);
}

// ---------- K. English copies: complete, exactly as filed, and always marked unreviewed ----------
{
  const failures = [];
  let copies = 0;
  const thaiByNature = new Set(['varietyNameTh', 'titleTh', 'researchers', 'abstract']);
  eachDetail((item, locale, html) => {
    if (locale !== 'en') return;
    const where = `item ${id(item)} en`;
    const dom = domOf(pathOf(locale, `${SEG[item.application_id]}/${item.alias}`));
    let marked = 0;
    for (const dd of elements(dom, (n) => n.name === 'dd' && 'data-field' in n.attribs)) {
      const key = dd.attribs['data-field'];
      const shown = elements(dd, (n) => 'data-translation' in n.attribs);
      const thai = elements(dd, (n) => 'data-legacy' in n.attribs).map((n) => shape(n, true).lines).filter((l) => l.some(isThai));
      if (thaiByNature.has(key)) { if (shown.length) failures.push(`${where}: ${key} should not be translated`); continue; }
      const want = thai.map((l) => englishLines(l)?.join('|')).sort();
      const got = shown.map((n) => shape(n, true).lines.map((l) => sameCopy.get(l) ?? l).join('|')).sort();
      copies += got.length;
      if (want.join('\n') !== got.join('\n')) failures.push(`${where}: ${key} English copy is missing or differs from the translation file`);
      if (got.some(isThai)) failures.push(`${where}: ${key} English copy still holds Thai`);
      if (shown.some((n) => n.attribs['data-translation'] !== 'approved')) {
        marked += 1;
        if (!elements(dd, (n) => n.name === 'summary').some((n) => /Unreviewed translation/.test(textOf(n)))) failures.push(`${where}: ${key} translation is not marked unreviewed`);
      }
    }
    if (marked && !/data-unreviewed/.test(html)) failures.push(`${where}: no unreviewed notice`);
  });
  check('translations', failures, `${copies} English field copies match the translation files and are marked unreviewed`);
}

// ---------- L. photographs: each record shows its own originals, all of them, in order ----------
{
  const failures = [];
  let shown = 0;
  const idOf = (n) => n.attribs.src?.match(/\/media\/([0-9a-f]{16})-/)?.[1];
  eachDetail((item, locale) => {
    const where = `item ${id(item)} ${locale}`;
    const dom = domOf(pathOf(locale, `${SEG[item.application_id]}/${item.alias}`));
    const got = elements(dom, (n) => n.name === 'a' && 'data-main' in n.attribs).map((n) => idOf(elements(n, (x) => x.name === 'img')[0]));
    shown += got.length;
    if (got.join() !== photoIds(item).join()) failures.push(`${where}: photographs differ from the manifest`);
    if (elements(dom, (n) => hasClass(n, 'gallery')).some((g) => elements(g, (n) => n.name === 'img' && 'data-w' in n.attribs).some((n) => !n.attribs.alt))) failures.push(`${where}: photograph without a text alternative`);
  });
  const bySlug = new Map(publicItems.map((i) => [i.alias, i]));
  for (const [path] of pages) for (const card of elements(domOf(path), (n) => hasClass(n, 'card') && n.name === 'article')) {
    const slug = elements(card, (n) => n.name === 'a')[0]?.attribs.href.split('/').at(-2);
    const img = elements(card, (n) => n.name === 'img')[0];
    if (!img || idOf(img) !== photoIds(bySlug.get(slug))[0]) failures.push(`${path}: card ${slug} shows another record's photograph`);
  }
  for (const [path] of pages) for (const li of elements(domOf(path), (n) => hasClass(n, 'wall')).flatMap((w) => elements(w, (n) => n.name === 'a'))) {
    const item = bySlug.get(li.attribs.href.split('/').at(-2));
    if (idOf(elements(li, (n) => n.name === 'img')[0]) !== photoIds(item)[0]) failures.push(`${path}: wall photograph does not belong to its record`);
  }
  const served = new Set(files.filter((f) => /\/media\/[^/]+$/.test(f)).map((f) => f.split('/').at(-1)));
  const allowed = new Set(publicItems.flatMap(photoIds));
  for (const f of served) if (!allowed.has(f.slice(0, 16))) failures.push(`served image ${f} belongs to no public record`);
  for (const [path, html] of pages) for (const m of html.matchAll(/\/media\/([0-9a-f]{16}-\d+\.webp)/g)) if (!served.has(m[1])) failures.push(`${path}: image file missing`);
  const missing = publicItems.filter((i) => !photoIds(i).length).map(id);
  if (missing.length) failures.push(`records without a photograph: ${missing}`);
  check('photographs', failures, `${shown} gallery photographs on record pages match the manifest; ${served.size} image files, none from unpublished records`);
}

// ---------- J. the shipped search and filters, in a real browser ----------
if (browser) {
  const failures = [];
  const cache = join(homedir(), '.cache/ms-playwright');
  const chrome = readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().map((d) => join(cache, d, 'chrome-linux64/chrome')).filter(existsSync).pop();
  const serve = mkdtempSync(join(tmpdir(), 'plantdb-qa-'));
  mkdirSync(join(serve, BASE, '..'), { recursive: true });
  symlinkSync(dist, join(serve, BASE));
  const port = 8300 + Math.floor(Math.random() * 500);
  const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', serve], { stdio: 'ignore' });
  let cases = 0;
  try {
    for (let i = 0; i < 50; i += 1) {
      try { if ((await fetch(`http://127.0.0.1:${port}${BASE}/`)).ok) break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    const visible = (path) => {
      const dom = execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=5000', '--dump-dom', `http://127.0.0.1:${port}${BASE}/${path}`],
        { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      cases += 1;
      return [...dom.matchAll(/<div class="explorer__slot"[^>]*data-slug="([^"]*)"[^>]*>/g)].filter((m) => !/\shidden(=""|\s|>)/.test(m[0])).map((m) => m[1]);
    };
    for (const c of browsable) {
      const n = visible(`${SEG[c.application_id]}/category/${c.alias}/`).length;
      if (n !== expectedCount(c)) failures.push(`category ${c.alias}: browser shows ${n}, source ${expectedCount(c)}`);
    }
    const value = (item, name) => item.fields.filter((f) => f.field_name === name).flatMap((f) => f.leaves_nonempty.map((l) => decodeHTML(String(l.value).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()))[0];
    const searches = [];
    for (const app of [1, 2, 3]) {
      const sample = publicItems.filter((i) => Number(i.application_id) === app);
      searches.push({ locale: '', q: sample[0].name, want: sample[0].alias }, { locale: 'en/', q: sample.at(-1).name, want: sample.at(-1).alias });
      const sci = sample.find((i) => value(i, 'ชื่อวิทยาศาสตร์'));
      if (sci) searches.push({ locale: 'en/', q: value(sci, 'ชื่อวิทยาศาสตร์'), want: sci.alias });
      const common = sample.find((i) => value(i, 'ชื่อสามัญ'));
      if (common) searches.push({ locale: '', q: value(common, 'ชื่อสามัญ'), want: common.alias });
    }
    for (const s of searches) {
      if (!visible(`${s.locale}search/?q=${encodeURIComponent(s.q)}`).includes(s.want)) failures.push(`search ${s.locale || 'th/'} did not return ${s.want}`);
    }
    for (const i of hidden) if (visible(`search/?q=${encodeURIComponent(i.name)}`).includes(i.alias)) failures.push(`search returns unpublished ${id(i)}`);
    if (visible('search/?q=zzzzqqqq').length !== 0) failures.push('nonsense query returned results');
    if (visible('search/').length !== publicItems.length) failures.push('empty query does not list every public record');
  } finally {
    server.kill();
    rmSync(serve, { recursive: true, force: true });
  }
  check('browser-search-and-filters', failures, `${cases} real-browser page runs`);
}

// ---------- report ----------
const failed = results.filter((r) => r.status === 'FAIL');
mkdirSync(join(STAGING, 'reports'), { recursive: true });
writeFileSync(join(STAGING, 'reports/qa-real.json'), JSON.stringify({ generatedAt: new Date().toISOString(), dist, results }, null, 2), { mode: 0o600 });
for (const r of results) {
  console.log(`${r.status === 'PASS' ? '✓' : '✗'} ${r.name}: ${r.summary}${r.count ? ` — ${r.count} failure(s)` : ''}`);
  for (const f of r.failures.slice(0, 5)) console.log(`      ${f}`);
}
console.log(failed.length ? 'REAL-DATA QA: FAIL' : 'REAL-DATA QA: PASS');
process.exit(failed.length ? 1 : 0);
