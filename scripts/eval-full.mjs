#!/usr/bin/env node
/**
 * Full 7-page-type + 4-field Article evaluator on clean domain-disjoint WCXB val_fold,
 * ScrapingHub, and AndyTheFactory. NEVER touches WCXB test/!
 *
 * Usage:
 *   node scripts/eval-full.mjs [--mode article|main_content] [--weights path/to/model.bin] [--out prefix]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { extract, extractWithWeights } from "../packages/dom-extractor/dist/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DS = path.join(ROOT, "benchmarks", "datasets");
const SPLIT_PATH = path.join(ROOT, "benchmarks", "splits", "clean-domain-disjoint-split.json");
const AUDIT_DIR = path.join(ROOT, "benchmarks", "audits");

function parseArgs(argv) {
  const args = { mode: "article", weights: null, out: null, dumpPreds: null, comparePreds: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--mode") args.mode = argv[++i];
    else if (argv[i] === "--weights") args.weights = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--dump-preds") args.dumpPreds = argv[++i];
    else if (argv[i] === "--compare-preds") args.comparePreds = argv[++i];
  }
  return args;
}

function tokenize(text) {
  if (!text) return [];
  return String(text).toLowerCase().match(/\w+/gu) || [];
}

function wordF1(predicted, reference) {
  const pred = tokenize(predicted);
  const ref = tokenize(reference);
  if (ref.length === 0) return pred.length === 0 ? [1, 1, 1] : [0, 0, 0];
  if (pred.length === 0) return [0, 0, 0];
  const refCounts = new Map();
  for (const t of ref) refCounts.set(t, (refCounts.get(t) || 0) + 1);
  let overlap = 0;
  for (const t of pred) {
    const c = refCounts.get(t) || 0;
    if (c > 0) {
      overlap += 1;
      refCounts.set(t, c - 1);
    }
  }
  const precision = overlap / pred.length;
  const recall = overlap / ref.length;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return [precision, recall, f1];
}

function normStr(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim().replace(/[^\w\s]/gu, "").replace(/\s+/g, " ").trim();
}

function titleMatch(pred, ref) {
  const np = normStr(pred);
  const nr = normStr(ref);
  if (!nr) return { checked: false, ok: true };
  if (!np) return { checked: true, ok: false };
  if (np === nr) return { checked: true, ok: true };
  const [, , f1] = wordF1(pred, ref);
  return { checked: true, ok: f1 >= 0.85 };
}

function authorMatch(predList, refAuthors) {
  const refArr = Array.isArray(refAuthors)
    ? refAuthors.map((a) => normStr(a)).filter(Boolean)
    : typeof refAuthors === "string" && refAuthors.trim()
      ? refAuthors.split(/\s*(?:,|;| and | & )\s*/i).map((a) => normStr(a)).filter(Boolean)
      : [];
  const predArr = (Array.isArray(predList) ? predList : []).map((a) => normStr(a)).filter(Boolean);
  if (refArr.length === 0) return { hasRef: false, ok: predArr.length === 0 };
  if (predArr.length === 0) return { hasRef: true, ok: false };
  // Check exact set or substring containment for each ref author (handles "By Jane Doe" / middle initials)
  const matched = refArr.every((ra) => predArr.some((pa) => pa === ra || pa.includes(ra) || ra.includes(pa)));
  return { hasRef: true, ok: matched && predArr.length <= refArr.length + 1 };
}

function dateMatch(pred, ref) {
  const r = ref ? String(ref).slice(0, 10) : "";
  const hasRef = /^\d{4}-\d{2}-\d{2}$/.test(r);
  const p = pred ? String(pred).slice(0, 10) : "";
  if (!hasRef) return { hasRef: false, ok: !p };
  return { hasRef: true, ok: p === r };
}

