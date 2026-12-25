/**
 * Fast HTML5-aware DOM tree builder, soft NodeContext annotator, and lossless
 * AtomicBlock partitioner using `htmlparser2` SAX streaming (zero linkedom!).
 * Mirrors `eng_universe/extraction/v2/html_tree.py`.
 */

import { Parser } from "htmlparser2";
import { MONTH_MAP } from "./dates.js";

export const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);
export const RAW_TEXT_TAGS = new Set(["script", "style"]);
export const NON_VISIBLE_TAGS = new Set([
  "head", "script", "style", "noscript", "template", "svg", "canvas", "iframe", "marquee", "select", "textarea",
]);
export const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "details",
  "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "nav",
  "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);
export const ATOMIC_STOP_TAGS = new Set(["pre", "h1", "h2", "h3", "h4", "h5", "h6", "figcaption"]);
export const LAYOUT_TABLE_MARKERS = new Set(["article", "main", "h1", "nav"]);
export const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
export const CODE_TAGS = new Set(["code", "pre", "kbd", "samp"]);

const READABLE_PARA_BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "caption", "dd", "details", "dialog",
  "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "nav",
  "ol", "p", "pre", "section", "summary", "table", "ul",
]);

const P_CLOSING_TAGS = new Set([
  "address", "article", "aside", "blockquote", "details", "dialog", "dd", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hgroup", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
const P_SCOPE_BARRIERS = new Set([
  "#document", "html", "body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption",
  "template", "button", "article", "section", "div", "li", "blockquote", "aside", "nav", "header",
  "footer", "main", "form", "figure", "figcaption", "details", "dialog", "fieldset", "dd", "dt",
  "dl", "ol", "ul", "pre", "address", "hgroup",
]);
const LI_SCOPE_BARRIERS = new Set(["#document", "html", "body", "ul", "ol", "menu", "dir", "table", "td", "th", "template"]);
const DL_SCOPE_BARRIERS = new Set(["#document", "html", "body", "dl", "table", "td", "th", "template"]);
const TR_SCOPE_BARRIERS = new Set(["#document", "html", "body", "table", "thead", "tbody", "tfoot", "template"]);
const CELL_SCOPE_BARRIERS = new Set(["#document", "html", "body", "tr", "table", "thead", "tbody", "tfoot", "template"]);
const TSECTION_SCOPE_BARRIERS = new Set(["#document", "html", "body", "table", "template"]);
const OPTION_SCOPE_BARRIERS = new Set(["#document", "html", "body", "select", "optgroup", "datalist", "template"]);
const OPTGROUP_SCOPE_BARRIERS = new Set(["#document", "html", "body", "select", "template"]);
const ENDTAG_BARRIERS = new Set(["#document", "html", "body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "template"]);
const TABLE_STRUCTURE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup"]);
const ROOT_BARRIERS = new Set(["#document", "html"]);

const P_SET = new Set(["p"]);
const LI_SET = new Set(["li"]);
const DT_DD_SET = new Set(["dt", "dd"]);
const TR_SET = new Set(["tr"]);
const TD_TH_SET = new Set(["td", "th"]);
const TSECTION_SET = new Set(["thead", "tbody", "tfoot"]);
const OPTION_SET = new Set(["option"]);
const OPTGROUP_SET = new Set(["option", "optgroup"]);
const HEAD_SET = new Set(["head"]);

const NO_SPACE_BEFORE = ",.;:!?)]}";
const NO_SPACE_AFTER = "([{";
const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
function needsInlineSpace(prevCh, nextCh) {
  return (
    !NO_SPACE_BEFORE.includes(nextCh) &&
    !NO_SPACE_AFTER.includes(prevCh) &&
    !CJK_RE.test(prevCh) &&
    !CJK_RE.test(nextCh)
  );
}

const WS_RE = /\s+/g;
const CAMEL_1_RE = /([A-Z]+)([A-Z][a-z])/g;
const CAMEL_2_RE = /([a-z0-9])([A-Z])/g;
const NON_ALNUM_RE = /[^a-zA-Z0-9]+/g;
const DISPLAY_NONE_RE = /(?:^|;)\s*display\s*:\s*none\s*(?:!important)?\s*(?:;|$)/i;
const VISIBILITY_HIDDEN_RE = /(?:^|;)\s*visibility\s*:\s*hidden\s*(?:!important)?\s*(?:;|$)/i;
const HIDDEN_STYLE_RE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i;
const SR_ONLY_CLASS_RE =
  /(?:^|\s)(?:sr[-_]?only|visually[-_]?hidden|screen[-_]?reader[-_]?(?:text|only)|a11y[-_]?hidden|u-visually-hidden|offscreen)(?=\s|$)/i;

const CHROME_COMBINED_RE =
  /\b(backdrop|breadcrumbs?|comments?|consent|cookies?|cookiebanner|drawer|footer|lightbox|menu|modal|newsletter|overlay|pagination|popup|promo|recommend(?:ation|ations|ed)?|related|share|sidebar|social|subscribe|toast)\b/g;
const CHROME_CANONICAL = Object.freeze({
  backdrop: "backdrop", breadcrumb: "breadcrumb", breadcrumbs: "breadcrumb",
  comment: "comment", comments: "comment", consent: "consent", cookiebanner:"cookie", cookie: "cookie", cookies: "cookie",
  drawer: "drawer", footer: "footer", lightbox: "lightbox", menu: "menu", modal: "modal",
  newsletter: "newsletter", overlay: "overlay", pagination: "pagination", popup: "popup",
  promo: "promo", recommend: "recommend", recommendation: "recommend",
  recommendations: "recommend", recommended: "recommend", related: "related",
  share: "share", sidebar: "sidebar", social: "social", subscribe: "subscribe", toast: "toast",
});
const HERO_OVERLAY_RE = /\b(?:image|hero)\s+overlay\b/;
const SIDEBAR_LAYOUT_RE = /\b(?:(?:with|has|and|no)\s+sidebar|sidebar\s+(?:enabled|layout|wrapper|grid))\b/;
const SLUG_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "into", "is",
  "it", "of", "on", "or", "our", "that", "the", "this", "to", "we", "what", "when", "where", "who", "why", "with", "you", "your",
]);

const EXTRACTION_RULES = [
  ["author", /\b(?:authors?|contributors?|writer)\b/],
  ["byline", /\b(?:byline|by\s+line)\b/],
  ["date", /\b(?:date|dateline|timestamp|posted\s+on|last\s+edited)\b/],
  ["publish", /(?<!status\s)\b(?:publish(?:ed|ing)?|pub\s*date|date\s*published)\b/],
  ["time", /(?<!read\s)(?<!reading\s)\b(?:time|datetime)\b/],
  ["headline", /\bheadline\b/],
  ["title", /\btitle\b/],
  ["entry-content", /\bentry\s+content\b/],
  ["post-content", /\b(?:post\s+content|post\s+body|blog\s+content|blog\s+body)\b/],
  ["article-body", /\b(?:article\s+body|article\s+content|story\s+body|main\s+content|markdown\s+body|prose)\b/],
];

const EMPTY_SET = new Set();

function pySplitWS(s) {
  const t = s.trim();
  return t ? t.split(/\s+/) : [];
}

function normalizeTokens(raw) {
  if (!raw) return "";
  return raw
    .replace(CAMEL_1_RE, "$1 $2")
    .replace(CAMEL_2_RE, "$1 $2")
    .replace(NON_ALNUM_RE, " ")
    .toLowerCase()
    .trim();
}

function shouldUseIdForChrome(tag, rawId) {
  if (!rawId) return false;
  if (HEADING_TAGS.has(tag) || tag === "article") return false;
  if (tag === "section") {
    const norm = normalizeTokens(rawId);
    if (!norm) return false;
    const toks = norm.split(" ");
    if (toks.length >= 4) return false;
    if (toks.length >= 3 && toks.some((t) => SLUG_STOPWORDS.has(t))) return false;
  }
  return true;
}

function extractChromeFlags(norm, inCode) {
  let found = null;
  let skipOverlay = null;
  let skipSidebar = null;
  CHROME_COMBINED_RE.lastIndex = 0;
  let m;
  while ((m = CHROME_COMBINED_RE.exec(norm)) !== null) {
    const flag = CHROME_CANONICAL[m[1]];
    if (flag === "comment" && inCode) continue;
    if (flag === "overlay") {
      if (skipOverlay === null) skipOverlay = HERO_OVERLAY_RE.test(norm);
      if (skipOverlay) continue;
    } else if (flag === "sidebar") {
      if (skipSidebar === null) skipSidebar = SIDEBAR_LAYOUT_RE.test(norm);
      if (skipSidebar) continue;
    }
    if (!found) found = new Set();
    found.add(flag);
  }
  return found ?? EMPTY_SET;
}

function extractExtractionFlags(norm) {
  let found = null;
  for (let i = 0; i < EXTRACTION_RULES.length; i += 1) {
    if (EXTRACTION_RULES[i][1].test(norm)) {
      if (!found) found = new Set();
      found.add(EXTRACTION_RULES[i][0]);
    }
  }
  return found ?? EMPTY_SET;
}

function unionSets(a, b) {
  if (!b || b.size === 0) return a;
  if (!a || a.size === 0) return b;
  let allIn = true;
  for (const x of b) if (!a.has(x)) { allIn = false; break; }
  if (allIn) return a;
  const out = new Set(a);
  for (const x of b) out.add(x);
  return out;
}

function intersectSets(a, b) {
  if (!a || a.size === 0 || !b || b.size === 0) return EMPTY_SET;
  const out = new Set();
  for (const x of a) if (b.has(x)) out.add(x);
  return out;
}

const DEFAULT_CTX = Object.freeze({
  inNav: false, inFooter: false, inAside: false, inHeader: false, inMain: false,
  inArticle: false, inForm: false, inCode: false, inButton: false,
  isHidden: false, isSrOnly: false,
  chromeClassFlags: EMPTY_SET, extractionClassFlags: EMPTY_SET,
});

function computeElementContext(tag, attrs, parentCtx, classCache) {
  const hasAttrs = attrs && Object.keys(attrs).length > 0;
  if (!hasAttrs) {
    const inNav = parentCtx.inNav || tag === "nav";
    const inFooter = parentCtx.inFooter || tag === "footer";
    const inAside = parentCtx.inAside || tag === "aside";
    const inHeader = parentCtx.inHeader || tag === "header";
    const inMain = parentCtx.inMain || tag === "main";
    const inArticle = parentCtx.inArticle || tag === "article";
    const inForm = parentCtx.inForm || tag === "form";
    const inCode = parentCtx.inCode || CODE_TAGS.has(tag);
    const inButton = parentCtx.inButton || tag === "button";
    let extFlags = parentCtx.extractionClassFlags;
    if (tag === "time" && !extFlags.has("time")) {
      extFlags = unionSets(extFlags, new Set(["time"]));
    }
    if (
      inNav === parentCtx.inNav && inFooter === parentCtx.inFooter &&
      inAside === parentCtx.inAside && inHeader === parentCtx.inHeader &&
      inMain === parentCtx.inMain && inArticle === parentCtx.inArticle &&
      inForm === parentCtx.inForm && inCode === parentCtx.inCode &&
      inButton === parentCtx.inButton && extFlags === parentCtx.extractionClassFlags
    ) {
      return parentCtx;
    }
    return {
      inNav, inFooter, inAside, inHeader, inMain, inArticle, inForm, inCode, inButton,
      isHidden: parentCtx.isHidden, isSrOnly: parentCtx.isSrOnly,
      chromeClassFlags: parentCtx.chromeClassFlags, extractionClassFlags: extFlags,
    };
  }

  const role = (attrs.role || "").trim().toLowerCase();
  const inNav = parentCtx.inNav || tag === "nav" || role === "navigation";
  const inFooter = parentCtx.inFooter || tag === "footer" || role === "contentinfo";
  const inAside = parentCtx.inAside || tag === "aside" || role === "complementary";
  const inHeader = parentCtx.inHeader || tag === "header" || role === "banner";
  const inMain = parentCtx.inMain || tag === "main" || role === "main";
  const inArticle = parentCtx.inArticle || tag === "article" || role === "article";
  const inForm = parentCtx.inForm || tag === "form" || role === "search";
  const inCode = parentCtx.inCode || CODE_TAGS.has(tag);
  const inButton = parentCtx.inButton || tag === "button" || role === "button";

  const cls = attrs.class || "";
  let classChrome = EMPTY_SET;
  let classExt = EMPTY_SET;
  let classSr = false;
  if (cls && tag !== "#document" && tag !== "html" && tag !== "body") {
    const ck = `${cls}\x00${inCode ? 1 : 0}`;
    let cached = classCache.get(ck);
    if (!cached) {
      const sr = SR_ONLY_CLASS_RE.test(cls);
      const norm = normalizeTokens(cls);
      cached = [
        norm ? extractChromeFlags(norm, inCode) : EMPTY_SET,
        norm ? extractExtractionFlags(norm) : EMPTY_SET,
        sr,
      ];
      classCache.set(ck, cached);
    }
    [classChrome, classExt, classSr] = cached;
  } else if (cls) {
    classSr = SR_ONLY_CLASS_RE.test(cls);
  }

  const isSrOnly = parentCtx.isSrOnly || classSr;
  let isHidden = parentCtx.isHidden;
  if (!isHidden) {
    if ("hidden" in attrs) isHidden = true;
    else if ((attrs["aria-hidden"] || "").trim().toLowerCase() === "true") isHidden = true;
    else if (attrs.style && HIDDEN_STYLE_RE.test(attrs.style)) isHidden = true;
  }

  let chromeFlags = parentCtx.chromeClassFlags;
  let extFlags = parentCtx.extractionClassFlags;
  if (tag !== "#document" && tag !== "html" && tag !== "body") {
    chromeFlags = unionSets(chromeFlags, classChrome);
    extFlags = unionSets(extFlags, classExt);
    const rawId = attrs.id || "";
    const testid = attrs["data-testid"] || "";
    if (rawId || role || testid) {
      const parts = [];
      if (rawId && shouldUseIdForChrome(tag, rawId)) parts.push(rawId);
      if (role) parts.push(role);
      if (testid) parts.push(testid);
      if (parts.length > 0) {
        const nc = normalizeTokens(parts.join(" "));
        if (nc) chromeFlags = unionSets(chromeFlags, extractChromeFlags(nc, inCode));
      }
    }
    const itemprop = attrs.itemprop || "";
    const rel = attrs.rel || "";
    const aria = attrs["aria-label"] || "";
    if (rawId || itemprop || rel || testid || aria) {
      const parts = [];
      if (rawId && !HEADING_TAGS.has(tag) && tag !== "article") parts.push(rawId);
      if (itemprop) parts.push(itemprop);
      if (rel) parts.push(rel);
      if (testid) parts.push(testid);
      if (aria) parts.push(aria);
      if (parts.length > 0) {
        const ne = normalizeTokens(parts.join(" "));
        if (ne) extFlags = unionSets(extFlags, extractExtractionFlags(ne));
      }
    }
  }
  if (tag === "time" && !extFlags.has("time")) {
    extFlags = unionSets(extFlags, new Set(["time"]));
  }
  if (
    inNav === parentCtx.inNav && inFooter === parentCtx.inFooter &&
    inAside === parentCtx.inAside && inHeader === parentCtx.inHeader &&
    inMain === parentCtx.inMain && inArticle === parentCtx.inArticle &&
    inForm === parentCtx.inForm && inCode === parentCtx.inCode &&
    inButton === parentCtx.inButton && isHidden === parentCtx.isHidden &&
    isSrOnly === parentCtx.isSrOnly &&
    chromeFlags === parentCtx.chromeClassFlags &&
    extFlags === parentCtx.extractionClassFlags
  ) {
    return parentCtx;
  }
  return {
    inNav, inFooter, inAside, inHeader, inMain, inArticle, inForm, inCode, inButton,
    isHidden, isSrOnly, chromeClassFlags: chromeFlags, extractionClassFlags: extFlags,
  };
}

function joinSpacedChunks(chunks) {
  const out = [];
  for (const raw of chunks) {
    if (!raw) continue;
    let collapsed = raw.replace(WS_RE, " ");
    if (!collapsed) continue;
    if (out.length === 0) {
      const stripped = collapsed.trimStart();
      if (stripped) out.push(stripped);
      continue;
    }
    const prev = out[out.length - 1];
    if (prev.endsWith(" ") || collapsed.startsWith(" ")) {
      if (prev.endsWith(" ") && collapsed.startsWith(" ")) {
        collapsed = collapsed.slice(1);
      }
      if (collapsed) out.push(collapsed);
    } else {
      const firstCh = collapsed[0];
      const lastCh = prev[prev.length - 1];
      if (!needsInlineSpace(lastCh, firstCh)) {
        out.push(collapsed);
      } else {
        out.push(" ");
        out.push(collapsed);
      }
    }
  }
  return out.join("").trim();
}

function extractPreText(node) {
  const parts = [];
  const walk = (cur) => {
    for (const child of cur.children) {
      if (typeof child === "string") {
        parts.push(child);
      } else {
        if (NON_VISIBLE_TAGS.has(child.tag)) continue;
        if (child.tag === "br") {
          parts.push("\n");
          continue;
        }
        const isLineBlock = child.tag === "div" || child.tag === "p" || child.tag === "li" || child.tag === "tr";
        const beforeLen = parts.length;
        walk(child);
        if (isLineBlock && parts.length > beforeLen) {
          if (!parts[parts.length - 1].endsWith("\n")) {
            parts.push("\n");
          }
        }
      }
    }
  };
  walk(node);
  const text = parts.join("").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = text.split("\n");
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n");
}

function directTableRows(table) {
  const rows = [];
  const walk = (cur) => {
    for (const child of cur.children) {
      if (typeof child === "string") continue;
      if (child.tag === "table") continue;
      if (child.tag === "tr") rows.push(child);
      else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") {
        walk(child);
      }
    }
  };
  walk(table);
  return rows;
}

export function hasTableSemantics(table) {
  return /^(table|grid|treegrid)$/i.test(table.attrs.role || "") ||
    !!(table.find("th") || table.find("caption") || table.find("thead"));
}

function directRowCells(row) {
  const out = [];
  for (const child of row.children) {
    if (typeof child !== "string" && (child.tag === "th" || child.tag === "td")) {
      out.push(child);
    }
  }
  return out;
}

function cellIsBoldOnly(cell) {
  const full = cell.spacedText();
  if (!full) return false;
  for (const child of cell.descendants(NON_VISIBLE_TAGS)) {
    if ((child.tag === "b" || child.tag === "strong") && child.spacedText() === full) {
      return true;
    }
  }
  return false;
}

function formatTableReadable(table) {
  const rows = directTableRows(table);
  if (rows.length === 0) return table.spacedText();

  const cellRows = rows.map(directRowCells).filter((r) => r.length > 0);
  if (cellRows.length === 0) return table.spacedText();

  let captionNode = null;
  for (const child of table.children) {
    if (typeof child !== "string" && child.tag === "caption") {
      captionNode = child;
      break;
    }
  }
  const captionText = captionNode ? captionNode.spacedText() : "";

  const firstCells = cellRows[0];
  const firstRow = rows[0];
  const hasHeader =
    (firstRow.parent !== null && firstRow.parent.tag === "thead") ||
    firstCells.some((c) => c.tag === "th") ||
    (firstCells.length >= 2 && firstCells.every(cellIsBoldOnly));
  const width = firstCells.length;
  const uniformSimple =
    hasHeader &&
    cellRows.length >= 2 &&
    width >= 2 &&
    width <= 16 &&
    cellRows.every(
      (r) =>
        r.length === width &&
        r.every((c) => (c.attrs.colspan ?? "1") === "1" && (c.attrs.rowspan ?? "1") === "1")
    );

  if (uniformSimple) {
    const matrix = cellRows.map((r) => r.map((c) => c.spacedText()));
    if (
      matrix[0].slice(1).every(Boolean) &&
      matrix.slice(1).every((r) => r.every(Boolean))
    ) {
      const headers = matrix[0];
      const lines = [];
      for (let ri = 1; ri < matrix.length; ri += 1) {
        const r = matrix[ri];
        lines.push(`- ${r[0]}`);
        for (let idx = 1; idx < width; idx += 1) {
          lines.push(`  - ${headers[idx]}: ${r[idx]}`);
        }
      }
      const body = lines.join("\n");
      return captionText ? `${captionText}\n\n${body}` : body;
    }
  }

  const rowLines = [];
  for (const r of cellRows) {
    const vals = r.map((c) => c.spacedText()).filter(Boolean);
    if (vals.length > 0) rowLines.push(vals.join(" | "));
  }
  const body = rowLines.join("\n");
  if (captionText && body) return `${captionText}\n\n${body}`;
  return captionText || body;
}

function firstVisibleChar(node) {
  for (const child of node.children) {
    if (typeof child === "string") {
      const s = child.trimStart();
      if (s) return s[0];
    } else {
      if (NON_VISIBLE_TAGS.has(child.tag) || child.tag === "br") continue;
      const ch = firstVisibleChar(child);
      if (ch !== null) return ch;
    }
  }
  return null;
}

const indexTags = new Set(["link","script","meta","article","body"]);
export class V2Node {
  constructor(tag, attrs, parent, depth, nodeId, context) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = [];
    this.parent = parent;
    this.depth = depth;
    this.nodeId = nodeId;
    this.context = context;
    this.isRawText = RAW_TEXT_TAGS.has(tag);
  }

  classes() {
    const raw = this.attrs.class;
    return raw ? pySplitWS(raw) : [];
  }

  ancestors() {
    const out = [];
    let cur = this.parent;
    while (cur && cur.tag !== "#document") {
      out.push(cur);
      cur = cur.parent;
    }
    return out;
  }

  *iterElements(skipTags = null) {
    const stack = [this];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur.tag !== "#document") {
        if (skipTags && skipTags.has(cur.tag)) continue;
        yield cur;
      }
      for (let i = cur.children.length - 1; i >= 0; i -= 1) {
        const ch = cur.children[i];
        if (typeof ch !== "string") stack.push(ch);
      }
    }
  }

  *descendants(skipTags = null) {
    const stack = [];
    for (let i = this.children.length - 1; i >= 0; i -= 1) {
      const ch = this.children[i];
      if (typeof ch !== "string") stack.push(ch);
    }
    while (stack.length > 0) {
      const cur = stack.pop();
      if (skipTags && skipTags.has(cur.tag)) continue;
      yield cur;
      for (let i = cur.children.length - 1; i >= 0; i -= 1) {
        const ch = cur.children[i];
        if (typeof ch !== "string") stack.push(ch);
      }
    }
  }

  find(tagName, skipTags = null) {
    for (const el of this.iterElements(skipTags)) {
      if (el.tag === tagName) return el;
    }
    return null;
  }

  findAll(tagName, skipTags = null) {
    // The parsed document is immutable during extraction. Index head fields once.
    if (this.tag === "#document" && !skipTags && indexTags.has(tagName)) {
      return this.index.get(tagName) ?? []
    }
    const out = [];
    for (const el of this.iterElements(skipTags)) {
      if (el.tag === tagName) out.push(el);
    }
    return out;
  }

  rawText() {
    const parts = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (typeof ch === "string") parts.push(ch);
        else if (NON_VISIBLE_TAGS.has(ch.tag)) continue;
        else if (ch.tag === "br") parts.push("\n");
        else walk(ch);
      }
    };
    walk(this);
    return parts.join("");
  }

  text() {
    if (this.isRawText) {
      return this.children.filter((c) => typeof c === "string").join("");
    }
    const parts = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (typeof ch === "string") parts.push(ch);
        else if (NON_VISIBLE_TAGS.has(ch.tag)) continue;
        else if (ch.tag === "br") parts.push(" ");
        else walk(ch);
      }
    };
    walk(this);
    return parts.join("").replace(WS_RE, " ").trim();
  }

  spacedText() {
    if (this.isRawText) {
      return this.children.filter((c) => typeof c === "string").join("").trim();
    }
    const chunks = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (typeof ch === "string") {
          if (ch) chunks.push(ch);
        } else if (!NON_VISIBLE_TAGS.has(ch.tag)) {
          if (ch.tag === "br") chunks.push(" ");
          else walk(ch);
        }
      }
    };
    walk(this);
    return joinSpacedChunks(chunks);
  }

  readableText(proseOnly = false) {
    if (this.tag === "pre") {
      return extractPreText(this);
    }
    if (this.tag === "table") {
      return formatTableReadable(this);
    }

    const parts = [];
    const placeholders = [];

    const appendInline = (value, afterElement) => {
      let collapsed = value.replace(WS_RE, " ");
      if (!collapsed) return;
      if (parts.length === 0) {
        const stripped = collapsed.trimStart();
        if (stripped) parts.push(stripped);
        return;
      }
      const prev = parts[parts.length - 1];
      if (prev.endsWith("\n") || prev.endsWith(" ")) {
        if (collapsed.startsWith(" ")) collapsed = collapsed.slice(1);
        if (collapsed) parts.push(collapsed);
        return;
      }
      if (collapsed.startsWith(" ")) {
        parts.push(collapsed);
        return;
      }
      if (afterElement) {
        const firstCh = collapsed[0];
        const lastCh = prev[prev.length - 1];
        if (needsInlineSpace(lastCh, firstCh)) {
          parts.push(" ");
        }
      }
      parts.push(collapsed);
    };

    const walk = (cur, inCodeInline, inKatexDedup) => {
      let prevWasElement = false;
      let curInKatexDedup = inKatexDedup;
      if (!curInKatexDedup && cur.attrs.class?.includes("katex") && cur.classes().includes("katex")) {
        curInKatexDedup = cur.find("math") !== null;
      }
      for (const child of cur.children) {
        if (typeof child === "string") {
          if (!child) continue;
          if (!child.trim()) {
            if (parts.length > 0) {
              const last = parts[parts.length - 1];
              if (!last.endsWith(" ") && !last.endsWith("\n")) {
                parts.push(" ");
              }
            }
            prevWasElement = false;
            continue;
          }
          appendInline(child, false);
          prevWasElement = false;
        } else {
          const ctag = child.tag;
          if (NON_VISIBLE_TAGS.has(ctag) || (curInKatexDedup && ctag === "annotation")) {
            continue;
          }
          if (
            curInKatexDedup &&
            (child.classes().includes("katex-html") ||
              (child.attrs["aria-hidden"] || "").toLowerCase() === "true")
          ) {
            continue;
          }
          if (ctag === "br") {
            parts.push("\n");
            prevWasElement = false;
            continue;
          }
          // Embedded panels and code listings are not evidence of surrounding prose.
          if (proseOnly && (ctag === "pre" || ctag === "table")) {
            parts.push("\n\n");
            continue;
          }
          if (ctag === "pre") {
            const preTxt = extractPreText(child);
            if (preTxt) {
              const idx = placeholders.length;
              placeholders.push(preTxt);
              parts.push(`\n\n\x00${idx}\x00\n\n`);
            }
            prevWasElement = false;
            continue;
          }
          if (ctag === "table") {
            const tblTxt = formatTableReadable(child);
            if (tblTxt) {
              const idx = placeholders.length;
              placeholders.push(tblTxt);
              parts.push(`\n\n\x00${idx}\x00\n\n`);
            }
            prevWasElement = false;
            continue;
          }
          if (ctag === "li") {
            if (parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
              parts.push("\n");
            }
            walk(child, inCodeInline, curInKatexDedup);
            if (parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
              parts.push("\n");
            }
            prevWasElement = false;
            continue;
          }
          if (READABLE_PARA_BLOCKS.has(ctag)) {
            parts.push("\n\n");
            walk(child, inCodeInline, curInKatexDedup);
            parts.push("\n\n");
            prevWasElement = false;
            continue;
          }

          // Inline element
          const childInCode = inCodeInline || CODE_TAGS.has(ctag);
          const beforeLen = parts.length;
          if (prevWasElement && !childInCode && parts.length > 0) {
            const last = parts[parts.length - 1];
            if (!last.endsWith(" ") && !last.endsWith("\n")) {
              const ft = firstVisibleChar(child);
              if (ft !== null) {
                if (needsInlineSpace(last[last.length - 1], ft)) {
                  parts.push(" ");
                }
              }
            }
          }
          walk(child, childInCode, curInKatexDedup);
          if (parts.length > beforeLen) {
            prevWasElement = true;
          }
        }
      }
    };

    walk(this, CODE_TAGS.has(this.tag), false);
    let text = parts.join("");
    text = text.replace(/[ \t]*\n[ \t]*/g, "\n");
    text = text.replace(/\n{3,}/g, "\n\n").trim();
    if (placeholders.length > 0) {
      text = text.replace(/\x00(\d+)\x00/g, (_, idxStr) => placeholders[Number(idxStr)]);
    }
    return text;
  }
}

