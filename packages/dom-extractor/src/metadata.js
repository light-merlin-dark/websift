/**
 * Structured page metadata extraction (<title>, OG, Twitter cards, <meta>,
 * and full <head>+<body> JSON-LD with @graph/@id resolution).
 * Mirrors `eng_universe/extraction/v2/metadata.py`.
 */

import { decodeHTML } from "entitiesDirect";

const WS_RE = /\s+/g;
const URL_PREFIX_RE = /^(?:https?:\/\/|\/\/|\/)/i;
const HTML_COMMENT_WRAP_RE = /^\s*<!--\s*([\s\S]*?)\s*-->\s*$/;
const CDATA_WRAP_RE = /^\s*<!\[CDATA\[\s*([\s\S]*?)\s*\]\]>\s*$/;
const TRAILING_COMMA_RE = /,\s*([}\]])/g;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

const ARTICLE_TYPES = new Set([
  "Article", "BlogPosting", "NewsArticle", "TechArticle", "SocialMediaPosting",
  "ScholarlyArticle", "Report", "OpinionNewsArticle", "AnalysisNewsArticle",
  "AdvertiserContentArticle", "SatiricalArticle", "AskPublicNewsArticle",
  "BackgroundNewsArticle", "ReportageNewsArticle", "ReviewNewsArticle",
  "LiveBlogPosting", "DiscussionForumPosting", "Posting",
]);
const WEBPAGE_TYPES = new Set(["WebPage", "ItemPage", "CollectionPage"]);
const ORG_TYPES = new Set([
  "Organization", "NewsMediaOrganization", "Corporation", "EducationalOrganization",
  "GovernmentOrganization", "LocalBusiness", "Brand", "NGO", "PerformingGroup", "Project",
]);
const META_AUTHOR_KEYS = new Set([
  "author", "authors", "article:author", "dc.creator", "dcterms.creator",
  "parsely-author", "sailthru.author", "citation_author", "creator",
]);
const TWITTER_LABEL_RE = /^twitter:label(\d+)$/i;
const TWITTER_DATA_RE = /^twitter:data(\d+)$/i;
const TWITTER_AUTHOR_LABEL_RE = /^(?:written\s+by|authors?|by)\s*:?$/i;

const META_PUBLISHED_DATE_KEYS = new Set([
  "article:published_time", "article:published", "og:published_time", "datepublished",
  "publishdate", "publish_date", "pubdate", "firstpublishedtime", "dc.date", "dc.date.issued",
  "dcterms.created", "dcterms.issued", "datecreated", "published_at",
  "parsely-pub-date", "sailthru.date", "citation_publication_date", "citation_online_date",
]);
const META_MODIFIED_DATE_KEYS = new Set([
  "article:modified_time", "article:modified", "datemodified", "og:updated_time",
  "og:modified_time", "last-modified", "lastmodifiedtime", "dcterms.modified", "revised",
]);

const STRONG_SEP_RE = /\s+(?:\||::|»|·|•)\s+/g;
const DASH_SEP_RE = /\s+(?:—|–|-)\s+/g;
const ANY_SEP_RE = /\s+(?:\||::|»|·|•|—|–|-)\s+/g;
const CJK_UNDERSCORE_SEP_RE = /(?<=\p{Script=Han})_(?=\p{Script=Han})/gu;
const SITE_INDICATOR_RE =
  /\b(?:blog|engineering|developers?|tech(?:nical|nology)?|talks?|labs?|news|journal|insights|docs|documentation|magazine|press|dev|io)\b|\.(?:com|dev|io|org|net|ai|co)\b/i;
