#!/usr/bin/env node
/**
 * Integration tests for HTTP transport mode (SAFARI_MCP_HTTP=1) — the shared single-instance path
 * that lets many Claude Code sessions reuse ONE safari-mcp process. Uses a real MCP client over
 * StreamableHTTP against a stub server, so it proves the wiring Claude Code itself will use.
 * See docs/http-transport-design.md.
 *
 * Run:  node --test test/transport-http.test.mjs
 */
import assert from "node:assert";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { request } from "node:http";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { startTransport, isLoopbackRequest, resolveHttpToken, isAuthorized, settingPath, MAX_HTTP_BODY_BYTES } from "../src/transport.js";
import { freePort } from "./free-port.mjs";

function makeStubServer() {
  const server = new McpServer({ name: "safari-mcp-test", version: "0.0.0" });
  server.tool("ping", "returns pong", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
  return server;
}

const httpEnv = (port, extra = {}) => ({ SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: String(port), ...extra });

async function connectClient(port) {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  return client;
}

test("http mode: an MCP client lists and calls tools over the shared instance", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port));
  try {
    const client = await connectClient(port);
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "ping"), "ping tool should be listed");
    const res = await client.callTool({ name: "ping", arguments: {} });
    assert.equal(res.content[0].text, "pong");
    await client.close();
  } finally {
    await handle.close();
  }
});

test("http mode: two concurrent clients share one instance", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port));
  try {
    const [a, b] = await Promise.all([connectClient(port), connectClient(port)]);
    const [ra, rb] = await Promise.all([
      a.callTool({ name: "ping", arguments: {} }),
      b.callTool({ name: "ping", arguments: {} }),
    ]);
    assert.equal(ra.content[0].text, "pong");
    assert.equal(rb.content[0].text, "pong");
    await a.close();
    await b.close();
  } finally {
    await handle.close();
  }
});

test("http mode: an unknown session id returns 404 (client re-inits) — not 400 (client wedges)", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port));
  try {
    // A request carrying a session id the server never issued (expired, evicted, or the daemon
    // restarted under it). The MCP StreamableHTTP spec requires 404 so the client transparently
    // starts a fresh session. Regression guard: this used to return 400, which wedged every shared
    // Claude Code session permanently on "No valid session" the moment its session dropped.
    const unknown = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Mcp-Session-Id": "does-not-exist",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(unknown.status, 404, "unknown session id must be 404 so the client re-initializes");

    // No session id AND not an initialize is a genuinely malformed first request → still 400.
    const noSession = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(noSession.status, 400, "no session id + non-initialize stays 400");
  } finally {
    await handle.close();
  }
});

test("isLoopbackRequest: a loopback Host on our port, and an Origin only when it names the same", () => {
  const ok = (headers) => isLoopbackRequest(headers, 9225);
  for (const host of ["127.0.0.1:9225", "localhost:9225", "LOCALHOST:9225", "[::1]:9225"]) assert.ok(ok({ host }), host);
  assert.ok(ok({ host: "127.0.0.1:9225", origin: "http://localhost:9225" }), "a loopback page on our own port");
  assert.ok(!ok({}), "no Host");
  assert.ok(!ok({ host: "127.0.0.1" }), "no port");
  assert.ok(!ok({ host: "127.0.0.1:9224" }), "another port");
  assert.ok(!ok({ host: "attacker.example:9225" }), "a rebinding hostname");
  assert.ok(!ok({ host: "127.0.0.1.attacker.example:9225" }), "loopback as a subdomain prefix");
  assert.ok(!ok({ host: "127.0.0.1:9225", origin: "http://attacker.example:9225" }), "foreign Origin");
  assert.ok(!ok({ host: "127.0.0.1:9225", origin: "http://localhost:6274" }), "another local app's page");
  assert.ok(!ok({ host: "127.0.0.1:9225", origin: "null" }), "opaque Origin");
});

test("http mode: a DNS-rebinding request gets 403 before any session exists", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port));
  try {
    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    // node:http rather than fetch, because fetch will not let a caller choose the Host header.
    const post = (headers) =>
      new Promise((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            path: "/mcp",
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          }
        );
        req.on("error", reject);
        req.end(initialize);
      });
    // A page on attacker.example whose DNS now answers 127.0.0.1 sends its own hostname as Host.
    assert.equal(await post({ Host: `attacker.example:${port}` }), 403);
    assert.equal(await post({ Host: `127.0.0.1:${port}`, Origin: `http://attacker.example:${port}` }), 403);
    // The same initialize addressed to loopback is served: the guard is not a blanket refusal.
    assert.equal(await post({ Host: `127.0.0.1:${port}` }), 200);
  } finally {
    await handle.close();
  }
});

