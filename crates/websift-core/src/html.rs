// SPDX-License-Identifier: MIT
//! DOM partitioning, following dom-extractor/html-tree.js. Nodes occupy contiguous
//! preorder ranges so even extremely deep documents can be dropped without recursion.
use std::collections::{BTreeMap, BTreeSet};

const VOID_ELEMENTS: &[&str] = &[
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
];
const NON_VISIBLE_TAGS: &[&str] = &[
  "head", "script", "style", "noscript", "template", "svg", "canvas", "iframe", "marquee", "select", "textarea",
];
const BLOCK_TAGS: &[&str] = &[
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "details",
  "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "nav",
  "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
];
const ATOMIC_STOP_TAGS: &[&str] = &["pre", "h1", "h2", "h3", "h4", "h5", "h6", "figcaption"];
const LAYOUT_TABLE_MARKERS: &[&str] = &["article", "main", "h1", "nav"];
const HEADING_TAGS: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6"];
const CODE_TAGS: &[&str] = &["code", "pre", "kbd", "samp"];
const READABLE_PARA_BLOCKS: &[&str] = &[
  "address", "article", "aside", "blockquote", "caption", "dd", "details", "dialog",
  "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "nav",
  "ol", "p", "pre", "section", "summary", "table", "ul",
];
const P_CLOSING_TAGS: &[&str] = &[
  "address", "article", "aside", "blockquote", "details", "dialog", "dd", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hgroup", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
];
const P_SCOPE_BARRIERS: &[&str] = &[
  "#document", "html", "body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption",
  "template", "button", "article", "section", "div", "li", "blockquote", "aside", "nav", "header",
  "footer", "main", "form", "figure", "figcaption", "details", "dialog", "fieldset", "dd", "dt",
  "dl", "ol", "ul", "pre", "address", "hgroup",
];
const LI_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "ul", "ol", "menu", "dir", "table", "td", "th", "template"];
const DL_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "dl", "table", "td", "th", "template"];
const TR_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "table", "thead", "tbody", "tfoot", "template"];
const CELL_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "tr", "table", "thead", "tbody", "tfoot", "template"];
const TSECTION_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "table", "template"];
const OPTION_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "select", "optgroup", "datalist", "template"];
const OPTGROUP_SCOPE_BARRIERS: &[&str] = &["#document", "html", "body", "select", "template"];
const ENDTAG_BARRIERS: &[&str] = &["#document", "html", "body", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "template"];
const TABLE_STRUCTURE_TAGS: &[&str] = &["table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup"];
const ROOT_BARRIERS: &[&str] = &["#document", "html"];
const DT_DD_SET: &[&str] = &["dt", "dd"];
const TD_TH_SET: &[&str] = &["td", "th"];
const TSECTION_SET: &[&str] = &["thead", "tbody", "tfoot"];
const OPTGROUP_SET: &[&str] = &["option", "optgroup"];
const SLUG_STOPWORDS: &[&str] = &[
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "into", "is",
  "it", "of", "on", "or", "our", "that", "the", "this", "to", "we", "what", "when", "where", "who", "why", "with", "you", "your",
];
const MONTHS: &[&str] = &[
    "january", "jan", "february", "feb", "march", "mar", "april", "apr",
    "may", "june", "jun", "july", "jul", "august", "aug", "september",
    "sept", "sep", "october", "oct", "november", "nov", "december", "dec",
    "janvier", "janv", "février", "fevrier", "févr", "fevr", "fév", "fev",
    "mars", "avril", "avr", "mai", "juin", "juillet", "juil", "août",
    "aout", "septembre", "octobre", "novembre", "décembre", "decembre", "déc", "januar",
    "jänner", "februar", "märz", "maerz", "mrz", "juni", "juli", "oktober",
    "okt", "dezember", "dez", "janeiro", "fevereiro", "março", "maio", "junho",
    "julho", "setembro", "outubro", "novembro", "dezembro", "gennaio", "febbraio", "aprile",
    "maggio", "giugno", "luglio", "settembre", "ottobre", "dicembre", "januari", "februari",
    "maart", "mei", "augustus", "enero", "ene", "febrero", "marzo", "abril",
    "mayo", "junio", "julio", "agosto", "septiembre", "setiembre", "octubre", "noviembre",
    "diciembre", "dic"
];

