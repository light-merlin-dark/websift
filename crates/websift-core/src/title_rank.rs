// SPDX-License-Identifier: MIT
//! Title sightings and the 44-column Tiny title head, reusing body context.
use crate::{html::features::Input, weights::Head, Error, WeightsBundle};
use std::collections::HashMap;

fn len(s:&str)->usize { s.encode_utf16().count() }
fn wc(s:&str)->usize { s.split_whitespace().count() }
fn flag(b:bool)->f32 { u8::from(b) as f32 }
fn log(n:usize)->f32 { (n as f64).ln_1p() as f32 }
fn strip(s:&str)->&str {
    for sep in [" | "," :: "," » "," · "," • "," — "," – "," - "] {
        if let Some((a,b))=s.rsplit_once(sep) {
            if matches!(sep," — "|" – "|" - ") {
                if wc(a)>=3 && wc(b)<=3 && len(b)<=35 && b.starts_with(char::is_uppercase) {return a;}
            } else if (wc(a)>=2 || len(a)>=12) && wc(b)<=5 && len(b)<=45 {return a;}
        }
    }
    s
}
fn tokens(s:&str)->Vec<String> {
    s.to_lowercase().split(|c:char| !c.is_alphanumeric()).filter(|x|!x.is_empty()).map(str::to_owned).collect()
}
fn sim(a:&[String],b:&[String])->(f32,f32) {
    let mut bag=HashMap::new();
    for t in a { *bag.entry(t).or_insert(0usize)+=1; }
    let mut n=0;
    for t in b {
        if let Some(k)=bag.get_mut(t) {
            if *k>0 { *k-=1; n+=1; }
        }
    }
    (2.0*n as f32/(a.len()+b.len()).max(1) as f32,n as f32/a.len().max(1) as f32)
}
struct Item {
    text:String, key:String, tag:usize, display:usize, block:Option<usize>,
    count:usize, row:[f32;44], priority:f32,
}
#[derive(Default)]
struct Pool { items:Vec<Item>, index:HashMap<String,usize> }
impl Pool {
    fn add(&mut self,raw:&str,display:usize,tag:usize,block:Option<usize>,r:[f32;44]) {
        let s=raw.split_whitespace().collect::<Vec<_>>().join(" ");
        let t=s.strip_suffix(" #").unwrap_or_else(||s.trim_end_matches(['¬','¶','§','🔗'])).trim();
        if len(t)>350 || wc(t)>55 {return;}
        let key=tokens(t).join(" ");
        if key.is_empty(){return;}
        if let Some(&i)=self.index.get(&key) {
            let a=&mut self.items[i];
            a.count+=1;
            if display>a.display { a.display=display; t.clone_into(&mut a.text); }
            if tag>a.tag {a.tag=tag; a.block=block;}
            a.row[1]=a.row[1].max(r[1]);
            if block.is_some() {
                for (j,&v) in r.iter().enumerate().take(23).skip(6) {
                    a.row[j]=if matches!(j,6..=9|12..=14) {a.row[j].max(v)} else {a.row[j].min(v)};
                }
            }
        } else {
            self.index.insert(key.clone(),self.items.len());
            self.items.push(Item{text:t.into(),key,tag,display,block,count:1,row:r,priority:0.0});
        }
    }
}

