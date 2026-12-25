// SPDX-License-Identifier: MIT
//! Score filtering, duplicate suppression and rendering for extracted blocks.

use crate::{html::Block, Error, ExtractMode};
use std::collections::HashMap;

fn level(tag: &str) -> Option<u8> {
    match tag.as_bytes() {
        [b'h', n @ b'1'..=b'6'] => Some(*n - b'0'),
        _ => None,
    }
}

/// Return block indices in document order. Score vectors must align with the blocks.
pub fn choose_blocks(
    b: &[Block],
    p: &[f64],
    cut: f64,
    span: Option<&[f64]>,
    mode: ExtractMode,
) -> Result<Vec<usize>, Error> {
    let invalid = |scores: &[f64]| scores.len() != b.len() || scores.iter().any(|x| !x.is_finite());
    if !cut.is_finite() || invalid(p) || span.is_some_and(invalid) {
        return Err(Error::InvalidInput);
    }
    let main = mode == ExtractMode::MainContent;
    let mut out: Vec<usize> = Vec::new();
    for (i, v) in b.iter().enumerate() {
        let last = out.last().copied();
        let support = span.map(|s| s[i]);
        // A selected subheading can anchor the next table in a series.
        if v.tag == "table"
            && last.is_some_and(|j| j + 1 == i && matches!(level(&b[j].tag), Some(2..=6)))
            && ((i >= 2 && b[i - 2].tag == "table") || b.get(i + 2).is_some_and(|t| t.tag == "table"))
            && v.word_count >= 40
            && (v.link_word_count as f64) < 0.1 * v.word_count as f64
            && !v.context.is_hidden
            && p[i] > 0.1
            && support.is_some_and(|s| s >= 0.45)
        {
            out.push(i);
            continue;
        }
        if p[i] < cut && !(support.is_some_and(|s| s > 0.95) && p[i] > 0.42) {
            continue;
        }
        if support.is_some_and(|s| s < 0.5) && p[i] < 0.82 {
            continue;
        }
        if !main && last.is_some_and(|j| i - j > 16) && p[i] < 0.72 {
            continue;
        }
        if !v.context.in_article
            && v.context.extraction_class_flags.contains("author")
            && v.tag == "p"
            && v.word_count > 12
            && p[i] < 0.86
        {
            continue;
        }
        if !main && v.link_word_count == v.word_count && v.tag == "p" && v.teaser && v.link_word_count > 0 {
            continue;
        }
        out.push(i);
    }
    if out.is_empty() {
        // Fall back to one substantial article block only if nothing scored.
        return Ok(b.iter().position(|v| {
            v.word_count >= 100
                && (v.link_word_count as f64) < 0.25 * v.word_count as f64
                && v.context.in_article
                && v.context.chrome_class_flags.is_empty()
        }).into_iter().collect());
    }
    let prose: Vec<_> = out.iter().copied().filter(|&i| {
        let flags = &b[i].context.chrome_class_flags;
        (main || !flags.contains("comment")) && !flags.contains("related")
    }).collect();
    if prose.iter().fold(0usize, |n, &i| n.saturating_add(b[i].word_count)) >= 100 {
        out = prose;
    }
    let deduped = collapse_copies(b, &remove_repeated_runs(b, &out));
    Ok(trim_peripheral_edges(b, &deduped, p))
}

fn trim_peripheral_edges(blocks: &[Block], selected: &[usize], scores: &[f64]) -> Vec<usize> {
    let mut first: Option<usize> = None;
    let mut last: usize = 0;
    let mut words: usize = 0;
    for &i in selected {
        let b = &blocks[i];
        if b.word_count < 15
            || b.link_word_count * 4 >= b.word_count
            || !b.context.chrome_class_flags.is_empty()
            || b.context.is_hidden
        {
            continue;
        }
        if b.tag == "table" {
            if b.word_count < 80 || scores[i] < 0.7 {
                continue;
            }
        } else if !matches!(b.tag.as_str(), "p" | "div" | "#inline" | "blockquote") || scores[i] < 0.85 {
            continue;
        }
        if first.is_none() {
            first = Some(i);
        }
        last = i;
        words = words.saturating_add(b.word_count.saturating_sub(b.link_word_count));
    }
    let Some(first) = first else {
        return selected.to_vec();
    };
    if words < 80 {
        return selected.to_vec();
    }
    let peripheral = |i: usize, anchor: usize| {
        let b = &blocks[i];
        let c = &b.context;
        let flags = &c.chrome_class_flags;
        if c.in_nav
            || c.in_footer
            || c.in_aside
            || flags.contains("footer")
            || flags.contains("sidebar")
            || flags.contains("menu")
            || flags.contains("related")
        {
            return true;
        }
        b.tag == "table"
            && !c.in_article
            && b.parent_id != blocks[anchor].parent_id
            && b.link_count >= 3
            && b.link_word_count * 2 >= b.word_count
            && !b.table_semantics
    };
    let mut lo = 0;
    let mut hi = selected.len();
    while lo < hi && selected[lo] < first && peripheral(selected[lo], first) {
        lo += 1;
    }
    while hi > lo && selected[hi - 1] > last && peripheral(selected[hi - 1], last) {
        hi -= 1;
    }
    selected[lo..hi].to_vec()
}

