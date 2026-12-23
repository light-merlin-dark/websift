/**
 * Zero-dependency JS port of `eng_universe/extraction/v2/candidates.py`.
 *
 * Extracts bit-aligned numeric feature tensors and hashed-token matrices for:
 * 1. `extractBodyFeatures` (69d block features + 24d page features)
 * 2. `extractTitleCandidates` (44d candidate features)
 * 3. `extractDateCandidates` (52d candidate features)
 * 4. `extractAuthorCandidates` (70d candidate features)
 * 5. `attachStage1AuthorFeatures` (+10d Stage-1 cross-task features = 80d)
 */

import { cleanAuthorSpan, isOrgLikeName, normalizeAuthorKey } from "./author-text.js";
import { extractDateFromElement, extractDateMentionsFromText, parseDateString } from "./dates.js";
import { BLOCK_TAGS, CODE_TAGS, HEADING_TAGS, NON_VISIBLE_TAGS } from "./html-tree.js";
import { stripSiteName } from "./metadata.js";


export const BODY_TEXT_BUCKETS = 4096;
export const BODY_TOKEN_LEN = 16;
export const TITLE_TEXT_BUCKETS = 2048;
export const TITLE_TOKEN_LEN = 16;
export const MAX_TITLE_CANDIDATES = 64;
export const DATE_CONTEXT_BUCKETS = 2048;
export const DATE_TOKEN_LEN = 16;
export const MAX_DATE_CANDIDATES = 64;
export const AUTHOR_NAME_BUCKETS = 1024;
export const AUTHOR_CONTEXT_BUCKETS = 4096;
export const AUTHOR_TOKEN_LEN = 16;
export const MAX_AUTHOR_CANDIDATES = 64;

export const PAGE_FEATURE_DIM = 24;
export const BODY_FEATURE_DIM = 69;
export const TITLE_FEATURE_DIM = 44;
export const DATE_FEATURE_DIM = 52;
export const AUTHOR_FEATURE_DIM = 70;
export const AUTHOR_STAGE1_EXTRA_DIM = 10;
export const AUTHOR_STAGE2_FEATURE_DIM = AUTHOR_FEATURE_DIM + AUTHOR_STAGE1_EXTRA_DIM;

// ---------------------------------------------------------------------------
// Regexes & lookup sets (exact parity with Python candidates.py)
// ---------------------------------------------------------------------------

const ASCII_ONLY_RE = /^[\x00-\x7f]*$/;
const ASCII_ALNUM_WORD_RE = /[a-z0-9]+/g;
const UNICODE_ALNUM_WORD_RE = /[\p{L}\p{N}]+/gu;
const SENTENCE_END_RE = /[.!?]+(?:\s|$)/g;
const HAS_ALPHA_RE = /\p{L}/u;
const LETTER_RE = /\p{L}/u;
const UPPER_LETTER_RE = /\p{Lu}/u;
const DIGIT_CHAR_RE = /\d/;
const PUNCT_SET = new Set([".", ",", ";", ":", "!", "?", "'", "\"", "(", ")", "-"]);

const FAST_CLEAN_NAME_RE = /^[A-Z][a-z]{1,18}(?: [A-Z][a-z]{1,18}){1,2}$/;
const FAST_NAME_SKIP_WORDS = new Set([
  "a", "about", "accept", "advisor", "advocate", "all", "an", "analyst", "and",
  "app", "apr", "april", "architect", "article", "articles", "as", "assistant",
  "associate", "at", "aug", "august", "author", "authored", "authors", "backend",
  "back", "blog", "building", "business", "by", "center", "centre", "chief",
  "close", "cloud", "co", "colleagues", "comment", "comments", "community",
  "company", "consultant", "contents", "contributor", "contributors", "cookie",
  "cookies", "corp", "corporation", "created", "creator", "data", "dec", "december",
  "deep", "deploying", "designer", "designing", "dev", "developer", "developers",
  "development", "devrel", "director", "distinguished", "dive", "edited", "editor",
  "editorial", "editors", "engineer", "engineering", "engineers", "exploring",
  "extending", "feb", "february", "fellow", "follow", "for", "formatting",
  "foundation", "founder", "from", "frontend", "fullstack", "get", "getting",
  "global", "google", "group", "guest", "guide", "hardware", "head", "help",
  "home", "hours", "how", "in", "inc", "infrastructure", "inside", "institute",
  "intern", "introducing", "investor", "is", "jan", "january", "jul", "july",
  "jun", "june", "lab", "labs", "lead", "learning", "like", "link", "listen",
  "ltd", "machine", "making", "manage", "manager", "mar", "march", "marketing",
  "may", "media", "meet", "member", "menu", "migrating", "min", "mins", "minute",
  "minutes", "modern", "more", "name", "necessary", "news", "newsletter", "newsroom",
  "next", "nov", "november", "oct", "october", "of", "office", "on", "only",
  "operations", "optimizing", "or", "org", "organization", "other", "others",
  "our", "page", "par", "partner", "partners", "partnerships", "payments",
  "people", "platform", "platforms", "podcast", "policy", "post", "posted",
  "posts", "preferences", "presented", "president", "press", "previous",
  "principal", "privacy", "product", "program", "project", "publication",
  "published", "read", "reading", "regional", "reject", "relations", "research",
  "researcher", "rethinking", "reviewed", "reviewer", "running", "sandbox",
  "scaling", "scientist", "search", "security", "senior", "sep", "sept",
  "september", "services", "share", "show", "sign", "software", "solutions",
  "specialist", "staff", "start", "story", "stripe", "studio", "studios",
  "subscribe", "support", "systems", "table", "team", "teams", "tech",
  "technical", "technologies", "technologist", "terms", "testing", "the",
  "this", "to", "understanding", "university", "updated", "using", "ventures",
  "vice", "view", "was", "we", "what", "when", "where", "who", "why", "with",
  "working", "works", "workspace", "writer", "writers", "writing", "written",
  "you", "your",
]);

const UI_BUTTON_NOISE_RE =
  /^(?:\d+\s*(?:followers?|following|claps?|likes?|comments?|views?|replies?|min(?:ute)?s?)|get\s+app|follow(?:\s+publication)?|listen|save|bookmark|copy(?:\s+code|\s+link)?|accept(?:\s+all)?|reject(?:\s+all)?|decline|only\s+necessary|manage\s+preferences|cookie\s+settings|your\s+privacy|got\s+it|ok|dismiss|show\s+more|load\s+more|view\s+sandbox|expand|collapse|play|pause|mute|unmute|opens\s+in\s+a\s+new\s+window.*)$/i;