function hasOwnHiding(node) {
  const a = node.attrs;
  if ("hidden" in a) return true;
  if ((a["aria-hidden"] || "").trim().toLowerCase() === "true") return true;
  if (a.style && HIDDEN_STYLE_RE.test(a.style)) return true;
  return false;
}

function visibleTextLength(node) {
  let total = 0;
  const walk = (n) => {
    for (const ch of n.children) {
      if (typeof ch === "string") {
        const s = ch.trim();
        if (s) total += s.length;
      } else if (!NON_VISIBLE_TAGS.has(ch.tag) && !ch.context.isHidden) {
        walk(ch);
      }
    }
  };
  walk(node);
  return total;
}

// A container hidden until the first paint can contain the only prose on
// the page. Keep independent hiding directives inside it in force.
function revealAntiFouc(root, visHidden) {
  let best = null;
  let bestLen = 0;
  for (const node of visHidden) {
    if (node.context.isSrOnly || (!node.find("p") && !node.find("section"))) continue;
    const len = node.readableText().length;
    if (len > bestLen) {
      bestLen = len;
      best = node;
    }
  }
  if (!best || bestLen < 200) return;
  const scope = root.find("body") || root;
  const visibleLen = visibleTextLength(scope);
  if (visibleLen * 4 >= bestLen) return;
  const mapped = new Map();
  const unhide = (n, isRoot) => {
    if (!isRoot && hasOwnHiding(n)) return;
    if (n.context.isHidden) {
      let next = mapped.get(n.context);
      if (!next) {
        next = { ...n.context, isHidden: false };
        mapped.set(n.context, next);
      }
      n.context = next;
    }
    for (const ch of n.children) {
      if (typeof ch !== "string") unhide(ch, false);
    }
  };
  unhide(best, true);
}

