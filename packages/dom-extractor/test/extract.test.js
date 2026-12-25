import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { extractWithWeights, extract, extractMany, ExtractError } from "../dist/index.js";
import { chooseBlocks } from "../src/selection.js";

test("combined gzip size is under 99 decimal kB", () => {
  const bytes = ["../dist/index.js", "../dist/tiny.bin"].reduce(
    (sum, file) =>
      sum +
      gzipSync(readFileSync(new URL(file, import.meta.url)), { level: 9 })
        .length,
    0,
  );
  assert.ok(bytes < 99000, `Expected <99000 B gzipped, got ${bytes}`);
});

for (const [lang, label, name, date, prose] of [
  ["de", "Von", "Lena Koch", "17. März 2025", "Im Frühling messen wir den Wasserstand des Flusses jeden Morgen an derselben Brücke."],
  ["fr", "Par", "Luc Martin", "17 mars 2025", "Chaque matin, les chercheurs mesurent la hauteur de la rivière depuis le même pont."],
  ["es", "Por", "Ana Ruiz", "17 de marzo de 2025", "Durante la primavera medimos el nivel del río desde el mismo puente cada mañana."],
  ["pt", "Por", "Rui Silva", "17 de março de 2025", "Todas as manhãs a equipa mede o nível da água do rio a partir da mesma ponte."],
  ["it", "Di", "Luca Rossi", "17 marzo 2025", "Ogni mattina i ricercatori misurano il livello del fiume dallo stesso ponte in città."],
  ["nl", "Door", "Piet Visser", "17 maart 2025", "Elke ochtend meet de onderzoeksgroep de waterstand van de rivier vanaf dezelfde brug."],
  ["ja", "投稿", "田中美咲", "2025年3月17日", "春になると研究チームは毎朝同じ橋から川の水位を測り、前日の記録と比較します。"],
  ["ko", "작성", "김민수", "2025년 3월 17일", "연구팀은 매일 아침 같은 다리에서 강의 수위를 측정하고 전날의 기록과 비교합니다."],
  ["zh", "作者", "陈晓明", "2025年3月17日", "每年春天，研究人员每天早晨都会在同一座桥上测量河流水位，并与前一天的记录进行比较。"],
]) {
  test(lang + ": visible byline, local date and prose", async () => {
    const html = `<html lang="${lang}"><body><article><h1>${prose}</h1>
      <p class="byline">${label} <a rel="author">${name}</a></p><time>${date}</time>
      ${Array.from({length: 8}, (_, i) => `<p>${i + 1}. ${prose} ${prose}</p>`).join("")}
      </article></body></html>`;
    const r = await extract(html, {mode: "main_content"});
    assert.deepEqual([r.authors, r.publishedAt, r.bodyText?.includes("5. " + prose)], [[name], "2025-03-17", true]);
  });
}

test("lead credits and visible revisions require independent evidence", async () => {
  const page = (credit, date) => extract(`<html><head>
    <meta property="article:published_time" content="2023-04-10T14:00:00Z">
    <meta property="article:modified_time" content="2025-08-20T14:00:00Z">
    </head><body><article><h1>How we monitored changes in river height</h1>
    <p class="byline">${credit}</p><time>${date}</time>
    ${"<p>We measured the river from the same bridge each morning and compared the results with earlier measurements.</p>".repeat(8)}
    </article></body></html>`, {mode: "main_content", trace: true});
  const revised = await page("Posted by riverPilot on Wednesday", "August 20, 2025");
  assert.deepEqual(revised.authors, ["riverPilot"]);
  assert.equal(revised.trace.fieldBlocks.author.length, 1);
  assert.equal(revised.publishedAt, "2025-08-20");
  const original = await page("By Maria Vega and David Hill, Newsroom", "April 10, 2023");
  assert.deepEqual([...original.authors].sort(), ["David Hill", "Maria Vega"]);
  assert.equal(original.publishedAt, "2023-04-10");
});

test("rejects invalid or oversized inputs", async () => {
  for (const bad of [
    "",
    null,
    "https://example.com",
    "<html>" + "a".repeat(10485760),
  ]) {
    await assert.rejects(() => extract(bad), ExtractError);
  }
});

