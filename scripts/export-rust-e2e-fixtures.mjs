import { extractWithWeights } from '../packages/dom-extractor/dist/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
const stock = readFileSync('packages/dom-extractor/weights/tiny.bin');
const mc = readFileSync('crates/websift-core/weights/tiny-v10c-mc.bin');

// The TSV contains human labels, not model predictions. Keep it immutable.
const dir = 'crates/websift-core/tests/fixtures';
const rows = readFileSync(dir + '/e2e.tsv', 'utf8').trimEnd().split(/\r?\n/);
if (rows.length !== 16) throw Error('unexpected fixture count');
const probes = [
  '<article><h1>Ice on the river</h1><p class="byline">By Zoë Hall and Ana Lee</p><time datetime="2024-02-29">Yesterday</time><p>The team measured the water level twice a day throughout February and kept a written record of the results.</p></article>',
  '<article><h1>Spring runoff</h1><time itemprop="datePublished" datetime="2025-03-04"></time><p>The river overflowed its banks after three days of heavy rain, closing roads on both sides of town.</p></article>',
  '<article><h1>Calibration log</h1><p>Testing water gauges</p><table><tr><th>Sensor</th><th>Height</th></tr><tr><td>North</td><td>42 cm</td></tr><tr><td>South</td><td>38 cm</td></tr></table></article>',
];
const inputs = rows.map((line, i) => {
  const cols = line.split('\t');
  if (cols.length !== 7 || !cols[6]) throw Error('invalid TSV row ' + i);
  return cols[6];
});
const outputs = inputs.concat(probes).map((html, i) => {
  return [[stock, 'article'], [mc, 'main_content']].map(([weights, mode]) => {
    const { title, authors, publishedAt, bodyText, markdown, isArticle } =
      extractWithWeights(html, weights, {mode, format: 'markdown'});
    const plain = extractWithWeights(html, weights, {mode, format: 'text'});
    if (JSON.stringify([title, authors, publishedAt, bodyText, isArticle]) !==
        JSON.stringify([plain.title, plain.authors, plain.publishedAt, plain.bodyText, plain.isArticle]))
      throw Error('format-dependent fields at ' + i);
    console.log(i, mode, isArticle, authors, publishedAt);
    return {title, authors, date: publishedAt, body: bodyText, markdown: markdown ?? null, isArticle};
  });
});
writeFileSync(dir + '/e2e_js.json', JSON.stringify({probes, outputs}) + '\n');