fn named(s: &str) -> Option<(u32, bool)> {
    Some(match s {
        "amp" => (38, true),
        "lt" => (60, true),
        "gt" => (62, true),
        "quot" => (34, true),
        "AMP" => (38, true),
        "LT" => (60, true),
        "GT" => (62, true),
        "QUOT" => (34, true),
        "COPY" => (169, true),
        "REG" => (174, true),
        "nbsp" => (160, true),
        "iexcl" => (161, true),
        "cent" => (162, true),
        "pound" => (163, true),
        "curren" => (164, true),
        "yen" => (165, true),
        "brvbar" => (166, true),
        "sect" => (167, true),
        "uml" => (168, true),
        "copy" => (169, true),
        "ordf" => (170, true),
        "laquo" => (171, true),
        "not" => (172, true),
        "shy" => (173, true),
        "reg" => (174, true),
        "macr" => (175, true),
        "deg" => (176, true),
        "plusmn" => (177, true),
        "sup2" => (178, true),
        "sup3" => (179, true),
        "acute" => (180, true),
        "micro" => (181, true),
        "para" => (182, true),
        "middot" => (183, true),
        "cedil" => (184, true),
        "sup1" => (185, true),
        "ordm" => (186, true),
        "raquo" => (187, true),
        "frac14" => (188, true),
        "frac12" => (189, true),
        "frac34" => (190, true),
        "iquest" => (191, true),
        "Agrave" => (192, true),
        "Aacute" => (193, true),
        "Acirc" => (194, true),
        "Atilde" => (195, true),
        "Auml" => (196, true),
        "Aring" => (197, true),
        "AElig" => (198, true),
        "Ccedil" => (199, true),
        "Egrave" => (200, true),
        "Eacute" => (201, true),
        "Ecirc" => (202, true),
        "Euml" => (203, true),
        "Igrave" => (204, true),
        "Iacute" => (205, true),
        "Icirc" => (206, true),
        "Iuml" => (207, true),
        "ETH" => (208, true),
        "Ntilde" => (209, true),
        "Ograve" => (210, true),
        "Oacute" => (211, true),
        "Ocirc" => (212, true),
        "Otilde" => (213, true),
        "Ouml" => (214, true),
        "times" => (215, true),
        "Oslash" => (216, true),
        "Ugrave" => (217, true),
        "Uacute" => (218, true),
        "Ucirc" => (219, true),
        "Uuml" => (220, true),
        "Yacute" => (221, true),
        "THORN" => (222, true),
        "szlig" => (223, true),
        "agrave" => (224, true),
        "aacute" => (225, true),
        "acirc" => (226, true),
        "atilde" => (227, true),
        "auml" => (228, true),
        "aring" => (229, true),
        "aelig" => (230, true),
        "ccedil" => (231, true),
        "egrave" => (232, true),
        "eacute" => (233, true),
        "ecirc" => (234, true),
        "euml" => (235, true),
        "igrave" => (236, true),
        "iacute" => (237, true),
        "icirc" => (238, true),
        "iuml" => (239, true),
        "eth" => (240, true),
        "ntilde" => (241, true),
        "ograve" => (242, true),
        "oacute" => (243, true),
        "ocirc" => (244, true),
        "otilde" => (245, true),
        "ouml" => (246, true),
        "divide" => (247, true),
        "oslash" => (248, true),
        "ugrave" => (249, true),
        "uacute" => (250, true),
        "ucirc" => (251, true),
        "uuml" => (252, true),
        "yacute" => (253, true),
        "thorn" => (254, true),
        "yuml" => (255, true),
        "Alpha" => (913, false),
        "Beta" => (914, false),
        "Gamma" => (915, false),
        "Delta" => (916, false),
        "Epsilon" => (917, false),
        "Zeta" => (918, false),
        "Eta" => (919, false),
        "Theta" => (920, false),
        "Iota" => (921, false),
        "Kappa" => (922, false),
        "Lambda" => (923, false),
        "Mu" => (924, false),
        "Nu" => (925, false),
        "Xi" => (926, false),
        "Omicron" => (927, false),
        "Pi" => (928, false),
        "Rho" => (929, false),
        "Sigma" => (931, false),
        "Tau" => (932, false),
        "Upsilon" => (933, false),
        "Phi" => (934, false),
        "Chi" => (935, false),
        "Psi" => (936, false),
        "Omega" => (937, false),
        "alpha" => (945, false),
        "beta" => (946, false),
        "gamma" => (947, false),
        "delta" => (948, false),
        "epsilon" => (949, false),
        "zeta" => (950, false),
        "eta" => (951, false),
        "theta" => (952, false),
        "iota" => (953, false),
        "kappa" => (954, false),
        "lambda" => (955, false),
        "mu" => (956, false),
        "nu" => (957, false),
        "xi" => (958, false),
        "omicron" => (959, false),
        "pi" => (960, false),
        "rho" => (961, false),
        "sigmaf" => (962, false),
        "sigma" => (963, false),
        "tau" => (964, false),
        "upsilon" => (965, false),
        "phi" => (966, false),
        "chi" => (967, false),
        "psi" => (968, false),
        "omega" => (969, false),
        "ensp" => (8194, false),
        "emsp" => (8195, false),
        "emsp13" => (8196, false),
        "emsp14" => (8197, false),
        "numsp" => (8199, false),
        "puncsp" => (8200, false),
        "thinsp" => (8201, false),
        "hairsp" => (8202, false),
        "ZeroWidthSpace" => (8203, false),
        "zwnj" => (8204, false),
        "zwj" => (8205, false),
        "lrm" => (8206, false),
        "rlm" => (8207, false),
        "ndash" => (8211, false),
        "mdash" => (8212, false),
        "horbar" => (8213, false),
        "lsquo" => (8216, false),
        "rsquo" => (8217, false),
        "sbquo" => (8218, false),
        "ldquo" => (8220, false),
        "rdquo" => (8221, false),
        "bdquo" => (8222, false),
        "dagger" => (8224, false),
        "Dagger" => (8225, false),
        "bull" => (8226, false),
        "hellip" => (8230, false),
        "larr" => (8592, false),
        "uarr" => (8593, false),
        "rarr" => (8594, false),
        "darr" => (8595, false),
        "harr" => (8596, false),
        "lArr" => (8656, false),
        "uArr" => (8657, false),
        "rArr" => (8658, false),
        "dArr" => (8659, false),
        "hArr" => (8660, false),
        "excl" => (33, false),
        "num" => (35, false),
        "dollar" => (36, false),
        "percnt" => (37, false),
        "apos" => (39, false),
        "lpar" => (40, false),
        "rpar" => (41, false),
        "ast" => (42, false),
        "plus" => (43, false),
        "comma" => (44, false),
        "period" => (46, false),
        "sol" => (47, false),
        "Tab" => (9, false),
        "NewLine" => (10, false),
        "colon" => (58, false),
        "semi" => (59, false),
        "equals" => (61, false),
        "quest" => (63, false),
        "commat" => (64, false),
        "lsqb" => (91, false),
        "bsol" => (92, false),
        "rsqb" => (93, false),
        "lowbar" => (95, false),
        "grave" => (96, false),
        "lcub" => (123, false),
        "vert" => (124, false),
        "rcub" => (125, false),
        "OElig" => (338, false),
        "oelig" => (339, false),
        "Scaron" => (352, false),
        "scaron" => (353, false),
        "Yuml" => (376, false),
        "fnof" => (402, false),
        "circ" => (710, false),
        "tilde" => (732, false),
        "thetasym" => (977, false),
        "upsih" => (978, false),
        "piv" => (982, false),
        "euro" => (8364, false),
        "trade" => (8482, false),
        "TRADE" => (8482, false),
        "permil" => (8240, false),
        "prime" => (8242, false),
        "Prime" => (8243, false),
        "lsaquo" => (8249, false),
        "rsaquo" => (8250, false),
        "oline" => (8254, false),
        "frasl" => (8260, false),
        "image" => (8465, false),
        "weierp" => (8472, false),
        "real" => (8476, false),
        "alefsym" => (8501, false),
        "crarr" => (8629, false),
        "forall" => (8704, false),
        "part" => (8706, false),
        "exist" => (8707, false),
        "empty" => (8709, false),
        "nabla" => (8711, false),
        "isin" => (8712, false),
        "notin" => (8713, false),
        "ni" => (8715, false),
        "prod" => (8719, false),
        "sum" => (8721, false),
        "minus" => (8722, false),
        "lowast" => (8727, false),
        "radic" => (8730, false),
        "prop" => (8733, false),
        "infin" => (8734, false),
        "ang" => (8736, false),
        "and" => (8743, false),
        "or" => (8744, false),
        "cap" => (8745, false),
        "cup" => (8746, false),
        "int" => (8747, false),
        "there4" => (8756, false),
        "sim" => (8764, false),
        "cong" => (8773, false),
        "asymp" => (8776, false),
        "ne" => (8800, false),
        "equiv" => (8801, false),
        "le" => (8804, false),
        "ge" => (8805, false),
        "sub" => (8834, false),
        "sup" => (8835, false),
        "nsub" => (8836, false),
        "sube" => (8838, false),
        "supe" => (8839, false),
        "oplus" => (8853, false),
        "otimes" => (8855, false),
        "perp" => (8869, false),
        "sdot" => (8901, false),
        "lceil" => (8968, false),
        "rceil" => (8969, false),
        "lfloor" => (8970, false),
        "rfloor" => (8971, false),
        "lang" => (10216, false),
        "rang" => (10217, false),
        "loz" => (9674, false),
        "spades" => (9824, false),
        "clubs" => (9827, false),
        "hearts" => (9829, false),
        "diams" => (9830, false),
        "check" => (10003, false),
        "checkmark" => (10003, false),
        "cross" => (10007, false),
        "star" => (9734, false),
        "starf" => (9733, false),
        "bullet" => (8226, false),
        "NonBreakingSpace" => (160, false),
        "hyphen" => (8208, false),
        _ => return None,
    })
}

