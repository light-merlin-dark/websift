// Run from repository root. Only synthetic HTML and released checkpoints.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseWeights } from '../packages/dom-extractor/src/compact-core.js';
import { trimPage } from '../packages/dom-extractor/src/prune.js';
import { parseHtml, extractBlocks } from '../packages/dom-extractor/src/html-tree.js';
import { chooseBlocks, bodyTextOf, renderMarkdown } from '../packages/dom-extractor/src/selection.js';

const dir = 'crates/websift-core/tests/fixtures/';
mkdirSync(dir, { recursive: true });
// One flat JSON array per line inside a standard JSON array. This lets the
// std-only tests read the corpus without shipping a general JSON parser.
function save(name, rows) {
  const data = '[\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n]\n';
  writeFileSync(dir + name + '.json', data);
  console.log(name, rows.length, Buffer.byteLength(data));
}

// The public JS parser exposes just pageScore. Rotate each intact forest
// into that slot, preserving the original parser, thresholds and scorer.
function scorers(bytes) {
  const original = parseWeights(bytes);
  let pos = 16;
  const parts = Array.from({ length: 10 }, () => {
    const start = pos;
    pos += 4;
    let todo = bytes.readUInt16LE(pos);
    pos += 2;
    while (todo) {
      const split = bytes.readUInt16LE(pos) < 32768;
      pos += split ? 4 : 2;
      todo += split ? 1 : -1;
    }
    return bytes.subarray(start, pos);
  });
  return parts.map((part, i) => i === 0 ? original.pageScore : parseWeights(Buffer.concat([
    bytes.subarray(0, 16), part, ...parts.filter((_, k) => k !== i), bytes.subarray(pos),
  ])).pageScore);
}
const scores = [];
for (const path of ['packages/dom-extractor/weights/tiny.bin',
  ...['c', 'd', 'e'].map(v => 'crates/websift-core/weights/tiny-v10' + v + '-mc.bin')]) {
  const models = scorers(readFileSync(path));
  for (let seed = 0; seed < 32; seed++) {
    const x = Float32Array.from({ length: 512 }, (_, j) => seed < 3 ? seed - 1 :
      ((j * 73 + seed * 151 + j * seed * 7) % 257 - 40) / [1, 16, 256][seed % 3]);
    scores.push([seed, ...models.map(score => score(x, 1)[0])]);
  }
}
save('forests', scores);

const slot = '<template id="B:0"></template>';
const seg = '<div hidden id="S:0">café</div>';
const call = '<script>$RC("B:0","S:0");</script>';
const inner = '<template id="P:1"></template>';
const more = '<div hidden="" id="S:1">世界</div>';
const rs = '<script>$RS("S:1","P:1")</script>';
save('prune', [
  slot + seg + call, inner + more + rs,
  'A' + slot + 'B<div hidden id="S:0">x' + inner + 'y</div>' + more + rs + call,
  slot + seg, slot + call, seg + call, seg + slot + call,
  slot + '<div hidden id="S:0">unclosed' + call,
  slot + seg + '<script>ignore($RC("B:0","S:0"))</script>',
  slot + seg + '<script type="application/ld+json">$RC("B:0","S:0")</script>',
  slot + seg + more + call + '<script>$RC("B:0","S:1")</script>',
  '<!-- x --><nav title=">">a<nav>b</nav></nav>ok<style>x</style>',
  '<form><main>keep</main></form><footer>byline</footer><aside>x</aside>',
  '<script>x</script><nav>unclosed', '<p>ok</p><script>bad',
].map(html => [html, trimPage(html)]));

const rich = '<article><h2>Guide &amp; notes</h2><p>Read <a href="/a">more</a>.</p>' +
  '<ul><li>One</li><li>Two</li></ul><blockquote>Line<br>Next</blockquote>' +
  '<pre><code>let n = 1;\n  n += 2;</code></pre>' +
  '<table><tr><th>Name</th><th>Price</th></tr><tr><td>A|B</td><td>€2</td></tr>' +
  '<tr><td>Tea</td><td>€3</td></tr></table></article>';
const locales = ['Plain ASCII', 'Grüße aus Köln', 'Été à Paris', 'El niño', 'São João',
  'Città più', 'IJsselmeer één', '日本語の記事', '한국어 문장', '中文内容', 'العربية'];
const pages = [rich, ...locales.map(s => '<article><p>' + s + ' &amp; &#169; &#x1F30D;</p></article>'),
  '<header>Top</header><nav class="menu"><a href="/">Home</a></nav><footer>End</footer>',
  '<section role="article"><p class="author">By me</p><p hidden>Hidden</p></section>',
  '<div class="comments related"><p style="display: none">Quiet</p></div>',
  '<head><title>not body</title></head><body><!--skip--><style>p{}</style><script>bad()</script><p>a<br>b<img src="a"></p></body>',
  '<p>first<p>second<ul><li>A<li>B</ul>',
  '<p><a href="https://example.org">link</a> and <a href="//external">bare</a></p>',
  '<p><textarea>1 &lt; 2 &amp; 3</textarea></p><p>ok &eacute; &nbsp; &mdash; &#x80;</p>',
  '<div role="navigation"><header class="heroOverlay"><p>Inside</p></header></div>',
  '<article><p class="postBody"><span hidden>H</span> visible</p><p aria-hidden="true">off</p></article>',
  '<footer role="contentinfo"><p class="author byline">Writer</p></footer>',
  '<p><title>1 &lt; 2 &amp; 3</title></p>',
];
const blocksOf = html => extractBlocks(parseHtml(html));
save('blocks', pages.map(html => [html, ...blocksOf(html).flatMap(b => {
  const c = b.context;
  return [b.tag, b.text, b.wordCount, b.linkWordCount, b.linkCount, b.domDepth,
    c.inNav, c.inHeader, c.inFooter, c.inArticle, c.isHidden,
    [...c.chromeClassFlags].sort().join(','), [...c.extractionClassFlags].sort().join(',')];
})]));
const cases = [rich, pages.find(page => page.includes("//external")), '<div class="teaser"><p><a href="/">Card</a></p></div>',
  '<article><p>' + 'word '.repeat(105) + '</p></article><p class="comments">Reply</p><p class="related">Other</p>',
  '<p>start</p>' + '<p>gap</p>'.repeat(17) + '<p>end</p>',
  '<p>first</p><p>second</p><p>third</p>',
  ('<h3>Title</h3><p>one two three four five six seven eight</p>').repeat(2),
  ('<p>' + 'alpha '.repeat(13) + '</p><p>' + 'beta '.repeat(13) + '</p><p>' + 'gamma '.repeat(13) + '</p>').repeat(2),
];
const selection = [];
for (const [k, html] of cases.entries()) for (const mc of [false, true]) {
  const b = blocksOf(html);
  const p = k === 4 ? [0.9, ...Array(17).fill(0), 0.6] : k === 5 ? [0.43, 0.81, 0.82] : b.map(() => 0.9);
  const span = k === 5 ? [0.96, 0.49, 0.49] : b.map(() => 0.8);
  const keep = chooseBlocks(b, p, 0.5, span, mc);
  selection.push([html, mc, p.join(','), span.join(','), keep.join(','),
    keep.map(i => bodyTextOf(b[i])).join('\n\n').trim(), renderMarkdown(b, keep) ?? '']);
}
save('selection', selection);