// Positions in seen refer to the original selection, not the shortened result.
fn remove_repeated_runs(b: &[Block], indices: &[usize]) -> Vec<usize> {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    let mut kept = Vec::new();
    let mut i = 0;
    while i < indices.len() {
        let v = &b[indices[i]];
        if let Some(&prev) = seen.get(v.text.as_str()) {
            if !v.text.is_empty() && v.word_count >= 3 {
                let mut n = 0;
                let mut words = 0usize;
                while n < 256 && i + n < indices.len() && prev + n < i
                    && b[indices[i + n]].text == b[indices[prev + n]].text
                {
                    words = words.saturating_add(b[indices[i + n]].word_count);
                    n += 1;
                }
                if n >= 3 && words >= 35 {
                    i += n;
                    continue;
                }
            }
        }
        seen.insert(&v.text, i);
        kept.push(indices[i]);
        i += 1;
    }
    kept
}

fn collapse_copies(b: &[Block], indices: &[usize]) -> Vec<usize> {
    let mut result: Vec<usize> = Vec::new();
    for &i in indices {
        let v = &b[i];
        if i > 0 && v.tag == "p" && v.word_count >= 8 {
            let heading = &b[i - 1];
            if !heading.context.is_hidden && heading.link_word_count == 0 && heading.word_count <= 12
                && (heading.tag == "div" || level(&heading.tag).is_some())
            {
                let same = |j: usize| {
                    j > 0 && b.get(j).is_some_and(|other| other.text == v.text) && b[j - 1].text == heading.text
                };
                let selected = result.last() == Some(&(i - 1));
                let previous = result.iter().nth_back(usize::from(selected));
                if previous.is_some_and(|&j| matches!(i - j, 2 | 3) && same(j)) {
                    if selected {
                        result.pop();
                    }
                    continue;
                }
                if !selected && (same(i + 2) || same(i + 3)) {
                    result.push(i - 1);
                }
            }
        }
        result.push(i);
    }
    result
}

/// Render uniform tables without the classifier's repeated column labels.
pub fn body_text_of(v: &Block) -> String {
    if v.tag == "table" && v.text.starts_with("- ") && v.text.contains("\n  - ") {
        let text = v.rows.iter().filter(|r| !r.is_empty()).map(|r| r.join(" | ")).collect::<Vec<_>>().join("\n");
        if !text.is_empty() {
            return text;
        }
    }
    v.text.clone()
}

fn markdown_table(v: &Block) -> String {
    let Some(width) = v.rows.iter().map(Vec::len).max() else {
        return body_text_of(v);
    };
    let mut lines = Vec::new();
    for (i, row) in v.rows.iter().enumerate() {
        let mut cells: Vec<_> = row.iter().map(|s| s.replace('|', "\\|")).collect();
        cells.resize(width, String::new());
        lines.push(format!("| {} |", cells.join(" | ")));
        if i == 0 {
            lines.push(format!("| {} |", vec!["---"; width].join(" | ")));
        }
    }
    lines.join("\n")
}

// ECMAScript trim includes BOM but not NEXT LINE.
fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

fn markdown_inline(v: &Block) -> String {
    let mut normalized = String::new();
    for c in v.md_inline.chars() {
        if matches!(c, ' ' | '\t') {
            if !normalized.ends_with(' ') {
                normalized.push(' ');
            }
        } else {
            normalized.push(c);
        }
    }
    let mut txt = trim(&normalized);
    if txt.is_empty() {
        txt = &v.text;
    }
    match v.tag.as_str() {
        "li" => format!("- {txt}"),
        "blockquote" => format!("> {}", txt.replace('\n', "\n> ")),
        tag => match level(tag) {
            Some(n) => format!("{} {txt}", "#".repeat(n.into())),
            None => txt.to_owned(),
        },
    }
}

