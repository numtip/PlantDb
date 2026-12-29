#!/usr/bin/env node
/** Preview server for the private staging release: loopback only, compressed like a real web server. */
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { pipeline } from 'node:stream';
import { createGzip } from 'node:zlib';
import { STAGING } from './config.mjs';

const BASE = process.env.PLANTDB_BASE ?? '/PlantDb';
const PORT = Number(process.env.PLANTDB_PREVIEW_PORT ?? 4322);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json' };

// a page on another origin that resolves its name to this machine (DNS rebinding) sends its own Host
const HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', ...(process.env.PLANTDB_PREVIEW_HOSTS?.split(',').filter(Boolean) ?? [])]);

createServer((req, res) => {
  if (!HOSTS.has((req.headers.host ?? '').replace(/:\d+$/, ''))) { res.writeHead(421).end(); return; }
  let root; // resolved per request so a release switch is picked up
  try { root = realpathSync(join(STAGING, 'current')); if (!existsSync(join(root, '404.html'))) throw new Error('empty'); }
  catch { res.writeHead(503).end('no release is deployed'); return; }
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.writeHead(400).end(); return; }
  if (path === '/' || path === BASE) { res.writeHead(302, { location: `${BASE}/` }).end(); return; }
  let file = path.startsWith(`${BASE}/`) ? join(root, normalize(path.slice(BASE.length))) : null;
  if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  const found = Boolean(file) && file.startsWith(`${root}/`) && existsSync(file);
  if (!found) {
    const english = ['en/404.html', 'en/404/index.html'].map((f) => join(root, f)).find(existsSync);
    file = path.startsWith(`${BASE}/en/`) && english ? english : join(root, '404.html');
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  const gzip = !/octet-stream|webp|woff2/.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
  res.writeHead(found ? 200 : 404, { 'content-type': type, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...(gzip && { 'content-encoding': 'gzip', vary: 'accept-encoding' }) });
  if (gzip) pipeline(createReadStream(file), createGzip(), res, () => {});
  else res.end(readFileSync(file));
}).listen(PORT, '127.0.0.1');
