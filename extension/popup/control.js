// Speaks to the server's control routes for the popover and the toolbar button: what is happening, stop, continue,
// take me there. It never runs anything in a page.
//
// Both sides prove they hold the same key before anything is said, exactly as the bridge does (bridge-challenge.js),
// but with a key of its own: hex(HMAC(bridge token, "safari-mcp-control-v1")). The bridge token itself is never sent and
// never used to sign here, so whoever holds a control key can pause the agents and cannot drive Safari.
//
// A server from before these routes answers 404. That is an answer, not an error: the caller goes back to the older
// switch in the background.
//
// A plain script that leaves one name behind (see popup/state.js for why). Only ASCII outside comments.
(function (root) {
  "use strict";

  const PORTS = [9224, 9228, 9232, 9236]; // the list in the manifest's connect-src
  const PROOF = "safari-mcp-bridge-v1";
  const CONTROL = "safari-mcp-control-v1";
  // Renewed well before the server's own ten minutes.
  const NONCE_LIFE_MS = 5 * 60 * 1000;

  const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const randomHex = (length) => hex(root.crypto.getRandomValues(new Uint8Array(length)).buffer);

  async function hmac(secret, text) {
    const utf8 = new TextEncoder();
    const key = await root.crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return hex(await root.crypto.subtle.sign("HMAC", key, utf8.encode(text)));
  }

  /**
   * @param {object} options
   * @param {() => Array<() => Promise<string>>} options.tokens  where a bridge token may be found, best place first
   * @param {() => Promise<string[]>} [options.bases]  server addresses to try, the likeliest first
   * @param {typeof fetch} [options.fetch]
   */
  function create({ tokens, bases = savedBases, fetch = root.fetch.bind(root) }) {
    const workerId = randomHex(16);
    let session = null; // { base, port, key, nonce, until }
    let opening = null;

    async function request(url, init, limitMs, outer) {
      const controller = new AbortController();
      const stop = () => controller.abort();
      const timer = setTimeout(stop, limitMs);
      if (outer?.aborted) stop();
      outer?.addEventListener("abort", stop, { once: true });
      try {
        const response = await fetch(url, { ...init, cache: "no-store", signal: controller.signal });
        // Read inside the limit: a reply can stall after its first line as well.
        return { code: response.status, ok: response.ok, body: response.ok ? await response.json().catch(() => null) : null };
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener("abort", stop);
      }
    }

    // Looks for a server that holds one of our keys. Resolves to what was found:
    // "live", "code" (a server that knows none of our keys), "old" (no control routes), "none" (nobody listens).
    async function open() {
      const known = [];
      const waiting = [...tokens()];
      const keyAt = async (index) => {
        while (known.length <= index && waiting.length) {
          const token = await Promise.resolve().then(waiting.shift()).then(String, () => "");
          if (!/^[0-9a-f]{64}$/.test(token)) continue;
          const key = await hmac(token, CONTROL);
          if (!known.includes(key)) known.push(key);
        }
        return known[index];
      };
      let found = "none";
      for (const base of await bases()) {
        const clientNonce = randomHex(16);
        let reply;
        try {
          reply = await request(`${base}/control/v1/challenge?c=${clientNonce}`, {}, 1500);
        } catch {
          continue; // nobody listens here
        }
        if (reply.code === 404) {
          if (found === "none") found = "old";
          continue;
        }
        const nonce = String(reply.body?.nonce || "");
        if (!/^[0-9a-f]{48}$/.test(nonce)) continue;
        const port = Number(new URL(base).port);
        for (let index = 0, key; (key = await keyAt(index)); index += 1) {
          if (await hmac(key, `${PROOF}|server|${clientNonce}|${nonce}|${port}`) !== reply.body.proof) continue;
          session = { base, port, key, nonce, until: Date.now() + NONCE_LIFE_MS };
          return "live";
        }
        found = "code";
      }
      return found;
    }

    // Two callers at once share one handshake.
    async function ready() {
      if (session && session.until > Date.now()) return "live";
      session = null;
      opening ??= open().finally(() => { opening = null; });
      return opening;
    }

    // Resolves to { link, status, base }. `status` is null when the server did not give one; `link` then says why. `base`
    // is the server whose status it is. `refused` is there when it understood the order and had nothing left to do it to.
    async function call(method, path, { limitMs = 5000, signal } = {}) {
      for (let attempt = 0; ; attempt += 1) {
        const kept = session !== null;
        const link = await ready();
        if (link !== "live") return { link, status: null };
        const { base, port, key, nonce } = session;
        const route = `/control/v1/${path}`;
        let reply;
        try {
          reply = await request(base + route, {
            method,
            headers: {
              "X-Safari-MCP-Worker": workerId,
              "X-Safari-MCP-Nonce": nonce,
              "X-Safari-MCP-Proof": await hmac(key, `${PROOF}|client|${nonce}|${workerId}|${port}|${method}|${route}`),
            },
          }, limitMs, signal);
        } catch (error) {
          session = null;
          // A server that restarts may take another port. Looking for it once more is safe: every order here can be
          // given twice. A call that ran out of time is over.
          if (kept && attempt === 0 && error?.name !== "AbortError") continue;
          return { link: "none", status: null };
        }
        // The server restarted and forgot its nonces: one new handshake, once.
        if (reply.code === 401 && attempt === 0) {
          session = null;
          continue;
        }
        const status = reply.body && typeof reply.body === "object" && "state" in reply.body ? reply.body : null;
        return { link: reply.code === 401 ? "code" : "live", status, ...(status && { base }), ...(reply.code === 409 && { refused: true }) };
      }
    }

    return {
      status: (options) => call("GET", "status", options),
      // Held by the server for up to 25 s, until something a person could see changes.
      watch: (rev, options) => call("GET", `watch/${Math.max(0, Math.trunc(Number(rev) || 0))}`, { limitMs: 35000, ...options }),
      // Closing or showing tabs waits for Safari itself.
      act: (path, options) => call("POST", path, { limitMs: 20000, ...options }),
      forget: () => { session = null; },
    };
  }

  // The server this profile last worked with, then the usual places.
  async function savedBases() {
    const ask = root._ask || ((question) => question()); // the background asks Safari again when an answer is lost
    const stored = await ask(() => root.browser.storage.local.get("mcpBridgeUrl")).catch(() => ({}));
    const saved = String(stored?.mcpBridgeUrl || "");
    const usual = PORTS.map((port) => `http://127.0.0.1:${port}`);
    return usual.includes(saved) ? [saved, ...usual.filter((base) => base !== saved)] : usual;
  }

  // Where an extension page finds the bridge token when it cannot ask the background. The first two cost nothing and the
  // server's proof says at once whether they still fit; the app is asked last because that starts a process.
  function ownTokens() {
    return [
      async () => (await root.browser.storage.local.get("mcpPairedBridgeTokenV1"))?.mcpPairedBridgeTokenV1,
      async () => {
        const response = await root.fetch(root.browser.runtime.getURL("bridge-auth-token"), { cache: "no-store" });
        return response.ok ? (await response.text()).trim() : "";
      },
      async () => root.Native?.bridgeToken(),
    ];
  }

  root.FaceControl = { create, ownTokens, savedBases };
})(globalThis);
