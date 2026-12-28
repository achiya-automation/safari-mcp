// The job list the toolbar popup, the app and the command line show (jobs.js): what each agent is doing, in
// plain words, with host names only.
import test from "node:test";
import assert from "node:assert/strict";
import { createJobs, currentCall, noteTask, plainWords, agentName, hostOf, doingOf } from "../src/jobs.js";

const RECEIPT_A = "receipt_AAAAAAAAAAAAAAAAAAAA1";
const RECEIPT_B = "receipt_BBBBBBBBBBBBBBBBBBBB2";
const START = 1_766_400_000_000;

// A server with an injected clock and its own list of tracked tabs, as index.js keeps it.
function world({ browser = () => "101:Mon Dec 22 09:00:00 2026", askOver = (_ask) => {} } = {}) {
  const w = {
    t: START, opened: new Map(), aliases: new Map(), origins: new Map(), browser,
    open(receipt, url, session = "s1") {
      w.opened.set(receipt, { url, openedAt: w.t, sessionId: session, receipt, marker: "" });
      w.origins.set(receipt, new URL(url).origin);
    },
  };
  w.jobs = createJobs({
    now: () => w.t, openedTabs: () => w.opened, browser: () => w.browser(), askOver,
    newest: (receipt) => w.aliases.get(receipt) || receipt || "",
    addressOf: (receipt) => w.origins.get(w.aliases.get(receipt) || receipt) || null,
  });
  // One whole tool call, as the wrapper reports it.
  w.call = (name, { session = "s1", agent = "Claude", error, reply = {}, during, ...rest } = {}) => {
    const call = w.jobs.begin({ session, agent, name, ...rest });
    during?.();
    w.jobs.end(call, error ? { error } : reply);
    return call;
  };
  w.newTab = (receipt, url, rest = {}) => w.call("safari_new_tab", { url, reply: { receipt, url }, during: () => w.open(receipt, url, rest.session), ...rest });
  return w;
}

test("the status object has exactly the fields of the contract", () => {
  const w = world();
  const status = w.jobs.status({ rev: 42 });
  assert.deepEqual(status, {
    v: 1, rev: 42, state: "resting", agent: null, paused: null, trouble: null, asks: [], jobs: [],
    left: { tabs: 0, hosts: [] }, held: 0, done: [], tabs: { open: 0, idle: 0 }, sessions: 0,
  });
  assert.deepEqual(Object.keys(status),
    ["v", "rev", "state", "agent", "paused", "trouble", "asks", "jobs", "left", "held", "done", "tabs", "sessions"]);

  w.newTab(RECEIPT_A, "https://www.github.com/pulls?q=is:open", { task: "Checking open pull requests" });
  w.t += 5000;
  w.call("safari_read_page", { receipt: RECEIPT_A });
  const [job] = w.jobs.status().jobs;
  assert.deepEqual(Object.keys(job), ["id", "agent", "host", "task", "doing", "since", "at"]);
  assert.match(job.id, /^[a-z][0-9a-z]{1,12}$/);
  assert.deepEqual({ ...job, id: "" },
    { id: "", agent: "Claude", host: "github.com", task: "Checking open pull requests", doing: "reading", since: START, at: START + 5000 });

  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in to GitHub" });
  const [ask] = w.jobs.status().asks;
  assert.deepEqual(Object.keys(ask), ["id", "what", "host", "since"]);
  assert.match(ask.id, /^[a-z][0-9a-z]{1,12}$/);
  assert.deepEqual({ ...ask, id: "" }, { id: "", what: "Sign in to GitHub", host: "github.com", since: START + 5000 });
});

test("state is the first that is true: paused, waiting, trouble, working, left, resting", () => {
  const w = world();
  const paused = { by: "user", until: null, since: START };
  const trouble = { code: "asleep", since: START };
  w.newTab(RECEIPT_A, "https://example.com/");
  const question = w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Enter the code" });
  assert.equal(w.jobs.status({ paused, trouble }).state, "paused", "whoever stopped the agents hears that first");
  assert.equal(w.jobs.status({ trouble }).state, "waiting");
  w.jobs.answer(question.id);
  assert.equal(w.jobs.status({ trouble }).state, "trouble");
  assert.equal(w.jobs.status().state, "working");
  w.t += 60_001;
  assert.equal(w.jobs.status().state, "resting", "a minute after the last call nobody is working, and the page is not left yet");
  w.t += 10 * 60_000;
  assert.equal(w.jobs.status().state, "left");
  w.jobs.finished(w.jobs.status().jobs[0].id);
  assert.equal(w.jobs.status().state, "resting");
});

