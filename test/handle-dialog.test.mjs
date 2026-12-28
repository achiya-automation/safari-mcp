/**
 * safari_handle_dialog answers one dialog, and says which (dialogs.js).
 *
 * It put an answer of its own on alert, confirm and prompt, and each of them waited by itself for good: after "accept" for
 * the notice that follows "Save", a later "Delete everything?" was confirmed without a word, and a text that was meant for
 * one prompt went into every later one when the tool had been called twice.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createDialogs } from "../src/dialogs.js";
import { startSafari } from "./fake-extension.mjs";
import { pageLab } from "./page-lab.mjs";

/** A page whose own dialogs write down that they opened, and a clock in the hands of the test. */
function page(html = "<p>Hello</p>", options = {}) {
  const lab = pageLab(html, ["handleDialog"], options);
  const { window } = lab;
  const opened = [];
  const own = {};
  const give = (view) => {
    for (const [kind, gives] of [["alert", undefined], ["confirm", false], ["prompt", null]]) {
      view[kind] = own[kind] ||= (said) => { opened.push(`${kind}: ${said}`); return gives; };
    }
  };
  give(window);
  let time = 1000;
  Object.defineProperty(window.performance, "now", { value: () => time });
  return { ...lab, opened, own, give, handleDialog: lab.tools.handleDialog, later: (ms) => { time += ms; } };
}

for (const asOneLine of [false, true]) {
  test(`one answer is for one dialog, whatever kind comes first${asOneLine ? ", also as AppleScript sends it" : ""}`, async () => {
    const { window, opened, own, handleDialog, later } = page(undefined, { asOneLine });
    await handleDialog({ action: "accept" });
    window.alert("Saved");
    assert.deepEqual(opened, []);
    assert.equal(window.confirm("Delete everything?"), false);
    assert.deepEqual(opened, ["confirm: Delete everything?"], "the page has to ask the person");

    await handleDialog({ text: "Dana" });
    assert.equal(window.prompt("Name?"), "Dana");
    assert.equal(window.confirm("Delete everything?"), false);
    assert.equal(window.prompt("Name of the next one?"), null);
    assert.deepEqual(opened.slice(1), ["confirm: Delete everything?", "prompt: Name of the next one?"]);

    // Called twice before a dialog came: the later answer counts, and it counts once.
    await handleDialog({ text: "Dana" });
    await handleDialog({ text: "Noa" });
    assert.deepEqual([window.prompt("Name?"), window.prompt("Name?"), window.prompt("Name?")], ["Noa", null, null]);
    later(6000);
    window.alert("Bye");
    assert.deepEqual({ alert: window.alert, confirm: window.confirm, prompt: window.prompt }, own, "the page has its own dialogs back");
  });
}

test("OK and Cancel mean what they mean in each kind of dialog", async () => {
  const { window, opened, handleDialog } = page();
  const gets = async (args, ask) => { await handleDialog(args); return ask(); };
  assert.equal(await gets({}, () => window.confirm("Sure?")), true);
  assert.equal(await gets({ action: "dismiss" }, () => window.confirm("Sure?")), false);
  assert.equal(await gets({ action: "dismiss" }, () => window.prompt("Name?", "Dana")), null);
  assert.equal(await gets({ action: "dismiss" }, () => window.alert("Saved")), undefined);
  assert.equal(await gets({}, () => window.prompt("Name?", "Dana")), "Dana", "OK takes what the dialog suggests");
  assert.equal(await gets({}, () => window.prompt("Name?")), "");
  assert.equal(await gets({ text: "" }, () => window.prompt("Name?", "Dana")), "", "an empty text is a text");
  assert.equal(await gets({ text: "it's \"x\"\n\u2028" }, () => window.prompt("Name?")), "it's \"x\"\n\u2028");
  assert.deepEqual(opened, []);
});

