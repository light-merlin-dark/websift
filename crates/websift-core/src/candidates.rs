// SPDX-License-Identifier: MIT
//! Author sightings in DOM order, merged by normalized name before ranking.
use super::{features::Input, spaced, Document, Tree};
use crate::{authors, dates};
use std::collections::BTreeMap;

pub(crate) struct Candidate {
    pub name: String,
    pub blocks: Vec<usize>,
    pub row: [f32; 80],
}
fn any(s:&str, words:&str) -> bool { words.split('|').any(|w|s.contains(w)) }
fn bit(v:bool) -> f32 { u8::from(v) as f32 }
fn tokens(s:&str) -> Vec<String> {
    s.split(|c:char|!c.is_alphanumeric()).filter(|s|!s.is_empty()).map(str::to_lowercase).collect()
}
fn similarity(a:&str,b:&str)->f32 {
    let mut words=tokens(a);
    let other=tokens(b);
    let n=words.len()+other.len();
    let mut hits=0;
    for word in other {
        if let Some(i)=words.iter().position(|w|w==&word) { words.swap_remove(i); hits+=1; }
    }
    (2*hits) as f32/n.max(1) as f32
}
fn signals(d:&Tree, mut id:usize, raw:&str)->[f32;80] {
    let mut r=[0.;80];
    let ctx=&d[id].ctx;
    r[0]=1.; r[29]=bit(ctx.in_article); r[31]=bit(ctx.in_header); r[32]=bit(ctx.in_footer);
    r[34]=bit(ctx.in_nav); r[35]=bit(ctx.chrome_class_flags.iter().any(|v|any(v,"related|recommend")));
    r[36]=bit(ctx.chrome_class_flags.contains("comment")); r[38]=bit(ctx.is_hidden);
    for depth in 0..6 {
        let n=&d[id];
        if matches!(n.tag(),"body"|"html"|"#document") {break;}
        match n.tag() {
            "a"=> {
                let h=n.a("href").to_ascii_lowercase();
                r[9]=1.; r[7]=bit(any(&h,"/author/|/authors/|/profile/|/people/|/user/|/@"));
                r[8]=bit(any(&h,"linkedin.com/in/|twitter.com/|x.com/|github.com/"));
                r[66]=bit(any(&h,"/category/|/tag/"));
            }
            "address"|"dl"=>r[10]=1., "button"=>r[11]=1., "h1"|"h2"|"h3"|"h4"|"h5"|"h6"=>r[12]=1.,
            "main"=>r[30]=1., "aside"=>r[33]=1., _=>(),
        }
        if depth<4 && !n.attrs.is_empty() {
            let blob=[n.a("class"),n.a("id"),n.a("aria-label"),n.a("data-testid")].join(" ").to_ascii_lowercase();
            let flags=[n.a("rel").split_whitespace().any(|s|s.eq_ignore_ascii_case("author")),
                any(&n.a("itemprop").to_ascii_lowercase(),"author|creator"),any(&blob,"author|writer|contributor"),
                any(&blob,"byline|by-line|by_line"),any(&blob,"meta|credit|post-info")];
            for (k,flag) in flags.into_iter().enumerate() { if flag {r[2+k]=1.;} }
            if any(&blob,"avatar|bio") {r[13]=1.;}
        }
        id=n.parent;
    }
    let low=raw.trim().to_lowercase();
    r[46]=bit(["by ","written by ","posted by ","par ","por ","von ","di ","door ","author:"].iter().any(|p|low.starts_with(p)));
    r[47]=bit(any(&low,", editor|, reporter|, writer|, journalist"));
    r[48]=bit(low.chars().any(|c|c.is_ascii_digit()) && dates::normalize(raw).is_some());
    r[49]=bit(any(&low,"min read|minute read")); r[50]=bit(low.contains('@'));
    r[51]=bit(any(&low,"reviewed by|edited by|photo by|translated by"));
    r[63]=bit(r[51]>0. && r[46]==0.); r[67]=bit(any(&low,"author:|authors:|written by"));
    r
}
fn strong(r:&[f32;80])->bool { [2,3,4,5,7,10,46].iter().any(|&k|r[k]>0.) }
fn add(map:&mut BTreeMap<String,Candidate>, raw:&str, block:Option<usize>, flags:[f32;80], group:usize) {
    if raw.is_empty() || raw.len()>3200 || raw.contains("://") {return;}
    let names=authors::parse(raw.split(" on behalf of ").next().unwrap_or(raw));
    let count=group.max(names.len());
    for name in names {
        let key=authors::key(&name);
        if key.is_empty() || !(2..=85).contains(&name.encode_utf16().count()) || name.split_whitespace().count()>9 || !name.chars().any(char::is_alphabetic) {continue;}
        if map.len()>=256 && !map.contains_key(&key) && flags[0]>0. {continue;}
        let a=map.entry(key).or_insert_with(||Candidate{name,blocks:vec![],row:[0.;80]});
        if let Some(i)=block {if a.blocks.last()!=Some(&i) {a.blocks.push(i);}}
        let r=&mut a.row;
        let hidden=if r[0]>0. && flags[0]>0. {r[38].min(flags[38])}else{r[38].max(flags[38])};
        for (v,f) in r.iter_mut().zip(flags) {*v=v.max(f);}
        r[38]=hidden; r[1]+=flags[0]; r[60]=r[60].max(count as f32);
    }
}

