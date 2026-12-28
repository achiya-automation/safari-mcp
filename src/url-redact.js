// The secret parts of a URL, masked before the URL reaches a tool result.
//
// A tool result stays in the agent's transcript, and from there it can reach logs, summaries and
// other people. The URL of the page a tab lands on often carries a credential: an OAuth `code`
// or `#access_token`, Google's `rapt` re-authentication token, the signature of a signed S3 or
// CloudFront link, or a capability in the path (a signing link such as `/sign/<token>`, a magic
// login link, a password-reset link). The agent asked where the tab is, not for the credential.
//
// Page content the agent asked to read (read_page text, extract_links, get_source, evaluate) is
// not touched here. A snapshot is different: it is a map to act on, a link in it is clicked by its
// ref, and the address of each link in it is masked like a tab's (redactLinks). On Hacker News
// every vote, hide and logout link carries a value tied to the signed-in user (`auth=`).

const SECRET_PARAM_EXACT = new Set([
  "code", "state", "rapt", "key", "sig", "sid", "otp", "ticket", "jwt", "hash", "auth",
  "authorization", "assertion", "samlrequest", "samlresponse", "policy", "key-pair-id",
  "client_assertion", "nonce", "magic", "invite", "signed",
]);
// `oobCode` (a Firebase reset or verify link), `code_verifier` (PKCE) and the like.
const SECRET_PARAM_PART = /token|secret|passw|pwd|signature|credential|sessid|session_?id|api_?key|access_?key|x-amz-|x-goog-|verif|(?:oob|auth|otp|sms|login|access|invite|reset|confirm\w*|activat\w*)_?code/i;
const MASK = "[redacted]";

function _isSecretParam(name) {
  const lower = name.toLowerCase();
  return SECRET_PARAM_EXACT.has(lower) || SECRET_PARAM_PART.test(lower);
}

