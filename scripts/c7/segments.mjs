#!/usr/bin/env node
/**
 * Lists the distinct Thai lines of public records that have no English source text, so they can be
 * translated once and reused. Output stays in the private staging folder: <staging>/translations/.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertOutsideGit, STAGING } from '../c6/config.mjs';
import { query } from '../c6/lib/pg.mjs';
import { sanitizeRich } from '../c6/lib/transform.mjs';
import { linesOf } from './lib/translate.mjs';

assertOutsideGit(STAGING);
const THAI = /[\u0E00-\u0E7F]/;
/** these fields already have an English counterpart in the source */
const PAIRED = new Set(['abstract', 'titleTh', 'researchers']);
const rows = query(`SELECT l.item_id, l.logical_key k, l.value FROM item_localization l JOIN v_item_public USING (item_id)
  WHERE l.locale IN ('th','und') ORDER BY l.logical_key, l.item_id, l.ordinal`);
const seen = new Map();
for (const r of rows) {
  if (PAIRED.has(r.k)) continue;
  for (const line of linesOf(sanitizeRich(r.value))) {
    if (!THAI.test(line)) continue;
    const e = seen.get(line) ?? { text: line, keys: new Set(), items: [] };
    e.keys.add(r.k); e.items.push(r.item_id); seen.set(line, e);
  }
}
for (const i of query("SELECT item_id, name FROM v_item_public p WHERE NOT EXISTS (SELECT 1 FROM cms_page c WHERE c.source_item_id = p.item_id) AND application_id <> 3 ORDER BY item_id")) {
  const [line] = linesOf(sanitizeRich(i.name));
  if (THAI.test(line) && !seen.has(line)) seen.set(line, { text: line, keys: new Set(['recordName']), items: [i.item_id] });
}
for (const c of query('SELECT name FROM category')) if (!seen.has(c.name)) seen.set(c.name, { text: c.name, keys: new Set(['category']), items: [] });
for (const c of query('SELECT DISTINCT t.name FROM tag t JOIN item_tag USING (tag_id) JOIN v_item_public USING (item_id)')) {
  if (THAI.test(c.name) && !seen.has(c.name.trim())) seen.set(c.name.trim(), { text: c.name.trim(), keys: new Set(['tag']), items: [] });
}
// numbers are permanent: translations refer to them, so new lines are only ever appended
const file = join(STAGING, 'translations/segments.json');
const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
const known = new Set(list.map((e) => e.text));
for (const e of seen.values()) if (!known.has(e.text)) list.push({ n: list.length + 1, keys: [...e.keys], items: [...new Set(e.items)], text: e.text });
writeFileSync(file, JSON.stringify(list, null, 1), { mode: 0o600 });
console.log(`${list.length} distinct lines, ${list.reduce((s, e) => s + e.text.length, 0)} characters`);
