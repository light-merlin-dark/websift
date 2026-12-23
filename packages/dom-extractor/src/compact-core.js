import { spanFeatures } from "./boundary.js";
import { augment, geometry } from "./geometry.js";
import {
  buildAuthorPass2Features as pass2,
  buildCandidateRelFeatures as rel,
  buildBodyWindowFeatures as win,
} from "./inference.js";

export function parseWeights(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scratch = new DataView(new ArrayBuffer(4));
  let ptr = 0;
  function u16() {
    ptr += 2;
    return view.getUint16(ptr - 2, true);
  }
  function f32() {
    ptr += 4;
    return view.getFloat32(ptr - 4, true);
  }
  // Flatten each forest once. A left child follows its parent in preorder.
  // Right jumps and feature offsets fit into 16 bits for this checkpoint.
  function model() {
    const bias = f32(),
      count = u16(),
      roots = new Uint16Array(count);
    const feature = [],
      value = [],
      jump = [];
    function unpack() {
      const i = feature.length,
        f = u16();
      if (f >= 32768) {
        feature.push(-1);
        value.push((f - 49152) / 4096);
        jump.push(0);
      } else {
        scratch.setUint32(0, (((f >>> 9) << 16) | u16()) << 10);
        feature.push(f & 511);
        value.push(scratch.getFloat32(0));
        jump.push(0);
        unpack();
        jump[i] = unpack();
      }
      return i;
    }
    for (let i = 0; i < count; i++) roots[i] = unpack();
    const ix = Int16Array.from(feature),
      threshold = Float32Array.from(value),
      right = Uint16Array.from(jump);
    return (x, n) => {
      const out = new Float32Array(n),
        stride = x.length / n;
      for (let i = 0; i < n; i++) {
        let s = bias,
          base = i * stride;
        for (let k = 0; k < count; k++) {
          let t = roots[k];
          while (ix[t] >= 0)
            t = x[base + ix[t]] <= threshold[t] ? t + 1 : right[t];
          s += threshold[t];
        }
        out[i] = 1 / (1 + Math.exp(-s));
      }
      return out;
    };
  }
  const limits = {
    is_article: f32(),
    body_block: f32(),
    date_missing: f32(),
    author: f32(),
  };
  const article = model(),
    title = model(),
    date = model(),
    body = model(),
    author = model(),
    author2 = model(),
    presence = model(),
    edge = model(),
    table = model(),
    brief = model();
  const marker = ptr + 4 === bytes.length && view.getUint32(ptr);
  const precise = marker === 0x56313045;
  const specialist = precise || marker === 0x56313044;
  const mc = specialist || marker === 0x56313043;
  if (mc) ptr += 4;
  if (ptr !== bytes.length) throw Error("Invalid tiny checkpoint");
  function runBodyHybrid(b, x, _, p, n, blocks) {
    const g = geometry(blocks),
      features = augment(win(x, n, 69, p, 24), g),
      base = body(mc ? cardFeatures(features, blocks, specialist) : features, n),
      span = edge(spanFeatures(base, g), n),
      blockProbs = base.slice();
    // Estimate length before correction. A word count alone understates
    // length for languages that do not use spaces between words.
    let words = 0, chars = 0;
    for (let i = 0; i < n; i++) {
      if (base[i] < limits.body_block) continue;
      words += blocks[i].wordCount;
      chars += blocks[i].text.length;
    }
    const useBrief = words <= 420 && chars <= 2400;
    const row = new Float32Array(469);
    for (let i = 0; i < n; i++) {
      const v = blocks[i], isTable = v.tag === "table";
      if (isTable ? v.isHidden || v.wordCount < 12 ||
          v.linkWordCount > v.wordCount * 0.2 || span[i] < 0.65 : !useBrief) continue;
      row[0] = base[i];
      row[1] = span[i];
      row.set(features.subarray(467 * i, 467 * (i + 1)), 2);
      if (isTable) {
        const score = table(row, 1)[0];
        if (score >= 0.85) blockProbs[i] = Math.max(base[i], score);
      } else {
        blockProbs[i] = 0.65 * base[i] + 0.35 * brief(row, 1)[0];
        // The specialist already consumed the span score. Disable its
        // independent cutoffs when selecting these short-story blocks.
        span[i] = 0.5;
      }
    }
    return {
      base,
      blockProbs,
      span,
      isArticleProb: n ? article(p, 1)[0] : 0,
    };
  }
  function runRanker(b, g, s, x, _, n) {
    return title(rel(x, n, 44), n);
  }
  function runDateHybrid(b, x, _, n) {
    const a = new Float32Array(n + 1);
    a.set(date(rel(x, n, 52), n));
    a[n] = 1 - Math.max(...a);
    return a;
  }

  function runAuthorHybrid(b, x, t, c, i, n) {
    const p = author(rel(x, n, 80), n);
    const scores = author2(pass2(x, n, 80, i, p), n);
    // The presence model sees the strongest candidate and pooled evidence
    // across all candidates, including those below the output threshold.
    const z = new Float32Array(166);
    if (n) {
      let top = 0,
        second = 0;
      for (let k = 0; k < n; k++) {
        if (p[k] > p[top]) {
          second = p[top];
          top = k;
        } else if (k !== top) second = Math.max(second, p[k]);
        for (let j = 0; j < 80; j++)
          z[80 + j] = k ? Math.max(z[80 + j], x[k * 80 + j]) : x[j];
        z[164] += +(p[k] >= 0.5);
        z[165] += p[k] / n;
      }
      z.set(x.subarray(top * 80, top * 80 + 80));
      z.set([p[top], second, p[top] - second, n], 160);
    }
    for (let k = 0; k < n; k++) scores[k] = scores[k] * 0.55 + p[k] * 0.45;
    return { scores, present: presence(z, 1)[0] };
  }
  return { mc, specialist, precise, pageScore: article, limits, runBodyHybrid, runRanker, runDateHybrid, runAuthorHybrid };
}

