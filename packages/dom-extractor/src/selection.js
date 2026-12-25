import { hasTableSemantics } from "./html-tree.js";

// Keep high-scoring paragraphs. Distant fragments after an article often
// belong to unrelated cards. Avoid suppressing a second strong prose region.
export function chooseBlocks(b, p, cut, span, mc = false) {
  const out = [];
  let last = -1;
  for (let i = 0; i < b.length; i++) {
    const v = b[i];
    // Continue a series of data tables anchored in selected prose. Keep
    // link directories and weakly supported trailing tables out.
    if (
      v.tag === "table" &&
      last === i - 1 &&
      /^h[2-6]$/.test(b[last]?.tag) &&
      (b[i - 2]?.tag === "table" || b[i + 2]?.tag === "table") &&
      v.wordCount >= 40 &&
      v.linkWordCount < 0.1 * v.wordCount &&
      !v.isHidden &&
      p[i] > 0.1 &&
      span?.[i] >= 0.45
    ) {
      out.push(i);
      last = i;
      continue;
    }
    if (p[i] < cut && !(span && span[i] > 0.95 && p[i] > 0.42)) continue;
    if (span && span[i] < 0.5 && p[i] < 0.82) continue;
    if (!mc && last >= 0 && i - last > 16 && p[i] < 0.72) continue;
    if (
      !v.context.inArticle &&
      v.context.extractionClassFlags.has("author") &&
      v.tag === "p" &&
      v.wordCount > 12 &&
      p[i] < 0.86
    )
      continue;
    if (
      !mc && v.linkWordCount === v.wordCount &&
      v.tag === "p" &&
      v.element
        .ancestors()
        .slice(0, 4)
        .some((a) => /\bteaser\b/i.test(a.attrs.class || "")) &&
      v.linkWordCount > 0
    )
      continue;
    out.push(i);
    last = i;
  }
  if (out.length) {
    // Long comments and related articles can themselves score as strong prose.
    // Only suppress them if an independent body survives the filter.
    const prose = out.filter(i => {
      const flags = b[i].context.chromeClassFlags;
      return (mc || !flags?.has("comment")) && !flags?.has("related");
    });
    const words = prose.reduce((n, i) => n + b[i].wordCount, 0);
    const keep = words >= 100 ? prose : out;
    const deduped = collapseCopies(b, removeRepeatedRuns(b, keep));
    return trimPeripheralEdges(b, deduped, p);
  }
  // A whole short story can be one block, surrounded by comments.
  const prose = b.findIndex(
    (v) =>
      v.wordCount >= 100 &&
      v.linkWordCount < v.wordCount * 0.25 &&
      v.context.inArticle &&
      !v.context.chromeClassFlags.size,
  );
  return prose < 0 ? out : [prose];
}

