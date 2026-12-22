// worker-replaced.js: what becomes of the commands a worker had taken when that worker is gone.
//
// Safari ends an extension's background script when it wants to: it unloads it, the extension is
// updated or reloaded, Safari itself quits. The next script introduces itself as a new worker, and
// the answers the old one owed never come. Each of those commands used to wait until its time ran
// out, and for as long no other worker could lead, because a command given to a worker is also the
// fence that keeps a second worker from doing the same thing twice.

/**
 * Whether `candidate` itself proves that the worker that leads is gone. Safari runs one background
 * script for each extension context, and every context has an origin of its own, so a worker of the
 * holder's origin that this server met after the holder's last sign of life has taken its place. One
 * it met earlier is an older script that outlived a reload: it proves nothing, and the usual rule
 * decides.
 * @param {{ id: string, origin: string, metAt: number }} candidate
 * @param {{ id: string, origin: string, metAt: number, aliveAt: number }} holder
 *   `id` is "" when nobody leads. `aliveAt`: when it was last heard of, Infinity while it listens
 */
export function provesHolderGone(candidate, holder) {
  return !!holder.id && candidate.id !== holder.id && !!candidate.origin && candidate.origin !== "none" &&
    candidate.origin === holder.origin && candidate.metAt > Math.max(holder.metAt, holder.aliveAt);
}

function lostAnswer({ type, reads, safariClosed }) {
  const happened = `${safariClosed ? "Safari was closed" : "The extension restarted"} in the middle of this command`;
  const message = type === "reload_extension" ? `${happened}. Wait a few seconds, then run safari_doctor`
    : safariClosed ? `${happened}${reads ? ", which changes nothing" : ", so it may have run"}. Its tabs may be gone: open the page again with safari_new_tab`
      : reads ? "The extension restarted twice in the middle of this command. Nothing changed: call it again in a moment"
        : `${happened}, so it may have run: look at the page before repeating it`;
  // `ran` is what matters to whoever could try another way: only a "no" may be tried again.
  return Object.assign(new Error(message), { code: "MAYBE_RAN", ran: reads ? "no" : "maybe", dispatched: true });
}

/**
 * Settles the commands that were given to a worker that is gone.
 *
 * One that changes nothing is sent again, once, and the next worker answers it. Any other may have run
 * before the end, so it is never sent again: its caller is told now. After Safari itself was closed
 * nothing is sent again, because the tab it was about is gone as well.
 * @param {{ taken: { id: string, type: string, reads: boolean, sentAgain?: boolean }[], safariClosed?: boolean,
 *   again: (ids: string[]) => void, fail: (id: string, error: Error) => void }} lost
 *   again: puts them back at the head of the queue, in this order. fail: ends one with this error
 * @returns {string} what was done, for the log. "" when there was nothing to settle
 */
export function settleCommands({ taken, safariClosed = false, again, fail }) {
  const repeated = safariClosed ? [] : taken.filter((command) => command.reads && !command.sentAgain);
  const told = taken.filter((command) => !repeated.includes(command));
  if (repeated.length) again(repeated.map((command) => command.id));
  for (const { id, type, reads } of told) fail(id, lostAnswer({ type, reads, safariClosed }));
  const names = (commands) => commands.map((command) => command.type).join(", ");
  return [
    repeated.length && `sent again: ${names(repeated)}`,
    told.length && `ended without an answer: ${names(told)}`,
  ].filter(Boolean).join("; ");
}
