#!/usr/bin/env python3
"""Parallel, non-exhaustive data-legitimacy & sanity audit across public datasets.

Hard blind-holdout rule: NEVER reads WCXB test/ HTML or ground-truth files!
Only inspects metadata.json for domain-overlap & split-integrity verification.
"""

from __future__ import annotations

import gzip
import html as html_lib
import json
import random
import re
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
DS = ROOT / "benchmarks" / "datasets"
AUDIT_DIR = ROOT / "benchmarks" / "audits"

CHALLENGE_RE = re.compile(
    r"(cf-mitigated|challenges\.cloudflare\.com|cf-turnstile|"
    r"<title[^>]*>\s*(?:just a moment|attention required|access denied|"
    r"403 forbidden|404 not found|503 service unavailable|error 40[34]|"
    r"please verify you are a human|are you a robot))",
    re.IGNORECASE,
)
ENABLE_JS_RE = re.compile(
    r"(you need to enable javascript to run this app|"
    r"please enable javascript and cookies)",
    re.IGNORECASE,
)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
TAG_RE = re.compile(r"<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<[^>]+>", re.IGNORECASE | re.DOTALL)
WORD_RE = re.compile(r"\w+", re.UNICODE)


def norm_domain(url_or_dom: str) -> str:
    if not url_or_dom:
        return ""
    if "://" in url_or_dom:
        host = urlparse(url_or_dom).netloc.lower()
    else:
        host = url_or_dom.lower().strip("/")
    return host[4:] if host.startswith("www.") else host


def html_tokens(raw_html: str) -> set[str]:
    stripped = TAG_RE.sub(" ", raw_html)
    unescaped = html_lib.unescape(stripped).lower()
    return set(WORD_RE.findall(unescaped))


def grounding_ratio(gt_text: str, raw_tokens: set[str]) -> float:
    toks = [t for t in WORD_RE.findall((gt_text or "").lower()) if len(t) >= 2]
    if not toks:
        return -1.0
    hits = sum(1 for t in toks if t in raw_tokens)
    return hits / len(toks)