// A session that ends closes its tabs (idea from PR #202 by @fahadjibransheikh): transport.js
// reports the end once through onSessionClosed, and only a positive SAFARI_MCP_SESSION_IDLE_MIN
// ends a quiet session.
test("http mode: a DELETE reports the session to onSessionClosed exactly once", async () => {
  const port = await freePort();
  const ended = [];
  const handle = await startTransport(makeStubServer, httpEnv(port), { onSessionClosed: (id) => ended.push(id) });
  try {
    const client = new Client({ name: "test-client", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    await client.connect(transport);
    const id = transport.sessionId;
    await transport.terminateSession();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ended, [id]);
    await client.close().catch(() => {});
    await handle.close();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(ended, [id], "a session that already ended is not reported again");
  } finally {
    await handle.close().catch(() => {});
  }
});

test("http mode: no idle reaper unless SAFARI_MCP_SESSION_IDLE_MIN is positive", async () => {
  const port = await freePort();
  for (const value of [undefined, "0", "off", "-5"]) {
    const realSetInterval = globalThis.setInterval;
    let intervals = 0;
    globalThis.setInterval = /** @type {any} */ ((fn, ms) => { intervals++; return realSetInterval(fn, ms); });
    let handle;
    try {
      handle = await startTransport(makeStubServer, httpEnv(port, value === undefined ? {} : { SAFARI_MCP_SESSION_IDLE_MIN: value }));
    } finally {
      globalThis.setInterval = realSetInterval;
    }
    await handle.close();
    assert.equal(intervals, 0, `SAFARI_MCP_SESSION_IDLE_MIN=${value} started a reaper`);
  }
});

test("http mode: a positive SAFARI_MCP_SESSION_IDLE_MIN ends only the idle session", async () => {
  const port = await freePort();
  const ended = [];
  // 0.05 min = 3 s idle, checked every 1.5 s. With a fifth of that, a loaded machine ended a session between the two
  // requests of its own connect(), or the busy one between two of its calls.
  const handle = await startTransport(makeStubServer, httpEnv(port, { SAFARI_MCP_SESSION_IDLE_MIN: "0.05" }), {
    onSessionClosed: (id) => ended.push(id),
  });
  try {
    const open = async () => {
      const client = new Client({ name: "test-client", version: "0.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
      await client.connect(transport);
      return { client, transport };
    };
    const idle = await open();
    const busy = await open();
    const until = Date.now() + 15000;
    while (!ended.length && Date.now() < until) {
      await busy.client.callTool({ name: "ping", arguments: {} });
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.deepEqual(ended, [idle.transport.sessionId]);
    await busy.client.close().catch(() => {});
    await idle.client.close().catch(() => {});
  } finally {
    await handle.close();
  }
});

// Most clients only hang up, and what the server kept of them it kept for as long as it ran.
test("http mode: a client that hung up a week ago is forgotten, and one that is only quiet is not", async (t) => {
  const port = await freePort();
  const ended = [];
  const handle = await startTransport(makeStubServer, httpEnv(port), { onSessionClosed: (id) => ended.push(id) });
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; return handle.close(); });
  const open = async () => {
    const client = new Client({ name: "test-client", version: "0.0.0" });
    let listening = () => {};
    const listens = new Promise((resolve) => { listening = () => resolve(undefined); });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      fetch: async (url, init) => {
        const reply = await fetch(url, init);
        if (init?.method === "GET") listening();
        return reply;
      },
    });
    await client.connect(transport);
    await listens; // its event stream is open, as that of every client that lives
    return { client, id: transport.sessionId };
  };
  const status = async (id) => (await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Session-Id": id },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  })).status;
  /** It is so many days later, and another agent comes and goes. */
  const day = async (n) => {
    Date.now = () => realNow() + n * 24 * 60 * 60_000;
    await (await open()).client.close();
  };

  const gone = await open();
  const quiet = await open();
  await gone.client.close();
  await day(6);
  assert.equal(await status(gone.id), 200, "six days are no reason to forget anybody");
  // The server may hear only now that the client hung up, so the days go on until it has.
  let now = 6;
  do await day(now += 8); while (await status(gone.id) !== 404 && now < 200);
  assert.ok(now < 200, "what a client left behind goes");
  assert.equal((await quiet.client.callTool({ name: "ping", arguments: {} })).content[0].text, "pong", "a client that only waits is still known");
  assert.deepEqual(ended, [], "no tab is closed for it");
  await quiet.client.close();
});

// Tokens long enough for resolveHttpToken (32+ characters).
const TOKEN = "s3cret-0123456789abcdef0123456789abcdef";
const FILE_TOKEN = "from-file-0123456789abcdef0123456789abcdef";

test("resolveHttpToken: unset means no auth, and a token file wins over the variable", () => {
  assert.equal(resolveHttpToken({}), null);
  assert.equal(resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN: "" }), null);
  assert.equal(resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN: ` ${TOKEN} \n` }), TOKEN);
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-token-"));
  try {
    const file = join(dir, "token");
    writeFileSync(file, `${FILE_TOKEN}\n`, { mode: 0o600 });
    assert.equal(resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: file, SAFARI_MCP_HTTP_TOKEN: TOKEN }), FILE_TOKEN);
    // A token source that was asked for but cannot be used must stop the daemon, not open the port.
    writeFileSync(file, " \n");
    assert.throws(() => resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: file }), /empty/);
    assert.throws(() => resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: join(dir, "missing") }), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the file of a setting may lie in the home folder, written with ~/", () => {
  assert.equal(settingPath("~/.config/token"), join(homedir(), ".config/token"));
  for (const path of ["/etc/token", "token", "~other/token", "/a/~/token", ""]) assert.equal(settingPath(path), path);
  assert.equal(settingPath(undefined), "");
  const missing = `~/.safari-mcp-test-${process.pid}/token`;
  assert.throws(() => resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: missing }),
    (error) => /** @type {any} */ (error).path === join(homedir(), missing.slice(2)));
});