export function parseHtml(html) {
  const root = new V2Node("#document", {}, null, 0, 0, DEFAULT_CTX);
  root.index = new Map();
  const stack = [root];
  const classCache = new Map();
  const visHidden = [];
  let nextId = 1;

  const closeTagInScope = (targets, barriers) => {
    for (let i = stack.length - 1; i >= 1; i -= 1) {
      const t = stack[i].tag;
      if (targets.has(t)) {
        stack.length = i;
        return;
      }
      if (barriers.has(t)) return;
    }
  };

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name;
        // An omitted </head> must not hide following visible body elements.
        if (stack[stack.length - 1].tag === "head" &&
            (BLOCK_TAGS.has(tag) || /^(a|img|br|center)$/.test(tag))) stack.pop();
        if (P_CLOSING_TAGS.has(tag)) closeTagInScope(P_SET, P_SCOPE_BARRIERS);
        if (tag === "li") closeTagInScope(LI_SET, LI_SCOPE_BARRIERS);
        else if (tag === "dt" || tag === "dd") closeTagInScope(DT_DD_SET, DL_SCOPE_BARRIERS);
        else if (tag === "tr") closeTagInScope(TR_SET, TR_SCOPE_BARRIERS);
        else if (tag === "td" || tag === "th") closeTagInScope(TD_TH_SET, CELL_SCOPE_BARRIERS);
        else if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
          closeTagInScope(TSECTION_SET, TSECTION_SCOPE_BARRIERS);
        } else if (tag === "option") closeTagInScope(OPTION_SET, OPTION_SCOPE_BARRIERS);
        else if (tag === "optgroup") closeTagInScope(OPTGROUP_SET, OPTGROUP_SCOPE_BARRIERS);
        else if (tag === "body") closeTagInScope(HEAD_SET, ROOT_BARRIERS);

        const parent = stack[stack.length - 1];
        const a = attribs || {};
        const ctx = computeElementContext(tag, a, parent.context, classCache);
        const node = new V2Node(tag, a, parent, parent.depth + 1, nextId++, ctx);
        if (
          !parent.context.isHidden &&
          ctx.isHidden &&
          !("hidden" in a) &&
          (a["aria-hidden"] || "").trim().toLowerCase() !== "true" &&
          a.style &&
          VISIBILITY_HIDDEN_RE.test(a.style) &&
          !DISPLAY_NONE_RE.test(a.style) &&
          !/^(?:tabpanel|dialog|menu|tooltip)$/.test((a.role || "").trim().toLowerCase())
        ) {
          visHidden.push(node);
        }
        parent.children.push(node);
        if (indexTags.has(tag)) {
          if (!root.index.has(tag)) root.index.set(tag, [])
          root.index.get(tag).push(node)
        }
        if (!VOID_ELEMENTS.has(tag)) stack.push(node);
      },
      ontext(data) {
        if (!data) return;
        const parent = stack[stack.length - 1];
        const kids = parent.children;
        if (kids.length > 0 && typeof kids[kids.length - 1] === "string") {
          kids[kids.length - 1] += data;
        } else {
          kids.push(data);
        }
      },
      onclosetag(name, isImplied) {
        if (isImplied) return;
        const tag = name;
        // Trailing markup after a stray root close still belongs to the body.
        if (VOID_ELEMENTS.has(tag) || tag === "body" || tag === "html") return;
        const isRootOrTable = ENDTAG_BARRIERS.has(tag) || TABLE_STRUCTURE_TAGS.has(tag);
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          const curTag = stack[i].tag;
          if (curTag === tag) {
            stack.length = i;
            return;
          }
          if (!isRootOrTable && ENDTAG_BARRIERS.has(curTag)) return;
          if ((curTag === "html" || curTag === "body") && tag !== "html" && tag !== "body") {
            return;
          }
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true }
  );

  parser.write(html);
  parser.end();
  if (visHidden.length > 0) revealAntiFouc(root, visHidden);
  return root;
}