test("a call still running is work, however long it takes", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://example.com/");
  const call = w.jobs.begin({ session: "s1", name: "safari_wait_for", receipt: RECEIPT_A });
  w.t += 20 * 60_000;
  const status = w.jobs.status();
  assert.equal(status.state, "working");
  assert.equal(status.jobs[0].doing, "waiting");
  assert.equal(status.jobs[0].at, w.t);
  assert.deepEqual([status.left.tabs, status.tabs.idle], [0, 0]);
  w.jobs.end(call);
});

test("only host names leave: no address, title, receipt, session or token, whatever the agent and the page say", () => {
  const w = world();
  const SECRETS = [
    "AKIAIOSFODNN7EXAMPLE", "sk-ant-api03-Zz8yX7wV6uT5sR4qP3oN2mL1kJ0i", "hunter2pass", "jane.doe@corp.example", "eyJhbGciOiJIUzI1NiJ9",
    "/Users/jane/Secret/plan.pdf", "+1 (415) 555-0142", "inbox/message-9917", "550e8400-e29b-41d4-a716-446655440000",
  ];
  w.newTab(RECEIPT_A, `https://user:hunter2pass@www.mail.example.com/inbox/message-9917?token=${SECRETS[0]}#${SECRETS[4]}`, {
    session: "session-one-very-private", agent: agentName("cursor-vscode"),
    task: `Reading https://mail.example.com/inbox/message-9917?token=${SECRETS[0]} for jane.doe@corp.example with ${SECRETS[1]}`,
  });
  w.call("safari_navigate", { session: "session-one-very-private", receipt: RECEIPT_A, url: `https://bank.example.org/a?session=${SECRETS[4]}`,
    reply: { url: `https://bank.example.org/a?session=${SECRETS[4]}`, receipt: RECEIPT_B },
    during: () => { w.aliases.set(RECEIPT_A, RECEIPT_B); w.origins.set(RECEIPT_B, "https://bank.example.org"); } });
  w.jobs.ask({ session: "session-one-very-private", receipt: RECEIPT_B, what: `Call +1 (415) 555-0142 and open /Users/jane/Secret/plan.pdf, id 550e8400-e29b-41d4-a716-446655440000` });
  w.newTab("receipt_CCCCCCCCCCCCCCCCCCCC3", `https://files.example.net/${SECRETS[1]}/x`, { session: "session-two", task: `password=hunter2pass ${SECRETS[1]}` });
  w.opened.delete("receipt_CCCCCCCCCCCCCCCCCCCC3");
  const text = JSON.stringify(w.jobs.status());
  for (const secret of [...SECRETS, RECEIPT_A, RECEIPT_B, "receipt_", "session-one", "session-two", "https:", "?", "token="]) {
    assert.ok(!text.includes(secret), `the status carries ${secret}: ${text}`);
  }
  const status = JSON.parse(text);
  assert.equal(status.jobs[0].host, "bank.example.org", "the page is named by the host it is on now");
  assert.equal(status.jobs[0].task, "Reading mail.example.com for … with …");
  assert.equal(status.done[0].host, "files.example.net");
});

test("plain words stay as the agent wrote them", () => {
  for (const text of [
    "Checking open pull requests", "Sign in to LinkedIn", "公開中の依頼を確認しています", "Approve code 483920 in the app", "Compare prices and/or shipping",
    "Report for 2026-12-22", "Read the release-2026-notes on docs.example2.com", "Fill form 3 of 12 (50% done)", "Réserver une table à 20:30",
  ]) assert.equal(plainWords(text), text);
  assert.equal(plainWords("Open https://www.shop.example/cart?id=1 now"), "Open shop.example now");
  assert.equal(plainWords("Open shop.example/cart?id=1 now"), "Open shop.example now");
  assert.equal(plainWords("two\nlines\tand \u202Ereversed\u202C"), "two lines and reversed");
  assert.equal([...plainWords("🙂".repeat(200))].length, 80);
  assert.equal(plainWords("x ".repeat(100)).length <= 80, true);
  assert.equal(plainWords(undefined), "");
  assert.equal(plainWords({ toString() { return "an object"; } }), "an object");
});

