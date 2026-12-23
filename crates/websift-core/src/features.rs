// SPDX-License-Identifier: MIT
//! Body-only page context, window matrix and edge evidence.
use super::{geometry, indexed_blocks, metadata::{self,Metadata}, Block, Document};
use crate::dates;
use std::collections::{HashMap, HashSet};

pub(crate) struct Input {
    pub blocks: Vec<Block>, pub page: Vec<f32>, pub rows: Vec<Vec<f32>>,
    pub ids: Vec<usize>, pub cards: Vec<bool>, pub prose: Option<(usize,usize)>,
    pub meta: Metadata, pub heading: Option<usize>,
}
fn f(x:bool)->f64 { u8::from(x) as f64 }
fn log(x:usize)->f64 { (x as f64).ln_1p() }
fn ratio(a:usize,b:usize)->f64 { a as f64 / b.max(1) as f64 }
fn chrome(b:&Block, keys:&str)->bool { keys.split_whitespace().any(|s|b.context.chrome_class_flags.contains(s)) }
fn ext(b:&Block, keys:&str)->bool { keys.split_whitespace().any(|s|b.context.extraction_class_flags.contains(s)) }
fn tokens(s:&str)->Vec<String> {
    let mut t:Vec<_> = s.to_lowercase().split(|c:char| !c.is_alphanumeric()).filter(|s|!s.is_empty()).map(str::to_owned).collect();
    t.sort_unstable(); t
}
fn similarity(a:&[String],b:&[String])->f64 {
    let (mut i,mut j,mut n)=(0,0,0);
    while i<a.len() && j<b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less=>i+=1, std::cmp::Ordering::Greater=>j+=1,
            std::cmp::Ordering::Equal=>{i+=1;j+=1;n+=1;}
        }
    }
    ratio(2*n,a.len()+b.len())
}
// A small script-run segmenter, not an ICU dictionary. Limit the same input prefix as JS.
fn segment(b:&mut Block) {
    let len=b.text.encode_utf16().count();
    if len<10 || b.word_count*6>len {return;}
    let script=|c:char|match c {
        '一'..='鿿'|'㐀'..='䶿'=>1, 'ぁ'..='ゖ'=>2, 'ァ'..='ヿ'=>3,
        _ if c.is_alphanumeric()=>4, _=>0,
    };
    let mut consecutive=0;
    if !b.text.chars().any(|c|{if (1..=3).contains(&script(c)){consecutive+=1;}else{consecutive=0;} consecutive>=4}) {return;}
    let jp=b.text.chars().any(|c|matches!(script(c),2|3));
    let mut rest=b.text.as_str();
    let mut count=0;
    let mut units=0;
    while let Some(ch)=rest.chars().next() {
        if units>=8192 {break;}
        let k=script(ch);
        let mut size=ch.len_utf8();
        let tail=&rest[size..];
        if k!=0 {count+=1;}
        if k==1 && !jp {
            let single=|c:char| "在的了和是上下中有为对这那也不把从将到就被而或于及等".contains(c);
            if !single(ch) && tail.starts_with(|c|script(c)==1 && !single(c)) && !["一个","一座","一只","一条","一本","一种","一张"].iter().any(|s|tail.starts_with(*s)) {size+=3;}
        } else if k==2 {
            if let Some(s)=["から","まで","ます","です","なる","ない","いる","ある","ので","れる","った","って","たい","この","その","ため"].iter().find(|&&s|rest.starts_with(s)) {size=s.len();}
        } else if k!=0 {
            // Split long Han runs into short compounds, retaining kana suffixes.
            for c in tail.chars().take_while(|&c|script(c)==k) {
                if k==1 && size>=6 {break;}
                size+=c.len_utf8();
            }
            if k==1 && rest[size..].starts_with('じ') {size+=3;}
        }
        units+=rest[..size].encode_utf16().count(); rest=&rest[size..];
    }
    b.word_count=b.word_count.max(count);
}
#[derive(Clone,Copy,Default)]
struct Info { main:bool,aside:bool,form:bool,button:bool,sr:bool,bio:bool,article:usize }
fn context(doc:&Document)->Vec<Info> {
    let mut out=vec![Info::default();doc.0.len()];
    for (i,n) in doc.0.iter().enumerate() {
        let mut x=out[n.parent];
        let role=n.a("role");
        x.main |= n.tag=="main" || role=="main";
        x.aside |= n.tag=="aside" || role=="complementary";
        x.form |= n.tag=="form" || role=="search";
        x.button |= n.tag=="button" || role=="button";
        if n.tag=="article" {x.article=i;}
        for cls in n.a("class").split_whitespace() {
            let c=cls.to_ascii_lowercase().replace(['-','_'],"");
            x.sr |= matches!(c.as_str(),"sronly"|"visuallyhidden"|"screenreadertext"|"screenreaderonly"|"a11yhidden"|"uvisuallyhidden"|"offscreen");
            x.bio |= matches!(c.as_str(),"bio"|"avatar"|"authorcard"|"authorinfo"|"aboutauthor");
        }
        out[i]=x;
    }
    out
}
fn cards(doc:&Document,ids:&[usize],blocks:&[Block],info:&[Info])->(usize,f64,Vec<bool>) {
    let d=&doc.0;
    let mut stats=HashMap::<usize,[usize;6]>::new();
    let mut groups=HashMap::<_,Vec<usize>>::new();
    for (&id,b) in ids.iter().zip(blocks) {
        if b.context.is_hidden || info[id].sr || b.context.in_nav {continue;}
        let h=usize::from(super::HEADING_TAGS.contains(&b.tag.as_str()));
        let mut i=id;
        let mut depth=0;
        while i!=0 && depth<8 {
            let v=&d[i];
            if matches!(v.tag(),"body"|"html") {break;}
            if matches!(v.tag(),"li"|"article"|"div"|"section") && v.parent!=0 && d[v.parent].tag!="html" {
                let a=stats.entry(i).or_insert_with(||{groups.entry((v.parent,v.tag(),v.a("class").trim())).or_default().push(i); [0;6]});
                a[0]+=b.word_count; a[1]+=1; a[2]+=b.link_count; a[3]+=h;
                a[4]+=h*usize::from(b.link_count+b.link_word_count>0);
                a[5]|=usize::from(ext(b,"date time") || (b.text.len()<201 && dates::normalize(&b.text).is_some()));
                depth+=1;
            }
            i=v.parent;
        }
    }
    let (mut heads,mut linked)=(0,0);
    let mut yes=HashSet::new();
    for ((_,tag,cls),mut group) in groups {
        let class=!cls.is_empty();
        group.retain(|i|{
            let [w,n,l,h,lh,date]=stats[i];
            l>0 && (2..=260).contains(&w) && match tag {
                "article"=> h+date>0 || n>=2,
                "li"=>h>0 || (n>=2 && (date>0 || (class && w>=6))),
                _=> (h>0 && (class || lh>0)) || (class && date>0 && n>=2),
            }
        });
        if group.len()>=3 {for i in group {heads+=stats[&i][3];linked+=stats[&i][4];yes.insert(i);}}
    }
    let mut inside=vec![false;d.len()];
    for (i,v) in d.iter().enumerate() {inside[i]=yes.contains(&i) || inside[v.parent];}
    (yes.len(),ratio(linked,heads),ids.iter().map(|&i|inside[i]).collect())
}
fn sentences(s:&str)->usize {s.split_whitespace().filter(|s|s.ends_with(['.','!','?'])).count()}
fn prose(b:&Block,x:Info)->bool {
    let c=&b.context;
    if c.is_hidden || x.sr || c.in_nav || c.in_footer || x.form || x.button || chrome(b,"related recommend promo comment subscribe newsletter cookie consent modal popup menu breadcrumb drawer pagination") {return false;}
    let w=b.word_count;
    let l=ratio(b.link_word_count,w);
    match b.tag.as_str() {
        "pre"=>w>=8 && l<0.3,
        "p"|"blockquote"|"li"|"div"|"section"|"dd"|"#inline"=> (w>=15 && l<0.45) || (w>=10 && l<0.25 && sentences(&b.text)>0),
        _=>false,
    }
}
fn signals(b:&Block,cc:usize)->[f64;7] {
    let w=b.word_count;
    let t=b.text.to_ascii_lowercase();
    let has=|s:&str|s.split('|').any(|k|t.contains(k));
    let time=t.trim_start_matches("est. ").trim_start_matches(|c:char|c.is_ascii_digit()).trim();
    [f(cc<=300 && (ext(b,"time") || (t.bytes().any(|c|c.is_ascii_digit()) && dates::normalize(&t).is_some()))),
     f(w<=40 && (t.starts_with("by") || t.starts_with("par ") || has("written by|authored by|posted by|published by|author:|authors:|contributor:|contributors:|about the author"))),
     f(cc<=300 && has("©|copyright|all rights reserved|privacy policy|terms of service|terms of use|cookie policy|cookie settings|cookie preferences")),
     f(w<=45 && has("subscribe|sign up|newsletter|get notified|join our|follow us|download now|download the|try free|try for free|book a demo|start free trial|start a free trial|leave a comment|leave a reply|get started for free|request a demo")),
     f(w<=30 && has("previous article|previous post|previous story|next article|next post|next story|older post|newer post|back to blog|back to all|back to top|back to home|read more|continue reading|related article|related post|related stories|recommended for you|recommended reading|recommended post|more from|you might also like")),
     f(w<=30 && has("share this|share on|share via|copy link|tag:|tags:|categories:|filed under|posted in|topic:|topics:|tweet this")),
     f(cc<=40 && time.len()<t.len() && matches!(time.trim_end_matches(" read").trim_end_matches(" to"),"min"|"mins"|"minute"|"minutes"|"hr"|"hrs"|"hour"|"hours"))]
}
pub(crate) fn build(doc:&Document,mc:bool)->Input {
    let (ids,mut blocks):(Vec<_>,Vec<_>)=indexed_blocks(doc).into_iter().unzip();
    blocks.iter_mut().for_each(segment);
    let meta=metadata::extract(doc);
    let d=&doc.0;
    let info=context(doc);
    let n=blocks.len();
    let (card_count,card_frac,card)=cards(doc,&ids,&blocks,&info);
    let mut ps=Vec::new();
    let (mut words,mut links,mut lw,mut vis,mut h1,mut h23,mut hmax,mut np,mut long)=(0,0,0,0,0,0,0,0,0);
    let (mut start,mut best,mut run,mut gap,mut first)=(None,0,0,0,None);
    let mut end=0;
    let mut parents=HashMap::new();
    let mut counts=HashMap::new();
    let mut local=Vec::new();
    for (i,b) in blocks.iter().enumerate() {
        let id=ids[i]; let c=&b.context; let w=b.word_count;
        *parents.entry(d[id].parent).or_insert(0usize)+=1;
        *counts.entry(b.text.as_str()).or_insert(0usize)+=1;
        let pr=prose(b,info[id]);
        local.push([log(w),ratio(b.link_word_count,w),f(pr)]);
        if !c.is_hidden && !info[id].sr {
            vis+=1; words+=w; links+=b.link_count; lw+=b.link_word_count;
            match b.tag.as_str() {
                "p"=>ps.push(w),"h1"=>{h1+=1;if !c.in_nav && !c.in_footer {hmax=hmax.max(w);}},
                "h2"|"h3"=>h23+=1,_=>(),
            }
        }
        np+=usize::from(pr); long+=usize::from(pr && w>=20);
        if pr && !card[i] {
            start.get_or_insert(i); run+=w; gap=0;
            if run>best {best=run; first=start; end=i;}
        } else {
            gap+=1;
            if gap>5 || c.in_nav || c.in_footer || chrome(b,"comment related recommend") || card[i] {start=None;run=0;}
        }
    }
    ps.sort_unstable();
    let median=if ps.is_empty(){0.0}else{(ps[ps.len()/2]+ps[(ps.len()-1)/2]) as f64/2.0};
    let [articles,times]=geometry::tag_counts(doc);
    let ld=&meta.articles;
    let denom=n.saturating_sub(1).max(1);
    let page:Vec<f32>=[log(words),log(n),ratio(lw,words),ratio(np,vis),log(best),log(ps.last().copied().unwrap_or(0)),median.ln_1p(),log(long),log(h1),log(h23),articles,times,log(card_count),card_frac,
        f(meta.og_article),f(ld.iter().any(|a|a.article)),f(ld.iter().any(|a|!a.author.is_empty())),f(ld.iter().any(|a|!a.published.is_empty() || !a.other_date.is_empty())),f(meta.published),0.0,log(hmax),first.map_or(1.0,|i|ratio(i,denom)),ratio(words.saturating_sub(lw),links).min(50.0)/50.0,ratio(ps.len(),links).min(10.0)/10.0].map(|x|x as f32).to_vec();
    let headline=ld.iter().find(|a|!a.headline.is_empty()).map_or("",|a|a.headline.as_str());
    let refs:Vec<_>=[meta.og.as_str(),&meta.title,&meta.twitter,headline].into_iter().filter(|s|!s.is_empty()).map(tokens).collect();
    let mut heading=None;
    let mut best_score=f64::NEG_INFINITY;
    for (i,b) in blocks.iter().enumerate() {
        let base=match b.tag.as_str(){"h1"=>3.0,"h2"=>1.2,"h3"=>0.5,_=>continue};
        let wc=b.text.split_whitespace().count(); let c=&b.context; let x=info[ids[i]];
        if wc>45 || c.is_hidden {continue;}
        let t=tokens(&b.text);
        let sim=refs.iter().map(|r|similarity(&t,r)).fold(0.0,f64::max);
        let score=base-0.5*f(x.sr)-4.0*f(c.in_nav)-3.0*f(c.in_footer||x.aside)+0.8*f(c.in_article||x.main)-2.5*f(card[i])-3.0*f(chrome(b,"related recommend promo sidebar"))+0.7*f(first.is_some_and(|j|i<=j))+0.6*f(wc>=3)-1.5*f(wc<=2&&b.link_count>0)-0.8*ratio(i,n)+5.0*sim;
        if score>best_score {heading=Some(i);best_score=score;}
    }
    let bt=heading.map(|i|tokens(&blocks[i].text)).or_else(||refs.first().cloned()).unwrap_or_default();
    let og=tokens(if meta.og.is_empty(){&meta.title}else{&meta.og});
    let top:Vec<_>=d.iter().enumerate().filter(|(_,v)|v.tag=="article" && info[v.parent].article==0).map(|(i,_)|i).collect();
    let primary=heading.map(|i|info[ids[i]].article).filter(|&i|i!=0).or_else(||top.first().copied());
    let secondary:HashSet<_>=top.iter().copied().filter(|&i|top.len()>1 && Some(i)!=primary && d[i..d[i].end].iter().any(|v|matches!(v.tag(),"header"|"footer"))).collect();
    let mut rows=vec![vec![0.0; if mc {473}else{467}];n];
    geometry::fill(doc,&ids,&blocks,&mut rows);
    let mut cum=0;
    for (i,(b,r)) in blocks.iter().zip(&mut rows).enumerate() {
        let id=ids[i]; let x=info[id]; let c=&b.context; let w=b.word_count; let t=b.tag.as_str();
        let tag=match t {"p"=>0,"h1"=>1,"h2"=>2,"h3"=>3,"h4"|"h5"|"h6"=>4,"pre"=>5,"blockquote"=>6,"li"=>7,"table"=>8,"figcaption"=>9,"div"|"section"|"article"|"main"|"aside"|"header"|"footer"|"address"=>10,"#inline"=>11,"dt"|"dd"=>12,_=>69};
        if tag<13 {r[tag]=1.0;}
        let cc=b.text.encode_utf16().count();
        let mut len=0;
        let sample=b.text.chars().take_while(|ch|{len+=ch.len_utf16();len<=512}).collect::<String>();
        let size=cc.clamp(1,512);
        let (mut alpha,mut upper,mut digits,mut punct)=(0,0,0,0);
        for ch in sample.chars(){alpha+=usize::from(ch.is_alphabetic());upper+=usize::from(ch.is_uppercase());digits+=usize::from(ch.is_ascii_digit());punct+=usize::from(".,;:!?'\"()-".contains(ch));}
        r[13..24].copy_from_slice(&[log(cc),local[i][0],ratio(cc,w).min(30.0)/10.0,log(sentences(&sample)),ratio(punct,size),ratio(digits,size),ratio(upper,alpha),local[i][1],log(b.link_count),f(b.link_count==1 && b.link_word_count>=w && w>0),f(d[id..d[id].end].iter().any(|v|v.code))]);
        r[24..45].copy_from_slice(&[c.in_article,x.main,c.in_header,c.in_footer,x.aside,c.in_nav,x.form,d[id].code,x.button,c.is_hidden,x.sr,chrome(b,"menu breadcrumb drawer"),chrome(b,"related recommend promo sidebar"),chrome(b,"footer"),chrome(b,"comment"),chrome(b,"share social"),chrome(b,"subscribe newsletter consent cookie modal popup overlay toast backdrop lightbox"),x.bio||ext(b,"author byline"),chrome(b,"pagination"),ext(b,"entry-content post-content article-body"),ext(b,"author byline date publish time headline title")].map(f));
        r[45]=ratio(b.dom_depth.min(30),30);r[46]=ratio(i,denom);r[47]=ratio(cum,words).min(1.0);
        if let Some(h)=heading {r[48]=(i as f64-h as f64)/n as f64;r[49]=f(i<h);r[50]=f(i==h);}
        if !c.is_hidden && !x.sr {cum+=w;}
        for (side,window) in [&local[i.saturating_sub(3)..i],&local[i+1..(i+4).min(n)]].iter().enumerate(){
            for k in 0..3 {r[51+2*k+side]=window.iter().map(|a|a[k]).sum::<f64>()/window.len().max(1) as f64;}
        }
        r[57]=log(parents[&d[id].parent]-1);r[58]=f(card[i]);
        if w<=45 {let a=tokens(&b.text);r[59]=similarity(&a,&bt);r[60]=similarity(&a,&og);}
        r[61..68].copy_from_slice(&signals(b,cc));r[68]=f(secondary.contains(&x.article));
        if mc {
            let window=&blocks[i.saturating_sub(8)..(i+9).min(n)];
            r[467..].copy_from_slice(&[window.iter().filter(|a|a.tag==t).count() as f64,counts[b.text.as_str()] as f64,f(b.text.contains(['$','€','£','¥','₹'])),f(digits>0 || b.text.bytes().any(|c|c.is_ascii_digit())),window.iter().filter(|a|matches!(a.tag.as_str(),"h2"|"h3"|"h4")).count() as f64,window.iter().filter(|a|a.tag=="li").count() as f64]);
        }
    }
    let mut prefix=vec![[0.0;69];n+1];
    let mut rows:Vec<Vec<f32>>=rows.into_iter().map(|r|r.into_iter().map(|a|a as f32).collect()).collect();
    for (i,r) in rows.iter().enumerate(){for (k,&v) in r[..69].iter().enumerate(){prefix[i+1][k]=prefix[i][k]+f64::from(v);}}
    for i in 0..n {
        if i>0 {let (a,b)=rows.split_at_mut(i);b[0][69..138].copy_from_slice(&a[i-1][..69]);}
        if i+1<n {let (a,b)=rows.split_at_mut(i+1);a[i][138..207].copy_from_slice(&b[0][..69]);}
        for (dst,k) in rows[i][207..414].as_chunks_mut::<69>().0.iter_mut().zip([2,7,15]) {
            let lo=i.saturating_sub(k);let hi=(i+k+1).min(n);
            for (j,v) in dst.iter_mut().enumerate(){*v=((prefix[hi][j]-prefix[lo][j])/(hi-lo) as f64) as f32;}
        }
        rows[i][414..438].copy_from_slice(&page);
    }
    Input{blocks,page,rows,meta,heading,ids,cards:card,prose:first.map(|i|(i,end))}
}
pub(crate) fn edges(base:&[f32],rows:&[Vec<f32>])->Vec<[f32;45]> {
    let n=base.len();let mut out=vec![[0.0_f32;45];n];
    let (mut high,mut low)=(0.0_f32,0.0_f32);
    for (i,&v) in base.iter().enumerate(){let j=n-1-i;high=high.max(v);low=low.max(base[j]);
        out[i][..3].copy_from_slice(&[v,ratio(i,n) as f32,high]);out[j][3]=low;
        out[i][16..].copy_from_slice(&rows[i][438..467]);
    }
    let mut c=vec![0.0;n+1];
    for mode in 0..2 {
        for (i,&v) in base.iter().enumerate(){c[i+1]=c[i]+if mode==0 {f64::from(v)}else{f(v>=0.75)};}
        for (i,r) in out.iter_mut().enumerate(){
            let mut j=4+6*mode;
            for k in [4,16] {let a=i.saturating_sub(k);let b=n.min(i+k+1);
                r[j]=((c[i]-c[a])/(i-a).max(1) as f64) as f32;r[j+1]=((c[b]-c[i+1])/(b-i-1).max(1) as f64) as f32;j+=2;
            }
            r[j]=(c[i]/c[n].max(0.001)) as f32;r[j+1]=((c[n]-c[i+1])/c[n].max(0.001)) as f32;
        }
    }
    out
}
