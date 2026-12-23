// SPDX-License-Identifier: MIT
//! Conservative pre-parser for auxiliary sections and React's streamed HTML.
//! All splice positions are byte offsets at ASCII delimiters. JS length limits
//! are the exceptions: those count UTF-16 code units.

const MAX_PAIRS: usize = 64;
const MAX_DEPTH: usize = 4096;
const AUX: [&str; 8] = ["script", "style", "svg", "nav", "footer", "noscript", "form", "aside"];

type Pairs<'a> = Vec<(&'a str, &'a str)>;

/// Remove complete auxiliary sections and replay explicit React helper calls.
/// On an unfinished section, return the entire input, including earlier scripts.
pub fn trim_page(html: &str) -> String {
    process(html, true).unwrap_or_else(|| html.to_owned())
}

/// Replay the same calls on the original markup without stripping auxiliary
/// sections or scripts. Neither entry point evaluates any script content.
pub fn replay_stream(html: &str) -> String {
    process(html, false).unwrap_or_else(|| html.to_owned())
}

fn word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn valid_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix)
        .is_some_and(|s| !s.is_empty() && s.bytes().all(word))
}

fn call(body: &str) -> Option<(&str, &str)> {
    // A split surrogate at the left edge of the JS slice would prevent a
    // match at ^, but cannot affect a match after a semicolon.
    let mut units = 0;
    let mut start = body.len();
    let mut split = false;
    for (i, c) in body.char_indices().rev() {
        units += c.len_utf16();
        if units > 128 {
            split = units == 129 && c.len_utf16() == 2;
            break;
        }
        start = i;
    }
    let tail = body[start..].trim_end_matches(|c: char| {
        (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
    });
    let tail = tail.strip_suffix(';').unwrap_or(tail);
    let suffix = match tail.rsplit_once(';') {
        Some((_, s)) => s,
        None if !split => tail,
        None => return None,
    };
    let args = suffix.strip_suffix("\")")?;
    if let Some(args) = args.strip_prefix("$RC(\"") {
        let (dst, src) = args.split_once("\",\"")?;
        (valid_id(dst, "B:") && valid_id(src, "S:")).then_some((src, dst))
    } else {
        let (src, dst) = args.strip_prefix("$RS(\"")?.split_once("\",\"")?;
        (valid_id(dst, "P:") && valid_id(src, "S:")).then_some((src, dst))
    }
}

fn name_at(s: &str, name: &str) -> bool {
    s.get(..name.len()).is_some_and(|v| v.eq_ignore_ascii_case(name))
        && !s.as_bytes().get(name.len()).is_some_and(|&b| word(b))
}

fn keep_section(tag: &str, s: &str) -> bool {
    if s.split('<').skip(1).any(|v| name_at(v, "article") || name_at(v, "main")) {
        return true;
    }
    match tag {
        "form" => s.encode_utf16().take(12001).count() > 12000,
        "footer" => {
            let lower = s.to_ascii_lowercase();
            ["author", "byline", "ld+json"].iter().any(|v| lower.contains(*v))
        }
        _ => false,
    }
}

// Bound rescans of malformed tags with overlapping quoted strings. A budget
// exhaustion is treated like any other incomplete region, never a partial edit.
fn aux_end(s: &str, budget: &mut usize) -> Result<Option<usize>, ()> {
    let mut quote = 0;
    for (i, b) in s.bytes().enumerate() {
        *budget = budget.checked_sub(1).ok_or(())?;
        if quote != 0 {
            if quote == b {
                quote = 0;
            }
        } else {
            match b {
                b'\'' | b'"' => quote = b,
                b'<' => break,
                b'>' => return Ok(Some(i + 1)),
                _ => {}
            }
        }
    }
    Ok(None)
}

fn process(html: &str, prune: bool) -> Option<String> {
    let mut pairs = Pairs::new();
    let mut out = String::new();
    let (mut cursor, mut copied, mut begin) = (0, 0, 0);
    let mut active = "";
    let mut depth = 0usize;
    let mut budget = html.len().saturating_mul(4);
    while let Some(offset) = html[cursor..].find('<') {
        let open = cursor + offset;
        cursor = open + 1;
        let rest = &html[cursor..];
        let closing = rest.starts_with('/');
        let name = rest.strip_prefix('/').unwrap_or(rest);
        let comment = rest.starts_with("!--");
        let tag = if comment {
            cursor += 3;
            ""
        } else {
            let Some(tag) = AUX.into_iter().find(|t| name_at(name, t)) else {
                continue;
            };
            let Some(len) = aux_end(rest, &mut budget).ok()? else {
                continue;
            };
            cursor += len;
            tag
        };
        if comment || matches!(tag, "script" | "style") {
            if closing {
                continue;
            }
            // The reference searches for a literal lowercase raw-text end.
            let end = match tag {
                "script" => "</script>",
                "style" => "</style>",
                _ => "-->",
            };
            let close = cursor + html[cursor..].find(end)?;
            if active.is_empty() && !html[open..cursor].to_ascii_lowercase().contains("ld+json") {
                if tag == "script" && pairs.len() <= MAX_PAIRS {
                    if let Some((src, dst)) = call(&html[cursor..close]) {
                        // Map.set overwrites the value but preserves insertion order.
                        if let Some(pair) = pairs.iter_mut().find(|p| p.0 == src) {
                            pair.1 = dst;
                        } else {
                            pairs.push((src, dst));
                        }
                    }
                }
                if prune {
                    out.push_str(&html[copied..open]);
                    copied = close + end.len();
                }
            }
            cursor = close + end.len();
        } else if active.is_empty() {
            if !closing && !html[open..cursor].ends_with("/>") {
                active = tag;
                depth = 1;
                begin = open;
            }
        } else if tag == active {
            if !closing {
                depth += 1;
                continue;
            }
            depth -= 1;
            if depth == 0 {
                if prune && !keep_section(tag, &html[begin..cursor]) {
                    out.push_str(&html[copied..begin]);
                    out.push(' ');
                    copied = cursor;
                }
                active = "";
            }
        }
    }
    if !active.is_empty() {
        return None;
    }
    out.push_str(&html[copied..]);
    if !pairs.is_empty() && pairs.len() <= MAX_PAIRS {
        if let Some(restored) = restore(&out, &pairs) {
            return Some(restored);
        }
    }
    Some(out)
}

#[derive(Clone, Copy)]
struct Span {
    open: usize,
    start: usize,
    close: usize,
    end: usize,
}

fn space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\r' | '\n' | '\x0c')
}

