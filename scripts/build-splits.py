#!/usr/bin/env python3
"""Build leak-free, domain-disjoint train/val splits from WCXB dev.

Hard blind-holdout rule: reads WCXB metadata.json ONLY to blocklist test domains.
Never opens any file inside benchmarks/datasets/wcxb/test/.
"""

from __future__ import annotations

import json
import random
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
WCXB = ROOT / "benchmarks" / "datasets" / "wcxb"
OUT = ROOT / "benchmarks" / "splits" / "clean-domain-disjoint-split.json"


def norm_domain(url_or_dom: str) -> str:
    if not url_or_dom:
        return ""
    host = urlparse(url_or_dom).netloc.lower() if "://" in url_or_dom else url_or_dom.lower().strip("/")
    return host[4:] if host.startswith("www.") else host


def main() -> None:
    meta = json.loads((WCXB / "metadata.json").read_text(encoding="utf-8"))
    files_meta = meta.get("files", {})

    # Extract test-domain blocklist from metadata.json ONLY (never read wcxb/test/)
    test_domains: set[str] = set()
    for info in files_meta.values():
        if info.get("split") == "test":
            dom = norm_domain(info.get("domain", ""))
            if dom:
                test_domains.add(dom)

    gt_dir = WCXB / "dev" / "ground-truth"
    excluded_overlap: list[dict] = []
    empty_gt: list[dict] = []
    domain_items: dict[str, list[dict]] = defaultdict(list)

    for gf in sorted(gt_dir.glob("*.json")):
        fid = gf.stem
        data = json.loads(gf.read_text(encoding="utf-8"))
        url = data.get("url") or ""
        dom = norm_domain(url) or norm_domain((files_meta.get(fid) or {}).get("domain", "")) or f"__missing_{fid}"
        pt_obj = (data.get("_internal") or {}).get("page_type", {})
        pt = pt_obj.get("primary", "article") if isinstance(pt_obj, dict) else str(pt_obj)
        if pt == "category":
            pt = "collection"
        gt = data.get("ground_truth") or {}
        main_content = (gt.get("main_content") or "").strip()

        rec = {"id": fid, "domain": dom, "page_type": pt}
        if dom in test_domains:
            excluded_overlap.append(rec)
            continue
        if not main_content:
            empty_gt.append(rec)
            continue
        domain_items[dom].append(rec)

    # Group domains by their primary (most frequent) page_type for stratified 80/20 split
    by_primary_type: dict[str, list[str]] = defaultdict(list)
    for dom, items in sorted(domain_items.items()):
        primary_pt = Counter(x["page_type"] for x in items).most_common(1)[0][0]
        by_primary_type[primary_pt].append(dom)

    rng = random.Random(20261222)
    train_domains: set[str] = set()
    val_domains: set[str] = set()
    for pt, doms in sorted(by_primary_type.items()):
        doms_shuffled = list(doms)
        rng.shuffle(doms_shuffled)
        n_val = max(1, round(len(doms_shuffled) * 0.2)) if len(doms_shuffled) >= 5 else 0
        val_domains.update(doms_shuffled[:n_val])
        train_domains.update(doms_shuffled[n_val:])

    # Hard disjointness assertions
    assert len(train_domains & val_domains) == 0, "train/val domain leak!"
    assert len((train_domains | val_domains) & test_domains) == 0, "train|val vs test domain leak!"

    train_items = []
    val_items = []
    for dom, items in sorted(domain_items.items()):
        if dom in val_domains:
            val_items.extend(items)
        else:
            train_items.extend(items)

    def counts_by_type(rows: list[dict]) -> dict[str, int]:
        return dict(sorted(Counter(r["page_type"] for r in rows).items()))

    payload = {
        "seed": 20261222,
        "test_files_read": 0,
        "test_domain_blocklist_count": len(test_domains),
        "train_domain_count": len(train_domains),
        "val_domain_count": len(val_domains),
        "counts": {
            "train_fold": len(train_items),
            "val_fold": len(val_items),
            "excluded_overlap": len(excluded_overlap),
            "empty_gt": len(empty_gt),
        },
        "by_page_type": {
            "train_fold": counts_by_type(train_items),
            "val_fold": counts_by_type(val_items),
            "excluded_overlap": counts_by_type(excluded_overlap),
            "empty_gt": counts_by_type(empty_gt),
        },
        "train_fold_ids": [r["id"] for r in sorted(train_items, key=lambda x: x["id"])],
        "val_fold_ids": [r["id"] for r in sorted(val_items, key=lambda x: x["id"])],
        "excluded_overlap_ids": [r["id"] for r in sorted(excluded_overlap, key=lambda x: x["id"])],
        "empty_gt_ids": [r["id"] for r in sorted(empty_gt, key=lambda x: x["id"])],
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUT}")
    print("Domain counts:", {"train": len(train_domains), "val": len(val_domains), "test_blocklist": len(test_domains)})
    print("Item counts:", payload["counts"])
    print("By page type:")
    for bucket, c in payload["by_page_type"].items():
        print(f"  {bucket:18s}: {c}")


if __name__ == "__main__":
    main()
