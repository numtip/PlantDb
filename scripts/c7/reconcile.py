#!/usr/bin/env python3
"""One line per source item (166): frozen snapshot, live public site, photographs, database, built pages.

Usage: reconcile.py [release-dir]   Writes <staging>/reports/c7/reconciliation-166.csv (ids and statuses only).
"""
import collections, csv, html, json, os, re, subprocess, sys

HOME = os.path.expanduser('~')
ST = os.environ.get('PLANTDB_STAGING_DIR', f'{HOME}/plantdb-c6-staging')
G2 = os.environ.get('PLANTDB_G2', f'{HOME}/dbplant-snapshot-g2-20261009')
C3 = os.environ.get('PLANTDB_C3', f'{HOME}/agent-workspace/dbplant-c3-20261009')
REL = os.path.realpath(sys.argv[1] if len(sys.argv) > 1 else f'{ST}/current')
SEG = {1: 'plants', 2: 'animals', 3: 'research'}
rows = lambda p: [json.loads(x) for x in open(p, encoding='utf-8') if x.strip()]
tight = lambda s: re.sub(r'[\s\u00a0\u200b]+', '', html.unescape(html.unescape(re.sub(r'</?[a-zA-Z!][^>]*>', '', str(s)))))


def sql(q):
    out = subprocess.run(['psql', '-h', f'{ST}/run', '-p', '55432', '-d', 'plantdb', '-XAtc', f"select coalesce(json_agg(t),'[]') from ({q}) t"], check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


items = sorted(rows(f'{G2}/canonical/items.jsonl'), key=lambda r: int(r['id']))
fields = {int(r['item_id']): r['fields'] for r in rows(f'{C3}/normalized/items.normalized.jsonl')}
index = json.load(open(f'{ST}/live/pages.json'))
manifest = json.load(open(f'{ST}/media/manifest.json'))
live = {}
for url, rec in index.items():
    m = re.search(r'/item/([^/?]+)$', url) or re.search(r'/(about-project)$', url)
    if m and rec.get('file'):
        live.setdefault(m[1], tight(re.sub(r'<(script|style)\b.*?</\1>', '', open(f'{ST}/live/pages/{rec["file"]}', encoding='utf-8').read(), flags=re.S)))
db = {r['item_id']: r for r in sql('select item_id, state, alias, name from item')}
cats = collections.defaultdict(set)
for r in sql('select item_id, legacy_category_id c from item_category'):
    cats[r['item_id']].add(r['c'])
src_cats = collections.defaultdict(set)
for r in rows(f'{G2}/canonical/category_item.jsonl'):
    src_cats[int(r['item_id'])].add(int(r['category_id']))
photos = collections.Counter(r['item_id'] for r in sql('select item_id from item_photo'))

out, issues, changed = [], [], []
for it in items:
    i, state, app = int(it['id']), int(it['state']), int(it['application_id'])
    fate = 'hidden' if state == 0 else 'about-page' if i == 198 else 'public-record'
    d = db.get(i)
    ok_db = bool(d) and (d['state'], d['alias'], d['name']) == (state, it['alias'], it['name']) and cats[i] == src_cats[i]
    values = [tight(l['value']) for f in fields[i] if f['field_type'] in ('text', 'textarea') for l in f['leaves_nonempty']]
    body = live.get(it['alias'])
    lost = [v for v in values if v and body is not None and v not in body]
    if fate != 'hidden' and lost:
        changed.append((i, len(lost), len(values)))
    pages = [os.path.isfile(f'{REL}/{p}{SEG[app]}/{it["alias"]}/index.html') for p in ('', 'en/')] if fate != 'about-page' else [os.path.isfile(f'{REL}/{p}about/index.html') for p in ('', 'en/')]
    got = [p for p in manifest['records'].get(str(i), {}).get('photos', []) if manifest['files'][p['path']]['status'] == 'ok']
    problems = []
    if not ok_db: problems.append('database differs from snapshot')
    if fate == 'hidden' and (any(pages) or body is not None or photos[i]): problems.append('unpublished item exposed')
    if fate != 'hidden' and not all(pages): problems.append('page missing')
    if fate != 'hidden' and body is None: problems.append('not on live site')
    if fate == 'public-record' and (not got or photos[i] != len(got)): problems.append('photographs')
    if problems: issues.append((i, problems))
    out.append([i, SEG[app], state, fate, 'yes' if body is not None else 'no', f'{len(values) - len(lost)}/{len(values)}' if body is not None else '',
                len(got), sum(p['role'] == 'gallery' for p in got), 'ok' if ok_db else 'differs', *('yes' if p else 'no' for p in pages), '; '.join(problems) or 'ok'])
os.makedirs(f'{ST}/reports/c7', exist_ok=True)
with open(f'{ST}/reports/c7/reconciliation-166.csv', 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(['item_id', 'section', 'source_state', 'disposition', 'on_live_site', 'snapshot_values_on_live_page', 'photographs', 'of_which_gallery', 'database', 'th_page', 'en_page', 'result'])
    w.writerows(out)
print('items', len(out), dict(collections.Counter(r[3] for r in out)))
print('photographs', sum(r[6] for r in out), 'of which from live galleries', sum(r[7] for r in out), '| distinct files', len({f['sha256'] for f in manifest['files'].values()}))
print('records whose live text differs from the snapshot:', changed or 'none')
print('problems:', issues or 'none')
sys.exit(1 if issues else 0)
