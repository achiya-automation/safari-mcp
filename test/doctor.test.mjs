#!/usr/bin/env node
/**
 * safari_doctor: the extension first, then what only a few tools need.
 *
 * It used to run six checks about macOS permissions and helper programs. Somebody who had turned the
 * extension on, which is all that nearly every tool needs, read "2/6 checks passed" and was sent to
 * four places in System Settings, and one of the checks made macOS ask whether a program they had
 * never heard of may control Safari. The extension was not among the six.
 *
 * Run:  node --test test/doctor.test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { doctorReport } from "../src/doctor.js";
import { fakeExtension, fakeMac, freePort, serverCopy, startServer, until } from "./server-lab.mjs";

const HIDDEN_SETTING = "Allow JavaScript from Apple Events";
const connected = { connected: true, quiet: false, say: "", where: "Safari MCP works in the Safari profile it was turned on in." };
const missing = { connected: false, quiet: false, say: "Open the Safari MCP app and click its button.", where: "" };
const nothingAllowed = { automation: { state: "unasked" }, helper: { accessibility: false, screenRecording: false } };
const report = (facts) => doctorReport({ extension: connected, safariOpen: true, extensionOnly: false, ...nothingAllowed, ...facts });
/** The checks of a report, without what follows them. */
const checks = (text) => text.split("\n").filter((line) => /^(✅|❌| {3}→)/.test(line));

test("the extension is on and nothing else: every check passes, and what is off is no fault", () => {
  const text = report({});
  assert.match(text, /^Safari MCP doctor — 2\/2 checks passed\n/);
  assert.deepEqual(checks(text), ["✅ Safari extension: connected. Safari MCP works in the Safari profile it was turned on in.", "✅ Safari: open."]);
  assert.doesNotMatch(text, /❌|fail|denied|→/i);
  // Each permission says what it is for and that it is off, and the hidden setting is not to be turned on.
  assert.match(text, /What is off here is no fault/);
  assert.match(text, /^• Automation: not asked yet\. macOS asks once, .*: safari_native_\*, safari_resize, /m);
  assert.match(text, /^• Accessibility: off, for safari_native_\*, safari_upload_file with forceNative\. To turn it on: System Settings/m);
  assert.match(text, /^• Screen Recording: off, for screenshots while the extension is not connected; .*\. To turn it on: System Settings/m);
  assert.match(text, new RegExp(`^• "${HIDDEN_SETTING}" .* With the extension nothing else needs it\\.$`, "m"));
});

test("while the extension is missing it is the first thing said, with the one next step", () => {
  const [first, step, ...others] = checks(report({ extension: missing }));
  assert.equal(first, "❌ Safari extension: not connected.");
  assert.equal(step, "   → Call safari_setup: it goes through it with the person. The next step is: Open the Safari MCP app and click its button.");
  assert.deepEqual(others, ["✅ Safari: open."]);
});

test("an extension that does not answer for a moment is not called missing", () => {
  const [first, step] = checks(report({ extension: { ...missing, quiet: true } }));
  assert.equal(first, "❌ Safari extension: no answer right now.");
  assert.match(step, /Call safari_setup: it waits for the extension/);
});

test("connected, and Safari does not let it work on websites: not a pass, and not \"not connected\"", () => {
  const say = 'Click the Safari MCP icon in Safari\'s toolbar, then "allow all sites".';
  assert.deepEqual(checks(report({ extension: { ...connected, noSites: true, say } })), [
    "❌ Safari extension: connected, but Safari does not let it work on websites yet.",
    `   → Call safari_setup: it goes through it with the person. The next step is: ${say}`,
    "✅ Safari: open.",
  ]);
});

test("Safari is closed: one thing to do, not two", () => {
  const said = checks(report({ extension: missing, safariOpen: false, automation: { state: "closed" } }));
  assert.equal(said.filter((line) => line.startsWith("   →")).length, 1);
  assert.equal(said.at(-1), "   → Open Safari. The extension connects by itself then.");
});

