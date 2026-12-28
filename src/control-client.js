// control-client.js — the person's buttons in a terminal: status, pause, resume, close-tabs and show-tabs.
//
// They go to the Safari MCP that runs on this Mac, over the signed control channel (control.js), as those of the
// popup and of the Mac app do. A pause needs none that runs: it is a record on this Mac, which the next one to start
// reads before it does anything.
//
//   process.exitCode = await controlCommand(process.argv.slice(2));

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { CHALLENGE_PATH, hmacHex, requestProofMessage, serverProofMessage } from "./bridge-challenge.js";
import { clock, controlKey, createHoldFile } from "./control.js";

const PORTS = [9224, 9228, 9232, 9236]; // where the extension and the Mac app look for one, too
const ANSWER_MS = 3000;
const PAGES_MS = 75_000; // the extension may have to wake up first, and every page takes its moment
const WORKING_MS = 60_000;
const STATES = ["paused", "waiting", "trouble", "working", "left", "resting"]; // what is told first

const USAGE = "Use one of: safari-mcp status | pause [30|60|120] | resume | close-tabs [--all] | show-tabs";
const OLDER = "A Safari MCP from before the last update is still running";
const REOPEN = "Quit the app that uses it, such as Claude, and open it again.";

// ---------- the words ----------

const pages = (number) => (number === 1 ? "one page" : `${number} pages`);
const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0] || "");
const sites = (hosts) => list(hosts.length > 4 ? [...hosts.slice(0, 3), `${hosts.length - 3} more sites`] : hosts);

function pausedLine({ by, until }, held = 0) {
  const waiting = held ? `, and ${held === 1 ? "one of them waits" : `${held} of them wait`} to go on` : "";
  const end = until === null ? "" : ` until ${clock(until)}`;
  if (by === "focus") return `A Focus of this Mac has stopped the agents${end}${waiting}.`;
  return `The agents are paused${end}${waiting}. To let them go on: npx safari-mcp resume`;
}

/** What the agents are doing, in one line. */
export function statusLine(status, now = Date.now()) {
  const who = status.agent || "An agent";
  if (status.state === "waiting") {
    const [{ host, what }, ...others] = status.asks;
    const more = others.length ? ` ${others.length === 1 ? "One more thing is" : `${others.length} more things are`} waiting for you.` : "";
    return `${who} needs you${host ? ` on ${host}` : ""}: ${/[.!?…]$/.test(what) ? what : `${what}.`}${more}`;
  }
  if (status.state === "trouble") {
    return status.trouble.code === "safari_closed" ? `${who} can't reach Safari, because it is closed.`
      : `${who} can't reach Safari. To see what is missing: npx safari-mcp setup`;
  }
  if (status.state === "paused") return pausedLine(status.paused, status.held);
  if (status.state === "working") {
    const busy = status.jobs.filter((job) => now - job.at < WORKING_MS);
    const names = [...new Set(busy.map((job) => job.agent || "an agent"))];
    const hosts = [...new Set(busy.map((job) => job.host).filter(Boolean))];
    const working = (list(names) || who).replace(/^an agent\b/, "An agent");
    return `${working} ${names.length > 1 ? "are" : "is"} working in ${sites(hosts) || "Safari"}.`;
  }
  if (status.state === "left") {
    const [were, them] = status.left.tabs === 1 ? ["One page was", "it"] : [`${pages(status.left.tabs)} were`, "them"];
    return `No agent is working in Safari. ${were} left open. To close ${them}: npx safari-mcp close-tabs`;
  }
  return "No agent is working in Safari.";
}

// ---------- the way to the one that runs ----------

/** One request: { code, body }, or null when nothing answers. */
const http = (port, method, path, headers = {}, timeout = ANSWER_MS) => new Promise((resolve) => {
  const req = request({ host: "127.0.0.1", port, method, path, headers, timeout }, (res) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (part) => { text += part; });
    res.on("error", () => resolve(null));
    res.on("end", () => {
      let body = null;
      try { body = JSON.parse(text); } catch {}
      resolve({ code: res.statusCode, body });
    });
  });
  req.on("timeout", () => req.destroy());
  req.on("error", () => resolve(null));
  req.end();
});

// The Safari MCPs that run here. Whatever listens on such a port has to prove first that it holds the key, and is
// sent nothing else until then. One from before the pause existed proves only the key of its time.
async function findRunning(ports, token) {
  const key = controlKey(token);
  if (!key) return [];
  const nonceFrom = async (port, path, itsKey) => {
    const mine = randomBytes(24).toString("hex");
    const { nonce = "", proof } = (await http(port, "GET", `${path}?c=${mine}`))?.body || {};
    return proof === hmacHex(itsKey, serverProofMessage(mine, nonce, port)) ? nonce : "";
  };
  const found = await Promise.all(ports.map(async (port) => {
    const nonce = await nonceFrom(port, "/control/v1/challenge", key);
    if (!nonce) return (await nonceFrom(port, CHALLENGE_PATH, token)) ? { older: true } : null;
    const workerId = `cli-${randomBytes(8).toString("hex")}`;
    return {
      older: false,
      send(line, timeout = ANSWER_MS) {
        const [method, name] = line.split(" ");
        const path = `/control/v1/${name}`;
        return http(port, method, path, {
          "x-safari-mcp-nonce": nonce, "x-safari-mcp-worker": workerId,
          "x-safari-mcp-proof": hmacHex(key, requestProofMessage({ nonce, workerId, port, method, path })),
        }, timeout);
      },
    };
  }));
  return found.filter(Boolean);
}

