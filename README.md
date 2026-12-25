# Websift

Sub-millisecond, zero-dependency HTML main-content and 4-field metadata extraction in pure Rust (`std`-only, `#![forbid(unsafe_code)]`) and zero-dependency JavaScript.

Websift extracts clean prose or Markdown plus **title**, **author(s)**, **published date**, and **article classification** from raw HTML on CPU — without a headless browser or LLM tokens.

## Headline Results (Blind `wcxb/test/`, `N = 505`)

Evaluated **once**, aggregate-only, on 505 non-empty unseen pages (6 empty-GT excluded, zero tuning against `wcxb/test/`, zero domain overlap between training and test splits):

| Engine / Config | F1 | Precision | Recall | With | Without↓ | Empty% | All-Four (art) | p50 / p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (`tiny.bin`, `article`) | 79.3% | 86.1% | 79.6% | 72.1% | 5.1% | 6.5% | 54.3% | 4.88 / 11.62 ms (JS) |
| Baseline (`tiny.bin`, `main_content`) | 82.1% | 90.9% | 82.1% | 74.1% | 5.4% | 0.2% | 54.3% | 4.68 / 10.55 ms (JS) |
| **Websift (`tiny-v10c-mc.bin`, `main_content`)** | **86.5%** | **91.2%** | **87.4%** | **79.0%** | **5.1%** | **0.2%** | **54.3%** | **4.50 / 10.21 ms (JS)** |
| **Websift Rust (`websift-core`, release)** | **JS-exact** | **JS-exact** | **JS-exact** | — | — | — | — | **0.069 ms Linux / 0.152 ms macOS** |

### Per-Page-Type Blind `wcxb/test/` F1 (Precision)

| Page Type | N | Baseline `article` | Baseline `main_content` | **Websift `v10c`** |
|---|---:|---:|---:|---:|
| `article` | 256 | 96.2% (95.3%) | 96.3% (95.5%) | **96.0% (95.3%)** |
| `collection` | 33 | 49.2% (55.1%) | 59.5% (78.6%) | **64.3% (77.1%)** |
| `documentation` | 42 | 86.2% (90.5%) | 90.8% (95.0%) | **95.9% (96.6%)** |
| `forum` | 51 | 53.1% (84.5%) | 54.6% (87.6%) | **78.1% (88.6%)** |
| `listing` | 39 | 36.5% (57.5%) | 47.8% (77.4%) | **62.7% (81.5%)** |
| `product` | 27 | 78.9% (83.3%) | 80.2% (86.9%) | **76.2% (82.7%)** |
| `service` | 57 | 69.1% (81.7%) | 73.7% (88.6%) | **78.8% (89.5%)** |

Full scorecards live in [`benchmarks/blind-wcxb-test-scorecard.md`](benchmarks/blind-wcxb-test-scorecard.md) and [`benchmarks/initial-data-legitimacy-audit.md`](benchmarks/initial-data-legitimacy-audit.md).

## Why Standalone?

Websift builds on Tae Kim's MIT-licensed [`taehnkim/webxtract`](https://github.com/taehnkim/webxtract). It is published as a standalone MIT repository because it expands substantially beyond the original JS article extractor:

1. **Leak-free domain-disjoint evaluation:** Our initial audit found 154 overlapping domains between WCXB `dev` and `test` (versus 39 listed in `metadata.json`), plus 9 challenge captures and 9 low-grounding captures. Training used a strict domain-disjoint split (`1,034` train / `263` val / `183` overlap-excluded).
2. **Dual-mode editorial router & `tiny-v10c-mc.bin` (48.5 KB):** Keeps editorial articles on the stock forest while routing documentation, forums, listings, collections, and services to a quantized LightGBM checkpoint trained across page types.
3. **Full 4-field zero-dependency pure-Rust port (`crates/websift-core`):** `std`-only, `#![forbid(unsafe_code)]`, zero external crates, self-contained embedded weights, **30×–65× faster than JS**.
4. **9-locale regression suite:** Tested across `de`, `fr`, `es`, `pt`, `it`, `nl`, `ja`, `ko`, and `zh`.

## Quickstart

### Rust (`crates/websift-core`)

Add `websift-core` as a path or git dependency (zero external crates required):

```rust
use websift_core::{
    extract_with_weights, ExtractMode, ExtractOptions, OutputFormat, WeightsBundle,
};

let weights = WeightsBundle::parse(include_bytes!(
    "crates/websift-core/weights/tiny-v10c-mc.bin"
))?;

let result = extract_with_weights(
    html,
    &weights,
    ExtractOptions {
        mode: ExtractMode::MainContent,
        format: OutputFormat::Markdown,
        frontmatter: false, // set true (or call with_frontmatter for URL fields)
    },
)?;

println!("{:?} {:?} {:?}", result.title, result.author, result.date);
if let Some(body) = result.body {
    println!("{body}");
}
```

### CLI (`bin/websift`)