test("with a profile, Automation is what every tool needs, so it is a check", () => {
  const profile = (automation) => checks(report({ profile: "Work", provesProfile: true, automation })).slice(2);
  assert.deepEqual(profile({ state: "allowed" }), ['✅ Automation: allowed, so Safari says which window belongs to the profile "Work".']);
  const [denied, where] = profile({ state: "denied" });
  assert.match(denied, /^❌ Automation: macOS does not let Safari MCP ask Safari which window belongs to the profile "Work"\.$/);
  assert.match(where, /System Settings > Privacy & Security > Automation: turn on Safari under the program that started Safari MCP \(the AI app, the terminal, or node\), or under safari-helper if that is in the list\.$/);
  assert.match(profile({ state: "unasked" }).join("\n"), /^❌ Automation: macOS has not asked yet .*\n {3}→ It asks as soon as the extension connects\. The answer is Allow\.$/);
  assert.match(profile({ state: "allowed", why: "AppleEvent timed out" }).join("\n"), /did not answer \(AppleEvent timed out\)/);
  assert.deepEqual(profile({ state: "closed" }), []);
  // A second server on this Mac does not ask Safari itself, so there it is for a few tools only.
  const second = report({ profile: "Work", provesProfile: false, automation: { state: "denied" } });
  assert.match(second, /^Safari MCP doctor — 2\/2 checks passed/);
  assert.match(second, /^• Automation: off, for .*\. To turn it on: /m);
  assert.doesNotMatch(second, new RegExp(HIDDEN_SETTING), "with a profile nothing goes through that setting");
});

// macOS counts what safari-helper does against the program that started the server. Somebody who was
// told to turn on safari-helper looked for a name that is not in the list.
test("a permission is asked for the program that macOS counts it against", () => {
  const place = (facts, name) => report(facts).split("\n").find((line) => line.startsWith(`• ${name}: off, for `))?.split(". To turn it on: ")[1];
  const starter = "the program that started Safari MCP (the AI app, the terminal, or node)";
  assert.equal(place({}, "Accessibility"), 'System Settings > Privacy & Security > Accessibility (macOS 27 calls it "Device Control and Data Access"): ' +
    `turn on ${starter}, or add it with + if it is missing, and turn on safari-helper too if it is in the list.`);
  assert.equal(place({}, "Screen Recording"), `System Settings > Privacy & Security > Screen & System Audio Recording: turn on ${starter}.`);
  // A server that starts at login knows its program by name.
  const launcher = "node at /opt/node (this server runs under launchd)";
  for (const name of ["Accessibility", "Screen Recording"]) assert.match(place({ launcher }, name), /: turn on node at \/opt\/node \(this server runs under launchd\)[.,]/, name);
});

