// Astro config — GitHub Pages project site (owner requirement: path /PlantDb/).
// i18n uses Astro's built-in routing (default locale "th" served at the base path, "en" at /en/).
import { defineConfig } from 'astro/config';
import { assertOutsideGit } from './scripts/c6/config.mjs';

// A build that reads real data (PLANTDB_DATA) may only write outside every git work tree.
const outDir = process.env.PLANTDB_OUT_DIR ?? './dist';
if (process.env.PLANTDB_DATA) {
  assertOutsideGit(process.env.PLANTDB_DATA);
  assertOutsideGit(outDir);
}

export default defineConfig({
  outDir,
  // the public address; the defaults are the demo's
  site: process.env.PLANTDB_SITE ?? 'https://numtip.github.io',
  base: process.env.PLANTDB_BASE ?? '/PlantDb',
  trailingSlash: 'always',
  build: { format: 'directory' },
  i18n: {
    defaultLocale: 'th',
    locales: ['th', 'en'],
    routing: { prefixDefaultLocale: false, redirectToDefaultLocale: false },
  },
  // no inline scripts, so the server can forbid them (Content-Security-Policy)
  vite: { build: { assetsInlineLimit: 0 } },
  devToolbar: { enabled: false },
});