pub(crate) fn collect(doc:&Document,x:&Input,title:&str)->Vec<Candidate> {
    let d=&doc.0;
    let mut map=BTreeMap::new();
    for (i,b) in x.blocks.iter().enumerate() {
        if b.context.in_nav || b.tag=="pre" || b.text.len()>3200 {continue;}
        let id=x.ids[i];
        let mut explicit=false;
        for j in id..d[id].end.min(id+256) {
            let n=&d[j];
            if n.skip || n.code || (n.attrs.is_empty() && !matches!(n.tag(),"address"|"button"|"dd")) {continue;}
            if n.end-j>256 {continue;}
            let f=signals(d,j,"");
            if !strong(&f) && f[6]+f[8]+f[11]==0. {continue;}
            let raw=spaced(d,j);
            if raw.is_empty() || raw.encode_utf16().count()>800 {continue;}
            let r=signals(d,j,&raw);
            explicit|=strong(&r);
            // A separate byline label is not part of the linked person's name.
            // Keep particles such as Von and Di when inside the name itself.
            let credit=raw.split_once(' ').and_then(|(label,name)| {
                let label=label.trim_end_matches([':', '：']).to_lowercase();
                if !matches!(label.as_str(),"by"|"par"|"von"|"por"|"di"|"door"|"投稿"|"작성"|"作者"|"بقلم") {return None;}
                n.children.iter().any(|&k|d[k].a("rel").eq_ignore_ascii_case("author") && spaced(d,k)==name).then_some(name)
            }).unwrap_or(&raw);
            add(&mut map,credit,Some(i),r,1);
        }
        if explicit || x.heading==Some(i) || x.cards[i] {continue;}
        let r=signals(d,id,&b.text);
        if strong(&r) || (b.word_count<=5 && x.heading.is_some_and(|h|i.abs_diff(h)<=5) &&
            !b.text.ends_with(['.','?','!']) && !b.text.chars().any(char::is_numeric) && b.text.split_whitespace().all(|w|w.starts_with(char::is_uppercase))) {
            add(&mut map,&b.text,Some(i),r,1);
        }
    }
    for a in &x.meta.articles {
        for c in &a.credits {
            let mut r=[0.;80];
            r[14]=bit(a.head); r[15]=bit(!a.head); r[16]=bit(c.person); r[17]=bit(c.org); r[18]=bit(c.url);
            r[19]=bit(x.meta.articles.len()==1 || similarity(&a.headline,title)>=0.5 || (!a.url.is_empty() && a.url==x.meta.canonical));
            r[23]=r[14]; r[52]=r[17];
            add(&mut map,&c.name,None,r,a.credits.len());
        }
    }
    let mut head=true;
    for n in d {
        if n.tag()=="body" {head=false;}
        if n.tag()!="meta" {continue;}
        let mut r=[0.;80];
        for attr in ["name","property","itemprop"] {
            match n.a(attr).to_ascii_lowercase().as_str() {
                "author"|"authors"|"dc.creator"|"dcterms.creator"|"parsely-author"|"sailthru.author"|"citation_author"|"creator"=>r[20]=1.,
                "article:author"=>r[21]=1., _=>continue,
            }
            r[23]=bit(head); add(&mut map,n.a("content"),None,r,1); break;
        }
    }
    let mut list:Vec<_>=map.into_values().collect();
    for a in &mut list {a.blocks.sort_unstable(); a.blocks.dedup();}
    list.sort_by_key(|a|(!strong(&a.row) && a.row[14..23].iter().all(|&v|v==0.),a.blocks.first().copied().unwrap_or(usize::MAX)));
    list.truncate(64);
    list.sort_by_key(|a|a.blocks.first().copied().unwrap_or(usize::MAX));
    if list.is_empty() {return list;}
    let valid=|a:&Candidate|strong(&a.row) && a.row[38]+a.row[34]+a.row[35]==0.;
    let has=list.iter().any(valid);
    let mut marked=vec![false;x.blocks.len()];
    for a in list.iter().filter(|a|valid(a)) {for &i in &a.blocks {marked[i]=true;}}
    let dates:Vec<_>=x.blocks.iter().enumerate().filter(|(_,b)|b.text.len()<=300 && b.text.chars().any(char::is_numeric) && dates::normalize(&b.text).is_some()).map(|(i,_)|i).collect();
    let names:Vec<_>=list.iter().map(|a|a.name.to_lowercase()).collect();
    for (a,low) in list.iter_mut().zip(&names) {
        let r=&mut a.row;
        let words:Vec<_>=a.name.split_whitespace().collect();
        let wc=words.len();
        let visible=r[0]>0.;
        r[1]=r[1].ln_1p(); r[24]=bit(visible && r[14..23].iter().any(|&v|v>0.));
        r[25]=bit(has); r[26]=bit(!visible && has); r[28]=similarity(&a.name,title);
        r[39]=1.;r[40]=1.;r[42]=1.;r[62]=1.;
        for &i in &a.blocks {
            r[37]=r[37].max(bit(x.cards[i])); r[65]=r[65].max(bit(marked[i]));
            r[39]=r[39].min(i as f32/x.blocks.len().saturating_sub(1).max(1) as f32);
            if let Some(h)=x.heading {r[40]=r[40].min(i.abs_diff(h) as f32/50.);r[41]=r[41].max(bit(i<h));}
            for &j in &dates {r[42]=r[42].min(i.abs_diff(j) as f32/30.);}
            if let Some((start,end))=x.prose {
                r[43]=r[43].max(bit(i<=start)); r[44]=r[44].max(bit(i>=end));
                r[45]=r[45].max(bit(i+2>=end && i<=end+18));
                let delta=(i as f32-start as f32)/30.;
                if delta.abs()<r[62].abs() {r[62]=delta;}
            }
        }
        r[52]=r[52].max(bit(any(low," news| media| team| staff| agency| press| editorial| inc.")));
        r[53]=wc.min(8) as f32/8.; r[54]=a.name.encode_utf16().count().min(60) as f32/60.;
        r[55]=bit((2..=3).contains(&wc)); r[56]=bit(wc==1);
        r[57]=bit(words.iter().all(|w|matches!(*w,"de"|"del"|"van"|"von"|"la"|"da") ||
            (w.starts_with(char::is_uppercase) && (w.chars().count()<=2 || w.chars().any(char::is_lowercase)))));
        r[58]=bit(a.name.chars().any(|c|c.is_ascii_digit())); r[59]=bit(a.name.chars().any(|c|!c.is_ascii() && c.is_alphabetic()));
        r[60]=r[60].ln_1p(); r[61]=(names.len() as f32).ln_1p();
        r[64]=bit(any(low,"read more|subscribe|sign in|share this"));
        r[68]=bit(low.split_whitespace().all(|w|matches!(w,"editor"|"writer"|"reporter"|"correspondent"|"senior"|"staff")));
        r[69]=bit(wc==1 && low.chars().count()>=3 && names.iter().any(|s|s.contains(' ') && s.starts_with(low)));
    }
    list
}
