// What a person has to do next so that an agent can work in their Safari, one step at a time.
//
// Five things have to be true: the Safari MCP app is on the Mac, its extension is turned on in
// Safari, the extension holds this Mac's key, it runs in the right Safari profile, and Safari lets it
// work on websites. Someone who never opened a terminal cannot tell which one is missing, and an agent
// used to guess. This module looks for itself and answers with the one next step, in words for that person.
//
// It only looks. Nothing here changes a setting, asks macOS for a permission or reads Safari's own
// files, and it opens something only when it is told to.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { currentPairingCode, pairingCodeUsed, pairingLockedUntil, readKeyFile } from "./pairing.js";

export const EXTENSION_ID = "com.achiya-automation.safari-mcp.Extension";
export const DOWNLOAD_URL = "https://github.com/achiya-automation/safari-mcp/releases/latest/download/Safari-MCP.app.zip";
export const SETUP_GUIDE = "https://github.com/achiya-automation/safari-mcp/blob/main/docs/setup.md";
// The first Safari that loads an extension from outside the App Store.
export const SAFARI_NEEDED = "18.4";

// Many clients give up on a call after a minute.
export const MAX_WAIT_MS = 50_000;
// How long an extension that may still come back by itself gets before anyone is bothered.
export const QUIET_WAIT_MS = 20_000;
// How long the extension gets to connect after the right code was typed.
const PAIRED_WAIT_MS = 30_000;
// How long a report waits for an extension that may only be asleep.
export const GLANCE_MS = 5000;
const LOOK_EVERY_MS = 1000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

function compareVersions(a, b) {
  const parts = (version) => String(version).split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  }
  return 0;
}

/**
 * What to say when this server works through another copy of Safari MCP that has another version,
 * or "". A copy from before versions were exchanged sends none ("" here), so it is an older one.
 */
export function hostVersionNote(theirs, ours) {
  if (theirs === ours) return "";
  const newer = Boolean(theirs) && compareVersions(theirs, ours) > 0;
  const which = newer ? `A newer copy of Safari MCP (${theirs})` : `An older copy of Safari MCP${theirs ? ` (${theirs})` : ""}`;
  return `${which} holds the connection to Safari, and this one is ${ours}. What both of them know works. ` +
    `To have one version everywhere, quit and reopen ${newer ? "this app" : "the app that runs the older copy"}.`;
}

// ── What the extension's knocks say ─────────────────────────────────────────

/**
 * What can be told from the workers that reached this host (worker-ledger.js) and from those that
 * left without signing in. Yes, no and a count only, because a second server on this Mac gets it too.
 *
 * `keyless` maps a worker to the time it last asked for a challenge or was refused. A worker with
 * the right key signs in within the same second. One with another key reads the host's proof, sees
 * that it was made with a key it does not know, and leaves without a word.
 */
export function connectionSigns({ ledger, keyless, profile = "", activeWorkerId = "", now = Date.now() }) {
  const others = [...ledger].filter(([id]) => id !== activeWorkerId).map(([, entry]) => entry);
  const seen = (within) => others.filter((entry) => now - entry.lastSeen < within);
  const lastRefused = Math.max(0, ...seen(3 * MINUTE).filter((entry) => entry.rejected).map((entry) => entry.lastSeen));
  // A worker that no server here wants looks again only every five minutes.
  const unproven = profile ? seen(10 * MINUTE).filter((entry) => !entry.rejected && !entry.verifiedAt) : [];
  const elsewhere = (entry) => entry.verdicts.at(-1)?.text.startsWith("wrong:") === true;
  return {
    needsCode: [...keyless].some(([id, at]) =>
      id !== activeWorkerId && now - at > 2000 && now - at < 3 * MINUTE && !(ledger.get(id)?.lastSeen >= at)),
    // Not any more once a worker of the right build arrived after it: then Safari was opened anew.
    oldCopy: lastRefused > 0 && !seen(3 * MINUTE).some((entry) => !entry.rejected && entry.firstSeen > lastRefused),
    otherProfile: unproven.some(elsewhere),
    // It belongs to another profile, or has no page to prove its own on. It does not say which.
    unproven: unproven.some((entry) => !elsewhere(entry)),
    // One that waits for its turn knocks every three seconds, so more of them here means that the
    // extension is on in more than one profile.
    alsoOn: seen(15_000).length,
  };
}