pub fn decode_entities(html: &str) -> String {
    decode(html, false)
}

fn decode(mut s: &str, attr: bool) -> String {
    let mut out = String::with_capacity(s.len());
    while let Some(i) = s.find('&') {
        out.push_str(&s[..i]);
        s = &s[i+1..];
        if let Some(num) = s.strip_prefix('#') {
            let (digits, r) = if num.starts_with(['x', 'X']) {
                (&num[1..], 16)
            } else {
                (num, 10)
            };
            let n = digits.chars().take_while(|c|c.is_digit(r)).count();
            if n>0 {
                let cp = u32::from_str_radix(&digits[..n], r).unwrap_or(0);
                out.push(match cp {
                    0 => '�', 128..=159 => "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ".chars().nth(cp as usize-128).unwrap_or('�'), _ => char::from_u32(cp).unwrap_or('�')
                });
                s = &digits[n..];
                if s.starts_with(';') {
                    s = &s[1..]
                }
                continue
            }
        }
        let n = s.bytes().take(32).take_while(u8::is_ascii_alphanumeric).count();
        let mut ch = '&';
        for j in (1..=n).rev() {
            if let Some((v, legacy)) = named(&s[..j]) {
                let semi = s[j..].starts_with(';');
                if semi || (legacy && !(attr && (j<n || s[j..].starts_with('=')))) {
                    ch = char::from_u32(v).unwrap_or('�');
                    s = &s[j+usize::from(semi)..];
                    break
                }
            }
        }
        out.push(ch);
    }
    out.push_str(s);
    out
}

#[derive(Clone, Debug, Default)]
pub struct Context {
    pub in_nav: bool,
    pub in_header: bool,
    pub in_footer: bool,
    pub in_aside: bool,
    pub in_article: bool,
    pub is_hidden: bool,
    pub chrome_class_flags: BTreeSet<String>,
    pub extraction_class_flags: BTreeSet<String>,
}

#[derive(Clone, Debug)]
pub struct Block {
    pub tag: String,
    pub text: String,
    pub md_inline: String,
    pub rows: Vec<Vec<String>>,
    pub teaser: bool,
    pub word_count: usize,
    pub link_word_count: usize,
    pub link_count: usize,
    pub dom_depth: usize,
    pub parent_id: usize,
    pub table_semantics: bool,
    pub context: Context,
}

#[derive(Clone, Debug, Default)]
struct Node {
    tag: String, attrs: BTreeMap<String, String>, text: String, parent: usize, depth: usize, end: usize, children: Vec<usize>, ctx: Context,
    code: bool, anchor: bool, skip: bool, block: bool, layout: bool, prose: bool, math: bool, br: bool, sr_only: bool,
}

#[derive(Clone, Debug)]
pub struct Document(Vec<Node>);
type Tree = [Node];

fn tokens(s: &str) -> String {
    let mut out = String::new();
    let mut p = 0u8;
    for (i, b) in s.bytes().enumerate() {
        if !b.is_ascii_alphanumeric() {
            out.push(' ')
        } else {
            if b.is_ascii_uppercase() && (p.is_ascii_lowercase() || p.is_ascii_digit() || (p.is_ascii_uppercase() && s.as_bytes().get(i+1).is_some_and(u8::is_ascii_lowercase))) {
                out.push(' ')
            }
            out.push(b.to_ascii_lowercase() as char);
        }
        p = b;
    }
    out
}

impl Context {
    fn flags(&mut self, s: &str, chrome: bool, ext: bool, code: bool) {
        let norm = tokens(s);
        let words: Vec<_> = norm.split_whitespace().collect();
        let overlay = words.windows(2).any(|w|matches!(w, ["hero"|"image", "overlay"]));
        let sidebar = words.windows(2).any(|w|matches!(w, ["with"|"has"|"and"|"no", "sidebar"]|["sidebar", "enabled"|"layout"|"wrapper"|"grid"]));
        let mut p = "";
        for w in words {
            if chrome {
                let name = match w {
                    "breadcrumb"|"breadcrumbs" => "breadcrumb", "comment"|"comments" if !code => "comment", "cookiebanner"|"cookie"|"cookies" => "cookie",
                    "recommend"|"recommendation"|"recommendations"|"recommended" => "recommend",
                    "overlay" if !overlay => w, "sidebar" if !sidebar => w,
                    "backdrop"|"consent"|"drawer"|"footer"|"lightbox"|"menu"|"modal"|"newsletter"|"pagination"|"popup"|"promo"|"related"|"share"|"social"|"subscribe"|"toast" => w, _ => ""
                };
                if !name.is_empty() {
                    self.chrome_class_flags.insert(name.into());
                }
            }
            if ext {
                let flags = &mut self.extraction_class_flags;
                let name = match (p, w) {
                    (_, "author"|"authors"|"contributor"|"contributors"|"writer") => "author",
                    (_, "byline")|("by", "line") => "byline",
                    (_, "date"|"dateline"|"timestamp")|("posted", "on")|("last", "edited") => "date",
                    (_, "time"|"datetime") if p != "read" && p != "reading" => "time",
                    (_, "headline"|"title") => w, ("entry", "content") => "entry-content",
                    ("post"|"blog", "body"|"content") => "post-content",
                    ("article", "body"|"content")|("story"|"markdown", "body")|("main", "content")|(_, "prose") => "article-body", _ => ""
                };
                if !name.is_empty() {
                    flags.insert(name.into());
                }
                if p != "status" && (matches!(w, "publish"|"published"|"publishing"|"pubdate"|"datepublished") || (p == "pub" && w == "date")) {
                    flags.insert("publish".into());
                }
            }
            p = w;
        }
    }
    fn intersect(&mut self, c: &Self) {
        self.in_nav &= c.in_nav;
        self.in_header &= c.in_header;
        self.in_footer &= c.in_footer;
        self.in_aside &= c.in_aside;
        self.in_article &= c.in_article;
        self.is_hidden &= c.is_hidden;
        self.chrome_class_flags.retain(|k|c.chrome_class_flags.contains(k));
        self.extraction_class_flags.retain(|k|c.extraction_class_flags.contains(k));
    }
}

