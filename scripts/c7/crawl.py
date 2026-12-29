#!/usr/bin/env python3
"""Read-only crawl of the public legacy site (GET only, few connections, one path prefix).

Saves the public pages to <staging>/live/pages and an index of url -> file. Pages already saved
are not requested again; pass --refresh to fetch them anew. Never logs in, posts or searches.
"""
import concurrent.futures as cf, hashlib, html, json, os, re, sys, threading, time, urllib.error, urllib.parse, urllib.request

BASE = os.environ.get('PLANTDB_LEGACY_URL', 'https://researchex.mju.ac.th/dbplant/')
STAGING = os.environ.get('PLANTDB_STAGING_DIR', os.path.expanduser('~/plantdb-c6-staging'))
OUT = os.path.join(STAGING, 'live', 'pages')
INDEX = os.path.join(STAGING, 'live', 'pages.json')
SKIP = re.compile(r'smartsearch|/login|/logout|component/users|tmpl=|format=|print=|task=|mailto|/feed|/administrator|\.(jpe?g|png|gif|css|js|pdf|zip|docx?)$', re.I)
HEADERS = {'User-Agent': 'Mozilla/5.0 (compatible; archive-check/1.0)'}
LIMIT = 900
os.umask(0o077)
os.makedirs(OUT, exist_ok=True)
index = {} if '--refresh' in sys.argv or not os.path.exists(INDEX) else json.load(open(INDEX))
lock = threading.Lock()


def clean(url):
    p = urllib.parse.urlsplit(html.unescape(url).strip())
    if p.scheme not in ('http', 'https') or p.netloc != urllib.parse.urlsplit(BASE).netloc:
        return None
    path = urllib.parse.quote(urllib.parse.unquote(p.path), safe='/%+~()!,:;@&=$')
    if not path.startswith(urllib.parse.urlsplit(BASE).path):
        return None
    query = urllib.parse.urlencode([(k, v) for k, v in urllib.parse.parse_qsl(p.query) if k in ('start', 'page', 'limitstart')])
    url = urllib.parse.urlunsplit(('https', p.netloc, path, query, ''))
    return None if SKIP.search(url) else url


def fetch(url):
    if url in index and index[url].get('file'):
        return url, open(os.path.join(OUT, index[url]['file']), encoding='utf-8').read()
    record = {'status': None}
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=40) as r:
                body = r.read().decode('utf-8', 'replace') if 'html' in r.headers.get('Content-Type', '') else ''
                record = {'status': r.status, 'final': r.url, 'fetched': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
            break
        except urllib.error.HTTPError as e:
            record, body = {'status': e.code}, ''
            break
        except OSError as e:
            record, body = {'status': None, 'error': type(e).__name__}, ''
            time.sleep(2 * (attempt + 1))
    if body:
        record['file'] = hashlib.sha1(url.encode()).hexdigest()[:16] + '.html'
        with open(os.path.join(OUT, record['file']), 'w', encoding='utf-8') as f:
            f.write(body)
    with lock:
        index[url] = record
    time.sleep(0.15)
    return url, body


seen, queue = {BASE}, [BASE]
with cf.ThreadPoolExecutor(4) as pool:
    while queue and len(seen) <= LIMIT:
        nxt = []
        for url, body in pool.map(fetch, queue):
            for href in re.findall(r'<a\b[^>]*\bhref="([^"]+)"', body):
                u = clean(urllib.parse.urljoin(url, html.unescape(href)))
                if u and u not in seen:
                    seen.add(u)
                    nxt.append(u)
        print(f'{len(index)} pages fetched, {len(nxt)} new links', flush=True)
        queue = nxt
        json.dump(index, open(INDEX, 'w'), indent=0)
bad = [u for u, r in index.items() if r['status'] != 200]
print(f'done: {len(index)} urls, {len(bad)} not 200')
