// bridge-challenge.js — challenge-response authentication for the Safari extension bridge.
//
// The extension used to send the shared bridge token itself on every request. Whatever
// listened on a bridge port therefore received it: a local process that took port 9224
// before the daemon started (or after it died) learned the one secret that lets it drive
// every Safari profile, and could feed the extension commands of its own.
//
// Now the token never leaves either side. The extension opens with GET /challenge and its
// own random nonce; the host answers with a nonce of its own plus an HMAC that proves it
// holds the token, bound to the extension's nonce and to the port it listens on. The
// extension checks that proof before it trusts the host, then signs each request with an
// HMAC over the host's nonce, its worker id, the port, the method and the path.
//   - A host without the token cannot produce the proof, so the extension never trusts it.
//   - A proof captured by such a host names its own port, so the real host refuses it.
//   - A host nonce is bound to the first worker that uses it and expires.
// Pure functions over node:crypto, so they are unit-testable; index.js owns the routes.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const CHALLENGE_PATH = "/challenge";
export const CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const CHALLENGE_MAX = 256;
const LABEL = "safari-mcp-bridge-v1";
const HEX = /^[0-9a-f]+$/;

export function serverProofMessage(clientNonce, nonce, port) {
  return `${LABEL}|server|${clientNonce}|${nonce}|${Number(port)}`;
}

export function requestProofMessage({ nonce, workerId, port, method, path }) {
  return `${LABEL}|client|${nonce}|${workerId}|${Number(port)}|${String(method).toUpperCase()}|${path}`;
}

export function hmacHex(token, message) {
  return createHmac("sha256", token).update(message).digest("hex");
}

function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !HEX.test(a)) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function createChallengeStore() {
  return new Map(); // nonce -> { issuedAt, workerId }
}

function prune(store, now) {
  for (const [nonce, entry] of store) {
    if (now - entry.issuedAt > CHALLENGE_TTL_MS) store.delete(nonce);
  }
  while (store.size >= CHALLENGE_MAX) store.delete(store.keys().next().value);
}

// Answers GET /challenge?c=<clientNonce>. Null when the client nonce is malformed or no
// token is configured.
export function issueChallenge(store, token, clientNonce, port, now = Date.now()) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ""))) return null;
  if (typeof clientNonce !== "string" || clientNonce.length < 32 || clientNonce.length > 64 || !HEX.test(clientNonce)) return null;
  prune(store, now);
  const nonce = randomBytes(24).toString("hex");
  store.set(nonce, { issuedAt: now, workerId: "" });
  return { nonce, proof: hmacHex(token, serverProofMessage(clientNonce, nonce, port)) };
}

// Checks one signed request. The first worker to use a nonce owns it.
export function verifyRequest(store, token, { nonce, proof, workerId, port, method, path }, now = Date.now()) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ""))) return false;
  if (typeof nonce !== "string" || typeof proof !== "string" || typeof workerId !== "string" || !workerId) return false;
  const entry = store.get(nonce);
  if (!entry || now - entry.issuedAt > CHALLENGE_TTL_MS) return false;
  if (entry.workerId && entry.workerId !== workerId) return false;
  const expected = hmacHex(token, requestProofMessage({ nonce, workerId, port, method, path }));
  if (!sameHex(proof, expected)) return false;
  entry.workerId = workerId;
  return true;
}