def audit_wcxb() -> tuple[dict, list[dict]]:
    wcxb_dir = DS / "wcxb"
    meta = json.loads((wcxb_dir / "metadata.json").read_text(encoding="utf-8"))
    files = meta.get("files", {})

    # Metadata-only check between dev and test (NEVER open test/ files!)
    dev_meta_ids = set()
    test_meta_ids = set()
    dev_meta_domains = set()
    test_meta_domains = set()
    for fid, info in files.items():
        sp = info.get("split")
        dom = norm_domain(info.get("domain", ""))
        if sp == "dev":
            dev_meta_ids.add(fid)
            if dom:
                dev_meta_domains.add(dom)
        elif sp == "test":
            test_meta_ids.add(fid)
            if dom:
                test_meta_domains.add(dom)

    overlap_domains = sorted(dev_meta_domains & test_meta_domains)

    gt_dir = wcxb_dir / "dev" / "ground-truth"
    html_dir = wcxb_dir / "dev" / "html"
    gt_files = sorted(gt_dir.glob("*.json"))
    html_files = sorted(html_dir.glob("*.html.gz"))
    gt_ids = {f.stem for f in gt_files}
    html_ids = {f.name[:-8] for f in html_files}  # strip .html.gz

    missing_in_meta = sorted(gt_ids - dev_meta_ids)
    missing_html = sorted(gt_ids - html_ids)
    orphan_html = sorted(html_ids - gt_ids)

    # Check actual domains from dev GT vs metadata test domains (still never reading test/)
    dev_actual_domains = set()
    by_type = Counter()
    flags = Counter()
    groundings = []
    title_groundings = []
    low_grounding = []
    challenge_examples = []
    tiny_examples = []
    empty_gt = []
    decode_errors = []
    by_type_items: dict[str, list[dict]] = defaultdict(list)

    for gf in gt_files:
        fid = gf.stem
        data = json.loads(gf.read_text(encoding="utf-8"))
        url = data.get("url", "")
        dom = norm_domain(url)
        if dom:
            dev_actual_domains.add(dom)
        pt_obj = (data.get("_internal") or {}).get("page_type", {})
        pt = pt_obj.get("primary", "unknown") if isinstance(pt_obj, dict) else str(pt_obj)
        if pt == "category":
            pt = "collection"
        by_type[pt] += 1

        gt = data.get("ground_truth") or {}
        main_content = gt.get("main_content") or ""
        gt_title = gt.get("title") or ""
        if not main_content.strip():
            empty_gt.append(fid)
            flags["empty_gt"] += 1

        hp = html_dir / f"{fid}.html.gz"
        if not hp.exists():
            flags["missing_html"] += 1
            continue
        raw_bytes = gzip.decompress(hp.read_bytes())
        try:
            raw_html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            decode_errors.append(fid)
            flags["utf8_decode_error"] += 1
            raw_html = raw_bytes.decode("utf-8", errors="replace")

        size = len(raw_bytes)
        if size < 500:
            flags["tiny_html_lt_500b"] += 1
            tiny_examples.append((fid, pt, size, url))

        title_m = TITLE_RE.search(raw_html)
        html_title = html_lib.unescape(title_m.group(1)).strip()[:120] if title_m else ""

        ch_match = CHALLENGE_RE.search(raw_html[:20000])
        js_match = ENABLE_JS_RE.search(raw_html[:20000])
        row_flags = []
        if ch_match:
            flags["challenge_or_error_marker"] += 1
            row_flags.append(f"challenge:{ch_match.group(1)[:40]}")
            if len(challenge_examples) < 15:
                challenge_examples.append((fid, pt, ch_match.group(1)[:40], html_title[:60], url))
        if js_match:
            flags["enable_js_shell"] += 1
            row_flags.append("enable_js")

        rtoks = html_tokens(raw_html)
        gr = grounding_ratio(main_content, rtoks)
        tgr = grounding_ratio(gt_title, rtoks)
        if gr >= 0:
            groundings.append(gr)
            if gr < 0.7:
                flags["low_body_grounding_lt_70pct"] += 1
                low_grounding.append((fid, pt, round(gr, 3), len(main_content), url))
        if tgr >= 0:
            title_groundings.append(tgr)

        by_type_items[pt].append({
            "dataset": "wcxb_dev",
            "id": fid,
            "page_type": pt,
            "url": url,
            "html_bytes": size,
            "html_title": html_title,
            "gt_title": gt_title,
            "gt_len": len(main_content),
            "gt_head": main_content[:200].replace("\n", " "),
            "gt_tail": main_content[-200:].replace("\n", " "),
            "body_grounding": round(gr, 3),
            "title_grounding": round(tgr, 3),
            "flags": row_flags,
        })

    actual_test_overlap = sorted(dev_actual_domains & test_meta_domains)

    # Stratified sample: 3 per WCXB page type = 21 pages
    rng = random.Random(20261222)
    sample = []
    for pt in ["article", "forum", "product", "collection", "listing", "documentation", "service"]:
        pool = by_type_items.get(pt, [])
        if pool:
            sample.extend(rng.sample(pool, min(3, len(pool))))

    summary = {
        "license": meta.get("license"),
        "metadata_splits": meta.get("splits"),
        "metadata_dev_entries": len(dev_meta_ids),
        "metadata_test_entries": len(test_meta_ids),
        "dev_gt_files": len(gt_files),
        "dev_html_files": len(html_files),
        "dev_gt_missing_from_metadata_count": len(missing_in_meta),
        "dev_gt_missing_from_metadata_sample": missing_in_meta[:15],
        "missing_html": missing_html[:10],
        "orphan_html_count": len(orphan_html),
        "metadata_domain_overlap_dev_vs_test": overlap_domains,
        "actual_dev_gt_vs_metadata_test_domain_overlap": actual_test_overlap,
        "page_types": dict(by_type),
        "flags": dict(flags),
        "empty_gt_ids": empty_gt[:15],
        "utf8_decode_errors": decode_errors[:15],
        "body_grounding_mean": round(sum(groundings) / len(groundings), 4) if groundings else 0.0,
        "body_grounding_lt_70pct_count": len(low_grounding),
        "body_grounding_lt_70pct_sample": low_grounding[:10],
        "title_grounding_mean": round(sum(title_groundings) / len(title_groundings), 4) if title_groundings else 0.0,
        "challenge_examples": challenge_examples[:10],
        "tiny_examples": tiny_examples[:10],
        "test_files_read": 0,
    }
    return summary, sample


