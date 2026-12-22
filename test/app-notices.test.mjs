// The Mac tells the person when an agent needs them. Safari MCP decides what is worth telling and starts the
// app for it; here the app's real code posts, takes back and leaves, with a notification center made of paper.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, describe, test } from "node:test";
import { EMPTY, startControlServer } from "./app/control-server.mjs";
import { addWords, compileTool, noSwift, noWords, temporaryFolder } from "./app/swift.mjs";

const BRIDGE = randomBytes(32).toString("hex");
const SINCE = 1766408400000;
const CODE = { id: "a1", kind: "ask", agent: "Claude", what: "The code from your phone.", host: "clinic.example", since: SINCE };
const LOST = { id: "t1", kind: "trouble", agent: "Claude", what: null, host: null, since: SINCE };
const BOOKED = { id: "d1", kind: "done", agent: "Claude", what: "Moving the dentist to Friday", host: "clinic.example", since: SINCE };
const key = (notice) => `${notice.id} ${notice.since}`;

const cleanup = [];
after(async () => { for (const stop of cleanup.reverse()) await stop(); });

const NOTICES = ["Shared/TokenFile.swift", "Shared/ControlStatus.swift", "Shared/ControlClient.swift", "App/Guide.swift", "App/GuidePage.swift", "App/Sentence.swift", "App/ControlFeed.swift", "App/Notices.swift"];
let tool;
const compiled = () => tool ??= compileTool("background-app", NOTICES);

let folders = 0;
const newFolder = () => temporaryFolder(`notices-${folders++}`);
const server = async (notices, options) => { const started = await startControlServer(BRIDGE, { status: { ...EMPTY, notices }, ...options }); cleanup.push(() => started.stop()); return started; };

/** Starts the app without a window, as `open -g safari-mcp-app:notices` does. */
function start(port, { folder = newFolder(), permission = "yes", command = compiled(), words = [] } = {}) {
  const child = spawn(command, [String(port), BRIDGE, folder, permission, ...words], { stdio: ["pipe", "pipe", "inherit"] });
  cleanup.push(() => child.kill());
  const events = [], waiting = new Set(), started = Date.now();
  createInterface({ input: child.stdout }).on("line", (line) => {
    events.push({ ...JSON.parse(line), ms: Date.now() - started });
    for (const look of waiting) look();
  });
  const ended = new Promise((done) => { child.on("exit", done); });
  const find = (name, from) => events.slice(from).find((event) => name in event);
  return {
    folder, events, kill: () => { child.kill(); return ended; },
    say: (line) => child.stdin.write(`${line}\n`),
    all: (name) => events.filter((event) => name in event).map((event) => event[name]),
    /** The next event of this name, counted from now or from the start. */
    async see(name, { within = 4000, from = 0 } = {}) {
      const deadline = Date.now() + within;
      while (!find(name, from)) {
        const left = deadline - Date.now();
        if (left <= 0) assert.fail(`no "${name}" within ${within} ms, only ${JSON.stringify(events)}`);
        await new Promise((done) => { const look = () => { clearTimeout(timer); waiting.delete(look); done(); }; const timer = setTimeout(look, left); waiting.add(look); });
      }
      return find(name, from)[name];
    },
    board: () => JSON.parse(readFileSync(join(folder, "board.json"), "utf8")),
    setBoard: (slips) => writeFileSync(join(folder, "board.json"), JSON.stringify(slips)),
  };
}
const moment = (ms) => new Promise((done) => setTimeout(done, ms));

