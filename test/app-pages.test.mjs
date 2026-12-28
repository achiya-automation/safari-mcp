// What the window of the Mac app says: one large sentence with words to press in it. The app's own code answers
// here for every state that scripts/draw-app.sh draws.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { APP, addWords, compileTool, noWords } from "./app/swift.mjs";

const SOURCES = ["Shared/ControlStatus.swift", ...["Look", "Guide", "GuidePage", "GuideView", "StepPicture", "Sentence", "Paragraph", "SentenceView"].map((name) => `App/${name}.swift`)];

let tool;
function ask(args, input = []) {
  tool ??= addWords(compileTool("pages", SOURCES, ["samples"]));
  const answers = execFileSync(tool, args, { input: input.map((line) => `${JSON.stringify(line)}\n`).join(""), encoding: "utf8" });
  return answers.trim().split("\n").map((line) => JSON.parse(line));
}

let samples;
const pages = () => samples ??= ask(["samples"]);
const page = (name, language = "en") => pages().find((page) => page.language === language && page.name.startsWith(`${name}-`));
/** Two reading directions are kept apart by marks nobody sees. */
const seen = (text) => text.replace(/[\u2066-\u2069\u2060]/g, "");

describe("what the window says", { skip: noWords }, () => {
  test("a person who listens hears whole sentences, in both languages", () => {
    for (const [name, english, hebrew] of [
      ["a1", "Turn it on in Safari, connect Claude, and try it.", "להדליק בספארי, לחבר את קלוד, ולנסות."],
      ["b1", "On in Safari, connect Claude, and try it.", "דולק בספארי, לחבר את קלוד, ולנסות."],
      ["c4", "On in Safari, Claude is connected, and it works.", "דולק בספארי, קלוד מחובר, וזה עובד."],
      ["e1", "Claude isn’t using Safari now. It’s ready. Just ask it for something.", "קלוד לא משתמש עכשיו בספארי. הכול מוכן, אפשר לבקש ממנו משהו."],
      ["e10", "Claude isn’t using Safari now. To be sure, stop everything", "קלוד לא משתמש עכשיו בספארי. ליתר ביטחון אפשר לעצור הכול"],
      ["e3", "Claude is reading en.wikipedia.org. You can stop it or go there", "קלוד קורא ב‑en.wikipedia.org. אפשר לעצור או לעבור לשם"],
      ["e4", "Claude is working on google.com. Compare flights to Rome. You can stop it or go there", "קלוד עובד ב‑google.com. השוואת מחירי טיסות לרומא. אפשר לעצור או לעבור לשם"],
      ["e6", "The agent is working in 5 pages. You can stop it", "הסוכן עובד ב‑5 דפים. אפשר לעצור"],
      ["f1", "Claude needs you on billing.example.com. Sign in so that I can download the invoice. Take me there or stop everything", "קלוד מחכה לך ב‑billing.example.com. צריך להתחבר לחשבון כדי להוריד את החשבונית. לעבור לשם או לעצור הכול"],
      ["g1", "You stopped it. Safari is yours. Whenever you like, let Claude go on", "עצרת. ספארי אצלך. מתי שנוח, שקלוד ימשיך"],
      ["h2", "Claude can’t reach Safari. The connection fell asleep. Connect them again", "קלוד לא מצליח להגיע לספארי. החיבור נרדם. לחבר מחדש"],
      ["i1", "One page was left open, and nobody is using it. You can close it", "דף אחד נשאר פתוח, ואף אחד לא משתמש בו. אפשר לסגור אותו"],
      ["i3", "4 pages were left open, and nobody is using them. You can close them or stop everything", "4 דפים נשארו פתוחים, ואף אחד לא משתמש בהם. אפשר לסגור אותם או לעצור הכול"],
      ["k2", "Claude isn’t open. Open it and it connects by itself.", "קלוד לא פתוח. לפתוח אותו, והחיבור נוצר לבד."],
    ]) {
      assert.equal(seen(page(name).spoken), english);
      assert.equal(seen(page(name, "he").spoken), hebrew);
    }
  });

  test("one thing at most is filled, and never what stops or closes something", () => {
    for (const { name, language, moment, presses } of pages()) {
      const filled = presses.filter((press) => press.isMain).map((press) => press.act), where = `${name} ${language}`;
      assert.ok(filled.length <= 1, `${where}: ${filled}`);
      assert.ok(!filled.includes("stop") && !filled.includes("close"), where);
      if (moment === "working") assert.deepEqual(filled, [], `${where}: nothing has to be done while an agent works`);
      if (["waiting", "stopped", "trouble"].includes(moment)) assert.equal(filled.length, 1, `${where}: the person sees at once what to do`);
    }
  });

  test("as long as an agent could start, one press stops them all", () => {
    for (const { name, language, moment, presses } of pages()) {
      const acts = presses.map((press) => press.act);
      // Not yet: nobody has connected, or nothing was ever done. No longer: the agents are stopped, or gone.
      const open = ["working", "waiting"].includes(moment) || /^(?:e2|e10|i3)-/.test(name);
      if (open && !/^f2-/.test(name)) assert.ok(acts.includes("stop"), `${name} ${language}: ${acts}`);
      if (/^(?:[abcdghkl]1?|e1|i1|i2)-/.test(name) && moment !== "working") assert.ok(!acts.includes("stop"), `${name} ${language}: ${acts}`);
    }
  });

  test("another website is not something else going on", () => {
    const working = (host) => ({ state: "working", agent: "Claude", jobs: [{ id: "1", agent: "Claude", host, doing: "reading" }] });
    const [one, other, asked] = ask(["status", "en"], [working("en.wikipedia.org"), working("example.com"), { state: "waiting", agent: "Claude", asks: [{ id: "7", what: "Sign in" }] }]);
    assert.notEqual(one.spoken, other.spoken);
    assert.equal(one.moment, other.moment, "so nothing moves and nothing is read aloud");
    assert.notEqual(asked.moment, one.moment);
  });

  test("what an agent writes cannot look like something to press, like a name, or turn the sentence around", () => {
    const what = "\uE000 is done, \uE010 or \uE011\u202E now\u202C.\n\u2067Really\u2069";
    const [{ spoken, lines }] = ask(["status", "en"], [{ state: "waiting", agent: "Claude", asks: [{ id: "7", what, host: "billing.example.com" }] }]);
    assert.equal(seen(spoken), "Claude needs you on billing.example.com. is done, or now. Really. Take me there or stop everything");
    assert.deepEqual(lines.join(" ").match(/[[{][^\]}]*[\]}]/g), ["{Claude}", "[Take me there]", "[stop everything]"]);
  });
});

