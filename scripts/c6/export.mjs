#!/usr/bin/env node
/**
 * Staging database → site-data.json (private, outside git) consumed by the Astro build.
 * Only public-visibility records are written; all legacy HTML is sanitised here.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertOutsideGit, G2, STAGING } from './config.mjs';
import { PAIRED_KEYS, SECTIONS } from './field-map.mjs';
import { CATEGORY_LEAD, WHOLE, WALL } from '../c7/photo-notes.mjs';
import { query } from './lib/pg.mjs';
import { detectLocale, sanitizeRich, toPlain } from './lib/transform.mjs';
import { translateHtml } from '../c7/lib/translate.mjs';

assertOutsideGit(STAGING);
const manifest = JSON.parse(readFileSync(join(G2, 'MANIFEST.json'), 'utf8'));
const KIND = { 1: 'plant', 2: 'animal', 3: 'research' };

const text = (value, locale, provenance) => ({ value, locale, reviewStatus: 'source', provenance });
const localized = (pairs, provenance) => Object.fromEntries(
  Object.entries(pairs).filter(([, v]) => v).map(([locale, v]) => [locale, text(v, locale, provenance)]));
// English copy per source line; 'in-review' until a person approves it. Source text is never replaced.
const memory = new Map(query("SELECT source_text s, value v, review_status r FROM translation WHERE locale = 'en'").map((t) => [t.s, t]));
const status = new Map(); // translated html → weakest review status of its lines
function toEnglish(html) {
  let weakest = 'approved';
  const out = translateHtml(html, (line) => { const t = memory.get(line); if (t && t.r !== 'approved') weakest = 'in-review'; return t?.v; });
  if (out === null) { missing.add(html); return undefined; }
  const clean = sanitizeRich(out);
  status.set(clean, weakest);
  return clean;
}
const missing = new Set();
/** plain-text English for names and labels */
function plainEnglish(thai, provenance) {
  const html = thai && toEnglish(sanitizeRich(thai));
  return html ? { value: toPlain(html), locale: 'en', reviewStatus: status.get(html), provenance } : undefined;
}
const photosOf = new Map();
const web = JSON.parse(readFileSync(join(STAGING, 'media/web.json'), 'utf8'));
for (const p of query('SELECT item_id, sha256 FROM item_photo ORDER BY item_id, position')) {
  const { id, width, height, widths } = web[p.sha256];
  const list = photosOf.get(p.item_id) ?? photosOf.set(p.item_id, []).get(p.item_id);
  if (!list.some((x) => x.id === id)) list.push({ id, width, height, widths, whole: WHOLE.has(p.item_id) });
}

const unique = (list) => [...new Set(list.filter(Boolean))];

const categoryRows = query('SELECT category_id id, application_id app, parent_id parent, name, alias, ordering FROM category WHERE published ORDER BY application_id, ordering, category_id');
const aliasOf = new Map(categoryRows.map((c) => [c.id, c.alias]));
const categories = categoryRows.map((c) => ({
  id: c.id, slug: c.alias, kind: KIND[c.app], ...(CATEGORY_LEAD[c.alias] && { lead: CATEGORY_LEAD[c.alias] }), parentSlug: c.parent ? aliasOf.get(c.parent) : null,
  name: {
    ...localized({ [detectLocale(c.name) === 'en' ? 'en' : 'th']: c.name }, `legacy:zoo_category.${c.id}.name`),
    ...(detectLocale(c.name) === 'th' && { en: plainEnglish(c.name, `translation:zoo_category.${c.id}.name`) }),
  },
}));

// item 198 is served as the CMS page, not as a catalogue record
const itemRows = query(`SELECT p.item_id id, p.application_id app, p.name, p.alias, p.elements_sha256 sha,
    (SELECT ic.category_id FROM item_category ic WHERE ic.item_id = p.item_id AND ic.category_id IS NOT NULL) category,
    (SELECT coalesce(json_agg(t.name ORDER BY t.name), '[]') FROM item_tag it JOIN tag t USING (tag_id) WHERE it.item_id = p.item_id) tags
  FROM v_item_public p
  WHERE NOT EXISTS (SELECT 1 FROM cms_page c WHERE c.source_item_id = p.item_id)
  ORDER BY p.item_id`);

const values = new Map();
for (const row of query('SELECT item_id, logical_key key, locale, value FROM item_localization ORDER BY item_id, ordinal')) {
  if (!values.has(row.item_id)) values.set(row.item_id, []);
  values.get(row.item_id).push(row);
}

