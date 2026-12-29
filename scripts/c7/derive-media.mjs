#!/usr/bin/env node
/**
 * Web copies of the original photographs, in <staging>/media/web. Never enlarged, never retouched:
 * only resized, recompressed and stripped of metadata (camera and location data). File names are
 * derived from the content hash, so legacy paths do not appear on the site.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { assertOutsideGit, STAGING } from '../c6/config.mjs';

assertOutsideGit(STAGING);
const WIDTHS = [160, 360, 640, 1100];
const web = join(STAGING, 'media/web');
mkdirSync(web, { recursive: true, mode: 0o700 });
const { files } = JSON.parse(readFileSync(join(STAGING, 'media/manifest.json'), 'utf8'));
const bySha = new Map(Object.entries(files).map(([path, f]) => [f.sha256, path]));
const queue = [...bySha];
const index = {};
const keep = new Set();
sharp.concurrency(1);

async function worker() {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const [sha, path] = job;
    const input = sharp(readFileSync(join(STAGING, 'media/original', path))).rotate().flatten({ background: '#ffffff' });
    const { info } = await input.clone().toBuffer({ resolveWithObject: true });
    const id = sha.slice(0, 16);
    const widths = [...new Set(WIDTHS.map((w) => Math.min(w, info.width)))];
    for (const w of widths) {
      const name = `${id}-${w}.webp`;
      keep.add(name);
      if (!existsSync(join(web, name))) await input.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: w === info.width ? 84 : 78 }).toFile(join(web, name));
    }
    // average of the well-coloured pixels: used only to order the home page wall
    const { data } = await input.clone().resize(24, 24, { fit: 'cover' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    let [r, g, b, n] = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 3) { const s = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) + 8; r += data[i] * s; g += data[i + 1] * s; b += data[i + 2] * s; n += s; }
    index[sha] = { id, width: info.width, height: info.height, widths, colour: [r / n, g / n, b / n].map(Math.round) };
  }
}
await Promise.all(Array.from({ length: Math.max(2, Math.min(6, cpus().length - 1)) }, worker));
for (const f of readdirSync(web)) if (!keep.has(f)) rmSync(join(web, f));
writeFileSync(join(STAGING, 'media/web.json'), JSON.stringify(index), { mode: 0o600 });
console.log(`web copies: ${keep.size} files for ${bySha.size} distinct photographs`);
