/**
 * What a page says in its console and what it asks for over the network is recorded by a hook, set in the page by a tool of
 * its own. Without it the tools that read the record answered `[]`, the same as for a silent page, and `safari_get_console`
 * is one of the usual tools (SAFARI_MCP_TOOLS=core) while the one that sets the hook is not. Now the first look sets it and
 * says so. A clear before the start had been a trap as well: the start took the empty list for a running record.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { redactRequestList } from "../src/url-redact.js";
import { pageLab } from "./page-lab.mjs";

const TOOLS = ["startConsoleCapture", "getConsoleMessages", "clearConsoleCapture", "getConsoleByLevel",
  "startNetworkCapture", "getNetworkDetails", "clearNetworkCapture"];
const STARTS = "Nothing was recorded in this page yet. Recording starts now";
const LOOK_AGAIN = `${STARTS}: call again after the page has done something.`;
const said = (reply) => JSON.parse(reply).map((message) => `${message.level}: ${message.message}`);
const asked = (reply) => JSON.parse(reply).map((request) => `${request.type} ${request.method} ${request.url} ${request.status || request.error}`);

const server = createServer((request, response) => {
  if (!request.url.startsWith("/answers")) return; // it never answers
  response.writeHead(200, { "content-type": request.url.endsWith("document") ? "text/html" : "application/json", "access-control-allow-origin": "*" }).end('{"a": 1}');
}).listen(0, "127.0.0.1");
const address = once(server, "listening").then(() => `http://127.0.0.1:${server.address().port}`);
after(() => { server.closeAllConnections(); server.close(); });

for (const asOneLine of [false, true]) {
  const way = asOneLine ? "AppleScript" : "extension";
  // A page of its own for each test, with a network that answers: jsdom has no fetch, and a request is not sent for real.
  const page = () => {
    const { window, tools } = pageLab("<body></body>", TOOLS, { asOneLine });
    for (const level of ["log", "warn", "error", "info"]) window.console[level] = () => {};
    window.fetch = async (url) => {
      if (url === "/gone") throw new Error("Load failed");
      if (url === "/stub") return { status: 200 }; // what a page's own stand-in may answer
      return { status: 201, statusText: "Created", headers: new Map([["content-type", "application/json"]]), url };
    };
    return { window, tools, says: () => window.eval("console.log('ready'); console.error('no such user', 7)") };
  };

  test(`the first look at a console starts the record and says so (${way})`, async () => {
    const { window, tools, says } = page();
    says();
    assert.equal(await tools.getConsoleMessages({}), LOOK_AGAIN);
    says();
    window.dispatchEvent(new window.ErrorEvent("error", { message: "x is not defined" }));
    assert.deepEqual(said(await tools.getConsoleMessages({})), ["log: ready", "error: no such user 7", "error: x is not defined"]);
    assert.equal(await tools.startConsoleCapture({}), "Console capture started");
    assert.equal(said(await tools.getConsoleMessages({})).length, 3, "a start on top of a running record lost it");
  });

  test(`so does a look at one level only (${way})`, async () => {
    const { tools, says } = page();
    assert.equal(await tools.getConsoleByLevel({ level: "error" }), LOOK_AGAIN);
    says();
    assert.deepEqual(said(await tools.getConsoleByLevel({ level: "error" })), ["error: no such user 7"]);
    assert.deepEqual(said(await tools.getConsoleByLevel({ level: "warn" })), []);
  });

  test(`the first look at the requests starts their record and says so (${way})`, async () => {
    const { window, tools } = page();
    // The tool masks the secrets of the list on its way out, and has to let a sentence through as it is.
    assert.equal(redactRequestList(await tools.getNetworkDetails({ filter: "/api" })), LOOK_AGAIN);
    await window.eval("fetch('/api/users', { method: 'POST' })");
    await window.eval("fetch('/gone').catch(() => {})");
    window.eval("const request = new XMLHttpRequest(); request.open('PUT', '/api/photo'); request.dispatchEvent(new Event('error'))");
    assert.deepEqual(asked(await tools.getNetworkDetails({})),
      ["fetch POST /api/users 201", "fetch GET /gone Load failed", "xhr PUT /api/photo Network error"]);
    assert.deepEqual(asked(await tools.getNetworkDetails({ filter: "/api", limit: 1 })), ["xhr PUT /api/photo Network error"]);
  });

  // Whoever only looks sets the hook now, so the page has to go on as it would without one.
  test(`a page that logs what has no text goes on (${way})`, async () => {
    const { window, tools } = page();
    await tools.getConsoleMessages({});
    window.eval("console.log('answer', Object.create(null)); console.log('next')");
    assert.deepEqual(said(await tools.getConsoleMessages({})), ["log: answer [object Object]", "log: next"]);
  });

  test(`a request is recorded whichever way the page makes it (${way})`, async () => {
    const { window, tools } = page();
    const errors = [];
    window.addEventListener("error", (event) => { errors.push(event.message); event.preventDefault(); });
    await tools.getNetworkDetails({});
    await window.eval("fetch(new URL('/api/users?page=2', location.href))");
    await window.eval("fetch({ url: 'https://example.com/api/order', method: 'POST' })"); // as a Request is
    assert.equal((await window.eval("fetch('/stub')")).status, 200);
    window.eval(`for (const type of ["", "json", "blob", "arraybuffer"]) {
      const request = new XMLHttpRequest();
      request.open("GET", new URL("/api/file." + type, location.href));
      request.responseType = type;
      request.dispatchEvent(new Event("load"));
    }`);
    assert.deepEqual(errors, []);
    assert.deepEqual(asked(await tools.getNetworkDetails({ filter: "/" })).map((line) => line.replace("https://example.com", "")),
      ["fetch GET /api/users?page=2 201", "fetch POST /api/order 201", "fetch GET /stub 200", ...["", "json", "blob", "arraybuffer"].map((type) => `xhr GET /api/file.${type} undefined`)]);
  });

  // Real requests: jsdom refuses `responseText` for these answers as a browser does, and once the hook had asked for it.
  test(`a request is recorded however it ends, with an answer of any kind, late, or called off (${way})`, async () => {
    const { window, tools } = page();
    const errors = [];
    window.addEventListener("error", (event) => { errors.push(event.message); event.preventDefault(); });
    await tools.startNetworkCapture({});
    window.eval(`window.ask = (path, type, then) => new Promise((done) => {
      const request = new XMLHttpRequest();
      request.open("GET", "${await address}" + path);
      request.responseType = type;
      request.onloadend = () => done(request.response && typeof request.response);
      then?.(request);
      request.send();
      if (path === "/called-off") setTimeout(() => request.abort(), 50);
    });`);
    for (const type of ["", "json", "blob", "arraybuffer", "document"]) await window.eval(`ask("/answers?${type}", "${type}")`);
    await window.eval('ask("/late", "", (request) => { request.timeout = 100; })');
    await window.eval('ask("/called-off", "json")');
    assert.deepEqual(errors, []);
    const recorded = JSON.parse(await tools.getNetworkDetails({}));
    assert.deepEqual(recorded.map(({ url, status, error, responseSize }) => `${new URL(url).pathname}${new URL(url).search} ${status || error} ${responseSize}`),
      ["/answers 200 8", "/answers?json 200 undefined", "/answers?blob 200 8", "/answers?arraybuffer 200 8", "/answers?document 200 undefined",
        "/late Timed out undefined", "/called-off Aborted by the page undefined"]);
    assert.ok(recorded.every(({ duration }) => duration >= 0));
  });

  test(`a page that asks again with the same request object gets one entry for each answer (${way})`, async () => {
    const { window, tools } = page();
    await tools.getNetworkDetails({});
    // It asks for the next one while it is told of the last, as a page that polls does.
    window.eval(`const poll = new XMLHttpRequest();
      let count = 0;
      const next = () => poll.open("GET", "/poll/" + ++count);
      poll.onload = poll.onerror = next;
      next();
      for (const end of ["load", "error", "load", "error"]) poll.dispatchEvent(new Event(end));`);
    assert.deepEqual(asked(await tools.getNetworkDetails({})),
      ["xhr GET /poll/1 undefined", "xhr GET /poll/2 Network error", "xhr GET /poll/3 undefined", "xhr GET /poll/4 Network error"]);
  });

  test(`a page that is recorded and silent gives an empty list (${way})`, async () => {
    const { tools } = page();
    await tools.startConsoleCapture({});
    await tools.startNetworkCapture({});
    assert.equal(await tools.getConsoleMessages({}), "[]");
    assert.equal(await tools.getNetworkDetails({}), "[]");
  });

  test(`a clear before the start does not keep the record from starting (${way})`, async () => {
    const { window, tools, says } = page();
    assert.equal(await tools.clearConsoleCapture({}), `${STARTS}.`);
    assert.equal(await tools.clearNetworkCapture({}), `${STARTS}.`);
    await tools.startConsoleCapture({});
    await tools.startNetworkCapture({});
    says();
    await window.eval("fetch('/api/users')");
    assert.equal(said(await tools.getConsoleMessages({})).length, 2);
    assert.deepEqual(asked(await tools.getNetworkDetails({})), ["fetch GET /api/users 201"]);
    assert.equal(await tools.clearConsoleCapture({}), "Console cleared");
    assert.equal(await tools.clearNetworkCapture({}), "Network capture cleared");
    assert.equal(await tools.getConsoleMessages({}), "[]");
    assert.equal(await tools.getNetworkDetails({}), "[]");
    says();
    assert.equal(said(await tools.getConsoleMessages({})).length, 2, "the record ended with the clear");
  });
}