def audit_andy() -> tuple[dict, list[dict]]:
    andy_dir = DS / "andy"
    data = json.loads((andy_dir / "articles.json").read_text(encoding="utf-8"))
    flags = Counter()
    groundings = []
    domains = set()
    items = []
    for key, row in data.items():
        url = row.get("url") or ""
        dom = norm_domain(url)
        if dom:
            domains.add(dom)
        body = row.get("articleBody") or ""
        title = row.get("title") or ""
        if not body.strip():
            flags["empty_gt"] += 1
        hp = andy_dir / "html" / f"{key}.html"
        if not hp.exists():
            # Try id field
            hp = andy_dir / "html" / f"{row.get('id', key)}.html"
        if not hp.exists():
            flags["missing_html"] += 1
            continue
        raw_bytes = hp.read_bytes()
        try:
            raw_html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            flags["utf8_decode_error"] += 1
            raw_html = raw_bytes.decode("utf-8", errors="replace")
        size = len(raw_bytes)
        if size < 500:
            flags["tiny_html_lt_500b"] += 1
        row_flags = []
        ch_match = CHALLENGE_RE.search(raw_html[:20000])
        if ch_match:
            flags["challenge_or_error_marker"] += 1
            row_flags.append(f"challenge:{ch_match.group(1)[:40]}")
        gr = grounding_ratio(body, html_tokens(raw_html))
        if gr >= 0:
            groundings.append(gr)
            if gr < 0.7:
                flags["low_body_grounding_lt_70pct"] += 1
        items.append({
            "dataset": "andy",
            "id": str(key),
            "page_type": "article",
            "url": url,
            "html_bytes": size,
            "html_title": "",
            "gt_title": title,
            "gt_len": len(body),
            "gt_head": body[:200].replace("\n", " "),
            "gt_tail": body[-200:].replace("\n", " "),
            "body_grounding": round(gr, 3),
            "title_grounding": -1,
            "flags": row_flags,
        })
    rng = random.Random(20261223)
    sample = rng.sample(items, min(2, len(items)))
    return {
        "entries": len(data),
        "unique_domains": len(domains),
        "matched_html": len(items),
        "flags": dict(flags),
        "body_grounding_mean": round(sum(groundings) / len(groundings), 4) if groundings else 0.0,
    }, sample


