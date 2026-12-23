import { expect, test } from 'bun:test';
import { plainText } from './html.ts';

test.each([
  ['<b>fork</b>lift <span class="hit">driver</span>', 'forklift driver'],
  ['Cook<br/>Clean</p><p>Serve', 'Cook Clean Serve'],
  [
    'Tools &amp; parts&nbsp;&ndash; it&#39;s &#x201C;new&#x201d;',
    "Tools & parts – it's “new”",
  ],
  ['It&#146;s 5&deg;', 'It’s 5°'],
  ['&lt;p&gt;Encoded&lt;/p&gt; markup', 'Encoded markup'],
  ['Lift &lt; 50 lbs, > 20 lbs', 'Lift < 50 lbs, > 20 lbs'],
  ['&amp;amp; &bogus; R&D &constructor;', '&amp; &bogus; R&D &constructor;'],
  ['&#0;&#xD800;&#x110000;', '\ufffd\ufffd\ufffd'],
  ['<!-- note -->Kept', 'Kept'],
  ['', ''],
])('reads %p as %p', (html, text) => {
  expect(plainText(html)).toBe(text);
});