fn style_hiding(style: &str) -> (bool, bool) {
    let mut display_none = false;
    let mut vis_hidden = false;
    for s in style.to_ascii_lowercase().split(';') {
        let Some((k, v)) = s.split_once(':') else { continue };
        let v = v.trim();
        match (k.trim(), v.strip_suffix("!important").unwrap_or(v).trim()) {
            ("display", "none") => display_none = true,
            ("visibility", "hidden") => vis_hidden = true,
            _ => {}
        }
    }
    (display_none, vis_hidden)
}

fn is_sr_only_class(cls: &str) -> bool {
    let lower = cls.to_ascii_lowercase();
    for raw in lower.split_whitespace() {
        let norm = raw.replace('_', "-");
        if matches!(
            norm.as_str(),
            "sr-only" | "sronly" | "visually-hidden" | "visuallyhidden"
                | "screen-reader-text" | "screen-reader-only" | "screenreadertext" | "screenreaderonly"
                | "a11y-hidden" | "a11yhidden" | "u-visually-hidden" | "offscreen"
        ) {
            return true;
        }
    }
    false
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x2E80..=0x9FFF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF
    )
}

fn needs_inline_space(prev: char, next: char) -> bool {
    !prev.is_whitespace()
        && !next.is_whitespace()
        && !"([{".contains(prev)
        && !",.;:!?)]}".contains(next)
        && !is_cjk(prev)
        && !is_cjk(next)
}

fn has_own_hiding(node: &Node) -> bool {
    if node.attrs.contains_key("hidden") || node.a("aria-hidden").trim().eq_ignore_ascii_case("true") {
        return true;
    }
    let (dn, vh) = style_hiding(node.a("style"));
    dn || vh
}

fn visible_text_len(d: &Tree, scope: usize) -> usize {
    let mut total = 0usize;
    let mut i = scope + 1;
    let end = d[scope].end;
    while i < end {
        let n = &d[i];
        if n.skip || n.ctx.is_hidden {
            i = n.end;
            continue;
        }
        if n.tag.is_empty() {
            let t = n.text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
            if !t.is_empty() {
                total += t.encode_utf16().count();
            }
        }
        i += 1;
    }
    total
}

fn reveal_anti_fouc(d: &mut Tree, candidates: &[usize]) {
    let mut best: Option<(usize, usize)> = None;
    for &idx in candidates {
        if d[idx].sr_only {
            continue;
        }
        let end = d[idx].end;
        if !d[idx..end].iter().any(|n| matches!(n.tag(), "p" | "section")) {
            continue;
        }
        let len = readable(d, idx).encode_utf16().count();
        if best.is_none_or(|(_, bl)| len > bl) {
            best = Some((idx, len));
        }
    }
    let Some((best_idx, best_len)) = best else { return };
    if best_len < 200 {
        return;
    }
    let scope = (1..d.len()).find(|&i| d[i].tag == "body").unwrap_or(0);
    if visible_text_len(d, scope) * 4 >= best_len {
        return;
    }
    let end = d[best_idx].end;
    let mut i = best_idx;
    while i < end {
        if i != best_idx && has_own_hiding(&d[i]) {
            i = d[i].end;
            continue;
        }
        d[i].ctx.is_hidden = false;
        i += 1;
    }
}

impl Node {
    fn a(&self, key: &str) -> &str {
        self.attrs.get(key).map_or("", String::as_str)
    }
    fn tag(&self) -> &str {
        &self.tag
    }
    fn inherit(&mut self, parent: &Node) {
        let sr_only = parent.sr_only || is_sr_only_class(self.a("class"));
        let t = self.tag();
        let role = self.a("role").trim().to_ascii_lowercase();
        let mut c = parent.ctx.clone();
        c.in_nav |= t == "nav" || role == "navigation";
        c.in_header |= t == "header" || role == "banner";
        c.in_footer |= t == "footer" || role == "contentinfo";
        c.in_aside |= t == "aside" || role == "complementary";
        c.in_article |= t == "article" || role == "article";
        let (dn, vh) = style_hiding(self.a("style"));
        c.is_hidden |= self.attrs.contains_key("hidden")
            || self.a("aria-hidden").trim().eq_ignore_ascii_case("true")
            || dn
            || vh;
        let code = parent.code || CODE_TAGS.contains(&t);
        if !matches!(t, "html"|"body") {
            c.flags(self.a("class"), true, true, code);
            if !self.attrs.is_empty() {
                let id = if t == "article" || HEADING_TAGS.contains(&t) {
                    ""
                } else {
                    self.a("id")
                };
                let test = self.a("data-testid");
                c.flags(&[id, self.a("itemprop"), self.a("rel"), test, self.a("aria-label")].join(" "), false, true, code);
                let norm = tokens(id);
                let words: Vec<_> = norm.split_whitespace().collect();
                let slug = t == "section" && (words.len() >= 4 || (words.len() >= 3 && words.iter().any(|w|SLUG_STOPWORDS.contains(w))));
                c.flags(&[if slug {
                    ""
                } else {
                    id
                }, &role, test].join(" "), true, false, code);
            }
        }
        if t == "time" {
            c.extraction_class_flags.insert("time".into());
        }
        let anchor = t == "a" || (parent.anchor && !matches!(t, "html"|"body"));
        self.skip = parent.skip || NON_VISIBLE_TAGS.contains(&t);
        self.code = code;
        self.anchor = anchor;
        self.sr_only = sr_only;
        self.ctx = c;
    }
}

