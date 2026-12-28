/**
 * Safari does not let the extension work on websites until the person has allowed it, and it forgets
 * their answer when the app is replaced. The extension says so in each answer. The server took that for
 * a broken extension: safari_setup said "ready", safari_doctor had nothing to complain about, and each
 * call ended in an error of AppleScript, or in "profile extension unavailable".
 *
 * The real server and the real scripts of the extension, on a Mac and in a Safari of stand-ins.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeSafari, startExtension, until } from "./extension-lab.mjs";
import { fakeMac, freePort, serverCopy, startServer } from "./server-lab.mjs";

const POPUP = { url: "safari-web-extension://0123ABCD-test/popup/popup.html" };

async function together(t, { profile = "", stored = {} } = {}) {
  const mac = fakeMac(t);
  mac.installApp();
  mac.allows({ automation: 0, accessibility: true, screenRecording: true });
  const port = await freePort();
  const env = profile ? { SAFARI_PROFILE: profile } : {};
  const cwd = serverCopy(t, mac);
  const server = await startServer(t, mac, { port, cwd, env });
  const safari = fakeSafari({ sites: "unknown" });
  t.after(() => safari.quit());
  Object.assign(safari.kept.local, stored);
  safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) });
  startExtension({ safari, bridges: [{ base: `http://127.0.0.1:${port}`, token: mac.secret(".safari-mcp-bridge-token") }] });
  return { mac, server, safari, another: () => startServer(t, mac, { port, cwd, env }) };
}

const doctor = async (server) => (await server.call("safari_doctor")).content[0].text;
/** Every kind of call: about no tab, about a new one, about one that was open before. */
const calls = (receipt) => [
  ["safari_list_tabs", {}], ["safari_new_tab", { url: "https://shop.example/cart" }], ["safari_read_page", { receipt }],
  ["safari_click", { receipt, selector: "#buy" }], ["safari_evaluate", { receipt, script: "document.title" }],
  ["safari_screenshot", { receipt }], ["safari_run_script", { receipt, steps: [{ do: "click", selector: "#buy" }] }],
];

for (const profile of ["", "Work"]) {
  test(`setup, the doctor and every call say the one thing to do${profile && ", also in a profile"}`, { timeout: 90_000 }, async (t) => {
    const { mac, server, safari } = await together(t, { profile, stored: profile ? { mcpVerifiedProfile: profile } : {} });
    await server.logs(/Extension connected/);
    safari.decide("granted");
    const opened = (await server.call("safari_new_tab", { url: "https://shop.example/" })).content[0].text;
    const receipt = /"receipt":\s*"([^"]+)"/.exec(opened)?.[1];
    assert.ok(receipt, opened);

    safari.decide("unknown"); // the app is replaced
    const toDo = await server.ask("safari_setup");
    assert.equal(toDo.step, "turn_on", JSON.stringify(toDo));
    assert.match(toDo.say, new RegExp(`^Click the Safari MCP icon in ${profile ? `the toolbar of a "${profile}" window of Safari` : "Safari's toolbar"}, then "allow all sites"`));
    assert.match(await doctor(server),
      /^❌ Safari extension: connected, but Safari does not let it work on websites yet\.\n {3}→ Call safari_setup: .* Click the Safari MCP icon/m);

    const before = mac.started().length;
    for (const [name, input] of calls(receipt)) {
      const { content: [{ text }], isError } = await server.call(name, input);
      assert.equal(isError, true, `${name}: ${text}`);
      assert.match(text, /SITE_ACCESS_NEEDED: \w+ did not start, because Safari does not let Safari MCP work on websites\. .* safari_setup tells when it is done\./, name);
    }
    const roundabout = mac.started().slice(before).filter((line) => /^(?:osascript|open|screencapture)/.test(line));
    assert.deepEqual(roundabout, [], "what the person has not allowed is not done another way");
    assert.deepEqual(safari.seen.asked, [], "Safari's own question comes up only when the person clicks");

    safari.decide("granted");
    assert.equal((await server.ask("safari_setup")).step, "ready");
    assert.doesNotMatch(await doctor(server), /❌/);
    const { content: [{ text }], isError } = await server.call("safari_read_page", { receipt });
    assert.ok(!isError && text.includes("shop.example"), text);
  });
}

test("a second server hears it from the first", { timeout: 90_000 }, async (t) => {
  const { server, safari, another } = await together(t);
  await server.logs(/Extension connected/);
  const second = await another();
  await second.logs(/in use — will proxy/);
  assert.match((await second.ask("safari_setup")).say, /"allow all sites"/);
  safari.decide("granted");
  assert.equal((await second.ask("safari_setup")).step, "ready");
});

test("a profile that was never proven: its button offers what it takes, and then it is the one", { timeout: 90_000 }, async (t) => {
  const { mac, server, safari } = await together(t, { profile: "Work" });
  const popup = () => safari.deliver({ action: "getStatus" }, POPUP);
  await until(async () => (await popup()).perhaps, "the panel to offer it");
  assert.equal((await popup()).connected, false);

  // Safari names the window that holds the page with the mark of this extension.
  writeFileSync(join(mac.bin, "osascript"), '#!/bin/sh\ncase "$*" in *isProfileWindow*) echo match ;; esac\n');
  safari.decide("granted");
  await server.logs(/connected and profile-verified/);
  await until(async () => (await popup()).connected, "the profile to be the one");
  assert.equal((await popup()).perhaps, false);
});