// Memoize inherited features once per ancestor instead of collecting class arrays per block.
const bioRe = /(?<![a-z])(?:bio|avatar|author[-_]?card|author[-_]?info|about[-_]?author)(?![a-z])/i
function collectAncestorInfo(node) {
  if (node.ancestry) return node.ancestry
  let inLink=false, bio=false
  for (let el=node; el && el.tag!=="body" && el.tag!=="html"; el=el.parent) {
    if(el.ancestry) {
      inLink ||= el.ancestry.inLink
      bio ||= el.ancestry.bio
      break
    }
    inLink ||= el.tag==="a"
    bio ||= !!el.attrs.class && bioRe.test(el.attrs.class)
  }
  return node.ancestry={inLink,bio}
}

function countLinksInItems(items, inLinkAncestor, totalWords) {
  let linkCount = 0;
  let linkWordCount = 0;
  const walk = (n, insideA) => {
    if (NON_VISIBLE_TAGS.has(n.tag)) return;
    if (n.tag === "a") {
      linkCount += 1;
      if (!insideA) {
        const t = n.spacedText();
        if (t) linkWordCount += pySplitWS(t).length;
      }
      for (const ch of n.children) {
        if (typeof ch !== "string") walk(ch, true);
      }
      return;
    }
    for (const ch of n.children) {
      if (typeof ch !== "string") walk(ch, insideA);
    }
  };
  for (const item of items) {
    if (typeof item !== "string") walk(item, inLinkAncestor);
  }
  if (inLinkAncestor) {
    linkCount = Math.max(linkCount, 1);
    linkWordCount = totalWords;
  } else if (linkWordCount > totalWords) {
    linkWordCount = totalWords;
  }
  return { linkCount, linkWordCount };
}