test("long gap suppresses weak suggestions but permits a second strong region", () => {
  const b = Array.from({ length: 24 }, () => ({
    tag: "p",
    context: { inArticle: true },
    wordCount: 50,
    linkWordCount: 0,
  }));
  const p = new Float32Array(24);
  p[0] = 0.9;
  p[20] = 0.6;
  p[22] = 0.95;
  assert.deepEqual(chooseBlocks(b, p, 0.5), [0, 22]);
});

const title = "Using a queue to distribute work across many machines";
const body = Array.from(
  { length: 10 },
  (_, i) =>
    "<p>In experiment " +
    i +
    " each worker takes a message off the queue and processes it. We can control the number of jobs in flight by adjusting the number of available workers.</p>",
).join("");

for (const name of [null, "Tae Kim"]) {
  test("extracts article " + (name ? "with credit" : "without credit"), async () => {
    const html =
      "<html><head><title>" +
      title +
      "</title>" +
      (name ? '<meta name="author" content="' + name + '">' : "") +
      "</head><body><article><h1>" +
      title +
      "</h1>" +
      (name
        ? '<p class="byline">By <a rel="author">' + name + "</a></p>"
        : "") +
      '<time datetime="2025-04-10">April 10, 2025</time>' +
      body +
      "</article><footer>Post on LinkedIn</footer></body></html>";
    const result = await extract(html, {
      url: "https://example.com/blog/distributing-work",
    });
    assert.equal(result.isArticle, true);
    assert.equal(result.title, title);
    assert.equal(result.publishedAt, "2025-04-10");
    assert.deepEqual(result.authors, name ? [name] : []);
    assert.ok(result.authorPresence >= 0 && result.authorPresence <= 1);
    assert.match(result.bodyText, /experiment 9/);
    assert.doesNotMatch(result.bodyText, /LinkedIn/);
  });
}

for (const separator of ["paragraphs", "breaks"]) {
  test("recovers prose from a one-row layout table with " + separator, async () => {
    const prose = separator === "paragraphs" ? body :
      "<font>September 2026<br><br>" +
      body.replaceAll("</p><p>", "<br> \n <br>").slice(3, -4) + "</font>";
    const html = `<html><head><title>${title}</title></head><body>
      <table><tr><td><a href="/">Home</a></td>
      <td><img alt="${title}">${prose}</td></tr></table></body></html>`;
    const r = await extract(html, { url: "https://example.org/essay.html" });
    assert.equal(r.isArticle, true);
    assert.equal(r.title, title);
    assert.equal(r.bodyBlockIds.length, 10);
    assert.equal(r.bodyText, body.replaceAll("</p><p>", "\n\n").slice(3, -4));
  });
}

test("data and code tables stay together even with long paragraphs", async () => {
  const code = body.replaceAll("</p><p>", "\n\n").slice(3, -4);
  const html = `<head><title>${title}</title></head><body><article><h1>${title}</h1>${body}
    <table><tr><th>Run</th><th>Notes</th></tr>
    <tr><td>42</td><td>${body}</td></tr></table>
    <table><tr><td>1</td><td><pre>${code}</pre></td></tr></table>
    </article></body>`;
  const { init, extract: browserExtract } = await import("../../../site/webxtract.browser.mjs");
  const weights = readFileSync(new URL("../dist/tiny.bin", import.meta.url));
  await init("data:application/octet-stream;base64," + weights.toString("base64"));
  const { trace } = await browserExtract(html, { trace: true });
  assert.deepEqual(trace.blocks.map(b => b.tag), ["h1", ...Array(10).fill("p"), "table", "table"]);
});

test("extractMany handles mixed valid and invalid pages", async () => {
  const html = readFileSync(new URL("../../../examples/article.html", import.meta.url), "utf8");
  const batch = await extractMany([html, "not html"], {
    url: "https://example.org/blog/batched-writes",
  });
  assert.equal(batch.results.length, 2);
  assert.equal(batch.results[0].status, "ok");
  assert.equal(batch.results[0].result.title, "Why we batched our writes");
  assert.deepEqual(batch.results[0].result.authors, ["Tae Kim"]);
});

