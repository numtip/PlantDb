#!/usr/bin/env python3
"""Has the public legacy site changed since the data was taken? Read-only (GET and HEAD).

Compares a second crawl (<staging>/live-check, made with crawl.py --refresh) with the first, record by
record, and asks the server for the size of every photograph. Prints ids and counts, never record text.
"""
import collections, concurrent.futures as cf, html, json, os, re, sys, urllib.parse, urllib.request

ST = os.environ.get('PLANTDB_STAGING_DIR', os.path.expanduser('~/plantdb-c6-staging'))
G2 = os.environ.get('PLANTDB_G2', os.path.expanduser('~/dbplant-snapshot-g2-20261009'))
C3 = os.environ.get('PLANTDB_C3', os.path.expanduser('~/agent-workspace/dbplant-c3-20261009'))
rows = lambda p: [json.loads(x) for x in open(p, encoding='utf-8') if x.strip()]
tight = lambda s: re.sub(r'[\s\u00a0\u200b]+', '', html.unescape(html.unescape(re.sub(r'</?[a-zA-Z!][^>]*>', '', re.sub(r'<(script|style)\b.*?</\1>', '', str(s), flags=re.S)))))


def pages(folder):
    out = {}
    for url, rec in json.load(open(f'{folder}/pages.json')).items():
        m = re.search(r'/item/([^/?]+)$', url)
        if m and rec.get('file'):
            out[m[1]] = open(f'{folder}/pages/{rec["file"]}', encoding='utf-8').read()
    return out


now, then = pages(f'{ST}/live-check/live'), pages(f'{ST}/live')
items = {i['alias']: i for i in rows(f'{G2}/canonical/items.jsonl')}
fields = {int(r['item_id']): r['fields'] for r in rows(f'{C3}/normalized/items.normalized.jsonl')}
public = {a for a, i in items.items() if int(i['state']) == 1 and int(i['id']) != 198}
changed = []
for alias in sorted(public & set(now)):
    i = int(items[alias]['id'])
    body = tight(now[alias])
    values = [tight(l['value']) for f in fields[i] if f['field_type'] in ('text', 'textarea') for l in f['leaves_nonempty']]
    if any(v and v not in body for v in values) or tight(items[alias]['name']) not in body:
        changed.append(i)
strip = lambda b: sorted(set(re.findall(r'images/[^"\']+\.(?:jpe?g|png|gif)', b, re.I)))
photos_changed = [int(items[a]['id']) for a in public & set(now) & set(then) if strip(now[a]) != strip(then[a])]
print('new records on the live site:', sorted(set(now) - public) or 'none')
print('records gone from the live site:', sorted(int(items[a]['id']) for a in public - set(now)) or 'none')
print('records whose text changed:', changed or 'none')
print('records whose photographs changed:', photos_changed or 'none')
print('unpublished items now visible:', [i for i in (101, 111) if any(int(items[a]['id']) == i for a in now if a in items)] or 'none')

manifest = json.load(open(f'{ST}/media/manifest.json'))


def size(path):
    req = urllib.request.Request(manifest['base'] + urllib.parse.quote(path), method='HEAD', headers={'User-Agent': 'Mozilla/5.0 (compatible; archive-check/1.0)'})
    for _ in range(3):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return path, int(r.headers['Content-Length'])
        except OSError as e:
            error = type(e).__name__
    return path, error


with cf.ThreadPoolExecutor(4) as pool:
    sizes = dict(pool.map(size, manifest['files']))
bad = [p for p, s in sizes.items() if s != manifest['files'][p]['bytes']]
print(f'photograph files checked: {len(sizes)}, changed or missing: {len(bad)}')
sys.exit(1 if changed or bad or photos_changed or set(now) != public else 0)
