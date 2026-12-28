/**
 * SAFARI_MCP_EXTENSION_ONLY=1: Safari MCP works through its Safari extension and nothing else, so
 * macOS never asks the person for a permission. The server here is the real one, in a copy whose
 * ways to Safari are all stand-ins that write down that they were started.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { NEEDS_MORE_THAN_THE_EXTENSION } from "../src/extension-only.js";
import { fakeExtension, fakeMac, freePort, serverCopy, startServer, until } from "./server-lab.mjs";

const RECEIPT = "receipt-of-the-tab-0123456789";
const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";
const PAGE = "https://example.com/";
// Each of these makes macOS ask the person: may it control Safari, may it record the screen, may it
// read the data of another program. The helper does the first two for the server.
const ASKS = /^(osascript|screencapture|sqlite3|safari-helper)\b/;

/** An extension with one page in it, which cannot be captured and draws itself instead. */
function extensionWithPage(port, key) {
  const commands = [];
  const extension = fakeExtension({
    port, key,
    run: ({ type, payload }) => {
      commands.push({ type, payload });
      if (type === "new_tab") return { result: { tabIndex: 2, url: payload.url, receipt: RECEIPT } };
      if (type === "screenshot") return { result: "__SCREENSHOT_PERMISSION_DENIED__" };
      if (type === "read_page") return { result: { title: "Example", url: PAGE, text: "Words of the page" } };
      if (type !== "evaluate") return { result: `${type} done` };
      if (/\.take\(\)/.test(payload.script)) return { result: JSON.stringify({ state: "done", data: PICTURE }) };
      if (/(\?|return )!!window\[/.test(payload.script)) return { result: "true" }; // it has the code to draw itself with
      if (/placeForFile/.test(payload.script)) return { result: JSON.stringify({ how: "itself", on: "INPUT#f", field: "INPUT#f", accept: "", off: false, had: [] }) };
      if (/giveFile/.test(payload.script)) return { result: JSON.stringify({ holds: 0, before: { pictures: 0, names: 0 }, shown: null }) };
      return { result: "{}" };
    },
  });
  return Object.assign(extension, { commands, types: () => commands.map(({ type }) => type) });
}

test("with the extension and nothing else the tools work, and nothing starts that macOS asks about", { timeout: 120_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  const extension = extensionWithPage(port, mac.secret(".safari-mcp-bridge-token"));
  t.after(() => extension.stop());
  assert.equal(await extension.connect(), 200);
  /** What a tool answers, and what the extension was asked for it. */
  const tool = async (name, input) => {
    const from = extension.commands.length;
    const { content, isError } = await server.call(name, input);
    return { failed: isError === true, text: content[0].text || "", content, asked: extension.commands.slice(from) };
  };

  await t.test("the page the person has open is read without a tab of its own", async () => {
    const { text, asked } = await tool("safari_read_page", {});
    assert.match(text, /Words of the page/);
    assert.equal(asked[0].payload.receipt, undefined);
  });

  await t.test("a tab, its page and its scripts", async () => {
    assert.equal(JSON.parse((await tool("safari_new_tab", { url: PAGE })).text).receipt, RECEIPT);
    assert.equal((await tool("safari_click", { selector: "#go" })).text, "click done");
    const meta = await tool("safari_extract_meta", { receipt: RECEIPT });
    assert.equal(meta.failed, false, meta.text);
    assert.equal(meta.asked[0].payload.receipt, RECEIPT);
    const steps = await tool("safari_run_script", { steps: [{ action: "getElementInfo", args: { selector: "h1" } }, { action: "scroll", args: {} }] });
    assert.deepEqual(steps.asked.map(({ type }) => type), ["get_element", "scroll"], steps.text);
  });

  await t.test("a picture and a PDF are drawn by the page", async () => {
    const picture = await tool("safari_screenshot", { receipt: RECEIPT });
    assert.equal(picture.content[0].data, PICTURE, picture.text);
    const path = join(mac.home, "page.pdf");
    const pdf = await tool("safari_save_pdf", { path });
    assert.equal(pdf.failed, false, pdf.text);
    assert.match(pdf.text, /drawn by the page itself/i);
    assert.doesNotMatch(pdf.text, /locked/); // it is the mode that asks for it, also while the screen is locked
    assert.equal(readFileSync(path).subarray(0, 5).toString(), "%PDF-");
  });

  await t.test("a real click is done with page events, or refused when only a real one will do", async () => {
    for (const [name, input, does] of [
      ["safari_native_click", { selector: "#go" }, "click"],
      ["safari_native_click", { selector: "#go", doubleClick: true }, "double_click"],
      ["safari_native_hover", { selector: "#go" }, "hover"],
      ["safari_native_keyboard", { key: "enter" }, "press_key"],
      ["safari_native_type", { value: "hello" }, "type_text"],
    ]) {
      const done = await tool(name, input);
      assert.equal(done.failed, false, done.text);
      assert.equal(done.asked.at(-1).type, does);
      assert.match(done.text, /\[Extension-only mode: done with page events \(isTrusted=false\), not native input\./);
      const refused = await tool(name, { ...input, requireTrusted: true });
      assert.equal(refused.failed, true);
      assert.match(refused.text, /^EXTENSION_ONLY: A real mouse click or key press needs a permission from macOS, .*so it was not done\.$/);
      assert.ok(!refused.asked.some(({ type }) => type === does), "it was done all the same");
    }
  });

  await t.test("the size of the window stays as it is, and the answer says why", async () => {
    for (const [name, input] of [["safari_resize", { width: 800, height: 600 }], ["safari_emulate", { device: "iphone-air" }], ["safari_reset_emulation", {}]]) {
      const { failed, text, asked } = await tool(name, input);
      assert.equal(failed, true, name);
      assert.match(text, /^EXTENSION_ONLY: Resizing Safari's window .*needs a permission from macOS/);
      assert.deepEqual(asked, [], `${name} changed something in the page before it gave up`);
    }
  });

  await t.test("a file goes to the page, never through the Mac's own window", async () => {
    const filePath = join(mac.home, "note.txt");
    writeFileSync(filePath, "hello");
    const forced = await tool("safari_upload_file", { selector: "input", filePath, forceNative: true });
    assert.equal(forced.failed, true);
    assert.match(forced.text, /^EXTENSION_ONLY: Choosing the file in the Mac's own window \(forceNative\) needs a permission from macOS/);
    assert.deepEqual(forced.asked, []);
    // The page emptied its field again. Safari MCP used to open the Mac's own window then, also after an upload that had worked.
    const { text, failed } = await tool("safari_upload_file", { selector: "input", filePath });
    assert.equal(failed, false, text);
    assert.match(text, /^Uploaded: note\.txt \(5 bytes\) went into INPUT#f, and the page has emptied the field again\./);
  });

  await t.test("setup and doctor look without asking", async () => {
    assert.equal(JSON.parse((await tool("safari_setup", {})).text).step, "ready");
    const { failed, text } = await tool("safari_doctor", {});
    assert.equal(failed, false, text);
  });

  await server.stop();
  assert.deepEqual(extension.commands.at(-1), { type: "close_tab", payload: { ...extension.commands.at(-1).payload, receipt: RECEIPT } },
    "the tab it opened stayed open");
  assert.deepEqual(mac.started().filter((line) => ASKS.test(line)), []);
});

test("somebody who has not connected the extension yet hears the next step at once", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const server = await startServer(t, mac, { port: await freePort(), cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  const startedAt = Date.now();
  for (const [name, input] of [["safari_new_tab", { url: PAGE }], ["safari_read_page", {}]]) {
    const { content, isError } = await server.call(name, input);
    assert.equal(isError, true);
    assert.match(content[0].text, /(so nothing was done|^Nothing ran)\..*\bsafari_(setup|doctor)\b/s);
  }
  assert.ok(Date.now() - startedAt < 10_000, `it took ${Date.now() - startedAt} ms`);
  await server.stop();
  assert.deepEqual(mac.started().filter((line) => ASKS.test(line)), []);
});

test("where the extension worked before, a call waits for it to wake up, and nothing that macOS asks about wakes it", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  mkdirSync(join(mac.home, ".safari-mcp"), { recursive: true });
  writeFileSync(join(mac.home, ".safari-mcp", "setup.json"), JSON.stringify({ v: 1, connected: { "": { at: Date.now() - 60_000, build: "2.10.38" } } }));
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  const extension = extensionWithPage(port, await until("the key", () => existsSync(join(mac.home, ".safari-mcp-bridge-token")) && mac.secret(".safari-mcp-bridge-token")));
  t.after(() => extension.stop());
  const opened = server.ask("safari_new_tab", { url: PAGE });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual(extension.types(), []);
  assert.equal(await extension.connect(), 200);
  assert.equal((await opened).receipt, RECEIPT);

  // Between two calls Safari lets it fall asleep again.
  extension.sleep();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const clicked = server.call("safari_click", { selector: "#go", receipt: RECEIPT });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.ok(!extension.types().includes("click"));
  assert.equal(await extension.connect(), 200);
  assert.equal((await clicked).content[0].text, "click done");
  await server.stop();
  assert.deepEqual(mac.started().filter((line) => ASKS.test(line)), []);
});

test("a named profile wins over the mode, and the log says so", () => {
  const ask = (env) => execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { EXTENSION_ONLY, needsMacPermission } from "./src/extension-only.js"; needsMacPermission("Nothing"); console.log(EXTENSION_ONLY)`],
  { cwd: fileURLToPath(new URL("../", import.meta.url)), env: { PATH: process.env.PATH, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  assert.equal(ask({}), "false");
  assert.equal(ask({ SAFARI_MCP_EXTENSION_ONLY: "0" }), "false");
  assert.equal(ask({ SAFARI_MCP_EXTENSION_ONLY: "1", SAFARI_PROFILE: "Work" }), "false");
  assert.throws(() => ask({ SAFARI_MCP_EXTENSION_ONLY: "1" }), /EXTENSION_ONLY: Nothing needs a permission from macOS/);
});

test("the few tools that need more are tools that exist", async (t) => {
  const mac = fakeMac(t);
  const server = await startServer(t, mac, { port: await freePort(), cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  const names = new Set((await server.client.listTools()).tools.map(({ name }) => name));
  for (const { tools } of NEEDS_MORE_THAN_THE_EXTENSION) for (const name of tools) assert.ok(names.has(name), name);
});
