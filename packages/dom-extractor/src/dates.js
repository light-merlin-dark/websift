/**
 * Comprehensive, zero-dependency date extraction and parsing (30+ formats).
 * Mirrors `eng_universe/extraction/v2/dates.py`.
 */

export const MIN_YEAR = 1990;
export const MAX_YEAR = 2035;
const MIN_EPOCH_S = 631_152_000;
const MAX_EPOCH_S = 2_082_758_399;
const MIN_EPOCH_MS = MIN_EPOCH_S * 1000;
const MAX_EPOCH_MS = MAX_EPOCH_S * 1000 + 999;

export const MONTH_MAP = Object.freeze({
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sept: 9, sep: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
  janvier: 1, janv: 1, "février": 2, fevrier: 2, "févr": 2, fevr: 2, "fév": 2, fev: 2,
  mars: 3, avril: 4, avr: 4, mai: 5, juin: 6, juillet: 7, juil: 7, "août": 8, aout: 8,
  septembre: 9, octobre: 10, novembre: 11, "décembre": 12, decembre: 12, "déc": 12,
  januar: 1, "jänner": 1, februar: 2, "märz": 3, maerz: 3, mrz: 3,
  juni: 6, juli: 7, oktober: 10, okt: 10, dezember: 12, dez: 12,
  janeiro: 1, fevereiro: 2, março: 3, maio: 5, junho: 6, julho: 7, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  gennaio: 1, febbraio: 2, aprile: 4, maggio: 5, giugno: 6, luglio: 7, settembre: 9, ottobre: 10, dicembre: 12,
  januari: 1, februari: 2, maart: 3, mei: 5, augustus: 8,
  enero: 1, ene: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7,
  agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12, dic: 12,
  // Ukrainian and Russian genitive month names after a day number.
  "січня": 1, "лютого": 2, "березня": 3, "квітня": 4, "травня": 5, "червня": 6,
  "липня": 7, "серпня": 8, "вересня": 9, "жовтня": 10, "листопада": 11, "грудня": 12,
  "января": 1, "февраля": 2, "марта": 3, "апреля": 4, "мая": 5, "июня": 6,
  "июля": 7, "августа": 8, "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12,
});

const MONTH_ALT = Object.keys(MONTH_MAP)
  .sort((a, b) => b.length - a.length)
  .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const WEEKDAY_OPT =
  "(?:(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|" +
  "fri(?:day)?|sat(?:urday)?|sun(?:day)?|" +
  "lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|" +
  "montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|" +
  "lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\\.?\\s*,?\\s+)?";

const ISO_DATETIME_RE =
  /(?<![\p{L}\p{N}_./-])(?<y>199\d|20[0-3]\d)-(?<m>\d{1,2})-(?<d>\d{1,2})(?:(?:[T\s]+|-(?=\d{1,2}:\d{2}))(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC))?))(?![\p{L}\p{N}_/-])/giu;
const ISO_DATE_RE =
  /(?<![\p{L}\p{N}_./:-])(?<y>199\d|20[0-3]\d)(?<sep>[-/])(?<m>\d{1,2})\k<sep>(?<d>\d{1,2})(?!\.\d)(?![\p{L}\p{N}_/-])/gu;
const DOT_YMD_RE =
  /(?<![\p{L}\p{N}_./:-])(?<y>199\d|20[0-3]\d)\.(?<m>\d{1,2})\.(?<d>\d{1,2})(?!\.\d)(?![\p{L}\p{N}_])/gu;
const DOT_DMY_RE =
  /(?<![\p{L}\p{N}_./:-])(?<d>\d{1,2})\.(?<m>\d{1,2})\.(?<y>199\d|20[0-3]\d)(?!\.\d)(?![\p{L}\p{N}_])/gu;
const FRENCH_LE_DMY_RE =
  /\ble\s+(?<d>\d{1,2})(?<sep>[/. -])(?<m>\d{1,2})\k<sep>(?<y>199\d|20[0-3]\d|\d{2})(?!\.\d)(?![\p{L}\p{N}_/-])/giu;
