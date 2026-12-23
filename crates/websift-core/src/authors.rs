// SPDX-License-Identifier: MIT
//! Visible bylines, adapted from dom-extractor's author-text.js.
use std::collections::HashSet;

fn visible(c: char) -> Option<char> {
    match c {
        '\u{200b}'..='\u{200d}' | '\u{feff}' | '\u{ad}' => None,
        '’' | '‘' | '`' | '´' => Some('\''),
        '！'..='～' => char::from_u32(c as u32 - 0xfee0),
        _ => Some(c),
    }
}

pub(crate) fn key(s: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in s.chars().filter_map(visible).flat_map(char::to_lowercase) {
        if matches!(c, '\u{300}'..='\u{36f}') {
            continue;
        }
        if !c.is_alphanumeric() && c != '_' {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        match c {
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            'ß' => out.push_str("ss"),
            'þ' => out.push_str("th"),
            'ς' => out.push('σ'),
            'µ' => out.push('μ'),
            'ſ' => out.push('s'),
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' | 'ǟ' | 'ǡ' | 'ǻ' | 'ȁ' | 'ȃ' | 'ȧ' | 'ḁ' | 'ạ' | 'ả' | 'ấ' | 'ầ' | 'ẩ' | 'ẫ' | 'ậ' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ' => out.push('a'),
            'ḃ' | 'ḅ' | 'ḇ' => out.push('b'),
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' | 'ḉ' => out.push('c'),
            'đ' | 'ð' | 'ď' | 'ḋ' | 'ḍ' | 'ḏ' | 'ḑ' | 'ḓ' => out.push('d'),
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' | 'ȅ' | 'ȇ' | 'ȩ' | 'ḕ' | 'ḗ' | 'ḙ' | 'ḛ' | 'ḝ' | 'ẹ' | 'ẻ' | 'ẽ' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ' => out.push('e'),
            'ḟ' => out.push('f'),
            'ĝ' | 'ğ' | 'ġ' | 'ģ' | 'ǧ' | 'ǵ' | 'ḡ' => out.push('g'),
            'ĥ' | 'ȟ' | 'ḣ' | 'ḥ' | 'ḧ' | 'ḩ' | 'ḫ' | 'ẖ' => out.push('h'),
            'ı' | 'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ǐ' | 'ȉ' | 'ȋ' | 'ḭ' | 'ḯ' | 'ỉ' | 'ị' => out.push('i'),
            'ĵ' | 'ǰ' => out.push('j'),
            'ķ' | 'ǩ' | 'ḱ' | 'ḳ' | 'ḵ' => out.push('k'),
            'ł' | 'ĺ' | 'ļ' | 'ľ' | 'ḷ' | 'ḹ' | 'ḻ' | 'ḽ' => out.push('l'),
            'ḿ' | 'ṁ' | 'ṃ' => out.push('m'),
            'ñ' | 'ń' | 'ņ' | 'ň' | 'ǹ' | 'ṅ' | 'ṇ' | 'ṉ' | 'ṋ' => out.push('n'),
            'ø' | 'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' | 'ơ' | 'ǒ' | 'ǫ' | 'ǭ' | 'ȍ' | 'ȏ' | 'ȫ' | 'ȭ' | 'ȯ' | 'ȱ' | 'ṍ' | 'ṏ' | 'ṑ' | 'ṓ' | 'ọ' | 'ỏ' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ' | 'ớ' | 'ờ' | 'ở' | 'ỡ' | 'ợ' => out.push('o'),
            'ṕ' | 'ṗ' => out.push('p'),
            'ŕ' | 'ŗ' | 'ř' | 'ȑ' | 'ȓ' | 'ṙ' | 'ṛ' | 'ṝ' | 'ṟ' => out.push('r'),
            'ś' | 'ŝ' | 'ş' | 'š' | 'ș' | 'ṡ' | 'ṣ' | 'ṥ' | 'ṧ' | 'ṩ' => out.push('s'),
            'ţ' | 'ť' | 'ț' | 'ṫ' | 'ṭ' | 'ṯ' | 'ṱ' | 'ẗ' => out.push('t'),
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ư' | 'ǔ' | 'ǖ' | 'ǘ' | 'ǚ' | 'ǜ' | 'ȕ' | 'ȗ' | 'ṳ' | 'ṵ' | 'ṷ' | 'ṹ' | 'ṻ' | 'ụ' | 'ủ' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự' => out.push('u'),
            'ṽ' | 'ṿ' => out.push('v'),
            'ŵ' | 'ẁ' | 'ẃ' | 'ẅ' | 'ẇ' | 'ẉ' | 'ẘ' => out.push('w'),
            'ẋ' | 'ẍ' => out.push('x'),
            'ý' | 'ÿ' | 'ŷ' | 'ȳ' | 'ẏ' | 'ẙ' | 'ỳ' | 'ỵ' | 'ỷ' | 'ỹ' => out.push('y'),
            'ź' | 'ż' | 'ž' | 'ẑ' | 'ẓ' | 'ẕ' => out.push('z'),
            _ => out.push(c),
        }
    }
    out
}

const ROLES: &str = "engineer engineering developer devrel advocate architect designer researcher scientist manager director founder co-founder co-creator creator writer author editor specialist analyst consultant advisor investor technologist blackbelt intern fellow partner president vp svp evp cto ceo cpo cfo coo cio ciso tlm gtm ux ui bizops devops sre marketing community operations infrastructure platform solutions relations communications management analytics security cloud research contributor product program quant graphics frontend backend fullstack full-stack systems hardware distinguished principal staff senior chief head lead member office host institute university labs lab ltd inc llc corp google stripe shopify anthropic openai software technical associate vice assistant data machine tech design mobile web";
const ORGS: &str = "team teams group community committee council division department collective coalition writers blog developers engineering staff newsroom press foundation";
const MONTHS: &str = "jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december";
const LABELS: &str = "written authored co-authored posted published presented created updated contributed article blog post story essay reported interview";

fn has(list: &str, word: &str) -> bool {
    list.split_ascii_whitespace().any(|w| w.eq_ignore_ascii_case(word.trim_end_matches('.')))
}

fn avatar(s: &str, rest: &str) -> bool {
    if has("xx zz na n/a -- ??", s) {
        return true;
    }
    let initials = rest.split_whitespace().filter(|w| !w.eq_ignore_ascii_case("by"))
        .filter_map(|w| w.chars().next());
    (2..=3).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase())
        && initials.take(s.len()).eq(s.chars())
}

