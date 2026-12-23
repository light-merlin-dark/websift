// Use paragraph evidence on both sides of a block, plus its DOM containers.
// A high score means inside the article span. Internal navigation, ads and
// bylines are still filtered by the paragraph classifier.
export function spanFeatures(p, g) {
  const n = p.length,
    out = new Float32Array(n * 45),
    c = new Float64Array(n + 1);
  let hi = 0,
    lo = 0;
  for (let i = 0; i < n; i++) {
    const j = n - 1 - i;
    out[45 * i] = p[i];
    out[45 * i + 1] = i / n;
    out[45 * i + 2] = hi = Math.max(hi, p[i]);
    out[45 * j + 3] = lo = Math.max(lo, p[j]);
    out.set(g[i], 45 * i + 16);
  }
  for (let mode = 0; mode < 2; mode++) {
    for (let i = 0; i < n; i++)
      c[i + 1] = c[i] + (mode ? +(p[i] >= 0.75) : p[i]);
    for (let i = 0; i < n; i++) {
      let j = 45 * i + 4 + mode * 6;
      for (let k = 4; k <= 16; k *= 4) {
        const a = Math.max(i - k, 0),
          b = Math.min(n, i + k + 1);
        out[j++] = (c[i] - c[a]) / Math.max(1, i - a);
        out[j++] = (c[b] - c[i + 1]) / Math.max(1, b - i - 1);
      }
      out[j++] = c[i] / Math.max(c[n], 0.001);
      out[j] = (c[n] - c[i + 1]) / Math.max(c[n], 0.001);
    }
  }
  return out;
}
