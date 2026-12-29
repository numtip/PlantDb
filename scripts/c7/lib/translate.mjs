/** Line-level translation memory: the English copy keeps the source's lines and inline tags. */
const BREAK = /(<br\s*\/?>|<\/?(?:p|ul|ol|li)>)/i;

/** visible lines of sanitised HTML, inline tags included */
export const linesOf = (html) => html.split(BREAK).filter((x) => x && !BREAK.test(x)).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);

/** same HTML with every line replaced by `lookup(line)`; null when any Thai line has no translation */
export function translateHtml(html, lookup) {
  let missing = false;
  const out = html.split(BREAK).map((part) => {
    if (!part || BREAK.test(part)) return part;
    const line = part.replace(/\s+/g, ' ').trim();
    if (!line || !/[\u0E00-\u0E7F]/.test(line)) return part;
    const english = lookup(line);
    if (english === undefined) { missing = true; return part; }
    return english;
  }).join('');
  return missing ? null : out;
}