test("forwards trace, supports main_content mode, markdown format, and validates options", async () => {
  const html = `<html><head><title>API Docs</title></head><body>
    <nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>
    <main>
      <h1>Getting Started</h1>
      <p>Install the package and see our <a href="https://example.org/guide">full guide</a> for examples.</p>
      <ul><li>Fast startup</li><li>Zero dependencies</li></ul>
      <pre>npm install webxtract</pre>
      <blockquote>Keep outputs deterministic across hosts.</blockquote>
      <table><tr><th>Flag</th><th>Default</th><th>Description</th></tr><tr><td>mode</td><td>article</td><td>Choose strict article extraction or main_content extraction across arbitrary web page types.</td></tr></table>
    </main>
    <footer>Copyright 2026</footer></body></html>`;

  const traced = await extract(html, { mode: "main_content", format: "markdown", trace: true });
  assert.ok(traced.trace && Array.isArray(traced.trace.blocks) && traced.trace.blocks.length > 0);
  assert.ok(traced.trace.fieldBlocks && Array.isArray(traced.trace.fieldBlocks.body));
  assert.ok(traced.bodyText && traced.bodyText.length > 0);
  assert.match(traced.markdown || "", /Getting Started/);
  assert.match(traced.markdown || "", /\[full guide\]\(https:\/\/example\.org\/guide\)/);
  assert.match(traced.markdown || "", /npm install webxtract/);
  assert.match(traced.markdown || "", /\| Flag \| Default \| Description \|/);

  // Non-article short listing should still yield content in main_content mode
  const listing = `<html><head><title>Catalog</title></head><body>
    <nav><a href="/">Home</a><a href="/a">A</a><a href="/b">B</a></nav>
    <div><h2>Product One</h2><p>Durable widget priced at $49 with free shipping.</p></div>
    <div><h2>Product Two</h2><p>Compact sensor priced at $29 for indoor use.</p></div>
  </body></html>`;
  const art = await extract(listing, { mode: "article" });
  const mc = await extract(listing, { mode: "main_content" });
  if (!art.isArticle) {
    assert.equal(art.bodyText, null);
    assert.equal(mc.isArticle, false);
    assert.ok(mc.bodyText && mc.bodyText.length > 0);
  }

  await assert.rejects(() => extract(html, { mode: "bogus" }), ExtractError);
  await assert.rejects(() => extract(html, { format: "pdf" }), ExtractError);
});

import { trimPage } from "../src/prune.js";
import { spanFeatures } from "../src/boundary.js";
import { extractMany as parallel } from "../dist/batch.js";
test("skip chrome while retaining article, footer bylines and structured data", () => {
  const input =
    '<script>const a="<nav>"</script><script type="application/ld+json">{}</script><nav><nav>submenu</nav>bar</nav><form><article>story</article></form><footer class="byline">Writer</footer>';
  const kept = trimPage(input);
  assert.ok(!kept.includes("submenu") && !kept.includes("const a"));
  for (const word of ["ld+json", "story", "Writer"])
    assert.ok(kept.includes(word));
  assert.equal(trimPage("<aside>no closing tag"), "<aside>no closing tag");
});
test("span features use the correct neighbors and never divide by zero", () => {
  const p = [0.2, 0.9, 0.5],
    z = spanFeatures(
      p,
      p.map(() => new Array(29).fill(0)),
    );
  assert.equal(z.length, 135);
  assert.ok(z.every(Number.isFinite));
  assert.ok(Math.abs(z[49] - 0.2) < 1e-6);
  assert.equal(z[50], 0.5);
  assert.ok(spanFeatures([0], [new Array(29).fill(0)]).every(Number.isFinite));
});
test("worker results match single-page inference in order and errors are isolated", async () => {
  const html = "<html><body><p>Example</p></body></html>";
  const batch = await parallel([{ html }, { html: "" }, { html }], {
    workers: 2,
  });
  assert.deepEqual(batch[0].result, await extract(html));
  assert.ok(batch[1].error);
  assert.deepEqual(batch[2], batch[0]);
  assert.deepEqual(await parallel([]), []);
});

test("place nested streamed sections in document order without executing JS", () => {
  const html =
    '<main><template id="B:1"></template></main>' +
    '<div hidden id="S:1"><h1>Title</h1><template id="P:4"></template></div>' +
    '<script>throw Error();$RC("B:1","S:1")</script>' +
    '<div hidden="" id="S:2"><div><p>Body</p></div></div>' +
    '<script>$RS("S:2","P:4")</script><div hidden>Unrelated</div>';
  assert.equal(trimPage(html),
    "<main><h1>Title</h1><div><p>Body</p></div></main><div hidden>Unrelated</div>");
});

