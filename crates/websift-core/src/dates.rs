// SPDX-License-Identifier: MIT
//! Calendar-date normalization matching the extractor's parseDateString.

use std::cmp::Reverse;

fn days(y: u32, m: u32) -> u32 {
    match m {
        2 if y & 3 == 0 => 29, // 2000 is the only century in range.
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    }
}

fn iso(y: u32, m: u32, d: u32) -> Option<String> {
    ((1990..=2035).contains(&y) && (1..=days(y, m)).contains(&d))
        .then(|| format!("{y:04}-{m:02}-{d:02}"))
}

fn epoch(s: &str) -> Option<String> {
    if !matches!(s.len(), 10 | 13) || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let seconds = s[..10].parse::<u32>().ok()?;
    if !(631_152_000..=2_082_758_399).contains(&seconds) {
        return None;
    }
    let mut offset = (seconds - 631_152_000) / 86400;
    for year in 1990..=2035 {
        for month in 1..=12 {
            let span = days(year, month);
            if offset < span {
                return iso(year, month, offset + 1);
            }
            offset -= span;
        }
    }
    None
}

fn month(word: &str) -> Option<u32> {
    Some(match word {
        "january" | "jan" | "janvier" | "janv" | "januar" | "jänner" | "janeiro" | "gennaio" | "januari" | "enero" | "ene" | "січня" | "января" => 1,
        "february" | "feb" | "février" | "fevrier" | "févr" | "fevr" | "fév" | "fev" | "februar" | "fevereiro" | "febbraio" | "februari" | "febrero" | "лютого" | "февраля" => 2,
        "march" | "mar" | "mars" | "märz" | "maerz" | "mrz" | "março" | "maart" | "marzo" | "березня" | "марта" => 3,
        "april" | "apr" | "avril" | "avr" | "aprile" | "abril" | "квітня" | "апреля" => 4,
        "may" | "mai" | "maio" | "maggio" | "mei" | "mayo" | "травня" | "мая" => 5,
        "june" | "jun" | "juin" | "juni" | "junho" | "giugno" | "junio" | "червня" | "июня" => 6,
        "july" | "jul" | "juillet" | "juil" | "juli" | "julho" | "luglio" | "julio" | "липня" | "июля" => 7,
        "august" | "aug" | "août" | "aout" | "augustus" | "agosto" | "серпня" | "августа" => 8,
        "september" | "sept" | "sep" | "septembre" | "setembro" | "settembre" | "septiembre" | "setiembre" | "вересня" | "сентября" => 9,
        "october" | "oct" | "octobre" | "oktober" | "okt" | "outubro" | "ottobre" | "octubre" | "жовтня" | "октября" => 10,
        "november" | "nov" | "novembre" | "novembro" | "noviembre" | "листопада" | "ноября" => 11,
        "december" | "dec" | "décembre" | "decembre" | "déc" | "dezember" | "dez" | "dezembro" | "dicembre" | "diciembre" | "dic" | "грудня" | "декабря" => 12,
        _ => return None,
    })
}

fn space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn blocked(c: char, extra: &str) -> bool {
    c.is_alphanumeric() || c == '_' || extra.contains(c)
}

#[derive(Clone, Copy)]
struct Cursor<'a>(&'a str);

