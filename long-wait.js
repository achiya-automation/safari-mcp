/**
 * A wait for something on a page, made of short ones.
 *
 * As one command it had its tab for its whole time, and nothing could end it. A person pressed Esc, and the agent's next
 * call in that tab was refused, because the wait went on. A pause was not heard either. Three waits held up every other
 * call of their agent, and after three minutes a healthy page was taken for a stuck one. Between two short waits everybody
 * has a turn, and the whole can be as long as it likes.
 *
 * No timer, no clock and no I/O: index.js lends them.
 *
 * @typedef {{ since: number, began: number, notYet: string }} Wait
 *   When the call came, when a worker first had it (0 until then), and what the page answered last.
 */

import { HOLDER_OLD_MS } from "./lane.js";

/** What waits behind a wait has its turn after this long. */
export const PIECE_MS = 5_000;
/**
 * A server that works through another one sends it longer pieces, and that one cuts them: only there does a wait keep its
 * place in the line. A request to it may take four minutes, with the time in the line.
 */
export const PROXIED_PIECE_MS = 100_000;
/** How long a wait is that names no time, as the extension reads it. */
const USUAL_MS = 10_000;
/** The extension looks at the page five times a second. */
const LOOK_MS = 200;
/** After a look that failed, before the next one. */
const PAUSE_MS = 1_000;
/** Calls that come this close to each other were sent in one go. */
const TOGETHER_MS = 1_000;

const TIMED_OUT = /^TIMEOUT after \d+ms/;

/**
 * Whether a failed look leaves the wait as it was: another command had the tab, the page was busy or has not come yet, or
 * an answer was lost. Asking again is safe, because a wait changes nothing. A Safari that was closed took the tab with it.
 */
const mayLookAgain = ({ code, message }) =>
  code === "BUSY" || (code === "MAYBE_RAN" && !/^Safari was closed/.test(message)) ||
  /^NO_ANSWER_YET: |\(the page is not answering\)/.test(message);

/**
 * Sends the wait in pieces until what it waits for is there or its time is over, and answers once, as the extension does.
 *
 * @typedef {{ waited?: number, wait?: Wait }} Call
 * @param {{ payload: any, call: Call, piece: () => number, now: () => number, send: (payload: any, call: Call) => Promise<any>,
 *   sleep: (ms: number) => Promise<void> }} what
 *   `call` belongs to the tool call. The wait is kept there, because a call whose tab moves on to another site is sent once
 *   more, and its time goes on.
 */
export async function waitInPieces({ payload, call, piece, send, now, sleep }) {
  const whole = Number(payload.timeout) || USUAL_MS;
  if (whole <= PIECE_MS) return send(payload, call);
  const wait = (call.wait ??= { since: now() - (call.waited || 0), began: 0, notYet: "" });
  for (;;) {
    const sentAt = now();
    const its = wait.began ? { ...call, waited: 0 } : call; // each piece waits for its turn as long as a call may
    const inLine = its.waited || 0;
    const left = wait.began ? wait.began + whole - sentAt : whole;
    const { answer, error } = await send({ ...payload, timeout: Math.max(LOOK_MS, Math.min(left, piece())) }, its)
      .then((answer) => ({ answer, error: null }), (error) => ({ answer: null, error }));
    if (error && !wait.began && error.dispatched === false) throw error; // it never had its turn, like any other call
    wait.began ||= sentAt + (its.waited || 0) - inLine;
    const took = now() - wait.began;
    if (error) {
      if (!mayLookAgain(error) || (took >= whole && !wait.notYet)) throw error;
    } else if (TIMED_OUT.test(answer)) {
      wait.notYet = answer;
    } else {
      return answer;
    }
    if (took >= whole) {
      const text = wait.notYet.replace(TIMED_OUT, `TIMEOUT after ${took}ms`);
      return error ? `${text}. The last look got no answer: ${error.message}` : text;
    }
    if (error) await sleep(Math.min(PAUSE_MS, whole - took));
  }
}

/**
 * Whether the next piece of a wait goes before a call for the same tab that came at `since`. An agent may send a wait and
 * what depends on it in one go, and then means the one after the other. It is so while a wait is young. Any later call has
 * its turn between two pieces, and so do they once the wait is as old as nobody is made to wait for in silence.
 *
 * @param {Wait} wait
 */
export const keepsItsPlace = (wait, since, now) => since - wait.since < TOGETHER_MS && now - wait.began < HOLDER_OLD_MS;
