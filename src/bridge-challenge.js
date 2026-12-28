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
//
// A host nonce carries its own issue time and a MAC under a key that lives only in this
// process, so the host keeps no record of the nonces it hands out. /challenge answers anyone
// on the loopback, a web page included (an <img> request sends no Origin), and a page that
// asked for nonces in a loop used to push the extension's live nonce out of a bounded list,
// so the bridge never settled. The host remembers a nonce only once a request signed with
// the token has used it, and only the token's holder can do that.
// Pure functions over node:crypto, so they are unit-testable; index.js owns the routes.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const CHALLENGE_PATH = "/challenge";
export const CHALLENGE_TTL_MS = 10 * 60 * 1000;
// Bound nonces kept at once: one per extension context that signed in the last 10 minutes.
export const CHALLENGE_MAX = 256;
const LABEL = "safari-mcp-bridge-v1";
const HEX = /^[0-9a-f]+$/;
// 48 hex characters: 12 for the issue time in ms, 12 random, 24 of MAC.
const NONCE = /^[0-9a-f]{48}$/;
// A nonce dated this far ahead of the clock is refused (the clock was set back).
const CLOCK_SKEW_MS = 60 * 1000;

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
  // key: this process's nonce key; bound: nonce -> { issuedAt, workerId }, only for nonces
  // a token-signed request has used.
  return { key: randomBytes(32), bound: new Map() };
}

function nonceMac(store, head) {
  return createHmac("sha256", store.key).update(`${LABEL}|nonce|${head}`).digest("hex").slice(0, 24);
}

// The nonce's issue time when this host issued it and it has not expired, else 0.
function nonceIssuedAt(store, nonce, now) {
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return 0;
  const issuedAt = parseInt(nonce.slice(0, 12), 16);
  if (!(issuedAt > 0) || issuedAt > now + CLOCK_SKEW_MS || now - issuedAt > CHALLENGE_TTL_MS) return 0;
  return sameHex(nonce.slice(24), nonceMac(store, nonce.slice(0, 24))) ? issuedAt : 0;
}

// Whether this host issued the nonce and it has not expired. A signed request whose nonce
// fails this was signed before the host restarted, or waited past the nonce's lifetime: the
// worker takes a new challenge and signs again, and the refusal says nothing about the token.
export function nonceIsCurrent(store, nonce, now = Date.now()) {
  return nonceIssuedAt(store, nonce, now) > 0;
}

function pruneBound(store, now) {
  for (const [nonce, entry] of store.bound) {
    if (now - entry.issuedAt > CHALLENGE_TTL_MS) store.bound.delete(nonce);
  }
  while (store.bound.size >= CHALLENGE_MAX) store.bound.delete(store.bound.keys().next().value);
}

// Answers GET /challenge?c=<clientNonce>. Null when the client nonce is malformed or no
// token is configured. Records nothing.
export function issueChallenge(store, token, clientNonce, port, now = Date.now()) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ""))) return null;
  if (typeof clientNonce !== "string" || clientNonce.length < 32 || clientNonce.length > 64 || !HEX.test(clientNonce)) return null;
  const head = Math.max(1, Math.trunc(now)).toString(16).padStart(12, "0").slice(-12) + randomBytes(6).toString("hex");
  const nonce = head + nonceMac(store, head);
  return { nonce, proof: hmacHex(token, serverProofMessage(clientNonce, nonce, port)) };
}

// Checks one signed request. The first worker to use a nonce owns it.
export function verifyRequest(store, token, { nonce, proof, workerId, port, method, path }, now = Date.now()) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ""))) return false;
  if (typeof nonce !== "string" || typeof proof !== "string" || typeof workerId !== "string" || !workerId) return false;
  const issuedAt = nonceIssuedAt(store, nonce, now);
  if (!issuedAt) return false;
  const owner = store.bound.get(nonce);
  if (owner && owner.workerId !== workerId) return false;
  const expected = hmacHex(token, requestProofMessage({ nonce, workerId, port, method, path }));
  if (!sameHex(proof, expected)) return false;
  if (!owner) {
    pruneBound(store, now);
    store.bound.set(nonce, { issuedAt, workerId });
  }
  return true;
}