// A path segment that is a credential, not a name. Words in a slug are all letters or all digits
// ("whatsapp-bot-2026"); a random token mixes letters and digits in a long run. One run of 12 or
// more characters that mixes both marks the segment; a JWT is recognised by its shape. Runs end
// at punctuation and spaces, so an id such as LinkedIn's "urn:li:activity:7234…" or a URL given
// as a parameter's value is read run by run, not as one long mixed run.
const _JWT = /^eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*$/;
// A UUID in a path is as often a capability (a reset or share link) as an object id.
const _UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const _RUN_END = /[-_.~:\s+/?=&%@#,;!]/;
function _isTokenSegment(segment) {
  if (_JWT.test(segment) || _UUID.test(segment)) return true;
  return segment.split(_RUN_END).some((run) => run.length >= 12 && /\d/.test(run) && /[a-z]/i.test(run));
}

// Right after a segment that names a capability ("/sign/<token>", "/reset/<token>"), a token in
// base64url is masked even when its own "-" and "_" cut it into runs too short for the rule
// above ("/sign/V1StGXR8_Z5jdHi6B-myT"). A slug there stays: it is lower-case words, with at most
// one run that mixes letters and digits ("/t/how-to-configure-n8n-webhooks" on a Discourse forum).
const _CAPABILITY_SEGMENT = new Set([
  "sign", "signing", "d", "t", "s", "reset", "invite", "invitation", "share", "shared", "verify",
  "confirm", "magic", "login", "auth", "activate", "unsubscribe", "token", "access", "download",
]);
function _isCapabilityToken(segment) {
  if (segment.length < 16 || !/^[A-Za-z0-9_-]+$/.test(segment)) return false;
  const mixedRuns = segment.split(/[-_]/).filter((run) => /\d/.test(run) && /[a-z]/i.test(run)).length;
  return /[A-Z]/.test(segment) || mixedRuns >= 2;
}

// A parameter value is masked whatever its name when it is a JWT, or a long run of mixed letters
// and digits (a magic-link `?t=`, a signed `?k=`). Short values, words and search text stay.
function _isTokenValue(value) {
  return _JWT.test(value) || (value.length >= 20 && _isTokenSegment(value));
}

// What someone typed into a search box: a model number in it ("iPhone15ProMax") is no token.
const _TYPED_TEXT_PARAM = /^(q|query|search|search_query|searchterm|text|keywords?|term)$/i;

// `values` false (the network tools) masks a value by its name, or when it is a JWT, only.
function _maskParams(search, values = true) {
  // Done on the raw text, not URLSearchParams, so the parts that are kept are not re-encoded.
  // A name never holds "?": in "#/callback?code=…" the name is "code", not "/callback?code".
  return search.replace(/([?&#;]|^)([^=&#;?]+)=([^&#;]*)/g, (whole, sep, name, value) => {
    if (!value) return whole;
    let decodedName = name;
    let decodedValue = value;
    try { decodedName = decodeURIComponent(name.replace(/\+/g, " ")); } catch { /* keep the raw name */ }
    try { decodedValue = decodeURIComponent(value.replace(/\+/g, " ")); } catch { /* keep the raw value */ }
    const byValue = values && !_TYPED_TEXT_PARAM.test(decodedName);
    const secret = _isSecretParam(decodedName) || (byValue ? _isTokenValue(decodedValue) : _JWT.test(decodedValue));
    return secret ? `${sep}${name}=${MASK}` : whole;
  });
}

/** `pathname` with every segment that looks like a credential replaced by [redacted]. */
export function redactPath(pathname) {
  const segments = String(pathname).split("/");
  return segments.map((seg, i) => {
    if (!seg) return seg;
    let decoded = seg;
    try { decoded = decodeURIComponent(seg); } catch { /* keep the raw segment */ }
    const afterCapability = i > 0 && _CAPABILITY_SEGMENT.has(segments[i - 1].toLowerCase());
    return _isTokenSegment(decoded) || (afterCapability && _isCapabilityToken(decoded)) ? MASK : seg;
  }).join("/");
}

/**
 * `url` with secret query and fragment parameters masked (their names kept), and, unless
 * `paths` is false, credential-like path segments masked too. Not a URL: returned unchanged.
 */
export function redactUrl(url, { paths = true } = {}) {
  if (typeof url !== "string" || !url) return url;
  let parsed;
  try { parsed = new URL(url); } catch { return url; }
  if (!/^https?:$/.test(parsed.protocol)) return url;
  const path = paths ? redactPath(parsed.pathname) : parsed.pathname;
  const search = parsed.search ? _maskParams(parsed.search, paths) : "";
  let hash = parsed.hash;
  if (hash) {
    // A fragment is parameters ("#access_token=…"), a client-side route with its own query
    // ("#/reset/<token>?code=…"), or a name ("#section-2").
    const body = hash.slice(1);
    const q = body.indexOf("?");
    let route = q >= 0 ? body.slice(0, q) : body;
    let query = q >= 0 ? body.slice(q) : "";
    if (!query && route.includes("=")) [route, query] = ["", route];
    if (route.startsWith("/")) { if (paths) route = redactPath(route); }
    else if (route && (_JWT.test(route) || (paths && _isTokenSegment(route)))) route = MASK;
    hash = "#" + route + (query ? _maskParams(query, paths) : "");
  }
  const userinfo = parsed.username || parsed.password ? `${MASK}@` : "";
  // Nothing secret: the URL as it came, not as URL() re-serializes it.
  if (path === parsed.pathname && search === parsed.search && hash === parsed.hash && !userinfo) return url;
  return `${parsed.protocol}//${userinfo}${parsed.host}${path}${search}${hash}`;
}

// A link's address as a snapshot gives it: absolute, or a path, "?query" or "#fragment" of the
// page (the extension writes same-origin links as paths), with "&" written "&amp;".
function _redactLink(href) {
  if (/^https?:\/\//i.test(href)) return redactUrl(href);
  if (href.startsWith("//")) {
    const masked = redactUrl(`https:${href}`);
    return masked.startsWith("https://") ? masked.slice("https:".length) : href;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href; // mailto:, tel:, javascript:
  const base = href.startsWith("/") ? "http://h" : "http://h/";
  const masked = redactUrl(base + href);
  return masked.startsWith(base) && masked !== base + href ? masked.slice(base.length) : href;
}

// A text that was cut short may end in the middle of an address: that one has no closing quote.
const _LINK_ATTR = / (href|src)="([^"]*)("|$)/g;
const _LINK_FIELD = /"(href|src|action)":"((?:[^"\\]|\\.)*)("|$)/g;

/**
 * A snapshot (markup, or the accessibility tree's JSON), or a list of forms, with the secret parts of every
 * link, image and form address in it masked, the rest as it came. Anything else passes through.
 */
export function redactLinks(text) {
  if (typeof text !== "string") return text;
  let out = text.replace(_LINK_ATTR, (whole, name, value, end) => {
    const masked = _redactLink(value);
    return masked === value ? whole : ` ${name}="${masked}${end}`;
  });
  if (/^\s*[[{]/.test(out)) {
    out = out.replace(_LINK_FIELD, (whole, name, encoded, end) => {
      let value;
      try { value = JSON.parse(`"${encoded}"`); } catch { return whole; }
      const masked = _redactLink(value);
      return masked === value ? whole : `"${name}":"${JSON.stringify(masked).slice(1, -1)}${end}`;
    });
  }
  return out;
}

// A key that names a page location, at any depth of a JSON text. A quote inside a JSON string
// value is always escaped, so the pattern finds only real keys, never page text that mentions
// "url", and it still works on JSON cut short by a length limit, also in the middle of an address.
const _URL_FIELD = /"(url|safeUrl|requestedUrl|frame)":"((?:[^"\\]|\\.)*)("|$)/g;

function _redactJsonText(text) {
  return text.replace(_URL_FIELD, (whole, key, encoded, end) => {
    let value;
    try { value = JSON.parse(`"${encoded}"`); } catch { return whole; }
    const masked = redactUrl(value);
    return masked === value ? whole : `"${key}":"${JSON.stringify(masked).slice(1, -1)}${end}`;
  });
}

/**
 * A tool result with every page location in it (`url`, `safeUrl`, `requestedUrl`, a frame's
 * `frame`) redacted. Accepts JSON text (also cut short) or an object or array, and returns the
 * same kind; other text passes through.
 */
export function redactUrlFields(result) {
  if (typeof result === "string") return /^\s*[[{]/.test(result) ? _redactJsonText(result) : result;
  if (!result || typeof result !== "object") return result;
  const text = JSON.stringify(result);
  const masked = _redactJsonText(text);
  return masked === text ? result : JSON.parse(masked);
}

// A request or response header whose value is a credential.
const _SECRET_HEADER = /authorization|cookie|token|secret|csrf|xsrf|api-?key|session/i;

// A URL in any other header (Location, Refresh, Referer, Link) is a location like any other: a
// redirect to "/callback?code=…" carries the code. Relative ones too.
function _redactHeaderValue(value) {
  if (typeof value !== "string") return value;
  if (value.startsWith("/")) {
    const masked = redactUrl(`http://h${value}`, { paths: false });
    return masked.startsWith("http://h/") ? masked.slice("http://h".length) : value;
  }
  return value.replace(/https?:\/\/[^\s"'<>]+/g, (url) => redactUrl(url, { paths: false }));
}

/**
 * A list of captured requests (safari_network, safari_network_details) with secret query
 * parameters masked in each request's URL (`url`, or `name` for a Performance API entry) and
 * the value of a credential header masked. Paths stay: the API path is what a debugger reads.
 */
export function redactRequestList(result) {
  let list = result;
  const wasString = typeof result === "string";
  if (wasString) {
    try { list = JSON.parse(result); } catch { return result; }
  }
  if (!Array.isArray(list)) return result;
  const out = list.map((entry) => {
    if (!entry || typeof entry !== "object") return entry;
    const copy = { ...entry };
    for (const field of ["url", "name"]) {
      if (typeof copy[field] === "string") copy[field] = redactUrl(copy[field], { paths: false });
    }
    if (copy.headers && typeof copy.headers === "object" && !Array.isArray(copy.headers)) {
      copy.headers = Object.fromEntries(Object.entries(copy.headers)
        .map(([name, value]) => [name, value && _SECRET_HEADER.test(name) ? MASK : _redactHeaderValue(value)]));
    }
    return copy;
  });
  return wasString ? JSON.stringify(out) : out;
}
