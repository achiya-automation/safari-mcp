/**
 * The identity of the running Safari process, as the daemon sees it.
 *
 * A tab receipt is valid for one browser session: Safari hands out tab ids afresh after a
 * restart, so a receipt minted before one must never be taken for a tab after it. The
 * extension used to name the session itself, with a value kept in `storage.session`. Safari
 * gives every extension worker instance its own `storage.session`, so that value rotated
 * with each worker succession (and differed between instances alive together), and the next
 * tab removal rewrote the shared receipt envelope under a different epoch and dropped every
 * receipt the previous one held (#143).
 *
 * The daemon names the session instead. "<pid>:<start time>" of the Safari process is the
 * same for every worker, survives every worker restart, and changes exactly when Safari
 * itself restarts. The extension derives its epoch from it.
 */
import { execFileSync } from "node:child_process";

const HINT_RE = /^\d{1,8}:[ -~]{8,40}$/;

// ps writes the start time in the language of the terminal the server was started from. Only the English one fits
// HINT_RE, and two servers that were started in different languages have to give one Safari one name.
const IN_ENGLISH = { encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C" } };

/**
 * "<pid>:<lstart>" when both are well formed, otherwise "" (the caller sends no hint).
 * @param {unknown} pid
 * @param {unknown} lstart
 */
export function formatSafariSessionHint(pid, lstart) {
  const id = String(pid ?? "").trim();
  const started = String(lstart ?? "").trim().replace(/\s+/g, " ");
  const hint = `${id}:${started}`;
  return /^\d{1,8}$/.test(id) && HINT_RE.test(hint) ? hint : "";
}

/**
 * The oldest process named exactly `Safari`; helper processes carry other names. "" when none runs,
 * null when the Mac did not say (too busy to answer in time).
 * @param {(file: string, args: string[], options?: object) => string | Buffer} [run]
 */
export function readSafariSessionHintSync(run = /** @type {any} */ (execFileSync)) {
  try {
    const pid = String(run("/usr/bin/pgrep", ["-o", "-x", "Safari"], IN_ENGLISH))
      .trim().split("\n")[0];
    if (!/^\d+$/.test(pid)) return "";
    const lstart = run("/bin/ps", ["-o", "lstart=", "-p", pid], IN_ENGLISH);
    return formatSafariSessionHint(pid, lstart);
  } catch (err) {
    return /** @type {any} */ (err)?.status === 1 ? "" : null; // pgrep exits 1 when Safari is not running
  }
}

/** Whether a process with this id exists. Signal 0 only asks; nothing is delivered or started. */
export function processExists(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return /** @type {any} */ (err)?.code === "EPERM"; // it exists, under another user
  }
}

/**
 * The identity, without starting a process for every answer. Every bridge reply asks for it, and
 * pgrep with ps stops the whole event loop for about 50 ms each time, so the known process is
 * only asked whether it still exists. pgrep and ps run when it does not, so the first reply
 * after Safari relaunches already carries the new identity, and once in `refreshMs` in case its
 * id was handed to another program. With no process to check (Safari is closed, or the id cannot
 * be asked about) they run at most once in `ttlMs`.
 *
 * No identity does not mean that Safari is closed: the Mac may not have said, at a first look too.
 * `closed()` is for whoever has to know that.
 */
export function createSafariSessionHintReader({
  ttlMs = 1000,
  refreshMs = 60_000,
  read = readSafariSessionHintSync,
  exists = processExists,
  now = Date.now,
} = {}) {
  let value = "";
  let at = -Infinity;
  let checkable = false; // the process of `value` answered when it was read
  let closed = false; // the Mac said so, or the process of `value` is gone
  const running = () => value !== "" && exists(value.split(":")[0]);
  function currentSafariSessionHint() {
    const t = now();
    if (checkable ? t - at < refreshMs && running() : t - at < ttlMs) return value;
    const found = read();
    if (found !== null) {
      value = found;
      closed = found === "";
    } else if (value !== "" && !running()) {
      value = "";
      closed = true;
    }
    at = t;
    checkable = running();
    return value;
  }
  currentSafariSessionHint.closed = () => currentSafariSessionHint() === "" && closed;
  return currentSafariSessionHint;
}

/** The identity as this server reads it, with one memory for everything that asks. */
export const safariSessionHint = createSafariSessionHintReader();