pub(crate) fn rank(x:&Input,w:&WeightsBundle)->Result<Option<String>,Error> {
    let m=&x.meta;
    let og=strip(&m.og);
    let tw=strip(&m.twitter);
    let refs=[m.og.as_str(),og,&m.title,tw].map(tokens);
    let max_sim=|a:&[String]|refs.iter().map(|b|sim(a,b).0).fold(0.0,f32::max);
    let mut pool=Pool::default();
    let mut prefix=vec![0usize];
    let mut total=0;
    let mut cues=Vec::new();
    let mut first=true;
    let mut first_one=true;
    for (i,(b,r)) in x.blocks.iter().zip(&x.rows).enumerate() {
        let c=&b.context;
        let ext=|k:&str|c.extraction_class_flags.contains(k);
        let hidden=c.is_hidden || r[34]>0.0;
        cues.push(!c.is_hidden && len(&b.text)<=300 && (r[61]+r[62]>0.0 || ["author","byline","date","publish","time"].into_iter().any(ext)));
        let prose=matches!(b.tag.as_str(),"p"|"blockquote"|"li"|"div"|"section"|"dd"|"#inline") && ((b.word_count>=15 && r[20]<0.45)||(b.word_count>=10 && r[20]<0.25 && r[16]>0.0));
        if !hidden && !c.in_nav && !c.in_footer && r[58]+r[30]+r[32]+r[36]+r[38]==0.0 && (prose || (b.tag=="pre" && b.word_count>=8 && r[20]<0.3)) {total+=b.word_count;}
        prefix.push(total);
        let headline=ext("headline");
        let class=headline || ext("title");
        let (tag,display)=match b.tag.as_str() {
            "h1"=>(4,if hidden {35}else{60}),
            "h2"=>(3,if hidden {30}else{50}),
            "h3"=>(2,if hidden {28}else{45}),
            _ if class && (headline || r[46]<=0.55) && wc(&b.text)<=35 =>(1,if headline {42}else{38}),
            _ if i<35 && !c.is_hidden && (2..=35).contains(&b.word_count) && max_sim(&tokens(&b.text))>=0.65 =>(1,40),
            _=>continue,
        };
        let mut row=[0.0;44];
        let visible=tag>=2 && !hidden && !c.in_nav;
        row[0]=1.0;
        row[6..23].copy_from_slice(&[flag(headline),flag(class),flag(visible && first_one && tag==4),flag(visible && first),
            flag(b.link_count==1 && r[20]>=0.7),0.0,r[26],r[25],r[24],r[29],r[27],r[28],r[36],r[58],flag(hidden),r[46],r[45]]);
        if visible {first=false; if tag==4 {first_one=false;}}
        pool.add(&b.text,display,tag,Some(i),row);
    }
    let mut head=[0.0;44]; head[1]=1.0;
    let mut ld=Vec::new();
    for a in &m.articles {
        if !a.headline.is_empty() {pool.add(&a.headline,26,0,None,head);ld.push(tokens(&a.headline));}
    }
    for (s,d) in [(og,28),(m.og.as_str(),24),(tw,23),(m.twitter.as_str(),20),(&m.title,25)] {
        if (d!=24 || s!=og) && (d!=20 || s!=tw) {pool.add(s,d,0,None,head);}
    }
    let mut items=pool.items;
    if items.len()>64 {
        for a in &mut items {
            let r=&a.row;
            let tier=if a.tag==4 || r[1]+r[6]>0.0 {20.0}else if a.tag>=3 || r[7]>0.0 {10.0}else{0.0};
            a.priority=tier-4.0*r[15].max(r[16])+1.5*r[13].max(r[14])+2.0*max_sim(&tokens(&a.text))-r[21].max(r[1]-r[0]);
        }
        items.sort_by(|a,b|b.priority.total_cmp(&a.priority));items.truncate(64);
    }
    items.sort_by(|a,b|b.row[0].total_cmp(&a.row[0]).then(a.row[21].total_cmp(&b.row[21])).then(b.tag.cmp(&a.tag)).then_with(||a.key.encode_utf16().cmp(b.key.encode_utf16())));
    let count=log(items.len());
    let primary=[&refs[1],&refs[0],&refs[2]].into_iter().find(|t|!t.is_empty()).or_else(||ld.first());
    let mut rows=Vec::with_capacity(items.len());
    for a in &items {
        let mut r=a.row;
        if a.tag>0 {r[6-a.tag]=1.0;}
        let s=&a.text;
        let t=tokens(s);
        r[23]=log(wc(s));r[24]=log(len(s));
        r[25]=s.chars().filter(|c|c.is_uppercase()).count() as f32/s.chars().filter(|c|c.is_alphabetic()).count().max(1) as f32;
        r[26]=flag(s.ends_with(['.','!','?']));
        for (v,b) in r[27..31].iter_mut().zip(&refs){*v=sim(&t,b).0;}
        r[31]=ld.iter().map(|b|sim(&t,b).0).fold(0.0,f32::max);
        r[33]=primary.map_or(0.0,|b|sim(&t,b).1);
        r[35]=flag(wc(s)<=2 && len(s)<=24 && r[12]+r[15]>0.0);
        if let Some(i)=a.block {
            r[36]=log(total-prefix[i+1]);r[37]=log(prefix[i]);
            r[38]=flag(x.page[4]>0.0 && x.rows[i][46]<=x.page[21]);
            r[39]=flag((i.saturating_sub(5)..(i+7).min(cues.len())).any(|j|j!=i && cues[j]));
        } else {r[36]=log(total);r[38]=1.0;}
        r[40..].copy_from_slice(&[log(a.count),count,x.page[2],x.page[4]]);
        rows.push(r);
    }
    let scores=crate::rankers::relative(w,Head::Title,&rows)?;
    let best=(0..items.len()).reduce(|a,b|if scores[b]>scores[a] {b}else{a}).map(|i|items.swap_remove(i).text);
    if let Some(s)=&best {
        if len(&m.og)>=25 && s.contains(&m.og) && len(&m.og)*100>len(s)*48 {return Ok(Some(m.og.clone()));}
    }
    Ok(best)
}
