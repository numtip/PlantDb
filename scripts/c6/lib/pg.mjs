/** Minimal psql driver: no client library needed, SQL goes over stdin. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { PG } from '../config.mjs';

export function psql(sql, { db = PG.db } = {}) {
  return execFileSync(
    join(PG.bin, 'psql'),
    ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-h', PG.host, '-p', PG.port, '-d', db],
    { input: sql, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

/** Run a query that yields one JSON value. */
export const query = (sql, opts) => JSON.parse(psql(`SELECT coalesce(json_agg(q), '[]') FROM (${sql}) q;`, opts));

/** COPY a list of [kind, object] pairs into the temp staging table. */
export function copyBlock(rows) {
  const lines = rows.map(([kind, doc]) => `${kind}\t${JSON.stringify(doc).replace(/\\/g, '\\\\')}`);
  return `COPY stage(kind, doc) FROM STDIN;\n${lines.join('\n')}\n\\.\n`;
}