fn close(d: &mut Tree, top: &mut usize, targets: &[&str], barriers: &[&str]) {
    let mut i = *top;
    while i != 0 {
        let t = d[i].tag();
        if targets.contains(&t) {
            let p = d[i].parent;
            while *top != p {
                d[*top].end = d.len();
                *top = d[*top].parent;
            }
            return
        }
        if barriers.contains(&t) {
            break
        }
        i = d[i].parent;
    }
}

fn add_text(d: &mut Vec<Node>, p: usize, s: &str, raw: bool) {
    if s.is_empty() {
        return
    }
    let text = if raw {
        s.into()
    } else {
        decode_entities(s)
    };
    if let Some(&i) = d[p].children.last() {
        if d[i].tag.is_empty() {
            d[i].text.push_str(&text);
            return
        }
    }
    let i = d.len();
    d[p].children.push(i);
    d.push(Node {
        text, parent: p, end: i+1, skip: d[p].skip, ..Node::default()
    });
}

fn attrs(mut s: &str, node: &mut Node) -> Option<usize> {
    let len = s.len();
    loop {
        s = s.trim_start_matches(|c: char|c.is_ascii_whitespace() || c == '/');
        if s.starts_with('>') {
            return Some(len-s.len()+1)
        }
        let end = s.find(|c: char|c.is_ascii_whitespace() || matches!(c, '/'|'='|'>'))?;
        if end == 0 {
            s = &s[1..];
            continue
        }
        let key = s[..end].to_ascii_lowercase();
        s = s[end..].trim_start();
        let mut val = "";
        if s.starts_with('=') {
            s = s[1..].trim_start();
            if let Some(q @ ('\''|'"')) = s.chars().next() {
                s = &s[1..];
                let end = s.find(q)?;
                val = &s[..end];
                s = &s[end+1..];
            } else {
                let end = s.find(|c: char|c.is_ascii_whitespace() || c == '>')?;
                val = &s[..end];
                s = &s[end..];
            }
        }
        node.attrs.entry(key).or_insert_with( || decode(val, true));
    }
}

pub fn parse_html(mut s: &str) -> Document {
    let mut d = vec![Node {
        tag: "#document".into(), ..Node::default()
    }
    ];
    let mut top = 0;
    while !s.is_empty() {
        if !s.starts_with('<') {
            let end = s.find('<').unwrap_or(s.len());
            add_text(&mut d, top, &s[..end], false);
            s = &s[end..];
            continue
        }
        if s.starts_with("<!--") {
            s = s[4..].split_once("-->").map_or("", |p|p.1);
            continue
        }
        if s.starts_with("<!") || s.starts_with("<?") {
            s = s.split_once('>').map_or("", |p|p.1);
            continue
        }
        let closing = s.starts_with("</");
        s = &s[1..];
        if closing {
            s = s[1..].trim_start()
        }
        if !s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) {
            add_text(&mut d, top, "<", false);
            continue
        }
        let Some(n) = s.find(|c: char|c.is_ascii_whitespace() || matches!(c, '/'|'>')) else {
            break
        };
        let name = s[..n].to_ascii_lowercase();
        let t = name.as_str();
        s = &s[n..];
        if closing {
            let Some((_, rest)) = s.split_once('>') else {
                break
            };
            s = rest;
            if !VOID_ELEMENTS.contains(&t) && !matches!(t, "body" | "html") {
                let barriers: &[&str] = if ENDTAG_BARRIERS.contains(&t) || TABLE_STRUCTURE_TAGS.contains(&t) {
                    &["html", "body"]
                } else {
                    ENDTAG_BARRIERS
                };
                close(&mut d, &mut top, &[t], barriers);
            }
            continue
        }
        let mut node = Node::default();
        let Some(n) = attrs(s, &mut node) else {
            break
        };
        s = &s[n..];
        if d[top].tag == "head" && (BLOCK_TAGS.contains(&t) || matches!(t, "a" | "img" | "br" | "center")) {
            d[top].end = d.len();
            top = d[top].parent;
        }
        if P_CLOSING_TAGS.contains(&t) {
            close(&mut d, &mut top, &["p"], P_SCOPE_BARRIERS)
        }
        let rule: Option<(&[&str], &[&str])> = match t {
            "li" => Some((&["li"], LI_SCOPE_BARRIERS)), "dd"|"dt" => Some((DT_DD_SET, DL_SCOPE_BARRIERS)), "tr" => Some((&["tr"], TR_SCOPE_BARRIERS)), "td"|"th" => Some((TD_TH_SET, CELL_SCOPE_BARRIERS)), "thead"|"tbody"|"tfoot" => Some((TSECTION_SET, TSECTION_SCOPE_BARRIERS)), "option" => Some((&["option"], OPTION_SCOPE_BARRIERS)), "optgroup" => Some((OPTGROUP_SET, OPTGROUP_SCOPE_BARRIERS)), "body" => Some((&["head"], ROOT_BARRIERS)), _ => None
        };
        if let Some((targets, barriers)) = rule {
            close(&mut d, &mut top, targets, barriers)
        }
        let i = d.len();
        node.parent = top;
        node.depth = d[top].depth+1;
        node.tag = name.clone();
        node.end = i+1;
        node.inherit(&d[top]);
        d[top].children.push(i);
        d.push(node);
        if !VOID_ELEMENTS.contains(&t) {
            top = i;
        }
        if matches!(t, "script"|"style"|"textarea"|"title") {
            let k = s.match_indices("</").map(|p|p.0).find(|&j| {
                let tail = &s[j+2..];
                tail.get(..t.len()).is_some_and(|v|v.eq_ignore_ascii_case(t)) && tail.as_bytes().get(t.len()).is_some_and(|b|b.is_ascii_whitespace() || *b == b'>')
            }).unwrap_or(s.len());
            // htmlparser2 decodes references in title but preserves textarea bytes.
            add_text(&mut d, top, &s[..k], t != "title");
            s = &s[k..];
        }
    }
    while top != 0 {
        d[top].end = d.len();
        top = d[top].parent;
    }
    d[0].end = d.len();
    for i in (1..d.len()).rev() {
        if d[i].skip {
            continue
        }
        if d[i].tag == "table" && !d[i].layout {
            let rows = row_ids(&d, i, true);
            if rows.len() == 1 && !d[i..d[i].end].iter().any(|n|matches!(n.tag(), "th"|"caption")) && cells(&d, rows[0]).any(|j|render(&d, j, Mode::Prose).split("\n\n").filter(|s|s.encode_utf16().count() >= 100).count() >= 3) {
                d[rows[0]].prose = true;
                d[i].layout = true;
            }
        }
        let p = d[i].parent;
        let layout = d[i].layout || LAYOUT_TABLE_MARKERS.contains(&d[i].tag()) || (d[p].tag == "table" && matches!(d[i].tag(), "div"|"section") && d[i].block);
        let block = d[i].block || BLOCK_TAGS.contains(&d[i].tag());
        let math = d[i].math || d[i].tag == "math";
        let br = d[i].br || d[i].tag == "br";
        d[p].layout |= layout;
        d[p].block |= block;
        d[p].math |= math;
        d[p].br |= br;
    }
    let vis_hidden: Vec<usize> = (1..d.len())
        .filter(|&i| {
            let n = &d[i];
            let p = n.parent;
            if d[p].ctx.is_hidden || !n.ctx.is_hidden {
                return false;
            }
            if n.attrs.contains_key("hidden")
                || n.a("aria-hidden").trim().eq_ignore_ascii_case("true")
            {
                return false;
            }
            let (dn, vh) = style_hiding(n.a("style"));
            if !vh || dn {
                return false;
            }
            !matches!(
                n.a("role").trim().to_ascii_lowercase().as_str(),
                "tabpanel" | "dialog" | "menu" | "tooltip"
            )
        })
        .collect();
    if !vis_hidden.is_empty() {
        reveal_anti_fouc(&mut d, &vis_hidden);
    }
    Document(d)
}

