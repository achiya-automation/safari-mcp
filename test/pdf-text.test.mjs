#!/usr/bin/env node
/**
 * The words of a PDF.
 *
 * An invoice, a contract or a bank statement in a tab gave the agent not one word: Safari shows it in a document of its
 * own, which holds nothing but its style. The tab hands over the file now, and macOS reads it. What PDFKit gives is not
 * the text yet: it goes through a table column by column, where an amount loses what it stands for, and through Hebrew
 * and Arabic from the wrong side.
 *
 * Run:  node --test test/pdf-text.test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { JSDOM } from "jsdom";
import { fileOfPage, inClosedRoom, showsPdf, textOfPdf, textOfTab } from "../src/pdf-text.js";
import { startLab } from "./extension-lab.mjs";
import { startSafari } from "./fake-extension.mjs";
import { makePdf } from "./make-pdf.mjs";

/* global $, ObjC, Application -- what osascript gives the programs that run in it. */

const onMac = { skip: process.platform !== "darwin" && "PDFKit is part of macOS" };
const why = (reason) => `[This tab shows a PDF, and its text cannot be read: ${reason}. safari_screenshot with exact: true takes a picture of the part in view.]`;
const textOf = async (words) => (await textOfPdf(makePdf([words]))).text;

// ---------- What macOS reads ----------