test("ignore unmatched, unclosed and unconfirmed streamed segments", () => {
  const source = '<template id="P:1"></template><div hidden id="S:1">Text';
  assert.equal(trimPage(source + '</div>'), source + '</div>');
  assert.equal(trimPage(source + '<script>$RS("S:1","P:1")</script>'), source);
  assert.equal(trimPage(source + '</div><script>$RS("S:1","P:3")</script>'), source + '</div>');
});

test("packaged extractor recovers streamed prose and decodes named entities", async () => {
  const text = body.replace("experiment 2", "experiment 2 &copy; &euro;");
  const html = '<article><h1>' + title + '</h1><template id="P:1"></template></article>' +
    '<div hidden id="S:1">' + text + '</div><script>$RS("S:1","P:1")</script>';
  const result = await extract(html);
  assert.equal(result.isArticle, true);
  assert.match(result.bodyText, /experiment 2 © €/);
  assert.match(result.bodyText, /experiment 9/);
});

function block(text, flag, tag = "p") {
  return {
    tag, text, wordCount: 40, linkWordCount: 0,
    context: { inArticle: true, chromeClassFlags: new Set(flag ? [flag] : []) },
  };
}

test("remove repeated runs while preserving short repeats and standalone stories", () => {
  const rows = ["a", "b", "c", "a", "b", "c", "d", "a"].map(x => block(x));
  rows.push(block("comment", "comment"), block("recommendation", "related"));
  const select = b => chooseBlocks(b, b.map(() => 0.99), 0.5);
  assert.deepEqual(select(rows), [0, 1, 2, 6, 7]);
  assert.deepEqual(select(rows.slice(-2)), [0, 1]);
});

test("restore a series of tables under headings, leave isolated panels alone", () => {
  const h = block("Plan", null, "h3"), table = block("Data", null, "table");
  const select = b => chooseBlocks(b, [0.94, 0.3, 0.87, 0.3], 0.5, [1, 0.8, 1, 0.8]);
  assert.deepEqual(select([h, table]), [0]);
  assert.deepEqual(select([h, table, h, table]), [0, 1, 2, 3]);
  assert.deepEqual(select([h, table, h, { ...table, isHidden: true }]), [0, 1, 2]);
});

test("a story with no spaces between Japanese words survives the page gate", async () => {
  const paragraph =
    "東京の公園では今朝から地域の住民が集まり、新しい遊歩道に沿って木を植えました。" +
    "子どもたちは苗木の育て方を学び、来年の春にも観察を続ける予定です。";
  const paragraphs = Array.from({ length: 6 }, (_, i) =>
    "<p>第" + (i + 1) + "回の活動です。" + paragraph + "</p>");
  const heading = "地域の公園で住民が植樹";
  const result = await extract(
    '<html lang="ja"><head><title>' + heading + "</title></head><body>" +
    "<article><h1>" + heading + "</h1>" + paragraphs.join("") + "</article></body></html>",
  );
  assert.equal(result.isArticle, true);
  assert.ok(result.bodyText.includes("第1回の活動です。" + paragraph));
  assert.ok(result.bodyText.includes("第6回の活動です。" + paragraph));
});

test("a brief article keeps its ending and omits the trailing navigation", async () => {
  const lead = "Servers distribute jobs across a queue. Each worker runs one job and records the outcome.";
  const end = "An independent monitor retries work if a machine stops responding before its deadline.";
  const html = "<html><head><title>" + title + "</title></head><body>" +
    "<article><h1>" + title + "</h1><p>" + lead + "</p><p>" + end +
    "</p></article><nav><a href='/more'>Read more stories</a></nav></body></html>";
  const result = await extract(html);
  assert.ok(result.bodyText.includes(lead));
  assert.ok(result.bodyText.endsWith(end));
});

