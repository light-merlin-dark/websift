// SPDX-License-Identifier: MIT
//! Tiny candidate-relative features and two-pass author inference.
use crate::{authors::key, html::{candidates::{self,Candidate},features::Input,Document},
    weights::{Head,score_forest}, Error,WeightsBundle};

fn flag(v:bool)->f32 { u8::from(v) as f32 }

// JS accumulates the mean in Float64 and writes differences to Float32Array.
pub(crate) fn relative<const N:usize>(w:&WeightsBundle, head:Head, rows:&[[f32;N]]) -> Result<Vec<f32>,Error> {
    let mut sums=[0f64;N];
    let mut maxima=[f32::NEG_INFINITY;N];
    for row in rows {
        for (j,&v) in row.iter().enumerate() {
            sums[j]+=f64::from(v);
            maxima[j]=maxima[j].max(v);
        }
    }
    let mut features=vec![0.;3*N+2];
    features[3*N]=rows.len() as f32;
    features[3*N+1]=flag(rows.len()==1);
    rows.iter().map(|row|{
        for (j,&v) in row.iter().enumerate() {
            features[j]=v;
            features[N+j]=(f64::from(v)-sums[j]/rows.len() as f64) as f32;
            features[2*N+j]=v-maxima[j];
        }
        score_forest(w.forest(head),&features)
    }).collect()
}

fn attach(items:&mut [Candidate], x:&Input, base:&[f32], threshold:f32, title:&str, date_ids:&[usize]) {
    let first=base.iter().position(|&p|p>=threshold).or_else(||{
        (0..base.len()).reduce(|a,b|if base[b]>base[a] {b}else{a})
    });
    let last=base.iter().rposition(|&p|p>=threshold).or(first);
    let title_key=format!(" {} ",key(title));
    for a in items {
        let r=&mut a.row;
        r[73..76].fill(1.);r[78]=1.;
        let name=key(&a.name);
        r[77]=flag(name.encode_utf16().count()>=4 && title_key.contains(&format!(" {name} ")));
        if a.blocks.is_empty() {continue;}
        r[71]=1.;
        for &i in &a.blocks {
            r[70]=r[70].max(base[i]); r[71]=r[71].min(base[i]);
            if let Some(h)=x.heading {
                r[73]=r[73].min(i.abs_diff(h) as f32/40.);
                if h<i && first.is_some_and(|f|i<f) {r[76]=1.;}
            }
            for &d in date_ids {r[78]=r[78].min(i.abs_diff(d) as f32/30.);}
        }
        r[79]=flag(r[78]==0.);r[72]=flag(r[71]>=threshold);
        for (k,target) in [(74,first),(75,last)] {
            if let Some(t)=target {
                if let Some(&i)=a.blocks.iter().min_by_key(|i|i.abs_diff(t)) {
                    r[k]=((i as f32-t as f32)/20.).clamp(-1.,1.);
                }
            }
        }
    }
}

fn predict(w:&WeightsBundle, items:&[Candidate])->Result<(f32,Vec<f32>),Error> {
    let n=items.len();
    let rows:Vec<_>=items.iter().map(|a|a.row).collect();
    let p=relative(w,Head::Author,&rows)?;
    let mut z=[0.;166];
    let mut human=0f32;
    let mut top=0;
    let mut second=0f32;
    for (i,&v) in p.iter().enumerate() {
        if v>p[top] {second=p[top];top=i;} else if i!=top {second=second.max(v);}
        if rows[i][0]>0.5 && rows[i][52]<0.5 {human=human.max(v);}
        for (j,&f) in rows[i].iter().enumerate() {z[80+j]=if i==0 {f}else{f.max(z[80+j])};}
        z[164]+=flag(v>=0.5);
        z[165]=(f64::from(z[165])+f64::from(v)/n as f64) as f32;
    }
    if n>0 {
        z[..80].copy_from_slice(&rows[top]);
        z[160..164].copy_from_slice(&[p[top],second,p[top]-second,n as f32]);
    }
    let present=score_forest(w.forest(Head::AuthorPresence),&z)?;
    let mut scores=Vec::with_capacity(n);
    for (i,a) in items.iter().enumerate() {
        let mut row=[0.;90];
        row[..80].copy_from_slice(&a.row);
        let (mut same,mut near,mut rank)=(0f32,0f32,0f32);
        for (j,b) in items.iter().enumerate() {
            if i==j {continue;}
            rank+=flag(p[j]>p[i]);
            for &k in &a.blocks {
                let pos=b.blocks.partition_point(|&v|v<k.saturating_sub(2));
                if b.blocks.get(pos).is_some_and(|&v|v<=k+2) {near=near.max(p[j]);}
                if b.blocks.binary_search(&k).is_ok() {same=same.max(p[j]);break;}
            }
        }
        let v=p[i];
        row[80..].copy_from_slice(&[v,p[top],v-p[top],flag(v>=p[top]-1e-6),v-second,human,z[164],same,near,rank/(n-1).max(1) as f32]);
        let link=score_forest(w.forest(Head::AuthorLink),&row)?;
        scores.push((0.55*f64::from(link)+0.45*f64::from(v)) as f32);
    }
    Ok((present,scores))
}

pub(crate) fn authors(doc:&Document,x:&Input,w:&WeightsBundle,base:&[f32],title:Option<&str>,date:&crate::html::date_rank::Prediction,html:&str)->Result<Vec<String>,Error> {
    let title=title.unwrap_or_default();
    let mut items=candidates::collect(doc,x,title);
    attach(&mut items,x,base,w.limits.body_block,title,&date.blocks);
    let (present,scores)=predict(w,&items)?;
    let cutoff=if present<0.2 {0.7}else{w.limits.author};
    let lead=x.heading.and_then(|i|x.blocks.get(i+1)).map_or("",|b|b.text.as_str());
    let credit=lead.split(',').next().unwrap_or_default().to_lowercase();
    let people:Vec<_>=x.meta.articles.iter().filter(|a|a.article && a.headline==title).flat_map(|a|&a.credits).filter(|c|c.person).collect();
    let mut result=vec![];
    for (a,p) in items.into_iter().zip(scores) {
        let named=credit.strip_prefix("by ").is_some_and(|s|s.contains(" and ") && s.split(" and ").any(|v|v==a.name.to_lowercase()));
        if p>=cutoff || (a.row[0]>0. && (named || (people.len()>1 && people.iter().any(|c|c.name==a.name)))) {
            result.push(a.name);
        }
    }
    if result.is_empty() && date.iso.is_some() && !lead.is_empty() {
        let prefix=lead.to_lowercase();
        if let Some(p)=["by ","posted by ","投稿 ","작성 ","作者 "].into_iter().find(|p|prefix.starts_with(p)) {
            let s=lead.get(p.len()..).unwrap_or_default().split(" on ").next().unwrap_or_default();
            if (2..=32).contains(&s.chars().count()) && s.chars().all(|c|c.is_alphanumeric() || matches!(c,'_'|'-')) {result.push(s.into());}
        } else if (3..=32).contains(&lead.chars().count()) && lead.chars().all(char::is_alphabetic) && html.contains(&format!("\"pagePostAuthor\":\"{lead}\"")) {result.push(lead.into());}
    }
    Ok(result)
}