const CHROME_MODAL_COOKIE_SET = new Set(["cookie", "consent", "modal", "popup", "overlay", "toast", "backdrop", "lightbox"]);
const TRAILING_DECORATIVE_GLYPH_RE = /(?:\s*[¬¶§🔗]+|\s+#)\s*$/u;
const TRAILING_HEX_ID_RE = /-[0-9a-f]{8,}$/i;
const URL_EXT_RE = /\.(?:html?|php|aspx?|jsp|md|xml|cfm)$/i;

const DATE_PREFILTER_RE = /199\d|20[0-3]\d|\d{1,2}[/.\s-]\d{1,2}[/.\s-]\d{2}(?!\d)/;
const URL_DATE_SLASH_RE = /(?:^|\/)(?<y>199\d|20[0-3]\d)[/-](?<m>0?[1-9]|1[0-2])[/-](?<d>0?[1-9]|[12]\d|3[01])(?:\/|$|[?#._-])/;
const URL_DATE_DASH_RE = /(?<!\d)(?<y>199\d|20[0-3]\d)-(?<m>0[1-9]|1[0-2])-(?<d>0[1-9]|[12]\d|3[01])(?!\d)/;
const URL_LISTING_RE =
  /^\/(?:blog|news|articles?|posts?|engineering|tech|stories|insights|updates|category(?:\/[^/]+)?|categories(?:\/[^/]+)?|tags?(?:\/[^/]+)?|topics?(?:\/[^/]+)?|authors?(?:\/[^/]+)?|archive(?:\/\d{4}(?:\/\d{2})?)?|page\/\d+|search|index(?:\.html?)?)?\/?$/i;
const URL_PAGE_QUERY_RE = /(?:^|&)page=\d+/i;

const BYLINE_TEXT_RE =
  /(?:^\s*(?:by\s*:?|written\s+by|authored\s+by|co-authored\s+by|posted\s+by|published\s+by|authors?\s*:|contributors?\s*:|about\s+the\s+authors?|par\s+)|\b(?:written\s+by|authored\s+by|co-authored\s+by|posted\s+by|about\s+the\s+authors?)\b)/i;
const STRONG_BYLINE_ANYWHERE_RE =
  /(?:^\s*(?:by|par)\s+\p{L}|\b(?:written\s+by|authored\s+by|co-authored\s+by|posted\s+by|published\s+by|about\s+the\s+authors?|authors?\s*:|contributors?\s*:)\b)/iu;
const COPYRIGHT_LEGAL_RE =
  /(?:©|\bcopyright\b|\ball\s+rights\s+reserved\b|\bprivacy\s+policy\b|\bterms\s+of\s+(?:service|use)\b|\bcookie\s+(?:policy|settings|preferences)\b)/i;
const CTA_SUBSCRIBE_RE =
  /\b(?:subscribe|sign\s+up|newsletter|get\s+notified|join\s+our|follow\s+us|download\s+(?:now|the)|try\s+(?:for\s+)?free|book\s+a\s+demo|start\s+(?:a\s+)?free\s+trial|leave\s+a\s+(?:comment|reply)|get\s+started\s+for\s+free|request\s+a\s+demo)\b/i;
const PREV_NEXT_NAV_RE =
  /\b(?:previous\s+(?:article|post|story)|next\s+(?:article|post|story)|older\s+posts?|newer\s+posts?|back\s+to\s+(?:blog|all|top|home)|read\s+more|continue\s+reading|related\s+(?:articles?|posts?|stories)|recommended\s+(?:for\s+you|reading|posts?)|more\s+from|you\s+might\s+also\s+like)\b/i;
const SHARE_TAGS_RE =
  /\b(?:share\s+(?:this|on|via)|copy\s+link|tags?\s*:|categories\s*:|filed\s+under|posted\s+in|topics?\s*:|tweet\s+this)\b/i;
const READING_TIME_ONLY_RE =
  /^\s*(?:est\.?\s*)?(?:an?|\d+)\s*(?:min(?:ute)?s?|hrs?|hours?)(?:\s+(?:to\s+)?read(?:ing)?)?\s*$/i;
const EDITORS_NOTE_RE =
  /\b(?:editor'?s?\s+note|update\s*:|correction\s*:|errata|originally\s+published|first\s+published|republished|note\s*:)\b/i;
const DATE_BYLINE_CUE_RE = /\b(?:by|written\s+by|authored\s+by|posted\s+by|author|par)\b/i;

const HEADING_META_CHILD_RE =
  /\b(?:time|date|datetime|publish(?:ed)?|timestamp|author|byline|reading[-_]?time|meta|sr[-_]?only|visually[-_]?hidden|permalink|anchor)\b/i;
const TITLE_CLASS_RE = /(?:^|[\s_-])(?:title|headline|heading)(?:$|[\s_-])/i;
const HEADLINE_CLASS_RE =
  /\b(?:headline|post[-_]?title|entry[-_]?title|article[-_]?title|blog[-_]?title|story[-_]?title|hero[-_]?title|page[-_]?title)\b/i;
const HOME_HREF_RE = /^(?:\/|\/index(?:\.html?)?|\/blog\/?|\/home\/?|https?:\/\/[^/]+\/?)$/i;

const AUTHOR_STRONG_ATTR_RE = /(?<![a-z])(?:authors?|byline|by[-_]?line|contributors?|writers?|coauthors?)(?![a-z])/i;
const AUTHOR_WEAK_ATTR_RE =
  /(?<![a-z])(?:avatar|profile|bio|credit|credits|post[-_]?meta|entry[-_]?meta|article[-_]?meta|blog[-_]?meta|meta[-_]?info|hero[-_]?meta|story[-_]?meta|speaker|presenter|team[-_]?member|posted[-_]?by|written[-_]?by)(?![a-z])/i;
const SECONDARY_ROLE_CARD_RE =
  /\b(?:tech(?:nical)?\s+editor|copy\s+editor|managing\s+editor|reviewed\s+by|edited\s+by|illustrator|photographer|proofreader)\b/i;
const UI_CTA_NAME_RE =
  /(?:^(?:try|use|get|sign|start|learn|view|book|read|watch|explore|feature|features|previous|next|older|newer|subscribe|contact|privacy|terms|copyright|about|of|for|hire|demo|copy|download|request|schedule|join|share|tweet|email|print|comment|comments|reply|follow|like|related|best|the\s+co-?author)\s+|^(?:post|posted|shared)\s+on\s+|\b(?:inc|llc|ltd|corp|corporation|brands)\.?$)/i;

const PURE_ROLE_DEPT_WORDS = new Set([
  "the", "of", "and", "for", "in", "at", "a", "an",
  "author", "authors", "co-author", "coauthor", "contributor", "contributors",
  "customer", "content", "marketing", "general", "development", "developer",
  "geodata", "specialist", "specialists", "related", "tag", "tags", "topic", "topics",
  "category", "categories", "best", "practice", "practices", "code", "coding",
  "software", "engineer", "engineering", "product", "design", "designer",
  "data", "science", "scientist", "security", "cloud", "operations", "platform",
  "systems", "support", "sales", "strategy", "analytics", "management", "manager",
  "director", "lead", "senior", "staff", "principal", "research", "researcher",
  "technical", "writer", "editor", "editorial", "communications", "community",
  "solutions", "architect", "infrastructure", "frontend", "backend", "mobile",
  "machine", "learning", "artificial", "intelligence", "hack", "day", "days",
  "event", "events", "destinations", "overview", "guide", "guides", "tutorial",
  "quality", "assurance", "theme", "themes",
]);

const CATEGORY_TAG_HREF_RE = /\/(?:category|categories|tag|tags|topic|topics|subject|subjects|archive|channel|channels)\//i;
const NAV_CLASS_RE = /(?:nav(?:bar|igation)|mega[-_]?menu|top[-_]?bar|site[-_]?nav|(?<![a-z])nav(?![a-z]))/i;
const EXPLICIT_AUTHOR_LABEL_RE =
  /(?:^\s*(?:authors?|contributors?)\s*:|\b(?:written\s+by|authored\s+by|co-authored\s+by|posted\s+by|published\s+by|about\s+the\s+authors?)\b)/i;
const AUTHOR_HREF_RE =
  /(?:\/(?:authors?|writers?|contributors?|people|team|staff|by|profiles?|users?|members?|bio)\/[^/?#]+|\/@[A-Za-z0-9_.-]+)/i;
const SOCIAL_PROFILE_HREF_RE =
  /^https?:\/\/(?:www\.)?(?:linkedin\.com\/in\/[^/?#]+|github\.com\/[A-Za-z0-9_-]+\/?$|(?:twitter|x)\.com\/[A-Za-z0-9_]+\/?$|bsky\.app\/profile\/[^/?#]+|[^/]*mastodon[^/]*\/@[^/?#]+)/i;
const GENERIC_SOCIAL_HREF_RE =
  /\/(?:share|intent|sharer|home|login|signup|explore|search|hashtag|company|blog|about)(?:\/|$|\?)/i;
const DT_AUTHOR_LABEL_RE = /^\s*(?:authors?|written\s+by|by|contributors?|posted\s+by|created\s+by|speakers?)\s*:?\s*$/i;
const BIO_CLASS_RE = /(?<![a-z])(?:bio|avatar|author[-_]?card|author[-_]?info|about[-_]?author)(?![a-z])/i;

const AUTHOR_UI_STOPWORDS = new Set([
  "about", "about us", "all articles", "all authors", "all posts", "archive", "archives", "back",
  "back to blog", "business model", "categories", "category", "company size", "industries", "industry",
  "role", "roles", "solution", "solutions", "stage", "topic", "topics", "use case", "use cases",
  "back to home", "back to top", "blog", "bluesky", "careers", "close", "comment", "comments",
  "community", "company", "contact", "contact us", "continue reading", "cookie policy", "cookie settings",
  "cookies", "copy link", "docs", "documentation", "email", "engineering", "facebook", "featured",
  "feed", "feedback", "follow", "follow us", "get started", "github", "hacker news", "help", "home",
  "instagram", "latest", "learn more", "leave a comment", "leave a reply", "linkedin", "log in", "login",
  "mastodon", "menu", "more", "newsletter", "next", "next article", "next post", "older posts",
  "previous", "previous article", "previous post", "pricing", "privacy", "privacy policy", "products",
  "read more", "recommended", "reddit", "related", "related articles", "related posts", "resources",
  "rss", "search", "see all", "share", "share this", "sign in", "sign up", "skip to content",
  "skip to main content", "subscribe", "support", "table of contents", "tag", "tags", "terms",
  "terms of service", "terms of use", "tweet", "twitter", "view all", "x", "youtube",
]);

const NAME_PARTICLES = new Set([
  "al", "bin", "da", "de", "del", "della", "den", "der", "di", "dos", "du", "el", "la", "le", "st", "van", "von",
]);

const CHROME_NAV_SET = new Set(["menu", "breadcrumb", "drawer"]);
const CHROME_RELATED_SET = new Set(["related", "recommend", "promo", "sidebar"]);
const AUTHOR_RELATED_SET = new Set(["related", "recommend", "promo"]);
const CHROME_SUBSCRIBE_SET = new Set([
  "subscribe", "newsletter", "consent", "cookie", "modal", "popup", "overlay", "toast", "backdrop", "lightbox",
]);
const CHROME_PROSE_EXCLUDE = new Set([
  "related", "recommend", "promo", "comment", "subscribe", "newsletter", "cookie", "consent",
  "modal", "popup", "menu", "breadcrumb", "drawer", "pagination",
]);
const EXTRACTION_CONTENT_SET = new Set(["entry-content", "post-content", "article-body"]);
const EXTRACTION_META_SET = new Set(["author", "byline", "date", "publish", "time", "headline", "title"]);
const DIV_SECTION_TAGS = new Set(["div", "section", "article", "main", "aside", "header", "footer", "address"]);
const PROSE_CANDIDATE_TAGS = new Set(["p", "blockquote", "pre", "li", "div", "section", "dd", "#inline"]);
const CARD_TAGS = new Set(["article", "li", "div", "section"]);
const ARTICLE_OG_TYPES = new Set(["article", "blog", "news", "blogposting", "newsarticle"]);
const GENERIC_SLUG_SEGMENTS = new Set(["index", "amp", "view", "post", "posts", "article", "articles", "blog", "en", "us"]);
const BRAND_STOPWORDS = new Set(["the", "at", "blog", "engineering", "tech", "technology", "technical", "official", "developers", "inc", "corp", "llc"]);
const DATA_DATE_ATTRS = [
  "datetime", "data-year", "data-published-date", "data-publish-date", "data-published",
  "data-date", "data-timestamp", "data-updated-date", "data-modified-date", "data-created-date", "pubdate",
];

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function setIntersects(setA, setB) {
  if (!setA || setA.size === 0 || !setB || setB.size === 0) return false;
  for (const x of setA) {
    if (setB.has(x)) return true;
  }
  return false;
}

function alnumTokens(text) {
  if (!text) return [];
  if (ASCII_ONLY_RE.test(text)) {
    return text.toLowerCase().match(ASCII_ALNUM_WORD_RE) ?? [];
  }
  return text.normalize("NFKC").toLowerCase().match(UNICODE_ALNUM_WORD_RE) ?? [];
}

function makeTokenBag(text) {
  if (!text) return null;
  const toks = alnumTokens(text);
  if (toks.length === 0) return null;
  const counts = new Map();
  for (const t of toks) counts.set(t, (counts.get(t) ?? 0) + 1);
  return { tokens: toks, counts, length: toks.length };
}

function tokenF1Bag(text, bag, tokens) {
  if (!text || !bag) return 0;
  const ta = tokens || alnumTokens(text);
  const la = ta.length;
  if (la === 0) return 0;
  if (la === bag.length) {
    let eq = true;
    for (let i = 0; i < la; i += 1) {
      if (ta[i] !== bag.tokens[i]) { eq = false; break; }
    }
    if (eq) return 1.0;
  }
  const used = new Map();
  let overlap = 0;
  for (let i = 0; i < la; i += 1) {
    const w = ta[i];
    const avail = bag.counts.get(w) ?? 0;
    if (avail > 0) {
      const u = used.get(w) ?? 0;
      if (u < avail) {
        used.set(w, u + 1);
        overlap += 1;
      }
    }
  }
  return overlap === 0 ? 0 : (2 * overlap) / (la + bag.length);
}

function simFeaturesBag(text, bag) {
  if (!text || !bag) return [0, 0, 0];
  const ta = alnumTokens(text);
  const la = ta.length;
  if (la === 0) return [0, 0, 0];
  if (la === bag.length) {
    let eq = true;
    for (let i = 0; i < la; i += 1) {
      if (ta[i] !== bag.tokens[i]) { eq = false; break; }
    }
    if (eq) return [1, 1, 1];
  }
  const used = new Map();
  let overlap = 0;
  for (let i = 0; i < la; i += 1) {
    const w = ta[i];
    const avail = bag.counts.get(w) ?? 0;
    if (avail > 0) {
      const u = used.get(w) ?? 0;
      if (u < avail) {
        used.set(w, u + 1);
        overlap += 1;
      }
    }
  }
  if (overlap === 0) return [0, 0, 0];
  return [(2 * overlap) / (la + bag.length), overlap / la, 0];
}

export function tokenF1(a, b) {
  if (!a || !b) return 0;
  return tokenF1Bag(a, makeTokenBag(b));
}

function alphaUpperCounts(text) {
  let alpha = 0;
  let upper = 0;
  if (ASCII_ONLY_RE.test(text)) {
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (c >= 65 && c <= 90) { alpha += 1; upper += 1; }
      else if (c >= 97 && c <= 122) { alpha += 1; }
    }
    return [alpha, upper];
  }
  for (const ch of text) {
    if (LETTER_RE.test(ch)) {
      alpha += 1;
      if (UPPER_LETTER_RE.test(ch)) upper += 1;
    }
  }
  return [alpha, upper];
}

function charClassStats(text) {
  let alpha = 0;
  let upper = 0;
  let digit = 0;
  let punct = 0;
  const isAscii = ASCII_ONLY_RE.test(text);
  if (isAscii) {
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (c >= 65 && c <= 90) { alpha += 1; upper += 1; }
      else if (c >= 97 && c <= 122) { alpha += 1; }
      else if (c >= 48 && c <= 57) { digit += 1; }
      else if (PUNCT_SET.has(text[i])) { punct += 1; }
    }
    return [alpha, upper, digit, punct];
  }
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) digit += 1;
    else if (PUNCT_SET.has(ch)) punct += 1;
    else if (LETTER_RE.test(ch)) {
      alpha += 1;
      if (UPPER_LETTER_RE.test(ch)) upper += 1;
    }
  }
  return [alpha, upper, digit, punct];
}

function hasAnyAlpha(text) {
  return HAS_ALPHA_RE.test(text);
}

function safeParseUrl(raw) {
  if (!raw) return null;
  try {
    return new URL(raw, "https://example.invalid");
  } catch {
    return null;
  }
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function urlSlugTokens(url) {
  const u = safeParseUrl(url);
  if (!u) return [];
  const path = safeDecode(u.pathname || "");
  const segs = path.split("/").filter(Boolean);
  if (segs.length === 0) return [];
  let chosen = "";
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    const cleaned = segs[i].replace(URL_EXT_RE, "").trim();
    if (cleaned && !GENERIC_SLUG_SEGMENTS.has(cleaned.toLowerCase()) && !/^\d+$/.test(cleaned)) {
      chosen = cleaned;
      break;
    }
  }
  if (!chosen) chosen = segs[segs.length - 1].replace(URL_EXT_RE, "").trim();
  chosen = chosen.replace(TRAILING_HEX_ID_RE, "");
  return alnumTokens(chosen);
}

function extractUrlDate(url) {
  const u = safeParseUrl(url);
  if (!u) return null;
  const path = safeDecode(u.pathname || "");
  if (!path) return null;
  for (const re of [URL_DATE_SLASH_RE, URL_DATE_DASH_RE]) {
    const m = re.exec(path);
    if (m && m.groups) {
      const y = Number.parseInt(m.groups.y, 10);
      const mo = Number.parseInt(m.groups.m, 10);
      const d = Number.parseInt(m.groups.d, 10);
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d) {
        return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
    }
  }
  return null;
}

function urlLooksLikeListing(url) {
  const u = safeParseUrl(url);
  if (!u) return false;
  const path = u.pathname || "/";
  if (URL_LISTING_RE.test(path)) return true;
  const q = (u.search || "").replace(/^\?/, "");
  if (q && URL_PAGE_QUERY_RE.test(q)) return true;
  return false;
}

function extractDomainLabel(url) {
  if (!url || !/^https?:\/\//i.test(url)) return "";
  try {
    const host = new URL(url).hostname.toLowerCase();
    const skip = new Set(["www", "blog", "engineering", "tech", "dev", "developers"]);
    const parts = host.split(".").filter((p) => p && !skip.has(p));
    if (parts.length >= 2) return parts[parts.length - 2];
    return parts[0] || "";
  } catch {
    return "";
  }
}

function matchesSiteBrand(text, siteName, url) {
  const candToks = alnumTokens(text).filter((t) => !BRAND_STOPWORDS.has(t));
  if (candToks.length === 0) return false;
  const candJoined = candToks.join("");
  if (siteName) {
    const siteToks = alnumTokens(siteName).filter((t) => !BRAND_STOPWORDS.has(t));
    if (siteToks.length > 0 && (candJoined === siteToks.join("") || candToks.join(" ") === siteToks.join(" "))) {
      return true;
    }
  }
  const domainLabel = extractDomainLabel(url);
  if (domainLabel && domainLabel.length >= 3) {
    if (candJoined === domainLabel || (candToks.length === 1 && candToks[0] === domainLabel)) return true;
  }
  return false;
}

function normTitleKey(text) {
  return alnumTokens(text).join(" ");
}

function blockIsProseLike(block) {
  if (block.isHidden || block.context.isSrOnly) return false;
  const ctx = block.context;
  if (ctx.inNav || ctx.inFooter || ctx.inForm || ctx.inButton) return false;
  if (setIntersects(ctx.chromeClassFlags, CHROME_PROSE_EXCLUDE)) return false;
  if (!PROSE_CANDIDATE_TAGS.has(block.tag)) return false;
  const wc = block.wordCount;
  if (wc < 8) return false;
  const lfrac = block.linkWordCount / wc;
  if (block.tag === "pre") return wc >= 8 && lfrac < 0.3;
  if (wc >= 15 && lfrac < 0.45) return true;
  SENTENCE_END_RE.lastIndex = 0;
  if (wc >= 10 && lfrac < 0.25 && SENTENCE_END_RE.test(block.text)) return true;
  return false;
}

function cleanHeadingText(node) {
  const chunks = [];
  const isMetaChild = (el) => {
    if (NON_VISIBLE_TAGS.has(el.tag) || el.tag === "time") return true;
    if (el.context.isHidden || el.context.isSrOnly) return true;
    if (!HEADING_TAGS.has(el.tag) && el.tag !== "a") {
      const cls = el.attrs.class || "";
      const rawId = el.attrs.id || "";
      const ip = el.attrs.itemprop || "";
      if (cls || rawId || ip) {
        if (HEADING_META_CHILD_RE.test(`${cls} ${rawId} ${ip}`)) return true;
      }
    }
    return false;
  };
  const walk = (cur) => {
    for (const ch of cur.children) {
      if (typeof ch === "string") {
        if (ch) chunks.push(ch);
      } else {
        if (isMetaChild(ch)) continue;
        if (ch.tag === "br") chunks.push(" ");
        else walk(ch);
      }
    }
  };
  walk(node);

  let text = "";
  if (chunks.length > 0) {
    const out = [];
    for (const raw of chunks) {
      let collapsed = raw.replace(/\s+/g, " ");
      if (!collapsed) continue;
      if (out.length === 0) {
        const s = collapsed.trimStart();
        if (s) out.push(s);
        continue;
      }
      const prev = out[out.length - 1];
      if (prev.endsWith(" ") || collapsed.startsWith(" ")) {
        if (prev.endsWith(" ") && collapsed.startsWith(" ")) collapsed = collapsed.slice(1);
        if (collapsed) out.push(collapsed);
      } else {
        if (",.;:!?)]}".includes(collapsed[0]) || "([{".includes(prev[prev.length - 1])) {
          out.push(collapsed);
        } else {
          out.push(" ", collapsed);
        }
      }
    }
    text = out.join("").trim();
  }
  if (!text) text = node.spacedText();
  return text.replace(TRAILING_DECORATIVE_GLYPH_RE, "").trim();
}

function buildNodeBlockIndex(blocks) {
  const nodeToBlock = new Map();
  const blockNodeIds = new Array(blocks.length);
  for (let bi = 0; bi < blocks.length; bi += 1) {
    const b = blocks[bi];
    const bid = b.blockId;
    let firstNodeId = b.element.nodeId;
    for (const item of b.nodes) {
      if (typeof item !== "string") { firstNodeId = item.nodeId; break; }
    }
    blockNodeIds[bi] = firstNodeId;
    if (!nodeToBlock.has(b.element.nodeId)) nodeToBlock.set(b.element.nodeId, bid);
    for (const item of b.nodes) {
      if (typeof item !== "string") {
        const stack = [item];
        while (stack.length > 0) {
          const cur = stack.pop();
          if (NON_VISIBLE_TAGS.has(cur.tag)) continue;
          if (!nodeToBlock.has(cur.nodeId)) nodeToBlock.set(cur.nodeId, bid);
          for (const ch of cur.children) {
            if (typeof ch !== "string") stack.push(ch);
          }
        }
      }
    }
  }
  return { nodeToBlock, blockNodeIds };
}

function bisectLeft(arr, target) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lookupBlockIdx(node, nodeToBlock, blockNodeIds) {
  if (!node || blockNodeIds.length === 0) return null;
  const nid = node.nodeId;
  let hit = nodeToBlock.get(nid);
  if (hit !== undefined) return hit;
  let cur = node.parent;
  let steps = 0;
  while (cur && steps < 6) {
    hit = nodeToBlock.get(cur.nodeId);
    if (hit !== undefined) return hit;
    cur = cur.parent;
    steps += 1;
  }
  const pos = bisectLeft(blockNodeIds, nid);
  return pos >= blockNodeIds.length ? blockNodeIds.length - 1 : pos;
}

function detectRepeatedCards(blocks) {
  const numBlocks = blocks.length;
  if (numBlocks === 0) {
    return { totalCards: 0, cardHeadingLinkFrac: 0, cardContainerIds: new Set(), blockInCard: [] };
  }
  const itemStats = new Map(); // nid -> [words, bcnt, lcnt, hcnt, lhcnt, hdate]
  const parentToItems = new Map(); // parentId -> Map<sigKey, number[]>

  for (const b of blocks) {
    if (b.isHidden || b.context.isSrOnly || b.context.inNav) continue;
    const isHeading = HEADING_TAGS.has(b.tag);
    const isLinkedHeading = isHeading && (b.linkCount > 0 || b.linkWordCount > 0);
    const hasDate =
      b.context.extractionClassFlags.has("time") ||
      b.context.extractionClassFlags.has("date") ||
      (b.charCount <= 200 && DATE_PREFILTER_RE.test(b.text));
    let cur = b.element;
    let seenDepth = 0;
    while (cur && cur.tag !== "body" && cur.tag !== "html" && cur.tag !== "#document" && seenDepth < 8) {
      if (CARD_TAGS.has(cur.tag) && cur.parent && cur.parent.tag !== "#document" && cur.parent.tag !== "html") {
        const nid = cur.nodeId;
        let st = itemStats.get(nid);
        if (!st) {
          st = [0, 0, 0, 0, 0, 0];
          itemStats.set(nid, st);
          const cls = (cur.attrs.class || "").trim();
          const sigKey = `${cur.tag}\x00${cls}`;
          let groups = parentToItems.get(cur.parent.nodeId);
          if (!groups) { groups = new Map(); parentToItems.set(cur.parent.nodeId, groups); }
          let arr = groups.get(sigKey);
          if (!arr) { arr = []; groups.set(sigKey, arr); }
          arr.push(nid);
        }
        st[0] += b.wordCount;
        st[1] += 1;
        st[2] += b.linkCount;
        if (isHeading) st[3] += 1;
        if (isLinkedHeading) st[4] += 1;
        if (hasDate) st[5] = 1;
        seenDepth += 1;
      }
      cur = cur.parent;
    }
  }

  const cardContainerIds = new Set();
  const cardItemIds = new Set();
  let totalCards = 0;
  let totalCardHeadings = 0;
  let totalCardLinkedHeadings = 0;

  for (const [parentId, groups] of parentToItems.entries()) {
    for (const [sigKey, childIds] of groups.entries()) {
      if (childIds.length < 3) continue;
      const sepIdx = sigKey.indexOf("\x00");
      const tag = sigKey.slice(0, sepIdx);
      const cls = sigKey.slice(sepIdx + 1);
      const cardLike = [];
      for (const cid of childIds) {
        const [words, bcnt, lcnt, hcnt, lhcnt, hdate] = itemStats.get(cid);
        if (lcnt <= 0 || words > 260 || words < 2) continue;
        if (tag === "article") {
          if (hcnt > 0 || hdate || bcnt >= 2) cardLike.push(cid);
        } else if (tag === "li") {
          if (hcnt > 0 || (hdate && bcnt >= 2) || (cls && bcnt >= 2 && words >= 6)) cardLike.push(cid);
        } else {
          if ((hcnt > 0 && (cls || lhcnt > 0)) || (cls && hdate && bcnt >= 2)) cardLike.push(cid);
        }
      }
      if (cardLike.length >= 3) {
        cardContainerIds.add(parentId);
        for (const cid of cardLike) {
          cardItemIds.add(cid);
          const st = itemStats.get(cid);
          totalCardHeadings += st[3];
          totalCardLinkedHeadings += st[4];
        }
        totalCards += cardLike.length;
      }
    }
  }

  const blockInCard = new Array(numBlocks).fill(false);
  if (cardItemIds.size > 0) {
    for (let i = 0; i < numBlocks; i += 1) {
      let cur = blocks[i].element;
      while (cur && cur.tag !== "body" && cur.tag !== "html" && cur.tag !== "#document") {
        if (cardItemIds.has(cur.nodeId)) { blockInCard[i] = true; break; }
        cur = cur.parent;
      }
    }
  }
  const cardHeadingLinkFrac = totalCardHeadings > 0 ? totalCardLinkedHeadings / totalCardHeadings : 0;
  return { totalCards, cardHeadingLinkFrac, cardContainerIds, blockInCard };
}

function findMainProseSpan(blocks, blockIsProse, blockInCard) {
  let bestWords = 0;
  let bestStart = -1;
  let bestEnd = -1;
  let curStart = -1;
  let curEnd = -1;
  let curWords = 0;
  let gap = 0;
  const breakSet = new Set(["comment", "related", "recommend"]);

  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (blockIsProse[i] && !blockInCard[i]) {
      if (curStart < 0) {
        curStart = i;
        curWords = b.wordCount;
      } else {
        curWords += b.wordCount;
      }
      curEnd = i;
      gap = 0;
      if (curWords > bestWords) {
        bestWords = curWords;
        bestStart = curStart;
        bestEnd = curEnd;
      }
    } else if (curStart >= 0) {
      const ctx = b.context;
      const hardBreak = ctx.inNav || ctx.inFooter || setIntersects(ctx.chromeClassFlags, breakSet) || blockInCard[i];
      gap += 1;
      if (hardBreak || gap > 5) {
        curStart = -1;
        curEnd = -1;
        curWords = 0;
        gap = 0;
      }
    }
  }
  return { proseStartIdx: bestStart, proseEndIdx: bestEnd, maxContiguousProseWords: bestWords };
}

function estimateBestHeading(blocks, meta, blockInCard, proseStartIdx) {
  const firstJldHeadline = meta.jsonldArticles.find((a) => a.headline)?.headline ?? null;
  const ogStripped = meta.ogTitle ? stripSiteName(meta.ogTitle, meta.ogSiteName) : null;
  const refTitles = [ogStripped, meta.ogTitle, meta.pageTitleStripped, meta.twitterTitle, firstJldHeadline].filter(Boolean);
  const refBags = refTitles.map((t) => makeTokenBag(t)).filter(Boolean);

  let bestIdx = null;
  let bestScore = -1e9;
  let bestText = "";
  const n = Math.max(blocks.length, 1);

  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if ((b.tag !== "h1" && b.tag !== "h2" && b.tag !== "h3") || b.isHidden) continue;
    const cleaned = cleanHeadingText(b.element);
    if (!cleaned) continue;
    const wc = cleaned.split(/\s+/).length;
    if (wc === 0 || wc > 45) continue;

    let score = 0;
    if (b.context.isSrOnly) score -= 0.5;
    if (b.tag === "h1") score += 3.0;
    else if (b.tag === "h2") score += 1.2;
    else score += 0.5;

    const ctx = b.context;
    if (ctx.inNav) score -= 4.0;
    if (ctx.inFooter || ctx.inAside) score -= 3.0;
    if (ctx.inArticle || ctx.inMain) score += 0.8;
    if (blockInCard[i]) score -= 2.5;
    if (setIntersects(ctx.chromeClassFlags, CHROME_RELATED_SET)) score -= 3.0;
    if (proseStartIdx >= 0 && i <= proseStartIdx) score += 0.7;
    if (wc >= 3) score += 0.6;
    if (wc <= 2 && b.linkCount > 0) score -= 1.5;
    score -= 0.8 * (i / n);

    if (refBags.length > 0) {
      let bestF1 = 0;
      for (const rb of refBags) {
        const f = tokenF1Bag(cleaned, rb);
        if (f > bestF1) bestF1 = f;
      }
      score += 5.0 * bestF1;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestText = cleaned;
    }
  }
  if (!bestText && refTitles.length > 0) bestText = refTitles[0];
  return { bestHeadingIdx: bestIdx, bestTitleText: bestText };
}

export function buildPageContext(root, blocks, meta, url = null) {
  const totalBlocks = blocks.length;
  let totalVisibleWords = 0;
  let totalLinkWords = 0;
  let totalLinkCount = 0;
  let visibleBlocks = 0;
  let numPBlocks = 0;
  const pWordCounts = [];
  let numProseBlocks = 0;
  let numProseGe20w = 0;
  let numH1 = 0;
  let numH2H3 = 0;
  let bestH1Words = 0;

  const blockIsProse = new Array(totalBlocks).fill(false);
  for (let i = 0; i < totalBlocks; i += 1) {
    const b = blocks[i];
    if (b.isHidden || b.context.isSrOnly) continue;
    visibleBlocks += 1;
    const wc = b.wordCount;
    totalVisibleWords += wc;
    totalLinkWords += b.linkWordCount;
    totalLinkCount += b.linkCount;
    if (b.tag === "p") {
      numPBlocks += 1;
      pWordCounts.push(wc);
    } else if (b.tag === "h1") {
      numH1 += 1;
      if (wc > bestH1Words && !b.context.inNav && !b.context.inFooter) bestH1Words = wc;
    } else if (b.tag === "h2" || b.tag === "h3") {
      numH2H3 += 1;
    }
    if (blockIsProseLike(b)) {
      blockIsProse[i] = true;
      numProseBlocks += 1;
      if (wc >= 20) numProseGe20w += 1;
    }
  }

  let timeTagCount = 0;
  let articleTagCount = 0;
  const body = root.find("body") || root;
  const elements = Array.from(body.iterElements(NON_VISIBLE_TAGS));
  for (const el of elements) {
    if (el.tag === "time") timeTagCount += 1;
    else if (el.tag === "article") articleTagCount += 1;
  }

  const { totalCards: repeatedCardCount, cardHeadingLinkFrac, cardContainerIds, blockInCard } =
    detectRepeatedCards(blocks);
  const { proseStartIdx, proseEndIdx, maxContiguousProseWords } =
    findMainProseSpan(blocks, blockIsProse, blockInCard);
  const { bestHeadingIdx, bestTitleText } =
    estimateBestHeading(blocks, meta, blockInCard, proseStartIdx);
  const { nodeToBlock: nodeToBlockIdx, blockNodeIds } = buildNodeBlockIndex(blocks);

  const overallLinkWordRatio = totalVisibleWords > 0 ? totalLinkWords / totalVisibleWords : 0;
  const proseBlockFraction = visibleBlocks > 0 ? numProseBlocks / visibleBlocks : 0;
  let longestP = 0;
  let medianP = 0;
  if (pWordCounts.length > 0) {
    pWordCounts.sort((a, b) => a - b);
    longestP = pWordCounts[pWordCounts.length - 1];
    const mid = pWordCounts.length >>> 1;
    medianP = pWordCounts.length % 2 === 1 ? pWordCounts[mid] : 0.5 * (pWordCounts[mid - 1] + pWordCounts[mid]);
  }

  const ogTypeIsArticle = ARTICLE_OG_TYPES.has((meta.ogType || "").trim().toLowerCase()) ? 1.0 : 0.0;
  const hasJsonldArticle = meta.jsonldArticles.some((a) => a.isArticleType) ? 1.0 : 0.0;
  const hasJsonldAuthor = meta.jsonldArticles.some((a) => a.authors.length > 0) ? 1.0 : 0.0;
  const hasJsonldDate = meta.jsonldArticles.some((a) => Boolean(a.datePublished || a.dateCreated || a.dateModified)) ? 1.0 : 0.0;
  const hasMetaPubDate = meta.metaDates.some((d) => !d.isModifiedOnly) ? 1.0 : 0.0;
  const effUrl = url || meta.canonicalUrl || meta.ogUrl || null;
  const urlListing = url && urlLooksLikeListing(url) ? 1.0 : 0.0;
  const firstProsePos = proseStartIdx >= 0 ? proseStartIdx / Math.max(totalBlocks - 1, 1) : 1.0;
  const textToLinkRatio = Math.min((totalVisibleWords - totalLinkWords) / Math.max(totalLinkCount, 1), 50.0) / 50.0;
  const pToARatio = Math.min(numPBlocks / Math.max(totalLinkCount, 1), 10.0) / 10.0;

  const pageFeatures = new Float32Array([
    Math.log1p(totalVisibleWords),
    Math.log1p(totalBlocks),
    overallLinkWordRatio,
    proseBlockFraction,
    Math.log1p(maxContiguousProseWords),
    Math.log1p(longestP),
    Math.log1p(medianP),
    Math.log1p(numProseGe20w),
    Math.log1p(numH1),
    Math.log1p(numH2H3),
    Math.log1p(articleTagCount),
    Math.log1p(timeTagCount),
    Math.log1p(repeatedCardCount),
    cardHeadingLinkFrac,
    ogTypeIsArticle,
    hasJsonldArticle,
    hasJsonldAuthor,
    hasJsonldDate,
    hasMetaPubDate,
    urlListing,
    Math.log1p(bestH1Words),
    firstProsePos,
    textToLinkRatio,
    pToARatio,
  ]);

  return {
    elements,
    totalBlocks,
    totalVisibleWords,
    overallLinkWordRatio,
    timeTagCount,
    articleTagCount,
    repeatedCardCount,
    cardHeadingLinkFraction: cardHeadingLinkFrac,
    cardContainerIds,
    blockInCard,
    blockIsProse,
    proseStartIdx,
    proseEndIdx,
    maxContiguousProseWords,
    bestHeadingIdx,
    bestTitleText,
    meta,
    url: effUrl,
    nodeToBlockIdx,
    blockNodeIds,
    pageFeatures,
  };
}

// ---------------------------------------------------------------------------
// Task 1: Body block feature extraction (69d)
// ---------------------------------------------------------------------------

function blockHasCodeDescendant(block) {
  if (block.context.inCode || block.tag === "pre") return true;
  for (const item of block.nodes) {
    if (typeof item === "string") continue;
    if (CODE_TAGS.has(item.tag)) return true;
    for (const desc of item.iterElements(NON_VISIBLE_TAGS)) {
      if (desc !== item && CODE_TAGS.has(desc.tag)) return true;
    }
  }
  return false;
}

export function extractBodyFeatures(root, blocks, meta, url = null, pageCtx = null) {
  const ctxPage = pageCtx || buildPageContext(root, blocks, meta, url);
  const n = blocks.length;
  if (n === 0) {
    return {
      blocks,
      blockFeatures: new Float32Array(0),
      blockTextTokens: new Int32Array(0),
      pageFeatures: ctxPage.pageFeatures,
      pageContext: ctxPage,
    };
  }

  const logWordsArr = new Float64Array(n);
  const linkDensArr = new Float64Array(n);
  const proseArr = new Float64Array(n);
  const parentCounts = new Map();

  for (let i = 0; i < n; i += 1) {
    const b = blocks[i];
    const wc = b.wordCount;
    logWordsArr[i] = Math.log1p(wc);
    linkDensArr[i] = wc > 0 ? b.linkWordCount / wc : 0;
    proseArr[i] = ctxPage.blockIsProse[i] ? 1.0 : 0.0;
    const pid = b.element.parent ? b.element.parent.nodeId : -1;
    parentCounts.set(pid, (parentCounts.get(pid) ?? 0) + 1);
  }

  const prefLw = new Float64Array(n + 1);
  const prefLd = new Float64Array(n + 1);
  const prefPr = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    prefLw[i + 1] = prefLw[i] + logWordsArr[i];
    prefLd[i + 1] = prefLd[i] + linkDensArr[i];
    prefPr[i + 1] = prefPr[i] + proseArr[i];
  }

  const ogRef = meta.ogTitle || meta.pageTitleStripped || "";
  const bestTitleBag = makeTokenBag(ctxPage.bestTitleText);
  const ogRefBag = ctxPage.bestTitleText === ogRef ? bestTitleBag : makeTokenBag(ogRef);
  const bestHIdx = ctxPage.bestHeadingIdx;
  const totalVisWords = Math.max(ctxPage.totalVisibleWords, 1);
  const denomBlocks = Math.max(n - 1, 1);
  let cumWords = 0;


  // Secondary standalone post <article> detection on multi-post feeds
  const secondaryArticleIds = new Set();
  const topArticles = root.findAll("article").filter((a) => !a.ancestors().some((anc) => anc.tag === "article"));
  if (topArticles.length >= 2) {
    let primaryArtId = null;
    if (bestHIdx !== null && bestHIdx >= 0 && bestHIdx < n) {
      let curA = blocks[bestHIdx].element;
      while (curA) {
        if (curA.tag === "article") { primaryArtId = curA.nodeId; break; }
        curA = curA.parent;
      }
    }
    if (primaryArtId === null) primaryArtId = topArticles[0].nodeId;
    for (const art of topArticles) {
      if (art.nodeId === primaryArtId) continue;
      if (art.find("footer") !== null || art.find("header") !== null) {
        secondaryArticleIds.add(art.nodeId);
      }
    }
  }
  const inSecondaryArticle = (el) => {
    if (secondaryArticleIds.size === 0) return false;
    let cur = el;
    while (cur) {
      if (cur.tag === "article") return secondaryArticleIds.has(cur.nodeId);
      cur = cur.parent;
    }
    return false;
  };

  const feats = new Float32Array(n * BODY_FEATURE_DIM);

  for (let i = 0; i < n; i += 1) {
    const b = blocks[i];
    const tag = b.tag;
    const text = b.text;
    const wc = b.wordCount;
    const cc = b.charCount;
    const ctx = b.context;
    const cFlags = ctx.chromeClassFlags;
    const eFlags = ctx.extractionClassFlags;
    const off = i * BODY_FEATURE_DIM;

    // 1. Tag indicators (0..12)
    feats[off + 0] = tag === "p" ? 1 : 0;
    feats[off + 1] = tag === "h1" ? 1 : 0;
    feats[off + 2] = tag === "h2" ? 1 : 0;
    feats[off + 3] = tag === "h3" ? 1 : 0;
    feats[off + 4] = tag === "h4" || tag === "h5" || tag === "h6" ? 1 : 0;
    feats[off + 5] = tag === "pre" ? 1 : 0;
    feats[off + 6] = tag === "blockquote" ? 1 : 0;
    feats[off + 7] = tag === "li" ? 1 : 0;
    feats[off + 8] = tag === "table" ? 1 : 0;
    feats[off + 9] = tag === "figcaption" ? 1 : 0;
    feats[off + 10] = DIV_SECTION_TAGS.has(tag) ? 1 : 0;
    feats[off + 11] = tag === "#inline" ? 1 : 0;
    feats[off + 12] = tag === "dt" || tag === "dd" ? 1 : 0;

    // 2. Length & prose density (13..23)
    const sampleText = cc > 512 ? text.slice(0, 512) : text;
    const sampleLen = sampleText.length > 0 ? sampleText.length : 1;
    const sentMatches = sampleText.match(SENTENCE_END_RE);
    const sentCnt = sentMatches ? sentMatches.length : 0;
    const [alphaCnt, upperCnt, digitCnt, punctCnt] = charClassStats(sampleText);

    feats[off + 13] = Math.log1p(cc);
    feats[off + 14] = logWordsArr[i];
    feats[off + 15] = Math.min(cc / (wc > 0 ? wc : 1), 30.0) / 10.0;
    feats[off + 16] = Math.log1p(sentCnt);
    feats[off + 17] = punctCnt / sampleLen;
    feats[off + 18] = digitCnt / sampleLen;
    feats[off + 19] = alphaCnt > 0 ? upperCnt / alphaCnt : 0;
    feats[off + 20] = linkDensArr[i];
    feats[off + 21] = Math.log1p(b.linkCount);
    feats[off + 22] = b.linkCount === 1 && b.linkWordCount >= wc && wc > 0 ? 1 : 0;
    feats[off + 23] = blockHasCodeDescendant(b) ? 1 : 0;

    // 3. Soft structural context flags (24..44)
    const hasBioCls = eFlags.has("author") || eFlags.has("byline") || b.bio;
    feats[off + 24] = ctx.inArticle ? 1 : 0;
    feats[off + 25] = ctx.inMain ? 1 : 0;
    feats[off + 26] = ctx.inHeader ? 1 : 0;
    feats[off + 27] = ctx.inFooter ? 1 : 0;
    feats[off + 28] = ctx.inAside ? 1 : 0;
    feats[off + 29] = ctx.inNav ? 1 : 0;
    feats[off + 30] = ctx.inForm ? 1 : 0;
    feats[off + 31] = ctx.inCode ? 1 : 0;
    feats[off + 32] = ctx.inButton ? 1 : 0;
    feats[off + 33] = b.isHidden ? 1 : 0;
    feats[off + 34] = ctx.isSrOnly ? 1 : 0;
    feats[off + 35] = setIntersects(cFlags, CHROME_NAV_SET) ? 1 : 0;
    feats[off + 36] = setIntersects(cFlags, CHROME_RELATED_SET) ? 1 : 0;
    feats[off + 37] = cFlags.has("footer") ? 1 : 0;
    feats[off + 38] = cFlags.has("comment") ? 1 : 0;
    feats[off + 39] = cFlags.has("share") || cFlags.has("social") ? 1 : 0;
    feats[off + 40] = setIntersects(cFlags, CHROME_SUBSCRIBE_SET) ? 1 : 0;
    feats[off + 41] = hasBioCls ? 1 : 0;
    feats[off + 42] = cFlags.has("pagination") ? 1 : 0;
    feats[off + 43] = setIntersects(eFlags, EXTRACTION_CONTENT_SET) ? 1 : 0;
    feats[off + 44] = setIntersects(eFlags, EXTRACTION_META_SET) ? 1 : 0;

    // 4. Position & DOM geometry (45..50)
    const relWordPos = Math.min(cumWords / totalVisWords, 1.0);
    let distH = 0;
    let beforeH = 0;
    let isBestH = 0;
    if (bestHIdx !== null) {
      const dist = (i - bestHIdx) / Math.max(n, 1);
      distH = dist < -1 ? -1 : dist > 1 ? 1 : dist;
      beforeH = i < bestHIdx ? 1 : 0;
      isBestH = i === bestHIdx ? 1 : 0;
    }
    if (!b.isHidden && !ctx.isSrOnly) cumWords += wc;

    feats[off + 45] = Math.min(b.domDepth, 30) / 30.0;
    feats[off + 46] = i / denomBlocks;
    feats[off + 47] = relWordPos;
    feats[off + 48] = distH;
    feats[off + 49] = beforeH;
    feats[off + 50] = isBestH;

    // 5. Neighbor / local window features (51..58)
    const pLo = i >= 3 ? i - 3 : 0;
    const pCnt = i - pLo;
    const nHi = i + 4 <= n ? i + 4 : n;
    const nCnt = nHi - (i + 1);
    const pid = b.element.parent ? b.element.parent.nodeId : -1;
    const pSibs = parentCounts.get(pid) ?? 1;

    feats[off + 51] = pCnt > 0 ? (prefLw[i] - prefLw[pLo]) / pCnt : 0;
    feats[off + 52] = nCnt > 0 ? (prefLw[nHi] - prefLw[i + 1]) / nCnt : 0;
    feats[off + 53] = pCnt > 0 ? (prefLd[i] - prefLd[pLo]) / pCnt : 0;
    feats[off + 54] = nCnt > 0 ? (prefLd[nHi] - prefLd[i + 1]) / nCnt : 0;
    feats[off + 55] = pCnt > 0 ? (prefPr[i] - prefPr[pLo]) / pCnt : 0;
    feats[off + 56] = nCnt > 0 ? (prefPr[nHi] - prefPr[i + 1]) / nCnt : 0;
    feats[off + 57] = Math.log1p(pSibs > 1 ? pSibs - 1 : 0);
    feats[off + 58] = ctxPage.blockInCard[i] ? 1 : 0;

    // 6. Metadata & boilerplate cues (59..68)
    let f1Bt = 0;
    let f1Og = 0;
    if (wc <= 45) {
      const tokens = alnumTokens(text);
      f1Bt = bestTitleBag ? tokenF1Bag(text, bestTitleBag,tokens) : 0;
      f1Og = ogRefBag === bestTitleBag ? f1Bt : ogRefBag ? tokenF1Bag(text, ogRefBag,tokens) : 0;
    }
    let hasDate = false;
    if (cc <= 300) {
      if (eFlags.has("time")) hasDate = true;
      else if (DATE_PREFILTER_RE.test(text)) hasDate = (b.dates = extractDateMentionsFromText(text)).length > 0;
    }
    feats[off + 59] = f1Bt;
    feats[off + 60] = f1Og;
    feats[off + 61] = hasDate ? 1 : 0;
    feats[off + 62] = wc <= 40 && BYLINE_TEXT_RE.test(text) ? 1 : 0;
    feats[off + 63] = cc <= 300 && COPYRIGHT_LEGAL_RE.test(text) ? 1 : 0;
    feats[off + 64] = wc <= 45 && CTA_SUBSCRIBE_RE.test(text) ? 1 : 0;
    feats[off + 65] = wc <= 30 && PREV_NEXT_NAV_RE.test(text) ? 1 : 0;
    feats[off + 66] = wc <= 30 && SHARE_TAGS_RE.test(text) ? 1 : 0;
    feats[off + 67] = cc <= 40 && READING_TIME_ONLY_RE.test(text) ? 1 : 0;
    feats[off + 68] = inSecondaryArticle(b.element) ? 1 : 0;
  }

  const tokens = null;

  return {
    blocks,
    blockFeatures: feats,
    blockTextTokens: tokens,
    pageFeatures: ctxPage.pageFeatures,
    pageContext: ctxPage,
  };
}

// ---------------------------------------------------------------------------
// Task 2: Title candidate harvesting & feature extraction (44d)
// ---------------------------------------------------------------------------

function elementLinkInfo(node) {
  let cur = node;
  while (cur && cur.tag !== "#document") {
    if (cur.tag === "a") {
      const href = (cur.attrs.href || "").trim();
      return [true, Boolean(href && HOME_HREF_RE.test(href))];
    }
    cur = cur.parent;
  }
  const links = node.children.filter((ch) => typeof ch !== "string" && ch.tag === "a");
  if (links.length === 1) {
    const fullText = node.spacedText();
    const linkText = links[0].spacedText();
    if (fullText && linkText && linkText.length >= 0.7 * fullText.length) {
      const href = (links[0].attrs.href || "").trim();
      return [true, Boolean(href && HOME_HREF_RE.test(href))];
    }
  }
  return [false, false];
}

export function extractTitleCandidates(root, blocks, meta, url = null, pageCtx = null) {
  const ctxPage = pageCtx || buildPageContext(root, blocks, meta, url);
  const effUrl = ctxPage.url;
  const numBlocks = blocks.length;
  const denomBlocks = Math.max(numBlocks - 1, 1);

  const prefProseWords = new Int32Array(numBlocks + 1);
  for (let i = 0; i < numBlocks; i += 1) {
    const pw = ctxPage.blockIsProse[i] && !ctxPage.blockInCard[i] ? blocks[i].wordCount : 0;
    prefProseWords[i + 1] = prefProseWords[i] + pw;
  }
  const totalProseWords = prefProseWords[numBlocks];

  const metaCueBlock = new Uint8Array(numBlocks);
  for (let i = 0; i < numBlocks; i += 1) {
    const b = blocks[i];
    if (b.isHidden || b.charCount > 300) continue;
    const ef = b.context.extractionClassFlags;
    if (
      ef.has("author") || ef.has("byline") || ef.has("date") || ef.has("publish") || ef.has("time") ||
      BYLINE_TEXT_RE.test(b.text) || DATE_PREFILTER_RE.test(b.text)
    ) {
      metaCueBlock[i] = 1;
    }
  }

  const accums = new Map();

  const addSighting = (rawText, opts) => {
    let cleaned = rawText.replace(/\s+/g, " ").trim().replace(TRAILING_DECORATIVE_GLYPH_RE, "").trim();
    if (!cleaned || cleaned.length > 350) return;
    const words = cleaned.split(/\s+/);
    if (words.length === 0 || words.length > 55) return;
    const nk = normTitleKey(cleaned);
    if (!nk) return;

    const {
      displayRank, seenVisible, seenInHead, tagRank = 0, blockIdx = null, element = null,
      hasHeadlineAttr = false, hasTitleClass = false, isFirstH1 = false, isFirstHeading = false,
      isInsideLink = false, isLinkToHome = false, inHeader = false, inMain = false, inArticle = false,
      inNav = false, inFooter = false, inAside = false, inRelated = false, inRepeatedCard = false,
      isHidden = false, relPos = 1.0, domDepth = 30,
    } = opts;

    let acc = accums.get(nk);
    if (!acc) {
      acc = {
        text: cleaned, normKey: nk, displayRank, blockIdx, element, seenVisible, seenInHead,
        bestTagRank: tagRank, hasHeadlineAttr, hasTitleClass, isFirstH1, isFirstHeading,
        isInsideLink, isLinkToHome, inHeader, inMain, inArticle, inNav, inFooter, inAside,
        inRelated, inRepeatedCard,
        isHidden: seenVisible ? isHidden : true,
        minRelPos: seenVisible ? relPos : 1.0,
        minDomDepth: seenVisible ? domDepth : 30,
        sightings: 1,
      };
      accums.set(nk, acc);
      return;
    }

    acc.sightings += 1;
    if (displayRank > acc.displayRank) {
      acc.text = cleaned;
      acc.displayRank = displayRank;
    }
    if (seenVisible) {
      if (!acc.seenVisible || tagRank > acc.bestTagRank) {
        acc.element = element;
        if (blockIdx !== null) acc.blockIdx = blockIdx;
      } else if (acc.blockIdx === null && blockIdx !== null) {
        acc.blockIdx = blockIdx;
      }
      acc.seenVisible = true;
      if (tagRank > acc.bestTagRank) acc.bestTagRank = tagRank;
      if (!isHidden) acc.isHidden = false;
      if (relPos < acc.minRelPos) acc.minRelPos = relPos;
      if (domDepth < acc.minDomDepth) acc.minDomDepth = domDepth;
      acc.inHeader = acc.inHeader || inHeader;
      acc.inMain = acc.inMain || inMain;
      acc.inArticle = acc.inArticle || inArticle;
      acc.inNav = acc.inNav && inNav;
      acc.inFooter = acc.inFooter && inFooter;
      acc.inAside = acc.inAside && inAside;
      acc.inRelated = acc.inRelated && inRelated;
      acc.inRepeatedCard = acc.inRepeatedCard && inRepeatedCard;
      acc.isInsideLink = acc.isInsideLink && isInsideLink;
      acc.isLinkToHome = acc.isLinkToHome && isLinkToHome;
    }
    if (seenInHead) acc.seenInHead = true;
    acc.hasHeadlineAttr = acc.hasHeadlineAttr || hasHeadlineAttr;
    acc.hasTitleClass = acc.hasTitleClass || hasTitleClass;
    acc.isFirstH1 = acc.isFirstH1 || isFirstH1;
    acc.isFirstHeading = acc.isFirstHeading || isFirstHeading;
  };

  // 1. Harvest DOM headings & title-attributed visible elements.
  const body = root.find("body") || root;
  let seenFirstH1 = false;
  let seenFirstHeading = false;
  const visitedNodeIds = new Set();
  const titleClsCache = new Map();
  const skipContainerTags = new Set(["body", "html", "main", "article", "section", "nav", "ul", "ol", "table", "form"]);
  const wrapChildTags = new Set(["h1", "h2", "h3", "p", "div", "section", "article"]);

  for (const el of ctxPage.elements) {
    const tag = el.tag;
    const attrs = el.attrs;
    const isHeadingTag = tag === "h1" || tag === "h2" || tag === "h3";
    const hasAttrs = attrs && Object.keys(attrs).length > 0;
    if (!hasAttrs && !isHeadingTag) continue;

    const role = (attrs.role || "").trim().toLowerCase();
    const itemprop = (attrs.itemprop || "").trim().toLowerCase();
    const cls = attrs.class || "";
    const rawId = attrs.id || "";
    const testid = attrs["data-testid"] || "";
    let hasTitleCls = false;
    let hasHeadlineCls = false;
    if (cls && !rawId && !testid) {
      let cached = titleClsCache.get(cls);
      if (!cached) {
        const ht = TITLE_CLASS_RE.test(cls);
        const hh = ht && HEADLINE_CLASS_RE.test(cls);
        cached = [ht, hh];
        titleClsCache.set(cls, cached);
      }
      [hasTitleCls, hasHeadlineCls] = cached;
    } else if (cls || rawId || testid) {
      const blob = `${cls} ${rawId} ${testid}`;
      hasTitleCls = TITLE_CLASS_RE.test(blob);
      hasHeadlineCls = hasTitleCls && HEADLINE_CLASS_RE.test(blob);
    }

    const isRoleHeading = role === "heading";
    const isItempropHeadline = itemprop.includes("headline");
    if (!(isHeadingTag || isRoleHeading || isItempropHeadline || hasTitleCls)) continue;

    if (!(isHeadingTag || isRoleHeading || isItempropHeadline)) {
      if (skipContainerTags.has(tag)) continue;
      if (el.children.some((ch) => typeof ch !== "string" && wrapChildTags.has(ch.tag))) continue;
    }

    const bIdx = lookupBlockIdx(el, ctxPage.nodeToBlockIdx, ctxPage.blockNodeIds);
    const relPos = bIdx !== null ? bIdx / denomBlocks : 0.5;
    if (!(isHeadingTag || isRoleHeading || isItempropHeadline)) {
      if (relPos > 0.55 && !hasHeadlineCls) continue;
    }

    const text = isHeadingTag || isRoleHeading ? cleanHeadingText(el) : el.spacedText();
    if (!text) continue;
    const wc = text.split(/\s+/).length;
    if (!(isHeadingTag || isRoleHeading || isItempropHeadline)) {
      if (wc < 1 || wc > 35) continue;
    }

    const ctx = el.context;
    const isVis = !ctx.isHidden && !ctx.isSrOnly;
    const isH1 = tag === "h1" || (isRoleHeading && attrs["aria-level"] === "1");
    let firstH1 = false;
    let firstHead = false;
    if (isVis && (isHeadingTag || isRoleHeading)) {
      if (!seenFirstHeading && !ctx.inNav) { seenFirstHeading = true; firstHead = true; }
      if (isH1 && !seenFirstH1 && !ctx.inNav) { seenFirstH1 = true; firstH1 = true; }
    }

    let tRank = 1;
    let dRank = isItempropHeadline || hasHeadlineCls ? 42 : 38;
    if (isH1) { tRank = 4; dRank = isVis ? 60 : 35; }
    else if (tag === "h2") { tRank = 3; dRank = isVis ? 50 : 30; }
    else if (tag === "h3") { tRank = 2; dRank = isVis ? 45 : 28; }

    const [inLink, linkHome] = elementLinkInfo(el);
    visitedNodeIds.add(el.nodeId);
    addSighting(text, {
      displayRank: dRank, seenVisible: true, seenInHead: false, tagRank: tRank, blockIdx: bIdx, element: el,
      hasHeadlineAttr: isItempropHeadline || hasHeadlineCls, hasTitleClass: hasTitleCls,
      isFirstH1: firstH1, isFirstHeading: firstHead, isInsideLink: inLink, isLinkToHome: linkHome,
      inHeader: ctx.inHeader, inMain: ctx.inMain, inArticle: ctx.inArticle, inNav: ctx.inNav,
      inFooter: ctx.inFooter, inAside: ctx.inAside, inRelated: setIntersects(ctx.chromeClassFlags, CHROME_RELATED_SET),
      inRepeatedCard: Boolean(bIdx !== null && ctxPage.blockInCard[bIdx]), isHidden: !isVis, relPos, domDepth: el.depth,
    });
  }

  // 2. High-recall safety net for top blocks matching og/page title
  const ogStripped = meta.ogTitle ? stripSiteName(meta.ogTitle, meta.ogSiteName) : null;
  const twStripped = meta.twitterTitle ? stripSiteName(meta.twitterTitle, meta.ogSiteName) : null;
  const headRefBags = [ogStripped, meta.ogTitle, meta.pageTitleStripped, twStripped]
    .filter(Boolean).map((t) => makeTokenBag(t)).filter(Boolean);

  if (headRefBags.length > 0) {
    const cap = Math.min(numBlocks, 35);
    for (let bi = 0; bi < cap; bi += 1) {
      const b = blocks[bi];
      if (b.isHidden || b.wordCount < 2 || b.wordCount > 35) continue;
      if (visitedNodeIds.has(b.element.nodeId)) continue;
      if (headRefBags.some((rb) => tokenF1Bag(b.text, rb) >= 0.65)) {
        const [inLink, linkHome] = elementLinkInfo(b.element);
        const ctx = b.context;
        addSighting(b.text, {
          displayRank: 40, seenVisible: true, seenInHead: false, tagRank: 1, blockIdx: b.blockId, element: b.element,
          isInsideLink: inLink, isLinkToHome: linkHome,
          inHeader: ctx.inHeader, inMain: ctx.inMain, inArticle: ctx.inArticle, inNav: ctx.inNav,
          inFooter: ctx.inFooter, inAside: ctx.inAside, inRelated: setIntersects(ctx.chromeClassFlags, CHROME_RELATED_SET),
          inRepeatedCard: ctxPage.blockInCard[b.blockId], isHidden: b.isHidden || ctx.isSrOnly,
          relPos: b.blockId / denomBlocks, domDepth: b.domDepth,
        });
      }
    }
  }

  // 3. Harvest <head> / JSON-LD title candidates
  const jsonldHeadlines = [];
  for (const art of meta.jsonldArticles) {
    if (art.headline) {
      jsonldHeadlines.push(art.headline);
      addSighting(art.headline, { displayRank: 26, seenVisible: false, seenInHead: true });
    } else if (art.isArticleType && art.name) {
      jsonldHeadlines.push(art.name);
      addSighting(art.name, { displayRank: 22, seenVisible: false, seenInHead: true });
    }
  }
  if (ogStripped) addSighting(ogStripped, { displayRank: 28, seenVisible: false, seenInHead: true });
  if (meta.ogTitle && meta.ogTitle !== ogStripped) addSighting(meta.ogTitle, { displayRank: 24, seenVisible: false, seenInHead: true });
  if (twStripped) addSighting(twStripped, { displayRank: 23, seenVisible: false, seenInHead: true });
  if (meta.twitterTitle && meta.twitterTitle !== twStripped) addSighting(meta.twitterTitle, { displayRank: 20, seenVisible: false, seenInHead: true });
  if (meta.pageTitleStripped) addSighting(meta.pageTitleStripped, { displayRank: 25, seenVisible: false, seenInHead: true });
  if (meta.pageTitle && meta.pageTitle !== meta.pageTitleStripped) addSighting(meta.pageTitle, { displayRank: 18, seenVisible: false, seenInHead: true });

  // 4. Cap & sort
  let items = Array.from(accums.values());
  if (items.length > MAX_TITLE_CANDIDATES) {
    const prio = (a) => {
      const tier = a.bestTagRank >= 4 || a.seenInHead || a.hasHeadlineAttr ? 2 : (a.bestTagRank >= 3 || a.hasTitleClass ? 1 : 0);
      let maxF1 = 0;
      for (const rb of headRefBags) {
        const f = tokenF1Bag(a.text, rb);
        if (f > maxF1) maxF1 = f;
      }
      const score = (!a.inNav && !a.inFooter ? 2.0 : -2.0) + (a.inArticle || a.inMain ? 1.5 : 0) + 2.0 * maxF1 - a.minRelPos;
      return [tier, score];
    };
    for (const a of items) a.priority = prio(a);
    items.sort((a, b) => {
      const pa = a.priority;
      const pb = b.priority;
      return pb[0] - pa[0] || pb[1] - pa[1];
    });
    items = items.slice(0, MAX_TITLE_CANDIDATES);
  }
  items.sort((a, b) => {
    const va = a.seenVisible ? 0 : 1;
    const vb = b.seenVisible ? 0 : 1;
    if (va !== vb) return va - vb;
    if (a.minRelPos !== b.minRelPos) return a.minRelPos - b.minRelPos;
    if (a.bestTagRank !== b.bestTagRank) return b.bestTagRank - a.bestTagRank;
    return a.normKey < b.normKey ? -1 : a.normKey > b.normKey ? 1 : 0;
  });

  const numCands = items.length;
  if (numCands === 0) {
    return { candidates: [], features: new Float32Array(0), textTokens: new Int32Array(0), pageContext: ctxPage };
  }

  const slugToks = urlSlugTokens(effUrl);
  let slugBag = null;
  if (slugToks.length > 0) {
    const counts = new Map();
    for (const t of slugToks) counts.set(t, (counts.get(t) ?? 0) + 1);
    slugBag = { tokens: slugToks, counts, length: slugToks.length };
  }
  const bestJldHeadline = jsonldHeadlines[0] ?? null;
  const primaryHeadTitle = ogStripped || meta.ogTitle || meta.pageTitleStripped || bestJldHeadline;
  const ogBag = makeTokenBag(meta.ogTitle);
  const ogStrBag = makeTokenBag(ogStripped);
  const ptStrBag = makeTokenBag(meta.pageTitleStripped);
  const twBag = makeTokenBag(twStripped || meta.twitterTitle);
  const jldBags = jsonldHeadlines.map((h) => makeTokenBag(h)).filter(Boolean);
  const primaryHeadBag = makeTokenBag(primaryHeadTitle);

  const feats = new Float32Array(numCands * TITLE_FEATURE_DIM);
  const candidates = new Array(numCands);
  const logNumCands = Math.log1p(numCands);
  const logMaxProse = Math.log1p(ctxPage.maxContiguousProseWords);

  for (let i = 0; i < numCands; i += 1) {
    const a = items[i];
    candidates[i] = {
      text: a.text, normKey: a.normKey, blockIdx: a.blockIdx, element: a.element,
      seenVisible: a.seenVisible, seenInHead: a.seenInHead,
    };
    const wc = a.text.split(/\s+/).length;
    const cc = a.text.length;
    const [alphaCnt, upperCnt] = alphaUpperCounts(a.text);

    const wordsForMatch = alnumTokens(a.text);
    const f1Og = tokenF1Bag(a.text, ogBag,wordsForMatch);
    const f1OgStr = tokenF1Bag(a.text, ogStrBag,wordsForMatch);
    const f1PtStr = tokenF1Bag(a.text, ptStrBag,wordsForMatch);
    const f1Tw = tokenF1Bag(a.text, twBag,wordsForMatch);
    let f1Jld = 0;
    for (const hb of jldBags) { const f = tokenF1Bag(a.text, hb,wordsForMatch); if (f > f1Jld) f1Jld = f; }
    const f1Slug = slugBag ? tokenF1Bag(a.text, slugBag,wordsForMatch) : 0;
    const [, containHead] = simFeaturesBag(a.text, primaryHeadBag);

    const matchesSite = matchesSiteBrand(a.text, meta.ogSiteName, effUrl);
    const shortBrand = wc <= 2 && cc <= 24 && (matchesSite || a.isLinkToHome || a.inNav || a.inHeader);

    let proseBefore = 0;
    let proseAfter = a.seenInHead ? totalProseWords : 0;
    let beforeProse = a.seenInHead ? 1.0 : 0.0;
    let hasNearbyMeta = false;
    if (a.blockIdx !== null && a.blockIdx >= 0 && a.blockIdx < numBlocks) {
      proseBefore = prefProseWords[a.blockIdx];
      proseAfter = totalProseWords - prefProseWords[a.blockIdx + 1];
      beforeProse = ctxPage.proseStartIdx >= 0 && a.blockIdx <= ctxPage.proseStartIdx ? 1.0 : 0.0;
      const lo = Math.max(0, a.blockIdx - 5);
      const hi = Math.min(numBlocks, a.blockIdx + 7);
      for (let j = lo; j < hi; j += 1) {
        if (j !== a.blockIdx && metaCueBlock[j]) { hasNearbyMeta = true; break; }
      }
    }

    const off = i * TITLE_FEATURE_DIM;
    feats.set([
      /* 0 */ a.seenVisible ? 1 : 0,
      /* 1 */ a.seenInHead ? 1 : 0,
      /* 2 */ a.bestTagRank === 4 ? 1 : 0,
      /* 3 */ a.bestTagRank === 3 ? 1 : 0,
      /* 4 */ a.bestTagRank === 2 ? 1 : 0,
      /* 5 */ a.bestTagRank === 1 ? 1 : 0,
      /* 6 */ a.hasHeadlineAttr ? 1 : 0,
      /* 7 */ a.hasTitleClass ? 1 : 0,
      /* 8 */ a.isFirstH1 ? 1 : 0,
      /* 9 */ a.isFirstHeading ? 1 : 0,
      /* 10 */ a.isInsideLink ? 1 : 0,
      /* 11 */ a.isLinkToHome ? 1 : 0,

      /* 12 */ a.inHeader ? 1 : 0,
      /* 13 */ a.inMain ? 1 : 0,
      /* 14 */ a.inArticle ? 1 : 0,
      /* 15 */ a.inNav ? 1 : 0,
      /* 16 */ a.inFooter ? 1 : 0,
      /* 17 */ a.inAside ? 1 : 0,
      /* 18 */ a.inRelated ? 1 : 0,
      /* 19 */ a.inRepeatedCard ? 1 : 0,
      /* 20 */ a.seenVisible && a.isHidden ? 1 : 0,

      /* 21 */ a.seenVisible ? a.minRelPos : 0,
      /* 22 */ a.seenVisible ? Math.min(a.minDomDepth, 30) / 30.0 : 0,
      /* 23 */ Math.log1p(wc),
      /* 24 */ Math.log1p(cc),
      /* 25 */ alphaCnt > 0 ? upperCnt / alphaCnt : 0,
      /* 26 */ /[.!?]$/.test(a.text) ? 1 : 0,

      /* 27 */ f1Og,
      /* 28 */ f1OgStr,
      /* 29 */ f1PtStr,
      /* 30 */ f1Tw,
      /* 31 */ f1Jld,
      /* 32 */ f1Slug,
      /* 33 */ containHead,
      /* 34 */ matchesSite ? 1 : 0,
      /* 35 */ shortBrand ? 1 : 0,

      /* 36 */ Math.log1p(proseAfter),
      /* 37 */ Math.log1p(proseBefore),
      /* 38 */ beforeProse,
      /* 39 */ hasNearbyMeta ? 1 : 0,
      /* 40 */ Math.log1p(a.sightings),

      /* 41 */ logNumCands,
      /* 42 */ ctxPage.overallLinkWordRatio,
      /* 43 */ logMaxProse,
    ], off);

  }

  const textTokens = null;

  return { candidates, features: feats, textTokens, pageContext: ctxPage };
}

// ---------------------------------------------------------------------------
// Task 3: Date candidate harvesting & feature extraction (52d)
// ---------------------------------------------------------------------------

function extractExtraDateAttrs(node) {
  const attrs = node.attrs;
  if (!attrs || Object.keys(attrs).length === 0) return [];
  const out = [];
  const primary = extractDateFromElement(node);
  if (primary) {
    const src = "datetime" in attrs ? "datetime" : ("data-year" in attrs && "data-month" in attrs ? "data_ymd" : "data_attr");
    out.push([primary, src]);
  }
  for (const key of ["data-published-date", "data-updated-date", "data-modified-date", "data-created-date", "pubdate"]) {
    const val = attrs[key];
    if (val) {
      const parsed = parseDateString(val, { allowEpoch: true });
      if (parsed) out.push([parsed, key]);
    }
  }
  return out;
}

function inHeadingAncestor(node) {
  let cur = node;
  while (cur && cur.tag !== "body" && cur.tag !== "html" && cur.tag !== "#document") {
    if (HEADING_TAGS.has(cur.tag)) return true;
    cur = cur.parent;
  }
  return false;
}

function jsonldMatchesPage(artHeadline, artName, artUrl, pageTitle, pageUrl, totalArticles) {
  if (totalArticles <= 1) return true;
  if (pageUrl && artUrl) {
    const u1 = safeParseUrl(pageUrl);
    const u2 = safeParseUrl(artUrl);
    if (u1 && u2) {
      const p1 = u1.pathname.replace(/\/+$/, "").toLowerCase();
      const p2 = u2.pathname.replace(/\/+$/, "").toLowerCase();
      if (p1 && p2 && (p1 === p2 || p1.endsWith(p2) || p2.endsWith(p1))) return true;
    }
  }
  const ref = artHeadline || artName;
  if (ref && pageTitle && tokenF1(ref, pageTitle) >= 0.5) return true;
  return false;
}

function isoToDayNum(iso) {
  const [y, m, d] = iso.split("-").map((x) => Number.parseInt(x, 10));
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function extractDateCandidates(root, blocks, meta, titleBlockIdx = null, url = null, pageCtx = null) {
  const ctxPage = pageCtx || buildPageContext(root, blocks, meta, url);
  const effUrl = ctxPage.url;
  const effTitleIdx = titleBlockIdx !== null ? titleBlockIdx : ctxPage.bestHeadingIdx;
  const numBlocks = blocks.length;
  const denomBlocks = Math.max(numBlocks - 1, 1);

  const accums = new Map();
  const getAcc = (iso) => {
    let acc = accums.get(iso);
    if (!acc) {
      acc = {
        iso, rawExamples: [], blockIndices: [], visibleMentions: 0,
        seenVisible: false, seenInMeta: false, inTimeTag: false, hasDatetimeAttr: false,
        hasDataDateAttr: false, hasItempropPublished: false, hasItempropModified: false,
        inHeadMetaPub: false, inHeadJsonldPub: false, inBodyJsonldPub: false,
        inMetaOrJsonldMod: false, jsonldPubEqMod: false, jsonldArticleMatchesPage: false,
        matchesUrlDate: false,
        visibleInArticle: false, visibleInMain: false, visibleInHeader: false, visibleInFooter: false,
        visibleInAside: false, visibleInSidebar: false, visibleInNav: false, visibleInRelated: false,
        visibleInRepeatedCard: false, visibleInCode: false, visibleInHeadline: false,
        visibleInAuthorElem: false, visibleIsHidden: true,
        minAbsDistTitle: null, beforeTitle: false, afterTitle: false,
        beforeMainProse: false, afterMainProse: false, minRelPos: 1.0,
        hasPublishedCue: false, hasUpdatedCue: false, hasCopyrightCue: false,
        hasReadingTimeCue: false, hasBylineCue: false, isPressDateline: false,
        isAmbiguousNumeric: false, isEpochMs: false, isTextlessTime: false, inEditorsNote: false,
      };
      accums.set(iso, acc);
    }
    return acc;
  };

  const recordVisible = (parsed, opts) => {
    const {
      node, bIdx, snippet, inTime = false, hasDtAttr = false, hasDataAttr = false,
      ipPub = false, ipMod = false, textlessTime = false, extraPubCue = false,
      extraUpdCue = false, attrContext = "",
    } = opts;
    // Quoted email headers date the message, not the enclosing essay.
    const block = blocks[bIdx];
    if (block?.tag === "pre" && /^from:/im.test(block.text) && /^date:/im.test(block.text)) return;
    const acc = getAcc(parsed.iso);
    acc.seenVisible = true;
    acc.visibleMentions += 1;
    if (parsed.rawMatch && acc.rawExamples.length < 5 && !acc.rawExamples.includes(parsed.rawMatch)) {
      acc.rawExamples.push(parsed.rawMatch);
    }
    if (bIdx !== null && !acc.blockIndices.includes(bIdx)) acc.blockIndices.push(bIdx);

    acc.inTimeTag = acc.inTimeTag || inTime;
    acc.hasDatetimeAttr = acc.hasDatetimeAttr || hasDtAttr;
    acc.hasDataDateAttr = acc.hasDataDateAttr || hasDataAttr;
    acc.hasItempropPublished = acc.hasItempropPublished || ipPub;
    acc.hasItempropModified = acc.hasItempropModified || ipMod;
    acc.isTextlessTime = acc.isTextlessTime || textlessTime;

    const ctx = node ? node.context : (bIdx !== null && bIdx < numBlocks ? blocks[bIdx].context : null);
    if (ctx) {
      if (!ctx.isHidden && !ctx.isSrOnly) acc.visibleIsHidden = false;
      acc.visibleInArticle = acc.visibleInArticle || ctx.inArticle;
      acc.visibleInMain = acc.visibleInMain || ctx.inMain;
      acc.visibleInHeader = acc.visibleInHeader || ctx.inHeader;
      acc.visibleInFooter = acc.visibleInFooter || ctx.inFooter;
      acc.visibleInAside = acc.visibleInAside || ctx.inAside;
      acc.visibleInSidebar = acc.visibleInSidebar || ctx.inAside || ctx.chromeClassFlags.has("sidebar");
      acc.visibleInNav = acc.visibleInNav || ctx.inNav;
      acc.visibleInRelated = acc.visibleInRelated || setIntersects(ctx.chromeClassFlags, CHROME_RELATED_SET);
      acc.visibleInCode = acc.visibleInCode || ctx.inCode;
      acc.visibleInAuthorElem = acc.visibleInAuthorElem || ctx.extractionClassFlags.has("author") || ctx.extractionClassFlags.has("byline");
    }
    if (bIdx !== null && bIdx >= 0 && bIdx < numBlocks) {
      if (ctxPage.blockInCard[bIdx]) acc.visibleInRepeatedCard = true;
      const relPos = bIdx / denomBlocks;
      if (relPos < acc.minRelPos) acc.minRelPos = relPos;
      if (effTitleIdx !== null) {
        const dist = bIdx - effTitleIdx;
        const adist = Math.abs(dist);
        if (acc.minAbsDistTitle === null || adist < acc.minAbsDistTitle) acc.minAbsDistTitle = adist;
        if (dist < 0) acc.beforeTitle = true;
        else if (dist > 0) acc.afterTitle = true;
        if (bIdx === effTitleIdx) acc.visibleInHeadline = true;
      }
      if (ctxPage.proseStartIdx >= 0 && bIdx <= ctxPage.proseStartIdx) acc.beforeMainProse = true;
      if (ctxPage.proseEndIdx >= 0 && bIdx >= ctxPage.proseEndIdx) acc.afterMainProse = true;
    }
    if (node && inHeadingAncestor(node)) acc.visibleInHeadline = true;

    acc.hasPublishedCue = acc.hasPublishedCue || parsed.hasPublishedCue || extraPubCue;
    acc.hasUpdatedCue = acc.hasUpdatedCue || parsed.hasUpdatedCue || extraUpdCue;
    acc.hasReadingTimeCue = acc.hasReadingTimeCue || parsed.hasReadingTime;
    acc.isPressDateline = acc.isPressDateline || parsed.isPressDateline;
    acc.isAmbiguousNumeric = acc.isAmbiguousNumeric || parsed.isAmbiguous;
    acc.isEpochMs = acc.isEpochMs || parsed.formatKind === "epoch_ms" || parsed.formatKind === "epoch_s";

    if (snippet) {
      if (COPYRIGHT_LEGAL_RE.test(snippet)) acc.hasCopyrightCue = true;
      if (DATE_BYLINE_CUE_RE.test(snippet)) acc.hasBylineCue = true;
      if (EDITORS_NOTE_RE.test(snippet)) acc.inEditorsNote = true;

    }
  };

  // 1. Scan all elements in <body> for <time>, datetime, data-*, itemprop
  const body = root.find("body") || root;
  const seenElBlockIso = new Set();

  for (const el of ctxPage.elements) {
    const tag = el.tag;
    const attrs = el.attrs;
    const isTime = tag === "time";
    const itemprop = (attrs.itemprop || "").toLowerCase();
    const hasDateIp = itemprop.includes("date");
    const hasDateAttr = DATA_DATE_ATTRS.some((k) => k in attrs);
    if (!(isTime || hasDateAttr || hasDateIp)) continue;

    const bIdx = lookupBlockIdx(el, ctxPage.nodeToBlockIdx, ctxPage.blockNodeIds);
    const ipPub = itemprop.includes("datepublished") || itemprop.includes("datecreated");
    const ipMod = itemprop.includes("datemodified");
    const clsAttr = attrs.class || "";
    const attrCtx = `${tag} ${clsAttr} ${itemprop}`.trim();
    const elText = el.spacedText();
    let parentText = "";
    if (el.parent && elText.length < 120) {
      const pt = el.parent.spacedText();
      if (pt.length <= 240) parentText = pt;
    }
    const snippet = parentText || elText;
    const clsLow = clsAttr.toLowerCase();
    const extraPub = ipPub || clsLow.includes("publish") || "data-published-date" in attrs || "data-published" in attrs || "data-publish-date" in attrs;
    const extraUpd = ipMod || clsLow.includes("updated") || clsLow.includes("modified") || "data-updated-date" in attrs || "data-modified-date" in attrs;

    const extractedAttrs = extractExtraDateAttrs(el);
    for (const [parsed, srcKind] of extractedAttrs) {
      seenElBlockIso.add(`${bIdx}\x00${parsed.iso}`);
      recordVisible(parsed, {
        node: el, bIdx, snippet: snippet.slice(0, 200), inTime: isTime,
        hasDtAttr: srcKind === "datetime", hasDataAttr: srcKind !== "datetime",
        ipPub, ipMod, textlessTime: isTime && !elText,
        extraPubCue: extraPub, extraUpdCue: extraUpd, attrContext: attrCtx,
      });
    }
    if (elText && elText.length <= 250 && DATE_PREFILTER_RE.test(elText)) {
      for (const parsed of extractDateMentionsFromText(elText)) {
        const key = `${bIdx}\x00${parsed.iso}`;
        if (seenElBlockIso.has(key) && extractedAttrs.length > 0) {
          const acc = getAcc(parsed.iso);
          acc.hasPublishedCue = acc.hasPublishedCue || parsed.hasPublishedCue;
          acc.hasUpdatedCue = acc.hasUpdatedCue || parsed.hasUpdatedCue;
          acc.hasReadingTimeCue = acc.hasReadingTimeCue || parsed.hasReadingTime;
          continue;
        }
        seenElBlockIso.add(key);
        recordVisible(parsed, {
          node: el, bIdx, snippet: snippet.slice(0, 200), inTime: isTime, ipPub, ipMod,
          extraPubCue: extraPub, extraUpdCue: extraUpd, attrContext: attrCtx,
        });
      }
    }
  }

  // 2. Scan all AtomicBlocks
  for (let i = 0; i < numBlocks; i += 1) {
    const b = blocks[i];
    const text = b.text;
    const cc = b.charCount;
    if (cc === 0) continue;
    const isNearLead =
      (effTitleIdx !== null && Math.abs(i - effTitleIdx) <= 8) ||
      (ctxPage.proseStartIdx >= 0 && Math.abs(i - ctxPage.proseStartIdx) <= 3) ||
      i < 15;
    let scanText;
    if (cc <= 600) scanText = text;
    else if (isNearLead) scanText = cc <= 800 ? text.slice(0, 800) : text.slice(0, 260);
    else continue;

    if (!DATE_PREFILTER_RE.test(scanText)) continue;
    const mentions = b.dates ?? extractDateMentionsFromText(scanText);
    if (mentions.length === 0) continue;

    const bCls = b.element.attrs.class || "";
    const attrCtx = `${b.tag} ${bCls}`.trim();
    for (const parsed of mentions) {
      const lo = Math.max(0, parsed.start - 60);
      const hi = Math.min(scanText.length, parsed.end + 60);
      const localSnip = scanText.slice(lo, hi);
      if (seenElBlockIso.has(`${i}\x00${parsed.iso}`)) {
        const acc = getAcc(parsed.iso);
        acc.hasPublishedCue = acc.hasPublishedCue || parsed.hasPublishedCue;
        acc.hasUpdatedCue = acc.hasUpdatedCue || parsed.hasUpdatedCue;
        acc.hasReadingTimeCue = acc.hasReadingTimeCue || parsed.hasReadingTime;
        acc.isPressDateline = acc.isPressDateline || parsed.isPressDateline;
        if (COPYRIGHT_LEGAL_RE.test(localSnip)) acc.hasCopyrightCue = true;
        if (DATE_BYLINE_CUE_RE.test(localSnip)) acc.hasBylineCue = true;
        if (EDITORS_NOTE_RE.test(localSnip)) acc.inEditorsNote = true;
        continue;
      }
      recordVisible(parsed, {
        node: b.element, bIdx: i, snippet: localSnip,
        inTime: b.element.tag === "time", attrContext: attrCtx,
      });
    }
  }

  // 3. Scan <meta> dates and JSON-LD dates
  const headPubIsos = new Set();
  for (const md of meta.metaDates) {
    const parsed = parseDateString(md.rawValue, { allowEpoch: true });
    if (!parsed) continue;
    const acc = getAcc(parsed.iso);
    acc.seenInMeta = true;
    if (parsed.rawMatch && acc.rawExamples.length < 5 && !acc.rawExamples.includes(parsed.rawMatch)) {
      acc.rawExamples.push(parsed.rawMatch);
    }
    if (md.isModifiedOnly) acc.inMetaOrJsonldMod = true;
    else if (md.inHead) { acc.inHeadMetaPub = true; headPubIsos.add(parsed.iso); }
    else acc.inBodyJsonldPub = true;
  }

  const totalJld = meta.jsonldArticles.length;
  for (const art of meta.jsonldArticles) {
    const matchesPage = jsonldMatchesPage(art.headline, art.name, art.url, ctxPage.bestTitleText, effUrl, totalJld);
    const pPub = art.datePublished ? parseDateString(art.datePublished, { allowEpoch: true }) : null;
    const pCre = art.dateCreated ? parseDateString(art.dateCreated, { allowEpoch: true }) : null;
    const pMod = art.dateModified ? parseDateString(art.dateModified, { allowEpoch: true }) : null;
    const pubEqMod = Boolean(pPub && pMod && pPub.iso === pMod.iso);

    for (const [pItem, kind] of [[pPub, "pub"], [pCre, "cre"], [pMod, "mod"]]) {
      if (!pItem) continue;
      const acc = getAcc(pItem.iso);
      acc.seenInMeta = true;
      if (pItem.rawMatch && acc.rawExamples.length < 5 && !acc.rawExamples.includes(pItem.rawMatch)) {
        acc.rawExamples.push(pItem.rawMatch);
      }
      if (matchesPage) acc.jsonldArticleMatchesPage = true;
      if (kind === "pub" || kind === "cre") {
        if (art.inHead) {
          acc.inHeadJsonldPub = true;
          if (matchesPage) headPubIsos.add(pItem.iso);
        } else {
          acc.inBodyJsonldPub = true;
        }
        if (pubEqMod) acc.jsonldPubEqMod = true;
      } else {
        acc.inMetaOrJsonldMod = true;
        if (pubEqMod) acc.jsonldPubEqMod = true;
      }
    }
  }

  // 4. URL date
  const uDate = extractUrlDate(effUrl);
  if (uDate) {
    const acc = getAcc(uDate);
    acc.matchesUrlDate = true;
    if (!acc.rawExamples.includes(uDate)) acc.rawExamples.push(uDate);
  }

  // 5. Cap & sort
  let items = Array.from(accums.values());
  if (items.length > MAX_DATE_CANDIDATES) {
    const prio = (a) => {
      const tier =
        a.inHeadMetaPub || a.inHeadJsonldPub || a.inTimeTag || a.hasDatetimeAttr ||
        a.hasDataDateAttr || a.hasItempropPublished || a.matchesUrlDate
          ? 2
          : (a.seenVisible && !a.visibleInFooter && !a.visibleInRelated ? 1 : 0);
      const distBonus = 1.0 / (1.0 + (a.minAbsDistTitle !== null ? a.minAbsDistTitle : 50));
      return [tier, distBonus - a.minRelPos];
    };
    for (const a of items) a.priority = prio(a);
    items.sort((a, b) => {
      const pa = a.priority;
      const pb = b.priority;
      return pb[0] - pa[0] || pb[1] - pa[1];
    });
    items = items.slice(0, MAX_DATE_CANDIDATES);
  }
  items.sort((a, b) => {
    const va = a.seenVisible ? 0 : 1;
    const vb = b.seenVisible ? 0 : 1;
    if (va !== vb) return va - vb;
    if (a.minRelPos !== b.minRelPos) return a.minRelPos - b.minRelPos;
    return a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0;
  });

  const numCands = items.length;
  if (numCands === 0) {
    return { candidates: [], features: new Float32Array(0), contextTokens: new Int32Array(0), pageContext: ctxPage };
  }

  const hasAnyVisibleDate = items.some((a) => a.seenVisible && !a.visibleIsHidden);
  let minIso = items[0].iso;
  let maxIso = items[0].iso;
  for (const a of items) {
    if (a.iso < minIso) minIso = a.iso;
    if (a.iso > maxIso) maxIso = a.iso;
  }
  const headPubDays = Array.from(headPubIsos).map(isoToDayNum);

  const feats = new Float32Array(numCands * DATE_FEATURE_DIM);
  const candidates = new Array(numCands);
  const logUniqueDates = Math.log1p(numCands);
  const logTimeTags = Math.log1p(ctxPage.timeTagCount);
  const logMaxProse = Math.log1p(ctxPage.maxContiguousProseWords);

  for (let i = 0; i < numCands; i += 1) {
    const a = items[i];
    candidates[i] = {
      iso: a.iso,
      rawExamples: a.rawExamples,
      blockIndices: [...a.blockIndices].sort((x, y) => x - y),
      seenVisible: a.seenVisible,
      seenInMeta: a.seenInMeta,
    };
    const agreesExact = headPubIsos.has(a.iso);
    let agrees1d = agreesExact;
    if (!agrees1d && headPubDays.length > 0) {
      const cd = isoToDayNum(a.iso);
      agrees1d = headPubDays.some((hd) => Math.abs(cd - hd) <= 1);
    }
    const distTitleNorm = a.minAbsDistTitle !== null ? Math.min(a.minAbsDistTitle, 50) / 50.0 : 1.0;

    const off = i * DATE_FEATURE_DIM;
    feats.set([
      /* 0 */ Math.log1p(a.visibleMentions),
      /* 1 */ a.inTimeTag ? 1 : 0,
      /* 2 */ a.hasDatetimeAttr ? 1 : 0,
      /* 3 */ a.hasDataDateAttr ? 1 : 0,
      /* 4 */ a.hasItempropPublished ? 1 : 0,
      /* 5 */ a.hasItempropModified ? 1 : 0,
      /* 6 */ a.inHeadMetaPub ? 1 : 0,
      /* 7 */ a.inHeadJsonldPub ? 1 : 0,
      /* 8 */ a.inBodyJsonldPub ? 1 : 0,
      /* 9 */ a.inMetaOrJsonldMod ? 1 : 0,
      /* 10 */ a.jsonldPubEqMod ? 1 : 0,
      /* 11 */ a.matchesUrlDate ? 1 : 0,

      /* 12 */ a.visibleInArticle ? 1 : 0,
      /* 13 */ a.visibleInMain ? 1 : 0,
      /* 14 */ a.visibleInHeader ? 1 : 0,
      /* 15 */ a.visibleInFooter ? 1 : 0,
      /* 16 */ a.visibleInAside ? 1 : 0,
      /* 17 */ a.visibleInSidebar ? 1 : 0,
      /* 18 */ a.visibleInNav ? 1 : 0,
      /* 19 */ a.visibleInRelated ? 1 : 0,
      /* 20 */ a.visibleInRepeatedCard ? 1 : 0,
      /* 21 */ a.visibleInCode ? 1 : 0,
      /* 22 */ a.visibleInHeadline ? 1 : 0,
      /* 23 */ a.visibleInAuthorElem ? 1 : 0,

      /* 24 */ distTitleNorm,
      /* 25 */ a.beforeTitle ? 1 : 0,
      /* 26 */ a.afterTitle ? 1 : 0,
      /* 27 */ a.beforeMainProse ? 1 : 0,
      /* 28 */ a.afterMainProse ? 1 : 0,
      /* 29 */ a.seenVisible ? a.minRelPos : 1.0,

      /* 30 */ a.hasPublishedCue ? 1 : 0,
      /* 31 */ a.hasUpdatedCue ? 1 : 0,
      /* 32 */ a.hasCopyrightCue ? 1 : 0,
      /* 33 */ a.hasReadingTimeCue ? 1 : 0,
      /* 34 */ a.hasBylineCue ? 1 : 0,
      /* 35 */ a.isPressDateline ? 1 : 0,
      /* 36 */ a.isAmbiguousNumeric ? 1 : 0,
      /* 37 */ a.isEpochMs ? 1 : 0,
      /* 38 */ a.isTextlessTime ? 1 : 0,
      /* 39 */ a.inEditorsNote ? 1 : 0,

      /* 40 */ agreesExact ? 1 : 0,
      /* 41 */ agrees1d ? 1 : 0,
      /* 42 */ hasAnyVisibleDate ? 1 : 0,
      /* 43 */ logUniqueDates,
      /* 44 */ a.iso === minIso ? 1 : 0,
      /* 45 */ a.iso === maxIso ? 1 : 0,

      /* 46 */ a.seenVisible ? 1 : 0,
      /* 47 */ a.jsonldArticleMatchesPage ? 1 : 0,
      /* 48 */ a.seenVisible && a.visibleIsHidden ? 1 : 0,
      /* 49 */ logTimeTags,
      /* 50 */ ctxPage.overallLinkWordRatio,
      /* 51 */ logMaxProse,
    ], off);

  }

  const contextTokens = null;

  return { candidates, features: feats, contextTokens, pageContext: ctxPage };
}

// ---------------------------------------------------------------------------
// Task 4: Author candidate harvesting & feature extraction (70d + 10d Stage-1)
// ---------------------------------------------------------------------------

function extractDomSegments(node, maxSegments = 200) {
  const segments = [];
  const walk = (cur) => {
    if (segments.length >= maxSegments) return;
    for (const ch of cur.children) {
      if (segments.length >= maxSegments) return;
      if (typeof ch === "string") {
        const s = ch.replace(/\s+/g, " ").trim();
        if (s) segments.push(s);
        continue;
      }
      const ctag = ch.tag;
      if (NON_VISIBLE_TAGS.has(ctag)) continue;
      if (ch.context.isHidden && !ch.context.isSrOnly) continue;
      if (ctag === "br") { segments.push("\n"); continue; }
      const isBlk = BLOCK_TAGS.has(ctag);
      if (isBlk && segments.length > 0 && segments[segments.length - 1] !== "\n") segments.push("\n");
      walk(ch);
      if (isBlk && segments.length > 0 && segments[segments.length - 1] !== "\n") segments.push("\n");
    }
  };
  walk(node);
  return segments;
}

function displayNameQuality(name, seenVisible) {
  let score = seenVisible ? 20 : 10;
  let hasNonAscii = false;
  let hasUpper = false;
  let hasLower = false;
  for (const ch of name) {
    if (ch.charCodeAt(0) > 127) hasNonAscii = true;
    if (UPPER_LETTER_RE.test(ch)) hasUpper = true;
    else if (LETTER_RE.test(ch)) hasLower = true;
  }
  if (hasNonAscii) score += 4;
  if (hasUpper && hasLower) score += 6;
  else if (hasUpper && !hasLower) score -= 2;
  if (name.includes(".") || name.includes("-") || name.includes("'")) score += 1;
  return score;
}

function isPlausibleAuthorName(name, strictProvenance, bestTitleBag) {
  if (!name || name.length < 2 || name.length > 85) return false;
  if (!HAS_ALPHA_RE.test(name)) return false;
  const words = name.split(/\s+/);
  if (words.length === 0 || words.length > 9) return false;
  if (words.length === 1 && name.length <= 3 && DIGIT_CHAR_RE.test(name) && !name.startsWith("@")) return false;
  if (words.length >= 2 && DIGIT_CHAR_RE.test(words[0][0])) return false;
  const low = name.toLowerCase().replace(/^[\s.,:;|–—-]+|[\s.,:;|–—-]+$/g, "");
  if (AUTHOR_UI_STOPWORDS.has(low)) return false;
  if (strictProvenance) return true;
  if (words.length >= 3 && bestTitleBag && tokenF1Bag(name, bestTitleBag) >= 0.85) return false;
  if (DATE_PREFILTER_RE.test(name)) {
    const parsed = parseDateString(name, { allowEpoch: false });
    if (parsed && parsed.rawMatch.length >= name.trim().length - 4) return false;
  }
  if (READING_TIME_ONLY_RE.test(name)) return false;
  if (COPYRIGHT_LEGAL_RE.test(name)) return false;
  if (CTA_SUBSCRIBE_RE.test(name) || PREV_NEXT_NAV_RE.test(name)) return false;
  return true;
}

function isTitlecaseName(name) {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  let capCount = 0;
  for (const w of words) {
    const clean = w.replace(/^[().,'"-]+|[().,'"-]+$/g, "");
    if (!clean) continue;
    if (NAME_PARTICLES.has(clean.toLowerCase())) { capCount += 1; continue; }
    const first = clean[0];
    const isAllUpper = clean.length > 2 && clean === clean.toUpperCase() && clean !== clean.toLowerCase();
    if (UPPER_LETTER_RE.test(first) && !isAllUpper) capCount += 1;
  }
  return capCount === words.length;
}

function nodeHrefSignals(node) {
  let href = "";
  let inLink = false;
  let cur = node;
  let steps = 0;
  while (cur && cur.tag !== "#document" && steps < 5) {
    if (cur.tag === "a") { inLink = true; href = (cur.attrs.href || "").trim(); break; }
    cur = cur.parent;
    steps += 1;
  }
  if (!inLink) {
    const links = node.children.filter((c) => typeof c !== "string" && c.tag === "a");
    if (links.length === 1) { inLink = true; href = (links[0].attrs.href || "").trim(); }
  }
  if (!href) return [inLink, false, false, ""];
  const isGenericSocial = GENERIC_SOCIAL_HREF_RE.test(href);
  const hasSocial = !isGenericSocial && SOCIAL_PROFILE_HREF_RE.test(href);
  const hasAuthor = !isGenericSocial && AUTHOR_HREF_RE.test(href);
  return [inLink, hasAuthor, hasSocial];
}

function nodeAttrSignals(node) {
  let relAuthor = false;
  let ipAuthor = false;
  let authorCls = false;
  let bylineCls = false;
  let metaCls = false;
  let bioCls = false;
  let navCls = false;

  let cur = node;
  let depth = 0;
  while (cur && cur.tag !== "body" && cur.tag !== "html" && cur.tag !== "#document" && depth < 6) {
    const attrs = cur.attrs;
    if (attrs && Object.keys(attrs).length > 0) {
      const cls = attrs.class || "";
      const rawId = attrs.id || "";
      const testid = attrs["data-testid"] || "";
      const aria = attrs["aria-label"] || "";
      let dataAuthor = false;
      for (const k in attrs) {
        const v = attrs[k];
        if (k.startsWith("data-") && k !== "data-testid" && v.length <= 40) {
          const vl = v.toLowerCase();
          if (vl.includes("author") || vl.includes("byline")) { dataAuthor = true; break; }
        }
      }
      const blob = `${cls} ${rawId} ${testid} ${aria}`.trim();
      if (blob && NAV_CLASS_RE.test(blob)) navCls = true;
      if (depth < 4) {
        if (dataAuthor) authorCls = true;
        const rel = (attrs.rel || "").toLowerCase().split(/\s+/);
        if (rel.includes("author")) relAuthor = true;
        const ip = (attrs.itemprop || "").toLowerCase();
        if (ip.includes("author") || ip.includes("creator")) ipAuthor = true;
        if (blob) {
          if (AUTHOR_STRONG_ATTR_RE.test(blob)) authorCls = true;
          const bl = blob.toLowerCase();
          if (bl.includes("byline") || bl.includes("by-line") || bl.includes("by_line")) bylineCls = true;
          if (AUTHOR_WEAK_ATTR_RE.test(blob)) metaCls = true;
          if (BIO_CLASS_RE.test(blob)) bioCls = true;
        }
      }
    }
    cur = cur.parent;
    depth += 1;
  }
  return [relAuthor, ipAuthor, authorCls, bylineCls, metaCls, bioCls, navCls];
}

function autoDetectDateBlocks(blocks) {
  const indices = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.charCount > 300) continue;
    const ef = b.context.extractionClassFlags;
    if (ef.has("time") || ef.has("date") || ef.has("publish")) indices.push(i);
    else if (DATE_PREFILTER_RE.test(b.text) && (b.dates ?? extractDateMentionsFromText(b.text)).length > 0) indices.push(i);
  }
  return indices;
}

export function extractAuthorCandidates(
  root,
  blocks,
  meta,
  titleBlockIdx = null,
  dateBlockIndices = null,
  url = null,
  pageCtx = null
) {
  const ctxPage = pageCtx || buildPageContext(root, blocks, meta, url);
  const effUrl = ctxPage.url;
  const effTitleIdx = titleBlockIdx !== null ? titleBlockIdx : ctxPage.bestHeadingIdx;
  const effDateIndices = dateBlockIndices !== null ? [...dateBlockIndices] : autoDetectDateBlocks(blocks);
  const numBlocks = blocks.length;
  const denomBlocks = Math.max(numBlocks - 1, 1);
  const bestTitleBag = makeTokenBag(ctxPage.bestTitleText);

  let proxDateIndices = effDateIndices.filter(
    (d) => d >= 0 && d < numBlocks && !ctxPage.blockInCard[d] &&
      !setIntersects(blocks[d].context.chromeClassFlags, CHROME_RELATED_SET) && !blocks[d].context.inFooter
  );
  if (proxDateIndices.length === 0) proxDateIndices = effDateIndices;

  const accums = new Map();
  const spanCache = new Map();

  const cleanCached = (rawText, segs) => {
    let rt = rawText;
    let sg = segs;
    if (sg && sg.length === 1) { rt = sg[0]; sg = null; }
    const segKey = sg && sg.length > 0 ? sg.join("\x1f") : "";
    const cacheKey = segKey ? `S:${segKey}` : `R:${rt}`;
    const hit = spanCache.get(cacheKey);
    if (hit) return hit;
    if (!segKey) {
      const s = rt.trim();
      if (s.length >= 3 && s.length <= 45 && FAST_CLEAN_NAME_RE.test(s) &&
          s.split(" ").every((w) => !FAST_NAME_SKIP_WORDS.has(w.toLowerCase()))) {
        const res = {
          names: [s], hadByPrefix: false, hadRoleSuffix: false, hadEmbeddedDate: false,
          hadReadingTime: false, hadHandle: false, hadSecondaryCredit: false, isOrgLike: false,
        };
        spanCache.set(cacheKey, res);
        return res;
      }
    }
    const res = cleanAuthorSpan(rt, sg && sg.length > 0 ? sg : null);
    spanCache.set(cacheKey, res);
    return res;
  };

  const minDateDist = (bIdx) => {
    if (bIdx === null || effDateIndices.length === 0) return null;
    let best = Infinity;
    for (const d of effDateIndices) {
      const dist = Math.abs(bIdx - d);
      if (dist < best) best = dist;
    }
    return best;
  };

  const makeAccum = (nm, key, qual, orgLike) => ({
    name: nm, normKey: key, nameQuality: qual, blockIndices: [],
    seenVisible: false, seenInMeta: false, visibleSightings: 0,
    hasRelAuthor: false, hasItempropAuthor: false, hasAuthorClassOrId: false,
    hasBylineClassOrId: false, hasMetaClassOrId: false, hasAuthorHref: false,
    hasSocialProfileHref: false, isCategoryOrTagHref: false,
    inLink: false, inAddressOrDl: false, inButton: false, inHeadingTag: false, inAvatarOrBioBlock: false,
    inJsonldHead: false, inJsonldBody: false, jsonldIsPerson: false, jsonldIsOrg: false,
    jsonldHasUrl: false, jsonldArticleMatchesPage: false, inMetaAuthor: false,
    inArticleAuthor: false, inTwitterData: false, metaInHead: false,
    inArticle: false, inMain: false, inHeader: false, inFooter: false, inAside: false,
    inNav: false, inRelated: false, inComment: false, inRepeatedCard: false, isHidden: true,
    minRelPos: 1.0, minDistTitle: null, beforeTitle: false, minDistDate: null,
    beforeMainProse: false, afterMainProse: false, nearProseEnd: false,
    hadByPrefix: false, hasExplicitAuthorLabel: false, hadRoleSuffix: false,
    hadEmbeddedDate: false, hadReadingTime: false, hadHandle: false, hadSecondaryCredit: false,
    hasPrimaryVisibleSighting: false, hasSecondaryRoleSighting: false, isPureSecondaryRoleCard: false,
    isOrgLike: orgLike, maxGroupSize: 1, minProseDelta: 1.0,
  });

  const recordDomSpan = (node, rawText, segs, bIdx, { inAddressOrDl = false, extraAttrCtx = "" } = {}) => {
    const [relA, ipA, aCls, byCls, mCls, bioCls, navCls] = nodeAttrSignals(node);
    const [inLink, aHref, sHref] = nodeHrefSignals(node);
    const strictProv = relA || ipA || aCls || byCls || aHref || inAddressOrDl;
    const explicitLabel = EXPLICIT_AUTHOR_LABEL_RE.test(rawText);

    // Preserve the signer when they are writing on behalf of a group.
    const credit = strictProv ? rawText.split(/\s+on behalf of\s+/i, 1)[0] : rawText;
    const cleaned = cleanCached(credit, credit === rawText ? segs : null);
    if (!cleaned.names || cleaned.names.length === 0) return;

    const ctx = node.context;
    const isVis = !ctx.isHidden && !ctx.isSrOnly;
    const inHeading = HEADING_TAGS.has(node.tag) || inHeadingAncestor(node);
    const inCard = bIdx !== null && bIdx >= 0 && bIdx < numBlocks && ctxPage.blockInCard[bIdx];
    const relPos = bIdx !== null ? bIdx / denomBlocks : 0.5;
    const dTitle = bIdx !== null && effTitleIdx !== null ? Math.abs(bIdx - effTitleIdx) : null;
    const beforeTitle = bIdx !== null && effTitleIdx !== null && bIdx < effTitleIdx;
    const dDate = minDateDist(bIdx);
    const beforeProse = bIdx !== null && ctxPage.proseStartIdx >= 0 && bIdx <= ctxPage.proseStartIdx;
    const afterProse = bIdx !== null && ctxPage.proseEndIdx >= 0 && bIdx >= ctxPage.proseEndIdx;
    const nearEnd = bIdx !== null && ctxPage.proseEndIdx >= 0 &&
      bIdx >= ctxPage.proseEndIdx - 2 && bIdx <= ctxPage.proseEndIdx + 18;
    const groupSize = cleaned.names.length;

    let cardTxt = rawText;
    if (bIdx !== null && bIdx >= 0 && bIdx < numBlocks) {
      cardTxt = `${cardTxt} ${blocks[bIdx].text.slice(0, 120)}`;
      if (bIdx + 1 < numBlocks && blocks[bIdx + 1].wordCount <= 5 &&
          blocks[bIdx + 1].element.parent === blocks[bIdx].element.parent) {
        cardTxt = `${cardTxt} ${blocks[bIdx + 1].text}`;
      }
    }
    const isSecRoleCard = cleaned.names.length === 1 && SECONDARY_ROLE_CARD_RE.test(cardTxt) && !cleaned.hadByPrefix;

    let isCatHref = false;
    if (inLink && !aHref && !sHref) {
      const aEl = node.tag === "a" ? node : (node.parent && node.parent.tag === "a" ? node.parent : node.find("a"));
      if (aEl && CATEGORY_TAG_HREF_RE.test(aEl.attrs.href || "")) isCatHref = true;
    }
    const validAuthorHref = aHref && !(
      bIdx !== null && bIdx >= 0 && bIdx < numBlocks && ctxPage.blockIsProse[bIdx] &&
      blocks[bIdx].wordCount >= 12 && !(relA || ipA || aCls || byCls)
    );

    for (const nm of cleaned.names) {
      if (!isPlausibleAuthorName(nm, strictProv || cleaned.hadByPrefix, bestTitleBag)) continue;
      const key = normalizeAuthorKey(nm);
      if (!key) continue;
      const qual = displayNameQuality(nm, true);
      let acc = accums.get(key);
      if (!acc) {
        acc = makeAccum(nm, key, qual, isOrgLikeName(nm));
        accums.set(key, acc);
      } else if (qual > acc.nameQuality) {
        acc.name = nm;
        acc.nameQuality = qual;
      }

      acc.seenVisible = true;
      acc.visibleSightings += 1;
      if (bIdx !== null && !acc.blockIndices.includes(bIdx)) acc.blockIndices.push(bIdx);
      if (isVis) acc.isHidden = false;

      acc.hasRelAuthor = acc.hasRelAuthor || relA;
      acc.hasItempropAuthor = acc.hasItempropAuthor || ipA;
      acc.hasAuthorClassOrId = acc.hasAuthorClassOrId || aCls;
      acc.hasBylineClassOrId = acc.hasBylineClassOrId || byCls;
      acc.hasMetaClassOrId = acc.hasMetaClassOrId || mCls;
      acc.hasAuthorHref = acc.hasAuthorHref || validAuthorHref;
      acc.hasSocialProfileHref = acc.hasSocialProfileHref || sHref;
      if (isCatHref) acc.isCategoryOrTagHref = true;
      acc.inLink = acc.inLink || inLink;
      acc.inAddressOrDl = acc.inAddressOrDl || inAddressOrDl;
      acc.inButton = acc.inButton || ctx.inButton || node.tag === "button";
      acc.inHeadingTag = acc.inHeadingTag || inHeading;
      acc.inAvatarOrBioBlock = acc.inAvatarOrBioBlock || bioCls;

      acc.inArticle = acc.inArticle || ctx.inArticle;
      acc.inMain = acc.inMain || ctx.inMain;
      acc.inHeader = acc.inHeader || ctx.inHeader;
      acc.inFooter = acc.inFooter || ctx.inFooter;
      acc.inAside = acc.inAside || ctx.inAside;
      acc.inNav = acc.inNav || ctx.inNav || navCls;
      acc.inRelated = acc.inRelated || setIntersects(ctx.chromeClassFlags, AUTHOR_RELATED_SET);
      acc.inComment = acc.inComment || ctx.chromeClassFlags.has("comment");
      acc.inRepeatedCard = acc.inRepeatedCard || inCard;

      if (relPos < acc.minRelPos) acc.minRelPos = relPos;
      if (dTitle !== null && (acc.minDistTitle === null || dTitle < acc.minDistTitle)) acc.minDistTitle = dTitle;
      acc.beforeTitle = acc.beforeTitle || beforeTitle;
      if (dDate !== null && (acc.minDistDate === null || dDate < acc.minDistDate)) acc.minDistDate = dDate;
      acc.beforeMainProse = acc.beforeMainProse || beforeProse;
      acc.afterMainProse = acc.afterMainProse || afterProse;
      acc.nearProseEnd = acc.nearProseEnd || nearEnd;

      acc.hadByPrefix = acc.hadByPrefix || cleaned.hadByPrefix;
      acc.hasExplicitAuthorLabel = acc.hasExplicitAuthorLabel || explicitLabel;
      acc.hadRoleSuffix = acc.hadRoleSuffix || cleaned.hadRoleSuffix;
      acc.hadEmbeddedDate = acc.hadEmbeddedDate || cleaned.hadEmbeddedDate;
      acc.hadReadingTime = acc.hadReadingTime || cleaned.hadReadingTime;
      acc.hadHandle = acc.hadHandle || cleaned.hadHandle;
      acc.hadSecondaryCredit = acc.hadSecondaryCredit || cleaned.hadSecondaryCredit;

      if (isSecRoleCard) acc.hasSecondaryRoleSighting = true;
      else acc.hasPrimaryVisibleSighting = true;
      acc.isPureSecondaryRoleCard = acc.hasSecondaryRoleSighting && !acc.hasPrimaryVisibleSighting;

      if (bIdx !== null && ctxPage.proseStartIdx >= 0) {
        const delta = Math.max(-1.0, Math.min(1.0, (bIdx - ctxPage.proseStartIdx) / 30.0));
        if (Math.abs(delta) < Math.abs(acc.minProseDelta)) acc.minProseDelta = delta;
      }
      if (groupSize > acc.maxGroupSize) acc.maxGroupSize = groupSize;
    }
  };

  // 1. Walk entire unstripped <body>
  const body = root.find("body") || root;
  const harvestedNodeIds = new Set();
  const authorClsCache = new Map();
  const skipAuthorElTags = new Set(["body", "html", "table", "pre", "code", "nav", "form", "select", "option"]);

  for (const el of ctxPage.elements) {
    const tag = el.tag;
    if (skipAuthorElTags.has(tag)) continue;
    const attrs = el.attrs;
    const isAddress = tag === "address";
    const isDl = tag === "dl";
    const isButton = tag === "button";
    const hasAttrs = attrs && Object.keys(attrs).length > 0;
    if (!hasAttrs && !(isAddress || isDl || isButton)) continue;
    const ctx = el.context;
    if (ctx.inCode || (ctx.inNav && !attrs.rel && !attrs.itemprop)) continue;

    const rel = attrs.rel ? attrs.rel.toLowerCase().split(/\s+/) : [];
    const ip = (attrs.itemprop || "").toLowerCase();
    const cls = attrs.class || "";
    const rawId = attrs.id || "";
    const testid = attrs["data-testid"] || "";
    const aria = attrs["aria-label"] || "";
    const href = tag === "a" ? (attrs.href || "").trim() : "";

    let strongBlob = false;
    let isWeakAttr = false;
    if (cls && !rawId && !testid && !aria) {
      let cached = authorClsCache.get(cls);
      if (!cached) {
        const sb = AUTHOR_STRONG_ATTR_RE.test(cls);
        const wb = !sb && AUTHOR_WEAK_ATTR_RE.test(cls);
        cached = [sb, wb];
        authorClsCache.set(cls, cached);
      }
      [strongBlob, isWeakAttr] = cached;
    } else if (cls || rawId || testid || aria) {
      const blob = `${cls} ${rawId} ${testid} ${aria}`;
      strongBlob = AUTHOR_STRONG_ATTR_RE.test(blob);
      isWeakAttr = !strongBlob && AUTHOR_WEAK_ATTR_RE.test(blob);
    }

    let dataAuthor = false;
    if (hasAttrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (k.startsWith("data-") && k !== "data-testid" && v.length <= 40) {
          const vl = v.toLowerCase();
          if (vl.includes("author") || vl.includes("byline")) { dataAuthor = true; break; }
        }
      }
    }
    const isExplicitAttr = rel.includes("author") || ip.includes("author") || ip.includes("creator") || strongBlob || dataAuthor;
    const isAuthorLink = Boolean(href && !GENERIC_SOCIAL_HREF_RE.test(href) && (AUTHOR_HREF_RE.test(href) || SOCIAL_PROFILE_HREF_RE.test(href)));
    if (!(isExplicitAttr || isWeakAttr || isAuthorLink || isAddress || isDl || isButton)) continue;

    if (setIntersects(ctx.chromeClassFlags, CHROME_MODAL_COOKIE_SET) && !(rel.includes("author") || ip.includes("author"))) continue;

    if (isDl) {
      let dtIsAuthor = false;
      for (const ch of el.children) {
        if (typeof ch === "string") continue;
        if (ch.tag === "dt") dtIsAuthor = DT_AUTHOR_LABEL_RE.test(ch.spacedText());
        else if (ch.tag === "dd" && dtIsAuthor) {
          const ddText = ch.spacedText();
          if (ddText && ddText.length <= 800 && hasAnyAlpha(ddText)) {
            const bIdx = lookupBlockIdx(ch, ctxPage.nodeToBlockIdx, ctxPage.blockNodeIds);
            const segs = extractDomSegments(ch);
            harvestedNodeIds.add(ch.nodeId);
            recordDomSpan(ch, ddText, segs, bIdx, { inAddressOrDl: true, extraAttrCtx: "dl author" });
          }
        }
      }
      continue;
    }

    if (ctx.inNav && !(rel.includes("author") || ip.includes("author"))) continue;
    const bIdx = lookupBlockIdx(el, ctxPage.nodeToBlockIdx, ctxPage.blockNodeIds);

    if (isButton && !(isExplicitAttr || isWeakAttr)) {
      const nearT = bIdx !== null && effTitleIdx !== null && bIdx >= effTitleIdx - 10 && bIdx <= effTitleIdx + 18;
      const nearD = bIdx !== null && proxDateIndices.some((d) => Math.abs(bIdx - d) <= 8);
      const nearTop = bIdx !== null && bIdx < 25;
      const hasImg = el.find("img") !== null;
      if (!(nearT || nearD || nearTop || hasImg)) continue;
    }

    const rawText = el.spacedText();
    if (!rawText || !hasAnyAlpha(rawText)) continue;
    const maxLen = isExplicitAttr || isAddress ? 2500 : (isWeakAttr ? 600 : 200);
    if (rawText.length > maxLen) continue;

    if ((isAuthorLink || isButton || isWeakAttr) && !isExplicitAttr) {
      const lowRaw = rawText.toLowerCase().replace(/^[\s.,:;|–—«»-]+|[\s.,:;|–—«»-]+$/g, "");
      if (AUTHOR_UI_STOPWORDS.has(lowRaw) || UI_BUTTON_NOISE_RE.test(lowRaw)) continue;
      if (isButton && (
        /[?!«»]$/.test(rawText) || rawText.split(/\s+/).length > 12 ||
        CTA_SUBSCRIBE_RE.test(rawText) || PREV_NEXT_NAV_RE.test(rawText)
      )) continue;
    }

    const isPureTextLeaf = el.children.every((ch) => typeof ch === "string");
    const segs = isPureTextLeaf ? null : extractDomSegments(el);
    harvestedNodeIds.add(el.nodeId);
    recordDomSpan(el, rawText, segs, bIdx, { inAddressOrDl: isAddress });
  }

  // 2. Scan proximity & pattern AtomicBlocks
  const dateBlockSet = new Set(proxDateIndices);
  for (let i = 0; i < numBlocks; i += 1) {
    const b = blocks[i];
    if (b.charCount === 0 || b.charCount > 800) continue;
    const ctx = b.context;
    if (ctx.inCode || b.tag === "pre" || ctx.inForm || ctx.inNav) continue;
    const text = b.text;
    const ef = ctx.extractionClassFlags;
    const hasAuthorEf = ef.has("author") || ef.has("byline");
    const hasBylinePattern = STRONG_BYLINE_ANYWHERE_RE.test(text);

    if (effTitleIdx !== null && i === effTitleIdx && !hasBylinePattern) continue;

    if (!(hasAuthorEf || hasBylinePattern)) {
      if (b.tag === "h1" || b.tag === "h2") continue;
      if (ctxPage.blockInCard[i]) continue;
      if (setIntersects(ctx.chromeClassFlags, CHROME_PROSE_EXCLUDE)) continue;
      if (ctxPage.blockIsProse[i] && b.wordCount >= 12 && text.endsWith(".") &&
          !(ctxPage.proseEndIdx >= 0 && i >= ctxPage.proseEndIdx - 2)) continue;
      if (b.linkCount === 1 && b.linkWordCount >= b.wordCount) {
        const aNode = b.element.tag === "a" ? b.element : b.element.find("a");
        if (aNode && (aNode.attrs.href || "").startsWith("#")) continue;
      }
    }

    const nearTitle = effTitleIdx !== null ? (i >= effTitleIdx - 12 && i <= effTitleIdx + 18) : i < 30;
    let nearDate = false;
    for (const d of dateBlockSet) { if (Math.abs(i - d) <= 8) { nearDate = true; break; } }
    const nearProseStart = ctxPage.proseStartIdx >= 0 && i >= ctxPage.proseStartIdx - 5 && i <= ctxPage.proseStartIdx + 4;
    const nearProseEnd = ctxPage.proseEndIdx >= 0 && i >= ctxPage.proseEndIdx - 2 && i <= ctxPage.proseEndIdx + 18;
    if (!(nearTitle || nearDate || nearProseStart || nearProseEnd || hasBylinePattern)) continue;

    if (b.wordCount > 45 && !hasBylinePattern && !hasAuthorEf) continue;
    if (b.charCount > 450 && !hasBylinePattern && !nearProseEnd) continue;
    if (harvestedNodeIds.has(b.element.nodeId) && b.tag !== "#inline") continue;
    if (!hasAnyAlpha(text)) continue;

    if (!(hasAuthorEf || hasBylinePattern)) {
      if (/[?!«»]$/.test(text)) continue;
      const lowT = text.toLowerCase().replace(/^[\s.,:;|–—«»-]+|[\s.,:;|–—«»-]+$/g, "");
      if (AUTHOR_UI_STOPWORDS.has(lowT) || UI_BUTTON_NOISE_RE.test(lowT)) continue;
      if (b.charCount <= 40 && READING_TIME_ONLY_RE.test(text)) continue;
      if (b.charCount <= 50 && DATE_PREFILTER_RE.test(text)) {
        const pOnly = parseDateString(text, { allowEpoch: false });
        if (pOnly && pOnly.rawMatch.length >= text.trim().length - 6) continue;
      }
      if (b.wordCount <= 25 && (CTA_SUBSCRIBE_RE.test(text) || PREV_NEXT_NAV_RE.test(text) || COPYRIGHT_LEGAL_RE.test(text))) {
        continue;
      }
    }

    let segs = null;
    if (b.nodes.length > 1 || (b.nodes.length === 1 && typeof b.nodes[0] !== "string" &&
        b.nodes[0].children.some((ch) => typeof ch !== "string"))) {
      segs = [];
      for (const item of b.nodes) {
        if (typeof item === "string") {
          const s = item.replace(/\s+/g, " ").trim();
          if (s) segs.push(s);
        } else {
          segs.push(...extractDomSegments(item));
        }
      }
    }
    recordDomSpan(b.element, text, segs && segs.length > 0 ? segs : null, i, {
      inAddressOrDl: b.tag === "address" || b.tag === "dd" || b.tag === "dl",
    });
  }

  // 3. Structured metadata authors (<head> + <body> JSON-LD and <meta>)
  const totalJld = meta.jsonldArticles.length;
  for (const art of meta.jsonldArticles) {
    const matchesPage = jsonldMatchesPage(art.headline, art.name, art.url, ctxPage.bestTitleText, effUrl, totalJld);
    for (const ja of art.authors) {
      const cleaned = cleanCached(ja.name, null);
      const names = cleaned.names.length > 0 ? cleaned.names : [ja.name.trim()];
      const groupSize = Math.max(art.authors.length, names.length);
      for (const nm of names) {
        if (!isPlausibleAuthorName(nm, true, bestTitleBag)) continue;
        const key = normalizeAuthorKey(nm);
        if (!key) continue;
        const qual = displayNameQuality(nm, false);
        let acc = accums.get(key);
        if (!acc) {
          acc = makeAccum(nm, key, qual, isOrgLikeName(nm) || ja.entityType === "Organization");
          accums.set(key, acc);
        } else if (qual > acc.nameQuality) {
          acc.name = nm;
          acc.nameQuality = qual;
        }
        acc.seenInMeta = true;
        if (art.inHead) { acc.inJsonldHead = true; acc.metaInHead = true; }
        else acc.inJsonldBody = true;
        if (ja.entityType === "Person") acc.jsonldIsPerson = true;
        else if (ja.entityType === "Organization") { acc.jsonldIsOrg = true; acc.isOrgLike = true; }
        if (ja.url) acc.jsonldHasUrl = true;
        if (matchesPage) acc.jsonldArticleMatchesPage = true;
        if (groupSize > acc.maxGroupSize) acc.maxGroupSize = groupSize;
      }
    }
  }

  for (const ma of meta.metaAuthors) {
    if (ma.isUrl) continue;
    const cleaned = cleanCached(ma.value, null);
    const names = cleaned.names.length > 0 ? cleaned.names : [ma.value.trim()];
    const groupSize = names.length;
    const srcKey = ma.sourceKey.toLowerCase();
    for (const nm of names) {
      if (!isPlausibleAuthorName(nm, true, bestTitleBag)) continue;
      const key = normalizeAuthorKey(nm);
      if (!key) continue;
      const qual = displayNameQuality(nm, false);
      let acc = accums.get(key);
      if (!acc) {
        acc = makeAccum(nm, key, qual, isOrgLikeName(nm));
        accums.set(key, acc);
      } else if (qual > acc.nameQuality) {
        acc.name = nm;
        acc.nameQuality = qual;
      }
      acc.seenInMeta = true;
      if (ma.inHead) acc.metaInHead = true;
      if (srcKey === "article:author") acc.inArticleAuthor = true;
      else if (srcKey.startsWith("twitter:data")) acc.inTwitterData = true;
      else acc.inMetaAuthor = true;
      if (groupSize > acc.maxGroupSize) acc.maxGroupSize = groupSize;
    }
  }

  // 4. Cap & sort
  let items = Array.from(accums.values());
  if (items.length > MAX_AUTHOR_CANDIDATES) {
    const prio = (a) => {
      let tier = 0;
      if (a.seenInMeta || a.hasRelAuthor || a.hasItempropAuthor || a.hasAuthorClassOrId ||
          a.hasBylineClassOrId || a.hasAuthorHref || a.hadByPrefix || a.inAddressOrDl) tier = 2;
      else if (a.hasMetaClassOrId || a.hasSocialProfileHref || a.hadRoleSuffix || a.inAvatarOrBioBlock || a.inButton) tier = 1;
      const wc = a.name.split(/\s+/).length;
      const nameBonus = wc >= 2 && wc <= 3 && isTitlecaseName(a.name) ? 1.5 : 0;
      const distBonus = 1.0 / (1.0 + (a.minDistTitle !== null ? a.minDistTitle : 40));
      const dateBonus = 0.8 / (1.0 + (a.minDistDate !== null ? a.minDistDate : 20));
      const negPen = a.inNav || a.inRepeatedCard || a.inRelated ? -2.0 : 0;
      return [tier, nameBonus + distBonus + dateBonus + negPen - 0.5 * a.minRelPos];
    };
    for (const a of items) a.priority = prio(a);
    items.sort((a, b) => {
      const pa = a.priority;
      const pb = b.priority;
      return pb[0] - pa[0] || pb[1] - pa[1];
    });
    items = items.slice(0, MAX_AUTHOR_CANDIDATES);
  }
  items.sort((a, b) => {
    const va = a.seenVisible ? 0 : 1;
    const vb = b.seenVisible ? 0 : 1;
    if (va !== vb) return va - vb;
    if (a.minRelPos !== b.minRelPos) return a.minRelPos - b.minRelPos;
    return a.normKey < b.normKey ? -1 : a.normKey > b.normKey ? 1 : 0;
  });

  const numCands = items.length;
  if (numCands === 0) {
    return {
      candidates: [], features: new Float32Array(0),
      nameTokens: new Int32Array(0), contextTokens: new Int32Array(0), pageContext: ctxPage,
    };
  }

  const hasStrongVisibleAuthor = items.some(
    (a) => a.seenVisible && !a.isHidden && !a.inNav && !a.inRelated && !a.inRepeatedCard && (
      a.hasRelAuthor || a.hasItempropAuthor || a.hasAuthorClassOrId || a.hasBylineClassOrId ||
      a.hasAuthorHref || a.hadByPrefix || a.inAddressOrDl
    )
  );
  const strongAuthorBlocks = new Set();
  for (const a of items) {
    if (a.seenVisible && !a.isHidden && !a.inNav && !a.inRelated && (
      a.hasRelAuthor || a.hasItempropAuthor || a.hasAuthorClassOrId || a.hasBylineClassOrId ||
      a.hadByPrefix || a.inAddressOrDl || (a.seenInMeta && a.maxGroupSize >= 2)
    )) {
      for (const bi of a.blockIndices) strongAuthorBlocks.add(bi);
    }
  }

  const cleanWordLists = items.map((a) =>
    a.name.split(/\s+/).map((w) => w.replace(/^[.,:;()[\]"']+|[.,:;()[\]"']+$/g, "").toLowerCase()).filter(Boolean)
  );

  const feats = new Float32Array(numCands * AUTHOR_FEATURE_DIM);
  const candidates = new Array(numCands);
  const logNumCands = Math.log1p(numCands);

  for (let i = 0; i < numCands; i += 1) {
    const a = items[i];
    candidates[i] = {
      name: a.name,
      normKey: a.normKey,
      blockIndices: [...a.blockIndices].sort((x, y) => x - y),
      seenVisible: a.seenVisible,
      seenInMeta: a.seenInMeta,
    };
    const words = a.name.split(/\s+/).filter(Boolean);
    const wc = words.length;
    const cc = a.name.length;
    const off = i * AUTHOR_FEATURE_DIM;

    feats.set([
      /* 0 */ a.seenVisible ? 1 : 0,
      /* 1 */ Math.log1p(a.visibleSightings),
      /* 2 */ a.hasRelAuthor ? 1 : 0,
      /* 3 */ a.hasItempropAuthor ? 1 : 0,
      /* 4 */ a.hasAuthorClassOrId ? 1 : 0,
      /* 5 */ a.hasBylineClassOrId ? 1 : 0,
      /* 6 */ a.hasMetaClassOrId ? 1 : 0,
      /* 7 */ a.hasAuthorHref ? 1 : 0,
      /* 8 */ a.hasSocialProfileHref ? 1 : 0,
      /* 9 */ a.inLink ? 1 : 0,
      /* 10 */ a.inAddressOrDl ? 1 : 0,
      /* 11 */ a.inButton ? 1 : 0,
      /* 12 */ a.inHeadingTag ? 1 : 0,
      /* 13 */ a.inAvatarOrBioBlock ? 1 : 0,

      /* 14 */ a.inJsonldHead ? 1 : 0,
      /* 15 */ a.inJsonldBody ? 1 : 0,
      /* 16 */ a.jsonldIsPerson ? 1 : 0,
      /* 17 */ a.jsonldIsOrg ? 1 : 0,
      /* 18 */ a.jsonldHasUrl ? 1 : 0,
      /* 19 */ a.jsonldArticleMatchesPage ? 1 : 0,
      /* 20 */ a.inMetaAuthor ? 1 : 0,
      /* 21 */ a.inArticleAuthor ? 1 : 0,
      /* 22 */ a.inTwitterData ? 1 : 0,
      /* 23 */ a.metaInHead ? 1 : 0,

      /* 24 */ a.seenVisible && a.seenInMeta ? 1 : 0,
      /* 25 */ hasStrongVisibleAuthor ? 1 : 0,
      /* 26 */ !a.seenVisible && hasStrongVisibleAuthor ? 1 : 0,
      /* 27 */ matchesSiteBrand(a.name, meta.ogSiteName, effUrl) ? 1 : 0,
      /* 28 */ bestTitleBag ? tokenF1Bag(a.name, bestTitleBag) : 0,

      /* 29 */ a.inArticle ? 1 : 0,
      /* 30 */ a.inMain ? 1 : 0,
      /* 31 */ a.inHeader ? 1 : 0,
      /* 32 */ a.inFooter ? 1 : 0,
      /* 33 */ a.inAside ? 1 : 0,
      /* 34 */ a.inNav ? 1 : 0,
      /* 35 */ a.inRelated ? 1 : 0,
      /* 36 */ a.inComment ? 1 : 0,
      /* 37 */ a.inRepeatedCard ? 1 : 0,
      /* 38 */ a.seenVisible && a.isHidden ? 1 : 0,

      /* 39 */ a.seenVisible ? a.minRelPos : 1.0,
      /* 40 */ a.minDistTitle !== null ? Math.min(a.minDistTitle, 50) / 50.0 : 1.0,
      /* 41 */ a.beforeTitle ? 1 : 0,
      /* 42 */ a.minDistDate !== null ? Math.min(a.minDistDate, 30) / 30.0 : 1.0,
      /* 43 */ a.beforeMainProse ? 1 : 0,
      /* 44 */ a.afterMainProse ? 1 : 0,
      /* 45 */ a.nearProseEnd ? 1 : 0,

      /* 46 */ a.hadByPrefix ? 1 : 0,
      /* 47 */ a.hadRoleSuffix ? 1 : 0,
      /* 48 */ a.hadEmbeddedDate ? 1 : 0,
      /* 49 */ a.hadReadingTime ? 1 : 0,
      /* 50 */ a.hadHandle ? 1 : 0,
      /* 51 */ a.hadSecondaryCredit ? 1 : 0,
      /* 52 */ a.isOrgLike ? 1 : 0,
    ], off);

    let hasNonAsciiLetter = false;
    for (const ch of a.name) {
      if (ch.charCodeAt(0) > 127 && LETTER_RE.test(ch)) { hasNonAsciiLetter = true; break; }
    }
    feats.set([
      /* 53 */ Math.min(wc, 8) / 8.0,
      /* 54 */ Math.min(cc, 60) / 60.0,
      /* 55 */ wc >= 2 && wc <= 3 ? 1 : 0,
      /* 56 */ wc === 1 ? 1 : 0,
      /* 57 */ isTitlecaseName(a.name) ? 1 : 0,
      /* 58 */ DIGIT_CHAR_RE.test(a.name) ? 1 : 0,
      /* 59 */ hasNonAsciiLetter ? 1 : 0,
      /* 60 */ Math.log1p(a.maxGroupSize),
      /* 61 */ logNumCands,
      /* 62 */ a.seenVisible ? a.minProseDelta : 1.0,
      /* 63 */ a.isPureSecondaryRoleCard ? 1 : 0,
      /* 64 */ UI_CTA_NAME_RE.test(a.name) ? 1 : 0,
      /* 65 */ a.seenVisible && a.blockIndices.some((bi) => strongAuthorBlocks.has(bi)) ? 1 : 0,
      /* 66 */ a.isCategoryOrTagHref ? 1 : 0,
      /* 67 */ a.hasExplicitAuthorLabel ? 1 : 0,
    ], off + 53);

    const cw = cleanWordLists[i];
    feats[off + 68] = cw.length > 0 && !a.isOrgLike && cw.every((w) => PURE_ROLE_DEPT_WORDS.has(w)) ? 1 : 0;

    let hasLongerSame = false;
    if (cw.length >= 1 && cw.length <= 2 && cw[0].length >= 3) {
      const w0 = cw[0];
      const w1 = cw.length === 2 ? cw[1] : "";
      for (let j = 0; j < numCands; j += 1) {
        if (j === i) continue;
        const ow = cleanWordLists[j];
        if (ow.length >= 2 && ow.length >= cw.length) {
          if (cw.length === 1 && (ow[0] === w0 || ow[0].startsWith(w0))) { hasLongerSame = true; break; }
          if (cw.length === 2 && w1.length === 1 && ow[0] === w0 && ow[1].length > 1 && ow[1].startsWith(w1)) {
            hasLongerSame = true;
            break;
          }
        }
      }
    }
    feats[off + 69] = hasLongerSame ? 1 : 0;

  }

  const nameTokens = null;
  const contextTokens = null;

  return { candidates, features: feats, nameTokens, contextTokens, pageContext: ctxPage };
}

export function attachStage1AuthorFeatures(
  baseFeatures,
  candidates,
  bodyProbs,
  predTitleText,
  predTitleBlockIdx,
  predDateBlockIndices = [],
  bodyThresh = 0.5
) {
  const numCands = candidates.length;
  const outDim = AUTHOR_FEATURE_DIM + AUTHOR_STAGE1_EXTRA_DIM;
  if (numCands === 0) return new Float32Array(0);

  const numB = bodyProbs.length;
  const kept = [];
  for (let i = 0; i < numB; i += 1) {
    if (bodyProbs[i] >= bodyThresh) kept.push(i);
  }
  if (kept.length === 0 && numB > 0) {
    let bestI = 0;
    for (let i = 1; i < numB; i += 1) {
      if (bodyProbs[i] > bodyProbs[bestI]) bestI = i;
    }
    kept.push(bestI);
  }
  const firstBody = kept.length > 0 ? kept[0] : -1;
  const lastBody = kept.length > 0 ? kept[kept.length - 1] : -1;
  const dateBlkSet = new Set();
  for (const d of predDateBlockIndices) {
    if (d >= 0 && d < numB) dateBlkSet.add(d);
  }
  const normTitle = predTitleText ? ` ${alnumTokens(predTitleText).join(" ")} ` : "";

  const out = new Float32Array(numCands * outDim);
  for (let i = 0; i < numCands; i += 1) {
    const bOff = i * AUTHOR_FEATURE_DIM;
    const oOff = i * outDim;
    for (let d = 0; d < AUTHOR_FEATURE_DIM; d += 1) out[oOff + d] = baseFeatures[bOff + d];
    const ex = oOff + AUTHOR_FEATURE_DIM;

    const cand = candidates[i];
    const validBlks = cand.blockIndices.filter((bi) => bi >= 0 && bi < numB);
    // Float32Array is zero-initialized; absent distances default to one.
    out[ex + 3] = out[ex + 4] = out[ex + 5] = out[ex + 8] = 1;
    if (validBlks.length > 0) {
      let maxP = -Infinity;
      let minP = Infinity;
      for (const bi of validBlks) {
        const p = bodyProbs[bi];
        if (p > maxP) maxP = p;
        if (p < minP) minP = p;
      }
      out[ex + 0] = maxP;
      out[ex + 1] = minP;
      out[ex + 2] = minP >= bodyThresh ? 1 : 0;
      if (predTitleBlockIdx !== null) {
        let minDt = Infinity;
        for (const bi of validBlks) {
          const dt = Math.abs(bi - predTitleBlockIdx);
          if (dt < minDt) minDt = dt;
        }
        out[ex + 3] = Math.min(minDt, 40) / 40.0;
      }
      if (firstBody >= 0) {
        let bestDs = validBlks[0];
        let bestDe = validBlks[0];
        for (const bi of validBlks) {
          if (Math.abs(bi - firstBody) < Math.abs(bestDs - firstBody)) bestDs = bi;
          if (Math.abs(bi - lastBody) < Math.abs(bestDe - lastBody)) bestDe = bi;
        }
        out[ex + 4] = Math.max(-1.0, Math.min(1.0, (bestDs - firstBody) / 20.0));
        out[ex + 5] = Math.max(-1.0, Math.min(1.0, (bestDe - lastBody) / 20.0));
        out[ex + 6] = predTitleBlockIdx !== null && validBlks.some((bi) => predTitleBlockIdx < bi && bi < firstBody) ? 1 : 0;
      }
      if (dateBlkSet.size > 0) {
        let minDd = Infinity;
        let shares = false;
        for (const bi of validBlks) {
          if (dateBlkSet.has(bi)) shares = true;
          for (const d of dateBlkSet) {
            const dd = Math.abs(bi - d);
            if (dd < minDd) minDd = dd;
          }
        }
        out[ex + 8] = Math.min(minDd, 30) / 30.0;
        out[ex + 9] = shares ? 1 : 0;
      }
    }
    out[ex + 7] = normTitle && cand.normKey && cand.normKey.length >= 4 && normTitle.includes(` ${cand.normKey} `) ? 1 : 0;
  }
  return out;
}
