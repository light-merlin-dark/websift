// SPDX-License-Identifier: MIT
//! Date evidence retained by the block and metadata projections.
use crate::{dates::normalize, html::features::Input, weights::Head, Error, WeightsBundle};
use std::collections::BTreeMap;

fn flag(b: bool) -> f32 { u8::from(b) as f32 }

// Ordinal within the normalizer's 1990..=2035 range (including leap days).
fn day(iso: &str) -> i32 {
    let mut parts = iso.split('-').filter_map(|s| s.parse::<i32>().ok());
    let y = parts.next().unwrap_or_default();
    let m = parts.next().unwrap_or_default();
    let d = parts.next().unwrap_or_default();
    let march_year = y - i32::from(m < 3);
    march_year * 365 + march_year / 4 + (153 * ((m + 9) % 12) + 2) / 5 + d
}

struct Candidate {
    f: [f32; 52],
    shown: bool,
    near: bool,
    blocks: Vec<usize>,
}

impl Default for Candidate {
    fn default() -> Self {
        let mut f = [0.; 52];
        f[24] = 1.;
        f[29] = 1.;
        Self { f, shown: false, near: false, blocks: vec![] }
    }
}

fn attributes(doc:&super::Document,x:&Input,pool:&mut BTreeMap<String,Candidate>) {
    let d=&doc.0;
    let mut lookup=BTreeMap::new();
    for (id,n) in d.iter().enumerate() {
        if n.attrs.is_empty() && n.tag()!="time" {continue;}
        let time=n.tag()=="time";
        let ip=n.a("itemprop").to_ascii_lowercase();
        let published=ip.contains("datepublished") || ip.contains("datecreated");
        let modified=ip.contains("datemodified");
        if !time && !published && !modified && !n.attrs.keys().any(|k|k=="datetime" || k=="pubdate" || k.starts_with("data-")) {continue;}
        let mut sources=vec![];
        for attr in ["datetime","data-date","data-datetime","data-time","data-timestamp","data-published","data-publish-date","data-published-date","data-updated-date","data-modified-date","data-created-date","pubdate","content"] {
            if attr=="content" && !published && !modified {continue;}
            let raw=n.a(attr);
            if !raw.is_empty() {
                if let Some(iso)=normalize(raw) {sources.push((iso,attr));}
            }
        }
        if !n.a("data-year").is_empty() && !n.a("data-day").is_empty() {
            let raw=format!("{}-{}-{}",n.a("data-year"),n.a("data-month"),n.a("data-day"));
            if let Some(iso)=normalize(&raw) {sources.push((iso,"data-year"));}
        }
        let visible_text=if n.end-id<=256 && (time || published || modified) {super::spaced(d,id)}else{String::new()};
        if !visible_text.is_empty() {
            if let Some(iso)=normalize(&visible_text) {
                if !sources.iter().any(|(s,_)|*s==iso) {sources.push((iso,""));}
            }
        }
        if sources.is_empty() {continue;}
        if lookup.is_empty() {lookup.extend(x.ids.iter().copied().zip(0..));}
        let mut ancestor=id;
        let block=(0..7).find_map(|_|{
            let hit=lookup.get(&ancestor).copied();
            ancestor=d[ancestor].parent; hit
        }).or_else(||lookup.range(id..).next().or_else(||lookup.last_key_value()).map(|(_,i)|*i));
        let class=n.a("class").to_ascii_lowercase();
        for (iso,attr) in sources {
            let c=pool.entry(iso).or_default();
            c.shown|=!n.ctx.is_hidden;
            let f=&mut c.f;
            f[0]+=1.;
            for (k,yes) in [(1,time),(2,attr=="datetime"),(3,!attr.is_empty() && attr!="datetime"),
                (4,published),(5,modified),(12,n.ctx.in_article),(14,n.ctx.in_header),(15,n.ctx.in_footer),
                (18,n.ctx.in_nav),(21,n.code),(30,published || class.contains("publish") || attr.contains("publish")),
                (31,modified || class.contains("updated") || attr.contains("updated") || attr.contains("modified")),
                (37,matches!(n.a(attr).len(),10|13) && n.a(attr).bytes().all(|v|v.is_ascii_digit())),(38,time && visible_text.is_empty()),(46,true)] {
                if yes {f[k]=1.;}
            }
            if let Some(i)=block {
                c.blocks.push(i);
                f[29]=f[29].min(x.rows[i][46]);
                f[20]=f[20].max(flag(x.cards[i]));
                if let Some(h)=x.heading {
                    f[22]=f[22].max(flag(i==h)); f[24]=f[24].min(i.abs_diff(h) as f32/50.);
                    f[25]=f[25].max(flag(i<h)); f[26]=f[26].max(flag(i>h));
                    c.near|=i>h && i<=h+8;
                }
                if let Some((start,end))=x.prose {
                    f[27]=f[27].max(flag(i<=start)); f[28]=f[28].max(flag(i>=end));
                }
            }
        }
    }
}