impl Cursor<'_> {
    fn take(&mut self, prefix: &str) -> bool {
        if let Some(rest) = self.0.strip_prefix(prefix) {
            self.0 = rest;
            true
        } else {
            false
        }
    }

    fn spaces(&mut self) -> bool {
        let old = self.0.len();
        self.0 = self.0.trim_start_matches(space);
        self.0.len() != old
    }

    fn number(&mut self, min: usize, max: usize) -> Option<u32> {
        let n = self.0.bytes().take(max).take_while(u8::is_ascii_digit).count();
        if n < min {
            return None;
        }
        let (digits, rest) = self.0.split_at(n);
        self.0 = rest;
        digits.parse().ok()
    }

    fn year(&mut self, short: bool) -> Option<u32> {
        let start = self.0.len();
        let n = self.number(if short { 2 } else { 4 }, 4)?;
        if self.0.starts_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
        match (start - self.0.len(), n) {
            (4, 1990..=2035) => Some(n),
            (2, 0..=35) => Some(2000 + n),
            (2, 90..=99) => Some(1900 + n),
            _ => None,
        }
    }

    fn named(&mut self) -> Option<u32> {
        let rest = self.0.trim_start_matches(char::is_alphabetic);
        let m = month(&self.0[..self.0.len() - rest.len()])?;
        self.0 = rest;
        self.take(".");
        Some(m)
    }

    fn ordinal(&mut self) -> Option<u32> {
        let d = self.number(1, 2)?;
        if self.0.starts_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
        let _ = ["st", "nd", "rd", "th", "er"].iter().any(|s| self.take(s));
        Some(d)
    }

    fn separator(&mut self, de: bool) -> Option<()> {
        let gap = self.spaces();
        if self.take(",") {
            self.spaces();
            Some(())
        } else if de && self.take("de") {
            self.spaces().then_some(())
        } else {
            gap.then_some(())
        }
    }

    fn end(&self, extra: &str) -> bool {
        !self.0.starts_with(|c| blocked(c, extra))
            && !self.0.strip_prefix('.').is_some_and(|s| s.starts_with(|c: char| c.is_ascii_digit()))
    }

    fn time(&mut self) -> Option<()> {
        let hyphen = if let Some(after_dash) = self.0.strip_prefix('-') {
            let mut probe = Cursor(after_dash);
            if probe.number(1, 2).is_some() && probe.take(":") && probe.number(2, 2).is_some() {
                self.0 = after_dash;
                true
            } else {
                false
            }
        } else {
            false
        };
        if !hyphen {
            let rest = self.0.trim_start_matches(|c| c == 't' || space(c));
            (rest.len() < self.0.len()).then_some(())?;
            self.0 = rest;
        }
        self.number(1, 2)?;
        self.take(":").then_some(())?;
        self.number(2, 2)?;
        if self.take(":") {
            self.number(2, 2)?;
            if self.take(".") {
                self.0 = self.0.trim_start_matches(|c: char| c.is_ascii_digit());
            }
        }
        let mut zone = *self;
        zone.spaces();
        if zone.take("z") || zone.take("gmt") || zone.take("utc") {
            *self = zone;
        } else if (zone.take("+") || zone.take("-")) && zone.number(2, 2).is_some() {
                zone.take(":");
                if zone.number(2, 2).is_some() {
                    *self = zone;
                }
        }
        (!self.0.starts_with(|c| blocked(c, "/-"))).then_some(())
    }
}

fn european(before: &str) -> bool {
    let start = before.char_indices().rev().nth(24).map_or(0, |(i, _)| i);
    let window = &before[start..];
    let mut words = window.split(|c: char| !c.is_ascii_alphanumeric() && c != '_');
    words.any(|w| matches!(w, "le" | "du" | "publie" | "poste" | "par" | "am" | "vom" | "el"))
        || window.contains("mis à jour") || window.contains("mis a jour")
}

fn numeric(c: &mut Cursor<'_>, before: &str) -> Option<(u8, String)> {
    let prev = before.chars().next_back();
    let french = c.take("le");
    if french {
        if prev.is_some_and(|p| p.is_ascii_alphanumeric() || p == '_') || !c.spaces() {
            return None;
        }
    } else if prev.is_some_and(|p| blocked(p, "./:-")) {
        return None;
    }
    let a = c.number(1, 2)?;
    let sep = c.0.get(..1)?;
    if !(matches!(sep, "." | "/") || french && matches!(sep, "-" | " ")) {
        return None;
    }
    c.take(sep);
    let b = c.number(1, 2)?;
    c.take(sep).then_some(())?;
    let y = c.year(french || sep == "/")?;
    if french {
        c.end("/-").then_some(())?;
        return Some((2, iso(y, b, a)?));
    }
    if sep == "." {
        c.end("").then_some(())?;
        return Some((5, iso(y, b, a)?));
    }
    if prev.is_some_and(|p| matches!(p, '$' | '%')) || !c.end("/%$-") {
        return None;
    }
    let day_first = a > 12 || (b <= 12 && european(before));
    let (m, d) = if day_first { (b, a) } else { (a, b) };
    Some((6, iso(y, m, d)?))
}