fn append(out: &mut String, s: &str, separate: bool) {
    if separate {
        if let (Some(a), Some(b)) = (out.chars().next_back(), s.chars().next()) {
            if needs_inline_space(a, b) {
                out.push(' ')
            }
        }
    }
    for c in s.chars() {
        if c.is_whitespace() || c == '\u{feff}' {
            if !out.is_empty() && !out.ends_with([' ', '\n']) {
                out.push(' ')
            }
        } else {
            out.push(c)
        }
    }
}

fn clean(s: &str) -> String {
    let mut out = String::new();
    for line in s.trim().split('\n') {
        if !out.is_empty() && !out.ends_with("\n\n") {
            out.push('\n')
        }
        out.push_str(line.trim_matches([' ', '\t']));
    }
    out
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Readable, Prose, Pre, Spaced, Markdown
}

fn render(d: &Tree, root: usize, mode: Mode) -> String {
    use Mode::*;
    let mut out = String::new();
    let mut stack: Vec<(usize, usize, bool, bool)> = Vec::new();
    let mut prev = false;
    let mut math = false;
    let mut i = root;
    while i<d[root].end || !stack.is_empty() {
        if let Some(&(j, start, old_prev, old_math)) = stack.last() {
            let node: &Node = &d[j];
            if node.end == i {
                stack.pop();
                math = old_math;
                prev = old_prev;
                let t = node.tag();
                if j == root {
                    break
                }
                match mode {
                    Markdown if t == "a" => {
                        let href = node.a("href").trim();
                        let lc = href.to_ascii_lowercase();
                        if lc.starts_with("http://") || lc.starts_with("https://") || (href.starts_with('/') && !href.starts_with("//")) {
                            let inner = out[start..].trim();
                            if !inner.is_empty() {
                                let link = format!("[{inner}]({href})");
                                out.truncate(start);
                                out.push_str(&link);
                            }
                        }
                    },
                    Pre if out.len()>start && matches!(t, "div"|"p"|"li"|"tr") && !out.ends_with('\n') => out.push('\n'),
                    Readable|Prose => {
                        if t == "li" {
                            if !out.ends_with('\n') {
                                out.push('\n')
                            }
                            prev = false
                        } else if READABLE_PARA_BLOCKS.contains(&t) {
                            out.push_str("\n\n");
                            prev = false
                        } else {
                            prev |= out.len()>start
                        }
                    }, _ => ()
                }
                continue
            }
        }
        let node = &d[i];
        let t = node.tag();
        let normal = matches!(mode, Readable|Prose);
        if i != root && (if mode == Markdown {
            node.ctx.is_hidden && !t.is_empty()
        } else {
            NON_VISIBLE_TAGS.contains(&t) || (normal && math && (t == "annotation" || node.a("class").split_whitespace().any(|c|c == "katex-html") || node.a("aria-hidden").eq_ignore_ascii_case("true")))
        }) {
            i = node.end;
            continue
        }
        if t.is_empty() {
            if matches!(mode, Pre|Markdown) {
                out.push_str(&node.text)
            } else {
                append(&mut out, &node.text, mode == Spaced)
            }
            prev = false;
            i += 1;
            continue
        }
        if t == "br" {
            out.push(if mode == Spaced {
                ' '
            } else {
                '\n'
            });
            prev = false;
            i += 1;
            continue
        }
        if i != root && normal {
            if matches!(t, "pre"|"table") {
                out.push_str("\n\n");
                if mode != Prose {
                    out.push_str(&readable(d, i));
                    out.push_str("\n\n")
                }
                i = node.end;
                prev = false;
                continue
            }
            if t == "li" {
                if !out.ends_with('\n') {
                    out.push('\n')
                }
            } else if READABLE_PARA_BLOCKS.contains(&t) {
                out.push_str("\n\n")
            } else if prev && !node.code {
                if let (Some(a), Some(b)) = (
                    out.chars().next_back(),
                    d[i..node.end].iter().filter(|n| !n.skip).find_map(|n| n.text.trim_start().chars().next()),
                ) {
                    if needs_inline_space(a, b) {
                        out.push(' ')
                    }
                }
            }
        }
        stack.push((i, out.len(), prev, math));
        prev = false;
        math |= node.math && node.a("class").split_whitespace().any(|c|c == "katex");
        i += 1;
    }
    match mode {
        Markdown => out, Spaced => out.trim().into(), Pre => {
            let s = out.replace("\r\n", "\n").replace('\r', "\n");
            let mut lines = s.split('\n').skip_while(|l|l.trim().is_empty()).collect::<Vec<_>>();
            while lines.last().is_some_and(|l|l.trim().is_empty()) {
                lines.pop();
            }
            lines.join("\n")
        }, _ => clean(&out)
    }
}

