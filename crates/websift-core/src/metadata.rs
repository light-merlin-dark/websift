// SPDX-License-Identifier: MIT
use super::{Document, decode_entities};
use crate::{dates,json::{parse, Value}};
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct Credit {
    pub name:String, pub person:bool, pub org:bool, pub url:bool,
}
#[derive(Default)]
pub(crate) struct Article {
    pub credits: Vec<Credit>,
    pub article: bool, pub head: bool, pub headline: String, pub author: String,
    pub published: String, pub other_date: String, pub url: String, pub body: String,
}
#[derive(Default)]
pub(crate) struct Metadata {
    pub title: String, pub og: String, pub twitter: String, pub canonical: String,
    pub author: String, pub date: Option<String>, pub published: bool, pub og_article: bool,
    pub articles: Vec<Article>,
}
fn clean(s: &str) -> String { decode_entities(s).split_whitespace().collect::<Vec<_>>().join(" ") }
fn is_han(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF)
}

fn strip_cjk_underscore(s: &str) -> Option<String> {
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    let mut parts = Vec::new();
    let mut start = 0;
    for k in 1..chars.len().saturating_sub(1) {
        if chars[k].1 == '_' && is_han(chars[k - 1].1) && is_han(chars[k + 1].1) {
            parts.push(s[start..chars[k].0].trim());
            start = chars[k].0 + 1;
        }
    }
    if parts.is_empty() {
        return None;
    }
    parts.push(s[start..].trim());
    let first = parts[0];
    if first.encode_utf16().count() >= 6 && parts[1..].iter().all(|p| {
        let n = p.encode_utf16().count();
        (1..=16).contains(&n)
    }) {
        Some(first.into())
    } else {
        None
    }
}

