// Store the HTML5 names grouped by replacement, then build a sparse trie.
// Keep entities' tokenizer, legacy attribute semantics and numeric decoder.
import { execFileSync } from "node:child_process";
import { brotliCompressSync, deflateSync } from "node:zlib";
import assert from "node:assert/strict";

function restore(text) {
  const root = {};
  let point = 0;
  for (const record of text.split("\0")) {
    const [prefix] = /^(?:=..|\d*)/.exec(record);
    const value =
      prefix[0] === "="
        ? prefix.slice(1)
        : String.fromCodePoint((point += Number(prefix) || 1));
    const keys = record.slice(prefix.length).split(" ");
    for (const key of keys) {
      let node = root;
      for (const c of key) node = node[c] ??= {};
      node.val = value;
    }
  }
  const tree = [];
  function visit(n) {
    const value = n.val || "";
    const keys = Object.keys(n)
      .filter((k) => k !== "val")
      .sort();
    const at = tree.length;
    tree.push(
      ((value.length ? value.length + 1 : 0) << 14) | (keys.length << 7),
    );
    for (let i = 0; i < value.length; i++) tree.push(value.charCodeAt(i));
    for (let i = 0; i < keys.length; i += 2) {
      tree.push(keys[i].charCodeAt(0) | (keys[i + 1]?.charCodeAt(0) << 8));
    }
    const pointers = tree.length;
    tree.length += keys.length;
    keys.forEach((key, i) => (tree[pointers + i] = visit(n[key])));
    return at;
  }
  visit(root);
  if (tree.length >= 65536) throw RangeError("Entity trie exceeds Uint16 range");
  return Uint16Array.from(tree);
}

export async function generate(browser, decodeModuleUrl) {
  const { decodeHTMLStrict, decodeHTML, EntityDecoder, DecodingMode } =
    await import(decodeModuleUrl);
  const html5 = JSON.parse(
    execFileSync("python3", [
      "-c",
      "import json,html.entities;print(json.dumps(html.entities.html5))",
    ]),
  );
  const groups = new Map();
  for (const [name, value] of Object.entries(html5).sort()) {
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(name);
  }
  // Sort by code point so adjacent replacements need no payload. Entity
  // names start with a letter. Two-code-point expansions use a literal pair.
  let previous = 0;
  const text = [...groups]
    .sort(([a], [b]) => a.codePointAt(0) - b.codePointAt(0))
    .map(([value, names]) => {
      const point = value.codePointAt(0);
      let prefix = "=" + value;
      if (String.fromCodePoint(point) === value) {
        prefix = point === previous + 1 ? "" : String(point - previous);
        previous = point;
      }
      return prefix + names.join(" ");
    })
    .join("\0");
  const tree = restore(text);
  for (const [name, value] of Object.entries(html5)) {
    let s = "";
    const decoder = new EntityDecoder(
      tree,
      (c) => (s += String.fromCodePoint(c)),
    );
    decoder.startEntity(DecodingMode.Legacy);
    if (decoder.write(name, 0) < 0) decoder.end();
    assert.equal(s, value, name);
    assert.equal(
      (name.endsWith(";") ? decodeHTMLStrict : decodeHTML)("&" + name),
      value,
      name,
    );
  }
  const packed = (
    browser
      ? deflateSync(Buffer.from(text), { level: 9 })
      : brotliCompressSync(Buffer.from(text))
  ).toString("base64");
  return {
    contents:
      (browser
        ? `const stream=new Response(Uint8Array.from(atob("${packed}"),c=>c.charCodeAt(0))).body.pipeThrough(new DecompressionStream("deflate"));
const text=await new Response(stream).text();`
        : `import {brotliDecompressSync} from "node:zlib";
const text=brotliDecompressSync(Buffer.from("${packed}","base64")).toString();`) +
      `\nexport const htmlDecodeTree=(${restore.toString()})(text);`,
  };
}
