#!/usr/bin/env node
/** Hostile and awkward inputs for the legacy-value transforms. Synthetic strings only. */
import assert from 'node:assert/strict';
import { detectLocale, isMarker, sanitizeRich, toPlain } from './lib/transform.mjs';
import { fieldDisposition } from './field-map.mjs';

const hostile = [
  '<script>alert(1)</script>hello',
  '<img src=x onerror=alert(1)>hello',
  '<p onclick="alert(1)" style="x" class="y">hello</p>',
  '<a href="javascript:alert(1)">hello</a>',
  '<a href="JaVaScRiPt&colon;alert(1)">hello</a>',
  '<a href="//evil.example/x">hello</a>',
  '<a href="index.php?option=com_zoo">hello</a>',
  '<iframe src="https://evil.example"></iframe><p>hello</p>',
  '<svg><script>alert(1)</script></svg><p>hello</p>',
  '<style>body{display:none}</style><p>hello</p>',
  'hello <<script>script>alert(1)<</script>/script>',
  '<p>hello<!-- <script>alert(1)</script> --></p>',
  '&lt;script&gt;alert(1)&lt;/script&gt; hello',
];
for (const input of hostile) {
  const out = sanitizeRich(input);
  assert.match(out, /hello/, input);
  // no live tag other than the allow-list, and no attributes at all on these inputs
  assert.doesNotMatch(out, /<(?!\/?(p|br|em|strong|i|b|u|ul|ol|li|sub|sup|a)\b)/, `${input} → ${out}`);
  assert.doesNotMatch(out, /<[a-z]+[^>]*\s(on\w+|style|class|src|href)=/i, `${input} → ${out}`);
}

assert.equal(sanitizeRich('<p><em>Genus</em> species</p>'), '<p><em>Genus</em> species</p>');
assert.equal(sanitizeRich('<p>&nbsp;</p>'), '', 'markup-only value is empty');
assert.equal(sanitizeRich('line one\nline two'), 'line one<br />line two');
assert.equal(sanitizeRich('a\n\nb'), '<p>a</p><p>b</p>');
assert.equal(sanitizeRich('size < 5 cm & > 1'), 'size &lt; 5 cm &amp; &gt; 1');
assert.equal(sanitizeRich('<h4>Heading</h4>'), '<p>Heading</p>');
assert.equal(sanitizeRich('<a href="https://example.org/a">x</a>'), '<a href="https://example.org/a" rel="noopener noreferrer nofollow">x</a>');
assert.equal(toPlain('<p>one</p><p>two&nbsp;&amp; three</p>'), 'one two & three');
assert.equal(detectLocale('ข้าว rice'), 'th');
assert.equal(detectLocale('rice'), 'en');
assert.equal(detectLocale('2560'), 'und');
assert.equal(isMarker('select', 'select'), true);
assert.equal(isMarker('select', 'option.0'), false);
assert.equal(isMarker('text', 'select'), false);
assert.throws(() => fieldDisposition('plant-ani', '00000000-0000-0000-0000-000000000000', 'text'), /unmapped field/);
console.log(`transform tests: PASS (${hostile.length} hostile inputs)`);