describe("how it stands on the lines", { skip: noWords }, () => {
  /** Where the lines begin, for words of these widths on lines of 20. A list is one word with more about it. */
  const starts = (...lines) => ask(["lines"], lines.map((bits) => ({ width: 20, bits: bits.map((bit) => typeof bit === "number" ? { width: bit } : bit) })));

  test("no line is wider than the window, and none is higher than the others", () => {
    for (const { name, language, width, room, lineHeight } of pages()) {
      assert.ok(width <= room, `${name} ${language}: ${width} of ${room}`);
      assert.ok(lineHeight >= 1.59 && lineHeight < 1.63, `${name} ${language}: ${lineHeight}`);
    }
  });

  test("the words that lead to something to press are on its line, and a number is on the line of what it counts", () => {
    for (const { name, language, lines } of pages()) for (const [index, line] of lines.slice(0, -1).entries()) {
      if (lines[index + 1].startsWith("[")) assert.match(line, /[.…\]]$|✓,$/, `${name} ${language}`);
      assert.doesNotMatch(line, /\d$/, `${name} ${language}`);
    }
  });

  test("lines end where a person would take a breath", () => {
    assert.deepEqual(page("a1").lines, ["[Turn it on in Safari],", "connect Claude, and try it."]);
    assert.deepEqual(page("a1", "he").lines, ["[להדליק בספארי],", "לחבר את קלוד, ולנסות."]);
    assert.deepEqual(page("e4").lines, ["{Claude} is working on google.com.", "Compare flights to Rome.", "You can [stop it] or [go there]"]);
    assert.deepEqual(page("e1").lines, ["{Claude} isn’t using Safari now.", "It’s ready. Just ask it for something."]);
  });

  test("there are as few lines as possible, and the last one is not a single short word", () => {
    assert.deepEqual(starts([], [6, 6, 6], [6, 6, 6, 8], [6, 6, 6, 3], [30], [4, 30, 4]), [
      [], [0], [0, 3], [0, 2],
      // What is longer than a line sticks out by itself.
      [0], [0, 1, 2],
    ]);
  });

  test("a line ends after a full stop when it can, and not inside something that belongs together", () => {
    assert.deepEqual(starts(
      [4, 4, 4, 4, 4, 4], [4, 4, 4, { width: 4, isFirst: true }, 4, 4],
      [4, 4, 4, 4, { width: 4, isInside: true }, 4], [4, 4, 4, 4, { width: 4, canBegin: false }, 4],
      // A line that would stay half empty is too much for it.
      [4, 4, { width: 4, isFirst: true }, 4, 4, 4],
    ), [[0, 4], [0, 3], [0, 3], [0, 3], [0, 4]]);
  });
});

