#!/usr/bin/env python3
"""Original photographs of public records: snapshot path + gallery links on the public pages.

Read-only (GET, few connections). Originals go to <staging>/media/original/<legacy path>; the manifest
<staging>/media/manifest.json records, per record, every photo with its source, SHA-256 and status.
"""
import concurrent.futures as cf, hashlib, html, json, os, re, struct, time, urllib.error, urllib.parse, urllib.request

HOME = os.path.expanduser('~')
STAGING = os.environ.get('PLANTDB_STAGING_DIR', f'{HOME}/plantdb-c6-staging')
C3 = os.environ.get('PLANTDB_C3', f'{HOME}/agent-workspace/dbplant-c3-20261009')
G2 = os.environ.get('PLANTDB_G2', f'{HOME}/dbplant-snapshot-g2-20261009')
BASE = os.environ.get('PLANTDB_LEGACY_URL', 'https://researchex.mju.ac.th/dbplant/')
OUT = f'{STAGING}/media/original'
os.umask(0o077)
os.makedirs(OUT, exist_ok=True)


def rows(path):
    with open(path, encoding='utf-8') as f:
        return [json.loads(x) for x in f if x.strip()]


items = {i['alias']: int(i['id']) for i in rows(f'{G2}/canonical/items.jsonl') if int(i['state']) == 1}
main = {}
for m in rows(f'{C3}/normalized/media.references.classified.jsonl'):
    if int(m['is_file_path']) == 1:
        main.setdefault(int(m['item_id']), []).append(m['value'].lstrip('/'))

prefix = urllib.parse.urlsplit(BASE).path
index = json.load(open(f'{STAGING}/live/pages.json'))
gallery, page_url = {}, {}
for url, rec in sorted(index.items(), key=lambda kv: len(kv[0])):
    m = re.search(r'/item/([^/?]+)$', url)
    if not m or not rec.get('file') or m[1] not in items:
        continue
    item = items[m[1]]
    page_url.setdefault(item, []).append(url)
    body = open(f'{STAGING}/live/pages/{rec["file"]}', encoding='utf-8').read()
    for raw in re.findall(r'(?:href|src|data-src|data-lightbox-image)="([^"]+\.(?:jpe?g|png|gif|webp|bmp))"', body, re.I):
        path = urllib.parse.unquote(html.unescape(raw))
        path = re.sub(r'^https?://[^/]+', '', path)
        path = path[len(prefix):] if path.startswith(prefix) else path.lstrip('/')
        if path.startswith('images/') and path not in gallery.setdefault(item, []):
            gallery[item].append(path)
# images on most pages belong to the template, not to a record
use = {}
for paths in gallery.values():
    for p in paths:
        use[p] = use.get(p, 0) + 1
shared = {p for p, n in use.items() if n > 25}


def size(data):
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return struct.unpack('>II', data[16:24])
    if data[:3] == b'GIF':
        return struct.unpack('<HH', data[6:10])
    if data[:2] == b'\xff\xd8':
        i = 2
        while i < len(data) - 9:
            if data[i] != 0xFF:
                i += 1
                continue
            if 0xC0 <= data[i + 1] <= 0xCF and data[i + 1] not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack('>HH', data[i + 5:i + 9])
                return w, h
            i += 2 + struct.unpack('>H', data[i + 2:i + 4])[0]
    return None


def get(path):
    target = os.path.normpath(f'{OUT}/{path}')
    if not target.startswith(OUT + '/'):
        return path, {'status': 'refused'}
    if os.path.exists(target):
        data = open(target, 'rb').read()
    else:
        data, status = None, None
        for attempt in range(3):
            try:
                req = urllib.request.Request(BASE + urllib.parse.quote(path), headers={'User-Agent': 'Mozilla/5.0 (compatible; archive-check/1.0)'})
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                break
            except urllib.error.HTTPError as e:
                status = e.code
                break
            except OSError as e:
                status = type(e).__name__
                time.sleep(2 * (attempt + 1))
        time.sleep(0.1)
        if data is None:
            return path, {'status': f'missing ({status})'}
        if not size(data):
            return path, {'status': 'not an image'}
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'wb') as f:
            f.write(data)
    w, h = size(data)
    return path, {'status': 'ok', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'width': w, 'height': h}


records = {}
for item in sorted(items.values()):
    photos = [{'path': p, 'role': 'main', 'source': 'snapshot+live' if p in gallery.get(item, []) else 'snapshot'} for p in dict.fromkeys(main.get(item, []))]
    known = {p['path'] for p in photos}
    photos += [{'path': p, 'role': 'gallery', 'source': 'live'} for p in gallery.get(item, []) if p not in known and p not in shared]
    records[item] = {'pages': sorted(page_url.get(item, []), key=len), 'photos': photos}
wanted = sorted({p['path'] for r in records.values() for p in r['photos']})
print(f'{len(wanted)} distinct files wanted; shared template images ignored: {sorted(shared)}', flush=True)
with cf.ThreadPoolExecutor(4) as pool:
    files = {}
    for n, (path, info) in enumerate(pool.map(get, wanted), 1):
        files[path] = info
        if n % 50 == 0:
            print(n, flush=True)
json.dump({'generated': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'base': BASE, 'records': records, 'files': files},
          open(f'{STAGING}/media/manifest.json', 'w'), ensure_ascii=False, indent=1)
bad = {p: i['status'] for p, i in files.items() if i['status'] != 'ok'}
print(f'ok {len(files) - len(bad)}, not ok {len(bad)}, bytes {sum(i.get("bytes", 0) for i in files.values())}')
for p, s in bad.items():
    print('  ', s, p)
