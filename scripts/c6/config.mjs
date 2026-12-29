/** Paths for the C6 staging pipeline. Real data only ever lives outside every git work tree. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const env = process.env;

export const STAGING = resolve(env.PLANTDB_STAGING_DIR ?? join(homedir(), 'plantdb-c6-staging'));
export const G2 = resolve(env.PLANTDB_G2 ?? join(homedir(), 'dbplant-snapshot-g2-20261009'));
export const C3 = resolve(env.PLANTDB_C3 ?? join(homedir(), 'agent-workspace/dbplant-c3-20261009'));
/** SHA-256 of each sealed SHA256SUMS: a copy that was edited and re-sealed is refused. */
export const PINNED = {
  g2: 'c9f7e9e468271e5156df4428fbcf2e80ead6f864c81daad809f7ae212c5f5bab',
  c3: '08daefb7ccb19d0ce579f74b23c5b23bc2fae56d38d38dd6a72415249b3c39e9',
};
export const PG = {
  bin: env.PGBIN ?? '/usr/lib/postgresql/16/bin',
  host: join(STAGING, 'run'),
  port: env.PLANTDB_PG_PORT ?? '55432',
  db: env.PLANTDB_DB ?? 'plantdb',
};

/** Throws when `path` sits inside a git work tree. */
export function assertOutsideGit(path) {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) throw new Error(`refusing: ${path} is inside the git work tree ${dir}`);
    if (dir === dirname(dir)) return;
  }
}