describe("the Mac tells the person", { skip: noSwift, concurrency: true }, () => {
  test("a question is told once, stays while it is open, and is taken back when it was answered", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port);
    const { ms: _ms, ...posted } = await app.see("posted");
    assert.deepEqual(posted, { key: key(CODE), kind: "ask", title: "Claude needs you", text: "\u2068The code from your phone\u2069, on \u2068clinic.example\u2069" });
    await moment(3500);
    assert.equal(app.all("left").length, 0, "it stays, so that it can take the notice back");
    assert.deepEqual(mcp.seen.map(({ url }) => url.split("?")[0]), ["/control/v1/challenge", "/control/v1/status", "/control/v1/watch/1"], "it asked once and waits to be told");
    assert.equal(mcp.seen.at(-1).headers["x-safari-mcp-control-as"], "app", "so Safari MCP does not start it a second time");

    mcp.change({ notices: [] });
    assert.deepEqual(await app.see("tookBack", { within: 500 }), [key(CODE)]);
    await app.see("left", { within: 3000 });
    assert.equal(app.all("posted").length, 1);
    assert.deepEqual(app.board(), []);
  });

  test("a second question is told while the first one is still open", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port);
    await app.see("posted");
    await moment(2300);
    const next = { ...CODE, id: "a2", what: "Sign in to the bank", host: "bank.example", since: SINCE + 5000 };
    mcp.change({ notices: [CODE, next] });
    await moment(500);
    assert.deepEqual(app.all("posted").map((notice) => notice.key), [key(CODE), key(next)]);
    assert.equal(app.all("asked").length, 2, "the person can say no in between");
    assert.equal(app.all("tookBack").length, 0);
  });

  test("what the person put away does not come back when the app starts again", async () => {
    const mcp = await server([CODE]);
    const first = start(mcp.port);
    await first.see("posted");
    await moment(200);
    await first.kill();
    first.setBoard([]);
    const second = start(mcp.port, { folder: first.folder });
    await moment(1500);
    assert.deepEqual(second.events, []);

    // Safari MCP restarted and counts from one again. This is another question.
    mcp.change({ notices: [{ ...CODE, since: SINCE + 60_000 }] });
    assert.equal((await second.see("posted")).key, `a1 ${SINCE + 60_000}`);
  });

  test("what still hangs there after the app was closed is taken back at the next start", async () => {
    const mcp = await server([]);
    const folder = newFolder();
    const app = start(mcp.port, { folder });
    app.setBoard([{ key: key(CODE), kind: "ask", at: Date.now() / 1000 }]);
    assert.deepEqual(await app.see("tookBack"), [key(CODE)]);
    await app.see("left");
  });

  test("a finished job is told, and the app leaves at once", async () => {
    const mcp = await server([BOOKED]);
    const app = start(mcp.port);
    const posted = await app.see("posted");
    assert.deepEqual([posted.title, posted.text], ["Claude is done", "Moving the dentist to Friday"]);
    await app.see("left", { within: 1500 });
    assert.equal(app.board().length, 1, "it hangs there for whoever comes back later");
    assert.equal(app.all("tookBack").length, 0);

    mcp.change({ notices: [] });
    const again = start(mcp.port, { folder: app.folder });
    await again.see("left");
    assert.equal(again.board().length, 1, "also after Safari MCP stopped telling it");

    again.setBoard([{ key: key(BOOKED), kind: "done", at: Date.now() / 1000 - 3601 }]);
    const later = start(mcp.port, { folder: app.folder });
    assert.deepEqual(await later.see("tookBack"), [key(BOOKED)], "and not for ever");
  });

  test("a lost Safari is told until it is back", async () => {
    const mcp = await server([LOST]);
    const app = start(mcp.port);
    const posted = await app.see("posted");
    assert.deepEqual([posted.title, posted.text], ["Claude can’t reach Safari", "Click here to connect them again."]);
    await moment(1200);
    assert.equal(app.all("left").length, 0);
    mcp.change({ notices: [] });
    assert.deepEqual(await app.see("tookBack"), [key(LOST)]);
    await app.see("left");
  });

  test("with nothing to tell it leaves again and never asks for permission", async () => {
    // Any web page can open the app's address. This is all that comes of it.
    const mcp = await server([]);
    const app = start(mcp.port);
    await app.see("left", { within: 2000 });
    assert.deepEqual(app.events.map(({ ms: _ms, ...event }) => event), [{ left: true }]);
    assert.deepEqual(mcp.calls, []);
  });

  test("a person who said no is left alone", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port, { permission: "no" });
    await app.see("left", { within: 2000 });
    assert.equal(app.all("asked").length, 1);
    assert.equal(app.all("posted").length, 0);
  });

  test("a question that was answered while macOS asked for permission is not told any more", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port, { permission: "slow" });
    await app.see("asked");
    await moment(2300);
    assert.equal(app.all("left").length, 0, "the question is still open");
    const next = { ...CODE, id: "a2", since: SINCE + 5000 };
    mcp.change({ notices: [next] });
    await moment(300);
    app.say("allow");
    assert.equal((await app.see("posted")).key, key(next));
    await moment(300);
    assert.equal(app.all("posted").length, 1);
  });

  test("a permission nobody answers keeps no app alive", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port, { permission: "slow" });
    await app.see("asked");
    await moment(2300);
    mcp.change({ notices: [] });
    await app.see("left", { within: 1500 });
  });

  test("an older Safari MCP has nothing to tell", async () => {
    const mcp = await server([], { as: "older" });
    const app = start(mcp.port);
    await app.see("left", { within: 2500 });
    assert.equal(app.all("asked").length, 0);
  });

  test("when Safari MCP is gone for good, its questions are taken back", async () => {
    const mcp = await startControlServer(BRIDGE, { status: { ...EMPTY, notices: [CODE] } });
    const app = start(mcp.port);
    await app.see("posted");
    await moment(2300);
    await mcp.stop();
    await moment(4000);
    assert.equal(app.all("tookBack").length, 0, "a restart takes a few seconds and changes nothing");
    assert.deepEqual(await app.see("tookBack", { within: 20_000 }), [key(CODE)]);
    await app.see("left");
  });

  test("the app stays while its window is open", async () => {
    const mcp = await server([]);
    const app = start(mcp.port);
    app.say("window open");
    await moment(1500);
    assert.equal(app.all("left").length, 0);
    app.say("window closed");
    await app.see("left", { within: 1500 });
  });
});

