#!/usr/bin/env python3
"""Train multi-page-type LightGBM `body` + `edge` forests on clean WCXB train_fold.

Hard blind-holdout rule: trains STRICTLY on `train_fold_ids` from
benchmarks/splits/clean-domain-disjoint-split.json (0 domain overlap with
val_fold or wcxb/test). NEVER opens benchmarks/datasets/wcxb/test/.

Packs candidate checkpoint into the exact `tiny.bin` binary format (preserving
article, title, date, author, author2, presence, table, brief forests from
upstream tiny.bin verbatim while swapping in the newly trained `body` + `edge`).
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
import struct
import time
from urllib.parse import urlsplit
from collections import Counter
from pathlib import Path

import lightgbm as lgb
import numpy as np

from eng_universe.extraction.v2.candidates import (
    build_page_context,
    extract_body_features,
)
from eng_universe.extraction.v2.gbdt import build_body_window_features
from eng_universe.extraction.v2.html_tree import extract_blocks, parse_html
from eng_universe.extraction.v2.metadata import extract_metadata
from webxtract._specialist import card_features
from webxtract._prune import trim_page
from webxtract._tiny import _Forest, augment, geometry, span_features

ROOT = Path(__file__).resolve().parent.parent
WCXB_DEV = ROOT / "benchmarks" / "datasets" / "wcxb" / "dev"
SPLIT_PATH = ROOT / "benchmarks" / "splits" / "clean-domain-disjoint-split.json"
SRC_BIN = ROOT / "packages" / "dom-extractor" / "weights" / "tiny.bin"
OUT_BIN = ROOT / "benchmarks" / "models" / "tiny-v10c-mc.bin"

WORD_RE = re.compile(r"\w+", re.UNICODE)
FOREST_ORDER = [
    "article", "title", "date", "body", "author",
    "author2", "presence", "edge", "table", "brief",
]


def tokenize(text: str) -> list[str]:
    return WORD_RE.findall((text or "").lower())


def parse_raw_forests(data: bytes) -> tuple[dict[str, float], dict[str, bytes]]:
    ptr = 0

    def f32() -> float:
        nonlocal ptr
        v = struct.unpack_from("<f", data, ptr)[0]
        ptr += 4
        return float(v)

    def u16() -> int:
        nonlocal ptr
        v = struct.unpack_from("<H", data, ptr)[0]
        ptr += 2
        return int(v)

    limits = {
        "is_article": f32(),
        "body_block": f32(),
        "date_missing": f32(),
        "author": f32(),
    }
    raw: dict[str, bytes] = {}
    for name in FOREST_ORDER:
        start = ptr
        _bias = f32()
        count = u16()

        def skip() -> None:
            f = u16()
            if f >= 32768:
                return
            u16()
            skip()
            skip()

        for _ in range(count):
            skip()
        raw[name] = data[start:ptr]
    assert ptr == len(data), f"Unconsumed bytes: {ptr} vs {len(data)}"
    return limits, raw


def quantize_threshold(val: float) -> tuple[int, int]:
    """Match compact-core.js: (((f >>> 9) << 16) | u16()) << 10."""
    bits = struct.unpack(">I", struct.pack(">f", float(val)))[0]
    # Round nearest before truncating lower 10 bits
    q = (bits + (1 << 9)) >> 10
    if q < 0:
        q = 0
    hi = (q >> 16) & 0x3F  # 6 bits fit above 9-bit feature idx (bits 9..14, < 32768!)
    lo = q & 0xFFFF
    return hi, lo


def serialize_lgb_forest(booster: lgb.Booster, max_trees: int | None = None) -> bytes:
    """Serialize LightGBM binary booster to exact tiny.bin preorder format."""
    dump = booster.dump_model()
    trees = dump["tree_info"]
    if max_trees is not None:
        trees = trees[:max_trees]
    buf = bytearray()
    # Bias = 0.0 (LightGBM init_score is folded into tree leaves in dump_model)
    buf.extend(struct.pack("<f", 0.0))
    buf.extend(struct.pack("<H", len(trees)))

    def emit(node: dict) -> None:
        if "leaf_value" in node:
            lv = float(node["leaf_value"])
            q = int(round(lv * 4096.0 + 49152.0))
            q = max(32768, min(65535, q))
            buf.extend(struct.pack("<H", q))
            return
        feat = int(node["split_feature"])
        assert 0 <= feat < 512, f"Feature index {feat} out of 9-bit range"
        thr = float(node["threshold"])
        hi, lo = quantize_threshold(thr)
        f_word = (hi << 9) | feat
        assert f_word < 32768, f"Encoded feature word overflow: {f_word} for thr={thr}"
        buf.extend(struct.pack("<HH", f_word, lo))
        emit(node["left_child"])
        emit(node["right_child"])

    for t in trees:
        emit(t["tree_structure"])
    return bytes(buf)


def load_forest_bytes(blob: bytes) -> _Forest:
    ptr = 0
    bias = struct.unpack_from("<f", blob, ptr)[0]; ptr += 4
    count = struct.unpack_from("<H", blob, ptr)[0]; ptr += 2
    roots, feat, val, jump = [], [], [], []

    def unpack() -> int:
        nonlocal ptr
        idx = len(feat)
        f = struct.unpack_from("<H", blob, ptr)[0]; ptr += 2
        if f >= 32768:
            feat.append(-1)
            val.append((f - 49152) / 4096.0)
            jump.append(0)
        else:
            lo = struct.unpack_from("<H", blob, ptr)[0]; ptr += 2
            bits = (((f >> 9) << 16) | lo) << 10
            thr = struct.unpack(">f", struct.pack(">I", bits & 0xFFFFFFFF))[0]
            feat.append(f & 511)
            val.append(thr)
            jump.append(0)
            unpack()
            jump[idx] = unpack()
        return idx

    for _ in range(count):
        roots.append(unpack())
    return _Forest(bias, roots, feat, val, jump)


def norm_text(s: str) -> str:
    return " ".join(tokenize(s))


def label_blocks(blocks, ref: str, without_snippets: list[str]) -> tuple[np.ndarray, np.ndarray]:
    """Sequence-aligned block labeling using contiguous n-grams & hard negatives.

    Avoids unigram bag-of-words false positives (where nav/header words like
    'home', 'terms', 'sign', 'in' appear anywhere inside main_content).
    Returns (y, extra_weight).
    """
    ref_toks = tokenize(ref)
    ref_norm = " ".join(ref_toks)
    ref_lines = {norm_text(ln) for ln in ref.splitlines() if ln.strip()}
    ref_bigrams = {tuple(ref_toks[i : i + 2]) for i in range(max(0, len(ref_toks) - 1))}
    ref_trigrams = {tuple(ref_toks[i : i + 3]) for i in range(max(0, len(ref_toks) - 2))}
    without_norms = [norm_text(w) for w in (without_snippets or []) if len(norm_text(w)) >= 12]

    n = len(blocks)
    y = np.full((n,), -1, dtype=np.int8)
    extra_w = np.ones((n,), dtype=np.float32)

    context_pairs = ref_bigrams
    for i, b in enumerate(blocks):
        bt = (b.text or "").strip()
        ctx = b.context
        if not bt or ctx.is_hidden:
            y[i] = 0
            continue
        toks = tokenize(bt)
        if not toks:
            y[i] = 0
            continue
        b_norm = " ".join(toks)

        # Hard negative: matches annotated `without` boilerplate snippet
        if without_norms and any(
            (w in b_norm) or (len(b_norm) >= 12 and b_norm in w) for w in without_norms
        ):
            y[i] = 0
            extra_w[i] = 3.0
            continue

        in_chrome = ctx.in_nav or ctx.in_header or ctx.in_footer

        if len(toks) < 3:
            # Short fragments can be inline parts of a card, not standalone lines.
            prev = tokenize(blocks[i-1].text) if i else []
            nxt = tokenize(blocks[i+1].text) if i+1 < n else []
            linked = (prev and (prev[-1], toks[0]) in context_pairs) or (
                nxt and (toks[-1], nxt[0]) in context_pairs)
            y[i] = int(not in_chrome and (b_norm in ref_lines or
                       (bool(linked) and f' {b_norm} ' in f' {ref_norm} ')))
        elif len(toks) <= 4:
            y[i] = 1 if (b_norm in ref_norm and not (ctx.in_nav or ctx.in_footer)) else 0
        else:
            if b_norm in ref_norm:
                y[i] = 1
                continue
            # Contiguous trigram precision (or bigram precision if len == 4 handled above)
            tri = [tuple(toks[j : j + 3]) for j in range(len(toks) - 2)]
            tri_prec = sum(1 for g in tri if g in ref_trigrams) / len(tri) if tri else 0.0
            if tri_prec >= 0.55:
                y[i] = 1
            elif tri_prec <= 0.10:
                y[i] = 0
            else:
                y[i] = -1  # ambiguous middle band ignored in loss

            # Check bigram sanity if trigram matched zero on very short 5-word blocks
            if y[i] == 0 and len(toks) <= 6:
                bi = [tuple(toks[j : j + 2]) for j in range(len(toks) - 1)]
                bi_prec = sum(1 for g in bi if g in ref_bigrams) / len(bi) if bi else 0.0
                if bi_prec >= 0.75:
                    y[i] = -1
    return y, extra_w


def extract_page_matrix(fid: str, specialist=False, precise=False):
    gt_path = WCXB_DEV / "ground-truth" / f"{fid}.json"
    html_path = WCXB_DEV / "html" / f"{fid}.html.gz"
    if not gt_path.exists() or not html_path.exists():
        return None
    data = json.loads(gt_path.read_text(encoding="utf-8"))
    gt = data.get("ground_truth") or {}
    ref = (gt.get("main_content") or "").strip()
    if not ref:
        return None
    without_snippets = gt.get("without") or []
    pt_obj = (data.get("_internal") or {}).get("page_type", {})
    pt = pt_obj.get("primary", "article") if isinstance(pt_obj, dict) else str(pt_obj)
    if pt == "category":
        pt = "collection"

    if specialist and pt not in {'forum', 'collection', 'listing', 'product', 'service'}:
        return None
    html = gzip.decompress(html_path.read_bytes()).decode("utf-8", errors="replace")
    root = parse_html(trim_page(html))
    blocks = extract_blocks(root)
    if not blocks:
        return None
    url = data.get("url")
    meta = extract_metadata(root)
    source = url or getattr(meta, 'canonical_url', None)
    if precise and not urlsplit(source or '').hostname:
        return None
    pctx = build_page_context(root, blocks, meta, url)
    bi = extract_body_features(root, blocks, meta, url, page_ctx=pctx)
    g = geometry(blocks)
    win = build_body_window_features(bi.block_features, bi.page_features)
    feats = augment(win, g).astype(np.float32)

    feats = card_features(feats, blocks, specialist)
    y, extra_w = label_blocks(blocks, ref, without_snippets)
    return feats, np.asarray(g, dtype=np.float32), y, extra_w, pt, blocks, source


def grouped_folds(urls):
    from sklearn.model_selection import GroupKFold
    # Multi-label public suffixes audited on this frozen train sample only.
    # Re-audit before extending to another corpus (not a general PSL parser).
    suffixes = {'co.uk', 'com.au'}
    groups = []
    for url in urls:
        host = urlsplit(url).hostname
        labels = host.rstrip('.').split('.')
        depth = 3 if '.'.join(labels[-2:]) in suffixes else 2
        groups.append('.'.join(labels[-depth:]))
    groups = np.asarray(groups)
    folds = np.full(len(groups), -1)
    for k, (fit, held) in enumerate(GroupKFold(3).split(groups, groups=groups)):
        assert not set(groups[fit]).intersection(groups[held])
        folds[held] = k
    assert np.all(folds >= 0)
    print('OOF registrable domains:', len(set(groups)), 'fold sizes:', np.bincount(folds))
    return folds


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=OUT_BIN,
                        help='Default destination reproduces v10c; tiny-v10e-mc.bin selects grouped precision training; other outputs train v10d.')
    dest = parser.parse_args().out
    specialist = dest.resolve() != OUT_BIN.resolve()
    balanced = "v10f" in dest.name.lower()
    precise = dest.name == "tiny-v10e-mc.bin" or balanced
    t0 = time.time()
    split = json.loads(SPLIT_PATH.read_text(encoding="utf-8"))
    train_ids = split["train_fold_ids"]
    print(f"Extracting features for {len(train_ids)} train_fold pages...")

    pages, urls = [], []
    skipped = 0
    printed_sample = False
    for idx, fid in enumerate(train_ids, 1):
        res = extract_page_matrix(fid, specialist, precise)
        if res is None:
            skipped += 1
            continue
        feats, g, y, extra_w, pt, blocks, url = res
        urls.append(url)
        if not printed_sample and pt != "article":
            pos_ex = [(blocks[i].tag, blocks[i].text[:70].replace("\n", " ")) for i in range(len(blocks)) if y[i] == 1][:5]
            neg_ex = [(blocks[i].tag, blocks[i].text[:70].replace("\n", " ")) for i in range(len(blocks)) if y[i] == 0 and blocks[i].text.strip()][:5]
            print(f"Label sanity check — first non-article page {fid} ({pt}):")
            print("  POS:", pos_ex)
            print("  NEG:", neg_ex)
            printed_sample = True
        if balanced:
            extra_w[extra_w > 1] = 4.0
        elif precise:
            extra_w[extra_w > 1] *= 2
        pages.append((fid, feats, g, y, extra_w, pt))
        if idx % 200 == 0:
            print(f"  processed {idx}/{len(train_ids)} ({time.time()-t0:.1f}s)")

    print(f"Extracted {len(pages)} pages (skipped {skipped}) in {time.time()-t0:.1f}s")

    # Mild page-type balancing so minority types get signal without hurting article precision
    type_counts = Counter(p[5] for p in pages)
    print("Train page counts:", dict(sorted(type_counts.items())))
    target_mean = sum(type_counts.values()) / len(type_counts)
    type_weights = {
        pt: float(np.clip((target_mean / cnt) ** 0.5, 0.75, 2.0))
        for pt, cnt in type_counts.items()
    }
    if not specialist:
        type_weights["article"] = max(1.0, type_weights.get("article", 1.0))
    print("Type sample weights:", {k: round(v, 3) for k, v in sorted(type_weights.items())})

    X_list, y_list, w_list, page_idx_list, is_art_list = [], [], [], [], []
    for pi, (_fid, feats, _g, y, extra_w, pt) in enumerate(pages):
        mask = y >= 0
        if not np.any(mask):
            continue
        X_list.append(feats[mask])
        y_list.append(y[mask].astype(np.float32))
        tw = type_weights[pt]
        pw = tw / max(1.0, (int(np.sum(mask)) / 200.0) ** 0.5)
        w_list.append((extra_w[mask] * pw).astype(np.float32))
        page_idx_list.append(np.full((int(np.sum(mask)),), pi, dtype=np.int32))
        is_art_list.append(np.full((int(np.sum(mask)),), pt == "article", dtype=bool))

    X = np.vstack(X_list)
    y = np.concatenate(y_list)
    w = np.concatenate(w_list)
    pidx = np.concatenate(page_idx_list)
    is_art = np.concatenate(is_art_list)
    print(f"Training matrix: X={X.shape}, pos_rate={float(y.mean()):.3f}")

    # 3-fold OOF cross-fitting inside train_fold for clean `edge` span features
    rng = np.random.default_rng(20261222)
    fold_of_page = grouped_folds(urls) if precise else rng.integers(0, 3, size=len(pages))
    oof_probs: list[np.ndarray | None] = [None] * len(pages)

    body_params = {
        "objective": "binary",
        "metric": "binary_logloss",
        "learning_rate": 0.08,
        "num_leaves": 31,
        "max_depth": 10,
        "min_child_samples": 40,
        "subsample": 0.85,
        "subsample_freq": 1,
        "colsample_bytree": 0.7,
        "reg_alpha": 0.5,
        "reg_lambda": 2.0,
        "n_jobs": 4, "deterministic": True, "force_col_wise": True,
        "seed": 20261222,
        "verbose": -1,
    }

    print("Cross-fitting 3-fold OOF body predictions for `edge` span training...")
    for f in range(3):
        tr_mask = fold_of_page[pidx] != f
        ds_tr = lgb.Dataset(X[tr_mask], label=y[tr_mask], weight=w[tr_mask])
        m_fold = lgb.train(body_params, ds_tr, num_boost_round=145)
        for pi, (_fid, feats, _g, _y, _wc, _pt) in enumerate(pages):
            if fold_of_page[pi] == f:
                oof_probs[pi] = m_fold.predict(feats, num_threads=1).astype(np.float32)

    print("Training final `body` forest (145 trees, <=31 leaves)...")
    ds_body = lgb.Dataset(X, label=y, weight=w)
    body_model = lgb.train(body_params, ds_body, num_boost_round=145)

    # Build `edge` dataset using OOF base probabilities + calibrate `body_block` threshold on OOF
    eX_list, ey_list, ew_list, oof_flat_list = [], [], [], []
    for pi, (_fid, _feats, g, py, extra_w, pt) in enumerate(pages):
        base_p = oof_probs[pi]
        if base_p is None:
            continue
        sf = span_features(base_p, g)
        mask = py >= 0
        if not np.any(mask):
            continue
        oof_flat_list.append(base_p[mask])
        eX_list.append(sf[mask])
        ey_list.append(py[mask].astype(np.float32))
        tw = type_weights[pt]
        pw = tw / max(1.0, (int(np.sum(mask)) / 200.0) ** 0.5)
        ew_list.append((extra_w[mask] * pw).astype(np.float32))

    oof_flat = np.concatenate(oof_flat_list)
    print("OOF body_block threshold sweep (train_fold ONLY):")
    chosen_cut = 0.50
    best_score = -1.0
    cuts = range(45, 76) if balanced else (range(45, 96) if precise else (45, 50, 55, 60))
    for cut in cuts:
        thr = cut / 100
        pred = oof_flat >= thr
        tp = float(np.sum(pred & (y == 1)))
        fp = float(np.sum(pred & (y == 0)))
        fn = float(np.sum((~pred) & (y == 1)))
        p = tp / (tp + fp) if (tp + fp) else 0.0
        r = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = 2 * p * r / (p + r) if (p + r) else 0.0
        art_pred = pred[is_art]
        art_y = y[is_art]
        atp = float(np.sum(art_pred & (art_y == 1)))
        afp = float(np.sum(art_pred & (art_y == 0)))
        art_p = atp / (atp + afp) if (atp + afp) else 0.0
        print(f"  thr={thr:.2f}  overall P={p:.3f} R={r:.3f} F1={f1:.3f}" + ("" if specialist else f" | article P={art_p:.3f}"))
        if balanced:
            if p < 0.72:
                continue
            score = f1
        elif precise:
            if p < 0.78:
                continue
            score = 1.49 * tp / max(1, 1.49 * tp + fp + 0.49 * fn)
        else:
            score = f1
        if (specialist or art_p >= 0.90) and score > best_score:
            best_score = score
            chosen_cut = thr
    if precise and best_score < 0:
        raise ValueError('No grouped OOF cut meets precision floor')
    if best_score < 0:
        chosen_cut = 0.60
    print(f"Selected body_block threshold from train_fold OOF: {chosen_cut:.2f}")

    eX = np.vstack(eX_list)
    ey = np.concatenate(ey_list)
    ew = np.concatenate(ew_list)
    print(f"Training `edge` forest on {eX.shape} (28 trees, depth 6)...")
    edge_params = {
        "objective": "binary",
        "metric": "binary_logloss",
        "learning_rate": 0.1,
        "num_leaves": 15,
        "max_depth": 6,
        "min_child_samples": 60,
        "subsample": 0.85,
        "subsample_freq": 1,
        "colsample_bytree": 0.8,
        "reg_lambda": 2.0,
        "n_jobs": 4, "deterministic": True, "force_col_wise": True,
        "seed": 20261223,
        "verbose": -1,
    }
    edge_model = lgb.train(edge_params, lgb.Dataset(eX, label=ey, weight=ew), num_boost_round=28)

    # Pack into exact tiny.bin format
    limits, raw = parse_raw_forests(SRC_BIN.read_bytes())
    limits["body_block"] = float(chosen_cut)
    raw["body"] = serialize_lgb_forest(body_model)
    raw["edge"] = serialize_lgb_forest(edge_model)

    out = bytearray()
    for k in ["is_article", "body_block", "date_missing", "author"]:
        out.extend(struct.pack("<f", limits[k]))
    for name in FOREST_ORDER:
        out.extend(raw[name])

    dest.parent.mkdir(parents=True, exist_ok=True)
    out.extend(b'V10E' if precise else b'V10D' if specialist else b'V10C')  # explicit MC-only marker; article always dispatches to stock

    # Quick quantization sanity check
    q_body = load_forest_bytes(raw["body"])
    q_edge = load_forest_bytes(raw["edge"])
    sample_x = X[:200]
    p_orig = body_model.predict(sample_x)
    p_quant = q_body.predict(sample_x)
    max_diff = float(np.max(np.abs(p_orig - p_quant)))
    print(f"Packed {dest} ({len(out)} bytes; body={len(raw['body'])} B, edge={len(raw['edge'])} B)")
    print(f"Quantization parity check (200 rows): max |p_lgb - p_quant| = {max_diff:.6f}")
    assert max_diff < 0.05, f"Quantization drift too large: {max_diff}"
    assert np.all(np.isfinite(q_edge.predict(eX[:200])))
    if specialist and dest.exists():
        print(f"Identical to existing candidate: {dest.read_bytes() == out}")
    dest.write_bytes(bytes(out))
    print(f"Done in {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