// ---------- the commands ----------

// What may follow each command.
const COMMANDS = new Map([["status", /^$/], ["pause", /^(?:0|30|60|120)?$/], ["resume", /^$/], ["close-tabs", /^(?:--all)?$/], ["show-tabs", /^$/]]);

/**
 * Runs one command, prints one plain line, and resolves to the exit code: 0 = done, 1 = not done, 2 = no such command.
 */
export async function controlCommand(argv = process.argv.slice(2), {
  env = process.env, home = homedir(), print = console.log, complain = console.error,
  ports = Number(env.SAFARI_MCP_BRIDGE_PORT) ? [Number(env.SAFARI_MCP_BRIDGE_PORT)] : PORTS,
  // A person has a terminal in front of them. The shell an agent runs its commands in has none.
  inTerminal = Boolean(process.stdin.isTTY || process.stdout.isTTY),
  // The extension puts the window before Safari's others. Only the program in front, here the terminal, can put Safari
  // before itself.
  bringSafari = () => /** @type {Promise<void>} */ (new Promise((resolve) => { execFile("/usr/bin/open", ["-a", "Safari"], () => resolve()); })),
} = {}) {
  const [command, ...rest] = argv;
  const given = rest.join(" ");
  const done = (line) => { print(line); return 0; };
  const failed = (line) => { complain(line); return 1; };
  if (!COMMANDS.get(command)?.test(given)) { complain(USAGE); return 2; }
  if (command === "resume" && !inTerminal) {
    return failed("Only the person at this Mac lets the agents go on: with Safari MCP's button in Safari's toolbar, or by typing this command in a terminal.");
  }

  let token = "";
  try { token = readFileSync(join(home, ".safari-mcp-bridge-token"), "utf8").trim(); } catch {}
  const running = await findRunning(ports, token);
  const older = running.some((one) => one.older);
  const asked = running.filter((one) => !one.older);
  /** Asks every one of them. Returns the answers that came. */
  const all = async (line, timeout = undefined) => (await Promise.all(asked.map((one) => one.send(line, timeout)))).filter((answer) => answer?.body);

  // The record on this Mac, for when nobody runs who could change it.
  let unsaved = false;
  const record = createHoldFile(join(home, ".safari-mcp", "control.json"), { log: () => { unsaved = true; } });

  if (command === "status") {
    const states = (await all("GET status")).map((answer) => answer.body).sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state));
    if (states.length) {
      const busy = states.filter((status) => status.state !== "resting");
      return done([...new Set((busy.length ? busy : states.slice(0, 1)).map((status) => statusLine(status)))].join("\n"));
    }
    if (older) return failed(`${OLDER}, and it can't say what the agents are doing. ${REOPEN}`);
    const hold = record.active();
    return done(hold ? pausedLine(hold) : "No agent is connected to Safari.");
  }

  if (command === "pause") {
    const [answer] = await all(`POST pause/${given || 0}`);
    if (!answer) record.pause(Number(given));
    const hold = answer?.body.paused || record.active();
    if (unsaved || !hold) return failed("The pause could not be saved, so the agents are not paused. Is the disk full?");
    if (older) return failed(`${OLDER}, and it doesn't stop for a pause. ${REOPEN}`);
    return done(pausedLine(hold));
  }

  if (command === "resume") {
    const answers = await all("POST resume");
    if (!answers.length) record.resume();
    if (unsaved) return failed("The end of the pause could not be saved, so the agents are still paused. Is the disk full?");
    // The switch of an older extension is in Safari, and only there it is turned on again.
    if (answers.some((answer) => answer.body.paused)) return failed("Still paused: the switch of Safari MCP in Safari's toolbar is off. Turn it on there.");
    return done("The agents can use Safari again.");
  }

  if (older && !asked.length) return failed(`${OLDER}, and it doesn't know this command. ${REOPEN}`);

  if (command === "close-tabs") {
    const open = (answers) => answers.reduce((sum, { body }) => sum + (given ? body.tabs.open : body.left.tabs), 0);
    const before = open(await all("GET status"));
    if (!before) return done(given ? "The agents have no page open." : "The agents left no page open. To close the pages they work in, too: npx safari-mcp close-tabs --all");
    const answers = await all(`POST close-tabs/${given ? "all" : "idle"}`, PAGES_MS);
    const closed = Math.max(0, before - open(answers));
    if (answers.length === asked.length && answers.every((answer) => answer.code === 200)) return done(`Closed ${pages(closed)}.`);
    return failed(`Closed ${closed} of ${pages(before)}. The rest did not answer. Try again in a moment, with Safari open.`);
  }

  // show-tabs: the first one that can bring a page to the front.
  for (const one of asked) {
    if ((await one.send("POST show-tabs", PAGES_MS))?.code !== 200) continue;
    await bringSafari();
    return done("The page is in front of you in Safari.");
  }
  const none = (await all("GET status")).every((answer) => !answer.body.tabs.open);
  return failed(none ? "The agents have no page open." : "The page could not be brought to the front. Is Safari open, and is the Safari MCP app up to date?");
}
