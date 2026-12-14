// Page text in parts, for safari_read_page, safari_navigate_and_read and safari_click_and_read.
//
// The extension used to return the first 50,000 characters and stop there without a word, so an
// agent could not tell a short page from a cut one, and the default reply was big enough for
// Claude Code to move it out of the conversation into a file (it does so above 50,000
// characters). The tools now fetch the whole text once, return one part of it, and say where
// the part ends and how to ask for the next one.

export const READ_DEFAULT_CHARS = 20000;
// What the page is asked for. A page with more text than this is reported as at least this long.
export const READ_FETCH_CHARS = 1_000_000;

function _parse(result) {
  if (result && typeof result === "object" && typeof result.text === "string") return { obj: result };
  if (typeof result === "string" && result.startsWith("{")) {
    try {
      const obj = JSON.parse(result);
      if (obj && typeof obj === "object" && typeof obj.text === "string") return { obj };
    } catch {
      // Not JSON: plain text that happens to start with a brace.
    }
  }
  return { text: typeof result === "string" ? result : undefined };
}

function _clampInt(value, fallback, min) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/**
 * One part of a page's text. `result` is what the read returned: a JSON string or object with
 * `text`, or plain text (a read with a selector). The reply keeps that shape; when text is left
 * out on either side, it says which characters it holds and which offset comes next.
 */
export function pageTextWindow(result, { offset, maxLength, selector } = {}) {
  const { obj, text: plain } = _parse(result);
  const full = obj ? obj.text : plain;
  if (typeof full !== "string") return result;
  const start = Math.min(_clampInt(offset, 0, 0), full.length);
  const size = _clampInt(maxLength, READ_DEFAULT_CHARS, 1);
  const end = Math.min(start + size, full.length);
  const cut = start > 0 || end < full.length;
  if (!cut) return obj ? JSON.stringify(obj) : full;
  const atLeast = full.length >= READ_FETCH_CHARS ? "at least " : "";
  // navigate_and_read and click_and_read would act again if called again, so the next part is
  // always read with safari_read_page, which reads the tab as it is now.
  const next = end < full.length
    ? `; next part: safari_read_page offset=${end}${selector ? " with the same selector" : ""}`
    : "; this is the last part";
  const part = `characters ${start}-${end} of ${atLeast}${full.length}${next}`;
  const slice = full.slice(start, end);
  if (obj) return JSON.stringify({ ...obj, text: slice, part });
  return `${slice}\n[${part}]`;
}

/**
 * safari_extract_links without the fields that say nothing: every link carried
 * `"rel":"","target":"","isExternal":false,"isNofollow":false`, a third of the reply. A field
 * is kept when it holds something (`isExternal: true`, a rel, a target).
 */
export function compactLinks(result) {
  let links = result;
  if (typeof links === "string") {
    try { links = JSON.parse(links); } catch { return result; }
  }
  if (!Array.isArray(links)) return result;
  return links.map((link) => {
    if (!link || typeof link !== "object") return link;
    const out = { href: link.href, text: link.text };
    if (link.rel) out.rel = link.rel;
    if (link.target) out.target = link.target;
    if (link.isExternal) out.isExternal = true;
    if (link.isNofollow) out.isNofollow = true;
    return out;
  });
}