test("a date with its time and a sum of money are not taken for a phone or a card", () => {
  for (const text of [
    "Pick a date: 12/01/2027 14:30 or 13/01/2027 9:00", "Choose a table for 24.12.2026 20:00", "Confirm the flight 2027-01-12 06:45",
    "Is 14.30 on 3-2-27 good for you?", "Book the room 12/01/2027-15/01/2027", "Book the room 12-15.1.2027", "\u05dc\u05d1\u05d7\u05d5\u05e8 24/12/2026 20:00",
    "Approve the transfer of 1250000 ILS", "Pay $1250000.50 now?", "Pay 1 234 567 USD", "Pay 1.250.000,50 €", "Pay 4,800 ₪ at the shop", "\u05dc\u05e9\u05dc\u05dd 1250000 \u05e9\"\u05d7",
    "Pick a time: Dec 24 2026 19:30 or Dec 25 2026 20:00", "Book a table for Dec 24 2026 10am", "Pick: 12.1.2027 14.30-15.30", "Pick 24.12 10.00-12.00", "Renew the 2026-2027 pass",
  ]) assert.equal(plainWords(text), text);
});

test("phones, cards and accounts stay out of a question, also beside a date or a sum", () => {
  for (const number of [
    "054-123-4567", "+1 415 555 0142", "1-800-555-0199", "02 12 34 56 78", "02.12.34.56.78", "4580 1212 2026 1234", "4580121220261234", "12-345-678901", "123-45-6789", "123456789",
  ]) {
    assert.equal(plainWords(`Use ${number} to go on`), "Use … to go on");
    assert.equal(plainWords(`Use ${number}.`), "Use …");
    assert.equal(plainWords(`On 12/01/2027 14:30 use ${number}, pay 1250000 ILS`), "On 12/01/2027 14:30 use …, pay 1250000 ILS");
  }
  assert.equal(plainWords("On 12/01/2027 0541234567"), "On 12/01/2027 …", "only the phone goes, not the date before it");
  for (const beside of ["USD 500", "ILS 4,800", "\u05e9\u05f4\u05d7 500", "₪", "ALL pages", "TRY again"]) {
    assert.equal(plainWords(`Use account 12345678 ${beside}`), `Use account … ${beside}`, "a currency beside an account makes no sum of it");
  }
});

test("the end of a question stays behind an address", () => {
  for (const text of ["Should I sign in to example.com?", "Read report.pdf?", "Is it example.com/?"]) {
    assert.equal(plainWords(text), text.replace("/?", "?"));
  }
  assert.equal(plainWords("Is https://shop.example/cart?id=1 yours?"), "Is shop.example yours?");
  assert.equal(plainWords("Is it https://shop.example/cart?id=1? Say so (see shop.example/help)."), "Is it shop.example? Say so (see shop.example).");
  assert.equal(plainWords("Is it jane@corp.example? Then write to jane@corp.example."), "Is it …? Then write to …");
});

test("what is too long ends with a whole word", () => {
  const long = "Sign in to the shop and confirm the payment of 4,800 for the order that waits there since Monday morning";
  assert.equal(plainWords(long), "Sign in to the shop and confirm the payment of 4,800 for the order that waits…");
  assert.equal(plainWords("Choose one of the rooms that are still free on that evening for a table of four, please"),
    "Choose one of the rooms that are still free on that evening for a table of four…", "without the comma before the cut");
  assert.equal(plainWords(`Look at ${"\u05d0".repeat(200)}`).length, 80, "one long word is cut inside");
  assert.equal([...plainWords("公開中の依頼を確認しています".repeat(20))].length, 80, "and so is a language without spaces");
});

test("a client is named as people know it", () => {
  assert.equal(agentName("claude-code"), "Claude");
  assert.equal(agentName("Claude Desktop"), "Claude");
  assert.equal(agentName("cursor-vscode"), "cursor-vscode");
  assert.equal(agentName("An editor whose name goes on and on"), "An editor whose name…");
  assert.equal(agentName(""), null);
  assert.equal(agentName(undefined), null);
});

test("two agents of different names have no one name, and each job keeps its own", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://example.com/");
  assert.equal(w.jobs.status().agent, "Claude");
  w.newTab(RECEIPT_B, "https://example.org/", { session: "s2", agent: "cursor-vscode" });
  const status = w.jobs.status();
  assert.equal(status.agent, null);
  assert.deepEqual(status.jobs.map((job) => job.agent).sort(), ["Claude", "cursor-vscode"]);
  assert.equal(status.sessions, 2);
});

