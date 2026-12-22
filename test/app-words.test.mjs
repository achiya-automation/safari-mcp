// The words of the Mac app: every one of them is translated, none is left over, and none of them is a word
// that only the people who wrote the program would understand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { noSwift, sourcesIn, syncedCatalog } from "./app/swift.mjs";

const noTool = noSwift || (spawnSync("/usr/bin/xcrun", ["-f", "xcstringstool"]).status === 0 ? false : "needs Xcode, not only its command-line tools");

/** All texts of one language of an entry: one, or one for each plural form. */
function texts(entry, language) {
  const found = entry.localizations?.[language];
  if (!found) return [];
  const units = found.stringUnit ? [found.stringUnit] : Object.values(found.variations.plural).map((form) => form.stringUnit);
  return units.map((unit) => ({ ...unit }));
}

/** The variables of a text, in the order in which they are filled in: "%2$@ … %1$lld" gives ["%lld", "%@"]. */
function variables(text) {
  const found = [...text.matchAll(/%(?:(\d+)\$)?(@|l*d|l*u|f)/g)].map((match, index) => [Number(match[1] ?? index + 1), `%${match[2]}`]);
  return found.sort((a, b) => a[0] - b[0]).map((pair) => pair[1]);
}

test("the app speaks two languages, in words that people know", { skip: noTool }, async (t) => {
  const { strings } = syncedCatalog("App/Localizable.xcstrings", sourcesIn("Shared", "App"));
  const forPeople = Object.entries(strings).filter(([, entry]) => entry.shouldTranslate !== false);

  await t.test("every word in the code is in the catalog, in Hebrew too", () => {
    const missing = forPeople.filter(([, entry]) => !texts(entry, "he").length || texts(entry, "he").some((unit) => unit.state !== "translated" || !unit.value));
    assert.deepEqual(missing.map(([key]) => key), []);
  });

  await t.test("the catalog holds no word that the code no longer says", () => {
    assert.deepEqual(Object.entries(strings).filter(([, entry]) => entry.extractionState === "stale").map(([key]) => key), []);
  });

  await t.test("a translation has the variables of the original", () => {
    for (const [key, entry] of forPeople) {
      // A plural form for one or two may say the number in a word.
      const wanted = new Set(variables(key));
      for (const language of ["en", "he"]) for (const { value } of texts(entry, language)) {
        const extra = variables(value).filter((variable) => !wanted.has(variable));
        assert.deepEqual(extra, [], `${language}: ${value}`);
      }
      const plain = entry.localizations?.he?.stringUnit;
      if (plain) assert.deepEqual(variables(plain.value), variables(key), plain.value);
    }
  });

  await t.test("nobody has to know how it works inside", () => {
    const inside = /\b(server|bridge|daemon|port|token|session|worker|pair(ed|ing)?|extension ID|MCP)\b/i;
    for (const [key, entry] of forPeople) for (const text of [key, ...["en", "he"].flatMap((language) => texts(entry, language).map((unit) => unit.value))]) {
      assert.doesNotMatch(text.replaceAll("Safari MCP", ""), inside);
    }
  });
});