function effectiveBlockContext(primary, items) {
  const baseCtx = primary.context;
  const leaves = [];
  const collect = (n) => {
    for (const ch of n.children) {
      if (typeof ch === "string") {
        if (ch.trim()) leaves.push(n.context);
      } else if (!NON_VISIBLE_TAGS.has(ch.tag)) {
        collect(ch);
      }
    }
  };
  for (const item of items) {
    if (typeof item === "string") {
      if (item.trim()) leaves.push(baseCtx);
    } else if (!NON_VISIBLE_TAGS.has(item.tag)) {
      collect(item);
    }
  }
  if (leaves.length === 0) return baseCtx;
  const first = leaves[0];
  if (leaves.length === 1 || leaves.every((c) => c === first)) return first;
  let chrome = first.chromeClassFlags;
  let ext = first.extractionClassFlags;
  for (let i = 1; i < leaves.length; i += 1) {
    chrome = intersectSets(chrome, leaves[i].chromeClassFlags);
    ext = intersectSets(ext, leaves[i].extractionClassFlags);
  }
  return {
    inNav: leaves.every((c) => c.inNav),
    inFooter: leaves.every((c) => c.inFooter),
    inAside: leaves.every((c) => c.inAside),
    inHeader: leaves.every((c) => c.inHeader),
    inMain: leaves.every((c) => c.inMain),
    inArticle: leaves.every((c) => c.inArticle),
    inForm: leaves.every((c) => c.inForm),
    inCode: leaves.every((c) => c.inCode),
    inButton: leaves.every((c) => c.inButton),
    isHidden: leaves.every((c) => c.isHidden),
    isSrOnly: leaves.every((c) => c.isSrOnly),
    chromeClassFlags: chrome,
    extractionClassFlags: ext,
  };
}