const NOT_SITE_SUBTITLE_RE =
  /^(?:part\s+\d+|chapter\s+\d+|episode\s+\d+|vol\.?\s*\d+|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|q[1-4]\s+\d{4}|20\d{2}|19\d{2}|overview|introduction|intro|summary|conclusion|faq|guide|tutorial|update|updates|release\s+notes?|a\s+deep\s+dive|deep\s+dive|an\s+introduction|what'?s\s+new)\b/i;
const BRAND_NOISE_WORDS = new Set(["the", "blog", "engineering", "tech", "technical", "official"]);

function cleanText(val) {
  if (!val) return null;
  const s = decodeHTML(String(val)).replace(WS_RE, " ").trim();
  return s || null;
}

function normCompare(val) {
  return val.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function matchesSiteName(seg, siteName) {
  const sn = normCompare(seg);
  const sit = normCompare(siteName);
  if (!sn || !sit) return false;
  if (sn === sit) return true;
  const sc = sn.split(" ").filter((w) => !BRAND_NOISE_WORDS.has(w)).join(" ");
  const stc = sit.split(" ").filter((w) => !BRAND_NOISE_WORDS.has(w)).join(" ");
  if (sc && stc && sc === stc) return true;
  if (sn.split(" ").length <= 5) {
    if (` ${sn} `.includes(` ${sit} `) || ` ${sit} `.includes(` ${sn} `)) return true;
  }
  return false;
}

function looksLikeBrandToken(segment) {
  const seg = segment.trim();
  if (!seg || seg.length > 35 || NOT_SITE_SUBTITLE_RE.test(seg)) return false;
  if (SITE_INDICATOR_RE.test(seg)) return true;
  const words = seg.split(/\s+/);
  if (words.length >= 1 && words.length <= 2) {
    if (words.every((w) => /[A-Z0-9]/.test(w[0]) && !w.endsWith("?") && !w.endsWith("."))) {
      return true;
    }
  }
  return false;
}

export function stripSiteName(title, siteName = null) {
  const cleaned = (title || "").replace(WS_RE, " ").trim();
  if (!cleaned) return cleaned;

  if (siteName) {
    const sc = siteName.replace(WS_RE, " ").trim();
    if (sc) {
      const matches = Array.from(cleaned.matchAll(ANY_SEP_RE));
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        const left = cleaned.slice(0, last.index).trim();
        const right = cleaned.slice(last.index + last[0].length).trim();
        if (left && right && matchesSiteName(right, sc) && left.length >= 2) return left;
        const first = matches[0];
        const prefix = cleaned.slice(0, first.index).trim();
        const rest = cleaned.slice(first.index + first[0].length).trim();
        if (prefix && rest && matchesSiteName(prefix, sc) && rest.length >= prefix.length && rest.split(/\s+/).length >= 2) {
          return rest;
        }
      }
    }
  }

  const strongMatches = Array.from(cleaned.matchAll(STRONG_SEP_RE));
  if (strongMatches.length > 0) {
    const last = strongMatches[strongMatches.length - 1];
    const left = cleaned.slice(0, last.index).trim();
    const right = cleaned.slice(last.index + last[0].length).trim();
    if (
      left && right && !NOT_SITE_SUBTITLE_RE.test(right) &&
      right.length <= 45 && right.split(/\s+/).length <= 5 &&
      (left.split(/\s+/).length >= 2 || left.length >= 12)
    ) {
      return left;
    }
    const first = strongMatches[0];
    const prefix = cleaned.slice(0, first.index).trim();
    const rest = cleaned.slice(first.index + first[0].length).trim();
    if (
      prefix && rest && !NOT_SITE_SUBTITLE_RE.test(prefix) &&
      prefix.length <= 25 && prefix.split(/\s+/).length <= 3 &&
      rest.split(/\s+/).length >= 4 && !/[?!:]$/.test(prefix) &&
      (SITE_INDICATOR_RE.test(prefix) || prefix.length * 2 <= rest.length)
    ) {
      return rest;
    }
  }

  const dashMatches = Array.from(cleaned.matchAll(DASH_SEP_RE));
  if (dashMatches.length > 0) {
    const last = dashMatches[dashMatches.length - 1];
    const left = cleaned.slice(0, last.index).trim();
    const right = cleaned.slice(last.index + last[0].length).trim();
    if (left && right && left.split(/\s+/).length >= 3 && looksLikeBrandToken(right)) {
      return left;
    }
  }
  const cjkParts = cleaned.split(CJK_UNDERSCORE_SEP_RE);
  if (cjkParts.length >= 2) {
    const first = cjkParts[0].trim();
    const tail = cjkParts.slice(1).map((p) => p.trim());
    if (first.length >= 6 && tail.every((p) => p.length > 0 && p.length <= 16)) {
      return first;
    }
  }
  return cleaned;
}

function escapeRawControlsInJsonStrings(text) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
      } else if (ch === "\\") {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else if (ch.charCodeAt(0) < 0x20) {
        out += " ";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

function parseJsonRelaxed(raw) {
  let text = (raw || "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  try { return JSON.parse(escapeRawControlsInJsonStrings(text)); } catch {}
  let cleaned = text;
  const mc = HTML_COMMENT_WRAP_RE.exec(cleaned);
  if (mc) cleaned = mc[1];
  const mcd = CDATA_WRAP_RE.exec(cleaned);
  if (mcd) cleaned = mcd[1];
  cleaned = escapeRawControlsInJsonStrings(cleaned).replace(CONTROL_CHAR_RE, " ").replace(TRAILING_COMMA_RE, "$1");
  try { return JSON.parse(cleaned); } catch {}
  if (cleaned.includes("&quot;") || cleaned.includes("&#34;")) {
    try { return JSON.parse(escapeRawControlsInJsonStrings(decodeHTML(cleaned))); } catch {}
  }
  return null;
}

function isInHead(node, bodyId) {
  for (const anc of node.ancestors()) {
    if (anc.tag === "head") return true;
    if (anc.tag === "body") return false;
  }
  return bodyId !== null && node.nodeId < bodyId;
}

function normalizeTypes(rawType) {
  if (typeof rawType === "string") {
    let t = rawType.trim();
    if (t.includes("/")) t = t.slice(t.lastIndexOf("/") + 1);
    return t ? [t] : [];
  }
  if (Array.isArray(rawType)) {
    const out = [];
    for (const item of rawType) {
      if (typeof item === "string") {
        let t = item.trim();
        if (t.includes("/")) t = t.slice(t.lastIndexOf("/") + 1);
        if (t && !out.includes(t)) out.push(t);
      }
    }
    return out;
  }
  return [];
}

function indexIds(obj, idIndex, depth = 0) {
  if (depth > 25 || !obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (const item of obj) indexIds(item, idIndex, depth + 1);
    return;
  }
  const rawId = obj["@id"];
  if (typeof rawId === "string" && rawId.trim()) {
    const k = rawId.trim();
    if (!idIndex.has(k)) {
      idIndex.set(k, { ...obj });
    } else {
      const ex = idIndex.get(k);
      for (const [fk, fv] of Object.entries(obj)) {
        if (!(fk in ex) || ((ex[fk] == null || ex[fk] === "" || (Array.isArray(ex[fk]) && ex[fk].length === 0)) && fv != null && fv !== "")) {
          ex[fk] = fv;
        } else if (fk === "@type" && !ex["@type"] && fv) {
          ex[fk] = fv;
        }
      }
    }
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") indexIds(v, idIndex, depth + 1);
  }
}

function resolveEntity(obj, idIndex, seen = new Set()) {
  const rawId = obj["@id"];
  if (typeof rawId !== "string" || !rawId.trim()) return obj;
  const k = rawId.trim();
  const target = idIndex.get(k);
  if (!target || target === obj || seen.has(k)) return obj;
  seen.add(k);
  const merged = { ...target, ...obj };
  for (const [fk, fv] of Object.entries(target)) {
    if (merged[fk] == null || merged[fk] === "" || (Array.isArray(merged[fk]) && merged[fk].length === 0)) {
      merged[fk] = fv;
    }
  }
  return merged;
}

function extractFirstStr(val) {
  if (typeof val === "string") return cleanText(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      const s = extractFirstStr(item);
      if (s) return s;
    }
  } else if (val && typeof val === "object") {
    return extractFirstStr(val["@value"] ?? val.name ?? val.text);
  }
  return null;
}

function extractUrlStr(val) {
  if (typeof val === "string") {
    const s = val.trim();
    return s || null;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const s = extractUrlStr(item);
      if (s) return s;
    }
  } else if (val && typeof val === "object") {
    return extractUrlStr(val.url ?? val["@id"]);
  }
  return null;
}

function extractAuthors(raw, idIndex, depth = 0) {
  if (depth > 8 || raw == null) return [];
  if (typeof raw === "string") {
    const nm = cleanText(raw);
    return nm ? [{ name: nm, entityType: "Unknown", url: null }] : [];
  }
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) out.push(...extractAuthors(item, idIndex, depth + 1));
    return out;
  }
  if (typeof raw !== "object") return [];
  const resolved = resolveEntity(raw, idIndex);
  const types = normalizeTypes(resolved["@type"]);
  let entityType = "Unknown";
  if (types.includes("Person")) entityType = "Person";
  else if (types.some((t) => ORG_TYPES.has(t))) entityType = "Organization";

  let url = extractUrlStr(resolved.url);
  if (!url && typeof resolved["@id"] === "string") {
    const cid = resolved["@id"].trim();
    if ((cid.startsWith("http://") || cid.startsWith("https://")) && !cid.includes("#")) url = cid;
  }

  const rawName = resolved.name;
  if (Array.isArray(rawName)) {
    const out = [];
    for (const item of rawName) {
      const nm = extractFirstStr(item);
      if (nm) out.push({ name: nm, entityType, url });
    }
    return out;
  }
  let name = extractFirstStr(rawName);
  if (!name) {
    const gn = extractFirstStr(resolved.givenName);
    const fn = extractFirstStr(resolved.familyName);
    if (gn || fn) name = [gn, fn].filter(Boolean).join(" ");
  }
  if (!name) name = extractFirstStr(resolved.alternateName);
  return name ? [{ name, entityType, url }] : [];
}

