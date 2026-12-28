// Asks the Mac app that carries this extension, over Safari's own private channel.
//
// The app can read the key the server keeps in the person's home folder, so nobody has to type a code. Only this
// extension's own pages can use the channel; a website cannot reach it.
//
// Every failure is quiet and quick: an app from before this channel, a Safari that refuses it, a key file that is not
// there. The caller then goes on exactly as it did before the channel existed. The answer is handed over once and kept
// nowhere, here or in storage.
//
// A plain script that leaves one name behind (see popup/state.js for why). Only ASCII outside comments.
(function (root) {
  "use strict";

  const LIMIT_MS = 2000;
  // Safari always delivers to the app the extension came with and ignores this name, but the call has to carry one.
  const APP = "com.achiya-automation.safari-mcp";

  async function ask(type, about = {}) {
    const api = root.browser?.runtime;
    if (typeof api?.sendNativeMessage !== "function") return null;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LIMIT_MS, null); });
    try {
      // The app may still answer after the limit, or fail then. Both are swallowed here, not left as an unhandled error.
      const answer = Promise.resolve(api.sendNativeMessage(APP, { v: 1, type, ...about })).catch(() => null);
      const reply = await Promise.race([answer, late]);
      // An older app sends the question back unchanged, so only an explicit "ok" counts as an answer.
      return reply && typeof reply === "object" && reply.ok === true ? reply : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // One question at a time: each one starts the app's helper process, and callers often ask together.
  let asking = null;
  function bridgeToken() {
    asking ??= ask("bridge-token").finally(() => { asking = null; });
    return asking.then((reply) => (typeof reply?.token === "string" && /^[0-9a-f]{64}$/.test(reply.token) ? reply.token : ""));
  }

  // The question also tells: whether Safari lets this extension work on every site, which the app cannot see by itself,
  // and that something changed, so that the app looks again. An app that does not know `sites` ignores it.
  async function status({ sites } = {}) {
    const reply = await ask("status", typeof sites === "boolean" ? { sites } : {});
    return reply ? { app: String(reply.app ?? "").slice(0, 32), enabled: reply.enabled === true } : null;
  }

  // "" from bridgeToken() and null from status() mean "no answer", whatever the reason.
  root.Native = { bridgeToken, status };
})(globalThis);