function formatInlineRun(items) {
  const parts = [];
  let prevWasElement = false;
  for (const item of items) {
    if (typeof item === "string") {
      if (!item.trim()) {
        if (parts.length > 0) {
          const last = parts[parts.length - 1];
          if (!last.endsWith(" ") && !last.endsWith("\n")) {
            parts.push(" ");
          }
        }
        prevWasElement = false;
        continue;
      }
      let collapsed = item.replace(WS_RE, " ");
      if (parts.length === 0) {
        const stripped = collapsed.trimStart();
        if (stripped) parts.push(stripped);
      } else {
        const prev = parts[parts.length - 1];
        if (prev.endsWith(" ") || prev.endsWith("\n")) {
          if (collapsed.startsWith(" ")) collapsed = collapsed.slice(1);
          if (collapsed) parts.push(collapsed);
        } else {
          parts.push(collapsed);
        }
      }
      prevWasElement = false;
    } else {
      if (NON_VISIBLE_TAGS.has(item.tag)) continue;
      if (item.tag === "br") {
        parts.push("\n");
        prevWasElement = false;
        continue;
      }
      const sub = item.readableText();
      if (!sub) continue;
      if (prevWasElement && parts.length > 0) {
        const prev = parts[parts.length - 1];
        if (!prev.endsWith(" ") && !prev.endsWith("\n")) {
          const firstCh = sub[0];
          const lastCh = prev[prev.length - 1];
          if (needsInlineSpace(lastCh, firstCh)) {
            parts.push(" ");
          }
        }
      }
      parts.push(sub);
      prevWasElement = true;
    }
  }

  let clean = parts.join("");
  clean = clean.replace(/[ \t]*\n[ \t]*/g, "\n");
  clean = clean.replace(/\n{3,}/g, "\n\n").trim();
  return { clean };
}

