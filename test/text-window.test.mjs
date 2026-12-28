import { test } from "node:test";
import assert from "node:assert/strict";
import { pageTextWindow, compactLinks, READ_DEFAULT_CHARS, READ_FETCH_CHARS } from "../src/text-window.js";

const page = (text) => JSON.stringify({ title: "T", url: "https://example.com/", text });

test("a page shorter than one part comes back whole, in the shape it arrived in", () => {
  const short = page("hello");
  assert.equal(pageTextWindow(short), short);
  assert.equal(pageTextWindow({ title: "T", text: "hi" }), JSON.stringify({ title: "T", text: "hi" }));
  assert.equal(pageTextWindow("plain text"), "plain text");
});

test("a long page arrives in parts that say where they stop and how to get the next", () => {
  const text = "a".repeat(READ_DEFAULT_CHARS * 2 + 500);
  const first = JSON.parse(pageTextWindow(page(text)));
  assert.equal(first.text.length, READ_DEFAULT_CHARS);
  assert.equal(first.part, `characters 0-${READ_DEFAULT_CHARS} of ${text.length}; next part: safari_read_page offset=${READ_DEFAULT_CHARS}`);
  assert.equal(first.title, "T", "the other fields stay");

  const last = JSON.parse(pageTextWindow(page(text), { offset: READ_DEFAULT_CHARS * 2 }));
  assert.equal(last.text.length, 500);
  assert.match(last.part, /this is the last part$/);
});

test("the parts cover the page exactly, with no gap and no overlap", () => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n");
  let offset = 0;
  let rebuilt = "";
  for (let guard = 0; guard < 20; guard++) {
    const part = JSON.parse(pageTextWindow(page(text), { offset, maxLength: 7000 }));
    rebuilt += part.text;
    const next = /offset=(\d+)/.exec(part.part || "");
    if (!next) break;
    offset = Number(next[1]);
  }
  assert.equal(rebuilt, text);
});

test("a read with a selector keeps plain text and tells the next call to repeat the selector", () => {
  const text = "b".repeat(READ_DEFAULT_CHARS + 10);
  const out = pageTextWindow(text, { selector: "#main" });
  assert.ok(out.startsWith("b".repeat(READ_DEFAULT_CHARS)));
  assert.match(out, /\n\[characters 0-20000 of 20010; next part: safari_read_page offset=20000 with the same selector\]$/);
});

test("a page that filled the whole fetch is reported as at least that long", () => {
  const text = "c".repeat(READ_FETCH_CHARS);
  assert.match(JSON.parse(pageTextWindow(page(text))).part, new RegExp(`of at least ${READ_FETCH_CHARS};`));
});

test("bad offset and length fall back to the defaults, and an offset past the end gives the last part", () => {
  const text = "d".repeat(READ_DEFAULT_CHARS + 1);
  assert.equal(JSON.parse(pageTextWindow(page(text), { offset: -5, maxLength: "x" })).text.length, READ_DEFAULT_CHARS);
  const past = JSON.parse(pageTextWindow(page(text), { offset: 10 ** 9 }));
  assert.equal(past.text, "");
  assert.match(past.part, /this is the last part$/);
});

test("a reply that is not page text passes through untouched", () => {
  assert.equal(pageTextWindow("{not json"), "{not json");
  assert.deepEqual(pageTextWindow({ error: "x" }), { error: "x" });
  assert.equal(pageTextWindow(undefined), undefined);
});

test("compactLinks drops the fields that say nothing and keeps those that do", () => {
  const raw = JSON.stringify([
    { href: "https://a.example/", text: "A", rel: "", target: "", isExternal: false, isNofollow: false },
    { href: "https://b.example/", text: "B", rel: "nofollow", target: "_blank", isExternal: true, isNofollow: true },
  ]);
  assert.deepEqual(compactLinks(raw), [
    { href: "https://a.example/", text: "A" },
    { href: "https://b.example/", text: "B", rel: "nofollow", target: "_blank", isExternal: true, isNofollow: true },
  ]);
  assert.equal(compactLinks("Error: no page"), "Error: no page");
});