def audit_scrapinghub() -> tuple[dict, list[dict]]:
    sh_dir = DS / "scrapinghub"
    data = json.loads((sh_dir / "ground-truth.json").read_text(encoding="utf-8"))
    flags = Counter()
    groundings = []
    domains = set()
    items = []
    for key, row in data.items():
        url = row.get("url") or ""
        dom = norm_domain(url)
        if dom:
            domains.add(dom)
        body = row.get("articleBody") or ""
        if not body.strip():
            flags["empty_gt"] += 1
        hp = sh_dir / "html" / f"{key}.html.gz"
        if not hp.exists():
            hp = sh_dir / "html" / f"{key}.html"
        if not hp.exists():
            flags["missing_html"] += 1
            continue
        raw_bytes = gzip.decompress(hp.read_bytes()) if hp.suffix == ".gz" else hp.read_bytes()
        try:
            raw_html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            flags["utf8_decode_error"] += 1
            raw_html = raw_bytes.decode("utf-8", errors="replace")
        size = len(raw_bytes)
        if size < 500:
            flags["tiny_html_lt_500b"] += 1
        row_flags = []
        ch_match = CHALLENGE_RE.search(raw_html[:20000])
        if ch_match:
            flags["challenge_or_error_marker"] += 1
            row_flags.append(f"challenge:{ch_match.group(1)[:40]}")
        gr = grounding_ratio(body, html_tokens(raw_html))
        if gr >= 0:
            groundings.append(gr)
            if gr < 0.7:
                flags["low_body_grounding_lt_70pct"] += 1
        items.append({
            "dataset": "scrapinghub",
            "id": key[:12],
            "page_type": "article",
            "url": url,
            "html_bytes": size,
            "html_title": "",
            "gt_title": "",
            "gt_len": len(body),
            "gt_head": body[:200].replace("\n", " "),
            "gt_tail": body[-200:].replace("\n", " "),
            "body_grounding": round(gr, 3),
            "title_grounding": -1,
            "flags": row_flags,
        })
    rng = random.Random(20261224)
    sample = rng.sample(items, min(2, len(items)))
    return {
        "entries": len(data),
        "unique_domains": len(domains),
        "matched_html": len(items),
        "flags": dict(flags),
        "body_grounding_mean": round(sum(groundings) / len(groundings), 4) if groundings else 0.0,
    }, sample


