/**
 * Pure-JS author-text parsing, cleaning, and normalization for v2 extraction.
 * Faithful 100%-parity port of `eng_universe/extraction/v2/author_text.py`.
 *
 * Given raw visible author byline text (optionally accompanied by ordered child DOM
 * text segments), this module strips prefixes, job titles/affiliations, embedded
 * dates, reading times, social handles, avatar initials, bios, and secondary
 * credits (reviewers, editors, acknowledgments) to recover clean individual author
 * names alongside candidate-level metadata flags.
 */

// ---------------------------------------------------------------------------
// Python-compatibility string & regex helpers
// ---------------------------------------------------------------------------

const _stickyCache = new WeakMap();
const _globalCache = new WeakMap();
const _fullCache = new WeakMap();

/** Equivalent to Python `pattern.match(str)` (anchored at index 0). */
function reMatch(re, str) {
  let sticky = _stickyCache.get(re);
  if (!sticky) {
    sticky = new RegExp(re.source, re.flags.replace(/[gy]/g, "") + "y");
    _stickyCache.set(re, sticky);
  }
  sticky.lastIndex = 0;
  return sticky.exec(str);
}

/** Equivalent to Python `pattern.fullmatch(str)`. */
function reFullmatch(re, str) {
  let full = _fullCache.get(re);
  if (!full) {
    full = new RegExp(`^(?:${re.source})$`, re.flags.replace(/[gym]/g, ""));
    _fullCache.set(re, full);
  }
  return full.exec(str);
}

function toGlobal(re) {
  let g = _globalCache.get(re);
  if (!g) {
    g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    _globalCache.set(re, g);
  }
  g.lastIndex = 0;
  return g;
}

/** Equivalent to Python `pattern.sub(repl, str)`. */
function reSub(re, repl, str) {
  return str.replace(toGlobal(re), repl);
}

/** Equivalent to Python `list(pattern.finditer(str))`. */
function reFinditer(re, str) {
  return Array.from(str.matchAll(toGlobal(re)));
}

/** Equivalent to Python `str.split()` (no args). */
function pySplitWS(s) {
  const t = s.trim();
  return t ? t.split(/\s+/) : [];
}

/** Equivalent to Python `" ".join(s.split())`. */
function pyCollapseWS(s) {
  return pySplitWS(s).join(" ");
}

/** Equivalent to Python `str.splitlines()`. */
const PY_LINE_BREAK_RE = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
const PY_LINE_BREAK_END_RE = /(?:\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029])$/;

function pySplitlines(s) {
  if (!s) return [];
  const lines = s.split(PY_LINE_BREAK_RE);
  if (lines.length > 0 && lines[lines.length - 1] === "" && PY_LINE_BREAK_END_RE.test(s)) {
    lines.pop();
  }
  return lines;
}

function pyLstrip(s, chars) {
  let i = 0;
  while (i < s.length && chars.includes(s[i])) i += 1;
  return s.slice(i);
}

function pyRstrip(s, chars) {
  let j = s.length;
  while (j > 0 && chars.includes(s[j - 1])) j -= 1;
  return s.slice(0, j);
}

function pyStrip(s, chars) {
  return pyRstrip(pyLstrip(s, chars), chars);
}

function pyCountChar(s, ch) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === ch) n += 1;
  }
  return n;
}

/** Unicode casefold matching Python `str.casefold()` for common Latin/Greek cases. */
function pyCasefold(s) {
  return s
    .replace(/ß|ẞ/g, "ss")
    .replace(/ς/g, "σ")
    .replace(/ſ/g, "s")
    .replace(/µ/g, "μ")
    .toLowerCase();
}

function isLowerChar(ch) {
  return Boolean(ch) && /\p{Ll}/u.test(ch);
}

function isUpperChar(ch) {
  return Boolean(ch) && /\p{Lu}/u.test(ch);
}

function isUpperStr(s) {
  return Boolean(s) && /\p{Lu}/u.test(s) && !/[\p{Ll}\p{Lt}]/u.test(s);
}

// ---------------------------------------------------------------------------
// Normalization & key helpers
// ---------------------------------------------------------------------------

const LATIN_TRANSLITERATIONS = Object.freeze({
  "æ": "ae",
  "Æ": "ae",
  "œ": "oe",
  "Œ": "oe",
  "ß": "ss",
  "ø": "o",
  "Ø": "o",
  "ł": "l",
  "Ł": "l",
  "đ": "d",
  "Đ": "d",
  "ð": "d",
  "Ð": "d",
  "þ": "th",
  "Þ": "th",
  "ı": "i",
  "İ": "i",
});

