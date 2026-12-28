// The credential parts of a URL are masked before a tool result shows it (url-redact.js); the
// rest of the URL, and page text that only mentions a URL, stay as they were.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { redactUrl, redactPath, redactUrlFields, redactRequestList, redactLinks } from "../src/url-redact.js";

test("secret query and fragment parameters are masked, their names and the other parameters kept", () => {
  assert.equal(
    redactUrl("https://accounts.google.com/signin/v2/challenge?rapt=AEjHL4MxYz&continue=https://mail.google.com"),
    "https://accounts.google.com/signin/v2/challenge?rapt=[redacted]&continue=https://mail.google.com",
  );
  assert.equal(redactUrl("https://app.example.com/cb?code=4/0AY0e-g7&state=xyz&scope=email"),
    "https://app.example.com/cb?code=[redacted]&state=[redacted]&scope=email");
  assert.equal(redactUrl("https://app.example.com/#access_token=ya29.a0Af&token_type=Bearer&expires_in=3599"),
    "https://app.example.com/#access_token=[redacted]&token_type=[redacted]&expires_in=3599");
  assert.equal(
    redactUrl("https://b.s3.amazonaws.com/f.pdf?X-Amz-Credential=AKIA%2F2026&X-Amz-Signature=abc123&response-content-type=application%2Fpdf"),
    "https://b.s3.amazonaws.com/f.pdf?X-Amz-Credential=[redacted]&X-Amz-Signature=[redacted]&response-content-type=application%2Fpdf",
  );
});

test("a path segment that is a credential is masked; words, numbers and slugs are not", () => {
  assert.equal(redactUrl("https://sign.example.com/sign/kq7Hd93LxPz0aWv2Rt5m"), "https://sign.example.com/sign/[redacted]");
  assert.equal(redactUrl("https://voice.example.com/t/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"),
    "https://voice.example.com/t/[redacted]");
  assert.equal(redactUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit"),
    "https://docs.google.com/document/d/[redacted]/edit");
  assert.equal(redactUrl("https://x.com/reset/550e8400-e29b-41d4-a716-446655440000?x=1"), "https://x.com/reset/[redacted]?x=1");
  assert.equal(redactUrl("https://user:pw@example.com/x"), "https://[redacted]@example.com/x");
  for (const kept of [
    "https://example.com/blog/how-to-build-a-whatsapp-bot-2026",
    "https://en.wikipedia.org/wiki/Safari_(web_browser)#History",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://app.example.com/#/dashboard/settings",
    "https://news.ycombinator.com/item?id=42424242",
    "https://www.facebook.com/groups/1234567890123/posts/9876543210",
    "https://he.wikipedia.org/wiki/%D7%A2%D7%91%D7%A8%D7%99%D7%AA",
    "about:blank",
  ]) assert.equal(redactUrl(kept), kept, kept);
  assert.equal(redactPath("/sign/kq7Hd93LxPz0aWv2Rt5m/done"), "/sign/[redacted]/done");
});

test("a hash route keeps the path rules, and its query is masked like a page's", () => {
  assert.equal(redactUrl("https://app.example.com/#/oauth/callback?code=4/0AYabc&state=xyz123"),
    "https://app.example.com/#/oauth/callback?code=[redacted]&state=[redacted]");
  assert.equal(redactUrl("https://app.example.com/#/reset/kq7Hd93LxPz0aWv2Rt5m?x=1"), "https://app.example.com/#/reset/[redacted]?x=1");
  assert.equal(redactUrl("https://ex.com/#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"), "https://ex.com/#[redacted]");
});

