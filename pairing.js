// One-time pairing codes. They give the Safari extension the bridge token without
// building the token into the app, so one signed app can be downloaded by everyone.
//
// safari_setup and `safari-mcp pair` write the hash of a fresh code here and show the code.
// The bridge's POST /pair (extension origins only, see index.js) trades a matching code for
// the token once.
//
// A code is eight digits: a person reads it in one window and types it in another, on any
// keyboard layout, and the installed extension takes exactly eight characters. That makes
// 100 million codes, 11,000 times fewer than the eight letters and digits used before, so what
// keeps a code safe is the number of tries. Each one is counted before it is judged:
//   - five tries burn a code, which leaves a guess 1 chance in 20 million;
//   - twenty tries in an hour, over all codes, stop every further guess. However many new codes
//     are made meanwhile, that is 1 chance in 5 million an hour;
//   - a code lives ten minutes and works once.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const PAIRING_FILE = join(homedir(), ".safari-mcp-pairing");
export const PAIRING_TTL_MS = 10 * 60 * 1000;
// A code with less time than this is not shown to someone new: they still have to find where to type it.
const MIN_LEFT_MS = 2 * 60 * 1000;
const MAX_TRIES = 5;
const HOUR_MS = 60 * 60 * 1000;
const MAX_TRIES_PER_HOUR = 20;
const CODES = 100_000_000;

const sha256 = (value) => createHash("sha256").update(value).digest();
const inPairs = (digits) => `${digits.slice(0, 4)}-${digits.slice(4)}`;
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

/** A key file of this Mac, or "" when no Safari MCP has run here yet. For the command line; the server makes and holds its own. */
export function readKeyFile(name = ".safari-mcp-bridge-token", home = homedir()) {
  try {
    const key = readFileSync(join(home, name), "utf8").trim();
    return /^[0-9a-f]{64}$/.test(key) ? key : "";
  } catch { return ""; }
}

// A code made from the bridge token and a salt can be shown again by any process that may hand
// out the token anyway, and the salt in the file gives nothing away by itself.
function digitsFrom(key, salt) {
  const number = createHmac("sha256", key).update(`safari-mcp-pairing-v1|${salt}`).digest().readBigUInt64BE();
  return String(number % BigInt(CODES)).padStart(8, "0");
}

