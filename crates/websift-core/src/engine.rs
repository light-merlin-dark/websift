// SPDX-License-Identifier: MIT
use crate::{html::{features::{self, Input}, parse_html}, prune::trim_page,
    selection::{choose_blocks,body_text_of,render_markdown}, weights::{score_forest,Head,Version},
    Error,ExtractMode,ExtractOptions,OutputFormat,WeightsBundle};
use std::sync::OnceLock;

#[derive(Clone, Debug, PartialEq)]
pub struct FullExtractResult {
    pub title: Option<String>,
    pub author: Option<String>,
    pub authors: Vec<String>,
    pub date: Option<String>,
    pub body: Option<String>,
    pub indices: Vec<usize>,
    pub is_article: bool,
    pub is_article_confidence: f64,
    pub body_confidence: f64,
}
fn stock() -> Result<&'static WeightsBundle,Error> {
    static STOCK: OnceLock<Result<WeightsBundle,Error>> = OnceLock::new();
    STOCK.get_or_init(||WeightsBundle::parse(include_bytes!("../weights/tiny.bin"))).as_ref().map_err(|e|*e)
}
fn input(html:&str,mc:bool)->Result<(crate::html::Document,Input),Error> {
    if html.len()>10*1024*1024 || !html.split('<').skip(1).any(|s|s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.contains('>')) {return Err(Error::InvalidInput);}
    let doc=parse_html(&trim_page(html));
    let x=features::build(&doc,mc);
    Ok((doc,x))
}
type BodyMatrix = (Vec<f32>,Vec<Vec<f32>>);
#[doc(hidden)]
pub fn body_matrix(html:&str,mc:bool)->Result<BodyMatrix,Error> {
    let (_,x)=input(html,mc)?;
    Ok((x.page,x.rows))
}
struct Scores {page:f64, base:Vec<f32>, probs:Vec<f64>, span:Vec<f64>}
fn score(x:&Input,w:&WeightsBundle)->Result<Scores,Error> {
    let mc=w.version==Version::V10C;
    let width=if mc {473}else{467};
    let predict=|head,row:&[f32]|score_forest(w.forest(head),row);
    let base=x.rows.iter().map(|r|predict(Head::Body,&r[..width])).collect::<Result<Vec<_>,_>>()?;
    let edges=features::edges(&base,&x.rows);
    let mut span=edges.iter().map(|r|predict(Head::Edge,r).map(f64::from)).collect::<Result<Vec<_>,_>>()?;
    let mut probs:Vec<_>=base.iter().copied().map(f64::from).collect();
    let (mut words,mut chars)=(0,0);
    for (b,&p) in x.blocks.iter().zip(&base) {
        if p>=w.limits.body_block {words+=b.word_count;chars+=b.text.encode_utf16().count();}
    }
    let brief=words<=420 && chars<=2400;
    let mut row=[0.0;469];
    for (i,b) in x.blocks.iter().enumerate() {
        let table=b.tag=="table";
        if table {
            if b.context.is_hidden || b.word_count<12 || b.link_word_count*5>b.word_count || span[i]<0.65 {continue;}
        } else if !brief {continue;}
        row[0]=base[i];row[1]=span[i] as f32;row[2..].copy_from_slice(&x.rows[i][..467]);
        if table {
            let p=f64::from(predict(Head::Table,&row)?);
            if p>=0.85 {probs[i]=probs[i].max(p);}
        } else {
            probs[i]=f64::from((0.65*probs[i]+0.35*f64::from(predict(Head::Brief,&row)?)) as f32);
            span[i]=0.5;
        }
    }
    let page=if base.is_empty(){0.0}else{f64::from(predict(Head::Article,&x.page)?)};
    Ok(Scores{page,base,probs,span})
}
fn round(v:f64)->f64 {(v.clamp(0.0,1.0)*10000.0).round()/10000.0}
/// Run the stock article checkpoint or V10C with its stock editorial fallback.
pub fn extract_with_weights(html:&str,weights:&WeightsBundle,options:ExtractOptions)->Result<FullExtractResult,Error> {
    if !matches!(weights.version,Version::Stock|Version::V10C) {return Err(Error::InvalidCheckpoint);}
    let main=options.mode==ExtractMode::MainContent;
    let mc=weights.version==Version::V10C;
    let (doc,x)=input(html,mc && main)?;
    let b=&x.blocks;
    let m=&x.meta;
    let long=b.iter().filter(|v|v.tag=="p" && v.word_count>=25 && v.context.chrome_class_flags.is_empty() && !v.context.in_nav).take(6).count()==6;
    let editorial=long || m.articles.iter().any(|a|a.article && !a.headline.is_empty() && (!a.author.is_empty() || !a.published.is_empty()));
    let mut w=if mc && (!main || editorial) {stock()?}else{weights};
    let (s,mut indices)=loop {
        let s=score(&x,w)?;
        let active=w.version==Version::V10C;
        let kept=choose_blocks(b,&s.probs,f64::from(w.limits.body_block),Some(&s.span),if active{ExtractMode::MainContent}else{ExtractMode::Article})?;
        if active && kept.len()<=1 && !kept.iter().any(|&i|b[i].word_count>=3) && b.iter().any(|v|v.word_count>=25 && !v.context.in_nav && !v.context.is_hidden) {
            w=stock()?;continue;
        }
        break (s,kept);
    };
    let rescue=long && m.articles.len()==1 && !m.articles[0].author.is_empty() && b.iter().any(|v|v.tag=="h1" && v.text==m.articles[0].headline);
    let is_article=s.page>=f64::from(w.limits.is_article) || rescue || (b.iter().any(|v|v.tag=="h1") && b.iter().zip(&s.base).filter(|(v,p)|v.tag=="p" && v.word_count>=20 && f64::from(**p)>0.8).count()>=10);
    let conf=round(if is_article{s.page}else{1.0-s.page});
    if !is_article && !main {
        return Ok(FullExtractResult{title:None,author:None,authors:vec![],date:None,body:None,indices:vec![],is_article,is_article_confidence:conf,body_confidence:conf});
    }
    if main && indices.is_empty(){indices.extend((0..b.len()).filter(|&i|s.probs[i]>=0.25 && !b[i].context.in_nav && !b[i].context.is_hidden));}
    if indices.is_empty() && !b.is_empty(){indices.push((1..b.len()).fold(0,|j,i|if s.probs[i]>s.probs[j]{i}else{j}));}
    let joined=indices.iter().map(|&i|body_text_of(&b[i])).collect::<Vec<_>>().join("\n\n");
    let plain=joined.trim();
    let heading=x.heading.map_or("",|i|b[i].text.as_str());
    let article=m.articles.iter().find(|a|a.article && a.head && !a.headline.is_empty() && (a.headline==m.og || a.headline==m.title || a.headline==heading || (!a.url.is_empty() && a.url==m.canonical) || m.title.starts_with(&a.headline.chars().take(40).collect::<String>())));
    let body=if let Some(a)=article.filter(|a|{let n=a.body.encode_utf16().count();n>1000 && 5*plain.encode_utf16().count()<n}) {
        indices.clear(); Some(a.body.clone())
    } else if options.format==OutputFormat::Markdown && !indices.is_empty() {render_markdown(b,&indices)} else {(!plain.is_empty()).then(||plain.to_owned())};
    let body_confidence=round(indices.iter().map(|&i|s.probs[i]).sum::<f64>()/indices.len().max(1) as f64);
    let title=crate::title_rank::rank(&x,w)?;
    let prediction=crate::html::date_rank::rank(&doc,&x,w)?;
    let authors=crate::rankers::authors(&doc,&x,w,&s.base,title.as_deref(),&prediction,html)?;
    let date=prediction.iso;
    let author=authors.first().cloned();
    let mut result=FullExtractResult{title,author,authors,date,body,indices,is_article,is_article_confidence:conf,body_confidence};
    if options.format==OutputFormat::Markdown && options.frontmatter {
        if let Some(md)=result.body.clone() {
            let word_source=if !plain.is_empty(){plain}else{md.as_str()};
            result.body=Some(crate::frontmatter::prepend(&result,None,word_source,&md));
        }
    }
    Ok(result)
}