test("a capability token after /sign/, /s/ and the like is masked even when - or _ split it", () => {
  assert.equal(redactUrl("https://sign.example.com/sign/V1StGXR8_Z5jdHi6B-myT"), "https://sign.example.com/sign/[redacted]");
  assert.equal(redactUrl("https://ex.com/s/AbCdEfGhIjKlMnOp"), "https://ex.com/s/[redacted]");
  for (const kept of [
    "https://community.n8n.io/t/how-to-configure-n8n-webhooks/12345",
    "https://ex.com/t/hello-world-this-is-a-topic",
    "https://www.apple.com/shop/buy-mac/macbook-pro/MacBook-Pro-M4-Max",
    "https://www.example.com/p/Dell-XPS-13-9340-Laptop-i7-1360P-16GB",
    "https://www.linkedin.com/feed/update/urn:li:activity:7234567890123456789",
    "https://github.com/achiya-automation/safari-mcp/pull/123",
    "https://www.amazon.com/dp/B0CHX1W1XY",
  ]) assert.equal(redactUrl(kept), kept, kept);
});

test("a secret parameter is found by its name or by its value, and typed search text is kept", () => {
  assert.equal(redactUrl("https://x.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=AbCdEf123456&apiKey=AIzaSyX&lang=he"),
    "https://x.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=[redacted]&apiKey=[redacted]&lang=he");
  assert.equal(redactUrl("https://auth.example.com/token?code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "https://auth.example.com/token?code_verifier=[redacted]");
  // An unknown name: a JWT, or a long run of mixed letters and digits, is masked by its value.
  assert.equal(redactUrl("https://voice.example.com/x?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"), "https://voice.example.com/x?t=[redacted]");
  assert.equal(redactUrl("https://ex.com/x?ref=a8F3kQ9zL2mN7pR4sT6vW1yB"), "https://ex.com/x?ref=[redacted]");
  assert.equal(redactUrl("https://ex.com/x?q=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"), "https://ex.com/x?q=[redacted]");
  for (const kept of [
    "https://www.google.com/search?q=how+to+fix+error+0x80070005",
    "https://www.google.com/search?q=iPhone15ProMaxBlue256GB+price",
    "https://www.youtube.com/results?search_query=MacBookPro16M4Max+review",
    "https://ex.com/login?redirect_uri=https%3A%2F%2Fapp.com%2Fcallback%3Fx%3D1",
    "https://ex.com/?utm_campaign=spring_sale_2026_q2_email",
  ]) assert.equal(redactUrl(kept), kept, kept);
});

test("redactUrlFields masks every page location in a result, at any depth, also in JSON cut short", () => {
  const page = JSON.stringify({ title: "t", url: "https://x.com/cb?code=4/0AY&scope=e", text: "body" });
  assert.equal(JSON.parse(redactUrlFields(page)).url, "https://x.com/cb?code=[redacted]&scope=e");
  // read_page text cut by its length limit is no longer JSON; its url still comes first.
  const cut = '{"title":"t","url":"https://x.com/cb?code=4/0AY&scope=e","text":"cut sho';
  assert.equal(redactUrlFields(cut), '{"title":"t","url":"https://x.com/cb?code=[redacted]&scope=e","text":"cut sho');
  // The cut may go through the address itself.
  assert.equal(redactUrlFields('{"title":"t","url":"https://x.com/cb?scope=e&code=4/0AYx7'), '{"title":"t","url":"https://x.com/cb?scope=e&code=[redacted]');
  assert.equal(redactUrlFields('{"title":"t","url":"https://x.com/cb?scope=e'), '{"title":"t","url":"https://x.com/cb?scope=e');
  const frames = redactUrlFields([{ frameId: 0, url: "https://x.com/sign/kq7Hd93LxPz0aWv2Rt5m" }, { frameId: 1, url: "https://ok.com/x" }]);
  assert.deepEqual(frames, [{ frameId: 0, url: "https://x.com/sign/[redacted]" }, { frameId: 1, url: "https://ok.com/x" }]);
  assert.equal(redactUrlFields({ action: "navigate", result: { url: "https://a.com/?token=1" } }).result.url, "https://a.com/?token=[redacted]");
});

test("redactUrlFields leaves page text alone, even when the text mentions a URL with a token", () => {
  const page = JSON.stringify({ title: "API", url: "https://ok.com/x", text: 'the docs say "url":"https://x.com/?token=abc"' });
  assert.equal(redactUrlFields(page), page);
  const plain = 'Clicked: "url":"https://x.com/?token=1"';
  assert.equal(redactUrlFields(plain), plain);
  const untouched = { title: "t", url: "https://ok.com/x" };
  assert.equal(redactUrlFields(untouched), untouched);
});

test("redactRequestList masks secret parameters and credential headers, and keeps API paths", () => {
  const list = JSON.parse(redactRequestList(JSON.stringify([
    { name: "https://maps.googleapis.com/maps/api/js?key=AIzaSy123&libraries=places", type: "script" },
    { url: "https://api.x.com/v1/users/5f8a1b2c3d4e5f6a7b8c9d0e", method: "GET", headers: { "content-type": "application/json", "x-csrf-token": "abc" } },
  ])));
  assert.equal(list[0].name, "https://maps.googleapis.com/maps/api/js?key=[redacted]&libraries=places");
  assert.equal(list[1].url, "https://api.x.com/v1/users/5f8a1b2c3d4e5f6a7b8c9d0e");
  assert.deepEqual(list[1].headers, { "content-type": "application/json", "x-csrf-token": "[redacted]" });
  // Request URLs are masked by parameter name (and JWT) only, so the names must cover PKCE and Firebase.
  const [auth] = redactRequestList([{ url: "https://auth.ex.com/token?code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&grant_type=authorization_code&oobCode=AbCdEf123456" }]);
  assert.equal(auth.url, "https://auth.ex.com/token?code_verifier=[redacted]&grant_type=authorization_code&oobCode=[redacted]");
  assert.equal(redactRequestList("not json"), "not json");
});

test("a response header that holds a URL (Location, Refresh) has its secret parameters masked, its path kept", () => {
  const [entry] = redactRequestList([{ url: "https://ex.com/login", headers: {
    location: "https://app.com/v1/users/5f8a1b2c3d4e5f6a7b8c9d0e/cb?code=SECRET123&state=x",
    Refresh: "0; url=https://app.com/cb?token=abc",
    "x-redirect": "/cb?code=SECRET123&next=/home",
    "content-type": "text/html",
  } }]);
  assert.deepEqual(entry.headers, {
    location: "https://app.com/v1/users/5f8a1b2c3d4e5f6a7b8c9d0e/cb?code=[redacted]&state=[redacted]",
    Refresh: "0; url=https://app.com/cb?token=[redacted]",
    "x-redirect": "/cb?code=[redacted]&next=/home",
    "content-type": "text/html",
  });
});

test("every tool that reports where a tab is masks the URL before answering", () => {
  const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const tool = (name) => {
    const start = src.indexOf(`"${name}",`);
    assert.ok(start > 0, name);
    const end = src.indexOf("\nserver.tool(", start + 1);
    return src.slice(start, end < 0 ? undefined : end);
  };
  for (const name of ["safari_navigate", "safari_go_back", "safari_go_forward", "safari_reload", "safari_read_page",
    "safari_navigate_and_read", "safari_click_and_read", "safari_click_and_wait", "safari_fill_and_submit",
    "safari_analyze_page", "safari_list_frames", "safari_query_all"]) {
    assert.match(tool(name), /redactUrlFields\(/, `${name} answers with the page URL unmasked`);
  }
  for (const name of ["safari_network", "safari_network_details"]) {
    assert.match(tool(name), /redactRequestList\(/, `${name} answers with request URLs unmasked`);
  }
  // A click that followed a link answers "Navigated to: <href>": the href is a location too.
  assert.match(tool("safari_click"), /Navigated to: \)\(\\S\+\)\/[\s\S]{0,80}redactUrl\(url\)/);
  // A tab listing shows origin and path; the path is masked where it holds a credential.
  assert.match(src, /function _safeUrlForOutput[\s\S]{0,300}redactPath\(/);
  // The unmasked path still drives AppleScript's tab lookup (it matches tabs by URL prefix).
  assert.match(src, /setActiveTabURL\(_tabUrlKey\(_tabResultUrl\(result\)\)\)/);
});

test("the address a form is sent to is masked in a list of forms, and the page's own where a form names none", () => {
  const list = JSON.stringify([{ index: 0, action: "https://x.example/cb?code=4/0AYx&page=2", fields: [{ name: "q", placeholder: "action=\"here\"?token=abc", selector: '[name="q"]' }] }, { index: 1, action: "(no form tag)" }, { index: 2, action: "https://x.example/search" }]);
  assert.equal(redactLinks(list), list.replace("code=4/0AYx", "code=[redacted]"));
  const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(src.slice(src.indexOf('"safari_detect_forms",')).slice(0, 400), /textResult\(redactLinks\(/);
});

test("a step of safari_run_script masks what its tool masks", () => {
  const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const part = src.slice(src.indexOf("const _PAGE_URL_STEPS"), src.indexOf("// Tab-ownership assertion"));
  const step = new Function("redactUrl", "redactUrlFields", "redactLinks", `${part}\nreturn _redactStepResult;`)(redactUrl, redactUrlFields, redactLinks);
  const secret = "https://example.com/home?page=2&access_token=ya29";
  const masked = "https://example.com/home?page=2&access_token=[redacted]";
  for (const action of ["navigate", "readPage", "listTabs", "clickAndWait", "fillAndSubmit", "analyzePage"]) {
    assert.equal(step(action, JSON.stringify({ title: "Home", url: secret })), JSON.stringify({ title: "Home", url: masked }), action);
  }
  assert.equal(step("querySelectorAll", JSON.stringify([{ tag: "A", frame: secret }])), JSON.stringify([{ tag: "A", frame: masked }]));
  assert.equal(step("getAccessibilityTree", JSON.stringify({ role: "a", href: secret })), JSON.stringify({ role: "a", href: masked }));
  assert.equal(step("detectForms", JSON.stringify([{ index: 0, action: secret }])), JSON.stringify([{ index: 0, action: masked }]));
  assert.equal(step("click", `Navigated to: ${secret}`), `Navigated to: ${masked}`);
  assert.equal(step("click", 'Clicked: BUTTON "Send"'), 'Clicked: BUTTON "Send"');
  // What the agent asked to read stays as it is, with a tool and with a step.
  for (const action of ["evaluate", "extractLinks"]) assert.equal(step(action, secret), secret, action);
  assert.equal(step("click", { ok: true }).ok, true);
});

// Fake values, shaped like the real ones.
const HN_AUTH = "0123456789abcdef0123456789abcdef01234567";

test("a snapshot's link addresses lose their secret parts: relative, &amp;-encoded, src too", () => {
  const snapshot = [
    `<tr>1. <a ref="8_39" id="up_1" href="/vote?id=50894458&amp;how=up&amp;auth=${HN_AUTH}&amp;goto=news"></a>`,
    `<a ref="8_28" id="logout" href="/logout?auth=${HN_AUTH}&amp;goto=news">logout</a>`,
    `<a ref="8_40" href="vote?id=1&amp;auth=${HN_AUTH}">up</a>`,
    `<img src="https://b.s3.amazonaws.com/x.jpg?X-Amz-Signature=abc123&amp;X-Amz-Credential=AKIA2026"/>`,
    `<a ref="8_41" href="https://app.documenso.com/sign/kq7Hd93LxPz0aWv2Rt5m">Sign</a>`,
    `<a ref="8_42" href="//cdn.example.com/f.js?sig=abc">cdn</a>`,
    `<a ref="8_43" href="#access_token=ya29.a0Af&amp;expires_in=3599">back</a>`,
  ].join("\n");
  const out = redactLinks(snapshot);
  assert.ok(!out.includes(HN_AUTH), "no auth value is left");
  assert.match(out, /href="\/vote\?id=50894458&amp;how=up&amp;auth=\[redacted\]&amp;goto=news"/);
  assert.match(out, /href="\/logout\?auth=\[redacted\]&amp;goto=news">logout/);
  assert.match(out, /href="vote\?id=1&amp;auth=\[redacted\]">up/);
  assert.match(out, /src="https:\/\/b\.s3\.amazonaws\.com\/x\.jpg\?X-Amz-Signature=\[redacted\]&amp;X-Amz-Credential=\[redacted\]"/);
  assert.match(out, /href="https:\/\/app\.documenso\.com\/sign\/\[redacted\]">Sign/);
  assert.match(out, /href="\/\/cdn\.example\.com\/f\.js\?sig=\[redacted\]">cdn/);
  assert.match(out, /href="#access_token=\[redacted\]&amp;expires_in=3599">back/);
});

test("a snapshot's ordinary links come back exactly as they were", () => {
  const snapshot = [
    `<a ref="1_10" href="/wiki/Main_Page"></a><a ref="1_11" href="/item?id=50894458">4 comments</a>`,
    `<a ref="1_12" href="/wiki/ישראל">ישראל</a><a ref="1_13" href="mailto:a@example.com">mail</a>`,
    `<a ref="1_14" href="#section-2">2</a><a ref="1_15" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">v</a>`,
    `ref=4_4 link "Forgot password?" href="https://example.com/help/forgot-password"`,
    `<p>Read https://x.example/?token=abc in the text</p>`,
  ].join("\n");
  assert.equal(redactLinks(snapshot), snapshot);
  assert.equal(redactLinks(undefined), undefined);
});

test("a link that a cut went through is masked as well", () => {
  assert.equal(redactLinks(`<a ref="1_1" href="/x">x</a><a ref="1_2" href="/vote?id=1&amp;auth=${HN_AUTH.slice(0, 30)}`), '<a ref="1_1" href="/x">x</a><a ref="1_2" href="/vote?id=1&amp;auth=[redacted]');
  assert.equal(redactLinks(`{"role":"a","href":"https://news.ycombinator.com/vote?id=1&auth=${HN_AUTH.slice(0, 30)}`), '{"role":"a","href":"https://news.ycombinator.com/vote?id=1&auth=[redacted]');
  assert.equal(redactLinks('{"role":"a","href":"https://example.com/how-to'), '{"role":"a","href":"https://example.com/how-to');
});

test("the accessibility tree's JSON has its href and src masked, and its text kept", () => {
  const tree = JSON.stringify({
    role: "a", href: `https://news.ycombinator.com/vote?id=1&how=up&auth=${HN_AUTH}`, name: "see https://x.example/?token=abc",
    children: [{ role: "img", alt: "x", src: "https://b.s3.amazonaws.com/x.jpg?X-Amz-Signature=abc" }],
  });
  const out = JSON.parse(redactLinks(tree));
  assert.equal(out.href, "https://news.ycombinator.com/vote?id=1&how=up&auth=[redacted]");
  assert.equal(out.children[0].src, "https://b.s3.amazonaws.com/x.jpg?X-Amz-Signature=[redacted]");
  assert.equal(out.name, "see https://x.example/?token=abc", "page text is what the agent asked to read");
});

test("every route that returns a snapshot masks its links before anything else sees it", () => {
  const src = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const at = src.indexOf('  "safari_snapshot",');
  const snapshot = src.slice(at, src.indexOf("\n);\n", at));
  // Masked before it is remembered: a diff or a find never shows the address whole.
  assert.match(snapshot, /const result = redactLinks\(await extensionOrFallback\([\s\S]*?_lastSnapshots\.swap\(/);
  assert.match(src, /case "snapshot": \{[\s\S]{0,120}const result = redactLinks\(await extensionOrFallback\(/, "run_script's snapshot step");
  const a11y = src.indexOf('  "safari_accessibility_snapshot",');
  assert.match(src.slice(a11y, src.indexOf("\n);\n", a11y)), /redactLinks\(await safari\.getAccessibilityTree\(args\)\)/);
});