export function extractBlocks(root) {
  const bodies = [];
  for (const el of root.findAll("body")) {
    if (!el.ancestors().some((a) => a.tag === "body" || NON_VISIBLE_TAGS.has(a.tag))) {
      bodies.push(el);
    }
  }
  const roots = bodies.length > 0 ? bodies : [root];

  const hasBlockDesc = new Set();
  const layoutTables = new Set();
  const proseRows = new Set();

  for (const start of roots) {
    const post = [];
    const stack = [start];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur.tag !== "#document" && NON_VISIBLE_TAGS.has(cur.tag)) continue;
      post.push(cur);
      for (const ch of cur.children) {
        if (typeof ch !== "string") stack.push(ch);
      }
    }
    const hasLayout = new Set();
    for (let i = post.length - 1; i >= 0; i -= 1) {
      const cur = post[i];
      let cb = false;
      let cl = false;
      for (const ch of cur.children) {
        if (typeof ch === "string" || NON_VISIBLE_TAGS.has(ch.tag)) continue;
        if (BLOCK_TAGS.has(ch.tag) || hasBlockDesc.has(ch.nodeId)) cb = true;
        if (LAYOUT_TABLE_MARKERS.has(ch.tag) || hasLayout.has(ch.nodeId)) cl = true;
      }
      // Malformed tables can swallow the remaining post in a non-cell subtree.
      if(cur.tag==="table" && cur.children.some(c=>typeof c!=="string" && (c.tag==="div"||c.tag==="section") && hasBlockDesc.has(c.nodeId)))cl=true
      // Older sites put an entire essay beside a navigation cell. Keep grids
      // and header tables atomic, even when they contain long descriptions.
      if (cur.tag === "table" && !cl) {
        const rows = directTableRows(cur);
        if (rows.length === 1 && !cur.find("th") && !cur.find("caption")) {
          for (const cell of directRowCells(rows[0])) {
            if (cell.readableText(true).split("\n\n").filter(p => p.length >= 100).length >= 3) {
              proseRows.add(rows[0]);
              cl = true;
              break;
            }
          }
        }
      }
      if (cb) hasBlockDesc.add(cur.nodeId);
      if (cl) {
        hasLayout.add(cur.nodeId);
        if (cur.tag === "table") layoutTables.add(cur.nodeId);
      }
    }
  }

  const blocks = [];

  const emitElement = (node, items = [node], tag = node.tag, clean = node.readableText()) => {
    if (!clean) return;

    const words = pySplitWS(clean);
    const { bio, inLink } = collectAncestorInfo(node);
    const { linkCount, linkWordCount } = countLinksInItems(items, inLink, words.length);
    const ctx = effectiveBlockContext(node, items);
    blocks.push({
      blockId: blocks.length,
      element: node,
      nodes: items,
      tag,
      text: clean,

      wordCount: words.length,
      charCount: clean.length,
      linkCount,
      linkWordCount,
      context: ctx,
      bio,

      domDepth: node.depth,
      isHidden: ctx.isHidden,
    });
  };

  const flushInline = (container, pending, prose) => {
    if (pending.length === 0) return;
    const filtered = [];
    for (const item of pending) {
      if (typeof item !== "string" && NON_VISIBLE_TAGS.has(item.tag)) continue;
      filtered.push(item);
    }
    pending.length = 0;
    let lo = 0;
    let hi = filtered.length;
    while (lo < hi && typeof filtered[lo] === "string" && !filtered[lo].trim()) lo += 1;
    while (hi > lo && typeof filtered[hi - 1] === "string" && !filtered[hi - 1].trim()) hi -= 1;
    const trimmed = filtered.slice(lo, hi);
    if (trimmed.length === 0) return;
    const { clean } = formatInlineRun(trimmed);
    if (!clean) return;
    const primary = trimmed.length === 1 && typeof trimmed[0] !== "string" ? trimmed[0] : container;
    if (prose) {
      // Skip a standalone month/year dateline without inventing a day.
      const date = /^(\S+) \d{4}$/.exec(clean);
      if (date && MONTH_MAP[date[1].toLowerCase()]) return;
    }
    emitElement(primary, trimmed, prose ? "p" : "#inline", clean);
  };

  const walk = (node, prose = false) => {
    const tag = node.tag;
    if (tag === "td" && proseRows.has(node.parent)) {
      // Ignore link-only navigation cells next to the essay.
      const words = pySplitWS(node.spacedText()).length;
      if (words && countLinksInItems([node], false, words).linkWordCount >= words) return;
      prose = true;
    }
    if (tag !== "#document" && NON_VISIBLE_TAGS.has(tag)) return;
    if (ATOMIC_STOP_TAGS.has(tag)) { emitElement(node); return; }
    if (tag === "table" && !layoutTables.has(node.nodeId)) {
      // Small linked callouts embedded in a prose cell can precede the story.
      if (prose && node.find("a") && node.find("img") &&
          directTableRows(node).length === 1 && node.spacedText().length < 100) return;
      emitElement(node);
      return;
    }
    if (!prose && BLOCK_TAGS.has(tag) && tag !== "body" && !hasBlockDesc.has(node.nodeId)) { emitElement(node); return; }
    const pending = [];
    let br = false;
    for (const ch of node.children) {
      // Keep single line breaks and links in place. A pair of breaks
      // separates paragraphs, including inside legacy font wrappers.
      if (prose) {
        if (br && typeof ch === "string" && !ch.trim()) continue;
        if (ch.tag === "br" && br) {
          flushInline(node, pending, true);
          br = false;
          continue;
        }
        br = ch.tag === "br";
      }
      if (typeof ch === "string") { pending.push(ch); continue; }
      if (NON_VISIBLE_TAGS.has(ch.tag)) continue;
      if (BLOCK_TAGS.has(ch.tag) || hasBlockDesc.has(ch.nodeId) ||
          (prose && ch.tag === "font" && ch.find("br"))) {
        flushInline(node, pending, prose);
        walk(ch, prose);
      } else {
        pending.push(ch);
      }
    }
    flushInline(node, pending, prose);
  };

  for (const start of roots) walk(start);
  return blocks;
}
