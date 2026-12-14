/**
 * _autoWait lives outside buildServer (index.js), so a harness that builds tool handlers from the
 * source builds it the same way and hands it in with the rest of the handler's dependencies.
 *
 * loadAutoWait(indexSource) returns the function as written: it takes a clock as its third argument.
 * autoWaitFrom(indexSource) returns it bound to a clock that moves only when it sleeps, so a
 * selector that never appears costs a harness no real time.
 */
export function loadAutoWait(indexSource) {
  const begin = indexSource.indexOf("// ========== AUTO-WAIT ==========");
  const end = indexSource.indexOf("const _TO_FILE_PARAM", begin);
  if (begin < 0 || end <= begin) throw new Error("the auto-wait block moved: update test/auto-wait-harness.mjs");
  return new Function(`${indexSource.slice(begin, end)}\nreturn _autoWait;`)();
}

export function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

export function autoWaitFrom(indexSource) {
  const autoWait = loadAutoWait(indexSource);
  return (args, attempt) => autoWait(args, attempt, fakeClock());
}