test("host names: http(s) only, without www, never a port, a name or a password", () => {
  assert.equal(hostOf("https://www.example.com:8443/a"), "example.com");
  assert.equal(hostOf("example.com/path"), "example.com");
  assert.equal(hostOf("localhost:3000"), "localhost");
  assert.equal(hostOf("https://jane:secret@example.com/"), "example.com");
  for (const other of ["about:blank", "", null, "javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "favorites://"]) {
    assert.equal(hostOf(other), null, String(other));
  }
});

test("every tool has a word for what it does, and an unknown one is just running", () => {
  assert.deepEqual(
    ["safari_new_tab", "navigate", "safari_read_page", "safari_snapshot", "screenshot", "safari_native_click", "fill_form", "safari_wait_for", "safari_evaluate", "safari_new_thing"].map(doingOf),
    ["opening", "opening", "reading", "looking", "looking", "clicking", "filling", "waiting", "running", "running"],
  );
});

test("a page is left behind when its session fell silent for ten minutes or ended, and only idle while its agent works elsewhere", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.newTab(RECEIPT_B, "https://two.example/");
  w.t += 11 * 60_000;
  w.call("safari_click", { receipt: RECEIPT_B });
  let status = w.jobs.status();
  assert.deepEqual([status.left, status.tabs], [{ tabs: 0, hosts: [] }, { open: 2, idle: 1 }]);
  w.t += 10 * 60_000;
  status = w.jobs.status();
  assert.deepEqual([status.left, status.tabs], [{ tabs: 2, hosts: ["two.example", "one.example"] }, { open: 2, idle: 2 }]);
  assert.deepEqual(w.jobs.pages("left").map((page) => page.receipt), [RECEIPT_B, RECEIPT_A]);

  const ended = world();
  ended.newTab(RECEIPT_A, "https://one.example/");
  ended.jobs.sessionEnded("s1");
  assert.deepEqual(ended.jobs.status().left, { tabs: 1, hosts: ["one.example"] });
  assert.equal(ended.jobs.status().state, "left", "an agent that has gone does not work, however short ago it did");
});

test("finished pages: the newest twenty, with their task, and none for a Safari that was restarted", () => {
  const w = world();
  for (let i = 0; i < 25; i++) {
    const receipt = `receipt_finished_${String(i).padStart(10, "0")}`;
    w.newTab(receipt, `https://n${i}.example/`, { task: `Job ${i}` });
    w.t += 1000;
    w.call("safari_close_tab", { receipt, during: () => w.opened.delete(receipt) });
  }
  const { done, jobs } = w.jobs.status();
  assert.equal(done.length, 20);
  assert.deepEqual(done[0], { task: "Job 24", host: "n24.example", at: w.t });
  assert.deepEqual(jobs, []);

  let browser = "101:Mon Dec 22 09:00:00 2026";
  const restarted = world({ browser: () => browser });
  restarted.newTab(RECEIPT_A, "https://one.example/");
  assert.equal(restarted.jobs.status().tabs.open, 1);
  browser = "";
  assert.equal(restarted.jobs.status().tabs.open, 0, "Safari is closed");
  browser = "202:Mon Dec 22 10:00:00 2026";
  // The server still tracks the tab: only a close it did itself, or a refusal, tells it otherwise.
  for (let look = 1; look <= 3; look++) {
    const status = restarted.jobs.status();
    assert.deepEqual([status.tabs.open, status.done], [0, []], `look ${look} after the restart`);
  }
});

test("a page that is lost stays off the list while the server still tracks its tab, and leaves no trace of work done", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.jobs.lost(w.jobs.status().jobs[0].id);
  assert.equal(w.opened.size, 1);
  for (let look = 1; look <= 2; look++) assert.deepEqual([w.jobs.status().tabs.open, w.jobs.status().done], [0, []]);
  w.jobs.lost("j00000000"); // an id that names nothing
});

test("another process renews receipts on its own: only its replies tell, and the page stays one page", () => {
  const w = world();
  const theirs = { session: "other" };
  w.call("new_tab", { ...theirs, url: "https://one.example/", task: "Theirs", reply: { receipt: RECEIPT_A, url: "https://one.example/" } });
  w.call("click", { ...theirs, receipt: RECEIPT_A });
  w.call("get_tab_receipt", { ...theirs, receipt: RECEIPT_A, counts: false, reply: { receipt: RECEIPT_B, url: "https://two.example/" } });
  w.call("read_page", { ...theirs, receipt: RECEIPT_B });
  const list = () => w.jobs.status().jobs.map(({ host, task, doing }) => ({ host, task, doing }));
  assert.deepEqual(list(), [{ host: "two.example", task: "Theirs", doing: "reading" }]);
  // A second tab is a second page, also when the reply to a click brought it.
  const third = "receipt_CCCCCCCCCCCCCCCCCCCC3";
  w.call("click_open_popup", { ...theirs, receipt: RECEIPT_B, reply: { receipt: third, url: "https://three.example/" } });
  assert.deepEqual(list().map((job) => job.host).sort(), ["three.example", "two.example"]);
  w.call("close_tab", { ...theirs, receipt: RECEIPT_B });
  assert.deepEqual(list().map((job) => job.host), ["three.example"]);
});