test("both entry points use this package's release and checkpoint", async () => {
  const read = path => readFileSync(new URL(path, import.meta.url));
  const { name, version } = JSON.parse(read("../package.json"));
  const browser = await import("../../../site/webxtract.browser.mjs");
  const node = await import("../dist/index.js");
  const versionId = name + "-" + version;
  assert.equal(node.modelVersion, versionId);
  assert.equal(browser.modelVersion, versionId);
  const weights = read("../weights/tiny.bin");
  assert.deepEqual(weights, read("../dist/tiny.bin"));
  assert.deepEqual(weights, read("../../../site/tiny.bin"));
  await browser.init("data:application/octet-stream;base64," + weights.toString("base64"));
  const input = "<article><h1>" + title + "</h1>" + body + "</article>";
  assert.deepEqual(await node.extract(input), await browser.extract(input));
  assert.equal((await node.extractMany([input])).modelVersion, versionId);
});

test("a nested banner and quoted email do not hide an essay or date it", async () => {
  const html = `<head><title>${title}</title></head><body>
    <table><tr><td><img></td><td><table><tr><td><font>
    <table><tr><td><img>Apply for <a href="/signup">startup funding</a></td></tr></table>
    <p>March 2011<br><br>${body.replaceAll("</p><p>", "<br><br>").slice(3, -4)}</p>
    <pre>From: Alice
Date: Fri, Jan 23, 2009
An earlier note that belongs in the essay.</pre>
    </font></td></tr></table></td></tr></table></body>`;
  const r = await extract(html);
  assert.equal(r.isArticle, true);
  assert.equal(r.title, title);
  assert.equal(r.publishedAt, null);
  assert.doesNotMatch(r.bodyText, /startup funding|March 2011/);
  assert.match(r.bodyText, /experiment 0/);
  assert.match(r.bodyText, /experiment 9/);
  assert.match(r.bodyText, /An earlier note/);
});

test("MC-only checkpoint preserves stock article output and replays deterministically", async () => {
  for (const name of ['tiny-v10c-mc.bin', 'tiny-v10d-mc.bin', 'tiny-v10e-mc.bin']) {
    const bytes = readFileSync(new URL('../../../crates/websift-core/weights/' + name, import.meta.url));
    const html = '<article><h1>' + title + '</h1>' + body + '</article>';
    const opts = { trace: true, format: "markdown" };
    assert.deepEqual(extractWithWeights(html, bytes, opts), await extract(html, opts));
    const cards = '<main><h1>Books</h1><ul><li>History $10</li><li>Science $12</li></ul></main>';
    const mc = { ...opts, mode: "main_content" };
    const first = extractWithWeights(cards, bytes, mc);
    assert.deepEqual(first, extractWithWeights(cards, bytes.slice(), mc));
    assert.deepEqual(extractWithWeights(html, bytes, { ...opts, mode: "article" }), await extract(html, opts));
  }
});

test('sparse specialist: structured content, not executable script or unrelated schema', () => {
  const mc = readFileSync(new URL('../../../crates/websift-core/weights/tiny-v10d-mc.bin', import.meta.url));
  const check = (payload, expected) => {
    const html = '<html><body><div>Loading</div>' + payload + '</body></html>';
    const got = extractWithWeights(html, mc, { mode: 'main_content', format: 'markdown' });
    assert.equal(got.bodyText, expected);
    assert.deepEqual(got.bodyBlockIds, []);
    assert.equal(got.markdown, expected);
  };
  check('<script type="application/ld+json">{"@type":"Product","description":"Steel frame","additionalProperty":[{"name":"Weight","value":"8 kg"}]}</script>', 'Steel frame\n\nWeight\n\n8 kg');
  check('<script>{"topic_1":{"post_stream":{"posts":[{"cooked":"<p>Forum response</p>"}]}}}</script>', 'Forum response');
  check('<script type="application/ld+json">{"@type":"FAQPage","mainEntity":[{"name":"How?","acceptedAnswer":{"text":"Use water"}}]}</script>', 'How?\n\nUse water');
  check('<div data-preloaded="{&quot;topic_2&quot;:{&quot;post_stream&quot;:{&quot;posts&quot;:[{&quot;cooked&quot;:&quot;Detailed response&quot;}]}}}"></div>', "Detailed response");
  check('<script type="application/ld+json">{"@graph":[{"@type":"DiscussionForumPosting","articleBody":"Question body","comment":{"text":"Reply"}}]}</script>', "Question body\n\nReply");
  check('<script type="application/ld+json">{broken}</script><script type="application/ld+json">[{"@type":"Organization","name":"Unrelated company"},{"@type":"ItemList","itemListElement":[{"item":{"name":"First entry"}}]}]</script>', "First entry");
  check('<noscript><article>Full response here</article></noscript>', 'Full response here');
});