fn clean(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some((before, comment)) = rest.split_once("<!--") {
        let Some((_, after)) = comment.split_once("-->") else { break };
        out.push_str(before);
        out.push(' ');
        rest = after;
    }
    out.push_str(rest);
    let mut result = String::new();
    let mut depth = 0usize;
    let mut prev = ' ';
    for c in out.chars().filter_map(visible) {
        if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth = depth.saturating_sub(1);
            result.push(' ');
        } else if depth == 0 && !(prev == '\'' && c == '\'') {
            if prev.is_lowercase() && (c.is_uppercase() || c.is_ascii_digit()) {
                // Preserve camel-case surnames unless the suffix starts a title.
                let word = result.split_whitespace().next_back().unwrap_or_default();
                if word.eq_ignore_ascii_case("by") || c.is_ascii_digit() {
                    result.push(' ');
                }
            }
            match c {
                '[' | ']' => result.push(' '),
                ';' | '•' | '·' | '|' | '—' | '–' | ',' | '&' => {
                    result.extend([' ', c, ' ']);
                }
                _ => result.push(c),
            }
        }
        prev = c;
    }
    result.replace("   ", " | ")
}

fn finish(words: &mut Vec<&str>, names: &mut Vec<String>) {
    let mut name = words.join(" ");
    words.clear();
    name = name.trim_matches([' ', '-', ':', '/', '"', '“', '”', '\'']).to_owned();
    let last = name.split_whitespace().next_back().unwrap_or_default();
    if last.len() > 2 && !has("jr sr dr mr ms mrs", last) {
        name.truncate(name.trim_end_matches('.').len());
    }
    let lower = name.to_lowercase();
    let first = lower.split_whitespace().next().unwrap_or_default();
    let count = lower.split_whitespace().count();
    if !name.chars().any(char::is_alphabetic) || name.contains(':')
        || has("author authors name by guest share permalink comments follow subscribe linkedin twitter github x website blog s or and phd ph.d m.d md mba msc m.sc ms bsc cfa cissp pe esq", &lower)
        || has("he she they i we it originally previously currently former who bookmark tags", first)
        || (count >= 4 && has("how why what when where building extending introducing meet using scaling understanding getting learning making writing running testing deploying inside designing optimizing migrating exploring debugging", first))
        || (count >= 6 && lower.split_whitespace().filter(|w| has("the a an to for with from into that which their your our how as at on in is are was were about who", w)).count() >= 2)
    {
        return;
    }
    names.push(name);
}

