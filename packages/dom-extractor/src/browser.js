import { extractWithBundle } from "./engine.js";
import { getLimits, initWeights } from "./compact-browser.js";

export const modelVersion = __WEBXTRACT_VERSION__;
const MAX_INPUT_BYTES = 10 * 1024 * 1024;
const enc = new TextEncoder();

let readyPromise = null;

export function init(weightsUrl = "./tiny.bin") {
  if (!readyPromise) {
    readyPromise = fetch(weightsUrl)
      .then((res) => {
        if (!res.ok) throw Error(`Failed to load weights (${res.status})`);
        return res.arrayBuffer();
      })
      .then((buf) => initWeights(new Uint8Array(buf)));
  }
  return readyPromise;
}

export async function extract(html, options = {}) {
  await init(options.weightsUrl);
  if (typeof html !== "string" || !html.trim()) {
    throw Error("HTML input is empty");
  }
  if (enc.encode(html).length > MAX_INPUT_BYTES) {
    throw Error("HTML exceeds the 10 MB limit");
  }
  if (!/<[a-zA-Z][^>]*>/u.test(html)) {
    throw Error("HTML has no usable DOM elements");
  }
  return {
    modelVersion,
    ...extractWithBundle(html, getLimits(), {
      url: options?.url ?? null,
      mode: options?.mode ?? "article",
      format: options?.format ?? "text",
      trace: Boolean(options?.trace),
      frontmatter: Boolean(options?.frontmatter),
    }),
  };
}