// ── The step itself ─────────────────────────────────────────────────────────

const TURN_ON = "tick Safari MCP, click Turn On, then Always Allow on Every Website";

/**
 * The next step for a set of facts (see `look` below).
 *
 * `told` holds the ids this session has already passed on: an extension without a key cannot be
 * seen from here, so after "turn it on" the code is the only thing left to try.
 *
 * In the answer, `id` says whether two answers are the same step, `hint` is what usually goes wrong
 * there, `open` is what the step may open, `asks` marks a question that needs an answer first, and
 * `quiet` something that settles by itself, so nobody hears of it unless it takes too long.
 *
 * @returns {{ id: string, step: string, say: string, detail: string, where?: string, quiet?: boolean, asks?: boolean,
 *   codeUntil?: number, hint?: string | (() => string), open?: { what: string, args: string[], say: string } }}
 */
export function nextStep(facts, told = new Set()) {
  const { profile = "", extension, signs = {} } = facts;
  const extensionList = profile ? `Safari > Settings > Profiles > ${profile} > Extensions` : "Safari > Settings > Extensions";
  const toolbar = profile ? `in the toolbar of a "${profile}" window of Safari` : "in Safari's toolbar";
  const inFront = (say) => ({ what: "Safari", args: ["-a", "Safari"], say: `Safari is in front: ${say[0].toLowerCase()}${say.slice(1)}` });

  if (facts.connected && facts.sites === false) {
    const say = `Click the Safari MCP icon ${toolbar}, then "allow all sites", and agree when Safari asks.`;
    return {
      id: "sites", step: "turn_on", say, open: inFront(say),
      detail: "Safari MCP is connected, but Safari does not let it work on websites yet, so no tool can do anything. Safari forgets this " +
        "permission when the app is replaced. The agent still acts only in tabs it opened.",
      hint: `Safari's settings have it too: ${extensionList}, choose Safari MCP, then Always Allow on Every Website.`,
    };
  }

  if (facts.connected) {
    const where = profile
      ? `Safari MCP works in the Safari profile "${profile}".`
      : signs.alsoOn
        ? "Safari MCP is on in more than one Safari profile and works in the one that connected first. If that is the wrong one, turn it " +
          "off in the others (Safari > Settings > Profiles), or set SAFARI_PROFILE to the name of the right one."
        : "Safari MCP works in the Safari profile it was turned on in.";
    return { id: "ready", step: "ready", say: "Connected. What should I do in Safari?", where, detail: `${where} Open a page with safari_new_tab.` };
  }

  if (facts.platform !== "darwin") {
    return {
      id: "not-a-mac", step: "get_app", asks: true,
      say: "Safari MCP works only on a Mac, and this computer is not one.",
      detail: "Nothing can be set up here. The agent has to run on the Mac whose Safari it should use.",
    };
  }

  if (facts.refused) {
    const others = [9224, 9228, 9232, 9236].filter((port) => port !== facts.port); // the extension looks at these
    const beside = `Safari MCP can also work beside it: set SAFARI_MCP_BRIDGE_PORT to ${others.slice(0, -1).join(", ")} or ${others.at(-1)} ` +
      "in the settings of the app that starts it.";
    return {
      id: "in-the-way", step: "turn_on",
      say: "Another program on this Mac is in the way of Safari MCP. If someone else is logged in on this Mac too, log them out, and if not, restart the Mac.",
      detail: `Port ${facts.port} is taken by something that is not this person's Safari MCP (it answered ${facts.refused}): the Safari MCP ` +
        `of another account on this Mac, or another program. ${beside}`,
      hint: beside,
    };
  }

  if (facts.profileMatch === false) {
    const theirs = facts.hostProfile === undefined ? "in another one"
      : facts.hostProfile ? `in "${facts.hostProfile}"` : "in the one where the extension was turned on first, because none is set";
    return {
      id: "other-app", step: "turn_on",
      say: "Another app on this Mac already uses Safari MCP, in a different Safari profile. Quit that app, or give both the same profile.",
      detail: `${profile ? `This server is set to the Safari profile "${profile}"` : "This server has no Safari profile set"} ` +
        `(SAFARI_PROFILE). The Safari MCP that holds the connection works ${theirs}.`,
      hint: "The other app is any program that started Safari MCP before this one: another agent, an editor or a background service.",
    };
  }

  if (extension === null) {
    if (facts.safariVersion && compareVersions(facts.safariVersion, SAFARI_NEEDED) < 0) {
      return {
        id: "old-safari", step: "get_app",
        say: `This Mac has Safari ${facts.safariVersion}, and Safari MCP needs ${SAFARI_NEEDED} or newer. ` +
          "Update it in System Settings > General > Software Update.",
        detail: "An older Safari never shows the extension, so installing the app before the update would lead nowhere.",
        hint: "Safari comes with a macOS update, or on its own under More Info in the same place.",
        open: {
          what: "Software Update", args: ["x-apple.systempreferences:com.apple.Software-Update-Settings.extension"],
          say: "Software Update is open. Install the update it offers.",
        },
      };
    }
    return {
      id: "get-app", step: "get_app", asks: true,
      say: "To work in your Safari I need a small Mac app, installed once. Shall I open the download?",
      detail: "Nothing was opened or installed. Ask the person this in their language and wait for the answer. After a yes, call " +
        `safari_setup with open: true: it starts the download in Safari (${DOWNLOAD_URL}).`,
      hint: "If Downloads holds only a zip file, a double-click opens it. The app has to be in Applications, and to be opened once. " +
        "When the Mac asks whether to open an app from the internet, the answer is Open.",
      open: {
        what: "the download", args: ["-a", "Safari", DOWNLOAD_URL],
        say: "The download is starting in Safari. When it is there, drag Safari MCP from Downloads into Applications and open it.",
      },
    };
  }

  if (extension?.misplaced) {
    return {
      id: "move-app", step: "get_app",
      say: "Safari MCP has to be in your Applications folder. Quit it, drag it there from Downloads, and open it again.",
      detail: "macOS runs an app from a temporary place when it was opened where it was downloaded, and Safari loses the extension when that place goes away.",
      hint: "In the Finder: open Downloads, drag Safari MCP onto Applications in the sidebar, and open it from there.",
    };
  }

  // Only `npx safari-mcp setup` meets this: the tool itself is part of a running Safari MCP.
  if (facts.notRunning) {
    return {
      id: "not-running", step: "turn_on",
      say: "No app is using Safari MCP right now. Open the one that should, for example Claude, and keep it open.\n" +
        `If it does not have Safari MCP yet, add it first: ${SETUP_GUIDE}`,
      detail: "The extension connects to the Safari MCP that such an app runs.",
    };
  }

  if (facts.safariRunning === false) {
    return {
      id: "safari-closed", step: "turn_on",
      say: "Safari is closed. Open it, and I continue by myself.",
      detail: "",
      hint: "Safari is open when there is a dot under its icon in the Dock.",
      open: { what: "Safari", args: ["-g", "-a", "Safari"], say: "I am opening Safari now." },
    };
  }

  if (signs.oldCopy) {
    return {
      id: "old-copy", step: "turn_on",
      say: "Safari is still running an older Safari MCP. Quit Safari and open it again.",
      detail: "Safari keeps the extension it started with until it is quit, also when the app was replaced in the meantime.",
      hint: "Closing the windows is not enough: Safari > Quit Safari, then open it again.",
    };
  }

  if (facts.paired) {
    return {
      id: "paired", step: "type_code", quiet: true,
      say: "That was the right code. One moment, Safari is connecting.",
      detail: "Call safari_setup again: it answers as soon as the connection stands.",
    };
  }

  const notOnYet = `If there is no Safari MCP icon in the toolbar, it is not turned on: ${extensionList}, ${TURN_ON}.`;
  const spelling = `The name has to be the profile's name in Safari, letter by letter: "${profile}".`;
  const typeCode = () => {
    const { code, expiresAt, lockedUntil } = facts.code();
    if (lockedUntil) {
      return {
        id: "locked", step: "type_code", asks: true,
        say: `Too many wrong codes were typed. Wait until ${clock(lockedUntil)}, and then I will give you a new one.`,
        detail: "No code works before that time, so that no program can guess one.",
      };
    }
    const say = `Click the Safari MCP icon ${toolbar}, type ${code} and press Return.`;
    return {
      id: `code ${code}`, step: "type_code", codeUntil: expiresAt, say, hint: notOnYet, open: inFront(say),
      detail: "The code connects the extension with this Mac's Safari MCP. It works once, for ten minutes; after that safari_setup gives a new one.",
    };
  };

  if (signs.needsCode) return typeCode();

  // Not when this session had the app installed again: a new copy starts turned off and without a key.
  const wasHere = !told.has("get-app");
  if (facts.mayComeBack && wasHere) {
    return {
      id: "coming-back", step: "turn_on", quiet: true,
      say: "One moment, I am waiting for Safari MCP to answer.",
      detail: "The extension may need a moment after a pause or a restart. Call safari_setup again: it says what is missing if there is no answer.",
    };
  }

  if (facts.workedBefore && wasHere) {
    const { code, expiresAt } = facts.code();
    const say = `Click the Safari MCP icon ${toolbar}.${code ? ` If it asks for a code, type ${code} and press Return.` : ""}`;
    return {
      id: "wake", step: "type_code", codeUntil: expiresAt, say, open: inFront(say),
      detail: "Safari MCP worked here before and does not answer now. A click on its icon wakes it.",
      hint: `Safari can turn an extension off after an update. ${notOnYet} If the icon is there and a click on it changes nothing, quit Safari and open it again.`,
    };
  }

  if (signs.unproven) {
    return {
      id: "unproven", step: "turn_on",
      say: `Safari MCP is on, but I cannot reach it in the Safari profile "${profile}" yet. Open any web page in a "${profile}" window, ` +
        'click the Safari MCP icon in its toolbar, and then "allow all sites" if it offers that.',
      detail: `The extension proves its Safari profile on a page of that profile, and it may touch one only when it is allowed on every ` +
        `website. The one to find is "${profile}" (SAFARI_PROFILE).`,
      hint: `${notOnYet} ${spelling} While the Mac is locked, Safari does not say which profile a window has.`,
    };
  }

  if (signs.otherProfile) {
    return {
      id: "other-profile", step: "turn_on",
      say: `Safari MCP is on in another Safari profile, and I work in "${profile}". Open ${extensionList} and ${TURN_ON}.`,
      detail: `Each Safari profile has its own list of extensions. The one to find is "${profile}" (SAFARI_PROFILE).`,
      hint: spelling,
    };
  }

  // An extension that can ask its own app for the key connects as soon as it is on. Any other needs
  // the code, and until it has one there is no sign from it, so the code follows without waiting.
  if (!extension?.connectsItself && told.has("turn-on")) return typeCode();

  return {
    id: "turn-on", step: "turn_on",
    say: profile
      ? `In Safari open Settings > Profiles > ${profile} > Extensions, ${TURN_ON}.`
      : `Open the Safari MCP app and click its button. In Safari ${TURN_ON}.`,
    detail: "Always Allow on Every Website keeps Safari from asking again on each site. The agent still acts only in tabs it opened." +
      (extension === undefined ? " Whether the app is installed could not be checked here." : ""),
    hint: () => {
      const { code } = facts.code();
      return "If Safari MCP is not in Safari's list, open the app once more from Applications, or quit and reopen Safari." +
        (code ? ` If its icon in the toolbar asks for a code, it is ${code}.` : "");
    },
    ...(extension?.app && !profile && {
      open: { what: "the app", args: [extension.app], say: `The Safari MCP app is open: click its button. In Safari ${TURN_ON}.` },
    }),
  };
}

