// SPDX-License-Identifier: MIT
//! DOM identity is retained only for the duration of inference.
use super::{Block, Document};
use std::collections::HashMap;

fn flag(value: bool) -> f64 { u8::from(value) as f64 }

fn label(s: &str) -> bool {
    let t = s.to_ascii_lowercase();
    ["related", "you may also", "you might also", "read more", "read also", "subscribe",
     "sign up", "more from", "more like", "share this", "share on", "recommended", "advertisement"]
        .iter().any(|&prefix| t.strip_prefix(prefix).is_some_and(|tail| {
            !tail.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        }))
}

pub(crate) fn tag_counts(doc: &Document) -> [f64; 2] {
    let d = &doc.0;
    let body = d.iter().position(|v| v.tag == "body").unwrap_or(0);
    let mut counts = [0.0_f64; 2];
    for v in &d[body..d[body].end] {
        if v.skip { continue; }
        match v.tag.as_str() {
            "article" => counts[0] += 1.0,
            "time" => counts[1] += 1.0,
            _ => (),
        }
    }
    counts.map(f64::ln_1p)
}

pub(crate) fn fill(doc: &Document, ids: &[usize], blocks: &[Block], rows: &mut [Vec<f64>]) {
    let d = &doc.0;
    let mut stats = HashMap::<usize, [usize; 5]>::new();
    let mut total = 0;
    let path = |id| std::iter::successors(Some(id), |&j: &usize| {
        let p = d[j].parent;
        (p != 0).then_some(p)
    }).take(7);
    for (&id, b) in ids.iter().zip(blocks) {
        let w = b.word_count;
        let prose = w >= 12 && !b.context.in_nav && !b.context.is_hidden
            && (b.link_word_count as f64) < w as f64 * 0.35;
        let p = if prose { w } else { 0 };
        total += p;
        for j in path(id) {
            let v = stats.entry(j).or_default();
            v[0] += w;
            v[1] += b.link_word_count;
            v[2] += p;
            v[3] += 1;
            v[4] += usize::from(prose);
        }
    }
    let mut cls = String::new();
    for (i, (&id, b)) in ids.iter().zip(blocks).enumerate() {
        let mut ancestors = [id; 7];
        let mut article = false;
        cls.clear();
        for (k, j) in path(id).enumerate() {
            ancestors[k..].fill(j);
            article |= d[j].tag == "article";
            if k < 5 {
                for key in ["class", "id"] {
                    cls.push_str(d[j].a(key));
                    cls.push(' ');
                }
            }
        }
        cls.make_ascii_lowercase();
        let g = &mut rows[i][438..467];
        for (dst, k) in g.as_chunks_mut::<5>().0.iter_mut().zip([1, 2, 4, 6]) {
            let [w, l, p, n, c] = stats[&ancestors[k]];
            dst.copy_from_slice(&[(w as f64).ln_1p(), l as f64 / w.max(1) as f64,
                p as f64 / total.max(1) as f64, (n as f64).ln_1p(), c as f64 / n as f64]);
        }
        let has = |keys: &[&str]| flag(keys.iter().any(|&key| cls.contains(key)));
        let content = [("article", "body"), ("entry", "content"), ("post", "content"),
            ("story", "body"), ("rich", "text"), ("article", "content"), ("post", "body"),
            ("content", "body"), ("article", "text")].iter().any(|&(a, z)| {
                cls.match_indices(a).any(|(pos, _)| cls[pos+a.len()..]
                    .get(1..).is_some_and(|tail| tail.starts_with(z)))
            });
        let sibling = |j: usize| d[ids[j]].parent == d[id].parent;
        g[20..].copy_from_slice(&[
            has(&["related", "recommend", "latest", "trending", "popular", "newsletter", "promo",
                "sidebar", "widget", "breadcrumb", "dialog", "cookie", "carousel", "gallery", "advert", "footer", "more-post"]),
            flag(content || cls.contains("richtext") || cls.contains("prose")),
            has(&["caption", "credit", "photo", "image", "figure"]),
            has(&["author", "byline", "publish", "metadata", "contributor"]),
            flag(label(&b.text)), flag(b.text.ends_with(['.', '!', '?', '”', '’', '"', '。'])),
            flag(article), flag(i > 0 && sibling(i-1)), flag(i+1 < ids.len() && sibling(i+1)),
        ]);
    }
}
