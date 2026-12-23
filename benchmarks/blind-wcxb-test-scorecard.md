# Official One-Shot Blind WCXB `test/` Scorecard

> **Zero-leakage aggregate-only report.** Zero individual test IDs, URLs, HTML, predictions, or ground-truth text were printed or saved. Never tune against this holdout.

- Test files discovered: **511** · Scored (non-empty GT): **505** · Empty-GT excluded: **6** · Missing HTML: **0**

## Overall Comparison

| Config | N | F1 | Precision | Recall | With | Without↓ | Empty% | All-Four (art) | p50 / p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `stock_article` | 505 | **79.3%** | 86.1% | 79.6% | 72.1% | 5.1% | 6.5% | 54.3% | 4.88 / 11.62 |
| `stock_main_content` | 505 | **82.1%** | 90.9% | 82.1% | 74.1% | 5.4% | 0.2% | 54.3% | 4.68 / 10.55 |
| `v10c_main_content` | 505 | **86.5%** | 91.2% | 87.4% | 79.0% | 5.1% | 0.2% | 54.3% | 4.5 / 10.21 |
| `v10f_main_content` | 505 | **85.1%** | 90.0% | 86.4% | 78.7% | 5.2% | 0.2% | 53.1% | 4.79 / 10.76 |
| `v10f_article` | 505 | **79.3%** | 86.1% | 79.6% | 72.1% | 5.1% | 6.5% | 54.3% | 4.52 / 10.16 |

## Per Page Type (F1 & Precision)

| Page Type | N | `stock_article` | `stock_main_content` | `v10c_main_content` | `v10f_main_content` | `v10f_article` |
|---|---:|---:|---:|---:|---:|---:|
| `article` | 256 | 96.2% (P=95.3%) | 96.3% (P=95.5%) | 96.0% (P=95.3%) | 95.8% (P=95.5%) | 96.2% (P=95.3%) |
| `collection` | 33 | 49.2% (P=55.1%) | 59.5% (P=78.6%) | 64.3% (P=77.1%) | 61.9% (P=70.4%) | 49.2% (P=55.1%) |
| `documentation` | 42 | 86.2% (P=90.5%) | 90.8% (P=95.0%) | 95.9% (P=96.6%) | 95.3% (P=94.5%) | 86.2% (P=90.5%) |
| `forum` | 51 | 53.1% (P=84.5%) | 54.6% (P=87.6%) | 78.1% (P=88.6%) | 66.3% (P=86.1%) | 53.1% (P=84.5%) |
| `listing` | 39 | 36.5% (P=57.5%) | 47.8% (P=77.4%) | 62.7% (P=81.5%) | 64.1% (P=76.3%) | 36.5% (P=57.5%) |
| `product` | 27 | 78.9% (P=83.3%) | 80.2% (P=86.9%) | 76.2% (P=82.7%) | 78.3% (P=83.7%) | 78.9% (P=83.3%) |
| `service` | 57 | 69.1% (P=81.7%) | 73.7% (P=88.6%) | 78.8% (P=89.5%) | 77.4% (P=89.1%) | 69.1% (P=81.7%) |

## 4-Field Article Accuracy (Blind Holdout)

| Config | N | Title | Author | Date | Body F1 | Body≥80% | All Four |
|---|---:|---:|---:|---:|---:|---:|---:|
| `stock_article` | 256 | 87.5% | 76.2% | 79.7% | 96.2% | 96.1% | **54.3%** |
| `stock_main_content` | 256 | 87.9% | 76.2% | 80.1% | 96.3% | 96.1% | **54.3%** |
| `v10c_main_content` | 256 | 87.9% | 76.2% | 80.1% | 96.0% | 96.1% | **54.3%** |
| `v10f_main_content` | 256 | 87.9% | 76.2% | 80.1% | 95.8% | 94.9% | **53.1%** |
| `v10f_article` | 256 | 87.5% | 76.2% | 79.7% | 96.2% | 96.1% | **54.3%** |