fn spaced(d: &Tree, i: usize) -> String {
    render(d, i, Mode::Spaced)
}

fn cells(d: &Tree, i: usize) -> impl Iterator<Item = usize>+'_ {
    d[i].children.iter().copied().filter(move |&j|TD_TH_SET.contains(&d[j].tag()))
}

fn row_ids(d: &Tree, i: usize, direct: bool) -> Vec<usize> {
    let mut rows = vec![];
    let mut j = i+1;
    while j<d[i].end {
        let t = d[j].tag();
        if t == "tr" {
            rows.push(j)
        }
        if t == "table" || (direct && !TSECTION_SET.contains(&t)) {
            j = d[j].end
        } else {
            j += 1
        }
    }
    rows
}

fn matrix(d: &Tree, rows: &[usize]) -> Vec<Vec<String>> {
    rows.iter().map(|&r|cells(d, r).map(|c|spaced(d, c)).collect()).collect()
}

fn readable(d: &Tree, i: usize) -> String {
    match d[i].tag() {
        "pre" => return render(d, i, Mode::Pre), "table" => (), _ => return render(d, i, Mode::Readable)
    }
    let rows = row_ids(d, i, true);
    let ids: Vec<_> = rows.into_iter().filter(|&r|cells(d, r).next().is_some()).collect();
    if ids.is_empty() {
        return spaced(d, i)
    }
    let grid = matrix(d, &ids);
    let w = grid[0].len();
    let first = ids[0];
    let header = d[d[first].parent].tag == "thead" || cells(d, first).any(|j|d[j].tag == "th") || cells(d, first).zip(&grid[0]).all(|(j, s)|!s.is_empty() && (j+1..d[j].end).any(|k|matches!(d[k].tag(), "strong"|"b") && !d[k].skip && spaced(d, k) == *s));
    let simple = header && ids.len()>1 && (2..=16).contains(&w) && grid.iter().all(|r|r.len() == w) && grid.iter().flatten().skip(1).all(|s|!s.is_empty()) && ids.iter().all(|&r|cells(d, r).all(|j|["colspan", "rowspan"].iter().all(|&k|d[j].attrs.get(k).is_none_or(|v|v == "1"))));
    let mut lines = vec![];
    if simple {
        for row in &grid[1..] {
            lines.push(format!("- {}", row[0]));
            for (k, v) in row.iter().enumerate().skip(1) {
                lines.push(format!("  - {}: {}", grid[0][k], v));
            }
        }
    } else {
        for mut row in grid {
            row.retain(|s|!s.is_empty());
            if !row.is_empty() {
                lines.push(row.join(" | "))
            }
        }
    }
    let caption = d[i].children.iter().find(| && j|d[j].tag == "caption").map(|&j|spaced(d, j)).unwrap_or_default();
    [caption, lines.join("\n")].into_iter().filter(|s|!s.is_empty()).collect::<Vec<_>>().join("\n\n")
}

fn emit(d: &Tree, i: usize, items: &[usize], tag: &str, text: String, out: &mut Vec<(usize, Block)>) {
    if text.is_empty() {
        return
    }
    let word_count = text.split_whitespace().count();
    let mut link_count = 0;
    let mut link_word_count = 0;
    let mut ctx: Option<Context> = None;
    for &id in items {
        for j in id..d[id].end {
            let n = &d[j];
            if n.skip {
                continue
            }
            if n.tag == "a" {
                link_count += 1;
                if !d[n.parent].anchor && !d[i].anchor {
                    link_word_count += spaced(d, j).split_whitespace().count()
                }
            }
            if !n.text.trim().is_empty() {
                let c = &d[n.parent].ctx;
                if let Some(v) = &mut ctx {
                    v.intersect(c)
                } else {
                    ctx = Some(c.clone())
                }
            }
        }
    }
    if d[i].anchor {
        link_count = link_count.max(1);
        link_word_count = word_count
    }
    let mut p = i;
    let teaser = (0..4).any(|_| {
        p = d[p].parent;
        d[p].a("class").split(|c: char|!c.is_ascii_alphanumeric() && c != '_').any(|s|s.eq_ignore_ascii_case("teaser"))
    });
    let table_semantics = tag == "table" && (
        matches!(d[i].a("role").trim().to_ascii_lowercase().as_str(), "table" | "grid" | "treegrid")
        || d[i..d[i].end].iter().any(|n| matches!(n.tag(), "th" | "caption" | "thead"))
    );
    out.push((i, Block {
        tag: tag.into(), text, md_inline: render(d, i, Mode::Markdown), rows: if tag == "table" {
            matrix(d, &row_ids(d, i, false))
        } else {
            vec![]
        }, teaser, word_count, link_word_count: link_word_count.min(word_count), link_count, dom_depth: d[i].depth, parent_id: d[i].parent, table_semantics, context: ctx.unwrap_or_else( || d[i].ctx.clone())
    }));
}

fn inline(d: &Tree, i: usize, mut items: &[usize], prose: bool, out: &mut Vec<(usize, Block)>) {
    let blank = |&j: &usize|d[j].tag.is_empty() && d[j].text.trim().is_empty();
    while items.first().is_some_and(blank) {
        items = &items[1..]
    }
    while items.last().is_some_and(blank) {
        items = &items[..items.len()-1]
    }
    let mut s = String::new();
    let mut prev = false;
    for &j in items {
        match d[j].tag() {
            "" => {
                append(&mut s, &d[j].text, false);
                prev = false
            }, "br" => {
                s.push('\n');
                prev = false
            }, _ => {
                let sub = readable(d, j);
                if sub.is_empty() {
                    continue
                }
                if prev {
                    if let (Some(a), Some(b)) = (s.chars().next_back(), sub.chars().next()) {
                        if needs_inline_space(a, b) {
                            s.push(' ')
                        }
                    }
                }
                s.push_str(&sub);
                prev = true
            }
        }
    }
    let s = clean(&s);
    if prose {
        if let Some((m, y)) = s.split_once(' ') {
            if y.len() == 4 && y.bytes().all(|b|b.is_ascii_digit()) && MONTHS.contains(&m.to_lowercase().as_str()) {
                return
            }
        }
    }
    let primary = if items.len() == 1 && !d[items[0]].tag.is_empty() {
        items[0]
    } else {
        i
    };
    emit(d, primary, items, if prose {
        "p"
    } else {
        "#inline"
    }, s, out);
}

