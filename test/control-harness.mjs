// Speaks the control channel the way the popup, the app and the command line do: it takes a challenge, checks
// that the server holds the key, and signs the one request it makes. Used by the control tests.
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { hmacHex, requestProofMessage, serverProofMessage } from "../bridge-challenge.js";

/** One HTTP request: { code, headers, body }, with the body parsed when it is JSON. */
export function call(port, method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch {}
        resolve({ code: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Returns send("POST /control/v1/pause/30"), which signs with `key`. Per request, `key`, `signPath` and
 * `headers` can be made wrong; `signedPort` is the port the server believes it listens on.
 */
export function signedClient(port, key, { signedPort = port, prefix = "/control/v1" } = {}) {
  return async (line, { key: signWith = key, signPath, headers = {}, body, workerId = `app-${randomBytes(4).toString("hex")}` } = {}) => {
    const [method, path] = line.split(" ");
    const mine = randomBytes(24).toString("hex");
    const { body: challenge } = await call(port, "GET", `${prefix}/challenge?c=${mine}`);
    if (challenge?.proof !== hmacHex(key, serverProofMessage(mine, challenge?.nonce, signedPort))) throw new Error("this server does not hold the key");
    const proof = hmacHex(signWith, requestProofMessage({ nonce: challenge.nonce, workerId, port: signedPort, method, path: signPath || path }));
    return call(port, method, path, {
      "x-safari-mcp-nonce": challenge.nonce, "x-safari-mcp-worker": workerId, "x-safari-mcp-proof": proof, ...headers,
    }, body);
  };
}