describe("the person presses a notification", { skip: noSwift, concurrency: true }, () => {
  test("itself: their page comes to the front", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port);
    await app.see("posted");
    app.say("press a1 ask");
    assert.equal(await app.see("next"), "safari");
    assert.deepEqual(mcp.calls, ["show/a1"]);
  });

  test("and the page is gone: the window says how things stand", async () => {
    const mcp = await server([CODE]);
    mcp.cannot.add("show/a1");
    const app = start(mcp.port);
    app.say("press a1 ask");
    assert.equal(await app.see("next"), "window(fixing: false)");
  });

  test("its button: the agent goes on, also when the press is what started the app", async () => {
    const mcp = await server([CODE]);
    mcp.delay = 1200;
    const app = start(mcp.port);
    app.say("press a1 ask done");
    assert.equal(await app.see("next"), "nothing");
    assert.deepEqual(mcp.calls, ["ask/a1/done"]);
  });

  test("the app does not leave before the press was carried out", async () => {
    const mcp = await server([]);
    mcp.delay = 2500;
    const app = start(mcp.port);
    app.say("press a1 ask");
    await app.see("left", { within: 5000 });
    assert.deepEqual(app.events.map((event) => Object.keys(event)[0]), ["next", "left"]);
  });

  test("about a lost Safari, or a finished job", async () => {
    const mcp = await server([LOST, BOOKED]);
    const app = start(mcp.port);
    app.say("press t1 trouble");
    assert.equal(await app.see("next"), "window(fixing: true)", "the window shows it and connects again");
    const from = app.events.length;
    app.say("press d1 done");
    assert.equal(await app.see("next", { from }), "agent", "the answer is where the person asked");
    assert.deepEqual(mcp.calls, [], "there is no page to show");
  });

  test("and another app comes forward only when this one is in front and can make room for it", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port);
    await app.see("posted");
    app.say("front no");
    app.say("press a1 ask");
    app.say("press d1 done");
    await moment(300);
    assert.deepEqual(app.all("next"), []);
    app.say("front yes");
    await app.see("next");
    await app.see("next", { from: app.events.findIndex((event) => "next" in event) + 1 });
    assert.deepEqual(app.all("next").sort(), ["agent", "safari"]);
  });

  test("or after a second, should macOS leave this app where it is", async () => {
    const mcp = await server([CODE]);
    const app = start(mcp.port);
    await app.see("posted");
    app.say("front no");
    const pressed = Date.now();
    app.say("press d1 done");
    assert.equal(await app.see("next"), "agent");
    assert.ok(Date.now() - pressed >= 1000);
  });
});

