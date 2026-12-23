// Summarize nearby DOM containers as well as sequential neighborhoods.
// A whole sidebar and the post can each contain long contiguous paragraphs.
export function geometry(blocks) {
  const stats = new Map(),
    paths = [];
  let total = 0;
  for (const b of blocks) {
    const path = [b.element, ...b.element.ancestors().slice(0, 6)];
    paths.push(path);
    const prose =
      b.wordCount >= 12 &&
      !b.context.inNav &&
      !b.context.isHidden &&
      b.linkWordCount < b.wordCount * 0.35
        ? b.wordCount
        : 0;
    total += prose;
    for (const a of path) {
      const v = stats.get(a) || [0, 0, 0, 0, 0];
      v[0] += b.wordCount;
      v[1] += b.linkWordCount;
      v[2] += prose;
      v[3] += 1;
      v[4] += +(prose > 0);
      stats.set(a, v);
    }
  }
  return blocks.map((b, i) => {
    const path = paths[i],
      x = [];
    for (const k of [1, 2, 4, 6]) {
      const [w, l, p, n, c] = stats.get(path[Math.min(path.length - 1, k)]);
      x.push(
        Math.log1p(w),
        l / (w || 1),
        p / (total || 1),
        Math.log1p(n),
        c / n,
      );
    }
    const cls = path
      .slice(0, 5)
      .map((a) => (a.attrs.class || "") + " " + (a.attrs.id || ""))
      .join(" ");
    x.push(
      +/related|recommend|latest|trending|popular|newsletter|promo|sidebar|widget|breadcrumb|dialog|cookie|carousel|gallery|advert|footer|more-post/i.test(
        cls,
      ),
      +/article.body|entry.content|post.content|story.body|rich.?text|prose|article.content|post.body|content.body|article.text/i.test(
        cls,
      ),
      +/caption|credit|photo|image|figure/i.test(cls),
      +/author|byline|publish|metadata|contributor/i.test(cls),
      +/^(?:related|you (?:may|might) also|read (?:more|also)|subscribe|sign up|more (?:from|like)|share (?:this|on)|recommended|advertisement)\b/i.test(
        b.text,
      ),
      +/[.!?”’"。]$/.test(b.text),
      +path.some((a) => a.tag === "article"),
      +(i > 0 && path[1] === paths[i - 1][1]),
      +(i + 1 < blocks.length && path[1] === paths[i + 1][1]),
    );
    return x;
  });
}
// Append only once, after computing the 438 v5 window features.
export function augment(x, g) {
  const n = g.length,
    stride = 438 + 29;
  const out = new Float32Array(n * stride);
  for (let i = 0; i < n; i++) {
    out.set(x.subarray(i * 438, i * 438 + 438), i * stride);
    out.set(g[i], i * stride + 438);
  }
  return out;
}