fn visible(x: &Input, pool: &mut BTreeMap<String, Candidate>) {
    let start = (x.page[21] * x.blocks.len().saturating_sub(1) as f32).round() as usize;
    for (i, (b, row)) in x.blocks.iter().zip(&x.rows).enumerate() {
        if !b.text.bytes().any(|c| c.is_ascii_digit()) { continue; }
        let lead = i < 15 || x.heading.is_some_and(|h| h.abs_diff(i) <= 8)
            || (x.page[4] > 0. && start.abs_diff(i) <= 3);
        let len = b.text.encode_utf16().count();
        if len > 600 && !lead { continue; }
        let text = b.text.chars().take(if len > 800 {260} else {800}).collect::<String>().to_lowercase();
        if b.tag == "pre" && text.lines().any(|l| l.starts_with("from:"))
            && text.lines().any(|l| l.starts_with("date:")) { continue; }
        let ext = &b.context.extraction_class_flags;
        let time = b.tag == "time" || ext.contains("time");
        // Keep full localized date phrases intact; split adjacent revisions.
        let text = text.replace("updated", "|updated").replace("modified", "|modified");
        for s in text.split(['|',';','\n','•','—']) {
            if !time && s.trim().bytes().all(|c| c.is_ascii_digit()) { continue; }
            let Some(iso) = normalize(s) else { continue };
            let c = pool.entry(iso).or_default();
            c.shown |= row[33] + row[34] == 0.;
            let f = &mut c.f;
            if !c.blocks.contains(&i) {f[0] += 1.; c.blocks.push(i); }
            f[1] = f[1].max(flag(time));
            for (j,k) in [(12,24),(13,25),(14,26),(15,27),(16,28),(17,28),(18,29),
                          (19,36),(20,58),(21,31),(22,50),(25,49)] {
                f[j] = f[j].max(row[k]);
            }
            if let Some(h) = x.heading {
                f[24] = f[24].min(i.abs_diff(h) as f32 / 50.);
                f[26] = f[26].max(flag(i > h));
                c.near |= i > h && i <= h + 8;
            }
            f[29] = f[29].min(row[46]);
            let has = |keys: &str| keys.split('|').any(|key| s.contains(key));
            for (j, yes) in [
                (17,b.context.chrome_class_flags.contains("sidebar")),
                (22,row[1..5].contains(&1.)),
                (23,ext.contains("author") || ext.contains("byline")),
                (27,x.page[4] > 0. && i <= start),
                (28,x.prose.is_some_and(|(_,end)|i>=end)),
                (30,ext.contains("publish") || has("publish|posted|publié|publicado|veröffentlicht|pubblicato|公開")),
                (31,has("updated|modified|revised|mis à jour|actualizado|aktualisiert|更新")),
                (32,has("copyright|©|rights reserved")), (33,has("min read|minute read|reading time")),
                (34,s.split_whitespace().any(|w| matches!(w,"by"|"par"|"author"))),
                (35,has("(ap)|reuters")), (37,s.trim().bytes().all(|v| v.is_ascii_digit())),
                (39,has("editor's note|originally published|first published|correction:")), (46,true)
            ] { if yes { f[j] = 1.; } }
        }
    }
}

fn priority(c: &Candidate) -> f32 {
    let f = &c.f;
    let tier = if [1,2,3,4,6,7,11].iter().any(|&i| f[i] > 0.) { 2. }
        else { flag(f[46] > 0. && f[15] + f[19] == 0.) };
    tier * 3. + 1. / (1. + f[24] * 50.) - f[29]
}

