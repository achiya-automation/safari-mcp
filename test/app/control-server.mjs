// A small stand-in for Safari MCP's control channel, with the same rules as the real one: the challenge
// and the signatures are bridge-challenge.js itself, and everything else follows its documented routes.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createChallengeStore, issueChallenge, verifyRequest } from "../../src/bridge-challenge.js";

export const controlKey = (bridge) => createHmac("sha256", bridge).update("safari-mcp-control-v1").digest("hex");

const ACTION = /^\/control\/v1\/(pause\/(?:0|30|60|120)|resume|focus\/(?:on|off)|close-tabs\/(?:idle|all)|show-tabs|show\/[a-z][0-9a-z]{1,12}|ask\/[a-z][0-9a-z]{1,12}\/done|reconnect|notify\/(?:needs|all|off))$/;

export const EMPTY = {
  v: 1, rev: 1, state: "resting", agent: null, paused: null, trouble: null, asks: [], jobs: [],
  left: { tabs: 0, hosts: [] }, held: 0, done: [], tabs: { open: 0, idle: 0 }, sessions: 0, notify: "needs", notices: [],
};

/** `as`: "current", or "older" for a Safari MCP from before the control channel. */
export async function startControlServer(bridge, { as = "current", port = 0, status = EMPTY } = {}) {
  const key = controlKey(bridge);
  const store = createChallengeStore();
  const old = createChallengeStore();
  const server = createServer();
  // `cannot`: calls that are understood and fail, such as showing a page that was just closed.
  // `deaf`: how many of the next requests get no answer.
  const state = { status: { ...status }, calls: [], seen: [], watching: new Set(), delay: 0, deaf: 0, cannot: new Set() };

  server.on("request", (req, res) => {
    state.seen.push({ method: req.method, url: req.url, headers: req.headers });
    if (state.deaf-- > 0) return undefined;
    const port = server.address()?.port;
    const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host) || req.headers.origin) return send(403);
    const [path, query = ""] = req.url.split("?");
    const nonce = new URLSearchParams(query).get("c") || "";

    if (path === "/challenge") { const answer = issueChallenge(old, bridge, nonce, port); return answer ? send(200, answer) : send(400); }
    if (as === "older" || !path.startsWith("/control/v1/")) return send(404, { error: "Not found" });

    if (Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"]) { req.resume(); return send(413); }
    if (req.method === "GET" && path === "/control/v1/challenge") { const answer = issueChallenge(store, key, nonce, port); return answer ? send(200, answer) : send(400); }
    const signed = verifyRequest(store, key, {
      nonce: req.headers["x-safari-mcp-nonce"], proof: req.headers["x-safari-mcp-proof"], workerId: req.headers["x-safari-mcp-worker"],
      port, method: req.method, path,
    });
    if (query || !signed) return send(401);
    if (req.method === "GET" && path === "/control/v1/status") return send(200, state.status);
    const watch = req.method === "GET" && /^\/control\/v1\/watch\/(\d+)$/.exec(path);
    if (watch) {
      if (Number(watch[1]) !== state.status.rev) return send(200, state.status);
      const entry = () => send(200, state.status);
      state.watching.add(entry);
      res.on("close", () => state.watching.delete(entry));
      return undefined;
    }
    const action = req.method === "POST" && ACTION.exec(path);
    if (!action) return send(404);
    state.calls.push(action[1]);
    if (action[1].startsWith("notify/")) state.change({ notify: action[1].slice(7) });
    return setTimeout(() => send(state.cannot.has(action[1]) ? 409 : 200, state.status), state.delay);
  });

  await new Promise((ready) => server.listen(port, "127.0.0.1", ready));
  return Object.assign(state, {
    port: server.address().port,
    change(next) { this.status = { ...this.status, ...next, rev: this.status.rev + 1 }; for (const entry of [...this.watching]) entry(); this.watching.clear(); },
    stop: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
  });
}
