/** Pure transforms for legacy ZOO values: marker detection, language tagging, safe HTML. */
import { decodeHTML, escapeUTF8 } from 'entities';
import sanitizeHtml from 'sanitize-html';

/** ZOO stores a form flag beside select values at path "select"; it is not data. */
export const isMarker = (fieldType, path) => fieldType === 'select' && path === 'select';

export function detectLocale(text) {
  if (/[\u0E00-\u0E7F]/.test(text)) return 'th';
  return /[A-Za-z]/.test(text) ? 'en' : 'und';
}

const HAS_TAG = /<\/?[a-z][^>]*>/i;
const BLOCK_END = /<\/(p|div|li|h[1-6]|tr|ul|ol)>|<br\s*\/?>/gi;

const RICH = {
  allowedTags: ['p', 'br', 'em', 'strong', 'i', 'b', 'u', 'ul', 'ol', 'li', 'sub', 'sup', 'a'],
  allowedAttributes: { a: ['href', 'rel'] },
  allowedSchemes: ['http', 'https'],
  allowProtocolRelative: false,
  transformTags: {
    h1: 'p', h2: 'p', h3: 'p', h4: 'p', h5: 'p', h6: 'p', div: 'p',
    // only absolute web links survive; anything else keeps its text and loses the link
    a: (tagName, attribs) => (/^https?:\/\//i.test(attribs.href ?? '')
      ? { tagName, attribs: { href: attribs.href, rel: 'noopener noreferrer nofollow' } }
      : { tagName: 'x-unlink', attribs: {} }),
  },
  exclusiveFilter: (frame) => frame.tag === 'p' && !frame.text.trim(),
};

/** Legacy value → HTML that is safe to inject: allow-listed tags, no attributes except http(s) links. */
export function sanitizeRich(value) {
  const source = String(value).replace(/\r\n?/g, '\n').trim();
  if (HAS_TAG.test(source)) return sanitizeHtml(source, RICH).trim();
  // plain textarea text: keep the author's line breaks
  return source
    .split(/\n\s*\n/)
    .map((para) => escapeUTF8(decodeHTML(para).trim()).replace(/\n/g, '<br />'))
    .filter(Boolean)
    .map((para, _, all) => (all.length > 1 ? `<p>${para}</p>` : para))
    .join('');
}

/** Legacy value → single-line plain text (for titles, search and short fields). */
export function toPlain(value) {
  const spaced = String(value).replace(BLOCK_END, ' $&');
  const stripped = sanitizeHtml(spaced, { allowedTags: [], allowedAttributes: {} });
  return decodeHTML(stripped).replace(/\s+/g, ' ').trim();
}
