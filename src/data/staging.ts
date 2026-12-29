/**
 * Optional real-data source for the private C6 staging build.
 *
 * `PLANTDB_DATA` points at the JSON written by scripts/c6/export.mjs, which lives outside git.
 * Without it (CI, the public demo) the site is built from the synthetic fixtures only.
 */
import { readFileSync } from 'node:fs';
import type { Locale } from '../i18n/ui';
import type { CatalogItem, Category } from './catalog';

export type DetailEntry = { lang: Locale | 'und'; html: string; block: boolean };
export type DetailRow = { key: string; paired: boolean; entries: DetailEntry[] };
export type DetailSection = { key: string; rows: DetailRow[] };

export type StagingData = {
  meta: { snapshotDate: string; generatedAt: string };
  categories: Category[];
  items: CatalogItem[];
  about: { title: string; lang: Locale | 'und'; html: string; provenance: string };
};

export function loadStagingData(): StagingData | null {
  const file = process.env.PLANTDB_DATA;
  return file ? (JSON.parse(readFileSync(file, 'utf8')) as StagingData) : null;
}
