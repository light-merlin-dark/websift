// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]
#[path="../src/json.rs"]
mod json;
use json::Value;
use websift_core::{body_matrix,extract_with_weights,ExtractMode,ExtractOptions,OutputFormat,WeightsBundle};
const STOCK:&[u8]=include_bytes!("../weights/tiny.bin");
const MC:&[u8]=include_bytes!("../weights/tiny-v10c-mc.bin");
const HTML:&str=include_str!("../../../examples/article.html");
fn scalar(v:&Value)->&str {match v {Value::Scalar(s)=>s,_=>panic!("expected scalar: {v:?}")}}
fn num(v:&Value)->usize {scalar(v).parse().unwrap()}
fn check(name:&str,row:&str,actual:&[f32],expected:&[Value]) {
    assert_eq!(actual.len(),expected.len(),"{name} {row}");
    for (j,(&a,e)) in actual.iter().zip(expected).enumerate() {
        let e=scalar(e).parse::<f64>().unwrap();
        assert!((f64::from(a)-e).abs()<=1e-6,"{name} {row}[{j}] rust={a} JS={e}");
    }
}
#[test]
fn body_parity() {
    let path=concat!(env!("CARGO_MANIFEST_DIR"),"/tests/fixtures/body_parity.json");
    let raw=std::fs::read_to_string(path).expect("run node scripts/export-rust-body-parity.mjs before parity testing");
    let fixtures=json::parse(&raw).expect("invalid fixture file");
    let models=[WeightsBundle::parse(STOCK).unwrap(),WeightsBundle::parse(MC).unwrap()];
    assert_eq!(fixtures.list().len(),19);
    let mut comparisons=0;
    for case in fixtures.list() {
        let name=case.get("name").text();let html=case.get("html").text();
        assert_eq!(case.get("outputs").list().len(),2);
        for (i,out) in case.get("outputs").list().iter().enumerate() {
            let mc=i==1;
            assert_eq!(out.get("mode").text(),if mc {"main_content"}else{"article"});
            let mode=if mc {ExtractMode::MainContent}else{ExtractMode::Article};
            let (page,matrix)=body_matrix(html,mc).unwrap();
            check(name,"page",&page,case.get("page").list());
            assert_eq!(matrix.len(),num(case.get("n")),"{name}");
            let width=if mc {473}else{467};
            for row in case.get("rows").list() {
                let j=num(row.get("i"));
                check(name,&format!("block {j}"),&matrix[j],&row.get("features").list()[..width]);
            }
            let ids=out.get("bodyBlockIds").list().iter().map(num).collect::<Vec<_>>();
            for (format,key) in [(OutputFormat::Text,"bodyText"),(OutputFormat::Markdown,"markdown")] {
                let opts=ExtractOptions{mode,format,..Default::default()};
                let result=extract_with_weights(html,&models[i],opts).unwrap();
                assert_eq!(result,extract_with_weights(html,&models[i],opts).unwrap(),"replay {name}");
                assert_eq!(result.is_article,scalar(out.get("isArticle"))=="true","{name} {mode:?}");
                assert_eq!(result.indices,ids,"{name} {mode:?} {key}");
                let body=match out.get(key){Value::Text(s)=>Some(s.as_str()),v=>{assert_eq!(scalar(v),"null");None}};
                assert_eq!(result.body.as_deref(),body,"{name} {mode:?} {key}");
                comparisons+=1;
            }
        }
    }
    assert_eq!(comparisons,76);
}
#[test]
fn metadata_graph() {
    let html=r##"<head><script type="application/ld+json">{"@graph":[{"@type":"Person","@id":"#p","name":"A. Li"},{"@type":"Article","headline":"A field report","author":{"@id":"#p"},"datePublished":"2025-03-11"}]}</script></head><body><h1>A field report</h1></body>"##;
    let result=extract_with_weights(html,&WeightsBundle::parse(MC).unwrap(),ExtractOptions{mode:ExtractMode::MainContent,format:OutputFormat::Text,..Default::default()}).unwrap();
    assert_eq!(result.title.as_deref(),Some("A field report"));
    assert_eq!(result.author.as_deref(),Some("A. Li"));
    assert_eq!(result.date.as_deref(),Some("2025-03-11"));
}
#[test]
fn release_latency() {
    if cfg!(debug_assertions) {return;}
    let model=WeightsBundle::parse(MC).unwrap();
    let opts=ExtractOptions{mode:ExtractMode::MainContent,format:OutputFormat::Text,..Default::default()};
    let run=||extract_with_weights(std::hint::black_box(HTML),&model,opts).unwrap();
    let reference=run();
    let mut samples=Vec::with_capacity(200);
    for _ in 0..200 {
        let start=std::time::Instant::now();let result=run();
        samples.push(start.elapsed().as_secs_f64()*1000.0);assert_eq!(result,reference);
    }
    samples.sort_by(f64::total_cmp);
    println!("V10C article.html n=200 p50={:.6} ms p95={:.6} ms",samples[99],samples[189]);
}