fn year_first(c: &mut Cursor<'_>, before: &str) -> Option<(u8, String)> {
    let y = c.year(false)?;
    let spaced = c.spaces();
    if c.take("年") || c.take("년") {
        c.spaces();
        let m = c.number(1, 2)?;
        c.spaces();
        (c.take("月") || c.take("월")).then_some(())?;
        c.spaces();
        let d = c.number(1, 2)?;
        c.spaces();
        (c.take("日") || c.take("일")).then_some(())?;
        return Some((4, iso(y, m, d)?));
    }
    if before.ends_with(|p| blocked(p, "./-")) {
        return None;
    }
    if spaced || c.0.starts_with(',') {
        c.take(",");
        c.spaces();
        let m = c.named()?;
        c.spaces().then_some(())?;
        return Some((4, iso(y, m, c.ordinal()?)?));
    }
    let sep = c.0.get(..1)?;
    matches!(sep, "-" | "/" | ".").then_some(())?;
    c.take(sep);
    let m = c.number(1, 2)?;
    c.take(sep).then_some(())?;
    let value = iso(y, m, c.number(1, 2)?)?;
    let mut timed = *c;
    if sep == "-" && timed.time().is_some() {
        *c = timed;
        return Some((1, value));
    }
    if before.ends_with(':') {
        return None;
    }
    if sep == "." {
        c.end("").then_some((5, value))
    } else {
        c.end("/-").then_some((2, value))
    }
}

fn named_date(c: &mut Cursor<'_>, before: &str) -> Option<(u8, String)> {
    let day_first = c.0.starts_with(|p: char| p.is_ascii_digit());
    if before.ends_with(|p| blocked(p, if day_first { "./-" } else { "" })) {
        return None;
    }
    let (m, d) = if day_first {
        let d = c.ordinal()?;
        c.take(".");
        c.spaces().then_some(())?;
        if c.0.strip_prefix("de").is_some_and(|s| s.starts_with(space)) {
            c.take("de");
            c.spaces();
        }
        (c.named()?, d)
    } else {
        let m = c.named()?;
        c.spaces().then_some(())?;
        let d = c.ordinal()?;
        c.take(".");
        (m, d)
    };
    c.separator(day_first)?;
    Some((3, iso(c.year(false)?, m, d)?))
}

fn is_effective_date(s: &str, start: usize, end: usize) -> bool {
    let before = s[..start].trim_end_matches(|c: char| space(c) || matches!(c, ':' | '：'));
    if before.ends_with("施行日期") || before.ends_with("生效日期") {
        return true;
    }
    let after = s[end..].trim_start_matches(space);
    let after = after.strip_prefix('起').unwrap_or(after);
    for kw in ["施行", "生效"] {
        if let Some(rest) = after.strip_prefix(kw) {
            if !rest.starts_with("日期") {
                return true;
            }
        }
    }
    false
}

fn month_year(s: &str) -> Option<String> {
    let mut c = Cursor(s.trim_matches(space));
    let m = c.named()?;
    c.spaces().then_some(())?;
    let y = c.year(false)?;
    c.0.is_empty().then_some(())?;
    iso(y, m, 1)
}

