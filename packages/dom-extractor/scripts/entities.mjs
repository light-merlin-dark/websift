// Lossless transport for the binary trie shipped by entities 7.0.1.
// Group headers, values, character runs and branch offsets. Sibling offsets
// are usually close, so store their differences. Keep the decoder unchanged.
import { brotliCompressSync, deflateSync } from "node:zlib";
import assert from "node:assert/strict";

export function packTree(tree) {
  if (tree.length >= 32768) throw Error("Entity offsets exceed the signed range");
  const headers = [], values = [], chars = [], offsets = [];
  for (let i = 0; i < tree.length;) {
    const start = i, header = tree[i++];
    const width = header >>> 14, count = (header >>> 7) & 63;
    const jump = header & 127;
    if (width === 1) {
      headers.push(header & 0xe000);
      values.push(header & 0x1fff);
      continue;
    }
    headers.push(header);
    if (width === 0 && (header & 8192)) {
      for (let j = 0; j < (count >> 1); j++) chars.push(tree[i++]);
      continue;
    }
    for (let j = 1; j < width; j++) values.push(tree[i++]);
    if (!jump) for (let j = 0; j < count; j += 2) chars.push(tree[i++]);
    let previous = i + count;
    for (let j = 0; j < count; j++) {
      // Dense jump tables reserve zero for an empty slot.
      const ptr = tree[i++] - (jump ? 1 : 0);
      offsets.push(ptr < 0 ? 32768 : ptr - previous);
      if (ptr >= start) previous = ptr;
    }
  }
  const packed = Uint16Array.from([
    tree.length, headers.length, values.length, chars.length,
    ...headers, ...values, ...chars, ...offsets,
  ]);
  assert.deepEqual(restoreTree(packed), tree);
  return packed;
}

// This standalone function also runs once at module initialization.
export function restoreTree(data) {
  const tree = new Uint16Array(data[0]);
  let i = 0, value = 4 + data[1], chars = value + data[2], offset = chars + data[3];
  for (let k = 4; k < 4 + data[1]; k++) {
    const start = i, header = data[k], width = header >>> 14;
    const count = (header >>> 7) & 63, jump = header & 127;
    if (width === 1) {
      tree[i++] = header | data[value++];
      continue;
    }
    tree[i++] = header;
    if (width === 0 && (header & 8192)) {
      for (let j = 0; j < (count >> 1); j++) tree[i++] = data[chars++];
      continue;
    }
    for (let j = 1; j < width; j++) tree[i++] = data[value++];
    if (!jump) for (let j = 0; j < count; j += 2) tree[i++] = data[chars++];
    let previous = i + count;
    for (let j = 0; j < count; j++) {
      const delta = data[offset++];
      const ptr = delta === 32768 ? -1 : (previous + delta) & 65535;
      tree[i++] = ptr + (jump ? 1 : 0);
      if (ptr >= start) previous = ptr;
    }
  }
  return tree;
}

export function generate(tree, browser) {
  const packed = packTree(tree);
  if (browser) {
    const encoded = deflateSync(packed, { level: 9 }).toString("base64");
    return { contents: `
      const data = Uint8Array.from(atob("${encoded}"), c => c.charCodeAt(0));
      const stream = new Response(data).body.pipeThrough(new DecompressionStream("deflate"));
      export const htmlDecodeTree = (${restoreTree.toString()})(
        new Uint16Array(await new Response(stream).arrayBuffer())
      );
    ` };
  }
  const encoded = brotliCompressSync(packed).toString("base64");
  return { contents: `
    import { brotliDecompressSync } from "node:zlib";
    const raw = brotliDecompressSync(Buffer.from("${encoded}", "base64"));
    export const htmlDecodeTree = (${restoreTree.toString()})(
      new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2)
    );
  ` };
}
