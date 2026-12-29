import type { APIRoute } from 'astro';
import { isPreview } from '../data/catalog';
import { absoluteUrl } from '../i18n/urls';

/** A preview asks crawlers to stay away; a release points them at the sitemap. */
export const GET: APIRoute = () => new Response(
  `User-agent: *\n${isPreview ? 'Disallow: /' : 'Allow: /'}\n\nSitemap: ${absoluteUrl('th', 'sitemap.xml')}\n`,
  { headers: { 'content-type': 'text/plain; charset=utf-8' } });