pub fn extract_blocks(doc: &Document) -> Vec<Block> {
    indexed_blocks(doc).into_iter().map(|(_, b)| b).collect()
}

#[path = "geometry.rs"]
pub(crate) mod geometry;
#[path = "metadata.rs"]
pub(crate) mod metadata;
#[path = "features.rs"]
pub(crate) mod features;

pub(crate) fn indexed_blocks(doc: &Document) -> Vec<(usize, Block)> {
    let d = &doc.0[..];
    let mut out = vec![];
    type Task = (usize, bool, Option<Vec<usize>>);
    let mut work: Vec<Task> = vec![];
    let mut k = 1;
    while k<d.len() {
        if !d[k].skip && d[k].tag == "body" {
            work.push((k, false, None));
            k = d[k].end
        } else {
            k += 1
        }
    }
    if work.is_empty() {
        work.push((0, false, None))
    }
    work.reverse();
    while let Some((i, mut prose, run)) = work.pop() {
        if let Some(items) = run {
            inline(d, i, &items[..], prose, &mut out);
            continue
        }
        let n = &d[i];
        let t = n.tag();
        if t == "td" && d[n.parent].prose {
            prose = true;
            let words = spaced(d, i).split_whitespace().count();
            if words>0 && (i..n.end).filter(|&j|d[j].tag == "a" && !d[j].skip && !d[d[j].parent].anchor).map(|j|spaced(d, j).split_whitespace().count()).sum::<usize>() >= words {
                continue
            }
        }
        if ATOMIC_STOP_TAGS.contains(&t) || (t == "table" && !n.layout) || (!prose && t != "body" && BLOCK_TAGS.contains(&t) && !n.block) {
            if prose && t == "table" && d[i..n.end].iter().any(|v|v.tag == "a") && d[i..n.end].iter().any(|v|v.tag == "img") && row_ids(d, i, true).len() == 1 && spaced(d, i).encode_utf16().count()<100 {
                continue
            }
            emit(d, i, &[i], t, readable(d, i), &mut out);
            continue
        }
        let base = work.len();
        let mut pending = vec![];
        let mut br = false;
        for &j in &n.children {
            let c = &d[j];
            if prose && br && c.tag.is_empty() && c.text.trim().is_empty() {
                continue
            }
            let split = prose && br && c.tag == "br";
            br = !split && c.tag == "br";
            if c.skip {
                continue
            }
            if split || BLOCK_TAGS.contains(&c.tag()) || c.block || (prose && c.tag == "font" && c.br) {
                if !pending.is_empty() {
                    work.push((i, prose, Some(std::mem::take(&mut pending))))
                }
                if !split {
                    work.push((j, prose, None))
                }
            } else {
                pending.push(j)
            }
        }
        if !pending.is_empty() {
            work.push((i, prose, Some(pending)))
        }
        work[base..].reverse();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multilingual() {
        let b = extract_blocks(&parse_html("<article class='postBody'><p>café &amp; <a href='/a'>世界</a><p hidden>次"));
        assert_eq!(b[0].text, "café & 世界");
        assert_eq!(b[0].md_inline, "café & [世界](/a)");
        assert_eq!(b[0].link_word_count, 1);
        assert!(b[1].context.is_hidden && b[1].context.extraction_class_flags.contains("post-content"));
        assert_eq!(decode_entities("&#x1f600;&#128;&eacute;"), "😀€é");
    }
    #[test]
    fn table() {
        let b = extract_blocks(&parse_html("<table><tr><th>Key<th>Value<tr><td>α<td>2</table>"));
        assert_eq!(b[0].rows[1], ["α", "2"]);
        assert_eq!(b[0].text, "- α\n  - Value: 2");
    }
    #[test]
    fn deep() {
        let b = extract_blocks(&parse_html(&("<div>".repeat(10000)+"ok")));
        assert_eq!(b[0].dom_depth, 10000);
    }
    #[test]
    fn cjk_inline_and_recovery() {
        let b = extract_blocks(&parse_html("<p>河流与森林</p><p>河流<strong>与</strong>森林</p><p>阅读 <a href='/'>河流与森林</a> 报告</p>"));
        assert_eq!(b[0].text, "河流与森林");
        assert_eq!(b[1].text, "河流与森林");
        assert_eq!(b[2].text, "阅读 河流与森林 报告");

        let unclosed = extract_blocks(&parse_html("<head><title>River</title><center><p>At station 2 the water stayed calm.</p></center>"));
        assert_eq!(unclosed.len(), 1);
        assert!(unclosed[0].text.contains("At station 2"));

        let stray = extract_blocks(&parse_html("<body><p>First.</p></body></html><p>Second.</p>"));
        assert_eq!(stray.len(), 2);
        assert_eq!(stray[1].text, "Second.");

        let sentence = "研究团队在不同季节收集了河流的水样，并且记录了降雨前后的变化。";
        let paras: String = (0..6).map(|i| format!("<p>第{}段，{sentence}{sentence}</p>", i + 1)).collect();
        let doc = parse_html(&format!("<div style=\"visibility:hidden\">{paras}<div hidden>Private</div><div style=\"display:none\">Closed</div><div aria-hidden=\"true\">Hidden</div></div>"));
        let divs: Vec<_> = doc.0.iter().filter(|n| n.tag == "div").collect();
        assert!(!divs[0].ctx.is_hidden);
        assert!(divs[1..].iter().all(|n| n.ctx.is_hidden));

        for attr in ["hidden", "aria-hidden=\"true\"", "role=\"dialog\"", "role=\"tabpanel\""] {
            let d = parse_html(&format!("<div {attr} style=\"visibility:hidden\">{paras}</div>"));
            let first = d.0.iter().find(|n| n.tag == "div").unwrap();
            assert!(first.ctx.is_hidden, "{attr}");
        }
        let d_vis = parse_html(&format!("{paras}<div style=\"visibility:hidden\">{paras}</div>"));
        let hidden_div = d_vis.0.iter().find(|n| n.tag == "div").unwrap();
        assert!(hidden_div.ctx.is_hidden);
    }
}

#[path="candidates.rs"]
pub(crate) mod candidates;
#[path="date_rank.rs"]
pub(crate) mod date_rank;