const ZERO_WIDTH_RE = /[\u200b\u200c\u200d\ufeff\u00ad]/;
const APOSTROPHE_VARIANTS_RE = /[’‘`´]/;
const DOUBLE_APOSTROPHE_RE = /'{2,}/;
const KEY_SEP_RE = /[^\p{L}\p{N}_]+/u;
const COMBINING_MARKS_RE = /\p{Mn}/gu;
const LATIN_SCRIPT_RE = /\p{Script=Latin}/u;

function foldLatinAccents(text) {
  let out = "";
  for (const ch of text) {
    const mapped = LATIN_TRANSLITERATIONS[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (ch.codePointAt(0) < 128) {
      out += ch;
      continue;
    }
    // Only decompose Latin characters so Hangul/CJK/etc. are untouched.
    if (LATIN_SCRIPT_RE.test(ch)) {
      out += ch.normalize("NFD").replace(COMBINING_MARKS_RE, "");
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Return a canonical comparison key for author deduplication & evaluation.
 */
export function normalizeAuthorKey(name, { foldAccents = true } = {}) {
  if (!name) return "";
  let value = String(name).normalize("NFKC");
  value = reSub(ZERO_WIDTH_RE, "", value);
  value = reSub(APOSTROPHE_VARIANTS_RE, "'", value);
  value = reSub(DOUBLE_APOSTROPHE_RE, "'", value);
  if (foldAccents) {
    value = foldLatinAccents(value);
  }
  value = pyCasefold(value);
  value = reSub(KEY_SEP_RE, " ", value);
  return pyCollapseWS(value);
}

// ---------------------------------------------------------------------------
// Organization / team detection
// ---------------------------------------------------------------------------

const ORG_KEYWORD_RE =
  /(?:(?:^|\s)blog\b|\b(?:team|teams|engineering|writers?|editors?|editorial|staff|community|developers?|working\s+group|group|committee|council|foundation|institute|lab|labs|research|inc\.?|ltd\.?|llc|corp\.?|corporation|company|org|organization|newsroom|press|podcast|show|studio|studios|collective|coalition|network|partners|ventures|systems|technologies|solutions|services|software|cloud|security|platform|platforms|support|devrel|relations|machines|robotics|dynamics|media|news|works|center|centre|university|department|division|office|ecosystem|workspace|frameworks?|standards|performance|assurance|operations|analytics|infrastructure|business|marketing|development|payments|reality|games|partnerships|hospitality|travel|commerce|credits|billing|academy|product\s+and\s+engineering|ai\s+engineer|pragmatic\s+engineer)\b)/i;

const CAMEL_BRAND_RE = /^[A-Z][a-z]+[A-Z][A-Za-z0-9]*$/;

const ORG_PHRASE_RE =
  /(?:^the\s+.+\s+(?:team|group|blog|engineer|engineers|lab|labs|staff)$|.+\s+for\s+developers$|.+\s*×\s*.+|^(?:engineering|editorial|staff|admin|anonymous|guest|colleagues)$)/i;

const CAMEL_SURNAME_PREFIXES = [
  "Mc",
  "Mac",
  "De",
  "Di",
  "Da",
  "La",
  "Le",
  "Lo",
  "Du",
  "Van",
  "Von",
  "Del",
  "Des",
  "Fitz",
  "Ben",
  "El",
  "Al",
  "St",
];

const TECH_CAMEL_SUFFIXES = new Set([
  "AI",
  "ML",
  "IO",
  "OS",
  "UI",
  "UX",
  "DB",
  "JS",
  "TS",
  "Rel",
  "Ops",
  "Hub",
  "Lab",
  "Labs",
  "Stack",
  "House",
  "Scale",
  "Force",
  "Safe",
  "Core",
  "Space",
  "Cloud",
  "Base",
  "Soft",
  "Tech",
  "Works",
  "Ware",
  "Net",
  "Web",
  "App",
  "Apps",
  "Kit",
  "Dev",
  "Sec",
  "QL",
  "Flow",
  "Torch",
  "Query",
  "Press",
  "Tube",
  "Pal",
  "Book",
  "Box",
]);

/**
 * Return true if a cleaned author name looks like an org, team, or publication.
 */
export function isOrgLikeName(name) {
  const cleaned = pyCollapseWS(String(name || ""));
  if (!cleaned) return false;
  if (ORG_PHRASE_RE.test(cleaned)) return true;
  if (ORG_KEYWORD_RE.test(cleaned)) return true;
  if (!cleaned.includes(" ") && CAMEL_BRAND_RE.test(cleaned)) {
    if (
      !CAMEL_SURNAME_PREFIXES.some(
        (prefix) => cleaned.startsWith(prefix) && cleaned.length > prefix.length + 1
      )
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Regex patterns for contamination, prefixes, roles, dates, handles, bios
// ---------------------------------------------------------------------------

const MONTH_NAMES =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|" +
  "Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";

const WEEKDAY_NAMES =
  "(?:Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|" +
  "Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\\.?,?\\s+";

const MONTH_DAY_YEAR =
  `(?:${WEEKDAY_NAMES})?` +
  `(?:${MONTH_NAMES})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})`;

const DAY_MONTH_YEAR =
  `(?:${WEEKDAY_NAMES})?` +
  `\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES})\\.?,?\\s+\\d{4}`;

const LABELED_MONTH_YEAR =
  `(?:Published|Updated|Posted|Last\\s+edited|Edited)(?:\\s+on)?\\s*:?\\s*` +
  `(?:${MONTH_NAMES})\\.?\\s+\\d{4}`;

const NUMERIC_DATE =
  "(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}" +
  "|\\d{1,2}/\\d{1,2}/\\d{2,4}(?:\\s+\\d{1,2}:\\d{2}(?:\\s*[AP]M)?)?)";

const FRENCH_DATE_BY_RE = /(?:^|\n)\s*le\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s+par\s+/i;

const GEO_REGION_PAT =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|" +
  "UK|USA|US|EU|UAE|" +
  "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|" +
  "Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|" +
  "Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New\\s+Hampshire|New\\s+Jersey|" +
  "New\\s+Mexico|New\\s+York|North\\s+Carolina|North\\s+Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|" +
  "Rhode\\s+Island|South\\s+Carolina|South\\s+Dakota|Tennessee|Texas|Utah|Vermont|Virginia|" +
  "Washington|West\\s+Virginia|Wisconsin|Wyoming|" +
  "United\\s+States|United\\s+Kingdom|England|Scotland|Canada|Germany|France|Spain|Italy|" +
  "Netherlands|Sweden|Switzerland|Australia|Japan|Singapore|India|Brazil|Israel|Ireland|Poland|China|South\\s+Korea";

const DATELINE_CITY_REGION_RE = new RegExp(
  `^\\s*[A-Z][A-Za-z.'-]+(?:\\s+[A-Z][A-Za-z.'-]+){0,2}\\s*,\\s*(?:${GEO_REGION_PAT})\\s*$`,
  "m"
);

const PRESS_DATELINE_RE = new RegExp(
  `(?:^|\\n)\\s*[A-Z][A-Za-z/,\\s]{1,35}(?:,\\s*|\\s+[–—-]\\s*)(?:${DAY_MONTH_YEAR}|${MONTH_DAY_YEAR})\\s*[—–-]\\s*`
);

const ON_DATE_IN_TAIL_RE = new RegExp(
  `\\s+on\\s+(?:${DAY_MONTH_YEAR}|${MONTH_DAY_YEAR}|${NUMERIC_DATE})[\\s\\n]+in\\s+[\\s\\S]*$`,
  "i"
);

const EMBEDDED_DATE_RE = new RegExp(
  `(?:[|•·—–-]\\s*)?` +
    `(?:(?:Published|Updated|Posted|Last\\s+edited|Edited|Date)(?:\\s+on)?\\s*:?\\s*|\\bon\\s+)?` +
    `(?:${MONTH_DAY_YEAR}|${DAY_MONTH_YEAR}|${NUMERIC_DATE})` +
    `(?:\\s*[|•·—–-])?`,
  "i"
);

const LABELED_MONTH_YEAR_RE = new RegExp(
  `(?:[|•·—–-]\\s*)?${LABELED_MONTH_YEAR}(?:\\s*[|•·—–-])?`,
  "i"
);

const READING_TIME_RE =
  /(?:[|•·—–-]\s*)?\b(?:an?|\d+)\s*(?:min(?:ute)?s?|hrs?|hours?)(?:\s+read(?:ing)?)?(?=\s*$|\s*[|•·,;\n]|\s+(?:Published|Updated|Posted|by\b))/i;

const READING_TIME_EXPLICIT_RE =
  /(?:[|•·—–-]\s*)?\b(?:an?|\d+)\s*(?:min(?:ute)?s?|hrs?|hours?)\s+read(?:ing)?\b/i;

const BRACKET_HANDLE_RE = /\[\s*@\s*[A-Za-z0-9_.-]+\s*\]/;
const BSKY_HANDLE_RE = /\bbsky:[A-Za-z0-9_.-]+\b/i;
const AT_HANDLE_RE = /(?:[·•|]\s*)?(?<![\p{L}\p{N}_.])@[A-Za-z0-9_][A-Za-z0-9_.-]*/u;

const SOCIAL_PAREN_RE =
  /\(\s*(?:(?:LinkedIn|Twitter|GitHub|Mastodon|Bluesky|Website|Blog|YouTube|Instagram|Threads|X)(?:\s*(?:,|\/|&|\band\b)\s*)?)+\s*\)/i;

const MARKDOWN_LINK_RE = /\[([^\[\]]+)\]\s*\(\s*https?:\/\/[^)\s]+\s*\)/;
const BARE_URL_RE = /https?:\/\/\S+|www\.\S+/i;

const SVELTE_COMMENT_RE = /\[(?:-?\d+|0\s+([^\]]+))\]/;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/;

const ABOUT_HEADING_INLINE_RE =
  /(?:^|\n)\s*(?:\/\s*)?About\s+the\s+author(?:\s*s)?\s*:?(?:\s*\/\s*About\s+the\s+author(?:\s*s)?\s*:?)*\s*(?=\n|$|[A-Z])/i;
const AUTHOR_NAME_SR_RE = /(?:^|\n|\s+)Author\s+Name\s+(?=[A-Z])/;
const LEADING_NAME_SR_RE = /(?:^|\n)\s*Name\s+(?=[A-Z][a-z]+(?:\s+[A-Z]))/;

const MISSING_SPACE_PREFIX_RE =
  /^((?:This\s+)?(?:blog\s+post|blog|article|post)\s+(?:was\s+)?(?:written|authored|co-authored)\s+by|(?:Authored|Written|Co-authored|Posted|Published|Presented|Created|Updated)\s+by|Authors?:|By:)(?=\p{L})/iu;
const MISSING_SPACE_BY_RE = /^(By|BY|by)(?=[A-Z][a-z])/;
const MISSING_SPACE_READTIME_RE = /(?<=\p{L})(\d+\s*(?:min(?:ute)?s?|hrs?|hours?)\b)/iu;
const MISSING_SPACE_COMMA_RE = /(?<=[^\s,]),(?=\p{L})/u;
const MISSING_SPACE_SEP_RE = /(?<=\S)([•·|])(?=\S)/;

const ROLE_CONCAT_STARTERS =
  "Engineering|Engineer|Software|Senior|Staff|Principal|Distinguished|" +
  "Member\\s+of|Office\\s+of|Director|Manager|Lead|Head\\s+of|Product|" +
  "Founder|Co-founder|CTO|CEO|CPO|CFO|COO|CIO|CISO|SVP|EVP|VP\\b|" +
  "Research|Technical|Developer|DevRel|Frontend|Backend|Full[- ]?Stack|" +
  "Systems|Hardware|Solutions|Architect|Designer|Marketing|Community|" +
  "Data|Machine|UX\\b|UI\\b|GTM\\b|Quant|Graphics|Security|" +
  "Cloud|Platform|Infrastructure|Operations|BizOps|Tech\\s+Editor|" +
  "Chief|Associate|Assistant|Fellow|Intern|Writer|Author|Scientist|" +
  "Analyst|Specialist|Consultant|Advisor|Partner|President|Vice|" +
  "Group\\s+Product|Global\\s+Payments|Regional|Program\\s+Manager|" +
  "Creative\\s+Technologist|Twilion|Contributor";

const MISSING_SPACE_ROLE_RE = new RegExp(`(?=(?:${ROLE_CONCAT_STARTERS})\\b)`);

const WIDE_SPACE_AUTHOR_SEP_RE = /(?<=\p{L}) {3,}(?=\p{L}[^\s]+\s+\p{L})/u;

const LEADING_BY_PREFIX_RES = [
  /^\/\/\s*By\s*:?\s*/i,
  /^[—–]\s+/,
  /^(?:This\s+)?(?:blog\s+post|blog|article|post)\s+(?:was\s+)?(?:written|authored|co-authored)\s+by\s*:?\s*/i,
  /^(?:This\s+)?(?:blog\s+post|blog|article|post)\s+contains\s+contributions\s+from\s*:?\s*/i,
  /^(?:Written|Authored|Co-authored|Posted|Published|Presented|Created|Updated|Contributed|Article|Blog\s+post|Blog|Post|Story|Essay|Guest\s+post|Reported|Interview)\s+by\s*:?\s*/i,
  /^Authors?\s*:\s*/i,
  /^By\s*:\s*/i,
  /^By\s+/i,
  /^par\s+/i,
  /^Contributors?\s*:?\s*(?=\n|[A-Z])/i,
];

const TEAM_COLON_INTRO_RE =
  /^(?:[A-Z][\p{L}\p{N}_'’.-]*(?:\s+[A-Za-z][\p{L}\p{N}_'’.-]*){0,5}\s+(?:team|group|lab|labs|org))\s*:\s*/iu;

const SECONDARY_CREDIT_CLAUSE_RES = [
  /(?:[.,;—–-]\s*|\s+)(?:with|and)\s+(?:special\s+)?thanks\s+to\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+)(?:Special\s+)?thanks(?:\s+go)?\s+to\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+)We(?:'re|\s+are)\s+(?:also\s+)?grateful\s+to\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+)with\s+(?:valuable\s+|additional\s+|significant\s+)?contributions?\s+from\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+)(?:with\s+)?help\s+from\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+)in\s+collaboration\s+with\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+|\n)Reviewed\s+by\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+|\n)(?:Tech(?:nical)?\s+)?(?:Edited|Fact[- ]checked|Proofread)\s+by\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+|\n)Co-authored\s+by\b[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+|\n)Leadership\s*:\s*[\s\S]*$/i,
  /(?:[.,;—–-]\s*|\s+|\n)Contributors?\s*:\s*[\s\S]*$/i,
];

const TRAILING_PROSE_SENTENCE_RE =
  /(?<=\.)\s+(?:This\s+(?:work|post|article|blog)|We\s+(?:also|'re|are)|Interested\s+candidates|Opinions\s+expressed|He\s+|She\s+|They\s+|Originally\s+from|I\s+build)[^\n]*/;

const TRAILING_RELATIVE_CLAUSE_RE =
  /,\s+who\s+(?:all\s+|also\s+|is\s+|are\s+|was\s+|were\s+|[a-z]+)[\s\S]*$/;

const TRAILING_APPOSITIVE_ROLE_RE =
  /,\s+(?:an?|the)\s+(?:member|researcher|lead|engineer|developer|scientist|manager|director|founder|co-founder|architect|writer|author|designer|product|head|staff|senior|principal|intern|fellow|advocate|specialist|vp|cto|ceo|cpo)\b[\s\S]*$/i;

const SECONDARY_ROLE_LINE_RE =
  /^(?:Tech(?:nical)?\s+Editor|Copy\s+Editor|Managing\s+Editor|Technical\s+Reviewer|Reviewer|Contributor)$/i;

const CREDENTIAL_SUFFIX_RE =
  /,\s*(?:Ph\.?D\.?|M\.?D\.?|M\.?Sc\.?|M\.?S\.?|B\.?Sc\.?|MBA|CFA|CISSP|PE|Esq\.?)\s*$/i;

const OVERFLOW_BADGE_RE =
  /(?:,?\s*(?:and\s+)?\d+\s+(?:other|others|more)\b|\s*\+\s*\d+\s*(?:more|others?)?\s*$|\s*\d+\+\s*$)/i;

const TRAILING_GUEST_RE = /\s+guest\s*$/;

const ROLE_KEYWORD_RE =
  /\b(?:engineer(?:ing)?|developer|devrel|advocate|architect|designer|researcher|scientist|manager|director|founder|co-founder|co-creator|creator|writer|author|editor|specialist|analyst|consultant|advisor|investor|technologist|blackbelt|intern|fellow|partner|partnerships|president|vp|svp|evp|cto|ceo|cpo|cfo|coo|cio|ciso|tlm|gtm|ux|ui|bizops|devops|sre|marketing|community|assurance|standards|performance|business|operations|infrastructure|platform|platforms|solutions|relations|communications|ecosystem|workspace|frameworks?|payments|hospitality|intelligence|management|analytics|security|cloud|trust|research|twilion|contributor|product|program|regional|global|quant|graphics|frontend|backend|fullstack|full-stack|systems|hardware|distinguished|principal|staff|senior|sr\.?|chief|head|lead|member|office|host|accelerator|startups?|astroparticle|physics|centre|center|institute|university|labs?|ltd\.?|inc\.?|llc|corp\.?|media|oath|verizon|confluent|google|stripe|shopify|anthropic|openai|brain\s+co|citadel|bain|metronome|notion|figma|skyscanner|perplexity|dagster|alpic|igalia|raspberry\s+pi|general\s+development|augmented\s+reality|arcore|latam|apac|emea|mcp\s+apps|core\s+ml|ai\s+apps|evil\s+martians|dev\s+propulsion|scalable\s+systems|developer\s+studio|cloud\s+conversational|smart\s+disputes|marketplaces|payouts|consumer\s+product)\b/i;

const ROLE_MODIFIER_PREFIX =
  "(?:(?:Senior|Sr\\.?|Staff|Principal|Distinguished|Associate|Lead|Junior|Chief|" +
  "Group|Global|Regional|Android|iOS|Web|Mobile|Cloud|Core|AI|ML|Data|" +
  "Software|Engineering|Design|Startup|Relations|Ecosystem|Operations|Community|" +
  "Graphics|Solutions|Systems|Hardware|Frontend|Backend|Platform|" +
  "Infrastructure|Security|Product|Program|Research|Technical|Developer|" +
  "Production|Front\\s+End|UX|UI|Quant|GTM|DevRel|Content|Editorial|Communications)\\s+){1,5}";

const INLINE_ROLE_START_RE = new RegExp(
  "\\b(?:" +
    "Member\\s+of\\s+Technical\\s+Staff|" +
    "Office\\s+of\\s+the\\s+CISO|" +
    "Head\\s+of\\b|" +
    "Director(?:\\s+of\\b|,|\\s+[A-Z]|$)|" +
    "Chief\\s+[A-Z]|" +
    "Vice\\s+President\\b|" +
    "Group\\s+Product\\b|" +
    `${ROLE_MODIFIER_PREFIX}(?:Engineer|Developer|Manager|Director|Lead|` +
    "Scientist|Designer|Writer|Author|Architect|Analyst|Specialist|" +
    "Advocate|Relations|Marketing|Solutions|Research|Assurance|Intern|" +
    "Associate|Coordinator|Evangelist|Fellow|Strategist|Editor)\\b|" +
    "Developer\\s+(?:Advocate|Relations|Marketing)\\b|" +
    "DevRel\\b|" +
    "Solutions\\s+Architect\\b|" +
    "Technical\\s+(?:Writer|Author|Solutions)\\b|" +
    "UX\\s+Research\\b|" +
    "Quant\\s+Research\\b|" +
    "GTM\\s+(?:Lead|Industries)\\b|" +
    "MCP\\s+Apps\\s+Co-creator\\b|" +
    "Generative\\s+AI\\b|" +
    "Creative\\s+Technologist\\b|" +
    "North\\s+America\\s+GDSC\\b|" +
    "Americas\\s+Program\\s+Lead\\b|" +
    "Google\\s+for\\s+startups\\b|" +
    "Erlangen\\s+Centre\\b|" +
    "Scalable\\s+Systems\\b|" +
    "Product\\s+(?:Assurance|and\\s+Business)\\b|" +
    "API\\s+Standards\\b|" +
    "Global\\s+Payments\\b|" +
    "BizOps\\b|" +
    "Founder(?:\\s+&|\\s+and|\\s+of|,|$)|" +
    "Co-founder\\b|" +
    "Manager\\s+[IVX]+\\b|" +
    "Engineering\\s+Intern\\b|" +
    "Tech(?:nical)?\\s+Editor\\b|" +
    "Twilion\\b|" +
    "CTO\\b|CEO\\b|CPO\\b|CFO\\b|COO\\b|CIO\\b|CISO\\b|SVP\\b|EVP\\b|" +
    "(?:Engineer|Engineering|Designer|Architect|Marketing|Community)(?=\\s*(?:$|,))" +
    ")",
  "i"
);

const ROLE_TERMINATOR_RE =
  /^(?:Engineer|Engineering|Manager|Lead|Director|Advocate|Scientist|Architect|Designer|Writer|Author|Specialist|Technologist|Blackbelt|Editor|Developer|Intern|Staff|CTO|CEO|CPO|SVP|VP|Twilion|Co-creator|Marketing|Community|Standards|Performance|Assurance|Relations|Business|Payments|Labs|AI|LATAM|Igalia|Ltd|Confluent|TLM|Co\.?|Ecosystem|Experts|Frameworks|ARCore|Reality|Physics|Bain|Citadel|Radar|Intelligence|Link|Management|Marketplaces|Travel|Global|Disputes|Product|Connect|team|Studio|Workspace|Platforms)$/i;

const BIO_VERB_RE =
  /\b(?:is\s+(?:a|an|the)\b|was\s+(?:a|an|the)\b|works\s+(?:on|at|for|in|with|across)\b|leads\s+(?:the|a|an)\b|manages\s+(?:the|a|an)\b|builds\s+|focuses\s+on\b|has\s+been\b|joined\s+|serves\s+as\b|specializes\s+in\b|writes\s+about\b|oversees\s+|runs\s+the\b|designed\b|created\b)/;

const BIO_START_PRONOUN_RE =
  /^(?:He|She|They|I|We|It|Originally|Previously|Currently|Before\s+joining|Opinions\s+expressed|This\s+work|Interested\s+candidates|Former\s+|Advisor\s+and\s+Investor)\b/i;

// Note: Python `[^\W\d_'-]` excludes `'` and `-` (both already in `\W`), i.e. Unicode letters `\p{L}`.
const FLAT_REPEATED_BIO_RE =
  /(?<![\p{L}\p{N}_])(?<first>\p{L}\p{L}+)\s+(?<rest>\p{L}\p{L}+(?:\s+\p{L}\p{L}+)?)\s+\k<first>(?:\s+\k<rest>)?\s+(?:is\s+(?:a|an|the)\b|works\s+(?:on|at|for|in|with|across)\b)/u;

const ARTICLE_TITLE_STARTER_RE =
  /^(?:How|Why|What|When|Where|Building|Extending|Formatting|Introducing|Meet|Modern|Using|Scaling|Understanding|Getting|Learning|Making|Writing|Running|Testing|Deploying|Inside|Designing|Optimizing|Migrating|Rethinking|Exploring|Debugging|Deep\s+Dive|A\s+Guide|Yep,)\s+/;

const PROSE_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "to",
  "for",
  "with",
  "from",
  "into",
  "that",
  "which",
  "their",
  "your",
  "our",
  "how",
  "as",
  "at",
  "on",
  "in",
  "is",
  "are",
  "was",
  "were",
  "built",
  "uses",
  "flow",
  "pay",
  "own",
  "its",
  "about",
  "across",
  "entire",
  "working",
  "where",
  "who",
  "so",
  "up",
  "right",
]);

const DASH_ROLE_RE = /\s+[—–-]\s+(.+)$/;

const TRAILING_PAREN_RE =
  /\s*\(([^()]{1,120})\)(?=\s*(?:$|[,;/&|\n•·]|\band\b|\bguest\b))/i;

const AVATAR_PLACEHOLDER_TOKENS = new Set(["xx", "zz", "n/a", "na", "--", "??"]);

const STANDALONE_JUNK_RE =
  /^(?:author|authors|name|by|written\s+by|posted\s+by|published\s+by|guest|share|permalink|comments|follow|subscribe|linkedin|twitter|github|x|website|blog|s|\/|\||•|·|,|;|:|-|—|–|\+|\d+\+|\+\d+)$/i;

const PURE_CONNECTOR_SEGS = new Set([
  ",",
  ";",
  ":",
  "&",
  "and",
  "or",
  "/",
  "•",
  "·",
  "|",
  "—",
  "–",
  "-",
  ")",
  "]",
  ".",
  "),",
  ").",
  ", and",
  ", &",
  "), and",
]);

const PREFIX_JOIN_SEGS =
  /^(?:by|by:|author:|authors:|written\s+by:?|authored\s+by:?|co-authored\s+by:?|posted\s+by:?|published\s+by:?|presented\s+by:?|updated\s+by:?|reviewed\s+by:?|published\s+on|updated\s+on|on|par|\/\/\s*by)$/i;

const PROSE_CONTINUATION_START_RE =
  /^(?:is\s+|was\s+|works\s+|leads\s+|manages\s+|builds\s+|team\.?$|and\s+|or\s+|of\s+|for\s+|at\s+|on\s+|in\s+|with\s+|from\s+|who\s+|par\s+|s$)/;

const TRAILING_PREPOSITION_END_RE =
  /(?:[,;/&|(\[]|\b(?:of|our|the|a|an|for|at|with|from|in|to|including|and|by|on|par))\s*$/i;

const NON_PERSON_FIRST = new Set([
  "north",
  "south",
  "east",
  "west",
  "americas",
  "global",
  "general",
  "google",
  "stripe",
  "shopify",
  "anthropic",
  "openai",
  "amazon",
  "microsoft",
  "verizon",
  "confluent",
  "erlangen",
  "raspberry",
  "scalable",
  "augmented",
  "generative",
  "creative",
  "android",
  "startup",
  "startups",
  "core",
  "smart",
  "api",
  "mcp",
  "ai",
  "ml",
  "ux",
  "ui",
  "gtm",
  "cloud",
  "devrel",
  "former",
  "office",
  "member",
  "head",
  "group",
  "the",
  "geforce",
  "now",
  "money",
  "link",
  "consumer",
]);

const ROLE_FIRST_WORD_HINTS = new Set([
  "core",
  "api",
  "smart",
  "global",
  "general",
  "scalable",
  "augmented",
  "google",
  "stripe",
  "shopify",
  "verizon",
  "erlangen",
  "north",
  "americas",
  "startup",
  "generative",
  "creative",
  "android",
  "group",
  "quant",
  "gtm",
  "mcp",
  "money",
  "link",
]);

const DOMAIN_ROLE_WORDS = new Set([
  "privacy",
  "safety",
  "security",
  "cloud",
  "data",
  "platform",
  "product",
  "engineering",
  "infrastructure",
  "research",
  "trust",
  "marketing",
  "design",
  "operations",
  "analytics",
  "ecosystem",
  "payments",
  "developer",
  "enterprise",
  "intelligence",
  "systems",
  "services",
  "solutions",
  "strategy",
  "architecture",
  "growth",
]);

const PRE_CAMEL_STOP_TOKENS = new Set([
  "the",
  "a",
  "an",
  "of",
  "for",
  "at",
  "in",
  "by",
  "and",
  "or",
]);

const ROLE_CONNECTOR_WORDS = new Set(["of", "for", "at", "on", "&", "and"]);

const STRAY_SVELTE_PREFIX_RE = /\[(?:-1|0)\b/;
const ABOUT_OR_CONTRIB_START_RE = /^(?:about\s+the\s+author|contributors?|leadership)\b/i;
const ABOUT_THE_AUTHOR_EXACT_RE = /^about\s+the\s+author$/i;
const ORG_TAIL_SPLIT_GUARD_RE = /\b(?:team|working\s+group|community|writers|dev\s+blog|engineering)\b$/i;
const ORG_TAIL_ROLE_GUARD_RE = /\b(?:team|working\s+group|community)\b$/i;
const LETTER_APOS_HYPHEN_TOK_RE = /^(?:\p{L}|['-])+$/u;
const INITIALS_WORD_RE = /\p{L}[\p{L}\p{N}_'-]*/u;
const PROSE_WORD_RE = /(?:\p{L}|')+/u;
const PERSON_WORD_RE = /^\p{L}(?:\p{L}|[.'-])*$/u;
const CHUNK_WORD_RE = /(?:\p{L}|\p{Nd}|[.&'-])+/u;
const AT_COMPANY_RE = /@\s+[A-Z]/;
const ACRONYM_ROLE_RE = /^(?:CTO|CEO|CPO|CFO|COO|CIO|CISO|SVP|EVP|VP|TLM|LATAM|APAC|EMEA|USA|UK|FX)$/;
const CONJ_RE = /\s+(?:and|&)\s+/i;
const ORG_CONJ_TAIL_RE =
  /\b(?:team|teams|group|working\s+group|community|committee|council|division|department|collective|coalition)$/i;
const TEAM_WORD_RE = /\bteam\b/i;
const TEAM_SPLIT_RE = /^(.+?\bteam)(\s+)(.+)$/i;
const SEC_CARD_START_RE = /^(?:Tech(?:nical)?\s+Editor|Copy\s+Editor|Technical\s+Reviewer|Reviewer)\b/i;
const PHD_INLINE_RE = /,\s*Ph\.?D\.?/i;
const FINALIZE_KEEP_DOT_RE = /(?:\b[A-Za-z]|\b(?:Jr|Sr|Dr|Mr|Ms|Mrs))\.$/;
const HARD_OR_CONJ_RE = /[,;/•·|]|\s+(?:and|&)\s+/i;
const SEMI_OR_CONJ_RE = /[;/•·|]|\s+(?:and|&)\s+/i;
const TEAM_GLUED_PERSON_RE = /\bteam\s+[A-Z][a-z]+\s+[A-Z]/i;
const GENERAL_DEV_PREFIX_RE = /^General\s+Development\s+(?=[A-Z])/i;
const HARD_SEP_SPLIT_RE = /\s*(?:;|•|·|\||(?<=\S)\s+\/\s+(?=\S)|\s*\/\s+(?=[A-Z]))\s*/;
const CONJ_SPLIT_RE = /(?:,\s*|\s+)(?:and|&)\s+/i;
const TEAM_OR_WG_END_RE = /\b(?:team|working\s+group)\b$/i;
const ORG_SUFFIX_END_RE = /\b(?:community|writers|blog|developers|engineering)\b$/i;
const ARTSY_BY_RE = /\s{2,}(By\s+[A-Z])/;
const WP_POSTED_RE = /this\s+entry\s+was\s+posted\s+(?:in|on)\b[\s\S]*?\bby\s+(\p{L}[\s\S]+)$/iu;
const WP_TAIL_SPLIT_RE = /\.\s+(?:Bookmark|You\s+can|Leave|Tags?)\b/i;
const ABOUT_PERSON_HEADING_RE =
  /^\s*About\s+(?!(?:the|our|this|us|me)\b)([A-Z][\p{L}\p{N}_'’.-]+\s+[A-Z][\p{L}\p{N}_'’.-]+)/mu;
const FIRST_TOK_REST_RE = /^(\S+)\s+(.+)$/;
const LOWER_HANDLE_RE = /^[a-z][a-z0-9_-]{1,}$/;
const LOWER_SLUG_RE = /^[a-z][a-z0-9-]+$/;
const EXPLICIT_ORG_LINE_TAIL_RE =
  /\b(?:team|working\s+group|community|writers|dev\s+blog|for\s+developers)\b$/i;
const GENERAL_DEV_GLUED_RE = /^General\s+Development\s+[A-Z]/i;
const NON_SPACE_TOKEN_RE = /\S+/;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function cleanUnicodeAndArtifacts(text) {
  let value = String(text || "").normalize("NFKC");
  value = reSub(ZERO_WIDTH_RE, "", value);
  value = reSub(HTML_COMMENT_RE, " ", value);
  value = reSub(APOSTROPHE_VARIANTS_RE, "'", value);
  value = reSub(DOUBLE_APOSTROPHE_RE, "'", value);
  // Unwrap literal markdown links: [Raunak choudhary] (https://...) -> Raunak choudhary
  value = reSub(MARKDOWN_LINK_RE, "$1", value);
  // Strip Svelte hydration comments like [-1] or [0 LiquidAI] -> LiquidAI
  value = reSub(SVELTE_COMMENT_RE, (_, g1) => (g1 ? ` ${g1} ` : " "), value);
  // Strip stray unclosed Svelte prefixes like "[-1" or "[0"
  value = reSub(STRAY_SVELTE_PREFIX_RE, " ", value);
  // Unwrap Vue-commented single bracketed string like "[GitLab]" (not "[@handle]")
  const stripped = value.trim();
  if (
    stripped.length >= 3 &&
    stripped.startsWith("[") &&
    stripped.endsWith("]") &&
    !stripped.includes("@") &&
    !stripped.slice(1, -1).includes("[") &&
    !stripped.slice(1, -1).includes("]")
  ) {
    value = stripped.slice(1, -1);
  }
  // Remove bare URLs
  value = reSub(BARE_URL_RE, " ", value);
  return value;
}

function assembleSegments(segments) {
  const cleanedSegs = [];
  for (const raw of segments) {
    if (raw === "\n") {
      cleanedSegs.push("\n");
      continue;
    }
    let seg = cleanUnicodeAndArtifacts(raw);
    seg = seg.replace(/[ \t\r\f\v]+/g, " ").trim();
    if (!seg) continue;
    cleanedSegs.push(seg);
  }

  // Filter stray outer Svelte "[" ... "]" wrapping a multi-card list
  // (keep "[" when immediately followed by "@" for PlanetScale "[ @ handle ]").
  const filtered = [];
  for (let i = 0; i < cleanedSegs.length; i += 1) {
    const seg = cleanedSegs[i];
    if (seg === "[") {
      const nxt = i + 1 < cleanedSegs.length ? cleanedSegs[i + 1] : "";
      if (!nxt.startsWith("@")) continue;
    } else if (seg === "]") {
      const prev = filtered.length > 0 ? filtered[filtered.length - 1] : "";
      if (!prev.includes("@") && !prev.includes("[")) continue;
    }
    filtered.push(seg);
  }

  const lines = [];
  let parenDepth = 0;
  let bracketDepth = 0;

  for (const seg of filtered) {
    if (seg === "\n") {
      if (lines.length > 0 && lines[lines.length - 1] !== "") {
        lines.push("");
      }
      parenDepth = 0;
      bracketDepth = 0;
      continue;
    }

    let joinPrev = false;
    if (lines.length > 0 && lines[lines.length - 1]) {
      const prev = lines[lines.length - 1];
      if (parenDepth > 0 || bracketDepth > 0) {
        joinPrev = true;
      } else if (PURE_CONNECTOR_SEGS.has(seg) || ",;:.])".includes(seg[0])) {
        joinPrev = true;
      } else if (seg === "[") {
        joinPrev = true;
      } else if (reMatch(PREFIX_JOIN_SEGS, prev)) {
        joinPrev = true;
      } else if (
        TRAILING_PREPOSITION_END_RE.test(prev) &&
        !reMatch(ABOUT_OR_CONTRIB_START_RE, prev)
      ) {
        joinPrev = true;
      } else if (reMatch(PROSE_CONTINUATION_START_RE, seg)) {
        joinPrev = true;
      } else if (prev.endsWith("Author") && seg === "Name") {
        joinPrev = true;
      } else if (reMatch(ABOUT_THE_AUTHOR_EXACT_RE, prev) && seg.toLowerCase() === "s") {
        joinPrev = true;
      } else if (seg.toLowerCase() === "in" && EMBEDDED_DATE_RE.test(prev)) {
        joinPrev = true;
      }
    }

    if (joinPrev && lines.length > 0) {
      const prev = lines[lines.length - 1];
      if (",;:.])".includes(seg[0]) || prev.endsWith("(") || prev.endsWith("[")) {
        lines[lines.length - 1] = prev + seg;
      } else {
        lines[lines.length - 1] = `${prev} ${seg}`;
      }
    } else {
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines[lines.length - 1] = seg;
      } else {
        lines.push(seg);
      }
    }

    parenDepth = Math.max(0, parenDepth + pyCountChar(seg, "(") - pyCountChar(seg, ")"));
    bracketDepth = Math.max(0, bracketDepth + pyCountChar(seg, "[") - pyCountChar(seg, "]"));
  }

  return lines.filter(Boolean).join("\n");
}

function splitMissingSpaceNames(line) {
  if (ORG_TAIL_SPLIT_GUARD_RE.test(line)) {
    return line;
  }

  const tokens = line.split(" ");
  if (tokens.length < 2) {
    return line;
  }

  const out = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    if (idx === 0 || idx === tokens.length - 1 || tok.length < 5) {
      out.push(tok);
      continue;
    }
    const prevTok = tokens[idx - 1];
    if (
      (prevTok && ",;:/•·|&(".includes(prevTok[prevTok.length - 1])) ||
      PRE_CAMEL_STOP_TOKENS.has(prevTok.toLowerCase())
    ) {
      out.push(tok);
      continue;
    }
    if (!LETTER_APOS_HYPHEN_TOK_RE.test(tok)) {
      out.push(tok);
      continue;
    }

    const splitPositions = [];
    for (let pos = 1; pos < tok.length - 1; pos += 1) {
      if (isLowerChar(tok[pos - 1]) && isUpperChar(tok[pos])) {
        const leftPart = tok.slice(0, pos);
        const rightPart = tok.slice(pos);
        if (CAMEL_SURNAME_PREFIXES.includes(leftPart)) continue;
        if (TECH_CAMEL_SUFFIXES.has(rightPart)) continue;
        if (
          rightPart.length >= 2 &&
          (isLowerChar(rightPart[1]) || isUpperStr(rightPart.slice(0, 2)))
        ) {
          splitPositions.push(pos);
        }
      }
    }

    if (splitPositions.length === 0) {
      out.push(tok);
      continue;
    }

    const pieces = [];
    let last = 0;
    for (const pos of splitPositions) {
      pieces.push(tok.slice(last, pos));
      last = pos;
    }
    pieces.push(tok.slice(last));
    out.push(pieces.join("\n"));
  }

  return out.join(" ").replaceAll(" \n", "\n").replaceAll("\n ", "\n");
}

function stripMissingSpaceGlues(text) {
  const lines = [];
  for (const rawLine of pySplitlines(text)) {
    const prepared = reSub(WIDE_SPACE_AUTHOR_SEP_RE, "\n", rawLine.replaceAll("\t", " "));
    for (const subRaw of pySplitlines(prepared)) {
      let line = subRaw.replace(/ {2,}/g, " ").trim();
      if (!line) continue;
      line = reSub(MISSING_SPACE_PREFIX_RE, "$1 ", line);
      line = reSub(MISSING_SPACE_BY_RE, "$1 ", line);
      line = reSub(MISSING_SPACE_READTIME_RE, " $1", line);
      line = reSub(MISSING_SPACE_SEP_RE, " $1 ", line);
      line = reSub(MISSING_SPACE_COMMA_RE, ", ", line);
      if (!ORG_TAIL_ROLE_GUARD_RE.test(line)) {
        const snapshot = line;
        line = reSub(
          MISSING_SPACE_ROLE_RE,
          (_, offset) => (offset > 0 && isLowerChar(snapshot[offset - 1]) ? "\n" : ""),
          line
        );
      }
      for (const subRaw2 of pySplitlines(line)) {
        const sub = subRaw2.trim();
        if (sub) {
          lines.push(splitMissingSpaceNames(sub));
        }
      }
    }
  }
  return lines.join("\n");
}

function initialsMatch(initials, followingText) {
  if (!/^[A-Z]{2,3}$/.test(initials)) {
    return false;
  }
  const target = followingText.trim().replace(/^by\s+/i, "");
  const words = reFinditer(INITIALS_WORD_RE, target).map((m) => m[0]);
  if (words.length < initials.length) {
    return false;
  }
  const firstSlice = words.slice(0, initials.length);
  const firstLetters = firstSlice.map((w) => w[0].toUpperCase()).join("");
  if (firstLetters === initials && firstSlice.every((w) => isUpperChar(w[0]))) {
    return true;
  }
  if (initials.length === 2 && words.length >= 2) {
    if (
      words[0][0].toUpperCase() + words[words.length - 1][0].toUpperCase() === initials &&
      isUpperChar(words[0][0])
    ) {
      return true;
    }
  }
  return false;
}

function looksLikeHandleForName(token, prevName) {
  if (token.includes(" ") || !prevName) {
    return false;
  }
  const normTok = pyCasefold(token).replace(/[^a-z0-9]/g, "");
  const prevKey = normalizeAuthorKey(prevName);
  const normPrev = prevKey.replace(/[^a-z0-9]/g, "");
  const prevParts = pySplitWS(prevKey);
  if (!normTok || !normPrev) {
    return false;
  }
  if (LOWER_HANDLE_RE.test(token)) {
    return true;
  }
  if (normTok === normPrev) {
    return true;
  }
  if (
    prevParts.length >= 2 &&
    normTok.startsWith(prevParts[0]) &&
    normTok.length > prevParts[0].length
  ) {
    if (prevParts[prevParts.length - 1].startsWith(normTok.slice(prevParts[0].length))) {
      return true;
    }
  }
  return false;
}

function looksLikeArticleTitleOrProse(text) {
  const stripped = text.trim();
  if (!stripped) return true;
  if (stripped.includes(":") && !/^(?:authors?|by|contributors?)\s*:/i.test(stripped)) {
    return true;
  }
  if (reMatch(ARTICLE_TITLE_STARTER_RE, stripped)) {
    const wordsSpace = pySplitWS(stripped);
    if (wordsSpace.length >= 4) return true;
  }
  const words = reFinditer(PROSE_WORD_RE, stripped).map((m) => m[0]);
  if (words.length >= 6) {
    let lowerStops = 0;
    for (const w of words) {
      if (PROSE_STOPWORDS.has(w.toLowerCase())) lowerStops += 1;
    }
    if (lowerStops >= 2) return true;
  }
  if (reMatch(BIO_START_PRONOUN_RE, stripped)) {
    return true;
  }
  if (stripped.endsWith(".") && words.length >= 5 && BIO_VERB_RE.test(stripped)) {
    return true;
  }
  return false;
}

function looksLikePersonPrefix(words) {
  if (words.length < 2) return false;
  const w0 = words[0];
  const w1 = words[1];
  if (reFullmatch(ROLE_KEYWORD_RE, w0) || reFullmatch(ROLE_KEYWORD_RE, w1)) {
    return false;
  }
  const w0l = w0.toLowerCase();
  const w1l = w1.toLowerCase();
  if (NON_PERSON_FIRST.has(w0l) || NON_PERSON_FIRST.has(w1l)) {
    return false;
  }
  if (PROSE_STOPWORDS.has(w0l) || PROSE_STOPWORDS.has(w1l)) {
    return false;
  }
  if (
    CAMEL_BRAND_RE.test(w0) &&
    !CAMEL_SURNAME_PREFIXES.some((p) => w0.startsWith(p) && w0.length > p.length + 1)
  ) {
    return false;
  }
  if (w1.length >= 3 && isUpperStr(w1)) {
    return false;
  }
  return PERSON_WORD_RE.test(w0) && PERSON_WORD_RE.test(w1);
}

function isRoleOrAffiliationChunk(chunk) {
  const cleaned = pyStrip(pyCollapseWS(chunk), " ,;-–—•·|");
  if (!cleaned) return true;
  if (reMatch(STANDALONE_JUNK_RE, cleaned)) return true;
  if (reMatch(SECONDARY_ROLE_LINE_RE, cleaned)) return true;

  const atM = AT_COMPANY_RE.exec(cleaned);
  if (atM) {
    const beforeAt = cleaned.slice(0, atM.index).trim();
    if (!beforeAt || !looksLikePersonPrefix(pySplitWS(beforeAt).slice(0, 2))) {
      return true;
    }
  }
  if (ACRONYM_ROLE_RE.test(cleaned)) return true;
  if (reMatch(INLINE_ROLE_START_RE, cleaned)) return true;

  const words = reFinditer(CHUNK_WORD_RE, cleaned).map((m) => m[0]);
  if (words.length === 0) return true;

  if (ROLE_KEYWORD_RE.test(cleaned)) {
    if (reMatch(ROLE_KEYWORD_RE, words[0])) return true;
    if (words.length <= 2) {
      if (isUpperStr(words[0]) || ROLE_FIRST_WORD_HINTS.has(words[0].toLowerCase())) {
        return true;
      }
    }
    const roleHits = reFinditer(ROLE_KEYWORD_RE, cleaned).length;
    if (
      roleHits >= 2 ||
      (roleHits >= 1 && words.some((w) => ROLE_CONNECTOR_WORDS.has(w.toLowerCase())))
    ) {
      if (words.length >= 3 && looksLikePersonPrefix(words.slice(0, 2))) {
        return false;
      }
      return true;
    }
    if (roleHits >= 1 && words.length >= 3 && !looksLikePersonPrefix(words.slice(0, 2))) {
      return true;
    }
  }
  return false;
}

function shouldKeepOrgWithConjunction(text) {
  const cleaned = pyCollapseWS(text);
  if (cleaned.includes(",") || cleaned.includes("(") || cleaned.includes(")")) {
    return false;
  }
  if (!CONJ_RE.test(cleaned)) {
    return false;
  }
  if (!ORG_CONJ_TAIL_RE.test(cleaned)) {
    return false;
  }
  if (looksLikePersonPrefix(pySplitWS(cleaned).slice(0, 2))) {
    return false;
  }
  return true;
}

function stripInlineRoleAndSplitCards(chunk) {
  let strippedRole = false;
  let hadSecondary = false;
  let workChunk = chunk;

  // 1. Dash-separated role: "Jarrod Ballou - Head of Brand Creative"
  const dashMatch = DASH_ROLE_RE.exec(workChunk);
  if (dashMatch) {
    const left = workChunk.slice(0, dashMatch.index).trim();
    const right = dashMatch[1].trim();
    if (left && isRoleOrAffiliationChunk(right)) {
      workChunk = left;
      strippedRole = true;
    }
  }

  // 2. Inline role start after a person name (and optional multi-card continuation)
  const results = []; // [name, isSecondary]
  let remaining = workChunk.trim();
  while (remaining) {
    if (
      isOrgLikeName(remaining) &&
      !looksLikePersonPrefix(pySplitWS(remaining).slice(0, 2)) &&
      !INLINE_ROLE_START_RE.test(remaining)
    ) {
      results.push([remaining, false]);
      break;
    }

    let foundMatch = null;
    for (const m of reFinditer(INLINE_ROLE_START_RE, remaining)) {
      const prefix = remaining.slice(0, m.index).trim();
      const prefixWords = pySplitWS(prefix);
      if (prefixWords.length >= 2 && looksLikePersonPrefix(prefixWords.slice(0, 2))) {
        foundMatch = m;
        break;
      }
      if (prefixWords.length >= 4 && TEAM_WORD_RE.test(prefix)) {
        const teamM = TEAM_SPLIT_RE.exec(prefix);
        if (teamM && looksLikePersonPrefix(pySplitWS(teamM[3]).slice(0, 2))) {
          results.push([teamM[1].trim(), false]);
          const group2Start = teamM[1].length + teamM[2].length;
          remaining = remaining.slice(group2Start).trim();
          foundMatch = INLINE_ROLE_START_RE.exec(remaining);
          break;
        }
      }
    }

    if (foundMatch === null) {
      results.push([remaining, false]);
      break;
    }

    const nameRaw = pyStrip(remaining.slice(0, foundMatch.index), " ,;-–—");
    const namePart = reSub(CREDENTIAL_SUFFIX_RE, "", nameRaw).trim();
    const roleTail = remaining.slice(foundMatch.index).trim();
    const isSecCard = Boolean(reMatch(SEC_CARD_START_RE, roleTail));
    if (isSecCard) hadSecondary = true;
    if (namePart) results.push([namePart, isSecCard]);
    strippedRole = true;

    let nextCardStart = null;
    const tailTokens = reFinditer(NON_SPACE_TOKEN_RE, roleTail);
    for (let i = 0; i < tailTokens.length; i += 1) {
      const tokClean = pyStrip(tailTokens[i][0], ",.;:");
      if (!reMatch(ROLE_TERMINATOR_RE, tokClean)) continue;
      if (i + 2 >= tailTokens.length) continue;

      const afterPos = tailTokens[i + 1].index;
      const afterStr = roleTail.slice(afterPos);
      const afterWords = pySplitWS(afterStr)
        .slice(0, 3)
        .map((t) => pyStrip(t, ",.;:"));
      if (
        looksLikePersonPrefix(afterWords.slice(0, 2)) &&
        !afterWords.slice(0, 2).some((w) => DOMAIN_ROLE_WORDS.has(w.toLowerCase()))
      ) {
        const afterNoCred = reSub(PHD_INLINE_RE, "", afterStr);
        const laterRole = INLINE_ROLE_START_RE.exec(afterNoCred);
        if (laterRole !== null && pySplitWS(afterNoCred.slice(0, laterRole.index)).length >= 2) {
          nextCardStart = afterPos;
          break;
        }
      }
    }
    if (nextCardStart !== null) {
      remaining = roleTail.slice(nextCardStart).trim();
    } else {
      break;
    }
  }

  const primary = results.filter(([, isSec]) => !isSec).map(([n]) => n);
  const finalNames = primary.length > 0 ? primary : results.map(([n]) => n);
  return [finalNames, strippedRole, hadSecondary];
}

function truncateBioOnLine(line, prevNames) {
  const stripped = line.trim();
  if (!stripped) return [null, false];

  // 1. Line is a bio paragraph for a previously extracted author
  if (prevNames.length > 0) {
    const lastName = prevNames[prevNames.length - 1];
    const lastParts = pySplitWS(lastName);
    const firstToken = lastParts.length > 0 ? lastParts[0] : "";
    if (
      firstToken &&
      (stripped.startsWith(lastName + " ") || stripped.startsWith(firstToken + " "))
    ) {
      const rest = stripped.startsWith(lastName + " ")
        ? stripped.slice(lastName.length).trim()
        : stripped.slice(firstToken.length).trim();
      if (reMatch(BIO_VERB_RE, rest)) {
        return [null, true];
      }
    }
  }

  // 2. Same-line repeated-name bio (single or multiple bios on one flat line!)
  const flatBios = reFinditer(FLAT_REPEATED_BIO_RE, stripped);
  if (flatBios.length > 0) {
    const bioNames = flatBios.map((m) => `${m.groups.first} ${m.groups.rest}`);
    return [bioNames.join("\n"), true];
  }

  // 3. Direct "Name is a/an/the ..." or "Name works on/at/for ..." bio
  const m = BIO_VERB_RE.exec(stripped);
  if (m !== null && m.index > 0) {
    const prefix = pyStrip(stripped.slice(0, m.index), " ,;-–—");
    const prefixWords = pySplitWS(prefix);
    if (
      prefixWords.length >= 1 &&
      prefixWords.length <= 4 &&
      !looksLikeArticleTitleOrProse(prefix)
    ) {
      if (
        !reMatch(BIO_START_PRONOUN_RE, prefix) &&
        !PROSE_STOPWORDS.has(prefixWords[0].toLowerCase())
      ) {
        return [prefix, true];
      }
    }
  }

  return [stripped, false];
}

const FINALIZE_EDGE_CHARS = " ,;:|•·/—–-*•()[]\"“”‘’";
const OPEN_QUOTE_CHARS = "\"'“‘«";
const CLOSE_QUOTE_CHARS = "\"'”’»";

function finalizeSingleName(raw) {
  let name = pyCollapseWS(raw);
  if (!name) return "";
  while (
    name.length >= 2 &&
    ((OPEN_QUOTE_CHARS.includes(name[0]) && CLOSE_QUOTE_CHARS.includes(name[name.length - 1])) ||
      (name[0] === "[" && name[name.length - 1] === "]"))
  ) {
    name = name.slice(1, -1).trim();
  }
  name = pyLstrip(name, FINALIZE_EDGE_CHARS);
  while (name && FINALIZE_EDGE_CHARS.includes(name[name.length - 1])) {
    name = name.slice(0, -1);
  }
  if (name.endsWith(".")) {
    if (!FINALIZE_KEEP_DOT_RE.test(name)) {
      name = pyRstrip(name, ".");
    }
  }
  name = pyCollapseWS(name);
  if (pyCountChar(name, "(") !== pyCountChar(name, ")")) {
    name = pyCollapseWS(name.replaceAll("(", "").replaceAll(")", ""));
  }
  return name;
}

const HAD_PAREN_ROLE_MARKER = "\x01";

function splitLineIntoAuthors(line) {
  let hadRole = false;
  let hadSecondary = false;
  let text = line.trim();
  if (!text) return [[], false, false];

  // Strip trailing overflow counts ("1+", "and 1 other", "+2") and trailing "guest"
  let textNew = reSub(OVERFLOW_BADGE_RE, "", text).trim();
  if (textNew !== text) {
    text = textNew;
  }
  textNew = reSub(TRAILING_GUEST_RE, "", text).trim();
  if (textNew !== text) {
    hadRole = true;
    text = textNew;
  }

  if (!text || reMatch(STANDALONE_JUNK_RE, text)) {
    return [[], hadRole, hadSecondary];
  }

  // Preserve co-branded publication & explicit org/team bylines
  if (
    text.includes("×") ||
    reMatch(ORG_PHRASE_RE, text) ||
    shouldKeepOrgWithConjunction(text)
  ) {
    const final = finalizeSingleName(text);
    return [final ? [final] : [], hadRole, hadSecondary];
  }
  if (
    isOrgLikeName(text) &&
    !looksLikePersonPrefix(pySplitWS(text).slice(0, 2)) &&
    !HARD_OR_CONJ_RE.test(text) &&
    !TEAM_GLUED_PERSON_RE.test(text)
  ) {
    if (!reMatch(INLINE_ROLE_START_RE, text)) {
      const final = finalizeSingleName(text);
      return [final ? [final] : [], hadRole, hadSecondary];
    }
  }

  // Strip leading category label when glued before a person name
  const catM = reMatch(GENERAL_DEV_PREFIX_RE, text);
  if (catM) {
    text = text.slice(catM[0].length).trim();
    hadRole = true;
  }

  // Strip trailing parenthetical roles/affiliations BEFORE splitting on commas/and/&/slash!
  text = reSub(
    TRAILING_PAREN_RE,
    () => {
      hadRole = true;
      return ` ${HAD_PAREN_ROLE_MARKER}`;
    },
    text
  );

  // Strip academic credential suffixes like ", PhD" before comma splitting
  if (CREDENTIAL_SUFFIX_RE.test(text)) {
    text = reSub(CREDENTIAL_SUFFIX_RE, "", text);
    hadRole = true;
  }

  // Strip dash-separated role if the whole line is "Name - Role"
  const dashM = DASH_ROLE_RE.exec(text);
  if (dashM && !/[,;/•·|]/.test(text.slice(0, dashM.index))) {
    if (isRoleOrAffiliationChunk(dashM[1])) {
      text = text.slice(0, dashM.index).trim();
      hadRole = true;
    }
  }

  // Check if an UN-COMMA'D inline role starts directly after a person's name
  const inlineM = INLINE_ROLE_START_RE.exec(text);
  if (inlineM !== null) {
    const beforeInline = text.slice(0, inlineM.index).trim();
    const beforeWords = pySplitWS(beforeInline);
    if (
      beforeInline &&
      !beforeInline.includes(",") &&
      !SEMI_OR_CONJ_RE.test(beforeInline) &&
      ((beforeWords.length >= 2 && looksLikePersonPrefix(beforeWords.slice(0, 2))) ||
        TEAM_GLUED_PERSON_RE.test(beforeInline))
    ) {
      const [subNames, subHadRole, subHadSec] = stripInlineRoleAndSplitCards(text);
      if (subHadSec) hadSecondary = true;
      if (subHadRole) {
        hadRole = true;
        const cleanedSubs = [];
        for (const subRaw of subNames) {
          const sub = reSub(CREDENTIAL_SUFFIX_RE, "", subRaw).trim();
          const final = finalizeSingleName(sub);
          if (
            final &&
            !reMatch(STANDALONE_JUNK_RE, final) &&
            !looksLikeArticleTitleOrProse(final)
          ) {
            cleanedSubs.push(final);
          }
        }
        return [cleanedSubs, hadRole, hadSecondary];
      }
    }
  }

  // Split on hard multi-author separators first: ;, •, ·, |, /
  const hardParts = text.split(HARD_SEP_SPLIT_RE);

  const rawChunks = []; // [chunkText, precededByComma]
  for (const rawPart of hardParts) {
    const part = rawPart.trim();
    if (!part) continue;
    if (shouldKeepOrgWithConjunction(part)) {
      rawChunks.push([part, false]);
      continue;
    }
    if (isRoleOrAffiliationChunk(part)) {
      hadRole = true;
      continue;
    }
    const conjParts = part.split(CONJ_SPLIT_RE);
    for (const rawCp of conjParts) {
      const cp = rawCp.trim();
      if (!cp) continue;
      const commaPieces = cp
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      for (let ci = 0; ci < commaPieces.length; ci += 1) {
        rawChunks.push([commaPieces[ci], ci > 0]);
      }
    }
  }

  // Detect alternating [Multi-word Person, Single-word Company, ...] pattern
  const cleanForAlt = rawChunks.map(([c]) => c.replaceAll(HAD_PAREN_ROLE_MARKER, "").trim());
  if (cleanForAlt.length >= 4 && cleanForAlt.length % 2 === 0) {
    const evens = [];
    const odds = [];
    for (let k = 0; k < cleanForAlt.length; k += 2) {
      evens.push(cleanForAlt[k]);
      odds.push(cleanForAlt[k + 1]);
    }
    const oddFolded = new Set(odds.map((o) => pyCasefold(o)));
    if (
      evens.every((e) => pySplitWS(e).length >= 2 && !isRoleOrAffiliationChunk(e)) &&
      odds.every((o) => pySplitWS(o).length === 1 && isUpperChar(o.slice(0, 1))) &&
      (oddFolded.size < odds.length || odds.some((o) => isOrgLikeName(o)))
    ) {
      const filteredChunks = [];
      for (let k = 0; k < rawChunks.length; k += 2) {
        filteredChunks.push(rawChunks[k]);
      }
      rawChunks.length = 0;
      rawChunks.push(...filteredChunks);
      hadRole = true;
    }
  }

  // Filter role/company chunks and strip inline role suffixes
  const names = [];
  let prevWasRoleOrParen = false;
  for (const [rawPiece, afterComma] of rawChunks) {
    const pieceHadParen = rawPiece.includes(HAD_PAREN_ROLE_MARKER);
    let piece = rawPiece.replaceAll(HAD_PAREN_ROLE_MARKER, "").trim();
    if (!piece || reMatch(STANDALONE_JUNK_RE, piece)) continue;

    if (reMatch(SECONDARY_ROLE_LINE_RE, piece)) {
      hadSecondary = true;
      if (names.length > 0) names.pop();
      prevWasRoleOrParen = true;
      continue;
    }

    if (CREDENTIAL_SUFFIX_RE.test(piece)) {
      piece = reSub(CREDENTIAL_SUFFIX_RE, "", piece).trim();
      hadRole = true;
    }

    // Single-word company or org affiliation immediately following a role chunk
    if (afterComma && prevWasRoleOrParen) {
      if (
        pySplitWS(piece).length === 1 ||
        isOrgLikeName(piece) ||
        isRoleOrAffiliationChunk(piece)
      ) {
        hadRole = true;
        prevWasRoleOrParen = true;
        continue;
      }
    }

    if (isRoleOrAffiliationChunk(piece)) {
      if (
        TEAM_OR_WG_END_RE.test(piece) &&
        !reMatch(INLINE_ROLE_START_RE, piece) &&
        (!afterComma || pySplitWS(piece).length >= 3)
      ) {
        const final = finalizeSingleName(piece);
        if (final) {
          names.push(final);
          prevWasRoleOrParen = pieceHadParen;
          continue;
        }
      }
      if (
        ORG_SUFFIX_END_RE.test(piece) &&
        !afterComma &&
        !reMatch(INLINE_ROLE_START_RE, piece)
      ) {
        const final = finalizeSingleName(piece);
        if (final) {
          names.push(final);
          prevWasRoleOrParen = pieceHadParen;
          continue;
        }
      }
      hadRole = true;
      prevWasRoleOrParen = true;
      continue;
    }

    const [subNames, subHadRole, subHadSec] = stripInlineRoleAndSplitCards(piece);
    if (subHadRole) hadRole = true;
    if (subHadSec) hadSecondary = true;
    for (const sub of subNames) {
      const final = finalizeSingleName(sub);
      if (
        final &&
        !reMatch(STANDALONE_JUNK_RE, final) &&
        !looksLikeArticleTitleOrProse(final)
      ) {
        names.push(final);
      }
    }
    prevWasRoleOrParen = pieceHadParen || subHadRole;
  }

  return [names, hadRole, hadSecondary];
}

function stripLeadingPrefixes(text) {
  let hadPrefix = false;
  let value = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefRe of LEADING_BY_PREFIX_RES) {
      const m = reMatch(prefRe, value);
      if (m !== null) {
        value = value.slice(m[0].length).trimStart();
        hadPrefix = true;
        changed = true;
        break;
      }
    }
  }
  return [value, hadPrefix];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Clean a raw author byline span (and optional DOM child segments).
 *
 * Returns `{ names, hadByPrefix, hadRoleSuffix, hadEmbeddedDate,
 *            hadReadingTime, hadHandle, hadSecondaryCredit, isOrgLike }`.
 */
export function cleanAuthorSpan(rawText, segments = null) {
  let hadByPrefix = false;
  let hadRoleSuffix = false;
  let hadEmbeddedDate = false;
  let hadReadingTime = false;
  let hadHandle = false;
  let hadSecondaryCredit = false;

  let text =
    segments && segments.length > 0
      ? assembleSegments(segments)
      : cleanUnicodeAndArtifacts(rawText || "");

  if (!text.trim()) {
    return {
      names: [],
      hadByPrefix: false,
      hadRoleSuffix: false,
      hadEmbeddedDate: false,
      hadReadingTime: false,
      hadHandle: false,
      hadSecondaryCredit: false,
      isOrgLike: false,
    };
  }

  // 1. Strip handles, URLs, social parentheticals FIRST
  if (BRACKET_HANDLE_RE.test(text)) {
    text = reSub(BRACKET_HANDLE_RE, " ", text);
    hadHandle = true;
  }
  if (BSKY_HANDLE_RE.test(text)) {
    text = reSub(BSKY_HANDLE_RE, " ", text);
    hadHandle = true;
  }
  if (AT_HANDLE_RE.test(text)) {
    text = reSub(AT_HANDLE_RE, " ", text);
    hadHandle = true;
  }
  text = reSub(SOCIAL_PAREN_RE, " ", text);

  // 2. Strip leaked HTML-comment prose before "  By <Name>" (Artsy) BEFORE collapsing spaces
  const artsyBy = ARTSY_BY_RE.exec(text);
  if (artsyBy && looksLikeArticleTitleOrProse(text.slice(0, artsyBy.index))) {
    text = text.slice(artsyBy.index).trim();
  }

  // 3. Insert missing spaces (prefixes, roles, glued names, reading times, separators)
  text = stripMissingSpaceGlues(text);

  // 4. French "le DD/MM/YYYY par ..." & WordPress "This entry was posted in ... by Name"
  const wpPosted = WP_POSTED_RE.exec(text);
  if (wpPosted) {
    let tail = wpPosted[1];
    const wpSplitM = WP_TAIL_SPLIT_RE.exec(tail);
    if (wpSplitM) tail = tail.slice(0, wpSplitM.index);
    text = pyStrip(tail, " .");
    hadByPrefix = true;
  }
  if (FRENCH_DATE_BY_RE.test(text)) {
    text = reSub(FRENCH_DATE_BY_RE, "", text);
    hadEmbeddedDate = true;
    hadByPrefix = true;
  }

  // 5. Screen-reader / heading labels
  text = reSub(ABOUT_HEADING_INLINE_RE, "\n", text);
  text = reSub(ABOUT_PERSON_HEADING_RE, "$1", text);
  if (AUTHOR_NAME_SR_RE.test(text)) {
    text = reSub(AUTHOR_NAME_SR_RE, "\n", text);
  }
  text = reSub(LEADING_NAME_SR_RE, "\n", text);

  // 6. Reading times ("17 min read", "| 15 minutes", "• 9 min read")
  if (READING_TIME_EXPLICIT_RE.test(text)) {
    text = reSub(READING_TIME_EXPLICIT_RE, " ", text);
    hadReadingTime = true;
  }
  if (READING_TIME_RE.test(text)) {
    text = reSub(READING_TIME_RE, " ", text);
    hadReadingTime = true;
  }

  // 7. Embedded dates (press datelines, AWS "on DATE in tags...", general dates)
  if (PRESS_DATELINE_RE.test(text)) {
    text = reSub(PRESS_DATELINE_RE, "\n", text);
    hadEmbeddedDate = true;
  }
  if (ON_DATE_IN_TAIL_RE.test(text)) {
    text = reSub(ON_DATE_IN_TAIL_RE, "", text);
    hadEmbeddedDate = true;
  }
  if (LABELED_MONTH_YEAR_RE.test(text)) {
    text = reSub(LABELED_MONTH_YEAR_RE, "\n", text);
    hadEmbeddedDate = true;
  }
  while (EMBEDDED_DATE_RE.test(text)) {
    text = reSub(EMBEDDED_DATE_RE, "\n", text);
    hadEmbeddedDate = true;
  }
  if (DATELINE_CITY_REGION_RE.test(text)) {
    text = reSub(DATELINE_CITY_REGION_RE, "\n", text);
  }

  // 8. Strip leading byline prefixes BEFORE secondary-credit stripping!
  const [afterPref, prefHit] = stripLeadingPrefixes(text);
  text = afterPref;
  if (prefHit) hadByPrefix = true;

  // Team-colon intro right after a by-prefix
  const teamColon = reMatch(TEAM_COLON_INTRO_RE, text);
  if (teamColon && text.slice(teamColon[0].length).trim()) {
    text = text.slice(teamColon[0].length).trim();
  }

  // 9. Secondary credit clauses (only strip when primary author text precedes them)
  for (const secRe of SECONDARY_CREDIT_CLAUSE_RES) {
    const m = secRe.exec(text);
    if (m !== null && text.slice(0, m.index).trim()) {
      text = text.slice(0, m.index).trim();
      hadSecondaryCredit = true;
    }
  }

  // 10. Trailing prose sentences, relative clauses, and appositive bio clauses
  if (TRAILING_PROSE_SENTENCE_RE.test(text)) {
    text = reSub(TRAILING_PROSE_SENTENCE_RE, "", text);
    hadRoleSuffix = true;
  }
  if (TRAILING_RELATIVE_CLAUSE_RE.test(text)) {
    text = reSub(TRAILING_RELATIVE_CLAUSE_RE, "", text);
    hadRoleSuffix = true;
  }
  if (TRAILING_APPOSITIVE_ROLE_RE.test(text)) {
    text = reSub(TRAILING_APPOSITIVE_ROLE_RE, "", text);
    hadRoleSuffix = true;
  }

  // 11. Split into lines and detect repeated org/affiliation badges
  const rawLines = pySplitlines(text)
    .map((ln) => ln.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  const linePositions = new Map();
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const ln = rawLines[idx];
    let arr = linePositions.get(ln);
    if (!arr) {
      arr = [];
      linePositions.set(ln, arr);
    }
    arr.push(idx);
  }
  const repeatedBadges = new Set();
  if (rawLines.length >= 4) {
    for (const [ln, positions] of linePositions.entries()) {
      if (positions.length >= 2 && pySplitWS(ln).length <= 2) {
        for (let j = 0; j < positions.length - 1; j += 1) {
          if (positions[j + 1] - positions[j] >= 2) {
            repeatedBadges.add(ln);
            break;
          }
        }
      }
    }
  }

  // 12. Process lines sequentially with look-ahead and look-behind
  const extracted = []; // [name, isSecondary]
  let prevWasRole = false;

  for (let i = 0; i < rawLines.length; i += 1) {
    let ln = rawLines[i];
    const nxt = i + 1 < rawLines.length ? rawLines[i + 1] : "";

    // Strip per-line leading byline prefix
    const [lnNoPref, lnPref] = stripLeadingPrefixes(ln);
    ln = lnNoPref;
    if (lnPref) hadByPrefix = true;

    if (!ln || reMatch(STANDALONE_JUNK_RE, ln)) {
      continue;
    }

    // Standalone avatar initials line matching next line's name
    if (nxt && initialsMatch(ln, nxt)) {
      continue;
    }

    // Avatar placeholder line ("xx" before "tugot17")
    if (nxt && AVATAR_PLACEHOLDER_TOKENS.has(pyCasefold(ln))) {
      continue;
    }

    // Inline avatar initials at start of line
    const firstTokM = reMatch(FIRST_TOK_REST_RE, ln);
    if (firstTokM) {
      const ftok = firstTokM[1];
      const frest = firstTokM[2];
      if (initialsMatch(ftok, frest) || AVATAR_PLACEHOLDER_TOKENS.has(pyCasefold(ftok))) {
        ln = frest.trim();
        const byM = /^by\s+/i.exec(ln);
        if (byM) {
          ln = ln.slice(byM[0].length).trim();
          hadByPrefix = true;
        }
      }
    }

    // Repeated org/affiliation badge line
    if (repeatedBadges.has(ln) && (extracted.length > 0 || Boolean(nxt))) {
      hadRoleSuffix = true;
      prevWasRole = true;
      continue;
    }

    // Secondary-credit role line
    if (reMatch(SECONDARY_ROLE_LINE_RE, ln)) {
      hadSecondaryCredit = true;
      if (extracted.length > 0) {
        extracted[extracted.length - 1] = [extracted[extracted.length - 1][0], true];
      }
      prevWasRole = true;
      continue;
    }

    // Un-prefixed username/handle line immediately following a display name
    if (extracted.length > 0 && looksLikeHandleForName(ln, extracted[extracted.length - 1][0])) {
      hadHandle = true;
      prevWasRole = true;
      continue;
    }

    // Single-word company affiliation line immediately following a role/handle line
    if (
      prevWasRole &&
      !ln.includes(" ") &&
      (isOrgLikeName(ln) ||
        LOWER_SLUG_RE.test(ln) ||
        (Boolean(nxt) && pySplitWS(nxt).length >= 2) ||
        (!nxt &&
          extracted.length > 0 &&
          pySplitWS(extracted[extracted.length - 1][0]).length >= 2))
    ) {
      hadRoleSuffix = true;
      prevWasRole = true;
      continue;
    }

    // Bio truncation / dropping
    const prevNames = extracted.map(([n]) => n);
    const [lnAfterBio, bioHit] = truncateBioOnLine(ln, prevNames);
    if (bioHit) hadRoleSuffix = true;
    if (lnAfterBio === null) {
      prevWasRole = true;
      continue;
    }
    if (lnAfterBio.includes("\n")) {
      for (const bioName of pySplitlines(lnAfterBio)) {
        const final = finalizeSingleName(bioName);
        if (final) extracted.push([final, false]);
      }
      prevWasRole = false;
      continue;
    }
    ln = lnAfterBio;

    // Drop leaked article titles or prose sentences
    if (looksLikeArticleTitleOrProse(ln)) {
      hadRoleSuffix = true;
      prevWasRole = true;
      continue;
    }

    // Pure role / department / affiliation line (unless explicit org byline!)
    if (isRoleOrAffiliationChunk(ln)) {
      const hasGluedPersonCard =
        TEAM_GLUED_PERSON_RE.test(ln) || GENERAL_DEV_GLUED_RE.test(ln);
      const isExplicitOrgByline =
        (rawLines.length === 1 && isOrgLikeName(ln)) ||
        (!reMatch(INLINE_ROLE_START_RE, ln) && EXPLICIT_ORG_LINE_TAIL_RE.test(ln));
      if (!isExplicitOrgByline && !hasGluedPersonCard) {
        hadRoleSuffix = true;
        prevWasRole = true;
        continue;
      }
    }

    // Split surviving line into author names
    const [lineNames, lineHadRole, lineHadSec] = splitLineIntoAuthors(ln);
    if (lineHadRole) hadRoleSuffix = true;
    if (lineHadSec) hadSecondaryCredit = true;
    if (lineNames.length > 0) {
      for (const nm of lineNames) {
        extracted.push([nm, false]);
      }
      prevWasRole = false;
    } else {
      prevWasRole = true;
    }
  }

  // Drop secondary-credit entries if at least one primary author exists
  const primaryNames = extracted.filter(([, isSec]) => !isSec).map(([nm]) => nm);
  const finalRaw = primaryNames.length > 0 ? primaryNames : extracted.map(([nm]) => nm);

  // Deduplicate while preserving order
  const deduped = [];
  const seenKeys = new Set();
  for (const name of finalRaw) {
    const key = normalizeAuthorKey(name);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(name);
  }

  const isOrgLike = deduped.length > 0 && deduped.every((nm) => isOrgLikeName(nm));

  return {
    names: deduped,
    hadByPrefix,
    hadRoleSuffix,
    hadEmbeddedDate,
    hadReadingTime,
    hadHandle,
    hadSecondaryCredit,
    isOrgLike,
  };
}

/**
 * Parse and normalize raw author byline text (and optional DOM segments) into names.
 */
export function parseAuthorNames(text, segments = null) {
  return cleanAuthorSpan(text, segments).names;
}
