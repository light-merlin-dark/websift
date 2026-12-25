import { extractWithBundle } from "./engine.js";
import { limits } from "./compact.js";
import { parseWeights } from "./compact-core.js";

export const modelVersion = __WEBXTRACT_VERSION__;
const MAX_INPUT_BYTES = 10 * 1024 * 1024;

export class ExtractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ExtractError";
    this.code = code;
  }
}

function validateHtml(html) {
  if (typeof html !== "string") {
    throw new ExtractError("invalidInput", "html must be a string");
  }
  if (!html.trim()) {
    throw new ExtractError("emptyInput", "html is empty");
  }
  if (Buffer.byteLength(html, "utf8") > MAX_INPUT_BYTES) {
    throw new ExtractError("inputTooLarge", "html exceeds the 10 MB limit");
  }
  if (!/<[a-zA-Z][^>]*>/u.test(html)) {
    throw new ExtractError("parseError", "HTML has no usable DOM elements");
  }
}

function parseOpts(options = {}) {
  const url = options?.url ?? null;
  if (url !== null && typeof url !== "string") {
    throw new TypeError("url must be a string or null");
  }
  const mode = options?.mode ?? "article";
  if (mode !== "article" && mode !== "main_content") {
    throw new ExtractError("invalidInput", `invalid mode: ${mode}`);
  }
  const format = options?.format ?? "text";
  if (format !== "text" && format !== "markdown") {
    throw new ExtractError("invalidInput", `invalid format: ${format}`);
  }
  return { url, mode, format, trace: Boolean(options?.trace), frontmatter: Boolean(options?.frontmatter) };
}

export async function extract(html, options = {}) {
  validateHtml(html);
  const opts = parseOpts(options);
  return {
    modelVersion,
    ...extractWithBundle(html, limits, opts),
  };
}

const runtimeCache = new WeakMap();
export function extractWithWeights(html, weightBytes, options = {}) {
  validateHtml(html);
  const opts = parseOpts(options);
  let rt = runtimeCache.get(weightBytes);
  if (!rt) {
    rt = parseWeights(weightBytes);
    runtimeCache.set(weightBytes, rt);
  }
  if (rt.mc && opts.mode === "article")
    return { modelVersion, ...extractWithBundle(html, limits, opts) };
  return {
    modelVersion: "custom",
    ...extractWithBundle(html, rt.limits, { ...opts, runtime: rt, stock: limits }),
  };
}

export async function extractMany(htmls, options = {}) {
  if (!Array.isArray(htmls)) {
    throw new ExtractError("invalidInput", "htmls must be an array of strings");
  }
  const results = [];
  for (const html of htmls) {
    try {
      const { modelVersion: _, ...result } = await extract(html, options);
      results.push({ status: "ok", result });
    } catch (error) {
      results.push({
        status: "error",
        error: {
          code: error instanceof ExtractError ? error.code : "internalError",
          message: error?.message ?? String(error),
        },
      });
    }
  }
  return { modelVersion, results };
}