const items = itemRows.map((row) => {
  const own = values.get(row.id) ?? [];
  const provenance = `legacy:item:${row.id}`;
  const plain = (key, locale) => unique(own.filter((v) => v.key === key && (!locale || v.locale === locale)).map((v) => toPlain(v.value)));
  const first = (key) => plain(key)[0];

  const recordLocale = detectLocale(row.name) === 'th' ? 'th' : 'en';
  const nameTh = first('titleTh') ?? (recordLocale === 'th' ? row.name : first('varietyNameTh'));
  const nameEn = first('titleEn') ?? first('varietyNameEn') ?? (recordLocale === 'en' ? row.name : undefined);

  const sections = SECTIONS.map(([key, keys]) => ({
    key,
    rows: keys.map((logical) => {
      const seen = new Set();
      const entries = [];
      for (const v of own.filter((x) => x.key === logical)) {
        const html = sanitizeRich(v.value);
        // a lone dash is the legacy form's way of saying "nothing here"; it stays in the database
        if (!html || /^[-–—]$/.test(toPlain(html)) || seen.has(`${v.locale}|${html}`)) continue;
        seen.add(`${v.locale}|${html}`);
        const entry = { lang: v.locale, html };
        // names that are Thai by definition, and fields with their own English source, are left alone
        if (v.locale === 'th' && !PAIRED_KEYS.has(logical) && !['varietyNameTh', 'titleTh'].includes(logical)) {
          const en = toEnglish(html);
          if (en) Object.assign(entry, { en, reviewed: status.get(en) === 'approved' });
        }
        entries.push(entry);
      }
      return { key: logical, paired: PAIRED_KEYS.has(logical), entries };
    }).filter((r) => r.entries.length),
  })).filter((s) => s.rows.length);

  const scientificName = plain('scientificName').join(' · ') || '—';
  const family = plain('family').join(' · ') || '—';
  return {
    legacyId: row.id,
    slug: row.alias,
    kind: KIND[row.app],
    categorySlug: aliasOf.get(row.category),
    scientificName,
    family,
    tags: row.tags.map((t) => { const en = detectLocale(t) === 'th' ? plainEnglish(t.trim())?.value : undefined; return { value: t, ...(en && { en }) }; }),
    name: { ...localized({ th: nameTh, en: nameEn }, provenance), ...(!nameEn && nameTh && { en: plainEnglish(nameTh, `translation:item:${row.id}`) }) },
    commonName: {
      ...localized({ th: plain('commonName', 'th').join(', '), en: plain('commonName', 'en').join(', ') }, provenance),
      ...(!plain('commonName', 'en').length && plain('commonName', 'th').length && { en: plainEnglish(plain('commonName', 'th')[0], `translation:item:${row.id}`) }),
    },
    summary: {}, characteristics: {}, origin: {}, agency: {}, people: {}, notes: {},
    media: { legacyPath: null, published: false },
    photos: photosOf.get(row.id) ?? [],
    publication: { state: 'published' },
    provenance: { source: provenance, contentStatus: 'source', reviewed: false, note: row.sha },
    recordName: { value: row.name, locale: recordLocale },
    // what the client-side search matches beyond the card fields
    searchText: unique([row.name, ...['varietyNameTh', 'varietyNameEn', 'titleTh', 'titleEn', 'researchers', 'abstract'].flatMap((k) => plain(k))]).join(' '),
    detail: { sections },
  };
});

const [page] = query("SELECT title, body_md body, source_item_id source FROM cms_page WHERE slug = 'about-project' AND published AND source_item_id IN (SELECT item_id FROM v_item_public)");
if (!page) throw new Error('refusing: the About page source item is not public');
const aboutHtml = sanitizeRich(page.body);
const about = { title: page.title, lang: detectLocale(toPlain(page.body)), html: aboutHtml, htmlEn: toEnglish(aboutHtml), provenance: `legacy:item:${page.source}` };

if (missing.size) throw new Error(`${missing.size} Thai text(s) have no English copy; run scripts/c7/segments.mjs and translate the new lines`);
const wall = WALL.filter((id) => photosOf.has(id));
const data = { wall, meta: { snapshotDate: manifest.generated_at.slice(0, 10), generatedAt: new Date().toISOString() }, categories, items, about };
const out = join(STAGING, 'export', 'site-data.json');
mkdirSync(join(STAGING, 'export'), { recursive: true, mode: 0o700 });
writeFileSync(out, JSON.stringify(data), { mode: 0o600 });
chmodSync(out, 0o600);
console.log(`export: ${items.length} public records, ${categories.length} categories → ${out}`);
