#!/usr/bin/env node
/**
 * Refuses to let migrated record text, legacy host details or secrets into this public repository.
 * Run before every push, on a machine that has the private evidence. It checks the working files and
 * every blob and commit message since the baseline, against all source items (published or not).
 * Prints file names and counts, never the matched text.
 *
 * Form-field labels, element names and category names are schema, not records, and are allowed.
 * It does not catch a copied run shorter than 24 characters out of a longer value, a whole value under
 * 6 Thai or 10 Latin characters, or text that was reworded.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { decodeHTML } from 'entities';
import { C3, G2, STAGING } from './config.mjs';

const BASELINE = process.env.PLANTDB_BASELINE ?? '2fce132'; // verified C5 head, demo content only
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const jsonl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const flat = (s) => decodeHTML(String(s)).replace(/\s+/g, ' ');

// ---------- what must not appear ----------
const WINDOW = 24;
const values = [];
for (const item of jsonl(join(G2, 'canonical/items.jsonl'))) values.push(item.name, item.alias, item.created_by_alias);
for (const item of jsonl(join(C3, 'normalized/items.normalized.jsonl'))) {
  for (const field of item.fields) for (const leaf of field.leaves_nonempty) values.push(leaf.value);
}
values.push(...jsonl(join(G2, 'canonical/tags.jsonl')).map((t) => t.name));
values.push(...jsonl(join(C3, 'normalized/media.references.classified.jsonl')).map((m) => m.value));

// C7: English copies of record text, and photograph paths found on the live site, are private too
const translations = join(STAGING, 'translations');
if (existsSync(translations)) for (const f of readdirSync(translations).filter((x) => x.endsWith('.tsv'))) {
  // running text only: short English phrases ("Recommended area") are ordinary words
  values.push(...readFileSync(join(translations, f), 'utf8').split('\n').flatMap((l) => l.slice(l.indexOf('\t') + 1).split(/<[^>]*>/)).filter((v) => flat(v).trim().length >= WINDOW));
}
const manifest = join(STAGING, 'media/manifest.json');
if (existsSync(manifest)) values.push(...Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).files));

// a value shorter than the window is matched whole; a longer one by every window of it, so any copied
// run of at least that length is found wherever it starts
const wholeValues = new Set();
const windows = new Set();
for (const value of values) {
  for (const part of String(value ?? '').split(/<[^>]*>|[\r\n\t]+/)) {
    const text = flat(part).trim();
    const min = /[\u0E00-\u0E7F]/.test(text) ? 6 : 10;
    if (text.length < min || /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(text)) continue;
    if (text.length < WINDOW) wholeValues.add(text);
    else for (let i = 0; i + WINDOW <= text.length; i += 1) {
      const window = text.slice(i, i + WINDOW);
      if ((window.match(/\p{L}/gu) ?? []).length >= 8) windows.add(window); // not rules or number runs
    }
  }
}

const schema = [...jsonl(join(G2, 'canonical/categories.jsonl')), ...jsonl(join(G2, 'canonical/applications.jsonl'))].flatMap((c) => [c.name, c.alias]);
for (const [type, group] of [['plant-ani', 'product'], ['plant-animal', 'product'], ['research', 'cookbook']]) {
  const config = JSON.parse(readFileSync(join(G2, `canonical/type-configs/media/zoo/applications/${group}/types/${type}.config`), 'utf8'));
  schema.push(type, ...Object.values(config.elements).flatMap((e) => [e.name, e.type]));
}
schema.push('about-project'); // the public page slug fixed by owner decision #3
schema.push('วัตถุประสงค์', 'ทีมงาน'); // "objectives", "team": ordinary headings
schema.push('the plant and animal varieties'); // what the database is about, in its own published name
schema.push('Agronomic characteristics'); // our English label for a legacy field; an abstract uses the same words
const schemaText = flat(schema.join('\n'));

// words the public demo baseline already contains are not evidence of a leak
const baseline = flat(git('ls-tree', '-r', '--name-only', BASELINE).split('\n').filter((f) => /\.(ts|astro|md|mjs|json)$/.test(f))
  .map((f) => git('show', `${BASELINE}:${f}`)).join('\n'));
const isPublicText = (n) => baseline.includes(n) || schemaText.includes(n);
const wanted = [...wholeValues].filter((n) => !isPublicText(n));

/** separate copied runs of source text in `text` */
function copiedRuns(text) {
  let runs = 0;
  for (let i = 0; i + WINDOW <= text.length; i += 1) {
    const window = text.slice(i, i + WINDOW);
    if (windows.has(window) && !isPublicText(window)) { runs += 1; i += WINDOW - 1; }
  }
  return runs;
}

// host details of the legacy server: matched whatever their length
const facts = readFileSync(join(G2, 'raw/host-facts.txt'), 'utf8');
const host = facts.match(/^target_hostname=(\S+)/m)?.[1];
if (!host) throw new Error('host name not found in evidence; refusing to report a pass');
const hosts = [host, host.split('.')[0]].filter((h) => h.length >= 5 && !baseline.includes(h));

const PATTERNS = [
  ['private network address', /\b(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+\b/g],
  ['email address', /[A-Za-z0-9._%+-]+@(?!anthropic\.com)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
  ['home directory path', /\/home\/[A-Za-z0-9_.-]+/g],
  ['token or private key', /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY/g],
  ['database dump', /PG[D]MP|PostgreSQL database [d]ump|^COPY \S+ \(.*\) FROM stdin;/gm],
];

// ---------- where it must not appear ----------
const targets = new Map(git('ls-files', '-co', '--exclude-standard', '-z').split('\0')
  .filter((f) => f && statSync(f, { throwIfNoEntry: false })?.isFile()).map((f) => [f, readFileSync(f, 'utf8')]));
for (const line of git('rev-list', '--objects', `${BASELINE}..HEAD`).split('\n').filter(Boolean)) {
  const [sha, path] = [line.slice(0, 40), line.slice(41)];
  const type = git('cat-file', '-t', sha).trim();
  if (type === 'blob') targets.set(`history ${sha.slice(0, 7)} ${path}`, git('cat-file', 'blob', sha));
  if (type === 'commit') targets.set(`commit ${sha.slice(0, 7)} message`, git('log', '-1', '--format=%B', sha));
}

let hits = 0;
for (const [label, content] of targets) {
  if (content.includes('\0') && !/^PG[D]MP/.test(content)) continue; // binary, e.g. screenshots
  // JSON and the legacy payload often store Thai as \uXXXX
  const text = flat(content.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
  const found = [
    ['migrated string', wanted.filter((n) => text.includes(n)).length + copiedRuns(text)],
    ['legacy host name', hosts.filter((h) => content.includes(h)).length],
    ...(label.endsWith('package-lock.json') ? [] : PATTERNS.map(([kind, rx]) => [kind, (content.match(rx) ?? []).filter((m) => !baseline.includes(m)).length])),
  ].filter(([, count]) => count);
  for (const [kind, count] of found) { hits += count; console.log(`  ✗ ${label}: ${count} ${kind}(s)`); }
}
console.log(hits ? 'LEAK SCAN: FAIL' : `LEAK SCAN: PASS (${wanted.length} short values and ${windows.size} text windows, ${hosts.length} host names, ${targets.size} files, blobs and messages)`);
process.exit(hits ? 1 : 0);