test("the list keeps its order while several agents work: the page that was opened last comes first", () => {
  const w = world();
  for (const [session, receipt, host] of [["s1", RECEIPT_A, "one"], ["s2", RECEIPT_B, "two"], ["s3", "receipt_CCCCCCCCCCCCCCCCCCCC3", "three"]]) {
    w.newTab(receipt, `https://${host}.example/`, { session });
    w.t += 1000;
  }
  const hosts = () => w.jobs.status().jobs.map((job) => job.host);
  const opened = ["three.example", "two.example", "one.example"];
  for (const [session, receipt] of [["s1", RECEIPT_A], ["s2", RECEIPT_B], ["s1", RECEIPT_A]]) {
    w.call("safari_click", { session, receipt, during: () => assert.deepEqual(hosts(), opened) });
    w.t += 1000;
    assert.deepEqual(hosts(), opened);
  }
});

test("a command can be told which page of the list it is for, also when the call names no tab", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.t += 1000;
  w.newTab(RECEIPT_B, "https://two.example/");
  const hosts = new Map(w.jobs.status().jobs.map((job) => [job.id, job.host]));
  const host = (...call) => hosts.get(w.jobs.jobOf(...call));
  assert.deepEqual([host("s1", RECEIPT_A), host("s1", RECEIPT_B), host("s1", "")], ["one.example", "two.example", "two.example"]);
  assert.deepEqual([w.jobs.jobOf("s1", "receipt_unknown"), w.jobs.jobOf("s9", "")], [undefined, undefined]);
});

test("what the server asks a page around a tool's own work is not what the agent is doing", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.call("fill_form", { receipt: RECEIPT_A });
  for (const name of ["mark_tab", "get_url", "get_title"]) w.call(name, { receipt: RECEIPT_A });
  assert.equal(w.jobs.status().jobs[0].doing, "filling");
});

test("after a restart of the server, a receipt that works names a page again, and one that is gone names none", () => {
  const w = world();
  w.origins.set(RECEIPT_A, "https://example.com");
  w.call("safari_snapshot", { receipt: RECEIPT_A, task: "Look at the order" });
  assert.deepEqual(w.jobs.status().jobs.map(({ host, task, doing }) => ({ host, task, doing })), [{ host: "example.com", task: "Look at the order", doing: "looking" }]);
  w.call("safari_click", { receipt: RECEIPT_B, error: "Tab safety: this extension has no record of that receipt." });
  assert.equal(w.jobs.status().tabs.open, 1);
  w.call("safari_click", { receipt: RECEIPT_A, error: "Tab safety: the receipt's tab is closed. Open a new one with safari_new_tab." });
  assert.equal(w.jobs.status().tabs.open, 0);
});

test("a page the extension says is closed does not come back while the server still tracks it", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://example.com/");
  w.call("safari_click", { receipt: RECEIPT_A, error: "Tab safety: the receipt's tab is closed. Open a new one with safari_new_tab." });
  assert.equal(w.opened.size, 1);
  assert.equal(w.jobs.status().tabs.open, 0);
  assert.equal(w.jobs.status().done.length, 1);
});

test("a renewed receipt is the same page, and a reconnected agent keeps it", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/", { task: "First" });
  w.aliases.set(RECEIPT_A, RECEIPT_B);
  w.origins.set(RECEIPT_B, "https://two.example");
  w.call("safari_read_page", { receipt: RECEIPT_B, session: "s9" });
  const status = w.jobs.status();
  assert.deepEqual(status.jobs.map(({ host, task }) => ({ host, task })), [{ host: "two.example", task: "First" }]);
  w.jobs.sessionEnded("s1");
  assert.equal(w.jobs.status().left.tabs, 0, "the page moved to the session that used it last");
});

test("a task is what the agent said: from a parameter, from noteTask, and for the pages a script opens", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  assert.equal(w.jobs.status().jobs[0].task, null);
  const call = w.jobs.begin({ session: "s1", name: "safari_run_script", receipt: RECEIPT_A });
  currentCall.run({ noteTask: (text) => w.jobs.noteTask(call, text) }, () => noteTask("Fill the weekly report"));
  w.open(RECEIPT_B, "https://two.example/");
  w.jobs.end(call);
  assert.deepEqual(w.jobs.status().jobs.map((job) => job.task), ["Fill the weekly report", "Fill the weekly report"]);
  assert.doesNotThrow(() => noteTask("outside any call"));
});