test('v10e prefers cleaned cooked posts and bounds long threads', () => {
  const mc = readFileSync(new URL('../../../crates/websift-core/weights/tiny-v10e-mc.bin', import.meta.url));
  const posts = [{ cooked: '<h1>Topic</h1><aside class=quote><p>Old</p></aside><p>Answer</p><div class=meta>noise</div><div class=lightbox-wrapper>pixels</div>' }, ...Array.from({length: 24}, () => ({ cooked: 'Reply' })), { cooked: 'Tail' }];
  const html = '<div>Loading</div><noscript><article>Duplicate topic</article></noscript><script>' + JSON.stringify({ post_stream: { posts } }) + '</script>';
  const got = extractWithWeights(html, mc, { mode: 'main_content', format: 'markdown' });
  assert.equal(got.bodyText, 'Answer\n\nReply');
  assert.equal(got.markdown, got.bodyText);
});

import { parseHtml, extractBlocks } from "../src/html-tree.js";
import { parseDateString } from "../src/dates.js";
import { trimPeripheralEdges } from "../src/selection.js";

test("pruner handles mixed-case raw-text close tags and hidden-state forms", () => {
  const data = '<script type="application/ld+json">{"name":"Water"}</SCRIPT>';
  const html = `<SCRIPT>head()</Script >${data}<Style>x{}</STYLE><p>Body</p><style>y{}</style><script>tail()</script>`;
  assert.equal(trimPage(html), `${data}<p>Body</p>`);
  assert.equal(trimPage("<script>unfinished"), "<script>unfinished");

  const form = '<form><input type="hidden" name="view"><p>Story text</p></form>';
  const search = '<form><p>Search the archive</p><input name="q"></form>';
  const badType = '<form><p>Search</p><input type="hidden-foo"></form>';
  assert.equal(trimPage(form + search + badType), form + "  ");
});

test("parser recovers unclosed head, stray body/html closes, CJK spacing, and anti-FOUC visibility:hidden", () => {
  const blocks = extractBlocks(parseHtml("<p>河流与森林</p><p>河流<strong>与</strong>森林</p><p>阅读 <a href='/'>河流与森林</a> 报告</p>"));
  assert.equal(blocks[0].text, "河流与森林");
  assert.equal(blocks[1].text, "河流与森林");
  assert.equal(blocks[2].text, "阅读 河流与森林 报告");

  const unclosed = extractBlocks(parseHtml("<head><title>River</title><center><p>At station 2 the water stayed calm.</p></center>"));
  assert.equal(unclosed.length, 1);
  assert.match(unclosed[0].text, /At station 2/);

  const stray = extractBlocks(parseHtml("<body><p>First.</p></body></html><p>Second.</p>"));
  assert.equal(stray.length, 2);
  assert.equal(stray[1].text, "Second.");

  const sentence = "研究团队在不同季节收集了河流的水样，并且记录了降雨前后的变化。";
  const paras = Array.from({ length: 6 }, (_, i) => `<p>第${i + 1}段，${sentence}${sentence}</p>`).join("");
  const doc = parseHtml(`<div style="visibility:hidden">${paras}<div hidden>Private</div><div style="display:none">Closed</div><div aria-hidden="true">Hidden</div></div>`);
  const divs = doc.findAll("div");
  assert.equal(divs[0].context.isHidden, false);
  assert.ok(divs.slice(1).every((n) => n.context.isHidden));

  for (const attr of ['hidden', 'aria-hidden="true"', 'role="dialog"', 'role="tabpanel"']) {
    const d = parseHtml(`<div ${attr} style="visibility:hidden">${paras}</div>`);
    assert.equal(d.find("div").context.isHidden, true, attr);
  }
  const dVis = parseHtml(`${paras}<div style="visibility:hidden">${paras}</div>`);
  assert.equal(dVis.find("div").context.isHidden, true);
});