fn line_names(line: &str, names: &mut Vec<String>) -> bool {
    let original = line;
    let lower = line.to_ascii_lowercase();
    let mut line = line;
    if let Some((intro, tail)) = line.split_once(':') {
        if has("author authors by contributor contributors team labs lab group org", intro.split_whitespace().next_back().unwrap_or_default()) {
            line = tail;
        }
    }
    if lower.contains("this entry was posted") {
        if let Some(i) = lower.rfind(" by ") {
            line = original[i + 4..].split(". ").next().unwrap_or_default();
        }
    }
    let tokens: Vec<_> = line.split_whitespace().collect();
    let mut words: Vec<&str> = Vec::new();
    let mut skip = false;
    let mut role = false;
    let mut comma = false;
    let mut i = 0;
    let org = tokens.last().is_some_and(|w| has(ORGS, w));
    while i < tokens.len() {
        let raw = tokens[i];
        i += 1;
        let next = tokens.get(i).copied().unwrap_or_default();
        let w = raw.trim_end_matches(':');
        if has("reviewed edited proofread fact-checked", w) && has("by", next)
            || has("thanks grateful leadership who", w)
            || (has("special", w) && has("thanks", next))
            || (has("with", w) && has("special thanks help contributions additional valuable", next))
            || (has("is was works leads manages builds focuses joined serves writes oversees runs", w) && !words.is_empty())
            || (has("contributor contributors", w) && !words.is_empty())
        {
            finish(&mut words, names);
            return true;
        }
        if has(", ; • · | / & and - — –", raw) && !(org && has("and &", raw)) {
            finish(&mut words, names);
            comma = raw == "," && role;
            skip = false;
            role = false;
            continue;
        }
        if has("by par", w) {
            if skip || words.iter().any(|x| has(LABELS, x)) {
                words.clear();
            }
            skip = false;
            continue;
        }
        if skip || raw.contains('@') || ["https://", "http://", "www.", "bsky:"].iter().any(|p| raw.starts_with(*p)) {
            continue;
        }
        if words.is_empty() && (has("about the author authors name contributors contributor // :", w) && !org || avatar(w, line.strip_prefix(raw).unwrap_or_default())) {
            continue;
        }
        if has("posted published updated date edited", w) && !has("by", next)
            || has("on le", w) && (has(MONTHS, next) || next.starts_with(char::is_numeric))
            || has(MONTHS, w) && next.starts_with(char::is_numeric)
            || raw.starts_with(char::is_numeric) || raw.starts_with('+')
            || has("a an", w) && has("min minute hour hr", next)
        {
            finish(&mut words, names);
            skip = true;
            continue;
        }
        if !org && (has(ROLES, w) || has("at @", w) || comma && (next.is_empty() || next == ",")) {
            finish(&mut words, names);
            role = true;
            skip = true;
            continue;
        }
        if !has("guest", w) {
            words.push(raw);
        }
    }
    finish(&mut words, names);
    false
}

pub(crate) fn parse(s: &str) -> Vec<String> {
    let text = clean(s);
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty()).peekable();
    let mut names = Vec::new();
    let mut secondary = HashSet::new();
    while let Some(line) = lines.next() {
        if lines.peek().is_some_and(|next| avatar(line, next)) {
            continue;
        }
        if matches!(line.to_ascii_lowercase().as_str(), "technical editor" | "technical reviewer" | "copy editor" | "reviewer" | "contributor") {
            if !names.is_empty() {
                secondary.insert(names.len() - 1);
            }
            continue;
        }
        if line_names(line, &mut names) {
            break;
        }
    }
    let mut seen = HashSet::new();
    let all_secondary = names.len() == secondary.len();
    names.into_iter().enumerate().filter(|(i, n)| {
        (all_secondary || !secondary.contains(i)) && seen.insert(key(n))
    }).map(|(_, n)| n).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credits() {
        assert_eq!(parse("By Jane Doe, Senior Engineer and Sam Lee | 3 min read"), ["Jane Doe", "Sam Lee"]);
        assert_eq!(parse("JD\nJane Doe (@janed)\nReviewed by Sam"), ["Jane Doe"]);
    }

    #[test]
    fn stable_keys() {
        assert_eq!(key("Łüß O’Neil 李"), "luss o neil 李");
        assert_eq!(parse("Renée; Renee"), ["Renée"]);
    }
}