/// Render selected blocks in the supplied order, skipping missing or empty blocks.
pub fn render_markdown(blocks: &[Block], indices: &[usize]) -> Option<String> {
    let mut parts = Vec::new();
    for &i in indices {
        let Some(v) = blocks.get(i) else { continue };
        if v.text.is_empty() {
            continue;
        }
        parts.push(match v.tag.as_str() {
            "pre" => format!("```\n{}\n```", v.text),
            "table" => markdown_table(v),
            _ => markdown_inline(v),
        });
    }
    let joined = parts.join("\n\n");
    let text = trim(&joined);
    (!text.is_empty()).then(|| text.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::html::{extract_blocks, parse_html};
    use ExtractMode::{Article, MainContent};

    fn paragraph() -> Block {
        extract_blocks(&parse_html("<article><p>One two three four five six seven eight nine ten eleven twelve.</p></article>"))
            .into_iter().find(|v| v.tag == "p").unwrap()
    }

    #[test]
    fn checks_alignment_and_finite_inputs() {
        let b = [paragraph()];
        for result in [
            choose_blocks(&b, &[], 0.5, None, Article),
            choose_blocks(&b, &[1.0], 0.5, Some(&[]), Article),
            choose_blocks(&b, &[f64::NAN], 0.5, None, Article),
            choose_blocks(&b, &[1.0], f64::INFINITY, None, Article),
            choose_blocks(&b, &[1.0], 0.5, Some(&[f64::NEG_INFINITY]), Article),
        ] {
            assert!(matches!(result, Err(Error::InvalidInput)));
        }
    }

    #[test]
    fn span_thresholds_are_strict() {
        let b = vec![paragraph(); 5];
        let p = [0.42, 0.43, 0.43, 0.81, 0.82];
        let span = [1.0, 0.95, 0.96, 0.49, 0.49];
        assert_eq!(choose_blocks(&b, &p, 0.6, Some(&span), Article).unwrap(), [2, 4]);
    }

    #[test]
    fn duplicate_runs_need_at_least_35_words() {
        let mut b = vec![paragraph(); 3];
        for (i, v) in b.iter_mut().enumerate() {
            v.text.push_str(&i.to_string());
            v.word_count = 12;
        }
        b.extend_from_within(..);
        let select = |b: &[Block]| choose_blocks(b, &[1.0; 6], 0.5, None, Article).unwrap();
        assert_eq!(select(&b), [0, 1, 2]);
        b[5].word_count = 10;
        assert_eq!(select(&b), [0, 1, 2, 3, 4, 5]);
    }

    #[test]
    fn repeated_cards_restore_only_first_heading() {
        let p = paragraph();
        let mut h = p.clone();
        h.tag = "h2".into();
        h.text = "Heading".into();
        h.word_count = 1;
        let b = [h.clone(), p.clone(), h, p];
        assert_eq!(choose_blocks(&b, &[0.0, 1.0, 1.0, 1.0], 0.5, None, Article).unwrap(), [0, 1]);
    }

    #[test]
    fn comment_filter_depends_on_mode_and_remaining_prose() {
        let mut b = vec![paragraph(); 2];
        b[1].context.chrome_class_flags.insert("comment".into());
        let select = |b: &[Block], mode| choose_blocks(b, &[1.0; 2], 0.5, None, mode).unwrap();
        assert_eq!(select(&b, Article), [0, 1]);
        b[0].word_count = 100;
        assert_eq!(select(&b, Article), [0]);
        assert_eq!(select(&b, MainContent), [0, 1]);
    }

    #[test]
    fn table_rows_are_padded_and_escaped_only_in_markdown() {
        let mut v = paragraph();
        v.tag = "table".into();
        v.text = "- A\n  - B".into();
        v.rows = vec![vec!["X|Y".into(), "Z".into()], vec!["B".into()]];
        assert_eq!(body_text_of(&v), "X|Y | Z\nB");
        assert_eq!(render_markdown(&[v], &[0, 99]).as_deref(), Some("| X\\|Y | Z |\n| --- | --- |\n| B |  |"));
    }
}
