#!/usr/bin/env node
/**
 * C6 loader: frozen G2 + C3 evidence → PostgreSQL Schema A.
 * One transaction: stage → upsert → integrity gates → commit. Re-running the same input is a no-op
 * unless --force is given, and --force must converge to the same state.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertOutsideGit, C3, G2, STAGING, PINNED } from './config.mjs';
import { declaredLocale, fieldDisposition, NEUTRAL_KEYS } from './field-map.mjs';
import { copyBlock, psql, query } from './lib/pg.mjs';
import { detectLocale, isMarker, toPlain } from './lib/transform.mjs';

assertOutsideGit(STAGING);
const force = process.argv.includes('--force');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const read = (p) => readFileSync(p, 'utf8');
const jsonl = (p) => read(p).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const here = new URL('.', import.meta.url).pathname;

// --- 0. the evidence must still be byte-identical to what was sealed
for (const root of [G2, C3]) execFileSync('sha256sum', ['--quiet', '-c', 'SHA256SUMS'], { cwd: root, stdio: 'pipe' });
const sources = [
  { id: 'g2', root: G2 },
  { id: 'c3', root: C3 },
].map((s) => ({ ...s, sums: sha(read(join(s.root, 'SHA256SUMS'))) }));
for (const s of sources) if (s.sums !== PINNED[s.id]) throw new Error(`refusing: ${s.root}/SHA256SUMS is not the sealed ${s.id.toUpperCase()} evidence`);
const sourceId = `c3:${sources[1].sums.slice(0, 12)}`;

const codeHash = sha(['load.mjs', 'field-map.mjs', 'lib/transform.mjs', 'db/schema.sql', 'db/gates.sql'].map((f) => read(join(here, f))).join('\0'));
const key = sha(`${sources.map((s) => s.sums).join()}|load|${codeHash}`);

psql(read(join(here, 'db/schema.sql')));
// fingerprint of the loaded content, stored with the run and re-checked before a no-op
const DIGEST = `md5(concat_ws('|',
  (SELECT string_agg(md5((to_jsonb(i) - 'updated_at')::text), '' ORDER BY item_id) FROM item i),
  (SELECT string_agg(md5(r::text), '' ORDER BY item_id) FROM item_legacy_raw r),
  (SELECT string_agg(md5(l::text), '' ORDER BY md5(l::text)) FROM item_localization l),
  (SELECT string_agg(md5(c::text), '' ORDER BY item_id, legacy_category_id) FROM item_category c),
  (SELECT string_agg(item_id || ':' || tag_id || ':' || name, ',' ORDER BY item_id, tag_id) FROM item_tag JOIN tag USING (tag_id)),
  (SELECT string_agg(md5(concat_ws('|', category_id, application_id, parent_id, name, alias, ordering, published)), '' ORDER BY category_id) FROM category),
  (SELECT string_agg(md5(concat_ws('|', slug, title, body_md, source_item_id, published)), '' ORDER BY slug) FROM cms_page)))`;
if (!force && query(`SELECT 1 FROM migration_run WHERE idempotency_key = '${key}' AND finished_at IS NOT NULL`).length) {
  if (!query(`SELECT 1 FROM migration_run WHERE idempotency_key = '${key}' AND row_counts->>'digest' = ${DIGEST}`).length) {
    console.error('load: the database changed since it was loaded; inspect it, then run load.mjs --force');
    process.exit(1);
  }
  console.log('load: same input and code already loaded, content unchanged — no-op');
  process.exit(0);
}

// --- 1. read evidence
const canon = join(G2, 'canonical');
const c3items = jsonl(join(C3, 'normalized/items.normalized.jsonl'));
const rows = [];
for (const [kind, file] of [['application', 'applications'], ['category', 'categories'], ['g2item', 'items'], ['relation', 'category_item'], ['tag', 'tags']]) {
  for (const doc of jsonl(join(canon, `${file}.jsonl`))) rows.push([kind, doc]);
}
for (const doc of c3items) rows.push(['c3', doc]);
for (const doc of jsonl(join(C3, 'normalized/media.references.classified.jsonl'))) rows.push(['mediaref', doc]);

// select option labels come from the legacy type configs
const options = new Map();
for (const [type, group] of [['plant-ani', 'product'], ['plant-animal', 'product'], ['research', 'cookbook']]) {
  const config = JSON.parse(read(join(canon, `type-configs/media/zoo/applications/${group}/types/${type}.config`)));
  for (const [uuid, element] of Object.entries(config.elements)) {
    for (const opt of Object.values(element.option ?? {})) {
      if (opt.value === '') continue;
      options.set(`${type}|${uuid}|${opt.value}`, opt.name);
      rows.push(['option', { legacy_type: type, field_uuid: uuid, value: opt.value, label: opt.name }]);
    }
  }
}

// --- 2. field definitions + localization rows
const definitions = new Map();
const anomalies = [];
let markers = 0;
for (const item of c3items) {
  const itemId = Number(item.item_id);
  let ordinal = 0;
  for (const field of item.fields) {
    const { disposition, logicalKey } = fieldDisposition(item.type, field.field_uuid, field.field_type);
    definitions.set(`${item.type}|${field.field_uuid}`, {
      legacy_type: item.type, field_uuid: field.field_uuid, field_name: field.field_name,
      field_type: field.field_type, disposition, logical_key: logicalKey,
    });
    if (disposition !== 'display') continue;
    for (const leaf of field.leaves_nonempty) {
      if (isMarker(field.field_type, leaf.path)) { markers += 1; continue; }
      let value = String(leaf.value);
      if (field.field_type === 'select') {
        const label = options.get(`${item.type}|${field.field_uuid}|${value}`);
        if (label === undefined) {
          anomalies.push({ kind: 'unresolved-select-code', item_id: itemId, field_uuid: field.field_uuid, code: value });
          continue;
        }
        value = label;
      }
      const plain = toPlain(value);
      if (!plain) { anomalies.push({ kind: 'markup-only-value', item_id: itemId, field_uuid: field.field_uuid }); continue; }
      const locale = declaredLocale(field.field_uuid)
        ?? (NEUTRAL_KEYS.has(logicalKey) && detectLocale(plain) !== 'th' ? 'und' : detectLocale(plain));
      rows.push(['l10n', {
        item_id: itemId, field_uuid: field.field_uuid, leaf_path: leaf.path, ordinal: ordinal++,
        logical_key: logicalKey, locale, value, review_status: 'source',
        provenance: `legacy:zoo_item.${itemId}.elements.${field.field_uuid}.${leaf.path}`,
        raw_hash: sha(String(leaf.value)),
      }]);
    }
  }
}
for (const def of definitions.values()) rows.push(['fielddef', def]);
for (const s of sources) {
  rows.push(['source', { source_id: s.id === 'c3' ? sourceId : `g2:${s.sums.slice(0, 12)}`, snapshot_root: s.root, sha256sums_self: s.sums }]);
}

// --- 3. rollback point before touching an existing load
if (query('SELECT 1 FROM item LIMIT 1').length) {
  const dump = join(STAGING, 'backups', `pre-load-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
  execFileSync(join(process.env.PGBIN ?? '/usr/lib/postgresql/16/bin', 'pg_dump'),
    ['-Fc', '-h', join(STAGING, 'run'), '-p', process.env.PLANTDB_PG_PORT ?? '55432', '-f', dump, process.env.PLANTDB_DB ?? 'plantdb']);
  console.log(`load: backup written ${dump}`);
}

// --- 4. one transaction
const zero = (col) => `CASE WHEN ${col} LIKE '0000-%' THEN NULL ELSE (${col})::timestamp AT TIME ZONE 'UTC' END`;
const json = (col) => `CASE WHEN coalesce(${col},'') = '' THEN '{}'::jsonb ELSE (${col})::jsonb END`;
const of = (kind) => `FROM stage WHERE kind = '${kind}'`;
const sql = `
BEGIN;
CREATE TEMP TABLE stage (kind text NOT NULL, doc jsonb NOT NULL) ON COMMIT DROP;
${copyBlock(rows)}

INSERT INTO application (application_id, name, alias, application_group, legacy_params)
SELECT (doc->>'id')::int, doc->>'name', doc->>'alias', doc->>'application_group', ${json("doc->>'params_raw'")} ${of('application')}
ON CONFLICT (application_id) DO UPDATE SET name = excluded.name, alias = excluded.alias, application_group = excluded.application_group, legacy_params = excluded.legacy_params;

INSERT INTO category (category_id, application_id, parent_id, name, alias, description, ordering, published, legacy_params)
SELECT (doc->>'id')::int, (doc->>'application_id')::int, nullif((doc->>'parent')::int, 0), doc->>'name', doc->>'alias',
       coalesce(doc->>'description',''), (doc->>'ordering')::int, (doc->>'published')::int = 1, ${json("doc->>'params_raw'")} ${of('category')}
ON CONFLICT (category_id) DO UPDATE SET application_id = excluded.application_id, parent_id = excluded.parent_id, name = excluded.name,
  alias = excluded.alias, description = excluded.description, ordering = excluded.ordering, published = excluded.published, legacy_params = excluded.legacy_params;

WITH c3 AS (SELECT doc ${of('c3')}), g2 AS (SELECT doc ${of('g2item')}),
fields AS (
  SELECT (c3.doc->>'item_id')::int item_id,
         jsonb_object_agg(f->>'field_uuid', jsonb_build_object('name', f->>'field_name', 'type', f->>'field_type',
           'values', (SELECT coalesce(jsonb_agg(jsonb_build_object('path', l->>'path', 'value', l->>'value')), '[]') FROM jsonb_array_elements(f->'leaves_nonempty') l))) fields
  FROM c3, jsonb_array_elements(c3.doc->'fields') f GROUP BY 1)
INSERT INTO item (item_id, application_id, legacy_type, name, alias, state, access, created, modified, modified_by, created_by, created_by_alias,
  publish_up, publish_down, publish_up_was_zero_date, priority, hits, searchable, fields, legacy_params, elements_sha256)
SELECT (g.doc->>'id')::int, (g.doc->>'application_id')::int, g.doc->>'type', g.doc->>'name', g.doc->>'alias', (g.doc->>'state')::smallint,
  (g.doc->>'access')::int, ${zero("g.doc->>'created'")}, ${zero("g.doc->>'modified'")}, (g.doc->>'modified_by')::int, (g.doc->>'created_by')::int,
  coalesce(g.doc->>'created_by_alias',''), ${zero("g.doc->>'publish_up'")}, ${zero("g.doc->>'publish_down'")}, (g.doc->>'publish_up') LIKE '0000-%',
  (g.doc->>'priority')::int, (g.doc->>'hits')::int, (g.doc->>'searchable')::smallint, f.fields, ${json("g.doc->>'params_raw'")}, g.doc->>'elements_sha256'
FROM g2 g JOIN fields f ON f.item_id = (g.doc->>'id')::int
ON CONFLICT (item_id) DO UPDATE SET application_id = excluded.application_id, legacy_type = excluded.legacy_type, name = excluded.name,
  alias = excluded.alias, state = excluded.state, access = excluded.access, created = excluded.created, modified = excluded.modified,
  modified_by = excluded.modified_by, created_by = excluded.created_by, created_by_alias = excluded.created_by_alias,
  publish_up = excluded.publish_up, publish_down = excluded.publish_down, publish_up_was_zero_date = excluded.publish_up_was_zero_date,
  priority = excluded.priority, hits = excluded.hits, searchable = excluded.searchable, fields = excluded.fields,
  legacy_params = excluded.legacy_params, elements_sha256 = excluded.elements_sha256, updated_at = now();

INSERT INTO item_legacy_raw (item_id, elements_raw, params_raw)
SELECT (doc->>'id')::int, doc->>'elements_raw', coalesce(doc->>'params_raw','') ${of('g2item')}
ON CONFLICT (item_id) DO UPDATE SET elements_raw = excluded.elements_raw, params_raw = excluded.params_raw;

INSERT INTO item_category (item_id, legacy_category_id, category_id, is_orphan_reference, note)
SELECT (s.doc->>'item_id')::int, (s.doc->>'category_id')::int, c.category_id, (s.doc->>'category_id')::int = 0,
       CASE WHEN (s.doc->>'category_id')::int = 0 THEN 'ZOO frontpage/application-level marker; kept per owner decision #1' END
FROM stage s LEFT JOIN category c ON c.category_id = (s.doc->>'category_id')::int WHERE s.kind = 'relation'
ON CONFLICT (item_id, legacy_category_id) DO UPDATE SET category_id = excluded.category_id, is_orphan_reference = excluded.is_orphan_reference, note = excluded.note;

INSERT INTO tag (name) SELECT DISTINCT doc->>'name' ${of('tag')} ON CONFLICT (name) DO NOTHING;
INSERT INTO item_tag (item_id, tag_id) SELECT (s.doc->>'item_id')::int, t.tag_id FROM stage s JOIN tag t ON t.name = s.doc->>'name' WHERE s.kind = 'tag'
ON CONFLICT DO NOTHING;

CREATE TEMP VIEW media_leaf AS
  SELECT (doc->>'item_id')::int item_id, f->>'field_uuid' uuid, l->>'path' path, l->>'value' file
  FROM stage, jsonb_array_elements(doc->'fields') f, jsonb_array_elements(f->'leaves_nonempty') l
  WHERE kind = 'c3' AND f->>'field_type' IN ('image','gallery') AND l->>'value' ~* '\\.(jpe?g|png|gif|webp|bmp)$';
INSERT INTO media_asset (storage, path, legacy_path) SELECT DISTINCT 'legacy-docroot', file, file FROM media_leaf ON CONFLICT (storage, path) DO NOTHING;
INSERT INTO item_media (item_id, asset_id, role, field_uuid, leaf_path)
SELECT m.item_id, a.asset_id, CASE m.path WHEN 'file' THEN 'main' WHEN 'lightbox_image' THEN 'lightbox' ELSE 'extra' END, m.uuid, m.path
FROM media_leaf m JOIN media_asset a ON a.storage = 'legacy-docroot' AND a.path = m.file
ON CONFLICT (item_id, asset_id, role) DO UPDATE SET field_uuid = excluded.field_uuid, leaf_path = excluded.leaf_path;

-- owner decision #3: item 198 keeps its ZOO identity and gets a separate CMS projection
INSERT INTO cms_page (slug, title, body_md, source_item_id, legacy_alias)
SELECT 'about-project', i.name, string_agg(v->>'value', E'\\n' ORDER BY v->>'path'), i.item_id, i.alias
FROM item i, jsonb_each(i.fields) f, jsonb_array_elements(f.value->'values') v
WHERE i.item_id = 198 AND f.value->>'type' IN ('text','textarea')
GROUP BY i.item_id
ON CONFLICT (slug) DO UPDATE SET title = excluded.title, body_md = excluded.body_md, source_item_id = excluded.source_item_id, legacy_alias = excluded.legacy_alias;

-- derived tables are rebuilt so a mapping change cannot leave stale rows
DELETE FROM field_definition; DELETE FROM select_option; DELETE FROM item_localization;
INSERT INTO field_definition SELECT d.* ${of('fielddef').replace('FROM stage', 'FROM stage, jsonb_populate_record(NULL::field_definition, doc) d')};
INSERT INTO select_option SELECT d.* ${of('option').replace('FROM stage', 'FROM stage, jsonb_populate_record(NULL::select_option, doc) d')};
INSERT INTO item_localization SELECT d.* ${of('l10n').replace('FROM stage', 'FROM stage, jsonb_populate_record(NULL::item_localization, doc) d')};

INSERT INTO legacy_source (source_id, snapshot_root, sha256sums_self, manifest_verdict)
SELECT doc->>'source_id', doc->>'snapshot_root', doc->>'sha256sums_self', 'sha256sum -c OK' ${of('source')}
ON CONFLICT (source_id) DO NOTHING;

${read(join(here, 'db/gates.sql'))}

INSERT INTO migration_run (source_id, finished_at, stage, row_counts, checks, summary, idempotency_key)
VALUES ('${sourceId}', now(), 'readmodel',
  jsonb_build_object('item', (SELECT count(*) FROM item), 'item_localization', (SELECT count(*) FROM item_localization), 'digest', ${DIGEST}),
  (SELECT jsonb_agg(to_jsonb(gate)) FROM gate),
  $anomalies$${JSON.stringify({ markers_skipped: markers, anomalies })}$anomalies$::jsonb,
  '${key}')
ON CONFLICT (idempotency_key) DO UPDATE SET finished_at = now(), checks = excluded.checks, summary = excluded.summary, row_counts = excluded.row_counts;
COMMIT;
`;

let out;
try {
  out = psql(sql);
} catch (error) {
  writeFileSync(join(STAGING, 'logs/load-error.log'), `${error.stderr ?? error.message}\n${error.stdout ?? ''}`, { mode: 0o600 });
  console.error('load: FAILED, transaction rolled back');
  console.error(String(error.stderr ?? error.message).split('\n').slice(0, 6).join('\n'));
  process.exit(1);
}
const gates = out.split('\n').filter((l) => l.startsWith('GATE|'));
for (const line of gates) { const [, n, name, expected, actual, verdict] = line.split('|'); console.log(`${verdict} gate ${n} ${name}: ${actual} (expected ${expected})`); }
console.log(`load: committed · ${gates.length} gate checks passed · ${markers} select markers skipped · ${anomalies.length} anomalies`);
for (const a of anomalies) console.log(`  anomaly ${a.kind} item ${a.item_id}`);