test("a script with an address works in a page of its own, and says nothing about the page the session is on", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/", { task: "Writing a letter" });
  w.t += 11 * 60_000;
  const look = w.jobs.begin({ session: "s1", name: "safari_run_script", url: "https://two.example/", receipt: RECEIPT_A, task: "Comparing prices" });
  let [page] = w.jobs.status().jobs;
  assert.deepEqual([w.jobs.status().state, page.task, page.doing, page.at], ["working", "Writing a letter", "opening", START]);
  w.jobs.end(look);
  [page] = w.jobs.status().jobs;
  assert.deepEqual([page.host, page.task, page.at], ["one.example", "Writing a letter", START]);
  const here = w.jobs.begin({ session: "s1", name: "safari_run_script", receipt: RECEIPT_A, task: "Sending the letter" });
  assert.equal(w.jobs.status().jobs[0].task, "Sending the letter", "without one it works in the session's page");
  w.jobs.end(here);
});

test("a click that opens a page has the word of a click, and the new page is another one", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://shop.example/");
  for (const [name, receipt] of [["safari_click_and_open_popup", RECEIPT_B], ["click_open_popup", "receipt_CCCCCCCCCCCCCCCCCCCC3"]]) {
    const click = w.jobs.begin({ session: "s1", name, receipt: RECEIPT_A });
    assert.equal(w.jobs.status().jobs.find((job) => job.host === "shop.example").doing, "clicking", name);
    w.jobs.end(click, { receipt, url: "https://login.example/" });
  }
  assert.deepEqual(w.jobs.status().jobs.map((job) => job.host).sort(), ["login.example", "login.example", "shop.example"]);
});

test("two tabs opened at once each keep their own task", () => {
  const w = world();
  const first = w.jobs.begin({ session: "s1", name: "safari_new_tab", url: "https://one.example/", task: "One" });
  const second = w.jobs.begin({ session: "s1", name: "safari_new_tab", url: "https://two.example/", task: "Two" });
  w.open(RECEIPT_A, "https://one.example/");
  w.open(RECEIPT_B, "https://two.example/");
  w.jobs.end(second, { receipt: RECEIPT_B, url: "https://two.example/" });
  w.jobs.end(first, { receipt: RECEIPT_A, url: "https://one.example/" });
  const tasks = Object.fromEntries(w.jobs.status().jobs.map((job) => [job.host, job.task]));
  assert.deepEqual(tasks, { "one.example": "One", "two.example": "Two" });
});

test("a refused call shows that its session is alive and nothing else", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.t += 9 * 60_000;
  w.call("safari_click", { receipt: RECEIPT_A, counts: false });
  w.t += 5 * 60_000;
  const status = w.jobs.status();
  assert.equal(status.jobs[0].doing, "opening", "a click that never happened is not shown as one");
  assert.equal(status.left.tabs, 0, "and the page is not left behind while its agent still asks for it");
});

test("a page is on its way to an address for as long as the call runs; when the call failed it is where it was", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://shop.example/");
  const host = () => w.jobs.status().jobs[0].host;
  let onTheWay;
  const go = (url, error, during = () => {}) => {
    w.call("safari_navigate", { receipt: RECEIPT_A, url, error, during() { onTheWay = host(); during(); } });
    return [onTheWay, host()];
  };
  // The site may be one that the person keeps agents out of. The list must not say that an agent is there.
  assert.deepEqual(go("https://www.bank.example/login", "BLOCKED: nothing ran."), ["bank.example", "shop.example"]);
  w.origins.delete(RECEIPT_A);
  assert.deepEqual(go("https://www.bank.example/login", "BLOCKED: nothing ran."), ["bank.example", "shop.example"], "also when no receipt says where it is");
  // It arrived, and only the answer was lost.
  assert.deepEqual(go("https://docs.example/", "Extension timeout", () => w.origins.set(RECEIPT_A, "https://docs.example")), ["docs.example", "docs.example"]);
});

test("a session silent for a day is forgotten, with its pages, and they do not come back", () => {
  const other = world();
  other.call("safari_read_page", { receipt: RECEIPT_B });
  assert.equal(other.jobs.status().sessions, 1);
  other.t += 24 * 60 * 60_000 + 1;
  const status = other.jobs.status();
  assert.deepEqual([status.sessions, status.tabs.open, status.agent], [0, 0, null]);

  const tracked = world();
  tracked.newTab(RECEIPT_A, "https://one.example/");
  tracked.t += 24 * 60 * 60_000 + 1;
  for (let look = 1; look <= 2; look++) assert.equal(tracked.jobs.status().tabs.open, 0, `look ${look}, its tab still tracked`);
  tracked.call("safari_read_page", { receipt: RECEIPT_A });
  assert.deepEqual(tracked.jobs.status().jobs.map((job) => job.host), ["one.example"], "its agent came back to it");
});