test("dates and metadata handle Slavic months, hyphenated ISO, month-year, effective dates, and CJK title suffix", async () => {
  assert.equal(parseDateString("17 березня 2025")?.iso, "2025-03-17");
  assert.equal(parseDateString("17 марта 2025")?.iso, "2025-03-17");
  assert.equal(parseDateString("2025-03-17-14:30:00")?.iso, "2025-03-17");
  assert.equal(parseDateString("January 2012")?.iso, "2012-01-01");
  assert.equal(parseDateString("2024년 2월 29일")?.iso, "2024-02-29");
  assert.equal(parseDateString("发布日期：2025年7月11日（自2026年2月1日起施行）")?.iso, "2025-07-11");
  assert.equal(parseDateString("施行日期：2026年2月1日 发布日期：2025年7月11日")?.iso, "2025-07-11");
  assert.equal(parseDateString("本规定自2026年2月1日起施行。"), null);

  const sentence = "研究团队在不同季节收集了河流的水样，并且记录了降雨前后的变化。";
  const paras = Array.from({ length: 6 }, (_, i) => `<p>第${i + 1}段，${sentence}${sentence}</p>`).join("");
  const res = await extract(
    `<html><head><title>春季水文调查的初步结果_新华网</title><meta name="firstpublishedtime" content="2025-04-01"><script type="application/ld+json">{"@type":"AdvertiserContentArticle","headline":"春季水文调查的初步结果","datePublished":"2025-04-01"}</script></head><body><article>${paras}</article></body></html>`,
    { mode: "main_content" },
  );
  assert.equal(res.title, "春季水文调查的初步结果");
  assert.equal(res.publishedAt, "2025-04-01");
});

test("trimPeripheralEdges drops detached nav/footer/link-tables while keeping prose and semantic tables", () => {
  const longProse = "We measured the river level every morning from the north bridge and compared each reading with historical averages recorded across the last ten winters.";
  const html = `<body>
    <nav><a href="/a">Home</a> <a href="/b">About</a> <a href="/c">Archive</a></nav>
    <article><p>${longProse} ${longProse}</p><p>${longProse} ${longProse}</p></article>
    <table><tr><td><a href="/1">One</a></td><td><a href="/2">Two</a></td><td><a href="/3">Three</a></td></tr></table>
    <footer><p>Copyright 2026 Example Newsroom</p></footer>
  </body>`;
  const blocks = extractBlocks(parseHtml(html));
  const selected = blocks.map((_, i) => i);
  const scores = blocks.map((b) => (b.tag === "p" && b.context.inArticle ? 0.95 : 0.6));
  const kept = trimPeripheralEdges(blocks, selected, scores);
  assert.deepEqual(kept.map((i) => blocks[i].tag), ["p", "p"]);

  const semHtml = `<body>
    <article><p>${longProse} ${longProse}</p><p>${longProse} ${longProse}</p></article>
    <table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td><a href="/1">One</a></td><td><a href="/2">Two</a></td><td><a href="/3">Three</a></td></tr></table>
  </body>`;
  const semBlocks = extractBlocks(parseHtml(semHtml));
  const semKept = trimPeripheralEdges(semBlocks, semBlocks.map((_, i) => i), semBlocks.map(() => 0.9));
  assert.equal(semKept.length, semBlocks.length);
});

test("opt-in YAML frontmatter quotes control chars and strips credentialed URLs", async () => {
  const html = readFileSync(new URL("../../../examples/article.html", import.meta.url), "utf8");
  const plain = await extract(html, { format: "markdown", url: "https://Example.ORG/blog/batched-writes" });
  assert.ok(!plain.markdown.startsWith("---\n"));

  const withFm = await extract(html, {
    format: "markdown",
    frontmatter: true,
    url: "https://Example.ORG/blog/batched-writes",
  });
  assert.ok(withFm.markdown.startsWith("---\n"));
  assert.match(withFm.markdown, /title: "Why we batched our writes"/);
  assert.match(withFm.markdown, /author: "Tae Kim"/);
  assert.match(withFm.markdown, /published: "2026-05-04"/);
  assert.match(withFm.markdown, /source: "https:\/\/Example\.ORG\/blog\/batched-writes"/);
  assert.match(withFm.markdown, /domain: "example\.org"/);
  assert.match(withFm.markdown, /word_count: \d+\n---\n\n/);

  const cred = await extract(html, {
    format: "markdown",
    frontmatter: true,
    url: "https://user:pass@example.org/private",
  });
  assert.ok(!cred.markdown.includes("source:"));
  assert.ok(!cred.markdown.includes("domain:"));
});
