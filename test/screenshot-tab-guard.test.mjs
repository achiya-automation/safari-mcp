#!/usr/bin/env node
/**
 * A window shows only its selected tab. A picture of a tab behind another one was taken by selecting
 * that tab for a moment, which took away the tab the user was looking at, and save_pdf made their
 * window as tall as the page as well. Such a tab stays behind now, and its page draws itself, as it
 * does on a locked screen. The reply says so. A capture still shows the session's own tab and never
 * the user's (the bug found on 2026-08-13).
 *
 * The three tools run whole here: their code in index.js and all of safari.js, over a Mac with
 * windows, tabs and pages (fake-mac.mjs) where the extension and AppleScript are both answered.
 *
 * Run:  node --test test/screenshot-tab-guard.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shownInside } from "../src/blocked-hosts.js";
import { imageResult, textResult } from "../src/response.js";
import { captureOf, mac, OURS, PAUSED, SHOP, shownIn } from "./fake-mac.mjs";
import { lineStubs } from "./line-lab.mjs";
import "./no-pause.mjs";

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const cut = (start, end) => {
  const from = INDEX.indexOf(start);
  const to = INDEX.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `index.js has no ${start}`);
  return INDEX.slice(from, to);
};
const PDF = "/tmp/page.pdf";
const TOOLS = { safari_screenshot: {}, safari_screenshot_element: { selector: "#go" }, safari_save_pdf: { path: PDF } };

// ---------- the tools of index.js, over that Mac ----------

/** `sent` is what the extension got. It answers as extension/background.js does. */
function tools(app) {
  const sent = [];
  const registered = {};
  const tabs = () => app.windows.flatMap((w) => w.tabs);
  const extension = async (type, { script, frame }) => {
    if (type === "get_tab_locus") return app.ask();
    if (type === "evaluate") {
      if (app.drops-- > 0) throw new Error("Extension disconnected");
      if (app.strict && frame !== 0) return "Error: CSP blocked all strategies. Falling back to AppleScript.";
      return app.step("page script", () => tabs().find((t) => t.id === OURS).page.eval(script));
    }
    if (app.captureRefused) return "__SCREENSHOT_PERMISSION_DENIED__";
    if (!Object.keys(app.shows()).some((id) => app.selected(id).id === OURS)) app.step("select by the extension", () => {});
    return app.step("capture by the extension", () => captureOf({ captured: SHOP }).toString("base64"));
  };
  const z = new Proxy(function () {}, { get: () => z, apply: () => z });
  const env = {
    ...lineStubs, z, registered, shownInside, _wall: { hosts: () => app.keptOut }, _RECEIPT_PARAM: z, _refuseUnnamedTab() {}, _assertTabOwnership() {}, _addOwnedURL() {},
    _noOwnershipCheck: new Set(["screenshot", "screenshot_element", "save_pdf"]), _nullMeansFailure: new Set(["screenshot", "screenshot_element"]),
    _preferAppleScript: app.inProfile, _extensionConnected: app.extension !== "off", _primaryHasExtension: false, _profileExtensionVerified: true,
    _waitForVerifiedProfileExtension: async () => app.extension !== "off", _isExtensionHost: false, _UNTARGETED_COMMANDS: new Set(),
    _getActiveReceipt: () => "R1", _receiptToken: (value) => value || "", _explicitReceipt: ({ receipt }) => (receipt ? { receipt } : {}),
    _untilExtensionIsBack: async () => {}, _waitForExtensionToWake: async () => {}, _onlyReads: () => true,
    _followTab: async (_op, _receipt, err) => { throw err; }, _commandTimeouts: {}, SESSION_ID: "S", currentSessionId: () => "c", console: { error() {} },
    sendToExtension: (type, payload) => { sent.push({ type, ...payload }); return extension(type, payload); },
    safari: app.safari, imageResult, textResult, _downscaleJpeg: async (data) => data, _SCREENSHOT_MAX_WIDTH: 0,
  };
  new Function(...Object.keys(env), `${cut("async function extensionOrFallback(", "\n// The cookie / localStorage / sessionStorage tools")}
    ${cut("const _PAGE_TOOLS = new Map(", "\n// SAFARI_MCP_TOOLS (idea from PR #204")}
    const server = { tool: (name, ...rest) => { registered[name] = _asPageTool(name, rest)[2]; } };
    ${cut("// ========== SCREENSHOT ==========", "\n// ========== SCROLL ==========")}
    ${cut('server.tool(\n  "safari_save_pdf"', "\n// ========== ACCESSIBILITY SNAPSHOT")}`)(...Object.values(env));
  return { sent, ...registered };
}