fn strip(s: &str, site: &str) -> String {
    for sep in [" | "," :: "," » "," · "," • "," — "," – "," - "] {
        if let Some((a,b)) = s.rsplit_once(sep) {
            if a.eq_ignore_ascii_case(site) { return b.into(); }
            if b.eq_ignore_ascii_case(site) || (b.split_whitespace().count() <= 4 && a.len() > b.len() && (sep == " | " || a.len() > 2*b.len())) { return a.into(); }
        }
    }
    strip_cjk_underscore(s).unwrap_or_else(|| s.into())
}
fn objects<'a>(v: &'a Value, out: &mut Vec<&'a Value>, ids: &mut HashMap<&'a str,&'a Value>, eligible: bool) {
    match v {
        Value::Array(a) => for item in a { objects(item,out,ids,eligible); },
        Value::Object(fields) => {
            let id = v.get("@id").text();
            if !id.is_empty() && fields.len()>1 { ids.insert(id,v); }
            if eligible { out.push(v); }
            for (k,x) in fields { objects(x,out,ids,eligible && !matches!(k.as_str(),"author"|"creator"|"publisher"|"image"|"logo")); }
        }
        Value::Scalar(s) => { let _ = s; }, Value::Text(_) => (),
    }
}
fn ld(data: &[(bool,Value)]) -> Vec<Article> {
    let mut ids = HashMap::new();
    let mut all = Vec::new();
    for (head,v) in data {
        let mut nodes = Vec::new();
        objects(v,&mut nodes,&mut ids,true);
        all.extend(nodes.into_iter().map(|node| (*head,node)));
    }
    let mut result = Vec::new();
    for (head,v) in all {
        let mut article = false;
        let mut page = false;
        for ty in v.get("@type").list() {
            match ty.text().rsplit('/').next().unwrap_or("") {
                "Article"|"BlogPosting"|"NewsArticle"|"TechArticle"|"SocialMediaPosting"|"ScholarlyArticle"|"Report"|"OpinionNewsArticle"|"AnalysisNewsArticle"|"AdvertiserContentArticle"|"SatiricalArticle"|"AskPublicNewsArticle"|"BackgroundNewsArticle"|"ReportageNewsArticle"|"ReviewNewsArticle"|"LiveBlogPosting"|"DiscussionForumPosting"|"Posting" => article = true,
                "WebPage"|"ItemPage"|"CollectionPage" => page = true, _=>(),
            }
        }
        if !article && !page { continue; }
        let field = |k: &str| clean(v.get(k).text());
        let mut credits = Vec::new();
        for a in v.get("author").list().iter().chain(v.get("creator").list()) {
            let x = ids.get(a.get("@id").text()).copied().unwrap_or(a);
            let mut author = clean(x.text());
            if author.is_empty() { author = clean(x.get("name").text()); }
            if author.is_empty() { author = clean(&format!("{} {}",x.get("givenName").text(),x.get("familyName").text())); }
            if !author.is_empty() {
                let ty=x.get("@type").text();
                credits.push(Credit{name:author,person:ty=="Person",org:ty=="Organization",url:!x.get("url").text().is_empty()});
            }
        }
        let url = ["url","mainEntityOfPage"].iter().flat_map(|k| [field(k),clean(v.get(k).get("@id").text())]).find(|s| !s.is_empty()).unwrap_or_default();
        let other_date = [field("dateCreated"),field("dateModified")].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        let author=credits.first().map(|c|c.name.clone()).unwrap_or_default();
        let a = Article {credits,article,head,headline:field("headline"),author,published:field("datePublished"),other_date,url,body:v.get("articleBody").text().into()};
        if article || [&a.headline,&a.author,&a.published,&a.other_date].iter().any(|x| !x.is_empty()) { result.push(a); }
    }
    result
}
pub(crate) fn extract(doc: &Document) -> Metadata {
    let d = &doc.0;
    let mut m = Metadata::default();
    let mut map = HashMap::new();
    let mut data = Vec::new();
    let mut modified: Option<String> = None;
    let mut head = true;
    for n in d {
        let raw = || n.children.iter().map(|&j| d[j].text.as_str()).collect::<String>();
        match n.tag() {
            "body" => head = false,
            "title" if m.title.is_empty() => m.title = clean(&raw()),
            "link" if m.canonical.is_empty() && n.a("rel").split_whitespace().any(|s|s.eq_ignore_ascii_case("canonical")) => m.canonical = n.a("href").trim().into(),
            "script" if n.a("type").to_ascii_lowercase().contains("ld+json") => {
                let s = raw();
                let s = s.trim().trim_start_matches("<!--").trim_end_matches("-->").trim_start_matches("<![CDATA[").trim_end_matches("]]>");
                if let Some(v) = parse(s).or_else(|| parse(&decode_entities(s))) { data.push((head,v)); }
            }
            "meta" => {
                let val = clean(n.a("content"));
                if val.is_empty() { continue; }
                for attr in ["name","property","itemprop","http-equiv"] {
                    let key = n.a(attr).trim().to_ascii_lowercase();
                    match key.as_str() {
                        "author"|"authors"|"article:author"|"dc.creator"|"dcterms.creator"|"parsely-author"|"sailthru.author"|"citation_author"|"creator" if m.author.is_empty() && !val.starts_with('/') && !val.contains("://") => m.author.clone_from(&val),
                        "article:published_time"|"article:published"|"og:published_time"|"datepublished"|"publishdate"|"publish_date"|"pubdate"|"firstpublishedtime"|"dc.date"|"dc.date.issued"|"dcterms.created"|"dcterms.issued"|"datecreated"|"published_at"|"parsely-pub-date"|"sailthru.date"|"citation_publication_date"|"citation_online_date" => { m.published = true; m.date = m.date.or_else(|| dates::normalize(&val)); }
                        "article:modified_time"|"article:modified"|"datemodified"|"og:updated_time"|"og:modified_time"|"last-modified"|"lastmodifiedtime"|"dcterms.modified"|"revised" => modified = modified.or_else(|| dates::normalize(&val)),
                        "og:title"|"og:site_name"|"og:type"|"og:url"|"twitter:title" => { map.entry(key).or_insert_with(||val.clone()); }
                        _=>(),
                    }
                }
            }
            _=>(),
        }
    }
    m.articles = ld(&data);
    m.title = strip(&m.title,map.get("og:site_name").map_or("",String::as_str));
    m.og = map.remove("og:title").unwrap_or_default();
    m.twitter = map.remove("twitter:title").unwrap_or_default();
    m.og_article = map.get("og:type").is_some_and(|s|matches!(s.to_ascii_lowercase().as_str(),"article"|"blog"|"news"|"blogposting"|"newsarticle"));
    if m.author.is_empty() { if let Some(a) = m.articles.iter().find(|a| !a.author.is_empty()) { m.author.clone_from(&a.author); } }
    m.date = m.date.or_else(||m.articles.iter().find_map(|a|dates::normalize(&a.published))).or_else(||m.articles.iter().find_map(|a|dates::normalize(&a.other_date))).or(modified);
    m
}
