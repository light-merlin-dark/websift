import { trimPage } from "./prune.js";
import {
  attachStage1AuthorFeatures,
  buildPageContext,
  extractAuthorCandidates,
  extractBodyFeatures,
  extractDateCandidates,
  extractTitleCandidates,
} from "./candidates.js";
import { extractBlocks, parseHtml } from "./html-tree.js";
import {
  runAuthorHybrid,
  runBodyHybrid,
  runDateHybrid,
  runRanker,
} from "./compact.js";
import { chooseBlocks, bodyTextOf, renderMarkdown } from "./selection.js";
import { extractMetadata } from "./metadata.js";
import { withFrontmatter } from "./frontmatter.js";

function bestIndex(scores, count) {
  let best = 0;
  for (let i = 1; i < count; i++) if (scores[i] > scores[best]) best = i;
  return best;
}

function round4(v) {
  return Number.isFinite(v)
    ? Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000
    : 0;
}

export function extractWithBundle(html, bundle, options = {}) {
  const url = options?.url ?? null;
  const root = options.retry?.root ?? parseHtml(trimPage(html));
  const blocks = options.retry?.blocks ?? extractBlocks(root);
  // Estimate prose length for scripts that typically omit word separators.
  let segmenter;
  if (!options.retry) for (const b of blocks) {
    if (b.text.length < 10 || b.wordCount * 6 > b.text.length ||
        !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{4}/u.test(b.text)) continue;
    segmenter ??= new Intl.Segmenter("und", { granularity: "word" });
    let count = 0;
    for (const part of segmenter.segment(b.text.slice(0, 8192))) if (part.isWordLike) count++;
    b.wordCount = Math.max(count, b.wordCount);
  }
  const meta = options.retry?.meta ?? extractMetadata(root);
  const pctx = options.retry?.pctx ?? buildPageContext(root, blocks, meta, url);

  const bi = options.retry?.bi ?? extractBodyFeatures(root, blocks, meta, url, pctx);
  let rt = options?.runtime || null;
  const longProse = () => blocks.filter(b => b.tag === 'p' && b.wordCount >= 25 &&
      !b.context.chromeClassFlags.size && !b.context.inNav).length >= 6;
  // v10e carries the unchanged stock page forest. Score it without a second body pass.
  if (rt?.mc && (rt.precise && blocks.length && rt.pageScore(bi.pageFeatures, 1)[0] >= .85 &&
      !/@type["'\s:\[]+(?:Product|ItemList|DiscussionForumPosting|FAQPage)|post_stream|data-preloaded|(?:class|id)=["'][^"']{0,160}(?:product.card|price.card|thread.post|forum.thread|topic.post|add.to.cart)/i.test(html) || meta.jsonldArticles.some(a => a.isArticleType && a.headline && (a.authors?.length || a.datePublished)) ||
      longProse())) {
    rt = null;
    bundle = options.stock;
  }
  const { base, blockProbs, isArticleProb, span } = (rt ? rt.runBodyHybrid : runBodyHybrid)(
    bundle,
    bi.blockFeatures,
    bi.blockTextTokens,
    bi.pageFeatures,
    blocks.length,
    blocks,
  );

  const isMainContent = options?.mode === "main_content";
  const isArticleThresh = bundle.is_article ?? 0.5;
  // Streamed pages can contain the entire navigation before the headline.
  // Require a single structured article plus substantive paragraphs to rescue them.
  const rescue =
    isArticleProb < isArticleThresh &&
    meta.jsonldArticles.length === 1 &&
    meta.jsonldArticles[0].authors.length &&
    blocks.some(
      (b) => b.tag === "h1" && b.text === meta.jsonldArticles[0].headline,
    ) &&
    longProse();
  const isArticle =
    isArticleProb >= isArticleThresh ||
    Boolean(rescue) ||
    (blocks.some((b) => b.tag === "h1") &&
      blocks.filter(
        (v, i) => v.tag === "p" && v.wordCount >= 20 && base[i] > 0.8,
      ).length >= 10);

  if (!isArticle && !isMainContent) {
    const negConf = round4(1 - isArticleProb);
    const out = {
      isArticle: false,
      isArticleConfidence: negConf,
      title: null,
      titleConfidence: negConf,
      authors: [],
      authorConfidences: [],
      bylineConfidence: negConf,
      authorPresence: null,
      publishedAt: null,
      publishedAtRaw: null,
      publishedAtConfidence: negConf,
      bodyText: null,
      bodyConfidence: negConf,
      bodyBlockIds: [],
    };
    if (options?.trace) {
      out.trace = {
        blocks: blocks.map((b, i) => ({
          id: b.blockId,
          tag: b.tag,
          text: b.text,
          bodyScore: round4(blockProbs[i] ?? 0),
          fields: [],
        })),
        fieldBlocks: { title: [], author: [], date: [], body: [] },
      };
    }
    return out;
  }

  // Body blocks
  const blockThresh = bundle.body_block ?? 0.5;
  let keptIndices = chooseBlocks(blocks, blockProbs, blockThresh, span, rt?.mc);
  // A single UI label is not a successful extraction. Retry once with stock.
  if (rt?.mc && !keptIndices.some(i => blocks[i].wordCount >= 3) && keptIndices.length <= 1 &&
      blocks.some(b => b.wordCount >= 25 && !b.context.inNav && !b.context.isHidden))
    return extractWithBundle(html, options.stock, { ...options, runtime: null, retry: { precise: rt.precise, specialist: rt.specialist, root, blocks, meta, pctx, bi } });
  if (keptIndices.length === 0 && isMainContent) {
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (blockProbs[i] >= 0.25 && !b.context.inNav && !b.context.isHidden) keptIndices.push(i);
    }
  }
  if (keptIndices.length === 0 && blockProbs.length > 0) {
    keptIndices.push(bestIndex(blockProbs, blockProbs.length));
  }
  if (rt?.specialist) {
    // End a cross-sell section at the next heading of equal or higher rank.
    let level = 0;
    const primary = [], selected = new Set(keptIndices);
    blocks.forEach((b, i) => {
      if (/^h[1-6]$/.test(b.tag)) {
        if (+b.tag[1] <= level) level = 0;
        if (/^(people who viewed|similar items|you may also like|sponsored products)/i.test(b.text) ||
            rt.precise && /^(related products|customers also (?:bought|viewed)|more from this shop)/i.test(b.text)) level = +b.tag[1];
      }
      if (rt.precise && /^(?:star seller|sponsored|free shipping(?: on orders.*)?|add to favorites|shop now)$/i.test(b.text.trim())) return;
      if (!level && selected.has(i) && !b.context.chromeClassFlags.has('related')) primary.push(i);
    });
    if (primary.length) keptIndices = primary;
  }
  const bodyBlockIds = keptIndices.map((i) => blocks[i].blockId);
  const bodyParts = [];
  let bodyProbSum = 0;
  for (const i of keptIndices) {
    if (blocks[i].text) bodyParts.push(bodyTextOf(blocks[i]));
    bodyProbSum += blockProbs[i];
  }
  let bodyText = bodyParts.join("\n\n").trim() || null;
  const article = meta.jsonldArticles.find(
    (t) =>
      t.isArticleType &&
      t.inHead &&
      t.headline &&
      (t.headline === meta.ogTitle ||
        t.headline === meta.pageTitleStripped ||
        (t.url && t.url === meta.canonicalUrl) ||
        meta.pageTitleStripped?.startsWith(t.headline.slice(0, 40)) ||
        t.headline === blocks[pctx.bestHeadingIdx]?.text),
  );
  if (
    article?.structuredBody?.length > 1000 &&
    (bodyText?.length || 0) < article.structuredBody.length * 0.2
  ) {
    bodyText = article.structuredBody;
    bodyBlockIds.length = 0;
    keptIndices.length = 0;
  }
  if ((rt?.specialist || options.retry?.specialist) && (bodyText || '').length < 400) {
    const extra = hydrate(html, rt?.precise || options.retry?.precise);
    if (extra.length > (bodyText || '').length) {
      bodyText = extra;
      bodyBlockIds.length = keptIndices.length = 0;
    }
  }
  const bodyConf =
    keptIndices.length > 0 ? bodyProbSum / keptIndices.length : 0;

  // Title
  const ti = extractTitleCandidates(root, blocks, meta, url, pctx);
  const titleProbs = (rt ? rt.runRanker : runRanker)(
    bundle,
    "title",
    "title",
    ti.features,
    ti.textTokens,
    ti.candidates.length,
  );
  let predTitleBlockIdx = pctx.bestHeadingIdx;
  let title = null;
  let titleConf = titleProbs[ti.candidates.length] ?? 0;
  if (ti.candidates.length > 0) {
    const bestT = bestIndex(titleProbs, ti.candidates.length);
    const chosenTitle = ti.candidates[bestT];
    title = chosenTitle.text;
    titleConf = titleProbs[bestT];
    if (chosenTitle.blockIdx !== null) predTitleBlockIdx = chosenTitle.blockIdx;
  }

  if (
    meta.ogTitle?.length >= 25 &&
    title?.includes(meta.ogTitle) &&
    meta.ogTitle.length > title.length * 0.48
  )
    title = meta.ogTitle;
  // Date
  const di = extractDateCandidates(root, blocks, meta, null, url, pctx);
  const dateProbs = (rt ? rt.runDateHybrid : runDateHybrid)(
    bundle,
    di.features,
    di.contextTokens,
    di.candidates.length,
  );
  const dateMissingThresh = bundle.date_missing ?? 0.5;
  let publishedAt = null;
  let publishedAtRaw = null;
  let dateConf = dateProbs[di.candidates.length] ?? 0;
  let predDateBlockIndices = [];

  if (di.candidates.length > 0) {
    let bestD = bestIndex(dateProbs, di.candidates.length);
    // A modification timestamp can look more prominent than the published date.
    const has = (i, j) => di.features[i * 52 + j];
    if ((has(bestD, 5) || has(bestD, 9)) && !has(bestD, 6) && !has(bestD, 7)) {
      const pub = di.candidates.findIndex(
        (c, i) =>
          has(i, 6) &&
          (has(i, 7) || has(i, 8)) &&
          c.iso < di.candidates[bestD].iso,
      );
      if (pub >= 0) bestD = pub;
    }
    // Prefer an explicit publication timestamp to an adjacent local day.
    const stamp = meta.metaDates.find(
      (d) =>
        /^(article:published_time|dc.date|datepublished)$/i.test(d.sourceKey) &&
        !d.isModifiedOnly &&
        /^\d{4}-\d{2}-\d{2}/.test(d.rawValue),
    );
    const published =
      stamp?.rawValue ||
      (article?.headline === title ? article.datePublished : null);
    const pubIndex = published
      ? di.candidates.findIndex((c) => c.iso === published.slice(0, 10))
      : -1;
    if (
      pubIndex >= 0 &&
      ((stamp?.sourceKey === "article:published_time" &&
        meta.jsonldArticles.some((t) => t.datePublished === stamp.rawValue)) ||
        (!stamp &&
          article.dateModified?.startsWith(di.candidates[bestD].iso)) ||
        Math.abs(
          Date.parse(di.candidates[bestD].iso) -
            Date.parse(di.candidates[pubIndex].iso),
        ) <= 86400000 ||
        has(bestD, 5) ||
        has(bestD, 9))
    )
      bestD = pubIndex;
    const missProb = dateProbs[di.candidates.length];
    const missing = missProb >= dateMissingThresh;
    if (
      missing &&
      (pubIndex < 0 || (stamp && !stamp.sourceKey.includes("published")))
    ) {
      publishedAt = null;
      publishedAtRaw = null;
      dateConf = missProb;
    } else {
      if (missing && pubIndex >= 0) bestD = pubIndex;
      // A visible, later revision can be the page's only displayed dateline.
      if (pubIndex >= 0 && !has(pubIndex, 0)) {
        const revision = di.candidates.findIndex((c, i) =>
          has(i, 9) && !has(i, 30) && !has(i, 15) &&
          c.blockIndices.some(b => b > predTitleBlockIdx && b <= predTitleBlockIdx + 8) &&
          Date.parse(c.iso) - Date.parse(published) > 90 * 86400000);
        if (revision >= 0) bestD = revision;
        else if (has(pubIndex, 9) && /^\d{10,13}$/.test(di.candidates[bestD].rawExamples[0])) bestD = pubIndex;
      }
      const chosenDate = di.candidates[bestD];
      publishedAt = chosenDate.iso;
      publishedAtRaw = chosenDate.rawExamples[0] ?? chosenDate.iso;
      dateConf = dateProbs[bestD];
      predDateBlockIndices = chosenDate.blockIndices;
    }
  }

  // Older static articles sometimes put creation and modification on a single line.
  if (!publishedAt) {
    const m = blocks
      .at(-1)
      ?.text.match(/\bCreated\s+(\d\d)-(\d\d)-(\d{4}).*Last Modified/i);
    if (
      m &&
      Date.parse(m[3] + "-" + m[1] + "-" + m[2]) > 0 &&
      new Date(m[3] + "-" + m[1] + "-" + m[2]).getUTCDate() === +m[2]
    ) {
      publishedAt = m[3] + "-" + m[1] + "-" + m[2];
      publishedAtRaw = m[0];
      dateConf = 0;
    }
  }
  // Authors (Stage 2)
  const ai = extractAuthorCandidates(root, blocks, meta, null, null, url, pctx);
  // All compact bundles use the date forest and stage-one author features.
  const s2Features = attachStage1AuthorFeatures(
        ai.features,
        ai.candidates,
        base,
        title,
        predTitleBlockIdx,
        predDateBlockIndices,
        blockThresh,
      );
  const candBlockIndices = ai.candidates.map((c) => c.blockIndices);
  const { scores: authorProbs, present } = (rt ? rt.runAuthorHybrid : runAuthorHybrid)(
    bundle,
    s2Features,
    ai.nameTokens,
    ai.contextTokens,
    candBlockIndices,
    ai.candidates.length,
  );
  const authorThresh = bundle.author ?? 0.5;
  const authors = [];
  const authorConfidences = [];

  // An absence prediction raises the bar for weak names. A strong
  // explicit credit can still win when page-level evidence is sparse.
  const threshold = present < 0.2 ? 0.7 : authorThresh;
  const authorBlockIdxSet = new Set();
  const b = predTitleBlockIdx + 1;
  const lead = blocks[b]?.text || "";
  const credit = /^by (.+ and .+?)(?:,|$)/i.exec(lead)?.[1].split(/ and /i);
  const people = article?.authors.filter(a => a.entityType === "Person").map(a => a.name);
  for (let i = 0; i < ai.candidates.length; i++) {
    const c = ai.candidates[i];
    if (authorProbs[i] >= threshold || (c.seenVisible &&
      (credit?.includes(c.name) || (people?.length > 1 && people.includes(c.name))))) {
      authors.push(ai.candidates[i].name);
      authorConfidences.push(round4(authorProbs[i]));
      for (const biIdx of ai.candidates[i].blockIndices || []) {
        authorBlockIdxSet.add(biIdx);
      }
    }
  }
  if (!authors.length && predTitleBlockIdx >= 0) {
    const name = lead.match(/^(?:(?:posted )?by|投稿|작성|作者) ([\p{L}\d_-]{2,32})(?: on |$)/iu)?.[1] ||
      (/^\p{L}{3,32}$/u.test(lead) && html.includes('"pagePostAuthor":"' + lead + '"') && lead);
    if (name && publishedAt) {
      authors.push(name);
      authorConfidences.push(0);
      authorBlockIdxSet.add(b);
    }
  }
  const bylineConfidence = round4(authors.length ? present : 1 - present);
  const out = {
    isArticle,
    isArticleConfidence: round4(isArticle ? isArticleProb : 1 - isArticleProb),
    title,
    titleConfidence: round4(titleConf),
    authors,
    authorConfidences,
    bylineConfidence,
    authorPresence: round4(present),
    publishedAt,
    publishedAtRaw,
    publishedAtConfidence: round4(dateConf),
    bodyText,
    bodyConfidence: round4(bodyConf),
    bodyBlockIds,
  };
  if (options?.format === "markdown") {
    const md = keptIndices.length ? renderMarkdown(blocks, keptIndices) : bodyText;
    out.markdown = md && options?.frontmatter ? withFrontmatter(out, url, md) : md;
  }
  if (options?.trace) {
    const bodyIdxSet = new Set(keptIndices);
    const dateIdxSet = new Set(predDateBlockIndices || []);
    const titleIdx =
      predTitleBlockIdx != null && predTitleBlockIdx >= 0 && predTitleBlockIdx < blocks.length
        ? predTitleBlockIdx
        : null;
    const fieldBlocks = { title: [], author: [], date: [], body: [] };
    const traced = blocks.map((b, i) => {
      const fields = [];
      if (titleIdx === i) {
        fields.push("title");
        fieldBlocks.title.push(b.blockId);
      }
      if (authorBlockIdxSet.has(i)) {
        fields.push("author");
        fieldBlocks.author.push(b.blockId);
      }
      if (dateIdxSet.has(i)) {
        fields.push("date");
        fieldBlocks.date.push(b.blockId);
      }
      if (bodyIdxSet.has(i)) {
        fields.push("body");
        fieldBlocks.body.push(b.blockId);
      }
      return {
        id: b.blockId,
        tag: b.tag,
        text: b.text,
        bodyScore: round4(blockProbs[i] ?? 0),
        fields,
      };
    });
    out.trace = { blocks: traced, fieldBlocks };
  }
  return out;
}

