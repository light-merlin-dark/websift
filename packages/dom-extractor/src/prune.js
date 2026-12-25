import { restoreSections } from "./stream.js";

// Skip only complete auxiliary sections. Preserve every JSON-LD script
// outside those sections. Give malformed input back to the ordinary parser.
export function trimPage(s) {
  let pairs;
  const re =
    /<(?:!--|(\/?)(script|style|svg|nav|footer|noscript|form|aside)\b(?:[^>"'<]|"[^"]*"|'[^']*')*>)/gi;
  let out = "",
    pos = 0,
    tag = "",
    level = 0,
    begin = 0;
  for (let m; (m = re.exec(s)); ) {
    const t = m[2]?.toLowerCase();
    if (!t || t === "script" || t === "style") {
      if (m[1]) continue;
      // Match the first closing tag even when the publisher mixes casing.
      const close = t === "script" ? /<\/script[\t\n\f\r ]*>/gi
        : t ? /<\/style[\t\n\f\r ]*>/gi : /-->/g;
      close.lastIndex = re.lastIndex;
      const match = close.exec(s);
      if (!match) return s;
      const j = match.index;
      if (pairs !== null && t === "script" && !tag && !/ld\+json/i.test(m[0])) {
        // The first call can follow the inline definition of the helper.
        const tail = s.slice(Math.max(re.lastIndex, j - 128), j);
        const call = tail.includes("$R") &&
          /(?:^|;)\$R(?:C\("(B:\w+)","(S:\w+)"|S\("(S:\w+)","(P:\w+)")\);?\s*$/.exec(tail);
        if (call) {
          pairs ??= new Map();
          pairs.set(call[2] || call[3], call[1] || call[4]);
          // Bound the second parsing pass and recursion on large app shells.
          if (pairs.size > 64) pairs = null;
        }
      }
      re.lastIndex = close.lastIndex;
      if (!tag && (!t || !/ld\+json/i.test(m[0]))) {
        out += s.slice(pos, m.index);
        pos = re.lastIndex;
      }
      continue;
    }
    if (!tag) {
      if (m[1] || m[0].endsWith("/>")) continue;
      tag = t;
      level = 1;
      begin = m.index;
      out += s.slice(pos, m.index);
    } else if (t === tag) {
      if (!m[1]) level++;
      else if (!--level) {
        // Some server-rendered sites wrap the entire document in a single form.
        const section = s.slice(begin, re.lastIndex);
        if (
          /<(?:article|main)\b/i.test(section) ||
          // A print/share wrapper can contain a story and only hidden state.
          (t === "form" && (section.length > 12000 ||
            (/<p\b/i.test(section) &&
             !/<(?:button|textarea|select)\b|<input\b(?![^>]*\btype\s*=\s*(?:"hidden"|'hidden'|hidden(?=[\s/>])))/i.test(section)))) ||
          (t === "footer" && /author|byline|ld\+json/i.test(section))
        )
          out += section;
        else out += " ";
        tag = "";
        pos = re.lastIndex;
      }
    }
  }
  if (tag) return s;
  const page = out + s.slice(pos);
  return pairs ? restoreSections(page, pairs) : page;
}
