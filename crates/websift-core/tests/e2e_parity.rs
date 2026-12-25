// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]
#[path="../src/json.rs"]
mod json;
use json::Value;
use websift_core::{extract_with_weights,ExtractMode,ExtractOptions,OutputFormat,WeightsBundle};
const STOCK:&[u8]=include_bytes!("../weights/tiny.bin");
const MC:&[u8]=include_bytes!("../weights/tiny-v10c-mc.bin");
use std::collections::BTreeMap;

fn optional(v: &Value) -> Option<&str> {
    match v {
        Value::Text(s) => Some(s),
        Value::Scalar(s) if s == "null" => None,
        _ => panic!("invalid reference {v:?}"),
    }
}

// Diagnostic only: whitespace-token multiset overlap with TSV labels, not JS parity.
fn overlap(pred: &str, gold: &str) -> [f64; 3] {
    let mut counts = BTreeMap::new();
    for word in gold.split_whitespace() { *counts.entry(word).or_insert(0usize) += 1; }
    let mut hits = 0.;
    for word in pred.split_whitespace() {
        if let Some(n) = counts.get_mut(word).filter(|n| **n > 0) { *n -= 1; hits += 1.; }
    }
    let p = hits / pred.split_whitespace().count().max(1) as f64;
    let r = hits / gold.split_whitespace().count().max(1) as f64;
    [p, r, 2. * p * r / (p + r).max(f64::EPSILON)]
}

#[test]
fn full_parity() {
    let oracle = json::parse(include_str!("fixtures/e2e_js.json")).unwrap();
    let rows: Vec<_> = include_str!("fixtures/e2e.tsv").lines().collect();
    assert_eq!(rows.len(), 16);
    let probes = oracle.get("probes").list();
    let oracle = oracle.get("outputs").list();
    assert_eq!(probes.len(), 3);
    assert_eq!(oracle.len(), rows.len()+probes.len());
    let fields = ["title", "author", "date", "body", "is_article", "markdown"];
    let mut totals = [0; 6];
    for (j, (bytes, mode)) in [(STOCK, ExtractMode::Article), (MC, ExtractMode::MainContent)].into_iter().enumerate() {
        let model = WeightsBundle::parse(bytes).unwrap();
        let mut hits = [0; 6];
        let mut stats = BTreeMap::new();
        let mut extra = [0; 6];
        for (i, pair) in oracle.iter().enumerate() {
            let cols: Vec<_> = rows.get(i).map_or_else(Vec::new, |line|line.split('\t').collect());
            let html = if i < rows.len() { assert_eq!(cols.len(), 7); cols[6] } else {probes[i-rows.len()].text()};
            let reference = pair.list();
            assert_eq!(reference.len(), 2);
            let js = &reference[j];
            let run = |format| extract_with_weights(html, &model, ExtractOptions {mode, format, ..Default::default()}).unwrap();
            let start = std::time::Instant::now();
            let out = run(OutputFormat::Text);
            let ms = start.elapsed().as_secs_f64() * 1000.;
            let md = run(OutputFormat::Markdown);
            assert_eq!(out, run(OutputFormat::Text));
            assert_eq!(md, run(OutputFormat::Markdown));
            assert_eq!(out.author.as_ref(), out.authors.first());
            assert_eq!((&out.title, &out.authors, &out.date, out.is_article), (&md.title, &md.authors, &md.date, md.is_article));
            let authors: Vec<_> = js.get("authors").list().iter().map(Value::text).collect();
            let article = match js.get("isArticle") { Value::Scalar(s) => s.parse::<bool>().unwrap(), _ => panic!() };
            let matches = [out.title.as_deref() == optional(js.get("title")), out.authors == authors,
                out.date.as_deref() == optional(js.get("date")), out.body.as_deref() == optional(js.get("body")),
                out.is_article == article, md.body.as_deref() == optional(js.get("markdown"))];
            for (k, ok) in matches.into_iter().enumerate() {
                if ok { if i<rows.len() {hits[k] += 1; totals[k] += 1;} else {extra[k]+=1;} }
                else { eprintln!("{mode:?} row={i} {} Rust {:?} {:?} {:?} article={}", fields[k],out.title,out.authors,out.date,out.is_article); }
            }
            if i>=rows.len() {continue;}
            let [p,r,f] = overlap(out.body.as_deref().unwrap_or_default(), &cols[5].replace('␞',"\n"));
            let a = stats.entry(cols[0]).or_insert([0.;7]);
            for (sum,v) in a.iter_mut().zip([1.,p,r,f,f64::from(out.body.is_none()),f64::from(!out.is_article),ms]) { *sum += v; }
        }
        println!("{mode:?} {fields:?} {hits:?} /16");
        println!("{mode:?} supplemental {extra:?} /3");
        assert_eq!(extra,[3;6],"{fields:?}");
        for (kind,[n,p,r,f,e,a,t]) in stats {
            let percent = 100. / n;
            println!("{mode:?} {kind} n={n} P/R/F1/Empty%/NotArt% {:.2?} mean_ms={:.5}", [p,r,f,e,a].map(|v|v*percent), t/n);
        }
    }
    assert_eq!(totals, [32;6], "{fields:?}");
}