// Keep stock table/brief rows at 467. Training appends these six columns only to body.
function cardFeatures(x, blocks, specialist) {
  const stride = specialist ? 475 : 473, cache = new Map();
  const counts = new Map(), out = new Float32Array(stride * blocks.length);
  for (const b of blocks) counts.set(b.text, (counts.get(b.text) || 0) + 1);
  blocks.forEach((b, i) => {
    let same = 0, heads = 0, items = 0;
    for (let j = Math.max(0, i - 8); j < Math.min(blocks.length, i + 9); j++) {
      const t = blocks[j].tag;
      same += +(t === b.tag);
      heads += +/^h[234]$/.test(t);
      items += +(t === "li");
    }
    out.set(x.subarray(i * 467, i * 467 + 467), i * stride);
    out.set([same, counts.get(b.text), +/[$€£¥₹]/.test(b.text), +/[0-9]/.test(b.text), heads, items], i * stride + 467);
    if (!specialist) return;
    let peers = 0, related = 0, node = b.element;
    for (let k = 0; k < 6 && node.parent && !/^(body|html|main)$/.test(node.tag); k++, node = node.parent) {
      const {parent, tag, attrs} = node;
      let freq = cache.get(parent);
      if (!freq) {
        cache.set(parent, freq = new Map());
        for (const c of parent.children) if (c.tag) freq.set(c.tag, (freq.get(c.tag) || 0) + 1);
      }
      if (/^(li|div|article|section|tr)$/.test(tag)) peers = Math.max(peers, freq.get(tag) || 0);
      if (/related|recommend|cross.sell|similar.items|sponsored|promo.banner/i.test([attrs.id, attrs.class, attrs['aria-label']].join(' '))) related = 1;
    }
    out[i * stride + 473] = peers;
    out[i * stride + 474] = related;
  });
  return out;
}