// Read the first id and hidden attributes, preserving raw entity text. As in
// htmlparser2 HTML mode, an unquoted attribute can include a trailing slash.
fn attributes(mut s: &str) -> Option<(&str, Option<&str>, bool)> {
    let mut id = None;
    let mut hidden = None;
    loop {
        s = s.trim_start_matches(|c| space(c) || c == '/');
        if let Some(rest) = s.strip_prefix('>') {
            return Some((rest, id, hidden == Some("")));
        }
        let len = s.find(|c| space(c) || matches!(c, '=' | '/' | '>'))?;
        if len == 0 {
            s = &s[1..]; // stray '='
            continue;
        }
        let key = &s[..len];
        s = s[len..].trim_start_matches(space);
        let mut value = "";
        if let Some(rest) = s.strip_prefix('=') {
            s = rest.trim_start_matches(space);
            if let Some(q @ ('\'' | '"')) = s.chars().next() {
                (value, s) = s[1..].split_once(q)?;
            } else {
                let n = s.find(|c| space(c) || c == '>')?;
                (value, s) = s.split_at(n);
            }
        }
        if key.eq_ignore_ascii_case("id") && id.is_none() {
            id = Some(value);
        } else if key.eq_ignore_ascii_case("hidden") && hidden.is_none() {
            hidden = Some(value);
        }
    }
}

fn raw_end(s: &str, tag: &str) -> Option<usize> {
    for (pos, _) in s.match_indices("</") {
        let rest = &s[pos + 2..];
        if rest.get(..tag.len()).is_some_and(|t| t.eq_ignore_ascii_case(tag))
            && rest[tag.len()..].starts_with(|c| space(c) || c == '>')
        {
            return Some(pos + rest.find('>')? + 3);
        }
    }
    None
}