test("a notice right after the question is closed as well, a second question is not answered", async () => {
  const { window, opened, handleDialog, later } = page();
  await handleDialog({});
  assert.equal(window.confirm("Delete?"), true);
  later(4000);
  window.alert("Deleted");
  assert.deepEqual(opened, []);
  assert.equal(window.confirm("The backup too?"), false);
  assert.deepEqual(opened, ["confirm: The backup too?"]);

  await handleDialog({});
  assert.equal(window.confirm("Delete?"), true);
  later(5001);
  window.alert("Your session ends soon");
  assert.deepEqual(opened.slice(1), ["alert: Your session ends soon"]);
});

test("after two minutes the page asks as before", async () => {
  const { window, opened, handleDialog, later } = page();
  await handleDialog({});
  later(119_000);
  assert.equal(window.confirm("In time?"), true);
  await handleDialog({});
  later(121_000);
  assert.equal(window.confirm("Too late?"), false);
  assert.deepEqual(opened, ["confirm: Too late?"]);
});

test("a dialog of the page's own making stays, and one kept for later asks the person once the answer is used", async () => {
  const { window, opened, handleDialog } = page();
  await handleDialog({});
  const kept = window.confirm; // const ask = window.confirm, at the top of a script that loads now
  const its = () => "its own";
  window.prompt = its;
  assert.equal(kept("Sure?"), true);
  assert.equal(window.prompt, its);
  assert.equal(kept("And now?"), false);
  assert.deepEqual(opened, ["confirm: And now?"]);
});

test("a frame of the same site is part of the page, and shares its one answer", async () => {
  const { window, document, opened, give, handleDialog } = page("<iframe></iframe><iframe></iframe>");
  const [first, second] = [...document.querySelectorAll("iframe")].map((frame) => frame.contentWindow);
  give(first);
  give(second);
  await handleDialog({});
  assert.equal(second.confirm("Delete?"), true);
  assert.deepEqual([first.confirm("Delete?"), window.confirm("Delete?")], [false, false]);
  assert.equal(opened.length, 2);
});

test("the tool says what it set, and what became of the answer before", async () => {
  const { window, handleDialog } = page();
  const HOLDS = " This holds for one dialog, for two minutes, and only while this page is open. The reply of the call that meets the dialog says what the page asked.";
  assert.equal(await handleDialog({}), `The next dialog of this page gets OK.${HOLDS}`);
  assert.equal(await handleDialog({ action: "dismiss" }), `The answer you gave before was not used, and this one takes its place. The next dialog of this page gets Cancel.${HOLDS}`);
  window.confirm("Delete\neverything?");
  assert.equal(await handleDialog({ text: "Dana" }),
    `The page asked "Delete\\neverything?" (confirm) and got Cancel. The next dialog of this page gets OK, and "Dana" if it asks for a text.${HOLDS}`);
});

test("a page that holds its dialogs fast is told as such", async () => {
  const { window, handleDialog } = page();
  for (const kind of ["alert", "confirm", "prompt"]) Object.defineProperty(window, kind, { value: () => "fast", writable: false, configurable: false });
  await assert.rejects(handleDialog({}), /^Error: safari_handle_dialog: nothing was set\. This page does not let its dialogs be answered in advance/);
});

// ---------- the reply of the call that met it ----------

