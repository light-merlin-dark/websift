// SPDX-License-Identifier: MIT
// Run from repository root with the package's build dependencies installed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractWithWeights } from '../packages/dom-extractor/dist/index.js';
import { parseWeights } from '../packages/dom-extractor/src/compact-core.js';
import { buildBodyWindowFeatures } from '../packages/dom-extractor/src/inference.js';
import { geometry, augment } from '../packages/dom-extractor/src/geometry.js';

const pkg = resolve('packages/dom-extractor');
const nm = resolve(pkg, 'node_modules');
const entities = existsSync(`${nm}/htmlparser2/node_modules/entities`)
  ? `${nm}/htmlparser2/node_modules/entities` : `${nm}/entities`;
const { build } = await import(pathToFileURL(`${nm}/esbuild/lib/main.js`));
// Use the source feature builders with the same package aliases as scripts/build.mjs.
const bundle = await build({
  stdin: { resolveDir: `${pkg}/src`, contents: `
    export { trimPage } from './prune.js';
    export { parseHtml, extractBlocks } from './html-tree.js';
    export { extractMetadata } from './metadata.js';
    export { extractBodyFeatures } from './candidates.js';` },
  alias: { htmlparser2: `${nm}/htmlparser2/dist/esm/Parser.js`, entitiesDirect: `${entities}/dist/esm/decode.js` },
  platform: 'node', format: 'esm', bundle: true, write: false,
});
const src = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const dir = 'crates/websift-core/tests/fixtures/';
const cases = [['article-en', readFileSync('examples/article.html','utf8')]];
for (const line of readFileSync(dir+'e2e.tsv','utf8').trimEnd().split(/\r?\n/)) {
  const [kind, locale,,,,,html] = line.split('\t');
  if (kind !== 'article' || locale !== 'en') cases.push([kind+'-'+locale,html]);
}
cases.push(['table', '<main><h2>Readings</h2><table><tr><th>Station</th><th>Level</th></tr><tr><td>North bridge station</td><td>Three metres above the summer baseline</td></tr><tr><td>South bridge station</td><td>Two metres below the winter baseline</td></tr></table></main>'],
  ['list','<main><h1>Checklist</h1><ul><li>Inspect the <strong>probe</strong> for corrosion before each measurement.</li><li>Record readings in the <a href="/log">field log</a> every morning.</li><li>Return the sensor to its protective case.</li></ul></main>'],
  ['structured','<html><head><script type="application/ld+json">{"@graph":[{"@type":"Person","@id":"#a","name":"T. Park"},{"@type":"NewsArticle","headline":"Field report","author":{"@id":"#a"},"datePublished":"2026-02-03"}]}</script></head><body><article><h1>Field report</h1><p>The river rose again yesterday after heavy rainfall upstream and the station recorded a new monthly high.</p></article></body></html>']);
const models = [['article',readFileSync(`${pkg}/weights/tiny.bin`)],['main_content',readFileSync('crates/websift-core/weights/tiny-v10c-mc.bin')]];
const segmenter = new Intl.Segmenter('und',{granularity:'word'});
const fixtures = [];
for (const [name,html] of cases) {
  const root = src.parseHtml(src.trimPage(html));
  const blocks = src.extractBlocks(root);
  for (const b of blocks) {
    if (b.text.length<10 || b.wordCount*6>b.text.length || !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{4}/u.test(b.text)) continue;
    const words = Array.from(segmenter.segment(b.text.slice(0,8192))).filter(p=>p.isWordLike).length;
    b.wordCount = Math.max(words,b.wordCount);
  }
  const {pageFeatures:page,blockFeatures:bf} = src.extractBodyFeatures(root,blocks,src.extractMetadata(root));
  const n=blocks.length;
  const matrix=augment(buildBodyWindowFeatures(bf,n,69,page,24),geometry(blocks));
  const rows=Array.from(new Set([0,Math.floor(n/2),n-1]),i=>{
    const b=blocks[i], near=blocks.slice(Math.max(0,i-8),i+9);
    const cards=[near.filter(x=>x.tag===b.tag).length,blocks.filter(x=>x.text===b.text).length,+/[$€£¥₹]/.test(b.text),+/[0-9]/.test(b.text),near.filter(x=>/^h[234]$/.test(x.tag)).length,near.filter(x=>x.tag==='li').length];
    return {i,features:[...matrix.slice(i*467,i*467+467),...cards]};
  });
  const outputs=[];
  for (const [mode,bytes] of models) {
    if (parseWeights(bytes).mc !== (mode==='main_content')) throw Error('checkpoint mismatch');
    const plain=extractWithWeights(html,bytes,{mode,format:'text'});
    const md=extractWithWeights(html,bytes,{mode,format:'markdown'});
    if (JSON.stringify(md.bodyBlockIds)!==JSON.stringify(plain.bodyBlockIds) || md.isArticle!==plain.isArticle) throw Error(name);
    outputs.push({mode,bodyBlockIds:plain.bodyBlockIds,bodyText:plain.bodyText,markdown:md.markdown??null,isArticle:plain.isArticle});
  }
  fixtures.push({name,html,page:[...page],n,rows,outputs});
}
writeFileSync(dir+'body_parity.json',JSON.stringify(fixtures)+'\n');
console.log(`${fixtures.length} pages, ${fixtures.length*4} model/format comparisons`);