test("a question: one per page, open for half an hour after its last call, answered once", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://www.linkedin.com/feed");
  const first = w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in to LinkedIn" });
  const again = w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in to LinkedIn" });
  assert.equal(first.id, again.id);
  assert.equal(w.jobs.status().asks.length, 1);
  assert.equal(w.jobs.status().jobs[0].doing, "waiting", "the page waits for the person, whatever was done in it last");
  w.t += 29 * 60_000;
  assert.equal(w.jobs.status().asks.length, 1);
  w.t += 60_000;
  assert.equal(w.jobs.status().asks.length, 0);
  assert.equal(w.jobs.answer(first.id), false, "a question that is gone cannot be answered");

  const heard = [];
  const other = w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Enter the code" });
  other.heard.add((answer) => heard.push(answer));
  assert.equal(w.jobs.answer(other.id), true);
  assert.equal(w.jobs.answer(other.id), false);
  assert.deepEqual(heard, ["done"]);
  assert.equal(w.jobs.status().asks.length, 0, "an answered question is off the list at once");
  assert.equal(w.jobs.openAsk("s1", RECEIPT_A).answer, "done", "and its answer waits for the agent");
});

test("asked again by an agent that reconnected, a question ends with the new session and not with the old one", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://bank.example/");
  const first = w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  w.call("safari_ask_person", { session: "s2", receipt: RECEIPT_A });
  const again = w.jobs.ask({ session: "s2", receipt: RECEIPT_A, what: "Sign in" });
  assert.equal(again.id, first.id);
  let heard = "";
  again.heard.add((answer) => { heard = answer; });
  w.jobs.sessionEnded("s1");
  assert.deepEqual([heard, w.jobs.status().asks.length], ["", 1], "somebody still waits for it");
  w.jobs.sessionEnded("s2");
  assert.deepEqual([heard, w.jobs.status().asks.length], ["closed", 0]);
});

test("closing the page ends the question about it", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  const heard = [];
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" }).heard.add((answer) => heard.push(answer));
  w.opened.clear();
  assert.equal(w.jobs.status().asks.length, 0);
  assert.deepEqual(heard, ["closed"]);
});

test("a question ends without an answer when its time is over, or when its agent works in that page again", () => {
  const over = [];
  const w = world({ askOver: (ask) => over.push(ask) });
  w.newTab(RECEIPT_A, "https://one.example/");
  w.newTab(RECEIPT_B, "https://two.example/");
  const ask = () => w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  ask();
  assert.equal(w.jobs.asksEndAt(), START + 30 * 60_000);
  w.t += 30 * 60_000;
  assert.deepEqual([w.jobs.status().asks, over, w.jobs.inUse(RECEIPT_A)], [[], [{ receipt: RECEIPT_A, sessionId: "s1" }], false]);
  assert.equal(w.jobs.asksEndAt(), Infinity);

  over.length = 0;
  const { id } = ask();
  for (const [name, receipt] of [["safari_snapshot", RECEIPT_A], ["safari_evaluate", RECEIPT_A], ["safari_click", RECEIPT_B]]) w.call(name, { receipt });
  assert.equal(w.jobs.askAbout(RECEIPT_A)?.id, id, "looking at the page and work elsewhere leave it open");
  const waiting = ask();
  waiting.waiting = 1;
  w.call("safari_click", { receipt: RECEIPT_A });
  assert.equal(w.jobs.askAbout(RECEIPT_A)?.id, id, "a call waits for the answer at this moment");
  waiting.waiting = 0;
  w.call("safari_click", { receipt: RECEIPT_A });
  assert.deepEqual([w.jobs.askAbout(RECEIPT_A), over, w.jobs.inUse(RECEIPT_A)], [null, [{ receipt: RECEIPT_A, sessionId: "s1" }], true]);

  over.length = 0;
  w.jobs.answer(ask().id);
  w.call("safari_fill", { receipt: RECEIPT_A });
  assert.deepEqual([w.jobs.openAsk("s1", RECEIPT_A), over], [null, []], "one that was answered is only put away");
});