// ── Looking ─────────────────────────────────────────────────────────────────

function runFile(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
  });
}

/**
 * The extension as macOS has it on its list: null when it is not on this Mac, undefined when that
 * could not be found out. `pluginkit -m` only lists; it registers nothing and asks for nothing. The
 * list does not say whether the extension is turned on in Safari.
 */
export async function installedExtension({ run = runFile, exists = existsSync, read = readFileSync } = {}) {
  let list;
  try {
    list = await run("pluginkit", ["-m", "-v", "-p", "com.apple.Safari.web-extension", "-i", EXTENSION_ID]);
  } catch { return undefined; }
  const line = list.split("\n").find((entry) => entry.includes(`${EXTENSION_ID}(`));
  if (!line) return null;
  const path = line.split("\t").map((part) => part.trim()).find((part) => part.startsWith("/")) || "";
  const app = path.includes(".app/") ? path.slice(0, path.indexOf(".app/") + 4) : "";
  const version = line.match(/\(([^)]*)\)/)?.[1] || "";
  // Looking into Downloads makes macOS ask the person for a permission, so the path alone decides.
  if (/\/AppTranslocation\/|\/Downloads\/|^\/Volumes\//.test(path)) return { version, app, misplaced: true };
  // An app that was thrown away stays on the list for a while.
  if (path && !exists(path)) return null;
  const resources = join(path, "Contents", "Resources");
  let permissions = [];
  try { permissions = JSON.parse(read(join(resources, "manifest.json"), "utf8")).permissions || []; } catch {}
  return {
    version, app,
    // Either it can ask its own app for the key, or it was built on this Mac with the key inside.
    connectsItself: permissions.includes("nativeMessaging") || exists(join(resources, "bridge-auth-token")),
  };
}