#[derive(Default)]
pub(crate) struct Prediction {
    pub iso: Option<String>,
    pub blocks: Vec<usize>,
}
pub(crate) fn rank(doc:&super::Document, x: &Input, w: &WeightsBundle) -> Result<Prediction, Error> {
    let mut pool = BTreeMap::<String,Candidate>::new();
    attributes(doc,x,&mut pool);
    visible(x, &mut pool);
    let m = &x.meta;
    let mut published = m.date.as_ref().filter(|_| m.published).cloned();
    if let Some(s) = &published { pool.entry(s.clone()).or_default().f[6] = 1.; }
    for a in &m.articles {
        let matches = m.articles.len() == 1 || (!a.url.is_empty() && a.url == m.canonical)
            || (!a.headline.is_empty() && (a.headline == m.title || a.headline == m.og
                || x.heading.is_some_and(|h| a.headline == x.blocks[h].text)));
        let p = normalize(&a.published);
        let other = normalize(&a.other_date);
        if matches && published.is_none() && a.article && !a.headline.is_empty() { published.clone_from(&p); }
        for (date, k) in [(&p, if a.head {7} else {8}), (&other,9)] {
            if let Some(s) = date {
                let f = &mut pool.entry(s.clone()).or_default().f;
                f[k] = 1.;
                f[10] = f[10].max(flag(p == other));
                f[47] = f[47].max(flag(matches));
            }
        }
    }
    if let Some(s) = &m.date {
        if !pool.contains_key(s) { pool.entry(s.clone()).or_default().f[9] = 1.; }
    }
    for (i, _) in m.canonical.match_indices('/') {
        let rest = &m.canonical[i+1..];
        if let Some(s) = rest.get(..10).filter(|s| s.starts_with("20") || s.starts_with("199")).and_then(normalize) {
            pool.entry(s).or_default().f[11] = 1.;
            break;
        }
    }
    let heads: Vec<_> = pool.iter().filter(|(_,c)| c.f[6] + c.f[7]*c.f[47] > 0.).map(|(s,_)| day(s)).collect();
    let mut items: Vec<_> = pool.into_iter().collect();
    if items.len() > 64 {
        items.sort_by(|a,b| priority(&b.1).total_cmp(&priority(&a.1)));
        items.truncate(64);
        items.sort_by(|a,b| a.0.cmp(&b.0));
    }
    let n = items.len();
    if n == 0 { return Ok(Prediction::default()); }
    let shown = items.iter().any(|(_,c)| c.shown);
    for (i,(s,c)) in items.iter_mut().enumerate() {
        let f = &mut c.f;
        let d = day(s);
        f[0] = f[0].ln_1p();
        f[40] = flag(heads.contains(&d));
        f[41] = flag(heads.iter().any(|h| h.abs_diff(d) <= 1));
        f[42] = flag(shown);
        f[43] = (n as f32).ln_1p();
        f[44] = flag(i == 0);
        f[45] = flag(i+1 == n);
        f[48] = flag(!c.shown) * f[46];
        f[49..].copy_from_slice(&[x.page[11],x.page[2],x.page[4]]);
    }
    items.sort_by(|a,b| b.1.f[46].total_cmp(&a.1.f[46]).then(a.1.f[29].total_cmp(&b.1.f[29])));
    let rows:Vec<_>=items.iter().map(|(_,c)|c.f).collect();
    let scores=crate::rankers::relative(w,Head::Date,&rows)?;
    let mut best=(1..n).fold(0,|a,b|if scores[b]>scores[a] {b}else{a});
    let score=scores[best];
    let winner=&items[best].1.f;
    if winner[5]+winner[9]>0. && winner[6]+winner[7]==0. {
        if let Some(i)=items.iter().position(|(s,c)| c.f[6]>0. && c.f[7]+c.f[8]>0. && s<&items[best].0) {best=i;}
    }
    let missing = 1. - score >= w.limits.date_missing;
    if let Some(p) = items.iter().position(|(s,_)| Some(s) == published.as_ref()) {
        let f = items[p].1.f;
        let d = day(&items[p].0);
        if missing || items[best].1.f[9] > 0. || day(&items[best].0).abs_diff(d) <= 1
            || (f[6] > 0. && f[7]+f[8] > 0.) { best = p; }
        if f[0] == 0. {
            if let Some(i) = items.iter().position(|(s,c)| c.near && c.f[9] > 0.
                && c.f[30] + c.f[15] == 0. && day(s) - d > 90) { best = i; }
        }
    } else if missing {
        return Ok(Prediction::default());
    }
    let (iso,c)=items.swap_remove(best);
    Ok(Prediction{iso:Some(iso),blocks:c.blocks})
}
