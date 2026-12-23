#!/usr/bin/env node
/**
 * ONE-SHOT, STRICTLY AGGREGATE-ONLY Blind Evaluation Gate on WCXB test/ (N=511).
 *
 * ZERO-LEAKAGE GUARANTEE:
 * - Reads test HTML and ground-truth strictly in memory for scoring.
 * - NEVER prints, logs, or writes any test ID, URL, HTML, prediction, or GT text.
 * - Emits ONLY aggregate counts, P, R, F1, With, Without, Empty%, NotArt%,
 *   4-field article accuracy, and p50/p95 latency.
 * - Run ONCE for final promotion decision. NEVER tune against these numbers.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { extract, extractWithWeights } from "../packages/dom-extractor/dist/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DIR = path.join(ROOT, "benchmarks", "datasets", "wcxb", "test");
const AUDIT_DIR = path.join(ROOT, "benchmarks", "audits");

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
  const tChecked = rows.filter((r) => r.tChecked);
  return {
    n,
    title_acc: +(tChecked.filter((r) => r.tOk).length / Math.max(1, tChecked.length)).toFixed(4),
    author_acc: +(rows.filter((r) => r.aOk).length / n).toFixed(4),
    date_acc: +(rows.filter((r) => r.dOk).length / n).toFixed(4),
    body_f1: +mean(rows.map((r) => r.f1)).toFixed(4),
    body_pass_80: +(rows.filter((r) => r.f1 >= 0.8).length / n).toFixed(4),
    all_four_acc: +(rows.filter((r) => r.tOk && r.aOk && r.dOk && r.f1 >= 0.8).length / n).toFixed(4),
  };
}

function loadBlindTest() {
  const gtDir = path.join(TEST_DIR, "ground-truth");
  const htmlDir = path.join(TEST_DIR, "html");
  const files = fs.readdirSync(gtDir).filter((f) => f.endsWith(".json")).sort();
  const items = [];
  let emptyGtExcluded = 0;
  let missingHtml = 0;
  for (const file of files) {
    const id = file.slice(0, -5);
    const hp = path.join(htmlDir, `${id}.html.gz`);
    if (!fs.existsSync(hp)) {
      missingHtml += 1;
      continue;
    }
    const data = JSON.parse(fs.readFileSync(path.join(gtDir, file), "utf8"));
    const gt = data.ground_truth || {};
    const ref = String(gt.main_content || "").trim();
    if (!ref) {
      emptyGtExcluded += 1;
      continue;
    }
    const ptRaw = data?._internal?.page_type?.primary ?? data?._internal?.page_type ?? "article";
    const pageType = ptRaw === "category" ? "collection" : String(ptRaw);
    items.push({
      url: data.url || null,
      pageType,
      html: zlib.gunzipSync(fs.readFileSync(hp)).toString("utf8"),
      ref,
      refTitle: gt.title || "",
      refAuthor: gt.author ?? null,
      refDate: gt.publish_date ?? null,
      withSnippets: gt.with || [],
      withoutSnippets: gt.without || [],
    });
  }
  return { items, totalFiles: files.length, emptyGtExcluded, missingHtml };
}

async function runConfig(label, items, mode, weightBytes) {
  const rows = [];
  for (const it of items) {
    const t0 = performance.now();
    let res;
    try {
      res = weightBytes
        ? extractWithWeights(it.html, weightBytes, { url: it.url, mode })
        : await extract(it.html, { url: it.url, mode });
    } catch {
      res = { isArticle: false, title: null, authors: [], publishedAt: null, bodyText: null };
    }
    const ms = performance.now() - t0;
    const text = res.bodyText || "";
    const [p, r, f1] = wordF1(text, it.ref);
    const tm = titleMatch(res.title, it.refTitle);
    const am = authorMatch(res.authors, it.refAuthor);
    const dm = dateMatch(res.publishedAt, it.refDate);
    rows.push({
      pageType: it.pageType,
      p, r, f1,
      withRate: snippetRate(text, it.withSnippets),
      withoutRate: snippetRate(text, it.withoutSnippets),
      nonEmpty: text.trim().length > 0,
      isArticle: Boolean(res.isArticle),
      ms,
      tChecked: tm.checked,
      tOk: tm.ok,
      aOk: am.ok,
      dOk: dm.ok,
    });
  }
  const byType = {};
  for (const pt of [...new Set(rows.map((r) => r.pageType))].sort()) {
    byType[pt] = summarize(rows.filter((r) => r.pageType === pt));
  }
  return {
    label,
    mode,
    overall: summarize(rows),
    by_page_type: byType,
    four_field_articles: summarizeFourFields(rows.filter((r) => r.pageType === "article")),
  };
}

const loaded = loadBlindTest();
const v10c = fs.readFileSync(path.join(ROOT, "benchmarks", "models", "tiny-v10c-mc.bin"));
const v10f = fs.readFileSync(path.join(ROOT, "benchmarks", "models", "tiny-v10f-mc.bin"));

const configs = [
  await runConfig("stock_article", loaded.items, "article", null),
  await runConfig("stock_main_content", loaded.items, "main_content", null),
  await runConfig("v10c_main_content", loaded.items, "main_content", v10c),
  await runConfig("v10f_main_content", loaded.items, "main_content", v10f),
  await runConfig("v10f_article", loaded.items, "article", v10f),
];

const report = {
  schema: "webxtract-blind-wcxb-test@1",
  generatedAt: new Date().toISOString(),
  zeroLeakageAggregateOnly: true,
  totalTestFiles: loaded.totalFiles,
  scoredCount: loaded.items.length,
  emptyGtExcluded: loaded.emptyGtExcluded,
  missingHtml: loaded.missingHtml,
  configs,
};

fs.writeFileSync(path.join(AUDIT_DIR, "blind-wcxb-test-scorecard.json"), JSON.stringify(report, null, 2));

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const overallRows = configs.map((c) => {
  const o = c.overall;
  const ff = c.four_field_articles;
  return `| \`${c.label}\` | ${o.n} | **${pct(o.f1)}** | ${pct(o.precision)} | ${pct(o.recall)} | ${pct(o.with_rate)} | ${pct(o.without_rate)} | ${pct(o.empty_rate)} | ${pct(ff.all_four_acc)} | ${o.ms_p50} / ${o.ms_p95} |`;
}).join("\n");

const types = Object.keys(configs[0].by_page_type);
const typeRows = types.map((pt) => {
  const n = configs[0].by_page_type[pt].n;
  const cells = configs.map((c) => {
    const t = c.by_page_type[pt];
    return `${pct(t.f1)} (P=${pct(t.precision)})`;
  }).join(" | ");
  return `| \`${pt}\` | ${n} | ${cells} |`;
}).join("\n");

const ffRows = configs.map((c) => {
  const ff = c.four_field_articles;
  return `| \`${c.label}\` | ${ff.n} | ${pct(ff.title_acc)} | ${pct(ff.author_acc)} | ${pct(ff.date_acc)} | ${pct(ff.body_f1)} | ${pct(ff.body_pass_80)} | **${pct(ff.all_four_acc)}** |`;
}).join("\n");

const md = `# Official One-Shot Blind WCXB \`test/\` Scorecard

> **Zero-leakage aggregate-only report.** Zero individual test IDs, URLs, HTML, predictions, or ground-truth text were printed or saved. Never tune against this holdout.

- Test files discovered: **${loaded.totalFiles}** · Scored (non-empty GT): **${loaded.items.length}** · Empty-GT excluded: **${loaded.emptyGtExcluded}** · Missing HTML: **${loaded.missingHtml}**

## Overall Comparison

| Config | N | F1 | Precision | Recall | With | Without↓ | Empty% | All-Four (art) | p50 / p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${overallRows}

## Per Page Type (F1 & Precision)

| Page Type | N | \`stock_article\` | \`stock_main_content\` | \`v10c_main_content\` | \`v10f_main_content\` | \`v10f_article\` |
|---|---:|---:|---:|---:|---:|---:|
${typeRows}

## 4-Field Article Accuracy (Blind Holdout)

| Config | N | Title | Author | Date | Body F1 | Body≥80% | All Four |
|---|---:|---:|---:|---:|---:|---:|---:|
${ffRows}
`;

fs.writeFileSync(path.join(AUDIT_DIR, "blind-wcxb-test-scorecard.md"), md);
console.log(md);