// Both say what is going on with the same words. The panel has them in the catalogs of the extension.
const catalog = (language) => {
  const file = new URL(`../extension/_locales/${language}/messages.json`, import.meta.url);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};
const panel = { en: catalog("en"), he: catalog("he") };

test("the panel in Safari’s toolbar uses the same words", { skip: "resting" in panel.en ? false : "the panel does not have its words yet" }, () => {
  /** A text with its variables counted, and without the hyphen before a name, which the panel adds by itself. */
  const plain = (text) => {
    let count = 0;
    return text.replace(/\u2011(?=[$%])/g, "").replace(/%(?:(\d+)\$)?(?:@|lld)/g, (_, number) => `$${number ?? ++count}`);
  };
  /** The panel writes a capital where the words open a sentence. */
  const alike = (text) => plain(text).toLowerCase();

  const { strings } = JSON.parse(readFileSync(join(APP, "App/Localizable.xcstrings"), "utf8"));
  const form = (texts, name) => texts?.stringUnit?.value ?? texts?.variations?.plural[name]?.stringUnit.value;
  const said = new Map();
  for (const [key, { localizations = {} }] of Object.entries(strings)) for (const name of ["one", "other"]) {
    said.set(alike(form(localizations.en, name) ?? key), { name, hebrew: localizations.he });
  }

  const missing = "the app does not say it", wrong = [];
  const compare = (key, english, name) => {
    const found = said.get(alike(panel.en[english].message)), hebrew = found && form(found.hebrew, name ?? found.name);
    if (!hebrew || plain(hebrew) !== plain(panel.he[key].message)) wrong.push({ key, panel: panel.he[key].message, app: hebrew ?? missing });
  };
  for (const key of ["agent_claude", "agent_unknown", "agent_unknown_inside", "resting", "resting_ready", "working_some", "working_one", "working_many",
    ...["opening", "reading", "looking", "clicking", "filling", "waiting", "running"].flatMap((doing) => [`now_${doing}`, `job_${doing}`]), "job_page",
    "more_one", "more_many", "ask", "ask_on", "asks_one", "asks_many", "others", "stopped_you", "stopped_until", "stopped_focus", "held_one", "held_many", "pages_kept",
    "trouble", "trouble_no_extension", "trouble_asleep", "trouble_not_paired", "trouble_safari_closed", "trouble_tried", "left_one", "left_many", "leftover_one", "leftover_many",
    "last", "just_now", "closed", "closed_how", "connected", "connecting", "failed",
    "do_stop", "do_stop_all", "go_on", "do_show", "do_take", "do_close_one", "do_close_many", "do_fix", "do_again"]) compare(key, key);
  // English has no words of its own for two.
  for (const key of ["working", "more", "asks", "held", "left", "leftover"]) compare(`${key}_two`, `${key}_many`, "two");
  assert.deepEqual(wrong, []);
});
