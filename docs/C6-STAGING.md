# C6 — real-data integration (private local staging)

The site can now be built from the migrated legacy records. Nothing here publishes anything: the
repository holds code only, and the records stay on the staging host.

```
G2 + C3 evidence (hash-verified) → PostgreSQL, C4 Schema A → integrity gates
  → photographs + English copies (C7) → export (public records, sanitised HTML)
  → Astro build → QA → preview on 127.0.0.1
```

Without `PLANTDB_DATA` the site builds from the synthetic demo fixtures, as before. CI does this.

## Run it

Needs PostgreSQL 16 binaries, Node 22, a Playwright Chromium, the frozen G2/C3 directories and the
private export location (default `~/plantdb-c6-staging`, mode 700, outside every git work tree).

```bash
npm ci
python3 -I scripts/c7/crawl.py   # once: read-only copy of the public legacy pages
python3 -I scripts/c7/media.py   # once: the original photographs they show
npm run staging deploy     # load → export → build → QA; goes live only if every check passes
npm run staging rollback   # back to the previous release
npm run staging status     # preview service, live release, database
npm run staging stop       # stop the preview and the private database
```

Preview: `http://localhost:4322/PlantDb/` (loopback only; forward the port over SSH). It answers only
requests addressed to `localhost` or `127.0.0.1`; add other names with `PLANTDB_PREVIEW_HOSTS`. It has
no login, so any user of the staging host can read it.

| What | Where (under the staging directory) |
| --- | --- |
| private database cluster, Unix socket only | `pgdata/`, `run/` |
| exported records | `export/site-data.json` |
| built releases and the live link | `releases/`, `current` |
| QA and Lighthouse reports | `reports/` |
| `pg_dump` taken before each reload | `backups/` |
| legacy pages, original photographs, web copies | `live/`, `media/original`, `media/web` |
| English copies, one line per source line | `translations/*.tsv`, numbered by `segments.json` |

`PLANTDB_G2`, `PLANTDB_C3`, `PLANTDB_STAGING_DIR`, `PLANTDB_PG_PORT` and `PLANTDB_PREVIEW_PORT`
override the defaults. The evidence must still be the sealed copy: the SHA-256 of each `SHA256SUMS` is
pinned in `scripts/c6/config.mjs`. A repeated load is a no-op only while the database content is what
was loaded; otherwise it stops and asks for `load.mjs --force`.

## Rules the pipeline applies

| Topic | Rule |
| --- | --- |
| Identity | legacy ids, aliases and category ids are the keys; nothing is renumbered |
| Visibility | `state = 1`, publish window, `access = 1`; items 101 and 111 are never exported |
| Item 198 | stays in `item`; served as the About page through `cms_page`, listed in no catalogue |
| `category_id = 0` | all 27 relations kept, flagged `is_orphan_reference` |
| Raw provenance | `item.fields` keeps every non-empty value; `item_legacy_raw` keeps the byte-exact payload, checked against its SHA-256 |
| Field mapping | every declared element has a row in `field_definition`; an unmapped one fails the load (`scripts/c6/field-map.mjs`) |
| Markers | a select value at path `select` is a ZOO form flag, not data; codes are replaced by their type-config labels |
| HTML | allow-list sanitiser; no attributes except `http(s)` links; images and relative links removed |
| Language | source text is tagged `th`, `en` or `und`; English copies live in their own table and are marked unreviewed |
| Empty fields | a value that is only a dash is kept in the database and not shown |
| Widgets | social buttons, gallery widgets and legacy "related items" are preserved in the database and not rendered |
| Media | original photographs, resized and stripped of metadata; names come from the content hash |

## Checks

| Command | Covers |
| --- | --- |
| `scripts/c6/db/gates.sql` (runs inside the load) | counts, states, orphans, two-way no-drop audit of 2,504 values, media, subtree counts, raw hashes, mapping completeness; any failure rolls the load back |
| `node scripts/qa-site.mjs` | links, `lang`, canonical and hreflang, headings, sitemap, category lists |
| `node scripts/c6/qa-real.mjs <dist>` | built pages against the frozen source: each field row equal to its field (text, line breaks, emphasis), exact listing membership, exact About text, nothing unpublished, HTML safety, no legacy paths or hosts, counts, real-browser search |
| `node scripts/c7/shots.mjs <url> <dir>` | 13 pages, both languages, 360–1440 px: overflow, touch targets, small text, broken or enlarged images |
| `node scripts/c7/test-interactions.mjs <url>` | menu, search, filters, sorting, gallery and language switch in a real browser |
| `node scripts/c7/lighthouse-real.mjs <url>` | performance, accessibility and best practices on real pages |
| `python3 -I scripts/c7/reconcile.py` | the 166 source items against the live site, photographs, database and pages |
| `node scripts/c6/test-qa-mutations.mjs` | plants 32 defects in copies of the live release and requires each to be caught |
| `node scripts/c6/test-transform.mjs` | sanitiser against hostile input (synthetic, runs in CI) |
| `node scripts/c6/leak-scan.mjs` | no migrated text, legacy host name, private address or secret in any file, blob or commit message since the baseline; **run before every push** |

These checks have limits. The leak scan misses a copied run under 24 characters out of a longer value,
a whole value under 6 Thai or 10 Latin characters, percent- or base64-encoded text and reworded text, and it does not know personal names that are absent from the source. The data check does
not look for text invented outside the field rows.

## Known data gaps (source data, not repaired)

- Item 204 has agency code `42`, which no type config defines: that value is not shown.
- Item 27 has one value that is only empty markup.
- 32 public records have no agency value. The legacy form flag had made this field look complete.

## Not done yet

- **Redirect map** from legacy URLs (needs the legacy menu table) and the About page's links to the
  university's other databases.
- **Freshness.** The data is the 9 October 2026 snapshot. The live site still matched it on 29 December 2026;
  run `crawl.py --refresh` and `reconcile.py` again before publishing.
- **Admin view.** C4 expects unpublished items 101 and 111 to be visible to an administrator. There is
  no admin interface yet, so they are visible only in the database.
- **Manual edits.** Reloading overwrites legacy tables. C4 requires protecting hand-edited rows once an
  admin interface exists; none does yet.
- **Dependencies.** `npm audit` reports the same 17 findings as the C5 baseline (Astro 5 and its Vite);
  fixing them is a major upgrade. Do it before any public deployment.