export function extractJsonLd(root) {
  const parsedBlocks = [];
  const idIndex = new Map();
  const body = root.find("body");
  const bodyId = body ? body.nodeId : null;

  for (const script of root.findAll("script")) {
    const t = (script.attrs.type || "").split(";", 1)[0].trim().toLowerCase();
    if (t !== "application/ld+json") continue;
    const rawText = script.children.filter((c) => typeof c === "string").join("");
    if (!rawText.trim()) continue;
    const data = parseJsonRelaxed(rawText);
    if (data == null) continue;
    const inH = isInHead(script, bodyId);
    parsedBlocks.push([inH, data]);
    indexIds(data, idIndex);
  }

  const articles = [];
  const walk = (obj, inH, depth = 0) => {
    if (depth > 25 || !obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, inH, depth + 1);
      return;
    }
    const types = normalizeTypes(obj["@type"]);
    const isArt = types.some((t) => ARTICLE_TYPES.has(t));
    const isWp = types.some((t) => WEBPAGE_TYPES.has(t));
    if (isArt || isWp) {
      const headline = extractFirstStr(obj.headline);
      const name = extractFirstStr(obj.name);
      const datePublished = extractFirstStr(obj.datePublished);
      const dateModified = extractFirstStr(obj.dateModified);
      const dateCreated = extractFirstStr(obj.dateCreated);
      let authors = extractAuthors(obj.author, idIndex);
      if (authors.length === 0 && obj.creator != null) authors = extractAuthors(obj.creator, idIndex);
      const seenA = new Set();
      authors = authors.filter((a) => {
        const k = `${a.name}\x00${a.entityType}\x00${a.url || ""}`;
        if (seenA.has(k)) return false;
        seenA.add(k);
        return true;
      });
      const url = extractUrlStr(obj.url) ?? extractUrlStr(obj.mainEntityOfPage);
      if (isArt || headline || datePublished || dateModified || dateCreated || authors.length > 0) {
        articles.push({
          types, inHead: inH, isArticleType: isArt, structuredBody: typeof obj.articleBody==="string" ? obj.articleBody:null,
          headline, name, url, authors, datePublished, dateModified, dateCreated,
        });
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === "author" || k === "creator" || k === "publisher" || k === "image" || k === "logo") continue;
      if (v && typeof v === "object") walk(v, inH, depth + 1);
    }
  };
  for (const [inH, data] of parsedBlocks) walk(data, inH);
  return articles;
}