test("before a tab is closed: whether the person was asked about it, and which session works in it", () => {
  const over = [];
  const w = world({ askOver: (ask) => over.push(ask) });
  w.newTab(RECEIPT_A, "https://one.example/");
  w.t += 1000;
  w.newTab(RECEIPT_B, "https://two.example/");
  const asked = () => [...w.opened.keys()].filter((key) => w.jobs.asking(key));
  assert.deepEqual(asked(), []);
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  assert.deepEqual(asked(), [RECEIPT_A]);
  w.jobs.ask({ session: "s1", what: "Pick a day" });
  assert.deepEqual(asked(), [RECEIPT_A, RECEIPT_B], "without a receipt it is about the page the session opened last");
  w.jobs.answer(w.jobs.openAsk("s1", RECEIPT_A).id);
  assert.deepEqual(asked(), [RECEIPT_B], "one that was answered is over");
  w.t += 30 * 60_000;
  assert.deepEqual(asked(), [], "and so is one whose time is over");

  // Another process of the server shows this one. It keeps the page here as well, and that is all it does here.
  over.length = 0;
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in", elsewhere: true });
  assert.deepEqual([asked(), w.jobs.openAsks(), w.jobs.askAbout(RECEIPT_A), w.jobs.status().asks], [[RECEIPT_A], [], null, []]);
  w.t += 30 * 60_000;
  assert.deepEqual([asked(), over], [[], []], "its end is told where it was shown");
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in", elsewhere: true });
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  assert.equal(w.jobs.openAsks().length, 1, "asked again when that process is gone, it is shown here");

  const holders = () => [RECEIPT_A, RECEIPT_B].map((receipt) => w.jobs.holder(receipt));
  assert.deepEqual(holders(), ["s1", "s1"]);
  w.call("safari_read_page", { receipt: RECEIPT_A, session: "s2" });
  assert.deepEqual(holders(), ["s2", "s1"], "whoever used it last");
  w.jobs.sessionEnded("s2");
  assert.deepEqual(holders(), ["", "s1"], "nobody once that session has ended");
  assert.deepEqual([w.jobs.holder("receipt_CCCCCCCCCCCCCCCCCCCC3"), w.jobs.holder("")], ["", ""]);
});

test("the pages an agent works in: a call that runs, or one in the last minute", () => {
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.newTab(RECEIPT_B, "https://two.example/");
  const recent = () => w.jobs.recent().map((page) => page.receipt).sort();
  assert.deepEqual(recent(), [RECEIPT_A, RECEIPT_B]);
  w.t += 59_000;
  const call = w.jobs.begin({ session: "s1", agent: "Claude", name: "safari_wait_for", receipt: RECEIPT_B });
  w.t += 60_000;
  assert.deepEqual(recent(), [RECEIPT_B]);
  w.jobs.end(call);
  assert.deepEqual(recent(), [RECEIPT_B]);
  w.t += 60_000;
  assert.deepEqual(recent(), []);
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  w.t += 5 * 60_000;
  assert.deepEqual(recent(), [RECEIPT_A], "and one whose question is still open");
});

test("pages nobody uses: two hours without a call from their session, counted from the end of a pause, never with an open question", () => {
  const HOURS_2 = 120 * 60_000;
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  const due = (options = {}) => w.jobs.unused({ idleMs: HOURS_2, ...options });
  assert.deepEqual(due(), { due: [], next: START + HOURS_2 });
  w.t += HOURS_2 - 1;
  assert.equal(due().due.length, 0);
  w.t += 1;
  assert.deepEqual(due().due.map((page) => page.receipt), [RECEIPT_A]);
  assert.equal(due({ floor: START + 1000 }).due.length, 0, "a pause that ended later starts the count again");
  assert.equal(w.jobs.unused({ idleMs: 0 }).due.length, 0, "0 means never");
  w.jobs.ask({ session: "s1", receipt: RECEIPT_A, what: "Sign in" });
  assert.equal(due().due.length, 0);
  assert.ok(due().next > w.t, "and it is looked at again later");
});

test("a busy session keeps all its pages, and another server's own limit counts for its pages", () => {
  const HOURS_2 = 120 * 60_000;
  const w = world();
  w.newTab(RECEIPT_A, "https://one.example/");
  w.newTab(RECEIPT_B, "https://two.example/");
  w.t += HOURS_2 - 1000;
  w.call("safari_read_page", { receipt: RECEIPT_B });
  w.t += 2000;
  assert.equal(w.jobs.unused({ idleMs: HOURS_2 }).due.length, 0);

  const peer = world();
  peer.call("navigate", { receipt: RECEIPT_A, session: "peer", idleMs: 0 });
  peer.t += 10 * HOURS_2;
  assert.equal(peer.jobs.unused({ idleMs: HOURS_2 }).due.length, 0);
});

test("the next change is known, so that nothing has to look at the clock in a loop", () => {
  const w = world();
  assert.equal(w.jobs.nextChangeAt(), Infinity);
  w.newTab(RECEIPT_A, "https://one.example/");
  assert.equal(w.jobs.nextChangeAt(), START + 60_000);
  w.t += 60_000;
  assert.equal(w.jobs.nextChangeAt(), START + 10 * 60_000);
});
