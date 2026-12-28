/**
 * A whole Safari MCP for tests: the real server over stdio, a home folder of its own, free ports,
 * stand-ins for the programs that would reach this Mac's Safari, and an extension that signs its
 * requests the way the real one does. Nothing here touches the Safari of whoever runs the tests.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { hmacHex, requestProofMessage, serverProofMessage } from "../src/bridge-challenge.js";
import { EXTENSION_ID } from "../src/setup.js";
import { SAFARI_EXTENSION_STORAGE_GLOB } from "../src/worker-ledger.js";
import { freePort } from "./free-port.mjs";

export { freePort };

const PROTOCOL = readFileSync(new URL("../index.js", import.meta.url), "utf8").match(/EXTENSION_BRIDGE_PROTOCOL = "([^"]+)"/)[1];

export async function until(what, condition, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`waited ${timeoutMs} ms for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Each stand-in writes down that it was called. The first line of its arguments is enough to tell why.
const STAND_IN = `#!/bin/sh
name=\${0##*/}
printf '%s %s\\n' "$name" "$(printf '%s' "$*" | head -n 1 | cut -c 1-160)" >> "$FAKE_MAC/log"
case "$name" in
  pluginkit) cat "$FAKE_MAC/pluginkit" 2>/dev/null || echo "  (no matches)" ;;
  pgrep) [ -f "$FAKE_MAC/safari" ] || exit 1; echo 501 ;;
  plutil) echo 27.3 ;;
  open) ;;
  osascript) # answers only after mac.allows(): what macOS says about the permission, then as Safari does
    [ -f "$FAKE_MAC/automation" ] || { echo "$name is a stand-in" >&2; exit 1; }
    case "$*" in *AEDeterminePermission*) exec cat "$FAKE_MAC/automation" ;; esac
    [ "$(cat "$FAKE_MAC/automation")" = 0 ] || { echo "execution error: Not authorized to send Apple events to Safari. (-1743)" >&2; exit 1; }
    case "$*" in *"count of windows"*) echo 3 ;; *) echo "execution error: an error of the stand-in (-1)" >&2; exit 1 ;; esac ;;
  safari-helper) # a small program that stays: a line in, a line out
    [ -f "$FAKE_MAC/helper" ] || exit 1
    while read -r line; do
      id=\${line##*'"id":"'}
      printf '{"id":"%s",%s}\\n' "\${id%%'"'*}" "$(cat "$FAKE_MAC/helper")"
    done ;;
  *) echo "$name is a stand-in" >&2; exit 1 ;;