// Match only a standalone dateline, never a month mentioned in prose.
export const MONTH_YEAR_RE = new RegExp(`^(?<mon>${MONTH_ALT})\\.?\\s+(?<y>199\\d|20[0-3]\\d)$`, "iu");
const MONTH_FIRST_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])${WEEKDAY_OPT}(?<mon>${MONTH_ALT})\\.?\\s+(?<d>\\d{1,2})(?:st|nd|rd|th|er)?\\.?\\s*(?:,\\s*|\\s+)(?<y>199\\d|20[0-3]\\d)(?!\\d)`,
  "giu"
);
const DAY_FIRST_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_./-])${WEEKDAY_OPT}(?<d>\\d{1,2})(?:st|nd|rd|th|er)?\\.?\\s+(?:de\\s+)?(?<mon>${MONTH_ALT})\\.?\\s*(?:(?:de\\s+|,\\s*)|\\s+)(?<y>199\\d|20[0-3]\\d)(?!\\d)`,
  "giu"
);
const YEAR_FIRST_TEXT_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_./-])(?<y>199\\d|20[0-3]\\d)(?:\\s*,\\s*|\\s+)(?<mon>${MONTH_ALT})\\.?\\s+(?<d>\\d{1,2})(?:st|nd|rd|th|er)?(?!\\d)`,
  "giu"
);
const CJK_YMD_RE = /(?<y>199\d|20[0-3]\d)\s*[年년]\s*(?<m>\d{1,2})\s*[月월]\s*(?<d>\d{1,2})\s*[日일]/gu;
const NUMERIC_SLASH_RE =
  /(?<![\p{L}\p{N}_./:$%-])(?<a>\d{1,2})\/(?<b>\d{1,2})\/(?<y>199\d|20[0-3]\d|\d{2})(?!\.\d)(?![\p{L}\p{N}_/%$-])/gu;

const EPOCH_13_RE = /^\d{13}$/;
const EPOCH_10_RE = /^\d{10}$/;

const PUBLISHED_CUE_RE =
  /\b(?:published(?:\s+on|\s+at)?|posted(?:\s+on|\s+at)?|written(?:\s+on)?|created(?:\s+on)?|date\s*:|publi[ée](?:\s+le)?|post[ée](?:\s+le)?|ver[öo]ffentlicht(?:\s+am)?|publicado(?:\s+el)?)\b|发布时间|发布日期|发文日期|公布日期|印发日期|成文日期/i;
const FRENCH_LE_BEFORE_RE = /\ble\s+$/i;
const UPDATED_CUE_RE =
  /\b(?:(?:last\s+)?updated(?:\s+on|\s+at)?|(?:last\s+)?modified(?:\s+on|\s+at)?|(?:last\s+)?edited(?:\s+on|\s+at)?|revised(?:\s+on)?|mis[e]?\s+[àa]\s+jour(?:\s+le)?|aktualisiert(?:\s+am)?|actualizado(?:\s+el)?)\b|更新时间|修改时间|最后更新/i;
const READING_TIME_RE =
  /\b(?:\d+\s*(?:min(?:ute)?s?)\s*(?:read|to\s+read|reading)|(?:est\.?\s+)?reading\s+time|time\s+to\s+read|temps\s+de\s+lecture)\b/i;
const PRESS_DATELINE_BEFORE_RE =
  /(?:^|[\n\r])\s*(?<city>[A-Z][A-Z\s.\-]{2,30})(?:,\s*(?:[A-Z]{2}|[A-Z][a-z]{1,6}\.))?(?:\s*\([A-Za-z\s.&-]{2,30}\))?\s*(?:—|–|--|-|,)\s*$/;
const NON_CITY_CAPS = new Set([
  "ARTICLE", "BLOG", "DATE", "EDITED", "MODIFIED", "NEWS", "POSTED",
  "PUBLISHED", "RELEASE", "UPDATED", "WRITTEN",
]);
const FRENCH_EU_CONTEXT_RE = /\b(?:le|du|publi[ée]|post[ée]|par|mis\s+[àa]\s+jour|am|vom|el)\b/i;

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

export function validateYmd(year, month, day) {
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function expandYear(rawY) {
  const y = Number.parseInt(rawY, 10);
  if (rawY.length === 4) return y >= MIN_YEAR && y <= MAX_YEAR ? y : null;
  if (rawY.length === 2) {
    if (y >= 0 && y <= 35) return 2000 + y;
    if (y >= 90 && y <= 99) return 1900 + y;
  }
  return null;
}

function parseEpochValue(raw) {
  const s = raw.trim();
  const millis = EPOCH_13_RE.test(s);
  if (!millis && !EPOCH_10_RE.test(s)) return null;
  const ms = Number(s) * (millis ? 1 : 1000);
  if (ms < MIN_EPOCH_MS || ms > MAX_EPOCH_MS) return null;
  return {
    iso: new Date(ms).toISOString().slice(0, 10), rawMatch: s,
    formatKind: millis ? "epoch_ms" : "epoch_s",
    hasPublishedCue: false, hasUpdatedCue: false, hasReadingTime: false,
    isPressDateline: false, isAmbiguous: false, start: 0, end: s.length,
  };
}

function contextFlags(text, start, end, defaultPublished = false) {
  const before = text.slice(Math.max(0, start - 50), start);
  const after = text.slice(end, Math.min(text.length, end + 50));
  const win = `${before} ${after}`;
  const hasUpdated =
    UPDATED_CUE_RE.test(before) || (!PUBLISHED_CUE_RE.test(before) && UPDATED_CUE_RE.test(after.slice(0, 25)));
  let hasPublished = defaultPublished || PUBLISHED_CUE_RE.test(before);
  if (!hasPublished && !hasUpdated) {
    hasPublished = FRENCH_LE_BEFORE_RE.test(before) || PUBLISHED_CUE_RE.test(after.slice(0, 20));
  }
  const hasReadingTime = READING_TIME_RE.test(win);
  const lineBefore = text.slice(Math.max(0, start - 80), start);
  const mPress = PRESS_DATELINE_BEFORE_RE.exec(lineBefore);
  const isPressDateline = Boolean(mPress && !NON_CITY_CAPS.has(mPress.groups.city.trim()));
  return { hasPublishedCue: hasPublished, hasUpdatedCue: hasUpdated, hasReadingTime, isPressDateline };
}

export function extractDateMentionsFromText(text) {
  if (!text) return [];
  // Reject impossible date syntaxes before entering the Unicode grammars.
  const slash = text.includes("/"), dot = text.includes("."), dash = text.includes("-");
  const spelled = /\s/.test(text) && /199\d|20[0-3]\d/.test(text);
  const cands = [];
  const push = (prio, m, iso, kind, ambig = false, defPub = false) => {
    if (iso) cands.push([prio, m.index, m.index + m[0].length, iso, m[0], kind, ambig, defPub]);
  };

  if (dash) for (const m of text.matchAll(ISO_DATETIME_RE)) {
    push(1, m, validateYmd(+m.groups.y, +m.groups.m, +m.groups.d), "iso_datetime");
  }
  if (dash || slash) for (const m of text.matchAll(ISO_DATE_RE)) {
    push(2, m, validateYmd(+m.groups.y, +m.groups.m, +m.groups.d), "iso_date");
  }
  if (/le/i.test(text)) for (const m of text.matchAll(FRENCH_LE_DMY_RE)) {
    const y = expandYear(m.groups.y);
    if (y !== null) push(2, m, validateYmd(y, +m.groups.m, +m.groups.d), "french_le_dmy", false, true);
  }
  if (spelled) for (const m of text.matchAll(MONTH_FIRST_RE)) {
    const mon = MONTH_MAP[m.groups.mon.toLowerCase()];
    if (mon) push(3, m, validateYmd(+m.groups.y, mon, +m.groups.d), "month_first");
  }
  if (spelled) for (const m of text.matchAll(DAY_FIRST_RE)) {
    const mon = MONTH_MAP[m.groups.mon.toLowerCase()];
    if (mon) push(3, m, validateYmd(+m.groups.y, mon, +m.groups.d), "day_first");
  }
  if (spelled) for (const m of text.matchAll(YEAR_FIRST_TEXT_RE)) {
    const mon = MONTH_MAP[m.groups.mon.toLowerCase()];
    if (mon) push(4, m, validateYmd(+m.groups.y, mon, +m.groups.d), "year_first_text");
  }
  if (text.includes("年") || text.includes("년")) for (const m of text.matchAll(CJK_YMD_RE)) {
    push(4, m, validateYmd(+m.groups.y, +m.groups.m, +m.groups.d), "cjk_ymd");
  }
  if (dot) for (const m of text.matchAll(DOT_YMD_RE)) {
    push(5, m, validateYmd(+m.groups.y, +m.groups.m, +m.groups.d), "dot_ymd");
  }
  if (dot) for (const m of text.matchAll(DOT_DMY_RE)) {
    push(5, m, validateYmd(+m.groups.y, +m.groups.m, +m.groups.d), "dot_dmy");
  }
  if (slash) for (const m of text.matchAll(NUMERIC_SLASH_RE)) {
    const y = expandYear(m.groups.y);
    if (y === null) continue;
    const a = +m.groups.a;
    const b = +m.groups.b;
    const beforeShort = text.slice(Math.max(0, m.index - 25), m.index);
    const hasEu = FRENCH_EU_CONTEXT_RE.test(beforeShort);
    let iso = null;
    let ambig = false;
    if (a > 12 && b >= 1 && b <= 12) iso = validateYmd(y, b, a);
    else if (b > 12 && a >= 1 && a <= 12) iso = validateYmd(y, a, b);
    else if (a >= 1 && a <= 12 && b >= 1 && b <= 12) {
      if (a === b) iso = validateYmd(y, a, b);
      else if (hasEu) iso = validateYmd(y, b, a);
      else {
        iso = validateYmd(y, a, b);
        ambig = true;
      }
    }
    push(6, m, iso, "numeric_slash", ambig);
  }

  if (spelled && !cands.length) {
    const m = MONTH_YEAR_RE.exec(text.trim());
    if (m) push(7, m, validateYmd(+m.groups.y, MONTH_MAP[m.groups.mon.toLowerCase()], 1), "month_year");
  }

  if (cands.length === 0) return [];
  cands.sort((a, b) => a[0] - b[0] || (b[2] - b[1]) - (a[2] - a[1]) || a[1] - b[1]);
  const chosen = [];
  for (const c of cands) {
    const s = c[1];
    const e = c[2];
    if (chosen.some((ch) => !(e <= ch[1] || s >= ch[2]))) continue;
    chosen.push(c);
  }
  chosen.sort((a, b) => a[1] - b[1]);
  return chosen.map(([, s, e, iso, rawMatch, formatKind, isAmbiguous, defPub]) => ({
    iso,
    rawMatch,
    formatKind,
    ...contextFlags(text, s, e, defPub),
    isAmbiguous,
    start: s,
    end: e,
  }));
}

export function parseDateString(value, { allowEpoch = true } = {}) {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (allowEpoch) {
    const ep = parseEpochValue(s);
    if (ep) return ep;
  }
  // Every supported grammar requires a four-digit year or separated digits.
  if (!/\d{4}|\d[/. -]\d/.test(s)) return null;
  const mentions = extractDateMentionsFromText(s);
  // A notice can publish a rule today that takes effect later. Exclude
  // just the effective date, even when both dates share a dateline.
  return mentions.find(({ start, end }) =>
    !/(?:施行|生效)日期[：:\s]*$/.test(s.slice(0, start)) &&
    !/^\s*起?(?:施行|生效)(?!日期)/.test(s.slice(end))
  ) ?? null;
}

export function extractDateFromElement(node) {
  const attrs = node?.attrs;
  if (!attrs) return null;
  if (attrs.datetime) {
    const p = parseDateString(attrs.datetime, { allowEpoch: true });
    if (p) return p;
  }
  const dy = attrs["data-year"];
  const dm = attrs["data-month"];
  const dd = attrs["data-day"];
  if (dy && dm && dd) {
    const y = Number.parseInt(dy.trim(), 10);
    const d = Number.parseInt(dd.trim(), 10);
    const dmClean = dm.trim();
    const m = /^\d+$/.test(dmClean)
      ? Number.parseInt(dmClean, 10)
      : (MONTH_MAP[dmClean.replace(/\.$/, "").toLowerCase()] ?? 0);
    const iso = validateYmd(y, m, d);
    if (iso) {
      return {
        iso,
        rawMatch: `${dy.trim()}-${dm.trim()}-${dd.trim()}`,
        formatKind: "data_attrs",
        hasPublishedCue: Boolean(node.context?.extractionClassFlags?.has("publish")),
        hasUpdatedCue: false,
        hasReadingTime: false,
        isPressDateline: false,
        isAmbiguous: false,
        start: 0,
        end: 0,
      };
    }
  }
  for (const key of ["content", "data-date", "data-published", "data-publish-date", "data-timestamp"]) {
    const val = attrs[key];
    if (val) {
      const p = parseDateString(val, { allowEpoch: key === "data-timestamp" });
      if (p) return p;
    }
  }
  return null;
}