// The ways a session reaches its page: the extension, the extension of a named profile, and
// AppleScript alone, where the hidden setting is on.
const WAYS = {
  "the extension": {},
  "the extension of a profile": { profile: "Work" },
  "AppleScript alone": { extension: "off", setting: true },
};
const session = ({ onShow = false, ...options } = {}) => {
  const app = Object.assign(mac(options), { inProfile: Boolean(options.profile), keptOut: [] });
  app.safari.setKeptOut(() => app.keptOut);
  if (onShow) app.window(11).current = 2;
  app.shownBefore = app.shows();
  app.boundsBefore = app.windows.map((w) => w.bounds.join());
  return app;
};

/** What the picture of a tool shows, and the words of its reply. */
async function take(app, name, args = {}, server = tools(app)) {
  const { content } = await server[name]({ ...TOOLS[name], ...args });
  const image = content.find((part) => part.type === "image");
  const said = content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  return { ...shownIn(image?.data ?? app.files.get(PDF).toString("base64")), said };
}

const onScreen = (app) => app.log.filter((line) => /select|give back|resize|capture/.test(line));
const questions = (app) => app.log.filter((line) => /^(ask|list|check|measure)/.test(line));
function assertUntouched(app, what) {
  assert.deepEqual(onScreen(app), [], `${what}: something changed on the screen`);
  assertAsBefore(app, what);
}
function assertAsBefore(app, what) {
  assert.deepEqual(app.shows(), app.shownBefore, `${what}: a window shows another tab`);
  assert.deepEqual(app.windows.map((w) => w.bounds.join()), app.boundsBefore, `${what}: a window has another size`);
  assert.deepEqual([...app.files.keys()].filter((path) => path !== PDF), [], `${what}: a picture was left on the disk`);
}

// ---------- the user's tab stays ----------