esac
`;

/** A home folder and the programs of a Mac, both only for one test. */
export function fakeMac(t) {
  const folder = mkdtempSync(join(tmpdir(), "safari-mcp-lab-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const home = join(folder, "home");
  const bin = join(folder, "bin");
  const state = join(folder, "state");
  for (const path of [home, bin, state]) mkdirSync(path);
  for (const name of ["pluginkit", "pgrep", "plutil", "open", "osascript", "screencapture", "pbpaste", "pbcopy", "sqlite3"]) {
    writeFileSync(join(bin, name), STAND_IN);
    chmodSync(join(bin, name), 0o755);
  }
  // Safari's process number is made up as well, and another program can have it here, one that macOS lets rest.
  writeFileSync(join(bin, "ps"), '#!/bin/sh\ncase "$*" in "-o pri= -p "*) echo "  46" ;; *) exec /bin/ps "$@" ;; esac\n');
  chmodSync(join(bin, "ps"), 0o755);
  const mac = {
    home, bin,
    env: { HOME: home, FAKE_MAC: state, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    /** What was started, by name. */
    started: () => (existsSync(join(state, "log")) ? readFileSync(join(state, "log"), "utf8").split("\n").filter(Boolean) : []),
    safari(running) {
      if (running) writeFileSync(join(state, "safari"), "");
      else rmSync(join(state, "safari"), { force: true });
    },
    installApp({ permissions = ["tabs"] } = {}) {
      const extension = join(home, "Applications", "Safari MCP.app", "Contents", "PlugIns", "Safari MCP Extension.appex");
      mkdirSync(join(extension, "Contents", "Resources"), { recursive: true });
      writeFileSync(join(extension, "Contents", "Resources", "manifest.json"), JSON.stringify({ permissions }));
      // What the extension stored, where Safari keeps it. Whoever looks into it starts sqlite3.
      const stored = join(home, SAFARI_EXTENSION_STORAGE_GLOB, "C0FFEE00-0000-4000-8000-000000000001", `${EXTENSION_ID} (TEAM)`);
      mkdirSync(stored, { recursive: true });
      writeFileSync(join(stored, "LocalStorage.db"), "");
      writeFileSync(join(state, "pluginkit"),
        `     ${EXTENSION_ID}(2.10.38)\tC0FFEE00-0000-4000-8000-000000000000\t2026-12-22 06:26:29 +0000\t${extension}\n (1 plug-in)\n`);
    },
    /** What macOS allows: the number it answers about Automation, and what it lets the helper do. */
    allows({ automation = -1744, accessibility = false, screenRecording = false } = {}) {
      writeFileSync(join(state, "automation"), String(automation));
      writeFileSync(join(state, "helper"), `"result":"","accessibility":${accessibility},"screenRecording":${screenRecording}`);
    },
    secret: (name) => readFileSync(join(home, name), "utf8").trim(),
  };
  mac.safari(true);
  return mac;
}

/**
 * A copy of the server in which every way to Safari is a stand-in: the native helper beside it, and
 * the programs it starts by their full path. Only such a copy can show what a server starts, and
 * only in such a copy can a test call a tool that goes past the extension.
 */
export function serverCopy(t, mac) {
  const folder = join(mac.home, "..", "server");
  mkdirSync(join(folder, "extension"), { recursive: true });
  const here = new URL("../", import.meta.url);
  const { files } = JSON.parse(readFileSync(new URL("package.json", here), "utf8"));
  mkdirSync(join(folder, "src"));
  for (const name of ["package.json", "extension/hand.js", ...files.filter((file) => file.endsWith(".js")), ...readdirSync(new URL("../src/", import.meta.url)).map((name) => `src/${name}`)]) {
    writeFileSync(join(folder, name), readFileSync(new URL(name, here), "utf8")
      .replaceAll('"/usr/bin/osascript"', '"osascript"').replaceAll('"/usr/sbin/screencapture"', '"screencapture"'));
  }
  symlinkSync(realpathSync(new URL("node_modules", here)), join(folder, "node_modules"));
  writeFileSync(join(folder, "safari-helper"), STAND_IN);
  chmodSync(join(folder, "safari-helper"), 0o755);
  return folder;
}

/** Starts the server the way an agent does. SAFARI_MCP_BRIDGE_PORT and SAFARI_MCP_BRIDGE_WS_PORT are free ones. */
export async function startServer(t, mac, { port, env = {}, command = process.execPath, args = ["index.js"], cwd = process.cwd() }) {
  const transport = new StdioClientTransport({
    command, args, cwd, stderr: "pipe",
    env: {
      ...mac.env, SAFARI_MCP_QUIET: "1",
      SAFARI_MCP_BRIDGE_PORT: String(port), SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
      ...env,
    },
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "claude-test", version: "0.0.0" });
  const stop = async () => {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  };
  t.after(stop);
  try {
    await client.connect(transport, { timeout: 15_000 });
  } catch (error) {
    throw new Error(`${error.message}\n${stderr}`, { cause: error });
  }
  const call = async (name, input = {}) => client.callTool({ name, arguments: input }, undefined, { timeout: 70_000 });
  return {
    client, call, stop,
    stderr: () => stderr,
    logs: (pattern, timeoutMs) => until(`${pattern} in stderr:\n${stderr}`, () => stderr.match(pattern), timeoutMs),
    /** The object a tool answers with. */
    async ask(name, input) {
      const { content, isError } = await call(name, input);
      assert.notEqual(isError, true, content[0]?.text);
      return JSON.parse(content[0].text);
    },
  };
}

/**
 * An extension as the server sees it. It knows the key only after `pair`, or when it is given one.
 *
 * @param {{ port: number, key?: string, build?: string, run?: (command: any) => any }} options
 */
export function fakeExtension({ port, key = "", build = "2.10.38", run = () => ({ result: null }) }) {
  const id = randomBytes(16).toString("hex");
  const origin = "safari-web-extension://0123ABCD-0000-4000-8000-000000000000";
  const url = (path) => `http://127.0.0.1:${port}${path}`;
  let session = null;
  let polling = false;
  let awake = new AbortController();
  const extension = {
    id, key,
    /** Types a code into the popup. */
    async pair(code) {
      const response = await fetch(url("/pair"), {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code }),
      });
      const answer = await response.json();
      if (answer.token) extension.key = answer.token;
      return { status: response.status, error: answer.error || "" };
    },
    /** Asks the host to prove itself, and leaves without a word when it holds another key. */
    async knock() {
      const nonce = randomBytes(16).toString("hex");
      const answer = await (await fetch(url(`/challenge?c=${nonce}`), { headers: { Origin: origin, "X-Safari-MCP-Worker": id } })).json();
      const trusted = Boolean(extension.key) && answer.proof === hmacHex(extension.key, serverProofMessage(nonce, answer.nonce, port));
      session = trusted ? answer.nonce : null;
      return trusted;
    },
    async request(method, path, body, signal) {
      assert.ok(session, "the extension has not met the host yet");
      return fetch(url(path), {
        method, signal,
        headers: {
          Origin: origin, "Content-Type": "application/json", "X-Safari-MCP-Worker": id, "X-Safari-MCP-Nonce": session,
          "X-Safari-MCP-Proof": hmacHex(extension.key, requestProofMessage({
            nonce: session, workerId: id, port, method, path: path.split("?")[0],
          })),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    },
    /** Connects and works on commands until `stop`. */
    async connect() {
      if (!await extension.knock()) return 0;
      const response = await extension.request("POST", `/connect?verifier=existing-tab-v1&protocol=${PROTOCOL}&build=${build}`);
      if (response.status === 200) {
        polling = true;
        awake = new AbortController();
        void work();
      }
      return response.status;
    },
    /** What Safari does to an idle extension: its open request ends, and nobody asks for commands any more. */
    sleep() {
      polling = false;
      awake.abort();
    },
    stop() { polling = false; },
  };
  async function work() {
    while (polling) {
      try {
        const response = await extension.request("GET", "/poll", undefined, awake.signal);
        if (response.status === 204) continue;
        if (response.status !== 200) return;
        const command = await response.json();
        let answer;
        try { answer = await run(command); } catch (error) { answer = { error: error.message }; }
        await extension.request("POST", "/result", { type: "response", id: command.id, ...answer });
      } catch { return; }
    }
  }
  return extension;
}
