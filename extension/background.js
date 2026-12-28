// Safari MCP Bridge — the background script
// It takes commands from the server on this Mac by HTTP long-polling. Safari unloads it when nothing
// happens and loads it again for an event: see WHO WAKES THIS SCRIPT.

// Each Safari profile can have its own MCP daemon. The extension worker is also
// profile-scoped, so it discovers the daemon whose declared profile matches its
// stored identity instead of letting whichever daemon won port 9224 own every profile.
const BRIDGE_PORTS = [9224, 9228, 9232, 9236];
let HTTP_URL = `http://127.0.0.1:${BRIDGE_PORTS[0]}`;
let isConnected = false;
let pollAbort = null;
let _pollLoopGeneration = 0;
let _commandExecutionTail = Promise.resolve();
// How many commands this worker runs side by side at most. The host answers /connect with the
// number it will use; a host from before lanes answers nothing, which means one after the other.
const _MAX_LANES = 3;
let _bridgeAuthTokenPromise = null;
const _bridgeWorkerId = (() => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
})();
let _bridgeWorkerSuperseded = false;
let _bridgeWorkerRetiring = false;
let _retiringSince = 0;
// What this profile is to the servers, and how one of them wakes this script (see WHO WAKES THIS SCRIPT).
let _role = "";
let _wake = "";

// ========== WHEN SAFARI DOES NOT ANSWER ==========
// On a Mac that is locked, or has much to do, an answer of Safari can get lost: no result and no error, ever.
// Whoever waited for it waited for good, and so did everyone behind them. So a question that may be asked twice
// goes through _ask, which asks again after a while and takes the first answer. Writing the same thing down once
// more is such a question too: Safari does what one script writes in the order it came. What acts, such as
// opening a tab, is never repeated. It has a limit where somebody else waits for it, and a command has one in
// any case (_WEDGED_COMMAND_MS).
const _ANSWER_MS = 3000; // almost every answer takes a few milliseconds
const _ANSWER_MAX_MS = 30000; // however long Safari has been silent: the first answer it gives again is not missed for long
const _PAGE_MS = 15000; // for a page of the extension that Safari opens or closes
function _ask(question) {
  return new Promise((resolve, reject) => {
    let timer = null;
    let pause = _ANSWER_MS;
    const once = () => {
      timer = setTimeout(once, pause);
      pause = Math.min(pause * 2, _ANSWER_MAX_MS);
      new Promise((answer) => answer(question())).then(resolve, reject).finally(() => clearTimeout(timer));
    };
    once();
  });
}

const _BRIDGE_RELOAD_HANDOFF_KEY = "mcpBridgeReloadHandoffV1";

async function _storedReloadHandoffToken() {
  let stored;
  try {
    stored = await _ask(() => browser.storage.local.get(_BRIDGE_RELOAD_HANDOFF_KEY));
  } catch {
    return "";
  }
  const record = stored?.[_BRIDGE_RELOAD_HANDOFF_KEY];
  const token = String(record?.token || "");
  const issuedAt = Number(record?.issuedAt) || 0;
  return /^[A-Za-z0-9_-]{24,}$/.test(token) && Date.now() - issuedAt <= 30000
    ? token
    : "";
}

// A downloaded app carries no token: the user pairs it once (`npx safari-mcp pair`, then the
// popup), and the token lands here. Pages cannot read extension storage. The extension's own
// content scripts could, but they cannot present it: their requests carry the page's
// origin, which the bridge refuses before it reads any token. The wake capability they do
// need stays a separate derived value (_publishContentWakeToken).
const _PAIRED_BRIDGE_TOKEN_KEY = "mcpPairedBridgeTokenV1";
// "" = no known credential problem; "unpaired" = no token at all; "rejected" = a bridge
// answered 401 to this worker's token. The popup offers pairing for the last two.
let _bridgeAuthProblem = "";

async function _bridgeAuthToken() {
  if (!_bridgeAuthTokenPromise) {
    _bridgeAuthTokenPromise = (async () => {
      // A pairing is newer than any build, so it wins over a built-in token.
      const stored = await _ask(() => browser.storage.local.get(_PAIRED_BRIDGE_TOKEN_KEY)).catch(() => ({}));
      const paired = String(stored?.[_PAIRED_BRIDGE_TOKEN_KEY] || "");
      if (/^[0-9a-f]{64}$/.test(paired)) return paired;
      try {
        return await _builtInBridgeToken();
      } catch (error) {
        // The Mac app can read the server's own key file, so nobody has to type a code. It comes
        // last because Safari starts a process for it. _bridgeSession turns to it as well, when a
        // server refuses the key found here.
        const fromApp = await _keyFromApp();
        if (fromApp) return fromApp;
        throw error;
      }
    })().catch((error) => {
      _bridgeAuthTokenPromise = null;
      throw error;
    });
  }
  return _bridgeAuthTokenPromise;
}

// A locally built app has the token as a private resource (scripts/embed-bridge-token.sh).
async function _builtInBridgeToken() {
  // Bounded: an extension-resource fetch that never settles would wedge every
  // connect() behind it — this is the one await before /connect with no timeout.
  const response = await fetch(browser.runtime.getURL("bridge-auth-token"), {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Safari MCP bridge authentication resource is unavailable");
  const token = (await response.text()).trim();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("Safari MCP bridge authentication resource is invalid");
  }
  return token;
}

function _showPairingNeeded(problem) {
  _bridgeAuthProblem = problem;
  _publishStatus(problem);
  globalThis.Engine?.changed();
  if (globalThis.Face) return Face.changed(problem); // face.js draws the toolbar button
  try {
    browser.action.setBadgeText({ text: "PAIR" });
    browser.action.setBadgeBackgroundColor({ color: "#FF9800" });
  } catch {}
}

// Trades a code from `npx safari-mcp pair` for the bridge token. Every profile daemon reads
// the same ~/.safari-mcp-bridge-token, so whichever bridge answers first can pair. A daemon
// from before pairing answers 404 and is skipped: a newer one may listen on another port.
async function _pairWithBridge(code) {
  let oldServer = false;
  const stored = await _ask(() => browser.storage.local.get("mcpBridgeUrl")).catch(() => ({}));
  const candidates = [
    stored.mcpBridgeUrl,
    ...BRIDGE_PORTS.map((port) => `http://127.0.0.1:${port}`),
  ].filter((url, index, all) => url && all.indexOf(url) === index);
  for (const bridgeUrl of candidates) {
    let response;
    try {
      response = await fetch(`${bridgeUrl}/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: String(code || "").slice(0, 64) }),
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      continue; // nothing listens on this port
    }
    if (response.status === 404) {
      oldServer = true;
      continue;
    }
    const reply = await response.json().catch(() => ({}));
    const token = String(reply?.token || "");
    if (!response.ok || !/^[0-9a-f]{64}$/.test(token)) {
      return { ok: false, error: String(reply?.error || `The Safari MCP server refused the code (HTTP ${response.status}).`) };
    }
    await _ask(() => browser.storage.local.set({ [_PAIRED_BRIDGE_TOKEN_KEY]: token }));
    _bridgeAuthTokenPromise = null;
    _bridgeAuthProblem = "";
    _publishContentWakeToken().catch(() => {});
    if (!isConnected) {
      if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
      _reconnectDelay = 3000;
      updateBadge("");
      // A fresh pairing is a reason to look now, orphan pause or not.
      connect({ fresh: true }); // a connect already in flight retries in 3 s with the new token
    }
    return { ok: true };
  }
  if (oldServer) {
    return { ok: false, error: "This Safari MCP server is too old to pair. Update it (npx safari-mcp@latest), restart your MCP client, and try again." };
  }
  return { ok: false, error: "No Safari MCP server is running. Start your MCP client (it starts safari-mcp), then try again." };
}

// Challenge-response with the host (bridge-challenge.js on the server). The token itself
// never goes on the wire: whatever listens on a bridge port could otherwise read it, and a
// host that cannot prove the token is never trusted with this worker's commands.
const _BRIDGE_PROOF_LABEL = "safari-mcp-bridge-v1";
const _bridgeSessions = new Map(); // origin, and " control" for its control routes -> { nonce, expiresAt, proofs }
let _bridgeHmacKey = null; // { token, key }
async function _bridgeHmacHex(message, controlKey = "") {
  const token = controlKey || await _bridgeAuthToken();
  if (!_bridgeHmacKey || _bridgeHmacKey.token !== token) {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    _bridgeHmacKey = { token, key };
  }
  const signature = await crypto.subtle.sign("HMAC", _bridgeHmacKey.key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function _bridgeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
// Asked at most once a minute, however often a key is missing or refused: every question starts a
// process, and all servers read the same file.
let _appKeyAskedAt = 0;
async function _keyFromApp() {
  if (!globalThis.Native || Date.now() - _appKeyAskedAt < 60000) return "";
  _appKeyAskedAt = Date.now();
  return Native.bridgeToken();
}
async function _bridgeSession(origin, controlKey = "") {
  const place = controlKey ? `${origin} control` : origin;
  const cached = _bridgeSessions.get(place);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const clientNonce = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const response = await fetch(`${origin}${controlKey ? "/control/v1" : ""}/challenge?c=${clientNonce}`, {
    cache: "no-store",
    headers: { "X-Safari-MCP-Worker": _bridgeWorkerId },
    signal: AbortSignal.timeout(1500),
  });
  if (response.status === 404) throw _bridgeError("host-too-old", "The Safari MCP server on this port predates challenge authentication");
  const reply = await response.json().catch(() => ({}));
  const nonce = String(reply?.nonce || "");
  const port = Number(new URL(origin).port);
  if (!response.ok || !/^[0-9a-f]{48}$/.test(nonce)) throw _bridgeError("bad-challenge", "Bridge challenge failed");
  const proof = `${_BRIDGE_PROOF_LABEL}|server|${clientNonce}|${nonce}|${port}`;
  const proves = async (key) => String(reply?.proof || "") === await _bridgeHmacHex(proof, key);
  let proven = await proves(controlKey);
  if (!proven && !controlKey) {
    // Perhaps this worker's key is from an old pairing or an old build. The app reads the file the
    // server reads, so its key is the current one. It is not kept: the app has it.
    const current = await _keyFromApp();
    proven = Boolean(current) && await proves(current);
    if (proven) {
      _bridgeAuthTokenPromise = Promise.resolve(current);
      browser.storage.local.remove(_PAIRED_BRIDGE_TOKEN_KEY).catch(() => {});
    }
  }
  if (!proven) {
    // This host does not hold this worker's token: a stale pairing, or not a Safari MCP host.
    throw _bridgeError("token-mismatch", "The bridge host could not prove the shared token");
  }
  // Renewed well before the host's 10-minute expiry.
  const session = { nonce, expiresAt: Date.now() + 5 * 60 * 1000, proofs: {} };
  _bridgeSessions.set(place, session);
  return session;
}

async function _bridgeFetch(url, init = {}, controlKey = "") {
  const target = new URL(url);
  const headers = new Headers(init.headers || {});
  const sign = async () => {
    const session = await _bridgeSession(target.origin, controlKey);
    // The proof names the nonce and the route and nothing else, so each key makes it once for all the
    // polls and results of a nonce. On a busy Mac every step outside this thread waits for its own turn.
    const route = `${String(init.method || "GET").toUpperCase()}|${target.pathname}`;
    const proof = session.proofs[controlKey + route] ||= await _bridgeHmacHex(
      `${_BRIDGE_PROOF_LABEL}|client|${session.nonce}|${_bridgeWorkerId}|${Number(target.port)}|${route}`,
      controlKey
    );
    headers.set("X-Safari-MCP-Worker", _bridgeWorkerId);
    headers.set("X-Safari-MCP-Nonce", session.nonce);
    headers.set("X-Safari-MCP-Proof", proof);
  };
  const forget = () => _bridgeSessions.delete(controlKey ? `${target.origin} control` : target.origin);
  await sign();
  let response = await fetch(url, { ...init, headers });
  if (response.status === 401 && (!init.body || typeof init.body === "string")) {
    // The host restarted and forgot its nonces: one fresh handshake, once (a body stream
    // could not be sent twice; every body here is a string).
    forget();
    await sign();
    response = await fetch(url, { ...init, headers });
  } else if (response.status === 401) {
    forget();
  }
  // The daemon names the browser session on every authenticated response (#143). Adopt it
  // before the caller acts on the body, so a command never resolves a receipt under an
  // epoch that this response has already replaced.
  try {
    await _noteBrowserEpochHint(response.headers.get("X-Safari-MCP-Browser-Epoch"));
  } catch {} // a failure here must never take the bridge down; the old epoch stays in force
  globalThis.Face?.revision(response.headers.get("X-Safari-MCP-Control-Rev")); // null from an older server
  return response;
}
const _CONTENT_WAKE_TOKEN_STORAGE_KEY = "mcpContentWakeTokenV1";
const _CONTENT_WAKE_LABEL = "safari-mcp-content-wakeup-v1";
async function _publishContentWakeToken() {
  if (_wake !== "legacy") return; // the pages say nothing to a server that calls (command-content.js)
  try {
    const bridgeToken = await _bridgeAuthToken();
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(bridgeToken),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(_CONTENT_WAKE_LABEL));
    const wakeToken = Array.from(new Uint8Array(signature), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    if (!/^[0-9a-f]{64}$/.test(wakeToken)) throw new Error("invalid content wake token");
    await _ask(() => browser.storage.local.set({ [_CONTENT_WAKE_TOKEN_STORAGE_KEY]: wakeToken }));
  } catch (error) {
    browser.storage.local.remove(_CONTENT_WAKE_TOKEN_STORAGE_KEY).catch(() => {});
    throw error;
  }
}
let _targetProfile = null;   // Profile name from server (e.g. "Automations")
let _profileWindowId = null; // Discovered windowId for the profile (shared default)
// Per-session profile window. One Safari profile can hold SEVERAL windows once
// parallel Claude sessions have been running for a while — measured 23.8.26: three
// "אוטומציות" windows at once. With a single shared _profileWindowId, a session whose
// tab lived in window B was told "a same-URL tab exists in another window — refusing
// to cross windows" and could not reach its OWN tab. A session adopts a window only by
// opening a tab there or proving an exact tab it already owns, never by URL or focus.
const _sessionWindowIds = new Map();
function _windowForSession(sessionId) {
  const own = _sessionWindowIds.get(sessionId || _DEFAULT_SESSION);
  return own || _profileWindowId;
}
function _adoptWindowForSession(sessionId, windowId) {
  if (!windowId) return;
  _sessionWindowIds.set(sessionId || _DEFAULT_SESSION, windowId);
}

function _windowQuery(windowId) {
  return windowId ? { windowId } : { currentWindow: true };
}

function _safeTabUrl(rawUrl) {
  const raw = String(rawUrl || "");
  if (!raw) return "unknown";
  if (raw === "about:blank") return raw;
  try {
    const parsed = new URL(raw);
    if (/^https?:$/.test(parsed.protocol)) return parsed.origin + parsed.pathname;
    return parsed.protocol ? parsed.protocol.replace(/:$/, "") + ":" : "unknown";
  } catch {
    return "unknown";
  }
}

function _receiptOrigin(rawUrl) {
  const raw = String(rawUrl || "");
  // Safari leaves `url` off a blank tab (measured 7.10.26). Read as no origin at all, the
  // about:blank receipt of a fresh safari_new_tab() was refused on its first command, and
  // getReceipt could not rotate it: the tab could be neither used nor closed.
  if (!raw || raw === "about:blank") return "about:blank";
  try {
    const parsed = new URL(raw);
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : "";
  } catch {
    return "";
  }
}

function _receiptTokenFromPayload(payload) {
  const direct = String(payload?.receipt || "");
  if (/^[A-Za-z0-9_-]{24,}$/.test(direct)) return direct;
  // Backward-compatible input only. The synthetic URL is never navigated to and its
  // origin/path are not authorization evidence; only the extension-minted token is.
  return _extractMcpTabMarker(payload?.receiptUrl || payload?.url || payload?.tabUrl || "");
}

// ---------- What the window of the agents shows ----------
// Safari never puts the page that a window shows to sleep. One with a video or an animation costs a good
// part of a core for as long as it is there, long after the agent has gone. So the agents' window shows a
// page of ours that does not move (popup/home.html). Their tabs open behind it, and one of them is in front
// only for the moment of a picture, or because the person put it there.
const _homeUrl = () => browser.runtime.getURL("popup/home.html");
// Safari gives an extension another address each time it starts, and a window it brings back still asks for the old one.
const _isHome = (tab) => /^safari-web-extension:\/\/[^/]+\/popup\/home\.html$/.test(tab?.url || "");
async function _mendHome(tabs) {
  const old = tabs.find((tab) => _isHome(tab) && tab.url !== _homeUrl());
  if (old) await browser.tabs.update(old.id, { url: _homeUrl() });
}

/** Before the tab in front goes, or Safari puts its neighbour there. Not in a window with a tab of the person. */
async function _goHome(windowId, tabs) {
  const home = tabs.find(_isHome);
  if (home) await browser.tabs.update(home.id, { active: true });
  else if (tabs.every((tab) => _isTabOwnedByAnySession(tab.id))) {
    await browser.tabs.create({ url: _homeUrl(), active: true, index: 0, windowId });
  }
}

async function _listTabsForSession(sessionId) {
  const tabs = await _ask(() => browser.tabs.query(_windowQuery(_windowForSession(sessionId))));
  return tabs.filter((tab) => !_isHome(tab)).map((tab) => {
    const receipt = _receiptForOwnedTab(sessionId, tab);
    return {
      index: tab.index + 1,
      title: tab.title,
      safeUrl: _safeTabUrl(tab.url),
      ...(receipt ? { receipt } : {}),
      active: tab.active,
    };
  });
}

// 2s was a happy-path budget. Safari routinely blows past it whenever the profile is
// busy — several tabs loading at once, or a second session driving the same window —
// and the caller's own budget is 30s (75s on a profile), so waiting a little longer
// here is free. It stays well short of that ceiling.
// Null: no address came in that time, or none will come. That is so when the tab is gone, and when Safari
// has stopped loading and the tab is still without one (see WHEN THERE IS NO PAGE).
const _NO_PAGE_AFTER_MS = 1500;
const _ADDRESS_COMES_MS = 12000;
async function _waitForNavigatedTab(tabId, timeoutMs = _ADDRESS_COMES_MS) {
  const deadline = Date.now() + timeoutMs;
  let pause = 25;
  let emptySince = 0;
  let missing = 0;
  do {
    const liveTab = await _ask(() => browser.tabs.get(tabId)).catch(() => null);
    // Safari can resolve tabs.update() with the requested URL while tabs.get() still
    // reports the bootstrap about:blank for a short interval. A receipt minted during
    // that gap is unusable on the very next command. Any HTTP(S) URL on this freshly
    // created, already-owned tab is either the accepted destination or its redirect.
    const liveOrigin = _receiptOrigin(liveTab?.url);
    if (/^https?:\/\//.test(liveOrigin)) {
      _addressWaiters.delete(tabId);
      return liveTab;
    }
    missing = liveTab ? 0 : missing + 1;
    emptySince = liveTab?.status === "complete" ? emptySince || Date.now() : 0;
    if (missing > 1 || (emptySince && Date.now() - emptySince >= _NO_PAGE_AFTER_MS)) break;
    if (Date.now() >= deadline) break;
    // Safari's own event ends the pause (_onTabUpdated). In case there is none it asks again, less and
    // less often: a site that takes ten seconds to answer cost hundreds of questions.
    await new Promise((resolve) => {
      _addressWaiters.set(tabId, resolve);
      setTimeout(resolve, pause);
    });
    pause = Math.min(pause * 2, 400);
  } while (true);
  _addressWaiters.delete(tabId);
  return null;
}
const _addressWaiters = new Map(); // tab id -> resolve

let _windowBeingOpened = null;
async function _newTabForSession(sessionId, payload) {
  const sid = sessionId || _DEFAULT_SESSION;
  const hadSessionWindow = _sessionWindowIds.has(sid);
  const preferredWindowId = _windowForSession(sessionId);
  let profileWindow = preferredWindowId
    ? await _ask(() => browser.windows.get(preferredWindowId)).catch(() => null)
    : null;

  if (!profileWindow) {
    const existingWindows = await _ask(() => browser.windows.getAll());
    // A window another new_tab is opening right now counts as existing.
    profileWindow = existingWindows[0] || await _windowBeingOpened || null;
  }

  let newTab;
  if (!profileWindow) {
    // The extension worker is scoped to this Safari profile, so a WebExtension
    // window created here belongs to the verified profile. `focused: false`
    // keeps the recovery entirely in the background and avoids UI scripting.
    // It opens on the extension's own page, and the agent's tab behind that (see _goHome).
    let onHome = true;
    const opening = browser.windows.create({ url: _homeUrl(), focused: false }).catch(() => {
      onHome = false;
      return browser.windows.create({ url: "about:blank", focused: false });
    });
    _windowBeingOpened = opening.catch(() => null).finally(() => { _windowBeingOpened = null; });
    profileWindow = await opening;
    if (!onHome) {
      newTab = (profileWindow.tabs?.length ? profileWindow.tabs : await _ask(() => browser.tabs.query({ windowId: profileWindow.id })))[0];
    }
  }
  newTab ||= await browser.tabs.create({
    url: "about:blank",
    active: false,
    windowId: profileWindow.id,
  });

  const openedWindowId = newTab.windowId || profileWindow.id;
  // A session that already owns a window must not move the shared default for every
  // other session merely because it opened another tab in its own window.
  if ((!_profileWindowId || !hadSessionWindow) && _profileWindowId !== openedWindowId) {
    _profileWindowId = openedWindowId;
    browser.storage.local.set({ mcpProfileWindowId: _profileWindowId }).catch(() => {});
  }
  _adoptWindowForSession(sessionId, openedWindowId);

  const rawNavigationUrl = String(payload.url || "");
  const trackUrl = rawNavigationUrl || newTab.url || "about:blank";
  _setSessionTab(sessionId, newTab.id, trackUrl, payload._turn);
  // Owned before the navigation starts, and written together with the receipt: a stored owner without a
  // receipt gives nobody any right (_hydrateOwnedTabs), so a write of its own bought nothing.
  await _addOwnedTab(sessionId, newTab.id, { stored: false });
  // Do not await a slow navigation:
  // Safari may otherwise hold this command past the bridge timeout. tabs.update itself
  // resolves once Safari accepts the new URL; it does not wait for the page load. Minting
  // before this point bound the receipt digest to about:blank, so the first real command
  // could see the destination URL and reject its own freshly issued receipt as stale.
  let receiptTab = newTab;
  let note = "";
  if (rawNavigationUrl && rawNavigationUrl !== "about:blank") {
    // Pass the caller's exact string. Parsing is permitted for validation/output, but
    // serializing it would corrupt signed query bytes and application fragments.
    const acceptedTab = await browser.tabs.update(newTab.id, { url: rawNavigationUrl }).catch(() => {
      console.warn("Safari MCP: new tab navigation failed");
      return null;
    });
    if (!acceptedTab) {
      // Nobody gets a receipt for it, so nobody could close it later.
      await _closeTabForSession(sessionId, newTab, {}).catch(() => {});
      throw new Error("Safari did not accept the new tab navigation, so no tab stays open. Check the address and call again");
    }
    // Never throw the tab away here. By this point it exists, this session owns it,
    // and tabs.update() has accepted the destination — Safari is merely slow
    // to report it. Throwing stranded exactly that tab with no receipt and told the
    // caller creation had failed, which is how a busy profile locked a whole session
    // out of opening tabs. Fall back to the URL we asked for: same-origin navigations
    // (the common case, including SPA query redirects) match it, and anything that
    // lands cross-origin can re-mint through get_tab_receipt on the still-owned tab.
    const liveNavigatedTab = await _waitForNavigatedTab(newTab.id);
    receiptTab = liveNavigatedTab || { ...newTab, url: rawNavigationUrl };
    note = await _whatANewTabShows(newTab.id, liveNavigatedTab);
  }
  const receiptIdentity = receiptTab.url || rawNavigationUrl || "about:blank";
  const receipt = await _issueTabReceipt(receiptTab, {
    receiptOrigin: _receiptOrigin(receiptIdentity),
    identityUrl: receiptIdentity,
  });
  return {
    title: newTab.title || "",
    safeUrl: _safeTabUrl(receiptIdentity),
    ...(receipt ? { receipt } : {}),
    tabIndex: newTab.index + 1,
    ...(note ? { note } : {}),
  };
}

async function _openPopupTabForSession(sessionId, sourceTab, rawPopupUrl, turn) {
  let parsed;
  try {
    parsed = new URL(String(rawPopupUrl || ""));
  } catch {
    throw new Error("Captured popup URL is invalid");
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error("Captured popup URL must use HTTP(S)");
  }
  const sourceTabId = Number(sourceTab?.id);
  if (!Number.isInteger(sourceTabId)) {
    throw new Error("Popup source tab identity is unavailable");
  }

  // The exact URL, including signed query bytes, stays inside the extension worker.
  // Never stringify or log it. browser.tabs.create is profile-scoped here and
  // `active:false` keeps Safari and the user's foreground application untouched.
  // openerTabId preserves the direct OAuth child relationship without a native click.
  let popupTab;
  try {
    popupTab = await browser.tabs.create({
      url: String(rawPopupUrl),
      active: false,
      windowId: sourceTab.windowId,
      openerTabId: sourceTabId,
    });
  } catch {
    // Safari may create a tab and then reject the promise while navigation is still
    // progressing. The click is deliberately one-shot, so never retry automatically.
    throw new Error("Popup tab creation outcome is unknown; refusing automatic retry");
  }

  // Safari 14+ supports openerTabId, but fail closed if this concrete tab does not
  // report the direct relationship. Never adopt a nearby tab by URL or creation time.
  const linkedPopup = Number(popupTab?.openerTabId) === sourceTabId
    ? popupTab
    : await _ask(() => browser.tabs.get(popupTab.id)).catch(() => null);
  if (!linkedPopup || Number(linkedPopup.openerTabId) !== sourceTabId) {
    // This exact tab was created by the call above and has not been granted ownership.
    // Remove the unusable OAuth child so it cannot be mistaken for a successful flow.
    await browser.tabs.remove(popupTab.id).catch(() => {});
    throw new Error("Safari did not preserve the direct OAuth opener; popup was closed");
  }
  popupTab = linkedPopup;

  _adoptWindowForSession(sessionId, popupTab.windowId || sourceTab.windowId);
  _setSessionTab(sessionId, popupTab.id, popupTab.url || String(rawPopupUrl), turn);
  await _addOwnedTab(sessionId, popupTab.id);

  const identityUrl = popupTab.url || String(rawPopupUrl);
  const receipt = await _issueTabReceipt(popupTab, {
    receiptOrigin: _receiptOrigin(identityUrl),
    identityUrl,
  });
  return {
    clicked: true,
    popupOpened: true,
    title: popupTab.title || "",
    safeUrl: _safeTabUrl(identityUrl),
    ...(receipt ? { receipt } : {}),
    tabIndex: popupTab.index + 1,
  };
}

async function _closeTabForSession(sessionId, targetTab, payload) {
  const explicitIndex = Number.isInteger(Number(payload.index)) && Number(payload.index) > 0;
  // An explicit index is local to the session's window. Without one, targetTab is
  // already the concrete ownership-checked tab, so its own window is authoritative.
  const closeWindowId = explicitIndex
    ? (_windowForSession(sessionId) || targetTab?.windowId)
    : (targetTab?.windowId || _windowForSession(sessionId));
  const windowTabs = await _ask(() => browser.tabs.query(_windowQuery(closeWindowId)));
  // Another command may be closing a tab of this window at this moment: that one no longer counts.
  // Read and marked with no await between, so two closes can never both see the other's tab.
  const staying = windowTabs.filter((tab) => !_closingTabs.has(tab.id));
  const isLastTab = staying.length <= 1;
  _mendHome(windowTabs).catch(() => {});
  const close = async (tabId) => {
    if (!isLastTab) _closingTabs.add(tabId);
    await _removeOwnedTab(sessionId, tabId).catch((error) => { _closingTabs.delete(tabId); throw error; });
    if (isLastTab) {
      await browser.tabs.update(tabId, { url: _homeUrl() }).catch(() => browser.tabs.update(tabId, { url: "about:blank" }));
      return "Last remaining tab blanked instead of closed (closing it would quit Safari)";
    }
    if (windowTabs.find((tab) => tab.id === tabId)?.active) {
      // Our page comes to the front first, or Safari shows the tab beside this one for a moment. A picture that is
      // being taken may hold that up for longer, and a close has to get through.
      const left = staying.filter((tab) => tab.id !== tabId);
      await Promise.race([_withView(() => _goHome(closeWindowId, left)).catch(() => {}), sleep(300)]);
    }
    await _removeTab(tabId);
    return "Tab closed";
  };

  if (explicitIndex) {
    const requestedIndex = Number(payload.index);
    const target = windowTabs.find((tab) => tab.index + 1 === requestedIndex)
      || windowTabs[requestedIndex - 1];
    if (!target) return "Tab not found at index " + requestedIndex;
    if (payload._receiptTabId && target.id !== payload._receiptTabId) {
      throw new Error("Tab safety: receipt and requested index identify different tabs");
    }
    if (payload._receiptTabId && !_isTabOwnedBySession(sessionId, target.id)) {
      await _addOwnedTab(sessionId, target.id);
    }
    if (!_isTabOwnedBySession(sessionId, target.id)) {
      throw new Error(`\u26a0\ufe0f Tab safety: refusing to close tab ${requestedIndex} (${_safeTabUrl(target.url)}) \u2014 not opened by this MCP session.`);
    }
    return close(target.id);
  }

  if (payload._receiptTabId && !_isTabOwnedBySession(sessionId, targetTab.id)) {
    await _addOwnedTab(sessionId, targetTab.id);
  }
  return close(targetTab.id);
}

// Tabs on their way out. Safari still lists them, and a second close at the same moment must not
// take one of them for the tab that keeps the window open.
const _closingTabs = new Set();
async function _removeTab(tabId) {
  try {
    await browser.tabs.remove(tabId);
  } finally {
    _closingTabs.delete(tabId);
  }
}

async function _switchTabForSession(sessionId, targetTab, payload) {
  const suppliedReceipt = _receiptTokenFromPayload(payload);
  let target;

  if (suppliedReceipt) {
    // handleCommand resolves receipts against browser.tabs.query({}), so this is the
    // exact global tab identity even when an OAuth popup moved the session's logical
    // window elsewhere. The receipt is the authority; a stale/window-local index must
    // never redirect the switch to a neighbouring tab.
    if (!targetTab || !Number.isInteger(Number(targetTab.id))) {
      throw new Error("Tab safety: receipt did not resolve to a live tab");
    }
    target = targetTab;
  } else {
    const requestedIndex = Number(payload.index);
    if (!Number.isInteger(requestedIndex) || requestedIndex < 1) {
      throw new Error("switch_tab requires a positive index or a valid receipt");
    }
    const switchWindowId = _windowForSession(sessionId) || targetTab?.windowId;
    const tabs = await _ask(() => browser.tabs.query(_windowQuery(switchWindowId)));
    target = tabs.find((tab) => tab.index + 1 === requestedIndex)
      || tabs[requestedIndex - 1];
    if (!target) return "Tab not found at index " + requestedIndex;
  }

  if (!_isTabOwnedBySession(sessionId, target.id)) {
    if (suppliedReceipt && targetTab && target.id === targetTab.id) {
      await _addOwnedTab(sessionId, target.id);
    } else {
      throw new Error(`\u26a0\ufe0f Tab safety: refusing "switch_tab" to tab ${target.id} (${_safeTabUrl(target.url)}) \u2014 not opened by this MCP session. Use safari_new_tab first.`);
    }
  }
  // Do not visually activate the tab. Extension APIs work on background tabs; only
  // the session's logical target and window need to change.
  _adoptWindowForSession(sessionId, target.windowId);
  _setSessionTab(sessionId, target.id, target.url, payload._turn);
  return {
    title: target.title,
    safeUrl: _safeTabUrl(target.url),
    ...(_receiptForOwnedTab(sessionId, target) ? { receipt: _receiptForOwnedTab(sessionId, target) } : {}),
    tabIndex: target.index + 1,
    owned: true,
  };
}
let _enabled = true;         // Toggle from popup — when false, stops polling and rejects commands
let _reconnectTimer = null;  // Single reconnect timer — prevents exponential growth
let _reconnectDelay = 3000;  // Current backoff delay (resets on successful connect)
const _RECONNECT_MAX = 60000; // Max backoff: 60 seconds

// Profile verification used to persist the server's raw AppleScript verdict, e.g.
// "wrong:אוטומציות — Start Page". When another profile happened to own port 9224,
// that value permanently poisoned the *correct* profile on every later reconnect.
// Reduce both the old verdict and the current format to the stable profile name so
// an extension can reuse a previously proven identity without Apple Events/TCC.
function _canonicalProfileName(value) {
  let name = String(value || "").normalize("NFC").trim();
  if (!name || name === "notfound" || name === "__personal__") return "";
  name = name.replace(/^wrong:/, "").trim();
  // A locked screen makes Safari read a window name back as just "Safari". That is not a
  // profile, and an older host passed it on as one: drop it, here and when an identity
  // stored that way is migrated, so the worker probes again instead of ruling itself out.
  if (name === "Safari") return "";
  // The separator is written as an escape on purpose. Safari loads this file in the
  // system's legacy text encoding, not UTF-8 (20.9.26, #109: on a Hebrew Mac the raw
  // " \u2014 " literal arrived as U+05D2 U+20AC U+201D), so a raw em dash here never
  // matched the real one in a window title and the suffix was never stripped — a
  // profile whose identity was stored with its title was rejected forever.
  const titleSeparator = name.indexOf(" \u2014 ");
  if (titleSeparator > 0) name = name.slice(0, titleSeparator);
  return name.normalize("NFC").trim();
}

// ========== GLOBAL ERROR HANDLER ==========
// Prevent unhandled errors from crashing the service worker
self.addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  console.warn("Safari MCP Bridge: unhandled rejection:", e.reason);
});

// ========== ENABLED STATE ==========
// Default: always enabled. Only disabled when user explicitly toggles OFF.
// Storage is read BEFORE connect() to avoid race condition.
// NOTE: connect() at bottom of file is now called AFTER this resolves.
let _statusWritten = null;
let _startupAskedAt = 0; // while the answer is awaited: when it was asked for last
let _startupHeard = null;
const _startupReady = new Promise((resolve, reject) => { _startupHeard = { resolve, reject }; });
function _readStartup() {
  _startupAskedAt = Date.now();
  _ask(() => browser.storage.local.get(["mcpEnabled", "mcpRole", "mcpWake", "mcpBridgeUrl", "mcpBellV1", "mcpStatus"]))
    .then((data) => {
      if (!_startupAskedAt) return; // an earlier question has been answered
      _startupAskedAt = 0;
      _overdue = 0;
      _takeStartup(data);
      _startupHeard.resolve();
    })
    .catch((error) => {
      _startupAskedAt = 0;
      _startupHeard.reject(error);
    });
}
/** Resolves when this script knows what it has to know before it does anything. For whoever has been given an event. */
function _started() {
  // Told to load its new code, and still here: Safari never heard of it. This script goes on then, or nobody would.
  if (_bridgeWorkerRetiring && Date.now() - _retiringSince > _STUCK_MS) _bridgeWorkerRetiring = false;
  if (_startupAskedAt && Date.now() - _startupAskedAt > _STUCK_MS && !_beginAnew()) _readStartup();
  return _startupReady.catch(() => {});
}
function _takeStartup(data) {
  _enabled = data.mcpEnabled !== false;
  _statusWritten = data.mcpStatus ?? null;
  if (data.mcpRole === undefined && data.mcpBridgeUrl) {
    // A version from before the roles left the server that had accepted it, and nothing else.
    Object.assign(data, { mcpRole: "automation", mcpWake: "legacy" });
    browser.storage.local.set({ mcpRole: "automation", mcpWake: "legacy" }).catch(() => {});
  }
  _role = data.mcpRole || "";
  _wake = data.mcpWake || "";
  HTTP_URL = (_role === "idle" ? data.mcpBellV1?.url : data.mcpBridgeUrl) || HTTP_URL;
  if (!_enabled) updateBadge("OFF");
}

// Listen for messages from popup
browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Safari can suspend an MV3 worker even while a content-script Port exists. A
  // leader page therefore sends this fixed, authority-free message as a second
  // keepalive signal. runtime.sendMessage is an extension event, so it wakes the
  // worker on Safari versions where Port traffic alone does not. Never accept tab,
  // URL, receipt, session, or command data through this path.
  if (msg?.action === "mcpContentKeepalivePingV1") {
    if (Object.keys(msg).length !== 1) return false;
    if (!Number.isInteger(sender?.tab?.id)) return false;
    if (!_enabled || _bridgeWorkerRetiring) return false;
    // A page of the server itself is open to say that it looks for this profile, whatever its role.
    if (_isServerPage(sender.url || sender.tab.url)) _lookNow();
    else if (_bridgeWorkerSuperseded) return false;
    else _pinged();
    sendResponse({ ok: true });
    return false;
  }
  // command-content.js asks whether its own tab is one the bridge owns, to keep that page
  // rendering while hidden (content.js). Answers only about the sender's top frame, with
  // a boolean: no tab id, receipt or session leaves the worker.
  if (msg?.action === "mcpTabOwnedV1") {
    if (Object.keys(msg).length !== 1) return false;
    const tabId = sender?.tab?.id;
    if (!Number.isInteger(tabId) || sender.frameId > 0) return false; // Safari may omit frameId; the asker checks it is the top frame
    // A returned Promise, not sendResponse + `return true`: Safari dropped the async
    // sendResponse here and the page got undefined.
    // _sessionOwnedTabs, not the receipts: a new tab is owned before it navigates, but its
    // receipt is minted after, so the page's first load would ask too early.
    _watchTabs();
    return _hydrateOwnedTabs().catch(() => {}).then(async () => {
      const owned = _tokenByTabId.has(tabId) || [..._sessionOwnedTabs.values()].some((ids) => ids.has(tabId));
      if (owned) _notePage(tabId, sender.documentId);
      if (owned) await _bringPageScript(tabId, sender.url || sender.tab.url).catch(() => {});
      return { owned };
    });
  }
  // The bell (popup/bell.js) says no more than that the server has something for this profile.
  if (msg.type === "mcpRing" || msg.type === "mcpBell" || msg.type === "mcpBellRetire") {
    return _fromBell(sender) ? _answerBell(msg.type) : false; // a Promise, like the others
  }
  // "Let Claude go on": the one word that can be pressed in the sentence presence.js shows while a question is open.
  // Only a page of the bridge can carry it, and the id is all that is taken from it.
  if (msg?.action === "mcpAskDoneV1") {
    const tabId = sender?.tab?.id;
    const ask = String(msg.ask || "");
    if (!Number.isInteger(tabId) || sender.frameId > 0 || !/^[a-z][0-9a-z]{1,12}$/.test(ask)) return false;
    return _hydrateOwnedTabs().catch(() => {}).then(async () => {
      if (!_tokenByTabId.has(tabId) || typeof Face === "undefined") return { ok: false };
      // From here on the page itself says that the agent goes on. A status that has the question no more must not clear it.
      const stood = (await _asksOnPages()).get(tabId)?.ask || "";
      _noteAsk(tabId, "");
      const done = await Face.answered(ask).catch(() => false);
      if (!done) _noteAsk(tabId, stood); // nobody took the word: the question is still open
      return done === "over" ? { ok: false, over: true } : { ok: Boolean(done) };
    });
  }
  if (msg.action === "setEnabled") {
    _enabled = msg.enabled;
    if (!_enabled) {
      isConnected = false;
      _pollLoopGeneration += 1;
      if (pollAbort) { try { pollAbort.abort(); } catch {} pollAbort = null; }
      if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
      _reconnectDelay = 3000;
      _stopHeartbeat();
      _disconnectContentKeepalivePort();
      _wakeEvery(() => 0);
      _closeBell();
      _placePageScript();
      updateBadge("OFF");
    } else {
      updateBadge("");
      _liveByRole();
      // Switching the bridge on by hand is a reason to look now, orphan pause or not.
      _lookNow();
    }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === "getStatus") return _statusForPopup(msg.live === true); // a Promise, like the others
  // Only the popup pairs. A content script's message always names its sender tab.
  if (msg.action === "pairBridge") {
    if (sender?.tab) return false;
    return _pairWithBridge(msg.code); // a Promise: Safari drops an async sendResponse
  }
  return false;
});

// A page pinging while this worker sits in reconnect backoff is the earliest sign that
// the bridge is reachable again (the daemon releases wake polls while it has no verified
// worker). Retry now instead of waiting out a backoff of up to a minute.
async function _pinged() {
  await _started();
  if (!_enabled || _bridgeWorkerSuperseded || _role === "idle" || !_wantsConnection()) return;
  if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
  connect();
}

// A page-bound isolated content script sends an authority-free ping through this
// Port every ten seconds. Receiving the Port message is itself the supported Safari
// extension event that prevents (or wakes after) MV3 worker suspension. Do not turn
// it into a command channel: accept only the exact name, require a real sender tab,
// inspect only the fixed ping type, and never receive or return tab/session data.
const _CONTENT_KEEPALIVE_PORT_NAME = "mcp-content-keepalive-v1";
let _contentKeepalivePort = null;
let _contentKeepaliveHeardAt = 0;
const _PORT_QUIET_MS = 20000; // two of its pings
function _disconnectContentKeepalivePort() {
  const port = _contentKeepalivePort;
  _contentKeepalivePort = null;
  if (port) {
    try { port.disconnect(); } catch (_) {}
  }
}
browser.runtime.onConnect.addListener((port) => {
  if (port?.name !== _CONTENT_KEEPALIVE_PORT_NAME) return;
  if (!Number.isInteger(port?.sender?.tab?.id)) return;
  if (!_enabled || _bridgeWorkerSuperseded || _bridgeWorkerRetiring) {
    try { port.disconnect(); } catch (_) {}
    return;
  }
  // The content-side lease should already converge on one sender. Enforce the same
  // invariant here so a brief storage-election race cannot leave many live Ports. But not
  // for a page that says nothing any more: Safari does not always tell that a page has gone.
  if (_contentKeepalivePort && _contentKeepalivePort !== port) {
    if (Date.now() - _contentKeepaliveHeardAt < _PORT_QUIET_MS) {
      try { port.disconnect(); } catch (_) {}
      return;
    }
    _disconnectContentKeepalivePort();
  }
  _contentKeepalivePort = port;
  _contentKeepaliveHeardAt = Date.now();
  port.onDisconnect.addListener(() => {
    if (_contentKeepalivePort === port) _contentKeepalivePort = null;
  });
  port.onMessage.addListener((message) => {
    if (message?.type !== "ping") return;
    // Delivery of this event is the keepalive.
    if (_contentKeepalivePort === port) _contentKeepaliveHeardAt = Date.now();
  });
});

// ========== BADGE ==========

/** In storage.local, so that the popup has a word to show before this script answers it. */
function _publishStatus(status) {
  if (status === _statusWritten) return;
  _statusWritten = status;
  browser.storage.local.set({ mcpStatus: status }).catch(() => {});
}

function updateBadge(text) {
  _publishStatus(text === "ON" ? "connected" : text === "OFF" ? "paused" : text === "" ? "checking" : "disconnected");
  globalThis.Engine?.changed();
  if (globalThis.Face) return Face.changed(text); // face.js draws the toolbar button
  try {
    browser.action.setBadgeText({ text });
    if (text) browser.action.setBadgeBackgroundColor({ color: text === "ON" ? "#4CAF50" : "#FF9800" });
  } catch {}
}

// ========== FOR THE OTHER SCRIPTS OF THE EXTENSION ==========
// The toolbar button and the popover are separate scripts in this same scope. What they need from
// here has one door, so that everything else can change without them.
globalThis.Engine = (() => {
  const listeners = new Set();
  let last = "";
  const connection = () => ({
    connected: isConnected, enabled: _enabled, role: _role === "automation" ? "automation" : "idle", problem: _bridgeAuthProblem,
  });
  return {
    connection,
    /** Calls `listener` with the connection whenever it is another one. Returns the way to stop that. */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    changed() {
      const now = JSON.stringify(connection());
      if (now === last) return;
      last = now;
      for (const listener of listeners) {
        try { listener(connection()); } catch (error) { console.warn("Safari MCP Bridge:", error); }
      }
    },
    /** The key this profile shares with the server, or "". Never to be stored or sent anywhere. */
    bridgeKey: () => _bridgeAuthToken().catch(() => ""),
    /** One request to a control route of the server in use, signed with the key made for those routes. */
    signedFetch: (method, path, controlKey, init = {}) => _bridgeFetch(HTTP_URL + path, { ...init, method }, controlKey),
  };
})();

// ========== ACCESS TO WEBSITES ==========
// Until the person has said yes or no to a website, an ordinary tabs or scripting call that touches it
// makes Safari ask them, and that question blocks all of Safari until somebody answers it, at night
// too. Replacing the app forgets every answer. So every command looks first, which asks nobody. Only
// "every website" counts, because one command reads all tabs of the profile (its receipt is checked
// against them). Asking for it is up to the popup, where the person clicks. The answer is not kept
// here, so a person who has just allowed it is believed at once.
let _siteGate = true; // `siteGate: false` in the server's /connect reply takes this look away

async function _sitesAllowed() {
  if (!_siteGate || !browser.permissions?.contains) return true;
  try {
    if (await _ask(() => browser.permissions.contains({ origins: ["*://*/*"] }))) return true;
    // Safari may have written the same answer down in another way.
    const given = new Set((await _ask(() => browser.permissions.getAll()))?.origins || []);
    return given.has("<all_urls>") || given.has("*://*/*") || (given.has("http://*/*") && given.has("https://*/*"));
  } catch {
    return true; // a look that fails must not stop what works today
  }
}

// The server knows a script that never ran by the words "evaluate did not start".
async function _requireSites(type) {
  // list_tabs is what safari_setup and safari_doctor ask with.
  if (await _sitesAllowed() && !(type === "list_tabs" && await _allShut())) return;
  throw new Error(`SITE_ACCESS_NEEDED: ${type} did not start, because Safari does not let Safari MCP work on websites. ` +
    "Ask the person at this Mac to click the Safari MCP button in Safari's toolbar and allow it on every website. " +
    "Do not try again before they have.");
}

browser.permissions?.onAdded?.addListener(() => {
  _lookNow(); // a profile that could not be told apart without it can be now
});

// The person can also take it back in other words than they gave it: for one website, or for every one of them in
// Safari's settings. `contains` goes on saying yes then, and no event comes. Safari only shows nothing of those pages
// any more: the tab has no address, and no script gets in. An empty tab looks the same, and so does a new one whose
// address gave a file, or one that went on to a document its site made itself (blob:). A tab that had a page before keeps
// it when it is sent to a file.
const _hadPage = new Set(); // the tabs that have shown an address
const _wentBlank = new Set(); // the tabs that have loaded something without one: they went there, nothing was taken back
const _shutTabs = new Set(); // where a command has met that the address went while nothing was loaded: it was taken back
const _SHUT = "Safari shows Safari MCP nothing of the page in this tab: the person at this Mac does not allow it on that website, or the tab is empty. " +
  "It is the same with a document that the site made itself (blob:), such as an invoice to print: no extension sees one. " +
  "Do not look for another way in. If you need the website, ask them to allow it in Safari's settings, under Extensions, Safari MCP. " +
  "Otherwise go on elsewhere with safari_navigate.";

/** Why a tab shows no page and loads none: [whether it had one before, the words for the agent]. */
function _whyNoPage(tabId) {
  const had = _hadPage.has(tabId);
  if (had && !_wentBlank.has(tabId)) _shutTabs.add(tabId);
  return [had, had ? _SHUT : "This tab shows no page. " + _WHY_NO_PAGE];
}

/** Whether every website is shut: no tab shows an address, and a command has met one that it was taken from. */
async function _allShut() {
  if (!_shutTabs.size) return false;
  const tabs = await _ask(() => browser.tabs.query({}));
  return !tabs.some((tab) => /^https?:/.test(tab.url || "")) && tabs.some((tab) => _shutTabs.has(tab.id));
}

// ========== WHO WAKES THIS SCRIPT ==========
// Safari unloads this script about 30 seconds after the last event that it was given, and that is as it
// should be: a person has several profiles, and no agent works all day. So a profile has a role.
//
//   automation  A server has accepted it, and says how it wakes this script when a command comes: "bell"
//               (below), or "tab" for a page of its own that it opens for a moment. A server from before
//               this says nothing. That is "legacy", and only then does anything keep this script loaded:
//               the one-minute alarm, a write every 20 seconds and the pings of a page. Otherwise one alarm
//               looks every 5 minutes whether all of it is still there.
//   idle        Servers answered, and none of them works in this profile. Nothing runs here, no alarm, no
//               timer, no listener on the person's tabs, until there is a reason to look (_lookNow).
//
// Until one of the two is known the role is "", and the script looks now and then. The pages read both
// words from storage.local before they say anything (command-content.js).

/** What this profile is from now on, and how the server wakes this script. */
function _settle(role, wake) {
  const changed = role !== _role || wake !== _wake;
  _role = role;
  _wake = wake;
  _liveByRole();
  browser.storage.local.remove(_TURNED_AWAY_KEY).catch(() => {});
  if (!changed) return;
  browser.storage.local.set({ mcpRole: role, mcpWake: wake }).catch(() => {});
  if (wake === "legacy") _publishContentWakeToken().catch(() => {});
  else browser.storage.local.remove(_CONTENT_WAKE_TOKEN_STORAGE_KEY).catch(() => {});
  globalThis.Engine?.changed();
}

/** Everything that follows from the role, whether a server has just said it or storage.local did. */
function _liveByRole() {
  if (!_enabled) return;
  _placePageScript();
  if (_wake !== "legacy") {
    _stopHeartbeat();
    _disconnectContentKeepalivePort();
  }
  const rings = _wake === "bell" && _bellPossible();
  // One alarm stays beside the bell as well. macOS can take the memory of the whole extension, the page that rings with it, and
  // then nothing else in here would bring it back.
  if (_role === "automation") _wakeEvery(() => (_wake === "legacy" ? 1 : 5));
  else if (_role === "idle") _wakeEvery(() => 0);
  else _wakeEvery((minutes) => minutes || 1); // less often each time: see the alarm
  if (!rings) return void _closeBell();
  _ensureBell(_role || "automation");
}

// content.js replaces three functions of a page before the page's own scripts run. Only so can an agent see
// the closed parts of a page, and a page that nobody shows go on drawing. The person's own pages need none of
// it, so the manifest does not name it: Safari is told to add it in a profile an agent works in.
const _WITHOUT_PAGE_SCRIPT = [ // these sites do not work with it
  "*.linkedin.com", "*.x.com", "*.twitter.com", "*.producthunt.com",
  "mail.google.com", "calendar.google.com", "chat.google.com", "meet.google.com",
];
const _PAGE_SCRIPT = {
  id: "page",
  js: ["content.js"],
  matches: ["<all_urls>"],
  excludeMatches: _WITHOUT_PAGE_SCRIPT.map((host) => `*://${host}/*`),
  runAt: "document_start",
  world: "MAIN",
  persistAcrossSessions: true,
};
let _pageScript = ""; // "found": Safari knew it when this script was loaded. "new": it was told since. "none"
let _pageScriptWork = Promise.resolve();
function _placePageScript() {
  _pageScriptWork = _pageScriptWork.then(async () => {
    const wanted = _enabled && _role === "automation";
    if (_pageScript && wanted === (_pageScript !== "none")) return;
    const ids = [_PAGE_SCRIPT.id];
    const isThere = async () => (await _ask(() => browser.scripting.getRegisteredContentScripts({ ids }))).length > 0;
    const found = await isThere();
    if (found !== wanted) {
      await _ask(() => (wanted ? browser.scripting.registerContentScripts([_PAGE_SCRIPT]) : browser.scripting.unregisterContentScripts({ ids })))
        .catch(async (error) => { if (await isThere() !== wanted) throw error; }); // asked twice, the second time is an error
    }
    _pageScript = !wanted ? "none" : found ? "found" : "new";
  }).catch(() => {});
}
/** For the page of an agent that Safari began to load before it knew: every update of the extension makes it forget. */
async function _bringPageScript(tabId, url) {
  await _pageScriptWork;
  if (_pageScript === "found" || !/^https?:/.test(url || "")) return;
  const site = new URL(url).hostname;
  if (_WITHOUT_PAGE_SCRIPT.some((host) => site === host.replace("*.", "") || (host[0] === "*" && site.endsWith(host.slice(1))))) return;
  await browser.scripting.executeScript({ target: { tabId }, files: _PAGE_SCRIPT.js, world: "MAIN" });
}

let _alarmWork = Promise.resolve();
/** `choose` gets the minutes between two alarms as it is, and says how many it should be. 0: no alarm. */
function _wakeEvery(choose) {
  _alarmWork = _alarmWork.then(async () => {
    const now = (await _ask(() => browser.alarms.get("keepalive")))?.periodInMinutes || 0;
    const wanted = choose(now);
    if (wanted === now) return;
    if (wanted) browser.alarms.create("keepalive", { periodInMinutes: wanted });
    else await _ask(() => browser.alarms.clear("keepalive"));
  }).catch(() => {});
}

// Servers answered and none took this profile. Once says little: a server that starts again is away for
// seconds, and its neighbours turn this profile away meanwhile. So it has to happen several times, and to
// a profile that has a server, at that server's own address. A server from before the roles cannot call a
// profile that has stopped looking, so it is given more time, and never one that nobody has told apart yet.
const _TURNED_AWAY_KEY = "mcpTurnedAwayV1"; // { times, at }
async function _mayRest(turnedAway, home, over) {
  if (_role === "automation" && !turnedAway.some(({ url }) => url === home)) return;
  let calling = turnedAway.filter(({ wake }) => wake);
  if (_role !== "idle") {
    const stored = await _ask(() => browser.storage.local.get([_TURNED_AWAY_KEY, "mcpVerifiedProfile"])).catch(() => ({}));
    if (over()) return;
    const { times = 0, at = 0 } = stored[_TURNED_AWAY_KEY] || {};
    let enough = calling.length ? 3 : 5;
    if (turnedAway.every(({ held }) => held)) {
      // Another worker holds the lease. For some seconds that can be this script's own predecessor.
      if (Date.now() - at < 60000) return;
      for (const { url } of turnedAway) {
        if (await _knowsBells(url)) calling.push({ url, wake: "bell" });
        if (over()) return;
      }
      if (!calling.length) return;
      enough = 5;
    } else if (!calling.length && !stored.mcpVerifiedProfile) return;
    browser.storage.local.set({ [_TURNED_AWAY_KEY]: { times: times + 1, at: Date.now() } }).catch(() => {});
    if (times + 1 < enough) return;
  } else if (!calling.length) return; // nothing new: it keeps the page that hears news for the toolbar button
  // The lowest port is the first server of this Mac, the one with the control routes.
  const [first] = calling.sort((a, b) => (a.url < b.url ? -1 : 1));
  if (first) HTTP_URL = first.url;
  _settle("idle", first?.wake === "bell" ? "bell" : "");
}

// Another script leads at the server, and this one may be the next: often it is that script's own successor,
// and the server keeps the place of a script that is gone for some seconds. Safari can unload this one
// meanwhile, and its timer goes with it. The alarm is not enough then: on a locked screen it once stayed away
// for almost four hours. So a server that can call is told how before it has accepted this script. For a
// server that works for one profile, connect() does so once the profile is proven. Any other server says only
// that its place is taken. What this profile is stays open then, and the alarm goes on (_mayRest).
async function _waitForThePlace(turnedAway, home, over) {
  if (_role === "idle" || !["", "legacy"].includes(_wake) || !_bellPossible()) return;
  for (const { url, held } of turnedAway) {
    if (!held || (_role && url !== home)) continue;
    const knows = await _knowsBells(url);
    if (over()) return;
    if (!knows) continue;
    HTTP_URL = url;
    browser.storage.local.set({ mcpBridgeUrl: url }).catch(() => {});
    return _settle(_role, "bell");
  }
}

/** A server that has the route of the bell refuses a request without a context with 400, an older one has no such route. */
async function _knowsBells(url) {
  const reply = await fetch(`${url}/bell`, { cache: "no-store", signal: AbortSignal.timeout(1500) }).catch(() => null);
  return reply?.status === 400;
}

// A reason to look for a server now, whatever was found before: the person did something, Safari has just
// started, or the server itself called.
async function _lookNow() {
  await _started(); // a script that has just been loaded for this does not know its role yet
  _askAgain(); // every caller of this function was given an event
  if (!_enabled || !_wantsConnection()) return;
  if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
  _bridgeWorkerSuperseded = false; // the one that replaced it may be gone. The server knows, and says no if not
  _reconnectDelay = 3000;
  _appKeyAskedAt = 0;
  if (!_role) _wakeEvery(() => 1);
  await connect({ fresh: true });
}
browser.runtime.onStartup?.addListener(() => { _lookNow(); });
browser.runtime.onInstalled?.addListener(() => { _lookNow(); });

function _isServerPage(address) {
  try {
    const { protocol, hostname, port } = new URL(address);
    return protocol === "http:" && hostname === "127.0.0.1" && BRIDGE_PORTS.includes(Number(port));
  } catch {
    return false;
  }
}

// Whoever opens the popup wants to know how it is now, not how it was when this script was unloaded. So a
// first attempt to connect is waited for, and while the popup stays open there is another now and then. When it has
// reached the server itself, the key and the server are there for this script as well: then sooner.
let _popupLookedAt = 0;
let _perhapsMeant = false; // see connect()
async function _statusForPopup(live = false) {
  await _started();
  const until = Date.now() + 1500;
  if (_enabled && Date.now() - _popupLookedAt > (live ? 900 : 10000)) {
    _popupLookedAt = Date.now();
    await Promise.race([_lookNow(), sleep(1500)]);
  }
  while (!isConnected && _isConnecting() && Date.now() < until) await sleep(25); // the attempt of somebody else
  const shut = _shutTabs.size > 0 && await _sitesAllowed() && await _allShut();
  return { connected: isConnected, enabled: _enabled, auth: _bridgeAuthProblem, role: _role, perhaps: !isConnected && _perhapsMeant, shut };
}

// Safari counts the events it gives this script, not its requests, timers, answers or storage writes. With
// a listener on storage.onChanged a write is an event.
let _lastEventAt = Date.now(); // this script is loaded for an event
let _hearsWrites = false;
function _makeEvent() {
  if (!_hearsWrites) browser.storage.onChanged?.addListener(() => { _lastEventAt = Date.now(); });
  _hearsWrites = true;
  browser.storage.local.set({ _heartbeat: Date.now() }).catch(() => {});
}

// A command may come at the end of the 30 seconds, or take longer than that. The rings of the server
// (every 20 seconds while a command runs) do the same from its side.
const _HOLD_EVERY_MS = 10000;
let _heldAt = 0;
function _holdAwake() {
  if (_wake === "legacy") return () => {}; // it is held already (_startHeartbeat)
  const started = Date.now();
  const hold = () => {
    if (Date.now() - started > _WEDGED_COMMAND_MS) return clearInterval(timer); // nobody waits for it any more
    if (Date.now() - _heldAt < _HOLD_EVERY_MS * 0.9) return; // another command has just done it
    _heldAt = Date.now();
    _makeEvent();
  };
  const timer = setInterval(hold, _HOLD_EVERY_MS);
  hold();
  return () => clearInterval(timer);
}

// A request for the next command that is open when Safari unloads this script ends with it, and a command
// that the server hands out at that moment is lost. So where a bell can ring, the script stops asking
// some seconds earlier. From then on the server rings for a command, whether the script is still loaded
// or not. (Not every event is counted here. That only means that it stops a little early.)
const _REST_AFTER_MS = 20000;
let _resting = null; // the loop that has stopped: { pollGeneration, lanes }
function _isTimeToRest() {
  return _wake === "bell" && _bellPossible() && !_running.size && Date.now() - _lastEventAt > _REST_AFTER_MS;
}
function _askAgain() {
  _lastEventAt = Date.now();
  const loop = _resting;
  _resting = null;
  if (loop) pollForCommands(loop.pollGeneration, loop.lanes); // one of an earlier connection ends at once
}

// ---------- The bell ----------
// popup/bell.html, which browser.offscreen keeps open (Safari 27.3 and later) while this script sleeps.
// bell.js says how it works. It is opened after a server has accepted this profile or turned it away for
// good, and again when Safari has started. It stays until Safari quits, the server says that it is not
// used, or what it was told is no longer right.
const _BELL_PAGE = "popup/bell.html";
const _BELL_KEY = "mcpBellV1"; // what the page was last told: { ctx, url, on, cap }
let _bellBroken = false; // no page could be opened, or it was sent away: no server is promised one
let _bellWork = Promise.resolve();

function _bellPossible() {
  return typeof browser.offscreen?.createDocument === "function" && !_bellBroken;
}

function _fromBell(sender) {
  return !sender?.tab && sender?.url === browser.runtime.getURL(_BELL_PAGE);
}

/** Opens or closes that page. This answer gets lost like any other, and then it counts whether the page is there. */
async function _changeBell(wanted, change) {
  const silence = "Safari does not answer";
  for (let again = false; ; again = true) {
    try {
      return await _withInjectionDeadline(change(), _PAGE_MS, silence);
    } catch (error) {
      if (await _ask(() => browser.offscreen.hasDocument()) === wanted) return;
      if (again || error?.message !== silence) throw error;
    }
  }
}

/** Opens the page for the server in use, or a new one when it was told something else. False when it is not there. */
function _ensureBell(on) {
  const url = HTTP_URL;
  _bellWork = _bellWork.then(async () => {
    const told = (await _ask(() => browser.storage.local.get(_BELL_KEY)))[_BELL_KEY];
    const ctx = /^[0-9a-f]{32}$/.test(told?.ctx) ? told.ctx
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    // Instead of the key itself, which stays in this script.
    const cap = await _bridgeHmacHex(`safari-mcp-bell-v1|${ctx}|${Number(new URL(url).port)}`);
    const there = await _ask(() => browser.offscreen.hasDocument());
    if (there && told?.cap === cap && told.url === url && told.on === on) return true;
    await _ask(() => browser.storage.local.set({ [_BELL_KEY]: { ctx, url, on, cap } })); // read by the page as it opens
    if (there) await _changeBell(false, () => browser.offscreen.closeDocument());
    await _changeBell(true, () => browser.offscreen.createDocument({
      url: _BELL_PAGE, reasons: ["WORKERS"],
      justification: "Waits for the Safari MCP server on this Mac to call, so that nothing else has to run.",
    }));
    return true;
  }).catch((error) => {
    console.warn("Safari MCP: no bell in this Safari:", error?.message || error);
    _bellBroken = true;
    return false;
  });
  return _bellWork;
}

function _closeBell() {
  if (typeof browser.offscreen?.closeDocument !== "function") return Promise.resolve();
  _bellWork = _bellWork.then(async () => {
    if (await _ask(() => browser.offscreen.hasDocument())) await _changeBell(false, () => browser.offscreen.closeDocument());
  }).catch(() => {});
  return _bellWork;
}

async function _answerBell(type) {
  if (type === "mcpBell") return (await _ask(() => browser.storage.local.get(_BELL_KEY)))[_BELL_KEY] || null;
  await _started();
  if (type === "mcpBellRetire") {
    // The server does not ring, or it is one from before the bell. Its reply to /connect says what else
    // wakes this script, and until then there is the alarm. Until this script starts again no server is
    // promised a bell, or the two of them could open and close the page without end.
    _bellBroken = true;
    if (_role === "idle") _settle("idle", "");
    else _liveByRole();
  }
  // In an idle profile a ring is news for the toolbar button, which hears it as well (face.js).
  if (_role !== "idle") _lookNow();
  return { ok: true };
}

// ========== HTTP LONG-POLLING TRANSPORT ==========

let _connecting = false; // re-entrancy lock — the startup promise and the alarm can race into connect()
// An attempt can wait for an answer that got lost, and it used to keep that lock for good: every later one found
// it taken, while the events they came from kept this script loaded. The profile was without its server until
// somebody restarted Safari (22.12.26, for hours). So the lock is for an attempt that moves. When it has stood still
// for a while, the next event gives its place away. An event and no timer, because the timers of a script that
// macOS lets rest may not run either.
const _STUCK_MS = 12000;
const _STUCK_MAX_MS = 120000;
let _stuckAfter = _STUCK_MS; // doubled each time, or a Mac on which every step takes that long would never get there
let _attempt = 0; // the one that has the place: its generation, and the time of its last step
let _attemptMovedAt = 0;
function _isConnecting() {
  return _connecting && Date.now() - _attemptMovedAt < _stuckAfter;
}
/** Whether an event is a reason to connect: there is no connection, or a dead one, and nobody is at it. */
function _wantsConnection() {
  return (!isConnected || _pollLost()) && !_isConnecting();
}

// The last resort: this page loads itself again, which gives it a new line to Safari. Only when something stands
// still for the second time in a row, never while a command runs, and once in the life of this page. Its
// sessionStorage lasts through a reload and is gone when Safari unloads the page, so it can count that.
const _ANEW_KEY = "mcpLoadedAnewV1";
let _overdue = 0;
function _beginAnew() {
  if (++_overdue < 2 || _running.size || _oneRuns || typeof globalThis.location?.reload !== "function") return false;
  try {
    if (sessionStorage.getItem(_ANEW_KEY)) return false;
    sessionStorage.setItem(_ANEW_KEY, "1");
  } catch {
    return false;
  }
  console.warn("Safari MCP Bridge: Safari does not answer this script, so it loads its page again");
  _attemptMovedAt = Date.now(); // until then nobody begins anything
  if (_startupAskedAt) _startupAskedAt = Date.now();
  location.reload();
  return true;
}

/** Called after every step of an attempt. True: the attempt is over, because another has its place or nobody wants it. */
function _restartInvalidatedConnect(pollGeneration) {
  if (pollGeneration !== _attempt) return true;
  _attemptMovedAt = Date.now();
  if (_enabled && !_bridgeWorkerRetiring && pollGeneration === _pollLoopGeneration) return false;
  _connecting = false;
  // OFF→ON can happen while /connect or profile verification is awaiting Safari. The
  // ON call sees the lock and returns, so the invalidated attempt itself must hand off
  // to a fresh generation after releasing that lock.
  if (_enabled && !_bridgeWorkerSuperseded && !_bridgeWorkerRetiring) connect();
  return true;
}

// A worker whose stored profile matches no running host (an orphan: a profile whose daemon is
// not running, or one nobody automates) used to rescan every bridge port at once on each
// wake. Safari restarts a parked worker every minute, each restart starting the backoff over
// at 3s, so every host saw three /connect attempts a minute from it, forever (14.12.26: ten
// such workers in an hour). Count consecutive scans where a host answered but none took this
// profile, and keep the next scan away for a growing pause, in storage so a restart keeps it.
const _ORPHAN_UNTIL_KEY = "mcpOrphanUntilV1";
const _ORPHAN_STREAK_KEY = "mcpOrphanStreakV1";
// The first scans keep the normal 3s/6s retry: a daemon restart closes its own port for a
// few seconds, and the hosts still up then turn this (correct) worker away. Only a third
// orphan scan in a row starts the pause.
const _ORPHAN_GRACE_SCANS = 2;
function _orphanBackoffMs(streak) {
  if (streak <= _ORPHAN_GRACE_SCANS) return 0;
  // 1, 2, 4 minutes, then 5 at most: a daemon started later is found within five minutes.
  return Math.min(60000 * 2 ** (streak - _ORPHAN_GRACE_SCANS - 1), 5 * 60000);
}
async function _orphanPauseActive(now = Date.now()) {
  const stored = await _ask(() => browser.storage.local.get(_ORPHAN_UNTIL_KEY)).catch(() => ({}));
  return Number(stored?.[_ORPHAN_UNTIL_KEY] || 0) > now;
}
async function _noteOrphanScan(now = Date.now()) {
  const stored = await _ask(() => browser.storage.local.get(_ORPHAN_STREAK_KEY)).catch(() => ({}));
  const streak = Math.min(Number(stored?.[_ORPHAN_STREAK_KEY] || 0) + 1, 20);
  const pauseMs = _orphanBackoffMs(streak);
  browser.storage.local.set({
    [_ORPHAN_STREAK_KEY]: streak,
    [_ORPHAN_UNTIL_KEY]: pauseMs ? now + pauseMs : 0,
  }).catch(() => {});
  return pauseMs;
}
async function _clearOrphanPause() {
  browser.storage.local.remove([_ORPHAN_STREAK_KEY, _ORPHAN_UNTIL_KEY]).catch(() => {});
}

// What this worker can do beyond what every host knows, told on /connect. A host from before this
// ignores the parameter, and its reply then says nothing about any of it.
function _capabilities() {
  return [...(_bellPossible() ? ["bell"] : []), "lanes", "pointer", "show"].join(",");
}

// `fresh`: the user just paired or switched the bridge on, a reason to look now.
async function connect({ fresh = false } = {}) {
  if (!_enabled || _bridgeWorkerSuperseded || _bridgeWorkerRetiring) return;
  const before = _pollLoopGeneration;
  if (fresh) {
    await _clearOrphanPause();
  } else if (await _orphanPauseActive()) {
    // The keepalive alarm looks again in a minute; nothing is scanned meanwhile.
    return;
  }
  // That answer can be long in coming, and another call may have connected in the meantime. A second attempt
  // would end its request for commands, and with it the command that the server has just handed out.
  if (_pollLoopGeneration !== before) return;
  // One connect at a time: two near-simultaneous calls (cold start + alarm wake)
  // could each spawn a poll loop before the other assigned pollAbort.
  if (_isConnecting()) return;
  if (_connecting) {
    console.warn(`Safari MCP Bridge: an attempt to connect stood still for ${Math.round((Date.now() - _attemptMovedAt) / 1000)}s, another takes its place`);
    if (_beginAnew()) return;
    _stuckAfter = Math.min(_stuckAfter * 2, _STUCK_MAX_MS);
    _bridgeAuthTokenPromise = null; // perhaps that is what it waits for
  }
  _connecting = true;
  // Invalidate the previous loop before aborting it. An AbortError from an intentional
  // reconnect must not see a still-true isConnected flag and continue alongside the
  // successor loop.
  const pollGeneration = ++_pollLoopGeneration;
  _attempt = pollGeneration;
  _attemptMovedAt = Date.now();
  let ended = false;
  const over = () => ended ||= _restartInvalidatedConnect(pollGeneration);
  isConnected = false;
  if (pollAbort) {
    try { pollAbort.abort(); } catch {}
    pollAbort = null;
  }

  const key = await _bridgeAuthToken().catch(() => "");
  if (over()) return;
  if (!key) {
    // A downloaded app before its first pairing. Pairing calls connect() itself; the retry
    // only covers a built-in token whose read failed once.
    _showPairingNeeded("unpaired");
    scheduleReconnect();
    _connecting = false;
    return;
  }

  const storedBridge = await _ask(() => browser.storage.local.get("mcpBridgeUrl")).catch(() => ({}));
  const candidates = [
    storedBridge.mcpBridgeUrl,
    ...BRIDGE_PORTS.map((port) => `http://127.0.0.1:${port}`),
  ].filter((url, index, all) => url && all.indexOf(url) === index);

  // A daemon answers 423 while another healthy worker holds its lease. That holder may be
  // another profile's worker on a port this worker remembered from an earlier run, so a
  // 423 is remembered and the scan goes on; the short lease retry runs only when no
  // candidate takes this worker.
  let leaseHeld = false;
  let tokenRejected = false;
  let identityRejected = false;
  let perhapsMeant = false;
  const turnedAway = []; // the servers that did not take this profile: { url, held, wake }
  for (const candidate of candidates) {
    try {
      // Version the handshake in the URL so stale workers still cached by Safari are
      // rejected before they reach the legacy profile probe that creates a visible tab.
      // The optional reload capability travels in a header and is never logged or put in
      // a URL; the localhost bridge explicitly permits that one preflighted header.
      const reloadHandoffToken = await _storedReloadHandoffToken();
      if (over()) return;
      HTTP_URL = candidate;
      const connectHeaders = reloadHandoffToken
        ? { "X-Safari-MCP-Reload-Handoff": reloadHandoffToken }
        : {};
      const res = await _bridgeFetch(`${HTTP_URL}/connect?verifier=existing-tab-v1&protocol=popup-opener-lease-v2&build=${_EXTENSION_BUILD}&can=${_capabilities()}`, {
        method: "POST",
        headers: connectHeaders,
        signal: AbortSignal.timeout(1500),
      });
      if (over()) return;
      if (res.status === 423) {
        leaseHeld = true;
        turnedAway.push({ url: candidate, held: true });
        continue;
      }
      if (res.status === 401) tokenRejected = true;
      if (!res.ok) continue;

      const data = await res.json().catch(() => ({}));
      if (over()) return;
      _siteGate = data.siteGate !== false;
      if (data.profile) {
        _targetProfile = data.profile;
        // Safari runs a separate service worker per profile. Reject this daemon and
        // keep scanning when its target does not match the worker's proven identity.
        const isCorrectProfile = await _verifyProfileMatch(data.profile, over);
        if (over()) return;
        if (!isCorrectProfile) {
          console.log(`Safari MCP: bridge ${candidate} wants profile "${data.profile}" \u2014 trying next bridge`);
          identityRejected = true;
          // The server has never met the extension of that profile, and this one could show that it is the one if the
          // person allowed it on websites. The popup asks for that then.
          perhapsMeant ||= isCorrectProfile === null && data.known === false;
          turnedAway.push({ url: candidate, wake: data.wake });
          continue;
        }
        // The server of this profile can call this script from here on, whatever its next answer is: the place
        // is taken, say, or the Mac is so busy that it comes too late (see _waitForThePlace).
        if (storedBridge.mcpBridgeUrl !== candidate) {
          storedBridge.mcpBridgeUrl = candidate;
          browser.storage.local.set({ mcpBridgeUrl: candidate }).catch(() => {});
        }
        _settle("automation", data.wake || "legacy");
        const verifiedResponse = await _bridgeFetch(`${HTTP_URL}/extension-verified`, {
          method: "POST",
          signal: AbortSignal.timeout(1500),
        }).catch(() => null);
        if (over()) return;
        if (!verifiedResponse?.ok) {
          if (verifiedResponse?.status === 423) {
            // The current lease holder is still healthy. This worker may be the valid
            // successor after that holder exits, so back off and retry instead of
            // permanently classifying itself as superseded.
            isConnected = false;
            updateBadge("");
            _stopHeartbeat();
            scheduleReconnect(3000);
            _connecting = false;
            return;
          }
          continue;
        }
        await _discoverProfileWindow(over);
        if (over()) return;
      }

      // A command already dequeued by the previous generation keeps sole execution
      // ownership through its result POST. Starting the successor poll sooner could
      // dequeue a second non-idempotent command in parallel. Waiting for that is not standing still.
      _attemptMovedAt = Date.now() + _WEDGED_COMMAND_MS;
      await _commandExecutionTail.catch(() => {});
      const lanes = _lanesFrom(data.lanes);
      // Commands in lanes keep their order across a reconnect. A host that sends one command at a
      // time relies on nothing else running.
      if (lanes === 1) await Promise.all([..._running].map((entry) => entry.done));
      if (over()) return;
      browser.storage.local.remove(_BRIDGE_RELOAD_HANDOFF_KEY).catch(() => {});
      if (storedBridge.mcpBridgeUrl !== HTTP_URL) browser.storage.local.set({ mcpBridgeUrl: HTTP_URL }).catch(() => {});
      isConnected = true;
      _bridgeAuthProblem = "";
      _stuckAfter = _STUCK_MS;
      _overdue = 0;
      _reconnectDelay = 3000; // Reset backoff on success
      // A retry scheduled before this attempt succeeded (the wake alarm, a lease-held
      // backoff) would run connect() again seconds later, invalidate this healthy loop and
      // drop the command it had just been handed (15.9.26: every keepalive list_tabs).
      if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
      _clearOrphanPause();
      if (!data.profile) _settle("automation", data.wake || "legacy");
      updateBadge("ON");
      _startHeartbeat(); // Keep service worker alive between polls
      _connecting = false;
      pollForCommands(pollGeneration, lanes);
      return;
    } catch (error) {
      if (error?.code === "token-mismatch") tokenRejected = true;
    }
  }

  // No matching server available — retry with exponential backoff.
  if (over()) return;
  isConnected = false;
  HTTP_URL = storedBridge.mcpBridgeUrl || candidates[0]; // the server in use, not the last one that was asked
  _perhapsMeant = perhapsMeant;
  if (tokenRejected && !leaseHeld) {
    // A stale built-in token, or a pairing older than the bridge's token file: the user has
    // to pair (again). The retry stays on, since the bridge that knows this token may not be up yet.
    _showPairingNeeded("rejected");
  } else {
    _bridgeAuthProblem = "";
    updateBadge("");
  }
  if (leaseHeld) await _waitForThePlace(turnedAway, storedBridge.mcpBridgeUrl, over);
  if (over()) return;
  if (turnedAway.length && !tokenRejected) await _mayRest(turnedAway, storedBridge.mcpBridgeUrl, over);
  if (over()) return;
  if (leaseHeld) {
    // This worker may be the valid successor once the lease holder exits.
    _stopHeartbeat();
    scheduleReconnect(3000);
  } else if (identityRejected && !tokenRejected) {
    // Hosts answered, none is this profile's: pause instead of rescanning every few seconds.
    const pause = await _noteOrphanScan();
    if (over()) return;
    if (!pause) scheduleReconnect();
  } else {
    scheduleReconnect();
  }
  _connecting = false;
}

// In memory only: when Safari unloads this script before the time is up, the alarm or the server's call
// loads it again. An idle profile waits for a reason instead.
let _reconnectDueAt = 0;
function scheduleReconnect(delayOverrideMs = null) {
  if (!_enabled || _bridgeWorkerSuperseded || _bridgeWorkerRetiring || _role === "idle") return;
  // Cancel any existing reconnect to prevent exponential growth
  if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }

  // Single timer with exponential backoff (3s → 6s → 12s → ... → 60s max)
  const delay = Number.isFinite(delayOverrideMs)
    ? Math.max(0, Number(delayOverrideMs))
    : _reconnectDelay;
  _reconnectDueAt = Date.now() + delay;
  _reconnectTimer = setTimeout(() => {
    _reconnectTimer = null;
    connect();
  }, delay);
  if (!Number.isFinite(delayOverrideMs)) {
    _reconnectDelay = Math.min(_reconnectDelay * 2, _RECONNECT_MAX);
  }
}

// The request for the next command that is open. When the server has answered it and the answer got lost, this
// script seems connected and hears of nothing. So after more than the server ever holds one, an event is a reason
// to connect again (_wantsConnection). One that calls holds it for 5 seconds, one that opens a page for 25.
const _POLL_LOST_MS = { bell: 12000, tab: 35000, legacy: 95000 };
let _asking = null; // { since }
function _pollLost() {
  return Boolean(_asking) && Date.now() - _asking.since > (_POLL_LOST_MS[_wake] || _POLL_LOST_MS.legacy);
}

const _SUPERSEDED_MS = 60000;
let _supersededAt = 0;
async function pollForCommands(pollGeneration, lanes = 1) {
  while (isConnected && _enabled && !_bridgeWorkerRetiring && pollGeneration === _pollLoopGeneration) {
    let controller = null;
    let timeout = null;
    const bridgeUrl = HTTP_URL;
    const asking = _asking = { since: Date.now() };
    const heard = () => { if (_asking === asking) _asking = null; };
    try {
      controller = new AbortController();
      pollAbort = controller;
      // Long-poll: the server holds the request until a command arrives, or for some seconds. To Safari
      // that is no reason to keep this script loaded.
      // 90s safety timeout prevents stuck connections from blocking forever
      timeout = setTimeout(() => controller.abort(), 90000);
      const res = await _bridgeFetch(`${bridgeUrl}/poll`, {
        signal: controller.signal,
      });
      // The response is here, so a reconnect must no longer abort this fetch (that would
      // kill the body), and a loop it invalidated must still run a command it received:
      // the host marked it dispatched to this worker, so nobody else ever will.
      if (pollAbort === controller) pollAbort = null;
      const invalidated = pollGeneration !== _pollLoopGeneration;
      if (invalidated && res.status !== 200) return;
      if (res.status === 423) {
        // A replacement worker completed profile verification. This stale worker must
        // stay dormant until Safari reloads it; reconnecting would steal the lease back.
        _bridgeWorkerSuperseded = true;
        _supersededAt = Date.now();
        isConnected = false;
        updateBadge("");
        _stopHeartbeat();
        _disconnectContentKeepalivePort();
        return;
      }
      if (res.status === 401 || res.status === 403 || res.status === 409) {
        isConnected = false;
        updateBadge("");
        scheduleReconnect();
        return;
      }
      if (res.status === 200 && lanes > 1) {
        // The order of arrival is the order in a lane, so the body is read before the next poll.
        // The command itself runs beside this loop, which asks for the next one at once.
        await _takeCommand(res, bridgeUrl).read;
        heard();
        // Two more than the lanes, because closing a stuck tab and reloading this extension must
        // still get through when every lane is taken. Past that the host sends more than it said.
        if (_running.size >= lanes + 2) await Promise.race([..._running].map((entry) => entry.done));
        continue;
      }
      if (res.status === 200) {
        // Publish this claim before the first await. A reconnect that starts while
        // Safari is still parsing the body must wait rather than dequeue a second
        // non-idempotent command in parallel.
        const previousExecution = _commandExecutionTail;
        let releaseClaim;
        const claim = new Promise((resolve) => { releaseClaim = resolve; });
        _commandExecutionTail = previousExecution.catch(() => {}).then(() => claim);
        _oneRuns = true;
        let beat = null;
        let guard = null;
        try {
          // A single malformed/truncated body must NOT tear down the poll loop — a bad
          // packet used to throw SyntaxError here, fall through to "server gone", and
          // trigger a multi-second reconnect backoff. Skip the bad packet and keep polling.
          const msg = await res.json().catch(() => null);
          heard();
          // executeAndReply blocks this loop, so /poll goes silent for as long as the
          // command runs. Beat while busy so it knows we are alive, including while a
          // previous generation finishes its already-claimed command.
          if (msg) {
            beat = setInterval(() => {
              _bridgeFetch(`${bridgeUrl}/heartbeat`, { method: "POST" }).catch(() => {});
            }, 5000);
            await previousExecution.catch(() => {});
            // 7.9.26: a command whose handleCommand never settles (a tab that never answers,
            // a runtime call that hangs) used to park this loop for good: the beat kept the
            // host believing we were alive, /poll went silent for hours, connectToServer
            // waited on the same claim, and only a Safari restart brought the profile back.
            // Bound it: past the host's hard ceiling we answer with an error, release the
            // claim and keep polling; the abandoned promise may settle later into the void.
            guard = _wedgedCommandGuard(msg, bridgeUrl);
            await Promise.race([
              executeAndReply(msg, bridgeUrl),
              guard,
            ]);
          }
        } finally {
          if (beat) clearInterval(beat);
          if (guard) guard.cancel();
          _oneRuns = false;
          releaseClaim();
        }
      }
      // 204 = no command. Asked again at once, until shortly before Safari unloads this script.
      if (res.status === 204 && _isTimeToRest()) {
        _resting = { pollGeneration, lanes };
        return;
      }
    } catch (err) {
      if (pollGeneration !== _pollLoopGeneration) return;
      if (err.name === "AbortError") {
        // 90s safety-timeout abort while still connected — continue the loop in place.
        // (Re-calling pollForCommands() here risked two overlapping loops posting dup results.)
        if (isConnected && _enabled && !_bridgeWorkerRetiring) continue;
        return; // Intentional abort (disable/new connect)
      }
      // Server gone — reconnect via shared scheduler (prevents duplicate timers)
      isConnected = false;
      updateBadge("");
      console.log("Safari MCP: poll failed, reconnecting...", err.message);
      scheduleReconnect();
      return;
    } finally {
      // An intentional abort used to leave this timer alive. Ninety seconds later it
      // dereferenced the global pollAbort and killed a completely different, healthy
      // poll. Keep both timeout and controller local to their exact fetch.
      heard();
      if (timeout) clearTimeout(timeout);
      if (pollAbort === controller) pollAbort = null;
    }
  }
}

// Ceiling for one command. The host's own hard deadline is max(4×timeout, 180s) and its
// longest tool timeout is 75s, so nothing legitimate is still awaited after five minutes.
const _WEDGED_COMMAND_MS = 330000;
let _oneRuns = false; // a command of a server that sends one at a time. The others are in _running
function _wedgedCommandGuard(msg, bridgeUrl) {
  let timer = null;
  const fired = new Promise((resolve) => {
    timer = setTimeout(async () => {
      console.log("Safari MCP: command wedged, releasing the poll loop", msg && msg.type);
      try {
        await _bridgeFetch(`${bridgeUrl}/result`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "response",
            id: msg.id,
            result: null,
            error: `command ${msg.type} did not settle within ${_WEDGED_COMMAND_MS}ms`,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (e) {
        /* the host most likely expired it already */
      }
      resolve();
    }, _WEDGED_COMMAND_MS);
  });
  // The poll loop cancels the guard however the command ends. An uncancelled timer fired
  // 330s after EVERY command and posted "did not settle" for an id the host had already
  // answered (15.9.26: one bogus result per command, five and a half minutes late).
  return Object.assign(fired, { cancel: () => clearTimeout(timer) });
}

// ========== LANES ==========
// Commands run side by side when the host puts them in different lanes. Commands of one lane run
// in the order they came, and lane "*" runs alone. The host orders by what it knows, receipts and
// sessions. Only this worker knows that two receipts, or a receipt and a session's current tab,
// name one tab, so below the lanes there is also one command per tab at a time.
const _running = new Set(); // { id, type, lane, since, ended, read, done } in the order they came
const _tabLines = new Map(); // tab id -> the commands on it, the acting one first: { type, since, ended, done }
let _runningBeat = null;

function _lanesFrom(answer) {
  const lanes = Math.floor(Number(answer));
  return lanes >= 1 ? Math.min(lanes, _MAX_LANES) : 1;
}

function _takeCommand(res, bridgeUrl) {
  const ahead = [..._running];
  // Registered before the body is read, so a reconnect that starts meanwhile sees it. Until its
  // lane is known it counts as one that runs alone.
  const entry = { id: "", type: "", lane: "*", since: Date.now(), ended: false, read: null, done: null };
  // A truncated or malformed body is skipped, as in pollForCommands.
  entry.read = res.json().catch(() => null).then((msg) => {
    if (!msg?.id || !msg.type) return null;
    entry.id = String(msg.id);
    entry.type = msg.type;
    entry.lane = typeof msg.lane === "string" && msg.lane ? msg.lane : "*";
    msg.payload = { ...msg.payload, _turn: ++_commandTurn };
    return msg;
  });
  entry.done = entry.read.then(async (msg) => {
    if (!msg) return;
    _beatWhileRunning(bridgeUrl);
    const guard = _wedgedCommandGuard(msg, bridgeUrl);
    try {
      await Promise.race([
        executeAndReply(msg, bridgeUrl, (type, payload) => _runInTurn(entry, ahead, type, payload)),
        guard,
      ]);
    } finally {
      guard.cancel();
    }
  }).catch(() => {}).finally(() => {
    entry.ended = true;
    _running.delete(entry);
  });
  _running.add(entry);
  return entry;
}

// One beat for all of them. It names them, so the host waits longer only for what still runs.
function _beatWhileRunning(bridgeUrl) {
  if (_runningBeat) return;
  _runningBeat = setInterval(() => {
    const running = [..._running].map((entry) => entry.id).filter(Boolean);
    if (!running.length) {
      clearInterval(_runningBeat);
      _runningBeat = null;
      return;
    }
    _bridgeFetch(`${bridgeUrl}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ running }),
    }).catch(() => {});
  }, 5000);
}

// How long a command waits for the ones before it. A page with an open dialog can hold its command
// for minutes, and whoever waits behind it is better off with an answer while it is still certain
// that nothing ran.
const _TURN_WAIT_MS = 10000;
// The same for the close of a page whose agent is gone: what has just begun there may end, and nobody waits for the rest.
const _LAST_TURN_WAIT_MS = 1000;
// These two are how a stuck command is ended, so they stop waiting and go ahead.
const _ENDS_A_STUCK_COMMAND = new Set(["close_tab", "reload_extension"]);

async function _runInTurn(entry, ahead, type, payload) {
  // A person asked to see the tab, perhaps because the command in it takes so long.
  if (type === "show_tab") return _inItsPage(type, payload);
  const until = Date.now() + (payload.agentGone === true ? _LAST_TURN_WAIT_MS : _TURN_WAIT_MS);
  const follow = async (before) => {
    const free = Promise.all(before.map((other) => other.done)).then(() => true);
    if (await Promise.race([free, sleep(Math.max(0, until - Date.now()))])) return;
    if (_ENDS_A_STUCK_COMMAND.has(type)) return;
    const holder = before.find((other) => !other.ended);
    if (!holder) return;
    throw new Error(`Not run: this command comes after "${holder.type}", which has not finished in ` +
      `${Math.round((Date.now() - holder.since) / 1000)}s. A dialog may be open in that page. Nothing was done, so ` +
      "repeating this is safe; safari_close_tab closes that tab.");
  };

  const { lane } = entry;
  await follow(ahead.filter((other) => !other.ended && (lane === "*" || other.lane === "*" || other.lane === lane)));

  // Asked only now: a command before this one may have changed which tab is the session's current.
  const tabId = await _tabOfCommand(type, payload);
  if (tabId === null) return _inItsPage(type, payload);
  const line = _tabLines.get(tabId) || new Set();
  _tabLines.set(tabId, line);
  const before = [...line];
  const mine = { type, since: Date.now(), ended: false, done: null };
  let leave;
  mine.done = new Promise((resolve) => {
    leave = () => {
      mine.ended = true;
      line.delete(mine);
      if (!line.size && _tabLines.get(tabId) === line) _tabLines.delete(tabId);
      resolve();
    };
  });
  line.add(mine);
  // Also when the guard gives this command up, or a call that never settles would keep the tab.
  entry.done.then(leave);
  try {
    await follow(before);
    return await _inItsPage(type, payload);
  } finally {
    leave();
  }
}

// The tab a command will act on, or null when it takes none that exists already.
async function _tabOfCommand(type, payload) {
  if (type === "new_tab" || type === "list_tabs" || type === "reload_extension") return null;
  await _hydrateOwnedTabs();
  const token = _receiptTokenFromPayload(payload);
  return (token
    ? _recordOf(token)?.tabId
    : _sessionTabCache.get(payload.sessionId || _DEFAULT_SESSION)?.tabId) ?? null;
}

// ========== SHARED: Execute command and send response ==========

async function executeAndReply(msg, bridgeUrl = HTTP_URL, run = _inItsPage) {
  if (!msg || !msg.id || !msg.type) return;

  const letGo = _holdAwake();
  _watchTabs();
  // Who acts, for the pointer on the page. It is not part of what the tool asked for.
  if (typeof msg.agent === "string" && msg.payload) msg.payload._agent = msg.agent.slice(0, 24);
  if (typeof msg.job === "string" && msg.payload) msg.payload._job = msg.job;
  _keptOut = Array.isArray(msg.payload?.keptOut) ? msg.payload.keptOut : [];

  let response;
  try {
    // Loading new code touches no page.
    if (msg.type !== "reload_extension") await _requireSites(msg.type);
    const result = await run(msg.type, msg.payload || {});
    response = { type: "response", id: msg.id, result, error: null };
  } catch (err) {
    response = { type: "response", id: msg.id, result: null, error: err?.message || String(err) };
  }

  try {
    const resultAck = await _bridgeFetch(`${bridgeUrl}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(response),
      signal: AbortSignal.timeout(5000),
    });
    if (!resultAck.ok) {
      throw new Error(`Result rejected with status ${resultAck.status}`);
    }
    // Reload only after the host acknowledges the result. For reload_extension that
    // acknowledgement proves the one-use successor lease was armed first.
    if (msg.type === "reload_extension" && !response.error) {
      // Stop the poll loop before yielding to the reload timer. Otherwise this worker
      // can fetch one more non-idempotent command during the short handoff window and
      // runtime.reload() would terminate it without a result.
      _bridgeWorkerRetiring = true;
      _retiringSince = Date.now();
      _pollLoopGeneration += 1;
      isConnected = false;
      // Beside other commands a poll is open right now, and could still be handed one.
      if (pollAbort) { try { pollAbort.abort(); } catch {} pollAbort = null; }
      _stopHeartbeat();
      setTimeout(() => {
        try {
          browser.runtime.reload();
        } catch (_) {
          try {
            chrome.runtime.reload();
          } catch (_) {
            // Both reload APIs failed synchronously. This is the only path where the
            // old worker may leave retirement and reconnect; a successful call must
            // never poll during its 50ms handoff window.
            _bridgeWorkerRetiring = false;
            connect();
          }
        }
      }, 50);
    }
  } catch (err) {
    console.warn("Safari MCP Bridge: failed to send result to server:", err.message);
  } finally {
    letGo();
  }
}

// ========== COMMAND HANDLERS ==========

// Numbers the commands in the order they came, so that a slow one which ends after a later one
// does not take the session back to its own tab (_setSessionTab).
let _commandTurn = 0;

async function handleCommand(type, payload) {
  payload._turn ??= ++_commandTurn;
  const sessionId = payload.sessionId || _DEFAULT_SESSION;
  // Worker maintenance is deliberately tab-independent. In particular, a stale
  // active-tab receipt or an unrelated Safari window must never make the one command
  // that can load newly installed code impossible to run.
  if (type === "reload_extension") {
    const reloadHandoff = String(payload.reloadHandoff || "");
    if (!/^[A-Za-z0-9_-]{24,}$/.test(reloadHandoff)) {
      throw new Error("Reload handoff authority is unavailable");
    }
    // Checkpoint every already-authorized tab before the worker disappears. This does
    // not grant ownership and does not move receiptOrigin across redirects. Without access to
    // websites no tab can be read, and what is stored stays as it is.
    if (await _sitesAllowed()) {
      await _hydrateOwnedTabs();
      await _refreshAllReceiptIdentities();
    }
    await _ask(() => browser.storage.local.set({
      [_BRIDGE_RELOAD_HANDOFF_KEY]: { token: reloadHandoff, issuedAt: Date.now() },
    }));
    return { reloaded: true, version: browser.runtime.getManifest().version };
  }
  // Receipt-based targeting depends on durable ownership state, so hydrate it
  // before resolving the tab (not only before consulting the write guard).
  await _hydrateOwnedTabs();
  const suppliedReceipt = (type === "new_tab" || type === "list_tabs")
    ? ""
    : _receiptTokenFromPayload(payload);
  // getReceipt, close_tab and show_tab use a receipt only to find its tab; none runs anything in the
  // page. close_tab was held to the receipt's origin, so a tab a redirect or login bounce had
  // moved could be closed only after a getReceipt rotation, and a page with no http(s) origin
  // never gets one: the tab stayed open with nothing able to close it (geo-audit, 6.10.26).
  // The pointer is drawn for the person, whom "sign in" often leads to another site.
  const allowReceiptOriginChange = ["get_tab_receipt", "close_tab", "show_tab", "pointer"].includes(type);
  let receiptResolved = false;
  let targetTab;
  if (type === "new_tab") {
    // It makes its own tab. Looking for one first asked Safari about every tab of the session, and once a
    // profile had several windows the search failed and stopped the very command that helps then.
    targetTab = { id: null, windowId: null, url: "" };
  } else if (suppliedReceipt) {
    // Throws a refusal naming the failed check; it never returns without a tab.
    targetTab = await _resolveReceiptTab(suppliedReceipt, {
      allowOriginChange: allowReceiptOriginChange,
    });
    receiptResolved = true;
    payload._receiptTabId = targetTab.id;
    // A valid receipt names one concrete tab. It may move a stateless session into
    // that tab's extension-owned window, but never into an arbitrary window by URL.
    _adoptWindowForSession(sessionId, targetTab.windowId);
  } else {
    targetTab = type === "get_tab_receipt"
      ? await _getReceiptTargetTab(sessionId)
      : await getTargetTab(null, sessionId);
  }
  const tabId = targetTab.id;
  payload._tabId = tabId; // for _inItsPage

  // getReceipt is a capability rotation, not an ownership bootstrap. A verified old
  // receipt may follow its tab across an origin-changing redirect; without one, the
  // caller must already own the concrete target tab in this exact MCP session.
  if (type === "get_tab_receipt" && !_hasTabReceiptAuthority(sessionId, tabId, receiptResolved)) {
    throw new Error("Tab safety: getReceipt requires an existing receipt or a tab already owned by this MCP session");
  }

  // Safety: never operate on tabs outside this session's profile window. Checked against
  // the session's own window — with one shared id, a session working in a second window
  // of the same profile was told its tab was "a different profile".
  const sessionWindow = _windowForSession(sessionId);
  if (tabId !== null && sessionWindow && targetTab.windowId !== sessionWindow) {
    throw new Error("Tab belongs to a different profile \u2014 refusing to operate on personal tabs");
  }

  // ========== TAB OWNERSHIP GUARD ==========
  // Block write operations on tabs not opened by this session.
  // new_tab is always allowed (it creates owned tabs). Read-only ops are allowed on any tab.
  // switch_tab validates its index-selected destination inside its own handler.
  // Guarding the generic pre-resolved tab here can reject the user's harmless active
  // tab after a service-worker wake, before we ever inspect the intended destination.
  if (type !== "new_tab" && type !== "switch_tab" && !_readOnlyCommands.has(type) && !_isTabOwnedBySession(sessionId, tabId)) {
    if (receiptResolved) {
      // getReceipt may use an old origin-bound token only as a locator, then rotate it
      // explicitly. switch/close verify their concrete index/target inside the helper. show_tab
      // changes nothing in the tab, so it gives no right to it either.
      if (type !== "get_tab_receipt" && type !== "close_tab" && type !== "show_tab") {
        await _addOwnedTab(sessionId, tabId);
      }
    } else {
      // A cold or brand-new session has no authority to mutate the user's active tab.
      // Stateless callers can present a receipt; otherwise they must create a tab first.
      throw new Error(`\u26a0\ufe0f Tab safety: refusing "${type}" on tab ${tabId} (${_safeTabUrl(targetTab.url)}) \u2014 not opened by this MCP session. Use safari_new_tab first or provide its receipt.`);
    }
  }
  if (type !== "list_tabs" && type !== "switch_tab" && _isHome(targetTab)) {
    throw new Error(`${type} did not start: this session has no tab yet, and the window shows no website. Use safari_new_tab first.`);
  }
  if (_hasPage(targetTab)) _hadPage.add(targetTab.id);
  if (tabId !== null && !_NEEDS_NO_PAGE.has(type)) {
    if (!targetTab.url) throw new Error(_NO_PAGE_YET);
    // A reload may bring the page after all, and a picture shows what is there.
    if (type !== "reload" && type !== "screenshot" && _isKnownAsSafarisOwn(targetTab)) throw new Error(_NO_PAGE_YET);
  }

  await _pointTo(type, payload, targetTab);

  switch (type) {
    // --- What the agent's pointer on the page shows ---
    case "pointer": {
      return await _setPointerState(payload, targetTab);
    }

    // --- Navigation ---
    case "navigate": {
      const more = await _sendTab(targetTab, payload);
      const updated = await _ask(() => browser.tabs.get(tabId));
      // Update this session's cache with new URL so subsequent commands target this tab
      _setSessionTab(sessionId, updated.id, updated.url, payload._turn);
      return { title: updated.title, url: updated.url, ...more };
    }

    case "go_back":
    case "go_forward": {
      let came;
      // A frame that went on by itself, such as an advertisement, has steps of its own in this history, and with each of
      // them the page stays the same. One that gives no answer may still be on its way, and is not sent once more.
      for (let steps = 1; steps <= 4; steps += 1) {
        const since = Date.now();
        await _stepInHistory(tabId, type);
        _setSessionTab(sessionId, tabId, "", payload._turn);
        came = await _pageArrives(tabId, { from: targetTab, since, timeout: _LINK_WAIT_MS });
        if (!came.nothing || !_hasPage(came.tab) || !await _look(tabId)) break;
      }
      const updated = await _ask(() => browser.tabs.get(tabId));
      _setSessionTab(sessionId, updated.id, updated.url, payload._turn);
      const more = !came.nothing ? came.more
        : { note: updated.url ? `The tab still shows the same page: there may be none ${type === "go_back" ? "before" : "after"} it in this tab.`
          : "The tab is empty now: it had no page before that one. safari_go_forward brings the page back." };
      return { title: updated.title, url: updated.url, ...more };
    }

    case "reload": {
      const since = Date.now();
      await browser.tabs.reload(tabId, { bypassCache: payload.hard || false });
      const came = await _pageArrives(tabId, { from: targetTab, since, to: targetTab.url });
      const updated = await _ask(() => browser.tabs.get(tabId));
      return { title: updated.title, url: updated.url, ...(came.nothing ? _GAVE_NO_PAGE : came.more) };
    }

    // --- Page Info ---
    case "get_url": {
      return targetTab.url;
    }

    case "get_tab_receipt": {
      // Rotate entirely in the extension worker. The old token can locate this exact
      // tab after a redirect, but it cannot authorize any page mutation on the new
      // origin. No MAIN-world injection and no page URL/history/hash mutation occurs.
      const liveTab = await _ask(() => browser.tabs.get(tabId));
      // A tab that has no page yet stays the one of the site it was sent to.
      const waits = liveTab.url ? "" : _receiptByToken.get(_tokenByTabId.get(tabId))?.receiptOrigin;
      const origin = waits || _receiptOrigin(liveTab.url);
      if (!origin) {
        throw new Error("Cannot issue a receipt for this tab URL");
      }
      const receipt = await _issueTabReceipt(liveTab, {
        receiptOrigin: origin,
        identityUrl: liveTab.url,
      });
      await _addOwnedTab(sessionId, tabId);
      _adoptWindowForSession(sessionId, liveTab.windowId);
      _setSessionTab(sessionId, tabId, liveTab.url, payload._turn);
      return {
        index: liveTab.index + 1,
        safeUrl: _safeTabUrl(liveTab.url),
        receipt,
      };
    }

    // Which WINDOW holds this session's tab, and where is the tab inside it. The
    // AppleScript side picks "the first window whose name starts with the profile" —
    // but a profile can hold several windows (measured: four "אוטומציות" at once), so
    // native clicks computed coordinates against one window and delivered the event
    // to another. The extension is the only party that actually knows the tab.
    case "get_tab_locus": {
      let tabsInWindow = [];
      try { tabsInWindow = await _ask(() => browser.tabs.query({ windowId: targetTab.windowId })); } catch {}
      const activeInWindow = tabsInWindow.find(t => t.active);
      // The window's on-screen origin, read from the page itself. This is what makes the
      // native click robust: matching a Safari window by URL/title/index is fragile (an
      // SPA rewrites its URL, parallel sessions change the tab count), but screenX/screenY
      // + outer/inner give the exact pixel box, so the click needs no window-id mapping
      // at all. Only meaningful for the active tab (a background tab has no live window).
      let screenGeom = null;
      try {
        const r = await _withInjectionDeadline(browser.scripting.executeScript({
          target: { tabId: targetTab.id }, world: "MAIN",
          func: () => ({
            sx: window.screenX, sy: window.screenY,
            ow: window.outerWidth, oh: window.outerHeight,
            iw: window.innerWidth, ih: window.innerHeight,
            dpr: window.devicePixelRatio,
          }),
        }));
        if (r && r[0] && r[0].result) screenGeom = r[0].result;
      } catch {}
      // A picture of the window and real input know no frames, so a page that shows a listed site inside itself says so.
      const inside = _keptOut.length ? await _shownInside(targetTab.id) : undefined;
      return {
        ...(inside === undefined ? {} : { inside }),
        tabId: targetTab.id,
        windowId: targetTab.windowId,
        index: targetTab.index + 1,           // AppleScript tab indices are 1-based
        url: targetTab.url || "",
        title: targetTab.title || "",
        active: !!targetTab.active,
        activeTabTitle: (activeInWindow && activeInWindow.title) || "",
        windowTabCount: tabsInWindow.length,
        screenGeom,
      };
    }

    // Puts the MCP session's identity marker on its tab. The server's AppleScript side knows tabs
    // only by their position in a window, so it acts only on the tab that carries the session's
    // marker, and a tab this extension opened or picked gets it here, where the tab is known by
    // its id. Like any write, it reaches only a tab this session owns or a receipt names (the
    // ownership guard above), never merely the tab in front. A fixed function, unlike evaluate,
    // so no page CSP can refuse it.
    case "mark_tab": {
      const marker = String(payload.marker || "");
      if (!tabId || !/^MCP_[A-Za-z0-9_]+$/.test(marker)) throw new Error("mark_tab requires a tab and an MCP_ marker");
      return await execInTab((m) => {
        window.name = m;
        window.__mcpTabMarker = m;
        return window.name === m;
      }, [marker], tabId);
    }

    case "get_title": {
      return targetTab.title;
    }

    case "read_page": {
      if (!payload.selector) return await _textOf(tabId, payload.maxLength);
      const frameResult = await execInAllFrames((sel, maxLen) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        if (el.value === undefined || el.value === "") return (el.innerText || el.textContent || "").substring(0, maxLen);
        // A password, one-time-code or card field: say it is filled, never what it holds
        // (sensitive-fields.js is the definition; Safari runs this function on its own).
        const secret = (el) => (el.tagName === "INPUT" && el.type === "password") || /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S*)(?:\s|$)/i.test(el.getAttribute("autocomplete") || "");
        return secret(el) ? `[redacted ${String(el.value).length} chars]` : el.value.substring(0, maxLen);
      }, [payload.selector, payload.maxLength || 50000], tabId);
      return frameResult !== null && frameResult !== undefined
        ? frameResult
        : "Element not found: " + payload.selector;
    }

    case "get_source": {
      return await execInTab((maxLen) => {
        // Without the agent's own pointer (presence.js), which is not part of the page.
        const own = /<safari-mcp-pointer[^>]*><\/safari-mcp-pointer>/g;
        return document.documentElement.outerHTML.replace(own, "").substring(0, maxLen);
      }, [payload.maxLength || 200000], tabId);
    }

    // The file that the tab shows, in parts: the server reads the text of a PDF in it (pdf-text.js there).
    case "read_file": {
      return await execInTabIsolated(_fileOfPage, [payload.url, payload.from || 0, 4e6, 30e6], tabId);
    }

    // --- JavaScript Execution — see _evaluateOnce and _evalRunner ---
    case "list_frames": {
      return await listFrames(tabId);
    }

    case "evaluate": {
      const evalTabId = tabId || (await getActiveTab()).id;
      const inFrame = payload.frame !== undefined && payload.frame !== null && payload.frame !== "";
      // Beside the page: the same document, cookies and storage, none of the page's own variables,
      // and the page neither sees the script nor can change what it finds.
      if (payload.world === "isolated") {
        const answer = await _evaluateIn("ISOLATED", evalTabId, inFrame ? await resolveFrameId(evalTabId, payload.frame) : 0, payload.script);
        return answer.refused ? _SCRIPTS_REFUSED : answer.value;
      }
      // A frame selector short-circuits the page-level path: that one targets the main
      // frame, which is exactly what makes an embedded app unreachable.
      if (inFrame) {
        const _fid = await resolveFrameId(evalTabId, payload.frame);
        return await evaluateInFrame(evalTabId, _fid, payload.script);
      }
      const evaluate = payload.readOnly === true ? _evaluateReading : _evaluateOnce;
      return await _saysIfNotBegun(evalTabId, (...run) => evaluate(evalTabId, targetTab?.url, payload.script, ...run));
    }

    // --- Screenshot ---
    case "screenshot": {
      // Strategy: try captureVisibleTab WITHOUT focusing the window first.
      // If it fails, fall back to AppleScript screencapture -l (which also doesn't steal focus).
      // NEVER use browser.windows.update({ focused: true }) — it steals user's keyboard/mouse.
      return _withTabSelected(tabId, async (windowId) => {
        // Use JPEG with quality 50 to reduce size (~600KB PNG → ~60KB JPEG)
        try {
          const dataUrl = await _captureTab(windowId, {
            format: "jpeg",
            quality: 50,
          });
          return dataUrl.split(",")[1];
        } catch (_) {
          // Permission lost or window not visible — signal MCP to use AppleScript fallback
          // AppleScript uses screencapture -l<windowId> which captures without stealing focus
          return "__SCREENSHOT_PERMISSION_DENIED__";
        }
      });
    }

    case "screenshot_element": {
      // A profile session refuses the AppleScript crop, so crop here: capture the tab as
      // "screenshot" does and cut out the element, measured while the tab is selected.
      let box = null;
      const dataUrl = await _withTabSelected(tabId, async (windowId) => {
        box = await execInTab(async (selector) => {
          const el = (window.__mcpDeepQuery || document.querySelector.bind(document))(selector);
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
          await new Promise((resolve) => setTimeout(resolve, 100));
          const r = el.getBoundingClientRect();
          let left = r.left, top = r.top;
          // A same-origin iframe match is measured in its frame's viewport: add the frame's
          // position and border to get the page viewport the capture shows.
          for (let view = el.ownerDocument.defaultView; view.frameElement; view = view.parent) {
            const frame = view.frameElement.getBoundingClientRect();
            left += frame.left + view.frameElement.clientLeft;
            top += frame.top + view.frameElement.clientTop;
          }
          return { left, top, width: r.width, height: r.height, viewportWidth: window.innerWidth };
        }, [payload.selector], tabId);
        if (!box) return null;
        return _captureTab(windowId, { format: "png" }).catch(() => null);
      });
      if (!box) return "Element not found: " + payload.selector;
      // Same signal as "screenshot": outside a profile the AppleScript crop can still try.
      if (!dataUrl) return "__SCREENSHOT_PERMISSION_DENIED__";
      return (await _cropCapture(dataUrl, box)) || "Element has no visible area: " + payload.selector;
    }

    // --- Click & Input ---
    case "click": {
      const since = Date.now();
      const { selector, text, x, y, ref } = payload;
      const { result } = await _byHand(tabId, "click", { selector, text, x, y, ref });
      if (!result.startsWith("__MCP_NAVIGATE__:")) return result;
      const [to, ...words] = result.substring("__MCP_NAVIGATE__:".length).split("\n");
      payload._clicked = words.join("\n"); // for click_and_read, which says what it clicked
      return await _followed(targetTab, { to, since }, payload);
    }

    // --- One-shot popup capture for OAuth buttons inside exact child frames ---
    case "click_open_popup": {
      const selector = typeof payload.selector === "string" && payload.selector ? payload.selector : "";
      const ref = typeof payload.ref === "string" && payload.ref ? payload.ref : "";
      if ((selector ? 1 : 0) + (ref ? 1 : 0) !== 1) {
        throw new Error("clickAndOpenPopup requires exactly one of selector or ref");
      }

      const captured = await execInExactMatchingFrameMainOnce(
        _popupClickFrameAction,
        [selector, ref, "probe"],
        _popupClickFrameAction,
        [selector, ref, "capture"],
        tabId
      );
      if (!captured) throw new Error("Element not found for clickAndOpenPopup");
      if (!captured.ok) {
        if (captured.code === "captcha_refused") {
          throw new Error("Safety: clickAndOpenPopup refuses CAPTCHA or challenge targets");
        }
        if (captured.code === "no_popup") {
          throw new Error("No HTTP(S) popup URL was captured; the one-shot click was not retried");
        }
        if (captured.code === "non_http_popup") {
          throw new Error("Captured popup URL must use HTTP(S)");
        }
        throw new Error("One-shot popup click did not produce a safe popup URL");
      }

      // captured.popupUrl is intentionally never logged or returned. Only the newly
      // created tab's origin+path and opaque ownership receipt leave this worker.
      return await _openPopupTabForSession(sessionId, targetTab, captured.popupUrl, payload._turn);
    }

    // --- Click + Read (combo — saves 1 full MCP round-trip) ---
    // Reuses the click handler's logic (no code duplication)
    case "click_and_read": {
      const since = Date.now();
      const clicked = String(await handleCommand("click", payload));
      // Nothing was clicked. The text of the page would read as if it had been.
      if (/^(?:Element (?:not found|not visible|is DISABLED)|No click target|Content click failed|rel=dialog click failed)/.test(clicked)) return clicked;

      // What the reader has to know of the click itself: its page is not complete, there was none, or nobody could confirm it.
      const [said, ofItsPage] = clicked.split("\n");
      const followed = said.startsWith("Navigated to: ");
      const stayed = said.startsWith("Clicked the link to ");
      const notes = [followed ? ofItsPage : stayed || said.startsWith("Scheduled ") ? clicked : ""];
      if (payload.wait) await sleep(payload.wait); // the caller asked for it
      // A link has been waited for already. Anything else may send the tab on as well, by a form or a script.
      let late = false;
      if (!followed && !stayed && await _loadBegan(targetTab, since, payload.wait ? 0 : 150)) {
        const came = await _pageArrives(tabId, { from: targetTab, since, timeout: payload.timeout || payload.wait || 10000 }).catch((error) => {
          if (!/^NO_ANSWER_YET/.test(error.message)) throw error;
          late = true;
          return { more: { note: "The click sent the tab on, and the next page has not come yet: this is still the page from before." } };
        });
        notes.push(came.more?.note);
      }
      const what = payload._clicked || /^Clicked(?: \([a-z ]+\))?: ([^]+)/.exec(clicked)?.[1];
      const note = notes.filter(Boolean).join(" ");
      return await _textOf(tabId, payload.maxLength, { ...(what && { clicked: what }), ...(note && { note }), ...(late && { late }) });
    }

    case "fill": {
      const { selector, ref, value } = payload;
      const answer = await _byHand(tabId, "fill", { selector, ref, value });
      // It chooses from a list in one way for every tool, and it writes into an editor in more than one step.
      if (answer.list) return await chooseInTab(tabId, selector, value);
      if (answer.editor) return await fillEditorInTab(tabId, selector, value) || await execInTab(_fillMedium, [selector, value], tabId);
      return answer.result === "Element not found" ? "Element not found: " + selector : answer.result;
    }

    case "type_text": {
      const { text, selector } = payload;
      let result = await execInTab(_typeText, [text, selector], tabId);
      // Not here, or the caret is in a frame: the frame that has it types.
      if (!result || /^(?:Typed 0 chars|Element not found|__MCP_FOCUS_IN_FRAME__)/.test(result)) {
        const inFrame = await execInFirstMatchingFrameMutating(_typeText, [text, selector, true], _typeText, [text, selector], tabId);
        if (!inFrame && result === "__MCP_FOCUS_IN_FRAME__") return "Typed 0 chars: the focused field is inside a frame the extension could not reach";
        result = inFrame || result;
        if (text && result === "Typed 0 chars") return "Typed 0 chars: nothing on the page has the caret. Name the field, by its ref or a selector";
      }
      return result === "__MCP_EDITOR__" ? await fillEditorInTab(tabId, selector, text, "add") : result;
    }

    case "extract_links": {
      // Same shape as safari.js extractLinks (the AppleScript path), read in the receipt's tab.
      return await execInTab((limit, filter) => {
        const needle = filter ? String(filter) : "";
        const links = Array.from(document.querySelectorAll("a[href]"))
          .filter((a) => !needle || a.href.includes(needle) || a.textContent.includes(needle))
          .slice(0, Number(limit) > 0 ? Number(limit) : 100)
          .map((a) => ({
            href: a.href, text: a.textContent.trim().substring(0, 100),
            rel: a.rel || "", target: a.target || "",
            isExternal: a.hostname !== location.hostname,
            isNofollow: String(a.rel || "").includes("nofollow"),
          }));
        return JSON.stringify(links);
      }, [payload.limit, payload.filter], tabId);
    }

    case "press_key": {
      const { key, modifiers } = payload;
      let result = await execInTab(_pressKey, [key, modifiers], tabId);
      if (result === "__MCP_FOCUS_IN_FRAME__") {
        result = await execInFirstMatchingFrameMutating(_pressKey, [key, modifiers, true], _pressKey, [key, modifiers], tabId)
          // Nothing in there takes keys. The page around it may still wait for one: Escape closes the box that a film is in.
          || await execInTab(_pressKey, [key, modifiers, "around"], tabId);
      }
      // A key that scrolls the page says how far.
      const scroll = typeof result === "string" && result.split("__MCP_SCROLL__")[1];
      if (!scroll) return result;
      const went = String(await execInTab(mcpHand, [{ do: "scroll", ...JSON.parse(scroll) }], tabId) || "scrolled");
      return "Pressed: " + key + " (" + went[0].toLowerCase() + went.slice(1) + ")";
    }

    // --- Tab Management ---
    case "list_tabs": {
      return await _listTabsForSession(sessionId);
    }

    case "new_tab": {
      // Create a blank tab first so Safari returns an ownership receipt immediately.
      // On authenticated/slow apps, browser.tabs.create({url}) can wait for navigation
      // long enough to exceed the bridge timeout even though the tab was created. That
      // strands an unowned tab and makes the caller believe creation failed.
      return await _newTabForSession(sessionId, payload);
    }

    case "close_tab": {
      // ── Guard: never remove a window's LAST tab — doing so closes the window
      // (quitting Safari if it's the only one, or making a profile-targeted
      // window vanish). Per-window, not global, so other-profile windows don't
      // mask it. If the target window is down to one tab, blank it instead.
      // Mirrors safari.js closeTab().
      return await _closeTabForSession(sessionId, targetTab, payload);
    }

    case "switch_tab": {
      return await _switchTabForSession(sessionId, targetTab, payload);
    }

    // The one command that may take the person's focus: they pressed a button that says so.
    // In turn with the captures, which put the selection back the way they found it.
    case "show_tab": {
      return await _withView(async () => {
        const { state } = await _ask(() => browser.windows.get(targetTab.windowId));
        await browser.tabs.update(tabId, { active: true });
        await browser.windows.update(targetTab.windowId, { focused: true, ...(state === "minimized" ? { state: "normal" } : {}) });
        return { shown: true };
      });
    }

    // --- Scroll ---
    case "scroll": {
      const amount = Number(payload.amount) || 500;
      return await execInTab(mcpHand, [{ do: "scroll", by: payload.direction === "up" ? -amount : amount }], tabId);
    }

    // --- Wait ---
    case "wait_for": {
      const timeout = payload.timeout || 10000;
      const deadline = payload._until ??= Date.now() + timeout;
      let refusals = 0;
      let refused = null; // what the last look heard, when there was no page that it could go into
      let silentSince = 0;
      // Looks at least once, and once more when the time is up, and never sleeps past it.
      for (;;) {
        const asked = Date.now();
        const found = await _withInjectionDeadline(execInAllFrames((selector, text) => {
          const dq = window.__mcpDeepQuery || document.querySelector.bind(document);
          if (selector && dq(selector)) return "Found: " + selector;
          const bodyText = document.body?.innerText || document.body?.textContent || "";
          if (text && bodyText.includes(text)) return "Found text: " + text;
          return null;
        }, [payload.selector, payload.text], tabId), Math.max(1000, deadline - asked)).then((answer) => {
          silentSince = 0;
          refused = null;
          return answer;
        }, (error) => {
          // A page at work on something says nothing for a while. It is asked again as long as there is time.
          if (/stalled/.test(error.message)) {
            silentSince ||= asked;
            return null;
          }
          // The next page is just coming in, or there is none that a script may go into (_untilItMayRun).
          if (!_REFUSED.test(error.message) || ++refusals > 3) throw error;
          refused = error;
          return null;
        });
        if (found) return found;
        const left = deadline - Date.now();
        if (left <= 0) break;
        await sleep(Math.min(200, left));
      }
      if (refused) throw refused;
      return "TIMEOUT after " + timeout + "ms waiting for " + (payload.selector ? "selector: " + payload.selector : "text: " + payload.text) +
        (silentSince ? `. The page has given no answer for ${Math.round((Date.now() - silentSince) / 1000)} s, so it may be there: ` +
          "the page is busy, or a dialog of its own is open. Wait once more, or close the tab with safari_close_tab" : "");
    }

    // --- Hover ---
    case "hover": return await _gesture("hover", payload, tabId);

    // --- Navigate + Read (combo — saves 2 round-trips) ---
    case "navigate_and_read": {
      const more = await _sendTab(targetTab, payload);
      return await _textOf(tabId, payload.maxLength, more);
    }

    // --- Snapshot (accessibility tree with ref IDs) ---
    case "snapshot": {
      const result = await execTextAcrossFrames((rootSelector, snapshotGen) => {
        // Which ref belongs to which element (snapshot-refs.js is the definition, and says why;
        // Safari runs this function on its own).
        function openRefBook(first, frame) {
          const MARK = "data-mcp-ref";
          let book = window.__mcpRefBook;
          if (!book || book.page !== document) {
            /* Of each element: its ref, and what it was called and where it stood when a snapshot last showed it. */
            const entries = new WeakMap();
            let start = first + "_" + frame;
            let given = 0;
            let look = null;
            /* A snapshot that Safari ran in another world of this page may have opened a book there with the same number. */
            if (!document.dispatchEvent(new InputEvent("__mcp_ref", { data: start + "1", cancelable: true }))) {
              start += Math.random().toString(36).slice(2, 9) + "_";
            }

            const LONGEST = 400;
            const LINE = 'tr, li, article, [role="row"], [role="listitem"], [role="article"]';
            const wordsOf = (text) => text.match(/\p{L}[\p{L}\p{M}\p{N}]*|\p{N}(?:[\p{N}.,:]*\p{N})?/gu) || [];
            /* What stays when a clock, a counter or "3 minutes ago" goes on: the words, and a number like 1042. */
            const lastingOf = (text) => wordsOf(text).filter((word) => /^(?:\p{L}|\p{N}{4,}$)/u.test(word)).join(" ");
            const roleOf = (el) => el.getAttribute("role") || "";
            const isButton = (el) => el.localName === "button" || /^(?:button|switch|checkbox|radio)$/.test(roleOf(el)) ||
              (el.localName === "input" && /^(?:submit|button|reset|image)$/.test(el.type));
            const isField = (el) => !isButton(el) && (/^(?:input|select|textarea)$/.test(el.localName) ||
              /^(?:textbox|searchbox|combobox|spinbutton|slider)$/.test(roleOf(el)) ||
              /^(?:|true|plaintext-only)$/.test(el.getAttribute("contenteditable") ?? "false"));
            /* Whether two parts of the page are built the same: then they can be rows of one list. */
            const isLike = (one, other) => {
              if (one.localName !== other.localName) return false;
              const [mine, its] = [one, other].map((el) => (el.getAttribute("class") || "").split(/\s+/).filter(Boolean));
              if (!mine.length || !its.length || mine.some((name) => its.includes(name))) return true;
              /* Not `children`: a form that asks for the number of children has its field there. */
              let [a, b] = [one.firstElementChild, other.firstElementChild];
              while (a && b && a.localName === b.localName) [a, b] = [a.nextElementSibling, b.nextElementSibling];
              return !a && !b;
            };

            /* Reads what the page says in and around its controls. It goes by the document alone, never by
               a style or a size: that is quick, and a look at one part of the page reads the same. */
            const readPage = () => {
              const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
              const texts = [new Map(), new Map(), new Map()];
              const [labels, labelled, kinds, lists] = [new Map(), new Map(), new Map(), new Map()];
              const once = (map, key, make) => map.has(key) ? map.get(key) : map.set(key, make()).get(key);

              /* What stands in a field, or in a text of the page that one can write in. */
              const heldIn = (field) => !/^(?:input|select|textarea)$/.test(field.localName) ? field.textContent.trim().slice(0, 40)
                : /^(?:password|checkbox|radio|file)$/.test(field.type) ? "" : String(field.value || "").slice(0, 40);
              /* The words of a node. With `more` also what is on buttons, and where links and pictures lead; with 2, what is in fields too. */
              const hear = (node, more = 0) => {
                if (node.nodeType === 3) return node.data.trim();
                if (node.nodeType !== 1 || /^(?:script|style|noscript|template|svg)$/.test(node.localName)) return "";
                if (!node.hasAttributes() && !/^(?:button|input|select|textarea)$/.test(node.localName)) return textOf(node, more);
                if (isField(node)) return [node.getAttribute("aria-label"), more > 1 && heldIn(node)].filter(Boolean).join(" ");
                if (isButton(node) && !isLong(node)) return more ? labelOf(node) : "";
                const called = node.getAttribute("aria-label") || node.getAttribute("alt");
                const leads = more && (node.getAttribute("href") || node.getAttribute("src") || "").replace(/^\w+:\/\/[^/]+/, "").slice(0, 60);
                return [called, leads, textOf(node, more)].filter(Boolean).join(" ");
              };
              const textOf = (part, more = 0) => {
                let text = texts[more].get(part);
                if (text !== undefined) return text;
                const slotted = part.localName === "slot" ? part.assignedNodes() : [];
                text = "";
                for (let node = slotted[0] || (shadowOf(part) || part).firstChild, i = 0; node && text.length < LONGEST; node = slotted.length ? slotted[++i] : node.nextSibling) {
                  const heard = hear(node, more);
                  if (heard) text += text ? " " + heard : heard;
                }
                text = text.slice(0, 2 * LONGEST);
                texts[more].set(part, text);
                return text;
              };

              /* What an element is called. A field is called by its label, never by what was typed into it. */
              const labelOf = (el) => once(labels, el, () => {
                let label = el.getAttribute("aria-label");
                if (!label && isField(el)) {
                  const root = el.getRootNode();
                  /* `el.labels` goes through the whole page for each field. */
                  const byId = once(labelled, root, () => new Map([...root.querySelectorAll("label[for]")].map((one) => [one.getAttribute("for"), one])));
                  const by = (root.getElementById && root.getElementById(el.getAttribute("aria-labelledby"))) || byId.get(el.id) || el.closest("label");
                  label = (by && textOf(by)) || el.getAttribute("title") || el.getAttribute("name") || el.getAttribute("placeholder");
                } else if (!label) label = (el.localName === "input" ? el.value : textOf(el)) || el.getAttribute("title");
                return (label || "").trim();
              });
              /* Too much to be a name: a card that can be clicked as a whole. */
              const isLong = (el) => labelOf(el).length > 100;
              /* A name goes without its counters: "Comments (3)". A day, a page and a cross have none. */
              const nameOf = (el) => isLong(el) ? "" : lastingOf(labelOf(el));

              /* All elements of the kind of `el` in its document or shadow root, in the order of the page, with their names.
                 A row that can be clicked is of one kind with all that lie as deep: its class may say that it is selected. */
              const keyOf = (el, depth) => roleOf(el) ? "[" + roleOf(el) : el.localName === "input" ? "input " + el.type
                : /^(?:a|button|select|textarea|summary|details|label)$|-/.test(el.localName) ? el.localName : el.localName + " " + depth;
              const kindOf = (el) => {
                const root = el.getRootNode();
                const { byKey, depths } = once(kinds, root, () => {
                  const [byKey, depths] = [new Map(), new Map([[root, 0]])];
                  for (const one of root.querySelectorAll("*")) {
                    const depth = depths.get(one.parentNode) + 1;
                    depths.set(one, depth);
                    once(byKey, keyOf(one, depth), () => ({ all: [] })).all.push(one);
                  }
                  return { byKey, depths };
                });
                const kind = once(byKey, keyOf(el, depths.get(el)), () => ({ all: [el] }));
                if (!kind.at) {
                  kind.names = kind.all.map(nameOf);
                  kind.at = new Map(kind.all.map((one, i) => [one, i]));
                  kind.alike = new Map();
                  kind.all.forEach((one, i) => once(kind.alike, kind.names[i], () => []).push(one));
                }
                return kind;
              };

              /* What a place says: a part of the page, what stands on one side of it up to the next of `others`, or an element itself. */
              const read = ({ part, side, others }, more) => {
                if (side === "=") return isField(part) ? labelOf(part) : hear(part, 1);
                if (!side) return [part.getAttribute("aria-label") || part.getAttribute("title"), textOf(part, more)].filter(Boolean).join(" ");
                let text = "";
                for (let [node, i] = [part, 0]; i < 40 && text.length < LONGEST; i++) {
                  node = side === "<" ? node.previousSibling : node.nextSibling;
                  if (!node || others.some((other) => node.contains(other))) break;
                  text += " " + hear(node, more);
                }
                return text.trim();
              };
              /* Whether beside a part stands one that is built like it and holds `other`: then the two are rows of a list. */
              const isTwin = (part, other) => {
                if (!part.parentNode || !part.parentNode.contains(other)) return false;
                let twin = other;
                while (twin.parentNode !== part.parentNode) twin = twin.parentNode;
                return isLike(part, twin);
              };
              /* Where alike[i] stands: the rows of a list around it, from the inside out, at most two that say something. */
              const placesOf = (alike, i, whole) => {
                const el = alike[i];
                const isCard = whole && !shadowOf(el);
                const own = whole ? "" : hear(el);
                const line = el.parentElement && el.parentElement.closest(LINE);
                const neighbours = [alike[i - 1], alike[i + 1]].filter(Boolean);
                /* A list can be written without a box for each row: then the row is the words beside the part. */
                const besides = (part, others, more) => ["", "<", ">"].map((side) => ({ el, part, side, others })).filter((place) => read(place, more));
                const isBeside = (places) => places.some((place) => place.side);
                let [before, after, rows, places, silent] = [i - 1, i + 1, 0, [], []];
                for (let part = alike.length > 1 || isCard ? el : line; part && rows < 2; part = alike.length > 1 && part.parentElement) {
                  /* What holds more than that is no row. But the row of a table can hold a tick box for each day of a month. */
                  const most = part === line ? 100 : 20;
                  while (after - before < most && alike[before] && part.contains(alike[before])) before--;
                  while (after - before < most && alike[after] && part.contains(alike[after])) after++;
                  if (after - before === most) break;
                  const others = [alike[before], alike[after]].filter(Boolean);
                  const listed = others.some((other) => isTwin(part, other));
                  if (!listed && part !== line && !(isCard && part === el)) continue;
                  const bare = part === el ? !whole : read({ part, side: "" }) === own;
                  const found = !bare ? [{ el, part, side: "", others }] : listed ? besides(part, others).filter((place) => place.side) : [];
                  if (found.length) {
                    places.push(...found);
                    rows++;
                  } else if (listed) silent = besides(part, others, 2);
                }
                /* A comment within a comment stands beside nothing that is built like it. */
                for (let [part, twin] = [el, neighbours[0]]; twin && !places.length;) {
                  const [up, itsUp] = [part.parentElement, twin.parentElement];
                  if (!up || !itsUp || up === itsUp || !isLike(up, itsUp)) break;
                  if (isBeside(besides(part, neighbours))) places = besides(part, neighbours).map((place) => ({ ...place, nested: true }));
                  [part, twin] = [up, itsUp];
                }
                return places.length || isField(el) ? places : silent;
              };
              /* The places of all elements that nothing else tells apart. */
              const listOf = (alike, whole) => once(lists, alike, () => {
                const rows = new Map(alike.map((el, i) => [el, placesOf(alike, i, whole)]));
                /* Words beside a part name its row only where another part beside it has words on the same side. The number in
                   "- 1 +" names neither button, nor does the month between two arrows, or the title beside the buttons of a head. */
                const sides = new Map();
                const partsAt = ({ part, side }) => once(once(sides, part.parentNode, () => new Map()), side, () => new Set());
                for (const place of [...rows.values()].flat()) if (place.side) partsAt(place).add(place.part);
                for (const [el, places] of rows) rows.set(el, places.filter((place) => !place.side || place.nested || partsAt(place).size > 1));
                const list = [...rows.values()].flat();
                const saidBy = new Map();
                for (const place of list) {
                  place.list = list;
                  place.lasting = lastingOf(read(place));
                  const said = place.side + place.lasting;
                  saidBy.set(said, saidBy.has(said) && saidBy.get(said) !== place.part ? null : place.part);
                }
                for (const place of list) place.told = !!place.lasting && saidBy.get(place.side + place.lasting) !== null;
                /* Where the rows do not tell them apart, a number in the name may: "Room 12", the days of a month. */
                for (const [el, places] of rows) {
                  if (alike.length < 2 || whole || places.some((place) => place.told)) continue;
                  places.push({ el, part: el, side: "=", others: [], list, told: false });
                  list.push(places[places.length - 1]);
                }
                if (list.some((place) => !place.told)) for (const place of list) [place.plain, place.full] = [read(place, 1), read(place, 2)];
                return { rows, list };
              });
              /* The few words around an element, for the day a list grows there. */
              const aroundOf = (el, more) => {
                let part = el;
                for (let up = el; up && textOf(up).length <= LONGEST / 2; up = up.parentElement || up.getRootNode().host) part = up;
                return labelOf(el) + " " + textOf(part, more);
              };

              const describe = (el) => {
                const { names, at, alike } = kindOf(el);
                const name = names[at.get(el)];
                let self = el;
                let { rows, list } = listOf(alike.get(name), isLong(el));
                /* A web component keeps its button to itself. Then it is the components that are alike. */
                for (let host = el.getRootNode().host; host && !rows.get(self).some((place) => place.side !== "="); host = host.getRootNode().host) {
                  self = host;
                  ({ rows, list } = listOf(kindOf(host).all, true));
                }
                const places = rows.get(self);
                const told = places.some((place) => place.told);
                return { name, names, at: at.get(el), href: el.getAttribute("href"), places, told, around: aroundOf(el, told ? 0 : 2), list };
              };
              /* What an earlier place says now. */
              const readAgain = (place) => !place.part.contains(place.el) ? null : place.told ? lastingOf(read(place)) : read(place, 2);
              return { labelOf, nameOf, aroundOf, read, readAgain, describe };
            };

            const said = (place) => place.told ? place.lasting : place.full;
            /* Which texts and which words are said, and by whom. */
            const countSaid = (sayings) => {
              const [texts, words] = [new Map(), new Map()];
              const add = (map, key, who) => map.has(key) ? map.get(key).add(who) : map.set(key, new Set([who]));
              for (const [text, who] of sayings) {
                if (text === undefined || texts.get(text)?.has(who)) continue;
                add(texts, text, who);
                for (const word of wordsOf(text)) add(words, word, who);
              }
              return { texts, words };
            };
            /* The same without what only `self` says. */
            const without = ({ texts, words }, self) => {
              const isSaid = (map, key) => map.has(key) && (map.get(key).size > 1 || !map.get(key).has(self));
              return {
                says: (text) => isSaid(texts, text), hasWord: (word) => isSaid(words, word),
                texts: () => [...texts.keys()].filter((text) => isSaid(texts, text)),
              };
            };
            /* What the others of a list say, in the way of this place. Each place of a list asks, and there may be thousands: the
               list is read once for all of them. */
            const counted = new WeakMap();
            const othersOf = (place, list) => {
              const way = [place.side, place.told, place.el.localName].join();
              if (!counted.has(list)) counted.set(list, new Map());
              const ways = counted.get(list);
              if (!ways.has(way)) {
                const alike = list.filter((one) => one.side === place.side && one.el.localName === place.el.localName);
                ways.set(way, countSaid(alike.map((one) => [place.told ? one.lasting : one.full, one.part])));
              }
              return without(ways.get(way), place.part);
            };
            /* Whether one says what another said, or another says what it said. */
            const isSwapped = (was, now, among, theirs) => was !== now &&
              ((!!was && theirs.says(was) && !among.says(was)) || (!!now && among.says(now) && !theirs.says(now)));
            /* How much is left of the words that only this one had. */
            const leftOf = (was, now, among) => {
              const [still, words] = [new Set(wordsOf(now)), wordsOf(was)];
              const own = words.filter((word) => !among.hasWord(word));
              const telling = own.length ? own : words;
              return telling.length ? telling.filter((word) => still.has(word)).length / telling.length : 1;
            };
            /* Whether only what stands in the fields of a row has changed: the agent may have typed it there. */
            const isTyped = (place, page) => !place.told && place.side !== "=" && place.plain === page.read(place, 1);
            /* Whether a list has grown around an element that stood alone: its row has words that were not there. */
            const isKnown = (words, around) => {
              const known = new Set(wordsOf(around));
              return wordsOf(lastingOf(words) || words).every((word) => known.has(word));
            };
            const isGrown = (was, now, page, more) => now.places.some((place) => !isKnown(page.read(place, more), was.around) &&
              !was.places.some((one) => one.part === place.part && one.side === place.side));

            /* Whether a later snapshot shows the same element: it is called the same, and its row says the same. */
            const isSame = (was, now, page) => {
              if (was.name !== now.name || isGrown(was, now, page, was.told ? 0 : 2)) return false;
              const isFirst = (place) => place.part === was.places[0].part;
              const told = was.places.some((place) => isFirst(place) && place.told);
              return was.places.every((place) => {
                const again = page.readAgain(place);
                if (again === said(place)) return true;
                if (isFirst(place) || !told) return false;
                if (again === null) return true;
                /* The list that a told row stands in may change, as long as it is the same list. */
                const [among, theirs] = [othersOf(place, place.list), othersOf(place, now.list)];
                return !isSwapped(said(place), again, among, theirs) && leftOf(said(place), again, among) > 0.5;
              });
            };
            /* Whether a row is the only one: none beside it is built like it and has one of the same kind. What it says may
               change as a whole, and it is still that row: "Off" becomes "On", and "December 2026" becomes "January 2027". */
            const isAlone = ({ el, part }) => {
              for (let one = part.parentNode && part.parentNode.firstElementChild; one; one = one.nextElementSibling) {
                if (one !== part && isLike(part, one) && (one.localName === el.localName || one.querySelector(el.localName))) return false;
              }
              return true;
            };
            /* Whether an element stands for something else than it did. A word that changed is no reason: it takes
               a sign that the page filled its rows anew. */
            const hasMoved = (el, was) => {
              const page = readPage();
              const [changed, stays] = [[], []];
              for (const place of was.places) {
                const again = page.readAgain(place);
                if (again === said(place)) stays.push(place);
                else if (again !== null) changed.push([place, again]);
              }
              if (page.nameOf(el) === was.name && !changed.length && page.aroundOf(el, was.told ? 0 : 2) === was.around) return false;
              const now = page.describe(el);
              const [isSomeGone, areAllGone] = [
                (among, theirs) => among.texts().some((text) => !theirs.says(text)),
                (among, theirs) => among.texts().length > 0 && !among.texts().some((text) => theirs.says(text)),
              ];
              /* "Play" that is called "Pause" now is still that button. It is another when what stood beside it is gone too, or when it leads elsewhere.
                 And a field that only its placeholder names may show another example there. */
              const isHinted = isField(el) && page.labelOf(el) === (el.getAttribute("placeholder") || "").trim();
              const isToggle = isButton(el) || isHinted || (el.localName === "a" && was.href === now.href);
              for (const [place, again] of changed) {
                const [among, theirs] = [othersOf(place, place.list), othersOf(place, now.list)];
                if (isSwapped(said(place), again, among, theirs)) return true;
                if (isTyped(place, page)) continue;
                const left = leftOf(said(place), again, among);
                if (!left && (place.side !== "=" ? among.texts().length > 0 || !isAlone(place) : !isToggle || isSomeGone(among, theirs))) return true;
                /* Little is left, and none of the others is as it was. */
                if (place.told && left < 0.5 && areAllGone(among, theirs)) return true;
              }
              const namesOf = (one, near) => without(countSaid(one.names.map((name, i) => [name, i]).filter(([, i]) => Math.abs(i - one.at) <= near)), one.at);
              if (isSwapped(was.name, now.name, namesOf(was, Infinity), namesOf(now, Infinity))) return true;
              if (!stays.some((place) => place.told)) {
                const [among, theirs] = [namesOf(was, 3), namesOf(now, 3)];
                const left = leftOf(was.name, now.name, among);
                if (!left && (!isToggle || isSomeGone(among, theirs))) return true;
                if (left < 0.5 && areAllGone(among, theirs)) return true;
              }
              /* A list has grown around it, and one that is new there says what stood here. */
              const more = was.told ? 0 : 1;
              const known = new Set(was.places.flatMap((place) => place.list.map((one) => one.part)));
              return isGrown(was, now, page, more) && now.list.some((place) => {
                const words = known.has(place.part) || now.places.includes(place) ? "" : page.read(place, more);
                return !!words && words !== page.labelOf(place.el) && isKnown(words, was.around);
              });
            };

            const isAnother = (el, entry) => {
              try { return !!entry.places && hasMoved(el, entry); } catch { return false; }
            };

            const setMark = (el) => {
              const ref = entries.get(el)?.ref || null;
              if (el.getAttribute(MARK) === ref) return;
              if (ref) el.setAttribute(MARK, ref);
              else el.removeAttribute(MARK);
            };
            const answer = (event) => {
              const ref = (/^(?:\[data-mcp-ref=")?(\d+_[\w-]+)(?:"\])?$/.exec(event.data) || [])[1];
              if (!ref || event.defaultPrevented) return;
              /* A ref that another document gave can only be here on a copy: the mark goes. */
              if (ref.slice(0, ref.lastIndexOf("_") + 1) === start) event.preventDefault();
              const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
              const search = (root) => {
                for (const el of root.querySelectorAll("*")) {
                  const entry = entries.get(el);
                  const asked = entry && entry.ref === ref;
                  /* The number of an element that stands for something else now is never given again. */
                  if (asked && isAnother(el, entry)) entries.delete(el);
                  if (asked || el.getAttribute(MARK) === ref) setMark(el);
                  const shadow = shadowOf(el);
                  if (shadow) search(shadow);
                }
              };
              search(document);
            };
            book = window.__mcpRefBook = {
              page: document,
              open() {
                /* Each time: document.open() takes the listeners of a page away, and the same one is not added twice. */
                document.addEventListener("__mcp_ref", answer);
                document.querySelectorAll("[" + MARK + "]").forEach(setMark);
                /* What was read is for this look alone. */
                look = null;
                (async () => { await null; look = null; })();
              },
              refOf(el) {
                const was = entries.get(el);
                const entry = { ref: was && was.ref };
                /* A page may have put something else in the place of what this reads with, such as Map. Then an element keeps its ref whatever it says. */
                try {
                  look = look || readPage();
                  const now = look.describe(el);
                  if (was && was.places && !isSame(was, now, look)) entry.ref = null;
                  Object.assign(entry, now, { list: null });
                } catch { /* It has no place then, and is found by itself alone. */ }
                entry.ref = entry.ref || start + ++given;
                entries.set(el, entry);
                setMark(el);
                return entry.ref;
              },
            };
          }
          book.open();
          return book.refOf;
        }

        const getSR = window.__mcpGetShadowRoot || function(e) { return e.shadowRoot; };
        let id = 0;
        // Budgets. The server cuts a reply to maxChars (25,000 by default) and its find /
        // interactiveOnly filters read the whole tree, so the walk itself may go further than
        // one reply: 800 visited elements ended the Wikipedia article a third of the way in.
        // MAX_ELEMENTS bounds the work (each visit is a style lookup), MAX_OUTPUT_CHARS what
        // travels back, and depth counts only elements that appear in the output: GitHub
        // nests its README and file list some 30 bare <div>s deep, past the old 20 levels.
        const MAX_ELEMENTS = 6000;
        const MAX_OUTPUT_CHARS = 400000;
        const MAX_DEPTH = 40;       // levels of elements that are written out
        const MAX_RAW_DEPTH = 400;  // any element, so a pathological page cannot blow the stack
        let outputChars = 0;
        let depthCuts = 0;
        let outputCut = false;
        // Shared by both walk() and the child-frame wrapper below. Keeping this in
        // walk() made every non-empty child frame throw when its URL was escaped.
        const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        // A password, one-time-code or card field shows only that it is filled
        // (sensitive-fields.js is the definition; Safari runs this function on its own).
        const secret = (el) => (el.tagName === "INPUT" && el.type === "password") || /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S*)(?:\s|$)/i.test(el.getAttribute("autocomplete") || "");
        // Refs must be unique across child frames because click/fill later search all
        // frames for the exact data attribute.  Keep the historical top-frame format
        // and give each child document a stable per-document namespace.
        let frameNamespace = "";
        if (window !== top) {
          if (!window.__mcpFrameRefNamespace) {
            window.__mcpFrameRefNamespace = Math.random().toString(36).slice(2, 9);
          }
          frameNamespace = window.__mcpFrameRefNamespace + "_";
        }
        const refOf = openRefBook(snapshotGen, frameNamespace);

        // Is this tab on screen? Safari's own answer: the page of a tab the extension owns is told
        // that it always is (content.js).
        let onScreen = !document.hidden;
        try { onScreen = !Object.getOwnPropertyDescriptor(Document.prototype, "hidden").get.call(document); } catch (_) {}

        // Opacity 0 hides what a person would see here and now. A fade-in stands still in a tab
        // that is not on screen, and a section that appears once the page is scrolled to it keeps
        // its room until then: both are content of the page. A checkbox under a drawn box is
        // transparent and lies on top of it, so a click lands on it.
        function isTransparent(el, cs, r) {
          if (cs.opacity !== "0") return false;
          if (el.tagName === "INPUT" && /^(checkbox|radio|file)$/.test(el.type)) return false;
          if (onScreen && r.bottom > 0 && r.top < window.innerHeight) return true;
          if (el.getAnimations().some((a) => a.playState !== "finished")) return false;
          return !/^(static|relative)$/.test(cs.position) || !(r.width > 0 && r.height > 0) || !el.textContent.trim();
        }

        function isVisible(el) {
          if (!el || el.nodeType !== 1) return false;
          const cs = window.getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          if (isTransparent(el, cs, r)) return false;
          // display:contents has no box of its own (a 0x0 rect), and walk() stops at an
          // invisible node, so a whole app mounted in such a root came back empty (#187).
          // Its children decide.
          if (cs.display === "contents") return true;
          // What a closed <details> or a skipped section holds keeps its boxes in newer Safari.
          if (el.checkVisibility && !el.checkVisibility()) return false;
          if (r.width > 0 && r.height > 0) return true;
          // No size of its own, but children that float, are positioned or overflow are on the
          // page. A box that cuts its content off (a closed accordion) hides them, and an element
          // without any box is not drawn, whatever it holds.
          return el.children.length > 0 && el.getClientRects().length > 0 &&
            cs.overflowX === "visible" && cs.overflowY === "visible";
        }

        function isInteractive(el) {
          const tag = el.tagName;
          if (["A", "BUTTON", "INPUT", "TEXTAREA", "SELECT", "SUMMARY", "DETAILS", "OPTION"].includes(tag)) return true;
          const role = el.getAttribute("role");
          if (["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch", "textbox", "searchbox", "combobox", "option", "treeitem", "slider", "spinbutton"].includes(role)) return true;
          if (el.onclick || el.getAttribute("onclick")) return true;
          if (el.tabIndex >= 0 && el.tabIndex !== undefined) return true;
          if (el.isContentEditable) return true;
          // Check React onClick
          const keys = Object.keys(el);
          const pk = keys.find(k => k.startsWith("__reactProps$"));
          if (pk && el[pk] && (el[pk].onClick || el[pk].onMouseDown)) return true;
          return false;
        }

        // The state a person sees on it: ticked, open, chosen, missing, wrong. Without it a click
        // on a checkbox changed nothing in the snapshot, and the agent clicked it again.
        function stateOf(el) {
          const aria = (name) => (el.getAttribute("aria-" + name) || "").toLowerCase();
          const on = (name) => aria(name) !== "" && aria(name) !== "false";
          const ticks = el.tagName === "INPUT" && /^(checkbox|radio)$/.test(el.type);
          const ticked = ticks ? (el.indeterminate ? "mixed" : String(el.checked)) : aria("checked");
          return (ticked === "mixed" ? ' checked="mixed"' : ticked === "true" ? " checked" : "") +
            (el.tagName === "DETAILS" && el.open ? " open" : "") +
            (aria("expanded") === "true" ? " expanded" : aria("expanded") === "false" ? " collapsed" : "") +
            (on("selected") ? " selected" : "") + (on("pressed") ? " pressed" : "") + (on("current") ? " current" : "") +
            (el.required || on("required") ? " required" : "") + (el.readOnly || on("readonly") ? " readonly" : "") +
            (on("invalid") ? " invalid" : "") + (el.disabled || el.matches(":disabled") || on("disabled") ? " disabled" : "");
        }

        // The words that name a field, so that it is known without the layout around it; null for a
        // tick box inside its own label, which those words follow as it is.
        function labelOf(el) {
          const root = el.getRootNode();
          const named = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
            .map((id) => root.getElementById ? root.getElementById(id) : null).filter(Boolean);
          let words = "";
          for (const label of named.length ? named : el.labels || []) {
            const texts = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
            while (texts.nextNode()) {
              const t = texts.currentNode;
              if (!t.data.trim() || t.parentElement.closest("select, textarea, script, style")) continue;
              if (/^(checkbox|radio)$/.test(el.type) && label.contains(el) && el.compareDocumentPosition(t) & 4) return null;
              words += " " + t.data;
            }
          }
          return words.replace(/\s+/g, " ").trim().substring(0, 60);
        }

        // Same-page links ("#cite_note-12") are written as their fragment: a long article
        // repeats its own path on hundreds of footnote links.
        const pagePathAndQuery = location.pathname + location.search;
        // Tags written out even with no attributes of their own; any other bare tag is
        // replaced by its content.
        const KEPT_TAGS = ["body", "main", "nav", "header", "footer", "section", "article", "aside", "form", "ul", "ol", "li", "table", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "span", "label"];
        function walk(node, depth, rawDepth) {
          rawDepth = rawDepth || 0;
          if (id >= MAX_ELEMENTS || outputChars >= MAX_OUTPUT_CHARS) {
            if (outputChars >= MAX_OUTPUT_CHARS) outputCut = true;
            return "";
          }
          if (depth > MAX_DEPTH || rawDepth > MAX_RAW_DEPTH) {
            if (node.nodeType === 1) depthCuts++;
            return "";
          }
          if (node.nodeType === 3) {
            const t = node.textContent.trim();
            if (!t) return "";
            // Text goes out as text: written as it stands, a comment could pass for an element.
            const text = (t.length > 100 ? t.substring(0, 100) + "\u2026" : t).replace(/</g, "&lt;").replace(/>/g, "&gt;");
            outputChars += text.length;
            return text;
          }
          if (node.nodeType !== 1) return "";
          // A page hides its file field and draws a button of its own, but the field is what
          // safari_upload_file fills, so it is told.
          const hiddenFile = node.tagName === "INPUT" && node.type === "file" && !isVisible(node);
          if (!hiddenFile && !isVisible(node)) return "";

          const el = node;
          const tag = el.tagName.toLowerCase();
          // Skip invisible/script elements
          if (["script", "style", "noscript", "svg", "path", "meta", "link", "head"].includes(tag)) return "";

          // A switch, a star or a tab is often a hidden tick box that the page draws itself: a
          // person works it through its label, and so does the agent.
          const drawn = tag === "label" && el.control && /^(checkbox|radio)$/.test(el.control.type) && !isVisible(el.control) ? el.control : null;
          const interactive = isInteractive(el) || !!drawn;
          const field = ["input", "textarea", "select"].includes(tag);
          id++;
          let attrs = interactive ? ` ref="${refOf(el)}"` : "";

          // Escape page-controlled attribute values: a crafted aria-label/title/value with
          // a double-quote could otherwise break the pseudo-XML snapshot and inject a fake
          // ref=""/role="" that steers the agent into clicking the wrong element.
          const role = el.getAttribute("role");
          if (role) attrs += ` role="${esc(role)}"`;
          if (el.id) attrs += ` id="${esc(el.id)}"`;
          const al = el.getAttribute("aria-label");
          if (al) attrs += ` aria-label="${esc(al)}"`;
          const title = el.getAttribute("title");
          if (title) attrs += ` title="${esc(title.substring(0, 80))}"`;
          const ph = el.getAttribute("placeholder");
          if (field && !al && !/^(submit|button|reset|image)$/.test(el.type)) {
            const label = labelOf(el);
            if (label) attrs += ` label="${esc(label)}"`;
            else if (label === "" && el.name && !ph && !title) attrs += ` name="${esc(el.name)}"`;
          }
          // "on" is what a tick box sends when its page gave it no value: it reads as ticked.
          if (el.value && field && !(el.value === "on" && /^(checkbox|radio)$/.test(el.type))) {
            attrs += ` value="${secret(el) ? `[redacted ${String(el.value).length} chars]` : esc(String(el.value).substring(0, 50))}"`;
          }
          if (el.type && el.tagName === "INPUT") attrs += ` type="${esc(el.type)}"`;
          if (drawn) attrs += ` type="${drawn.type}"`;
          if (hiddenFile) attrs += " hidden";
          if (el.href && el.tagName === "A") {
            // A link on this page's origin is shown as its path: the origin repeated on every
            // link was a large share of a snapshot.
            const sameOrigin = el.href.startsWith(location.origin + "/");
            let href = sameOrigin ? el.href.slice(location.origin.length) : el.href;
            const hashAt = href.indexOf("#");
            if (sameOrigin && hashAt > 0 && href.slice(0, hashAt) === pagePathAndQuery) href = href.slice(hashAt);
            attrs += ` href="${esc(href.substring(0, 100))}"`;
          }
          attrs += stateOf(drawn || el);
          if (ph) attrs += ` placeholder="${esc(ph)}"`;
          // An image's alt is often the only text it carries (logos, icons, charts).
          if (el.tagName === "IMG" && el.alt && el.alt.trim()) attrs += ` alt="${esc(el.alt.trim().substring(0, 80))}"`;
          const described = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)
            .map((id) => document.getElementById(id)?.textContent.trim()).filter(Boolean).join(" ");
          if (described) attrs += ` described="${esc(described.substring(0, 80))}"`;

          // Self-closing for some tags. An image with nothing to say is left out.
          if (["img", "input", "br", "hr"].includes(tag)) {
            if (tag === "img" && !attrs) return "";
            const selfClosing = `<${tag}${attrs}/>`;
            outputChars += selfClosing.length;
            return selfClosing;
          }

          // Only an element that is written out as a tag adds a level: a bare layout
          // <div>/<span>/table cell (no ref, role, id, label or title) is replaced by its
          // content below, so it costs no depth.
          const bareLayout = !attrs && (["div", "span", "table", "tr", "td", "th"].includes(tag) || !KEPT_TAGS.includes(tag));
          const childDepth = bareLayout ? depth : depth + 1;
          let children = "";
          // Enter shadow root INLINE — critical for Reddit/custom elements with closed shadow DOM
          const sr = getSR(el);
          if (tag === "select") {
            // A closed list shows the chosen words. What else there is to choose, an agent would
            // have to guess: Safari draws no box for an option.
            const words = (option) => (option.label || option.text || "").replace(/\s+/g, " ").trim().substring(0, 40);
            const all = Array.from(el.options);
            const first = all.slice(0, all.length > 12 ? 5 : 12).map(words);
            if (all.length > first.length) first.push("\u2026 " + (all.length - first.length) + " more");
            if (first.length) attrs += ` options="${esc(first.join(" | "))}"`;
            children = secret(el) ? "" : esc(Array.from(el.selectedOptions).map(words).join(", "));
          } else if (sr) {
            // Shadow root replaces light DOM children in rendering
            for (const child of sr.childNodes) {
              children += walk(child, childDepth, rawDepth + 1);
            }
          } else {
            // A slot shows the nodes its host was given, or its own content when there are none.
            for (const child of tag === "slot" ? el.assignedNodes({ flatten: true }) : el.childNodes) {
              children += walk(child, childDepth, rawDepth + 1);
            }
          }

          // Skip wrapper-only non-interactive elements
          if (!interactive && !attrs && children && !KEPT_TAGS.includes(tag)) {
            // A term and what is said of it are one line, and the next term begins another.
            return children + (tag === "dt" ? " " : tag === "dd" ? "\n" : "");
          }

          if (!children.trim() && !interactive) return "";

          // A layout element with nothing of its own (no ref, role, id, label or title) is only
          // its content. On table and div layouts these tags outweighed the text. Block ones
          // leave a line break and cells and spans a space, so neighbouring texts stay apart.
          if (!attrs && ["div", "span", "table", "tr", "td", "th"].includes(tag)) {
            return children.trim() + (["span", "td", "th"].includes(tag) ? " " : "\n");
          }

          outputChars += tag.length * 2 + attrs.length + 5;
          return `<${tag}${attrs}>${children}</${tag}>`;
        }

        let root = rootSelector ? document.querySelector(rootSelector) : document.body;
        // Fallback: if selector not found, try common dialog/portal containers
        // React portals, Radix UI, Headless UI, MUI all use these patterns
        if (!root && rootSelector) {
          const portalSelectors = [
            '[role="dialog"]', '[role="alertdialog"]', 'dialog[open]',
            '[data-radix-portal]', '[class*="modal"]', '[class*="Modal"]',
            '[class*="dialog"]', '[class*="Dialog"]', '[id*="portal"]'
          ];
          for (const ps of portalSelectors) {
            const candidate = document.querySelector(ps);
            if (candidate) {
              // If original selector was more specific (e.g. "[role=dialog] form"),
              // try to find the target within the portal
              const inner = candidate.querySelector(rootSelector.split(/\s+/).pop());
              root = inner || candidate;
              break;
            }
          }
        }
        if (!root && rootSelector) return "Element not found: " + rootSelector;
        if (document.contentType === "application/pdf") return window === top ? "[This tab shows a PDF, not a page with elements. safari_read_page gives its text, and safari_screenshot with exact: true takes a picture of the part in view.]" : "";
        if (!root) {
          return window !== top ? "" : document.documentElement instanceof HTMLElement
            ? "[The page is still coming and has no content yet. Take the snapshot again in a moment.]"
            : "[This is a file of data (XML), not a page with elements. safari_read_page gives its text.]";
        }
        if (/^image\//.test(document.contentType)) return window === top ? "[This tab shows a picture, not a page with elements. safari_screenshot takes it.]" : "";

        // TOP-LAYER MODAL DETECTION: when a modal/dialog is open, user intent is almost always
        // to interact with it, not the page behind. Pages like Google Business Profile, Drive,
        // Airtable rich dialogs open top-layer content that standard DOM walks miss or bury.
        // Detect visible modals and, if found, walk them FIRST so their refs appear at the top.
        let topLayerTree = "";
        if (!rootSelector) {
          const seenModals = new Set();
          const modalSelectors = [
            'dialog[open]',
            '[role="dialog"]:not([aria-hidden="true"])',
            '[role="alertdialog"]:not([aria-hidden="true"])',
            '[aria-modal="true"]',
            '[data-radix-dialog-content]',
            '[data-headlessui-state*="open"][role="dialog"]',
            '.MuiDialog-container',
            // Google overlays: Search/GBP/Drive editors use these markers
            '[jscontroller][aria-modal]',
            '[jscontroller][role="dialog"]',
            'c-wiz[role="dialog"]',
            'c-wiz[aria-modal]'
          ];
          for (const sel of modalSelectors) {
            let nodes;
            try { nodes = document.querySelectorAll(sel); } catch (_) { continue; }
            for (const m of nodes) {
              if (seenModals.has(m)) continue;
              seenModals.add(m);
              if (!isVisible(m)) continue;
              const r = m.getBoundingClientRect();
              // A real modal covers a meaningful area
              if (r.width < 150 || r.height < 100) continue;
              // Tombstones: modals at 0,0 with 0 size are placeholders
              if (r.width === 0 || r.height === 0) continue;
              // Nested modals: skip if we already included a parent
              let isNested = false;
              for (const other of seenModals) {
                if (other !== m && other.contains(m)) { isNested = true; break; }
              }
              if (isNested) continue;
              topLayerTree += walk(m, 0);
            }
          }
        }

        let tree = topLayerTree + walk(root, 0);
        // Shadow roots are now walked INLINE inside walk() — no separate walkShadows needed.
        // Cross-origin and same-origin child documents are collected independently by
        // execTextAcrossFrames. Walking them again here would duplicate their content
        // and race with the child frame's own unique ref namespace.
        // Say so when a budget cut the walk. The note goes first: the server keeps the start
        // of a long snapshot, so a note at the end would be cut away with the rest.
        const cuts = [];
        if (id >= MAX_ELEMENTS) cuts.push("stopped after " + MAX_ELEMENTS + " elements");
        if (outputCut) cuts.push("stopped at " + MAX_OUTPUT_CHARS + " characters");
        if (depthCuts) cuts.push(depthCuts + " element(s) nested deeper than " + MAX_DEPTH + " levels left out");
        if (cuts.length) {
          tree = "[Snapshot incomplete: " + cuts.join("; ") + ". Neither find nor diff sees the rest: pass selector to walk one section.]\n" + tree;
        }
        if (window !== top && tree) {
          // Never expose query/hash values from OAuth, payment, or partner frames.
          // They commonly carry codes, signed state, and other credential-like data.
          let frameLabel = "opaque-frame";
          try {
            const frameUrl = new URL(location.href);
            frameLabel = /^https?:$/.test(frameUrl.protocol)
              ? frameUrl.origin + frameUrl.pathname
              : frameUrl.protocol + "frame";
          } catch (_) {}
          tree = "<iframe-context url=\"" + esc(frameLabel.substring(0, 160)) + "\">" + tree + "</iframe-context>";
        }
        return tree;
      }, [payload.selector || null, payload.gen != null ? payload.gen : 0], tabId);
      return result || (payload.selector ? "Element not found: " + payload.selector : "");
    }

    // --- Double Click ---
    case "double_click": return await _gesture("double_click", payload, tabId);

    // --- Right Click ---
    case "right_click": return await _gesture("right_click", payload, tabId);

    // --- Clear Field ---
    case "clear_field": {
      const clear = (selector, typed) => {
        const el = (window.__mcpDeepQuery || document.querySelector.bind(document))(selector);
        if (typed === "probe") return Boolean(el);
        if (!el) return "Element not found: " + selector;
        // Nobody can delete what stands in these.
        if (el.readOnly) return "Nothing was cleared: " + selector + " is read-only: nobody can type into it. If it opens a calendar or a list, press it with safari_click and choose there";
        if (el.matches(":disabled")) return "Nothing was cleared: " + selector + " is switched off now (disabled)";
        if (el.isContentEditable) {
          if (!typed) return "__MCP_EDITOR__";
          // Contenteditable: use selectAll+delete to let editor handle clearing properly
          el.focus();
          document.execCommand("selectAll", false, null);
          document.execCommand("delete", false, null);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return "Cleared (contenteditable)";
        }
        if (!/^(?:INPUT|TEXTAREA)$/.test(el.tagName) || /^(?:button|submit|reset|image|checkbox|radio|file|hidden)$/.test(el.type)) {
          return "Nothing was cleared: " + selector + " is not a field with a text";
        }
        // Standard input/textarea: use native setter for React compatibility
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "value");
        if (desc && desc.set) { desc.set.call(el, ""); } else { el.value = ""; }
        (window.__mcpResetTracker || function(){})(el, "x");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        el.dispatchEvent(new Event("blur", { bubbles: true }));
        return "Cleared";
      };
      let result = await execInTab(clear, [payload.selector], tabId);
      if (/^Element not found/.test(result)) result = await execInFirstMatchingFrameMutating(clear, [payload.selector, "probe"], clear, [payload.selector], tabId) || result;
      if (result !== "__MCP_EDITOR__") return result;
      return await fillEditorInTab(tabId, payload.selector, "") || await execInTab(clear, [payload.selector, true], tabId);
    }

    // --- Select Option ---
    case "select_option": return await chooseInTab(tabId, payload.selector, payload.value);

    // --- Fill Form (multiple fields at once) ---
    case "fill_form": {
      // The fields in their order, since one may bring the next. The page function stops at a
      // list and at an editor, which have one way for every tool. typed: the first field is in
      // Medium's editor.
      const fillFields = (fields, typed) => {
        const dq = window.__mcpDeepQuery || document.querySelector.bind(document);
        const results = [];
        for (const f of fields) {
          const el = dq(f.selector);
          if (!el) { results.push("Not found: " + f.selector); continue; }
          if (el.tagName === "SELECT") return { results, list: true };
          el.focus();

          // Checkbox/radio: click to toggle, with _valueTracker reset
          if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
            const want = f.value === "true" || f.value === "1" || f.value === "on";
            if (el.checked !== want) {
              (window.__mcpResetTracker || function(){})(el, el.checked ? "true" : "");
              el.click();
            }
            results.push((el.checked ? "Checked" : "Unchecked") + ": " + (f.selector));
            continue;
          }

          // Contenteditable
          if (el.isContentEditable) {
            if (!typed || results.length) return { results, editor: true };
            document.execCommand("selectAll", false, null);
            document.execCommand("delete", false, null);
            document.execCommand("insertText", false, f.value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            results.push("Filled CE: " + f.value.substring(0, 30));
            continue;
          }

          // Standard input/textarea with React _valueTracker reset
          const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, "value");
          if (desc && desc.set) desc.set.call(el, f.value); else el.value = f.value;
          (window.__mcpResetTracker || function(){})(el, "");
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          el.dispatchEvent(new Event("blur", { bubbles: true }));
          results.push("Filled: " + el.tagName + ' "' + f.value.substring(0, 30) + '"');
        }
        return { results };
      };
      const done = [];
      let typed = false;
      while (done.length < payload.fields.length) {
        const part = await execInTab(fillFields, [payload.fields.slice(done.length), typed], tabId);
        if (!part) return done.length ? done.join("\n") : part;
        done.push(...part.results);
        typed = false;
        if (part.list || part.editor) {
          const { selector, value } = payload.fields[done.length];
          const written = part.list ? await chooseInTab(tabId, selector, value) : await fillEditorInTab(tabId, selector, value);
          if (written) done.push(written);
          else typed = true;
        }
      }
      return done.join("\n");
    }

    // --- Scroll To ---
    case "scroll_to": {
      return await execInTab(mcpHand, [{ do: "scroll", to: [Number(payload.x) || 0, Number(payload.y) || 0] }], tabId);
    }

    // --- Scroll To Element ---
    case "scroll_to_element": {
      if (payload.text) {
        return await goToText({
          look: () => execInTab(lookForText, [payload.text, payload.block], tabId),
          busy: (error) => /\(the page is not answering\)/.test(error.message),
          sleep, text: payload.text, timeout: payload.timeout || 10000, further: payload.further,
        });
      }
      return await execInTab((selector, block) => {
        const el = (window.__mcpDeepQuery || document.querySelector.bind(document))(selector);
        if (!el) return "Element not found: " + selector;
        if (el.checkVisibility?.() === false) return "Not found in sight: " + selector + " is on the page, but hidden, for example in a closed menu or a folded part. Open that first.";
        // At once: the next call may already go by where things stand.
        el.scrollIntoView({ block: block || "center", behavior: "instant" });
        return "Scrolled to: " + el.tagName;
      }, [payload.selector, payload.block], tabId);
    }

    // --- Replace Editor Content (Monaco, CodeMirror, Ace) ---
    case "replace_editor": {
      const result = await execInTab((newText) => {
        const lineCount = newText.split("\n").length;

        // Monaco editor — try multiple access paths
        // Some sites (Airtable) expose 'monaco' global but not window.monaco
        // Some don't have getEditors() but do have getModels()
        const m = (typeof monaco !== "undefined") ? monaco : window.monaco;
        if (m && m.editor) {
          // Try getModels first (works on Airtable and most Monaco embeds)
          try {
            const models = m.editor.getModels();
            if (models && models.length > 0) {
              models[models.length - 1].setValue(newText);
              return "Monaco(model): replaced " + lineCount + " lines";
            }
          } catch (_) {}
          // Try getEditors (standard Monaco API)
          try {
            const eds = m.editor.getEditors();
            if (eds && eds.length > 0) {
              eds[eds.length - 1].setValue(newText);
              return "Monaco(editor): replaced " + lineCount + " lines";
            }
          } catch (_) {}
        }

        // CodeMirror 6: its view hangs on the element that holds the lines, under one of two names. The editor with the
        // caret comes first, then the last one of the page. (safari.js looks the same way, where a page allows scripts.)
        const sixes = [document.activeElement?.closest?.(".cm-content"), ...[...document.querySelectorAll(".cm-content")].reverse()]
          .map((one) => (one?.cmView || one?.cmTile)?.view).filter((view) => view?.state);
        const six = sixes.find((view) => !view.state.readOnly);
        if (six) {
          six.dispatch({ changes: { from: 0, to: six.state.doc.length, insert: newText } });
          return "CodeMirror6: replaced " + lineCount + " lines";
        }

        // CodeMirror 5
        const cm5El = document.querySelector(".CodeMirror");
        if (cm5El && cm5El.CodeMirror) {
          cm5El.CodeMirror.setValue(newText);
          return "CodeMirror5: replaced " + lineCount + " lines";
        }

        // Ace editor
        if (typeof ace !== "undefined" || window.ace) {
          const aceRef = (typeof ace !== "undefined") ? ace : window.ace;
          const aceEls = document.querySelectorAll(".ace_editor");
          if (aceEls.length > 0) {
            const aceEd = aceRef.edit(aceEls[aceEls.length - 1]);
            aceEd.setValue(newText, -1);
            return "Ace: replaced " + lineCount + " lines";
          }
        }

        // Fallback: contentEditable
        const el = document.activeElement;
        if (el && el.isContentEditable) return "__MCP_EDITOR__";

        return "No code editor found on page" + (sixes.length ? " that takes a text: the one there is read-only" : "");
      }, [payload.text], tabId);
      if (result !== "__MCP_EDITOR__") return result;
      return await fillEditorInTab(tabId, null, payload.text) || "No code editor found on page";
    }

    // --- Get Element Info ---
    case "get_element": {
      const result = await execInAllFrames((selector) => {
        const el = (window.__mcpDeepQuery || document.querySelector.bind(document))(selector);
        if (!el) return null;
        const cs = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const attrs = {};
        for (const a of el.attributes) attrs[a.name] = a.value;
        // A password, one-time-code or card field: its value and value attribute are masked
        // (sensitive-fields.js is the definition; Safari runs this function on its own).
        const secret = (el) => (el.tagName === "INPUT" && el.type === "password") || /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S*)(?:\s|$)/i.test(el.getAttribute("autocomplete") || "");
        const mask = (v) => (v && secret(el) ? `[redacted ${String(v).length} chars]` : v);
        if (attrs.value) attrs.value = mask(attrs.value);
        return JSON.stringify({
          tag: el.tagName, text: (el.innerText || el.textContent || "").substring(0, 200),
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          visible: cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0,
          attrs, value: mask(el.value), checked: el.checked, disabled: el.disabled,
        });
      }, [payload.selector], tabId);
      return result || "Element not found: " + payload.selector;
    }

    // --- Query All ---
    case "query_all": {
      const queryFn = (selector, limit) => {
        const els = (window.__mcpDeepQueryAll || document.querySelectorAll.bind(document))(selector, limit);
        // A password, one-time-code or card field: its value is masked
        // (sensitive-fields.js is the definition; Safari runs this function on its own).
        const secret = (el) => (el.tagName === "INPUT" && el.type === "password") || /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S*)(?:\s|$)/i.test(el.getAttribute("autocomplete") || "");
        const results = [];
        for (let i = 0; i < Math.min(els.length, limit); i++) {
          const el = els[i];
          const r = el.getBoundingClientRect();
          results.push({
            index: i, tag: el.tagName,
            text: (el.innerText || "").substring(0, 100),
            href: el.href || "", value: el.value && secret(el) ? `[redacted ${String(el.value).length} chars]` : el.value || "",
            id: el.id || "", name: el.name || "", type: el.type || "",
            placeholder: el.getAttribute("placeholder") || "",
            ariaLabel: el.getAttribute("aria-label") || "",
            visible: r.width > 0 && r.height > 0,
            // Center point relative to the element's OWN frame viewport. In the main
            // frame that equals page-viewport coordinates; in a cross-origin iframe it
            // is iframe-relative — check `frame` and offset by the iframe's position
            // before clicking by coordinates.
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            frame: location.href.substring(0, 120),
          });
        }
        return JSON.stringify(results);
      };

      const mainResult = await execInTab(queryFn, [payload.selector, payload.limit || 20], tabId);
      // The main frame is authoritative when it matches. Cross-origin iframes (GHL's
      // workflow list, embedded editors) are invisible to it, so fall back the same
      // way click/fill already do rather than reporting "no matches".
      try {
        if (mainResult && JSON.parse(mainResult).length > 0) return mainResult;
      } catch { return mainResult; }
      const frameResult = await execAcrossFrames(queryFn, [payload.selector, payload.limit || 20], tabId);
      if (!frameResult) return mainResult;
      // Reaching here means the main frame matched nothing, so every element below came
      // from a child frame and its x/y are that frame's viewport coordinates. Say so in
      // the payload: the caller is an agent reading this JSON, and the click tools take
      // page coordinates — a comment in this file never reaches it.
      try {
        return JSON.stringify(JSON.parse(frameResult).map((el) => ({ ...el, frameRelative: true })));
      } catch {
        return frameResult;
      }
    }

    default:
      throw new Error("Unknown command: " + type);
  }
}

// ========== HELPERS ==========

// Per-session tab cache: Map<sessionId, {tabId, tabUrl, time}>
// Each MCP process has a unique sessionId — prevents sessions from overwriting each other's tab context
const _sessionTabCache = new Map();
// How long a session keeps pointing at the tab it opened/navigated.
// This was 3s, which is shorter than the gap between two MCP calls in real use (the
// model thinks, the user reads). Once it lapsed, getTargetTab fell through to
// "PRIORITY 3: active tab of the profile window" — so a tab the user or a parallel
// session brought to the front silently became the target, and the ownership guard
// then rejected the command ("not opened by this MCP session") or, before that guard
// existed, the command ran on the wrong page.
// Expiry is not what keeps this safe: browser.tabs.get() below drops the cache when
// the tab is gone, and the windowId check rejects a tab outside the profile window.
const TAB_CACHE_MS = 900000; // 15 min — spans an interactive session, not one turn
const _DEFAULT_SESSION = "__default__"; // Fallback for commands without sessionId
const SESSION_MAX_AGE_MS = 5 * 60 * 1000; // 5 min — prune stale sessions
const MAX_SESSIONS = 50; // Hard cap on session cache size

// ========== TAB OWNERSHIP: track tabs opened by each MCP session ==========
// Prevents operating on user's tabs — only tabs created via new_tab are "owned".
const _sessionOwnedTabs = new Map(); // sessionId → Set<tabId>
// Mirror of the above in storage.local. storage.session is absent on Safari, so it is
// the only place ownership actually survives a worker suspend.
const _OWNED_TABS_LOCAL_KEY = "mcpOwnedTabsLocalV2";
// Counts only until the server has named the Safari that runs (_hydrateOwnedTabs): short enough that tab ids
// from a previous browser run have expired rather than being reused by unrelated tabs.
const _OWNED_TABS_TTL_MS = 6 * 60 * 60 * 1000;

// Persist owned-tab IDs in storage.session: it survives the frequent MV3
// service-worker terminations (but clears when Safari quits, matching tab-ID
// lifetime). Without this, every worker restart wiped the Map — and the
// "no tabs owned yet" compatibility path then silently allowed write commands
// on ANY tab, including the user's.
const _OWNED_TABS_KEY = "mcpSessionOwnedTabs";
// V4/V2: earlier builds keep writing "mcpOwnedTabReceiptsV3"/"mcpOwnedTabsLocal" for as long as Safari
// keeps one of their contexts alive after an app update, under an epoch of their own, over
// whatever this build stored. Reading and writing other keys keeps that out of this build's
// state (#143).
const _TAB_RECEIPTS_KEY = "mcpOwnedTabReceiptsV4";
const _TAB_RECEIPTS_VERSION = 4;
// Announced on /connect. The daemon reloads a lease holder that announces none (worker-upgrade.js).
// Must equal EXTENSION_BUILD in worker-upgrade.js.
const _EXTENSION_BUILD = "isolated-envelopes-1";
const _BROWSER_SESSION_EPOCH_KEY = "mcpBrowserSessionEpochV1";
// The prefix of `_bridgeWorkerId` that the daemon log prints for this worker. Every
// ownership envelope written to storage.local carries it, so the on-disk history shows
// which worker instance wrote each one and under which epoch (#143). Diagnostic only:
// hydration never reads it.
const _ENVELOPE_WRITER = _bridgeWorkerId.slice(0, 8);
// Receipts are bearer capabilities stored entirely out of band. They are never added
// to a live page URL: doing so corrupts signed queries and application hash routers.
const _receiptByToken = new Map(); // token → { tabId, windowId, receiptOrigin, identityDigest, documentId, issuedAt }
const _tokenByTabId = new Map(); // concrete live tab id → token
/** What is known of a receipt, also of one that getReceipt has replaced: an agent goes on with the one it got first. */
const _recordOf = (token, among = _receiptByToken) => among.get(token) ||
  [...among.values()].find((record) => record.was?.includes(token));
const _pageOfTab = new Map(); // tab id → Safari's name for the page in it (_notePage)
let _missedReceipts = new Map(); // token → a record whose page has not said yet in which tab it is (_findAgain)
let _receiptMutationTail = Promise.resolve(); // serialize every mutation covered by the full persisted envelope
let _ownedTabsHydrated = false;
let _ownedTabsEpoch = ""; // the browser session the maps above were last read under
let _ownedTabsHydrationPromise = null;
let _browserSessionEpoch = "";
let _browserEpochInitializationPromise = null;
let _browserEpochGeneration = 0;
let _browserEpochStorageTail = Promise.resolve();
const _browserSessionStorageAvailable = !!browser.storage?.session &&
  typeof browser.storage.session.get === "function" &&
  typeof browser.storage.session.set === "function";

async function _digestTabUrl(rawUrl) {
  const bytes = new TextEncoder().encode(String(rawUrl || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function _isValidReceiptRecord(token, record) {
  return /^[A-Za-z0-9_-]{24,}$/.test(String(token || "")) &&
    record && Number.isInteger(Number(record.tabId)) &&
    Number.isInteger(Number(record.windowId)) &&
    typeof record.browserEpoch === "string" && /^[a-f0-9]{36}$/.test(record.browserEpoch) &&
    typeof record.identityDigest === "string" && /^[a-f0-9]{64}$/.test(record.identityDigest) &&
    typeof record.receiptOrigin === "string" && !!record.receiptOrigin;
}

// Rebuild the per-session window map from concrete live tabs that the same persisted
// session already owns. runtime.reload() clears in-memory window/cache state but Safari
// keeps the tabs; without this recovery, a multi-window profile rejects a legitimate
// owned tab as a cross-window target immediately after reload.
function _recoverSessionWindowsFromOwnedTabs(liveTabsById) {
  for (const [sid, ownedIds] of _sessionOwnedTabs) {
    let latestOwnedTab = null;
    for (const tabId of ownedIds) {
      const liveTab = liveTabsById.get(tabId);
      if (liveTab && Number.isInteger(liveTab.windowId)) latestOwnedTab = liveTab;
    }
    if (!latestOwnedTab) continue;
    // Read again while other commands run, storage must not move a session that knows its tab.
    if (liveTabsById.has(_sessionTabCache.get(sid)?.tabId)) continue;
    _adoptWindowForSession(sid, latestOwnedTab.windowId);
    _setSessionTab(sid, latestOwnedTab.id, latestOwnedTab.url || "");
  }
}

function _resolveHydratedReceiptTab(liveTabsById, claimedTabIds, record, browserEpoch) {
  if (record.browserEpoch !== browserEpoch) return null;
  const direct = liveTabsById.get(record.tabId);
  // Worker suspension preserves Safari tab/window ids and the browser-session epoch.
  // URL identity is deliberately not required here: SPAs mutate it without a full load,
  // and redirects can happen while the worker sleeps. A full Safari restart rotates the
  // epoch before any receipt can be hydrated, preventing tab-id reuse across runs.
  if (!direct) return null;
  if (Number(record.windowId) !== Number(direct.windowId)) return null;
  if (claimedTabIds.has(direct.id)) return null;
  return direct;
}

// ---- When the extension is started anew ----
// After an update of the app, or when the person switches the extension off and on, every tab and every window has another
// number, and no receipt finds its tab by it. The pages stay as they were. Safari's own name for a page (documentId, a random
// one for each page, which no website sees) stands beside the receipt, and that is the proof. A tab whose page gives another
// name, or none, is not taken.

/** Keeps which page is in an agent's tab. It is written once for each page, with whatever else is written until then. */
function _notePage(tabId, documentId) {
  if (!documentId) return; // an older Safari
  _pageOfTab.set(tabId, documentId);
  const record = _receiptByToken.get(_tokenByTabId.get(tabId));
  if (!record || record.documentId === documentId) return;
  record.documentId = documentId;
  _persistSoon();
}
let _persistTimer = null;
function _persistSoon() {
  _persistTimer ??= setTimeout(() => _withReceiptMutationLock(() => _persistTimer && _persistOwnedTabs()).catch(() => {}), 300);
}

/**
 * Looks for the tabs of _missedReceipts among `tabs`. It asks the pages that show the address of one of them, and, because an
 * address can change while this script sleeps, also the others in a window where one was found. A page behind others can take
 * long to answer on a busy Mac. It is taken when it does, and its receipt is kept until then.
 */
const _PAGES_SAY_MS = 3000; // for so long everybody waits, once
const _PAGE_SAYS_LATE_MS = 8000; // and for so long a command for a page that has not answered then
const _LOOKED_FOR_MS = 30 * 60 * 1000;
async function _findAgain(tabs, digests) {
  const missed = _missedReceipts; // the next reading of the storage makes another one
  const shown = new Set(tabs.map((tab) => digests.get(tab.id)));
  const asked = new Set();
  let open = 1;
  const answered = () => { if (!--open) missed.clear(); }; // every page has: the tabs of what is left are closed
  const ask = (some) => Promise.all(some.map(async (tab) => {
    if (asked.has(tab)) return;
    asked.add(tab);
    open++;
    const [page] = await _ask(() => browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => 0 }))
      .catch(() => _ask(() => browser.tabs.get(tab.id)).then(() => [], () => [{}])); // Safari lets nobody in just now, or it is closed
    if (!page) return;
    const record = [...missed.values()].find((one) => one.documentId === page.documentId);
    if (record && missed === _missedReceipts && !_tokenByTabId.has(tab.id)) {
      missed.delete(record.token);
      const { owners, missedSince, ...rest } = record;
      _receiptByToken.set(record.token, { ...rest, tabId: tab.id, windowId: tab.windowId, identityDigest: digests.get(tab.id) });
      _tokenByTabId.set(tab.id, record.token);
      for (const sid of owners) _sessionOwnedTabs.set(sid, (_sessionOwnedTabs.get(sid) || new Set()).add(tab.id));
      _persistSoon();
      const moved = [...missed.values()].some((one) => !shown.has(one.identityDigest));
      if (moved) await ask(tabs.filter((other) => other.windowId === tab.windowId));
    }
    answered();
  }));
  const wanted = new Set([...missed.values()].map((record) => record.identityDigest));
  const looking = ask(tabs.filter((tab) => wanted.has(digests.get(tab.id))));
  answered();
  await looking;
}

function _withBrowserEpochStorageLock(operation) {
  const previous = _browserEpochStorageTail;
  const current = previous.catch(() => {}).then(operation);
  _browserEpochStorageTail = current.then(() => undefined, () => undefined);
  return current;
}

/**
 * Adopt `epoch` as the live browser-session identity. Storage is the authority, so a
 * value that disagrees with the cache is not an error — it is a rotation, and the only
 * correct response is to take the new one. Bumping the generation is what tells every
 * operation that captured the previous one to abort instead of writing a record stamped
 * with an epoch that is no longer current.
 */
function _adoptBrowserSessionEpoch(epoch) {
  if (_browserSessionEpoch && _browserSessionEpoch !== epoch) _browserEpochGeneration++;
  _browserSessionEpoch = epoch;
  return epoch;
}

// ---- The daemon names the browser session (#143) ----
// Safari gives every worker instance its own `storage.session`, so an epoch minted there
// rotated with each worker succession and differed between instances alive together. The
// next tab removal then rewrote the shared receipt envelope under another epoch and dropped
// every receipt the previous one held. The daemon knows which Safari process is running and
// sends its identity ("<pid>:<start time>") on every authenticated response: the same for
// every instance, changing only when Safari itself restarts, which is exactly when tab ids
// stop meaning anything. The epoch is derived from it; `storage.session` stays the fallback
// for a daemon that sends none.
const _SERVER_EPOCH_KEY = "mcpServerBrowserEpochV1";
// A stored copy older than this is not trusted by a cold worker: Safari has probably been
// relaunched since, and the daemon has not yet said so.
const _SERVER_EPOCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const _SERVER_EPOCH_REFRESH_MS = 60 * 60 * 1000;
let _serverBrowserEpoch = "";
let _serverEpochStoredAt = 0;
let _serverEpochRestorePromise = null;

async function _deriveServerEpoch(hint) {
  const bytes = new TextEncoder().encode(`safari-mcp-browser-session-v1:${hint}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 36);
}

// Nobody waits for it: every request to the server comes through here.
async function _storeServerEpoch(epoch) {
  _serverEpochStoredAt = Date.now();
  try {
    await browser.storage.local.set({ [_SERVER_EPOCH_KEY]: { epoch, at: Date.now() } });
  } catch {
    _serverEpochStoredAt = 0; // the next response names it again
  }
}

// A cold worker starts with the identity the previous worker last stored, so that a tab
// event delivered before its first bridge response is not read under a made-up epoch. The
// first response replaces it if Safari has restarted since.
function _restoreServerEpoch() {
  if (_serverBrowserEpoch) return Promise.resolve();
  if (!_serverEpochRestorePromise) {
    _serverEpochRestorePromise = (async () => {
      try {
        const stored = (await _ask(() => browser.storage.local.get(_SERVER_EPOCH_KEY)))?.[_SERVER_EPOCH_KEY];
        if (!_serverBrowserEpoch && stored && /^[a-f0-9]{36}$/.test(String(stored.epoch || "")) &&
          typeof stored.at === "number" && (Date.now() - stored.at) < _SERVER_EPOCH_MAX_AGE_MS) {
          _serverBrowserEpoch = stored.epoch;
          _serverEpochStoredAt = stored.at;
        }
      } catch {}
    })();
  }
  return _serverEpochRestorePromise;
}

let _lastEpochHint = ""; // the one that _serverBrowserEpoch was made from
async function _noteBrowserEpochHint(hint) {
  const text = String(hint || "");
  if (text && text === _lastEpochHint && Date.now() - _serverEpochStoredAt < _SERVER_EPOCH_REFRESH_MS) return;
  if (!/^\d{1,8}:[ -~]{8,40}$/.test(text)) return;
  const epoch = await _deriveServerEpoch(text);
  _lastEpochHint = text;
  if (epoch === _serverBrowserEpoch) {
    if (Date.now() - _serverEpochStoredAt > _SERVER_EPOCH_REFRESH_MS) _storeServerEpoch(epoch);
    return;
  }
  _serverBrowserEpoch = epoch;
  _storeServerEpoch(epoch);
  if (_browserSessionEpoch !== epoch) {
    // Bumps the generation, so work stamped with the previous epoch aborts instead of
    // writing, and forces the next hydration to read storage under the new one.
    _adoptBrowserSessionEpoch(epoch);
    _ownedTabsHydrated = false;
  }
}

async function _ensureBrowserSessionEpoch() {
  await _restoreServerEpoch();
  if (_serverBrowserEpoch) return _adoptBrowserSessionEpoch(_serverBrowserEpoch);
  if (!_browserSessionStorageAvailable) {
    throw new Error("Browser session storage is unavailable; refusing durable tab authority");
  }
  // Deliberately no cache short-circuit. `storage.session` is the authority and it can
  // rotate under a worker that stays alive — a Safari session teardown clears it, and a
  // racing worker start can replace it. Returning the cached value forever meant every
  // receipt minted after such a rotation carried the *old* epoch, was handed to the
  // client as valid, and was then dropped wholesale by the next cold `_hydrateOwnedTabs`,
  // which does read storage. Re-reading here costs one local get per ownership mutation
  // and is what makes the generation guards below reachable at all (#105).
  if (!_browserEpochInitializationPromise) {
    const generation = _browserEpochGeneration;
    _browserEpochInitializationPromise = _withBrowserEpochStorageLock(async () => {
      if (generation !== _browserEpochGeneration) {
        throw new Error("Browser-session identity changed during initialization");
      }
      let stored = null;
      try {
        stored = await _ask(() => browser.storage.session.get(_BROWSER_SESSION_EPOCH_KEY));
      } catch {
        throw new Error("Could not load browser-session identity");
      }
      const persisted = String(stored?.[_BROWSER_SESSION_EPOCH_KEY] || "");
      if (/^[a-f0-9]{36}$/.test(persisted)) {
        if (generation !== _browserEpochGeneration) {
          throw new Error("Browser-session identity changed during initialization");
        }
        return _adoptBrowserSessionEpoch(persisted);
      }
      const epoch = _mintMcpTabMarker();
      try {
        await _ask(() => browser.storage.session.set({ [_BROWSER_SESSION_EPOCH_KEY]: epoch }));
      } catch {
        throw new Error("Could not persist browser-session identity");
      }
      // Read back the shared in-memory value. If two worker starts raced, only the
      // value that actually remains in storage may authorize receipts.
      let confirmed;
      try {
        confirmed = await _ask(() => browser.storage.session.get(_BROWSER_SESSION_EPOCH_KEY));
      } catch {
        throw new Error("Could not confirm browser-session identity");
      }
      const confirmedEpoch = String(confirmed?.[_BROWSER_SESSION_EPOCH_KEY] || "");
      if (!/^[a-f0-9]{36}$/.test(confirmedEpoch)) {
        throw new Error("Browser-session identity confirmation failed");
      }
      if (generation !== _browserEpochGeneration) {
        throw new Error("Browser-session identity changed during initialization");
      }
      return _adoptBrowserSessionEpoch(confirmedEpoch);
    });
  }
  const initialization = _browserEpochInitializationPromise;
  try {
    return await initialization;
  } finally {
    if (_browserEpochInitializationPromise === initialization) {
      _browserEpochInitializationPromise = null;
    }
  }
}

async function _hydrateOwnedTabs() {
  if (_ownedTabsHydrated) return;
  if (_ownedTabsHydrationPromise) return _ownedTabsHydrationPromise;
  const generation = _browserEpochGeneration;
  const hydration = (async () => {
    const browserEpoch = await _ensureBrowserSessionEpoch();
    let liveTabs;
    try {
      // Also asked outside a command: by a page, by a closed tab, by the popup.
      if (!(await _sitesAllowed())) throw new Error("no access to websites");
      liveTabs = await _ask(() => browser.tabs.query({}));
    } catch {
      throw new Error("Could not verify live tabs for ownership recovery");
    }
    const liveTabsById = new Map(liveTabs.map((tab) => [tab.id, tab]));
    const liveDigests = new Map();
    try {
      await Promise.all(liveTabs.map(async (tab) => {
        liveDigests.set(tab.id, await _digestTabUrl(tab.url || ""));
      }));
    } catch {
      throw new Error("Could not verify live tab identities for ownership recovery");
    }

    // Load owner sets without trusting their tab ids yet. A set is restored only for
    // a receipt whose browser epoch and exact live tab/window identity both validate.
    const storedOwners = new Map();
    const mergeOwners = (data) => {
      if (!data || typeof data !== "object") return;
      for (const [sid, ids] of Object.entries(data)) {
        if (!Array.isArray(ids)) continue;
        if (!storedOwners.has(sid)) storedOwners.set(sid, new Set());
        for (const id of ids) if (Number.isInteger(Number(id))) storedOwners.get(sid).add(Number(id));
      }
    };
    try {
      const stored = await _ask(() => browser.storage.session.get(_OWNED_TABS_KEY));
      mergeOwners(stored?.[_OWNED_TABS_KEY]);
    } catch {} // storage.session may be unavailable on Safari
    let localOwned;
    try {
      localOwned = await _ask(() => browser.storage.local.get(_OWNED_TABS_LOCAL_KEY));
    } catch {
      throw new Error("Could not load durable tab ownership");
    }
    const ownerEnvelope = localOwned?.[_OWNED_TABS_LOCAL_KEY];
    // Every Safari counts its tabs from the beginning again, so records of an earlier one must not be read. They carry
    // another epoch when the server names the Safari that runs, which it does with every answer. Before the first one of
    // this script only their age can tell. What is too old is left out, and read again with the next command.
    let tooOld = false;
    const isOfThisSafari = (envelope) => {
      if (envelope.browserEpoch !== browserEpoch || typeof envelope.at !== "number") return false;
      if (_lastEpochHint || Date.now() - envelope.at < _OWNED_TABS_TTL_MS) return true;
      tooOld = true;
      return false;
    };
    if (ownerEnvelope && isOfThisSafari(ownerEnvelope)) mergeOwners(ownerEnvelope.tabs);

    let receiptEnvelope = null;
    try {
      const local = await _ask(() => browser.storage.local.get(_TAB_RECEIPTS_KEY));
      receiptEnvelope = local?.[_TAB_RECEIPTS_KEY] || null;
    } catch {
      throw new Error("Could not load durable tab receipts");
    }
    const readable = receiptEnvelope && receiptEnvelope.version === _TAB_RECEIPTS_VERSION && isOfThisSafari(receiptEnvelope);
    const records = readable && Array.isArray(receiptEnvelope.records) ? receiptEnvelope.records : [];
    const claimedTabIds = new Set();
    const validatedIds = new Map();
    const recoveredReceipts = new Map();
    const recoveredTokens = new Map();
    const recoveredOwners = new Map();
    const missed = new Map();
    let newlyMissed = false;

    for (const storedRecord of records) {
      const token = String(storedRecord?.token || "");
      const record = {
        token,
        tabId: Number(storedRecord?.tabId),
        windowId: Number(storedRecord?.windowId),
        browserEpoch: String(storedRecord?.browserEpoch || ""),
        receiptOrigin: String(storedRecord?.receiptOrigin || ""),
        identityDigest: String(storedRecord?.identityDigest || ""),
        documentId: _pageOfTab.get(Number(storedRecord?.tabId)) || String(storedRecord?.documentId || ""),
        was: Array.isArray(storedRecord?.was) ? storedRecord.was.map(String) : [],
        issuedAt: Number(storedRecord?.issuedAt) || Date.now(),
      };
      if (!_isValidReceiptRecord(token, record)) continue;

      const resolved = _resolveHydratedReceiptTab(
        liveTabsById, claimedTabIds, record, browserEpoch
      );
      if (!resolved) {
        // Safari counts on: after a renewal every tab and every window has a higher number than any before it. One that is
        // there from before says that this script has only slept, and a tab that is gone then was closed.
        if (!liveTabsById.has(record.tabId) && liveTabs.some((tab) => tab.id < record.tabId || tab.windowId === record.windowId)) continue;
        const missedSince = Number(storedRecord.missedSince) || Date.now(); // one that never answers is not looked for forever
        if (!record.documentId || record.browserEpoch !== browserEpoch || Date.now() - missedSince > _LOOKED_FOR_MS) continue;
        newlyMissed ||= !storedRecord.missedSince;
        const owners = storedRecord.owners || [...storedOwners].filter(([, ids]) => ids.has(record.tabId)).map(([sid]) => sid);
        missed.set(token, { ...record, owners, missedSince });
        continue;
      }

      const oldTabId = record.tabId;
      record.tabId = resolved.id;
      record.windowId = resolved.windowId;
      record.identityDigest = liveDigests.get(resolved.id);
      recoveredReceipts.set(token, record);
      recoveredTokens.set(resolved.id, token);
      claimedTabIds.add(resolved.id);
      validatedIds.set(oldTabId, resolved.id);
    }

    for (const [sid, oldIds] of storedOwners) {
      const restored = new Set();
      for (const oldId of oldIds) {
        const resolvedId = validatedIds.get(oldId);
        if (resolvedId !== undefined) restored.add(resolvedId);
      }
      if (restored.size) recoveredOwners.set(sid, restored);
    }

    if (generation !== _browserEpochGeneration || browserEpoch !== _browserSessionEpoch) {
      throw new Error("Browser session changed during tab ownership recovery");
    }
    // Storage proves ownership only through a receipt, and a tab that new_tab is opening in another
    // lane has none yet. This worker opened it itself, in this same browser session, so it keeps it.
    if (_ownedTabsEpoch === browserEpoch) {
      for (const [sid, ids] of _sessionOwnedTabs) {
        for (const id of ids) {
          if (_tokenByTabId.has(id) || !liveTabsById.has(id)) continue;
          if (!recoveredOwners.has(sid)) recoveredOwners.set(sid, new Set());
          recoveredOwners.get(sid).add(id);
        }
      }
    }
    _receiptByToken.clear();
    _tokenByTabId.clear();
    _sessionOwnedTabs.clear();
    for (const [token, record] of recoveredReceipts) _receiptByToken.set(token, record);
    for (const [tabId, token] of recoveredTokens) _tokenByTabId.set(tabId, token);
    for (const [sid, restored] of recoveredOwners) _sessionOwnedTabs.set(sid, restored);
    _missedReceipts = missed;
    if (missed.size) {
      const looking = _findAgain(liveTabs.filter((tab) => tab.url && !claimedTabIds.has(tab.id)), liveDigests); // no address, no page
      if (newlyMissed) await Promise.race([sleep(_PAGES_SAY_MS), looking]);
      if (missed.size) _persistSoon();
      if (generation !== _browserEpochGeneration) throw new Error("Browser session changed during tab ownership recovery");
    }
    _recoverSessionWindowsFromOwnedTabs(liveTabsById);
    _ownedTabsHydrated = !tooOld;
    _ownedTabsEpoch = browserEpoch;
  })();
  _ownedTabsHydrationPromise = hydration;
  try {
    await hydration;
  } finally {
    if (_ownedTabsHydrationPromise === hydration) _ownedTabsHydrationPromise = null;
  }
}
// Only the worker that holds the daemon's lease writes the shared envelopes. A superseded or
// disconnected instance still gets tab events and still holds the maps from when it last
// hydrated; letting it write replaced the live worker's receipts with its stale view (#143).
// A command running here (a durable write) is the lease holder by construction, unless it
// has been superseded.
function _mayPersistOwnership(requireDurableReceipt) {
  if (requireDurableReceipt) return !_bridgeWorkerSuperseded;
  return isConnected && _enabled && !_bridgeWorkerSuperseded && !_bridgeWorkerRetiring;
}

async function _persistOwnedTabs(requireDurableReceipt = false) {
  clearTimeout(_persistTimer);
  _persistTimer = null;
  if (!_mayPersistOwnership(requireDurableReceipt)) {
    if (requireDurableReceipt) {
      throw new Error("Could not persist tab receipt: this worker no longer holds the bridge lease");
    }
    return [];
  }
  const browserEpoch = await _ensureBrowserSessionEpoch();
  const generation = _browserEpochGeneration;
  const owners = {};
  for (const [sid, set] of _sessionOwnedTabs) owners[sid] = [...set];
  const receiptEnvelope = {
    version: _TAB_RECEIPTS_VERSION,
    browserEpoch,
    writer: _ENVELOPE_WRITER,
    at: Date.now(),
    records: [..._receiptByToken.values(), ..._missedReceipts.values()].map((record) => ({ ...record })),
  };

  return _withBrowserEpochStorageLock(async () => {
    if (generation !== _browserEpochGeneration || browserEpoch !== _browserSessionEpoch) {
      throw new Error("Browser session changed before tab authority could be persisted");
    }

    const results = await Promise.allSettled([
      _ask(() => browser.storage.session.set({ [_OWNED_TABS_KEY]: owners })), // Safari may not implement storage.session
      _ask(() => browser.storage.local.set({
        [_TAB_RECEIPTS_KEY]: receiptEnvelope,
        [_OWNED_TABS_LOCAL_KEY]: { browserEpoch, writer: _ENVELOPE_WRITER, at: Date.now(), tabs: owners },
      })),
    ]);
    if (generation !== _browserEpochGeneration || browserEpoch !== _browserSessionEpoch) {
      throw new Error("Browser session changed while tab authority was being persisted");
    }
    if (requireDurableReceipt && results[1]?.status !== "fulfilled") {
      throw new Error("Could not persist tab receipt");
    }
    return results;
  });
}

function _extractMcpTabMarker(url) {
  const match = String(url || "").match(/(?:[?#&])mcp-tab=([A-Za-z0-9_-]{12,})(?:[&#]|$)/);
  return match ? match[1] : "";
}

function _receiptForOwnedTab(sessionId, tab) {
  // A receipt is a capability to adopt and mutate this exact tab after a stateless
  // reconnect. Never reveal session A's capability to session B via list_tabs.
  if (!tab || !_isTabOwnedBySession(sessionId, tab.id)) return "";
  const token = _tokenByTabId.get(tab.id) || "";
  const record = _receiptByToken.get(token);
  if (!record || record.tabId !== tab.id) return "";
  return !tab.url || _receiptOrigin(tab.url) === record.receiptOrigin ? token : "";
}

function _mintMcpTabMarker() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function _withReceiptMutationLock(operation) {
  const previous = _receiptMutationTail;
  const current = previous.catch(() => {}).then(operation);
  const tail = current.then(() => undefined, () => undefined);
  _receiptMutationTail = tail;
  return current;
}

async function _issueTabReceipt(tab, options = {}) {
  if (!tab || !Number.isInteger(Number(tab.id))) return "";
  const tabId = Number(tab.id);
  return _withReceiptMutationLock(async () => {
    const receiptOrigin = String(options.receiptOrigin || _receiptOrigin(tab.url) || "");
    if (!receiptOrigin) return "";
    const browserEpoch = await _ensureBrowserSessionEpoch();
    const identityDigest = await _digestTabUrl(options.identityUrl ?? tab.url ?? "");
    const token = _mintMcpTabMarker();
    const oldToken = _tokenByTabId.get(tabId) || "";
    const oldRecord = oldToken ? _receiptByToken.get(oldToken) : null;
    const was = oldRecord ? [...(oldRecord.was || []), oldToken] : []; // the tab's receipts before this one
    if (was.length > 20) was.splice(1, 1); // the first one stays: that is the one an agent keeps
    const record = {
      token,
      was,
      tabId,
      windowId: Number(tab.windowId),
      browserEpoch,
      receiptOrigin,
      identityDigest,
      documentId: _pageOfTab.get(tabId) || oldRecord?.documentId || "",
      issuedAt: Date.now(),
    };
    if (oldToken) _receiptByToken.delete(oldToken);
    _receiptByToken.set(token, record);
    _tokenByTabId.set(record.tabId, token);
    try {
      await _persistOwnedTabs(true);
    } catch (error) {
      _receiptByToken.delete(token);
      // The global mutation queue makes this a CAS guard too: never restore over a newer token
      // if this function is ever called outside the serialized path in the future.
      if (_tokenByTabId.get(record.tabId) === token) {
        if (oldToken && oldRecord) {
          _receiptByToken.set(oldToken, oldRecord);
          _tokenByTabId.set(record.tabId, oldToken);
        } else {
          _tokenByTabId.delete(record.tabId);
        }
      }
      throw error;
    }
    return token;
  });
}

async function _refreshTabReceiptIdentity(tab) {
  return _withReceiptMutationLock(async () => {
    const token = _tokenByTabId.get(tab?.id);
    const record = token ? _receiptByToken.get(token) : null;
    if (!record || !tab) return;
    const nextIdentityDigest = await _digestTabUrl(tab.url || "");
    const previousWindowId = record.windowId;
    const previousIdentityDigest = record.identityDigest;
    if (previousWindowId === Number(tab.windowId) && previousIdentityDigest === nextIdentityDigest) return;
    record.windowId = Number(tab.windowId);
    record.identityDigest = nextIdentityDigest;
    // Deliberately keep receiptOrigin unchanged. A redirect may update identity for
    // locator-only getReceipt recovery, but never extends mutation authority.
    try {
      await _persistOwnedTabs(true);
    } catch (error) {
      record.windowId = previousWindowId;
      record.identityDigest = previousIdentityDigest;
      throw error;
    }
  });
}

async function _refreshAllReceiptIdentities() {
  return _withReceiptMutationLock(async () => {
    const updates = [];
    for (const [tabId, token] of [..._tokenByTabId]) {
      const record = _receiptByToken.get(token);
      if (!record) continue;
      const tab = await _ask(() => browser.tabs.get(tabId)).catch(() => null);
      if (!tab) continue;
      updates.push({
        record,
        previousWindowId: record.windowId,
        previousIdentityDigest: record.identityDigest,
        nextWindowId: Number(tab.windowId),
        nextIdentityDigest: await _digestTabUrl(tab.url || ""),
      });
    }
    for (const update of updates) {
      update.record.windowId = update.nextWindowId;
      update.record.identityDigest = update.nextIdentityDigest;
    }
    try {
      await _persistOwnedTabs(true);
    } catch (error) {
      for (const update of updates) {
        update.record.windowId = update.previousWindowId;
        update.record.identityDigest = update.previousIdentityDigest;
      }
      throw error;
    }
  });
}

// Each refusal names the check that failed. They used to share one sentence ("forged,
// stale, ambiguous, or not valid for this origin"), and the server appends getReceipt
// advice for an origin change to anything that says "not valid for this origin" — so a
// receipt this worker had simply never seen was told to rotate a tab that never moved.
async function _resolveReceiptTab(token, { allowOriginChange = false } = {}) {
  const normalized = String(token || "");
  const silent = () => {
    const missed = !_recordOf(normalized) && _recordOf(normalized, _missedReceipts);
    return missed && Date.now() - missed.missedSince < _LOOKED_FOR_MS;
  };
  if (silent()) { // outside the lock, so nobody else waits for this page
    const end = Date.now() + _PAGE_SAYS_LATE_MS;
    while (silent() && Date.now() < end) await sleep(100);
  }
  return _withReceiptMutationLock(async () => {
    if (!_recordOf(normalized) && !silent() && /^[A-Za-z0-9_-]{24,}$/.test(normalized)) {
      // Another worker instance may have minted it after this one hydrated: read the
      // shared envelope again before refusing (#143). Every mutation persists before it
      // returns, so nothing in memory is lost by rebuilding the maps from storage.
      await (async () => {
        if (_ownedTabsHydrationPromise) await _ownedTabsHydrationPromise.catch(() => {});
        _ownedTabsHydrated = false;
        await _hydrateOwnedTabs();
      })().catch(() => {});
    }
    if (silent()) {
      throw new Error("Tab safety: nothing ran. The Safari extension was started again, and the page of that receipt has not answered since, so it is not known which tab it is in. Repeat the call in a moment. If it stays so, open the page again with safari_new_tab.");
    }
    const record = _recordOf(normalized);
    if (!/^[A-Za-z0-9_-]{24,}$/.test(normalized) || !_isValidReceiptRecord(normalized, record)) {
      throw new Error("Tab safety: this extension has no record of that receipt. It was never issued by this extension, or it ended when its tab closed, when Safari restarted, or when the extension was started again and did not find its page any more (that page is open still, and out of reach). Open the tab again with safari_new_tab.");
    }
    const browserEpoch = await _ensureBrowserSessionEpoch();
    if (record.browserEpoch !== browserEpoch) {
      throw new Error("Tab safety: receipt belongs to an earlier browser session \u2014 Safari or the extension restarted after it was issued. Open the tab again with safari_new_tab.");
    }

    const allTabs = await _ask(() => browser.tabs.query({}));
    const direct = allTabs.find((tab) => tab.id === record.tabId) || null;
    if (!direct) throw new Error("Tab safety: the receipt's tab is closed. Open a new one with safari_new_tab.");
    const directDigest = await _digestTabUrl(direct.url || "");
    if (directDigest === record.identityDigest ||
      (_receiptByToken.get(_tokenByTabId.get(direct.id)) === record && _isTabOwnedByAnySession(direct.id))) {
      if (directDigest !== record.identityDigest) {
        const previousWindowId = record.windowId;
        const previousIdentityDigest = record.identityDigest;
        record.identityDigest = directDigest;
        record.windowId = direct.windowId;
        try {
          await _persistOwnedTabs(true);
        } catch (error) {
          record.windowId = previousWindowId;
          record.identityDigest = previousIdentityDigest;
          throw error;
        }
      }
    } else {
      throw new Error("Tab safety: the receipt's tab has moved to a different page and no MCP session owns it any more. Open the tab again with safari_new_tab.");
    }

    const currentOrigin = _receiptOrigin(direct.url);
    // index.js keys its getReceipt advice on "not valid for this origin"; keep that phrase here only.
    // A tab without an address has no page, so there is nothing yet that it could be wrong for.
    if (!allowOriginChange && direct.url && currentOrigin !== record.receiptOrigin) {
      throw new Error("Tab safety: receipt is not valid for this origin.");
    }
    return direct;
  });
}

function _addOwnedTab(sessionId, tabId, { stored = true } = {}) {
  return _withReceiptMutationLock(async () => {
    const sid = sessionId || _DEFAULT_SESSION;
    if (!_sessionOwnedTabs.has(sid)) _sessionOwnedTabs.set(sid, new Set());
    _sessionOwnedTabs.get(sid).add(tabId);
    return stored ? _persistOwnedTabs() : [];
  });
}

function _removeOwnedTab(sessionId, tabId) {
  return _withReceiptMutationLock(async () => {
    const sid = sessionId || _DEFAULT_SESSION;
    const set = _sessionOwnedTabs.get(sid);
    const hadOwnership = !!set?.has(tabId);
    const previousToken = _tokenByTabId.get(tabId);
    const previousRecord = previousToken ? _receiptByToken.get(previousToken) : null;
    if (set) set.delete(tabId);
    let revokedReceipt = false;
    if (!_isTabOwnedByAnySession(tabId)) {
      _tokenByTabId.delete(tabId);
      if (previousToken) _receiptByToken.delete(previousToken);
      revokedReceipt = true;
    }
    try {
      await _persistOwnedTabs(true);
    } catch (error) {
      if (set && hadOwnership) set.add(tabId);
      if (revokedReceipt && previousToken) {
        _tokenByTabId.set(tabId, previousToken);
        if (previousRecord) _receiptByToken.set(previousToken, previousRecord);
      }
      throw error;
    }
  });
}

function _isTabOwnedBySession(sessionId, tabId) {
  const sid = sessionId || _DEFAULT_SESSION;
  const set = _sessionOwnedTabs.get(sid);
  return set ? set.has(tabId) : false;
}

function _isTabOwnedByAnySession(tabId) {
  for (const set of _sessionOwnedTabs.values()) {
    if (set.has(tabId)) return true;
  }
  return false;
}

function _hasTabReceiptAuthority(sessionId, tabId, receiptResolved) {
  return receiptResolved === true || _isTabOwnedBySession(sessionId, tabId);
}

// The browser-run epoch lives only in storage.session. Safari clears that area at the
// browser-session boundary, so old local receipt envelopes cannot become valid again
// if tab ids are reused. Worker suspension keeps the session value; absence or API
// failure is terminal for authority rather than falling back to storage.local.

// Read-only commands that don't modify the page — allowed on any tab
const _readOnlyCommands = new Set([
  "list_tabs", "read_page", "read_file", "get_source", "snapshot", "accessibility_snapshot",
  "get_element", "query_all", "screenshot", "screenshot_element",
  "console_messages", "network_requests", "list_console_messages",
  "list_network_requests", "get_console_message", "get_network_request",
  "start_console", "start_network_capture", "network", "network_details",
  "console_filter", "performance_metrics", "css_coverage", "get_computed_style",
  "extract_images", "extract_links", "extract_meta", "extract_tables",
  "get_cookies", "local_storage", "session_storage",
  "get_indexed_db", "list_indexed_dbs", "detect_forms",
  "save_pdf", "analyze_page", "pointer",
]);

function _getSessionCache(sessionId) {
  const sid = sessionId || _DEFAULT_SESSION;
  if (!_sessionTabCache.has(sid)) {
    _pruneSessionCache();
    _sessionTabCache.set(sid, { tabId: null, tabUrl: null, time: 0 });
  }
  return _sessionTabCache.get(sid);
}

// Prune stale sessions, whenever a new one comes
function _pruneSessionCache() {
  const now = Date.now();
  for (const [sid, cache] of _sessionTabCache) {
    if (sid === _DEFAULT_SESSION) continue;
    // Remove sessions with no active tab that haven't been used in 5 min
    if (!cache.tabId && (now - cache.time) > SESSION_MAX_AGE_MS) {
      _sessionTabCache.delete(sid);
    }
  }
  // Hard cap: if still too many, remove oldest
  if (_sessionTabCache.size > MAX_SESSIONS) {
    const sorted = [..._sessionTabCache.entries()]
      .filter(([sid]) => sid !== _DEFAULT_SESSION)
      .sort((a, b) => a[1].time - b[1].time);
    while (_sessionTabCache.size > MAX_SESSIONS && sorted.length) {
      const [sid] = sorted.shift();
      _sessionTabCache.delete(sid);
    }
  }
}

// `turn`: the number of the command that asks. A slow navigation that ends after a later command
// chose another tab no longer takes the session back to its own.
function _setSessionTab(sessionId, tabId, tabUrl, turn = _commandTurn) {
  const cache = _getSessionCache(sessionId);
  if (cache.tabId && cache.tabId !== tabId && turn < (cache.turn || 0)) return;
  cache.turn = turn;
  cache.tabId = tabId;
  cache.tabUrl = tabUrl || cache.tabUrl;
  cache.time = Date.now();
}

// ========== WHAT HAPPENS TO THE TABS ==========
// Each of these events loads this script when it sleeps, and in a profile that a person uses too most of
// them are the person's. So it listens from its first command on and not before. What has happened to the
// agent's tabs until then is read from Safari together with the receipts (_hydrateOwnedTabs).
let _watchingTabs = false;
function _watchTabs() {
  if (_watchingTabs) return;
  _watchingTabs = true;
  browser.tabs.onRemoved.addListener(_onTabRemoved);
  browser.tabs.onUpdated.addListener(_onTabUpdated);
  browser.tabs.onRemoved.addListener((tabId) => _pointers.delete(tabId));
  browser.tabs.onUpdated.addListener(_onPointerPage);
}

function _onTabRemoved(tabId) {
  for (const known of [_hadPage, _wentBlank, _shutTabs, _pageOfTab]) known.delete(tabId);
  _statusSeen.delete(tabId);
  _ownPages.delete(tabId);
  _helpersInjected.delete(tabId);
  _injectionBlockedTabs.delete(tabId);
  _withReceiptMutationLock(async () => {
    // A cold worker can receive tab events before its durable maps are hydrated. Never
    // persist an empty in-memory state over valid receipts/ownership from the last worker.
    await _hydrateOwnedTabs();
    // Clean up any session that was tracking this tab
    for (const [sid, cache] of _sessionTabCache) {
      if (cache.tabId === tabId) {
        cache.tabId = null;
        cache.tabUrl = null;
      }
    }
    // Also remove from owned tabs — prevents stale ownership on externally closed tabs
    let known = false;
    for (const ownedSet of _sessionOwnedTabs.values()) known = ownedSet.delete(tabId) || known;
    const token = _tokenByTabId.get(tabId);
    known = _tokenByTabId.delete(tabId) || known;
    if (token) _receiptByToken.delete(token);
    // Not for a tab of the person, and not again for one that close_tab has already written off: the next
    // command would wait for that write.
    if (known) await _persistOwnedTabs();
  }).catch(() => {});
}

// When Safari last said that a tab loads or has loaded. It tells several events in one, so a quick load
// is a single event with the status "complete" (measured in Safari 27.3).
const _statusSeen = new Map(); // tab id -> time
// The tabs that show a page of Safari's own, with its address. Such a page does nothing and falls asleep, and on a
// busy Mac every question to it then takes seconds. What is known of it holds until Safari loads something there.
const _ownPages = new Map();
function _onTabUpdated(tabId, changeInfo, tab) {
  if (_hasPage(tab)) _hadPage.add(tabId);
  if (changeInfo.status) {
    _wentBlank[_hasPage(tab) ? "delete" : "add"](tabId);
    _statusSeen.set(tabId, Date.now());
    _ownPages.delete(tabId);
    _helpersInjected.delete(tabId);
    // A new page may well allow injection — never keep a tab downgraded across
    // navigations, or one hardened page would permanently slow that tab.
    _injectionBlockedTabs.delete(tabId);
  }
  if (!changeInfo.url) return;
  _addressWaiters.get(tabId)?.();
  _hydrateOwnedTabs().then(() => {
    if (!_tokenByTabId.has(tabId)) return null;
    return tab && tab.id === tabId
      ? tab
      : _ask(() => browser.tabs.get(tabId)).catch(() => null);
  }).then((resolved) => {
    if (resolved) return _refreshTabReceiptIdentity(resolved);
  }).catch(() => {});
}

// Remembers which profile this is, "" when nobody knows. Whoever has found out does not wait for it.
function _noteProfile(name) {
  _ask(() => (name
    ? browser.storage.local.set({ mcpVerifiedProfile: name })
    : browser.storage.local.remove("mcpVerifiedProfile"))).catch(() => {});
}

// Verify this extension instance is running in the expected profile.
// Safari extensions see only their own profile's windows/tabs.
// If the server expects a specific profile but this worker's windows don't match, we're in the wrong profile.
// `over` is asked after every step, and says when the attempt that wants to know has been given up.
// null: only with access to websites could it be told.
const _TITLE_BACK_MS = 10000; // more than the server and the page may take together
async function _verifyProfileMatch(expectedProfile, over = () => false) {
  const bridgeUrl = HTTP_URL;
  try {
    const expected = _canonicalProfileName(expectedProfile);
    let allWindows = await _ask(() => browser.windows.getAll());
    if (over()) return false;
    const stored = await _ask(() => browser.storage.local.get("mcpVerifiedProfile")).catch(() => ({}));
    if (over()) return false;
    const storedProfile = _canonicalProfileName(stored.mcpVerifiedProfile);
    // No window in this profile → it cannot be the profile the server drives, and probing
    // would have to create one. Only a worker that this profile previously proved may
    // reconnect windowless; new_tab can then use browser.windows.create() with
    // focused:false inside that same verified profile.
    if (!allWindows.length) return !!expected && storedProfile === expected;
    // Check if any window's tab titles contain the profile name pattern "ProfileName —"
    // Safari profile windows show: "ProfileName — Tab Title" in window name
    // But the extension only sees its OWN profile's windows, so we check if tabs exist at all.
    // The key insight: if this extension is in the personal profile, it will see personal windows.
    // We use a stored marker to identify which profile this extension belongs to.
    if (storedProfile) {
      if (storedProfile === expected) {
        // Migrate old values such as "wrong:<profile> — <tab title>" in place.
        if (stored.mcpVerifiedProfile !== expected) {
          _noteProfile(expected);
        }
        return true;
      }
      return false;
    }

    // First time: identify this worker's profile without creating a tab. A temporary
    // tab-creation probe used to make a tab appear and disappear in the user's
    // personal window on every transient verification failure. Instead, stamp a nonce
    // into the title of an existing background tab, let the server locate that window,
    // and restore the original title in finally. Prefer inactive web tabs so even the
    // short-lived title change stays out of the user's current page.
    if (!(await _sitesAllowed())) {
      console.log("Safari MCP: which profile this is can only be told with access to websites \u2014 rejecting for now");
      return null;
    }
    if (over()) return false;
    allWindows = await _ask(() => browser.windows.getAll({ populate: true }));
    const nonce = `mcp-profile-check-${Date.now()}`;
    const candidateTabs = allWindows
      .flatMap(window => window.tabs || [])
      .filter(tab => Number.isInteger(tab.id) && /^(https?|file):/i.test(String(tab.url || "")))
      .sort((a, b) => Number(a.active) - Number(b.active));
    let checkTab = null;
    let previousTitle = "";
    for (const candidate of candidateTabs) {
      if (over()) return false;
      try {
        const injected = await _withInjectionDeadline(browser.scripting.executeScript({
          target: { tabId: candidate.id },
          func: (marker, until, ms) => {
            if (Date.now() > until) return { applied: false }; // nobody waits for this any more
            // Perhaps an earlier check is not over yet. Its marker is not the title of this page.
            const title = /^mcp-profile-check-\d+$/.test(document.title) ? globalThis.__mcpTitle ?? "" : document.title;
            globalThis.__mcpTitle = title; // in the world of the extension, which the page does not see
            document.title = marker;
            // This answer can get lost, and so can the call that puts the title back. Then the page does it.
            setTimeout(() => { if (document.title === marker) document.title = title; }, ms);
            return { applied: document.title === marker, title };
          },
          args: [nonce, Date.now() + MAIN_WORLD_INJECT_MS, _TITLE_BACK_MS],
        }));
        const probe = injected?.[0]?.result;
        if (probe?.applied) {
          checkTab = candidate;
          previousTitle = typeof probe.title === "string" ? probe.title : "";
          break;
        }
      } catch (_) {
        // Restricted/internal pages cannot be scripted; try another existing tab.
      }
    }
    if (!checkTab) {
      console.log("Safari MCP: no existing injectable tab for profile verification \u2014 rejecting without opening a tab");
      return false;
    }

    // Ask the server to verify which profile has this nonce
    let verifyRes;
    try {
      verifyRes = await _bridgeFetch(`${bridgeUrl}/verify-profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce, expectedProfile }),
        signal: AbortSignal.timeout(5000),
      });
    } finally {
      // Restore only if this is still the same document and still carries our marker.
      // If the page navigated while verification ran, leave its new title untouched.
      await _withInjectionDeadline(browser.scripting.executeScript({
        target: { tabId: checkTab.id },
        func: (marker, title) => {
          if (document.title === marker) document.title = title;
        },
        args: [nonce, previousTitle],
      })).catch(() => {});
    }

    if (verifyRes && verifyRes.ok) {
      let result;
      try {
        result = await verifyRes.json();
      } catch {
        console.warn("Safari MCP: profile verification response invalid JSON \u2014 rejecting");
        return false;
      }
      const detectedProfile = _canonicalProfileName(result.actualProfile);
      if (result.match || detectedProfile === expected) {
        _noteProfile(expected);
        return true;
      } else {
        // Persist only a positive identity for this extension instance. "notfound" and
        // transient Apple Events errors are not identities and must not poison retries.
        _noteProfile(detectedProfile);
        return false;
      }
    }
    // Verification endpoint not available or non-200 — reject to be safe
    console.log("Safari MCP: profile verification inconclusive \u2014 rejecting connection");
    return false;
  } catch (err) {
    console.warn("Safari MCP: profile verification error:", err.message, "\u2014 rejecting connection");
    return false; // Reject on error — better to miss extension than operate in wrong profile
  }
}

// Discover which windowId belongs to the target profile.
// Safari extensions are per-profile — browser.windows/tabs APIs only see this profile's windows.
// We still need to pin _profileWindowId so commands don't drift to wrong window on focus changes.
async function _discoverProfileWindow(over = () => false) {
  if (!_targetProfile) return;
  try {
    // Try to restore from storage first (survives service worker restart)
    if (!_profileWindowId) {
      try {
        const stored = await _ask(() => browser.storage.local.get("mcpProfileWindowId"));
        if (over()) return;
        if (stored.mcpProfileWindowId) {
          // Verify the window still exists
          const win = await _ask(() => browser.windows.get(stored.mcpProfileWindowId)).catch(() => null);
          if (over()) return;
          if (win) {
            _profileWindowId = stored.mcpProfileWindowId;
            console.log("Safari MCP: profile window restored from storage:", _profileWindowId);
            return;
          }
        }
      } catch (_) {}
    }

    const allWindows = await _ask(() => browser.windows.getAll());
    if (over()) return;
    if (allWindows.length === 1) {
      _profileWindowId = allWindows[0].id;
    } else {
      const focused = allWindows.find(w => w.focused);
      _profileWindowId = focused ? focused.id : allWindows[0].id;
    }
    // Persist for service worker restarts
    browser.storage.local.set({ mcpProfileWindowId: _profileWindowId }).catch(() => {});
    console.log("Safari MCP: profile window:", _profileWindowId);
  } catch (err) {
    console.warn("Safari MCP: _discoverProfileWindow error:", err.message);
  }
}

async function _getReceiptTargetTab(sessionId) {
  const sid = sessionId || _DEFAULT_SESSION;
  const cache = _getSessionCache(sid);

  // getReceipt is the recovery point after an OAuth redirect invalidates the old
  // origin-bound receipt. Prefer only a concrete tab this exact session already owns,
  // even if the redirect took longer than TAB_CACHE_MS or the tab lives in another
  // Safari window. This does not grant ownership or discover tabs by URL.
  if (cache.tabId && _isTabOwnedBySession(sid, cache.tabId)) {
    try {
      const cachedId = cache.tabId;
      const cached = await _ask(() => browser.tabs.get(cachedId));
      if (cached) {
        _adoptWindowForSession(sid, cached.windowId);
        _setSessionTab(sid, cached.id, cached.url || "");
        return cached;
      }
    } catch {
      cache.tabId = null;
      cache.tabUrl = null;
    }
  }

  const ownedIds = _sessionOwnedTabs.get(sid);
  if (ownedIds && ownedIds.size) {
    for (const ownedId of [...ownedIds].reverse()) {
      let ownedTab = null;
      try { ownedTab = await _ask(() => browser.tabs.get(ownedId)); }
      catch { ownedIds.delete(ownedId); continue; }
      if (!ownedTab || !_isTabOwnedBySession(sid, ownedTab.id)) continue;
      _adoptWindowForSession(sid, ownedTab.windowId);
      _setSessionTab(sid, ownedTab.id, ownedTab.url || "");
      return ownedTab;
    }
  }

  // Preserve first-command/read-only compatibility. The authority check in
  // handleCommand still rejects getReceipt unless this fallback is already owned.
  return getTargetTab(null, sid);
}

async function getTargetTab(_unusedReceipt, sessionId) {
  const cache = _getSessionCache(sessionId);
  // Resolve against THIS session's window; falls back to the shared one when the
  // session has not opened a tab yet, so first-command behaviour is unchanged.
  const winId = _windowForSession(sessionId);

  // PRIORITY 1: This session's cached tab from new_tab/switch_tab/navigate
  if (cache.tabId && (Date.now() - cache.time) < TAB_CACHE_MS) {
    try {
      const cachedId = cache.tabId;
      const cached = await _ask(() => browser.tabs.get(cachedId));
      if (cached && (!winId || cached.windowId === winId)) return cached;
    } catch { cache.tabId = null; }
  }

  // PRIORITY 2: a tab this session actually owns. URL matching is deliberately absent:
  // duplicate/signed/redirected URLs are data, never an ownership capability.
  // With several Claude sessions sharing one Safari profile, "the active tab" is
  // whatever another session (or the user) last brought to the front — measured
  // 23.8.26: commands landed on a parallel session's Telegram tab mid-run, and the
  // ownership guard then rejected them. A session that owns tabs must never be handed
  // someone else's page; prefer its own most recent live one. Sessions that own
  // nothing still fall through to the active tab below, so first-command flows and
  // read-only helpers behave exactly as before.
  const ownedIds = _sessionOwnedTabs.get(sessionId || _DEFAULT_SESSION);
  if (ownedIds && ownedIds.size) {
    for (const ownedId of [...ownedIds].reverse()) {
      let ownedTab = null;
      try { ownedTab = await _ask(() => browser.tabs.get(ownedId)); }
      catch { ownedIds.delete(ownedId); continue; } // closed since — forget it
      if (!ownedTab) { ownedIds.delete(ownedId); continue; }
      if (winId && ownedTab.windowId !== winId) continue;
      _setSessionTab(sessionId, ownedTab.id, ownedTab.url || "");
      return ownedTab;
    }
  }

  // PRIORITY 3: Active tab of the profile window (no session bias)
  if (winId) {
    const tabs = await _ask(() => browser.tabs.query({ active: true, windowId: winId }));
    if (tabs[0]) return tabs[0];
    console.warn("Safari MCP: profile window has no active tab, re-discovering...");
    await _discoverProfileWindow();
    if (winId) {
      const retryTabs = await _ask(() => browser.tabs.query({ active: true, windowId: winId }));
      if (retryTabs[0]) return retryTabs[0];
    }
  }
  return getActiveTab();
}

async function getActiveTab() {
  // Prefer profile window if known
  const windowId = _profileWindowId;
  if (windowId) {
    const tabs = await _ask(() => browser.tabs.query({ active: true, windowId }));
    if (tabs[0]) return tabs[0];
  }
  const tabs = await _ask(() => browser.tabs.query({ active: true, currentWindow: true }));
  if (!tabs[0]) throw new Error("No active tab");
  return tabs[0];
}

// Which tabs have the deep query helpers in their page, and when that page was born, which tells it from every other one
// (_onTabRemoved and _onTabUpdated clean up).
const _helpersInjected = new Map();

// How long an action that reached the page may wait for its answer. A heavy page is busy for a few
// seconds and then does what it was sent; a page with an open dialog never gets to it.
const _PAGE_ANSWER_MS = 10000;
// The server looks for "(the page is not answering)" and then does not act a second time.
const _PAGE_SILENT = "it was sent, and there is no answer (the page is not answering). It waits in the page and may still " +
  "run, so check the page before repeating it. A dialog of the page (confirm, alert, prompt) may be open";
const _ANSWER_LOST = "the page took it, and its answer has not come (the page is not answering). It may have been done, so look at the page before repeating it";
// The page that was given something to do is not in the tab any more. In Safari's own words for a page it lets nobody into,
// so that _inItsPage asks the next page what only reads, and tells the caller of everything else.
const _PAGE_GONE = "This extension does not have access to this tab: its page has gone";

async function sendContentCommand(tabId, type, payload, timeoutMs = 1500) {
  // A busy page takes the message after the wait below has ended, when the fallback is
  // already in line to do the same click or fill (#270). Whichever gets there first claims
  // this id in the page, the way evaluate's paths claim a runId (see _evalRunner), and the
  // other leaves it alone.
  payload = { ...payload, commandId: crypto.randomUUID() };
  let reply = null; // stays readable after the wait: a late bridge still answers
  const send = async () => {
    let timer;
    reply = browser.tabs.sendMessage(tabId, { type, payload });
    return Promise.race([
      reply,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(type + " bridge timed out")), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  };

  try {
    const initial = await send();
    if (initial !== undefined && initial !== null) return initial;
    throw new Error(type + " bridge returned no result");
  } catch (_) {
    // Reloading/updating a Safari extension invalidates content-script listeners in
    // already-open tabs. Safari 18 also fails to return responses from listeners
    // injected into such a tab. The page is then handed the same hand (hand.js) for later:
    // it returns BEFORE it acts, so page-listener exceptions cannot be misreported as
    // an executeScript failure, and a filled form survives an extension repair.
    // The target is looked for before it returns, though: a miss must reach the caller,
    // which asks the frames and the closed shadow roots, instead of being "Scheduled"
    // for an action that can never find its element.
    const hand = (more) => execInTabIsolated(mcpHand, [{ ...payload, do: type.slice("mcp-content-".length), later: true, ...more }], tabId);
    const late = () => Promise.race([Promise.resolve(reply).catch(() => null), sleep(timeoutMs)]);
    let outcome = await hand();
    if (outcome?.moved) {
      // The bridge of this page has not heard of the order. Either it belongs to the next page, which was not meant, or
      // the page is open since before the extension was renewed, and its bridge hears nothing any more.
      if (await _contentBridgeListening(tabId, true)) {
        const answer = await late();
        if (answer) return answer;
        throw new Error(_PAGE_GONE);
      }
      outcome = await hand({ deaf: true });
    }
    if (outcome?.taken) {
      // The bridge has dealt with it, so its own answer is the true one and right behind.
      const answer = await late();
      if (answer) return answer;
    } else if (outcome && !outcome.scheduled) {
      return outcome;
    }
    return {
      ok: true,
      result: "Scheduled " + type + " (unconfirmed): it runs at most once, and the page did not " +
        "report the outcome. Check the page before repeating it.",
    };
  }
}

// Every probe must fit inside the server's 30s command timeout with room to spare. Earlier
// values (8s each) added up to ~29s and the caller gave up first. evaluate waits this long
// for its injection to answer before bringing in the content bridge, within its own
// EVAL_BUDGET_MS.
const MAIN_WORLD_INJECT_MS = 3000;
// Tabs whose page gives no answer from its own world, while the extension's world beside it
// answers. Only the first command on such a page pays the wait that shows it; afterwards
// evaluate goes straight to the bridge and execInTab beside the page, which keeps these pages
// fast instead of merely working. Cleared when the tab navigates or closes, so a page that
// stops blocking injection is re-probed rather than downgraded forever - and when the
// injection answers after all (what it was given was merely slow).
const _injectionBlockedTabs = new Set();
// Same fact, keyed by origin: the per-tab set is cleared on every navigation, so a hardened
// SPA (business.facebook.com) re-paid the ~10s probe on the first evaluate after EACH
// navigate — 356 evaluates ≥10s in one week. An origin that blocked injection once is sent
// straight to the bridge for a few hours; a tab with no bridge clears it and re-probes.
const _injectionBlockedOrigins = new Map(); // origin → expiry (ms)
const _INJECTION_BLOCK_TTL_MS = 6 * 60 * 60 * 1000;
function _originKey(url) {
  try { return new URL(String(url || "")).origin; } catch { return ""; }
}
function _withInjectionDeadline(promise, ms = MAIN_WORLD_INJECT_MS, message = "MAIN world injection stalled") {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

// Safari's scripting.executeScript drops `undefined` entries from `args` and shifts every
// later argument left: a ref-only click probe `(selector, text, ref)` received the ref as
// its selector, and wait_for by text received its text as a selector. Every executor
// sends args through here; injected functions test these values with truthiness or
// `!= null`, so null carries the same meaning and keeps each argument in its position.
function _scriptArgs(args) {
  return Array.from(args || [], (value) => (value === undefined ? null : value));
}

// Runs func in the page, in its own world, and there only once. It used to go a second time, beside the
// page, whenever no answer came in time: one Enter submitted a form twice on a page that was only busy, and
// an action whose page went away meanwhile was done again in the next one.
//
// business.facebook.com (and other hardened SPAs) can leave a MAIN-world injection pending forever instead
// of rejecting it - measured 23.8.26: identical evaluate returns instantly on a 16,845-node Wikipedia page
// but never resolves there. Beside such a page, in the ISOLATED world, func finds the same DOM, only none of
// the page's own variables. Which way it goes is settled before it is sent, by the helpers: they go first.
async function execInTab(func, args = [], tabId = null, patience = MAIN_WORLD_INJECT_MS) {
  const id = tabId || (await getActiveTab()).id;
  const inject = (world, what, its = []) =>
    browser.scripting.executeScript({ target: { tabId: id }, world, func: what, args: its });
  /** Gives the page the helpers in one of the worlds, and says when it was born. Safari's refusal has the result null
   *  as well: a sealed page then passed for one that is silent, and evaluate waited 25 s for a bridge it does not have. */
  const help = async (world) => {
    const [first] = await inject(world, _deepQueryScript);
    return first?.error ? undefined : first?.result;
  };
  // Both worlds wait on the page's main thread, so this names a page that answers no injection
  // at all (a saturated web process), not just a MAIN-world problem.
  const silent = (then) => "injection stalled in both MAIN and ISOLATED worlds (the page is not answering). " + then;
  const beside = async () => {
    await _withInjectionDeadline(help("ISOLATED")).catch(() => {});
    return await _withInjectionDeadline(inject("ISOLATED", func, _scriptArgs(args)), _PAGE_ANSWER_MS, _PAGE_SILENT);
  };
  try {
    if (!_helpersInjected.has(id)) {
      const stalls = (error) => /injection stalled/.test(error?.message || "");
      let born = await _withInjectionDeadline(help("MAIN")).catch((error) => (stalls(error) ? null : undefined));
      if (born === null) {
        // Busy, or quiet about its own world alone? A page takes one thing after the other: when it has answered
        // beside it, it has come to the helpers too, and gives an answer about them at once if it ever does.
        await _withInjectionDeadline(help("ISOLATED"), MAIN_WORLD_INJECT_MS + patience, silent("Nothing was done in it"));
        born = await _withInjectionDeadline(help("MAIN"), MAIN_WORLD_INJECT_MS / 3).catch((error) => (stalls(error) ? null : undefined));
        if (born === null) _injectionBlockedTabs.add(id);
      }
      _helpersInjected.set(id, born);
    }

    let results;
    if (_injectionBlockedTabs.has(id)) {
      results = await beside();
    } else {
      const born = _helpersInjected.get(id);
      const main = inject("MAIN", func, _scriptArgs(args));
      try {
        results = await _withInjectionDeadline(main);
      } catch (mainErr) {
        if (!/injection stalled/.test(mainErr?.message || "")) throw mainErr;
        // Still in line on a busy page, still at work, or gone with its page? A question behind it tells.
        const behind = help("ISOLATED").then(async (now) => {
          await sleep(250); // room for MAIN's own answer to come through
          return { now };
        });
        results = await _withInjectionDeadline(Promise.race([main, behind]), patience,
          silent("What was sent waits in the page and may still run, so check the page before repeating it"));
        if (results.now && born && results.now !== born) throw new Error(_PAGE_GONE);
        if (!Array.isArray(results)) {
          results = await _withInjectionDeadline(main, _PAGE_ANSWER_MS, _ANSWER_LOST).catch((error) => {
            if (error.message === _ANSWER_LOST) {
              _injectionBlockedTabs.add(id);
              main.then(() => _injectionBlockedTabs.delete(id), () => {});
            }
            throw error;
          });
        }
      }
    }
    let first = results[0];
    // A page that was served sealed (Content-Security-Policy: sandbox) lets nothing into its own world, so
    // func has not run. Beside the page it works.
    if (first?.error && !_REFUSED.test(first.error) && await _scriptsGoIn(id, "MAIN") === "sealed") [first] = await beside();
    // Safari can report an injection exception on the result item instead of
    // rejecting executeScript(). Treating that as a successful `null` hid the
    // real click failure and triggered an unrelated AppleScript fallback.
    if (first?.error) throw new Error(first.error);
    return first?.result;
  } catch (err) {
    console.error("execInTab error on tabId=" + id + ":", err.message);
    // What is said here about a silent page is for the reader as it stands.
    throw /\(the page is not answering\)/.test(err.message) ? err : new Error("execInTab failed: " + err.message);
  }
}

// Event dispatch from Safari's MAIN injection world can inherit an exception from
// a page listener as the opaque "JavaScript extension error", even though normal
// browser event dispatch would only report that exception to the page console. The
// isolated world shares the same DOM/event path but keeps page exceptions from
// aborting the WebExtension command. Clicks need that boundary; reads and framework
// introspection continue to use MAIN through execInTab().
async function execInTabIsolated(func, args = [], tabId = null) {
  const id = tabId || (await getActiveTab()).id;
  const execute = () => _withInjectionDeadline(browser.scripting.executeScript({
    target: { tabId: id },
    world: "ISOLATED",
    func,
    args: _scriptArgs(args),
  }), _PAGE_ANSWER_MS, _PAGE_SILENT);
  try {
    let results;
    try {
      results = await execute();
    } catch (initialError) {
      const message = initialError?.message || String(initialError);
      const accessIsStillSettling =
        message.includes("does not have access to this tab") ||
        message.includes("Invalid call to scripting.executeScript");
      if (!accessIsStillSettling) throw initialError;

      // Safari can finish a background navigation before its WebExtension access
      // grant settles. A rejected executeScript call has not run page code, so one
      // bounded retry cannot duplicate a click or other DOM action.
      const tab = await _ask(() => browser.tabs.get(id)).catch(() => null);
      if (tab?.status === "loading") await waitForTabLoad(id, 3000).catch(() => {});
      await sleep(250);
      results = await execute();
    }
    const first = results[0];
    if (first?.error) throw new Error(first.error);
    return first?.result;
  } catch (err) {
    console.error("execInTabIsolated error on tabId=" + id + ":", err.message);
    throw /\(the page is not answering\)/.test(err.message) ? err : new Error("execInTabIsolated failed: " + err.message);
  }
}

// The sites that the person keeps agents out of (blocked-hosts.js on the server), as the last command
// brought them. The server stops a call at a tab that shows one. That another page shows such a site
// inside itself is known only here.
let _keptOut = [];

// Runs in a frame, beside its page. A frame without an address of its own (srcdoc, about:blank, blob:)
// belongs to the page that made it, and what a listed site shows inside itself belongs to that site.
// Safari lets no script into such a frame, so it does not answer for itself. `holds` is what the page
// around it says: the addresses it gave its frames.
const _whoseFrame = () => ({
  addresses: [location.href, self.origin, ...(location.ancestorOrigins || [])],
  shown: innerWidth > 1 && innerHeight > 1,
  holds: [...document.querySelectorAll("iframe, frame, embed, object")]
    .filter((one) => one.offsetWidth > 1 && one.offsetHeight > 1).map((one) => one.src || one.data || ""),
});

// The listed site that one of these addresses is of, if any.
function _listedSite(addresses = []) {
  const hosts = addresses.map((address) => {
    try { return new URL(String(address).replace(/^blob:/i, "")).hostname.replace(/\.$/, ""); } catch { return ""; }
  });
  return _keptOut.find((one) => hosts.some((host) => host === one || host.endsWith("." + one)));
}

// Every frame of a tab, with the listed site that it belongs to, if any.
async function _askWhoseFrames(tabId) {
  const frames = await _runInFrames({ tabId, allFrames: true }, "ISOLATED", _whoseFrame);
  return frames.map(({ frameId, result, error }) => (
    { frameId, error, site: _listedSite(result?.addresses), shown: result?.shown, holds: _listedSite(result?.holds) }
  ));
}

// The listed site that a page shows inside itself, if any. Null: Safari let nobody ask the page.
async function _shownInside(tabId) {
  try {
    return (await _askWhoseFrames(tabId)).map(({ shown, site, holds }) => (shown && (site || holds)) || undefined).find(Boolean);
  } catch {
    return null;
  }
}

// One script in the frames of a tab. Safari hands the answers over as the frames finish, so in another order
// each time. Here the page's own comes first and its frames follow as they were made: what is taken from the
// first that has it, or joined to one text, is then the same each time.
async function _runInFrames(target, world, func, args = []) {
  const answers = await _withInjectionDeadline(browser.scripting.executeScript({ target, world, func, args: _scriptArgs(args) }));
  return answers.sort((a, b) => (a.frameId || 0) - (b.frameId || 0));
}

// Execute one function in every document while keeping the same bounded MAIN →
// ISOLATED recovery used by execInTab.  The previous unbounded MAIN-only path could
// consume the entire 30s command timeout on one heavy iframe and make a healthy
// extension look disconnected.
async function _executeInFrames(target, func, args) {
  try {
    const answers = await _runInFrames(target, "MAIN", func, args);
    // Into the own world of a page or a frame that is sealed (sandbox) Safari lets nothing, and beside it
    // it does. The messages of a webmail are shown in such frames.
    const sealed = answers.filter(({ frameId, error }) => error && Number.isInteger(frameId) && !_REFUSED.test(error));
    if (!sealed.length) return answers;
    const beside = await _runInFrames({ tabId: target.tabId, frameIds: sealed.map(({ frameId }) => frameId) }, "ISOLATED", func, args)
      .catch(() => []);
    return answers.map((one) => beside.find(({ frameId, error }) => frameId === one.frameId && !error) || one);
  } catch (mainError) {
    console.warn("Safari MCP: all-frame MAIN injection failed, retrying ISOLATED on tabId=" + target.tabId + ": " + (mainError?.message || String(mainError)));
    try {
      return await _runInFrames(target, "ISOLATED", func, args);
    } catch (isolatedError) {
      throw new Error("all-frame injection failed: " + (isolatedError?.message || String(isolatedError)));
    }
  }
}

// The way into the frames of a tab. Where the person keeps agents out of sites, each frame is asked
// first whose it is, and one of such a site gets no function: its answer is an error that says why.
async function _executeAllFrames(func, args = [], tabId = null) {
  const id = tabId || (await getActiveTab()).id;
  const answers = _keptOut.length
    ? await _executeWhereAllowed(id, func, args)
    : await _executeInFrames({ tabId: id, allFrames: true }, func, args);
  // Safari let nobody into the page itself: "nothing was found" would be no answer about it.
  const own = answers.find(({ frameId }) => !frameId);
  if (own?.error && _REFUSED.test(own.error)) throw new Error(own.error);
  return answers;
}
async function _executeWhereAllowed(id, func, args) {
  const answers = await Promise.all((await _askWhoseFrames(id)).map(async ({ frameId, site, error }) => {
    if (site) {
      return [{ frameId, error: `BLOCKED: nothing ran there. The person at this Mac keeps agents out of ${site}. Do not look for another way in. ` +
        "Go on without that part of the page, or say what you needed there." }];
    }
    if (error) return [{ frameId, error: String(error) }];
    try {
      return await _executeInFrames({ tabId: id, frameIds: [frameId] }, func, args);
    } catch (failed) {
      if (frameId === 0) throw failed;
      return [{ frameId, error: failed?.message || String(failed) }];
    }
  }));
  return answers.flat();
}

// Mutating fallbacks must never broadcast an action to every frame or retry it after
// an ambiguous executeScript rejection. First locate one frame with a read-only probe,
// then dispatch once to that concrete frame in ISOLATED world — or in MAIN when the probe
// answers "MAIN", because its match sits in a closed shadow root ISOLATED cannot reach.
// If the one dispatch has an unknown outcome, fail terminally so a caller can verify
// state before retrying.
async function execInFirstMatchingFrameMutating(matchFunc, matchArgs, func, args, tabId = null, ms = MAIN_WORLD_INJECT_MS) {
  const id = tabId || (await getActiveTab()).id;
  const matches = await _executeAllFrames(matchFunc, matchArgs, id);
  const first = (...answers) => matches.find((entry) => !entry?.error && answers.includes(entry?.result));
  // "WITHIN": in a frame of that one. Safari lets no script into a frame without an address (srcdoc), so it is worked
  // in from the page around it. Any other frame has answered for itself.
  const match = first(true, "MAIN") || first("WITHIN");
  if (!match) return null;
  if (!Number.isInteger(match.frameId)) {
    throw new Error("Matched frame has no stable frameId; refusing mutating iframe fallback");
  }

  try {
    const results = await _withInjectionDeadline(browser.scripting.executeScript({
      target: { tabId: id, frameIds: [match.frameId] },
      world: match.result === "MAIN" ? "MAIN" : "ISOLATED",
      func,
      args: _scriptArgs(args),
    }), ms);
    const [answer] = results;
    if (answer?.error) throw new Error(answer.error);
    return answer?.result;
  } catch (error) {
    throw new Error("Mutating iframe injection outcome is unknown; refusing automatic retry: " + (error?.message || String(error)));
  }
}

// Chooses in a native list, in the page or in a frame of it. Safari serializes it into the page,
// so the rule stands in it as a copy of choose-option.js, where it is explained.
function _chooseInList(selector, wanted, probe) {
  const shadowOf = window.__mcpGetShadowRoot || ((host) => host.shadowRoot);
  // The first one that shows, else the first, as for a click (firstShown in hand.js).
  const inside = (root) => {
    const all = [];
    const look = (place) => {
      all.push(...place.querySelectorAll(selector));
      for (const host of place.querySelectorAll("*")) if (shadowOf(host)) look(shadowOf(host));
    };
    look(root);
    const shows = (el) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    return all.find(shows) || all.find((el) => el.type !== "hidden") || all[0] || null;
  };
  try { document.dispatchEvent(new InputEvent("__mcp_ref", { data: selector, cancelable: true })); } catch (_) {} // a page can have an InputEvent of its own that is no event
  const list = inside(document);
  if (probe) {
    if (!list) return false;
    for (let root = list.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      if (root.mode === "closed") return "MAIN";
    }
    return true;
  }
  if (!list) return "Element not found: " + selector;

  function chooseOption(el, wanted) {
    if (el.tagName !== "SELECT") {
      return `Nothing was chosen: this is no native list but a ${el.tagName}. Click it, then click the option`;
    }
    if (el.matches(":disabled")) return "Nothing was chosen: this list is disabled";
    const options = Array.from(el.options);
    const words = (o) => (o.label || o.text || "").replace(/\s+/g, " ").trim();
    const off = (o) => o.disabled || (o.parentElement.tagName === "OPTGROUP" && o.parentElement.disabled);
    /* LinkedIn writes "2-10" with direction marks and another dash, which nobody who asks can see. */
    const plain = (s) => String(s).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
      .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-").replace(/\s*-\s*/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
    const apart = (s) => " " + plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
    const told = (list) => list.slice(0, 40).map((o) => words(o).substring(0, 60) + (off(o) ? " (disabled)" : "")).join(" | ") +
      (list.length > 40 ? ` | and ${list.length - 40} more` : "");
    const want = plain(wanted);
    let found = options.find((o) => o.value === String(wanted)) ||
      options.find((o) => plain(words(o)) === want) || options.find((o) => plain(o.value) === want);
    if (!found && apart(want).trim()) {
      const near = options.filter((o) => {
        const has = apart(words(o));
        return o.value !== "" && has.trim() && !off(o) && (has.includes(apart(want)) || apart(want).includes(has));
      });
      if (near.length > 1) return `Nothing was chosen: "${wanted}" fits more than one option: ${told(near)}`;
      found = near[0];
    }
    if (!found) {
      const alike = options.length > 40 ? options.filter((o) => plain(words(o)).charAt(0) === want.charAt(0)) : options;
      return `Nothing was chosen: this list has no "${wanted}". It has: ${told(alike.length ? alike : options)}` +
        (alike.length && alike.length < options.length ? ` (${options.length} options in all)` : "");
    }
    if (off(found)) return `Nothing was chosen: "${words(found)}" is disabled. The list has: ${told(options)}`;
    el.focus();
    el.selectedIndex = found.index;
    /* Leaving the field makes a form check it, but a dialog may take that for a click outside. */
    for (const type of el.closest('[role="dialog"]') ? ["input", "change"] : ["input", "change", "blur", "focusout"]) {
      el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
    }
    return `Selected: "${words(found)}" (${found.value === words(found) ? "" : `value ${found.value || "empty"}, `}index ${found.index})`;
  }

  return chooseOption(list, wanted);
}

async function chooseInTab(tabId, selector, wanted) {
  const result = await execInTab(_chooseInList, [selector, wanted], tabId);
  if (typeof result !== "string" || !result.startsWith("Element not found")) return result;
  return await execInFirstMatchingFrameMutating(_chooseInList, [selector, wanted, true], _chooseInList, [selector, wanted], tabId) || result;
}

// How safari_scroll_to_element finds a text. Both functions stand here as copies of scroll-to-text.js, where they are
// explained: Safari serializes the first one into the page.
function lookForText(text, block) {
  /* As a person reads: a line break or several spaces are one space, and marks that nobody sees are nothing. */
  const plain = (s) => s.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ");
  const want = plain(String(text)).trim();
  const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
  const holderOf = (node) => node.parentElement || node.getRootNode().host || node.ownerDocument.defaultView?.frameElement;
  /* What a web component was given stands where the component puts it. */
  const around = (el) => el.assignedSlot || holderOf(el);
  /* Every word of the page in its order, with a border between the pieces it is made of, and whatever may scroll. */
  const nodes = [], starts = [], rooms = new Set();
  let all = "";
  const walk = (parent) => {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) {
        const words = plain(node.data);
        if (!words) continue;
        nodes.push(node);
        starts.push(all.length + 1);
        all += "\u0001" + words;
      } else if (node.nodeType === 1 && !/^(?:script|style|noscript|template|textarea)$/i.test(node.nodeName)) {
        if (node.clientHeight > 99) rooms.add(node);
        const inside = shadowOf(node);
        if (inside) walk(inside);
        if (/^i?frame$/i.test(node.nodeName) && node.clientHeight > 1) enter(node.contentDocument);
        walk(node);
      }
    }
  };
  const enter = (its) => {
    if (!its?.body) return;
    rooms.add(its.scrollingElement || its.documentElement).add(its.body);
    walk(its.body);
  };
  enter(document);

  const place = (at) => {
    let i = starts.length - 1;
    while (starts[i] > at) i--;
    const { data } = nodes[i];
    let from = 0, to = data.length - 1;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (plain(data.slice(0, middle + 1)).length > at - starts[i]) to = middle; else from = middle + 1;
    }
    return { node: nodes[i], at: from };
  };
  const isDrawn = (range, holder) => {
    const box = range.getBoundingClientRect();
    let el = holder;
    while (el && getComputedStyle(el).display === "contents") el = around(el);
    return box.width > 0 && box.height > 0 && !/hidden|collapse/.test(getComputedStyle(holder).visibility) && el?.checkVisibility?.() !== false;
  };
  /* Inside the window, and not cut off or folded to nothing by what holds the words. */
  const inSight = (range, holder) => {
    const view = holder.ownerDocument.defaultView;
    let { left, right, top, bottom } = range.getBoundingClientRect();
    const cut = (room) => {
      left = Math.max(left, room.left);
      right = Math.min(right, room.right);
      top = Math.max(top, room.top);
      bottom = Math.min(bottom, room.bottom);
    };
    cut({ left: 0, right: view.innerWidth, top: 0, bottom: view.innerHeight });
    let placed = "";
    for (let el = holder; el && !/^(?:body|html)$/i.test(el.nodeName) && placed !== "fixed"; el = around(el)) {
      const { overflowX, position, display } = getComputedStyle(el);
      /* What is placed elsewhere on the page is not cut off by the element it is written in. */
      if (placed === "absolute" && position === "static") continue;
      if (/hidden|clip|auto|scroll/.test(overflowX) && display !== "inline") cut(el.getBoundingClientRect());
      placed = position;
    }
    return right - left >= 2 && bottom - top >= 2;
  };
  const bring = (range, el, holder) => {
    const stood = [];
    for (let up = el; up; up = around(up)) stood.push([up, up.scrollLeft, up.scrollTop]);
    el.scrollIntoView({ block: block || "center", inline: "nearest", behavior: "instant" });
    /* The words may stand far down in one long block, as in a log or a letter. */
    const its = el.ownerDocument, view = its.defaultView;
    for (let up = el; up && up.ownerDocument === its; up = around(up)) {
      const isPage = up === its.documentElement;
      if (!isPage && (up.scrollHeight - up.clientHeight < 2 || getComputedStyle(up).overflowY === "visible")) continue;
      const box = range.getBoundingClientRect(), room = isPage ? { top: 0, bottom: view.innerHeight } : up.getBoundingClientRect();
      if (box.top >= room.top && box.bottom <= room.bottom) continue;
      (isPage ? view : up).scrollBy({ top: (box.top + box.bottom - room.top - room.bottom) / 2, behavior: "instant" });
    }
    if (inSight(range, holder)) return true;
    /* A place that no scrolling reaches. The page goes back to where it stood, and the search goes on from there. */
    for (const [up, left, top] of stood) if (up.scrollLeft !== left || up.scrollTop !== top) up.scrollTo({ left, top, behavior: "instant" });
    return false;
  };

  const letters = [...want].map((c) => (c === " " ? "[ \u0001]+" : c.replace(/[\\^$.*+?()[\]{}|]/, "\\$&")));
  const wanted = new RegExp(letters.join("\u0001*"), "gi");
  let hidden = false;
  for (let hit; want && (hit = wanted.exec(all)); wanted.lastIndex = hit.index + 1) {
    const before = all[hit.index - 1] || "", after = all[hit.index + hit[0].length] || "";
    /* "Order 15" does not mean "Order 150". */
    if (/\d\d/.test(before + want[0]) || /\d\d/.test(want.slice(-1) + after)) continue;
    const first = place(hit.index), last = place(hit.index + hit[0].length - 1);
    const holder = holderOf(first.node);
    /* What the page shows as "SIGN IN" may be written "Sign in". Otherwise large and small letters are as asked for. */
    if (hit[0].replaceAll(" ", "").replaceAll("\u0001", "") !== want.replace(/ /g, "") && !/case|capitalize/.test(getComputedStyle(holder).textTransform)) continue;
    const range = holder.ownerDocument.createRange();
    range.setStart(first.node, first.at);
    if (first.node.getRootNode() === last.node.getRootNode()) range.setEnd(last.node, last.at + 1);
    else range.setEnd(first.node, first.node.data.length);
    const el = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : holder;
    if (!isDrawn(range, holder) || !bring(range, el, holder)) {
      hidden = true;
      continue;
    }
    const words = plain(el.textContent).trim(), at = words.indexOf(want), from = at > 30 ? at - 15 : 0;
    return { found: (from ? "..." : "") + words.slice(from, from + 50).trim() };
  }

  /* Not here yet. A dialog over the page is scrolled before the page, and a large list before a small one. A page that
     is not meant to scroll comes last. */
  let over = document.elementFromPoint?.(innerWidth / 2, innerHeight / 2);
  while (over && getComputedStyle(over).position !== "fixed") over = around(over);
  const isPage = (el) => el === (el.ownerDocument.scrollingElement || el.ownerDocument.documentElement);
  const isShut = (el) => isPage(el) && [el.ownerDocument.documentElement, el.ownerDocument.body].some((one) => /hidden|clip/.test(getComputedStyle(one).overflowY));
  const above = [...rooms].some((el) => el.scrollTop > 0);
  const below = [...rooms].filter((el) => el.scrollHeight - el.clientHeight - el.scrollTop > 1 && (isPage(el) || /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)))
    .map((el) => ({ el, turn: (over && !over.contains(el) ? 2 : 0) + (isShut(el) ? 1 : 0), size: el.clientWidth * el.clientHeight }))
    .sort((a, b) => a.turn - b.turn || b.size - a.size);
  for (const { el } of below) {
    const from = el.scrollTop;
    /* Not a whole window at once: a list may draw only the rows in view, and none may be missed. */
    el.scrollBy({ top: el.clientHeight * 0.8, behavior: "instant" });
    if (el.scrollTop > from) return { moved: true, hidden, above };
  }
  return { hidden, above };
}

async function goToText({ look, busy, sleep, text, timeout, further }) {
  const until = Date.now() + timeout;
  let last = null, above = false, stands = 0;
  for (;;) {
    let silent = null;
    const seen = await look().catch((error) => {
      if (!busy(error)) throw error;
      silent = error;
    });
    if (seen?.found) return `Found and scrolled to: "${seen.found}"`;
    const now = Date.now();
    if (seen) {
      above = last ? above : Boolean(seen.above) && !further;
      last = seen;
      stands = seen.moved ? 0 : stands || now;
    }
    // A list at its end may have asked for more, and gets as long as a click waits for its element.
    if (now < until && !(seen && stands && now - stands >= 3000)) {
      await sleep(Math.min(300, until - now));
      continue;
    }
    if (!last) throw silent;
    if (last.moved) return `Timeout: text not found within ${timeout}ms. The page was not at its end yet: call again to go on from here.`;
    return `Text not found: ${text} (scrolled to the end).` +
      (last.hidden ? " These words are on the page, but hidden, for example in a closed menu or a folded part. Open that first." : "") +
      (above ? " The search went down from where the page stood. A list that draws only the rows in view may have it further up." : "");
  }
}

// Writes a text into an editable element, in the page or in a frame of it, in place of what it holds.
// A rich text editor keeps a text of its own beside the one on the page: a text that is only put into
// the page can be read there, and the site goes on seeing an empty box. All of them take a paste, and
// a cut when nothing is to stay (Quill, ProseMirror, Tiptap, Lexical, Draft.js, Slate, CKEditor 5).
// Where nobody takes it, what the browser does after such a key press is done here.
// null: Medium's, which loses its structure to a selection of everything and keeps what is typed.
// Safari serializes it into the page, so it stays self-contained. No selector: the focused element.
// how: "probe" only looks whether it is here, "add" puts the text at the caret beside what is there.
async function _fillEditor(selector, value, how) {
  const shadowOf = window.__mcpGetShadowRoot || ((host) => host.shadowRoot);
  // The first one that shows, else the first, as for a click (firstShown in hand.js).
  const inside = (root) => {
    const all = [];
    const look = (place) => {
      all.push(...place.querySelectorAll(selector));
      for (const host of place.querySelectorAll("*")) if (shadowOf(host)) look(shadowOf(host));
    };
    look(root);
    const shows = (el) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    return all.find(shows) || all.find((el) => el.type !== "hidden") || all[0] || null;
  };
  try { document.dispatchEvent(new InputEvent("__mcp_ref", { data: selector, cancelable: true })); } catch (_) {} // a page can have an InputEvent of its own that is no event
  const el = selector ? inside(document) : document.activeElement;
  if (how === "probe") {
    if (!el?.isContentEditable) return false;
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      if (root.mode === "closed") return "MAIN";
    }
    return true;
  }
  if (!el?.isContentEditable) return "Element not found: " + selector;
  if (/(^|\.)medium\.com$/.test(location.hostname) || document.querySelector('[data-testid="editorParagraph"]')) return null;

  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  const turn = () => new Promise((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = done;
    channel.port2.postMessage(0);
  });
  let editor = el;
  while (editor.parentElement?.isContentEditable) editor = editor.parentElement;
  const onPage = () => { const at = el.isConnected ? el : editor; return String((at.innerText ?? at.textContent) || ""); };
  // Every editor has spaces and lines in its own way, so only the letters are compared.
  const letters = (text) => text.replace(/[\s\u200b]+/g, "");
  const before = letters(onPage()).slice(0, 60), wanted = letters(value).slice(0, 60);
  // An empty editor can show a hint, so for an empty text it counts that the old one is gone.
  const there = () => (wanted ? letters(onPage()).includes(wanted) : !before || !letters(onPage()).includes(before));

  // A page behind another tab gives the focus and does not tell the editor of it.
  let told = false;
  const hear = () => { told = true; };
  editor.addEventListener("focus", hear);
  editor.focus();
  editor.removeEventListener("focus", hear);
  if (!told) {
    editor.dispatchEvent(new FocusEvent("focus"));
    editor.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
  }
  if (how !== "add") {
    if (el.getRootNode() instanceof ShadowRoot) document.execCommand("selectAll");
    else getSelection().selectAllChildren(el);
  }
  await pause(100); // an editor hears of the selection a moment later

  const data = new DataTransfer();
  if (value) data.setData("text/plain", value);
  const taken = !el.dispatchEvent(new ClipboardEvent(value ? "paste" : "cut", {
    bubbles: true, cancelable: true, composed: true, clipboardData: data,
  }));
  if (!taken) {
    // As it was given: where the spelling is checked, macOS makes curly quotes and long dashes out of it.
    const was = el.getAttribute("spellcheck");
    el.setAttribute("spellcheck", "false");
    document.execCommand(value ? "insertText" : "delete", false, value);
    if (was === null) el.removeAttribute("spellcheck"); else el.setAttribute("spellcheck", was);
  }
  // What an editor makes of it can be on the page a moment later. Behind another tab a timer takes a
  // second, so the first looks do without one.
  const until = Date.now() + 1500;
  for (let i = 0; !there() && Date.now() < until; i++) await (i < 5 ? turn() : pause(100));
  if (there()) {
    if (how === "add") return "Typed " + value.length + " chars";
    return value ? "Filled the editor: " + value.length + " chars" : "Emptied the editor";
  }
  if (!taken && how !== "add" && el.isConnected) {
    el.textContent = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
    return "Filled contenteditable: " + value.length + " chars";
  }
  return "The text was given to the editor, which now shows \"" + onPage().replace(/\s+/g, " ").trim().slice(0, 120) +
    "\". Look at the page before you go on";
}

// CodeMirror 6 puts its own caret back a moment after a script has marked its text in a page behind another tab, and what
// was pasted then went behind the old text. Of a long text the page holds only the lines in view. Its own view, which it
// leaves on the page, writes over the whole of it, as a paste does. null: there is none here, or nobody may write in it.
function _fillCodeMirror(selector, value, how) {
  const all = selector ? [...document.querySelectorAll(selector)] : [document.activeElement];
  const el = all.find((one) => one?.getClientRects().length) || all[0];
  const content = el?.closest(".cm-editor")?.querySelector(".cm-content"), view = (content?.cmView || content?.cmTile)?.view;
  if (how === "probe") return content ? "MAIN" : false; // what the page has put on its elements is seen only in its own world
  if (!view?.state || view.state.readOnly) return null;
  view.focus();
  const insert = view.state.toText(value);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert }, selection: { anchor: insert.length }, userEvent: "input.paste" });
  const holds = view.state.doc.toString();
  if (holds !== insert.toString()) return "The text was given to the editor, which now shows \"" + holds.replace(/\s+/g, " ").trim().slice(0, 120) + "\". Look at the page before you go on";
  return value ? "Filled the editor: " + value.length + " chars" : "Emptied the editor";
}

async function fillEditorInTab(tabId, selector, value, how) {
  const args = [selector, String(value ?? ""), how];
  const own = how !== "add" && await execInTab(_fillCodeMirror, args, tabId);
  if (own) return own;
  const result = await execInTabIsolated(_fillEditor, args, tabId);
  if (typeof result !== "string" || !result.startsWith("Element not found")) return result;
  const inFrame = how !== "add" && await execInFirstMatchingFrameMutating(_fillCodeMirror, [selector, "", "probe"], _fillCodeMirror, args, tabId);
  return inFrame || await execInFirstMatchingFrameMutating(_fillEditor, [selector, "", "probe"], _fillEditor, args, tabId, _PAGE_ANSWER_MS) || result;
}

/**
 * One key, pressed on what has the focus, also inside of web components. A frame that has the focus is asked by the same
 * function (`probe`), and presses the key itself. "around": no frame took it, so the page around it hears it.
 */
function _pressKey(key, modifiers, probe) {
  const shadowOf = window.__mcpGetShadowRoot || ((host) => host.shadowRoot);
  const held = () => {
    let it = document.activeElement || document.body;
    for (let within; (within = shadowOf(it)?.activeElement);) it = within;
    return it;
  };
  const el = held(), around = probe === "around";
  if (probe && !around) {
    // The whole of a frame can be one text, as in many mail and page editors: then its body has the caret.
    const frame = window.frameElement, isText = el.isContentEditable && (frame ? frame.getRootNode().activeElement === frame : getSelection().rangeCount > 0);
    if ((el === document.body && !isText) || /^I?FRAME$/.test(el.tagName)) return false;
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      if (root.mode === "closed") return "MAIN";
    }
    return true;
  }
  if (!around && /^I?FRAME$/.test(el.tagName)) return "__MCP_FOCUS_IN_FRAME__"; // no key that is pressed here is heard in there
  // Proper key→code mapping (KeyA for letters, special codes for others)
  const codeMap = {
    Enter: "Enter", Tab: "Tab", Escape: "Escape", Backspace: "Backspace",
    Delete: "Delete", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", Home: "Home", End: "End",
    PageUp: "PageUp", PageDown: "PageDown", " ": "Space", space: "Space",
    Space: "Space"
  };
  const code = codeMap[key]
    || (/^[0-9]$/.test(key) ? "Digit" + key : key.length === 1 ? "Key" + key.toUpperCase() : key);
  const opts = { key: key === "space" || key === "Space" ? " " : key, code, bubbles: true, cancelable: true, composed: true };
  if (modifiers) {
    if (modifiers.includes("cmd") || modifiers.includes("meta")) opts.metaKey = true;
    if (modifiers.includes("ctrl")) opts.ctrlKey = true;
    if (modifiers.includes("shift")) opts.shiftKey = true;
    if (modifiers.includes("alt")) opts.altKey = true;
  }
  // Deprecated, but many widgets compare nothing else: Angular Material's chip input
  // takes an address only on keyCode 13. A synthetic event reads 0 unless given one.
  const keyCodes = {
    Backspace: 8, Tab: 9, Enter: 13, Escape: 27, " ": 32, PageUp: 33, PageDown: 34,
    End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
    Delete: 46, F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, ",": 188
  };
  const keyCode = keyCodes[opts.key] || (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
  const keyEvent = (type, legacy) =>
    new KeyboardEvent(type, Object.assign({}, opts, { keyCode: legacy, which: legacy }));
  const printable = opts.key.length === 1;
  // As in a browser, a cancelled keydown sends no keypress, and a cancelled keypress
  // keeps the key from typing or submitting.
  const notPrevented = el.dispatchEvent(keyEvent("keydown", keyCode));
  const pressed = notPrevented && (printable || opts.key === "Enter")
    ? el.dispatchEvent(keyEvent("keypress", printable ? opts.key.charCodeAt(0) : keyCode))
    : notPrevented;
  // A synthetic key event does nothing by itself: the browser runs a key's default
  // action only for real input. Without one, Enter submitted no form, Tab moved no focus
  // and Backspace deleted nothing, while the reply still said "Pressed" (and on a locked
  // screen native keys are not an option). Run the default the page did not cancel, and
  // only the one a real key has: nothing on a div acting as a button, no edit in a
  // read-only field or past its maxlength.
  let effect = "";
  let onRelease = null; // Space works a button or a checkbox on key release, as in a browser
  const plain = !opts.metaKey && !opts.ctrlKey && !opts.altKey;
  const caretKeys = {
    ArrowLeft: ["left", "character"], ArrowRight: ["right", "character"], ArrowUp: ["backward", "line"], ArrowDown: ["forward", "line"],
    Home: ["backward", "lineboundary"], End: ["forward", "lineboundary"],
  };
  if (pressed && !plain && !opts.altKey && !opts.shiftKey && /^a$/i.test(key)) {
    if (typeof el.select === "function") el.select(); else document.execCommand("selectAll");
    effect = "marked all of the text";
  }
  if (pressed && plain) {
    const tag = el.tagName;
    const type = String(el.type || "").toLowerCase();
    const textInput = (tag === "INPUT" && !/^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/.test(type)) || tag === "TEXTAREA";
    const editable = textInput || el.isContentEditable;
    const buttonLike = tag === "BUTTON" || (tag === "INPUT" && /^(button|submit|reset|image)$/.test(type));
    const checkable = tag === "INPUT" && /^(checkbox|radio)$/.test(type);
    // macOS would make curly quotes and long dashes out of the word that a key ends.
    const asGiven = (command, words) => {
      const caret = getSelection().focusNode, asks = (caret?.nodeType === 1 ? caret : caret?.parentElement)?.closest("[spellcheck]");
      const field = held(), place = asks && field.contains(asks) ? asks : field, was = place.getAttribute("spellcheck");
      // An empty line of Draft.js, and marked text in it, take a letter as a paste only (_typeText).
      if (words && field.isContentEditable && field.querySelector(getSelection().isCollapsed ? "br[data-text]" : "[data-text]")) {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", words);
        if (!field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData }))) return true;
      }
      place.setAttribute("spellcheck", "false");
      try { return document.execCommand(command, false, words); } finally {
        if (was === null) place.removeAttribute("spellcheck"); else place.setAttribute("spellcheck", was);
      }
    };
    // By the browser's own editing: it knows the caret of a number or email field, keeps to maxlength and leaves a
    // locked field alone.
    const edits = (command, words) => {
      const field = held(), was = field.value, did = asGiven(command, words); // the page may have passed the focus on
      return field.isContentEditable || field.type === "number" ? did : field.value !== was;
    };
    // Enter in a form follows HTML's implicit submission: it clicks the form's default
    // button (and does nothing when that button is disabled); a form without one is
    // submitted only when it has no more than one field that blocks implicit submission.
    const implicitSubmit = (form) => {
      const controls = Array.from(form.elements);
      const byDefault = controls.find((c) => (c.tagName === "BUTTON" && c.type === "submit") || (c.tagName === "INPUT" && /^(submit|image)$/i.test(c.type)));
      if (byDefault) {
        if (byDefault.disabled) return "";
        // The browser holds a form back that has a required field empty, or a wrong address in it.
        let stuck = null;
        const hear = (event) => { stuck ||= event.target; };
        form.addEventListener("invalid", hear, true);
        byDefault.click();
        form.removeEventListener("invalid", hear, true);
        if (!stuck) return "submitted the form";
        const name = stuck.labels?.[0]?.textContent.trim().slice(0, 50) || stuck.getAttribute("aria-label") || stuck.name || stuck.id || stuck.localName;
        return `the form was not sent: "${name}" - ${stuck.validationMessage || "is not filled in as it has to be"}`;
      }
      const blocking = controls.filter((c) => c.tagName === "INPUT" && /^(text|search|url|tel|email|password|date|month|week|time|datetime-local|number)$/i.test(c.type));
      if (blocking.length > 1) return "";
      if (typeof form.requestSubmit === "function") form.requestSubmit(); else form.submit();
      return "submitted the form";
    };
    if (opts.key === "Enter") {
      if ((tag === "INPUT" && textInput) || checkable) {
        if (el.form) effect = implicitSubmit(el.form);
      } else if (tag === "TEXTAREA") {
        if (edits("insertParagraph")) effect = "inserted a line break";
      } else if (el.isContentEditable) {
        if (edits("insertParagraph")) effect = "inserted a paragraph";
      } else if (buttonLike || (tag === "A" && el.hasAttribute("href"))) {
        el.click();
        effect = "activated " + tag.toLowerCase();
      }
    } else if (opts.key === "Tab") {
      const stops = []; // in the order of the page, and what has the focus among them
      const gather = (root) => {
        for (const c of root.querySelectorAll("*")) {
          const isStop = c.matches('a[href],button,input,select,textarea,iframe,[tabindex],[contenteditable="true"]') && !c.disabled && c.tabIndex >= 0 && c.getClientRects().length > 0;
          if (c === el || isStop) stops.push(c);
          if (shadowOf(c)) gather(shadowOf(c));
        }
      };
      gather(document);
      const at = stops.indexOf(el), step = opts.shiftKey ? -1 : 1;
      const next = at < 0 ? stops.at(opts.shiftKey ? -1 : 0) : stops[(at + step + stops.length) % stops.length];
      if (next && next !== el) { next.focus(); effect = "moved focus to " + next.tagName.toLowerCase(); }
    } else if ((opts.key === "Backspace" || opts.key === "Delete") && editable) {
      effect = edits(opts.key === "Backspace" ? "delete" : "forwardDelete") ? "deleted" : el.readOnly ? "the field is read-only" : "there was nothing it could delete";
    } else if (printable && editable) {
      effect = edits("insertText", opts.key) ? "typed" : el.readOnly ? "the field is read-only" : "the field did not take it";
    } else if (opts.key === " " && (buttonLike || checkable)) {
      onRelease = () => {
        el.click();
        effect = checkable ? (el.checked ? "checked it" : "unchecked it") : "activated " + tag.toLowerCase();
      };
    } else if (type === "radio" && tag === "INPUT" && /^Arrow(Up|Down|Left|Right)$/.test(opts.key) && el.name) {
      const scope = el.form ? Array.from(el.form.elements) : Array.from(document.querySelectorAll('input[type="radio"]')).filter((r) => !r.form);
      const group = scope.filter((r) => r.tagName === "INPUT" && r.type === "radio" && r.name === el.name && (!r.disabled || r === el));
      const step = opts.key === "ArrowDown" || opts.key === "ArrowRight" ? 1 : -1;
      const next = group[(group.indexOf(el) + step + group.length) % group.length];
      if (next && next !== el) { next.focus(); next.click(); effect = "checked the next option"; }
    } else if (editable && caretKeys[opts.key] && !(type === "number" && /^Arrow(?:Up|Down)$/.test(opts.key))) {
      getSelection().modify(opts.shiftKey ? "extend" : "move", ...caretKeys[opts.key]);
      effect = opts.shiftKey ? "marked the text up to there" : "moved the caret";
    } else if (opts.key === "Escape") {
      const open = [...document.querySelectorAll("dialog[open]")].filter((dialog) => dialog.matches(":modal")).pop();
      if (open?.requestClose) { open.requestClose(); effect = open.open ? "the dialog stays open" : "closed the dialog"; }
    } else if (!editable && tag !== "SELECT" && !(tag === "INPUT" && type === "range")) {
      const pages = opts.shiftKey ? -1 : 1;
      const scrolls = { ArrowDown: { by: 40 }, ArrowUp: { by: -40 }, PageDown: { pages: 1 }, PageUp: { pages: -1 }, " ": { pages }, Home: { to: [0, 0] }, End: { to: [0, "end"] } };
      if (opts.key in scrolls) effect = "__MCP_SCROLL__" + JSON.stringify(scrolls[opts.key]) + "__MCP_SCROLL__";
      else if ((around || el === document.body) && printable) effect = "no field has the caret, so nothing was typed";
    }
  }
  const released = el.dispatchEvent(keyEvent("keyup", keyCode));
  if (onRelease && released) onRelease();
  if (!pressed) return "Pressed: " + key + " (the page handled it)";
  if (around) effect ||= "a frame has the focus, and only the page around it heard the key";
  return "Pressed: " + key + (effect ? " (" + effect + ")" : "");
}

// Types a text as keys would, into the element that is named or where the caret is: in the page, or in a frame of it.
// Safari serializes it into the page, so it stays self-contained. probe: only says whether that place is in this frame,
// "MAIN" when it stands in a closed shadow root.
function _typeText(text, selector, probe) {
  const shadowOf = window.__mcpGetShadowRoot || ((host) => host.shadowRoot);
  // The first one that shows, else the first, as for a click (firstShown in hand.js).
  const inside = (root) => {
    const all = [];
    const look = (place) => {
      all.push(...place.querySelectorAll(selector));
      for (const host of place.querySelectorAll("*")) if (shadowOf(host)) look(shadowOf(host));
    };
    look(root);
    const shows = (el) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    return all.find(shows) || all.find((el) => el.type !== "hidden") || all[0] || null;
  };
  // What has the caret, also inside of web components.
  const held = () => {
    let it = document.activeElement || document.body || document.documentElement;
    for (let within; (within = shadowOf(it)?.activeElement);) it = within;
    return it;
  };
  // As a click does it: caretInto in hand.js, where it says why.
  const caretInto = (el) => {
    let field = el;
    while (field.isContentEditable && field.parentElement?.isContentEditable) field = field.parentElement;
    const caret = getSelection(), editor = field.isContentEditable;
    if (held() !== field || field === document.body) {
      const fresh = editor ? !field.contains(caret.focusNode) : field.selectionEnd === 0;
      if (fresh && !editor) field.setSelectionRange(field.value.length, field.value.length);
      field.focus();
      if (editor ? fresh : /^(?:email|number)$/.test(field.type)) caret.modify("move", "forward", "documentboundary");
    }
    if (field !== el && !el.contains(caret.focusNode)) { caret.selectAllChildren(el); caret.collapseToEnd(); }
  };
  if (selector) try { document.dispatchEvent(new InputEvent("__mcp_ref", { data: selector, cancelable: true })); } catch (_) {} // a page can have an InputEvent of its own that is no event
  let at = selector ? inside(document) : held();
  if (probe) {
    const frame = window.frameElement, isText = at?.isContentEditable && (frame ? frame.getRootNode().activeElement === frame : getSelection().rangeCount > 0);
    if (!at || (!selector && ((at === document.body && !isText) || /^I?FRAME$/.test(at.tagName)))) return false;
    for (let root = at.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      if (root.mode === "closed") return "MAIN";
    }
    return true;
  }
  if (!at) return "Element not found: " + selector;
  // Nobody can type into these.
  const locked = at.readOnly ? "is read-only: nobody can type into it. If it opens a calendar or a list, press it with safari_click and choose there"
    : at.matches(":disabled") ? "is switched off now (disabled)" : "";
  if (locked) return `Nothing was typed: ${selector || "the field that has the caret"} ${locked}`;
  const isField = () => at.tagName === "TEXTAREA" || (at.tagName === "INPUT" && !/^(?:button|submit|reset|image|checkbox|radio|file|range|color|hidden)$/.test(at.type));
  let noCaret = false;
  if (selector) {
    const named = at, was = held();
    caretInto(named);
    at = held();
    const has = (whole, part) => {
      for (; part; part = part.parentElement || part.getRootNode().host) if (part === whole) return true;
      return false;
    };
    // The focus stayed where it was, or went to what takes no text: what is typed would go nowhere, or into a field that
    // nobody named.
    const meant = at !== was || has(named, at) || (at.isContentEditable && has(at, named));
    // Safari gives no script the focus in a frame of another site: a sign-in, a payment or a comment form that a page takes
    // in. There the text goes into the field that was named without a caret.
    noCaret = !meant && window.self !== window.top && named.getBoundingClientRect().height > 0;
    if (noCaret) at = named;
    if (!(meant || noCaret) || !(isField() || at.isContentEditable)) {
      return `Nothing was typed: ${selector} ` + (named.tagName === "SELECT" ? "is a list: choose from it with safari_select_option"
        : !named.getBoundingClientRect().height ? "does not show, so nobody can type into it. Press what opens it with safari_click, or give it its text with safari_fill"
        : "is not a field and has none that got the caret. Name the field itself, or press what opens it with safari_click");
    }
    // An editor needs only the place in its text, which a script may choose there too.
    const mark = getSelection();
    if (noCaret && !isField() && !at.contains(mark.focusNode)) { mark.selectAllChildren(at); mark.collapseToEnd(); }
  } else if (/^I?FRAME$/.test(at.tagName)) return "__MCP_FOCUS_IN_FRAME__"; // nothing that is typed here goes in there

  // macOS makes curly quotes and long dashes out of what somebody types, wherever the spelling is checked. A search,
  // a command or a piece of code has to stand there as it was given.
  const put = (words) => {
    const field = noCaret ? at : held(), caret = field.isContentEditable && getSelection().focusNode;
    const asks = caret && (caret.nodeType === 1 ? caret : caret.parentElement)?.closest("[spellcheck]");
    const place = asks && field.contains(asks) ? asks : field, was = place.getAttribute("spellcheck");
    place.setAttribute("spellcheck", "false");
    try { return document.execCommand("insertText", false, words); } finally {
      if (was === null) place.removeAttribute("spellcheck"); else place.setAttribute("spellcheck", was);
    }
  };

  // === Strategy 1: ProseMirror native API ===
  // ProseMirror stores the EditorView on .ProseMirror element via pmViewDesc
  // It keeps its caret when a button of its tool bar has the focus.
  const pmEl = at.closest(".ProseMirror") || (!isField() && !at.isContentEditable && document.querySelector(".ProseMirror"));
  if (pmEl) {
    try {
      // Access view from multiple known locations
      let view = (pmEl.pmViewDesc && pmEl.pmViewDesc.view)
        || (pmEl.cmView && pmEl.cmView.view) // CodeMirror 6
        || null;
      if (!view) { const keys = Object.keys(pmEl); for (let i=0;i<keys.length;i++) { const o=pmEl[keys[i]]; if(o&&o.state&&o.dispatch){view=o;break;} } }
      if (view && view.state && view.dispatch) {
        const { state } = view;
        const tr = state.tr.insertText(text);
        view.dispatch(tr);
        view.focus();
        return "Typed " + text.length + " chars (ProseMirror API)";
      }
    } catch (e) { /* fall through to next strategy */ }
  }

  // === Strategy 2: Draft.js native API ===
  // Draft.js editors have [data-editor] or [data-contents="true"]
  const draftEl = document.querySelector("[data-editor]") || document.querySelector("[data-contents]");
  if (draftEl) {
    try {
      // Walk React fiber tree to find the Editor component with onChange
      const fiberKey = Object.keys(draftEl).find(function(k) {
        return k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$");
      });
      if (fiberKey) {
        let fiber = draftEl[fiberKey];
        let editorState = null, onChange = null;
        for (let i = 0; i < 30 && fiber; i++) {
          const props = fiber.memoizedProps || (fiber.stateNode && fiber.stateNode.props);
          if (props && props.editorState && props.onChange) {
            editorState = props.editorState;
            onChange = props.onChange;
            break;
          }
          // Also check stateNode for class components
          if (fiber.stateNode && fiber.stateNode.props && fiber.stateNode.props.editorState) {
            editorState = fiber.stateNode.props.editorState;
            onChange = fiber.stateNode.props.onChange;
            break;
          }
          fiber = fiber.return;
        }
        if (editorState && onChange) {
          // Use Draft.js Modifier API
          const Draft = window.Draft || window.DraftJS;
          if (Draft && Draft.Modifier && Draft.EditorState) {
            const contentState = Draft.Modifier.insertText(
              editorState.getCurrentContent(),
              editorState.getSelection(),
              text
            );
            const newState = Draft.EditorState.push(editorState, contentState, "insert-characters");
            onChange(newState);
            return "Typed " + text.length + " chars (Draft.js API)";
          }
          // Draft globals not found — try replaceText on selection
          // Some Draft.js bundles don't expose globals but the editor still works
          // Fall through to execCommand which may work via MutationObserver
        }
      }
    } catch (e) { /* fall through */ }
  }

  // === Strategy 2.5: Closure/Medium — char-by-char with full keyboard events ===
  const isClosure = at.isContentEditable && window.__mcpClosureType && (
    Object.keys(at).some((k) => k.startsWith("closure_uid_")) ||
    Object.keys(at.parentElement || {}).some((k) => k.startsWith("closure_uid_")) ||
    location.hostname.includes("medium.com")
  );
  if (isClosure) {
    window.__mcpClosureType(text, at);
    return "Typed " + text.length + " chars (Closure char-by-char)";
  }

  // CodeMirror 6 gets several lines by its own view (_fillCodeMirror): behind another tab it does not hear where the caret
  // is, and insertText can cost it a line break of its own.
  const lines = text.includes("\n") && at.closest(".cm-editor")?.querySelector(".cm-content"), view = lines && (lines.cmView || lines.cmTile)?.view;
  if (view?.state && !view.state.readOnly) {
    try {
      const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection(), insert = view.state.toText(text);
      const [from, to] = [view.posAtDOM(anchorNode, anchorOffset), view.posAtDOM(focusNode, focusOffset)].sort((a, b) => a - b);
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type" });
      return "Typed " + text.length + " chars";
    } catch (_) { /* the caret is not in its text */ }
  }

  // A line break in the middle of insertText takes Draft.js apart, and Enter sends in a chat. An empty line of Draft.js
  // (it has a <br> of its own, which insertText takes away) brings the whole editor down as well, and so does a text over
  // several marked lines.
  const drafts = getSelection().isCollapsed ? "br[data-text]" : "[data-text]";
  if (at.isContentEditable && (text.includes("\n") || (text && at.querySelector(drafts)))) return "__MCP_EDITOR__";

  // === Strategy 3: execCommand (works for simple contenteditable + some frameworks) ===
  if (isField()) {
    const first = at, was = at.value;
    let took = false; // also when the page has made a tag of it and emptied the field
    // A search box can fetch its suggestions on a key and not on the input event, so a short text
    // goes in key by key. A key that the page keeps for itself writes nothing, as on a keyboard.
    if (noCaret) {
      // In one go, because a field for numbers holds nothing at all between the keys of "12.5".
      const { prototype } = at.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
      const write = (value) => Object.getOwnPropertyDescriptor(prototype, "value").set.call(at, value);
      write(was + (at.maxLength < 0 ? text : text.slice(0, Math.max(0, at.maxLength - was.length))));
      took = at.value !== was && at.value !== "";
      if (took) {
        at.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
        at.dispatchEvent(new Event("change", { bubbles: true, composed: true })); // which else comes when the field is left
      } else write(was);
    } else if (text.length <= 200 && !text.includes("\n")) {
      for (const ch of text) {
        at = held(); // a field for each digit passes the focus on
        const had = at.value;
        const plain = /^[a-z0-9 ]$/i.test(ch), kc = plain ? ch.toUpperCase().charCodeAt(0) : 0;
        const key = {
          key: ch, keyCode: kc, which: kc, bubbles: true, cancelable: true, composed: true,
          code: !plain ? "" : ch === " " ? "Space" : (/[0-9]/.test(ch) ? "Digit" : "Key") + ch.toUpperCase(),
        };
        if (at.dispatchEvent(new KeyboardEvent("keydown", key))) put(ch);
        at.dispatchEvent(new KeyboardEvent("keyup", key));
        took ||= at.value !== had;
      }
    } else put(text);
    const typed = "Typed " + text.length + " chars", now = first.value;
    if (at !== first || !text || now === text) return typed;
    if (now === was && !took) return "The field took nothing of the text. Look at the page before you go on";
    // There was some text before, the field has room for less, or the page writes it in its own way. A password, a code
    // and a card's number are not told (sensitive-fields.js).
    const secret = first.type === "password" || /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S*)(?:\s|$)/i.test(first.getAttribute("autocomplete") || "");
    return typed + ". The field now holds " + (secret ? now.length + " characters" : JSON.stringify(now.length > 80 ? now.slice(0, 40) + " ... " + now.slice(-40) : now));
  }
  const before = at.isContentEditable ? at.textContent.length : -1;
  const inserted = put(text);
  // Nothing focused that takes text: say so (and let the frame fallback look) instead of
  // claiming the characters went somewhere.
  if (!inserted && !(at.isContentEditable && getSelection().rangeCount)) return "Typed 0 chars";
  // Deduplication check: if text was added twice (editor + execCommand), undo one copy
  if (before >= 0 && at.textContent.length > before + text.length * 1.5) {
    document.execCommand("undo", false, null);
    return "Typed " + text.length + " chars (deduplicated \u2014 editor handled insertion)";
  }
  return "Typed " + text.length + " chars";
}

// Medium's editor loses its structure to a selection of everything, so what it holds is left alone, and it keeps
// only what is typed into it.
function _fillMedium(selector, value) {
  const el = window.__mcpDeepQuery(selector);
  if (!el) return "Element not found: " + selector;
  el.focus();
  if (el.textContent && el.textContent.trim()) {
    return "ERROR: Closure/Medium editor detected \u2014 safari_fill cannot replace existing content without breaking the editor. Use safari_click to focus this element, then safari_type_text to type into it. To clear first, manually select all and delete via safari_press_key.";
  }
  window.__mcpClosureType(value, el);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
  el.dispatchEvent(new Event("focusout", { bubbles: true }));
  el.focus(); // Re-focus for continued interaction
  return "Filled contenteditable (Closure char-by-char, " + value.length + " chars)";
}

/** A double click, a right click or the pointer at rest, on an element or at a point of the window (gesture in hand.js). */
async function _gesture(what, { selector, x, y }, tabId) {
  const it = { do: what, selector, x, y, frames: true };
  let answer = await execInTab(mcpHand, [it], tabId);
  if (answer?.result === "Element not found" && selector) {
    answer = await execInFirstMatchingFrameMutating(mcpHand, [{ ...it, probe: true }], mcpHand, [it], tabId) || { result: "Element not found: " + selector };
  }
  return answer?.result ?? answer;
}

// What a person's hand does (hand.js) in a tab. The bridge in the page does it, or the page itself when the bridge is
// gone. What neither of them sees stands in a frame or in a closed shadow root: then each frame says whether it has the
// thing, and the first that does acts, once, in the world that reaches it. Words that nothing has exactly are looked
// for among others only when no frame has them exactly.
async function _byHand(tabId, what, order) {
  const answer = await sendContentCommand(tabId, "mcp-content-" + what, order);
  if (answer.result !== "Element not found") return answer;
  const inFrames = (more) => {
    const it = { ...order, do: what, frames: true, ...more };
    return execInFirstMatchingFrameMutating(mcpHand, [{ ...it, probe: true }], mcpHand, [it], tabId);
  };
  const byWords = order.text && !order.selector && !order.ref;
  return await inFrames() || (byWords && await inFrames({ near: true })) || answer;
}

// Shared exact-frame probe and MAIN-world one-shot popup capture. It stays
// self-contained because Safari serializes it into each frame; closure references
// are unavailable there. Probe mode is read-only. Capture mode dispatches one click,
// restores window.open in finally, and returns the exact URL only to this worker.
function _popupClickFrameAction(selector, ref, mode) {
  const isProbe = mode === "probe";
  const query = ref
    ? '[data-mcp-ref="' + String(ref).replace(/["\\]/g, "\\$&") + '"]'
    : String(selector || "");
  if (!query) return isProbe ? { count: 0 } : { ok: false, code: "missing_target" };
  try { document.dispatchEvent(new InputEvent("__mcp_ref", { data: query, cancelable: true })); } catch (_) {} // a page can have an InputEvent of its own that is no event

  const found = [];
  const seen = new Set();
  const visit = (root) => {
    let candidates;
    try { candidates = root.querySelectorAll(query); }
    catch { return false; }
    for (const candidate of candidates) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        found.push(candidate);
      }
    }
    let all;
    try { all = root.querySelectorAll("*"); } catch { all = []; }
    for (const host of all) {
      let shadow = null;
      try {
        shadow = window.__mcpGetShadowRoot
          ? window.__mcpGetShadowRoot(host)
          : host.shadowRoot;
      } catch {}
      if (shadow && visit(shadow) === false) return false;
    }
    return true;
  };
  if (visit(document) === false) {
    return isProbe
      ? { invalidSelector: true, count: 0 }
      : { ok: false, code: "invalid_selector" };
  }

  const visible = found.filter((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 &&
      style.display !== "none" && style.visibility !== "hidden" &&
      parseFloat(style.opacity || "1") !== 0;
  });
  if (isProbe) return { count: visible.length };
  if (visible.length !== 1) {
    return { ok: false, code: visible.length ? "ambiguous_target" : "missing_target" };
  }

  const element = visible[0];
  if (element.disabled || element.getAttribute("aria-disabled") === "true") {
    return { ok: false, code: "disabled_target" };
  }

  // This action is for ordinary OAuth/partner popups, never CAPTCHA automation.
  const captchaPattern = /(?:^|[^a-z])(recaptcha|hcaptcha|turnstile|captcha|cf-chl|challenge-platform|challenges?\.cloudflare\.com)(?:[^a-z]|$)/i;
  let safetySignal = location.hostname + " " + location.pathname;
  for (let current = element, depth = 0; current && depth < 8; current = current.parentElement, depth += 1) {
    safetySignal += " " + [
      current.id,
      current.className,
      current.getAttribute && current.getAttribute("name"),
      current.getAttribute && current.getAttribute("aria-label"),
      current.getAttribute && current.getAttribute("title"),
      current.getAttribute && current.getAttribute("data-sitekey"),
    ].filter(Boolean).join(" ");
  }
  if (captchaPattern.test(String(safetySignal))) {
    return { ok: false, code: "captcha_refused" };
  }

  let capturedUrl = "";
  let sawNonHttp = false;
  const capture = (candidate) => {
    if (capturedUrl || candidate === undefined || candidate === null || String(candidate) === "") return;
    try {
      const rawCandidate = String(candidate);
      const parsed = new URL(rawCandidate, location.href);
      if (!/^https?:$/.test(parsed.protocol)) {
        sawNonHttp = true;
        return;
      }
      // Preserve an absolute caller string byte-for-byte. OAuth providers can sign
      // query bytes, and URL reserialization is allowed only for a relative target.
      capturedUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawCandidate)
        ? rawCandidate
        : parsed.href;
    } catch {}
  };

  // OAuth helpers sometimes open about:blank first and set popup.location next.
  // A tiny inert stand-in captures both forms without creating any real popup.
  const locationStub = {
    assign: capture,
    replace: capture,
    reload() {},
    toString() { return ""; },
  };
  Object.defineProperty(locationStub, "href", {
    configurable: true,
    get() { return ""; },
    set(value) { capture(value); },
  });
  const popupStub = {
    closed: false,
    close() { this.closed = true; },
    focus() {},
    blur() {},
    postMessage() {},
  };
  Object.defineProperty(popupStub, "location", {
    configurable: true,
    get() { return locationStub; },
    set(value) { capture(value); },
  });

  const originalDescriptor = Object.getOwnPropertyDescriptor(window, "open");
  const hadOwnOpen = Object.prototype.hasOwnProperty.call(window, "open");
  const originalOpen = window.open;
  const interceptedOpen = function(url) {
    capture(url);
    return popupStub;
  };

  let installed = false;
  let clickFailed = false;
  try {
    try {
      Object.defineProperty(window, "open", {
        configurable: true,
        writable: true,
        value: interceptedOpen,
      });
      installed = window.open === interceptedOpen;
    } catch {}
    if (!installed) {
      try {
        window.open = interceptedOpen;
        installed = window.open === interceptedOpen;
      } catch {}
    }
    if (!installed) return { ok: false, code: "capture_unavailable" };

    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = element.getBoundingClientRect();
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
      buttons: 0,
      detail: 1,
    });
    // Exactly one event, no pointer prelude, no .click() fallback, no retry.
    element.dispatchEvent(event);
  } catch {
    // A page may throw after window.open (for example while touching a property on
    // the blocked popup). The captured URL remains authoritative; only fail if the
    // handler threw before producing one.
    clickFailed = true;
  } finally {
    try {
      if (hadOwnOpen && originalDescriptor) {
        Object.defineProperty(window, "open", originalDescriptor);
      } else if (!hadOwnOpen) {
        delete window.open;
      } else {
        window.open = originalOpen;
      }
    } catch {
      try { window.open = originalOpen; } catch {}
    }
  }

  if (!capturedUrl) {
    return {
      ok: false,
      code: sawNonHttp ? "non_http_popup" : (clickFailed ? "click_failed" : "no_popup"),
    };
  }
  return { ok: true, popupUrl: capturedUrl };
}

async function execInExactMatchingFrameMainOnce(matchFunc, matchArgs, func, args, tabId = null) {
  const id = tabId || (await getActiveTab()).id;
  const probes = await _executeAllFrames(matchFunc, matchArgs, id);
  if (probes.some((entry) => !entry?.error && entry?.result?.invalidSelector)) {
    throw new Error("clickAndOpenPopup received an invalid selector");
  }

  const matches = probes.filter((entry) =>
    !entry?.error && Number.isInteger(entry?.frameId) && Number(entry?.result?.count) > 0
  );
  const targetCount = matches.reduce((total, entry) => total + Number(entry.result.count), 0);
  if (targetCount === 0) return null;
  if (targetCount !== 1 || matches.length !== 1) {
    throw new Error("clickAndOpenPopup target is ambiguous across frames");
  }

  try {
    const results = await _withInjectionDeadline(browser.scripting.executeScript({
      target: { tabId: id, frameIds: [matches[0].frameId] },
      world: "MAIN",
      func,
      args: _scriptArgs(args),
    }));
    const first = results[0];
    if (first?.error) throw new Error(first.error);
    return first?.result;
  } catch {
    // The MAIN-world click may already have run. Never auto-retry an ambiguous mutation.
    throw new Error("One-shot popup click outcome is unknown; refusing automatic retry");
  }
}

function _isFrameMiss(value) {
  return value === null || value === undefined ||
    (typeof value === "string" && value.startsWith("Element not found"));
}

// Execute in ALL frames (including cross-origin iframes) and return the first real
// match.  A top-frame `Element not found` is a semantic miss, not a result: allowing
// it to win used to hide valid matches in every child frame behind it.
// --- Frame targeting -------------------------------------------------------
// Every other command reaches only the tab's main frame, so a cross-origin
// iframe — a micro-frontend app shell, an embedded checkout, GoHighLevel's
// workflow builder — was effectively invisible: read_page returned the outer
// shell's loader text and evaluate ran outside the app entirely. Safari's
// scripting.executeScript can address one frame by id, so these expose the
// frame list and let a script run inside a chosen frame.
async function listFrames(tabId = null) {
  const id = tabId || (await getActiveTab()).id;
  const results = await _executeAllFrames(() => ({
    url: location.href,
    title: document.title,
    textLength: ((document.body && document.body.innerText) || "").length,
  }), [], id);
  return results.map((r, i) => (
    r && r.error
      ? { index: i, frameId: Number.isInteger(r.frameId) ? r.frameId : null, error: String(r.error) }
      : { index: i, frameId: Number.isInteger(r && r.frameId) ? r.frameId : null, ...((r && r.result) || {}) }
  ));
}

// Resolve a caller's frame selector to one concrete frameId. `frame` is either a
// numeric frameId or a substring matched against each frame's URL. Ambiguity is
// an error rather than a guess: silently picking one of several matching frames
// is how an automation ends up acting on the wrong document.
async function resolveFrameId(tabId, frame) {
  if (typeof frame === "number" && Number.isInteger(frame)) {
    const refused = frame && _keptOut.length && (await listFrames(tabId)).find((one) => one.frameId === frame)?.error;
    if (refused) throw new Error(refused);
    return frame;
  }
  const needle = String(frame == null ? "" : frame).toLowerCase();
  if (!needle) throw new Error("frame must be a frameId number or a URL substring");
  const frames = await listFrames(tabId);
  const hits = frames.filter((f) => !f.error && typeof f.url === "string" && f.url.toLowerCase().includes(needle));
  if (hits.length === 0) {
    throw new Error("No frame matched " + JSON.stringify(String(frame)) + ". Frames present: " +
      (frames.map((f) => f.url || f.error || ("#" + f.index)).join(" | ") || "(none)"));
  }
  if (hits.length > 1) {
    throw new Error("Frame selector " + JSON.stringify(String(frame)) + " matched " + hits.length +
      " frames \u2014 narrow it: " + hits.map((f) => f.url).join(" | "));
  }
  if (!Number.isInteger(hits[0].frameId)) throw new Error("Matched frame has no stable frameId");
  return hits[0].frameId;
}

// ========== EVALUATE ==========
// One safari_evaluate starts the caller's script at most once. The old ladder bounded each
// executeScript at 3s - a bound on the whole run, not on the injection starting - and on
// expiry started the same script again: in the ISOLATED world, then through the content
// bridge, whose own 4s fallback started it once more. A script that merely ran longer than
// 3s ran up to four times, and every POST in it repeated (TOI, 22.9.26: two live duplicate
// posts; 27.9.26: four drafts from one call). The slow script also filed its origin as
// injection-blocked, so later calls went bridge-first, hit the bridge's 10s limit and
// re-probed the whole ladder: more runs.
//
// Now the script starts once, in MAIN. Three seconds without an answer only bring in the
// content bridge under the same runId: in MAIN it JOINS the run the injection started (on
// business.facebook.com that executeScript answer never arrives), or starts the run when
// the injection never began. It never starts a second one - see _evalRunner.
const EVAL_BUDGET_MS = 25000;
// What executeScript rejects with when it never reached the page. Any other failure may
// come after the script started (it navigated the page, say), so it is never retried.
const _EVAL_NOT_STARTED = /does not have access|Invalid call to scripting\.executeScript|Cannot access|Missing host permission|No tab with id/i;

// What a page whose policy lets no script string in answers. The server knows it by its first words.
const _SCRIPTS_REFUSED = "Error: CSP blocked all strategies - the script did not run.";

// A script that only reads, by the caller's word: starting it twice does no harm. When the page's own
// world gives no answer, or none within this time, it is started once more beside the page, and the
// first answer counts.
const _READ_AGAIN_MS = 8000;
async function _evaluateReading(tabId, pageUrl, script, runId, wasHeard) {
  const inPage = _evaluateOnce(tabId, pageUrl, script, runId, wasHeard);
  if (await Promise.race([inPage.then(() => true, (error) => error.message === _PAGE_GONE), sleep(_READ_AGAIN_MS)])) return inPage;
  const beside = _evaluateIn("ISOLATED", tabId, 0, script, EVAL_BUDGET_MS - _READ_AGAIN_MS).then((answer) => {
    if (answer.refused) throw new Error(_SCRIPTS_REFUSED);
    return answer.value;
  });
  return Promise.any([inPage, beside]).catch(() => inPage);
}

// A page takes one thing after the other. One that never answered what it was asked just before a script has not come
// to the script either: it is stuck, or a dialog of it is open. (Where nothing can be asked, nothing is said about it.)
// The caller is told that nothing ran, and may send the script again. So the question carries the script's id and the end
// of its time: a page that comes to it later claims the run, answers "late", and the script behind it does not begin.
async function _saysIfNotBegun(tabId, start) {
  const runId = crypto.randomUUID().replace(/-/g, "");
  let word = null, heard = false;
  const says = (answer) => { word ??= answer === "late" ? answer : "in time"; };
  browser.tabs.sendMessage(tabId, { type: "mcp-content-ping", runId, until: Date.now() + EVAL_BUDGET_MS * 0.96 }, { frameId: 0 })
    .then((answer) => { heard = answer === true; says(answer); }, says);
  try {
    return await start(runId, () => heard);
  } catch (err) {
    if (word === "in time" || !/gave no result within/.test(err.message)) throw err;
    // The answer may be here and not read yet. And Safari 18 loses every answer of a tab that was open when the
    // extension was updated: a page that takes this one is not stuck.
    await Promise.race([browser.scripting.executeScript({ target: { tabId }, func: () => true }).then(says, says), sleep(1000)]);
    if (word === "in time") throw err;
    throw new Error("evaluate: the page gave no result within " + EVAL_BUDGET_MS / 1000 + "s and has not begun the script " +
      "(the page is not answering). It will not begin it later either.");
  }
}

async function _evaluateOnce(tabId, pageUrl, script, runId, wasHeard) {
  const deadline = Date.now() + EVAL_BUDGET_MS;
  const origin = _originKey(pageUrl);
  const setBlocked = (blocked) => {
    if (blocked) {
      _injectionBlockedTabs.add(tabId);
      if (origin) _injectionBlockedOrigins.set(origin, Date.now() + _INJECTION_BLOCK_TTL_MS);
    } else {
      _injectionBlockedTabs.delete(tabId);
      if (origin) _injectionBlockedOrigins.delete(origin);
    }
  };

  // Strategy 0: a page known to stall injection goes straight to the bridge. Only a tab with
  // no bridge listening falls through to injection: once the bridge holds the script, a
  // failure is final, because the script may have run.
  if (_injectionBlockedTabs.has(tabId) || (_injectionBlockedOrigins.get(origin) || 0) > Date.now()) {
    if (await _contentBridgeListening(tabId)) {
      return _evalOutcome(await _bridgeEval(tabId, runId, script, deadline));
    }
    setBlocked(false);
  }

  let mainAnswered = false;
  const main = browser.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: _evalRunner,
    args: [runId, script, EVAL_BUDGET_MS + 5000],
  }).then((results) => {
    mainAnswered = true;
    const first = results && results[0];
    if (first && first.error) throw new Error(first.error);
    // Safari hands back no result at all on some CSP pages (LinkedIn); that was, and stays, null.
    return (first && first.result) || { ok: true, value: null };
  });
  const mainReply = main.then((reply) => reply, (err) => ({ failed: String((err && err.message) || err) }));

  const refused = async (why) => {
    // The runner reports what the script throws, so an error of Safari's own can also mean that a sealed
    // page lets nothing into its world.
    if (!_EVAL_NOT_STARTED.test(why) && await _scriptsGoIn(tabId, "MAIN") === "sealed") return _SCRIPTS_REFUSED;
    throw new Error((_EVAL_NOT_STARTED.test(why)
      ? "evaluate did not start: "
      : "evaluate failed after the script may have started (it was not run again): ") + why);
  };
  const early = await Promise.race([mainReply, sleep(MAIN_WORLD_INJECT_MS).then(() => null)]);
  if (early && early.failed !== undefined) return refused(early.failed);
  if (early && !early.notRun) return _evalOutcome(early);

  // Slow, answered into the void (business.facebook.com), or never started: the bridge
  // tells these apart by runId - it joins a run that started and starts one that did not.
  // Or the script led the tab on to another page: the bridge there has never heard of the run
  // and leaves it alone, and where there is none any more, the page that had one is gone.
  const bridge = _bridgeEval(tabId, runId, script, deadline, true)
    .then((reply) => (reply.unavailable && wasHeard() ? { moved: true } : reply));
  const said = {};
  const outcome = await new Promise((resolve) => {
    let open = 2;
    const timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
    const take = (reply, fromBridge) => {
      if (reply && (reply.moved || reply.ok === true || reply.ok === false)) {
        clearTimeout(timer);
        resolve({ reply, fromBridge });
      } else if (--open === 0) {
        clearTimeout(timer);
        resolve(null);
      }
    };
    mainReply.then((reply) => { said.main = reply; take(reply, false); });
    bridge.then((reply) => { said.bridge = reply; take(reply, true); });
  });
  if (outcome?.reply.moved) throw new Error(_PAGE_GONE);
  if (outcome && outcome.fromBridge && !mainAnswered) {
    // Filed as blocked so the next evaluate here goes bridge-first - unless the injection
    // answers after all: then the script was just slow and the page takes injection fine.
    setBlocked(true);
    main.then(() => setBlocked(false), () => {});
  }
  if (outcome) return _evalOutcome(outcome.reply);
  // Safari refused, and took its time to say so. Nobody was at the bridge to take the script either.
  if (said.main?.failed !== undefined && said.bridge?.unavailable && !said.bridge.error) return refused(said.main.failed);
  throw new Error("evaluate: the page gave no result within " + EVAL_BUDGET_MS / 1000 + "s. The script was " +
    "started at most once and may still be running there; it was not run again - check the page before retrying.");
}

// A reply with `ok` is the script's own outcome: its value, or the error it threw. Anything
// else means no path produced one.
function _evalOutcome(reply) {
  if (reply && reply.ok === true) return reply.value;
  if (reply && reply.ok === false) {
    return reply.csp ? _SCRIPTS_REFUSED : "Error: " + reply.error;
  }
  throw new Error("evaluate: the content bridge gave no result (" + ((reply && reply.error) || "no answer") +
    "). The script may have run in the page; it was not run again - check the page before retrying.");
}

// Hands the evaluate to the content bridge (command-content.js, then content.js in MAIN)
// under its runId and waits out the evaluate's deadline. `given`: the tab's page was given the
// script before, so only the page that was asked about it then may take it. Never throws.
async function _bridgeEval(tabId, runId, script, deadline, given = false) {
  const budgetMs = Math.max(0, deadline - Date.now());
  let timer;
  try {
    const reply = await Promise.race([
      browser.tabs.sendMessage(tabId, {
        type: "mcp-content-eval-once",
        payload: { id: runId, source: script, given, budgetMs, keepMs: EVAL_BUDGET_MS + 5000 },
      }),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ pending: true }), budgetMs); }),
    ]);
    return reply && typeof reply === "object" ? reply : { unavailable: true };
  } catch (err) {
    return { unavailable: true, error: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

// Whether this tab's command bridge answers at all. A tab opened before the extension
// loaded has none - the one case where bridge-first may fall back to injection knowing
// the script cannot have started. A busy page says nothing in time, and that counts as `silent`.
async function _contentBridgeListening(tabId, silent = false) {
  let timer;
  try {
    const answer = await Promise.race([
      browser.tabs.sendMessage(tabId, { type: "mcp-content-ping" }),
      new Promise((resolve) => { timer = setTimeout(resolve, 1500, silent); }),
    ]);
    return answer === true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Runs one evaluate in the page's MAIN world, at most once per runId. Every path that can
// start the script shares the runId and claims it first: this injected runner, the bridge
// in content.js (also MAIN) and command-content.js's ISOLATED fallback. A claim is a
// document listener cancelling the event "__mcp_claim_<runId>", so a cancelled dispatch
// means some world already holds the run: DOM events cross the MAIN/ISOLATED boundary
// synchronously, window properties do not. Within MAIN the run's promise also stays on
// window for keepMs, so the bridge can join a run whose executeScript answer never
// arrives. Self-contained: Safari serialises it into the page.
async function _evalRunner(runId, script, keepMs) {
  const key = "__mcp_run_" + runId;
  if (window[key]) return window[key];
  const claim = "__mcp_claim_" + runId;
  if (!document.dispatchEvent(new Event(claim, { cancelable: true }))) return { notRun: true };
  document.addEventListener(claim, (e) => e.preventDefault());
  const text = (v) => (v === undefined || v === null ? null : typeof v === "object" ? JSON.stringify(v) : String(v));
  const fail = (e) => ({ ok: false, error: String((e && e.message) || e) });
  const run = (async () => {
    // Strategy 1: indirect eval, where the page's CSP allows unsafe-eval. The "0" probe tells
    // a refused eval (nothing ran) from a script that throws by itself: that one ran, and
    // must not run again through a later strategy.
    // The browser's own eval as content.js took it at document_start, before the page could
    // replace window.eval to read the script (only a tab that predates the extension lacks it).
    const nativeEval = typeof window.__mcpNativeEval === "function" ? window.__mcpNativeEval : eval;
    let evalAllowed = true;
    try { nativeEval("0"); } catch (_) { evalAllowed = false; }
    if (evalAllowed) {
      try { return { ok: true, value: text(await nativeEval(script)) }; } catch (e) { return fail(e); }
    }
    // Strategy 2: an inline <script>, for pages that refuse eval but accept the Trusted Types
    // policy content.js registered at document_start, or the page's own nonce: a nonce-based
    // script-src runs nothing else (facebook.com allowed 'unsafe-eval' on 2026-08-23, no longer
    // on 2026-09-27). An inline script runs inside appendChild, so by the next line the hook has
    // started it, or nothing ran. It goes in as an expression first, so `document.title`
    // answers as through eval; a statement list is a SyntaxError there, which runs nothing,
    // and then goes in as a function body, where only `return` yields a value.
    const hook = key + "_start";
    let started = null;
    window[hook] = (fn) => { started = (async () => fn())(); };
    let policy = window.__mcpTrustedPolicy;
    if (!(policy && typeof policy.createScript === "function") && window.trustedTypes && window.trustedTypes.createPolicy) {
      try { policy = window.trustedTypes.createPolicy("mcpEval_" + runId, { createScript: (c) => c }); } catch (_) { policy = null; }
    }
    const nonced = document.querySelector("script[nonce]");
    for (const body of ["return (" + script.replace(/[\s;]+$/, "") + "\n);", script]) {
      try {
        const code = "window[" + JSON.stringify(hook) + "](function(){" + body + "\n})";
        const s = document.createElement("script");
        try { s.textContent = policy ? policy.createScript(code) : code; } catch (_) { s.textContent = code; }
        if (nonced && nonced.nonce) s.nonce = nonced.nonce;
        document.documentElement.appendChild(s);
        s.remove();
      } catch (_) {
        // Trusted Types refused the plain string: the script did not start.
      }
      if (started) break;
    }
    delete window[hook];
    if (started) {
      try { return { ok: true, value: text(await started) }; } catch (e) { return fail(e); }
    }
    // Strategy 3: a Worker has its own CSP context - pure computation only, no DOM. A worker
    // that cannot start, or whose eval is refused too, ran nothing: say so ({csp}), so the
    // caller may still try AppleScript. Its script's own errors are only reported.
    if (/\b(document|window|querySelector|getElementById|innerHTML|textContent|style|className)\b/.test(script)) {
      return { ok: false, csp: true };
    }
    return await new Promise((resolve) => {
      try {
        const src = 'self.onmessage=function(e){try{(0,self["ev"+"al"])("0")}catch(err){self.postMessage({csp:true});return}try{var r=(0,self["ev"+"al"])(e.data);self.postMessage({ok:true,r:typeof r==="object"?JSON.stringify(r):String(r!=null?r:"null")})}catch(err){self.postMessage({ok:false,e:err.message})}};';
        const url = URL.createObjectURL(new Blob([src], { type: "application/javascript" }));
        const w = new Worker(url);
        const end = (reply) => { clearTimeout(timer); w.terminate(); URL.revokeObjectURL(url); resolve(reply); };
        const timer = setTimeout(() => end({ ok: false, error: "Worker timeout" }), 10000);
        w.onmessage = (ev) => end(ev.data.csp ? { ok: false, csp: true }
          : ev.data.ok ? { ok: true, value: ev.data.r } : { ok: false, error: ev.data.e });
        w.onerror = () => end({ ok: false, csp: true });
        w.postMessage(script);
      } catch (_) {
        resolve({ ok: false, csp: true });
      }
    });
  })();
  Object.defineProperty(window, key, { value: run, configurable: true });
  setTimeout(() => { delete window[key]; }, keepMs);
  return run;
}

// Run one script inside a single frame. MAIN world first so the script sees the
// page's own globals; ISOLATED as the fallback for frames whose CSP blocks eval —
// it still reads and mutates the DOM, which is what clicking and filling need.
async function evaluateInFrame(tabId, frameId, script) {
  const id = tabId || (await getActiveTab()).id;
  const inPage = await _evaluateIn("MAIN", id, frameId, script);
  if (!inPage.refused) return inPage.value;
  const beside = await _evaluateIn("ISOLATED", id, frameId, script);
  return beside.refused
    ? "Error: eval is blocked by CSP in both MAIN and ISOLATED worlds for this frame"
    : beside.value;
}

// Starts a script once, in one world of one frame. `refused` means that this world lets no script
// string in: nothing ran. A script that throws by itself - even a CSP error from an eval of its
// own - did run, so its error is its answer.
async function _evaluateIn(world, tabId, frameId, script, budgetMs = EVAL_BUDGET_MS) {
  const runner = async (src) => {
    try { (0, eval)("0"); } catch (_) { return { refused: true }; }
    try {
      const result = await (0, eval)(src);
      if (result === undefined || result === null) return { value: null };
      return { value: typeof result === "object" ? JSON.stringify(result) : String(result) };
    } catch (e) {
      return { value: "Error: " + String(e && e.message) };
    }
  };
  // Bounded by the evaluate's budget, not the 3s injection probe: a slow script is
  // still running, and giving up on it early only invited a retry.
  const results = await _withInjectionDeadline(browser.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world,
    func: runner,
    args: [script],
  }), budgetMs, "evaluate: no result within " + budgetMs / 1000 +
    "s - the script may still be running; it was not run again");
  const first = results[0];
  if (first && first.error) {
    if (world === "MAIN" && await _scriptsGoIn(tabId, world, frameId) === "sealed") return { refused: true };
    throw new Error(first.error);
  }
  return (first && first.result) || { value: null };
}

async function execInAllFrames(func, args = [], tabId = null) {
  try {
    const results = await _executeAllFrames(func, args, tabId);
    for (const r of results) {
      if (!r?.error && !_isFrameMiss(r?.result)) return r.result;
    }
    return null;
  } catch (_err) {
    // Some restricted pages reject allFrames entirely. Keep the historical safe
    // fallback to the already-bounded main-frame executor.
    return execInTab(func, args, tabId);
  }
}

// Like execInAllFrames, but for functions that return a JSON array: it skips frames
// that matched nothing instead of stopping at the first non-null result. The main
// frame nearly always returns "[]" — non-null — which would otherwise mask every
// cross-origin frame behind it.
async function execAcrossFrames(func, args = [], tabId = null) {
  try {
    const results = await _executeAllFrames(func, args, tabId);
    const merged = [];
    for (const r of results) {
      if (!r || r.result == null) continue;
      try {
        const parsed = JSON.parse(r.result);
        if (Array.isArray(parsed) && parsed.length) merged.push(...parsed);
      } catch { /* frame returned a non-array payload \u2014 ignore it */ }
    }
    return merged.length ? JSON.stringify(merged) : null;
  } catch (error) {
    if (_REFUSED.test(error.message)) throw error;
    return null;
  }
}

// Snapshot-like commands need content from every matching frame, not just the first.
// Each frame is responsible for assigning collision-free refs before its text is
// merged here, so the returned tree remains directly actionable.
async function execTextAcrossFrames(func, args = [], tabId = null) {
  try {
    const results = await _executeAllFrames(func, args, tabId);
    const chunks = [];
    for (const r of results) {
      if (r?.error || _isFrameMiss(r?.result)) continue;
      if (typeof r.result === "string" && r.result.trim()) chunks.push(r.result);
    }
    return chunks.length ? chunks.join("\n") : null;
  } catch (_err) {
    return execInTab(func, args, tabId);
  }
}

// A picture, an advert or a chat window that never comes keeps a page "loading" for as long as anyone waits
// for it, though the page can long be read and used. So for a caller that gives `since`, the moment before
// it sent the tab to the page, the wait is over as well when the page's own document has been complete for
// _USABLE_AFTER_MS and shows something. The answer is then a note for the agent.
const _USABLE_AFTER_MS = 5000;
const _STILL_LOADING = {
  note: "The page can be read and used, but part of it, such as a picture or an advert, has not finished loading.",
};
// And it is over when nothing in the tab gives an answer, twice in a row: see _pageArrives.
const _HELD = {};

async function waitForTabLoad(tabId, timeout = 30000, since = 0) {
  // Check if already complete BEFORE registering listeners (prevents missing instant-complete events)
  try {
    const tab = await _ask(() => browser.tabs.get(tabId));
    if (tab.status === "complete") return;
  } catch { return; } // Tab already gone

  return new Promise((resolve) => {
    let nextLook = since ? setTimeout(look, _USABLE_AFTER_MS) : null;
    let silent = 0;
    const timer = setTimeout(finish, timeout);

    function finish(how) {
      clearTimeout(timer);
      clearTimeout(nextLook);
      nextLook = null;
      browser.tabs.onUpdated.removeListener(updateListener);
      browser.tabs.onRemoved.removeListener(removeListener);
      resolve(how);
    }

    function updateListener(id, changeInfo) {
      if (id === tabId && changeInfo.status === "complete") finish();
    }

    function removeListener(id) {
      if (id === tabId) finish(); // Tab was closed — no point waiting
    }

    async function look() {
      const page = await _look(tabId);
      if (!nextLook) return; // it has loaded meanwhile
      silent = page === null ? silent + 1 : 0;
      if (silent > 1) return finish(_HELD);
      // Until the new site answers, the tab still shows the page that was there before.
      const usableMs = page?.born >= since ? page.readyMs : 0;
      if (usableMs >= _USABLE_AFTER_MS && page.shows === "content") return finish(_STILL_LOADING);
      nextLook = setTimeout(look, Math.max(_USABLE_AFTER_MS - usableMs, 1000));
    }

    browser.tabs.onUpdated.addListener(updateListener);
    browser.tabs.onRemoved.addListener(removeListener);
  });
}

/** Runs in the page: when it was born, for how long its own document has been complete, and what there is to see. */
function _lookAtPage() {
  const root = document.body || document.documentElement;
  const visible = (selector) => [...document.querySelectorAll(selector)].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const text = String((root && (root.innerText === undefined ? root.textContent : root.innerText)) || "").trim();
  const spins = text.length < 50 && visible('[class*="loading"],[class*="spinner"],[class*="skeleton"],[aria-busy="true"]');
  const readyAt = performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd;
  return {
    born: performance.timeOrigin,
    readyMs: readyAt ? performance.now() - readyAt : 0,
    shows: spins ? "loading" : text || visible("img,svg,canvas,video,iframe,frame,object,embed,input,button,select,textarea") ? "content" : "nothing",
  };
}

// A page can say that it has loaded before it has drawn anything, so it gets a moment for that. One
// that stays empty is loaded once more, past the cache. Little text is not empty: a form, a picture
// or a short answer is a whole page. An address that carries the answer of a sign-in (code=, token=,
// state=) is never loaded again: that would lose the data it was posted with.
// `page`: what _look said of it a moment ago. One that gives no answer is busy, not empty.
const _DRAWS_ITSELF_MS = 2500;
async function _untilPageShows(tabId, url, page) {
  const end = Date.now() + _DRAWS_ITSELF_MS;
  let shows;
  for (;;) {
    shows = page?.shows || "content";
    const left = end - Date.now();
    if (shows === "content" || left <= 0) break;
    await sleep(Math.min(250, left));
    page = await _look(tabId);
  }
  const again = /^https?:/i.test(url || "") &&
    !/[?&#](code|token|access_token|id_token|state|session_state)=/i.test(url || "");
  if (shows !== "nothing" || !again) return;
  await browser.tabs.reload(tabId, { bypassCache: true });
  await waitForTabLoad(tabId, 12000);
}

// ========== WHEN THERE IS NO PAGE ==========
// A tab can be without a page that a script may go into, and all that Safari says then is "does not have
// access to this tab". Which of these it is shows in the tab itself (measured in Safari 27.3):
//   - a blank tab has no address;
//   - one whose site has not answered yet has none either, or still the page from before, and it "loads";
//   - one that was sent to a file, or to an empty answer, is as it was before;
//   - one at a site that the person does not allow in Safari's list has no address;
//   - one at an address that Safari could not open has that address, and shows a page of Safari's own.
// A command that meets one of these says which. One that comes before its page waits for it.
const _REFUSED = /does not have access|Invalid call to scripting\.executeScript/i;
// What it says of a script whose page, or whose tab, went away before it was done. All that is sent into a page answers in
// plain words, so there is no other reason for it.
const _LEFT_IN_THE_MIDDLE = /returned a result of an unsupported type/i;
const _NO_PAGE_YET = "This extension does not have access to this tab: it has no page yet";
const _PAGE_COMES_MS = 15000; // how long a command waits for the page of its tab
const _LINK_WAIT_MS = 25000; // and for the page of a link, or of the way back
const _NOTHING_CAME_MS = 1000; // Safari has stopped loading for so long, and there is no new page
const _OWN_PAGE_ANSWERS_MS = 7000; // a page of Safari's own does nothing, falls asleep, and can take so long to refuse a script
// These find their tab without its page, or bring the page themselves.
const _NEEDS_NO_PAGE = new Set([
  "new_tab", "list_tabs", "switch_tab", "close_tab", "show_tab", "pointer",
  "get_tab_receipt", "get_tab_locus", "get_url", "get_title",
  "navigate", "navigate_and_read", "go_back", "go_forward",
]);
const _NOT_COMPLETE = { note: "The page has begun to load and is not complete yet." };
const _GAVE_NO_PAGE = {
  note: "That address gave no page: it may be a file that Safari downloads, or an empty answer. The tab still shows the page from before.",
};
const _WHY_NO_PAGE = "Its address gave a file that Safari downloads, or an empty answer, or the person at this Mac " +
  "does not allow Safari MCP on that site (in Safari's settings, under Extensions).";

const _hasPage = (tab) => Boolean(tab?.url) && tab.url !== "about:blank";

function _notOpened(tab) {
  const title = String(tab.title || "").trim().slice(0, 80);
  return `Safari could not open ${_safeTabUrl(tab.url)} and shows a page of its own there${title ? ` ("${title}")` : ""}. ` +
    "The site may be down, the address wrong, its certificate bad, or this Mac offline. Check the address, or try again with safari_reload.";
}

/** Whether Safari lets a script into the page: true, false when it refuses, "sealed" when only this world is closed, null without an answer. */
async function _scriptsGoIn(tabId, world = "ISOLATED", frameId = 0, patience = MAIN_WORLD_INJECT_MS) {
  try {
    const [first] = await _withInjectionDeadline(
      browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world, func: () => true }), patience);
    if (first?.result === true) return true;
    if (!first?.error) return null;
    return _REFUSED.test(first.error) ? false : "sealed";
  } catch (error) {
    return _REFUSED.test(error?.message || "") ? false : null;
  }
}

/** Whether the tab shows a page of Safari's own, such as "Failed to open page", or null without an answer. Between two pages it can look like that for a moment. */
async function _isSafarisOwn(tab, patience) {
  if (_isKnownAsSafarisOwn(tab)) return true;
  const goIn = await _scriptsGoIn(tab.id, "ISOLATED", 0, patience);
  if (goIn !== false) return goIn === null ? null : false;
  await sleep(250);
  const seen = _statusSeen.get(tab.id);
  const now = await _ask(() => browser.tabs.get(tab.id)).catch(() => null);
  if (now?.status !== "complete" || !_hasPage(now) || await _scriptsGoIn(tab.id, "ISOLATED", 0, patience) !== false) return false;
  if (_statusSeen.get(tab.id) === seen) _ownPages.set(tab.id, now.url);
  return true;
}
const _isKnownAsSafarisOwn = (tab) => tab.status === "complete" && _ownPages.get(tab.id) === tab.url;

/** What _lookAtPage says of the page in a tab: false when Safari lets no script in, null without an answer. */
async function _look(tabId) {
  try {
    const [first] = await _withInjectionDeadline(browser.scripting.executeScript({ target: { tabId }, func: _lookAtPage }));
    _notePage(tabId, first?.documentId); // also a page that Safari kept and shows again, which asks nothing by itself
    return first?.result || (_REFUSED.test(first?.error || "") ? false : null);
  } catch (error) {
    return _REFUSED.test(error?.message || "") ? false : null;
  }
}

// Every command from the bridge runs in here. One that Safari kept out of its tab ends with the reason, or
// is run again once the page is there.
async function _inItsPage(type, payload) {
  const began = Date.now();
  for (let round = 1; ; round++) {
    try {
      return await handleCommand(type, payload);
    } catch (error) {
      const why = error?.message || "";
      // The tab is known by now for a page that keeps quiet, and is read beside it.
      if (round === 1 && why.includes(_ANSWER_LOST) && _readOnlyCommands.has(type)) continue;
      // What Safari says of a frame inside the page says nothing of the page.
      const ofAFrame = !["", "0"].includes(String(payload.frame ?? "")) && why !== _NO_PAGE_YET;
      if (!(_REFUSED.test(why) || _LEFT_IN_THE_MIDDLE.test(why)) || ofAFrame || !Number.isInteger(payload._tabId)) throw error;
      await _untilItMayRun(type, payload, error, { began, last: round > 3 });
    }
  }
}

/** Returns when the refused command may be given once more, or throws what its caller should hear. */
async function _untilItMayRun(type, payload, refusal, { began, last }) {
  const tabId = payload._tabId;
  const tab = await _ask(() => browser.tabs.get(tabId)).catch(() => null);
  if (!tab) throw new Error("NO_PAGE: the tab was closed while this was at work, or Safari gives no answer for it any more.");
  const shows = _hasPage(tab);
  if (shows && tab.status === "complete") {
    const own = await _isSafarisOwn(tab, _OWN_PAGE_ANSWERS_MS);
    if (own || (last && own === null)) throw new Error("PAGE_NOT_OPENED: " + _notOpened(tab));
    if (last) throw refusal;
  }

  const waits = type === "wait_for";
  const untouched = refusal.message === _NO_PAGE_YET; // it was stopped before its first step
  const reads = type === "list_frames" || payload.readOnly === true || _readOnlyCommands.has(type);
  if (!untouched && !waits && !reads && !/evaluate did not start/.test(refusal.message)) {
    // What may have been done in part is not done again.
    throw new Error("NO_PAGE: " + (shows
      ? "the tab was going from one page to another while this was at work, so it may have been done in part. Look at the page before you repeat it."
      : "the tab left its page while this was at work. " + _whyNoPage(tabId)[1]));
  }
  if (shows && tab.status !== "loading") return;

  const sentTo = shows ? "" : _receiptByToken.get(_tokenByTabId.get(tabId))?.receiptOrigin || "";
  const site = /^http/.test(sentTo) ? sentTo : "the site";
  if (!shows && tab.status !== "loading" && site !== sentTo) {
    throw new Error("NO_PAGE: nothing ran. This tab is blank. Give it an address with safari_navigate.");
  }
  // A page is on its way. A wait looks for what it waits for by itself, and has only the rest of its time.
  const end = began + (waits ? payload.timeout || 10000 : _PAGE_COMES_MS);
  if (!last && Date.now() < end && (shows || await _waitForNavigatedTab(tabId, end - Date.now()))) {
    if (waits) payload._until ??= end;
    if (shows || !waits) await waitForTabLoad(tabId, waits ? end - Date.now() : _PAGE_COMES_MS, began);
    return;
  }
  const now = shows ? tab : await _ask(() => browser.tabs.get(tabId)).catch(() => null);
  if (now?.status !== "loading") {
    const [shut, why] = _whyNoPage(tabId);
    throw new Error(`${shut ? "BLOCKED" : "NO_PAGE"}: nothing ran. ${why}`);
  }
  throw new Error(`NO_ANSWER_YET: nothing ran. No page has come from ${site} yet. ` +
    "Safari waits about a minute for one: repeat the call to wait longer, or close the tab with safari_close_tab.");
}

/** What an agent should know about the tab it has just opened: nothing, once its page has come. */
async function _whatANewTabShows(tabId, arrived) {
  const look = () => _ask(() => browser.tabs.get(tabId)).catch(() => null);
  let tab = arrived || await look();
  if (!tab) return "";
  if (_hasPage(tab)) {
    // Safari gives a tab the address that it could not open a moment before it says that it is done.
    if (tab.status !== "complete" && await _scriptsGoIn(tabId) === false) {
      await waitForTabLoad(tabId, 1000);
      tab = await look();
    }
    return tab?.status === "complete" && await _isSafarisOwn(tab) ? _notOpened(tab) : "";
  }
  if (tab.status !== "loading") return _whyNoPage(tabId)[1];
  return "The site has not answered yet. The next call on this tab waits for it.";
}

// Waits for the page of a tab that was sent somewhere. `from` is the tab as it was before, `since` the moment
// before it was sent, `to` the address where one is known. Returns the page (what _look says of it) and
// `more`, a note when there is something to tell; or `nothing`: Safari is done, and no new page has come.
async function _pageArrives(tabId, { from, since, to = "", timeout = 30000 }) {
  const end = since + timeout;
  let quietSince = 0;
  for (;;) {
    const more = await waitForTabLoad(tabId, Math.max(0, end - Date.now()), since);
    const tab = await _ask(() => browser.tabs.get(tabId)).catch(() => null);
    if (!tab) throw new Error("The tab was closed before its page came");
    const loading = tab.status === "loading";
    if (more === _HELD && loading && tab.url === from.url && _hasPage(tab)) {
      throw new Error(`NO_ANSWER_YET: the page at ${_safeTabUrl(tab.url)} in this tab does not answer, and Safari does not leave it before it does. ` +
        "Open the address you need in another tab with safari_new_tab, and close this one with safari_close_tab.");
    }
    if (more && more !== _HELD) return { tab, more };
    const late = Date.now() >= end;
    if (_hasPage(tab)) {
      const page = await _look(tabId);
      if (page === false && !loading && await _isSafarisOwn(tab)) throw new Error("PAGE_NOT_OPENED: " + _notOpened(tab));
      // A new page is born after the tab was sent (1 to 30 ms, and the two clocks are the same but for their
      // last digit). One that gives no answer cannot say so. Safari can, once it has loaded.
      const isNew = page ? page.born >= since - 2 : !loading && (_statusSeen.get(tabId) || 0) >= since;
      if (tab.url !== from.url || isNew) return { tab, page, ...(loading ? { more: _NOT_COMPLETE } : {}) };
    } else if (to === "about:blank") {
      _hadPage.delete(tabId);
      return { tab };
    }
    if (loading && !late) continue;
    if (loading) {
      throw new Error(`NO_ANSWER_YET: the tab was sent to ${to ? _safeTabUrl(to) : "another page"}, and no page has come from there yet. ` +
        (_hasPage(tab) ? `It still shows ${_safeTabUrl(tab.url)}. ` : "") +
        "Safari waits about a minute for one: safari_wait_for waits longer, safari_close_tab gives up.");
    }
    quietSince ||= Date.now();
    if (late || Date.now() - quietSince >= _NOTHING_CAME_MS) return { tab, nothing: true };
    await sleep(100);
  }
}

// One page back or forward. Safari's own step (tabs.goBack) passes over a page that a script has opened and over the
// one it came from: after a click of the agent on a link in a list it went past the list, to what was there before it or to
// an empty tab. history.go counts every page. One that takes no script, as Safari's own about an address that
// does not open, is left by Safari's step. A page that was asleep must not go once more when it wakes: hence `until`.
async function _stepInHistory(tabId, type) {
  const step = type === "go_back" ? -1 : 1;
  const [page] = await _withInjectionDeadline(browser.scripting.executeScript({
    target: { tabId },
    func: (step, until) => {
      if (Date.now() > until) return false;
      history.go(step);
      return true;
    },
    args: [step, Date.now() + MAIN_WORLD_INJECT_MS / 2],
  })).catch(() => []);
  if (page?.result === true) return;
  await (step < 0 ? browser.tabs.goBack(tabId) : browser.tabs.goForward(tabId));
}

/** Sends a tab to an address and waits for the page. Returns a note when there is something to tell about it. */
async function _sendTab(from, { url, timeout, sessionId, _turn }) {
  const tabId = from.id;
  // A page that asks whether to leave it would hold the tab.
  await _withInjectionDeadline(browser.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => { window.onbeforeunload = null; },
  })).catch(() => {});
  const since = Date.now();
  await browser.tabs.update(tabId, { url });
  _setSessionTab(sessionId, tabId, "", _turn);
  const came = await _pageArrives(tabId, { from, since, to: url, timeout: timeout || 30000 });
  if (!came.nothing) {
    if (!came.more) await _untilPageShows(tabId, url, came.page);
    return came.more;
  }
  if (_hasPage(came.tab)) return _GAVE_NO_PAGE;
  // An empty answer or a file leaves the page from before in the tab. This took it away.
  throw new Error("NO_PAGE: " + (_hasPage(from)
    ? `Safari does not let Safari MCP see the page at ${_safeTabUrl(url)}. The person at this Mac can allow that site in Safari's settings, under Extensions.`
    : "this tab shows no page. " + _WHY_NO_PAGE));
}

/** Whether Safari has begun to load something in the tab since then. */
async function _loadBegan(from, since, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const tab = await _ask(() => browser.tabs.get(from.id)).catch(() => null);
    if (!tab || tab.status === "loading" || tab.url !== from.url || (_statusSeen.get(from.id) || 0) >= since) return true;
    if (Date.now() >= end) return false;
    await sleep(50);
  }
}

// After a click on a link. Safari follows the link by itself, so this only waits for the page. The tab was
// once sent to the address of the link as well: the site was asked twice, a link that works once (to sign
// in, to confirm an address) was used up by the first of the two, and a file came twice.
const _LINK_BEGINS_MS = 3000;
async function _followed(from, { to, since }, { sessionId, timeout, _turn }) {
  const clicked = `Clicked the link to ${_safeTabUrl(to)}. `;
  if (!await _loadBegan(from, since, _LINK_BEGINS_MS)) return clicked + `The tab is still at ${_safeTabUrl(from.url)}.`;
  const came = await _pageArrives(from.id, { from, since, to, timeout: timeout || _LINK_WAIT_MS });
  _setSessionTab(sessionId, from.id, came.tab.url, _turn);
  if (came.nothing) return clicked + _GAVE_NO_PAGE.note;
  return "Navigated to: " + came.tab.url + (came.more ? "\n" + came.more.note : "");
}

/**
 * Runs in the page: its title, its address and its text. A document that is only data (XML, a picture in SVG) has
 * its source for a text. Safari shows a PDF in a document of its own, which holds none of its words, only its style.
 */
function _pageText(maxLength, more) {
  const text = document.contentType === "application/pdf"
    ? "[This tab shows a PDF, not a page, and its text cannot be read here. safari_screenshot with exact: true takes a picture of the part in view.]"
    : document.body || document.documentElement instanceof HTMLElement
    ? document.body?.innerText || document.body?.textContent || ""
    : new XMLSerializer().serializeToString(document);
  return JSON.stringify({ title: document.title, url: location.href, ...more, text: text.substring(0, maxLength) });
}
const _TEXT_COMES_MS = 7000;
async function _textOf(tabId, maxLength, more) {
  return await execInTab(_pageText, [maxLength || 50000, more || {}], tabId, _TEXT_COMES_MS).catch((error) => {
    if (!/stalled/.test(error.message)) throw error;
    throw new Error("The page has not given its text: it is busy, or a dialog of its own is open. safari_read_page asks it once more");
  });
}

/** Runs in a tab that shows a file: a part of it, in base64. The same as fileOfPage in pdf-text.js of the server. */
async function _fileOfPage(url, from, part, most) {
  if (location.href.split("#")[0] !== url.split("#")[0]) return { error: "it went on to another page" };
  window.__mcpFile ||= (async () => {
    const file = await (await fetch(location.href, { credentials: "include", cache: "force-cache" })).blob();
    if (file.size > most) throw new Error(`it has ${Math.ceil(file.size / 1e6)} MB, and ${most / 1e6} is the most`);
    return new Promise((done, failed) => {
      const reader = new FileReader();
      reader.onload = () => done({ data: reader.result.slice(reader.result.indexOf(",") + 1) });
      reader.onerror = () => failed(reader.error);
      reader.readAsDataURL(file);
    });
  })().catch((error) => ({ error: error.message }));
  const file = await Promise.race([window.__mcpFile, new Promise((late) => { setTimeout(late, 5000); })]);
  if (!file) return {};
  if (file.error || from + part >= file.data.length) delete window.__mcpFile;
  return file.error ? file : { data: file.data.slice(from, from + part), length: file.data.length };
}

// captureVisibleTab only sees the window's selected tab, so ours must be selected for
// the capture — but the selection belongs to the user when they browse this window.
// Remember what they had selected and put it back (the AppleScript path already does
// this via _withTargetTabFronted; the extension path used to leave our tab in front).
// `capture(windowId)` runs while the tab is selected.
function _makeLock() {
  let tail = Promise.resolve();
  return (operation) => {
    const current = tail.then(operation);
    tail = current.then(() => undefined, () => undefined);
    return current;
  };
}
const _withView = _makeLock();
const _CAPTURE_MS = 8000;
function _captureTab(windowId, options) {
  return _withInjectionDeadline(browser.tabs.captureVisibleTab(windowId, options), _CAPTURE_MS, "tab capture stalled");
}

function _withTabSelected(tabId, capture) {
  return _withView(() => _withoutPointer(tabId, () => _selectAndCapture(tabId, capture)));
}
async function _selectAndCapture(tabId, capture) {
  let windowId = _profileWindowId || null;
  let restoreTabId = null;
  if (tabId) {
    try {
      const tabInfo = await _ask(() => browser.tabs.get(tabId));
      windowId = tabInfo.windowId;
      if (!tabInfo.active) {
        const [selected] = await _ask(() => browser.tabs.query({ active: true, windowId: tabInfo.windowId }));
        if (selected && selected.id !== tabId) restoreTabId = selected.id;
        // Only selects the tab — does NOT bring the Safari window to the foreground
        await browser.tabs.update(tabId, { active: true });
        await new Promise(r => setTimeout(r, 150));
      }
    } catch (_) {}
  }
  try {
    return await capture(windowId);
  } finally {
    if (restoreTabId !== null) {
      // Awaited: the next capture must not start while this one still changes the selection.
      const ours = await _ask(() => browser.tabs.get(tabId)).catch(() => null);
      if (ours?.active) {
        await browser.tabs.update(restoreTabId, { active: true })
          .catch(async () => _goHome(windowId, await _ask(() => browser.tabs.query({ windowId })))).catch(() => {});
      }
    }
  }
}

// Cuts a viewport box (CSS pixels) out of a captureVisibleTab data URL, clipped to what
// the capture shows. Returns JPEG base64, or null when nothing of the box is on screen.
async function _cropCapture(dataUrl, box) {
  // Not through an <img>: in Safari's extension background page it never finished loading
  // the capture, and the command hung until the worker's 330s guard with every later
  // command queued behind it. Decode the bytes directly, and bound the decode so a stall
  // fails this command instead of the worker.
  const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  const image = await _withInjectionDeadline(
    createImageBitmap(new Blob([bytes])), 10000, "screenshot_element: decoding the tab capture stalled"
  );
  // Scale from the capture itself rather than devicePixelRatio, so the crop follows the
  // resolution Safari actually rendered.
  const scale = image.width / box.viewportWidth;
  const left = Math.max(0, Math.round(box.left * scale));
  const top = Math.max(0, Math.round(box.top * scale));
  const width = Math.min(image.width, Math.round((box.left + box.width) * scale)) - left;
  const height = Math.min(image.height, Math.round((box.top + box.height) * scale)) - top;
  if (width <= 0 || height <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(image, left, top, width, height, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Shared deep query helpers — injected into execInTab functions
// Searches: main document → shadow roots (recursive) → same-origin iframes
function _deepQueryScript() {
  // Only define once per page
  if (window.__mcpDeepQuery) return performance.timeOrigin;
  window.__mcpDeepQuery = function(selector) {
    // For a ref, the page's book first sets right which element carries it (snapshot-refs.js). A page can have an
    // InputEvent of its own (a game, a drawing board) that is no event: there the mark is taken as it stands.
    const ask = (page) => {
      try { page.dispatchEvent(new InputEvent("__mcp_ref", { data: selector, cancelable: true })); } catch (_) {}
    };
    // The first one that shows, else the first, as for a click (firstShown in hand.js).
    const shows = (el) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    let hidden = null;
    // Closed shadow roots as well, through the getter that content.js keeps.
    const getSR = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
    const look = (place) => {
      for (const el of place.querySelectorAll(selector)) {
        if (shows(el)) return el;
        if (!hidden || (hidden.type === "hidden" && el.type !== "hidden")) hidden = el;
      }
      for (const host of place.querySelectorAll("*")) {
        const found = getSR(host) && look(getSR(host));
        if (found) return found;
      }
      return null;
    };
    ask(document);
    const found = look(document);
    if (found) return found;
    // Same-origin iframes
    for (const frame of document.querySelectorAll("iframe")) {
      let page = null;
      try { page = frame.contentDocument; } catch (_) {}
      if (!page) continue;
      ask(page);
      const within = look(page);
      if (within) return within;
    }
    return hidden;
  };
  // React state sync helper — use after innerHTML/DOM changes to trigger React re-render
  // Usage in evaluate: window.__mcpReactSync(document.querySelector('#myEl'), 'new value')
  window.__mcpReactSync = function(el, value) {
    if (!el) return false;
    // For input/textarea: use native setter + React's synthetic events
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
      : el.tagName === "INPUT" ? HTMLInputElement.prototype : null;
    if (proto) {
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) { desc.set.call(el, value); }
      else { el.value = value; }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    // For contenteditable / other elements: trigger React Fiber reconciliation
    const keys = Object.keys(el);
    const pk = keys.find(function(k) { return k.startsWith("__reactProps$"); });
    if (pk && el[pk] && el[pk].onChange) {
      el[pk].onChange({ target: el, currentTarget: el, type: "change" });
      return true;
    }
    // Fallback: dispatch input events
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };

  // Reset React's _valueTracker so React sees subsequent value changes as "new".
  // Without this, React compares old===new and ignores our dispatched events.
  window.__mcpResetTracker = function(el, prevValue) {
    var t = el._valueTracker;
    if (t) t.setValue(prevValue !== undefined ? prevValue : "");
  };

  // Shared Closure/Medium char-by-char typing with full keyboard event sequence.
  // Handles Enter→insertParagraph, re-acquires activeElement per iteration.
  // Used by fill (empty editor), type_text, and fill_form contenteditable.
  window.__mcpClosureType = function(text, el) {
    // As it was given, without the curly quotes and long dashes that macOS makes where the spelling is checked.
    var was = el.getAttribute("spellcheck");
    el.setAttribute("spellcheck", "false");
    for (var i = 0; i < text.length; i++) {
      var target = document.activeElement || el;
      var ch = text[i];
      if (ch === "\n") {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, code: "Enter", bubbles: true, cancelable: true }));
        target.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true }));
        document.execCommand("insertParagraph", false, null);
        target.dispatchEvent(new InputEvent("input", { inputType: "insertParagraph", bubbles: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", keyCode: 13, code: "Enter", bubbles: true }));
        continue;
      }
      var kc = ch.charCodeAt(0);
      target.dispatchEvent(new KeyboardEvent("keydown", { key: ch, keyCode: kc, bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keypress", { key: ch, keyCode: kc, charCode: kc, bubbles: true, cancelable: true }));
      target.dispatchEvent(new InputEvent("beforeinput", { data: ch, inputType: "insertText", bubbles: true, cancelable: true }));
      document.execCommand("insertText", false, ch);
      target.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText", bubbles: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key: ch, keyCode: kc, bubbles: true }));
    }
    if (was === null) el.removeAttribute("spellcheck"); else el.setAttribute("spellcheck", was);
  };

  window.__mcpDeepQueryAll = function(selector, limit) {
    var getSR = window.__mcpGetShadowRoot || function(e) { return e.shadowRoot; };
    const results = [];
    function collect(root) {
      root.querySelectorAll(selector).forEach(el => { if (results.length < limit) results.push(el); });
      root.querySelectorAll("*").forEach(el => {
        var sr = getSR(el);
        if (sr) collect(sr);
      });
    }
    collect(document);
    // Same-origin iframes
    document.querySelectorAll("iframe").forEach(iframe => {
      try { if (iframe.contentDocument) collect(iframe.contentDocument); } catch (_) {}
    });
    return results;
  };
  return performance.timeOrigin;
}

// ========== THE ALARM, AND STAYING LOADED FOR AN OLDER SERVER ==========
// A server from before the bell cannot call this script, so for such a server it must not be unloaded.
// An event of its own every 20 seconds and the ping of a page see to that, and the alarm every minute
// loads it again when Safari has unloaded it all the same. With a server that calls there is none of
// this, see WHO WAKES THIS SCRIPT.
let _heartbeatTimer = null;
function _startHeartbeat() {
  if (_wake !== "legacy" || _heartbeatTimer || !_enabled || _bridgeWorkerSuperseded || _bridgeWorkerRetiring) return;
  _makeEvent();
  _heartbeatTimer = setInterval(() => {
    if (_enabled) _makeEvent();
  }, 20000); // Every 20s — keeps service worker alive between alarm intervals
}
function _stopHeartbeat() {
  if (_heartbeatTimer) { clearInterval(_heartbeatTimer); _heartbeatTimer = null; }
}

browser.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "keepalive") return;
  await _started(); // loaded for this alarm, the script does not know its role yet
  // A timer that is so late does not run: macOS lets this script rest. Then the alarm does its work.
  const late = Boolean(_reconnectTimer) && Date.now() - _reconnectDueAt > 5000;
  if (late) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
  // Safari unloads a script whose place was taken, and the next one asks for that place again. With an older
  // server the pages keep this one loaded, so after a while it asks too. The other one may be gone. The server
  // knows, and says no while it is there.
  if (_bridgeWorkerSuperseded && Date.now() - _supersededAt > _SUPERSEDED_MS) _bridgeWorkerSuperseded = false;
  // Only reconnect if disconnected, enabled, and no reconnect already scheduled or in
  // flight — a worker woken by this alarm is still connecting, not disconnected
  if (_wantsConnection() && _enabled && !_bridgeWorkerSuperseded && !_bridgeWorkerRetiring && !_reconnectTimer) {
    if (late) connect();
    else scheduleReconnect();
  }
  // Restart heartbeat in case it was lost on worker restart
  if (_enabled && !_bridgeWorkerSuperseded && !_bridgeWorkerRetiring && !_heartbeatTimer) _startHeartbeat();
  // Nobody has taken this profile yet: it looks less and less often, in the end every 5 minutes.
  if (!_role) _wakeEvery((minutes) => Math.min(minutes * 2, 5));
});

// ========== STARTUP ==========
console.log("Safari MCP Bridge: service worker started");
browser.alarms.clear("reconnect")?.catch?.(() => {}); // an earlier version left it
// Safari unloads this script 30 seconds after its last event, also when it has come no further than its first question. After
// an update of the app or a start of Safari there is neither a bell nor an alarm yet, and nothing would load it again. So one
// alarm is set before that question, and taken back when what wakes this script from now on is there.
const _START_ALARM = "start";
browser.alarms.create(_START_ALARM, { delayInMinutes: 1 });
const _startIsOver = () => _bellWork.then(() => _alarmWork).then(() => browser.alarms.clear(_START_ALARM)).catch(() => {});
// Wait for storage to load before connecting (prevents race condition with _enabled)
_readStartup();
_startupReady.then(() => {
  if (!_enabled) {
    _wakeEvery(() => 0);
    _startIsOver();
    updateBadge("OFF");
    return;
  }
  // Somebody who works with a server that calls does not see it "checking" at every command.
  if (_wake === "legacy" || !_role) updateBadge("");
  _liveByRole(); // also when no server answers: after a restart of Safari nothing else would wake this script
  _startIsOver();
  _publishContentWakeToken().catch(() => {});
  if (_role !== "idle") connect();
}).catch(() => connect());

// ========== THE AGENT'S POINTER ON THE PAGE ==========
// presence.js draws it, for a person who watches. The server sends the agent's name with every command, and before a
// command that acts on the page the pointer goes to where it will act. Only a page in view takes the time for that. Any
// other page is told now and then where the agent is, for whoever comes to look.

const _POINTER_HOW = {
  click: "press", click_open_popup: "press", right_click: "press", double_click: "twice", hover: "over",
  fill: "write", clear_field: "write", type_text: "write", select_option: "write", replace_editor: "write", fill_form: "write",
};
// click_and_read runs a click of its own, and a picture is taken without the pointer. The rest have no page to point at.
const _POINTER_NEVER = new Set([
  "click_and_read", "screenshot", "screenshot_element", "new_tab", "close_tab", "switch_tab", "list_tabs", "pointer",
  "get_tab_receipt", "get_tab_locus", "mark_tab", "get_url", "get_title",
]);
const _POINTER_WAIT_MS = 900; // longer than its longest way
const _POINTER_NOTE_MS = 5000;
const _POINTER_LIFE_MS = 75000; // as in presence.js

// tabId -> { agent, job, state, says, askedAt, at: {x, y}, workedAt, toldAt, silent }. job: the tab's page in the status.
const _pointers = new Map();
let _pointerOff = false;

function _pointerOf(tabId) {
  let entry = _pointers.get(tabId);
  if (!entry) _pointers.set(tabId, (entry = { agent: "", state: "working", says: null, at: null, workedAt: 0, toldAt: 0, silent: false }));
  return entry;
}

const _inPointerPage = (tabId, what) => browser.scripting.executeScript({ target: { tabId }, world: "ISOLATED", ...what });
// Nothing comes back from a page that has no pointer.
async function _tellDrawnPointer(tabId, order) {
  return (await _inPointerPage(tabId, { func: (o) => globalThis.__mcpPresence?.(o), args: [order] }))?.[0]?.result;
}
// Most pages never see an agent, so the file goes into a page with the first order and not with every page load.
async function _tellPointer(tabId, order) {
  const answer = await _tellDrawnPointer(tabId, order);
  if (answer) return answer;
  await _inPointerPage(tabId, { files: ["presence.js"] });
  return _tellDrawnPointer(tabId, order);
}

// Where a command acts. What it writes stays out of it.
function _pointerTarget(type, { ref, selector, text, x, y, fields, point }) {
  const known = (list) => list.filter((one) => typeof one === "string");
  if (point) {
    return {
      ref: point.ref, selector: point.selector, text: point.text, x: point.x, y: point.y, focused: point.focused,
      fields: Array.isArray(point.fields) ? known(point.fields) : undefined,
    };
  }
  if (type === "fill_form") return { fields: known((Array.isArray(fields) ? fields : []).map((field) => field?.selector)) };
  if (_POINTER_HOW[type] === "write") return ref || selector ? { ref, selector } : { focused: true };
  return { ref, selector, x, y, text: type === "click" ? text : undefined };
}

// The two marks that make a tag of a name in the sentence on the page are never part of a name.
const _pointerName = (agent) => (agent === "Claude" && browser.i18n?.getMessage("agent_claude"))
  || String(agent).replace(/[\uE000\uE001]/g, "");

async function _pointTo(type, payload, tab) {
  if (!payload._agent || _pointerOff || !Number.isInteger(tab?.id) || _POINTER_NEVER.has(type)) return;
  const entry = _pointerOf(tab.id);
  entry.agent = payload._agent;
  entry.job = payload._job;
  entry.workedAt = Date.now();
  if (entry.state === "stopped") entry.state = "working"; // no command comes while the person has stopped the agents
  if (entry.silent) return;
  // A page tool runs as a script and says in `point` what it acts on.
  const how = _POINTER_HOW[type] || payload.point?.how;
  const watched = Boolean(how) && tab.active;
  if (!watched && entry.toldAt && entry.workedAt - entry.toldAt < _POINTER_NOTE_MS) return;
  entry.toldAt = entry.workedAt;
  const told = _tellPointer(tab.id, {
    do: how ? "point" : "here", how, name: _pointerName(entry.agent), from: entry.at,
    target: how ? _pointerTarget(type, payload) : undefined,
  }).then((answer) => _pointerWas(entry, answer), () => { entry.silent = true; return true; });
  // A page that lets it wait gets no more orders until it loads again: the pointer never holds up the work.
  if (watched && !(await Promise.race([told, sleep(_POINTER_WAIT_MS)]))) entry.silent = true;
}

function _pointerWas(entry, answer) {
  if (answer?.drawn) entry.at = { x: answer.x, y: answer.y };
  return true;
}

// The server says that the agent waits for the person, that the person stopped it, or that it goes on. Answers whether
// the person has this page in front of them: then the sentence on the page is enough, and no notice is needed at once.
async function _setPointerState({ state, agent, words, ask, ref, selector }, tab) {
  if (_pointerOff || !Number.isInteger(tab?.id)) return { seen: false };
  const entry = _pointerOf(tab.id);
  if (agent) entry.agent = String(agent).slice(0, 24);
  entry.workedAt = entry.toldAt = Date.now();
  entry.state = ["waiting", "stopped"].includes(state) ? state : "working";
  entry.says = state === "waiting" ? _pointerSays(entry.agent, words, ask) : null;
  entry.askedAt = entry.toldAt;
  _noteAsk(tab.id, entry.says?.ask || "");
  if (entry.silent) return { seen: false };
  const target = ref || selector ? { ref, selector } : undefined;
  const told = state === "gone" ? _tellDrawnPointer(tab.id, { do: "gone" }) : _tellPointer(tab.id, {
    do: target ? "point" : "here", how: target ? "write" : undefined, target,
    name: _pointerName(entry.agent), from: entry.at, state: entry.state, says: entry.says || undefined,
  });
  const answer = await Promise.race([told, sleep(_POINTER_WAIT_MS)]).catch(() => null);
  _pointerWas(entry, answer);
  if (state === "gone") _pointers.delete(tab.id);
  return { seen: Boolean(answer?.seen) };
}

// The questions that stand on a page: tab id -> { ask, from }, the id of the question and the server that asks it, and
// nothing of what was asked. In the storage as well, because this script may be loaded again before they are over.
const _ASKS_KEY = "mcpAsksV1";
let _asksRead = null;
const _asksOnPages = () => (_asksRead ??= _ask(() => browser.storage.local.get(_ASKS_KEY))
  .then((kept) => new Map(kept?.[_ASKS_KEY] || []), () => new Map()));
async function _noteAsk(tabId, ask) {
  const asks = await _asksOnPages();
  if ((asks.get(tabId)?.ask || "") === ask) return;
  if (ask) asks.set(tabId, { ask, from: HTTP_URL });
  else asks.delete(tabId);
  browser.storage.local.set({ [_ASKS_KEY]: [...asks] }).catch(() => {});
}

// A question ends with the server that asks it, when its app is closed or it starts again. Nobody is left to take the
// answer then, or to give the order that takes the sentence away. face.js gives this what it learned when it asked at
// `since`: a status, and from which server. A question that was told later than that is not in the status yet.
async function _endLostAsks({ base, status }, since) {
  for (const [tabId, { ask, from }] of [...await _asksOnPages()]) {
    if (_pointers.get(tabId)?.askedAt >= since) continue;
    if (status && base === from ? (status.asks || []).some(({ id }) => id === ask) : !(await _isGone(from))) continue;
    _noteAsk(tabId, "");
    _pointers.delete(tabId);
    await _hydrateOwnedTabs().catch(() => {});
    if (_tokenByTabId.has(tabId)) _tellDrawnPointer(tabId, { do: "gone" }).catch(() => {});
  }
}
/** Nobody listens at that address. A server that only takes long is still there. */
const _isGone = (url) => fetch(`${url}/bell`, { cache: "no-store", signal: AbortSignal.timeout(1500) })
  .then(() => false, (error) => error?.name === "TypeError");

// The sentence on the page is the one the popover shows. The name stands between two marks, because it is drawn as a tag.
function _pointerSays(agent, words, ask) {
  const name = _pointerName(agent);
  const message = (key, value) => browser.i18n.getMessage(key, value === undefined ? undefined : [value]);
  const lang = message("lang") || "en";
  return {
    lang, dir: lang === "he" ? "rtl" : "ltr",
    needs: `${message("ask", `\uE000${name}\uE001`)}.`,
    what: FaceState.plain(words, 80),
    when: message("when_done"), go: message("go_on", FaceState.joined(name, lang)), going: `${message("goes_on", `\uE000${name}\uE001`)}.`,
    failed: message("failed"),
    ask: ask ? String(ask) : undefined,
  };
}

// The pointer is for the person. In a picture for the agent it could lie on the very word the agent wants to read. Every
// page is asked: this script may have been loaded again since it was drawn, and a page draws it when it comes into view.
async function _withoutPointer(tabId, capture) {
  if (!Number.isInteger(tabId)) return capture();
  await Promise.race([_tellDrawnPointer(tabId, { do: "away" }), sleep(300)]).catch(() => {});
  try {
    return await capture();
  } finally {
    _tellDrawnPointer(tabId, { do: "back" }).catch(() => {});
  }
}

// A new page starts empty. The pointer comes back to where it was, and an open question is asked there again.
function _onPointerPage(tabId, change, tab) {
  const entry = change.status && _pointers.get(tabId);
  if (!entry) return;
  entry.silent = false;
  entry.toldAt = 0;
  if (change.status !== "complete" || _pointerOff) return;
  const open = entry.state === "waiting";
  if (!open && !(tab?.active && Date.now() - entry.workedAt < _POINTER_LIFE_MS)) return;
  entry.toldAt = Date.now();
  _tellPointer(tabId, { do: "here", name: _pointerName(entry.agent), from: entry.at, state: entry.state, says: entry.says || undefined })
    .then((answer) => _pointerWas(entry, answer), () => { entry.silent = true; });
}

// The person's switch, in the menu of the toolbar button. face.js says when it changes: a listener for the storage
// would load this script for every event of the kind. The pointer in a tab may be older than this script, so every tab of
// the agents is told.
async function _setPointerSwitch(shows) {
  _pointerOff = !shows;
  if (shows) return;
  _pointers.clear();
  await _hydrateOwnedTabs();
  for (const tabId of _tokenByTabId.keys()) _tellDrawnPointer(tabId, { do: "gone" }).catch(() => {});
}
_ask(() => browser.storage.local.get("mcpPointer")).then((kept) => { _pointerOff = kept?.mcpPointer === false; }, () => {});