async function safariVersion(run) {
  try {
    return (await run("plutil", [
      "-extract", "CFBundleShortVersionString", "raw", "-o", "-", "/Applications/Safari.app/Contents/Info.plist",
    ])).trim();
  } catch { return ""; }
}

// pgrep ends with 1 when there is no Safari. A Mac too busy to answer says nothing about it, and nobody
// is asked to open a Safari that may well be open.
async function safariIsRunning(run) {
  try { return (await run("pgrep", ["-x", "Safari"])).trim() !== ""; } catch (error) { return error?.code !== 1; }
}

// ── safari_setup ────────────────────────────────────────────────────────────

const TELL_THEN_WAIT = "Tell the person this now, in their language, then call safari_setup again: it waits up to 50 seconds and " +
  "answers the moment the step is done.";
const STILL_WAITING = "The person was told this before, and nothing changed while this call waited. Call safari_setup again to go on " +
  "waiting. If they are away, stop here and go on when they say it is done.";

/**
 * @param {{
 *   connection: () => (object | null | Promise<object | null>),
 *   version?: () => string,
 *   profile?: string,
 *   key?: () => string,
 *   wake?: (reason: string) => void,
 *   locked?: () => (boolean | Promise<boolean>),
 *   session?: () => string,
 *   home?: string,
 *   platform?: string,
 *   startedAt?: number,
 *   openAgainAfter?: number,
 *   run?: (file: string, args: string[]) => Promise<string>,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown>,
 * }} deps `connection` says how this server stands with the extension: { connected, sites, signs }, and
 * from a second server also { profileMatch, hostProfile, hostVersion }. A host knows it first hand,
 * a second server asks the host. `sites` is false when Safari does not let the extension work on
 * websites, and undefined when nobody could say.
 */