/// Return the first valid non-effective date in text; retain the written day for zoned dates.
pub fn normalize(s: &str) -> Option<String> {
    let s = s.trim_matches(space);
    if let Some(value) = epoch(s) {
        return Some(value);
    }
    let s = s.to_lowercase();
    let mut matches = Vec::new();
    for (i, ch) in s.char_indices() {
        let (before, tail) = s.split_at(i);
        if !ch.is_ascii_digit() && !ch.is_alphabetic() {
            continue;
        }
        let mut add = |c: Cursor<'_>, priority, value| {
            let end = s.len() - c.0.len();
            matches.push((priority, Reverse(tail[..end - i].chars().count()), i, end, value));
        };
        if matches!(ch, '1' | '2') {
            let mut c = Cursor(tail);
            if let Some((p, value)) = year_first(&mut c, before) {
                add(c, p, value);
            }
        }
        if ch.is_ascii_digit() || ch == 'l' {
            let mut c = Cursor(tail);
            if let Some((p, value)) = numeric(&mut c, before) {
                add(c, p, value);
            }
        }
        let mut c = Cursor(tail);
        if let Some((p, value)) = named_date(&mut c, before) {
            add(c, p, value);
        }
    }
    if matches.is_empty() {
        return month_year(&s);
    }
    // Resolve overlapping formats by priority, then length, then position.
    matches.sort_unstable();
    let mut chosen = std::collections::BTreeMap::<usize, (usize, String)>::new();
    for (_, _, start, end, value) in matches {
        if chosen.range(..end).next_back().is_some_and(|(_, &(e, _))| e > start) {
            continue;
        }
        chosen.insert(start, (end, value));
    }
    chosen
        .into_iter()
        .find(|&(start, (end, _))| !is_effective_date(&s, start, end))
        .map(|(_, (_, value))| value)
}

#[cfg(test)]
mod tests {
    use super::normalize;

    #[test]
    fn multilingual() {
        for s in [
            "Thu, February 29th, 2024", "29. Februar 2024", "29 février 2024",
            "29 de febrero de 2024", "29 de fevereiro de 2024", "2024, febbraio 29",
            "29 februari 2024", "発行2024年2月29日", "2024년 2월 29일",
            "2024-02-29T23:59:59.999-07:00", "29.2.2024", "2024.02.29",
            "2024/2/29", "le 29-02-24", "2/29/24", "29/2/24",
            "1709164800", "1709164800123",
        ] {
            assert_eq!(normalize(s).as_deref(), Some("2024-02-29"), "{s}");
        }
    }

    #[test]
    fn boundaries() {
        for s in ["1989-12-31", "2036-01-01", "2023-2-29", "31.4.2022", "12/1/89",
            "v2020-01-02", "/2020/1/2/", "2020.1.2.3", "$1/2/20", "epoch 1709164800"] {
            assert_eq!(normalize(s), None, "{s}");
        }
    }

    #[test]
    fn context_and_priority() {
        assert_eq!(normalize("03/04/90").as_deref(), Some("1990-03-04"));
        assert_eq!(normalize("vom 03/04/35").as_deref(), Some("2035-04-03"));
        assert_eq!(normalize("le 03/04/24; updated 2025-01-01").as_deref(), Some("2024-04-03"));
        assert_eq!(normalize("March 3, 2024-05-06").as_deref(), Some("2024-05-06"));
        assert_eq!(normalize("17 березня 2025").as_deref(), Some("2025-03-17"));
        assert_eq!(normalize("17 марта 2025").as_deref(), Some("2025-03-17"));
        assert_eq!(normalize("2025-03-17-14:30:00").as_deref(), Some("2025-03-17"));
        assert_eq!(normalize("January 2012").as_deref(), Some("2012-01-01"));
        assert_eq!(normalize("发布日期：2025年7月11日（自2026年2月1日起施行）").as_deref(), Some("2025-07-11"));
        assert_eq!(normalize("施行日期：2026年2月1日 发布日期：2025年7月11日").as_deref(), Some("2025-07-11"));
        assert_eq!(normalize("本规定自2026年2月1日起施行。"), None);
    }
}