describe("what macOS gets and gives back", { skip: noSwift }, () => {
  const said = (notices) => execFileSync(compileTool("pressed-notice", [...NOTICES, "App/NotificationBoard.swift"]), [JSON.stringify({ notices })], { encoding: "utf8" })
    .trim().split("\n").map((line) => JSON.parse(line));

  test("a press leads back to its notice, and macOS hears on the main thread that it was carried out", () => {
    const [code, lost, booked, foreign] = said([CODE, { ...LOST, agent: null }, BOOKED]);
    // macOS remembers these names for what hangs there already, also when the app is replaced.
    assert.deepEqual([code.key, code.info, code.category], [key(CODE), { id: "a1", kind: "ask", agent: "Claude" }, "question"]);
    assert.deepEqual(code.pressed, { id: "a1", kind: "ask", agent: "Claude", isDone: false, answeredOnMain: true });
    assert.deepEqual(code.button, { ...code.pressed, isDone: true });
    assert.deepEqual(lost.pressed, { id: "t1", kind: "trouble", agent: "", isDone: false, answeredOnMain: true });
    assert.deepEqual(booked.pressed, { id: "d1", kind: "done", agent: "Claude", isDone: false, answeredOnMain: true });
    assert.deepEqual(foreign.pressed, { answeredOnMain: true }, "an answer in any case, because macOS waits for one");

    assert.deepEqual([code, lost, booked].map((notice) => [notice.category, notice.hasSound]), [["question", true], ["", false], ["", false]], "only a question has a button and a sound");
    assert.deepEqual(code.shown, ["banner", "list", "sound"]);
    assert.deepEqual(code.shownBesideTheWindow, ["list"], "the window in front of them says the same");
  });
});

describe("the words of a notification", { skip: noWords }, () => {
  let command;
  function translated() {
    const copy = join(temporaryFolder("words"), "background-app");
    copyFileSync(compiled(), copy);
    return addWords(copy);
  }

  const words = async (notice, language) => {
    command ??= translated();
    const mcp = await server([{ ...CODE, ...notice }]);
    const app = start(mcp.port, { command, words: ["-AppleLanguages", `(${language})`] });
    const { title, text } = await app.see("posted");
    await app.kill();
    // Words in two directions are kept apart by marks nobody sees.
    return [title, text].map((line) => line.replace(/[\u2068\u2069]/g, ""));
  };

  test("in Hebrew", async () => {
    assert.deepEqual(await words({ what: "הקוד שהגיע לטלפון" }, "he"), ["קלוד מחכה לך", "הקוד שהגיע לטלפון, ב‑clinic.example"]);
    assert.deepEqual(await words({ kind: "done", what: "העברת התור לשיניים ליום שישי" }, "he"), ["קלוד סיים", "העברת התור לשיניים ליום שישי"]);
    assert.deepEqual(await words({ kind: "done", what: "הזמנת שולחן", more: 1 }, "he"), ["קלוד סיים", "הזמנת שולחן, ועוד אחת"]);
    assert.deepEqual(await words({ kind: "done", what: "הזמנת שולחן", more: 2 }, "he"), ["קלוד סיים", "הזמנת שולחן, ועוד שתיים"]);
    assert.deepEqual(await words({ kind: "done", what: "הזמנת שולחן", more: 5 }, "he"), ["קלוד סיים", "הזמנת שולחן, ועוד 5"]);
    assert.deepEqual(await words({ kind: "trouble" }, "he"), ["קלוד לא מצליח להגיע לספארי", "לוחצים כאן כדי לחבר ביניהם מחדש."]);
  });

  test("the website is named once, and only when it is known", async () => {
    assert.deepEqual(await words({ what: "Sign in to LinkedIn", host: "www.linkedin.com" }, "en"), ["Claude needs you", "Sign in to LinkedIn"]);
    assert.deepEqual(await words({ what: "Sign in", host: "www.linkedin.com" }, "en"), ["Claude needs you", "Sign in, on linkedin.com"]);
    assert.deepEqual(await words({ what: "Sign in", host: null }, "en"), ["Claude needs you", "Sign in"]);
    assert.deepEqual(await words({ what: null }, "en"), ["Claude needs you", "clinic.example"]);
    assert.deepEqual(await words({ agent: "Cursor", what: "Sign in", host: null }, "en"), ["Cursor needs you", "Sign in"]);
    assert.deepEqual(await words({ agent: null, what: "Sign in", host: null }, "en"), ["The agent needs you", "Sign in"]);
  });
});