test("extension-only mode: no permission is spoken of, only the tools that would need one", () => {
  const text = report({ extensionOnly: true, automation: null, helper: null, macos: "macOS 27.3", staleNode: "This server still runs node from /gone" });
  assert.match(text, /^Safari MCP doctor — 2\/2 checks passed/);
  assert.match(text, /^• safari_native_\* \(a real mouse click, a real key press\): done with page events instead\.$/m);
  assert.match(text, /^• safari_resize, safari_emulate, safari_reset_emulation \(the size of Safari's window\): not done\.$/m);
  assert.match(text, /^• safari_upload_file with forceNative .*: not done; without forceNative the page gets the file\.$/m);
  assert.doesNotMatch(text, /System Settings|Automation|Accessibility|Screen Recording|save_pdf|run_script|macOS 27|\/gone/);
});

test("a helper that does not answer, or is signed as another program, is said where it matters", () => {
  const silent = report({ helper: { error: "preflight timeout" } });
  assert.match(silent, /^Safari MCP doctor — 2\/2 checks passed/);
  assert.match(silent, /^• Accessibility: unknown, because safari-helper does not answer, for safari_native_\*/m);
  assert.match(silent, /^• safari-helper, .* does not answer \(preflight timeout\)\. It starts again by itself; if this stays, reinstall Safari MCP\.$/m);
  const signed = report({ helper: { accessibility: true, screenRecording: true, signedAs: "a.out", sign: "codesign -s - x" } });
  assert.match(signed, /^• Accessibility: allowed, for safari_native_\*, .*\.$/m);
  assert.match(signed, /signed as "a\.out", not as the package signs it, so a permission given to safari-helper itself can be lost\. To sign it again: codesign -s - x$/m);
});

test("without the extension the hidden setting matters, so its state is told", () => {
  assert.match(report({ extension: missing, pageScripts: false }), new RegExp(`"${HIDDEN_SETTING}".* It is off\\.$`, "m"));
  assert.match(report({ extension: missing, pageScripts: true }), new RegExp(`"${HIDDEN_SETTING}".* It is on\\.$`, "m"));
});

test("a pause stands right under the checks, because it stops every tool", () => {
  const lines = report({ pause: ["", "⏸  Pause: ON"] }).split("\n");
  assert.equal(lines.indexOf("⏸  Pause: ON"), lines.indexOf("✅ Safari: open.") + 2);
});

test("whether the Mac is locked, and whether a tab of the person's may be used", () => {
  assert.match(report({ locked: true }), /^🔒 Screen: locked — page tools keep working, .*safari_native_\* fall back to page events/m);
  assert.match(report({ locked: false }), /^🔓 Screen: unlocked/m);
  // The setting acts only where AppleScript switches. The line promised a tab that the extension never gives.
  const adoption = (facts) => report(facts).split("\n").find((line) => line.startsWith("ℹ️ Tab adoption (SAFARI_MCP_ALLOW_USER_TABS): "));
  assert.match(adoption({ userTabs: true, extension: missing }), /: ON — while the extension is not connected, safari_switch_tab may take over a tab you already had open\./);
  for (const facts of [{}, { extension: missing, profile: "Work" }, { extension: missing, extensionOnly: true }]) {
    assert.match(adoption({ userTabs: true, ...facts }), /: ON, but it changes nothing here — /, JSON.stringify(facts));
  }
  assert.match(adoption({ userTabs: false }), /: off \(default\) — the session acts only on tabs it opened itself\.$/);
});

// SAFARI_MCP_RAISE_ON_NAVIGATE=1 is for agents that show a page to somebody. With the extension nothing came
// to the front, and nothing said why.
test("a setting that brings Safari to the front says where it acts, and only when it is on", () => {
  const front = (facts) => report(facts).split("\n").filter((line) => line.includes("SAFARI_MCP_RAISE_ON_NAVIGATE"));
  assert.deepEqual(front({}), []);
  const [acts, ...more] = front({ raises: true, extension: missing });
  assert.match(acts, /: ON \u2014 while the extension is not connected, safari_navigate and safari_navigate_and_read bring Safari to the front\.$/);
  assert.deepEqual(more, []);
  for (const facts of [{}, { extension: missing, profile: "Work" }, { extension: missing, extensionOnly: true }]) {
    assert.match(front({ raises: true, ...facts }).join("\n"), /: ON, but nothing comes to the front here \u2014 .* `npx safari-mcp show-tabs` /, JSON.stringify(facts));
  }
});

test("a Safari that macOS slows down is told apart from one that does not work", () => {
  assert.match(report({ resting: true }), /^🐢 Safari: macOS slows it down right now, .* Every tool works, and a call can take longer\.$/m);
  assert.match(report({ resting: true }), /^Safari MCP doctor — 2\/2 checks passed\n/);
  for (const resting of [false, null]) assert.doesNotMatch(report({ resting }), /slows/);
});

// ── The real server, on a Mac of stand-ins ──────────────────────────────────

const doctor = async (server) => (await server.call("safari_doctor")).content[0].text;

test("the server's own report: all is well with the extension alone, and the look makes macOS ask nothing", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mac.allows({ automation: -1744 });
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac) });
  const extension = fakeExtension({ port, key: mac.secret(".safari-mcp-bridge-token") });
  t.after(() => extension.stop());
  assert.equal(await extension.connect(), 200);

  // On a slow machine the look can come before the extension's first question for work.
  const text = await until("the extension's first poll", async () => {
    const said = await doctor(server);
    return !said.includes("no worker connected") && said;
  });
  assert.match(text, /^Safari MCP doctor — 2\/2 checks passed\n/);
  assert.doesNotMatch(text, /❌/);
  assert.match(text, /^• Automation: not asked yet\./m);
  assert.match(text, /^• Accessibility: off, /m);
  assert.match(text, /^🔌 Extension bridge\n {3}connected — worker [0-9a-f]{8}/m);
  // The question whether it may control Safari is put to macOS. Safari itself is asked nothing.
  const asked = mac.started().filter((line) => line.startsWith("osascript"));
  assert.ok(asked.length > 0, "macOS was not asked");
  assert.deepEqual(asked.filter((line) => !line.startsWith("osascript -l JavaScript -e ObjC.import")), []);
});