// Bounded data-only fallback. Never interpret script code or fetch linked objects.
export function hydrate(html, precise) {
  const parts = new Set(), list = x => x == null ? [] : [].concat(x);
  function add(x) {
    if (typeof x === 'string' && x.trim()) parts.add(parseHtml(x).readableText().trim());
  }
  const root = parseHtml(html.slice(0, 2000000));
  for (const n of root.iterElements()) {
    const data = n.attrs['data-preloaded'];
    if (n.tag === 'noscript' && (/post|topic|articleBody/i.test(n.rawText()) || n.findAll('article').length)) add(n.rawText());
    if (!data && n.tag !== 'script') continue;
    try {
      const raw = data || n.rawText();
      if (n.attrs.type === 'application/ld+json') {
        for (const item of list(JSON.parse(raw))) for (const v of list(item?.['@graph'] || item)) {
          if (!list(v?.['@type']).some(t => /^(Product|DiscussionForumPosting|ItemList|FAQPage)$/.test(t))) continue;
          add(v.name); add(v.description); add(v.articleBody); add(v.text);
          for (const a of list(v.additionalProperty)) { add(a?.name); add(String(a?.value ?? '')); }
          for (const a of list(v.mainEntity || v.itemListElement || v.comment)) {
            const b = a?.item || a;
            add(b?.name); add(b?.description); add(b?.text); add(b?.acceptedAnswer?.text);
          }
        }
      } else if (/post_stream/.test(raw)) {
        const obj = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
        for (let v of [obj, ...Object.values(obj)]) {
          if (typeof v === 'string' && v.includes('post_stream')) v = JSON.parse(v);
          const posts = list(v?.post_stream?.posts);
          if (!precise) for (const p of posts) add(p?.cooked);
          else if (posts.length) {
            // A stream supersedes the noscript and schema copies of the topic.
            const clean = new Set();
            for (const p of posts.slice(0, 25)) {
              if (typeof p?.cooked !== 'string') continue;
              const tree = parseHtml(p.cooked);
              for (const el of tree.iterElements())
                if (/^(header|h1)$/.test(el.tag) || /\b(quote|meta|lightbox-wrapper|topic-title)\b/.test(el.attrs.class)) el.tag = 'script';
              const t = tree.readableText().trim();
              if (t && t !== v.title) clean.add(t);
            }
            if (clean.size) return [...clean].join('\n\n');
          }
        }
      }
    } catch { /* malformed payload */ }
  }
  return [...parts].join('\n\n').trim();
}