export function createSetup({
  connection, version = () => "", profile = "", key = () => "", wake = () => {}, locked = () => false,
  session = () => "_default", home = homedir(), platform = process.platform, run = runFile,
  now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  startedAt = now(), openAgainAfter = 5 * MINUTE,
}) {
  const recordFile = join(home, ".safari-mcp", "setup.json");
  const pairingFile = join(home, ".safari-mcp-pairing");
  const keyless = new Map();
  const memory = new Map();

  // The last connection is written down, so that a server that has just started can tell an
  // extension that is asleep from one that was never turned on.
  function readRecord() {
    try {
      const record = JSON.parse(readFileSync(recordFile, "utf8"));
      return record?.v === 1 && record.connected && typeof record.connected === "object" ? record.connected : {};
    } catch { return {}; }
  }

  let noted = null;
  /** The extension is connected, in the right profile. Written at most once an hour. */
  function noteConnected(build = "") {
    if (noted?.build === build && now() - noted.at < 60 * MINUTE) return;
    noted = { at: now(), build };
    try {
      mkdirSync(join(home, ".safari-mcp"), { recursive: true, mode: 0o700 });
      const temporaryFile = `${recordFile}.${process.pid}.tmp`;
      writeFileSync(temporaryFile, JSON.stringify({ v: 1, connected: { ...readRecord(), [profile]: noted } }), { mode: 0o600 });
      renameSync(temporaryFile, recordFile);
    } catch { /* Without the record a person is asked once more than needed, no worse. */ }
  }

  /** Whether the extension ever connected here, as far as this Mac's record goes back. */
  const known = () => Boolean(noted || readRecord()[profile]);

  /** A worker asked for a challenge, or was refused for its key. connectionSigns reads what came of it. */
  function noteKeyless(workerId) {
    if (!workerId) return;
    keyless.delete(workerId);
    keyless.set(workerId, now());
    // Any program on this Mac can send ids, so only the last few are kept.
    if (keyless.size > 8) keyless.delete(keyless.keys().next().value);
  }

  // `known` is what an earlier look in the same call found: what was there stays there, and only
  // what is missing is looked for again. `mine` is what this session was told.
  async function look(known = null, mine = {}) {
    const facts = { connected: false, profile, platform };
    try {
      Object.assign(facts, await connection());
    } catch (error) {
      // No answer at all: the other copy just quit, and this server takes over in a moment.
      if (error?.status) Object.assign(facts, { refused: error.status, port: error.port });
    }
    facts.code = () => {
      const lockedUntil = pairingLockedUntil({ file: pairingFile, now: now() });
      if (lockedUntil) return { lockedUntil };
      // A code that was told stays the code of its step while the person types it.
      return currentPairingCode({ file: pairingFile, key: key(), now: now(), ...(known && { minLeft: 0 }) });
    };
    if (facts.connected || platform !== "darwin") return facts;

    facts.extension = known?.extension || await installedExtension({ run });
    facts.safariRunning = known?.safariRunning || await safariIsRunning(run);
    if (facts.extension === null) facts.safariVersion = await safariVersion(run);

    if (mine.codeUntil && !mine.pairedAt && pairingCodeUsed(mine.codeUntil, { file: pairingFile, now: now() })) mine.pairedAt = now();
    facts.paired = Boolean(mine.pairedAt) && now() - mine.pairedAt < PAIRED_WAIT_MS;

    facts.workedBefore = now() - (Number(readRecord()[facts.profile]?.at) || 0) < 14 * DAY;
    mine.missedAt ??= now();
    facts.mayComeBack = now() - (facts.workedBefore ? mine.missedAt : startedAt) < QUIET_WAIT_MS;
    return facts;
  }

  // What each session was told: { id, told, opened, codeUntil, pairedAt, missedAt, at }.
  function memoryOf(id) {
    const known = memory.get(id);
    // Half an hour later it is another conversation, and nobody in it has heard anything yet.
    if (known && now() - known.at < 30 * MINUTE) return known;
    const fresh = { id: "", told: new Set(), at: now() };
    memory.delete(id);
    memory.set(id, fresh);
    if (memory.size > 100) memory.delete(memory.keys().next().value);
    return fresh;
  }

  /**
   * The next step. The first time a session hears a step the answer comes at once, because the
   * person has to hear it before they can do it. Asked again for the same step, the call waits for
   * it, up to 50 seconds.
   *
   * @param {{ open?: boolean }} [options]
   * @param {{ signal?: AbortSignal }} [call]
   */
  async function step({ open = false } = {}, { signal } = {}) {
    const sessionId = session();
    const mine = memoryOf(sessionId);
    const until = now() + MAX_WAIT_MS;
    let facts = await look(null, mine);
    let next = nextStep(facts, mine.told);

    const hint = () => (typeof next.hint === "function" ? next.hint() : next.hint || "");
    const answer = async (say, ...detail) => {
      if (next.step === "ready") {
        memory.delete(sessionId);
      } else {
        if (await locked()) detail.push("The Mac is locked right now, so nobody can do this before it is unlocked.");
        if (next.codeUntil) Object.assign(mine, { codeUntil: next.codeUntil, pairedAt: 0 });
        Object.assign(mine, { id: next.id, at: now() });
        mine.told.add(next.id);
      }
      if (facts.hostVersion !== undefined) detail.push(hostVersionNote(facts.hostVersion, version()));
      return { step: next.step, say, detail: detail.filter(Boolean).join(" "), hint, canOpen: next.open?.what || "" };
    };

    // An agent that keeps sending open: true must not start the same download again and again.
    const opened = () => mine.opened?.id === next.id && now() - mine.opened.at < openAgainAfter;
    const opens = () => open && next.open && !opened();
    let woken = false;
    while (!opens() && (next.quiet || (next.step !== "ready" && next.id === mine.id)) && now() < until && !signal?.aborted) {
      if (next.id === "coming-back" && !woken) {
        woken = true;
        wake("setup");
      }
      await sleep(LOOK_EVERY_MS);
      facts = await look(facts, mine);
      next = nextStep(facts, mine.told);
    }

    if (opens()) {
      mine.opened = { id: next.id, at: now() };
      try {
        await run("open", next.open.args);
      } catch (error) {
        mine.opened = null;
        const why = String(error?.message || error).split("\n")[0].slice(0, 120);
        return answer(next.say, `It could not be opened from here (${why}), so the person has to open it.`, TELL_THEN_WAIT);
      }
      return answer(next.open.say, TELL_THEN_WAIT);
    }
    if (next.step === "ready" || next.quiet) return answer(next.say, next.detail);
    if (next.id === mine.id) {
      const stuck = hint();
      return answer(opened() ? next.open.say : next.say, STILL_WAITING, stuck && `If they are stuck: ${stuck}`);
    }
    if (next.asks) return answer(next.say, next.detail);
    return answer(next.say, TELL_THEN_WAIT, next.open && `Called with open: true, it also opens ${next.open.what} for them.`, next.detail);
  }

  /**
   * How it stands right now, for a report. It tells the person nothing, so the next safari_setup
   * starts where this conversation was. Safari puts an extension to sleep after a while, and that is
   * nothing to report: it is woken and gets a few seconds to answer.
   */
  async function glance() {
    const mine = { ...memoryOf(session()) };
    let facts = await look(null, mine);
    let next = nextStep(facts, mine.told);
    if (next.quiet) wake("doctor");
    for (const until = now() + GLANCE_MS; next.quiet && now() < until;) {
      await sleep(LOOK_EVERY_MS);
      facts = await look(facts, mine);
      next = nextStep(facts, mine.told);
    }
    return {
      connected: facts.connected === true, noSites: next.id === "sites", quiet: next.quiet === true, say: next.say, where: next.where || "",
      note: facts.hostVersion === undefined ? "" : hostVersionNote(facts.hostVersion, version()),
    };
  }

  return { step, glance, look, known, noteConnected, noteKeyless, keyless };
}