test("the server's own report: with the extension a page opens in the background, also where SAFARI_MCP_RAISE_ON_NAVIGATE is on", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mac.allows({ automation: 0 });
  // What this Mac is asked, in full: the log of the stand-ins keeps only the first line of a script.
  const asked = join(mac.home, "asked");
  writeFileSync(asked, "");
  writeFileSync(join(mac.bin, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${asked}"\n`);
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_RAISE_ON_NAVIGATE: "1" } });
  const navigate = async () => {
    writeFileSync(asked, "");
    await server.call("safari_navigate", { url: "https://shop.example/cart" });
    return /^\s*activate$/m.test(readFileSync(asked, "utf8"));
  };
  await server.call("safari_new_tab", { url: "https://shop.example/" }); // a session without a page navigates nowhere
  assert.equal(await navigate(), true, "without the extension Safari comes to the front");
  assert.match(await doctor(server), /SAFARI_MCP_RAISE_ON_NAVIGATE\): ON \u2014 /);

  const sent = [];
  const run = ({ type }) => { sent.push(type); return { result: { title: "Cart", url: "https://shop.example/cart" } }; };
  const extension = fakeExtension({ port, key: mac.secret(".safari-mcp-bridge-token"), run });
  t.after(() => extension.stop());
  assert.equal(await extension.connect(), 200);
  assert.equal(await navigate(), false, "with it nothing does");
  assert.ok(sent.includes("navigate"), "the page went through the extension");
  assert.match(await doctor(server), /SAFARI_MCP_RAISE_ON_NAVIGATE\): ON, but nothing comes to the front here \u2014 /);
});

test("the server's own report: a profile needs Automation, and an extension that sleeps is waited for", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mac.allows({ automation: 0, accessibility: true, screenRecording: true });
  mkdirSync(join(mac.home, ".safari-mcp"), { recursive: true });
  writeFileSync(join(mac.home, ".safari-mcp", "setup.json"), JSON.stringify({ v: 1, connected: { Work: { at: Date.now() - 60_000, build: "2.10.38" } } }));
  const server = await startServer(t, mac, { port: await freePort(), cwd: serverCopy(t, mac), env: { SAFARI_PROFILE: "Work" } });

  const text = await doctor(server);
  assert.match(text, /^Safari MCP doctor — 2\/3 checks passed\n/);
  assert.deepEqual(checks(text), [
    "❌ Safari extension: no answer right now.",
    "   → Call safari_setup: it waits for the extension, and says what to do if it stays away.",
    "✅ Safari: open.",
    '✅ Automation: allowed, so Safari says which window belongs to the profile "Work".',
  ]);
  assert.match(text, /^• Accessibility: allowed, /m);
  assert.doesNotMatch(text, /slows/);

  // With every window covered Safari gets what background work gets.
  const ps = join(mac.bin, "ps");
  writeFileSync(ps, '#!/bin/sh\ncase "$*" in "-o pri= -p "*) echo "   4" ;; *) exec /bin/ps "$@" ;; esac\n');
  chmodSync(ps, 0o755);
  mac.allows({ automation: -1743 });
  assert.match(await doctor(server), /^🐢 Safari: macOS slows it down right now/m);
  assert.match(await doctor(server), /^❌ Automation: macOS does not let Safari MCP ask Safari which window belongs to the profile "Work"\.\n {3}→ System Settings/m);
});

