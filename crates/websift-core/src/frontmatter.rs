// SPDX-License-Identifier: MIT
//! Opt-in YAML frontmatter serializer for Markdown outputs.

use crate::FullExtractResult;
use std::fmt::Write;

fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20
                || (0x7f..=0x9f).contains(&(c as u32))
                || matches!(c, '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}') =>
            {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn parse_shareable_url(raw: &str) -> Option<(&str, String)> {
    let after_scheme = if let Some(rest) = raw.get(..7) {
        if rest.eq_ignore_ascii_case("http://") {
            &raw[7..]
        } else if raw.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
            &raw[8..]
        } else {
            return None;
        }
    } else {
        return None;
    };
    let auth_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..auth_end];
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let host = if let Some(rest) = authority.strip_prefix('[') {
        let close = rest.find(']')?;
        &authority[..close + 2]
    } else {
        authority.split(':').next()?
    };
    if host.is_empty() {
        return None;
    }
    Some((raw, host.to_ascii_lowercase()))
}

pub(crate) fn prepend(
    result: &FullExtractResult,
    url: Option<&str>,
    word_source: &str,
    markdown: &str,
) -> String {
    let mut header = String::from("---\n");
    if let Some(title) = result.title.as_deref().filter(|s| !s.is_empty()) {
        let _ = writeln!(header, "title: {}", quote(title));
    }
    if !result.authors.is_empty() {
        let _ = writeln!(header, "author: {}", quote(&result.authors.join(", ")));
    }
    if let Some(date) = result.date.as_deref().filter(|s| !s.is_empty()) {
        let _ = writeln!(header, "published: {}", quote(date));
    }
    if let Some((source, domain)) = url.and_then(parse_shareable_url) {
        let _ = writeln!(header, "source: {}", quote(source));
        let _ = writeln!(header, "domain: {}", quote(&domain));
    }
    let words = word_source.split_whitespace().count();
    let _ = writeln!(header, "word_count: {words}");
    header.push_str("---\n\n");
    header.push_str(markdown);
    header
}

/// Prepend YAML frontmatter containing known metadata fields and word count.
/// Invalid or credentialed URLs omit `source` and `domain` without failing.
pub fn with_frontmatter(result: &FullExtractResult, url: Option<&str>, markdown: &str) -> String {
    prepend(result, url, markdown, markdown)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_result() -> FullExtractResult {
        FullExtractResult {
            title: Some("Line \"1\"\nNext\u{2028}Line".into()),
            author: Some("Alice".into()),
            authors: vec!["Alice".into(), "Bob".into()],
            date: Some("2026-05-04".into()),
            body: Some("One two three four.".into()),
            indices: vec![0],
            is_article: true,
            is_article_confidence: 1.0,
            body_confidence: 1.0,
        }
    }

    #[test]
    fn emits_escaped_yaml_and_strips_credentialed_urls() {
        let res = sample_result();
        let ok = with_frontmatter(&res, Some("https://Example.ORG:8443/post?a=1"), "One two three four.");
        assert!(ok.starts_with("---\n"));
        assert!(ok.contains("title: \"Line \\\"1\\\"\\nNext\\u2028Line\"\n"));
        assert!(ok.contains("author: \"Alice, Bob\"\n"));
        assert!(ok.contains("published: \"2026-05-04\"\n"));
        assert!(ok.contains("source: \"https://Example.ORG:8443/post?a=1\"\n"));
        assert!(ok.contains("domain: \"example.org\"\n"));
        assert!(ok.contains("word_count: 4\n---\n\nOne two three four."));

        let cred = with_frontmatter(&res, Some("https://user:pass@example.com/a"), "Hello world");
        assert!(!cred.contains("source:"));
        assert!(!cred.contains("domain:"));
        assert!(cred.contains("word_count: 2\n"));
    }
}