describe("the text of a file", onMac, () => {
  test("lines come from the top down, in either direction", async () => {
    assert.deepEqual(await textOfPdf(makePdf([[[50, 700, "Invoice 1042"], [50, 680, "Total: 1,250.00"]]], { title: "Bill" })), { title: "Bill", text: "Invoice 1042\nTotal: 1,250.00" });
    assert.equal(await textOf([[300, 700, "חשבונית מס"], [260, 680, "סך הכול לתשלום"]]), "חשבונית מס\nסך הכול לתשלום");
  });

  test("a bracket in Hebrew opens and closes the right way round", async () => {
    assert.equal(await textOf([[300, 700, "הנחה (10%) לחוזרים"], [300, 680, "ייעוץ (שעתיים)"], [300, 660, "גרסה (Safari 27) חדשה"]]),
      "הנחה (10%) לחוזרים\nייעוץ (שעתיים)\nגרסה (Safari 27) חדשה");
  });

  // In a real file the font changes there, and with it the height of the line.
  test("what macOS takes apart in the middle of a word comes together again", async () => {
    assert.equal(await textOf([[320, 700, "סה"], [314, 703, '"'], [308, 700, "כ"], [300, 660, "לתשלום עד מחר"]]), 'סה"כ\nלתשלום עד מחר');
  });

  test("a table is read row by row, so that an amount stays with what it is for", async () => {
    const rows = [["Item", "Count", "Price"], ["Advice, two hours", "2", "350.00"], ["Setting up a system for messages", "1", "1,250.00"], ["Travel", "3", "80.50"]];
    // One column after the other: macOS keeps a row that a small file like this draws at one go together by itself.
    const cells = [50, 300, 450].flatMap((left, column) => rows.map((row, i) => [left, 690 - 20 * i, row[column]]));
    const [before, after] = ["Everything that was ordered in November, with its price:", "All prices are without tax, and they hold until the end of the year."];
    assert.equal(await textOf([[50, 740, "Invoice 1042"], [50, 716, before], ...cells, [50, 600, after]]),
      ["Invoice 1042", before, ...rows.map((row) => row.join("\t")), after].join("\n"));
  });

  test("the cells of a row in Hebrew come from right to left", async () => {
    assert.equal(await textOf([
      [450, 700, "חשבונית מס"],
      [400, 650, "ייעוץ"], [250, 650, "כמות"], [100, 650, "מחיר"],
      [400, 630, "נסיעות"], [250, 630, "אחת"], [100, 630, "שמונים"],
    ]), "חשבונית מס\nייעוץ\tכמות\tמחיר\nנסיעות\tאחת\tשמונים");
  });

  // Some of their lines stand beside each other by chance, and some of those are short.
  const RIGHT = ["הפסקה הראשונה עוברת כולה בטור הימני", "ואומרת כל מיני דברים שאיש לא צריך", "לזכור.", "השנייה באה אחריה באותו הטור ונגמרת", "גם היא."];
  const LEFT = ["בטור השמאלי הטקסט ממשיך עם מילים", "ששייכות זו לזו ולא לטור שלידו, עד", "הסוף.", "והפסקה האחרונה סוגרת את הכתבה הזאת", "כאן."];
  const column = (lines, right, top) => lines.map((line, i) => [right - 6 * line.length, top - 20 * i, line]);
  test("the columns of an article are read one after the other", async () => {
    const title = [500, 740, "כותרת"];
    const expected = ["כותרת", ...RIGHT, ...LEFT].join("\n");
    assert.equal(await textOf([title, ...column(RIGHT, 550, 700), ...column(LEFT, 270, 700)]), expected);
    assert.equal(await textOf([title, ...column(RIGHT, 550, 687), ...column(LEFT, 270, 700)]), expected, "also when the left one begins higher up");
    const english = (lines, left) => lines.map((line, i) => [left, 700 - 20 * i, line]);
    const FIRST = ["The first paragraph runs through the", "left column and says what nobody has", "to remember.", "The 2 others follow it in the column,", "line by line."];
    const SECOND = ["In the right column the text goes on,", "with the years 1984, 1997 and 2001,", "and it ends.", "The last one closes the 7 parts of it", "right here."];
    assert.equal(await textOf([...english(FIRST, 50), ...english(SECOND, 330)]), [...FIRST, ...SECOND].join("\n"));
  });

  test("a short list beside a text is not mixed with it", async () => {
    const list = ["Skills", "Python", "Excel", "Driving", "Cooking", "English", "Hebrew", "Arabic"];
    const beside = [[646, "In 2015 to 2026 a team of 12 people, and 40 bridges on time."], [630, "He signed the plans."]];
    assert.equal(await textOf([...list.map((word, i) => [50, 700 - 18 * i, word]), ...beside.map(([y, line]) => [200, y, line])]), [...list, ...beside.map(([, line]) => line)].join("\n"));
  });

  test("the pages have their numbers, and one without words says that it is a picture", async () => {
    assert.equal((await textOfPdf(makePdf([[[50, 700, "One"]], [], [[50, 700, "Three"]]]))).text,
      "[Page 1 of 3]\nOne\n\n[Page 2 of 3 is a picture, with no text in it]\n\n[Page 3 of 3]\nThree");
    assert.equal((await textOfPdf(makePdf([[]]))).text, why("it holds pictures and no text, as a scan does"));
  });

  test("a very long file says how many of its pages were not read", async () => {
    const pages = Array.from({ length: 5 }, (_, i) => [[50, 700, `This is page number ${i + 1}`]]);
    const { text } = await textOfPdf(makePdf(pages), { most: 40 });
    assert.match(text, /^\[Page 1 of 5\]\nThis is page number 1/);
    assert.match(text, /\n\n\[Of 5 pages, the last 3 were not read: this is very long\.\]$/);
    assert.match((await textOfPdf(makePdf(pages), { within: 0 })).text, /^\[This tab shows a PDF, and its text cannot be read: that takes this Mac too long\./);
  });

  test("the next part of a long text does not read the file again", async () => {
    const file = makePdf([[[50, 700, "Once"]]]);
    assert.equal(await textOfPdf(file), await textOfPdf(Buffer.from(file)));
    assert.notEqual(await textOfPdf(makePdf([[[50, 700, "Twice"]]])), await textOfPdf(file));
  });

  test("a file that cannot be read says why", async () => {
    assert.equal((await textOfPdf(Buffer.from("<html>Please sign in</html>"))).text, why("its address gives a damaged file, or no PDF when it is asked again"));
    const folder = mkdtempSync(join(tmpdir(), "safari-mcp-pdf-test-"));
    after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, "open.pdf"), makePdf([[[50, 700, "Secret"]]]));
    const shut = (options) => {
      execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `function run([from, to]) {
        ObjC.import("PDFKit");
        const options = $.NSMutableDictionary.alloc.init;
        for (const [key, value] of ${JSON.stringify(options)}) options.setObjectForKey($(value), $(key));
        return $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(from)).writeToFileWithOptions(to, options);
      }`, join(folder, "open.pdf"), join(folder, "shut.pdf")]);
      return readFileSync(join(folder, "shut.pdf"));
    };
    const owner = ["kCGPDFContextOwnerPassword", "not a secret"];
    assert.equal((await textOfPdf(shut([owner, ["kCGPDFContextUserPassword", "not a secret either"]]))).text, why("the file is locked with a password"));
    assert.equal((await textOfPdf(shut([owner, ["kCGPDFContextAccessPermissions", 0], ["kCGPDFContextAllowsCopying", false]]))).text, why("whoever made it does not allow its text to be copied"));
  });
});