for (const [way, options] of Object.entries(WAYS)) {
  test(`a tab behind another one draws itself and stays there (${way})`, async () => {
    for (const name of Object.keys(TOOLS)) {
      const app = session({ ...options, darwin: 24 }); // where macOS could capture any of the three
      const picture = await take(app, name);
      assert.equal(picture.drawn, SHOP, name);
      assert.equal(picture.what, name === "safari_screenshot_element" ? "go" : "HTML");
      assert.match(picture.said, /Drawn by the page itself, because another tab is on show in its window, and stays there\. Videos, frames of other sites, closed web components and images that other sites do not share can be missing\./);
      assert.equal(/exact: true shows the tab for a moment and captures it\.$/.test(picture.said), name !== "safari_save_pdf", "the way out is named where there is one");
      if (options.extension !== "off") assert.deepEqual(app.log.filter((line) => /^list/.test(line)), [], "the extension alone knows it");
      assertUntouched(app, name);
    }
    const app = session({ ...options, darwin: 24 });
    assert.equal((await take(app, "safari_screenshot", { fullPage: true, exact: true })).drawn, SHOP, "a whole page is no reason to show its tab");
    assertUntouched(app, "safari_screenshot of a whole page");
  });

  test(`exact: true shows the tab for a moment, captures it, and gives the user's back (${way})`, async () => {
    for (const name of ["safari_screenshot", "safari_screenshot_element"]) {
      const app = session({ ...options, darwin: 24 });
      const picture = await take(app, name, { exact: true });
      assert.deepEqual([picture.captured, picture.said], [SHOP, ""], name);
      assert.match(onScreen(app)[0], /^select/);
      assertAsBefore(app, name);
    }
  });

  test(`a tab on show is captured where it is (${way})`, async () => {
    for (const name of ["safari_screenshot", "safari_screenshot_element"]) {
      const app = session({ ...options, onShow: true, darwin: 24 });
      const picture = await take(app, name);
      assert.deepEqual([picture.captured, picture.said], [SHOP, ""], name);
      assert.ok(onScreen(app).every((line) => /^capture/.test(line)), onScreen(app).join());
      assertAsBefore(app, name);
    }
  });

  test(`a locked Mac is not captured and not asked where the tab is (${way})`, async () => {
    for (const name of Object.keys(TOOLS)) {
      const app = session({ ...options, locked: true, onShow: true, darwin: 24 });
      const picture = await take(app, name);
      assert.equal(picture.drawn, SHOP, name);
      assert.match(picture.said, /because the screen is locked\./);
      assert.deepEqual(questions(app), [], name);
      assertUntouched(app, name);
    }
  });

  test(`a page that cannot draw itself is asked once, and the reply says why (${way})`, async () => {
    for (const name of Object.keys(TOOLS)) {
      const app = session(options);
      const { page } = app.window(11).tabs[1];
      page.cannotDraw = "a broken style";
      const wayOut = name === "safari_save_pdf" ? "" : ". exact: true shows the tab for a moment and captures it.";
      await assert.rejects(take(app, name), { message: `the page could not draw itself: a broken style${wayOut}` }, name);
      assert.equal(page.drawings, 1, `${name}: the page was asked again`);
      assertUntouched(app, name);
    }
  });

  test(`an element that is not in the page is an error, and not a picture (${way})`, async () => {
    for (const onShow of [false, true]) {
      const app = session({ ...options, onShow, extension: options.extension ?? "on", darwin: 24 });
      app.captureRefused = true; // else this extension captures whatever it is asked for
      await assert.rejects(take(app, "safari_screenshot_element", { selector: "#nope" }), /^Error: Element not found: #nope$/);
      assertAsBefore(app, "safari_screenshot_element");
    }
  });
}

test("an element of a frame or of a web component is found where the extension's capture finds it", async () => {
  const app = session();
  const { page } = app.window(11).tabs[1];
  const add = (tag) => page.document.body.appendChild(page.document.createElement(tag));
  add("iframe").contentDocument.body.innerHTML = '<p id="framed">x<svg id="icon"></svg></p>';
  add("div").attachShadow({ mode: "open" }).innerHTML = '<b id="open">x</b>';
  const host = add("div");
  const closed = host.attachShadow({ mode: "closed" });
  closed.innerHTML = '<b id="closed">x</b>';
  page.__mcpGetShadowRoot = (el) => (el === host ? closed : el.shadowRoot); // as content.js keeps it

  for (const [selector, what] of [["#framed", "framed"], ["#icon", "framed"], ["#open", "open"], ["#closed", "closed"]]) {
    const picture = await take(app, "safari_screenshot_element", { selector });
    assert.deepEqual([picture.drawn, picture.what], [SHOP, what], selector);
  }
  assertUntouched(app, "safari_screenshot_element");
});

// ---------- a site that the person keeps agents out of, inside the page ----------

/** The session's page shows its bank inside itself, and the person listed that bank. */
function withBankInside(options, src = "https://pay.bank.test/form", size = 300) {
  const app = Object.assign(session({ ...options, onShow: true, darwin: 24 }), { keptOut: ["other.test", "bank.test"], inside: "bank.test" });
  const { document } = app.window(11).tabs[1].page;
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.src = src;
  for (const side of ["offsetWidth", "offsetHeight"]) Object.defineProperty(frame, side, { value: size });
  return app;
}

for (const [way, options] of Object.entries(WAYS)) {
  test(`a page that shows a site agents are kept out of draws itself without it, also on show and with exact: true (${way})`, async () => {
    for (const name of Object.keys(TOOLS)) {
      for (const exact of name === "safari_save_pdf" ? [undefined] : [undefined, true]) {
        const app = withBankInside(options);
        const picture = await take(app, name, { exact });
        assert.equal(picture.drawn, SHOP, name);
        assert.match(picture.said, /because it shows a site inside itself that the person at this Mac keeps agents out of\. Videos, frames of other sites, [^:]* can be missing\.$/);
        assertUntouched(app, name);
      }
    }
  });

  test(`a listed site that takes no room in the page, or is not in it, changes nothing (${way})`, async () => {
    for (const [src, size] of [["https://pay.bank.test/form", 0], ["https://notbank.test/", 300]]) {
      const app = Object.assign(withBankInside(options, src, size), { inside: undefined });
      const { captured, said } = await take(app, "safari_screenshot");
      assert.deepEqual([captured, said], [SHOP, ""], src);
    }
  });
}

test("with a list, not even exact: true takes a picture before the extension said what the page shows", async () => {
  for (const profile of ["", "Work"]) {
    const unasked = await take(Object.assign(withBankInside({ profile }), { inside: null }), "safari_screenshot", { exact: true });
    assert.equal(unasked.drawn, SHOP);
    assert.match(unasked.said, /because it is not known whether it shows a site inside itself that the person at this Mac keeps agents out of\.[^:]*$/);
    const app = Object.assign(session({ profile, extension: new Error("Extension timeout after 10000ms"), onShow: true }), { keptOut: ["bank.test"] });
    const picture = await take(app, "safari_screenshot", { exact: true });
    assert.equal(picture.drawn, SHOP);
    assert.match(picture.said, /because it is not certain that its tab is on show\.[^:]*$/, "the way that was just taken is not named as the way out");
    assertUntouched(app, "safari_screenshot");
  }
});

// ---------- the whole page ----------

test("a whole page draws itself: a window shows only a part of it", async () => {
  for (const args of [{ fullPage: true }, { fullPage: true, exact: true }]) {
    for (const locked of [false, true]) { // an unlocked Mac would give no other picture
      const app = session({ onShow: true, locked });
      const picture = await take(app, "safari_screenshot", args);
      assert.deepEqual([picture.drawn, picture.height], [SHOP, 2400]);
      assert.match(picture.said, /because a window shows only a part of a page\. Videos, .* can be missing\.$/);
      assertUntouched(app, "safari_screenshot");
    }
  }
});

test("a whole page that could not be captured is drawn, and never a part of it given for the whole", async () => {
  const app = Object.assign(session({ ...WAYS["AppleScript alone"], onShow: true, darwin: 24 }), { unrecorded: "by id" });
  const picture = await take(app, "safari_screenshot", { fullPage: true });
  assert.deepEqual([picture.drawn, picture.height], [SHOP, 2400]);
  assert.match(picture.said, /because Safari's window could not be captured\./);
  assertAsBefore(app, "safari_screenshot");
});

test("a page longer than the picture says where the picture ends", async () => {
  for (const [name, args, most] of [["safari_screenshot", { fullPage: true }, 8000], ["safari_save_pdf", {}, 16000]]) {
    const app = session();
    app.window(11).tabs[1].page.document.documentElement.scrollHeight = 20000;
    const picture = await take(app, name, args);
    assert.equal(picture.height, most);
    assert.ok(picture.said.includes(`It ends after ${most} of the page's 20000 pixels.`), picture.said);
  }
});

test("up to macOS 15 the PDF of a tab on show is a capture, and the window gets its size back", async () => {
  for (const options of Object.values(WAYS)) {
    const app = session({ ...options, onShow: true, darwin: 24 });
    const picture = await take(app, "safari_save_pdf");
    assert.deepEqual([picture.captured, picture.height], [SHOP, 2500], "the window was as tall as the page");
    assert.equal(picture.said, `PDF saved to: ${PDF} (image-based, no focus stealing)`);
    assertAsBefore(app, "safari_save_pdf");

    const refused = session({ ...options, onShow: true, darwin: 24 });
    refused.unrecorded = true;
    assert.match((await take(refused, "safari_save_pdf")).said, /because Safari's window could not be captured\./);
    assertAsBefore(refused, "safari_save_pdf without Screen Recording");
  }
});

// The question would only bring up macOS's permission window, for windows that cannot be captured.
test("from macOS 26 on a whole page is drawn at once, and Safari is not asked about its windows", async () => {
  for (const options of Object.values(WAYS)) {
    for (const [onShow, locked] of [[true, false], [false, false], [true, true]]) {
      const app = session({ ...options, onShow, locked });
      const picture = await take(app, "safari_save_pdf");
      assert.equal(picture.drawn, SHOP);
      assert.equal(picture.said.split(". ")[0], `PDF saved to: ${PDF} (image-based)`);
      assert.match(picture.said, /because a window shows only a part of a page\./);
      assert.deepEqual(questions(app), []);
      assertUntouched(app, "safari_save_pdf");
    }
  }
  const alone = session({ ...WAYS["AppleScript alone"], onShow: true });
  assert.match((await take(alone, "safari_screenshot", { fullPage: true })).said, /because a window shows only a part of a page\./);
  assert.deepEqual(questions(alone), []);
  assertUntouched(alone, "safari_screenshot");
});

// ---------- an extension that does not answer, or does not capture ----------

// The second one is a tab that its page took to another site: the call may go on there with a new receipt.
test("when the extension does not say whether the tab is on show, no tab is switched", async () => {
  const app = session({ extension: new Error("Extension timeout after 10000ms") });
  const picture = await take(app, "safari_screenshot");
  assert.equal(picture.drawn, SHOP);
  assert.match(picture.said, /because it is not certain that its tab is on show\..* exact: true shows the tab/);
  assertUntouched(app, "safari_screenshot");
});

test("a refusal over the receipt is what the caller hears, and no picture is taken in another way", async () => {
  const refusal = "Tab safety: the receipt is not valid for this origin";
  for (const profile of ["", "Work"]) {
    for (const name of ["safari_screenshot", "safari_screenshot_element"]) {
      const app = session({ profile, extension: new Error(refusal) });
      const server = tools(app);
      await assert.rejects(take(app, name, { receipt: "R2" }, server), (err) => err.message.startsWith(refusal));
      assert.deepEqual(server.sent.map(({ type, receipt }) => [type, receipt]), [["get_tab_locus", "R2"]], name);
      assertUntouched(app, name);
    }
  }
});

// With the extension the pause answers its commands. Here nothing but safari.js itself can ask.
test("once the user has paused the agents there is no picture, not even one the page draws", async () => {
  for (const name of Object.keys(TOOLS)) {
    for (const onShow of [true, false]) {
      const app = Object.assign(session({ ...WAYS["AppleScript alone"], onShow, darwin: 24 }), { paused: true });
      await assert.rejects(take(app, name), { message: PAUSED }, name);
      assertUntouched(app, name);
    }
  }
});

test("an extension too old to say where its tab stands captures, as it always did", async () => {
  const app = session({ extension: "old" });
  assert.deepEqual(await take(app, "safari_screenshot"), { captured: SHOP, said: "" });
});

test("a capture the extension is refused is taken by macOS, or else drawn", async () => {
  // Without a profile AppleScript is next. From macOS 26 on it captures the screen, and cuts it.
  const app = Object.assign(session({ onShow: true }), { captureRefused: true });
  assert.deepEqual(await take(app, "safari_screenshot"), { captured: SHOP, height: 800, said: "" });

  for (const options of [{}, { profile: "Work" }]) {
    const drawn = Object.assign(session({ ...options, onShow: true }), { captureRefused: true, unrecorded: true });
    const picture = await take(drawn, "safari_screenshot");
    assert.equal(picture.drawn, SHOP);
    assert.match(picture.said, /because Safari's window could not be captured\./);

    drawn.window(11).tabs[1].page.cannotDraw = "a broken style"; // with the tab on show there is no other way
    await assert.rejects(take(drawn, "safari_screenshot"), options.profile
      ? { message: "the page could not draw itself: a broken style" }
      : /^Error: the page could not draw itself: a broken style\. Its window was not captured either: screencapture failed — macOS may not allow Safari MCP to record the screen\./);
  }
});

test("the agent's pointer is in no picture that macOS takes, and comes back after it", async () => {
  for (const onShow of [true, false]) {
    for (const drawn of [true, false]) {
      const app = Object.assign(session({ onShow, darwin: 24 }), { captureRefused: true });
      const { document } = app.window(11).tabs[1].page;
      for (const what of ["away", "back"]) {
        document.addEventListener(`safari-mcp-pointer-${what}`, (event) => { app.log.push(`pointer ${what}`); if (drawn) event.preventDefault(); });
      }
      assert.equal((await take(app, "safari_screenshot", { exact: true })).captured, SHOP);
      assert.equal(app.waits.includes(50), drawn, "the page is painted without it first");
      await new Promise((resolve) => setImmediate(resolve));
      const steps = app.log.filter((line) => /^(pointer|select|capture|give back)/.test(line)).map((line) => line.replace(/ (by|window|the|\d).*/, ""));
      assert.deepEqual(steps, onShow ? ["pointer away", "capture", "pointer back"] : ["pointer away", "select", "capture", "give back", "pointer back"]);
    }
  }
});

test("an element is brought into view before its window is captured: a window shows no more", async () => {
  const app = session({ ...WAYS["AppleScript alone"], onShow: true, darwin: 24 });
  assert.equal((await take(app, "safari_screenshot_element")).captured, SHOP);
  assert.equal(app.window(11).tabs[1].page.inView, "go");
});

test("a drawing that did not reach the page is tried again, and gives a picture", async () => {
  const app = Object.assign(session(), { drops: 1 });
  const picture = await take(app, "safari_screenshot");
  assert.equal(picture.drawn, SHOP);
  assert.match(picture.said, /because another tab is on show in its window/);
  assertUntouched(app, "safari_screenshot");
});

test("each step of a drawing goes to the tab the call names, beside the page where the page refuses scripts", async () => {
  for (const strict of [false, true]) {
    for (const name of ["safari_screenshot", "safari_screenshot_element"]) {
      const app = Object.assign(session(), { strict });
      const server = tools(app);
      assert.equal((await take(app, name, { receipt: "R9" }, server)).drawn, SHOP, name);
      assert.ok(server.sent.length > 3 && server.sent.every((c) => c.receipt === "R9" && c.sessionId === "S:c"), "a step without the call's tab");
      assert.deepEqual([...new Set(server.sent.filter((c) => c.type === "evaluate").map((c) => c.frame))], strict ? [undefined, 0] : [undefined]);
    }
  }
});
