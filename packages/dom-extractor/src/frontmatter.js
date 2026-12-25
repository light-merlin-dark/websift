// Only emit known keys. JSON strings are double-quoted YAML scalars. Escape
// the remaining YAML control characters and line breaks, including NEL.
function quote(text) {
  return JSON.stringify(text).replace(
    /[\x7f-\x9f\u2028\u2029\ufffe\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function countWords(text) {
  if (!text) return 0;
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function withFrontmatter(result, url, markdown) {
  let source = null;
  let domain = null;
  if (url) {
    try {
      const page = new URL(url);
      if (/^https?:$/.test(page.protocol) && !page.username && !page.password) {
        source = url;
        domain = page.hostname.toLowerCase() || null;
      }
    } catch {
      // A missing or invalid caller URL should not suppress the other fields.
    }
  }
  const fields = {
    title: result.title || null,
    author: result.authors?.length ? result.authors.join(", ") : null,
    published: result.publishedAt || null,
    source,
    domain,
  };
  let header = "---\n";
  for (const [key, value] of Object.entries(fields)) {
    if (value) header += key + ": " + quote(value) + "\n";
  }
  const words = countWords(result.bodyText ?? markdown);
  return header + "word_count: " + words + "\n---\n\n" + markdown;
}