test("the server's own report: a Safari that is closed stays closed", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mac.safari(false);
  // This profile cannot do without Automation, and macOS does not say whether it is allowed. Asking Safari
  // would tell, and would open it.
  const server = await startServer(t, mac, { port: await freePort(), cwd: serverCopy(t, mac), env: { SAFARI_PROFILE: "Work" } });

  assert.match(await doctor(server), /^❌ Safari: closed\.\n {3}→ Open Safari\./m);
  assert.deepEqual(mac.started().filter((line) => line.startsWith("osascript")), []);
});

// The command named one of its two files without a folder. Typed anywhere else it ended with "cannot
// read entitlement data" and signed nothing.
const darwin = process.platform === "darwin";
/** Types a printed command in another folder, and says how the file it names is signed afterwards. */
const typed = (command) => {
  const { status, stderr } = spawnSync("/bin/sh", ["-c", command], { cwd: "/", encoding: "utf8" });
  assert.equal(status, 0, stderr);
  return /Identifier=(.+)/.exec(spawnSync("codesign", ["-d", "--verbose=2", /"([^"]+)"$/.exec(command)[1]], { encoding: "utf8" }).stderr)[1];
};

test("the command that signs the helper again works in any folder", { timeout: 60_000, skip: !darwin && "codesign is a program of macOS" }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mac.allows({ automation: 0, accessibility: true });
  const folder = `${serverCopy(t, mac)} of mine`; // like "Application Support", a name with a space
  renameSync(folder.replace(/ of mine$/, ""), folder);
  copyFileSync(new URL("../safari-helper.entitlements", import.meta.url), join(folder, "safari-helper.entitlements"));
  execFileSync("codesign", ["-s", "-", "--identifier", "a.out", join(folder, "safari-helper")], { stdio: "ignore" });
  const server = await startServer(t, mac, { port: await freePort(), cwd: folder });

  const command = /^• safari-helper is signed as "a\.out".* To sign it again: (.+)$/m.exec(await doctor(server))?.[1];
  assert.ok(command, "the doctor did not say how to sign it again");
  assert.equal(typed(command), "com.achiya-automation.safari-mcp");
  assert.doesNotMatch(await doctor(server), /To sign it again/);
});

test("the installation prints the same command, when signing did not work there", { skip: !darwin && "codesign is a program of macOS" }, (t) => {
  const mac = fakeMac(t);
  const folder = join(mac.home, "a package");
  mkdirSync(join(folder, "scripts"), { recursive: true });
  for (const name of ["scripts/postinstall.cjs", "safari-helper.entitlements"]) copyFileSync(new URL(`../${name}`, import.meta.url), join(folder, name));
  writeFileSync(join(folder, "safari-helper"), "#!/bin/sh\n");
  // Signs nothing and says that all went well, which is the case the message is for.
  writeFileSync(join(mac.bin, "codesign"), '#!/bin/sh\n[ "$1" = -d ] && echo "Identifier=a.out" >&2\nexit 0\n');
  chmodSync(join(mac.bin, "codesign"), 0o755);
  const { stderr } = spawnSync(process.execPath, [join(folder, "scripts", "postinstall.cjs")], { cwd: "/", encoding: "utf8", env: { ...mac.env, CI: "1" } });
  // eslint-disable-next-line no-control-regex -- the colors of a terminal
  const command = /(codesign -s .+"[^"]+safari-helper")/.exec(stderr.replace(/\x1b\[\d+m/g, ""))?.[1];
  assert.ok(command, stderr);
  assert.equal(typed(command), "com.achiya-automation.safari-mcp");
});
