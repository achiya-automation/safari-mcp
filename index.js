#!/usr/bin/env node
// Safari MCP Server — dual engine:
// 1. Safari Web Extension (fast, ~5-20ms, keeps logins) — when extension is connected
// 2. AppleScript + Swift daemon (~5ms, keeps logins) — always available
//
// Extension transport: HTTP polling (Safari — WebSocket blocked by Apple)

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { planTransport, settingPath, startTransport } from "./src/transport.js";
import { currentSessionId, sessionCtx } from "./src/session-context.js";
import { z } from "zod";
import * as safari from "./safari.js";
import { textResult, jsonResult, imageResult, errorResult, evalResult } from "./src/response.js";
import {
  OWNERSHIP_DIR, BLANK_TAB_SENTINEL,
  _openedTabs, _ownedTabURLs,
  _isURLOwned, _markBlankTabOpened, _addOwnedURL, _removeOwnedURL, _trackTab, _untrackTab, _closedTabs,
  _sessionTabs, _trackedAtIndex,
  allowUserTabs,
} from "./src/ownership-state.js";
import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { randomUUID, randomBytes, timingSafeEqual, createHmac, createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, statSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { jpegSize } from "./src/image-size.js";
import { diffSnapshots, findInSnapshot, interactiveOnly, capSnapshot, SNAPSHOT_DEFAULT_MAX_CHARS, lastSnapshots as _lastSnapshots } from "./src/snapshot-diff.js";
import { saveOutput, pageAsText } from "./src/output-file.js";
import { SERVER_INSTRUCTIONS, annotationsFor } from "./src/agent-guide.js";
import { ACTS_ON_NO_TAB, toolName, withReceipt } from "./src/registry.js";
import { createWall, shownInside } from "./src/blocked-hosts.js";
import { createDialogs } from "./src/dialogs.js";
import { takesText } from "./src/clipboard.js";
import { holdFormer, runBatch } from "./src/batch.js";
import { createBatchHost } from "./src/host.js";
import { announce, createCommandLine } from "./src/endpoint.js";
import { olderSkill } from "./src/skill-install.js";
import { runnableScript, stayInPage, markedScript, newMark, thrownBy, wasItAValue, scriptThrew, scriptTookTooLong } from "./src/script-repair.js";
import { pageTextWindow, compactLinks, READ_DEFAULT_CHARS, READ_FETCH_CHARS } from "./src/text-window.js";
import { showsPdf, textOfTab } from "./src/pdf-text.js";
import { redactUrl, redactPath, redactUrlFields, redactRequestList, redactLinks } from "./src/url-redact.js";
import { safariSessionHint } from "./src/safari-session-hint.js";
import { createStaleWorkerPolicy, leaseBuildVerdict, LEASE_BUILD_PREFERENCE_MS, HOME_CONTEXT_ALIVE_MS } from "./src/worker-upgrade.js";
import {
  LINE_TICK_MS, MAX_LANES, MAX_WAIT_MS, WAKE_WAIT_MS,
  createLine, emptyAnswer, endingAnswer, failureLine, hasNoPage, inOneRow, isFinal, lineError, lineReport, noAnswer, patience, pausedAnswer, takenBackAnswer, tooLargeAnswer, withAnswer,
} from "./src/lane.js";
import { PIECE_MS, PROXIED_PIECE_MS, staysBehind, waitInPieces } from "./src/long-wait.js";
import {
  createLedger as createWorkerLedger,
  noteConnect as ledgerNoteConnect,
  noteVerdict as ledgerNoteVerdict,
  noteVerified as ledgerNoteVerified,
  summarize as summarizeWorkerLedger,
  readProfileIdentities,
  describeProfileIdentities,
} from "./src/worker-ledger.js";
import { Socket } from "node:net";
import { ignoreTypeOfServiceEinval } from "./src/node-compat.js";
import { consumePairingCode, pairingReply } from "./src/pairing.js";
import { askHost, connectionSigns, createSetup, GLANCE_MS, hostVersionNote } from "./src/setup.js";
import { CHALLENGE_PATH, createChallengeStore, issueChallenge, nonceIsCurrent, verifyRequest } from "./src/bridge-challenge.js";
import { profileWindowTest } from "./src/injected-escape.js";
import { WAKE_PAGE_PATH, WAKE_PAGE_HTML, wakePageUrl } from "./src/wake-page.js";
import { BELL_PATH, createBells, createWaker, wakeMode } from "./src/wake.js";
import { provesHolderGone, settleCommands } from "./src/worker-replaced.js";
import { redactFieldValues, redactReadPage } from "./src/sensitive-fields.js";
import { createControl, HARMLESS, idleMinutes } from "./src/control.js";
import { noteTask } from "./src/jobs.js";

// Before the first fetch: a secondary's /proxy-check to a primary that just went away
// must reject, not end the process (#140).
ignoreTypeOfServiceEinval(Socket.prototype);

const MAX_BODY_SIZE = 10 * 1024 * 1024; // 10 MB cap on POST body — prevents DoS

// Security: local shared-secret for /proxy-command — prevents an unrelated local process
// (e.g. a malicious npm postinstall) from driving the browser through this bridge.
// Read/created once with mode 600; all instances share it.
const PROXY_TOKEN_FILE = join(homedir(), ".safari-mcp-proxy-token");
// A token file holds 64 hex characters, written whole (temporary file, then rename) so a sibling
// that starts at the same moment never reads it half written. The proxy token used to accept any
// content: an empty file made an empty token, and an empty header then matched it.
const _HEX_TOKEN = /^[0-9a-f]{64}$/;
function _loadOrCreateToken(file, label) {
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (_HEX_TOKEN.test(existing)) {
      // A token file another account can read is no secret: made private before it is used.
      // A failed check never replaces the token: the signed extension was built with it.
      let readableByOthers = false;
      try { readableByOthers = (statSync(file).mode & 0o077) !== 0; } catch {}
      if (readableByOthers) {
        try {
          chmodSync(file, 0o600);
          console.error(`[Safari MCP] The ${label} token file could be read by other accounts; it is now private (600)`);
        } catch (err) {
          console.error(`[Safari MCP] The ${label} token file can be read by other accounts and could not be made private: ${err.message}`);
        }
      }
      return existing;
    }
  } catch {}

  const tok = randomBytes(32).toString("hex");
  const temporaryFile = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporaryFile, tok, { mode: 0o600, flag: "wx" });
    renameSync(temporaryFile, file);
    return tok;
  } catch (err) {
    try { unlinkSync(temporaryFile); } catch {}
    // Another starting process may have repaired the file first. Accept only a
    // complete valid value; otherwise refuse startup instead of authenticating
    // an empty or partially written token.
    try {
      const repaired = readFileSync(file, "utf8").trim();
      if (_HEX_TOKEN.test(repaired)) return repaired;
    } catch {}
    throw new Error(`Could not create a valid Safari MCP ${label} token: ${err.message}`);
  }
}
const PROXY_TOKEN = _loadOrCreateToken(PROXY_TOKEN_FILE, "proxy");

// The Safari extension bridge uses a separate per-install secret. A locally built
// extension receives the same value as a private resource at build time; a downloaded
// one gets it once through POST /pair. It never travels in a URL or page state, and is
// never logged. Keeping this separate from the proxy
// token prevents a compromised extension transport from authenticating as a
// secondary MCP process.
const BRIDGE_TOKEN_FILE = join(homedir(), ".safari-mcp-bridge-token");
const BRIDGE_TOKEN = _loadOrCreateToken(BRIDGE_TOKEN_FILE, "bridge");
const CONTENT_WAKE_LABEL = "safari-mcp-content-wakeup-v1";
const CONTENT_WAKE_TOKEN = createHmac("sha256", BRIDGE_TOKEN)
  .update(CONTENT_WAKE_LABEL)
  .digest("hex");

// Security: compare the local shared-secret in constant time. A plain `!==` returns as
// soon as two bytes differ, so the reply latency leaks how many leading bytes matched —
// a byte-at-a-time oracle that recovers the whole token over enough local requests.
// A non-string header (absent, or sent twice so Node yields an array) fails closed.
function _tokenMatches(given) {
  if (typeof given !== "string" || !_HEX_TOKEN.test(given) || !_HEX_TOKEN.test(PROXY_TOKEN)) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(PROXY_TOKEN, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function _bridgeTokenMatches(given) {
  if (typeof given !== "string" || !/^[0-9a-f]{64}$/.test(given) || !/^[0-9a-f]{64}$/.test(BRIDGE_TOKEN)) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(BRIDGE_TOKEN, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// Bridge requests prove the token with an HMAC over a host nonce (bridge-challenge.js), so
// the token itself never crosses the socket. Extensions up to 2.10.35 still send the raw
// token; SAFARI_MCP_BRIDGE_LEGACY_TOKEN=0 refuses them once every Safari runs a newer one.
const _bridgeChallenges = createChallengeStore();
const _ACCEPT_LEGACY_BRIDGE_TOKEN = process.env.SAFARI_MCP_BRIDGE_LEGACY_TOKEN !== "0";
function _bridgeRequestAuthentic(req, port) {
  const nonce = req.headers["x-safari-mcp-nonce"];
  const proof = req.headers["x-safari-mcp-proof"];
  if (typeof nonce === "string" || typeof proof === "string") {
    return verifyRequest(_bridgeChallenges, BRIDGE_TOKEN, {
      nonce, proof,
      workerId: req.headers["x-safari-mcp-worker"],
      port,
      method: req.method,
      path: String(req.url || "").split("?")[0],
    });
  }
  return _ACCEPT_LEGACY_BRIDGE_TOKEN && _bridgeTokenMatches(req.headers["x-safari-mcp-token"]);
}

// DNS rebinding: a web page whose own hostname resolves to 127.0.0.1 reaches this port
// with its hostname in Host, and the browser treats the reply as same-origin. Every
// legitimate caller (the extension, a sibling instance, the CLI) names the loopback.
function _isLoopbackHost(host, port) {
  const value = String(host || "").toLowerCase();
  return value === `127.0.0.1:${port}` || value === `localhost:${port}` || value === `[::1]:${port}`;
}

function _contentWakeTokenMatches(given) {
  if (typeof given !== "string" || !/^[0-9a-f]{64}$/.test(given) || !/^[0-9a-f]{64}$/.test(CONTENT_WAKE_TOKEN)) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(CONTENT_WAKE_TOKEN, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ========== MULTI-INSTANCE: concurrent instances coexist (never kill siblings) ==========
// This block previously SIGTERM'd every other safari-mcp instance running >10s to
// clear "stale" processes from previous sessions. That broke multi-session use:
// each new Claude Code session's instance killed every older session's instance,
// disconnecting them mid-task. Concurrent instances are fully supported by design —
// the first to bind HTTP_PORT becomes the extension host, the rest proxy commands
// through it (see PROXY MODE below). Instances from closed sessions are SIGTERM'd
// by their own MCP client on shutdown, so no cross-instance cleanup is needed here.

// ========== SESSION ID (unique per MCP process — enables per-session tab tracking) ==========
// In HTTP-daemon mode currentSessionId() already isolates each MCP client (see
// session-context.js), so the random half adds no isolation there — it only means a
// daemon restart (launchd KeepAlive fires on every SIGTERM) invalidates every active
// receipt and every tab-ownership record mid-task. Persist it so restarts are
// survivable. Stdio mode keeps the per-process random id: there currentSessionId()
// collapses to "_default", so SESSION_ID is the only thing separating processes.
const SESSION_ID = _daemonSessionId();

function _daemonSessionId() {
  if (planTransport(process.env).kind !== "http") return randomUUID().slice(0, 8);
  const file = join(OWNERSHIP_DIR, "daemon-session-id");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{8}$/.test(existing)) return existing;
  } catch { /* first run, or unreadable — fall through and mint one */ }
  const minted = randomUUID().slice(0, 8);
  try {
    if (!existsSync(OWNERSHIP_DIR)) mkdirSync(OWNERSHIP_DIR, { recursive: true });
    writeFileSync(file, minted, { mode: 0o600 });
  } catch { /* unwritable state dir: fall back to per-process id */ }
  return minted;
}

// Persistent tab-ownership state + its helpers now live in ownership-state.js
// (OWNERSHIP_* consts, _ownedTabURLs/_ownedTabTimestamps, _loadOwnershipFile,
// _saveOwnershipFile, _isURLOwned, _addOwnedURL, _trackTab, … — imported at the top).
// OWNERSHIP_DIR is re-used below for the memory-monitor lock file.

// ========== MEMORY GUARD: track & auto-close MCP-opened tabs ==========
// Daemon log lines carry a wall-clock prefix so focus-restore traces and reaper kills can be
// matched to the operation that was running (stdio mode stays byte-identical).
const _IS_DAEMON = planTransport(process.env).kind === "http"; // one process for many clients, and not one app's own
if (_IS_DAEMON) {
  const _rawErr = console.error.bind(console);
  console.error = (...args) => _rawErr(new Date().toISOString().slice(11, 19), ...args);
}
const MAX_TABS = parseInt(process.env.MCP_MAX_TABS || "6", 10);
const MEMORY_CHECK_INTERVAL_MS = Math.max(Number.parseInt(process.env.MCP_MEMORY_CHECK_MS || "", 10) || 30_000, 5000);
const WEBKIT_MEMORY_LIMIT_MB = parseInt(process.env.MCP_WEBKIT_LIMIT_MB || "3000", 10);

// Tab-ownership state (_openedTabs / _ownedTabURLs / _ownedTabTimestamps), the on-disk
// persistence + TTL, and the helpers (_isURLOwned, _markBlankTabOpened, _addOwnedURL,
// _removeOwnedURL, _trackTab, _untrackTab, BLANK_TAB_SENTINEL) are imported from
// ownership-state.js at the top of this file.

// Close one tab this process opened, found by the identity recorded when it was opened:
// the receipt the extension minted for it, or the AppleScript marker. Never by position.
// The tab cap used to close the index recorded at opening, and the close also carried the
// session's CURRENT receipt, so the extension either refused it or closed whatever tab
// sat at that position by then — while the caller was told its oldest tab was gone.
// Returns "closed"; "lost" when the tab is gone or can no longer be shown to be ours (the
// extension forgets a receipt when its tab closes; an unprovable tab is left open, as #112
// leaves it); or "failed" when the close itself failed and the tab may still be open.
// `info.agentGone`: nobody waits any more for what still runs in the tab, so the close goes past it (lane.js).
async function _closeTrackedTab(info) {
  const receipt = _receiptToken(info?.receipt);
  if (receipt) {
    if (!_extensionConnected || (_preferAppleScript && !_profileExtensionVerified)) return "failed";
    const send = (type, token) =>
      sendToExtension(type, { receipt: token, sessionId: info.sessionId, ...(info.agentGone && { agentGone: true }) }, _commandTimeouts.close_tab, { goesOn: true });
    try {
      await send("close_tab", receipt);
      return "closed";
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes("not valid for this origin")) {
        // The tab left the origin its receipt was minted on (a click through, a redirect)
        // and is still this session's tab: rotate the receipt, as a caller would, and close.
        try {
          const fresh = _receiptToken((await send("get_tab_receipt", receipt))?.receipt);
          if (fresh) {
            await send("close_tab", fresh);
            return "closed";
          }
        } catch {}
      }
      // One that "has not answered since" the extension was started again is found as soon as it does.
      return msg.includes("Tab safety:") && !msg.includes("has not answered since") ? "lost" : "failed";
    }
  }
  // Opened through AppleScript: prove it by its marker, in the script that closes it. Never by
  // URL: the tab navigates after we open it, and the user can have a tab of their own on the URL
  // we recorded, so a URL match closed THEIR tab (#112). Nor by an index an earlier script found:
  // a close in between renumbered the window, and a stray MCP tab left open costs nothing next
  // to a closed user tab. A named profile never closes a tab through AppleScript.
  // A tab blanked instead of closed (its window's last) is open still, but no marker names it any
  // more: it counts as lost, not as closed.
  if (_preferAppleScript) return "lost";
  try {
    return (await safari.closeTabByMarker(info?.marker)) === "closed" ? "closed" : "lost";
  } catch {
    return "failed";
  }
}

// Whether its window shows a tracked tab now. A person who went there may have gone on to another site, and a receipt holds
// to the site it was given for: it is renewed then, and its older name keeps working. Without an answer it is not known to.
async function _isInFront({ receipt, sessionId }) {
  const look = (token) => sendToExtension("get_tab_locus", { receipt: token, sessionId }, 10_000, { goesOn: true });
  const at = await look(_receiptToken(receipt)).catch(async (error) => {
    if (!/not valid for this origin/.test(error?.message)) return null;
    return look((await _renewReceipt(_receiptToken(receipt), "", false, sessionId)).fresh);
  }).catch(() => null);
  return Boolean(at?.active);
}

// Per-session tab cap: before a new tab opens, close this session's oldest tab when it
// already has MAX_TABS. Scoped to the caller — in HTTP daemon mode _openedTabs is
// process-wide, and a global cap closed whichever tab was oldest overall, routinely another
// session's live page. A tab that is already gone, or can no longer be proven ours, is
// only dropped from the count. Returns the tab it closed, or null. At most one per call.
async function _evictOldestTab(sessionId) {
  const mine = _sessionTabs(sessionId);
  let open = mine.length;
  let failed = false;
  for (const [key, info] of mine) {
    if (open < MAX_TABS) break;
    const outcome = await _oneCloseAtATime(() => _closeTrackedTab(info));
    // It may still be open: keep counting it and retry it at the next new tab. Close the next
    // only through the extension, which fails fast: an AppleScript close that failed, a page that
    // never answers the marker check, would cost every tracked tab its own timeout.
    if (outcome === "failed") {
      failed = true;
      if (!_receiptToken(info.receipt)) break;
      continue;
    }
    _untrackTab(key, outcome === "closed" ? `a session keeps ${MAX_TABS} tabs, and it was your oldest` : "");
    open--;
    if (outcome === "closed") {
      console.error(`[Safari MCP] Tab limit (${MAX_TABS}) reached for this session — closed its oldest tab (${_safeUrlForOutput(info.url)})`);
      return info;
    }
  }
  // In a named profile the closes go through the extension, and so does the open that follows. A
  // session still at the cap because they failed (the profile's worker was away, a close timed out)
  // gets no new tab: the open went ahead, extensionOrFallback waited the worker back, and the tab
  // opened over the cap, with no evictedTab to say so.
  if (_preferAppleScript && failed && open >= MAX_TABS) {
    throw new Error(
      `Tab cap ${MAX_TABS}/session reached, and this session's oldest tab could not be closed through the ` +
      "Safari profile extension, so no tab was opened. Retry once safari_setup answers \"ready\"."
    );
  }
  return null;
}

// An HTTP session that ended (its DELETE, or the opt-in idle reaper in transport.js) closes the
// tabs it opened. They used to stay open until the daemon restarted, up to MAX_TABS for every
// finished session. A tab whose close failed stays tracked, so shutdown and the memory sweep
// still see it. Idea from PR #202 by @fahadjibransheikh.
// A receipt is good for whoever holds it: another agent that was given it, or the same one after it
// connected again. A tab that another session works in now goes over to that session, and closes with it.
async function _closeSessionTabs(sessionId, why, asked = []) {
  const key = `${SESSION_ID}:${sessionId}`;
  _activeReceipts.delete(key);
  let closed = 0;
  for (const [tabKey, info] of _sessionTabs(key)) {
    if (asked.includes(tabKey)) continue;
    const holder = _control.holder(info.receipt);
    if (holder && holder !== key) {
      info.sessionId = holder;
      continue;
    }
    const outcome = await _oneCloseAtATime(() => _closeTrackedTab({ ...info, agentGone: true }));
    if (outcome === "failed") continue;
    _untrackTab(tabKey, outcome === "closed" ? why : "");
    if (outcome === "closed") closed++;
  }
  if (closed) console.error(`[Safari MCP] Session ${sessionId.slice(0, 8)} ended — closed its ${closed} tab(s)`);
}

// The person's side hears of it before the tabs close, which is how they count as finished and not as taken away, and
// once more for a call that ended meanwhile. A question ends with its session, but not the page it was about: the person may
// be typing there. That one closes when nobody has used it for long.
async function _endSession(sessionId, why) {
  const key = `${SESSION_ID}:${sessionId}`;
  const asked = _sessionTabs(key).map(([tabKey]) => tabKey).filter((tabKey) => _control.asking(tabKey));
  _control.sessionEnded(key);
  await _closeSessionTabs(sessionId, why, asked);
  _control.sessionEnded(key);
}

// What safari_new_tab tells the caller about the tab the cap closed. The receipt is how the
// caller knows which of its tabs is gone; the position it had is meaningless by now. `said` is
// what the new tab has to say for itself.
function _evictionReport(info, said = "") {
  const receipt = _receiptToken(info.receipt);
  const safeUrl = _safeUrlForOutput(info.url);
  const opened = safeUrl === "unknown" ? "" : ` (opened on ${safeUrl})`;
  return {
    evictedTab: { ...(receipt ? { receipt } : {}), ...(opened ? { safeUrl } : {}) },
    note: `${said && `${said} `}Tab cap ${MAX_TABS}/session reached — your oldest tab${opened} was closed, and its receipt no longer works. Close tabs you are done with (safari_close_tab).`,
  };
}

// Forget the tab a close just removed, by the identity that close used. An index says
// nothing here: every close renumbers the tabs after it.
function _untrackClosedTab({ receipt = "", marker = "" }) {
  const token = _receiptToken(receipt);
  for (const [key, info] of _openedTabs) {
    if ((token && _receiptToken(info.receipt) === token) || (marker && info.marker === marker)) _untrackTab(key, "with safari_close_tab");
  }
}

// One tab close at a time in this process. closeTabByMarker() checks a tab's marker and closes the
// tab in one script, but as two AppleEvents, and a close sent in between renumbered the window: the
// index the check found then named the next tab, the user's included. Two tab-cap evictions at once
// could do it (safari_new_tab and run_script newTab, in parallel), as could an eviction next to
// safari_close_tab. An extension close goes by tab id, but it renumbers the window all the same.
// ponytail: this orders the closes of one server process (every session of an HTTP daemon); a close
// by another MCP process can still land between those two events. A slow extension close holds up
// the rest. At its end a server closes the tabs with a receipt all at once (_cleanupTabs).
let _closeQueue = Promise.resolve();
function _oneCloseAtATime(close) {
  const run = _closeQueue.then(() => close());
  _closeQueue = run.catch(() => {});
  return run;
}

// A URL a call takes the session's tab to, and with no scheme its https:// form, which is what
// safari.js navigate() loads. Strings only: run_script step args are not validated. Closing a tab
// opened on the URL releases both forms (_claimedForms in ownership-state.js).
function _claimURL(url) {
  if (typeof url !== "string" || !url) return;
  _addOwnedURL(url);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) _addOwnedURL("https://" + url);
}

// Open a tab through AppleScript as one of the session's own: its URL claimed, and the tab tracked
// by the marker safari.newTab() mints for it, so the session's tab cap, shutdown cleanup and the
// memory sweep count and close it, and a close forgets it. The URL the caller asked for stays the
// session's current one wherever the page redirected: the site chose the redirect's target.
// newTab() names the marker (onMarker) as soon as the tab exists, and can still throw after that,
// when marking or reading the new tab fails; the tab is claimed and tracked then too. Left out, it
// outlived the cap and cleanup, and the next write was refused in it as "not opened by this MCP
// session". A newTab() that threw before the tab existed named no marker. The marker newTab()
// names, not the session's after the call: a parallel call of the same session changes that one,
// and a switch that adopted the user's tab (SAFARI_MCP_ALLOW_USER_TABS) meanwhile got the user's
// tab recorded among the ones the cap and cleanup close.
async function _openTabViaAppleScript(url) {
  const mySession = `${SESSION_ID}:${currentSessionId()}`;
  let minted = null;
  try {
    return await safari.newTab(url, { onMarker: (marker) => { minted = marker; } });
  } finally {
    if (minted) {
      _trackTab(safari.getActiveTabIndex(), url, mySession, minted); // the index is only a hint
      if (!url || url === "about:blank") {
        _markBlankTabOpened();
      } else {
        safari.setActiveTabURL(url);
        _claimURL(url);
      }
    }
  }
}

// Only the extension can tell which tab a receipt names: AppleScript proves a tab by the
// marker stamped on it (#112), and a tab the extension opened carries none. A close or switch
// by receipt whose extension attempt failed fell back to the session's current tab instead,
// closing it, or claiming a tab with no index at all.
function _receiptNeedsExtension(tool) {
  return new Error(
    "Tab safety: this call names its tab by a receipt (the one passed, or the current tab's), and only " +
    "the Safari extension can resolve a receipt. It could not take the call, so AppleScript touched no tab. " +
    `Retry safari_${tool} once safari_setup answers "ready".`
  );
}

// Close all MCP-opened tabs on process exit, each as at the end of an HTTP session: the extension by its receipt, AppleScript by
// its marker. Two kinds of tab stay open: one that the person was asked something about, because they may be typing there, and
// one that an agent goes on working in.
async function _cleanupTabs() {
  if (_openedTabs.size === 0) return;
  // Safari is closed, and its tabs with it. Either way of closing them would start it again.
  if (_safariSessionHint.closed()) {
    _openedTabs.clear();
    return;
  }
  const all = _openedTabs.size;
  const asked = [];
  const used = [];
  const due = [];
  for (const tab of _openedTabs) {
    const [key, info] = tab;
    (_control.asking(key) ? asked : _goesOn(_control.holder(info.receipt)) ? used : due).push(tab);
  }
  let closed = 0;
  const close = async ([key, info]) => {
    const outcome = await _closeTrackedTab({ ...info, agentGone: true });
    if (outcome === "closed") closed++;
    if (outcome !== "failed") _openedTabs.delete(key);
  };
  // The extension closes several at once. After a close by AppleScript the tabs behind it have new numbers, so there one
  // follows the other.
  await _oneCloseAtATime(() => Promise.all(due.filter(([, info]) => info.receipt).map(close)));
  for (const tab of due.filter(([, info]) => !info.receipt)) await _oneCloseAtATime(() => close(tab));
  console.error(`[Safari MCP] Cleanup: ${[
    `closed ${closed} of ${all} tab(s)`,
    asked.length && `left ${asked.length} open that the person was asked about`,
    used.length && `left ${used.length} open for agents that go on`,
  ].filter(Boolean).join(", ")}`);
  _openedTabs.clear();
}

// Whether the agent of a session goes on after this process. The clients of the shared daemon do, and the shells that use it:
// they come back with the receipts they hold. The app that started a stdio server has quit, and with it end its own session,
// the looks of its scripts, and the pages a shell had here (endpoint.js), which no other server would ever close. Any other
// session belongs to an agent of another process, which was given a receipt of this one.
function _goesOn(session) {
  if (!session || _IS_DAEMON) return Boolean(session);
  return !["_default", "batch:", "cli:"].some((own) => session.startsWith(`${SESSION_ID}:${own}`));
}

// Periodic memory check — proactive monitoring with warning + action thresholds
const WEBKIT_WARNING_THRESHOLD_MB = Math.round(WEBKIT_MEMORY_LIMIT_MB * 0.7); // 70% = warning
let _memoryCheckTimer = null;
let _memoryCheckDueAt = 0;
let _lastMemoryWarningTime = 0;

// ── Cross-instance memory-monitor lock ───────────────────────────────────────
// Every MCP instance (one per Claude session) runs this monitor and they ALL
// read the SAME global WebKit memory. Uncoordinated, all of them close tabs at
// the same moment ("thundering herd") and Safari windows flicker shut. This file
// lock lets only ONE instance run a close-sweep per cycle; the rest skip it.
const _MEMORY_LOCK_FILE = join(OWNERSHIP_DIR, "memory-monitor.lock");
const _MEMORY_LOCK_TTL_MS = 25000; // lock held longer than this = crashed owner, reclaim it

function _tryAcquireMemoryLock() {
  try {
    if (!existsSync(OWNERSHIP_DIR)) mkdirSync(OWNERSHIP_DIR, { recursive: true });
    // Atomic create-if-absent ("wx") — succeeds for exactly one instance.
    writeFileSync(_MEMORY_LOCK_FILE, `${process.pid}:${Date.now()}`, { flag: "wx" });
    return true;
  } catch {
    // Lock exists — reclaim only if its owner is stale (crashed without releasing).
    try {
      const ts = parseInt(readFileSync(_MEMORY_LOCK_FILE, "utf8").split(":")[1], 10) || 0;
      if (Date.now() - ts > _MEMORY_LOCK_TTL_MS) {
        writeFileSync(_MEMORY_LOCK_FILE, `${process.pid}:${Date.now()}`, { flag: "w" });
        return true;
      }
    } catch {}
    return false;
  }
}

function _releaseMemoryLock() {
  try {
    if (readFileSync(_MEMORY_LOCK_FILE, "utf8").split(":")[0] === String(process.pid)) {
      unlinkSync(_MEMORY_LOCK_FILE);
    }
  } catch {}
}

// One list of all processes: asked for many by their numbers, ps takes twelve times as long on some versions of macOS (#281).
function _getWebKitMemoryMB() {
  try {
    const rows = execFileSync("ps", ["-axo", "rss=,comm="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n");
    return rows.reduce((sum, row) => sum + (/WebKit|WebContent/.test(row) ? Number.parseInt(row, 10) || 0 : 0), 0) / 1024;
  } catch { return 0; }
}

async function _closeOldestMCPTab() {
  if (process.env.SAFARI_PROFILE) return;
  let oldestIdx = null, oldestTime = Infinity;
  for (const [idx, info] of _openedTabs) {
    if (info.openedAt < oldestTime) { oldestTime = info.openedAt; oldestIdx = idx; }
  }
  if (oldestIdx !== null) {
    // By its identity, like the tab cap: an extension-opened tab carries a receipt, not a
    // marker, and a marker-only close forgot it here without freeing anything.
    const outcome = await _oneCloseAtATime(() => _closeTrackedTab(_openedTabs.get(oldestIdx)));
    _untrackTab(oldestIdx, outcome === "closed" ? "Safari was short of memory, and it was the oldest" : "");
  }
}

function _startMemoryMonitor() {
  // Closing pages this server opened is all a check can do, and it leaves the last one. So with less than two there is nothing
  // to look for until the next tool call (_noteWork). Once nobody works it looks now and then.
  if (_openedTabs.size < 2) return;
  const working = Date.now() - _lastWorkAt < WORK_WINDOW_MS;
  const checkInterval = working ? MEMORY_CHECK_INTERVAL_MS : Math.max(MEMORY_CHECK_INTERVAL_MS, WORK_WINDOW_MS);
  if (_memoryCheckTimer && _memoryCheckDueAt <= Date.now() + checkInterval) return;
  clearTimeout(_memoryCheckTimer);
  _memoryCheckDueAt = Date.now() + checkInterval;
  _memoryCheckTimer = setTimeout(async () => {
    try {
      // Every instance may sweep — but only its OWN _openedTabs, and only one
      // per cycle: _tryAcquireMemoryLock() below already serializes sweepers
      // machine-wide. The old `_isExtensionHost` gate here was redundant with
      // that lock and made the guard inert in multi-instance setups — only the
      // port-9224 winner could ever sweep, and it can't reach tabs the other
      // instances opened (#83).
      const webkitMB = _getWebKitMemoryMB();
      if (webkitMB <= 0) return;

      // Warning threshold — log only (once per 5 min)
      if (webkitMB > WEBKIT_WARNING_THRESHOLD_MB && webkitMB <= WEBKIT_MEMORY_LIMIT_MB) {
        if (Date.now() - _lastMemoryWarningTime > 300000) {
          console.error(`[Safari MCP] ⚠️ WebKit memory warning: ${Math.round(webkitMB)}MB (threshold: ${WEBKIT_WARNING_THRESHOLD_MB}MB, limit: ${WEBKIT_MEMORY_LIMIT_MB}MB) — ${_openedTabs.size} MCP tabs open`);
          _lastMemoryWarningTime = Date.now();
        }
      }

      // Action threshold — close oldest tabs (up to 2) to recover memory.
      // Guarded by a cross-instance lock: with N instances all watching the same
      // global WebKit memory, only ONE may sweep per cycle — otherwise all N close
      // tabs together and Safari windows flicker shut.
      if (webkitMB > WEBKIT_MEMORY_LIMIT_MB && _openedTabs.size > 1) {
        if (!_tryAcquireMemoryLock()) return; // another instance is already recovering memory
        try {
          console.error(`[Safari MCP] 🔴 WebKit over limit: ${Math.round(webkitMB)}MB — closing oldest MCP tabs`);
          await _closeOldestMCPTab();
          // If still over limit and have more tabs, close another
          if (_openedTabs.size > 1) {
            const afterMB = _getWebKitMemoryMB();
            if (afterMB > WEBKIT_MEMORY_LIMIT_MB) {
              await _closeOldestMCPTab();
            }
          }
        } finally {
          _releaseMemoryLock();
        }
      }
    } catch {
    } finally {
      _memoryCheckTimer = null;
      _startMemoryMonitor();
    }
  }, checkInterval);
  _memoryCheckTimer.unref();
}

// Somebody uses the tools. What matters only then (the watch over the profile's window and the
// memory check) goes on for five minutes after the last call and stops
// by itself, so an unused server starts no process and wakes for nothing. A server that has just
// started counts as in use: somebody is setting it up.
// Under a profile the memory check can only log: _closeOldestMCPTab() refuses to touch profile
// tabs, and its RSS reading hides compressed and swapped pages (433MB of RSS against 6.8GB of
// footprint, 27.9).
const WORK_WINDOW_MS = 5 * 60_000;
let _lastWorkAt = Date.now();
function _noteWork() {
  _lastWorkAt = Date.now();
  safari.noteCommand();
  if (!process.env.SAFARI_PROFILE) _startMemoryMonitor();
}

// Cleanup on exit
const END_MS = 3000;
const END_UNHEARD_MS = 45_000;
let _cleaningUp = false;
let _signalled = false; // whoever sends a signal may end this process by force a moment later
async function _shutdown() {
  if (_cleaningUp) return;
  _cleaningUp = true;
  const from = Date.now();
  const nap = () => new Promise((r) => setTimeout(r, 50));
  let most = END_MS;
  let done = false;
  // The user's clipboard needs nothing here: whoever holds it gives it back when this process ends (clipboard.js).
  const closing = (async () => {
    // An app that is gone takes no answer any more. That must not end this process before its pages are closed.
    process.stdout.on("error", () => {});
    // An extension that sleeps, or that takes one command at a time and is on one now, hears of the closes later.
    if (_isExtensionHost && _extensionConnected && !_extensionWs && !_httpPollWaiters.size) most = END_UNHEARD_MS;
    const lateBefore = new Set(_nobodysTabs.keys());
    _control.end();
    if (!_IS_DAEMON) _endOwnCommands();
    await _cleanupTabs();
    // A page that such a command still opens. The answer that names it comes when the page has.
    while ([..._nobodysTabs.keys()].some((id) => !lateBefore.has(id))) { most = END_UNHEARD_MS; await nap(); }
    await _leaveLast();
  })().catch(() => {}).finally(() => { done = true; });
  // Cap tab cleanup — if the daemon/Safari is wedged at shutdown (exactly when a SIGTERM
  // tends to arrive), listTabs/closeTab can each block for their full timeout; never let
  // that hang the exit past 3s.
  while (!done && Date.now() - from < (_signalled ? END_MS : most)) await Promise.race([closing, nap()]);
  process.exit(0);
}

// The servers that one app started end together, and the tabs of all of them close through the one that holds the extension.
// So that one goes last: when no other server is at work or has been heard for a moment.
let _peerHeardAt = -Infinity;
let _peerCalls = 0;
async function _leaveLast() {
  if (!_isExtensionHost || _IS_DAEMON || Date.now() - _peerHeardAt > 20_000) return; // each one asks every 10 s
  const from = Date.now();
  while (_peerCalls || Date.now() - Math.max(from, _peerHeardAt) < 700) await new Promise((r) => setTimeout(r, 50));
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    // In HTTP-daemon mode this process is shared by every Claude Code session, and
    // launchd KeepAlive restarts it — which silently drops each client's tab ownership
    // mid-task. Name the signal so the cause of a restart is visible in the log
    // instead of appearing as a bare "Cleanup:" line.
    console.error(`[Safari MCP] Shutdown on ${sig} (ppid=${process.ppid}, uptime=${Math.round(process.uptime())}s)`);
    _signalled = true;
    _shutdown();
  });
}
process.on("exit", () => {
  if (_openedTabs.size > 0) {
    console.error(`[Safari MCP] Exit: ${_openedTabs.size} tab(s) this server opened may still be open`);
  }
});

// ========== EXTENSION FOCUS SAFETY ==========
// Before the extension proves its Safari profile, AppleScript is the only safe path:
// accepting whichever extension polls first can cross from Automation into Personal.
// Once profile verification succeeds, the extension is both profile-pinned and the only
// backend that still works when macOS temporarily denies Apple Events (-1743).
// The extension-only mode (extension-only.js) keeps to the extension in the same way.
const _preferAppleScript = !!process.env.SAFARI_PROFILE || safari.EXTENSION_ONLY;
let _profileExtensionVerified = !process.env.SAFARI_PROFILE;
// A same-version .appex replacement leaves Safari running the OLD service worker,
// which this server refuses by design (see EXTENSION_BRIDGE_PROTOCOL). The refusal is
// silent: workers keep POSTing /connect forever and every tool call fails as if there
// were no extension. Count distinct never-verified workers so
// the operator is told the one thing that fixes it instead of debugging the bridge.
const _unverifiedWorkerIds = new Set();
let _staleWorkerAdviceShown = false;
// Every worker that reaches /connect, with what it announced and what the profile probe
// answered it — the evidence the warning below and safari_doctor print (#109).
const _workerLedger = createWorkerLedger();
const _rejectedWorkerIdsLogged = new Set();
function _noteUnverifiedWorker(workerId) {
  if (!process.env.SAFARI_PROFILE || _profileExtensionVerified || !workerId) return;
  _unverifiedWorkerIds.add(workerId);
  if (_staleWorkerAdviceShown || _unverifiedWorkerIds.size < 3) return;
  _staleWorkerAdviceShown = true;
  // 20.9.26 (#109): the old text prescribed a sqlite write for a "poisoned" stored identity.
  // The real defect was in the extension — Safari decodes background.js in the system's
  // legacy encoding, so its canonicalizer could not see its own em dash and never stripped
  // "<profile> — <title>" (fixed in extension 2.10.24) — and nothing here said which
  // workers the counted ones were. Print the ledger instead of one theory.
  console.error(
    `[Safari MCP] ⚠️ ${_unverifiedWorkerIds.size} extension workers connected but none proved profile ` +
    `"${process.env.SAFARI_PROFILE}". Safari runs one worker per profile and each one tries this port. ` +
    `Run safari_doctor: it lists these workers plus what every profile's extension storage holds ` +
    `(identity, heartbeat, badge). A stored identity that still carries a window-title suffix under an ` +
    `extension older than 2.10.24 is the #109 defect — rebuild and reinstall the app. A worker rejected ` +
    `with 426 or 401 is one Safari kept from an older build — disable and re-enable the extension in ` +
    `that profile, or relaunch Safari. Workers seen so far:\n  ` +
    summarizeWorkerLedger(_workerLedger, { activeWorkerId: _activeHttpWorkerId }).join("\n  ")
  );
}

// One line per distinct verdict per worker: "match", "wrong:<window name>", "notfound"
// or "error:<message>". Repeats of the same verdict only refresh the ledger timestamp.
function _logProfileVerdict(workerId, verdict) {
  if (!ledgerNoteVerdict(_workerLedger, workerId, verdict)) return;
  console.error(`[Safari MCP] Profile probe from worker ${workerId.slice(0, 8)} for "${process.env.SAFARI_PROFILE}": ${verdict}`);
}

// What the extension stored in every Safari profile: its identity, its last heartbeat and the switch in its popup.
async function _storedExtensionStatuses() {
  if (safari.EXTENSION_ONLY) return []; // macOS may ask before a program reads another program's data
  const { promisify: pfy } = await import("node:util");
  const { readdir } = await import("node:fs/promises");
  const execFileAsync = pfy(execFile);
  return readProfileIdentities({
    home: homedir(),
    readdir,
    runSqlite: async (db) => (await execFileAsync("sqlite3", ["-readonly", db,
      "SELECT key, value FROM extension_storage WHERE key IN ('mcpVerifiedProfile','_heartbeat','mcpStatus')"],
      { timeout: 2000 })).stdout,
  });
}

// ========== SETUP (setup.js) ==========
// How this server stands with the extension, for safari_setup, safari_doctor and a second server.
function _connectionSigns() {
  return connectionSigns({
    ledger: _workerLedger, keyless: _setup.keyless, profile: process.env.SAFARI_PROFILE || "", activeWorkerId: _activeHttpWorkerId,
  });
}
// Whether Safari lets the extension work on websites. Only the extension can tell, and it does when it gets a
// command (background.js, _requireSites): false is that answer. One that sleeps or is busy has said nothing.
// What runs was let through, and behind calls that hang the question would wait, with the report about them.
async function _worksOnSites() {
  if (_line.runsOf(_activeHttpWorkerId, Date.now()).length) return true;
  return sendToExtension("list_tabs", { sessionId: `${SESSION_ID}:${currentSessionId()}` }, GLANCE_MS)
    .then(() => true, (error) => (error.code === "SITE_ACCESS" ? false : undefined));
}
const _setup = createSetup({
  profile: process.env.SAFARI_PROFILE || "",
  key: () => BRIDGE_TOKEN, version: () => _pkgVersion, session: currentSessionId, locked: safari.isScreenLocked,
  wake: (reason) => _wakeWorker(reason),
  async connection() {
    if (_isExtensionHost) {
      const connected = _extensionConnected && _profileExtensionVerified;
      return { connected, sites: connected ? await _worksOnSites() : undefined, signs: _connectionSigns() };
    }
    const host = await askHost({ port: HTTP_PORT, token: PROXY_TOKEN, profile: process.env.SAFARI_PROFILE || "" });
    // The agent's next call may follow at once, and _checkPrimaryExtension asked up to ten seconds ago.
    if (host.connected) _primaryHasExtension = _extensionConnected = _profileExtensionVerified = true;
    return host;
  },
});

// What safari_doctor appends about the bridge: this host's role, the lease holder, the
// workers seen, and what each profile's extension storage holds (read-only sqlite).
async function _extensionBridgeReport() {
  const lines = ["", "🔌 Extension bridge"];
  const profile = process.env.SAFARI_PROFILE || "";
  if (!_isExtensionHost) {
    lines.push(`   this process is not the extension host (another safari-mcp owns port ${HTTP_PORT}); ask it, or run safari_doctor through the daemon`);
    return lines;
  }
  const pollAge = _extensionLastPollTime ? `${Math.max(0, Math.round((Date.now() - _extensionLastPollTime) / 1000))}s ago` : "never";
  if (_extensionConnected && (!profile || _profileExtensionVerified)) {
    lines.push(`   ${profile ? `profile "${profile}" verified` : "connected"} — worker ${_activeHttpWorkerId.slice(0, 8)}, last poll ${pollAge}${_extensionAsleep() ? " (asleep until the next command)" : ""}`);
  } else {
    lines.push(`   ❌ ${profile ? `no worker has proved profile "${profile}"` : "no worker connected"} — last poll ${pollAge}${_unverifiedWorkerIds.size ? `, ${_unverifiedWorkerIds.size} other worker(s) tried` : ""}`);
  }
  lines.push(..._wakeReport().map((l) => `   • ${l}`));
  const seen = summarizeWorkerLedger(_workerLedger, { activeWorkerId: _activeHttpWorkerId });
  lines.push(...(seen.length ? seen : ["no worker has reached /connect since this host started"]).map((l) => `   • ${l}`));
  // What each profile's extension stored says something only to a host with a profile, and macOS
  // may ask the person before a program reads another program's data.
  if (!profile) return lines;
  let identities = [];
  let storageError = null;
  try {
    identities = await _storedExtensionStatuses();
  } catch (e) { storageError = e; }
  lines.push(...describeProfileIdentities(identities, { profile, error: storageError }).map((l) => `   ◦ ${l}`));
  return lines;
}

// A named profile is driven only by its verified WebExtension worker. The worker
// can create a background window through browser.windows.create() when the last
// profile window was closed, so no AppleScript/UI-scripting recovery is needed.
//
// Waits for that worker: true once it is here, false when the time is over. It is woken at once, the
// wait ends the moment it is back, and a pause ends it with the reply every call gets then. So does the
// caller, by taking its call back.
async function _waitForVerifiedProfileExtension(timeoutMs, type = "") {
  // Someone who never connected the extension should hear the next step now, not in half a minute.
  if (safari.EXTENSION_ONLY && !_setup.known()) return false;
  const until = Date.now() + Math.min(timeoutMs, MAX_WAIT_MS);
  const signal = sessionCtx.getStore()?.signal; // read here: whoever looks again may be another call
  return new Promise((resolve, reject) => {
    let timer = null;
    const end = (settle, value) => {
      clearTimeout(timer);
      _extensionWaiters.delete(look);
      settle(value);
    };
    const look = () => {
      clearTimeout(timer);
      if (_extensionConnected && _profileExtensionVerified) return end(resolve, true);
      const left = until - Date.now();
      if (left <= 0) return end(resolve, false);
      if (signal?.aborted) return end(reject, lineError(takenBackAnswer()));
      try { _endIfPaused(type); } catch (paused) { return end(reject, paused); }
      _wakeWorker("a call waits");
      timer = setTimeout(look, Math.min(left, LINE_TICK_MS));
    };
    _extensionWaiters.add(look);
    look();
    // Another process has the extension: it is asked now, and every second as long as a call waits.
    if (!_isExtensionHost && _extensionWaiters.size === 1) _checkPrimaryExtension();
  });
}

// The calls that wait for the extension, in the order they came. That is also the order in which they
// get into the line once it is back.
const _extensionWaiters = new Set();
function _extensionIsBack() {
  for (const look of [..._extensionWaiters]) look();
}

/**
 * The wait of a call that has no command in the line yet. When the extension does not come, or the
 * person pauses the agents, the call ends here: nothing was sent, so nothing ran.
 */
async function _untilExtensionIsBack(type, call) {
  if (_extensionConnected && _profileExtensionVerified) return;
  const before = call.waited || 0;
  const from = Date.now();
  try {
    if (await _waitForVerifiedProfileExtension(WAKE_WAIT_MS - before, type)) return;
    throw lineError(noAnswer({ type, dispatched: false, waited: before + Date.now() - from, pollAgo: _pollAgo() }));
  } catch (error) {
    console.error(`[Safari MCP] ${failureLine({ type, code: error.code, waitedMs: before + Date.now() - from, ranMs: null })}`);
    throw error;
  } finally {
    call.waited = before + Date.now() - from;
  }
}

// Without a profile AppleScript can do most of the work, so a call waits only while a wake is under
// way that may still bring the extension, and never longer than 8 seconds (wake.js).
async function _waitForExtensionToWake(type) {
  _wakeWorker(type);
  while (_waker.busy() && !_extensionConnected) await new Promise((resolve) => setTimeout(resolve, 100));
}

// ========== EXTENSION BRIDGE (WebSocket + HTTP polling) ==========
function _bridgePort(name, fallback) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback;
}
const HTTP_PORT = _bridgePort("SAFARI_MCP_BRIDGE_PORT", 9224);
const WS_PORT = _bridgePort("SAFARI_MCP_BRIDGE_WS_PORT", HTTP_PORT - 1);
// A manifest version is not enough to distinguish two development builds: Safari can
// keep an older service worker alive after a same-version appex is replaced. Require a
// code-capability marker before a worker may enter profile verification, so a stale
// worker can never displace the currently installed worker or consume its commands.
const EXTENSION_BRIDGE_PROTOCOL = "popup-opener-lease-v2";
function _isExtensionSchemeOrigin(origin) {
  const value = String(origin || "");
  return value.startsWith("safari-web-extension://") ||
    value.startsWith("moz-extension://") ||
    value.startsWith("chrome-extension://");
}
// Bearer receipts cross this socket, so an extension scheme is not enough: another
// installed extension could claim the connection. WebSocket transport is disabled
// until exact trusted origins are explicitly allowlisted. Safari uses HTTP polling.
const _allowedWebSocketOrigins = new Set(
  String(process.env.SAFARI_MCP_WS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => _isExtensionSchemeOrigin(origin))
);
function _isAllowedWebSocketOrigin(origin) {
  return _allowedWebSocketOrigins.has(String(origin || ""));
}
// A WebSocket client signs in the way the extension's HTTP requests do: GET /challenge on the
// bridge port, then the subprotocol "safari-mcp-proof.<nonce>.<workerId>.<proof>", where the
// proof is made for this port, GET and the path it connects to. The raw token, in an
// X-Safari-MCP-Token header or as the subprotocol "safari-mcp-token.<token>", went to
// whatever held the port; it is taken only while SAFARI_MCP_BRIDGE_LEGACY_TOKEN still
// allows the raw token on the HTTP bridge.
const _WS_PROOF_PREFIX = "safari-mcp-proof.";
const _WS_TOKEN_PREFIX = "safari-mcp-token.";
function _webSocketSignature(protocol) {
  if (!protocol.startsWith(_WS_PROOF_PREFIX)) return null;
  const [nonce, workerId, proof, extra] = protocol.slice(_WS_PROOF_PREFIX.length).split(".");
  if (extra !== undefined || !/^[A-Za-z0-9-]{1,64}$/.test(workerId || "")) return null;
  return { nonce, workerId, proof };
}
function _webSocketClientAuthentic(req) {
  const offered = String(req?.headers?.["sec-websocket-protocol"] || "").split(",").map((p) => p.trim());
  const path = String(req?.url || "/").split("?")[0];
  for (const protocol of offered) {
    const signed = _webSocketSignature(protocol);
    if (signed && verifyRequest(_bridgeChallenges, BRIDGE_TOKEN, { ...signed, port: WS_PORT, method: "GET", path })) return true;
  }
  if (!_ACCEPT_LEGACY_BRIDGE_TOKEN) return false;
  if (_bridgeTokenMatches(req?.headers?.["x-safari-mcp-token"])) return true;
  return offered.some((p) => p.startsWith(_WS_TOKEN_PREFIX) && _bridgeTokenMatches(p.slice(_WS_TOKEN_PREFIX.length)));
}
let _extensionWs = null;
let _extensionConnected = false;
let _activeHttpWorkerId = "";
// The build the lease holder announced on /connect ("" for a context from an older app).
let _activeHttpWorkerBuild = "";
// Which extension origin the lease holder's requests came from (a short hash), for the log.
let _activeHttpWorkerOrigin = "";
// The identity of the running Safari process, sent on every authenticated bridge response so
// the extension can name its browser session the same way from every worker instance (#143).
const _safariSessionHint = safariSessionHint;

// Safari keeps the extension context of every app generation it ever loaded alive (measured
// 13.10.26: its process had resources of a dozen builds mapped, the deleted ones included), and
// each wakes every minute and verifies. The ones from before the isolated envelopes announce no
// build, so while a current one has verified recently they may not take the lease, and a current
// one takes it from them at once (see worker-upgrade.js).
let _currentBuildWorkerSeenAt = 0;
function _noteCurrentBuildWorker(build) {
  if (build) _currentBuildWorkerSeenAt = Date.now();
}
function _currentBuildWorkerSeenRecently(now = Date.now()) {
  return _holderSleeps() || (_currentBuildWorkerSeenAt > 0 && now - _currentBuildWorkerSeenAt <= LEASE_BUILD_PREFERENCE_MS);
}
// The extension this server wakes when a command comes is silent in between: silence says nothing
// about it, and only a wake that brings nobody does (wake.js).
function _holderSleeps() {
  return !!_activeHttpWorkerId && _waker.sleeps(_activeHttpWorkerId);
}
// Current contexts can be several as well, each with tab ids of its own: a receipt resolves only in
// the context that minted it (see worker-upgrade.js). The first current context to lead is the home
// context, and no instance of another origin leads while the home context is alive.
let _homeOrigin = "";
let _homeOriginSeenAt = 0;
let _homeCan = false; // whether that context says what it can do, as every extension from 2.11 on does
function _homeContextAlive(now = Date.now()) {
  if (!_homeOrigin || _waker.overdue()) return false;
  return _holderSleeps() || now - _homeOriginSeenAt <= HOME_CONTEXT_ALIVE_MS;
}
function _noteHomeContext(build, origin) {
  if (build && origin && origin === _homeOrigin) _homeOriginSeenAt = Date.now();
}
function _pinHomeContext(build, origin, can = false) {
  if (!build || !origin || origin === "none") return;
  if (origin !== _homeOrigin) console.error(`[Safari MCP] home context: ${_homeOrigin || "none"} -> ${origin}`);
  _homeOrigin = origin;
  _homeCan = can;
  _homeOriginSeenAt = Date.now();
}
const _contextRefusedLoggedAt = new Map();
function _logContextRefused(workerId, origin) {
  const now = Date.now();
  if (now - (_contextRefusedLoggedAt.get(origin) || 0) < 5 * 60_000) return;
  if (_contextRefusedLoggedAt.size >= 64) _contextRefusedLoggedAt.clear();
  _contextRefusedLoggedAt.set(origin, now);
  console.error(`[Safari MCP] lease: worker ${workerId.slice(0, 8)} of context ${origin} waits, context ${_homeOrigin} leads`);
}
function _extensionOriginId(origin) {
  return typeof origin === "string" && origin ? createHash("sha256").update(origin).digest("hex").slice(0, 6) : "none";
}
function _logLeaseChange(fromWorkerId, toWorkerId, toBuild, toOrigin) {
  const from = fromWorkerId ? `${fromWorkerId.slice(0, 8)} (${_activeHttpWorkerBuild || "no build"}, origin ${_activeHttpWorkerOrigin || "?"})` : "nobody";
  console.error(`[Safari MCP] lease: ${from} -> ${toWorkerId.slice(0, 8)} (${toBuild || "no build"}, origin ${toOrigin || "?"})`);
}

// When no current context is around, a lease holder that announced no build is reloaded
// instead, once (see worker-upgrade.js). SAFARI_MCP_NO_AUTO_UPGRADE=1 turns this off.
const _staleWorkerPolicy = createStaleWorkerPolicy();
let _staleReloadInFlight = false;
async function _reloadStaleWorker(workerId) {
  if (process.env.SAFARI_MCP_NO_AUTO_UPGRADE === "1" || _staleReloadInFlight) return;
  if (workerId !== _activeHttpWorkerId || _activeHttpWorkerBuild) return;
  // A current context is about to replace this one, and reloading restarts the same old one.
  if (_currentBuildWorkerSeenRecently()) return;
  // Asked on every poll of the lease holder until it has been reloaded: a command in flight or a
  // reload a moment ago only delays it, so a context that verified at a busy moment cannot stay
  // the lease holder for good.
  const verdict = _staleWorkerPolicy.check({
    build: _activeHttpWorkerBuild,
    active: true,
    busy: _pendingRequests.size > 0,
  });
  if (!verdict.reload) return;
  _staleReloadInFlight = true;
  _staleWorkerPolicy.commit();
  console.error(`[Safari MCP] worker ${workerId.slice(0, 8)} announced no extension build (a context Safari kept from an older app); reloading it`);
  // The reload needs the same handoff as safari_reload_extension (see /proxy-command): it is
  // what lets the replacement worker take the lease from this one.
  let handoff = null;
  try {
    handoff = _prepareReloadHttpWorkerHandoff();
    await sendToExtension("reload_extension", { reloadHandoff: handoff.token }, 30000);
  } catch (error) {
    if (handoff) _cancelReloadHttpWorkerHandoff(handoff);
    console.error(`[Safari MCP] reloading worker ${workerId.slice(0, 8)} failed: ${error.message}`);
  } finally {
    _staleReloadInFlight = false;
  }
}
const _connectingHttpWorkers = new Map();
const _HTTP_WORKER_TTL_MS = 60 * 1000;
const _HTTP_RELOAD_HANDOFF_TTL_MS = 30 * 1000;
const _HTTP_WORKER_SUCCESSOR_GRACE_MS = 20 * 1000;
const _HTTP_WORKER_DISCONNECT_MS = 30 * 1000;
// Safari parks an idle profile worker every ~30s and its 1-minute alarm wakes it. Declaring
// it gone in between bought nothing (a profile has no fallback) and cost a full
// re-verification per minute — 61 flaps in two hours. Wait one alarm cycle plus margin.
const _HTTP_WORKER_PARK_GRACE_MS = 75 * 1000;
let _extensionLastPollTime = 0;
let _extensionLastHeartbeat = 0;
let _reloadHttpWorkerHandoff = null;

function _httpWorkerId(req) {
  const value = req.headers["x-safari-mcp-worker"];
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : "";
}

function _reloadHandoffToken(req) {
  const value = req.headers["x-safari-mcp-reload-handoff"];
  return typeof value === "string" && /^[A-Za-z0-9_-]{24,}$/.test(value) ? value : "";
}

function _rememberConnectingHttpWorker(workerId, reloadHandoffToken = "", build = "", origin = "", can = false) {
  const now = Date.now();
  for (const [id, record] of _connectingHttpWorkers) {
    if (now - record.connectedAt > _HTTP_WORKER_TTL_MS) _connectingHttpWorkers.delete(id);
  }
  _connectingHttpWorkers.set(workerId, { connectedAt: now, reloadHandoffToken, build, origin, can });
}

function _connectingHttpWorker(workerId) {
  const record = _connectingHttpWorkers.get(workerId);
  return record && typeof record.connectedAt === "number" && Date.now() - record.connectedAt <= _HTTP_WORKER_TTL_MS
    ? record
    : null;
}

function _prepareReloadHttpWorkerHandoff() {
  const now = Date.now();
  if (!_activeHttpWorkerId) {
    throw new Error("Extension reload requires an active HTTP worker");
  }
  // A prepared handoff is attached by object identity to one pending reload command.
  // Preserve it beyond the successor TTL only while that exact command is pending;
  // otherwise an ACK lost after arming (or a failed runtime.reload) would block all
  // future reloads forever on the still-healthy original worker.
  if (_reloadHttpWorkerHandoff) {
    const handoff = _reloadHttpWorkerHandoff;
    const isPending = [..._pendingRequests.values()].some(
      (pending) => pending.reloadHandoff === handoff
    );
    if (handoff.expiresAt < now && !isPending) {
      _reloadHttpWorkerHandoff = null;
    } else {
      throw new Error("Extension reload is already in progress");
    }
  }
  const handoff = {
    fromWorkerId: _activeHttpWorkerId,
    token: randomBytes(18).toString("base64url"),
    armed: false,
    expiresAt: now + _HTTP_RELOAD_HANDOFF_TTL_MS,
  };
  _reloadHttpWorkerHandoff = handoff;
  return handoff;
}

// Two secrets compared in constant time (as digests: equal length, and no throw on odd input).
function _sameSecret(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected) return false;
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function _armReloadHttpWorkerHandoff(handoff) {
  if (_reloadHttpWorkerHandoff !== handoff) return false;
  handoff.armed = true;
  handoff.expiresAt = Date.now() + _HTTP_RELOAD_HANDOFF_TTL_MS;
  return true;
}

function _cancelReloadHttpWorkerHandoff(handoff) {
  if (_reloadHttpWorkerHandoff === handoff) _reloadHttpWorkerHandoff = null;
}

function _reloadAwaitsDelivery(handoff) {
  return [..._pendingRequests.values()].some(
    (pending) => pending.reloadHandoff === handoff && !pending.dispatchedWorkerId
  );
}

// A new worker won the lease. A reload its predecessor never received moves with the
// lease — that worker is the one that will run it; any other prepared handoff is void.
function _adoptReloadHandoff(workerId) {
  const handoff = _reloadHttpWorkerHandoff;
  if (handoff && !handoff.armed && _reloadAwaitsDelivery(handoff)) handoff.fromWorkerId = workerId;
  else _reloadHttpWorkerHandoff = null;
}

function _activeHttpWorkerIsFresh(now = Date.now()) {
  const lastActivity = Math.max(_extensionLastPollTime, _extensionLastHeartbeat);
  return !!_activeHttpWorkerId && _extensionConnected && lastActivity > 0 && now - lastActivity <= _HTTP_WORKER_SUCCESSOR_GRACE_MS;
}

function _activeHttpWorkerHasDispatchedRequest() {
  return !!_activeHttpWorkerId && [..._pendingRequests.values()].some(
    (pending) => pending.dispatchedWorkerId === _activeHttpWorkerId
  );
}

function _mayReplaceActiveHttpWorker(workerId, presentedToken, now = Date.now(), build = "", origin = "", can = false) {
  if (workerId === _activeHttpWorkerId) return true;
  const preference = leaseBuildVerdict({
    candidateBuild: build,
    holderBuild: _activeHttpWorkerBuild,
    hasHolder: !!_activeHttpWorkerId,
    currentSeenRecently: _currentBuildWorkerSeenRecently(now),
    candidateOrigin: origin,
    homeOrigin: _homeOrigin,
    homeAlive: _homeContextAlive(now),
    candidateCan: can,
    homeCan: _homeCan,
  });
  if (preference === "deny") return false;
  if (!_activeHttpWorkerId) return true;
  // No successor capability may bypass a mutation already delivered to the
  // active worker. A reload result removes its pending fence before arming the
  // exact handoff, so the intended reload path remains available.
  if (_activeHttpWorkerHasDispatchedRequest()) return false;
  const handoff = _reloadHttpWorkerHandoff;
  if (handoff) {
    // While the old worker is preparing a reload, no unrelated worker may use a
    // momentary poll/heartbeat gap to clear the handoff before /result arms it.
    // A reload nobody has received is not being prepared, though: a parked worker can
    // never take it, and pinning its lease deadlocked the reload until it timed out
    // (15.9.26). Then only the ordinary freshness rule applies, and the successor
    // inherits the reload (_adoptReloadHandoff).
    if (!handoff.armed) {
      if (!_reloadAwaitsDelivery(handoff)) return false;
      return !_activeHttpWorkerIsFresh(now);
    }
    if (handoff.expiresAt >= now) {
      return handoff.fromWorkerId === _activeHttpWorkerId && _sameSecret(presentedToken, handoff.token);
    }
    // An armed successor token is one-shot and short-lived. Once it expires, return
    // to the ordinary healthy-worker lease instead of leaving a permanent blockade.
    if (_reloadHttpWorkerHandoff === handoff) _reloadHttpWorkerHandoff = null;
  }
  return preference === "take" || !_activeHttpWorkerIsFresh(now);
}

function _requireActiveHttpWorker(req, res) {
  const workerId = _httpWorkerId(req);
  if (!workerId) {
    res.writeHead(401);
    res.end("Worker authentication required");
    return "";
  }
  if (!_activeHttpWorkerId) {
    res.writeHead(409);
    res.end("Worker reconnect required");
    return "";
  }
  if (workerId !== _activeHttpWorkerId) {
    // A previous Safari service worker can survive an extension reload. It must stop
    // polling rather than consuming commands whose receipt state belongs to the newly
    // verified worker.
    res.writeHead(423);
    res.end("Worker superseded");
    return "";
  }
  return workerId;
}
// Monotonic proof that a worker completed a NEW verified connection.  A boolean is
// insufficient for reload_extension: the old worker can still be marked connected
// when its command response arrives, so callers used to return before the replacement
// worker existed.
let _extensionConnectionGeneration = 0;

async function _waitForExtensionGeneration(previousGeneration, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      _extensionConnectionGeneration > previousGeneration &&
      _extensionConnected &&
      (!_preferAppleScript || _profileExtensionVerified)
    ) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

// Pending requests: command sent to extension, waiting for result
const _pendingRequests = new Map();

// Command queue: commands waiting to be picked up by HTTP-polling extension
const _commandQueue = [];

// ========== THE LINE (lane.js) ==========
// Who goes next, how long a call waits and what it is told when no answer comes is decided in
// lane.js. This part keeps the queue and the clock, and does what was decided.
const _line = createLine();

/** How long ago the extension asked for work: null when it never did, undefined when only the primary knows. */
function _pollAgo(now = Date.now()) {
  if (!_isExtensionHost) return undefined;
  return _extensionLastPollTime ? now - _extensionLastPollTime : null;
}

// How many commands run side by side, in an extension that can do that. SAFARI_MCP_LANES=1 is one after the other.
const _LANES = Math.min(Math.max(Math.trunc(Number(process.env.SAFARI_MCP_LANES || MAX_LANES)) || 1, 1), MAX_LANES);

/** Side by side they heat the Mac faster: close to the limit of the thermal gate they go one by one. */
function _commandsAtOnce() {
  return _THERMAL_FILE && _chipTemp() >= _THERMAL_MAX - 5 ? 1 : _LANES;
}

/** The commands a worker names in its heartbeat, or null when it names none: it is on whatever it has. */
function _namedInBeat(body) {
  try {
    const { running } = JSON.parse(body);
    return Array.isArray(running) ? running.map(String) : null;
  } catch {
    return null;
  }
}

function _dequeueHttpCommand(workerId) {
  _heedThePause();
  _dropTakenBack();
  const now = Date.now();
  // A worker that answered its reload is on its way out, and what it took now would go with it.
  if (_reloadHttpWorkerHandoff?.armed && _reloadHttpWorkerHandoff.expiresAt >= now) return null;
  // Never deliver an orphaned or already-claimed mutation out of band.
  for (let i = _commandQueue.length - 1; i >= 0; i--) {
    const pending = _pendingRequests.get(_commandQueue[i].id);
    if (!pending || pending.dispatchedWorkerId) _commandQueue.splice(i, 1);
  }
  const command = _line.take(_commandQueue, workerId, {
    now, atOnce: _commandsAtOnce(), nameOf: ({ id }) => _pendingRequests.get(id).as, held: (one) => Boolean(_itsWait(one)),
  });
  if (!command) return null;
  _startRun(_pendingRequests.get(command.id), workerId, now);
  // The pointer on the page carries the name of the agent it belongs to, and the popover tells the tab in front from
  // another one of the same site by the name that the status has for its page.
  const agent = _line.isNamed(workerId) ? _agentName(command.payload.sessionId) : "";
  return agent ? { ...command, agent, job: _control.jobOf(command.payload.sessionId, command.payload.receipt) } : command;
}

/** A worker has the command now. Until here it waited, from here on it runs, on a clock of its own. */
function _startRun(pending, workerId, now) {
  pending.dispatchedWorkerId = workerId;
  pending.startedAt = now;
  pending.call.waited = now - pending.since;
  // A heavy DOM (facebook.com, business.facebook.com) can take well past 30s for a single
  // read_page/snapshot. Rather than raise every timeout — which would make a genuinely stuck
  // worker hang for just as long — let the extension's mid-command heartbeat re-arm this
  // deadline. No heartbeat, no extension: it still fails fast. hardDeadline is the ceiling, so
  // a worker that beats forever cannot hang us.
  pending.hardDeadline = now + Math.max(pending.timeoutMs * 4, 180000);
  pending.timer = pending.armTimer();
}

/** Ends a command without an answer from the page: its caller gets the error. */
function _failCommand(id, error) {
  const pending = _pendingRequests.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  _pendingRequests.delete(id);
  if (pending.startedAt && _OPENS_A_TAB.has(pending.command?.type)) _expectNobodysTab(id, pending.session);
  // Out of the queue as well, or the extension could take a click long after its caller gave up.
  const at = _commandQueue.findIndex((command) => command.id === id);
  if (at >= 0) _commandQueue.splice(at, 1);
  if (pending.reloadHandoff) _cancelReloadHttpWorkerHandoff(pending.reloadHandoff);
  pending.reject(error);
}

// A tab can open after its caller gave up. Only the late answer says which one it is, and nobody would ever close it.
const _OPENS_A_TAB = new Set(["new_tab", "click_open_popup"]);
const _nobodysTabs = new Map(); // the id of the command -> the session it was for
function _expectNobodysTab(id, session) {
  _nobodysTabs.set(id, session);
  setTimeout(() => _nobodysTabs.delete(id), 600_000).unref?.(); // the extension ends every command within six minutes
}

/** A late answer, which nobody waits for any more. True when it was about such a tab, which is then closed. */
function _closeNobodysTab({ id, result }) {
  if (!_nobodysTabs.has(id)) return false;
  const sessionId = _nobodysTabs.get(id);
  const receipt = _receiptToken(result?.receipt);
  // The agent may have found it in the list of tabs, and work in it.
  if (!receipt || _control.inUse(receipt)) return _nobodysTabs.delete(id);
  // It stays on the list until it is closed: this process does not end before that (_shutdown).
  void _closeTrackedTab({ receipt, sessionId, agentGone: true })
    .then((outcome) => console.error(`[Safari MCP] A tab opened after its call had ended: ${outcome === "closed" ? "closed it again" : `not closed (${outcome})`}`))
    .finally(() => _nobodysTabs.delete(id));
  return true;
}

/** Takes the commands that no worker has yet out of the line. They never run, and `error()` is what their callers get. */
function _dropQueuedCommands(matches, error) {
  for (const { id, type } of [..._commandQueue]) if (matches(type)) _failCommand(id, error());
}

/** For a command that a worker had: the worker is gone, or this server ends before the answer comes. */
const _lostError = ({ as, reads, startedAt }) =>
  lineError(noAnswer({ type: as, reads, dispatched: true, gone: true, waited: Date.now() - startedAt }), true);

/** The worker is gone, and with it whatever it had in its hands. */
function _loseRunningCommands() {
  for (const [id, pending] of [..._pendingRequests]) if (pending.startedAt) _failCommand(id, _lostError(pending));
  _line.clear();
}

/**
 * The app of this server has quit. What its agents still wait for ends now, or the closes of their pages would wait for it too.
 * Commands of other servers go on, and so does the close of a page that has no agent.
 */
function _endOwnCommands() {
  for (const [id, pending] of [..._pendingRequests]) {
    if (!pending.session.startsWith(`${SESSION_ID}:`) || pending.command.payload.agentGone) continue;
    _line.abandon(id);
    _failCommand(id, pending.startedAt ? _lostError(pending) : lineError(endingAnswer()));
  }
}

/** For a call that waits before it has a command in the line: throws when the person paused the agents. */
function _endIfPaused(type) {
  if (!HARMLESS.has(type)) _control.whileWaiting();
}

/** For a call that is about to do something without the extension: throws when its caller took it back. */
function _endIfTakenBack() {
  if (sessionCtx.getStore()?.signal?.aborted) throw lineError(takenBackAnswer());
}

/** Waiting ends at once when the person pauses the agents. What runs already is not taken back. */
function _heedThePause() {
  const hold = _commandQueue.length ? _pauseHold() : null;
  if (hold) _dropQueuedCommands((type) => !HARMLESS.has(type), () => lineError(pausedAnswer(hold)));
}

/**
 * A call that its caller took back while it waited never begins. A person who presses Esc would otherwise see
 * the clicks of that agent land one after the other, seconds later. What a worker has runs to its end.
 */
function _dropTakenBack() {
  for (const { id } of [..._commandQueue]) if (_pendingRequests.get(id)?.signal?.aborted) _failCommand(id, lineError(takenBackAnswer()));
}

// Looks at the calls that wait: once a second, and only while any do. What ends a wait is its own time,
// a command that holds Safari for long, a pause, or its caller, and none of them has to bring an event.
let _lineTimer = null;
function _lookAtTheLine() {
  clearTimeout(_lineTimer);
  _heedThePause();
  _dropTakenBack();
  const now = Date.now();
  const atOnce = _commandsAtOnce();
  const waiting = _commandQueue.length;
  let next = LINE_TICK_MS;
  for (const command of [..._commandQueue]) {
    const pending = _pendingRequests.get(command.id);
    if (!pending) continue;
    const wait = _itsWait(command);
    const holder = wait ?? _line.inTheWay(command, _activeHttpWorkerId, { now, atOnce });
    // Its agent hears of both together, so a call that comes after its own wait is not told early that it is not done.
    const left = patience({ since: pending.since, budget: pending.budget, holder: wait ? null : holder, now });
    if (left > 0) {
      next = Math.min(next, left);
      continue;
    }
    _failCommand(command.id, lineError({ final: Boolean(wait), ...noAnswer({
      type: pending.as, session: pending.session, reads: pending.reads, dispatched: false, waited: now - pending.since,
      running: holder && {
        type: holder.as, session: holder.command.payload.sessionId || "", at: holder.at,
        sameTab: Boolean(command.payload.receipt) && command.payload.receipt === holder.command.payload.receipt,
      },
      waiting: wait ? 0 : waiting, lanes: _line.lanesOf(_activeHttpWorkerId), pollAgo: _pollAgo(now), now,
    }) }));
  }
  // Time alone lets some commands start: a stuck tab may be closed, a session is alone again.
  _wakeHttpPolls();
  if (_commandQueue.length) _lineTimer = setTimeout(_lookAtTheLine, next);
}

/** Lines for safari_doctor: how many calls wait, what holds Safari, and for how long. */
function _lineReport() {
  if (!_isExtensionHost) return [];
  const now = Date.now();
  return lineReport({
    waiting: _commandQueue.length + _extensionWaiters.size, runs: _line.runsOf(_activeHttpWorkerId, now),
    lanes: _line.lanesOf(_activeHttpWorkerId), pollAgo: _pollAgo(now), now,
  });
}

// ========== WEBSOCKET SERVER (for Chrome extensions / direct WebSocket) ==========
let wss;
try {
  wss = new WebSocketServer({
    host: "127.0.0.1",
    port: WS_PORT,
    // An allowed origin alone is not authority (any local process can claim one). A client
    // proves the bridge token too, with a signed subprotocol (_webSocketClientAuthentic).
    verifyClient: ({ origin, req }) => _isAllowedWebSocketOrigin(origin) && _webSocketClientAuthentic(req),
    handleProtocols: (protocols) => {
      for (const protocol of protocols) if (protocol.startsWith(_WS_PROOF_PREFIX)) return protocol;
      if (_ACCEPT_LEGACY_BRIDGE_TOKEN) for (const protocol of protocols) if (protocol.startsWith(_WS_TOKEN_PREFIX)) return protocol;
      return false;
    },
    // A reply is a page's text or a screenshot; the library's default allows 100 MB a message.
    maxPayload: 64 * 1024 * 1024,
  });
  wss.on("connection", (ws) => {
    _extensionWs = ws;
    _extensionConnected = true;
    _extensionConnectionGeneration += 1;
    console.error(`[Safari MCP] Extension connected via WebSocket`);
    _setupExtensionListener(ws);
    _extensionIsBack();
    ws.on("close", () => {
      _extensionConnected = false;
      _extensionWs = null;
      _drainOnDisconnect();
      console.error("[Safari MCP] Extension disconnected (WebSocket)");
    });
  });
  wss.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`[Safari MCP] WebSocket port ${WS_PORT} in use — WebSocket disabled`);
    }
  });
} catch {}

function _setupExtensionListener(ws) {
  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    _handleExtensionResponse(msg);
  });
}

// ========== THE PERSON'S SIDE (control.js) ==========
// What the agents are doing, a pause that stops them, and the one question only a person can answer. Everything
// is handed over as a function that looks when it is called: most of what it reads is further down.
const _extensionReady = () => _extensionConnected && (!_preferAppleScript || _profileExtensionVerified);
// An extension at work asks for its next command all the time, and says every 5 s that it is still at it. One that has
// been silent for longer than this sleeps until the next command wakes it, or it is gone.
const _EXTENSION_SILENT_MS = 8000;
function _extensionIsHere() {
  if (!_isExtensionHost) return _primaryHasExtension;
  if (_extensionWs) return true;
  return _extensionConnected && (_httpPollWaiters.size > 0 ||
    Date.now() - Math.max(_extensionLastPollTime, _extensionLastHeartbeat) < _EXTENSION_SILENT_MS);
}

const _control = createControl({
  log: (line) => console.error(`[Safari MCP] ${line}`),
  file: join(OWNERSHIP_DIR, "control.json"),
  port: HTTP_PORT, profile: process.env.SAFARI_PROFILE || "",
  token: BRIDGE_TOKEN, peerToken: PROXY_TOKEN, peerTokenMatches: _tokenMatches,
  idleMin: idleMinutes(process.env.SAFARI_MCP_TAB_IDLE_MIN),
  openedTabs: () => _openedTabs,
  newestReceipt: (receipt) => _receiptToken(receipt),
  originOf: (receipt) => _receiptOrigins.get(_receiptToken(receipt)) || "",
  activeReceipt: () => _getActiveReceipt(),
  sessionKey: () => _receiptSessionKey(),
  task: () => sessionCtx.getStore()?.task, // a command from a shell says it once for all of its steps
  safariSession: () => _safariSessionHint(),
  safariClosed: () => _safariSessionHint.closed(),
  storedStatuses: _storedExtensionStatuses,
  bridge: {
    isHost: () => _isExtensionHost,
    ready: _extensionReady,
    present: _extensionIsHere,
    generation: () => _extensionConnectionGeneration,
    refusedToken: () => [..._rejectedWorkerIdsLogged].some((key) => key.startsWith("token:")),
    pointer: () => _line.isNamed(_activeHttpWorkerId),
  },
  dropQueued: _dropQueuedCommands,
  closeTab: (tab) => _oneCloseAtATime(() => _closeTrackedTab(tab)),
  inFront: _isInFront,
  forgetTab: _untrackTab,
  send: (type, payload, timeoutMs) => sendToExtension(type, payload, timeoutMs, { goesOn: true }),
  endIfTakenBack: _endIfTakenBack, takenBack: _peerTookBack,
  wake: (why) => _wakeWorker(why),
  reconnect: () => _wakeWorker("the person asked"),
  notices: process.env.SAFARI_MCP_NOTICES !== "off",
  // In the background, without a window. An app from before the notices does not know the address: `open` then
  // fails, and nothing happens. Where macOS starts no program at all, Node throws, and from a timer that would end the server.
  openApp: () => { try { execFile("/usr/bin/open", ["-g", "safari-mcp-app:notices"], { timeout: 10_000 }, () => {}); } catch {} },
});
// Null, or { by, until } while the person has paused the agents. A wait for the extension ends early then.
function _pauseHold() {
  return _control.hold();
}
// Lines for safari_doctor.
function _pauseReport() {
  return _control.report();
}
// The name that goes beside a command to a worker which draws the pointer. "" when that agent gave none.
function _agentName(sessionId) {
  return _control.agentOf(sessionId);
}

// ========== HTTP POLLING SERVER (for Safari extensions — WebSocket blocked) ==========
const _contentWakePolls = new Set();
function _releaseContentWakePolls() {
  for (const finish of [..._contentWakePolls]) finish();
}

// Open GET /poll long-polls, each a check() that answers its request if it can. Woken when a
// command is queued or the active worker changes — the 5ms setInterval they replace kept both
// daemons at ~200 wake-ups a second while idle.
const _httpPollWaiters = new Set();
function _wakeHttpPolls() {
  for (const check of [..._httpPollWaiters]) check();
}

function _setContentWakeCors(req, res) {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  if (origin) res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "X-Safari-MCP-Wakeup");
  res.setHeader("Cache-Control", "no-store");
}

function _isAllowedContentWakeOrigin(origin) {
  if (!origin) return true;
  if (_isExtensionSchemeOrigin(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.origin === origin;
  } catch {
    return false;
  }
}

function _handleContentWakeRequest(req, res) {
  if (req.url !== "/content-wakeup") return false;

  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (!_isAllowedContentWakeOrigin(origin)) {
    res.writeHead(403);
    res.end("Forbidden origin");
    return true;
  }

  // Safari gives a content-script fetch the webpage's Origin. Permit only this
  // narrow, authority-free wake route before the extension-only CORS gate below.
  // The actual GET still needs the independent derived HMAC capability.
  if (req.method === "OPTIONS") {
    const requestedMethod = String(req.headers["access-control-request-method"] || "").toUpperCase();
    const requestedHeaders = String(req.headers["access-control-request-headers"] || "")
      .split(",")
      .map((header) => header.trim().toLowerCase())
      .filter(Boolean);
    if (requestedMethod !== "GET" ||
        requestedHeaders.length !== 1 ||
        requestedHeaders[0] !== "x-safari-mcp-wakeup") {
      res.writeHead(403);
      res.end("Forbidden preflight");
      return true;
    }
    _setContentWakeCors(req, res);
    res.writeHead(204);
    res.end();
    return true;
  }

  if (req.method !== "GET") {
    res.writeHead(405, { Allow: "GET, OPTIONS" });
    res.end("Method not allowed");
    return true;
  }

  _setContentWakeCors(req, res);
  if (!_contentWakeTokenMatches(req.headers["x-safari-mcp-wakeup"])) {
    res.writeHead(401);
    res.end("Unauthorized");
    return true;
  }

  if (_contentWakePolls.size >= 4) {
    res.writeHead(429, { "Retry-After": "1" });
    res.end("Too many wake polls");
    return true;
  }

  let settled = false;
  let timer = null;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    _contentWakePolls.delete(finish);
    if (!res.writableEnded) {
      res.writeHead(204);
      res.end();
    }
  };
  _contentWakePolls.add(finish);
  timer = setTimeout(finish, 8000);
  req.on("close", () => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    _contentWakePolls.delete(finish);
  });
  return true;
}

// Binds the extension bridge port; set once the bridge server exists (see PROXY MODE).
let _listenAsExtensionHost = null;

try {
  const httpServer = createServer((req, res) => {
    if (!_isLoopbackHost(req.headers.host, HTTP_PORT)) {
      res.writeHead(403);
      res.end("Forbidden: unexpected Host");
      return;
    }
    if (_handleContentWakeRequest(req, res)) return;

    // CORS headers — restricted to browser extension origin only.
    // Safari extensions use moz-extension:// or safari-web-extension:// origins.
    // "*" was a security risk: any webpage could POST to the localhost bridge and execute MCP commands.
    const origin = req.headers.origin || "";
    const isSafeOrigin = !origin || _isExtensionSchemeOrigin(origin);
    if (!isSafeOrigin) {
      // Block cross-origin requests from web pages
      res.writeHead(403);
      res.end("Forbidden: cross-origin request blocked");
      return;
    }
    // CORS names only an extension origin, never "*": a request without Origin is not a
    // browser's cross-origin request and needs no grant. Methods and headers are granted
    // on the preflight alone.
    if (origin) res.setHeader("Access-Control-Allow-Origin", origin);

    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Safari-MCP-Token, X-Safari-MCP-Worker, X-Safari-MCP-Reload-Handoff, X-Safari-MCP-Nonce, X-Safari-MCP-Proof");
      res.writeHead(204);
      res.end();
      return;
    }

    // The person's side: the popup, the app and the command line, each request signed (control.js).
    if (_control.routes(req, res)) return;

    // GET /challenge?c=<nonce> — opens the challenge-response handshake (bridge-challenge.js).
    // Answers with a host nonce and the host's own proof of the token; reveals nothing else.
    if (req.method === "GET" && req.url.split("?")[0] === CHALLENGE_PATH) {
      _setup.noteKeyless(_httpWorkerId(req));
      const clientNonce = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`).searchParams.get("c") || "";
      const challenge = issueChallenge(_bridgeChallenges, BRIDGE_TOKEN, clientNonce, HTTP_PORT);
      res.writeHead(challenge ? 200 : 400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(challenge || { error: "bad challenge" }));
      return;
    }

    // GET /bell — held open by a page of the extension until a command waits (wake.js).
    if (req.method === "GET" && req.url.split("?")[0] === BELL_PATH) {
      _bells.handle(req, res);
      return;
    }

    // GET /wake — the local page that wakes the extension where it holds no bell (wake-page.js).
    // Static text, no data.
    if (req.method === "GET" && req.url.split("?")[0] === WAKE_PAGE_PATH) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(WAKE_PAGE_HTML);
      return;
    }

    // GET /keepalive — a plain page for the keepalive tab (SAFARI_MCP_KEEPALIVE_TAB=1).
    // Any http(s) page of the profile hosts the content script, whose wake long-poll and
    // runtime pings are what keep Safari's MV3 worker from parking; this page exists so
    // there is always one, even after every owned tab was closed or Safari was relaunched.
    if (req.method === "GET" && req.url.split("?")[0].split("#")[0] === "/keepalive") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(KEEPALIVE_HTML);
      return;
    }

    // POST /pair — safari_setup or `safari-mcp pair` showed a one-time code; the extension's popup
    // trades it here for the bridge token, so a downloaded app needs none built in. Unlike the
    // routes below, a missing Origin is refused too: only an extension page may ask, and a
    // web page cannot send an extension origin. The token goes only into this response body.
    if (req.method === "POST" && req.url === "/pair") {
      if (!_isExtensionSchemeOrigin(origin)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      let body = "";
      let bodyTooLarge = false;
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        if (bodyTooLarge) return;
        body += chunk;
        if (body.length > 1024) { bodyTooLarge = true; res.writeHead(413); res.end(); req.destroy(); }
      });
      req.on("end", () => {
        if (bodyTooLarge) return;
        let code = "";
        try { code = String(JSON.parse(body)?.code ?? ""); } catch {}
        const verdict = consumePairingCode(code);
        const reply = pairingReply(verdict, BRIDGE_TOKEN);
        if (verdict === "ok") console.error("[Safari MCP] A Safari extension paired with this bridge.");
        res.writeHead(reply[0], { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(reply[1]));
      });
      return;
    }

    // Every Safari-extension HTTP endpoint is authenticated in addition to its
    // CORS check. Origin alone is not authority: another extension has its own
    // extension-scheme origin, and a local process can forge or omit Origin.
    const extensionBridgeEndpoint =
      (req.method === "GET" && req.url === "/poll") ||
      (req.method === "POST" && (
        req.url === "/result" ||
        req.url.startsWith("/connect") ||
        req.url === "/heartbeat" ||
        req.url === "/extension-verified" ||
        req.url === "/verify-profile"
      ));
    if (extensionBridgeEndpoint && !_bridgeRequestAuthentic(req, HTTP_PORT)) {
      // Silent until 20.9.26: a worker whose bundled token no longer matches this host's
      // retries forever and never shows up in the ledger. Name it once.
      const rejectedId = _httpWorkerId(req) || "(no worker id)";
      // Every worker's first request after a restart of this server carries a nonce that an
      // earlier process issued. The worker then takes a new challenge and signs again, so that
      // refusal is no fault: it used to be reported as a token mismatch, with advice to pair
      // again or relaunch Safari.
      const nonce = req.headers["x-safari-mcp-nonce"];
      const staleNonce = typeof nonce === "string" && !nonceIsCurrent(_bridgeChallenges, nonce);
      if (!staleNonce) _setup.noteKeyless(_httpWorkerId(req));
      const logKey = `${staleNonce ? "nonce" : "token"}:${rejectedId}`;
      if (!_rejectedWorkerIdsLogged.has(logKey)) {
        // The id is the caller's own header: a stream of new ones must not grow this set forever.
        if (_rejectedWorkerIdsLogged.size >= 200) _rejectedWorkerIdsLogged.clear();
        _rejectedWorkerIdsLogged.add(logKey);
        console.error(staleNonce
          ? `[Safari MCP] Extension worker ${rejectedId.slice(0, 8)} signed ${req.method} ${req.url.split("?")[0]} with a nonce ` +
            `this server did not issue (it restarted since) or that expired; the worker takes a new challenge.`
          : `[Safari MCP] ⚠️ Extension worker ${rejectedId.slice(0, 8)} rejected (401) on ${req.method} ${req.url.split("?")[0]}: ` +
            `its bridge token does not match ~/.safari-mcp-bridge-token as this host read it — a worker started ` +
            `before the app was rebuilt, two checkouts with different tokens, or a pairing older than the token file. ` +
            `Pair again (npx safari-mcp pair) or relaunch Safari (or reinstall the app).`
        );
      }
      res.writeHead(401);
      res.end("Unauthorized");
      return;
    }
    if (extensionBridgeEndpoint) {
      const sessionHint = _safariSessionHint();
      if (sessionHint) {
        _noteSafariProcess(sessionHint);
        res.setHeader("X-Safari-MCP-Browser-Epoch", sessionHint);
        res.setHeader("Access-Control-Expose-Headers", "X-Safari-MCP-Browser-Epoch");
      }
    }

    // GET /poll — extension asks for next command (long-poll, for as long as lane.js says)
    if (req.method === "GET" && req.url === "/poll") {
      _control.stampRevision(res);
      const pollingWorkerId = _requireActiveHttpWorker(req, res);
      if (!pollingWorkerId) return;
      // A profile-scoped server never releases queued commands until an extension has
      // proved it belongs to that profile. This keeps an old/wrong worker from draining
      // commands during reconnect races.
      if (process.env.SAFARI_PROFILE && !_profileExtensionVerified) {
        res.writeHead(409);
        res.end("Profile verification required");
        return;
      }
      if (!_extensionIsHere()) _control.extensionIsBack();
      _extensionLastPollTime = Date.now(); // Keep connection alive — critical for stale detection
      _noteHomeContext(_activeHttpWorkerBuild, _activeHttpWorkerOrigin);
      _waker.polled(pollingWorkerId);
      _reloadStaleWorker(pollingWorkerId);
      if (!_extensionConnected) {
        _extensionConnected = true;
        console.error("[Safari MCP] Extension reconnected via poll");
        _extensionIsBack();
      }
      _watchHttpWorker();
      const queuedCommand = _dequeueHttpCommand(pollingWorkerId);
      if (queuedCommand) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(queuedCommand));
      } else {
        // Long-poll: wait for a command; _wakeHttpPolls() runs check().
        const check = () => {
          // Dropped with no successor (the stale timer after the Mac slept, a wedged-worker
          // drop): the worker must reconnect, same as the gate above. A 423 here tells it a
          // replacement verified, so it went dormant for good while its own profile's pages
          // kept it alive (26.10.26: a profile lost its extension overnight).
          if (!_activeHttpWorkerId) {
            done();
            res.writeHead(409);
            res.end("Worker reconnect required");
            return;
          }
          if (pollingWorkerId !== _activeHttpWorkerId) {
            done();
            res.writeHead(423);
            res.end("Worker superseded");
            return;
          }
          const cmd = _dequeueHttpCommand(pollingWorkerId);
          if (cmd) {
            done();
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(cmd));
          }
        };
        const timer = setTimeout(() => {
          done();
          res.writeHead(204);
          res.end();
        }, _line.holdOf(pollingWorkerId));
        const done = () => {
          if (!_httpPollWaiters.delete(check)) return; // a request that got its answer closes as well
          clearTimeout(timer);
          if (pollingWorkerId === _activeHttpWorkerId) _extensionLastPollTime = Date.now(); // it listened until now
        };
        _httpPollWaiters.add(check);
        req.on("close", done); // client went away
      }
      return;
    }

    // POST /result — extension sends command result
    if (req.method === "POST" && req.url === "/result") {
      const respondingWorkerId = _requireActiveHttpWorker(req, res);
      if (!respondingWorkerId) return;
      let body = "";
      let bodyTooLarge = false; // 'end' can still fire after destroy() — never parse/respond then
      req.setEncoding("utf8");
      req.on("data", (chunk) => { if (bodyTooLarge || res.headersSent) return; body += chunk; if (body.length > MAX_BODY_SIZE) { bodyTooLarge = true; res.writeHead(413); res.end("Payload too large"); req.destroy(); _loseAnswer(body, respondingWorkerId); } });
      req.on("end", () => {
        if (bodyTooLarge) return;
        let accepted = false;
        try {
          const msg = JSON.parse(body);
          _line.end(msg.id); // also when its caller has given up: the page is free again
          accepted = _handleExtensionResponse(msg, respondingWorkerId);
          if (accepted) _waker.answered();
        } catch {}
        res.writeHead(accepted ? 200 : 409);
        res.end(accepted ? "ok" : "Result was not accepted");
        setImmediate(_wakeHttpPolls); // what waited for this one may go now, once a wait could send its next piece (long-wait.js)
      });
      return;
    }

    // POST /connect — extension announces it's alive
    if (req.method === "POST" && req.url.startsWith("/connect")) {
      const workerId = _httpWorkerId(req);
      if (!workerId) {
        res.writeHead(400);
        res.end("Worker identity required");
        return;
      }
      const connectUrl = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
      // Safari can retain old per-profile workers after a development build is replaced.
      // Those workers use the legacy visible-tab verifier. Fail them closed before the
      // server reveals a target profile, while current workers use the no-new-tab verifier.
      if (process.env.SAFARI_PROFILE && (
        connectUrl.searchParams.get("verifier") !== "existing-tab-v1" ||
        connectUrl.searchParams.get("protocol") !== EXTENSION_BRIDGE_PROTOCOL
      )) {
        // A 426 used to be silent: the worker Safari kept from an older build retried
        // forever and the host counted only the accepted workers (#109).
        const rejected = {
          verifier: String(connectUrl.searchParams.get("verifier") || "").slice(0, 40),
          protocol: String(connectUrl.searchParams.get("protocol") || "").slice(0, 40),
        };
        ledgerNoteConnect(_workerLedger, workerId, { rejected });
        if (!_rejectedWorkerIdsLogged.has(workerId)) {
          _rejectedWorkerIdsLogged.add(workerId);
          console.error(
            `[Safari MCP] ⚠️ Extension worker ${workerId.slice(0, 8)} rejected (426 upgrade_required): it announced ` +
            `verifier="${rejected.verifier}" protocol="${rejected.protocol}", this host requires existing-tab-v1 / ` +
            `${EXTENSION_BRIDGE_PROTOCOL}. Safari is still running a worker from an older build in one of its ` +
            `profiles — disable and re-enable the extension there, or relaunch Safari.`
          );
        }
        res.writeHead(426, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "upgrade_required" }));
        return;
      }
      // Only an accepted code generation may proceed to /verify-profile and
      // /extension-verified. Remembering rejected workers would let a stale process
      // skip the protocol gate by posting the second handshake step directly.
      const announcedBuild = String(connectUrl.searchParams.get("build") || "");
      const build = /^[A-Za-z0-9._-]{1,40}$/.test(announcedBuild) ? announcedBuild : "";
      const originId = _extensionOriginId(req.headers.origin);
      const says = connectUrl.searchParams.has("can");
      _rememberConnectingHttpWorker(workerId, _reloadHandoffToken(req), build, originId, says);
      ledgerNoteConnect(_workerLedger, workerId);
      _noteUnverifiedWorker(workerId);
      // When SAFARI_PROFILE is set, don't mark as connected until profile is verified.
      // A personal-profile extension connecting first would incorrectly set the flag.
      if (!process.env.SAFARI_PROFILE) {
        const reloadHandoffToken = _reloadHandoffToken(req);
        _noteCurrentBuildWorker(build);
        _noteHomeContext(build, originId);
        if (!_holderWasReplacedBy(workerId, originId) &&
            !_mayReplaceActiveHttpWorker(workerId, reloadHandoffToken, Date.now(), build, originId, says)) {
          if (build) _logContextRefused(workerId, originId);
          _connectingHttpWorkers.delete(workerId);
          res.writeHead(423, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "worker_lease_held" }));
          return;
        }
        const workerChanged = workerId !== _activeHttpWorkerId;
        if (workerChanged) _logLeaseChange(_activeHttpWorkerId, workerId, build, originId);
        _pinHomeContext(build, originId, says);
        _activeHttpWorkerId = workerId;
        _activeHttpWorkerBuild = build;
        _activeHttpWorkerOrigin = originId;
        _connectingHttpWorkers.delete(workerId);
        if (workerChanged) {
          _adoptReloadHandoff(workerId);
          _takeOver(workerId);
          _extensionConnectionGeneration += 1;
          _wakeHttpPolls(); // the superseded worker's open poll answers 423 now
        }
        if (!_extensionConnected) {
          _extensionConnected = true;
          console.error("[Safari MCP] Extension connected via HTTP polling");
          _extensionIsBack();
        }
        _scheduleKeepaliveTab();
        _setup.noteConnected(build);
      }
      if (!process.env.SAFARI_PROFILE) _extensionLastPollTime = Date.now();
      const wake = _waker.tell(workerId, connectUrl.searchParams.get("can"));
      _waker.connected(workerId, originId);
      _watchHttpWorker();
      // An extension from before the lanes offers nothing, and keeps getting one command at a time.
      const can = new Set(String(connectUrl.searchParams.get("can") || "").slice(0, 200).split(","));
      const lanes = can.has("lanes") ? _LANES : 1;
      const named = can.has("pointer") && process.env.SAFARI_MCP_POINTER !== "off";
      _line.offer(workerId, lanes, { leader: _activeHttpWorkerId, named, rings: wake === "bell" });
      res.writeHead(200, { "Content-Type": "application/json" });
      // `known` tells an extension that cannot prove its profile yet whether this server still waits for the first one.
      res.end(JSON.stringify({ status: "connected", profile: process.env.SAFARI_PROFILE || null, known: _setup.known(), lanes, wake }));
      return;
    }

    // POST /heartbeat — extension is alive and mid-command (its poll loop is blocked
    // by the running command, so /poll cannot be what proves liveness here).
    if (req.method === "POST" && req.url === "/heartbeat") {
      const heartbeatingWorkerId = _requireActiveHttpWorker(req, res);
      if (!heartbeatingWorkerId) return;
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { if (body.length < 4096) body += chunk; });
      req.on("end", () => {
        const named = _namedInBeat(body);
        _line.beat(heartbeatingWorkerId, named, Date.now());
        _extensionLastHeartbeat = Date.now();
        // Re-arm in-flight deadlines: the worker told us it is still on the command.
        // hardDeadline inside armTimer keeps this from extending indefinitely.
        let liveInFlight = false;
        for (const [id, pending] of _pendingRequests) {
          if (pending.dispatchedWorkerId !== heartbeatingWorkerId) continue;
          if (named && !named.includes(id)) continue; // side by side, one can be lost while another still runs
          if (!pending.armTimer || Date.now() >= pending.hardDeadline) continue;
          liveInFlight = true;
          clearTimeout(pending.timer);
          pending.timer = pending.armTimer();
        }
        // A beat proves liveness only while the worker is on a command we still wait for.
        // 7.9.26: a worker wedged inside one command (its handleCommand never settled) kept
        // beating every 5s for hours after that command's hard deadline had expired; each
        // beat refreshed the stale clock, so "HTTP poll timeout" never fired, no successor
        // could take the lease, and every tool call died with "Extension timeout". Once
        // nothing dispatched to this worker is in flight, its beats no longer count as polls.
        if (liveInFlight) _extensionLastPollTime = Date.now();
        res.writeHead(204);
        res.end();
      });
      return;
    }

    // POST /extension-verified — extension confirmed it's in the correct profile
    if (req.method === "POST" && req.url === "/extension-verified") {
      const workerId = _httpWorkerId(req);
      const connectingWorker = workerId ? _connectingHttpWorker(workerId) : null;
      if (!workerId || !connectingWorker) {
        res.writeHead(401);
        res.end("Unverified worker");
        return;
      }
      _noteCurrentBuildWorker(connectingWorker.build);
      _noteHomeContext(connectingWorker.build, connectingWorker.origin);
      if (!_holderWasReplacedBy(workerId, connectingWorker.origin) &&
          !_mayReplaceActiveHttpWorker(workerId, connectingWorker.reloadHandoffToken, Date.now(), connectingWorker.build || "", connectingWorker.origin || "", connectingWorker.can)) {
        if (connectingWorker.build) _logContextRefused(workerId, connectingWorker.origin);
        _connectingHttpWorkers.delete(workerId);
        res.writeHead(423, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "worker_lease_held" }));
        return;
      }
      const workerChanged = workerId !== _activeHttpWorkerId;
      if (workerChanged) _logLeaseChange(_activeHttpWorkerId, workerId, connectingWorker.build, connectingWorker.origin);
      _pinHomeContext(connectingWorker.build, connectingWorker.origin, connectingWorker.can);
      _activeHttpWorkerId = workerId;
      _activeHttpWorkerBuild = connectingWorker.build || "";
      _activeHttpWorkerOrigin = connectingWorker.origin || "";
      _connectingHttpWorkers.delete(workerId);
      if (workerChanged) {
        _adoptReloadHandoff(workerId);
        _takeOver(workerId);
        _wakeHttpPolls();
      }
      _profileExtensionVerified = true;
      ledgerNoteVerified(_workerLedger, workerId);
      if (workerChanged) _extensionConnectionGeneration += 1;
      if (!_extensionConnected) {
        _extensionConnected = true;
        console.error(`[Safari MCP] Extension connected and profile-verified via HTTP polling (worker ${workerId.slice(0, 8)})`);
      }
      _extensionLastPollTime = Date.now();
      _watchHttpWorker();
      _extensionIsBack();
      _scheduleKeepaliveTab();
      _setup.noteConnected(connectingWorker.build);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "verified" }));
      return;
    }

    // POST /verify-profile — extension asks server to check which profile has a nonce tab
    if (req.method === "POST" && req.url === "/verify-profile") {
      const workerId = _httpWorkerId(req);
      if (!workerId || !_connectingHttpWorker(workerId)) {
        res.writeHead(401);
        res.end("Worker must connect before profile verification");
        return;
      }
      let body = "";
      let bodyTooLarge = false; // 'end' can still fire after destroy() — never parse/respond then
      req.setEncoding("utf8");
      req.on("data", (chunk) => { if (bodyTooLarge || res.headersSent) return; body += chunk; if (body.length > MAX_BODY_SIZE) { bodyTooLarge = true; res.writeHead(413); res.end("Payload too large"); req.destroy(); } });
      req.on("end", async () => {
        if (bodyTooLarge) return;
        try {
          const { nonce, expectedProfile } = JSON.parse(body);
          // Use AppleScript to find which window contains the nonce in a tab title
          const safeNonce = String(nonce).replace(/[^0-9]/g, '');  // nonce is numeric only
          const safeProfile = (expectedProfile || "").replace(/[^\p{L}\p{N} \-_]/gu, '');  // whitelist: letters, numbers, spaces, hyphens, underscores (a newline is not a space here)
          // Check via AppleScript — look for the nonce in the profile window
          const { execFile: execFileCb } = await import("node:child_process");
          const { promisify: pfy } = await import("node:util");
          const execFileAsync = pfy(execFileCb);
          // Don't launch Safari if it's not running
          try {
            await execFileAsync("pgrep", ["-x", "Safari"], { timeout: 1000 });
          } catch (err) {
            // It ends with 1 when there is no Safari. On a Mac too busy to answer in time there is one:
            // its extension asks this.
            if (err.code === 1) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ match: false, error: "Safari is closed" }));
              return;
            }
          }
          // On a locked screen no window says its name. The one that proved this profile before is
          // still its window, and is known by its id.
          const provenId = safeProfile === process.env.SAFARI_PROFILE ? safari.provenWindowId() : 0;
          const script = `tell application "Safari"
            repeat with w in every window
              repeat with t in every tab of w
                if name of t contains "${safeNonce}" then
${profileWindowTest(safeProfile, "w", "isProfileWindow", provenId)}
                  if isProfileWindow then
                    return "match"
                  else
                    return "wrong:" & name of w
                  end if
                end if
              end repeat
            end repeat
            return "notfound"
          end tell`;
          // Must finish well inside the extension's 5s fetch timeout: if the extension aborts
          // first it never caches the verdict, so it re-probes every few seconds — and each probe
          // opens a *new window* in any profile that has none (the personal profile popping up).
          // 1s pgrep + 2.5s osascript = 3.5s worst case, and the catch below still answers 200.
          safari.needsMacPermission("Asking Safari for a window's profile");
          const { stdout } = await execFileAsync("osascript", ["-e", script], { timeout: 2500 });
          let out = stdout.trim();
          // A window whose name reads back as the bare app name (or nothing) did not tell us
          // its profile: Safari answers that way while the screen is locked. Passing it on as
          // "wrong:Safari" made the worker store "Safari" as its identity and rule itself out
          // of every host for good. Report it as inconclusive so the worker simply retries.
          if (/^wrong:\s*(Safari)?\s*$/.test(out)) out = "inconclusive:window name unreadable";
          _logProfileVerdict(workerId, out);
          if (out.startsWith("inconclusive:")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ match: false, inconclusive: true, error: out.slice("inconclusive:".length) }));
          } else if (out === "match") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ match: true }));
          } else {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ match: false, actualProfile: out }));
          }
        } catch (err) {
          // Apple Events not answering (locked screen, a modal Safari dialog, TCC -1743)
          // lands here as a timeout: the worker reads it as inconclusive and keeps retrying.
          _logProfileVerdict(workerId, `error:${String(err.message || err).slice(0, 80)}`);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ match: false, error: err.message }));
        }
      });
      return;
    }

    // GET /proxy-check — secondary instances check if extension is connected, and safari_setup in
    // one of them asks what is missing: which version and profile this host has, and what it saw.
    if (req.method === "GET" && req.url.startsWith("/proxy-check")) {
      // The local token, as for /proxy-command: without it any local process could ask which
      // Safari profile this instance drives, one guess at a time.
      if (!_tokenMatches(req.headers["x-local-token"])) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden: invalid local token" }));
        return;
      }
      _peerHeardAt = Date.now();
      const requestUrl = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
      const requestedProfile = requestUrl.searchParams.get("profile") || "";
      const hostProfile = process.env.SAFARI_PROFILE || "";
      const profileMatch = requestedProfile === hostProfile;
      const extensionUsable = _extensionConnected && profileMatch && (!_preferAppleScript || _profileExtensionVerified);
      if (requestUrl.searchParams.has("wanted") && profileMatch) _wakeWorker("another server's call waits");
      const answer = (sites) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ extensionConnected: extensionUsable, profileMatch, version: _pkgVersion, profile: hostProfile, sites, signs: _connectionSigns() }));
      };
      // Asking wakes the extension, so only a setup asks for this, and not the look every ten seconds.
      if (extensionUsable && requestUrl.searchParams.has("sites")) _worksOnSites().then(answer);
      else answer();
      return;
    }

    // POST /proxy-command — secondary instances send commands through primary
    if (req.method === "POST" && req.url === "/proxy-command") {
      // Security: require the local shared-secret — blocks unrelated local processes
      if (!_tokenMatches(req.headers["x-local-token"])) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden: invalid local token" }));
        return;
      }
      let body = "";
      let bodyTooLarge = false; // 'end' can still fire after destroy() — never parse/respond then
      req.setEncoding("utf8");
      req.on("data", (chunk) => { if (bodyTooLarge || res.headersSent) return; body += chunk; if (body.length > MAX_BODY_SIZE) { bodyTooLarge = true; res.writeHead(413); res.end("Payload too large"); req.destroy(); } });
      req.on("end", async () => {
        if (bodyTooLarge) return;
        let call = { as: "", reads: false, waited: 0 };
        let tellWait = false; // only a server that says how long its call has waited hears how long it did in the end
        let id = "";
        _peerCalls += 1;
        try {
          const { type, payload, profile = "", as = type, reads, waited, agent, task, idleMin, callId } = JSON.parse(body);
          tellWait = waited !== undefined;
          id = String(callId || randomUUID());
          const taken = _peersCall(id);
          // Nobody is there any more to hear the answer. A server that ends closes its pages last, and may not wait for that.
          res.on("close", () => { if (!res.writableEnded && !HARMLESS.has(type)) taken.abort(); });
          const forPeer = (work) => sessionCtx.run({ signal: taken.signal }, work);
          const name = /^[a-z_]{1,40}$/.test(as) ? as : String(type);
          call = { as: name, reads: reads === true || _onlyReads(name), waited: Math.min(Math.max(Number(waited) || 0, 0), MAX_WAIT_MS) };
          const hostProfile = process.env.SAFARI_PROFILE || "";
          if (profile !== hostProfile) {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Refusing proxy command: verified Safari profile does not match" }));
            return;
          }
          // A secondary MCP process proxies extension commands directly and does
          // not execute this host's tool bodies. Give a suspended worker time to
          // wake here, as they do: nothing was sent yet, so nothing is repeated.
          // The worker itself will create a background profile window if none exists.
          if (_preferAppleScript) await forPeer(() => _untilExtensionIsBack(name, call));
          else if (type === "new_tab") await forPeer(() => _waitForVerifiedProfileExtension(10500, type));
          const timeout = _commandTimeouts[type] || 30000;
          const reloadHandoff = type === "reload_extension"
            ? _prepareReloadHttpWorkerHandoff()
            : null;
          const commandPayload = reloadHandoff
            ? { ...payload, reloadHandoff: reloadHandoff.token }
            : payload ?? {};
          let result;
          try {
            result = await _control.proxied(
              { type, payload, agent, task, idleMin },
              () => forPeer(() => sendToExtension(type, commandPayload, timeout, call))
            );
          } catch (error) {
            if (reloadHandoff) _cancelReloadHttpWorkerHandoff(reloadHandoff);
            throw error;
          }
          if (type === "reload_extension") {
            // The worker answers before scheduling runtime.reload(). Capture the
            // baseline only now: a suspended OLD worker may have reconnected merely
            // to receive this command, and that wake must not satisfy the barrier.
            const reloadGeneration = _extensionConnectionGeneration;
            const reconnected = await _waitForExtensionGeneration(reloadGeneration, 30000);
            if (!reconnected) throw new Error("Extension reload did not produce a verified reconnect within 30000ms");
            if (result && typeof result === "object") result = { ...result, reconnected: true };
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ result, waited: tellWait ? call.waited : undefined }));
        } catch (err) {
          const { message, dispatched, code, ran, final } = withAnswer(err, { type: call.as, reads: call.reads });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: message, dispatched, code, ran, final, waited: tellWait ? call.waited : undefined }));
        } finally {
          _peersCalls.delete(id);
          _peerCalls -= 1;
          _peerHeardAt = Date.now();
        }
      });
      return;
    }

    if (_commandLine.routes(req, res)) return;

    res.writeHead(404);
    res.end("Not found");
  });

  let binding = false;
  let proxying = false;
  httpServer.on("listening", () => {
    binding = false;
    _isExtensionHost = true;
    console.error(`[Safari MCP] HTTP server listening on port ${HTTP_PORT} (extension host)`);
    announce(OWNERSHIP_DIR, { port: HTTP_PORT, profile: process.env.SAFARI_PROFILE || "", version: _pkgVersion });
  });
  httpServer.on("error", (err) => {
    binding = false;
    if (err.code === "EADDRINUSE" && !proxying) {
      proxying = true;
      console.error(`[Safari MCP] HTTP port ${HTTP_PORT} in use — will proxy commands to primary instance`);
      _isExtensionHost = false;
      // Check if primary instance has extension connected
      _checkPrimaryExtension();
    }
  });
  // Callable again after a failed bind; the guard keeps a second call from throwing
  // ERR_SERVER_ALREADY_LISTEN while a bind is still in flight.
  _listenAsExtensionHost = () => {
    if (binding || httpServer.listening) return;
    binding = true;
    httpServer.listen(HTTP_PORT, "127.0.0.1");
  };
  _listenAsExtensionHost();
} catch {}

// ========== PROXY MODE ==========
// When another MCP instance already owns the port, we proxy commands through it
let _isExtensionHost = false;
let _primaryHasExtension = false;
let _hostVersionNoted = false;

// Delayed check: if after 2 seconds we're not the host, try proxy mode
setTimeout(() => {
  if (!_isExtensionHost && !_primaryHasExtension) {
    console.error("[Safari MCP] Not extension host after startup — checking for primary instance");
    _checkPrimaryExtension();
  }
}, 2000);

let _primaryCheckTimer = null;
async function _checkPrimaryExtension() {
  if (_isExtensionHost) return; // Already hosting — stop polling
  try {
    // While a call waits here, the primary wakes the extension if it sleeps.
    const profile = encodeURIComponent(process.env.SAFARI_PROFILE || "") + (_extensionWaiters.size ? "&wanted=1" : "");
    const res = await fetch(`http://127.0.0.1:${HTTP_PORT}/proxy-check?profile=${profile}`, {
      method: "GET",
      headers: { "x-local-token": PROXY_TOKEN },
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const data = await res.json();
      if (_isExtensionHost) return; // this process took the port over in the meantime
      if (data.extensionConnected && !_primaryHasExtension) console.error(`[Safari MCP] Primary instance has extension — proxy mode enabled`);
      const otherVersion = hostVersionNote(String(data.version || ""), _pkgVersion);
      if (otherVersion && !_hostVersionNoted) {
        _hostVersionNoted = true;
        console.error(`[Safari MCP] ${otherVersion}`);
      }
      _primaryHasExtension = data.extensionConnected;
      if (_primaryHasExtension) {
        _extensionConnected = true; // Enable extension path in extensionOrFallback
        _profileExtensionVerified = true;
        _extensionIsBack();
      } else {
        _extensionConnected = false;
        if (process.env.SAFARI_PROFILE) _profileExtensionVerified = false;
      }
    }
  } catch {
    if (_isExtensionHost) return;
    // Nothing answers on the bridge port: the primary is gone. A secondary that keeps
    // proxying to nobody leaves the extension without a bridge until a restart (seen
    // 15.9.26, after a short-lived process held the port during a daemon restart), so
    // take the port over. If something else still holds it, the bind fails quietly.
    _primaryHasExtension = false;
    _extensionConnected = false;
    if (process.env.SAFARI_PROFILE) _profileExtensionVerified = false;
    _listenAsExtensionHost?.();
  }
  // Re-check every 10s, and every second while a call waits for the extension (unref'd — must not
  // keep the Node process alive on its own). One timer, whoever asked for the check.
  clearTimeout(_primaryCheckTimer);
  _primaryCheckTimer = setTimeout(_checkPrimaryExtension, _extensionWaiters.size ? LINE_TICK_MS : 10000).unref();
}

// What other servers have under way here: the id each of them gave its command, and the controller that takes it back.
const _peersCalls = new Map();
function _peersCall(id) {
  const call = _peersCalls.get(id) ?? new AbortController();
  _peersCalls.set(id, call);
  return call;
}
// It can be here before its command is, or after the answer, and then nothing else takes it out again.
function _peerTookBack(id) {
  if (!_peersCalls.has(id)) setTimeout(() => _peersCalls.delete(id), 60_000).unref?.();
  _peersCall(id).abort();
}

// Send command to primary instance's extension via proxy
async function _proxyToExtension(type, payload, timeoutMs = 30000, call = {}, signal = undefined) {
  const { as = type, reads = _onlyReads(type), waited: before = 0 } = call;
  const from = Date.now();
  // Its caller takes the call back: the primary hears it, and answers. The answer is awaited all the same, because what had
  // begun over there has done something: the tab it opened, for one, is closed by whoever asked for it.
  const callId = randomUUID();
  const takeBack = () => void _control.takeBack(callId);
  signal?.addEventListener("abort", takeBack, { once: true });
  try {
    const reply = await _askPrimary({ type, payload, profile: process.env.SAFARI_PROFILE || "", as, reads, waited: before, callId, ..._control.aboutCall() }, timeoutMs);
    if (reply.waited > before) call.waited = reply.waited;
    if (!reply.error) return reply.result;
    const { error: message, dispatched, code, ran, final } = reply;
    throw withAnswer(Object.assign(new Error(message), { dispatched, code, ran, final }), { type: as, reads });
  } catch (error) {
    const took = Date.now() - from;
    const waited = error.dispatched === false ? took : (call.waited || 0) - before;
    if (type !== "pointer") console.error(`[Safari MCP] ${failureLine({ type: as, code: error.code, waitedMs: before + waited, ranMs: error.dispatched === false ? null : took - waited })}`);
    throw error;
  } finally {
    signal?.removeEventListener("abort", takeBack);
  }
}

/** The reply of the server that has the extension. Without one it throws, and the error says whether the command can have run. */
async function _askPrimary(command, timeoutMs) {
  let refused;
  try {
    const res = await fetch(`http://127.0.0.1:${HTTP_PORT}/proxy-command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-local-token": PROXY_TOKEN },
      body: JSON.stringify(command),
      // The command may first wait on the host, for a suspended worker and for its turn,
      // so its proxy envelope must outlive the command timeout itself.
      // The host also re-arms a command's deadline on every extension heartbeat, up to
      // the same ceiling sendToExtension uses. Without matching that here, a secondary
      // instance abandoned a heavy-DOM command at ~35s while the host was still happily
      // waiting for it — the exact failure this envelope is supposed to prevent.
      signal: AbortSignal.timeout(MAX_WAIT_MS + Math.max(timeoutMs * 4, 180000) + 5000),
    });
    if (res.ok) return await res.json();
    refused = `refused this command (HTTP ${res.status})`;
  } catch (error) {
    if (error?.cause?.code !== "ECONNREFUSED") {
      // It broke off on the way, and by then the extension may have had the command.
      throw lineError(noAnswer({ type: command.as, reads: command.reads, dispatched: true, gone: true, waited: 0 }), true);
    }
    refused = "has stopped, and this one takes its place";
    _checkPrimaryExtension(); // it does so now, not at its next check
  }
  throw lineError({
    code: "ASLEEP", ran: "no",
    message: `Nothing ran. The safari-mcp server that holds port ${HTTP_PORT} ${refused}. Repeat this call once; if it fails again, run safari_doctor.`,
  });
}

// Beats while the extension is busy executing a command, so a long command does not
// look like a dead worker. See POST /heartbeat.
// Detect stale HTTP connection (no poll in 30s = disconnected)
// Only applies to primary instance (extension host) — not proxy mode
function _dropSilentWorker() {
  // A poll that is still open is a sign of life, however long ago it came.
  if (_httpPollWaiters.size) _extensionLastPollTime = Date.now();
  if (_isExtensionHost && _extensionConnected && !_extensionWs && _extensionLastPollTime > 0) {
    if (Date.now() - _extensionLastPollTime > _HTTP_WORKER_DISCONNECT_MS) {
      if (process.env.SAFARI_PROFILE && Date.now() - _extensionLastPollTime <= _HTTP_WORKER_PARK_GRACE_MS) return;
      // A command already delivered to this worker is an at-most-once fence.
      // Its own bounded request timer releases the fence; disconnect cleanup must
      // not make an ordinary successor eligible while the old worker may finish it.
      if (_activeHttpWorkerHasDispatchedRequest()) return;
      // The extension runs each command inside its own poll loop, so a command that
      // outlives 30s (heavy DOM: facebook.com, business.facebook.com) starves /poll
      // even though the worker is alive and still working on OUR command. Killing the
      // connection here also drained the very request it was executing. Trust the
      // per-command heartbeat instead, and only declare death when nothing is in flight.
      if (_pendingRequests.size > 0 && Date.now() - _extensionLastHeartbeat < 30000) return;
      // A reload result must arm the exact object captured by its pending request.
      // Let that request's own bounded timer cancel the prepared handoff; clearing it
      // here creates an identity race when /result lands on the same timer tick.
      if (_reloadHttpWorkerHandoff && [..._pendingRequests.values()].some(
        (pending) => pending.reloadHandoff === _reloadHttpWorkerHandoff
      )) return;
      _extensionConnected = false;
      _activeHttpWorkerId = "";
      _connectingHttpWorkers.clear();
      _reloadHttpWorkerHandoff = null;
      _wakeHttpPolls();
      _drainOnDisconnect();
      console.error("[Safari MCP] Extension disconnected (HTTP poll timeout)");
    }
  }
}
// Looked at every 5 seconds, for as long as there is a worker whose silence means something. One
// that this server wakes is silent between commands, and then nothing runs here either.
let _staleHttpTimer = null;
function _watchHttpWorker() {
  if (_staleHttpTimer || !_extensionConnected || _holderSleeps()) return;
  _staleHttpTimer = setTimeout(() => {
    _staleHttpTimer = null;
    _dropSilentWorker();
    _watchHttpWorker();
  }, 5000);
  _staleHttpTimer.unref();  // stale-detection must not keep the Node process alive on its own
}

// ========== WAKING THE EXTENSION (wake.js) ==========
// What wake.js may see and do here. It decides when.
const _WAKE_MODE = wakeMode();
const _bells = createBells({
  token: BRIDGE_TOKEN, port: HTTP_PORT, mode: _WAKE_MODE, onArrival: (bell) => _waker.bellArrived(bell),
});
const _waker = createWaker({
  mode: _WAKE_MODE,
  hasProfile: _preferAppleScript,
  canOpenTab: !safari.EXTENSION_ONLY, // AppleScript opens it
  log: (line) => console.error(`[Safari MCP] ${line}`),
  line: () => ({
    listening: _httpPollWaiters.size > 0 || !!_extensionWs,
    waiting: _commandQueue.length + _extensionWaiters.size > 0,
    running: _line.runsOf(_activeHttpWorkerId, Date.now()).length > 0,
    lifeAt: Math.max(_extensionLastPollTime, _extensionLastHeartbeat),
    connected: _extensionConnected,
    met: _extensionConnectionGeneration > 0 || _setup.known(),
  }),
  bells: _bells,
  safariRunning: () => !_safariSessionHint.closed(),
  // A server that ends opens nothing any more: nobody would close it again. The bell still wakes an extension that sleeps.
  openSafari: async () => { if (!_cleaningUp) await safari.openSafariInBackground(); },
  safariGone: () => _forgetSafari(),
  openTab: async () => (_cleaningUp ? "ending" : safari.openWakePage(wakePageUrl(HTTP_PORT))),
  closeTab: () => safari.closeWakePage(wakePageUrl(HTTP_PORT)),
  openWindow: () => safari.openProfileWindow(),
  // Pages of the profile with the extension's script in them wake it as soon as they are answered.
  pingPages: () => {
    const any = _contentWakePolls.size > 0;
    _releaseContentWakePolls();
    return any;
  },
  mayLead: (origin) => !_homeContextAlive() || origin === _homeOrigin,
  // It did not come back. Calls hear that now, and the next one waits for it to connect again. A
  // command it has taken keeps its place until that command's own time is up.
  lost: () => {
    if (!_activeHttpWorkerHasDispatchedRequest()) _releaseHttpWorker();
  },
});

// Starts waking the extension if it sleeps, and opens Safari in the background first if it is
// closed. Returns at once, never throws, and is safe to call often. The bridge's host does it: a
// command that came through another process gets here with /proxy-command.
function _wakeWorker(reason) {
  if (!_isExtensionHost) return;
  try {
    _waker.wake();
  } catch (err) {
    console.error(`[Safari MCP] waking the extension (${reason}) failed: ${err.message}`);
  }
}

// The toolbar of every profile shows these, wherever the agents work. All else is news only there, and
// comes with the answers to that extension's own requests.
const _SHOWN_EVERYWHERE = new Set(["waiting", "paused", "trouble"]);
_control.onState((state, before) => {
  if (_SHOWN_EVERYWHERE.has(state) || _SHOWN_EVERYWHERE.has(before)) _ringIdlePages();
});

// Each profile's page is told once to ask again. The agents' own one is rung only while it sleeps: an
// open request of its brings the news by itself.
function _ringIdlePages() {
  _bells.ringIdle();
  if (!_httpPollWaiters.size) _bells.ringAutomation();
}

// Lines for safari_doctor: how the extension is woken, and how long the last wake took.
function _wakeReport() {
  return _waker.report();
}

// Connected, and unloaded by Safari until the next command. A poll is held for 5 seconds.
function _extensionAsleep() {
  return _extensionConnected && _holderSleeps() && !_httpPollWaiters.size &&
    !_activeHttpWorkerHasDispatchedRequest() && Date.now() - _extensionLastPollTime > 10_000;
}

// Safari was closed, or another one runs now. Its workers went with it, and the extension gets a new
// origin in every Safari, so nobody who led before can be waited for. Commands nobody has taken stay
// in the queue: the wake that is under way brings the extension that will run them.
function _forgetSafari() {
  _settleLostCommands("", true);
  _homeOrigin = "";
  _homeOriginSeenAt = 0;
  _currentBuildWorkerSeenAt = 0;
  _connectingHttpWorkers.clear();
  _extensionConnected = false;
  _activeHttpWorkerId = "";
  _adoptReloadHandoff("");
  if (process.env.SAFARI_PROFILE) _profileExtensionVerified = false;
  _wakeHttpPolls();
}
let _safariPid = "";
function _noteSafariProcess(sessionHint) {
  const pid = sessionHint.split(":")[0]; // the start time is local time, which a journey changes
  if (pid === _safariPid) return;
  if (_safariPid) _forgetSafari();
  _safariPid = pid;
}

// ========== A WORKER THAT IS GONE (worker-replaced.js) ==========
let _activeHttpWorkerMetAt = 0;

// This worker proves that the one that leads is gone, so it leads from now on, whatever that one had
// taken and however recently it was heard of.
function _holderWasReplacedBy(workerId, origin) {
  return provesHolderGone(
    { id: workerId, origin, metAt: _workerLedger.get(workerId)?.firstSeen ?? 0 },
    {
      id: _activeHttpWorkerId, origin: _activeHttpWorkerOrigin, metAt: _activeHttpWorkerMetAt,
      aliveAt: _httpPollWaiters.size ? Infinity : Math.max(_extensionLastPollTime, _extensionLastHeartbeat),
    },
  );
}

// Another worker leads than before.
function _takeOver(workerId) {
  _activeHttpWorkerMetAt = _workerLedger.get(workerId)?.firstSeen ?? Date.now();
  _settleLostCommands(workerId);
  _control.extensionIsBack();
}

// Settles every command that was given to a worker other than `holder`.
function _settleLostCommands(holder, safariClosed = false) {
  const taken = [];
  for (const [id, { command, reads, dispatchedWorkerId, sentAgain }] of _pendingRequests) {
    if (!dispatchedWorkerId || dispatchedWorkerId === holder) continue;
    taken.push({ id, type: command.type, reads, sentAgain });
  }
  const settled = settleCommands({
    taken,
    safariClosed,
    // It waits again, with the patience it had when it was taken.
    again(ids) {
      const now = Date.now();
      _commandQueue.unshift(...ids.map((id) => {
        const pending = _pendingRequests.get(id);
        clearTimeout(pending.timer);
        _line.end(id);
        Object.assign(pending, {
          sentAgain: true, dispatchedWorkerId: "", since: now - pending.call.waited, startedAt: 0, hardDeadline: 0, timer: null,
        });
        return pending.command;
      }));
    },
    fail(id, error) {
      _line.end(id);
      _failCommand(id, error);
    },
  });
  if (_commandQueue.length) _lookAtTheLine();
  if (settled) console.error(`[Safari MCP] ${safariClosed ? "Safari was closed" : "the extension restarted"} in the middle of a command; ${settled}`);
}

// ========== SHARED EXTENSION LOGIC ==========

// A worker that keeps beating but never finishes a command holds the profile lease
// hostage. Releasing it is the same bookkeeping the stale timer does on poll timeout.
function _dropWedgedHttpWorker(reason) {
  if (!_extensionConnected && !_activeHttpWorkerId) return;
  _extensionConnected = false;
  _activeHttpWorkerId = "";
  _connectingHttpWorkers.clear();
  _reloadHttpWorkerHandoff = null;
  _wakeHttpPolls();
  _drainOnDisconnect();
  console.error(`[Safari MCP] Extension worker dropped as wedged (${reason})`);
}

// Nobody leads any more, and whoever still polls must connect again. A reload that nobody has
// received waits for the next worker.
function _releaseHttpWorker() {
  _extensionConnected = false;
  _activeHttpWorkerId = "";
  _adoptReloadHandoff("");
  _wakeHttpPolls();
  _drainOnDisconnect();
}

// Drain pending requests and command queue on disconnect — allows fast fallback to AppleScript
function _drainOnDisconnect() {
  if (_preferAppleScript) {
    _profileExtensionVerified = !process.env.SAFARI_PROFILE; // without a profile there is nothing to prove
    // ponytail: in a named profile nothing can run a drained command instead, so rejecting
    // queued work only turns "worker parked for a few seconds" into a hard error (seen live
    // 4.9.26: the first new_tab after idle died with "Extension disconnected: HTTP poll
    // timeout"). Leave the queue alone — the next verified worker polls it, and every request
    // still ends when its patience does (_lookAtTheLine), which also removes it from the queue.
    // What the worker had taken is another matter: nobody will ever answer it.
    _loseRunningCommands();
    return;
  }
  // Reject all in-flight requests immediately (instead of waiting for timeout)
  _loseRunningCommands();
  for (const { id } of [..._commandQueue]) {
    const pending = _pendingRequests.get(id);
    if (pending) _failCommand(id, lineError(noAnswer({ type: pending.as, dispatched: false, waited: Date.now() - pending.since, pollAgo: _pollAgo() })));
  }
  // Clear queued commands that will never be picked up
  _commandQueue.length = 0;
}

function _handleExtensionResponse(msg, respondingWorkerId = "") {
  if (msg.type === "keepalive") return true;
  if (msg.type === "connected") {
    if (!_extensionConnected) {
      _extensionConnected = true;
      console.error("[Safari MCP] Extension connected");
    }
    return true;
  }
  if (msg.type !== "response" || !msg.id) return false;
  const pending = _pendingRequests.get(msg.id);
  if (!pending) return _closeNobodysTab(msg);
  if ((pending.dispatchedWorkerId || "") !== respondingWorkerId) return false;
  clearTimeout(pending.timer);
  _pendingRequests.delete(msg.id);
  if (msg.error) {
    if (pending.reloadHandoff) _cancelReloadHttpWorkerHandoff(pending.reloadHandoff);
    pending.reject(new Error(msg.error));
    return true;
  }
  // Arm the successor lease synchronously while handling /result. The HTTP ACK is
  // sent only after this returns true, so the old worker cannot reload before the
  // host is ready to accept the exact replacement token.
  if (pending.reloadHandoff && !_armReloadHttpWorkerHandoff(pending.reloadHandoff)) {
    _cancelReloadHttpWorkerHandoff(pending.reloadHandoff);
    pending.reject(new Error("Extension reload handoff could not be armed"));
    return false;
  }
  pending.resolve(msg.result);
  return true;
}

/** An answer larger than the bridge takes is not read to its end. Its first words say whose it is, and that caller hears it at once. */
function _loseAnswer(body, respondingWorkerId) {
  const id = /^\{"type":"response","id":"([^"]+)"/.exec(body)?.[1];
  _line.end(id); // the page is free again
  const pending = _pendingRequests.get(id);
  if (pending?.dispatchedWorkerId === respondingWorkerId) {
    _failCommand(id, lineError(tooLargeAnswer({ type: pending.as, reads: pending.reads, most: MAX_BODY_SIZE / 1024 / 1024 }), true));
    _waker.answered();
  }
  setImmediate(_wakeHttpPolls);
}

// Send command to extension (via WebSocket, HTTP command queue, or proxy to primary)
// Thermal backpressure (opt-in). With SAFARI_MCP_THERMAL_FILE naming a JSON file whose `_t` is the chip
// temperature and `_ts` its epoch seconds (e.g. a thermal monitor's latest sample), page-work commands wait
// while the chip is at or above SAFARI_MCP_THERMAL_MAX (default 80) — until it is 2° cooler, at most
// SAFARI_MCP_THERMAL_WAIT_MS (default 20000) — so many agents in many tabs slow down instead of heating the
// Mac. Closing and listing tabs never wait; a stale or missing reading holds nothing.
const _THERMAL_FILE = settingPath(process.env.SAFARI_MCP_THERMAL_FILE);
const _THERMAL_MAX = parseFloat(process.env.SAFARI_MCP_THERMAL_MAX || "80");
const _THERMAL_WAIT_MS = parseInt(process.env.SAFARI_MCP_THERMAL_WAIT_MS || "20000", 10);
const _THERMAL_FREE = new Set(["close_tab", "list_tabs", "get_tab_receipt", "get_tab_locus", "mark_tab", "switch_tab", "reload_extension", "pointer"]);

function _chipTemp() {
  try {
    const row = JSON.parse(readFileSync(_THERMAL_FILE, "utf8"));
    return Date.now() / 1000 - row._ts <= 15 ? Number(row._t) || 0 : 0;
  } catch {
    return 0;
  }
}

async function _thermalGate(type, call = {}) {
  if (!_THERMAL_FILE || _THERMAL_FREE.has(type) || _chipTemp() < _THERMAL_MAX) return;
  const from = Date.now();
  console.error(`[Safari MCP] chip at ${Math.round(_chipTemp())}°C — holding "${type}" up to ${_THERMAL_WAIT_MS / 1000}s so the Mac can cool`);
  const until = Date.now() + _THERMAL_WAIT_MS;
  while (Date.now() < until && _chipTemp() >= _THERMAL_MAX - 2) {
    _endIfPaused(type);
    await new Promise((r) => setTimeout(r, 1000));
  }
  call.waited = (call.waited || 0) + Date.now() - from;
}

/**
 * Sends a command to the extension and resolves with its result. A command that ends without one
 * rejects with { code, ran, dispatched, message } (lane.js): whether anything ran, and what to do next.
 *
 * `call` is the tool call the command belongs to: { as, reads, waited, goesOn }. `as` is the name to give it
 * in messages when the command's own is another one, `reads` whether it changes nothing, and `waited`
 * how long the call has waited so far. It is brought up to date here, so that a tool that sends more
 * than one command still waits no longer than one call may. `goesOn` says that the command is not the
 * caller's own but the server's (a tab to close, a receipt to renew), and is sent although the caller took
 * its call back.
 */
function sendToExtension(type, payload = {}, timeoutMs = 30000, call = {}) {
  const send = type === "wait_for" ? _sendWait : _sendToExtension;
  const reply = !_THERMAL_FILE || _THERMAL_FREE.has(type)
    ? send(type, payload, timeoutMs, call)
    : _thermalGate(type, call).then(() => send(type, payload, timeoutMs, call));
  // A password, one-time-code or card field is reported masked even by an extension built
  // before its page functions masked them (an installed app updates later than this server).
  return reply.then((result) => type === "read_page" && payload.selector
    ? redactReadPage(result, () => _sendToExtension("get_element", payload, timeoutMs, call))
    : redactFieldValues(type, result));
}

/**
 * The waits that go on. While its page is busy or has not come yet, a wait rests between two pieces and nothing of it is in
 * the line. What its agent sent in one go with it must not go first even then.
 */
const _waits = new Set();
/** The wait that a call in the line comes after, as the run that is in its way, or null. A wait that has begun goes on beside others. */
function _itsWait(command) {
  const { call, since } = _pendingRequests.get(command.id) ?? {};
  if (!call || call.wait?.began) return null;
  for (const { its, as, command: first } of _waits) {
    if (staysBehind(its.wait, since) && inOneRow(first, command)) return { as, command: first, at: its.wait.began, its };
  }
  return null;
}

/** A wait for something on a page goes in pieces, so that others have their turn between them (long-wait.js). */
async function _sendWait(type, payload, timeoutMs, call) {
  const going = { its: call, as: call.as || type, command: { type, payload } };
  _waits.add(going);
  let answer;
  try {
    answer = await waitInPieces({
      payload, call, now: Date.now,
      piece: () => (!_isExtensionHost && _primaryHasExtension ? PROXIED_PIECE_MS : PIECE_MS),
      async send(part, its) {
        // It can go away between two of them. The first goes at once: what came in one go with the wait is right behind it.
        if (_preferAppleScript && call.wait?.began) await _untilExtensionIsBack(type, its);
        return await _sendToExtension(type, part, timeoutMs, its);
      },
      sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    });
  } finally {
    _waits.delete(going);
    _wakeHttpPolls(); // what stayed behind it may go now
  }
  // Its tab went over other sites meanwhile, as in a sign-in. The receipt is for the last one that a piece began on, and
  // what the caller does next is meant for the page where the wait ended. The renewal is a call for the same tab: as long
  // as the wait counts as going on, it would stay behind it.
  const { call: its, wall } = sessionCtx.getStore() || {};
  if (its?.moved && payload.receipt) {
    const { now } = await _renewReceipt(payload.receipt, its.moved.to).catch(() => ({}));
    if (now) {
      wall?.site(now);
      its.moved = _originOf(now) === its.moved.from ? null : { ...its.moved, to: now };
    }
  }
  return answer;
}

function _sendToExtension(type, payload = {}, timeoutMs = 30000, call = {}) {
  const signal = call.goesOn ? undefined : sessionCtx.getStore()?.signal;
  if (signal?.aborted) return Promise.reject(lineError(takenBackAnswer()));
  const refused = _control.refuseCommand(type);
  if (refused) return Promise.reject(refused);
  const keptOut = _wall.hosts();
  if (keptOut.length) payload = { ...payload, keptOut };
  // If we're a secondary instance, proxy through primary
  if (!_isExtensionHost && _primaryHasExtension) {
    return _proxyToExtension(type, payload, timeoutMs, call, signal);
  }

  const { as = type, reads = _onlyReads(type) } = call;
  return new Promise((resolve, reject) => {
    if (!_extensionConnected) {
      reject(lineError(noAnswer({ type: as, dispatched: false, waited: 0, pollAgo: _pollAgo() })));
      return;
    }
    const reloadHandoff = type === "reload_extension" &&
      _reloadHttpWorkerHandoff?.token === payload.reloadHandoff
      ? _reloadHttpWorkerHandoff
      : null;
    if (type === "reload_extension" && !reloadHandoff) {
      reject(withAnswer(new Error("Extension reload handoff is unavailable"), { type }));
      return;
    }
    const id = randomUUID();
    const now = Date.now();
    const since = now - (call.waited || 0);
    // The page took this command and did not answer in time.
    const expire = () => {
      const { startedAt, dispatchedWorkerId, hardDeadline } = pending;
      const ended = Date.now();
      _line.abandon(id);
      _failCommand(id, lineError(noAnswer({ type: as, reads, dispatched: true, waited: ended - startedAt }), true));
      // It never answered, even past the hard ceiling: the worker is wedged (see /heartbeat). Drop
      // its lease now instead of waiting for the stale timer, so a fresh worker — or Safari
      // re-spawning this one — can connect at once. One that runs several commands side by side is
      // stuck only when every one of its places is.
      if (dispatchedWorkerId && dispatchedWorkerId === _activeHttpWorkerId && ended >= hardDeadline && !_line.hasRoom(dispatchedWorkerId, ended)) {
        _dropWedgedHttpWorker(`${type} exceeded its hard deadline`);
      }
      _wakeHttpPolls();
    };
    const pending = {
      as, reads, session: payload.sessionId || "", call, signal, since, timeoutMs,
      // A short timeout is a caller that would rather go on without the answer.
      budget: timeoutMs < 30000 ? timeoutMs : MAX_WAIT_MS,
      resolve,
      reject: (error) => {
        const answer = withAnswer(error, { type: as, reads });
        const { startedAt } = pending;
        const waitedMs = (startedAt || Date.now()) - since;
        if (type !== "pointer") console.error(`[Safari MCP] ${failureLine({ type: as, code: answer.code, waitedMs, ranMs: startedAt ? Date.now() - startedAt : null })}`);
        reject(answer);
      },
      // Both clocks start when a worker takes the command (_startRun). Until then _lookAtTheLine
      // decides how long the call waits.
      startedAt: 0,
      hardDeadline: 0,
      timer: null,
      armTimer: () => setTimeout(expire, Math.min(timeoutMs, Math.max(0, pending.hardDeadline - Date.now()))),
      reloadHandoff,
      dispatchedWorkerId: "",
    };
    _pendingRequests.set(id, pending);

    const command = { id, type, payload };
    pending.command = command;

    // If WebSocket is connected, use it (faster)
    if (_extensionWs) {
      _startRun(pending, "", now);
      _extensionWs.send(JSON.stringify(command));
    } else {
      // Otherwise, queue for HTTP polling: at the end, or in its old place when it is the next piece of a wait
      const place = call.wait?.began ? _commandQueue.findIndex((other) => _itsWait(other)?.its.wait === call.wait) : -1;
      _commandQueue.splice(place < 0 ? _commandQueue.length : place, 0, command);
      _wakeHttpPolls();
      if (_commandQueue.length) _lookAtTheLine();
      // The pointer is drawn where a page is awake anyway. It is not worth waking anything for.
      if (type !== "pointer") _wakeWorker(type);
    }
  });
}

// Per-command timeouts — fast commands get short timeouts, nav/screenshot get longer ones
const _commandTimeouts = {
  // Safari can suspend a profile extension worker for 20–25 seconds even while
  // its window remains open. Short deadlines caused a queued mutating command to
  // be abandoned and then retried through AppleScript, which is both unreliable
  // and unsafe for clicks/typing. Keep every profile command above that wake-up
  // window; fast workers still return immediately.
  click: 30000, click_open_popup: 30000, fill: 30000, read_page: 30000, get_source: 30000, evaluate: 30000,
  type_text: 30000, press_key: 30000, scroll: 30000, scroll_to: 30000, scroll_to_element: 30000,
  hover: 30000, list_tabs: 30000, new_tab: 30000, close_tab: 30000, switch_tab: 30000,
  wait_for: 30000, navigate: 45000, navigate_and_read: 45000, go_back: 30000, go_forward: 30000,
  reload: 30000, screenshot: 30000, snapshot: 30000, click_and_read: 30000,
  double_click: 30000, right_click: 30000, clear_field: 30000, select_option: 30000,
  replace_editor: 30000, get_url: 30000, get_title: 30000,
};
// These count from the moment the worker takes the command. The wait before that, for an extension
// that sleeps or for other sessions' commands, has a limit of its own.

// ========== KEEPALIVE TAB (opt-in) ==========
// Safari parks an idle extension worker; the first command afterwards then waits for the
// 1-minute alarm (measured: new_tab 18s, or a hard failure before the queue fix). A page of
// the profile that carries the content script relays wake-ups instantly and keeps the worker
// alive — so keep exactly one such page open, served by this daemon itself.
const KEEPALIVE_TAB_ENABLED = process.env.SAFARI_MCP_KEEPALIVE_TAB === "1";
// What the page says: in English, and in Hebrew where Safari is in Hebrew. The two say the same. Hebrew
// stands here as escapes, so that everybody who reads this source sees the same text.
const KEEPALIVE_WORDS = {
  en: [
    "This tab keeps the extension awake in the background, so that the first command after a break runs at once. You can leave it open; if you close it, it opens again by itself.",
    "To turn it off: <code>SAFARI_MCP_KEEPALIVE_TAB=0</code> in the settings of Safari MCP.",
  ],
  he: [
    "\u05d4\u05d8\u05d0\u05d1 \u05d4\u05d6\u05d4 \u05de\u05e9\u05d0\u05d9\u05e8 \u05d0\u05ea \u05d4\u05d4\u05e8\u05d7\u05d1\u05d4 \u05e2\u05e8\u05d4 \u05d1\u05e8\u05e7\u05e2, \u05db\u05d3\u05d9 \u05e9\u05d4\u05e4\u05e7\u05d5\u05d3\u05d4 \u05d4\u05e8\u05d0\u05e9\u05d5\u05e0\u05d4 \u05d0\u05d7\u05e8\u05d9 \u05d4\u05e4\u05e1\u05e7\u05d4 \u05ea\u05e8\u05d5\u05e5 \u05de\u05d9\u05d3. \u05d0\u05e4\u05e9\u05e8 \u05dc\u05d4\u05e9\u05d0\u05d9\u05e8 \u05d0\u05d5\u05ea\u05d5 \u05e4\u05ea\u05d5\u05d7; \u05d0\u05dd \u05e1\u05d5\u05d2\u05e8\u05d9\u05dd \u05d0\u05d5\u05ea\u05d5, \u05d4\u05d5\u05d0 \u05d9\u05d9\u05e4\u05ea\u05d7 \u05e9\u05d5\u05d1 \u05dc\u05d1\u05d3.",
    "\u05dc\u05d1\u05d9\u05d8\u05d5\u05dc: <code>SAFARI_MCP_KEEPALIVE_TAB=0</code> \u05d1\u05d4\u05d2\u05d3\u05e8\u05d5\u05ea \u05e9\u05dc Safari MCP.",
  ],
};
const KEEPALIVE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Safari MCP &middot; keepalive</title><meta name="robots" content="noindex"><style>body{font-family:-apple-system,system-ui,sans-serif;margin:3rem auto;max-width:36rem;padding:0 1rem;color:#1a2230;background:#f3f5f8;line-height:1.6}code{background:#ddeff2;padding:.1em .4em;border-radius:3px}</style></head><body><h1>Safari MCP</h1><p>${KEEPALIVE_WORDS.en.join("</p><p>")}</p><script>
if (/^he\\b/i.test(navigator.language)) {
  Object.assign(document.documentElement, { lang: "he", dir: "rtl" });
  ${JSON.stringify(KEEPALIVE_WORDS.he)}.forEach((line, i) => { document.querySelectorAll("p")[i].innerHTML = line; });
}
</script></body></html>`;
const KEEPALIVE_URL = `http://127.0.0.1:${HTTP_PORT}/keepalive`;
const KEEPALIVE_SESSION = `${SESSION_ID}:keepalive`;
let _keepaliveBusy = false;
let _keepaliveTimer = null;
async function _ensureKeepaliveTab() {
  if (!KEEPALIVE_TAB_ENABLED || _keepaliveBusy || !_isExtensionHost || !_extensionConnected) return;
  if (_preferAppleScript && !_profileExtensionVerified) return;
  _keepaliveBusy = true;
  try {
    const tabs = await sendToExtension("list_tabs", { sessionId: KEEPALIVE_SESSION }, 30000);
    const list = Array.isArray(tabs) ? tabs : [];
    // No window at all → new_tab would have to create one, and a WebExtension-created
    // window is not guaranteed to land in this profile. Wait for a real window instead.
    if (!list.length) return;
    if (list.some((t) => String(t?.safeUrl || t?.url || "").startsWith(KEEPALIVE_URL))) return;
    await sendToExtension("new_tab", { url: KEEPALIVE_URL, sessionId: KEEPALIVE_SESSION }, 45000);
    console.error(`[Safari MCP] keepalive tab opened (${KEEPALIVE_URL})`);
  } catch (err) {
    console.error(`[Safari MCP] keepalive tab check skipped: ${err.message}`);
  } finally {
    _keepaliveBusy = false;
  }
}
function _scheduleKeepaliveTab(delayMs = 3000) {
  if (!KEEPALIVE_TAB_ENABLED) return;
  if (_keepaliveTimer) clearTimeout(_keepaliveTimer);
  _keepaliveTimer = setTimeout(() => { _keepaliveTimer = null; void _ensureKeepaliveTab(); }, delayMs);
  _keepaliveTimer.unref();
}
if (KEEPALIVE_TAB_ENABLED) setInterval(() => void _ensureKeepaliveTab(), 10 * 60 * 1000).unref();

// Commands where null result means failure (should fall back to AppleScript)
const _nullMeansFailure = new Set([
  "click", "double_click", "right_click", "fill",
  "press_key", "hover", "clear_field", "select_option",
  // NOTE: "type_text" intentionally NOT here — execCommand always returns a string,
  // and double execution would duplicate text in contenteditable editors.
  "read_page", "read_file", "get_source", "snapshot", "get_element", "query_all",
  "scroll", "scroll_to",
  // NOTE: "evaluate" intentionally NOT here — null is a valid return value.
  // Its CSP fallback is handled separately, by the ladder's terminal marker (hardCspBlock).
]);

// Operations that don't need tab ownership (read-only or tab management)
const _noOwnershipCheck = new Set([
  // Tab management. NOTE: "close_tab" is deliberately NOT here. It sat in this set as
  // "tab management" next to new_tab/list_tabs/switch_tab, but it is the only member that
  // destroys a user tab: new_tab creates one, list_tabs reads, and switch_tab carries its
  // own ownership check at the tool. close_tab had none — exempt from the shared guard and
  // unguarded underneath, which is how it closed a user's tab in #68.
  "new_tab", "list_tabs", "switch_tab",
  // Extension self-management (doesn't touch tabs)
  "reload_extension",
  // Read-only — don't modify the page
  "read_page", "read_file", "get_source", "snapshot", "accessibility_snapshot",
  "list_frames",
  "get_element", "query_all", "screenshot", "screenshot_element",
  // Console, network and IndexedDB reads are not here: they return what the page logged, the
  // URLs it fetched and what it stored (often signed URLs and refresh tokens), and their start_*
  // tools install hooks in the page. Nor are cookie and storage reads. On a tab this session did not
  // open, that is the user's own.
  "performance_metrics", "css_coverage", "get_computed_style",
  "extract_images", "extract_links", "extract_meta", "extract_tables",
  "detect_forms",
  "save_pdf", "analyze_page",
  "inspect_viewport", "safe_area_insets", "check_pwa", "webkit_compat",
  "verify_state", "react_select_list_options",
]);

// Commands that change nothing, neither in the page nor in the tabs. Asking again is safe: the message
// says so when no answer comes, and one that the extension's restart cut off is sent once more
// (worker-replaced.js). These are for a tab of one's own, beside the reads that go to any tab.
const _READS_OWN_TAB = new Set([
  "get_tab_receipt", "get_tab_locus", "get_url", "get_title", "wait_for", "get_cookies", "local_storage", "session_storage", "export_storage",
  "get_console", "console_filter", "network", "network_details", "list_indexed_dbs", "get_indexed_db",
]);
function _onlyReads(type) {
  return _READS_OWN_TAB.has(type) || (_noOwnershipCheck.has(type) && !["new_tab", "switch_tab", "reload_extension"].includes(type));
}

// run_script action names (its first form, {action, args}) have no list of their own for this: a step needs a tab of this
// session's own exactly when the tool it is named after does. There was a list, and it drifted: waitFor told a session
// without a tab what stands on the page the user looks at, cookies and storage were kept back only by a guard further in,
// and verifyState was refused where its tool is not. Asked PER STEP while the batch runs (see the run_script handler): a
// batch can change the active tab mid-run, so a single pre-flight check is not enough. (switchTab still has to prove its
// tab: by the session's marker in safari.js switchTab(), or through the extension, which knows the tabs it opened by id.)
function _stepNeedsOwnTab(action) {
  const tool = toolName(String(action));
  return !ACTS_ON_NO_TAB.has(tool) && !_noOwnershipCheck.has(tool.replace("safari_", ""));
}

// Origin of a URL, or "" when it has none (about:blank, "missing value", junk).
// An empty result must never compare equal to another empty result at a call site.
const _SCREENSHOT_MAX_WIDTH = parseInt(process.env.SAFARI_MCP_SCREENSHOT_MAX_WIDTH || "0", 10) || 0;
// Retina captures come back at 2× the viewport (3024px wide on a 15" MacBook → ~1,900 tokens
// per image even after the API's own 1568px cap). Resampling with the system's sips keeps the
// tool dependency-free; the original is returned untouched on any failure.
async function _downscaleJpeg(base64, maxWidth) {
  if (!maxWidth || !base64) return base64;
  const buf = Buffer.from(base64, "base64");
  const size = jpegSize(buf);
  if (!size || size.width <= maxWidth) return base64;
  const stem = join(OWNERSHIP_DIR, `shot-${process.pid}-${Date.now()}`);
  try {
    if (!existsSync(OWNERSHIP_DIR)) mkdirSync(OWNERSHIP_DIR, { recursive: true });
    writeFileSync(`${stem}.jpg`, buf, { mode: 0o600 });
    await new Promise((resolve, reject) => execFile(
      "/usr/bin/sips", ["--resampleWidth", String(maxWidth), `${stem}.jpg`, "--out", `${stem}-small.jpg`],
      { timeout: 10000 }, (err) => (err ? reject(err) : resolve())
    ));
    return readFileSync(`${stem}-small.jpg`).toString("base64");
  } catch (err) {
    console.error(`[Safari MCP] screenshot downscale skipped: ${err.message}`);
    return base64;
  } finally {
    for (const f of [`${stem}.jpg`, `${stem}-small.jpg`]) { try { unlinkSync(f); } catch { /* not written */ } }
  }
}

function _originOf(url) {
  try { return new URL(String(url || "")).origin; } catch { return ""; }
}

// A tab's URL without its query and fragment: what the tab state of this server keys on.
function _tabUrlKey(rawUrl) {
  const raw = String(rawUrl || "");
  if (!raw) return "unknown";
  if (raw === "about:blank" || raw === "missing value") return raw;
  try {
    const parsed = new URL(raw);
    if (/^https?:$/.test(parsed.protocol)) return parsed.origin + parsed.pathname;
    return parsed.protocol ? parsed.protocol.replace(/:$/, "") + ":" : "unknown";
  } catch {
    return "unknown";
  }
}

// What a tool result or a log line shows of a tab's URL: _tabUrlKey with every path segment that
// looks like a credential masked (a signing link, a reset link, a document's capability id).
function _safeUrlForOutput(rawUrl) {
  const key = _tabUrlKey(rawUrl);
  if (!/^https?:\/\//.test(key)) return key;
  const origin = _originOf(key);
  return origin + redactPath(key.slice(origin.length));
}

// The URL a tab result reports: origin and path (`safeUrl`, the extension) or the whole URL (`url`).
function _tabResultUrl(value) {
  let v = value;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return ""; }
  }
  return v && typeof v === "object" ? String(v.safeUrl || v.url || v.requestedUrl || "") : "";
}

// Receipts this daemon rotated on the caller's behalf (a cross-origin safari_navigate) stay
// usable under their old name: callers routinely keep the first receipt they saw and ignore
// the fresh one in the navigate result (nine consecutive "not valid for this origin" failures
// in one session on 4.9.26). Whoever held the old capability held the tab. Every session that
// held it follows the alias, other clients of an HTTP daemon included (_getActiveReceipt), so an
// alias may only join two receipts of one tab: each rotation names the receipt it replaces.
const _receiptAliases = new Map(); // old token → newer token
function _aliasReceipt(oldToken, newToken) {
  if (!oldToken || !newToken || oldToken === newToken) return;
  // Every older name of the tab points straight at its newest receipt. As a chain of one link per
  // rotation, a receipt stopped resolving after eight (_receiptToken's hop limit): a handful of
  // cross-origin navigations in one tab.
  for (const [older, newer] of _receiptAliases) if (newer === oldToken) _receiptAliases.set(older, newToken);
  _receiptAliases.set(oldToken, newToken);
  if (_receiptAliases.size > 500) _receiptAliases.delete(_receiptAliases.keys().next().value);
}

// The origin a receipt is valid on: the page the extension reported with it (_sanitizeTabResult).
// safari_navigate rotates a receipt only when the tab lands off that origin. Judged by the URL
// safari.js holds instead (another tab's when the call names its tab by receipt, unknown after a
// switch the extension served, stale after a navigation it served), a navigate that stayed on the
// receipt's origin counted as a change and retired the receipt the caller kept.
const _receiptOrigins = new Map(); // token → origin
function _noteReceiptOrigin(receipt, url) {
  const token = _receiptToken(receipt);
  const origin = _originOf(url);
  if (!token || !origin) return;
  _receiptOrigins.set(token, origin);
  if (_receiptOrigins.size > 500) _receiptOrigins.delete(_receiptOrigins.keys().next().value);
}

function _receiptToken(value) {
  const raw = String(value || "");
  let token = "";
  if (/^[A-Za-z0-9_-]{24,}$/.test(raw)) token = raw;
  else {
    const legacy = raw.match(/(?:[?#&])mcp-tab=([A-Za-z0-9_-]{24,})(?:[&#]|$)/);
    token = legacy ? legacy[1] : "";
  }
  for (let hops = 0; token && _receiptAliases.has(token) && hops < 8; hops++) token = _receiptAliases.get(token);
  return token;
}

// A caller-supplied receipt is the documented way for a stateless caller to name its
// own tab ("Stateless callers can present a receipt" — extension/background.js). Only
// switch_tab and get_tab_receipt exposed it, so after an MCP reconnect — which mints a
// fresh session id and empties _activeReceipts — every other tool silently fell back to
// the user's front tab and tripped the ownership guard. Accepting it here restores that
// path, and adopting it as the session's active receipt keeps later calls working too.
function _explicitReceipt(args) {
  const token = _receiptToken(args?.receipt || "");
  if (!token) return {};
  // A receipt that names another tab makes that tab the current one, so safari.js has to follow.
  // Otherwise its AppleScript fallback ran in the tab the session had before, or, for a session
  // re-initialised after a reconnect (no tab of its own yet), in the front document: the tab the
  // user is looking at. The extension marks the receipt's tab when AppleScript first needs it.
  if (token !== _getActiveReceipt()) safari.setActiveTabFromExtension(null, null);
  _setActiveReceipt(token);
  return { receipt: token };
}

/** The selector of what a call names, for a tool that cannot do without. */
function _aim(tool, args) {
  if (!args.ref && !args.selector) throw new Error(`Nothing ran. ${tool} needs a ref from safari_snapshot, or a selector.`);
  return args.ref ? safari.refSelector(args.ref) : args.selector;
}

// The session's current tab: its receipt, or "" for a tab picked without one (an index
// switch, a tab opened without a receipt), which the extension resolves from its own
// cache. No entry means the session has no current tab — it was closed.
const _activeReceipts = new Map();
function _receiptSessionKey() {
  return `${SESSION_ID}:${currentSessionId()}`;
}
// Resolved on every read: another client of an HTTP daemon can rotate this session's receipt
// after it was stored, and the extension then knows only the new one.
function _getActiveReceipt() {
  return _receiptToken(_activeReceipts.get(_receiptSessionKey()));
}
function _setActiveReceipt(receipt) {
  _activeReceipts.set(_receiptSessionKey(), _receiptToken(receipt));
}
function _clearActiveReceipt() {
  _activeReceipts.delete(_receiptSessionKey());
}

// Commands that name no tab; every other command targets the session's current tab.
const _UNTARGETED_COMMANDS = new Set(["new_tab", "list_tabs", "switch_tab", "reload_extension"]);

// In a named profile, a command with no receipt from a session whose current tab was closed
// went to the extension's guess — its cached tab, else the session's newest — and with
// several tabs open that guess read another query's page (geo-audit, 24.9.26). A current
// tab, or a single open tab, is never ambiguous; only this case is refused.
function _refuseUnnamedTab(extensionType, extensionPayload) {
  if (!_preferAppleScript || _UNTARGETED_COMMANDS.has(extensionType)) return;
  if (_receiptToken(extensionPayload?.receipt) || _activeReceipts.has(_receiptSessionKey())) return;
  const open = _sessionTabs(_receiptSessionKey()).length;
  if (open < 2) return;
  throw new Error(
    `Tab safety: this session's current tab was closed and ${open} of its tabs are still open, ` +
    `so "${extensionType}" does not say which one to use. Pass that tab's receipt ` +
    "(from safari_new_tab or safari_list_tabs), or pick it with safari_switch_tab."
  );
}

function _sanitizeTabResult(value) {
  let normalized = value;
  if (typeof normalized === "string") {
    try { normalized = JSON.parse(normalized); } catch { return normalized; }
  }
  if (Array.isArray(normalized)) return normalized.map(_sanitizeTabResult);
  if (!normalized || typeof normalized !== "object") return normalized;
  const safeUrl = _safeUrlForOutput(normalized.safeUrl || normalized.url || normalized.requestedUrl || "");
  const receipt = _receiptToken(normalized.receipt || normalized.receiptUrl || "");
  // The extension hands every receipt out here, with the page it is valid on.
  _noteReceiptOrigin(receipt, safeUrl);
  return {
    ...(normalized.index !== undefined ? { index: normalized.index } : {}),
    ...(normalized.tabIndex !== undefined ? { tabIndex: normalized.tabIndex } : {}),
    // ponytail: list_tabs echoes every tab of the window; empty titles, "active:false" and
    // 200-char titles were roughly a third of its bytes (p90 5KB, max 30KB per call).
    ...(normalized.title ? { title: String(normalized.title).slice(0, 80) } : {}),
    ...(safeUrl !== "unknown" ? { safeUrl } : {}),
    ...(receipt ? { receipt } : {}),
    ...(normalized.active ? { active: true } : {}),
    ...(normalized.owned !== undefined ? { owned: !!normalized.owned } : {}),
    ...(normalized.clicked !== undefined ? { clicked: !!normalized.clicked } : {}),
    ...(normalized.popupOpened !== undefined ? { popupOpened: !!normalized.popupOpened } : {}),
    ...(normalized.note ? { note: String(normalized.note) } : {}),
  };
}

// After a navigation, the session's current page is the URL it asked for. safari.navigate() records
// one for the AppleScript path, but a navigation the extension served left safari.js holding the URL
// the tab had left, which the tool then released: without SAFARI_PROFILE every later write of that
// client was judged by a URL it no longer owned, and refused (#172). The requested URL, not the one
// the page reports: extensionOrFallback has already claimed it, while a redirect target is the
// site's choice (see run_script's newTab). Skipped when a call alongside has made another tab the
// session's current one: the navigated page is not that tab's.
function _pinNavigatedUrl(url, usedReceipt) {
  const token = _receiptToken(usedReceipt);
  for (const info of _openedTabs.values()) if (token && _receiptToken(info.receipt) === token) info.wentTo = url; // its claim goes along
  if (token !== _getActiveReceipt()) return;
  safari.setActiveTabURL(url);
}

// A receipt is bound to the origin it was minted on, so a cross-origin navigation the
// caller itself asked for used to strand every following call ("not valid for this
// origin", ~80×/week). The caller chose the destination, so rotating here is safe —
// hand back the new receipt instead of letting the caller discover the trap. Every
// navigation a caller asks for goes through here: safari_navigate, safari_navigate_and_read,
// run_script's navigate and navigateAndRead steps, and _historyNavigation below. `usedReceipt`
// is the receipt the navigation carried, read before it waited: a call alongside that names
// another tab makes that tab the session's current one, and the rotation has to name the tab
// that navigated.
// navigate_and_read answers with its page as a JSON string; a rotated result is an object.
async function _rotateReceiptAfterNavigate(result, usedReceipt, oldUrl) {
  let page = result;
  if (typeof page === "string") {
    try { page = JSON.parse(page); } catch { return result; }
  }
  const landed = page && typeof page === "object" ? page.url : "";
  // The origin of the receipt the navigation carried: extensionOrFallback sends the newest one.
  if (!landed || !usedReceipt || _originOf(landed) === (_receiptOrigins.get(_receiptToken(usedReceipt)) || _originOf(oldUrl))) {
    return result;
  }
  try {
    // Named for the alias below, as run_script getReceipt names it (see _receiptAliases).
    const fresh = _sanitizeTabResult(await extensionOrFallback(
      "get_tab_receipt", { ..._explicitReceipt({ receipt: usedReceipt }) }, () => null
    ));
    if (fresh?.receipt) {
      _aliasReceipt(_receiptToken(usedReceipt), fresh.receipt); // the receipt extensionOrFallback sent
      _setActiveReceipt(fresh.receipt);
      return { ...page, receipt: fresh.receipt };
    }
  } catch { /* the navigation itself succeeded — a failed rotation must not fail the tool */ }
  return result;
}

// Back, forward and reload, for their tools and for run_script's steps. They land on another origin
// too: the site before an outbound link, the login a reload is sent to.
async function _historyNavigation(extensionType, payload, receipt, fallbackFn) {
  const oldUrl = safari.getActiveTabURL();
  const usedReceipt = _receiptToken(receipt || _getActiveReceipt());
  const result = await extensionOrFallback(
    extensionType, { ...payload, ..._explicitReceipt({ receipt: usedReceipt }) }, fallbackFn
  );
  return _rotateReceiptAfterNavigate(result, usedReceipt, oldUrl);
}

/**
 * Whether the answer of `tool` says that it did nothing, or not all that it was asked. No step after that may run: it was
 * meant for a page on which this one was done. The words are those of the extension and of the page scripts.
 */
function _isBatchSemanticFailure(result, tool) {
  if (Array.isArray(result)) return result.some((part) => _isBatchSemanticFailure(part, tool));
  if (result && typeof result === "object") return result.ok === false;
  if (typeof result !== "string") return false;
  // A form answers with a line for each of its fields. In any other answer a later line is the page's own, such as the text
  // of the button that was pressed. A tool that answers in JSON says it as the error with which that begins.
  const lines = /^(?:safari_fill_form|fillForm)$/.test(tool) ? result.split("\n") : [result.trimStart().split("\n")[0].replace(/^\{"error":"/, "")];
  const words = [
    // What it was to work on is not there.
    /^\s*(?:(?:Element|Tab|Text|Source|Target) not found|Not found|No click target|No (?:focused )?element|No code editor found|TIMEOUT)\b/i,
    // It is there, and cannot be used.
    /^\s*(?:Element (?:not visible|is DISABLED|is not fillable)|ERROR: Closure)\b/i,
    // It took nothing, or shows something else than it was given.
    /^\s*(?:Not filled|Typed 0 chars|The field took nothing|The text was given to the editor|NO PREVIEW|Deleted \d+ of \d+)\b/i,
    /^\s*Selected:\s*(?:\(index -1\))?\s*$/i,
    /^\s*(?:(?:Content|rel=dialog) click failed|rel=dialog handler did not claim)\b/i,
    // Where there is no record and no cookie yet, a call that clears all of them has what it wants.
    /^\s*Nothing was (?!recorded\b|deleted: the page's scripts see no cookie\.)/i,
  ];
  return lines.some((line) => words.some((word) => word.test(line)));
}

function _asPage(result) {
  if (typeof result !== "string") return result;
  try { return JSON.parse(result); } catch { return { text: result }; }
}

// What a tool that gives the text of a page gives for a tab that shows a PDF: the text of that (pdf-text.js).
async function _withPdfText(result, receipt, most = READ_FETCH_CHARS) {
  const page = _asPage(result);
  if (!showsPdf(page?.text)) return result;
  const target = { ..._explicitReceipt({ receipt }), url: page.url };
  const { title, text } = await textOfTab(async (from) => {
    try {
      const part = _asPage(await extensionOrFallback("read_file", { ...target, from }, () => safari.fileInTab(page.url, from)));
      return part.text ? { error: part.text } : part;
    } catch (error) {
      if (error.code) throw error;
      return { error: /Unknown command/.test(error.message) ? "the Safari extension is too old for that: update the Safari MCP app"
        : error.message.replace(/^safari_read_file: (?:execInTabIsolated failed: )?/, "") };
    }
  }, { most });
  return { ...page, title: page.title || title || "", text };
}

/**
 * One command of the extension has half a minute, so a longer search is made of several. Up to this long it is one, and
 * what was sent together with it comes after its end.
 */
const _SEARCH_PIECE_MS = 10000;

async function _scrollToElement({ selector, text, block, timeout }, receipt = {}) {
  if (!selector && !String(text ?? "").trim()) throw new Error("Nothing was scrolled: say what to scroll to, with `selector` or `text`.");
  // The time is named also when the call names none: an older extension says it in its answer without knowing it.
  const whole = timeout || 10000;
  const notYet = /^Timeout: text not found within \d+ms/;
  for (let left = whole, further = false; ; further = true) {
    const piece = { selector, text, block, timeout: Math.min(left, _SEARCH_PIECE_MS), ...(further && { further }) };
    const said = await extensionOrFallback("scroll_to_element", { ...piece, ...receipt }, () => safari.scrollToElement(piece));
    left -= piece.timeout;
    if (left <= 0 || !notYet.test(said)) return String(said).replace(notYet, `Timeout: text not found within ${whole}ms`);
  }
}

async function _runExtensionBatchAction(action, args = {}) {
  const mySession = `${SESSION_ID}:${currentSessionId()}`;
  const normalize = (value) => {
    if (typeof value !== "string") return value;
    try { return JSON.parse(value); } catch { return value; }
  };
  const syncResultUrl = (value, fallbackUrl = "") => {
    const normalized = normalize(value);
    const landedUrl = normalized && typeof normalized === "object" && normalized.url
      ? normalized.url
      : fallbackUrl;
    if (landedUrl) {
      safari.setActiveTabURL(landedUrl);
      _addOwnedURL(landedUrl);
    }
    return normalized;
  };

  switch (action) {
    case "newTab": {
      // Under the session's tab cap, as safari_new_tab opens: close the session's oldest tab when it
      // already has MAX_TABS, then open. The step recorded its tab but closed none, so a batch of seven
      // newTab steps left seven tabs where seven safari_new_tab calls leave six, and the session stayed
      // over the cap (safari_new_tab closes at most one per call). The close goes through the extension,
      // so the profile's worker gets its wake cycle first, as in safari_new_tab.
      const call = { waited: 0 };
      if (_preferAppleScript) await _untilExtensionIsBack("new_tab", call);
      const evicted = await _evictOldestTab(mySession);
      const requestedUrl = String(args.url || "");
      let viaAppleScript = false;
      const raw = await extensionOrFallback(
        "new_tab", { url: requestedUrl },
        () => { viaAppleScript = true; return safari.newTab(requestedUrl); },
        call
      );
      const value = _sanitizeTabResult(normalize(raw));
      if (value && typeof value === "object" && value.tabIndex) {
        safari.setActiveTabIndex(value.tabIndex);
        _trackTab(value.tabIndex, requestedUrl, mySession, viaAppleScript ? safari.getActiveTabMarker() : "", value.receipt);
        _setActiveReceipt(value.receipt);
      }
      const trackUrl = requestedUrl || "about:blank";
      if (trackUrl) {
        safari.setActiveTabURL(trackUrl);
        _addOwnedURL(trackUrl);
      } else {
        _markBlankTabOpened();
      }
      // safari.js still holds the marker of the last tab AppleScript opened; its fallback
      // would go back there.
      if (!viaAppleScript) safari.setActiveTabFromExtension(value?.tabIndex, trackUrl);
      // Name the tab the cap closed, as safari_new_tab does.
      return evicted && value && typeof value === "object" ? { ...value, ..._evictionReport(evicted, value.note) } : value;
    }

    case "switchTab": {
      const index = args.index === undefined ? undefined : Number(args.index);
      const receipt = _receiptToken(args.receipt || args.receiptUrl || args.url || "");
      if ((args.receipt || args.receiptUrl || args.url) && !receipt) {
        throw new Error("Tab safety: switchTab requires an extension-issued receipt");
      }
      if (!receipt && (!Number.isInteger(index) || index < 1)) {
        throw new Error("switchTab requires a positive index or an extension-issued receipt");
      }
      if (index !== undefined && (!Number.isInteger(index) || index < 1)) {
        throw new Error("switchTab index must be a positive integer when provided");
      }
      let viaAppleScript = false;
      const raw = await extensionOrFallback(
        "switch_tab",
        receipt ? { ...(index ? { index } : {}), receipt } : { index },
        () => {
          if (receipt) throw _receiptNeedsExtension("switch_tab");
          viaAppleScript = true;
          return safari.switchTab(index);
        }
      );
      const value = _sanitizeTabResult(raw);
      const resolvedIndex = value?.tabIndex || index;
      if (resolvedIndex) safari.setActiveTabIndex(resolvedIndex);
      // Point the AppleScript fallback at this tab, not the last one AppleScript claimed. Its
      // URL is left unknown rather than set to the reported one: this path never registered
      // that URL, so the ownership guard would start refusing the steps after it.
      if (!viaAppleScript && value && typeof value === "object") safari.setActiveTabFromExtension(resolvedIndex, null);
      // A switch by index that returns no receipt still makes that tab the current one.
      // Keeping the previous tab's receipt sent every later step back to the previous tab.
      if (value && typeof value === "object") _setActiveReceipt(value.receipt || receipt);
      return value;
    }

    case "listTabs":
      return _sanitizeTabResult(await extensionOrFallback("list_tabs", {}, () => safari.listTabs()));

    case "getReceipt": {
      // A receipt that is not one (a token cut short, the advice's "<old receipt>" left in) fell
      // through to the current tab's receipt, and the step rotated that tab instead.
      if (args.receipt && !_receiptToken(args.receipt)) {
        throw new Error("Tab safety: getReceipt requires an extension-issued receipt");
      }
      const previous = _receiptToken(args.receipt || _getActiveReceipt());
      // The payload names the receipt aliased below. extensionOrFallback would otherwise attach the
      // session's receipt as it stands after its own awaits, which a call running alongside can change.
      const value = normalize(await extensionOrFallback(
        "get_tab_receipt", previous ? { receipt: previous } : {},
        () => {
          throw new Error("getReceipt: the Safari extension did not hand back a new receipt (the server log has its " +
            "reason; safari_doctor shows whether it is connected). AppleScript touched no tab.");
        }
      ));
      const safeValue = _sanitizeTabResult(value);
      // The rotated tab is now the current one. Its URL stays unknown in safari.js: a receipt
      // is rotated because the tab left the origin this session registered.
      if (safeValue?.index) safari.setActiveTabFromExtension(safeValue.index, null);
      if (safeValue?.receipt) {
        // Rotation retires the old token. Keep it resolving to the new one, as navigate does,
        // so the tab stays reachable — and closable by the tab cap — by the name it was opened with.
        _aliasReceipt(_receiptToken(previous), safeValue.receipt); // the receipt extensionOrFallback sent
        _setActiveReceipt(safeValue.receipt);
      }
      return safeValue;
    }

    case "closeTab": {
      const index = args.index == null ? undefined : Number(args.index);
      // An index that is not a tab number (0, -1, 1.5, "abc") was dropped here or ignored by the
      // extension, and the close took the current tab. switchTab refuses one, as closeOwnTab does
      // without a profile.
      if (index !== undefined && (!Number.isInteger(index) || index < 1)) {
        throw new Error("Tab safety: closeTab index must be a positive integer when provided");
      }
      // As in safari_close_tab: a receipt that is not one is refused, not read as the current tab's.
      const supplied = args.receipt || args.receiptUrl || args.url || "";
      const receipt = supplied ? _receiptToken(supplied) : _getActiveReceipt();
      if (supplied && !receipt) throw new Error("Tab safety: closeTab requires an extension-issued receipt");
      const closesCurrent = !receipt || receipt === _getActiveReceipt();
      const raw = await extensionOrFallback(
        "close_tab", { ...(index ? { index } : {}), ...(receipt ? { receipt } : {}) },
        () => {
          if (receipt) throw _receiptNeedsExtension("close_tab");
          return safari.closeOwnTab(index);
        }
      );
      if (/^Tab not found/.test(String(raw))) return normalize(raw);
      // A named profile closes through the extension only: the tab that closed is the receipt's.
      _untrackClosedTab({ receipt });
      if (closesCurrent) {
        safari.setActiveTabIndex(null);
        safari.setActiveTabURL(null);
        _clearActiveReceipt();
      }
      return normalize(raw);
    }

    case "navigate": {
      const url = String(args.url || "");
      if (!url) throw new Error("navigate requires url");
      const oldUrl = safari.getActiveTabURL();
      const usedReceipt = _getActiveReceipt();
      const raw = await extensionOrFallback(
        "navigate", { url, timeout: args.timeout, ..._explicitReceipt({ receipt: usedReceipt }) },
        () => safari.navigate(url)
      );
      return _rotateReceiptAfterNavigate(syncResultUrl(raw, url), usedReceipt, oldUrl);
    }

    case "navigateAndRead": {
      const url = String(args.url || "");
      if (!url) throw new Error("navigateAndRead requires url");
      const oldUrl = safari.getActiveTabURL();
      const usedReceipt = _getActiveReceipt();
      const raw = await extensionOrFallback(
        "navigate_and_read", { url, maxLength: args.maxLength, timeout: args.timeout, ..._explicitReceipt({ receipt: usedReceipt }) },
        async () => { await safari.navigate(url); return safari.readPage({ maxLength: args.maxLength }); }
      );
      safari.setActiveTabURL(url);
      return _withPdfText(await _rotateReceiptAfterNavigate(normalize(raw), usedReceipt, oldUrl), usedReceipt, args.maxLength || 50000);
    }

    case "readPage": {
      const page = await extensionOrFallback(
        "read_page", { selector: args.selector, maxLength: args.maxLength },
        () => safari.readPage(args)
      );
      return normalize(args.selector ? page : await _withPdfText(page, "", args.maxLength || 50000));
    }

    case "snapshot": {
      const gen = safari.getNextSnapshotGen();
      const result = redactLinks(await extensionOrFallback(
        "snapshot", { selector: args.selector, gen },
        () => safari.takeSnapshot({ selector: args.selector, _gen: gen })
      ));
      safari.stepOverRefsOf(result);
      return result;
    }

    case "getElementInfo":
      return normalize(await extensionOrFallback(
        "get_element", { selector: args.selector },
        () => safari.getElementInfo(args)
      ));

    case "querySelectorAll":
      return normalize(await extensionOrFallback(
        "query_all", { selector: args.selector, limit: args.limit },
        () => safari.querySelectorAll(args)
      ));

    case "waitFor":
      return await extensionOrFallback(
        "wait_for", { selector: args.selector, text: args.text, timeout: args.timeout },
        () => safari.waitFor(args)
      );

    case "waitForTime": {
      const ms = Math.max(0, Math.min(Number(args.ms) || 0, 30000));
      await new Promise((resolve) => setTimeout(resolve, ms));
      return `Waited ${ms}ms`;
    }

    case "click":
      return await extensionOrFallback(
        "click", { ref: args.ref, selector: args.selector, text: args.text, x: args.x, y: args.y },
        () => safari.click(args)
      );

    case "clickAndOpenPopup": {
      const selector = typeof args.selector === "string" && args.selector ? args.selector : "";
      const ref = typeof args.ref === "string" && args.ref ? args.ref : "";
      if ((selector ? 1 : 0) + (ref ? 1 : 0) !== 1) {
        throw new Error("clickAndOpenPopup requires exactly one of selector or ref");
      }
      const raw = await extensionOrFallback(
        "click_open_popup", { ...(selector ? { selector } : { ref }) },
        () => { throw new Error("clickAndOpenPopup requires a verified Safari profile extension"); }
      );
      return _sanitizeTabResult(normalize(raw));
    }

    case "fill":
      return await extensionOrFallback(
        "fill", { selector: args.ref ? safari.refSelector(args.ref) : args.selector, value: args.value },
        () => safari.fill(args)
      );

    case "fillForm":
      return await _pageTool("fill_form", args, () => safari.fillForm(args, _fillerOfEditors(args)), _PAGE_TOOLS.get("fill_form"));

    case "clearField":
      return await extensionOrFallback(
        "clear_field", { selector: args.selector },
        () => safari.clearField(args)
      );

    case "typeText":
      return await extensionOrFallback(
        "type_text", { text: args.text, selector: args.ref ? safari.refSelector(args.ref) : args.selector },
        () => safari.typeText(args)
      );

    case "selectOption":
      return await extensionOrFallback(
        "select_option", { selector: args.ref ? safari.refSelector(args.ref) : args.selector, value: args.value },
        () => safari.selectOption(args)
      );

    case "pressKey":
      return await _withCopied(args, await extensionOrFallback(
        "press_key", { key: safari.domKeyName(args.key), modifiers: args.modifiers },
        () => safari.pressKey(args)
      ));

    case "scroll":
      return await extensionOrFallback(
        "scroll", { direction: args.direction, amount: args.amount },
        () => safari.scroll(args)
      );

    case "scrollTo":
      return await extensionOrFallback(
        "scroll_to", { x: args.x, y: args.y },
        () => safari.scrollTo(args)
      );

    case "scrollToElement":
      return await _scrollToElement(args);

    case "hover":
      return await extensionOrFallback(
        "hover", { selector: args.ref ? safari.refSelector(args.ref) : args.selector, x: args.x, y: args.y },
        () => safari.hover(args)
      );

    case "evaluate":
      return normalize((await _evaluateScript({ script: args.script })).value);

    case "reload":
      return syncResultUrl(await _historyNavigation("reload", { hard: args.hard }, "", () => safari.reload(args.hard)));

    case "goBack":
      return syncResultUrl(await _historyNavigation("go_back", {}, "", () => safari.goBack()));

    case "goForward":
      return syncResultUrl(await _historyNavigation("go_forward", {}, "", () => safari.goForward()));

    default:
      throw new Error(`Unsupported extension batch action: ${action}`);
  }
}

// The run_script steps whose result names the page a tab is on, or a frame of it: that URL is masked as
// the tools mask it (url-redact.js). Other steps return what the batch asked to read.
const _PAGE_URL_STEPS = new Set([
  "navigate", "navigateAndRead", "readPage", "reload", "goBack", "goForward",
  "newTab", "switchTab", "listTabs", "getReceipt", "clickAndOpenPopup",
  "clickAndWait", "fillAndSubmit", "analyzePage", "querySelectorAll",
]);
function _redactStepResult(action, result) {
  if (action === "getAccessibilityTree" || action === "detectForms") return redactLinks(result);
  // A click that followed a link, as safari_click has it.
  if (action === "click" && typeof result === "string") return result.replace(/^(Navigated to: )(\S+)/, (_, lead, url) => lead + redactUrl(url));
  return _PAGE_URL_STEPS.has(action) ? redactUrlFields(result) : result;
}

// Tab-ownership assertion — shared by extensionOrFallback AND the tools that bypass it
// (safari_run_script, native_*). Throws if the operation would land on a tab this MCP
// session didn't open. Read-only / tab-management ops (in _noOwnershipCheck) are exempt.
// A session with no tab of its own may only read: without one, AppleScript acts on the
// front document, the tab the user is looking at.
function _assertTabOwnership(opType, extensionPayload = {}) {
  if (_noOwnershipCheck.has(opType)) return;
  // Closing is the one op the opt-in never unlocks (#92, condition 2). Adoption makes a
  // user's tab writable, not disposable — a wrong close costs work that cannot be undone
  // (#68). Checked before every early return so the batch action and the tool share it.
  // The session's marker on the tab says it was adopted, not its URL: the tab keeps that
  // marker wherever it navigates, and another tab on the same URL does not carry it.
  if (opType === "close_tab" && safari.isActiveTabAdopted()) {
    const msg = `⚠️ Tab safety: refusing "close_tab" — this tab was adopted from you via SAFARI_MCP_ALLOW_USER_TABS, not opened by this MCP session. Close it yourself, or open your own tab with safari_new_tab.`;
    console.error(`[Safari MCP] ${msg}`);
    throw new Error(msg);
  }
  // In a named profile the extension is the authority. A bearer receipt may be
  // presented after a stateless reconnect; only the extension can validate its exact
  // tab binding, freshness, digest, and origin.
  if (_preferAppleScript && _receiptToken(extensionPayload.receipt || _getActiveReceipt())) return;
  // A rotation that names its receipt touches no page and never falls back to AppleScript, so the
  // extension alone judges it, as a profile does every receipt. Without a profile, the URL safari.js
  // holds can be where a redirect took the tab during an AppleScript load, which the session never
  // registered, or, after safari_navigate, the URL the tab left, which the navigation released: this
  // check refused the rotation on both.
  if (opType === "get_tab_receipt" && _receiptToken(extensionPayload.receipt)) return;
  const currentUrl = safari.getActiveTabURL();
  // An adopted tab (#92) is the session's target even though the session opened nothing.
  if (safari.isActiveTabAdopted()) {
    console.error(`[Safari MCP] "${opType}" on ${_safeUrlForOutput(currentUrl)} (user tab, opted-in)`);
    return;
  }
  // Asked of THIS session: whether it opened, claimed or adopted a tab (safari.js records that per
  // session, for AppleScript's tabs and the extension's alike), or names one by the receipt passed
  // with this call — a session with no state of its own yet, such as a subagent or the same agent
  // after a reconnect. The extension applies the same rule on its own path (handleCommand in
  // extension/background.js). It was asked of _ownedTabURLs and _openedTabs, which hold every
  // session's tabs in this process, and through owned-tabs.json every process's, so a tab opened
  // anywhere on the machine let a session that had none write, into the user's tab.
  if (!_receiptToken(extensionPayload.receipt) && !safari.hasOwnedTab()) {
    const msg = `⚠️ Tab safety: refusing "${opType}" — this MCP session has no tab of its own, so it would act on the tab in front, which is the user's. Open one with safari_new_tab, or pass the receipt of a tab you opened, with the call or to safari_switch_tab (a receipt survives reconnects and restarts).`;
    console.error(`[Safari MCP] ${msg}`);
    throw new Error(msg);
  }
  // A blank tab has no URL to own; the current tab of a session that has one is its own.
  const blank = currentUrl === 'about:blank' || currentUrl === 'missing value';
  if (currentUrl && !blank && !_isURLOwned(currentUrl)) {
    const msg = `⚠️ Tab safety: refusing "${opType}" — current tab (${_safeUrlForOutput(currentUrl)}) was not opened by this MCP session. Use safari_new_tab or safari_switch_tab to target your own tab.`;
    console.error(`[Safari MCP] ${msg}`);
    throw new Error(msg);
  }
}

// ========== A TAB THAT MOVED ON ==========
// A receipt is for the site its tab showed when it was issued, so a redirect, a login page or a followed link ends it.
// The caller did nothing wrong and holds the only name of its tab: the server renews the receipt by itself, and the old
// name keeps working (_receiptAliases). A read, a wait, a close and a navigation then go on at the new address without
// asking, and so does the first command after the tab was sent somewhere, which was meant for wherever that address
// leads. Any other command was meant for the page the caller last saw, and is not repeated on another site.
const _FOLLOWS_ITS_TAB = new Set([..._noOwnershipCheck, "wait_for", "close_tab", "navigate", "navigate_and_read"]);
// Their replies name the page, or there is none left to name.
const _SAYS_WHERE_THE_TAB_IS = new Set(["close_tab", "navigate", "navigate_and_read", "switch_tab"]);

// The receipts of the tabs that were sent somewhere and have not told a caller since what they show (_noteWhatWasSeen).
const _unseenTabs = new Set();
const _namesOf = (names, receipt) => [...names].filter((name) => _receiptToken(name) === receipt);

const _tabError = (text, ran = "no") => Object.assign(new Error(`Tab safety: ${text}`), { code: "TAB", ran });

// `op` was sent to the tab of `receipt` and refused with `refusal`. Returns the receipt to send it with again, or throws
// what the caller should hear. `moves`: how often the tab moved during this call. `ran`: a page tool had already worked in
// the tab. `sentIt`: and sent it there itself, by the click or the form the caller asked for. `marking`: safari.js is waiting
// for a marker on the tab.
async function _followTab(op, receipt, refusal, { moves = 1, ran = false, sentIt = false, marking = false } = {}) {
  const reason = String(refusal?.message || refusal);
  // A call alongside may have renewed the receipt while this command was on its way.
  const renewed = _receiptToken(receipt) !== receipt;
  if (!/not valid for this origin/.test(reason) && !(renewed && /no record of that receipt/.test(reason))) {
    const closed = /no record of that receipt|the receipt's tab is closed/.test(reason) && _howItClosed(receipt);
    if (!closed) throw refusal;
    throw Object.assign(_tabError(`nothing ran. That tab was closed ${closed}. Open the address again with safari_new_tab.`), { closed });
  }
  // A wait of safari_run_script looks with a page script as well, and follows its tab as safari_wait_for does.
  const { call, look, wall } = sessionCtx.getStore() || {};
  const follows = _FOLLOWS_ITS_TAB.has(op) || call?.op === "wait_for";
  const goesOn = sentIt || (!ran && (follows || _namesOf(_unseenTabs, _receiptToken(receipt)).length > 0));
  const from = _receiptOrigins.get(receipt);
  const { fresh, now } = await _renewReceipt(receipt, from, marking);
  const to = now || _receiptOrigins.get(fresh) || "another site";
  if (!_SAYS_WHERE_THE_TAB_IS.has(op)) wall?.site(to, ran || sentIt); // those leave the page they find
  const moved = `moved ${from ? `from ${from} ` : ""}to ${to}`;
  const thenDo = (advice) => (look ? "" : ` Your receipt works again; ${advice}.`); // the tab of a look closes with it
  // A person who signs in goes over many sites, and a wait goes along.
  if (moves > (op === "wait_for" ? 60 : 3)) {
    throw _tabError(`nothing ran. The tab keeps moving from one site to the next (now ${to}). Wait for the page with safari_wait_for, then repeat the call.`);
  }
  if (ran && !goesOn) {
    throw _tabError(`safari_${op} ran only in part. The tab ${moved} while it was at work.${thenDo("look at the page before you repeat the call")}`, "maybe");
  }
  if (!goesOn) {
    throw _tabError(`nothing ran. The tab ${moved} since your last call (a redirect or a login page).${thenDo("repeat the call if that is the page you mean")}`);
  }
  if (call && !sentIt && !_SAYS_WHERE_THE_TAB_IS.has(op)) call.moved = { from: call.moved ? call.moved.from : from, to };
  return fresh;
}

// One renewal of a receipt at a time. The extension retires the old one with it, so a second renewal asked for alongside
// would be refused, as would be one that comes after safari_navigate has renewed the receipt.
const _renewals = new Map();
function _renewReceipt(receipt, from, marking, sessionId = `${SESSION_ID}:${currentSessionId()}`) {
  const known = () => (_receiptToken(receipt) !== receipt ? { fresh: _receiptToken(receipt) } : null);
  if (known()) return known();
  if (_renewals.has(receipt)) return _renewals.get(receipt);
  const renewal = (async () => {
    let reason = "the extension gave no new one";
    try {
      const issued = _sanitizeTabResult(await sendToExtension("get_tab_receipt", { receipt, sessionId }, 30000, { goesOn: true }));
      if (issued?.receipt) {
        _aliasReceipt(receipt, issued.receipt);
        // safari.js may hold an address of this tab that the session never registered, where a redirect took an
        // AppleScript load, and would refuse the next action for it. While it waits for a marker it holds none, and
        // would drop the marker with it.
        if (!marking && _getActiveReceipt() === issued.receipt) safari.setActiveTabFromExtension(issued.index, null);
        return { fresh: issued.receipt, now: issued.safeUrl };
      }
    } catch (error) {
      if (known()) return known();
      reason = String(error?.message || error);
      if (reason.includes("Tab safety:")) throw error;
    }
    throw _tabError(/Cannot issue a receipt for this tab URL/.test(reason)
      ? "nothing ran. The tab is on a page without a web address now, where no tool can reach it. Open the address again with safari_new_tab."
      : `nothing ran. The tab moved ${from ? `from ${from} ` : ""}to another site since your last call, and its receipt could not be renewed just now (${reason}). Repeat the call.`);
  })().finally(() => _renewals.delete(receipt));
  _renewals.set(receipt, renewal);
  return renewal;
}

// How a tab this server closed came to be closed: "4 min ago (a session keeps 6 tabs, and it was your oldest)". Empty for
// a tab it did not close: the person did, or the receipt was never issued.
function _howItClosed(receipt) {
  const { at, why } = _closedTabs.get(_namesOf(_closedTabs.keys(), receipt)[0]) || {};
  if (!at) return "";
  const minutes = Math.floor((Date.now() - at) / 60000);
  return `${minutes < 1 ? "less than a minute" : minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`} ago (${why})`;
}

// Whether the caller has heard what a tab shows, asked by _followTab. A tool that opens a page tells an address and a
// title at most; every other reply is about the page itself. An error tells nothing, except that there is no page yet
// or none at all: what comes there next is new to the caller.
const _SENDS_ITS_TAB_ON = new Set([
  "new_tab", "wait_for_new_tab", "click_and_open_popup", "click_and_wait", "navigate", "go_back", "go_forward", "reload",
]);
function _notSeenYet(receipt) {
  if (receipt) _unseenTabs.add(receipt);
  if (_unseenTabs.size > 500) _unseenTabs.delete(_unseenTabs.values().next().value);
}
function _noteWhatWasSeen(name, args, reply) {
  const op = name.replace(/^safari_/, "");
  if (op !== "new_tab" && ACTS_ON_NO_TAB.has(name)) return;
  const text = String(reply?.content?.[0]?.text ?? "");
  let named = args?.receipt;
  // These are about the tab that their reply names, when it names one.
  if (op === "new_tab" || op === "wait_for_new_tab" || op === "click_and_open_popup") {
    try { named = op === "wait_for_new_tab" ? text.match(/\. Its receipt: ([\w-]+)$/)[1] : JSON.parse(text).receipt; } catch { return; }
  }
  const receipt = _receiptToken(named) || _getActiveReceipt();
  if (!receipt) return;
  for (const one of _namesOf(_unseenTabs, receipt)) _unseenTabs.delete(one);
  // A click that followed a link answers "Navigated to: <address>".
  if (_SENDS_ITS_TAB_ON.has(op) || text.startsWith("Navigated to: ")) _notSeenYet(receipt);
}

// One call of a tool: what the wrapper in buildServer runs around every handler.
async function _runTool(name, handler, args, extra) {
  // `moved` is set by _followTab when the call went on at another site, `refused` by the marker of a tab that moved.
  const call = { op: name.replace(/^safari_/, ""), moved: null, refused: null };
  const itMoved = () => `The tab had moved ${call.moved.from ? `from ${call.moved.from} ` : ""}to ${call.moved.to}`;
  const itsReceipt = sessionCtx.getStore()?.look ? "" : "; its receipt still works";
  try {
    // It named a tab that nobody can tell, and every tool would have taken the session's current tab in its place.
    if (args?.receipt && !_receiptToken(args.receipt)) {
      throw _tabError("nothing ran. This is not a whole receipt. Pass it exactly as safari_new_tab returned it, or leave it out to use this session's current tab.");
    }
    // `signal` is aborted once the client takes this call back. Everything that waits on the way to Safari asks it.
    const signal = extra?.signal ?? sessionCtx.getStore()?.signal;
    const reply = await sessionCtx.run({ ...sessionCtx.getStore(), call, signal }, () => handler(args, extra));
    _noteWhatWasSeen(name, args, reply);
    if (!call.moved || !Array.isArray(reply?.content)) return reply;
    return { ...reply, content: [...reply.content, { type: "text", text: `${itMoved()}, so this call ran there${itsReceipt}.` }] };
  } catch (err) {
    // A tool that finds its tab through AppleScript says that the tab is lost; the extension said why.
    const lost = call.refused && /Tab tracking lost/.test(String(err?.message || err));
    const error = lost ? call.refused : await _explainScriptError(err);
    if (hasNoPage(error)) _notSeenYet(_receiptToken(args?.receipt) || _getActiveReceipt());
    if (call.moved && error?.message && error.code !== "TAB") error.message += ` ${itMoved()}${itsReceipt}.`;
    throw error;
  }
}

// Try the profile-verified extension first. Named profiles are extension-only:
// crossing to AppleScript would lose the extension's profile and tab-id proof.
// `options.drawInPage(sentPayload)`: the page draws itself instead of a capture. It runs in
// place of the capture whenever the screen is locked, and after it when the extension could
// not capture the tab in a profile session, where AppleScript is refused.
async function extensionOrFallback(extensionType, extensionPayload, fallbackFn, options = {}) {
  _refuseUnnamedTab(extensionType, extensionPayload);
  // Tab-ownership guard — extracted to _assertTabOwnership so run_script / native_* share it.
  _assertTabOwnership(extensionType, extensionPayload);
  // A navigation claims its destination before it starts, so a load that throws halfway still
  // leaves the tab reachable (safari_switch_tab recovery). Only once the guard has passed: the
  // callers used to claim it first, and the destination vouched for itself — on a clean machine
  // it was the one owned URL the guard looked for, and a refused call left it in owned-tabs.json.
  if (extensionType === "navigate" || extensionType === "navigate_and_read") _addOwnedURL(extensionPayload.url);

  // Safari may terminate an otherwise healthy profile worker between two tool
  // calls. If no command has been sent yet, waiting for its verified reconnect is
  // safe even for non-idempotent actions (click/fill): there is nothing to repeat.
  // When it does not come back, the call ends here and says that nothing ran.
  const call = { as: extensionType, reads: options.reads || _onlyReads(extensionType), waited: options.waited || 0 };
  if (_preferAppleScript) await _untilExtensionIsBack(extensionType, call);
  else if (!_extensionConnected) await _waitForExtensionToWake(extensionType);
  // Without a named profile a new tab gets a shorter grace. Safari suspends the worker now
  // and then, and an AppleScript tab opened in that gap has no receipt, which the extension
  // refuses once it is back. So when the extension served this daemon in the last two minutes,
  // wait up to ~10 s (one proxy primary check) for it; a daemon that never had it, or lost it
  // long ago, falls back at once. The timestamp lives on this function so the guard stays
  // self-contained. Idea and diagnosis from PR #190 by @kad-xyz.
  if (!_preferAppleScript && extensionType === "new_tab" && !_extensionConnected &&
      Date.now() - (extensionOrFallback.servedAt || 0) < 120000) {
    await _waitForVerifiedProfileExtension(10500, extensionType);
  }

  // ========== FOCUS PRESERVATION ==========
  // Safari AppleScript/extension can steal focus (bring Safari window to front).
  // Save the frontmost app before the operation and restore it after if Safari stole focus.
  // Set focusGuard flag so inner osascript/runJSLarge calls skip their own focus logic.
  const opStart = Date.now();
  const savedApp = _preferAppleScript ? null : await safari.saveFrontmostApp();
  safari.setFocusGuard(true);

  let result;
  let usedExtension = false;
  // The extension's evaluate ladder has a terminal state: every injection strategy was
  // refused. It announces itself as "Falling back to AppleScript", so the caller must
  // never be handed an empty value as if the script had simply returned nothing (#106).
  let hardCspBlock = false;
  let permissionDenied = false;
  let sentPayload = null;
  // On a locked screen the capture is never sent. captureVisibleTab of a tab Safari has not
  // painted since the lock does not settle, and while it hangs the extension answers no one,
  // on any tab: on 15.12.26 a background tab's capture timed out after 30 s, and every call
  // on that profile kept timing out for 3 more minutes, until the tab was closed. The page
  // draws itself through the extension's evaluate instead, in the tab the capture was for. So does a
  // page that is not on show as the caller wants it (options.behind, asked right before the capture).
  let lockedDraw = Boolean(options.drawInPage) && await safari.isScreenLocked();
  try {
    if (_extensionConnected && (!_preferAppleScript || _profileExtensionVerified)) {
      try {
        const t0 = Date.now();
        const activeReceipt = _getActiveReceipt();
        // Composite id: SESSION_ID alone is process-wide, so in HTTP-daemon mode every
        // MCP client looked like ONE extension session and could target another client's
        // cached tab (#76). currentSessionId() alone would collapse all stdio processes
        // into "_default" — so both parts are needed.
        // A receipt is an opaque capability, not a URL. Keep it out of page state and
        // attach it automatically only to commands that target the current logical tab.
        const attachActiveReceipt = !_UNTARGETED_COMMANDS.has(extensionType);
        const reloadHandoff = extensionType === "reload_extension" && _isExtensionHost
          ? _prepareReloadHttpWorkerHandoff()
          : null;
        const namedReceipt = _receiptToken(extensionPayload.receipt);
        const payload = {
          ...(attachActiveReceipt && activeReceipt ? { receipt: activeReceipt } : {}),
          ...extensionPayload,
          // A receipt named when the call started follows a rotation of its tab made while the call
          // waited above (by another client of an HTTP daemon): an alias joins receipts of one tab.
          ...(namedReceipt ? { receipt: namedReceipt } : {}),
          ...(reloadHandoff ? { reloadHandoff: reloadHandoff.token } : {}),
          sessionId: `${SESSION_ID}:${currentSessionId()}`,
        };
        const timeout = _commandTimeouts[extensionType] || 30000;
        sentPayload = payload;
        for (let moves = 1; ; moves++) {
          try {
            lockedDraw ||= Boolean(await options.behind?.(payload.receipt));
            result = lockedDraw
              ? await options.drawInPage(payload, call)
              : await sendToExtension(extensionType, payload, timeout, call);
            break;
          } catch (error) {
            if (reloadHandoff) _cancelReloadHttpWorkerHandoff(reloadHandoff);
            if (!payload.receipt || !/Tab safety:/.test(error?.message)) throw error;
            payload.receipt = await _followTab(extensionType, payload.receipt, error, { moves });
          }
        }
        // The ladder's own terminal marker. It was not in this list, so the fallback the
        // marker's text promises never actually ran and its text reached the caller as
        // the tool's value instead of as a failure (#106).
        // It is the whole reply of an evaluate, so it is matched as that and nowhere else. A
        // result is page text as often as not: matched anywhere in it, CSP wording read a page
        // that mentions Trusted Types as a blocked command, which a profile session then
        // refused and any other session ran a second time through AppleScript. Every other
        // command's failure arrives as a rejection, never as its result.
        hardCspBlock = extensionType === "evaluate" && _pageRefusedScripts(result);
        // The refusal covers the page's own world. The extension has a world of its own beside it, on
        // the same DOM, cookies and storage, and evaluate runs there when a frame is named (0 is the
        // page itself). AppleScript, where the user allowed it, sees the page's variables too.
        if (hardCspBlock && options.beside && payload.frame === undefined &&
            (_preferAppleScript || await safari.appleScriptJSAllowed() === false)) {
          const script = options.beside.script || payload.script;
          const beside = await sendToExtension("evaluate", { ...payload, script, frame: 0 }, timeout, call);
          if (!_pageRefusedScripts(beside)) {
            result = beside;
            hardCspBlock = false;
            options.beside.used = true;
          }
        }
        const isPermissionDenied = result === '__SCREENSHOT_PERMISSION_DENIED__';
        permissionDenied = isPermissionDenied;
        const isElementMiss = typeof result === 'string' && result.startsWith('Element not found');
        const isFailed = result === null || isElementMiss;
        if (isPermissionDenied) {
          console.error(`[Safari MCP] ${extensionType} permission denied (${Date.now() - t0}ms) — falling back to AppleScript`);
        } else if (hardCspBlock) {
          console.error(`[Safari MCP] ${extensionType} CSP blocked: ${result?.substring(0, 100)} (${Date.now() - t0}ms) — falling back to AppleScript`);
        } else if (isFailed && _nullMeansFailure.has(extensionType)) {
          if (isElementMiss && (_preferAppleScript || await safari.appleScriptJSAllowed() !== true)) {
            // In a profile-scoped session AppleScript is intentionally forbidden, and on a Mac
            // whose Safari refuses it page scripts it cannot look for the element either. Nor where
            // macOS does not let this server control Safari: it said there that the tab is lost. An
            // exhaustive DOM lookup returning no element is a semantic miss from a
            // healthy extension, not evidence that its backend disconnected. Preserve
            // the exact result so callers can correct their selector instead of hearing
            // that the extension gave no answer.
            console.error(`[Safari MCP] ${extensionType} semantic miss via extension: ${result} (${Date.now() - t0}ms)`);
            usedExtension = true;
          } else if (result === null && !call.reads) {
            // The page took the action and was gone before it could answer. Nobody does it a second time.
            throw lineError(emptyAnswer({ type: extensionType }), true);
          } else {
            console.error(`[Safari MCP] ${extensionType} extension failed: ${result} (${Date.now() - t0}ms)${_preferAppleScript ? "" : " — falling back to AppleScript"}`);
          }
        } else {
          const via = lockedDraw ? "drawn by the page through the extension" : "via extension";
          console.error(`[Safari MCP] ${extensionType} ${via} (${Date.now() - t0}ms)`);
          usedExtension = true;
        }
      } catch (err) {
        // A profile extension ownership refusal is a security boundary, not a
        // transient backend failure. Falling back to AppleScript here would bypass
        // the extension's tab-id proof and could switch to or mutate a user's tab.
        if (String(err?.message || err).includes("Tab safety:")) throw err;
        // The extension sent the action and could not learn its outcome: a busy page still has it
        // in line and runs it when it frees up. AppleScript waits in that same line, so it would
        // act a second time.
        if (/\(the page is not answering\)|refusing automatic retry/.test(err.message) &&
            /^(?:(?:double_|right_)?click|fill|press_key|type_text|clear_field|select_option|replace_editor)$/.test(extensionType)) {
          throw err;
        }
        // The page could not draw itself. The extension did answer, so its reason is the one to
        // give; without a profile, AppleScript below draws the page in its own way.
        if (lockedDraw && _preferAppleScript) throw err;
        // An answer says what happened, whether anything ran and what to do next: it goes on as it is.
        // Without a profile AppleScript does what surely did not run, and reads again what was only
        // read. What may have run is not done a second time, and nothing goes around the person: not
        // around a pause, a site they keep agents out of, or the websites Safari asks them about.
        // A tab without a page has none for AppleScript either.
        if (err.ran && (_preferAppleScript || err.ran !== "no" || isFinal(err))) throw err;
        // The extension answered, and this is what it said.
        if (_preferAppleScript) throw new Error(`safari_${extensionType}: ${err.message}`, { cause: err });
        // evaluate runs arbitrary side effects. Once the extension may have started the
        // script — the command reached it and did not come back with "did not start" —
        // AppleScript would run it a second time: every POST in it repeated.
        if (extensionType === "evaluate" && !call.reads && err?.dispatched !== false && !/evaluate did not start/.test(err.message)) {
          throw new Error(`safari_evaluate: ${err.message} — the script may already have run in the page, so it was not re-run through AppleScript`, { cause: err });
        }
        console.error(`[Safari MCP] ${extensionType}: not done through the extension — falling back to AppleScript`);
      }
    }
    if (usedExtension) extensionOrFallback.servedAt = Date.now();
    if (!usedExtension && _preferAppleScript && permissionDenied && options.drawInPage) {
      const t0 = Date.now();
      result = await options.drawInPage(sentPayload, call);
      usedExtension = true;
      console.error(`[Safari MCP] ${extensionType} drawn by the page through the extension (${Date.now() - t0}ms)`);
    }
    if (!usedExtension) {
      if (_preferAppleScript) {
        // The extension answered here, so naming it unavailable sent callers after a bridge
        // that worked (copilot.microsoft.com, 4-5.10.26: Trusted Types turn away its policy).
        if (hardCspBlock) {
          throw new Error(
            "safari_evaluate: this page's Content-Security-Policy refused every way to run a script string " +
            "(no eval, no inline script the extension can add), so the script did not run. A profile-scoped " +
            "session never falls back to AppleScript. Tools that run no script string still work here: " +
            "safari_read_page, safari_snapshot, safari_get_element, safari_click, safari_fill."
          );
        }
        // A named profile ends here, never in AppleScript. The page answered with nothing, or the
        // extension went in the moment before the command was sent.
        throw sentPayload
          ? lineError(emptyAnswer({ type: extensionType, reads: call.reads }), true)
          : lineError(noAnswer({ type: extensionType, dispatched: false, waited: call.waited, pollAgo: _pollAgo() }));
      }
      const t0 = Date.now();
      await _control.beforeAppleScript();
      result = await fallbackFn();
      console.error(`[Safari MCP] ${extensionType} via AppleScript (${Date.now() - t0}ms)`);
      // Both paths are now exhausted. An empty value here means the script never ran,
      // which is byte-identical to a script that legitimately returned nothing — and an
      // agent reads that as "no such element" and keeps building on it. Fail instead.
      if (hardCspBlock && (result === undefined || result === null)) {
        throw new Error(
          `safari_${extensionType}: this page refused every JavaScript injection strategy (CSP), ` +
          "and the AppleScript fallback returned nothing — the script did not run. " +
          "Reading the page still works here: safari_read_page, safari_snapshot, safari_get_element, safari_extract_links."
        );
      }
    }
  } finally {
    safari.setFocusGuard(false);
    // Restore focus in finally — even when the operation threw, Safari may have come to
    // the front mid-op and must be sent back, or the user is left staring at the
    // automation window with their keystrokes landing in it.
    //
    // ...BUT only for AppleScript ops. AppleScript raises Safari to the front itself,
    // so a restore correctly returns focus to wherever the user was. Extension ops run
    // as background JS injection and NEVER raise Safari — so if Safari is frontmost
    // after an extension op, it's because the USER switched into it mid-op. Restoring
    // then yanks Safari out from under them (the "VS Code jumps in front while I work
    // in Safari" bug), and the HID-idle guard can't catch it because a user who is
    // reading (not typing) looks idle. So skip restore entirely for extension ops.
    if (!usedExtension && savedApp) await safari.restoreFocusIfStolen(savedApp, opStart);
  }

  return result;
}

// The extension's own words for a page whose policy refused a script everywhere it tried: nothing ran.
// Only as the reply's opening words, since a script's own error may mention CSP too.
function _pageRefusedScripts(reply) {
  return typeof reply === "string" &&
    /^Error: (?:CSP blocked all strategies|eval is blocked by CSP in both MAIN and ISOLATED worlds)/.test(reply);
}

// An agent's script, for safari_evaluate, safari_eval_file and run_script: made into one a page can run, and
// its answer told apart (script-repair.js). A script that threw is an error here, and never a value that starts
// with "Error:". `beside`: the page refused the script, and it ran in the extension's world next to it.
async function _evaluateScript({ script, frame, ...args }, { reads = false } = {}) {
  const source = runnableScript(String(script ?? ""));
  const mark = newMark();
  const beside = { script: markedScript(source, mark) };
  const target = _explicitReceipt(args);
  const receipt = target.receipt || _getActiveReceipt();
  let inPage = frame === undefined;
  let value;
  try {
    value = await extensionOrFallback(
      "evaluate",
      { ...(inPage ? { script: stayInPage(source) } : { script: beside.script, frame }), ...target },
      () => {
        if (frame !== undefined) {
          throw new Error("safari_evaluate: nothing ran. Only the Safari extension reaches a frame, and it is not connected or this " +
            "frame refuses scripts (safari_doctor says whether it is connected). Without `frame` the script runs in the main document.");
        }
        inPage = false;
        return safari.evaluate({ script: source, mark });
      },
      { beside, reads }
    );
  } catch (err) {
    throw scriptTookTooLong(err);
  }
  let thrown = thrownBy(value, mark);
  // The page's own world answers with the text "Error: ..." for a script that threw, as it does for a page text
  // that starts so. The page still holds the run, so it is asked which of the two this was.
  if (inPage && !beside.used && typeof value === "string" && value.startsWith("Error: ")) {
    const question = { script: wasItAValue(value), ...(receipt ? { receipt } : {}) };
    const answer = await extensionOrFallback("evaluate", question, () => null).catch(() => null);
    if (answer !== "value") thrown = { message: value.slice(7) };
  }
  const note = beside.used ? _besideNote(receipt, Boolean(thrown) || value === null) : "";
  if (!thrown) return { value, note };
  const error = scriptThrew(thrown, source);
  if (note) error.message += ` ${note}`;
  throw error;
}

// Said once per site and session, and again when a script threw there or gave nothing: a variable of the page
// that the script did not find is then the likeliest reason.
const _besideTold = new Set();
function _besideNote(receipt, needed) {
  const site = _receiptOrigins.get(_receiptToken(receipt)) || _originOf(safari.getActiveTabURL());
  const key = `${_receiptSessionKey()} ${site}`;
  if (site && _besideTold.has(key) && !needed) return "";
  _besideTold.add(key);
  if (_besideTold.size > 500) _besideTold.delete(_besideTold.values().next().value);
  return "This site refuses scripts, so the script ran beside the page: it sees the page's elements, cookies and storage, but not its variables.";
}

// The value first and alone, for a caller that parses it; what there is to say about it comes after.
function _evaluateReply({ value, note }) {
  const reply = evalResult(value);
  if (note) reply.content.push({ type: "text", text: note });
  return reply;
}

// The cookie / localStorage / sessionStorage tools run their page JavaScript through the
// same extension-first ladder as safari_evaluate. They used to go straight to AppleScript,
// which is why a stuck Apple Events channel failed safari_delete_cookies with
// `Safari profile "X" window not found` while list_tabs, run_script and evaluate kept
// working (geo-audit, 2026-09-20). The fallback safari.js hands us is its original runJS.
safari.setPageJSRunner((script, fallback) => extensionOrFallback("evaluate", { script }, fallback));
safari.setPauseCheck((how) => _control.beforeAppleScript(how));

// safari.js lets AppleScript act only on a tab that carries this session's identity marker. A tab
// the extension opened or picked has none, and its index or URL does not say which tab it is now
// (a tab the user closed or dragged, another front window, their own tab on the same site), so
// the extension, which knows the tab by its id, writes a fresh marker there: safari.js asks when
// AppleScript first needs the tab, and again once a cross-site load has cleared window.name.
// mark_tab writes it from a fixed function, which no page CSP can refuse; an extension built
// before mark_tab can only use evaluate, which a strict CSP (github.com) does refuse.
safari.setExtensionTabMarker(async (marker) => {
  if ((!_extensionConnected && !_primaryHasExtension) || (_preferAppleScript && !_profileExtensionVerified)) return false;
  // No current tab — it was closed — so nothing to mark.
  if (!_activeReceipts.has(_receiptSessionKey())) return false;
  // This call was refused (below), and its receipt is good again: a tool that looks for its tab once more would now find it.
  const call = sessionCtx.getStore()?.call;
  if (call?.refused) return false;
  const mark = async (receipt) => {
    const target = { ...(receipt ? { receipt } : {}), sessionId: `${SESSION_ID}:${currentSessionId()}` };
    try {
      return (await sendToExtension("mark_tab", { ...target, marker }, _commandTimeouts.evaluate)) === true;
    } catch (err) {
      if (!/Unknown command/.test(String(err?.message || err))) throw err;
    }
    const script = `(window.name=window.__mcpTabMarker=${JSON.stringify(marker)},'1')`;
    return (await sendToExtension("evaluate", { ...target, script }, _commandTimeouts.evaluate)) === "1";
  };
  const receipt = _getActiveReceipt();
  try {
    return await mark(receipt);
  } catch (err) {
    // The tab went to another site, or was closed. The tool that needs it hears that, or goes on there (_followTab).
    if (!call || !receipt || !String(err?.message || err).includes("Tab safety:")) return false;
    try {
      return await mark(await _followTab(call.op, receipt, err, { marking: true }));
    } catch (refusal) {
      if (refusal?.code === "TAB" || refusal?.code === "BLOCKED") call.refused = refusal;
      return false;
    }
  }
});

// ========== PAGE TOOLS ==========
// The tools whose whole work is page scripts (safari.js). Those scripts used to go through AppleScript
// only, which needs "Allow JavaScript from Apple Events", a switch inside Safari's hidden Developer
// settings that is off on every new Mac: the tools failed there with "Tab tracking lost". They run
// through the extension now, in the tab it knows by its id (withPageRoute in safari.js), so they
// need no setting, work on a locked screen, and take the receipt every other tool takes.
//   main:  the tool works on the page's own JavaScript: its console, its fetch, its dialogs, a React
//          store. A script beside the page does not see those, so where the page refuses scripts the
//          tool fails instead of reporting something it did not do.
//   raw:   the reply is the page's own data, which may begin with "Error: " as a failed script does.
//   moves: the tool itself sends the tab to another page: it goes on there, and its reply carries the
//          tab's new receipt, as safari_navigate's does (_followTab).
//   point: what the agent's pointer does on the page, at the thing the tool acts on (_pointOf).
const _PAGE_TOOLS = new Map(Object.entries({
  handle_dialog: { main: true },
  start_console: { main: true }, get_console: { main: true }, clear_console: { main: true }, console_filter: { main: true },
  mock_route: { main: true }, clear_mocks: { main: true },
  start_network_capture: { main: true }, network_details: { main: true }, clear_network: { main: true }, throttle_network: { main: true },
  override_geolocation: { main: true },
  verify_state: { main: true }, react_select_set: { main: true, point: "write" }, react_select_list_options: { main: true },
  network: {}, performance_metrics: {}, css_coverage: {}, webkit_compat: {}, inspect_viewport: {}, safe_area_insets: {}, check_pwa: {},
  accessibility_snapshot: {}, analyze_page: {}, detect_forms: {}, get_computed_style: {},
  extract_tables: {}, extract_meta: {}, extract_images: {},
  list_indexed_dbs: {}, get_indexed_db: {},
  fill_form: { point: "write" },
  drag: { point: "press" }, select_option: {}, upload_file: { point: "write" }, paste_image: { point: "write" },
  fill_and_submit: { moves: true, point: "write" },
  get_cookies: { raw: true }, local_storage: { raw: true }, session_storage: { raw: true }, export_storage: { raw: true },
  set_cookie: {}, delete_cookies: {}, import_storage: {},
  set_local_storage: {}, delete_local_storage: {}, set_session_storage: {}, delete_session_storage: {},
}));

// The tools that also need the tab's window: real input goes to the tab on show in it, an emulated
// device is a size of it, and a capture shows what it shows. They read and prepare the page the same
// way, and the extension says where the tab stands (_locateTab), so that safari.js can find that
// window, bring the tab on show, prove it, and give the user's tab back (native-window.js). What the
// tool is for happens outside the page, so a page script of it that got no answer has changed nothing.
const _WINDOW_TOOLS = new Map(Object.entries({
  native_click: { point: "press" }, native_hover: { point: "over" }, native_keyboard: {}, native_type: { point: "write" },
  resize: {}, emulate: { main: true }, reset_emulation: { main: true },
  screenshot: {}, screenshot_element: {}, save_pdf: {},
}));

// These need the window for its size alone, whatever the page shows (_locateTab).
const _SIZES_THE_WINDOW = new Set(["resize", "emulate", "reset_emulation"]);

// What a tool acts on, for the agent's pointer (extension/presence.js), which goes there with the tool's
// first script. What the tool writes there is no part of it.
function _pointOf(how, { sourceSelector, sourceX, sourceY, ref, selector = sourceSelector, text, x = sourceX, y = sourceY, fields, doubleClick }) {
  if (!how) return null;
  if (fields) return { how, fields: fields.map((field) => field.selector) };
  if (how === "write") return ref || selector ? { how, ref, selector } : { how, focused: true };
  return { how: doubleClick ? "twice" : how, ref, selector, text, x, y };
}

// buildServer registers every tool through here: a page tool gets the receipt parameter, the
// ownership guard and the route, and its handler only names the safari.js function.
function _asPageTool(name, [description, schema, handler]) {
  const op = name.replace(/^safari_/, "");
  const flags = _PAGE_TOOLS.get(op) || _WINDOW_TOOLS.get(op);
  if (!flags) return [description, schema, handler];
  return [description, { ...schema, receipt: _RECEIPT_PARAM },
    (args = {}, extra) => _pageTool(op, args, () => handler(args, extra), flags)];
}

async function _pageTool(op, args, run, flags) {
  const named = _explicitReceipt(args);
  _refuseUnnamedTab(op, named);
  _assertTabOwnership(op, named);
  // Read before anything waits: a call alongside can make another tab the session's current one.
  const receipt = named.receipt || _getActiveReceipt();
  if (!_preferAppleScript && !_extensionConnected) await _waitForExtensionToWake(op);
  if (!_extensionReaches(receipt)) return run();
  const call = { as: op, reads: _onlyReads(op) || _WINDOW_TOOLS.has(op), waited: 0 };
  const route = { op, receipt, ...flags, point: _pointOf(flags.point, args), beside: false, ran: 0, moved: false, call };
  const reply = await safari.withPageRoute({
    run: (script, viaAppleScript) => _runPageScript(script, viaAppleScript, route),
    locate: (ms) => _locateTab(route, ms),
  }, run);
  return route.moved ? _withReceipt(reply, route.receipt) : reply;
}

// CodeMirror 6 by a script of the page: the extension looks for its view where there is none, and puts the text in front of the
// old one when the caret is in there. A site that refuses scripts leaves it to the extension, and an extension that is away is
// waited for once.
async function _replaceEditor(text, named) {
  const six = (_extensionConnected || _primaryHasExtension) &&
    await _pageTool("replace_editor", named, () => safari.replaceCodeMirror6({ text }), { main: true }).catch(() => "");
  return /^CodeMirror6/.test(six) ? six : extensionOrFallback(
    "replace_editor", { text, ...named },
    () => safari.replaceEditorContent({ text })
  );
}

// The keys that a script presses copy nothing. With Cmd+C and Cmd+X the reply holds the marked text itself (clipboard.js),
// unless the page has taken the key for something of its own.
async function _withCopied(args, pressed) {
  if (!takesText(args) || !/^Pressed: /.test(pressed) || /the page handled it/.test(pressed)) return pressed;
  const copy = await _pageTool("press_key", args, () => safari.markedText(args), {}).catch((err) => `What is marked could not be read: ${err.message}`);
  return `${pressed}\n${copy}`;
}

// Whether a page script can go through the extension: the call names a tab by its receipt, or the
// session's current tab is one the extension opened or picked. A tab only AppleScript knows (opened
// without the extension, or adopted from the user) stays with AppleScript.
function _extensionReaches(receipt) {
  if (safari.EXTENSION_ONLY) return true; // the extension's refusal of a tab that is not the session's says what to do
  if (!_preferAppleScript && !_extensionConnected) return false;
  return Boolean(receipt) || (safari.hasOwnedTab() && safari.isTabFromExtension());
}

// Where the tab of this call stands: its place in its window, and whether it is the one on show. Null
// when there is no extension to ask. A page tool (`route.op`) goes on with a tab that went to another
// site, or hears how to; for a picture extensionOrFallback does that.
async function _locateTab(route, ms) {
  const until = Date.now() + ms;
  // The caller stops listening after `ms`. A little earlier it still hears why there is no answer.
  const wait = Math.max(500, ms - 500);
  if (_preferAppleScript && !await _waitForVerifiedProfileExtension(wait, route.op)) {
    throw lineError(noAnswer({ type: "get_tab_locus", dispatched: false, waited: wait, pollAgo: _pollAgo() }));
  }
  if (!_extensionConnected && !_primaryHasExtension) return null;
  const receipt = _receiptToken(route.receipt);
  let at;
  try {
    at = await sendToExtension("get_tab_locus", {
      ...(receipt ? { receipt } : {}),
      sessionId: `${SESSION_ID}:${currentSessionId()}`,
    }, Math.max(1000, until - Date.now()));
  } catch (err) {
    if (!route.op || !receipt || !String(err?.message || err).includes("Tab safety:")) throw err;
    route.follows = (route.follows || 0) + 1;
    route.receipt = await _followTab(route.op, receipt, err, { moves: route.follows, ran: route.ran > 0 });
    return _locateTab(route, until - Date.now());
  }
  await _control.beforeAppleScript({ acts: false }); // it is AppleScript that looks for the window now
  if (route.op && !_SIZES_THE_WINDOW.has(route.op)) {
    if (at?.inside) throw shownInside(at.inside);
    if (at?.inside === null) throw new Error("the page let nobody ask which sites it shows inside itself, and the person at this Mac keeps agents out of some");
  }
  return at;
}

// One script of a page tool, in the tab of its call. A page that refuses `eval` refuses it to its own
// world: a tool that needs only the DOM and the storage then runs in the extension's world beside it,
// and stays there for the rest of the call, so that its scripts find what the earlier ones left.
async function _runPageScript(script, viaAppleScript, route) {
  const { op, call } = route;
  const startedAt = Date.now();
  if (_preferAppleScript) await _untilExtensionIsBack(op, call);
  let reason;
  if (_extensionConnected && (!_preferAppleScript || _profileExtensionVerified)) {
    const receipt = _receiptToken(route.receipt);
    // The comment names `window`, so that a refused script is never tried in a Worker, which has no page.
    const send = () => {
      const { point } = route;
      route.point = null; // the agent's pointer goes there once
      return sendToExtension("evaluate", {
        script: `/*window*/${script}`,
        ...(point ? { point } : {}),
        ...(receipt ? { receipt } : {}),
        ...(route.beside ? { frame: 0 } : {}),
        sessionId: `${SESSION_ID}:${currentSessionId()}`,
      }, _commandTimeouts.evaluate, call);
    };
    try {
      let reply = await send();
      if (_pageRefusedScripts(reply) && !route.main && !route.beside) {
        route.beside = true;
        reply = await send();
      }
      if (!_pageRefusedScripts(reply)) {
        route.ran++;
        extensionOrFallback.servedAt = Date.now();
        console.error(`[Safari MCP] ${op} via extension${route.beside ? ", beside the page" : ""} (${Date.now() - startedAt}ms)`);
        if (!route.raw && typeof reply === "string" && reply.startsWith("Error: ")) throw new Error(`safari_${op}: ${reply.slice(7)}`);
        return reply ?? "";
      }
      reason = "csp";
    } catch (err) {
      const message = String(err?.message || err);
      if (message.startsWith(`safari_${op}: `)) throw err;
      if (receipt && message.includes("Tab safety:")) {
        const sentIt = Boolean(route.moves && route.ran);
        route.follows = (route.follows || 0) + 1;
        route.receipt = await _followTab(op, receipt, err, { moves: route.follows, ran: route.ran > 0, sentIt });
        if (sentIt) route.moved = true;
        return _runPageScript(script, viaAppleScript, route);
      }
      if (message.includes("Tab safety:")) throw err;
      // An answer goes on as it is, as in extensionOrFallback.
      if (err.ran && (_preferAppleScript || err.ran !== "no" || isFinal(err) || await safari.appleScriptJSAllowed() === false)) throw err;
      // Run again only what surely did not run, or only reads. A page that does not answer keeps the
      // script in line and runs it when it frees up; AppleScript would wait in that same line.
      const repeatable = err?.ran === "no" || err?.dispatched === false || /evaluate did not start/.test(message) || _noOwnershipCheck.has(op);
      if (!repeatable || /the page is not answering|the page gave no result/.test(message)) throw new Error(`safari_${op}: ${message}`, { cause: err });
      reason = message;
    }
  } else {
    reason = "the Safari extension is not connected";
  }
  if (await safari.appleScriptJSAllowed() === false) throw _noWayIn(op, reason, route.ran > 0);
  console.error(`[Safari MCP] ${op}: ${reason === "csp" ? "the page refuses scripts" : reason} — falling back to AppleScript`);
  await _control.beforeAppleScript();
  return viaAppleScript();
}

// The tool's JSON reply with the tab's new receipt in it.
function _withReceipt(reply, receipt) {
  const block = reply?.content?.[0];
  if (block?.type !== "text") return reply;
  try {
    const page = JSON.parse(block.text);
    if (!page || typeof page !== "object" || Array.isArray(page)) return reply;
    return { ...reply, content: [{ ...block, text: JSON.stringify({ ...page, receipt }) }, ...reply.content.slice(1)] };
  } catch {
    return reply;
  }
}

function _noWayIn(op, reason, ranInPart) {
  const so = ranInPart ? "so it stopped part-way. Look at the page before you repeat the call." : "so nothing was done.";
  if (reason === "csp") {
    return new Error(
      `safari_${op}: this page's Content-Security-Policy refuses every script but its own, and this tool works on the ` +
      `page's own JavaScript, ${so} Reading and acting on the page still works here: safari_snapshot, ` +
      "safari_read_page, safari_click, safari_fill, and safari_evaluate for its DOM, cookies and storage."
    );
  }
  return new Error(`safari_${op}: the page could not be reached through the Safari extension (${reason}), ${so} ` +
    (/not connected/i.test(reason) ? "safari_setup says the next step." : "safari_doctor says what is wrong."));
}

// AppleScript's own words for a page it may not run scripts in are a hidden Safari setting, or a "lost
// tab". Neither says what helps: the extension, which needs no setting.
async function _explainScriptError(err) {
  if (!/Allow JavaScript from Apple Events|Tab tracking lost/.test(String(err?.message || err))) return err;
  if (await safari.appleScriptJSAllowed() !== false) return err;
  return new Error(_extensionConnected
    ? "This tab was not opened through the Safari extension, and Safari lets nothing else run scripts in a page on this Mac. " +
      "Open the address with safari_new_tab and call again with the receipt it returns."
    : "The Safari extension is not connected, so nothing could reach the page. Connect it (safari_setup says the next step): " +
      "it needs no special Safari setting. Without it, only the person at the Mac can allow page scripts from AppleScript, in Safari's Developer settings.",
  { cause: err });
}

// SAFARI_MCP_TOOLS (idea from PR #204 by @fahadjibransheikh): "core" registers the everyday tools
// below, or give a comma list of tool names, "core" allowed among them. Unset or "all" registers
// every tool. A client that loads every definition up front pays for all of them on each turn.
const _CORE_TOOLS = `
  setup new_tab close_tab list_tabs switch_tab wait_for_new_tab navigate navigate_and_read go_back
  reload snapshot read_page screenshot get_element extract_links click click_and_wait ask_person
  fill fill_form type_text press_key select_option scroll hover upload_file
  handle_dialog wait_for evaluate eval_file run_script get_console network doctor
`.trim().split(/\s+/).map((name) => `safari_${name}`);
function _toolsToRegister(spec) {
  const names = String(spec || "").split(",").map((name) => name.trim()).filter(Boolean);
  if (!names.length || names.includes("all")) return null;
  return new Set(names.flatMap((name) => (name === "core" ? [name, ..._CORE_TOOLS] : [name])));
}
const _registeredTools = _toolsToRegister(process.env.SAFARI_MCP_TOOLS);
// A list of names is the person's word on what an agent may use, so the steps of safari_run_script and the commands of a shell
// hold to it too. They reach every tool with "core", which is there to be short, and with safari_run_script alone, which would
// have no step left. A shell may always ask what is wrong, and close what it opened.
const _stepsHoldTo = _registeredTools?.has("core") || (_registeredTools?.size === 1 && _registeredTools.has("safari_run_script")) ? null : _registeredTools;
const _shellHoldsTo = _stepsHoldTo && new Set([..._stepsHoldTo, "safari_doctor", "safari_close_tab"]);

// Read version from package.json to avoid hardcoded mismatch
const _pkgVersion = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8')).version;
// Factory so each MCP session (in HTTP mode) gets its own McpServer — McpServer is single-connection.
// stdio mode calls this exactly once, identical to the historical inline server. Tool bodies are
// unchanged; they close over the module-global safari state, which stays shared across sessions
// (correct: one physical Safari window). See docs/http-transport-design.md.
// ========== AUTO-WAIT ==========
// A single-page app draws a form a moment after its URL changes, so a click right after a
// navigation often found nothing and cost the agent a turn on safari_wait_for. As Playwright
// does, a selector or a text that is not on the page yet is looked for again until it appears
// or the wait runs out. Trying again is safe: "not found" means nothing was clicked or typed.
// A ref is not waited for: it names one element, and time does not bring back one that is gone.
const AUTO_WAIT_DEFAULT_MS = 3000;
const AUTO_WAIT_MAX_MS = 30000;
const AUTO_WAIT_INTERVAL_MS = 250;
const _ELEMENT_MISSING = /^(Element not found|No click target)/;
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function _autoWait(args, attempt, clock = { now: Date.now, sleep: _sleep }) {
  let result = await attempt();
  const missing = () => typeof result === "string" && _ELEMENT_MISSING.test(result);
  if (!missing()) return result;
  if (args.ref) return `${result} (nothing was done: the element of this ref is gone from the page, or its row shows something else now. safari_snapshot with find gives the ref of what is there now)`;
  if (args.selector == null && args.text == null) return result;
  const waitMs = Math.max(0, Math.min(Number(args.timeout ?? AUTO_WAIT_DEFAULT_MS) || 0, AUTO_WAIT_MAX_MS));
  const deadline = clock.now() + waitMs;
  while (missing() && clock.now() < deadline) {
    await clock.sleep(Math.min(AUTO_WAIT_INTERVAL_MS, deadline - clock.now()));
    result = await attempt();
  }
  return missing() && waitMs
    ? `${result} (looked for it for ${waitMs / 1000} s: check the selector or the text, or look it up with safari_snapshot find)`
    : result;
}

const _TO_FILE_PARAM = z.boolean().optional().describe("Save the whole reply to a private file on this Mac and return only its path, to search with your own tools (deleted after an hour)");
const _AUTO_WAIT_PARAM = z.coerce.number().optional().describe(`Ms to wait for a selector or text that is not on the page yet (default: ${AUTO_WAIT_DEFAULT_MS}; 0 = fail at once)`);
const _RECEIPT_PARAM = z.string().optional().describe("Receipt of the tab to act on");
// A number or a true without quotes is taken as its text.
const _FIELDS_PARAM = z.array(z.object({
  selector: z.string().describe("CSS selector"),
  value: z.preprocess((given) => (/^(?:number|boolean)$/.test(typeof given) ? String(given) : given), z.string())
    .describe("Text; true or false for a check box; the words beside a radio button or of an option; a date as 2026-12-25"),
})).describe("Fields to fill, in this order");
// A rich text editor in a form is filled as safari_fill fills it. An extension of an earlier version writes a text of several
// lines as one, and says "Filled": then the server writes it in its own way, which keeps the lines. Not in ProseMirror, where
// that way adds the text to what is there.
const _fillerOfEditors = (args) => async (selector, value) => {
  const said = await extensionOrFallback("fill", { selector, value, ..._explicitReceipt(args) }, () => safari.fill({ selector, value }));
  const lines = /\S\s*\n\s*\S/;
  if (!lines.test(value) || !/^Filled/.test(said)) return said;
  const one = await safari.runJSQuick(`(function(){var el=document.querySelector(${JSON.stringify(selector)});return String(Boolean(el&&el.isContentEditable&&!el.closest('.ProseMirror')&&!${lines}.test(el.innerText)));})()`);
  return one === "true" ? safari.fill({ selector, value }) : said;
};
// The gate around every tool keeps it (control.js).
const _TASK_PARAM = z.string().optional().describe("What this is for, in a few plain words of the person's own language (at most 80 characters, no addresses or secrets): they see it on their Mac");

// ========== SITES THAT AGENTS ARE KEPT OUT OF ==========
// The person at this Mac lists them in ~/.safari-mcp/blocked-hosts, and every tool stands behind that wall (blocked-hosts.js).
const _wall = createWall({ file: join(OWNERSHIP_DIR, "blocked-hosts"), context: sessionCtx, addressOf: _addressOf });
safari.setKeptOut(_wall.hosts);

// The extension holds a receipt to the site it was given for. One that this process has not seen, because the server was
// started again since, is renewed, which tells the site. A call without a receipt works in a tab that only AppleScript
// knows, or reads the one in front, which is the person's: that page is asked where it is.
function _addressOf(named) {
  const receipt = _receiptToken(named) || _getActiveReceipt();
  const known = () => _receiptOrigins.get(_receiptToken(receipt)) || "";
  if (receipt) return known() || _renewReceipt(receipt).then(known, () => ""); // the tool itself says what is wrong with it
  return extensionOrFallback("read_page", { maxLength: 1 }, async () => ({ url: await safari.runJSQuick("location.href") }))
    .then((page) => (typeof page === "string" ? JSON.parse(page) : page).url);
}

// ========== THE NEXT DIALOG OF A PAGE ==========
// The answer that safari_handle_dialog left there, and what it met, which the reply of that call then says (dialogs.js).
const _dialogs = createDialogs({
  tabOf: (receipt) => _receiptToken(receipt) || _getActiveReceipt() || _receiptSessionKey(),
  fresh: (tab) => _receiptToken(tab) || tab,
  look: async (tab, script) => {
    const receipt = _receiptToken(tab);
    if (!_extensionReaches(receipt)) return safari.runJSQuick(script);
    const target = { ...(receipt ? { receipt } : {}), sessionId: `${SESSION_ID}:${currentSessionId()}` };
    return sendToExtension("evaluate", { script: `/*window*/${script}`, ...target }, _commandTimeouts.evaluate, { as: "handle_dialog", reads: true });
  },
});

// ========== SEVERAL STEPS IN ONE CALL ==========
// safari_run_script (batch.js) with what it needs of this file: the way to the extension, the tabs and their receipts.

// A look is over: its tab closes, and nothing is kept of its session. True when all of its tabs are closed.
async function _endLook(id, why = "with the safari_run_script call that opened it") {
  await _endSession(id, why);
  const key = `${SESSION_ID}:${id}`;
  if (_sessionTabs(key).length) return false;
  safari._dropSession(id);
  for (const told of [..._besideTold]) if (told.startsWith(`${key} `)) _besideTold.delete(told);
  return true;
}

const _batchHost = createBatchHost({
  context: sessionCtx, send: extensionOrFallback, waitFor: safari.waitFor, evaluate: _evaluateScript, reaches: _extensionReaches,
  useTab: _explicitReceipt, current: _getActiveReceipt, fresh: _receiptToken, seen: (receipt) => _noteWhatWasSeen("safari_wait_for", { receipt }),
  safeUrl: _safeUrlForOutput, missed: _isBatchSemanticFailure, noteTask, endSession: _endLook,
});

// One set of the tools for the steps that come from a shell (endpoint.js) and for all agents of a shared server
// (SAFARI_MCP_HTTP=1). It takes 700 KB: a set for each agent stayed in memory for good when its client only hung up. No client
// is connected to the server it belongs to, so each call says itself who sent it.
let _commonSet = null;
function _commonTools() {
  if (_commonSet) return _commonSet;
  _commonSet = { tools: new Map(), answers: [] };
  buildServer(_commonSet.tools, _commonSet.answers).server.getClientVersion = () => ({ name: sessionCtx.getStore()?.agent || "", version: "" });
  return _commonSet;
}

/** What one agent of a shared server is connected to: a line of its own to the tools of all. */
function _serverOfAgent() {
  const server = new Server(_SERVER_INFO, { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: { listChanged: true } } });
  for (const [question, answer] of _commonTools().answers) {
    server.setRequestHandler(question, (request, extra) =>
      sessionCtx.run({ ...sessionCtx.getStore(), agent: server.getClientVersion()?.name }, () => answer(request, extra)));
  }
  return server;
}
const _commandLine = createCommandLine({
  authorized: (req) => _tokenMatches(req.headers["x-local-token"]), maxBody: MAX_BODY_SIZE, context: sessionCtx, wall: _wall,
  hostFor: (signal) => { _noteWork(); return _batchHost(_commonTools().tools, { signal }, _shellHoldsTo); },
  tabsOf: (session) => _sessionTabs(`${SESSION_ID}:${session}`), asks: (session) => _control.hasAsk(`${SESSION_ID}:${session}`),
  forget: (receipt) => { for (const [key, info] of _openedTabs) if (receipt && _receiptToken(info.receipt) === receipt) _untrackTab(key); },
  fresh: _receiptToken, howItClosed: _howItClosed, safeUrl: _safeUrlForOutput, endSession: _endLook,
});

// `tools` receives every tool by its name, as a client's call reaches it: what a step of safari_run_script can be. Those that
// SAFARI_MCP_TOOLS leaves out are among them. `answers` receives what the server says to tools/list and tools/call.
const _SERVER_INFO = {
  name: "safari-mcp",
  version: _pkgVersion,
  description: "Safari browser automation - lightweight, keeps logins",
};
function buildServer(tools = new Map(), answers = []) {
const server = new McpServer(_SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
const setAnswer = server.server.setRequestHandler.bind(server.server);
server.server.setRequestHandler = (question, answer) => { answers.push([question, answer]); setAnswer(question, answer); };
const finish = (name, definition) => {
  const [description, shape, handler] = withReceipt(name, definition, { param: _RECEIPT_PARAM, useTab: (receipt) => _explicitReceipt({ receipt }) });
  // A pause comes first: while the person has stopped the agents nothing happens, not even the wall's look at where the tab is.
  const guarded = _control.gate(name, server, _wall.guard(name, handler));
  const tool = { description, shape, handler: (args, extra) => _dialogs.around(name, args, () => _runTool(name, guarded, args, extra)) };
  tools.set(name, tool);
  return tool;
};
{
  // Every tool gets its annotations here, by name (agent-guide.js), and a SAFARI_MCP_TOOLS
  // profile leaves out the tools it does not list. A page tool gets its receipt, its guard and its
  // way through the extension (_asPageTool); any other tool that works on a tab gets its receipt (registry.js).
  const register = server.tool.bind(server);
  server.tool = (name, ...rest) => {
    const { description, shape, handler } = finish(name, _asPageTool(name, rest));
    if (_registeredTools && !_registeredTools.has(name)) return undefined;
    const tool = register(name, description, shape, (...call) => {
      _noteWork();
      if (name === "safari_run_script") holdFormer(_stepsHoldTo, call[0].steps, tools);
      return handler(...call);
    });
    const annotations = annotationsFor(name);
    if (annotations) tool.update({ annotations });
    return tool;
  };
}

// ========== NAVIGATION ==========

server.tool(
  "safari_navigate",
  "Send the tab to a URL and wait for the page to load. Returns {title, url}, and the tab's new `receipt` when the site changed (the old one keeps working).",
  {
    url: z.string().describe("The address"),
    receipt: _RECEIPT_PARAM,
  },
  async ({ url, receipt }) => {
    // The profile extension can only issue receipts for http(s) pages: after a trip to
    // about:blank or file:// no tool could reach the tab again, not even to close it.
    if (_preferAppleScript && !/^https?:\/\//i.test(url.trim())) {
      throw new Error(`safari_navigate only opens http(s) URLs ${safari.EXTENSION_ONLY ? "through the Safari extension" : "in a Safari profile"} ("${url.slice(0, 40)}" would leave the tab unreachable). To free the tab, use safari_close_tab.`);
    }
    const oldUrl = safari.getActiveTabURL();
    // extensionOrFallback claims the destination for this session once its guard passes.
    // Read once, before anything waits: a call alongside that names another tab makes that tab the
    // session's current one, and the rotation below has to name the tab this call navigated.
    const usedReceipt = _receiptToken(receipt || _getActiveReceipt());
    const result = await extensionOrFallback(
      "navigate", { url, ..._explicitReceipt({ receipt: usedReceipt }) },
      () => safari.navigate(url)
    );
    // Tab kept its identity, just changed URL — drop the stale old URL from ownership.
    if (oldUrl && oldUrl !== url && oldUrl !== 'about:blank') _removeOwnedURL(oldUrl);
    _pinNavigatedUrl(url, usedReceipt);
    return textResult(redactUrlFields(await _rotateReceiptAfterNavigate(result, usedReceipt, oldUrl)));
  }
);

server.tool(
  "safari_go_back",
  "Go back in the tab's history. Answers as safari_navigate does.",
  { receipt: _RECEIPT_PARAM, },
  async ({ receipt }) => {
    const result = await _historyNavigation("go_back", {}, receipt, () => safari.goBack());
    return textResult(redactUrlFields(result));
  }
);

server.tool(
  "safari_go_forward",
  "Go forward in the tab's history. Answers as safari_navigate does.",
  { receipt: _RECEIPT_PARAM, },
  async ({ receipt }) => {
    const result = await _historyNavigation("go_forward", {}, receipt, () => safari.goForward());
    return textResult(redactUrlFields(result));
  }
);

server.tool(
  "safari_reload",
  "Reload the page. Answers as safari_navigate does.",
  { hard: z.boolean().optional().describe("Skip the cache"), receipt: _RECEIPT_PARAM, },
  async ({ hard, receipt }) => {
    const result = await _historyNavigation("reload", { hard }, receipt, () => safari.reload(hard));
    return textResult(redactUrlFields(result));
  }
);

// ========== PAGE INFO ==========

server.tool(
  "safari_read_page",
  "The text of a page or a PDF, with its title and address. Long text comes in parts: the reply's `part` says which characters it holds and the offset of the next part. To act on the page, safari_snapshot gives refs.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector: read only this element"),
    maxLength: z.coerce.number().optional().describe(`Max chars to return (default: ${READ_DEFAULT_CHARS})`),
    offset: z.coerce.number().optional().describe("Start at this character, to read the next part of a long page (default: 0)"),
    toFile: _TO_FILE_PARAM,
  },
  async ({ selector, maxLength, offset, receipt, toFile }) => {
    const result = await extensionOrFallback(
      "read_page", { selector, maxLength: READ_FETCH_CHARS, ..._explicitReceipt({ receipt }) },
      () => safari.readPage({ selector, maxLength: READ_FETCH_CHARS })
    );
    const page = redactUrlFields(selector ? result : await _withPdfText(result, receipt));
    if (toFile) return textResult(saveOutput(pageAsText(page), "page"));
    return textResult(pageTextWindow(page, { offset, maxLength, selector }));
  }
);

server.tool(
  "safari_get_source",
  "The page's HTML source. A whole page is long: toFile:true puts it in a file that you search.",
  {
    receipt: _RECEIPT_PARAM,
    maxLength: z.coerce.number().optional().describe("Max chars (default: 200000; with toFile: 1000000)"),
    toFile: _TO_FILE_PARAM,
  },
  async ({ maxLength, receipt, toFile }) => {
    const length = maxLength ?? (toFile ? READ_FETCH_CHARS : undefined);
    const result = await extensionOrFallback(
      "get_source", { maxLength: length, ..._explicitReceipt({ receipt }) },
      () => safari.getPageSource({ maxLength: length })
    );
    if (toFile && typeof result === "string") return textResult(saveOutput(result, "source"));
    return textResult(result);
  }
);

// ========== SNAPSHOT (ref-based interaction like Chrome DevTools MCP) ==========

server.tool(
  "safari_snapshot",
  "The page as compact text, with a ref for every element you can act on (click, fill and type take {ref:'0_5'}) and the state of every control: checked, expanded, selected, required, invalid, disabled. The way to see a page before acting in it; for its looks take safari_screenshot. An element keeps its ref while it is on the page. A secret in a link's address (a token, a signature) shows as [redacted]: click that link by its ref.",
  {
    selector: z.string().optional().describe("CSS selector for subtree (default: full page)"),
    receipt: _RECEIPT_PARAM,
    diff: z.boolean().optional().describe("Only the lines that changed since this tab's last snapshot (+ added, - removed, ~ the same words with another ref): small after a click or a fill"),
    find: z.string().optional().describe("Only the lines with these words (case-insensitive; 'a|b' for either), with their refs: a few hundred characters. Ignores diff"),
    interactiveOnly: z.boolean().optional().describe("Only what can be clicked or typed into, with refs and names, and the headings: about a third of the page. Ignores diff"),
    maxChars: z.coerce.number().optional().describe(`Cut a longer reply at a line break and say so (default: ${SNAPSHOT_DEFAULT_MAX_CHARS}; 0 = no cut)`),
    toFile: _TO_FILE_PARAM,
  },
  async (args) => {
    const gen = safari.getNextSnapshotGen();
    // Read before the call: a reply can make another tab the session's current one.
    const tab = _receiptToken(args.receipt) || _getActiveReceipt() || "";
    // A link in a snapshot is clicked by its ref: the secret parts of its address stay out.
    const result = redactLinks(await extensionOrFallback(
      "snapshot", { selector: args.selector, gen, ..._explicitReceipt(args) },
      () => safari.takeSnapshot({ ...args, _gen: gen })
    ));
    if (typeof result !== "string") return textResult(result);
    safari.stepOverRefsOf(result);
    // Every snapshot is remembered, so the first diff:true after a plain snapshot has a base.
    const previous = _lastSnapshots.swap(`${_receiptSessionKey()}|${tab}|${args.selector || ""}`, result);
    const cap = (text) => textResult(args.toFile ? saveOutput(text, "snapshot") : capSnapshot(text, args.maxChars ?? SNAPSHOT_DEFAULT_MAX_CHARS));
    if (args.find) return args.toFile ? cap(findInSnapshot(result, args.find)) : textResult(findInSnapshot(result, args.find));
    if (args.interactiveOnly) return cap(interactiveOnly(result));
    if (!args.diff) return cap(result);
    if (previous === undefined) return cap(`(No earlier snapshot of this tab to compare with, so this is the full snapshot.)\n${result}`);
    return cap(diffSnapshots(previous, result));
  }
);

server.tool(
  "safari_navigate_and_read",
  "Send the tab to a URL and return the page's text, as safari_navigate and then safari_read_page would.",
  {
    receipt: _RECEIPT_PARAM,
    url: z.string().describe("The address"),
    maxLength: z.coerce.number().optional().describe(`Max chars to return (default: ${READ_DEFAULT_CHARS}; read the rest with safari_read_page offset)`),
    timeout: z.coerce.number().optional().describe("Load timeout in ms (default: 30000)"),
  },
  async ({ url, maxLength, timeout, receipt }) => {
    const oldUrl = safari.getActiveTabURL();
    // Read before anything waits, as safari_navigate does: the rotation names the tab that navigated.
    const usedReceipt = _receiptToken(receipt || _getActiveReceipt());
    const result = await extensionOrFallback(
      "navigate_and_read", { url, maxLength: READ_FETCH_CHARS, timeout, ..._explicitReceipt({ receipt: usedReceipt }) },
      async () => {
        await safari.navigate(url);
        return safari.readPage({ maxLength: READ_FETCH_CHARS });
      }
    );
    if (oldUrl && oldUrl !== url && oldUrl !== 'about:blank') _removeOwnedURL(oldUrl);
    _pinNavigatedUrl(url, usedReceipt);
    const page = await _withPdfText(await _rotateReceiptAfterNavigate(result, usedReceipt, oldUrl), usedReceipt);
    return textResult(pageTextWindow(redactUrlFields(page), { maxLength }));
  }
);

// ========== CLICK ==========

server.tool(
  "safari_click",
  "Click an element by `ref`, `selector`, visible `text` or x/y. The page gets the whole sequence of pointer and mouse events, so React and virtual-DOM apps react. The person's mouse does not move.",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref from safari_snapshot, such as '0_5'"),
    selector: z.string().optional().describe("CSS selector"),
    text: z.string().optional().describe("Visible text to find and click"),
    x: z.coerce.number().optional().describe("X coordinate"),
    y: z.coerce.number().optional().describe("Y coordinate"),
    timeout: _AUTO_WAIT_PARAM,
  },
  async (args) => {
    const result = await _autoWait(args, () => extensionOrFallback(
      "click", { ref: args.ref, selector: args.selector, text: args.text, x: args.x, y: args.y, ..._explicitReceipt(args) },
      () => safari.click(args)
    ));
    // A followed link comes back as "Navigated to: <url>": a location, masked like navigate's.
    return textResult(typeof result === "string" ? result.replace(/^(Navigated to: )(\S+)/, (_, lead, url) => lead + redactUrl(url)) : result);
  }
);

// What the click says when it pressed nothing.
const _NOT_CLICKED = /^(?:Element (?:not found|not visible|is DISABLED)|No (?:click target|element at)|Content click failed|rel=dialog click failed)/;

// One click and the page after it, for the two tools that do both: the page as an object, with the moment the click
// `began`, or the words of a click that pressed nothing.
async function _clickForPage(args, payload, viaAppleScript) {
  const oldUrl = safari.getActiveTabURL();
  const usedReceipt = _receiptToken(args.receipt || _getActiveReceipt());
  const target = { selector: args.selector, text: args.text };
  let began;
  const result = await _autoWait(target, () => {
    began = Date.now();
    return extensionOrFallback("click_and_read", { ...target, ...payload, ..._explicitReceipt({ receipt: usedReceipt }) }, viaAppleScript);
  });
  if (_NOT_CLICKED.test(result)) return result;
  // The click may have led to another site, where the receipt has to be renewed as after safari_navigate.
  return { ..._asPage(await _rotateReceiptAfterNavigate(result, usedReceipt, oldUrl)), began };
}

server.tool(
  "safari_click_and_read",
  "Click an element and return {title, url, clicked, text}: the page's text when the page that follows has loaded, or a moment later when none does. An app that is slow to change needs `wait`.",
  {
    receipt: _RECEIPT_PARAM,
    text: z.string().optional().describe("Visible text of the element to click"),
    selector: z.string().optional().describe("CSS selector"),
    x: z.coerce.number().optional().describe("X coordinate"),
    y: z.coerce.number().optional().describe("Y coordinate"),
    wait: z.coerce.number().optional().describe("Ms to wait after click (default: auto-detect navigation)"),
    maxLength: z.coerce.number().optional().describe(`Max chars to return (default: ${READ_DEFAULT_CHARS}; read the rest with safari_read_page offset)`),
  },
  async (args) => {
    const page = await _clickForPage(
      args, { x: args.x, y: args.y, wait: args.wait, maxLength: READ_FETCH_CHARS },
      async () => {
        const said = String(await safari.click(args));
        if (_NOT_CLICKED.test(said)) return said;
        if (args.wait) {
          await new Promise(r => setTimeout(r, args.wait));
        } else {
          // Smart wait: brief pause then check if page is loading
          await new Promise(r => setTimeout(r, 50));
          const state = await safari.runJSQuick("document.readyState");
          if (state === "loading") {
            // Page is navigating — wait for it to complete
            await safari.runJSQuick("(async function(){for(var i=0;i<50;i++){if(document.readyState==='complete')return 'done';await new Promise(r=>setTimeout(r,200));}return 'timeout';})()");
          } else {
            await new Promise(r => setTimeout(r, 100)); // SPA settle time
          }
        }
        const [, clicked, note] = /^Clicked: (.+)(?:\n([^]+))?/.exec(said) || [];
        return { ..._asPage(await safari.readPage({ maxLength: READ_FETCH_CHARS })), clicked, note };
      }
    );
    if (typeof page === "string") return textResult(page);
    const { title, url, clicked, note, receipt, text } = await _withPdfText(page, args.receipt);
    return textResult(pageTextWindow(redactUrlFields({ title, url, clicked, note, receipt, text }), { maxLength: args.maxLength }));
  }
);

server.tool(
  "safari_double_click",
  "Double-click an element, for example to select a word",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector"),
    x: z.coerce.number().optional().describe("X coordinate"),
    y: z.coerce.number().optional().describe("Y coordinate"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "double_click", { selector: args.selector, x: args.x, y: args.y, ..._explicitReceipt(args) },
      () => safari.doubleClick(args)
    );
    return textResult(result);
  }
);

server.tool(
  "safari_right_click",
  "Right-click an element, for its context menu",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector"),
    x: z.coerce.number().optional().describe("X coordinate"),
    y: z.coerce.number().optional().describe("Y coordinate"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "right_click", { selector: args.selector, x: args.x, y: args.y, ..._explicitReceipt(args) },
      () => safari.rightClick(args)
    );
    return textResult(result);
  }
);

// ========== NATIVE CLICK (OS-level, isTrusted: true) ==========

// Native input goes through the OS, and a locked screen takes it (keys would land in the lock
// screen's password field), so the native tools refuse there (safari.js, SCREEN LOCK GATE). The
// in-page tools keep working while locked: rather than fail, a native call on a locked screen
// does the same thing with page events and says so. requireTrusted keeps the refusal, for a
// page that ignores events a script made (isTrusted=false). Text for an editor needs the clipboard,
// and what the person has copied stays there when it could not be put back (clipboard.js).
async function _nativeOrPageEvents(args, native, pageEvents) {
  try {
    return textResult(await native());
  } catch (err) {
    const why = {
      SCREEN_LOCKED: "Screen locked",
      EXTENSION_ONLY: "Extension-only mode",
      CLIPBOARD_KEPT: "What is on the clipboard could not be put back, so it was left alone",
    }[/^[A-Z_]+/.exec(String(err?.message || ""))?.[0]];
    if (args.requireTrusted || !why) throw err;
    const result = await pageEvents(err);
    const text = typeof result === "string" ? result : JSON.stringify(result);
    return textResult(`${text}\n[${why}: done with page events (isTrusted=false), not native input. requireTrusted:true fails instead.]`);
  }
}

// What was copied stands behind the first line, and becomes a text of its own in the reply: safari_run_script passes on what
// comes after the first one (batch.js).
function _copyApart(args, reply) {
  const [key, ...copy] = args.copies || takesText(args) ? reply.content[0].text.split("\n") : [];
  return copy.length ? { content: [key, copy.join("\n")].map((text) => ({ type: "text", text })) } : reply;
}

server.tool(
  "safari_native_click",
  "A real click, made by Safari itself (isTrusted: true), for a page that ignores safari_click. The person sees this tab in its window for a moment, then their own tab again; Safari does not come forward, and the pointer does not move. Needs the macOS permissions Automation and Accessibility. Name the element by ref, selector, text or x/y. On a locked screen it clicks with page events instead. For the page's own Copy button give copies:true: the reply holds the text, and what the person had copied comes back to their clipboard.",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref ID from safari_snapshot (e.g. '0_5')"),
    selector: z.string().optional().describe("CSS selector"),
    text: z.string().optional().describe("Visible text to find and click"),
    x: z.coerce.number().optional().describe("Viewport X coordinate"),
    y: z.coerce.number().optional().describe("Viewport Y coordinate"),
    doubleClick: z.boolean().optional().default(false).describe("Double-click instead of single click"),
    copies: z.boolean().optional().describe("The click copies something for you: the text comes in the reply, not on the person's clipboard"),
    requireTrusted: z.boolean().optional().describe("On a locked screen, fail instead of falling back to page events"),
  },
  async (args) => {
    // Bypasses extensionOrFallback, so assert tab-ownership explicitly — an OS-level click
    // on the user's front window would otherwise slip past the safety guard.
    _assertTabOwnership("native_click", _explicitReceipt(args));
    return _copyApart(args, await _nativeOrPageEvents(args, () => safari.nativeClick(args), () => args.doubleClick
      ? extensionOrFallback("double_click", {
          selector: args.ref ? safari.refSelector(args.ref) : args.selector, x: args.x, y: args.y, ..._explicitReceipt(args),
        }, () => safari.doubleClick({ ...args, selector: args.ref ? safari.refSelector(args.ref) : args.selector }))
      : extensionOrFallback("click", {
          ref: args.ref, selector: args.selector, text: args.text, x: args.x, y: args.y, ..._explicitReceipt(args),
        }, () => safari.click(args))));
  }
);

// Resolve THIS session's tab window/index via the extension, for the two tools that put a file into
// a page (`locate` in safari.js). Returns null when the extension can't answer (disconnected,
// AppleScript-only session).
async function _tabLocusFromExtension() {
  // Wait out a brief extension reconnect rather than silently looking for the tab in the first
  // window of the profile. Bounded, so a genuinely absent extension still returns fast.
  try { await _waitForVerifiedProfileExtension(4000); } catch (_e) {}
  if (!_extensionConnected && !_primaryHasExtension) return null;
  // Deliberately NO tabUrl: an SPA rewrites its URL as you move through it, so passing
  // the URL we happened to record earlier makes the extension's URL-based lookup miss
  // and the whole pin silently degrade. Its per-session tab cache already knows which
  // tab this is — that is the authoritative answer here.
  const receipt = _getActiveReceipt();
  const locus = await sendToExtension("get_tab_locus", {
    ...(receipt ? { receipt } : {}),
    sessionId: `${SESSION_ID}:${currentSessionId()}`,
  }, 10000);
  return locus && typeof locus === "object" && locus.windowId ? locus : null;
}

server.tool(
  "safari_native_hover",
  "Tells Safari that the real mouse is over an element, to open a menu or a tooltip that safari_hover leaves closed. It lasts dwellMs; take a safari_snapshot right after it. The person sees this tab in its window for a moment, then their own tab again; their pointer stays where it is. Needs the macOS permissions Automation and Accessibility. Since macOS 26 it may not reach the page. On a locked screen it hovers with page events instead, by ref or selector.",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref ID from safari_snapshot"),
    selector: z.string().optional().describe("CSS selector"),
    text: z.string().optional().describe("Visible text to find and hover"),
    x: z.coerce.number().optional().describe("Viewport X coordinate"),
    y: z.coerce.number().optional().describe("Viewport Y coordinate"),
    dwellMs: z.coerce.number().optional().default(500).describe("Milliseconds to dwell over the element so tooltips render (clamped 0-5000)"),
    restoreMouse: z.boolean().optional().default(true).describe("Then tell Safari that the mouse is back where it really is. false may keep open what the hover opened"),
    requireTrusted: z.boolean().optional().describe("On a locked screen, fail instead of falling back to page events"),
  },
  async (args) => {
    _assertTabOwnership("native_hover", _explicitReceipt(args));
    return _nativeOrPageEvents(args, () => safari.nativeHover(args), (locked) => {
      // Page events hover an element named by ref or selector; text and x/y have no page equivalent here.
      if (!args.ref && !args.selector) throw locked;
      const selector = args.ref ? safari.refSelector(args.ref) : args.selector;
      return extensionOrFallback("hover", { selector, ..._explicitReceipt(args) }, () => safari.hover({ selector }));
    });
  }
);

server.tool(
  "safari_native_keyboard",
  "A real key press, with modifiers if wanted (isTrusted: true), for a page that ignores safari_press_key, such as a chat that sends on Enter. Safari gives a key to its front window, so nothing is sent while another Safari window is in front of the one with this tab. The person sees this tab in its window for a moment, then their own tab again; Safari does not come forward. Needs the macOS permissions Automation and Accessibility. Since macOS 26 it may not reach the page: check with safari_snapshot. On a locked screen it sends page events instead. cmd+c and cmd+x copy for you: the reply holds the text, a cmd+v within two minutes pastes it, and what the person had copied comes back to their clipboard. With keep:true the copy stays there: only when they asked you to copy something.",
  {
    receipt: _RECEIPT_PARAM,
    key: z.string().describe("enter, tab, escape, space, backspace, up, down, left, right, home, end, pageup, pagedown, f1 to f6, a letter, a digit or a punctuation mark"),
    modifiers: z.array(z.string()).optional().default([]).describe("cmd, shift, alt, ctrl"),
    keep: z.boolean().optional().describe("With cmd+c or cmd+x: the copy stays on the person's clipboard, in place of what they had copied"),
    requireTrusted: z.boolean().optional().describe("On a locked screen, fail instead of falling back to page events"),
  },
  async (args) => {
    _assertTabOwnership("native_keyboard", _explicitReceipt(args));
    return _copyApart(args, await _nativeOrPageEvents(args, () => safari.nativeKeyboard(args), async () => _withCopied(args, await extensionOrFallback(
      "press_key", { key: safari.domKeyName(args.key), modifiers: args.modifiers, ..._explicitReceipt(args) },
      () => safari.pressKey(args)
    ))));
  }
);

server.tool(
  "safari_native_type",
  "Types text as real input (isTrusted: true), for an editor that shows the text of safari_fill and submits without it. An input or a textarea takes it directly. A rich editor, or a frame of another site, gets a paste with Command-V: nothing is typed while another Safari window is in front of the one with this tab, and what the person had copied comes back to the clipboard. Since macOS 26 that paste may not arrive: check with safari_verify_state. The person sees this tab in its window for a moment, then their own tab again; Safari does not come forward. Needs the macOS permissions Automation and Accessibility. On a locked screen it types with page events instead, and so it does when what is on the clipboard could not be put back.",
  {
    receipt: _RECEIPT_PARAM,
    value: z.string().describe("The text to type"),
    selector: z.string().optional().describe("CSS selector of the editor element to focus first"),
    ref: z.string().optional().describe("Ref ID from safari_snapshot to focus first"),
    requireTrusted: z.boolean().optional().describe("On a locked screen, fail instead of falling back to page events"),
  },
  async (args) => {
    _assertTabOwnership("native_type", _explicitReceipt(args));
    return _nativeOrPageEvents(args, () => safari.nativeType(args), () => {
      const selector = args.ref ? safari.refSelector(args.ref) : args.selector;
      return extensionOrFallback(
        "type_text", { text: args.value, selector, ..._explicitReceipt(args) },
        () => safari.typeText({ text: args.value, selector })
      );
    });
  }
);

// ========== FORM INPUT ==========

server.tool(
  "safari_fill",
  "Set the value of an input, a textarea, a select or a rich-text editor (contenteditable), in place of what it holds. Quill, ProseMirror, Lexical, Draft.js, Slate and CKEditor take it in, as plain text. Code editors need safari_replace_editor; a field that reacts to every key, such as a search box, safari_type_text.",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref from safari_snapshot"),
    selector: z.string().optional().describe("CSS selector"),
    value: z.string().describe("Value to fill. For a check box or a radio button true or false"),
    timeout: _AUTO_WAIT_PARAM,
  },
  async (args) => {
    const selector = _aim("safari_fill", args);
    const result = await _autoWait(args, () => extensionOrFallback(
      "fill", { selector, value: args.value, ..._explicitReceipt(args) },
      () => safari.fill(args)
    ));
    return textResult(result);
  }
);

server.tool(
  "safari_clear_field",
  "Empty a field or a rich-text editor",
  { selector: z.string().describe("CSS selector of the field"), receipt: _RECEIPT_PARAM, },
  async (args) => {
    const result = await extensionOrFallback(
      "clear_field", { selector: args.selector, ..._explicitReceipt(args) },
      () => safari.clearField(args)
    );
    return textResult(result);
  }
);

server.tool(
  "safari_verify_state",
  "Whether a field or an editor really holds what it should, all of it. Frameworks keep a state of their own: the field can show new text while a submit still sends the old. Call it after safari_fill, before a submit that matters. A box answers by being checked, a list by everything that is chosen in it. Returns {match, mode, actual, expected, hint?}; the hint says where the two first part.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().describe("CSS selector of the field or editor to verify"),
    expected: z.string().describe("The whole text that should be there. In an editor any white space counts as one space, and in a field an amount or a date may be written in the page's own way. For a check box or a radio button true or false, for a list with several choices all of them, with commas between"),
  },
  async (args) => {
    const result = await safari.verifyState(args);
    return textResult(result);
  }
);

server.tool(
  "safari_select_option",
  "Choose an option of a native <select>. When the list has no such option it stays as it was, and the reply says what there is. A custom dropdown is no <select>: click it, then click the option.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector of the select"),
    ref: z.string().optional().describe("Ref from safari_snapshot"),
    value: z.string().describe("Option value or visible label to select"),
  },
  async (args) => {
    const selector = _aim("safari_select_option", args);
    return textResult(await extensionOrFallback(
      "select_option", { selector, value: args.value, ..._explicitReceipt(args) },
      () => safari.selectOption(args)
    ));
  }
);

server.tool(
  "safari_react_select_set",
  "Choose an option of a react-select v5 dropdown through its component, without opening the menu: for a dropdown where clicking fails. In a list for several choices each call adds one. Needs `ref` or `selector`. Returns {ok, selected}, with all that is `chosen` in a list for several, or {ok:false, error, available} with up to 30 of the labels that can be chosen.",
  {
    selector: z.string().optional().describe("CSS selector, such as input[name=…] or the .react-select__control container"),
    ref: z.string().optional().describe("Ref from safari_snapshot"),
    value: z.string().describe("Label or value of the option, in any case"),
  },
  async (args) => {
    const result = await safari.reactSelectSet(args);
    return textResult(result);
  }
);

server.tool(
  "safari_react_select_list_options",
  "The options of a react-select v5 dropdown, without opening its menu: {ok, total, options:[{label, value}]}, with `chosen` or `disabled` on an option that is. Needs `ref` or `selector`.",
  {
    selector: z.string().optional().describe("CSS selector"),
    ref: z.string().optional().describe("Ref from safari_snapshot"),
  },
  async (args) => {
    const result = await safari.reactSelectListOptions(args);
    return textResult(result);
  }
);

server.tool(
  "safari_fill_form",
  "Fill several fields in one call: texts, lists, check boxes, dates. The reply has a line for each, with what a field shows when that is not what it was given",
  { fields: _FIELDS_PARAM },
  async (args) => textResult(await safari.fillForm(args, _fillerOfEditors(args)))
);

// ========== KEYBOARD ==========

server.tool(
  "safari_press_key",
  "Press a key in the page: enter, tab, escape, an arrow or a character, with modifiers if you like. With cmd+c or cmd+x the reply holds the marked text, and the person's clipboard stays as it is; safari_clipboard_write with keep:true copies something for them.",
  {
    receipt: _RECEIPT_PARAM,
    key: z.string().describe("Key name: enter, tab, escape, space, delete, up, down, left, right, or a single character"),
    modifiers: z.array(z.string()).optional().describe("Modifier keys: cmd, shift, alt, ctrl"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "press_key", { key: safari.domKeyName(args.key), modifiers: args.modifiers, ..._explicitReceipt(args) },
      () => safari.pressKey(args)
    );
    return _copyApart(args, textResult(await _withCopied(args, result)));
  }
);

server.tool(
  "safari_type_text",
  "Add text at the caret, beside what is there. A field gets up to 200 characters one by one, each with its key events: for search boxes with suggestions and others that react to every key. To replace a text use safari_fill, in a code editor safari_replace_editor.",
  {
    receipt: _RECEIPT_PARAM,
    text: z.string().describe("Text to type"),
    ref: z.string().optional().describe("Ref from safari_snapshot"),
    selector: z.string().optional().describe("CSS selector to focus"),
    timeout: _AUTO_WAIT_PARAM,
  },
  async (args) => {
    // "text" here is what to type, not what to find: only the selector is waited for.
    const result = await _autoWait({ ref: args.ref, selector: args.selector, timeout: args.timeout }, () => extensionOrFallback(
      "type_text", { text: args.text, selector: args.ref ? safari.refSelector(args.ref) : args.selector, ..._explicitReceipt(args) },
      () => safari.typeText(args)
    ));
    return textResult(result);
  }
);

// ========== CODE EDITOR ==========

server.tool(
  "safari_replace_editor",
  "Replace everything in the page's code editor (Monaco, CodeMirror, Ace), through the editor's own API. Rich-text editors, such as those of Medium and LinkedIn, take safari_fill.",
  {
    receipt: _RECEIPT_PARAM,
    text: z.string().describe("The complete code/text to put in the editor"),
  },
  async ({ text, receipt }) => {
    const result = await _replaceEditor(text, _explicitReceipt({ receipt }));
    return textResult(result);
  }
);

// ========== SCREENSHOT ==========

// The page draws itself (html2canvas, loaded privately) through the extension's evaluate, in
// the very tab the capture was sent to: same receipt, same session. `how` hears why (drawnNote in
// safari.js says it in the reply), and that the page was asked and could not.
function _drawInPageViaExtension({ fullPage = false, selector = null, how = {} } = {}) {
  return async (sent, call) => {
    const pin = {
      ...(sent?.receipt ? { receipt: sent.receipt } : {}),
      ...(sent?.sessionId ? { sessionId: sent.sessionId } : {}),
    };
    const run = async (script) => {
      const send = () => sendToExtension("evaluate", { ...pin, script }, _commandTimeouts.evaluate || 30000, call);
      const reply = await send();
      if (!_pageRefusedScripts(reply) || pin.frame === 0) return reply;
      pin.frame = 0; // from the extension's own world beside the page, and it stays there
      return send();
    };
    how.drawn ||= fullPage ? "whole" : await safari.isScreenLocked() ? "locked" : "refused";
    try {
      return await safari.domScreenshot({ fullPage, selector, how, run, runLarge: run });
    } catch (err) {
      if (err.notDrawn) how.failed = err;
      throw err;
    }
  };
}

// Whether the page draws itself although the screen is not locked. The extension captures what a
// window shows: its selected tab, and the part of that page in view. It would first select a tab that
// is behind another one, and so take away the tab the user looks at: that is for `exact` only. When
// the answer does not come, the page draws itself as well. An extension too old to say where its tab
// stands captures, as it always did. One that refuses the receipt refuses the picture too.
async function _drawsItself({ fullPage, exact, receipt }, how) {
  if (fullPage) how.drawn = "whole";
  else if (!exact || _wall.hosts().length) {
    const at = await _locateTab({ receipt }, 10000).catch((err) => {
      if (err.message.includes("Tab safety:")) throw err;
      return /Unknown command/.test(err.message) ? null : { active: null };
    });
    if (at?.inside) how.drawn = "kept";
    else if (at?.inside === null) how.drawn = "unasked";
    else if (at?.active === null) how.drawn = "unsure";
    else if (at?.active === false && !exact) how.drawn = "behind";
  }
  return Boolean(how.drawn);
}

function _pictureResult(base64, how) {
  const reply = imageResult(base64);
  const note = safari.drawnNote(how);
  if (note) reply.content.push({ type: "text", text: note });
  return reply;
}

const _EXACT_PARAM = z.boolean().optional().describe("For what a page cannot draw of itself (video, WebGL, frames): shows a tab that is behind another one for a moment, which the user sees, and captures it");

server.tool(
  "safari_screenshot",
  "Take a visual screenshot (base64 JPEG). EXPENSIVE — use safari_snapshot instead for most tasks. Only use screenshot when you need to verify visual layout, styling, images, or colors that snapshot can't show. Pass maxWidth (e.g. 1024) for layout checks — far fewer tokens. A page that is not on show, or wanted whole, draws itself, and the reply says so.",
  {
    receipt: _RECEIPT_PARAM,
    fullPage: z.boolean().optional().describe("Capture full page (not just viewport)"),
    exact: _EXACT_PARAM,
    maxWidth: z.coerce.number().optional().describe("Downscale to this pixel width before returning (default: env SAFARI_MCP_SCREENSHOT_MAX_WIDTH, else none). Retina captures are 2× the viewport; 1280 keeps text readable at a third fewer tokens, 800 is plenty for layout checks. 0 = never scale."),
  },
  async ({ fullPage, exact, receipt, maxWidth }) => {
    const how = { canShow: !exact };
    const base64 = await extensionOrFallback(
      "screenshot", { fullPage, ..._explicitReceipt({ receipt }) },
      () => safari.screenshot({ fullPage, exact, how }),
      { drawInPage: _drawInPageViaExtension({ fullPage, how }), behind: (receipt) => _drawsItself({ fullPage, exact, receipt }, how) }
    );
    return _pictureResult(await _downscaleJpeg(base64, maxWidth ?? _SCREENSHOT_MAX_WIDTH), how);
  }
);

server.tool(
  "safari_screenshot_element",
  "Take a screenshot of a specific element (by CSS selector). Returns a base64 image. An element of a tab that is not on show draws itself, and the reply says so.",
  { selector: z.string().describe("CSS selector of the element to capture"), exact: _EXACT_PARAM, receipt: _RECEIPT_PARAM, },
  async ({ selector, exact, receipt }) => {
    const how = { canShow: !exact };
    // The extension crops to JPEG, the AppleScript path to PNG; a miss comes back as text.
    return _pictureResult(await extensionOrFallback(
      "screenshot_element", { selector, ..._explicitReceipt({ receipt }) },
      () => safari.screenshotElement({ selector, exact, how }),
      { drawInPage: _drawInPageViaExtension({ selector, how }), behind: (receipt) => _drawsItself({ exact, receipt }, how) }
    ), how);
  }
);

// ========== SCROLL ==========

server.tool(
  "safari_scroll",
  "Scroll the page up or down",
  {
    receipt: _RECEIPT_PARAM,
    direction: z.enum(["up", "down"]).optional().describe("Scroll direction (default: down)"),
    amount: z.coerce.number().optional().describe("Pixels to scroll (default: 500)"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "scroll", { direction: args.direction, amount: args.amount, ..._explicitReceipt(args) },
      () => safari.scroll(args)
    );
    return textResult(result);
  }
);

server.tool(
  "safari_scroll_to",
  "Scroll to a specific position on the page",
  {
    receipt: _RECEIPT_PARAM,
    x: z.coerce.number().optional().describe("X position (default: 0)"),
    y: z.coerce.number().optional().describe("Y position (default: 0)"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "scroll_to", { x: args.x, y: args.y, ..._explicitReceipt(args) },
      () => safari.scrollTo(args)
    );
    return textResult(result);
  }
);

// ========== TAB MANAGEMENT ==========

server.tool(
  "safari_list_tabs",
  "The tabs of this session's Safari window, the user's own among them, with titles and addresses. Those this session opened carry their receipt. Long and rarely needed: keep the receipt of safari_new_tab.",
  {},
  async () => {
    const result = await extensionOrFallback(
      "list_tabs", {},
      () => safari.listTabs()
    );
    // Compact JSON: the indentation added about a fifth to the reply (2,816 vs 2,323 characters on one live tab list).
    return textResult(_sanitizeTabResult(result));
  }
);

server.tool(
  "safari_reload_extension",
  "Hot-reload the Safari MCP extension — forces it to reload its own code from disk without requiring manual Safari Preferences → Extensions → toggle. Use after editing extension/background.js or extension/content.js in the safari-mcp repo. The extension briefly disconnects during reload and auto-reconnects within ~2 seconds; the receipts of open tabs go on working. NOTE: this tool itself requires the extension version already installed to support the `reload_extension` command (added in v2.9.1+). If your extension is older, trigger a manual reload once to pick up this feature.",
  {},
  async () => {
    let result = await extensionOrFallback(
      "reload_extension", {},
      async () => "Extension fallback not available — this command requires the Safari MCP extension."
    ).catch((error) => { throw withAnswer(error, { type: "reload_extension" }); });
    // Proxy mode waits on the extension host inside /proxy-command. A host process
    // performs the same generation barrier here before reporting success locally.
    if (_isExtensionHost) {
      // Baseline after the response, for the same suspended-old-worker reason as the
      // proxy route above. The extension schedules runtime.reload() after responding.
      const reloadGeneration = _extensionConnectionGeneration;
      const reconnected = await _waitForExtensionGeneration(reloadGeneration, 30000);
      if (!reconnected) throw withAnswer(new Error("Extension reload did not produce a verified reconnect within 30000ms"), { type: "reload_extension" });
      if (result && typeof result === "object") result = { ...result, reconnected: true };
    }
    return textResult(result);
  }
);

server.tool(
  "safari_new_tab",
  "Open a background tab, with a URL or blank. It never takes the focus. Returns {tabIndex, safeUrl, receipt}: pass that `receipt` to every later call on this tab. It holds through reconnects and restarts, and for subagents. For one look at a page safari_run_script {url} is a single call.",
  { url: z.string().optional().describe("URL to open (empty for blank tab)"), task: _TASK_PARAM },
  async ({ url }, extra) => {
    // Safari may suspend the profile worker between calls. Give it one full wake
    // cycle; once connected, the extension creates a background profile window
    // itself when the previous last window was closed.
    const call = { waited: 0 };
    if (_preferAppleScript) await _untilExtensionIsBack("new_tab", call);

    // Enforce the tab cap: close this session's oldest tab, by its identity, if at max.
    const mySession = `${SESSION_ID}:${currentSessionId()}`;
    const evicted = await _evictOldestTab(mySession);

    const requestedUrl = String(url || "");
    let viaAppleScript = false;
    const rawResult = await extensionOrFallback(
      "new_tab", { url: requestedUrl },
      () => { viaAppleScript = true; return _openTabViaAppleScript(requestedUrl); },
      call
    );
    // AppleScript fallback returns a JSON string; extension returns an object — normalize
    let result = rawResult;
    if (typeof rawResult === 'string') {
      try { result = JSON.parse(rawResult); } catch {}
    }
    const safeResult = _sanitizeTabResult(result);
    // The client has taken its call back, so nobody will ever read this receipt.
    if (extra?.signal?.aborted && _receiptToken(safeResult?.receipt)) {
      void _closeTrackedTab({ receipt: safeResult.receipt, sessionId: mySession });
      return textResult("The call was taken back before the tab was there, so the tab is closed again.");
    }
    // Sync safari.js tracking when extension handled new_tab. The raw navigation URL
    // remains internal and is never copied into the MCP response.
    if (safeResult?.tabIndex) {
      safari.setActiveTabIndex(safeResult.tabIndex);
      // A tab AppleScript opened is tracked by _openTabViaAppleScript, by its marker.
      if (!viaAppleScript) _trackTab(safeResult.tabIndex, requestedUrl, mySession, "", safeResult.receipt);
      // The new tab is the current one, with or without a receipt.
      _setActiveReceipt(safeResult.receipt);
    }
    if (requestedUrl) {
      const trackUrl = requestedUrl;
      safari.setActiveTabURL(trackUrl);
      _addOwnedURL(trackUrl);
    }
    if (!requestedUrl) _markBlankTabOpened();
    // safari.js still holds the marker (and, for a blank tab, the URL) of the previous tab;
    // its AppleScript fallback would go back there.
    if (!viaAppleScript) safari.setActiveTabFromExtension(safeResult?.tabIndex, requestedUrl);
    // The eviction used to be stderr-only, so a session learned about its closed tab from
    // the next "receipt … stale" error. Say it in the response instead.
    let out = evicted && safeResult && typeof safeResult === "object"
      ? { ...safeResult, ..._evictionReport(evicted, safeResult.note) }
      : safeResult;
    // Nothing in an AppleScript tab's result said it had no receipt; the caller learned it
    // from the next refusal.
    if (viaAppleScript && out && typeof out === "object" && !out.receipt) {
      out = {
        ...out,
        receipt: null,
        via: "applescript",
        note: "The Safari extension was not connected, so AppleScript opened this tab without a receipt. " +
          "Keep working in it without one, or connect the extension (safari_setup says the next step) and open a new tab.",
      };
    }
    return { content: [{ type: "text", text: typeof out === 'string' ? out : JSON.stringify(out) }] };
  }
);

server.tool(
  "safari_close_tab",
  "Close the tab of `receipt`, or this session's current tab when none is given.",
  {
    receipt: z.string().optional().describe("Receipt of the tab to close"),
    url: z.string().optional().describe("Deprecated: use receipt"),
  },
  async ({ receipt, url }) => {
    const supplied = receipt || url || "";
    // Only a close that names no receipt closes the current tab. One the server cannot parse
    // ("<old receipt>", a token cut below 24 characters, a page URL) fell through to the current
    // tab's receipt, and the tab the caller was still working in closed instead of the one it named.
    const token = supplied ? _receiptToken(supplied) : _getActiveReceipt();
    if (supplied && !token) return errorResult("Tab safety: invalid tab receipt");
    let closesCurrent = false, marker = null;
    let viaAppleScript = false;
    // One close at a time (_oneCloseAtATime). Which tab is current is read when this close's turn
    // comes: a parallel call can switch tabs while it waits, and AppleScript closes the one current then.
    const result = await _oneCloseAtATime(() => {
      closesCurrent = !token || token === _getActiveReceipt();
      marker = safari.getActiveTabMarker();
      // Asking the extension would open Safari again, only to find that the tab is gone.
      if (token && _safariSessionHint.closed()) return "Safari is closed, and that tab with it.";
      return extensionOrFallback(
        "close_tab",
        token ? { receipt: token } : {},
        () => {
          if (token) throw _receiptNeedsExtension("close_tab");
          viaAppleScript = true;
          return safari.closeTab();
        }
      );
    }).catch((err) => {
      if (!err?.closed) throw err;
      return `That tab was closed already, ${err.closed}.`;
    });
    // The extension closed the receipt's tab; AppleScript, the tab carrying the session's marker.
    _untrackClosedTab(viaAppleScript ? { marker } : { receipt: token });
    // Closing another tab by its receipt leaves the current one current.
    if (viaAppleScript || closesCurrent) _clearActiveReceipt();
    // AppleScript's closeTab() forgets the tab it closed. After the extension's close, safari.js
    // still tracked the closed tab by index and URL, and that index now names whichever tab
    // shifted into it.
    if (!viaAppleScript && closesCurrent) {
      safari.setActiveTabIndex(null);
      safari.setActiveTabURL(null);
    }
    return textResult(result);
  }
);

server.tool(
  "safari_switch_tab",
  "Make another tab this session's current one, by `receipt`, or by `index` in its window. Safari does not come forward. Rarely needed: a call with `receipt` goes to its tab anyway.",
  {
    index: z.coerce.number().optional().describe("Its place in the window, from 1"),
    receipt: z.string().optional().describe("Receipt of the tab; counts when both are given"),
    url: z.string().optional().describe("Deprecated: use receipt"),
  },
  async ({ index, receipt, url }) => {
    const supplied = receipt || url || "";
    const token = _receiptToken(supplied);
    if (supplied && !token) {
      const msg = "⚠️ Tab safety: refusing switch_tab — invalid receipt.";
      console.error(`[Safari MCP] ${msg}`);
      return errorResult(msg);
    }
    if (!token && (!Number.isInteger(index) || index < 1)) {
      return errorResult("Tab safety: switch_tab requires a positive index or a valid receipt");
    }
    if (index !== undefined && (!Number.isInteger(index) || index < 1)) {
      return errorResult("Tab safety: switch_tab index must be a positive integer when provided");
    }

    // Tab ownership check: verify target tab is one we opened
    // `_ownedTabURLs.size > 0` alone skipped this whole lookup for a session that had opened
    // nothing — fine while switch_tab could only reach owned tabs, but adoption (#92) has to
    // work from a cold session, which is precisely the "read the article in my current tab"
    // case the opt-in exists for.
    if (!process.env.SAFARI_PROFILE && (_ownedTabURLs.size > 0 || allowUserTabs())) {
      // Get target tab's URL via list_tabs before switching
      try {
        const tabs = await extensionOrFallback(
          "list_tabs", {},
          () => safari.listTabs()
        );
        const parsed = typeof tabs === 'string' ? JSON.parse(tabs) : tabs;
        const target = parsed.find(t => t.index === index);
        if (target && target.url && !_isURLOwned(target.url)) {
          // about:blank / missing value tabs are owned if tracked in _openedTabs
          const isBlankOwned = (target.url === 'about:blank' || target.url === 'missing value') && (!!_trackedAtIndex(index) || _ownedTabURLs.has(BLANK_TAB_SENTINEL));
          // A tab THIS session opened may have redirected away from the URL we
          // registered (/dashboard -> /login, any 302), so the URL alone stops
          // being proof and the tab became permanently un-switchable. But a
          // recorded index is not proof either: Safari renumbers every index
          // whenever any tab closes, so a stale one can point straight at a
          // user's tab. Require BOTH — the index we opened AND the origin we
          // opened it on. That mirrors the origin
          // boundary the extension keeps on its own receipts, so nothing that
          // would survive the extension's check is lost here. A URL still proves
          // nothing about WHICH tab this is, so the AppleScript fallback also needs
          // the session's marker on the tab (safari.js switchTab()).
          const trackedOrigin = _originOf(_trackedAtIndex(index)?.url);
          const isTrackedRedirect = !!trackedOrigin && trackedOrigin === _originOf(target.url);
          if (!isBlankOwned && !isTrackedRedirect && !allowUserTabs()) {
            const msg = `⚠️ Tab safety: refusing switch_tab to index ${index} (${_safeUrlForOutput(target.url)}) — not opened by this MCP session. Open the page with safari_new_tab, or ask the person for what you need from it.`;
            console.error(`[Safari MCP] ${msg}`);
            return errorResult(msg);
          }
          // With the opt-in the switch goes ahead, and the AppleScript fallback below adopts the tab (#92).
        }
      } catch {}
    }
    let viaAppleScript = false;
    const result = await extensionOrFallback(
      "switch_tab", token ? { ...(index ? { index } : {}), receipt: token } : { index },
      async () => {
        if (token) throw _receiptNeedsExtension("switch_tab");
        viaAppleScript = true;
        try {
          return await safari.switchTab(index);
        } catch (err) {
          // switchTab() claims only a tab carrying a marker of this session. With the opt-in, any
          // other tab is adopted instead (#92): it gets the session's adoption marker, which it
          // keeps wherever it navigates, and which no close accepts. The URL check above passes
          // the user's tab on a URL the session owns, so only this marker tells it apart.
          if (!err?.unproven || !allowUserTabs()) throw err;
        }
        const claimed = await safari.switchTab(index, { adopt: true });
        console.error(`[Safari MCP] switch_tab adopted ${_safeUrlForOutput(safari.getActiveTabURL())} (user tab, opted-in via SAFARI_MCP_ALLOW_USER_TABS)`);
        return claimed;
      }
    );
    // Adopted just now, or earlier: switchTab() keeps an adopted tab in the adoption family.
    const adopted = viaAppleScript && safari.isActiveTabAdopted();
    const safeResult = _sanitizeTabResult(result);
    // Sync safari.js state so AppleScript fallback targets the correct tab
    const resolvedIndex = safeResult?.tabIndex || index;
    if (resolvedIndex) safari.setActiveTabIndex(resolvedIndex);
    // The real path, not the one masked for output: AppleScript finds the tab by URL prefix.
    if (viaAppleScript && safeResult?.safeUrl) safari.setActiveTabURL(_tabUrlKey(_tabResultUrl(result)));
    // …including the marker, which still names the last tab AppleScript claimed. The URL is left
    // unknown, as run_script's switchTab leaves it: the extension reports where the tab is now,
    // which after a redirect or a login bounce is a page this session never registered, and the
    // ownership guard refused every write after it, though the extension had proven the tab by its id.
    if (!viaAppleScript && safeResult && typeof safeResult === "object") {
      safari.setActiveTabFromExtension(resolvedIndex, null);
    }
    if (safeResult?.receipt || token) _setActiveReceipt(safeResult?.receipt || token);
    // A switch by INDEX gets no receipt back, and the session was still holding the one it
    // minted for the PREVIOUS tab. Every later command auto-attaches that receipt, so the
    // switch reported `owned: true` and then the next evaluate/click died with "receipt is
    // forged, stale, ambiguous, or not valid for this origin" — a dead end with no way out
    // but opening another tab. Drop the stale capability instead: without one the command
    // targets the tab this switch just selected, which is exactly what was asked for.
    else _setActiveReceipt("");
    // Say so in the result, not only in the log: an agent that adopted a user's tab should
    // be able to see that from the answer it got (#92, condition 3).
    const reported = adopted ? { ...safeResult, note: "(user tab, opted-in)" } : safeResult;
    return { content: [{ type: "text", text: JSON.stringify(reported) }] };
  }
);

// ========== WAIT ==========

server.tool(
  "safari_wait_for",
  "Wait for an element or text to appear on the page",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector to wait for"),
    text: z.string().optional().describe("Text to wait for"),
    timeout: z.coerce.number().optional().describe("Timeout in ms (default: 10000)"),
  },
  async (args) => {
    const result = await extensionOrFallback(
      "wait_for", { selector: args.selector, text: args.text, timeout: args.timeout, ..._explicitReceipt(args) },
      () => safari.waitFor(args)
    );
    return textResult(result);
  }
);

server.tool(
  "safari_wait_for_new_tab",
  "Wait for a tab that opens from now on, such as a popup or a sign-in window, and return its title and address. Without the Safari extension it becomes this session's current tab; with it, only a tab that this session opened does, and its receipt is returned. To click what opens a window and work in it, take safari_run_script's step click_and_open_popup.",
  {
    timeout: z.coerce.number().optional().describe("Timeout in ms (default: 10000)"),
    urlContains: z.string().optional().describe("Only match new tabs whose URL contains this string"),
  },
  async ({ timeout, urlContains }, extra) => {
    const timeoutMs = timeout || 10000;
    // Every listing says where it came from. AppleScript lists one window by id (`win`): the one
    // this session's own tab is in, proven by its marker when AppleScript first lists, and a claim
    // through AppleScript goes to that window. Listings of whichever window was in front made a
    // tab of the user's other window look new, and the claim stamped the session's own marker on
    // it. A listing from the other source starts the comparison over instead of comparing tabs
    // across them.
    let win = null;
    const list = async () => {
      let via = "extension";
      const raw = await extensionOrFallback("list_tabs", {}, async () => {
        via = "applescript";
        if (!win) win = await safari.sessionTabWindow();
        const listed = await safari.listWindowTabs(win);
        win = listed.win;
        return listed.tabs;
      });
      return { via, tabs: typeof raw === "string" ? JSON.parse(raw) : raw };
    };
    // A listed tab's URL: AppleScript lists `url`, the extension `safeUrl` (origin and path).
    const urlOf = (t) => t.url ?? t.safeUrl;
    // Switch to the new tab and own it for THIS session, else the next interaction trips the
    // tab-safety guard. Its marker names it only if AppleScript made the switch (and stamped
    // it); the extension answers with the tab's receipt instead. A tab AppleScript listed is
    // claimed through AppleScript, in the pinned window, at once: its index is a position there,
    // not in the extension's window, and waiting out the extension's switch_tab first (30 s
    // while its worker is busy) left time for another tab to slide under that index. AppleScript
    // never claims a tab only the extension's listing saw.
    const adopt = async (t, via) => {
      extra?.wall?.site(urlOf(t), true); // such a site is not for agents, whoever opened it
      const viaAppleScript = via === "applescript";
      let switched;
      if (viaAppleScript) {
        if (!win) throw new Error("Tab safety: AppleScript did not say which window it listed, so it cannot tell which tab opened, and this session claimed none. The tab stays open, and another safari_wait_for_new_tab will not report it: that call starts from a listing that already has it.");
        switched = _sanitizeTabResult(await safari.switchTab(t.index, { claim: true, win, expectUrl: t.url }));
      } else {
        const raw = await extensionOrFallback("switch_tab", { index: t.index }, () => {
          throw new Error("Tab safety: a new tab opened, but the Safari extension could not switch to it and AppleScript cannot tell which tab of its own window that is, so this session did not claim it. The tab stays open, and another safari_wait_for_new_tab will not report it: that call starts from a listing that already has it. Check the extension with safari_doctor.");
        }).catch((err) => {
          // The extension takes over only what it opened for this session: of any other tab it cannot tell whether the
          // page opened it or the user did.
          if (!/not opened by this MCP session/.test(err?.message)) throw err;
          throw new Error(`Tab safety: a tab opened, ${t.title || "untitled"} (${_safeUrlForOutput(urlOf(t))}), but this session did not open it (a page or the user did), so it was left alone and your current tab is the same as before. Open that address with safari_new_tab. A window that has to talk to the page that opened it, such as a sign-in, needs safari_run_script's step {do:"click_and_open_popup", selector} in place of the click, in a session with a Safari profile.`);
        });
        switched = _sanitizeTabResult(raw);
        // The extension switches to whatever tab sits at the index when it runs the command, and
        // answers "Tab not found" as if it had switched: a tab that closed or moved in between
        // handed the session another tab of its own, or none, under the new tab's name.
        // Compared unmasked: two documents whose ids are masked would look like one tab.
        const landed = _tabUrlKey(_tabResultUrl(raw));
        if (landed === "unknown" || landed !== _tabUrlKey(urlOf(t))) {
          throw Object.assign(new Error("Tab safety: the Safari extension switched to another tab than the one the listing saw (a tab closed or moved in between), so this session did not claim it."), { moved: true });
        }
      }
      safari.setActiveTabIndex(t.index);
      safari.setActiveTabURL(t.url);
      if (!viaAppleScript) safari.setActiveTabFromExtension(t.index, t.url);
      // A "new" tab can be one adopted from the user that moved or navigated while this waited.
      // It stays adopted, and recording it among the tabs this session opened would hand it to
      // the tab cap and the shutdown cleanup, which close those.
      if (!safari.isActiveTabAdopted()) {
        _trackTab(t.index, t.url, `${SESSION_ID}:${currentSessionId()}`, viaAppleScript ? safari.getActiveTabMarker() : "", switched?.receipt);
      }
      _setActiveReceipt(switched?.receipt);
      const named = switched?.receipt ? `. Its receipt: ${switched.receipt}` : "";
      return { content: [{ type: "text", text: `Found new tab: ${t.title} (${_safeUrlForOutput(urlOf(t))})${named}` }] };
    };
    // Whether every tab of `was` is still there on its URL, in order, in `is`: only then can a tab
    // `is` added be told from the old ones. The first `index:url` pair not seen before was often a
    // tab of the user's that had navigated, or had moved when another closed, and the claim stamped
    // the session's own marker on it.
    // ponytail: tabs are told apart by URL alone (AppleScript has no tab id and no opener), so any
    // tab the user opens in the window during the wait counts as new, a new tab that opens on the
    // very URL a tab of the user's leaves in the same poll can pass for it (as can a tab of the
    // user's that lands on the URL of a new tab closing next to it, while another tab opens further
    // along, which leaves the same listings as that new tab staying put), and the claim stamps
    // whatever tab sits at the listed index a script later unless switchTab checks `expectUrl`.
    const intact = (was, is) => {
      const seen = new Set(was.map(urlOf));
      const kept = is.filter((t) => seen.has(urlOf(t)));
      return kept.length === was.length && kept.every((t, i) => urlOf(t) === urlOf(was[i]));
    };
    // Where the new tabs `last` showed are in `is`: each still on its URL, shown by no more and no
    // fewer tabs than before, and in its place while the other tabs only navigated (as many tabs as
    // before), or still there while the others only closed (the rest on their URLs, in order) and
    // none next to it. A tab that went next to a new one could instead have landed on its URL as the
    // new one went, and a tab that joins it on its URL could be taken for it; a neighbour counts as
    // still there only while as many tabs as before show its URL, or a twin could stand in for it.
    // Null when unsure.
    const stillNew = (last, urls, is) => {
      const count = (tabs, u) => tabs.filter((t) => urlOf(t) === u).length;
      const at = (tabs, u) => tabs.findIndex((t) => urlOf(t) === u);
      if (urls.some((u) => count(is, u) !== count(last, u))) return null;
      if (is.length === last.length) return urls.some((u) => at(is, u) !== at(last, u)) ? null : urls.map((u) => is[at(is, u)]);
      const there = new Set();
      let j = 0;
      last.forEach((t, k) => { if (j < is.length && urlOf(is[j]) === urlOf(t)) { there.add(k); j++; } });
      const stays = (k) => count(is, urlOf(last[k])) === count(last, urlOf(last[k]));
      const neighbours = (u) => [at(last, u) - 1, at(last, u) + 1].every((k) => k < 0 || k >= last.length || (there.has(k) && stays(k)));
      return j === is.length && urls.every(neighbours) ? urls.map((u) => is[at(is, u)]) : null;
    };
    // Get current tab list
    let before = await list();
    // Every URL a baseline showed. A new tab is one on a URL none of them showed, so a tab that
    // left the window and came back (reopened, or dragged out and in again) is not new either.
    const shown = new Set(before.tabs.map(urlOf));
    // The new tabs not claimed yet (still on about:blank, not matching urlContains, or refused),
    // by URL, and the listing that showed them; and whether any tab opened at all.
    let pending = { last: before.tabs, urls: [] };
    let opened = false;

    // Poll for new tab — detect by count increase + tabs on new URLs
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 500));
      const now = await list().catch((err) => {
        // A listing that fails (the window pin refused, AppleScript failed) takes the wait's record
        // of a tab that opened with it: say so, as the timeout would.
        if (opened && err instanceof Error) err.message += " A tab opened during the wait; if it is still open, another safari_wait_for_new_tab will not report it.";
        throw err;
      });
      // A listing where a tab closed or navigated becomes the baseline, so a tab of the user's that
      // navigated meanwhile is not new once one opens; so does one from the other source. A new
      // tab not claimed yet stays out of it while the other tabs only navigated in place or only
      // closed: taken into it, it was never new again, and the wait timed out on a popup that
      // was still loading when another tab changed. Any other change, or one as a tab opened,
      // takes every tab in: held against the older baseline, whichever of two tabs that changed
      // navigated first looked new, the user's too.
      if (now.via !== before.via || !intact(before.tabs, now.tabs)) {
        const same = now.via === before.via;
        const kept = !pending.urls.length ? [] : same ? stillNew(pending.last, pending.urls, now.tabs) : null;
        // Only AppleScript lists one window by id: the extension can list whichever window is in front.
        if (same && now.via === "applescript" && now.tabs.length > before.tabs.length) opened = true;
        before = { ...now, tabs: now.tabs.filter((t) => !kept?.includes(t)) };
        for (const t of before.tabs) shown.add(urlOf(t));
        pending = { last: now.tabs, urls: kept ? pending.urls : [] };
        continue;
      }
      const old = new Set(before.tabs.map(urlOf));
      pending = { last: now.tabs, urls: now.tabs.map(urlOf).filter((u) => !old.has(u)) };
      if (pending.urls.length) opened = true;
      for (const tab of now.tabs) {
        // A new tab still on about:blank (an OAuth popup before it loads) is claimed at a later
        // poll, once it shows its URL: a later listing found it again by index, and by then that
        // could be another tab.
        if (urlOf(tab) === 'about:blank' || shown.has(urlOf(tab))) continue;
        if (urlContains && !String(urlOf(tab)).includes(urlContains)) continue;
        try {
          return await adopt(tab, now.via);
        } catch (err) {
          // A tab another session opened in this window meanwhile, whose marker the claim refuses
          // to overwrite (`otherSession`), or a tab that no longer shows the page the listing saw
          // (`moved`: one closed in between and slid another under the index). Neither is the
          // tab this waits for, and a later listing can still show it.
          if (!err?.otherSession && !err?.moved) throw err;
        }
      }
    }
    return { content: [{ type: "text", text: opened
      ? "TIMEOUT: a tab opened during the wait, but none this call could claim: it could not be told apart from a tab that changed at the same time, urlContains ruled it out, or its claim was refused. If it is still open, another safari_wait_for_new_tab will not report it: open it again during a new wait, or ask the user."
      : "TIMEOUT: no new tab appeared" }] };
  }
);

// ========== FRAMES ==========

server.tool(
  "safari_list_frames",
  "The documents of a tab, the page and every iframe, with frameId, address and text length. For what sits in a cross-origin iframe (an embedded app, a payment field), which safari_read_page and safari_evaluate do not see: pass the frameId, or a part of the address, as safari_evaluate's `frame`.",
  {
    receipt: _RECEIPT_PARAM,
  },
  async (args) => {
    const result = await extensionOrFallback(
      "list_frames", { ..._explicitReceipt(args) },
      () => { throw new Error("safari_list_frames needs the extension — AppleScript cannot enumerate frames. safari_setup says how to connect it."); }
    );
    return textResult(redactUrlFields(result));
  }
);

// ========== EVALUATE JAVASCRIPT ==========

server.tool(
  "safari_evaluate",
  "Run JavaScript in the page and get its value back. `return` and `await` work at the top level, and a script that threw is an error. One run has 25 s: for longer work store the result on window and wait for it. On a site that refuses scripts it runs beside the page: it sees the elements but not the page's variables, and the reply says so.",
  {
    script: z.string().describe("JavaScript to run"),
    frame: z.union([z.string(), z.number()]).optional().describe("Run inside an iframe: its frameId from safari_list_frames, or a part of its URL that no other frame has. An embedded app or checkout is out of the main document's reach."),
    receipt: _RECEIPT_PARAM,
  },
  async (args) => _evaluateReply(await _evaluateScript(args))
);

server.tool(
  "safari_eval_file",
  "Run the JavaScript in a file on this Mac, as safari_evaluate runs a script. For a script too long to pass inline, such as one that carries an upload as base64.",
  {
    path: z.string().describe("Absolute path of the .js file"),
    receipt: _RECEIPT_PARAM,
  },
  async ({ path, ...args }) => _evaluateReply(await _evaluateScript({ script: safari.readScriptFile(path), ...args }))
);

// ========== ELEMENT INFO ==========

server.tool(
  "safari_get_element",
  "One element in detail: tag, text, position, attributes, whether it is visible",
  { selector: z.string().describe("CSS selector"), receipt: _RECEIPT_PARAM, },
  async (args) => {
    const result = await extensionOrFallback(
      "get_element", { selector: args.selector, ..._explicitReceipt(args) },
      () => safari.getElementInfo(args)
    );
    return textResult(result);
  }
);

server.tool(
  "safari_query_all",
  "The elements that match a CSS selector: tag, text, href, value and place. In an iframe the place is relative to that frame, so click there by selector or ref and not by x/y.",
  {
    selector: z.string().describe("CSS selector"),
    limit: z.coerce.number().optional().describe("Max results (default: 20)"),
    receipt: _RECEIPT_PARAM,
  },
  async (args) => {
    // Each match names its frame by URL ("frame"); masked as a tab's URL is.
    const result = redactUrlFields(await extensionOrFallback(
      "query_all", { selector: args.selector, limit: args.limit, ..._explicitReceipt(args) },
      () => safari.querySelectorAll(args)
    ));
    // The matches live inside a child frame, so their x/y are that frame's viewport
    // coordinates while safari_click and friends take page coordinates. Warn in the
    // result text, which is the only part of this an agent actually reads.
    if (typeof result === "string" && result.includes('"frameRelative":true')) {
      return textResult(
        result +
          "\n\nNote: these matches are inside a child frame. Their x/y are relative to that frame's viewport (see \"frame\"), not to the page — click them by selector or by a safari_snapshot ref; passing these coordinates to safari_click lands somewhere else."
      );
    }
    return textResult(result);
  }
);

// ========== HOVER ==========

server.tool(
  "safari_hover",
  "Hover over an element",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref from safari_snapshot"),
    selector: z.string().optional().describe("CSS selector"),
    x: z.coerce.number().optional().describe("X coordinate"),
    y: z.coerce.number().optional().describe("Y coordinate"),
  },
  async (args) => {
    const sel = args.ref ? safari.refSelector(args.ref) : args.selector;
    const result = await extensionOrFallback(
      "hover", { selector: sel, x: args.x, y: args.y, ..._explicitReceipt(args) },
      () => safari.hover(args)
    );
    return textResult(result);
  }
);

// ========== DIALOG HANDLING ==========

server.tool(
  "safari_handle_dialog",
  "Answer the page's next dialog (alert, confirm or prompt) in advance, right before the click that brings it up. One that opens stops the page until the person at the Mac answers it. It holds for one dialog and for two minutes; the reply of the call that meets the dialog says what the page asked and what it got.",
  {
    receipt: _RECEIPT_PARAM,
    action: z.enum(["accept", "dismiss"]).optional().describe("OK or Cancel (default: accept)"),
    text: z.string().optional().describe("What to enter if the dialog asks for a text (default: what it suggests itself)"),
  },
  async (args) => {
    const result = await safari.handleDialog(args);
    _dialogs.set(args.receipt);
    return textResult(result);
  }
);

// ========== WINDOW ==========

server.tool(
  "safari_resize",
  "Sets the size of the Safari window that holds this tab, and moves that window to the top left corner of the screen. The other tabs in it change with it, and nothing sets it back. For the size of a phone or a tablet use safari_emulate, which safari_reset_emulation takes back.",
  {
    width: z.coerce.number().describe("Of the whole window, in points"),
    height: z.coerce.number().describe("Of the whole window, in points"),
  },
  async (args) => {
    _assertTabOwnership("resize", _explicitReceipt(args));
    const result = await safari.resizeWindow(args);
    return textResult(result);
  }
);

// ========== DRAG ==========

server.tool(
  "safari_drag",
  "Drag an element onto another one or to a position: a card, a row, a slider's knob, a frame's corner. Each end is a selector or x/y in the window. The reply says where it stands afterwards, or that the page took nothing there.",
  {
    sourceSelector: z.string().optional().describe("CSS selector of what to drag (its handle, if it has one)"),
    targetSelector: z.string().optional().describe("CSS selector of where to drop it"),
    sourceX: z.coerce.number().optional().describe("Source X coordinate"),
    sourceY: z.coerce.number().optional().describe("Source Y coordinate"),
    targetX: z.coerce.number().optional().describe("Target X coordinate"),
    targetY: z.coerce.number().optional().describe("Target Y coordinate"),
  },
  async (args) => {
    const result = await safari.drag(args);
    return textResult(result);
  }
);

// ========== UPLOAD FILE ==========

server.tool(
  "safari_upload_file",
  "Give a page a file of this Mac, without a file window. ref or selector names the file field, the button or label that opens it, or the place where files are dropped: do not click it first. The reply says what holds the file now, or what the page shows of it. For an image in a composer pass verifyPreview:true, since some sites say 'attached' and publish without it.",
  {
    receipt: _RECEIPT_PARAM,
    ref: z.string().optional().describe("Ref from safari_snapshot: the file field (a hidden one is listed too), what opens it, or the drop zone"),
    selector: z.string().optional().describe("CSS selector of the same"),
    filePath: z.string().describe("Absolute path to the file to upload"),
    verifyPreview: z.boolean().optional().describe("Wait for the page to show a picture of the file, and fail with NO PREVIEW when none comes. The Mac's own file window is tried before that, where it can be used."),
    forceNative: z.boolean().optional().describe("Use the Mac's own file window at once, for a site that refuses other uploads. Needs an unlocked screen and Safari in front."),
  },
  async (args) => {
    // The receipt first: for a caller with no state of its own it is what names the tab, and the
    // guard has to see it. The upload bypasses extensionOrFallback, so assert ownership here.
    _assertTabOwnership("upload_file", _explicitReceipt(args));
    if (!args.ref && !args.selector) {
      throw new Error("Nothing was uploaded: say where the file goes, with `ref` or `selector`: the file field, the button that opens it, or the place for dropped files. safari_snapshot lists a field that the page hides, too.");
    }
    const selector = args.ref ? safari.refSelector(args.ref) : args.selector;
    if (args.forceNative) safari.needsMacPermission("Choosing the file in the Mac's own window (forceNative)");
    // AppleScript carries the file; it finds the tab by its marker in the profile's first window,
    // and the extension can say which of the profile's windows holds it (see _locusWindows).
    const result = await safari.uploadFile({ ...args, selector, locate: _tabLocusFromExtension });
    return textResult(result);
  }
);

// ========== PASTE IMAGE ==========

server.tool(
  "safari_paste_image",
  "Paste an image file of this Mac into the editor that has the focus (Medium, dev.to and the like): click into it first. One that takes no pasted file gets it as a drop. The clipboard stays as it is.",
  {
    receipt: _RECEIPT_PARAM,
    filePath: z.string().describe("Absolute path to the image file (PNG, JPG, WebP)"),
  },
  async ({ filePath, receipt }) => {
    // As safari_upload_file: the receipt before the guard, and the extension's locus for the scan.
    _assertTabOwnership("paste_image", _explicitReceipt({ receipt }));
    const result = await safari.pasteImageFromFile({ filePath, locate: _tabLocusFromExtension });
    return textResult(result);
  }
);

// ========== EMULATE (DEVICE SIMULATION) ==========

server.tool(
  "safari_emulate",
  `Emulate a mobile device: sizes the Safari window to the device's CSS viewport and overrides navigator.userAgent/platform/maxTouchPoints (iOS/iPadOS 27 values) in the current page — JavaScript only: the HTTP User-Agent header is unchanged and a reload or navigation clears it. Devices: ${Object.keys(safari.EMULATION_DEVICES).join(", ")}. Or pass width/height (and userAgent).`,
  {
    device: z.string().optional().describe("Device name from the list in the description, e.g. iphone-18-pro, iphone-air, ipad-pro-11"),
    width: z.coerce.number().optional().describe("Custom viewport width"),
    height: z.coerce.number().optional().describe("Custom viewport height"),
    userAgent: z.string().optional().describe("Custom user agent string"),
  },
  async (args) => {
    _assertTabOwnership("emulate", _explicitReceipt(args));
    const result = await safari.emulate(args);
    return textResult(result);
  }
);

server.tool(
  "safari_reset_emulation",
  "Reset device emulation: restores the window size from before safari_emulate and removes its navigator overrides (no reload)",
  {},
  async (args) => {
    _assertTabOwnership("reset_emulation", _explicitReceipt(args));
    const result = await safari.resetEmulation();
    return textResult(result);
  }
);

// ========== COOKIES & STORAGE ==========

server.tool(
  "safari_get_cookies",
  "The page's cookies, as its scripts see them: without the HttpOnly ones",
  {},
  async () => {
    const result = await safari.getCookies();
    return { content: [{ type: "text", text: result || "(no cookies)" }] };
  }
);

server.tool(
  "safari_local_storage",
  "The page's localStorage: one `key` whole, or every key with its value cut at 200 characters",
  { key: z.string().optional().describe("The key to read") },
  async ({ key }) => {
    const result = await safari.getLocalStorage({ key });
    return { content: [{ type: "text", text: result || "(empty)" }] };
  }
);

// ========== NETWORK ==========

server.tool(
  "safari_network",
  "What the page has loaded, with addresses and times, also before this call. For methods and status codes use safari_network_details.",
  { limit: z.coerce.number().optional().describe("Max requests to return (default: 50)") },
  async ({ limit }) => {
    const result = await safari.getNetworkRequests({ limit });
    return textResult(redactRequestList(result));
  }
);

// ========== RUN SCRIPT (multi-step) ==========

server.tool(
  "safari_run_script",
  "Look at a page, or run a batch of steps in it, in one call. With `url` it opens its own background tab, waits for the page, runs the steps and closes the tab, also after a failure (keepOpen:true leaves it open and returns its receipt). With `receipt` it works in your tab. A step is {do:\"<action>\", …its parameters}: any safari_* tool by name, or read, see (snapshot), shot, eval, go, wait {text | selector | js | url | ms}. Stops at the first step that fails and says what ran. Returns what the steps read, pictures included; return:\"all\" adds the replies of the others. {do:\"help\", tool:\"<name>\"} lists an action's parameters.",
  {
    url: z.string().optional().describe("Open this address in a tab of its own"),
    receipt: _RECEIPT_PARAM,
    steps: z.array(z.object({ do: z.string().optional().describe("The action") }).passthrough()).optional()
      .describe("What to do, in order. Left out with a url: read the page"),
    keepOpen: z.boolean().optional().describe("Leave the tab of `url` open"),
    return: z.enum(["reads", "all"]).optional().describe("What comes back (default: reads)"),
    timeout: z.coerce.number().optional().describe("Ms for the whole call (default: 45000, at most 110000)"),
    task: _TASK_PARAM,
  },
  async ({ steps, task, ...rest }, extra) => {
    // The form this tool had before v2: steps of {action, args} and nothing else, actions with names of their own, and a
    // JSON list of what each step gave.
    const former = steps?.length > 0 && steps.every((step) => step.action && Object.keys(step).every((key) => key === "action" || key === "args") &&
      !/^(?:read|see|shot|eval|go|wait|help|safari_.*)$/.test(step.action));
    if (!former || Object.values(rest).some((value) => value !== undefined)) {
      return runBatch({ ...rest, steps, task }, _batchHost(tools, extra, _stepsHoldTo));
    }
    // Preserve the full historical action surface for non-profile installations.
    // Named-profile sessions cannot use it because safari.runScript drives Safari via
    // AppleScript and loses the verified profile/tab-id boundary; they use the
    // extension-only dispatcher below.
    if (!_preferAppleScript) {
      const mySession = `${SESSION_ID}:${currentSessionId()}`;
      const onStep = (action, stepArgs) => {
        _control.beforeStep();
        // getReceipt is guarded in extensionOrFallback, which sees the receipt the step names and leaves
        // a rotation that names one to the extension. The check below is given no payload, so it would not
        // see that receipt and would judge the URL safari.js holds: after a redirect during an AppleScript
        // load, one the session never registered.
        if (action === "getReceipt") return;
        if (action === "navigate" || action === "navigateAndRead") {
          _assertTabOwnership(`run_script:${action}`);
          _claimURL(stepArgs?.url);
          return;
        }
        // These steps run through AppleScript here, which cannot tell which tab a receipt names:
        // closeTab closed the session's current tab in its place, and switchTab claimed a tab
        // with no index at all.
        if ((action === "closeTab" || action === "switchTab") &&
            (stepArgs?.receipt || stepArgs?.receiptUrl || stepArgs?.url)) {
          throw new Error(
            `Tab safety: without SAFARI_PROFILE, run_script's ${action} runs through AppleScript, which ` +
            `cannot tell which tab a receipt names. Pass the receipt to safari_${action === "closeTab" ? "close_tab" : "switch_tab"} instead.`
          );
        }
        // A switch that cannot happen stops the batch: the steps after it were meant for the tab
        // it names, and would run in the current one instead.
        if (action === "switchTab") {
          const idx = Number(stepArgs?.index);
          if (!Number.isInteger(idx) || idx < 1) {
            throw new Error("Tab safety: run_script's switchTab needs the tab's index (a positive integer).");
          }
        }
        // A closeTab step is a close_tab, so every refusal that belongs to closing applies to it,
        // the one for a tab adopted from the user included (#92, condition 2).
        if (_stepNeedsOwnTab(action)) {
          _assertTabOwnership(action === "closeTab" ? "close_tab" : `run_script:${action}`);
        }
      };
      // A tab the extension opened carries a marker only once AppleScript has needed it as the
      // current tab, so switchTab() cannot prove the others. The extension can, by the tab's id.
      const switchTab = async ({ index }) => {
        try {
          return await safari.switchTab(index);
        } catch (err) {
          if (!err?.unproven || !_extensionConnected) throw err;
          return _runExtensionBatchAction("switchTab", { index: Number(index) });
        }
      };
      // A newTab step opens its tab as safari_new_tab does: under the session's tab cap, which first
      // closes the session's oldest tab when it already has MAX_TABS, and as one of the session's
      // own tabs, claimed and tracked (_openTabViaAppleScript). It used to claim nothing, so every
      // write step after newTab{url} was refused on the session's own tab, and to track nothing, so
      // a batch's tabs escaped the cap, shutdown cleanup and the memory sweep.
      const newTab = async ({ url }) => {
        const evicted = await _evictOldestTab(mySession);
        const result = await _openTabViaAppleScript(String(url || ""));
        if (!evicted) return result;
        // Name the tab the cap closed, as safari_new_tab does.
        let tab = {};
        try { tab = JSON.parse(result); } catch {}
        return { ...tab, ..._evictionReport(evicted) };
      };
      // A closeTab step forgets the tab it closed, as safari_close_tab does after an AppleScript
      // close: closeOwnTab() closes only the tab that carries the session's marker. One close at a
      // time (_oneCloseAtATime).
      const closeTab = ({ index }) => _oneCloseAtATime(async () => {
        const marker = safari.getActiveTabMarker();
        const result = await safari.closeOwnTab(index);
        _untrackClosedTab({ marker });
        return result;
      });
      // Only the extension can rotate a receipt, and the legacy action table had no getReceipt, so
      // the step the origin refusal advises came back "Unknown action" and the tab stayed stranded.
      // It has to name its tab here: this batch's AppleScript steps (newTab, switchTab) move to a
      // tab without touching the session's receipt, which then names a tab the batch has left.
      const getReceipt = (stepArgs) => {
        if (!stepArgs?.receipt) {
          throw new Error("Tab safety: without SAFARI_PROFILE, getReceipt needs the receipt of the tab it rotates, in args.receipt.");
        }
        return _runExtensionBatchAction("getReceipt", stepArgs);
      };
      // The script as safari_evaluate runs it, in the tab this batch is in: that one only AppleScript knows.
      const evaluate = async ({ script }) => {
        const source = runnableScript(String(script ?? ""));
        const mark = newMark();
        const value = await safari.evaluate({ script: source, mark });
        const thrown = thrownBy(value, mark);
        if (thrown) throw scriptThrew(thrown, source);
        return value;
      };
      const actions = { switchTab, newTab, closeTab, getReceipt, evaluate };
      // No receipt names the tab that these steps work in, so its page is asked where it is.
      const atTheWall = (action, stepArgs) => extra?.wall?.tool(action, stepArgs, () => safari.runJSQuick("location.href"));
      const beforeStep = (action, stepArgs) => { onStep(action, stepArgs); return atTheWall(action, stepArgs); };
      return textResult(await safari.runScript({ steps, onStep: beforeStep, actions, redact: _redactStepResult }));
    }

    // Keep every step in one MCP request/session and route it through
    // extensionOrFallback. In a named Safari profile this is extension-only; the old
    // safari.runScript path invoked AppleScript directly and also passed object args to
    // positional functions such as newTab(url), producing `u.split is not a function`.
    const results = [];
    const stopOnSemanticMiss = new Set([
      "newTab", "switchTab", "closeTab", "navigate", "navigateAndRead", "waitFor",
      "click", "clickAndOpenPopup", "fill", "fillForm", "clearField", "typeText", "selectOption",
      "pressKey", "scroll", "scrollTo", "scrollToElement", "hover", "evaluate",
      "reload", "goBack", "goForward",
    ]);
    for (const step of steps) {
      try {
        const asked = extra?.wall?.tool(step.action, step.args);
        if (asked) await asked;
        const result = await _runExtensionBatchAction(step.action, step.args || {});
        const semanticFailure = _isBatchSemanticFailure(result, step.action);
        const told = _redactStepResult(step.action, result);
        if (semanticFailure && stopOnSemanticMiss.has(step.action)) {
          results.push({ action: step.action, error: told });
          break;
        }
        results.push({ action: step.action, result: told });
      } catch (err) {
        results.push({ action: step.action, error: err?.message || String(err) });
        break;
      }
    }
    return textResult(JSON.stringify(results));
  }
);

// A step of safari_run_script only: seldom needed, and a tool's definition costs every client that loads it.
finish("safari_click_and_open_popup", [
  "Click once where the page would open a window of its own, which Safari blocks for a script, and open that address as a " +
    "background tab instead: the steps after it work there. For a sign-in window, for example. Needs a Safari profile (SAFARI_PROFILE). " +
    "Give a selector or a ref. It refuses CAPTCHA/challenge targets, and never returns URL query/hash data.",
  {
    selector: z.string().optional().describe("CSS selector"),
    ref: z.string().optional().describe("Ref from safari_snapshot"),
  },
  async ({ selector, ref }) => {
    const popup = await _runExtensionBatchAction("clickAndOpenPopup", { selector, ref });
    if (popup?.receipt) {
      _trackTab(popup.tabIndex, popup.safeUrl, `${SESSION_ID}:${currentSessionId()}`, "", popup.receipt);
      _setActiveReceipt(popup.receipt);
      safari.setActiveTabFromExtension(popup.tabIndex, null);
    }
    return jsonResult(popup);
  },
]);

// ========== CONSOLE ==========

server.tool(
  "safari_start_console",
  "Record the page's console messages from now on, until it is left or reloaded. safari_get_console reads them.",
  {},
  async () => {
    const result = await safari.startConsoleCapture();
    return textResult(result);
  }
);

server.tool(
  "safari_get_console",
  "The page's console messages since recording began. The first call in a page starts it: call again after the page has done something.",
  {},
  async () => {
    const result = await safari.getConsoleMessages();
    return textResult(result);
  }
);

server.tool(
  "safari_clear_console",
  "Clear all captured console messages",
  {},
  async () => {
    const result = await safari.clearConsoleCapture();
    return textResult(result);
  }
);

// ========== PDF SAVE ==========

server.tool(
  "safari_save_pdf",
  "Save the current page as a PDF file (an image of the whole page). No Safari UI interaction needed, and no tab is switched: a page that is not on show draws itself, and the reply says so.",
  { path: z.string().describe("Absolute file path to save the PDF (e.g. /Users/you/Downloads/page.pdf)") },
  async (args) => {
    const result = await safari.savePDF(args);
    return textResult(result);
  }
);

// ========== ACCESSIBILITY SNAPSHOT ==========

server.tool(
  "safari_accessibility_snapshot",
  "The accessibility tree of the page (roles, ARIA labels, focusable elements, form states), to check its accessibility. To act on the page take safari_snapshot.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector for subtree (default: full page)"),
    maxDepth: z.coerce.number().optional().describe("Max tree depth (default: 5)"),
  },
  async (args) => {
    const result = redactLinks(await safari.getAccessibilityTree(args));
    return textResult(result);
  }
);

// ========== COOKIE CRUD ==========

server.tool(
  "safari_set_cookie",
  "Set a cookie on the current page. The reply says what the browser took: a secure one needs https, and a page can set one only for its own site.",
  {
    name: z.string().describe("Cookie name"),
    value: z.string().describe("Cookie value"),
    domain: z.string().optional().describe("Cookie domain"),
    path: z.string().optional().describe("Cookie path. / is the whole site; without it, the folder of the page's address"),
    expires: z.string().optional().describe("Expiry date (e.g. 'Thu, 01 Jan 2030 00:00:00 GMT')"),
    secure: z.boolean().optional().describe("Secure flag"),
    sameSite: z.enum(["Strict", "Lax", "None"]).optional().describe("SameSite attribute"),
  },
  async (args) => {
    const result = await safari.setCookie(args);
    return textResult(result);
  }
);

server.tool(
  "safari_delete_cookies",
  "Delete one of the page's cookies, or all that its scripts see: HttpOnly ones stay",
  {
    name: z.string().optional().describe("Cookie name to delete"),
    all: z.boolean().optional().describe("Delete all cookies"),
  },
  async (args) => {
    const result = await safari.deleteCookies(args);
    return textResult(result);
  }
);

// ========== SESSION STORAGE ==========

server.tool(
  "safari_session_storage",
  "The page's sessionStorage: one `key` whole, or every key with its value cut at 200 characters",
  { key: z.string().optional().describe("The key to read") },
  async ({ key }) => {
    const result = await safari.getSessionStorage({ key });
    return { content: [{ type: "text", text: result || "(empty)" }] };
  }
);

server.tool(
  "safari_set_session_storage",
  "Set a value in sessionStorage",
  {
    key: z.string().describe("Storage key"),
    value: z.string().describe("Value to store"),
  },
  async (args) => {
    const result = await safari.setSessionStorage(args);
    return textResult(result);
  }
);

server.tool(
  "safari_set_local_storage",
  "Set a value in localStorage",
  {
    key: z.string().describe("Storage key"),
    value: z.string().describe("Value to store"),
  },
  async (args) => {
    const result = await safari.setLocalStorage(args);
    return textResult(result);
  }
);

// ========== STORAGE DELETE / CLEAR ==========

server.tool(
  "safari_delete_local_storage",
  "Delete one key of localStorage, or all of it when no key is given",
  { key: z.string().optional().describe("The key; without it everything goes") },
  async ({ key }) => {
    const result = await safari.deleteLocalStorage({ key });
    return textResult(result);
  }
);

server.tool(
  "safari_delete_session_storage",
  "Delete one key of sessionStorage, or all of it when no key is given",
  { key: z.string().optional().describe("The key; without it everything goes") },
  async ({ key }) => {
    const result = await safari.deleteSessionStorage({ key });
    return textResult(result);
  }
);

// ========== STORAGE STATE EXPORT/IMPORT ==========

server.tool(
  "safari_export_storage",
  "The page's cookies, localStorage and sessionStorage as JSON, for safari_import_storage. HttpOnly cookies are not in it, so a sign-in that rests on one does not come back.",
  {},
  async () => {
    const result = await safari.exportStorageState();
    return textResult(result);
  }
);

server.tool(
  "safari_import_storage",
  "Put the cookies, localStorage and sessionStorage of a safari_export_storage into the page",
  { state: z.string().describe("JSON string from safari_export_storage") },
  async ({ state }) => {
    const result = await safari.importStorageState({ state });
    return textResult(result);
  }
);

// ========== CLIPBOARD ==========

server.tool(
  "safari_clipboard_read",
  "The text on the person's clipboard, or in parentheses what it holds in place of one: which files, a picture, nothing",
  {},
  async () => {
    const result = await safari.clipboardRead();
    return textResult(result);
  }
);

server.tool(
  "safari_clipboard_write",
  "Put a text on the person's clipboard for two seconds; then what they had copied comes back. With keep:true it stays there: when they asked you to copy something for them.",
  {
    text: z.string().describe("The text"),
    keep: z.boolean().optional().describe("It stays, in place of what the person had copied"),
  },
  async (args) => {
    const result = await safari.clipboardWrite(args);
    return textResult(result);
  }
);

// ========== NETWORK MOCKING ==========

server.tool(
  "safari_mock_route",
  "Answer the page's fetch and XHR requests to a URL pattern with a response of yours, to test an error or stand in for an API",
  {
    urlPattern: z.string().describe("URL substring or regex pattern to match (e.g. '/api/users' or 'example\\.com')"),
    response: z.object({
      status: z.coerce.number().optional().describe("HTTP status code (default: 200)"),
      body: z.string().optional().describe("Response body string (JSON, HTML, text)"),
      contentType: z.string().optional().describe("Content-Type header (default: application/json)"),
    }).describe("Mock response to return"),
  },
  async ({ urlPattern, response }) => {
    const result = await safari.mockNetworkRoute({ urlPattern, response });
    return textResult(result);
  }
);

server.tool(
  "safari_clear_mocks",
  "Remove all network route mocks (restore real network behavior)",
  {},
  async () => {
    const result = await safari.clearNetworkMocks();
    return textResult(result);
  }
);

// ========== WAIT FOR TIME ==========

server.tool(
  "safari_wait",
  "Wait a fixed time. Where there is an element or a text to wait for, safari_wait_for ends sooner.",
  { ms: z.coerce.number().describe("Milliseconds to wait") },
  async ({ ms }) => {
    const result = await safari.waitForTime({ ms });
    return textResult(result);
  }
);

// ========== ASK THE PERSON ==========

server.tool(
  "safari_ask_person",
  "Ask the person at this Mac for the one thing only they can do in this page: sign in, type the code from their phone, solve a CAPTCHA, confirm a payment. They see your sentence on their screen with a button to press when it is done. Holds up to 50 s and answers \"done\" or \"still waiting\"; call it again with the same receipt to go on waiting. Never ask them to give you a password or a code.",
  {
    what: z.string().describe("What they should do, in their own language: one short sentence of at most 80 characters that makes sense without this conversation (e.g. 'Sign in to LinkedIn'). No addresses, no secrets"),
    ref: z.string().optional().describe("Ref ID from safari_snapshot of the field or button they need, to point at it on the page"),
    receipt: _RECEIPT_PARAM,
  },
  _control.askPerson
);

// ========== NETWORK CAPTURE (Detailed) ==========

server.tool(
  "safari_start_network_capture",
  "Record the page's fetch and XHR requests from now on, until it is left or reloaded: address, method, status, time, and the response headers of a fetch. safari_network_details reads them.",
  {},
  async () => {
    const result = await safari.startNetworkCapture();
    return textResult(result);
  }
);

server.tool(
  "safari_network_details",
  "The page's fetch and XHR requests since recording began, with method and status. The first call in a page starts it: call again after the page has done something.",
  {
    receipt: _RECEIPT_PARAM,
    limit: z.coerce.number().optional().describe("Max requests (default: 50)"),
    filter: z.string().optional().describe("Filter by URL substring"),
  },
  async (args) => {
    const result = await safari.getNetworkDetails(args);
    return textResult(redactRequestList(result));
  }
);

server.tool(
  "safari_clear_network",
  "Clear all captured network requests",
  {},
  async () => {
    const result = await safari.clearNetworkCapture();
    return textResult(result);
  }
);

// ========== PERFORMANCE METRICS ==========

server.tool(
  "safari_performance_metrics",
  "How fast the page came: its navigation times, its first and its largest paint (FCP, LCP), and what its resources weighed, by type. Safari measures neither layout shifts (CLS) nor memory.",
  {},
  async () => {
    const result = await safari.getPerformanceMetrics();
    return textResult(result);
  }
);

// ========== NETWORK THROTTLING ==========

server.tool(
  "safari_throttle_network",
  "Delay the page's fetch requests by a `profile` or a `latency`, or fail them all (offline). XHR, images and the download speed stay as they are. Without parameters everything is normal again.",
  {
    profile: z.string().optional().describe("Preset: slow-3g, fast-3g, 4g, offline"),
    latency: z.coerce.number().optional().describe("Ms to add to every fetch"),
    downloadKbps: z.coerce.number().optional().describe("Has no effect: only the latency is applied"),
  },
  async (args) => {
    const result = await safari.throttleNetwork(args);
    return textResult(result);
  }
);

// ========== CONSOLE FILTER ==========

server.tool(
  "safari_console_filter",
  "The page's console messages of one level, recorded as for safari_get_console",
  { level: z.enum(["log", "warn", "error", "info"]).describe("Console level to filter") },
  async (args) => {
    const result = await safari.getConsoleByLevel(args);
    return textResult(result);
  }
);

// ========== DATA EXTRACTION ==========

server.tool(
  "safari_extract_tables",
  "The page's HTML tables as JSON, headers and rows",
  {
    selector: z.string().optional().describe("CSS selector (default: 'table')"),
    limit: z.coerce.number().optional().describe("Max tables (default: 10)"),
  },
  async (args) => {
    const result = await safari.extractTables(args);
    return textResult(result);
  }
);

server.tool(
  "safari_extract_meta",
  "Extract all meta tags: title, description, canonical, OG tags, Twitter cards, JSON-LD, alternate languages, RSS feeds",
  {},
  async () => {
    const result = await safari.extractMeta();
    return textResult(result);
  }
);

server.tool(
  "safari_extract_images",
  "Extract all images with src, alt (\"\" on a decorative one, \"(missing)\" where there is none), dimensions, loading strategy, viewport visibility",
  { limit: z.coerce.number().optional().describe("Max images (default: 50)") },
  async (args) => {
    const result = await safari.extractImages(args);
    return textResult(result);
  }
);

server.tool(
  "safari_extract_links",
  "The page's links: address, text, rel, target, and whether they are external or nofollow",
  {
    limit: z.coerce.number().optional().describe("Max links (default: 100)"),
    filter: z.string().optional().describe("Filter by URL or text substring"),
    receipt: _RECEIPT_PARAM,
  },
  async (args) => {
    // Through the extension first: it pins the receipt's tab, works on a locked screen and
    // under a strict CSP, and a profile session never needed AppleScript for a read.
    // The server renews itself and the Mac app is renewed by hand, so an older extension stays for weeks. It does not know
    // this command, and takes the same work as a script, like the other safari_extract_ tools.
    const asScript = () => _pageTool("extract_links", args, () => safari.extractLinks(args), {});
    const result = await extensionOrFallback(
      "extract_links", { limit: args.limit, filter: args.filter, ..._explicitReceipt(args) }, asScript
    ).catch((error) => {
      if (/: Unknown command: /.test(String(error?.message))) return asScript();
      throw error;
    });
    return textResult(compactLinks(result));
  }
);

// ========== GEOLOCATION OVERRIDE ==========

server.tool(
  "safari_override_geolocation",
  "Override the browser's geolocation API to return custom coordinates",
  {
    latitude: z.coerce.number().describe("Latitude (-90 to 90)"),
    longitude: z.coerce.number().describe("Longitude (-180 to 180)"),
    accuracy: z.coerce.number().optional().describe("Accuracy in meters (default: 100)"),
  },
  async (args) => {
    const result = await safari.overrideGeolocation(args);
    return textResult(result);
  }
);

// ========== COMPUTED STYLES ==========

server.tool(
  "safari_get_computed_style",
  "Get computed CSS styles for an element. Optionally filter specific properties.",
  {
    selector: z.string().describe("CSS selector"),
    properties: z.array(z.string()).optional().describe("Specific CSS properties to get (e.g. ['color', 'font-size'])"),
  },
  async (args) => {
    const result = await safari.getComputedStyles(args);
    return textResult(result);
  }
);

// ========== INDEXEDDB ==========

server.tool(
  "safari_list_indexed_dbs",
  "List all IndexedDB databases on the current page",
  {},
  async () => {
    const result = await safari.listIndexedDBs();
    return textResult(result);
  }
);

server.tool(
  "safari_get_indexed_db",
  "Read records from an IndexedDB database store",
  {
    dbName: z.string().describe("Database name"),
    storeName: z.string().describe("Object store name"),
    limit: z.coerce.number().optional().describe("Max records (default: 20)"),
  },
  async (args) => {
    const result = await safari.getIndexedDB(args);
    return textResult(result);
  }
);

// ========== CSS COVERAGE ==========

server.tool(
  "safari_css_coverage",
  "Analyze CSS coverage: find unused CSS rules across all stylesheets. Shows coverage percentage per stylesheet.",
  {},
  async () => {
    const result = await safari.getCSSCoverage();
    return textResult(result);
  }
);

// ========== WEBKIT / iOS WEB-DEV VALIDATION ==========

server.tool(
  "safari_inspect_viewport",
  "Validate the page's <meta name=viewport> against iOS Safari best practices: width=device-width, initial-scale, disabled-zoom (WCAG 1.4.4), viewport-fit=cover. Returns parsed attributes + severity-tagged issues (error/warning/info).",
  {},
  async () => {
    const result = await safari.inspectViewport();
    return textResult(result);
  }
);

server.tool(
  "safari_safe_area_insets",
  "Read the live CSS safe-area-inset values (top/right/bottom/left) as the page sees them, whether viewport-fit=cover is set, and whether env(safe-area-inset-*) is used in any stylesheet. For notch / Dynamic Island layout debugging.",
  {},
  async () => {
    const result = await safari.getSafeAreaInsets();
    return textResult(result);
  }
);

server.tool(
  "safari_check_pwa",
  "Audit the page for iOS 'Add to Home Screen' / PWA readiness: apple-mobile-web-app-capable, apple-touch-icon (incl. 180x180), theme-color, status-bar style, web app manifest, splash screens. Returns a pass/total checklist.",
  {},
  async () => {
    const result = await safari.checkPWA();
    return textResult(result);
  }
);

server.tool(
  "safari_webkit_compat",
  "Check every CSS property the page uses against this Safari, with CSS.supports(): what is unsupported, what needs a -webkit- prefix, and known rendering quirks (such as position:sticky in an ancestor with overflow)",
  {},
  async () => {
    const result = await safari.checkWebKitCompat();
    return textResult(result);
  }
);

// ========== SETUP AND DIAGNOSTICS ==========

server.tool(
  "safari_setup",
  "Connect Safari, one step at a time: finds out by itself what is missing and returns {step, say, detail}. `say` is for the person: tell them in their language, in your own words. `detail` is for you. Then call it again: it waits up to 50 s and answers the moment the step is done, until step is \"ready\". Use it the first time on a Mac, and whenever a tool says that the Safari extension is not connected.",
  {
    open: z.boolean().optional().describe("true opens on their screen what the step needs: the download, the app or Safari. Only after they agreed. Nothing opens without it"),
  },
  async ({ open }, { signal }) => {
    const { step, say, detail } = await _setup.step({ open }, { signal });
    return jsonResult({ step, say, detail });
  }
);

server.tool(
  "safari_doctor",
  "What works and what is missing. First the Safari extension, which every tool goes through, with the one next step while it is not connected. Then what macOS has to allow for a few tools only (real clicks and keys, the size of the window, a PDF): information, and no fault while it is off. Then the connection in detail, for a bug report: the workers that reached this server and what became of each. It changes nothing. Run it when a tool fails for no clear reason; to connect Safari use safari_setup.",
  {},
  async () => {
    const extension = await _setup.glance().catch(() => null);
    const result = await safari.doctor({ extension, provesProfile: _isExtensionHost && Boolean(process.env.SAFARI_PROFILE), pause: _pauseReport() });
    // Best-effort: the report above must never be lost to a bridge error.
    const bridge = await _extensionBridgeReport().catch((e) => ["", `🔌 Extension bridge: report failed (${String(e.message || e).slice(0, 80)})`]);
    return textResult([result, ...olderSkill(), ...bridge, ..._lineReport().map((line) => `   ${line}`)].join("\n"));
  }
);

// ========== FORM AUTO-DETECT ==========

server.tool(
  "safari_detect_forms",
  "The page's forms, with their fields, types, selectors and submit buttons",
  {},
  async () => {
    const result = await safari.detectForms();
    return textResult(redactLinks(result));
  }
);

// ========== SCROLL TO ELEMENT ==========

server.tool(
  "safari_scroll_to_element",
  "Scroll to an element, by `selector` or by `text`. With text it goes down until the words can be seen, on the page or in the list or dialog that scrolls, for lists that load as you scroll.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector of target element"),
    text: z.string().optional().describe("Words to find, as the page shows them. Hidden ones do not count"),
    block: z.enum(["start", "center", "end", "nearest"]).optional().describe("Scroll alignment (default: center)"),
    timeout: z.coerce.number().optional().describe("How long to search for a text, in ms (default: 10000)"),
  },
  async (args) => textResult(await _scrollToElement(args, _explicitReceipt(args)))
);

// ========== COMBO TOOLS (fast multi-step operations) ==========

server.tool(
  "safari_click_and_wait",
  "Click an element, then wait until `waitFor` is there or, without it, until the page has loaded. Returns {title, url, clicked}, and `error` when that did not come in time.",
  {
    receipt: _RECEIPT_PARAM,
    selector: z.string().optional().describe("CSS selector to click"),
    text: z.string().optional().describe("Visible text to click"),
    waitFor: z.string().optional().describe("CSS selector to wait for after click"),
    timeout: z.coerce.number().optional().describe("Wait timeout in ms (default: 10000)"),
  },
  async (args) => {
    const limit = Number(args.timeout ?? 10000);
    const tab = _explicitReceipt({ receipt: _receiptToken(args.receipt || _getActiveReceipt()) });
    let waited = false; // AppleScript does both by itself
    const page = await _clickForPage(args, { timeout: limit, maxLength: 1 }, async () => {
      waited = true;
      const result = _asPage(await safari.clickAndWait({ ...args, timeout: limit }));
      return result.url ? result : String(result.error || result.text);
    });
    if (typeof page === "string") return textResult({ error: page });
    if (page.late) page.error = `TIMEOUT after ${limit}ms waiting for the page to load. The click was done.`;
    if (args.waitFor && !waited) {
      _notSeenYet(_receiptToken(tab.receipt)); // the page after the click may go on to another site: so does the wait
      const rest = Math.max(1, page.began + limit - Date.now());
      const found = String(await extensionOrFallback(
        "wait_for", { selector: args.waitFor, timeout: rest, ...tab }, () => safari.waitFor({ selector: args.waitFor, timeout: rest })
      ).catch((error) => {
        error.message += " The click was done.";
        if (error.ran === "no") error.ran = "yes";
        throw error;
      }));
      page.error = found.startsWith("TIMEOUT") ? `TIMEOUT after ${limit}ms waiting for selector: ${args.waitFor}. The click was done.` : undefined;
      // Where the tab is by now. The click and the wait are done, so a page that does not say it takes nothing from them.
      const now = await extensionOrFallback("read_page", { maxLength: 1, ...tab }, () => safari.readPage({ maxLength: 1 })).catch(() => null);
      Object.assign(page, _asPage(now));
    }
    const { error, title, url, clicked, note, receipt } = page;
    return textResult(redactUrlFields({ error, title, url, clicked, note, receipt }));
  }
);

server.tool(
  "safari_fill_and_submit",
  "Fill a form and submit it. Without `submitSelector` it presses the button that surely sends these fields: their form's own, or one near them that says so. In doubt nothing is submitted, and the reply names the buttons with their selectors.",
  {
    fields: _FIELDS_PARAM,
    submitSelector: z.string().optional().describe("CSS selector of the submit button"),
  },
  async (args) => {
    const result = await safari.fillAndSubmit(args, _fillerOfEditors(args));
    return textResult(redactUrlFields(result));
  }
);

server.tool(
  "safari_analyze_page",
  "The page at a glance, as for an SEO check: title, address, meta and OG tags, headings, link and image counts, forms, and the start of its text",
  {},
  async () => {
    const result = await safari.analyzePage();
    return textResult(redactUrlFields(result));
  }
);

  // A process can build two (the commands of a shell have their own beside a stdio client's); the daily state file
  // keeps the banner to once a day anyway, and this flag keeps it to once a process.
  if (!_bannerShown) { _bannerShown = true; _showStartupBanner(server); }
  return server;
}
let _bannerShown = false;

// ========== START SERVER ==========

// One plain line in the log, once a day: which version runs, and with how many tools. Whoever reads
// a log looks for a fault, so it asks for nothing and praises nothing.
// Stderr only (stdout is reserved for MCP protocol). Skipped if SAFARI_MCP_QUIET=1.
//
// Takes the server it should count tools from: `server` is a local of buildServer(),
// so reading it at module scope threw a ReferenceError that this function's own
// best-effort catch swallowed — the banner printed nothing at all from v2.16.2 until
// this was fixed. Called from buildServer(), which is the first point an instance exists.
function _showStartupBanner(server) {
try {
  if (process.env.SAFARI_MCP_QUIET !== "1") {
    const bannerStateFile = join(homedir(), ".safari-mcp", "last-banner");
    if (!existsSync(OWNERSHIP_DIR)) mkdirSync(OWNERSHIP_DIR, { recursive: true });
    let lastShown = 0;
    try { lastShown = parseInt(readFileSync(bannerStateFile, "utf8"), 10) || 0; } catch {}
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    if (Date.now() - lastShown > ONE_DAY_MS) {
      // Count tools at runtime — a hardcoded number here drifted to 96 while the code had 97.
      const toolCount = Object.keys(server._registeredTools ?? {}).length;
      console.error(`[Safari MCP] v${_pkgVersion} is ready with ${toolCount} tool${toolCount === 1 ? "" : "s"}.`);
      try { writeFileSync(bannerStateFile, String(Date.now()), { mode: 0o600 }); } catch {}
    }
  }
} catch { /* banner is best-effort, never block startup */ }
}

// Runtime guard for the silent stale-identity regression (#29): postinstall re-signs the
// helper to a stable id so the Accessibility grant persists, but `npm ci`, `--ignore-scripts`,
// and Docker installs skip postinstall entirely — leaving the swiftc one-off id and
// a grant that breaks invisibly. Warn once on stderr (non-blocking) so it's diagnosable.
(function warnIfHelperIdentityDrifted() {
  try {
    if (process.platform !== "darwin" || safari.EXTENSION_ONLY) return; // the helper never starts in this mode
    const helper = join(dirname(fileURLToPath(import.meta.url)), "safari-helper");
    if (!existsSync(helper)) return;
    execFile("codesign", ["-d", "--verbose=2", helper], { timeout: 4000 }, (_err, stdout, stderr) => {
      const text = (stdout || "") + (stderr || "");
      if (text && !/Identifier=com\.achiya-automation\.safari-mcp/.test(text)) {
        console.error("[Safari MCP] ⚠ safari-helper is not signed as the package signs it, so a permission given to it can be lost. safari_doctor says how to sign it again.");
      }
    });
  } catch { /* best-effort, never block startup */ }
})();

// Transport is chosen at runtime: default stdio (unchanged), or a shared HTTP instance when
// SAFARI_MCP_HTTP=1 (many Claude sessions → one process), which asks for a server for each session.
const transportHandle = await startTransport(_IS_DAEMON ? _serverOfAgent : buildServer, process.env, {
  onSessionClosed: (sessionId) => _endSession(sessionId, "the session that opened it ended"),
});

if (transportHandle.kind === "stdio") {
  // A client can disappear without delivering a signal. Treat its pipe closing as the stdio
  // server's lifecycle boundary, while leaving the opt-in HTTP daemon independent of stdin.
  process.stdin.once("end", _shutdown);
  process.stdin.once("close", _shutdown);
  if (process.stdin.readableEnded || process.stdin.destroyed) void _shutdown();
}
