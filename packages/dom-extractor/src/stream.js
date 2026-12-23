import { Parser } from "htmlparser2";

// React can send article sections after the page shell, in hidden containers.
// Replay only explicit segment-to-placeholder pairs. Never run page code.
export function restoreSections(html, pairs) {
  const segments = new Map(), slots = new Map(), stack = [];
  const parser = new Parser({
    onopentag(tag, attrs) {
      const { id } = attrs;
      let start;
      if (tag === "template" && /^[BP]:\w+$/.test(id))
        start = parser.startIndex;
      if (tag === "div" && attrs.hidden === "" && pairs.has(id))
        start = parser.endIndex + 1;
      stack.push(start == null ? null : { start, id, open: parser.startIndex });
    },
    onclosetag(tag, implied) {
      const record = stack.pop();
      if (!record || implied) return;
      record.end = parser.endIndex + 1;
      record.close = parser.startIndex;
      if (tag === "template") slots.set(record.id, record);
      else segments.set(record.id, record);
    },
  }, { decodeEntities: false });
  parser.end(html);
  // Offsets are relative to the original string. Splice nested slots while
  // rendering their parent. Only accept forward references, once per segment.
  const changes = [];
  for (const [id, target] of pairs) {
    const src = segments.get(id), dst = slots.get(target);
    if (!src || !dst || dst.end > src.open || dst.used) continue;
    dst.used = true;
    changes.push({ ...dst, src }, src);
  }
  changes.sort((a, b) => a.open - b.open);
  function render(start, end) {
    let text = "";
    for (const e of changes) {
      if (e.open < start || e.end > end) continue;
      text += html.slice(start, e.open);
      if (e.src && !e.src.used) {
        e.src.used = true;
        text += render(e.src.start, e.src.close);
      }
      start = e.end;
    }
    return text + html.slice(start, end);
  }
  return render(0, html.length);
}