function snippetRate(text, snippets) {
  if (!snippets || snippets.length === 0) return 1.0;
  const low = (text || "").toLowerCase();
  let found = 0;
  for (const s of snippets) if (low.includes(String(s).toLowerCase())) found += 1;
  return found / snippets.length;
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function summarize(rows) {
  const n = rows.length;
  if (!n) return null;
  const lats = rows.map((r) => r.ms);
  return {
    n,
    f1: +mean(rows.map((r) => r.f1)).toFixed(4),
    precision: +mean(rows.map((r) => r.p)).toFixed(4),
    recall: +mean(rows.map((r) => r.r)).toFixed(4),
    with_rate: +mean(rows.map((r) => r.withRate)).toFixed(4),
    without_rate: +mean(rows.map((r) => r.withoutRate)).toFixed(4),
    empty_rate: +(rows.filter((r) => !r.nonEmpty).length / n).toFixed(4),
    not_article_rate: +(rows.filter((r) => !r.isArticle).length / n).toFixed(4),
    ms_p50: +percentile(lats, 50).toFixed(2),
    ms_p95: +percentile(lats, 95).toFixed(2),
  };
}

function summarizeFourFields(rows) {
  if (!rows.length) return null;
  const n = rows.length;
  const titleChecked = rows.filter((r) => r.tChecked);
  const authorPos = rows.filter((r) => r.aHasRef);
  const authorNeg = rows.filter((r) => !r.aHasRef);
  const datePos = rows.filter((r) => r.dHasRef);
  const dateNeg = rows.filter((r) => !r.dHasRef);
  return {
    n,
    title_acc: titleChecked.length ? +(titleChecked.filter((r) => r.tOk).length / titleChecked.length).toFixed(4) : null,
    author_acc: +(rows.filter((r) => r.aOk).length / n).toFixed(4),
    author_pos_recall: authorPos.length ? +(authorPos.filter((r) => r.aOk).length / authorPos.length).toFixed(4) : null,
    author_neg_abstain: authorNeg.length ? +(authorNeg.filter((r) => r.aOk).length / authorNeg.length).toFixed(4) : null,
    date_acc: +(rows.filter((r) => r.dOk).length / n).toFixed(4),
    date_pos_recall: datePos.length ? +(datePos.filter((r) => r.dOk).length / datePos.length).toFixed(4) : null,
    date_neg_abstain: dateNeg.length ? +(dateNeg.filter((r) => r.dOk).length / dateNeg.length).toFixed(4) : null,
    body_f1_mean: +mean(rows.map((r) => r.f1)).toFixed(4),
    body_pass_80: +(rows.filter((r) => r.f1 >= 0.8).length / n).toFixed(4),
    all_four_acc: +(rows.filter((r) => r.tOk && r.aOk && r.dOk && r.f1 >= 0.8).length / n).toFixed(4),
  };
}

function loadWcxbVal(valIds) {
  const idSet = new Set(valIds);
  const gtDir = path.join(DS, "wcxb", "dev", "ground-truth");
  const htmlDir = path.join(DS, "wcxb", "dev", "html");
  const items = [];
  for (const id of valIds.sort()) {
    if (!idSet.has(id)) continue;
    const data = JSON.parse(fs.readFileSync(path.join(gtDir, `${id}.json`), "utf8"));
    const hp = path.join(htmlDir, `${id}.html.gz`);
    if (!fs.existsSync(hp)) continue;
    const html = zlib.gunzipSync(fs.readFileSync(hp)).toString("utf8");
    const ptRaw = data?._internal?.page_type?.primary ?? data?._internal?.page_type ?? "article";
    const pageType = ptRaw === "category" ? "collection" : String(ptRaw);
    const gt = data.ground_truth || {};
    items.push({
      id,
      url: data.url || null,
      pageType,
      html,
      ref: gt.main_content || "",
      refTitle: gt.title || "",
      refAuthor: gt.author ?? null,
      refDate: gt.publish_date ?? null,
      withSnippets: gt.with || [],
      withoutSnippets: gt.without || [],
    });
  }
  return items;
}

function loadScrapingHub() {
  const dir = path.join(DS, "scrapinghub");
  const gt = JSON.parse(fs.readFileSync(path.join(dir, "ground-truth.json"), "utf8"));
  const items = [];
  for (const [id, row] of Object.entries(gt)) {
    const gz = path.join(dir, "html", `${id}.html.gz`);
    const raw = path.join(dir, "html", `${id}.html`);
    const hp = fs.existsSync(gz) ? gz : raw;
    if (!fs.existsSync(hp)) continue;
    const buf = fs.readFileSync(hp);
    const html = hp.endsWith(".gz") ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    items.push({ id, url: row.url || null, pageType: "article", html, ref: row.articleBody || "", refTitle: "", refAuthor: null, refDate: null, withSnippets: [], withoutSnippets: [] });
  }
  return items;
}

function loadAndy() {
  const dir = path.join(DS, "andy");
  const gt = JSON.parse(fs.readFileSync(path.join(dir, "articles.json"), "utf8"));
  const items = [];
  for (const [id, row] of Object.entries(gt)) {
    const hp1 = path.join(dir, "html", `${id}.html`);
    const hp2 = path.join(dir, "html", `${row.id}.html`);
    const hp = fs.existsSync(hp1) ? hp1 : hp2;
    if (!fs.existsSync(hp)) continue;
    const html = fs.readFileSync(hp, "utf8");
    items.push({ id, url: row.url || null, pageType: "article", html, ref: row.articleBody || "", refTitle: row.title || "", refAuthor: row.authors ?? null, refDate: row.date ?? null, withSnippets: [], withoutSnippets: [] });
  }
  return items;
}

async function runOne(html, url, mode, weightBytes) {
  const t0 = performance.now();
  const res = weightBytes
    ? extractWithWeights(html, weightBytes, { url, mode })
    : await extract(html, { url, mode });
  return { res, ms: performance.now() - t0 };
}

async function evalDataset(items, mode, weightBytes) {
  const rows = [];
  const preds = {};
  for (const it of items) {
    let res;
    let ms = 0;
    try {
      const r = await runOne(it.html, it.url, mode, weightBytes);
      res = r.res;
      ms = r.ms;
    } catch (e) {
      res = { isArticle: false, title: null, authors: [], publishedAt: null, bodyText: null, error: String(e?.message || e) };
    }
    const text = res.bodyText || "";
    preds[it.id] = { pageType: it.pageType, url: it.url, text, isArticle: !!res.isArticle };
    const [p, r, f1] = wordF1(text, it.ref);
    const tm = titleMatch(res.title, it.refTitle);
    const am = authorMatch(res.authors, it.refAuthor);
    const dm = dateMatch(res.publishedAt, it.refDate);
    rows.push({
      id: it.id,
      url: it.url,
      pageType: it.pageType,
      p, r, f1,
      withRate: snippetRate(text, it.withSnippets),
      withoutRate: snippetRate(text, it.withoutSnippets),
      nonEmpty: text.trim().length > 0,
      isArticle: !!res.isArticle,
      tChecked: tm.checked, tOk: tm.ok,
      aHasRef: am.hasRef, aOk: am.ok,
      dHasRef: dm.hasRef, dOk: dm.ok,
      predTitle: res.title, refTitle: it.refTitle,
      predAuthors: res.authors, refAuthor: it.refAuthor,
      predDate: res.publishedAt, refDate: it.refDate,
      ms,
    });
  }
  const byType = {};
  for (const pt of [...new Set(items.map((x) => x.pageType))].sort()) {
    byType[pt] = summarize(rows.filter((r) => r.pageType === pt));
  }
  return {
    overall: summarize(rows),
    by_type: byType,
    four_fields: summarizeFourFields(rows.filter((r) => r.pageType === "article")),
    rows,
    preds,
  };
}

function fmtTypeTable(byType) {
  const order = ["article", "forum", "product", "collection", "listing", "documentation", "service"];
  const lines = [
    "| Page Type | N | F1 | P | R | With | Without↓ | Empty% | NotArt% | p50 ms | p95 ms |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const k of order.filter((x) => byType[x])) {
    const s = byType[k];
    lines.push(`| ${k} | ${s.n} | ${(s.f1 * 100).toFixed(1)}% | ${(s.precision * 100).toFixed(1)}% | ${(s.recall * 100).toFixed(1)}% | ${(s.with_rate * 100).toFixed(1)}% | ${(s.without_rate * 100).toFixed(1)}% | ${(s.empty_rate * 100).toFixed(1)}% | ${(s.not_article_rate * 100).toFixed(1)}% | ${s.ms_p50} | ${s.ms_p95} |`);
  }
  return lines.join("\n");
}

function fmtFour(label, ff) {
  if (!ff) return "";
  return `| ${label} | ${ff.n} | ${((ff.title_acc ?? 0) * 100).toFixed(1)}% | ${(ff.author_acc * 100).toFixed(1)}% | ${(ff.date_acc * 100).toFixed(1)}% | ${(ff.body_f1_mean * 100).toFixed(1)}% | ${(ff.body_pass_80 * 100).toFixed(1)}% | ${(ff.all_four_acc * 100).toFixed(1)}% |`;
}

async function main() {
  const args = parseArgs(process.argv);
  const split = JSON.parse(fs.readFileSync(SPLIT_PATH, "utf8"));
  const weightBytes = args.weights ? new Uint8Array(fs.readFileSync(args.weights)) : null;

  const valItems = loadWcxbVal(split.val_fold_ids);
  const shItems = loadScrapingHub();
  const andyItems = loadAndy();

  const valRes = await evalDataset(valItems, args.mode, weightBytes);
  const shRes = await evalDataset(shItems, args.mode, weightBytes);
  const andyRes = await evalDataset(andyItems, args.mode, weightBytes);

  if (args.dumpPreds) {
    fs.mkdirSync(path.dirname(args.dumpPreds), { recursive: true });
    fs.writeFileSync(args.dumpPreds, JSON.stringify(valRes.preds));
  }

  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  const label = `${args.weights ? path.basename(args.weights) : "tiny-v9-stock"} (${args.mode})`;
  const md = [
    `# Evaluation Scorecard — ${label}`,
    "",
    `Domain-disjoint WCXB \`val_fold\` (**N=${valItems.length}**, 0 overlap with \`train_fold\` or \`wcxb/test\`). **WCXB \`test/\` NOT touched.**`,
    "",
    "## Overall Summary",
    "",
    "| Dataset | N | F1 | P | R | Empty% | NotArt% | p50 ms | p95 ms |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    `| wcxb_val | ${valRes.overall.n} | ${(valRes.overall.f1 * 100).toFixed(1)}% | ${(valRes.overall.precision * 100).toFixed(1)}% | ${(valRes.overall.recall * 100).toFixed(1)}% | ${(valRes.overall.empty_rate * 100).toFixed(1)}% | ${(valRes.overall.not_article_rate * 100).toFixed(1)}% | ${valRes.overall.ms_p50} | ${valRes.overall.ms_p95} |`,
    `| scrapinghub | ${shRes.overall.n} | ${(shRes.overall.f1 * 100).toFixed(1)}% | ${(shRes.overall.precision * 100).toFixed(1)}% | ${(shRes.overall.recall * 100).toFixed(1)}% | ${(shRes.overall.empty_rate * 100).toFixed(1)}% | ${(shRes.overall.not_article_rate * 100).toFixed(1)}% | ${shRes.overall.ms_p50} | ${shRes.overall.ms_p95} |`,
    `| andy | ${andyRes.overall.n} | ${(andyRes.overall.f1 * 100).toFixed(1)}% | ${(andyRes.overall.precision * 100).toFixed(1)}% | ${(andyRes.overall.recall * 100).toFixed(1)}% | ${(andyRes.overall.empty_rate * 100).toFixed(1)}% | ${(andyRes.overall.not_article_rate * 100).toFixed(1)}% | ${andyRes.overall.ms_p50} | ${andyRes.overall.ms_p95} |`,
    "",
    "## WCXB `val_fold` Per Page Type",
    "",
    fmtTypeTable(valRes.by_type),
    "",
    "## 4-Field Article Accuracy",
    "",
    "| Dataset | N | Title | Author | Date | Body F1 | Body≥80% | All Four |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    fmtFour("wcxb_val (articles)", valRes.four_fields),
    fmtFour("andy (articles)", andyRes.four_fields),
    "",
  ];

  const outBase = args.out ? path.join(AUDIT_DIR, args.out) : null;
  if (outBase) {
    fs.writeFileSync(`${outBase}.md`, md.join("\n"));
    fs.writeFileSync(`${outBase}.json`, JSON.stringify({
      label,
      mode: args.mode,
      weights: args.weights || "stock-tiny.bin",
      wcxb_val: { overall: valRes.overall, by_type: valRes.by_type, four_fields: valRes.four_fields },
      scrapinghub: { overall: shRes.overall },
      andy: { overall: andyRes.overall, four_fields: andyRes.four_fields },
    }, null, 2) + "\n");
  }

  // Export top 25 worst error clusters when requested (or default val-baseline-full)
  if (args.out === "val-baseline-full") {
    const worstNonArt = valRes.rows
      .filter((r) => r.pageType !== "article")
      .sort((a, b) => a.f1 - b.f1)
      .slice(0, 25)
      .map((r) => ({ id: r.id, pageType: r.pageType, url: r.url, f1: +r.f1.toFixed(3), p: +r.p.toFixed(3), r: +r.r.toFixed(3), isArticle: r.isArticle, nonEmpty: r.nonEmpty }));
    const worstArtMeta = valRes.rows
      .filter((r) => r.pageType === "article" && (!r.tOk || !r.aOk || !r.dOk))
      .slice(0, 25)
      .map((r) => ({ id: r.id, url: r.url, tOk: r.tOk, aOk: r.aOk, dOk: r.dOk, f1: +r.f1.toFixed(3), predTitle: r.predTitle, refTitle: r.refTitle, predAuthors: r.predAuthors, refAuthor: r.refAuthor, predDate: r.predDate, refDate: r.refDate }));
    fs.writeFileSync(path.join(AUDIT_DIR, "val-error-clusters.json"), JSON.stringify({ worstNonArt, worstArtMeta }, null, 2) + "\n");
  }

  // Spot-check wins vs regressions against a dumped baseline predictions file
  if (args.comparePreds && fs.existsSync(args.comparePreds)) {
    const basePreds = JSON.parse(fs.readFileSync(args.comparePreds, "utf8"));
    const diffs = valRes.rows.map((r) => {
      const bp = basePreds[r.id];
      const item = valItems.find((x) => x.id === r.id);
      const [bpP, bpR, bpF1] = wordF1(bp?.text || "", item?.ref || "");
      return {
        id: r.id,
        pageType: r.pageType,
        url: r.url,
        delta: +(r.f1 - bpF1).toFixed(4),
        before: { f1: +bpF1.toFixed(3), p: +bpP.toFixed(3), r: +bpR.toFixed(3) },
        after: { f1: +r.f1.toFixed(3), p: +r.p.toFixed(3), r: +r.r.toFixed(3) },
        afterHead: (valRes.preds[r.id]?.text || "").slice(0, 180).replace(/\n/g, " "),
      };
    });
    // Keep comparisons attributable to the run, including cases outside top ten.
    fs.writeFileSync(path.join(AUDIT_DIR, args.out + "-deltas.json"),
      JSON.stringify(diffs.map(({ id, pageType, before, after }) => ({ id, pageType, before, after })), null, 2) + "\n");
    const wins = [...diffs].sort((a, b) => b.delta - a.delta).slice(0, 10);
    const regs = [...diffs].sort((a, b) => a.delta - b.delta).slice(0, 10);
    const sc = [
      `# Spot-Check: ${label} vs Baseline on \`val_fold\``,
      "",
      "## Top 10 Biggest F1 Wins",
      "",
    ];
    for (const w of wins) {
      sc.push(`- **+${(w.delta * 100).toFixed(1)} pts** \`${w.id}\` (${w.pageType}) · before \`F1=${(w.before.f1*100).toFixed(1)}%\` (\`P=${(w.before.p*100).toFixed(1)}%\`, \`R=${(w.before.r*100).toFixed(1)}%\`) → after \`F1=${(w.after.f1*100).toFixed(1)}%\` (\`P=${(w.after.p*100).toFixed(1)}%\`, \`R=${(w.after.r*100).toFixed(1)}%\`) · ${w.url}`);
      sc.push(`  - preview: ${w.afterHead}`);
    }
    sc.push("", "## Top 10 Biggest F1 Regressions", "");
    for (const r of regs) {
      sc.push(`- **${(r.delta * 100).toFixed(1)} pts** \`${r.id}\` (${r.pageType}) · before \`F1=${(r.before.f1*100).toFixed(1)}%\` (\`P=${(r.before.p*100).toFixed(1)}%\`, \`R=${(r.before.r*100).toFixed(1)}%\`) → after \`F1=${(r.after.f1*100).toFixed(1)}%\` (\`P=${(r.after.p*100).toFixed(1)}%\`, \`R=${(r.after.r*100).toFixed(1)}%\`) · ${r.url}`);
      sc.push(`  - preview: ${r.afterHead}`);
    }
    fs.writeFileSync(path.join(AUDIT_DIR, args.out + "-spot-check.md"), sc.join("\n") + "\n");
  }

  console.log(md.join("\n"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