// Only trim consecutive peripheral blocks at the two ends of the selection.
// Never split an article at an internal menu or a gap between sections.
export function trimPeripheralEdges(blocks, selected, scores) {
  let first = -1, last = -1, words = 0;
  for (const i of selected) {
    const b = blocks[i];
    if (
      b.wordCount < 15 ||
      b.linkWordCount * 4 >= b.wordCount ||
      b.context.chromeClassFlags?.size ||
      b.isHidden
    ) continue;
    if (b.tag === "table") {
      if (b.wordCount < 80 || scores[i] < 0.7) continue;
    } else if (!/^(p|div|#inline|blockquote)$/.test(b.tag) || scores[i] < 0.85) {
      continue;
    }
    if (first < 0) first = i;
    last = i;
    words += b.wordCount - b.linkWordCount;
  }
  if (words < 80) return selected;

  const peripheral = (i, anchor) => {
    const b = blocks[i], n = b.element, c = b.context;
    const flags = c.chromeClassFlags;
    if (
      c.inNav || c.inFooter || c.inAside ||
      flags.has("footer") || flags.has("sidebar") ||
      flags.has("menu") || flags.has("related")
    ) return true;
    return b.tag === "table" &&
      !c.inArticle &&
      n.parent !== blocks[anchor].element.parent &&
      b.linkCount >= 3 &&
      b.linkWordCount * 2 >= b.wordCount &&
      !hasTableSemantics(n);
  };

  let lo = 0, hi = selected.length - 1;
  while (lo < selected.length && selected[lo] < first && peripheral(selected[lo], first)) lo++;
  while (hi >= lo && selected[hi] > last && peripheral(selected[hi], last)) hi--;
  return lo || hi + 1 < selected.length ? selected.slice(lo, hi + 1) : selected;
}

// A second desktop or mobile rendering can be hundreds of blocks away.
// Require a substantial verbatim run in the same order. Keep isolated repeats.
function removeRepeatedRuns(b, indices) {
  const seen = new Map(), kept = [];
  for (let i = 0; i < indices.length;) {
    const v = b[indices[i]], prev = seen.get(v.text);
    if (prev !== undefined && v.text && v.wordCount >= 3) {
      let n = 0, words = 0;
      while (
        n < 256 &&
        i + n < indices.length &&
        prev + n < i &&
        b[indices[i + n]].text === b[indices[prev + n]].text
      ) {
        words += b[indices[i + n]].wordCount;
        n++;
      }
      if (n >= 3 && words >= 35) {
        i += n;
        continue;
      }
    }
    seen.set(v.text, i);
    kept.push(indices[i++]);
  }
  return kept;
}

// Responsive layouts often send the same card twice. Use the repeated
// heading and paragraph together as evidence, so refrains can still repeat.
function collapseCopies(b, indices) {
  const result = [];
  for (const i of indices) {
    const v = b[i], heading = b[i - 1];
    if (
      v.tag === "p" &&
      v.wordCount >= 8 &&
      heading &&
      !heading.isHidden &&
      !heading.linkWordCount &&
      heading.wordCount <= 12 &&
      /^(div|h[1-6])$/.test(heading.tag)
    ) {
      const same = (j) =>
        b[j]?.text === v.text && b[j - 1]?.text === heading.text;
      const previous = result.at(-1) === i - 1 ? result.at(-2) : result.at(-1);
      if ((previous === i - 2 || previous === i - 3) && same(previous)) {
        if (result.at(-1) === i - 1) result.pop();
        continue;
      }
      if ((same(i + 2) || same(i + 3)) && result.at(-1) !== i - 1)
        result.push(i - 1);
    }
    result.push(i);
  }
  return result;
}

// Keep the classifier's trained representation but render each cell once.
// The old formatter expands uniform tables into lists with repeated headers.
export function bodyTextOf(v) {
  if (v.tag !== "table" || !v.text.startsWith("- ") || !v.text.includes("\n  - ")) return v.text;
  const rows = [];
  for (const row of v.element.findAll("tr")) {
    if (row.ancestors().find(a => a.tag === "table") !== v.element) continue;
    const cells = row.children.filter(c => c.tag === "th" || c.tag === "td");
    if (cells.length) rows.push(cells.map(c => c.spacedText()).join(" | "));
  }
  return rows.join("\n") || v.text;
}

function mdInline(node) {
  let out = "";
  for (const c of node.children || []) {
    if (typeof c === "string") { out += c; continue; }
    if (!c?.tag || c.context?.isHidden) continue;
    if (c.tag === "br") { out += "\n"; continue; }
    const inner = mdInline(c);
    const href = c.tag === "a" ? (c.attrs?.href || "").trim() : "";
    out += href && /^(?:https?:\/\/|\/(?!\/))/i.test(href) && inner.trim()
      ? `[${inner.trim()}](${href})`
      : inner;
  }
  return out;
}

export function renderMarkdown(blocks, indices) {
  const parts = [];
  for (const i of indices) {
    const v = blocks[i];
    if (!v?.text) continue;
    const t = v.tag;
    if (t === "pre") {
      parts.push("```\n" + v.text + "\n```");
    } else if (t === "table") {
      const rows = v.element.findAll("tr")
        .filter((r) => r.ancestors().find((a) => a.tag === "table") === v.element)
        .map((r) => r.children.filter((c) => c.tag === "th" || c.tag === "td").map((c) => c.spacedText().replace(/\|/g, "\\|")));
      if (rows.length) {
        const w = Math.max(...rows.map((r) => r.length));
        const pad = (r) => "| " + Array.from({ length: w }, (_, k) => r[k] || "").join(" | ") + " |";
        parts.push([pad(rows[0]), "| " + Array(w).fill("---").join(" | ") + " |", ...rows.slice(1).map(pad)].join("\n"));
      } else {
        parts.push(bodyTextOf(v));
      }
    } else {
      const txt = mdInline(v.element).replace(/[ \t]+/g, " ").trim() || v.text;
      if (/^h[1-6]$/.test(t)) parts.push("#".repeat(+t[1]) + " " + txt);
      else if (t === "li") parts.push("- " + txt);
      else if (t === "blockquote") parts.push(txt.split("\n").map((l) => "> " + l).join("\n"));
      else parts.push(txt);
    }
  }
  return parts.join("\n\n").trim() || null;
}