export function extractMetadata(root) {
  const body = root.find("body");
  const bodyId = body ? body.nodeId : null;

  let headTitle = null;
  let fallbackTitle = null;
  for (const tn of root.findAll("title", new Set(["svg", "math"]))) {
    const t = cleanText(tn.rawText());
    if (!t) continue;
    if (isInHead(tn, bodyId)) {
      if (!headTitle) headTitle = t;
    } else if (!fallbackTitle) {
      fallbackTitle = t;
    }
  }
  const pageTitle = headTitle || fallbackTitle;

  let canonHead = null;
  let canonBody = null;
  for (const ln of root.findAll("link")) {
    const rels = (ln.attrs.rel || "").toLowerCase().split(/\s+/);
    if (rels.includes("canonical")) {
      const href = (ln.attrs.href || "").trim();
      if (href) {
        if (isInHead(ln, bodyId)) { if (!canonHead) canonHead = href; }
        else if (!canonBody) canonBody = href;
      }
    }
  }

  const ogHead = Object.create(null);
  const ogBody = Object.create(null);
  const twLabels = new Map();
  const twLabelsAny = new Map();
  const twDataOrder = [];
  const metaAuthors = [];
  const metaDates = [];

  for (const mn of root.findAll("meta")) {
    const content = cleanText(mn.attrs.content);
    if (!content) continue;
    const inH = isInHead(mn, bodyId);
    const keys = [];
    for (const a of ["name", "property", "itemprop", "http-equiv"]) {
      const k = (mn.attrs[a] || "").trim().toLowerCase();
      if (k && !keys.includes(k)) keys.push(k);
    }
    for (const key of keys) {
      if (key === "og:title" || key === "twitter:title" || key === "og:site_name" || key === "og:type" || key === "og:url") {
        const bkt = inH ? ogHead : ogBody;
        if (!(key in bkt)) bkt[key] = content;
      }
      if (META_AUTHOR_KEYS.has(key)) {
        metaAuthors.push({ sourceKey: key, value: content, isUrl: URL_PREFIX_RE.test(content), inHead: inH });
      }
      if (META_PUBLISHED_DATE_KEYS.has(key)) {
        metaDates.push({ sourceKey: key, rawValue: content, isModifiedOnly: false, inHead: inH });
      } else if (META_MODIFIED_DATE_KEYS.has(key)) {
        metaDates.push({ sourceKey: key, rawValue: content, isModifiedOnly: true, inHead: inH });
      }
      const ml = TWITTER_LABEL_RE.exec(key);
      if (ml) {
        twLabels.set(`${ml[1]}:${inH ? 1 : 0}`, content);
        if (!twLabelsAny.has(ml[1])) twLabelsAny.set(ml[1], content);
      } else {
        const md = TWITTER_DATA_RE.exec(key);
        if (md) twDataOrder.push([md[1], content, inH]);
      }
    }
  }

  const seenTw = new Set();
  for (const [idx, val, inH] of twDataOrder) {
    const lbl = twLabels.get(`${idx}:${inH ? 1 : 0}`) ?? twLabelsAny.get(idx);
    if (!lbl || !TWITTER_AUTHOR_LABEL_RE.test(lbl.trim())) continue;
    const dk = `${idx}\x00${val}`;
    if (seenTw.has(dk)) continue;
    seenTw.add(dk);
    metaAuthors.push({ sourceKey: `twitter:data${idx}`, value: val, isUrl: URL_PREFIX_RE.test(val), inHead: inH });
  }

  const pick = (k) => ogHead[k] ?? ogBody[k] ?? null;
  const ogSiteName = pick("og:site_name");
  return {
    pageTitle,
    pageTitleStripped: pageTitle ? stripSiteName(pageTitle, ogSiteName) : null,
    ogTitle: pick("og:title"),
    twitterTitle: pick("twitter:title"),
    ogSiteName,
    ogType: pick("og:type"),
    canonicalUrl: canonHead || canonBody,
    ogUrl: pick("og:url"),
    jsonldArticles: extractJsonLd(root),
    metaAuthors,
    metaDates,
  };
}