def main() -> None:
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    wcxb_sum, wcxb_sample = audit_wcxb()
    andy_sum, andy_sample = audit_andy()
    sh_sum, sh_sample = audit_scrapinghub()

    full = {"wcxb_dev": wcxb_sum, "andy": andy_sum, "scrapinghub": sh_sum}
    (AUDIT_DIR / "initial-data-legitimacy-audit.json").write_text(
        json.dumps(full, indent=2) + "\n", encoding="utf-8"
    )

    lines = [
        "# Initial Data-Legitimacy & Sanity Audit",
        "",
        "**Blind-holdout guarantee:** WCXB `test/` HTML and ground-truth files read = **`0`**. Split overlap checked strictly via `metadata.json` and `dev/ground-truth/*.json`.",
        "",
        "## 1. WCXB `dev` (CC-BY-4.0)",
        "",
        f"- **GT files on disk:** `{wcxb_sum['dev_gt_files']}` · **HTML files on disk:** `{wcxb_sum['dev_html_files']}`",
        f"- **Metadata split counts:** `dev={wcxb_sum['metadata_splits']['dev']['count']}`, `test={wcxb_sum['metadata_splits']['test']['count']}`",
        f"- **Metadata `files` dict entries:** `dev={wcxb_sum['metadata_dev_entries']}`, `test={wcxb_sum['metadata_test_entries']}` (**{wcxb_sum['dev_gt_missing_from_metadata_count']} dev GT files absent from `metadata.json`'s `files` map**)",
        f"- **Domain overlap (`metadata.json` dev vs test):** `{len(wcxb_sum['metadata_domain_overlap_dev_vs_test'])}` {wcxb_sum['metadata_domain_overlap_dev_vs_test']}",
        f"- **Domain overlap (actual `dev/ground-truth` vs `metadata.json` test):** `{len(wcxb_sum['actual_dev_gt_vs_metadata_test_domain_overlap'])}` {wcxb_sum['actual_dev_gt_vs_metadata_test_domain_overlap']}",
        f"- **Mean body token grounding in raw HTML:** `{wcxb_sum['body_grounding_mean']:.1%}` (`<70%` count: `{wcxb_sum['body_grounding_lt_70pct_count']}`)",
        f"- **Mean title token grounding in raw HTML:** `{wcxb_sum['title_grounding_mean']:.1%}`",
        f"- **Flags:** `{wcxb_sum['flags']}`",
        f"- **Page types:** `{wcxb_sum['page_types']}`",
        "",
        "### Flagged WCXB `dev` Samples (Challenge / Error / Low Grounding)",
        "",
    ]
    if wcxb_sum["challenge_examples"]:
        lines.append("**Challenge / HTTP-error markers:**")
        for fid, pt, marker, title, url in wcxb_sum["challenge_examples"]:
            lines.append(f"- `{fid}` ({pt}): `{marker}` · title=`{title}` · {url}")
    else:
        lines.append("- No challenge/error markers detected.")
    lines.append("")
    if wcxb_sum["body_grounding_lt_70pct_sample"]:
        lines.append("**Low body grounding (`<70%`):**")
        for fid, pt, gr, ln, url in wcxb_sum["body_grounding_lt_70pct_sample"]:
            lines.append(f"- `{fid}` ({pt}): grounding=`{gr:.1%}`, gt_len=`{ln}` · {url}")
    lines.extend([
        "",
        "## 2. AndyTheFactory `articles.json` (Apache-2.0)",
        "",
        f"- **Entries:** `{andy_sum['entries']}` · **Matched HTML:** `{andy_sum['matched_html']}` · **Unique domains:** `{andy_sum['unique_domains']}`",
        f"- **Mean body token grounding:** `{andy_sum['body_grounding_mean']:.1%}`",
        f"- **Flags:** `{andy_sum['flags']}`",
        "",
        "## 3. ScrapingHub `ground-truth.json` (MIT)",
        "",
        f"- **Entries:** `{sh_sum['entries']}` · **Matched HTML:** `{sh_sum['matched_html']}` · **Unique domains:** `{sh_sum['unique_domains']}`",
        f"- **Mean body token grounding:** `{sh_sum['body_grounding_mean']:.1%}`",
        f"- **Flags:** `{sh_sum['flags']}`",
        "",
    ])
    (AUDIT_DIR / "initial-data-legitimacy-audit.md").write_text("\n".join(lines), encoding="utf-8")

    all_samples = wcxb_sample + andy_sample + sh_sample
    sp_lines = [
        f"# Stratified Non-Exhaustive Spot-Check Pack (N={len(all_samples)})",
        "",
        "Generated deterministically (`seed=20261222..24`). 3 per WCXB `dev` page type (21) + 2 Andy + 2 ScrapingHub. Zero WCXB `test/` pages included.",
        "",
    ]
    for i, s in enumerate(all_samples, 1):
        sp_lines.extend([
            f"## {i}. `{s['dataset']}` / `{s['id']}` — **{s['page_type']}**",
            f"- **URL:** {s['url']}",
            f"- **HTML size:** `{s['html_bytes']:,}` B · **Body grounding:** `{s['body_grounding']:.1%}` · **GT len:** `{s['gt_len']:,}` chars · **Flags:** `{s['flags']}`",
            f"- **GT title:** {s['gt_title']}",
            f"- **GT head:** {s['gt_head']}",
            f"- **GT tail:** {s['gt_tail']}",
            "",
        ])
    (AUDIT_DIR / "spot-check-sample-25.md").write_text("\n".join(sp_lines), encoding="utf-8")

    print(json.dumps({
        "wcxb_dev_gt": wcxb_sum["dev_gt_files"],
        "wcxb_missing_meta": wcxb_sum["dev_gt_missing_from_metadata_count"],
        "wcxb_domain_overlap_meta": len(wcxb_sum["metadata_domain_overlap_dev_vs_test"]),
        "wcxb_domain_overlap_actual": len(wcxb_sum["actual_dev_gt_vs_metadata_test_domain_overlap"]),
        "wcxb_body_grounding_mean": wcxb_sum["body_grounding_mean"],
        "wcxb_flags": wcxb_sum["flags"],
        "andy": andy_sum,
        "scrapinghub": sh_sum,
        "spot_check_count": len(all_samples),
    }, indent=2))


if __name__ == "__main__":
    main()