fn restore(html: &str, pairs: &[(&str, &str)]) -> Option<String> {
    let mut segments = vec![None; pairs.len()];
    let mut slots = vec![None; pairs.len()];
    // Only div and template can produce edits. Pop intervening frames as
    // implied closes, which do not count as complete sections.
    let mut stack: Vec<(bool, Option<usize>, usize, usize)> = Vec::new();
    let mut counts = [0usize; 2];
    let mut cursor = 0;
    while let Some(offset) = html[cursor..].find('<') {
        let open = cursor + offset;
        cursor = open + 1;
        let rest = &html[cursor..];
        if let Some(comment) = rest.strip_prefix("!--") {
            cursor += 3 + comment.find("-->")? + 3;
            continue;
        }
        if rest.starts_with(['!', '?']) {
            cursor += rest.find('>')? + 1;
            continue;
        }
        let closing = rest.starts_with('/');
        let name = rest.strip_prefix('/').unwrap_or(rest);
        if !name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) {
            continue;
        }
        let n = name.find(|c| space(c) || c == '/' || c == '>')?;
        let tag = &name[..n];
        let slot = tag.eq_ignore_ascii_case("template");
        let relevant = slot || tag.eq_ignore_ascii_case("div");
        if closing {
            cursor += rest.find('>')? + 1;
            if relevant && counts[slot as usize] != 0 {
                if let Some(i) = stack.iter().rposition(|f| f.0 == slot) {
                    let (_, index, begin, start) = stack[i];
                    for frame in stack.drain(i..) {
                        counts[frame.0 as usize] -= 1;
                    }
                    if let Some(index) = index {
                        let records = if slot { &mut slots } else { &mut segments };
                        records[index] = Some(Span { open: begin, start, close: open, end: cursor });
                    }
                }
            }
            continue;
        }
        let (after, id, hidden) = attributes(&name[n..])?;
        cursor = html.len() - after.len();
        if relevant {
            if stack.len() == MAX_DEPTH {
                return None;
            }
            let index = id.and_then(|id| {
                if slot {
                    pairs.iter().position(|p| p.1 == id)
                } else if hidden {
                    pairs.iter().position(|p| p.0 == id)
                } else {
                    None
                }
            });
            counts[slot as usize] += 1;
            stack.push((slot, index, open, cursor));
        } else if ["script", "style", "textarea", "title"].iter().any(|t| tag.eq_ignore_ascii_case(t)) {
            cursor += raw_end(after, tag)?;
        }
    }

    let mut edits = Vec::new();
    for (i, (_, target)) in pairs.iter().enumerate() {
        let index = pairs.iter().position(|p| p.1 == *target)?;
        if let (Some(src), Some(dst)) = (segments[i], slots[index]) {
            if dst.end <= src.open {
                slots[index] = None;
                edits.push((dst, Some(src)));
                edits.push((src, None));
            }
        }
    }
    if edits.is_empty() {
        return None;
    }
    edits.sort_unstable_by_key(|e| e.0.open);
    // Pause the parent while emitting a segment body. Forward-only links,
    // single-use edits and the pair cap bound both work and nesting. No
    // recursion or intermediate expanded strings, even for nested slots.
    let mut out = String::with_capacity(html.len());
    let mut pending = vec![(0, html.len())];
    while let Some((mut start, end)) = pending.pop() {
        for (span, source) in &mut edits {
            if span.open < start || span.end > end {
                continue;
            }
            out.push_str(&html[start..span.open]);
            start = span.end;
            if let Some(src) = source.take() {
                pending.push((start, end));
                pending.push((src.start, src.close));
                start = end;
                break;
            }
        }
        out.push_str(&html[start..end]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SLOT: &str = "<template id='B:x'></template>";
    const SRC: &str = "<div hidden id=S:x>文🌿</div>";
    const CALL: &str = r#"<script>$RC("B:x","S:x")</script>"#;

    #[test]
    fn sections_and_raw_text() {
        let s = "é<!-- <nav> --><NAV x='>'><nav>n</nav><script></nav></script></NAV>界<style>abc</style><svg/><aside>x</aside>";
        assert_eq!(trim_page(s), "é 界<svg/> ");
        for s in ["<form><main-x></main-x></form>", "<aside><ARTICLE/></aside>",
                  "<footer>ByLine<script>x</script></footer>", "<script type='application/LD+JSON'>{}</script>"] {
            assert_eq!(trim_page(s), s);
        }
        assert_eq!(trim_page("<footer><mainland/></footer>"), " ");
    }

    #[test]
    fn form_counts_utf16() {
        let body = "🌳".repeat(5993);
        assert_eq!(trim_page(&format!("<form>{body}a</form>")), " ");
        let s = format!("<form>{body}ab</form>");
        assert_eq!(trim_page(&s), s);
    }

    #[test]
    fn rollback_all_edits_on_incomplete_region() {
        for tail in ["<!--", "<style>", "<script>x</SCRIPT>", "<nav><nav/></nav>"] {
            let s = format!("{SLOT}{SRC}{CALL}<aside>noise</aside>{tail}");
            assert_eq!(trim_page(&s), s);
        }
    }

    #[test]
    fn replay_only_explicit_forward_calls() {
        let s = format!("λ{SLOT}☃{SRC}{CALL}");
        assert_eq!(trim_page(&s), "λ文🌿☃");
        assert_eq!(replay_stream(&s), format!("λ文🌿☃{CALL}"));
        let backward = format!("{SRC}{SLOT}");
        assert_eq!(trim_page(&format!("{backward}{CALL}")), backward);
        let visible = format!("{SLOT}<div hidden=hidden id=S:x>x</div>");
        assert_eq!(trim_page(&format!("{visible}{CALL}")), visible);
        let bare = format!("{SLOT}{SRC}");
        assert_eq!(trim_page(&bare), bare);
        assert_eq!(trim_page(&format!("{bare}<nav>{CALL}</nav>")), format!("{bare} "));
    }

    #[test]
    fn helper_grammar_and_tail_limit() {
        let rc = r#"$RC("B:x","S:x")"#;
        assert_eq!(call(&format!("fn();{rc}; \n")), Some(("S:x", "B:x")));
        assert_eq!(call(r#"$RS("S:a1","P:_")"#), Some(("S:a1", "P:_")));
        assert_eq!(call(&format!("{rc}{}", " ".repeat(128 - rc.len()))), Some(("S:x", "B:x")));
        assert_eq!(call(&format!("{rc}{}", " ".repeat(129 - rc.len()))), None);
        for invalid in [r#"$RC("B:x", "S:x")"#, r#"$RC("B:x","S:é")"#, r#" $RC("B:x","S:x")"#, r#"$RC("B:x","S:x");run()"#] {
            assert_eq!(call(invalid), None);
        }
    }

    #[test]
    fn nested_splices_and_duplicate_target() {
        let page = format!(r#"{SLOT}Z<DIV HIDDEN="" ID='S:x'>A<template id=P:y></template>B</DIV><div hidden id=S:y>C</div>{CALL}<script>$RS("S:y","P:y")</script>"#);
        assert_eq!(trim_page(&page), "ACBZ");
        let extra = "<div hidden id=S:z>D</div>";
        let page = format!(r#"{SLOT}{SRC}{extra}{CALL}<script>$RC("B:x","S:z")</script>"#);
        assert_eq!(trim_page(&page), format!("文🌿{extra}"));
    }

    #[test]
    fn bounds_replay_work() {
        let mut page = format!("{SLOT}{SRC}{CALL}");
        for i in 1..MAX_PAIRS {
            page.push_str(&format!(r#"<script>$RC("B:{i}","S:{i}")</script>"#));
        }
        assert_eq!(trim_page(&page), "文🌿");
        page.push_str(r#"<script>$RC("B:extra","S:extra")</script>"#);
        assert_eq!(trim_page(&page), format!("{SLOT}{SRC}"));
        let deep = format!("{}{}{}", "<div>".repeat(MAX_DEPTH), SLOT, SRC);
        assert_eq!(trim_page(&format!("{deep}{CALL}")), deep);
    }
}