// ── npx safari-mcp setup ────────────────────────────────────────────────────

/**
 * Asks the Safari MCP that holds the connection on this Mac how it stands with the extension.
 * An error with a `status` means that something else answered there.
 */
export async function askHost({ port, token, profile = "" }) {
  const response = await fetch(`http://127.0.0.1:${port}/proxy-check?profile=${encodeURIComponent(profile)}&sites`, {
    headers: { "x-local-token": token },
    signal: AbortSignal.timeout(2000 + 2 * GLANCE_MS), // the host asks the extension, which may be asleep and then busy
  });
  if (!response.ok) throw Object.assign(new Error(`Port ${port} answered ${response.status}`), { status: response.status, port });
  const { extensionConnected, profileMatch, profile: hostProfile, version = "", sites, signs } = await response.json();
  return { connected: extensionConnected === true, profileMatch, hostProfile, hostVersion: String(version), sites, signs };
}

/**
 * `npx safari-mcp setup`: the same next step as the tool, in a terminal. With a person at the
 * keyboard it goes on, step after step, until Safari is connected. Read by a program it prints one
 * step and ends.
 */
export async function setupCommand(argv = process.argv.slice(3), {
  print = console.log, stdin = process.stdin, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  env = process.env, home = homedir(), ...deps
} = {}) {
  const port = Number.parseInt(env.SAFARI_MCP_BRIDGE_PORT || "", 10) || 9224;
  // The keys are read each time: the first Safari MCP that ever runs on a Mac makes them.
  const ask = (profile) => askHost({ port, token: readKeyFile(".safari-mcp-proxy-token", home), profile });

  // Someone in a terminal asks about the Safari MCP that is running, whichever profile it works in.
  let profile = env.SAFARI_PROFILE || "";
  const connection = async () => {
    try {
      let host = await ask(profile);
      if (host.profileMatch === false && !env.SAFARI_PROFILE && host.hostProfile !== undefined) host = await ask(profile = host.hostProfile);
      return { ...host, hostVersion: undefined, profile };
    } catch (error) {
      if (error?.status) throw error;
      return { notRunning: true };
    }
  };
  const first = await connection().catch(() => null);
  if (first?.profileMatch === false && first.hostProfile === undefined && !env.SAFARI_PROFILE) {
    return print('Safari MCP is running and works in a Safari profile of its own. Ask again with its name:\nSAFARI_PROFILE="Work" npx safari-mcp setup');
  }

  const setup = createSetup({
    connection, profile, home, key: () => readKeyFile(".safari-mcp-bridge-token", home),
    // No server starts here that the extension could still be on its way to, and a person who
    // presses Return a second time means it.
    startedAt: 0, openAgainAfter: 3000, ...deps,
  });

  let open = argv.includes("--open");
  let waiting = null;
  const pressed = () => { open = true; waiting?.abort(); };
  if (interactive) {
    print("Looking for Safari MCP on this Mac...");
    stdin.on("data", pressed);
  }
  try {
    let last = "";
    let helped = false;
    for (;;) {
      waiting = new AbortController();
      const asked = open;
      open = false;
      const next = await setup.step({ open: asked }, { signal: waiting.signal });
      if (next.step === "ready") return print("Connected. Now ask your agent to do something in Safari.");
      if (next.say !== last) {
        last = next.say;
        helped = false;
        print(next.say);
        if (next.canOpen && !asked) print(interactive ? `Press Return to open ${next.canOpen}.` : `To open ${next.canOpen}: npx safari-mcp setup --open`);
      }
      // A program gets it all at once. A person hears what usually goes wrong when nothing happens.
      if (!interactive || (!helped && !waiting.signal.aborted && next.detail.startsWith(STILL_WAITING))) {
        helped = true;
        const hint = next.hint();
        if (hint) print(hint);
      }
      if (!interactive) return undefined;
    }
  } finally {
    if (interactive) {
      stdin.off("data", pressed);
      stdin.pause();
    }
  }
}