export function normalizePairingCode(input) {
  return String(input ?? "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

function readCode(file) {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state === "object" ? state : null;
  } catch { return null; }
}

// Every try leaves one line of its own: when, for which code, and a mark to find it by.
// Appending cannot lose a try, however many bridges judge at once. A count that is read, raised
// and written back can, and with eight digits that would matter.
function readTries(file) {
  try {
    return readFileSync(`${file}-tries`, "utf8").split("\n").filter(Boolean).map((line) => {
      const [at, code, mark] = line.split(" ");
      return { at: Number(at), code, mark };
    });
  } catch { return []; }
}

/** The place of this try among those for the same code and among those of the last hour, or null when it could not be counted. */
function countTry(file, state, now) {
  const code = String(state.expiresAt);
  const mark = randomBytes(8).toString("hex");
  try { appendFileSync(`${file}-tries`, `${now} ${code} ${mark}\n`, { mode: 0o600 }); } catch { return null; }
  const tries = readTries(file);
  const upToThis = tries.slice(0, tries.findIndex((entry) => entry.mark === mark) + 1);
  if (!upToThis.length) return null;
  return {
    // `failures` is the count of a bridge from before the list existed. It may judge the same code.
    ofCode: upToThis.filter((entry) => entry.code === code).length + (Number(state.failures) || 0),
    inHour: upToThis.filter((entry) => entry.at > now - HOUR_MS).length,
  };
}

/** 0 while guesses are judged, otherwise the time from which they will be again. */
export function pairingLockedUntil({ file = PAIRING_FILE, now = Date.now() } = {}) {
  const recent = readTries(file).filter((entry) => entry.at > now - HOUR_MS);
  return recent.length < MAX_TRIES_PER_HOUR ? 0 : recent.at(-MAX_TRIES_PER_HOUR).at + HOUR_MS;
}

/** Makes a new code. The one that waited before it stops working. */
export function createPairingCode({ file = PAIRING_FILE, now = Date.now(), key = "" } = {}) {
  const salt = randomBytes(16).toString("hex");
  const digits = key ? digitsFrom(key, salt) : String(randomInt(CODES)).padStart(8, "0");
  if (!readTries(file).some((entry) => entry.at > now - HOUR_MS)) {
    try { unlinkSync(`${file}-tries`); } catch {}
  }
  const temporaryFile = `${file}.${process.pid}.tmp`;
  const state = {
    sha256: sha256(digits).toString("hex"), expiresAt: now + PAIRING_TTL_MS, failures: 0, ...(key && { salt }),
  };
  writeFileSync(temporaryFile, JSON.stringify(state), { mode: 0o600 });
  renameSync(temporaryFile, file);
  return inPairs(digits);
}

/**
 * The code that is already waiting, or a new one. Two sessions that ask at the same time get the
 * same code: a new one would make the code in the other window useless.
 */
export function currentPairingCode({ file = PAIRING_FILE, now = Date.now(), key = "", minLeft = MIN_LEFT_MS } = {}) {
  const state = readCode(file);
  if (key && typeof state?.salt === "string" && state.expiresAt - now > minLeft) {
    const digits = digitsFrom(key, state.salt);
    if (sha256(digits).toString("hex") === state.sha256) return { code: inPairs(digits), expiresAt: state.expiresAt };
  }
  return { code: createPairingCode({ file, now, key }), expiresAt: now + PAIRING_TTL_MS };
}

/**
 * Whether the code that runs out at `expiresAt` was typed correctly. Then it no longer waits, though
 * it had time left and tries left. For the one who showed it: the next step is to wait for the
 * connection, and not to show another code.
 */
export function pairingCodeUsed(expiresAt, { file = PAIRING_FILE, now = Date.now() } = {}) {
  if (!(now < expiresAt) || readCode(file)) return false;
  return readTries(file).filter((entry) => entry.code === String(expiresAt)).length < MAX_TRIES;
}

/** @returns {"ok" | "invalid" | "expired" | "missing" | "locked"} */
export function consumePairingCode(input, { file = PAIRING_FILE, now = Date.now() } = {}) {
  const state = readCode(file);
  if (!state) return "missing";
  const burn = () => { try { unlinkSync(file); } catch {} };
  if (!(now < state.expiresAt)) {
    burn();
    return "expired";
  }
  // Asked before the try is written down, so that a list which is full stops growing.
  if (pairingLockedUntil({ file, now })) return "locked";
  const tries = countTry(file, state, now);
  if (!tries) return "missing";
  if (tries.inHour > MAX_TRIES_PER_HOUR) return "locked";
  if (tries.ofCode > MAX_TRIES) {
    burn();
    return "missing";
  }
  const code = normalizePairingCode(input);
  const expected = Buffer.from(String(state.sha256 || ""), "hex");
  const given = sha256(code);
  if (/^[0-9A-Z]{8}$/.test(code) && expected.length === given.length && timingSafeEqual(expected, given)) {
    // Bridges on other ports share this file. Only the one that removes it hands out the
    // token, so two that matched the same code at the same moment cannot both pair.
    try { unlinkSync(file); } catch { return "missing"; }
    try { unlinkSync(`${file}-tries`); } catch {}
    return "ok";
  }
  if (tries.ofCode >= MAX_TRIES) burn();
  return "invalid";
}

/** What POST /pair answers. The extension shows the text to the person as it is, so it speaks to them. */
export function pairingReply(verdict, token, { file = PAIRING_FILE, now = Date.now() } = {}) {
  switch (verdict) {
    case "ok": return [200, { token }];
    case "expired": return [410, { error: "That code ran out. Ask for a new one." }];
    case "locked": return [429, {
      error: `Too many wrong codes were tried. Wait until ${clock(pairingLockedUntil({ file, now }) || now)}, then ask for a new one.`,
    }];
    case "missing": return [401, { error: "That code is no longer waiting. Ask for a new one." }];
    default: return [401, { error: "That code is not right. Check it, or ask for a new one." }];
  }
}

export function printPairingCode() {
  const { code, expiresAt } = currentPairingCode({ key: readKeyFile() });
  console.log(`Your Safari MCP code: ${code}

In Safari, click the Safari MCP icon in the toolbar and type this code.
It works once, until ${clock(expiresAt)}. Keep the app that uses Safari MCP open (for example Claude).
Each Safari profile needs a code of its own: run this again for the next one.`);
}