test("a file that is made to break its reader reaches nothing of this Mac", onMac, async () => {
  const site = createServer((_, answer) => answer.end("secret")).listen(0, "127.0.0.1");
  const folder = mkdtempSync(join(homedir(), ".safari-mcp-pdf-test-"));
  try {
    await once(site, "listening");
    writeFileSync(join(folder, "mine"), "secret");
    const tries = String(function run([address, file, made]) {
      ObjC.import("AppKit");
      const app = Application.currentApplication();
      app.includeStandardAdditions = true;
      const gone = (thing) => { if (thing.isNil()) throw new Error("nothing"); };
      const reached = [];
      for (const [name, reach] of Object.entries({
        "the network": () => gone($.NSData.dataWithContentsOfURL($.NSURL.URLWithString(address))),
        "a file of the person": () => gone($.NSData.dataWithContentsOfFile(file)),
        "a file of this Mac": () => gone($.NSData.dataWithContentsOfFile("/etc/hosts")),
        "a new file": () => { if (!$("x").writeToFileAtomicallyEncodingError(made, false, 4, null)) throw new Error("nothing"); },
        "a program": () => app.doShellScript("true"),
        "what other programs share": () => gone($.NSPasteboard.generalPasteboard), // and an app is asked in the same way
      })) try { reach(); reached.push(name); } catch { /* as it should be */ }
      return JSON.stringify(reached);
    });
    const args = [`http://127.0.0.1:${site.address().port}/`, join(folder, "mine"), join(folder, "made")];
    assert.deepEqual(JSON.parse(await inClosedRoom(tries, args, "", 20_000)), []);
  } finally {
    site.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

// ---------- What the tab hands over ----------

const BILL = "https://shop.test/bill.pdf";

/** A tab with a PDF. `answers`: what becomes of asking for its address. */
function tabWith(answers, { late = false } = {}) {
  const { window } = new JSDOM("", { url: `${BILL}#page=2`, runScripts: "outside-only" });
  const asked = [];
  window.fetch = async (...how) => { asked.push(how); return { blob: async () => answers(window) }; };
  if (late) window.setTimeout = (then) => setTimeout(then, 1);
  const ask = async (from, part = 4, most = 100, url = BILL) => ({ ...await window.eval(`(${fileOfPage})`)(url, from, part, most) });
  return { ask, asked };
}

test("a tab gives its file in parts, and asks for it once", async () => {
  const { ask, asked } = tabWith((window) => new window.Blob(["Hello PDF"]));
  const base64 = Buffer.from("Hello PDF").toString("base64");
  const parts = [await ask(0), await ask(4), await ask(8)];
  assert.deepEqual(parts, [0, 4, 8].map((from) => ({ data: base64.slice(from, from + 4), length: 12 })));
  // Whether the site is asked again is Safari's part: it has the file it shows, and gives that.
  assert.equal(JSON.stringify(asked), JSON.stringify([[`${BILL}#page=2`, { credentials: "include", cache: "force-cache" }]]));
  await ask(0);
  assert.equal(asked.length, 2, "whoever reads it later gets the file that is there then");
});

test("a tab that has no file to give says so", async () => {
  assert.deepEqual(await tabWith((window) => new window.Blob(["Hello PDF"])).ask(0, 4, 100, "https://shop.test/other.pdf"), { error: "it went on to another page" });
  assert.deepEqual(await tabWith((window) => new window.Blob(["x".repeat(2_000_001)])).ask(0, 4, 1_000_000), { error: "it has 3 MB, and 1 is the most" });
  const { ask, asked } = tabWith(() => { throw new Error("Load failed"); });
  assert.deepEqual([await ask(0), await ask(0)], [{ error: "Load failed" }, { error: "Load failed" }]);
  assert.equal(asked.length, 2, "what failed once may work the next time");
});

test("a file that takes long is waited for in several calls", async () => {
  let comes;
  const { ask, asked } = tabWith(() => new Promise((come) => { comes = come; }), { late: true });
  assert.deepEqual([await ask(0), await ask(0)], [{}, {}]);
  comes({ size: 200 });
  await new Promise((later) => { setTimeout(later, 20); });
  assert.deepEqual(await ask(0), { error: "it has 1 MB, and 0.0001 is the most" });
  assert.equal(asked.length, 1);
});

test("the extension asks a tab for the same as the server does", () => {
  const extension = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
  const begin = extension.indexOf("async function _fileOfPage(");
  const copy = extension.slice(begin, extension.indexOf("\n}\n", begin) + 2);
  assert.equal(copy.replace("_fileOfPage", "fileOfPage"), String(fileOfPage));
});

test("the parts of a file come together, and a tab that gives none is not waited for without end", onMac, async () => {
  const base64 = makePdf([[[50, 700, "In many parts"]]]).toString("base64");
  const from = [];
  let once = true;
  const slow = async (at) => {
    from.push(at);
    if (at && once) { once = false; return {}; }
    return { data: base64.slice(at, at + 1000), length: base64.length };
  };
  assert.equal((await textOfTab(slow)).text, "In many parts");
  assert.deepEqual(from.slice(0, 4), [0, 1000, 1000, 2000], "what did not come is asked for again");
  assert.equal((await textOfTab(async () => ({ error: "Load failed" }))).text, why("its tab does not hand over the file (Load failed)"));
  assert.equal((await textOfTab(async () => new Promise((later) => { setTimeout(later, 5, {}); }), { within: 30 })).text, why("its tab takes too long to hand over the file"));
});

// ---------- What the agent gets ----------

const FROM_NOW = "[This tab shows a PDF, not a page, and its text cannot be read here. safari_screenshot with exact: true takes a picture of the part in view.]";
const FROM_BEFORE = "#annotationContainer {\n    overflow: hidden;\n}";
const HOME = "https://shop.test/";
const SITES = {
  [HOME]: { title: "Shop", text: "Things to buy", elements: { "#bill": { tag: "A", text: "Your bill", href: BILL } } },
  [BILL]: { title: "", text: FROM_NOW },
};

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}], ["without AppleScript", { env: { SAFARI_MCP_EXTENSION_ONLY: "1" } }]]) {
  describe(`a PDF in a tab, ${mode}`, onMac, () => {
    const TEXT = "Invoice 1042\nTotal: 1,250.00";
    const file = makePdf([[[50, 700, "Invoice 1042"], [50, 680, "Total: 1,250.00"]]], { title: "Bill 1042" }).toString("base64");
    let s;
    before(async () => { s = await startSafari({ ...options, sites: SITES, env: { MCP_MAX_TABS: "40", ...options.env } }); });
    after(() => s?.close());
    beforeEach(() => {
      SITES[BILL].text = FROM_NOW;
      s.safari._read_file = (tab, { url, from }) => {
        assert.equal(url, tab.url);
        return { data: file.slice(from, from + 1000), length: file.length };
      };
    });
    const answer = async (tool, args) => { const { text, isError } = await s.call(tool, args); return isError ? { isError, text } : JSON.parse(text); };
    const tab = async (url) => (await answer("safari_new_tab", { url })).receipt;

    test("its text is there whichever way the agent comes to it", async () => {
      const receipt = await tab(BILL);
      const read = await answer("safari_read_page", { receipt });
      assert.deepEqual([read.title, read.url, read.text], ["Bill 1042", BILL, TEXT]);
      assert.equal((await answer("safari_read_page", { receipt, offset: 13 })).text, "Total: 1,250.00");
      assert.equal((await answer("safari_navigate_and_read", { receipt, url: BILL })).text, TEXT);
      const clicked = await answer("safari_click_and_read", { receipt: await tab(HOME), selector: "#bill" });
      assert.deepEqual([clicked.url, clicked.text], [BILL, TEXT]);
      assert.match(clicked.clicked, /Your bill/);
      const steps = await s.call("safari_run_script", { steps: [{ do: "navigateAndRead", url: BILL, receipt: await tab(HOME) }] });
      assert.match(steps.text, /Total: 1,250\.00/);
      if (mode !== "with a profile") return;
      // There the steps of version 2.25.0 have a way of their own.
      const old = await s.call("safari_run_script", { steps: [{ action: "navigateAndRead", args: { url: BILL } }, { action: "readPage", args: {} }] });
      assert.equal(old.text.split("Total: 1,250.00").length, 3, old.text);
    });

    test("also in the tab that the person has in front", async () => {
      const { client, quit } = await s.another(); // an agent that has no tab of its own
      s.safari.load(s.safari.tabs[0], BILL);
      const { text, isError } = await s.call("safari_read_page", {}, client);
      assert.equal(isError, false, text);
      assert.equal(JSON.parse(text).text, TEXT);
      await quit();
    });

    test("and can go into a file", async () => {
      const { text } = await s.call("safari_read_page", { receipt: await tab(BILL), toFile: true });
      const saved = text.match(/^Saved to (\S+) /)?.[1];
      assert.ok(saved, text);
      assert.equal(readFileSync(saved, "utf8"), `Title: Bill 1042\nURL: ${BILL}\n\n${TEXT}`);
      rmSync(saved);
    });

    test("a tab that gives no file says why, and nothing else is tried", async () => {
      const receipt = await tab(BILL);
      const tried = s.called().length;
      s.safari._read_file = () => ({ error: "Load failed" });
      assert.equal((await answer("safari_read_page", { receipt })).text, why("its tab does not hand over the file (Load failed)"));
      const NO_PAGE = "NO_PAGE: the tab was closed while this was at work, or Safari gives no answer for it any more.";
      s.safari._read_file = () => { throw new Error(NO_PAGE); };
      assert.deepEqual(await answer("safari_read_page", { receipt }), { isError: true, text: NO_PAGE });
      assert.equal(s.called().length, tried);
    });

    test("an extension from before says that it has to be updated", async () => {
      SITES[BILL].text = FROM_BEFORE;
      delete s.safari._read_file;
      const receipt = await tab(BILL);
      const { text } = await answer("safari_read_page", { receipt });
      if (mode !== "without a profile") assert.equal(text, why("its tab does not hand over the file (the Safari extension is too old for that: update the Safari MCP app)"));
      else assert.ok(showsPdf(text), text); // AppleScript is asked there, and this Mac has none that answers
    });
  });
}

test("the extension reads the file of the tab in front, and of no tab without a page", async (t) => {
  const { bridge, safari, mine, connected, stop } = await startLab();
  t.after(stop);
  await connected();
  const { beside } = safari.pages.get(mine.id);
  beside.fetch = async () => ({ blob: async () => ({ size: 3 }) });
  beside.FileReader = class { result = "data:application/pdf;base64,UERG"; readAsDataURL() { this.onload(); } };
  const { result, error } = await bridge.send("read_file", { url: mine.url, from: 0 });
  assert.deepEqual([error, { ...result }], [null, { data: "UERG", length: 4 }]);
  const blank = await bridge.open("S", "about:blank");
  assert.match((await blank.send("read_file", { url: "about:blank" })).error, /^NO_PAGE: nothing ran\. This tab is blank\./);
});