test("resolveHttpToken refuses a token other accounts can read, and one short enough to guess", () => {
  assert.throws(() => resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN: "s3cret" }), /at least 32/);
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-token-"));
  try {
    const file = join(dir, "token");
    writeFileSync(file, FILE_TOKEN, { mode: 0o644 });
    chmodSync(file, 0o644); // writeFileSync's mode is masked by the umask
    assert.throws(() => resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: file }), /chmod 600/);
    chmodSync(file, 0o600);
    assert.equal(resolveHttpToken({ SAFARI_MCP_HTTP_TOKEN_FILE: file }), FILE_TOKEN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("http mode: a request body over the cap gets 413 and is not buffered", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port));
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: "x".repeat(MAX_HTTP_BODY_BYTES + 1),
    }).catch((err) => ({ status: err.cause?.code === "ECONNRESET" || err.cause?.code === "EPIPE" ? 413 : err }));
    assert.equal(res.status, 413);
  } finally {
    await handle.close();
  }
});

test("isAuthorized: only a Bearer header that carries the exact token", () => {
  assert.ok(isAuthorized("Bearer s3cret", "s3cret"));
  assert.ok(isAuthorized("bearer   s3cret ", "s3cret"), "scheme is case-insensitive");
  assert.ok(!isAuthorized(undefined, "s3cret"), "no header");
  assert.ok(!isAuthorized("s3cret", "s3cret"), "no scheme");
  assert.ok(!isAuthorized("Basic s3cret", "s3cret"), "another scheme");
  assert.ok(!isAuthorized("Bearer s3cre", "s3cret"), "a prefix of the token");
  assert.ok(!isAuthorized("Bearer s3cret2", "s3cret"), "a longer token");
});

test("http mode: with a token set, a request without it gets 401 and an MCP client with it works", async () => {
  const port = await freePort();
  const handle = await startTransport(makeStubServer, httpEnv(port, { SAFARI_MCP_HTTP_TOKEN: TOKEN }));
  try {
    const initialize = (headers) =>
      fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
        }),
      });
    const missing = await initialize({});
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("www-authenticate"), "Bearer");
    assert.equal((await initialize({ Authorization: "Bearer wrong" })).status, 401);
    assert.equal((await initialize({ Authorization: `Bearer ${TOKEN}` })).status, 200);

    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
      })
    );
    const res = await client.callTool({ name: "ping", arguments: {} });
    assert.equal(res.content[0].text, "pong");
    await client.close();
  } finally {
    await handle.close();
  }
});

test("http mode: an unusable token file stops the daemon before it listens", async () => {
  const port = await freePort();
  await assert.rejects(
    startTransport(makeStubServer, httpEnv(port, { SAFARI_MCP_HTTP_TOKEN_FILE: join(tmpdir(), "safari-mcp-no-such-token") })),
    /ENOENT/
  );
  // Nothing is left listening on the port.
  await assert.rejects(fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST" }));
});