describe("which call hears of the dialog", () => {
  const said = (text) => ({ content: [{ type: "text", text }] });
  const texts = (reply) => reply.content.map((block) => block.text);
  function server(answers) {
    let time = 0;
    const looked = [];
    const names = new Map(); // a receipt that was renewed
    const dialogs = createDialogs({
      tabOf: (receipt) => receipt || "current", fresh: (tab) => names.get(tab) || tab, now: () => time,
      look: async (tab) => { looked.push(tab); const answer = answers.shift(); if (answer instanceof Error) throw answer; return typeof answer === "string" ? answer : JSON.stringify(answer); },
      pause: () => new Promise((done) => { setTimeout(done, 50); }),
    });
    return { dialogs, looked, names, later: (ms) => { time += ms; }, call: (name, args, reply = "done") => dialogs.around(name, args, async () => said(reply)).then(texts) };
  }
  const DELETE = { kind: "confirm", said: "Delete?", gets: true };
  const USED = "Its answer is used up: call safari_handle_dialog again before the next one.";

  test("the one that met it, in that tab, and nobody else", async () => {
    const { dialogs, looked, call, names, later } = server([{ here: true, news: [] }, { here: true, news: [DELETE] }, { here: true, news: [{ kind: "alert", said: "Deleted", gets: true }] }]);
    assert.deepEqual(await call("safari_click", { receipt: "a" }), ["done"]);
    assert.deepEqual(looked, [], "nothing waits, so nothing is asked");
    dialogs.set("a");
    assert.deepEqual(await call("safari_click", { receipt: "b" }), ["done"]);
    assert.deepEqual(looked, []);
    assert.deepEqual(await call("safari_fill", { receipt: "a" }), ["done"]);
    names.set("a", "a2");
    assert.deepEqual(await call("safari_click", { receipt: "a2" }), ["done", `The page asked "Delete?" (confirm) and got OK. ${USED}`]);
    assert.deepEqual(await call("safari_read_page", { receipt: "a" }), ["done", 'The page showed "Deleted" (alert), which was closed.']);
    assert.deepEqual(looked, ["a", "a2", "a2"]);
    later(5001);
    assert.deepEqual(await call("safari_click", { receipt: "a" }), ["done"]);
    assert.equal(looked.length, 3, "it is over");
  });

  test("a page that is gone, and one that gives no answer in time", async () => {
    const gone = "The page has changed, and the answer for its next dialog is gone with it. Whether a dialog came there before is not known.";
    for (const answer of [{ here: false, news: [] }, "null", new Error("Tab safety: receipt is not valid for this origin.")]) {
      const { dialogs, looked, call } = server([answer]);
      dialogs.set();
      assert.deepEqual(await call("safari_click", {}), ["done", gone]);
      assert.deepEqual(await call("safari_click", {}), ["done"]);
      assert.equal(looked.length, 1);
    }
    // The next page of the same site has the last word of the one before.
    const { dialogs, call } = server([{ here: false, news: [DELETE] }]);
    dialogs.set();
    assert.deepEqual(await call("safari_click", {}), ["done", `The page asked "Delete?" (confirm) and got OK. ${USED}`]);

    let answer;
    const late = createDialogs({ tabOf: () => "t", fresh: (tab) => tab, look: () => new Promise((done) => { answer = done; }), pause: async () => {} });
    late.set();
    const click = () => late.around("safari_click", {}, async () => said("done")).then(texts);
    assert.deepEqual(await click(), ["done"]);
    answer(JSON.stringify({ here: true, news: [DELETE] }));
    await new Promise(setImmediate);
    assert.deepEqual(await click(), ["done", `The page asked "Delete?" (confirm) and got OK. ${USED}`], "what came late is told with the next reply");
  });
});

let s;
before(async () => {
  const kept = new Map();
  s = await startSafari({ sites: { "https://shop.test/list": {
    title: "List",
    vars: {
      performance, sessionStorage: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) },
      alert() {}, confirm: () => false, prompt: () => null,
    },
    elements: { "#delete": { tag: "BUTTON", click: (tab, safari) => { safari.effects.push(tab.worlds.MAIN.confirm("Delete everything?")); } } },
  } } });
});
after(() => s?.close());

test("through the whole server: the click that met the dialog says so, and the next one meets the page's own", async () => {
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://shop.test/list" })).text);
  await s.call("safari_handle_dialog", { receipt });
  const click = async () => (await s.call("safari_click", { receipt, selector: "#delete" })).texts;
  assert.deepEqual(await click(), ["Clicked: BUTTON", 'The page asked "Delete everything?" (confirm) and got OK. Its answer is used up: call safari_handle_dialog again before the next one.']);
  assert.deepEqual(await click(), ["Clicked: BUTTON"]);
  assert.deepEqual(s.safari.effects, [true, false]);

  // As steps of one call: the reply carries it too.
  const { text } = await s.call("safari_run_script", { receipt, steps: [{ do: "handle_dialog", action: "dismiss" }, { do: "click", selector: "#delete" }] });
  assert.equal(text, '2 steps ran. The page asked "Delete everything?" (confirm) and got Cancel. Its answer is used up: call safari_handle_dialog again before the next one.');
});
