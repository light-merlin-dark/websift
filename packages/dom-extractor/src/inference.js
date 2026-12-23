export function buildBodyWindowFeatures(bf, length, dim, pf, pfDim) {
  const outDim = 6 * dim + pfDim;
  if (length === 0) return new Float32Array(0);
  const cs = new Float64Array((length + 1) * dim);
  for (let i = 0; i < length; i += 1) {
    const prevOff = i * dim;
    const curOff = (i + 1) * dim;
    for (let d = 0; d < dim; d += 1) cs[curOff + d] = cs[prevOff + d] + bf[prevOff + d];
  }
  const out = new Float32Array(length * outDim);
  for (let i = 0; i < length; i += 1) {
    const oOff = i * outDim;
    const bOff = i * dim;
    // bf
    for (let d = 0; d < dim; d += 1) out[oOff + d] = bf[bOff + d];
    // prev1
    if (i > 0) {
      const pOff = (i - 1) * dim;
      for (let d = 0; d < dim; d += 1) out[oOff + dim + d] = bf[pOff + d];
    }
    // next1
    if (i + 1 < length) {
      const nOff = (i + 1) * dim;
      for (let d = 0; d < dim; d += 1) out[oOff + 2 * dim + d] = bf[nOff + d];
    }
    // m5, m15, m31
    const wins = [2, 7, 15];
    for (let wi = 0; wi < 3; wi += 1) {
      const rad = wins[wi];
      const lo = Math.max(0, i - rad);
      const hi = Math.min(length, i + rad + 1);
      const cnt = hi - lo;
      const loOff = lo * dim;
      const hiOff = hi * dim;
      const dstOff = oOff + (3 + wi) * dim;
      for (let d = 0; d < dim; d += 1) out[dstOff + d] = (cs[hiOff + d] - cs[loOff + d]) / cnt;
    }
    // pf
    const pfDst = oOff + 6 * dim;
    for (let d = 0; d < pfDim; d += 1) out[pfDst + d] = pf[d];
  }
  return out;
}

export function buildCandidateRelFeatures(xFlat, rows, dim) {
  const outDim = dim * 3 + 2;
  if (rows === 0) return new Float32Array(0);
  const mean = new Float64Array(dim);
  const mx = new Float32Array(dim).fill(-Infinity);
  for (let r = 0; r < rows; r += 1) {
    const off = r * dim;
    for (let d = 0; d < dim; d += 1) {
      const v = xFlat[off + d];
      mean[d] += v;
      if (v > mx[d]) mx[d] = v;
    }
  }
  for (let d = 0; d < dim; d += 1) mean[d] /= rows;
  const out = new Float32Array(rows * outDim);
  const isOnly = rows === 1 ? 1.0 : 0.0;
  for (let r = 0; r < rows; r += 1) {
    const off = r * dim;
    const oOff = r * outDim;
    for (let d = 0; d < dim; d += 1) {
      const v = xFlat[off + d];
      out[oOff + d] = v;
      out[oOff + dim + d] = v - mean[d];
      out[oOff + 2 * dim + d] = v - mx[d];
    }
    out[oOff + 3 * dim] = rows;
    out[oOff + 3 * dim + 1] = isOnly;
  }
  return out;
}

export function buildAuthorPass2Features(s2Flat, rows, dim, candBlockIndices, p1) {
  const outDim = dim + 10;
  if (rows === 0) return new Float32Array(0);
  let maxP1 = -Infinity;
  let maxVisHuman = 0;
  let nGe50 = 0;
  const sorted = Array.from(p1).sort((a, b) => a - b);
  const secondP1 = rows >= 2 ? sorted[rows - 2] : 0;
  for (let i = 0; i < rows; i += 1) {
    const p = p1[i];
    if (p > maxP1) maxP1 = p;
    if (p >= 0.5) nGe50 += 1;
    if (s2Flat[i * dim + 0] > 0.5 && s2Flat[i * dim + 52] < 0.5 && p > maxVisHuman) {
      maxVisHuman = p;
    }
  }
  const blkSets = candBlockIndices.map((arr) => new Set(arr));
  const out = new Float32Array(rows * outDim);
  for (let i = 0; i < rows; i += 1) {
    const sOff = i * dim;
    const oOff = i * outDim;
    for (let d = 0; d < dim; d += 1) out[oOff + d] = s2Flat[sOff + d];
    const pi = p1[i];
    let sameMax = 0;
    let nearMax = 0;
    let rankCnt = 0;
    const biArr = candBlockIndices[i];
    for (let j = 0; j < rows; j += 1) {
      if (p1[j] > pi) rankCnt += 1;
      if (j === i) continue;
      const bjArr = candBlockIndices[j];
      if (biArr.length > 0 && bjArr.length > 0) {
        let shares = false;
        let minDist = Infinity;
        for (let a = 0; a < biArr.length; a += 1) {
          if (blkSets[j].has(biArr[a])) shares = true;
          for (let b = 0; b < bjArr.length; b += 1) {
            const dist = Math.abs(biArr[a] - bjArr[b]);
            if (dist < minDist) minDist = dist;
          }
        }
        if (shares && p1[j] > sameMax) sameMax = p1[j];
        if (minDist <= 2 && p1[j] > nearMax) nearMax = p1[j];
      }
    }
    out[oOff + dim + 0] = pi;
    out[oOff + dim + 1] = maxP1;
    out[oOff + dim + 2] = pi - maxP1;
    out[oOff + dim + 3] = pi >= maxP1 - 1e-6 ? 1 : 0;
    out[oOff + dim + 4] = pi - secondP1;
    out[oOff + dim + 5] = maxVisHuman;
    out[oOff + dim + 6] = nGe50;
    out[oOff + dim + 7] = sameMax;
    out[oOff + dim + 8] = nearMax;
    out[oOff + dim + 9] = rankCnt / Math.max(1, rows - 1);
  }
  return out;
}
