#!/usr/bin/env node
/**
 * Loads photographs (media/manifest.json) and English translations (translations/*.tsv) from the private
 * staging folder. One transaction; any failed gate rolls everything back. Raw legacy data is not touched.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertOutsideGit, STAGING } from '../c6/config.mjs';
import { copyBlock, psql } from '../c6/lib/pg.mjs';

assertOutsideGit(STAGING);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const manifest = JSON.parse(readFileSync(join(STAGING, 'media/manifest.json'), 'utf8'));
const segments = new Map(JSON.parse(readFileSync(join(STAGING, 'translations/segments.json'), 'utf8')).map((s) => [s.n, s.text]));
const rows = [];

for (const [item, record] of Object.entries(manifest.records)) {
  record.photos.forEach((photo, position) => {
    const file = manifest.files[photo.path];
    if (file.status !== 'ok') throw new Error(`item ${item}: photo not retrieved (${file.status})`);
    if (sha(readFileSync(join(STAGING, 'media/original', photo.path))) !== file.sha256) throw new Error(`item ${item}: photo ${position} changed on disk`);
    rows.push(['photo', { item_id: Number(item), position, legacy_path: photo.path, role: position ? 'gallery' : 'main', origin: photo.source,
      source_page: record.pages[0] ?? null, sha256: file.sha256, bytes: file.bytes, width: file.width, height: file.height }]);
  });
}
for (const file of readdirSync(join(STAGING, 'translations')).filter((f) => f.endsWith('.tsv')).sort()) {
  for (const line of readFileSync(join(STAGING, 'translations', file), 'utf8').split('\n').filter(Boolean)) {
    const [n, value] = [Number(line.slice(0, line.indexOf('\t'))), line.slice(line.indexOf('\t') + 1).trim()];
    const source = segments.get(n);
    if (source === undefined) throw new Error(`${file}: unknown line ${n}`);
    rows.push(['tr', { source_hash: sha(source), locale: 'en', source_text: source, value, review_status: 'in-review', method: 'machine translation (Claude), not reviewed by a person' }]);
  }
}

const out = psql(`
BEGIN;
${readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')}
CREATE TEMP TABLE stage (kind text NOT NULL, doc jsonb NOT NULL) ON COMMIT DROP;
${copyBlock(rows)}
DELETE FROM item_photo;
INSERT INTO item_photo SELECT d.* FROM stage, jsonb_populate_record(NULL::item_photo, doc) d WHERE kind = 'photo';
UPDATE media_asset a SET sha256 = p.sha256, bytes = p.bytes,
  mime = CASE WHEN a.path ~* '\\.png$' THEN 'image/png' WHEN a.path ~* '\\.jpe?g$' THEN 'image/jpeg' ELSE a.mime END
FROM item_photo p WHERE p.legacy_path = ltrim(a.legacy_path, '/');
INSERT INTO translation (source_hash, locale, source_text, value, review_status, method)
SELECT doc->>'source_hash', doc->>'locale', doc->>'source_text', doc->>'value', doc->>'review_status', doc->>'method' FROM stage WHERE kind = 'tr'
ON CONFLICT (source_hash, locale) DO UPDATE SET value = excluded.value, method = excluded.method, updated_at = now()
WHERE translation.review_status <> 'approved' AND translation.value <> excluded.value;

CREATE TEMP TABLE gate (name text, expected text, actual text) ON COMMIT DROP;
INSERT INTO gate VALUES
 ('public records without a photo (198 has none at source)', '198', (SELECT string_agg(item_id::text, ',') FROM v_item_public p WHERE NOT EXISTS (SELECT 1 FROM item_photo x WHERE x.item_id = p.item_id))),
 ('photos on unpublished records', '0', (SELECT count(*)::text FROM item_photo x WHERE NOT EXISTS (SELECT 1 FROM v_item_public p WHERE p.item_id = x.item_id))),
 ('snapshot images of public records not retrieved', '0', (SELECT count(*)::text FROM item_media m JOIN media_asset a USING (asset_id) JOIN v_item_public p ON p.item_id = m.item_id WHERE NOT EXISTS (SELECT 1 FROM item_photo x WHERE x.item_id = m.item_id AND x.legacy_path = ltrim(a.legacy_path, '/')))),
 ('lead photo is the snapshot main image', '163', (SELECT count(DISTINCT x.item_id)::text FROM item_photo x JOIN item_media m ON m.item_id = x.item_id AND m.role = 'main' JOIN media_asset a USING (asset_id) WHERE x.position = 0 AND x.legacy_path = ltrim(a.legacy_path, '/'))),
 ('C4 media_asset rows unchanged', '162', (SELECT count(*)::text FROM media_asset)),
 ('C4 item_media rows unchanged', '166', (SELECT count(*)::text FROM item_media)),
 ('translations in this load', (SELECT count(*)::text FROM stage WHERE kind = 'tr'), (SELECT count(*)::text FROM translation t JOIN stage s ON s.kind = 'tr' AND s.doc->>'source_hash' = t.source_hash));
SELECT 'GATE|' || (CASE WHEN actual = expected THEN 'PASS' ELSE 'FAIL' END) || '|' || name || ': ' || coalesce(actual,'<null>') || ' (expected ' || expected || ')' FROM gate;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM gate WHERE actual IS DISTINCT FROM expected) THEN RAISE EXCEPTION 'content gates failed: %', (SELECT string_agg(name || ' got ' || coalesce(actual,'<null>'), '; ') FROM gate WHERE actual IS DISTINCT FROM expected); END IF; END $$;
SELECT 'GATE|INFO|photo links ' || count(*) || ', distinct files ' || count(DISTINCT sha256) FROM item_photo;
COMMIT;
`);
for (const l of out.split('\n').filter((x) => x.startsWith('GATE|'))) console.log(l.slice(5).replace('|', ' '));