```bash
./bin/websift https://example.com/docs --format markdown
./bin/websift examples/article.html --format markdown --frontmatter --url https://example.org/blog/batched-writes
./bin/websift examples/article.html --format json
curl -sL https://example.com | ./bin/websift - --url https://example.com --format text
```

### Node.js / JavaScript (`packages/dom-extractor`)

```js
import fs from "node:fs";
import { extractWithWeights } from "./packages/dom-extractor/dist/index.js";

const weights = fs.readFileSync("./models/tiny-v10c-mc.bin");
const html = fs.readFileSync("./examples/article.html", "utf8");

const result = extractWithWeights(html, weights, {
  mode: "main_content",
  format: "markdown",
  frontmatter: true,
});
console.log(result.title, result.authors, result.publishedAt, result.markdown);
```

## Verification

```bash
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --release -- --nocapture
cd packages/dom-extractor && npm test
```

Measured JS↔Rust parity on release builds:
- `1,280` forest probability checks: `max |JS - Rust| = 0e0`
- Body & Markdown parity: `76 / 76` exact matches (19 pages × 2 models × 2 formats)
- Full 4-field end-to-end parity: `16 / 16` + `3 / 3` supplemental across `title`, `author`, `date`, `body`, `is_article`, and `markdown` for both `Article` and `MainContent`
- Release latency (`examples/article.html`, `tiny-v10c-mc.bin`, n=200 warmed): `p50 = 0.069 ms` / `p95 = 0.088 ms` (Linux x86_64/arm64 container), `p50 = 0.152 ms` / `p95 = 0.220 ms` (macOS arm64)

## Known Limits

- Does **not** execute JavaScript — empty client-rendered SPA shells and bot-challenged pages return empty or challenge markup and require a browser engine or explicit error handling.
- On `product` pages (`N = 27`), the baseline `main_content` forest slightly led `v10c` (`80.2%` vs `76.2%` F1).
- The `std`-only Rust CJK tokenizer approximates `Intl.Segmenter`; rare edge cases may differ on unspaced CJK text outside the tested suites.
- Downloaded public benchmark HTML (`benchmarks/datasets/`) is intentionally excluded from this repository.

## Roadmap

Websift v0.1.0 proves that a 48.5 KB quantized GBDT model in pure Rust can reach **86.5% F1** on blind `wcxb/test/` in **0.069 ms** — trained on only **1,034 clean domain-disjoint pages** with **8 of 10 forests** (`article`, `title`, `date`, `author`, `author2`, `presence`, `table`, `brief`) still using untouched upstream weights. The next milestones target the biggest measurable gaps:

1. **10× larger, leak-audited training & eval corpus:** Expand beyond the 1,034-page clean WCXB split into a broader, strictly domain-disjoint dataset covering underserved page types (`listing` 62.7% F1, `collection` 64.3%, `product` 76.2%, `forum` 78.1%, `service` 78.8%) and non-English web pages, with automated challenge/SPA/grounding filtering.
2. **Retrain all 10 forests (close the 54.3% All-Four metadata gap):** Retrain `author` (76.2%), `date` (80.1%), `title` (87.9%), and `table` forests alongside `body` and `edge` to lift end-to-end 4-field accuracy while staying within a sub-100 KB quantized footprint and <0.2 ms CPU latency.
3. **Architecture & multilingual experiments:** Evaluate compact feature-engineering and model improvements from current web-extraction literature, plus stronger native Rust CJK tokenization (closing the gap with `Intl.Segmenter`) and expanded multilingual benchmarks beyond the current 9-locale regression suite.
4. **Package distribution & ecosystem:** Publish `websift-core` to crates.io, `@light-merlin-dark/websift` to npm, and Python bindings to PyPI, plus clean failure signaling for JS-only SPA shells and bot-challenged pages so downstream pipelines can route those pages to a browser or remote extraction API.

## Prior Work & Attribution

- **Original Foundation:** Built on Tae Kim's MIT-licensed [`taehnkim/webxtract`](https://github.com/taehnkim/webxtract). Thank you to Tae Kim for designing the compact feature schema and quantized GBDT architecture.
- **Direction & Engineering:** Initiated and directed by Robert E. Beckner III (Merlin) — gap identification, precision bar, blind-evaluation standard, and standalone open-source release strategy.
- **AI Collaboration:** **Gemini Neon** led architecture, dataset-legitimacy auditing, domain-disjoint split design, blind verification, and parity gating. **GPT-6.3 Astra** executed quantized LightGBM weight-space iterations and the zero-dependency pure-Rust port.

## License & Maintenance Policy

Released under the [MIT License](LICENSE). Copyright (c) 2026 Robert E. Beckner III (Merlin) and Copyright (c) 2026 Tae Kim.

This repository is published as a self-serve open-source reference crate, quantized checkpoint, and CLI. Issues and pull requests are not actively triaged — please fork freely under the MIT License.
