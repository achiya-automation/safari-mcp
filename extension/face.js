// The toolbar button: its shape, its tooltip, its number, its menu and the keyboard shortcuts.
//
// The server says what is happening and this only shows it. It asks when there is news: the background connected, a
// reply carried another revision number, or the server rang. There is no clock, so with no agent there is no request, and
// a sleeping background is left asleep.
//
// A server from before the control channel answers none of this. The button then shows what the background knows by
// itself: connected, switched off, or a code is needed.
//
// Loaded before background.js. Plain scripts share one scope, so the names it takes from there exist by the time
// anything here runs. Only ASCII outside comments: Safari does not read scripts as UTF-8.
(function (root) {
  "use strict";

  const { browser, FaceState, FaceControl } = root;
  if (!browser?.action || !FaceState || !FaceControl) return; // the background then keeps its own badge

  const EVERY_SITE = { origins: ["*://*/*"] };
  // Both live in memory for as long as Safari runs, like the button itself. Questions and site names never go to disk.
  const LAST = "mcpFaceLast";
  const SHOWN = "mcpFaceShown";
  const LATER = "mcp-face-later";
  const POINTER = "pointer"; // the one item of the menu that is a setting
  // A profile no agent works in shows only what a person should see wherever they are.
  const EVERYWHERE = new Set(["waiting", "paused", "trouble"]);
  // The server calls a page busy for a minute after the last action there.
  const BUSY_MS = 61 * 1000;

  const message = (key, values) => browser.i18n.getMessage(key, values);
  const lang = message("lang") || "en";

  let link = ""; // what the last question to the server found: "live", "old", "code", "none"
  let status = null;
  let seenAt = 0;
  let revision = 0;
  let sites = true;
  let agent = null; // the last agent's name, once it was looked up
  let shown = null; // what the button shows, and what the app was told: { icon, title, badge, menu, told }

  // Safari can lose an answer. The background's way of asking (`_ask`) then asks again, so nothing here waits for ever.
  const ask = (question) => (root._ask ? root._ask(question) : question());

  const memory = {
    get: (key) => ask(() => Promise.resolve(browser.storage.session?.get(key))).then((kept) => kept?.[key] || null, () => null),
    set: (key, value) => Promise.resolve(browser.storage.session?.set({ [key]: value })).catch(() => {}),
  };
  let recalling = null; // asked for when it is needed: while this file loads, background.js is not there yet
  const recalled = () => (recalling ??= memory.get(SHOWN).then((kept) => { shown ??= kept; }));

  // ---------- what the background knows ----------

  const connected = () => typeof isConnected !== "undefined" && isConnected === true;
  const switchedOn = () => typeof _enabled === "undefined" || _enabled !== false;
  const problem = () => (typeof _bridgeAuthProblem === "undefined" ? "" : String(_bridgeAuthProblem || ""));

  let control = null;
  const server = () => (control ??= FaceControl.create({ tokens: () => [() => _bridgeAuthToken()] }));

  // ---------- asking the server, when there is a reason ----------

  let timer = null;
  let dueAt = 0;
  // Several reasons close together make one question. While an agent works everything changes with every step, and the
  // button only needs to know that it still works.
  function soon(ms = 0) {
    const gap = status?.state === "working" ? 5000 : 1000;
    const due = Math.max(Date.now() + ms, seenAt + gap);
    if (timer !== null && dueAt <= due) return;
    clearTimeout(timer);
    dueAt = due;
    timer = setTimeout(() => { timer = null; void refresh(); }, due - Date.now());
  }

  let asking = null;
  function refresh() {
    const since = Date.now();
    asking ??= server().status().then((answer) => {
      if (typeof _endLostAsks === "function") _endLostAsks(answer, since).catch(() => {}); // in background.js
      return learn(answer);
    }, () => {}).finally(() => { asking = null; });
    return asking;
  }

  async function learn(answer) {
    link = answer.link;
    status = answer.status;
    seenAt = Date.now();
    agent ??= String((await ask(() => browser.storage.local.get("mcpFaceAgent")).catch(() => null))?.mcpFaceAgent || "");
    if (status) {
      revision = Number(status.rev) || 0;
      void memory.set(LAST, { status, at: seenAt }); // the popover opens with this
      if (status.agent && status.agent !== agent) {
        agent = status.agent;
        browser.storage.local.set({ mcpFaceAgent: agent }).catch(() => {}); // for sentences without a status
      }
    }
    const allowed = await ask(() => browser.permissions.contains(EVERY_SITE)).catch(() => null); // never prompts
    // Only the profile agents work in has something to ask the person for.
    if (connected()) sites = allowed !== false;
    await show();
    // A profile the agents do not use has nothing to say about the one they do.
    if (allowed !== null && (connected() || link !== "live")) tellApp(allowed);
  }

  // The app's window and its switch in Control Center show these two things and cannot see them change. Each message
  // starts a process, so it is sent when one of them did change, and once in every new Safari.
  function tellApp(allowed) {
    const news = `${allowed}|${Boolean(status?.paused)}`;
    if (!root.Native || shown.told === news) return;
    shown = { ...shown, told: news };
    void memory.set(SHOWN, shown);
    root.Native.status({ sites: allowed }).catch(() => {});
  }

  // ---------- showing it ----------

  function view() {
    const here = connected();
    // Some people allow sites one by one on purpose. The popover always says what that means; the button only while an
    // agent is at work and Safari may be holding it up.
    const heldUp = here && !sites && status?.state === "working";
    const known = status && !here && !EVERYWHERE.has(status.state)
      ? { ...status, state: "resting", jobs: [], left: null }
      : status;
    return FaceState.describe(known, {
      lang, now: Date.now(), seenAt, message,
      connection: {
        link: known ? "live" : link || "moment", enabled: switchedOn(), here, sites: !heldUp,
        auth: problem(), agent: agent || "",
      },
    });
  }

  async function show() {
    await recalled();
    const { icon, title, badge } = view();
    const menu = link === "old" ? "" : link === "live" ? (status?.paused ? "resume" : "pause") : shown?.menu || "";
    const before = shown || {};
    shown = { ...before, icon, title, badge, menu };
    const { action } = browser;
    const quietly = (change) => { try { Promise.resolve(change()).catch(() => {}); } catch {} };
    if (icon !== before.icon) quietly(() => action.setIcon({ path: `/images/toolbar/${icon}.svg` }));
    if (title !== before.title) quietly(() => action.setTitle({ title }));
    if (badge !== before.badge) quietly(() => action.setBadgeText({ text: badge }));
    if (menu !== (before.menu || "")) quietly(() => fillMenu(menu));
    if (["icon", "title", "badge", "menu"].some((part) => shown[part] !== before[part])) void memory.set(SHOWN, shown);
    later();
  }

  // Two states end by themselves, perhaps while everything here sleeps. One alarm is set for that moment, and only then.
  let alarmAt = 0;
  function later() {
    let end = 0;
    if (shown.icon === "working") end = Math.max(0, ...(status?.jobs || []).map((job) => Number(job?.at) || 0)) + BUSY_MS;
    else if (shown.icon === "paused" && status?.paused?.until) end = status.paused.until + 1000;
    if (end && !(alarmAt > Date.now() && alarmAt <= end)) {
      alarmAt = Math.max(end, Date.now() + 30000); // a time in the past must not become a tight loop
      browser.alarms.create(LATER, { when: alarmAt });
    } else if (!end && alarmAt) {
      alarmAt = 0;
      browser.alarms.clear(LATER);
    }
  }

  // Safari forgets the menu when it quits. Emptied and filled without a pause between, so it is never seen half full.
  async function fillMenu(first) {
    const { menus } = browser;
    if (!menus?.create) return;
    const checked = await pointerShows();
    const emptied = menus.removeAll();
    if (first) {
      for (const [id, key] of [[first, `menu_${first}`], ["show-agent-tabs", "cmd_show"], ["close-idle-agent-tabs", "cmd_close"]]) {
        menus.create({ id, title: message(key), contexts: ["action"] });
      }
      menus.create({ id: "line", type: "separator", contexts: ["action"] });
      menus.create({ id: POINTER, type: "checkbox", title: message("menu_pointer"), checked, contexts: ["action"] });
    }
    await emptied;
  }

  // The pointer that presence.js draws on a page. background.js follows this value, and only `false` means off.
  const pointerShows = async () => (await ask(() => browser.storage.local.get("mcpPointer")).catch(() => null))?.mcpPointer !== false;
  // Safari has already moved the check mark, so what it says now is what the person sees.
  async function turnPointer(checked) {
    const shows = typeof checked === "boolean" ? checked : !(await pointerShows());
    await browser.storage.local.set({ mcpPointer: shows });
    if (typeof _setPointerSwitch === "function") await _setPointerSwitch(shows); // in background.js
  }

  // ---------- the menu and the shortcuts ----------

  // The item in the menu names its hour. The keys stop until they are pressed again, as the button in the popover does.
  const ORDERS = {
    pause: "pause/60", stop: "pause/0", resume: "resume", "show-agent-tabs": "show-tabs", "close-idle-agent-tabs": "close-tabs/idle",
  };
  async function run(name) {
    let answer = null;
    // The switch of an earlier version is not the server's to turn: the popover does that.
    if (switchedOn()) {
      const stopped = name === "toggle-pause" && Boolean((await server().status()).status?.paused);
      const order = ORDERS[name === "toggle-pause" ? (stopped ? "resume" : "stop") : name];
      if (!order) return;
      answer = await server().act(order);
      if (answer.status) return void (await learn(answer));
    }
    // Nothing happened, and the popover is where a person reads why.
    await browser.action.openPopup?.();
  }
  const obey = (name) => { run(String(name)).catch(() => {}); };

  // ---------- what the background tells ----------

  let lastProblem = "";
  root.Face = {
    /** In place of the old badge: "ON", "OFF", "" (not connected), "unpaired" or "rejected". */
    changed(news) {
      if (news === "ON") return soon();
      if (news === "OFF") return void show();
      if (news) {
        // Whether the person is needed depends on whether anyone is there to give a code.
        if (news !== lastProblem) soon();
        lastProblem = news;
        return undefined;
      }
      // Not connected, perhaps only for a moment. Worth a question only when the button claims something.
      return void recalled().then(() => { if (!shown || shown.icon !== "resting") soon(3000); });
    },
    /** The revision number on a bridge reply. Another number means that something a person could see changed. */
    revision(value) {
      const next = Number(value);
      if (!value || !Number.isInteger(next) || next === revision) return;
      revision = next;
      soon();
    },
    /**
     * "Let Claude go on", pressed in the sentence on the page itself. True when the server took it, "over" when nobody
     * asks that any more. A page keeps its sentence when everything was stopped while this script slept, and the word on
     * it is true then, too.
     */
    async answered(ask) {
      let answer = await server().act(`ask/${ask}/done`);
      if (answer.refused) return "over";
      if (answer.status?.paused) answer = await server().act("resume");
      if (!answer.status) return false;
      await learn(answer);
      return true;
    },
  };

  // ---------- events ----------

  browser.runtime.onMessage.addListener((note, sender) => {
    if (sender?.tab) return undefined; // pages have no say here
    if (note?.type === "mcpRing") soon();
    // The popover asks about the page in front. A Promise: Safari drops a late sendResponse.
    if (note?.type === "mcpFacePage") return pageOf(note.tabId).catch(() => ({ owned: false }));
    return undefined;
  });
  /**
   * Whether an agent opened the page. And of each question and of each page in the status whose tab is known here,
   * whether it is this one.
   */
  async function pageOf(tabId) {
    const owned = await ownsTab(tabId);
    const asks = typeof _asksOnPages === "function" ? [...await _asksOnPages()] : []; // in background.js
    const tabs = typeof _pointers === "object" ? [..._pointers].filter(([, { job }]) => job) : [];
    const here = (known) => Object.fromEntries(known.map(([on, id]) => [id, on === tabId]));
    return { owned, asks: here(asks.map(([on, { ask }]) => [on, ask])), jobs: here(tabs.map(([on, { job }]) => [on, job])) };
  }
  async function ownsTab(tabId) {
    if (!Number.isInteger(tabId)) return false;
    await _hydrateOwnedTabs();
    return _tokenByTabId.has(tabId) || [..._sessionOwnedTabs.values()].some((tabs) => tabs.has(tabId));
  }

  // A new Safari starts with the plain picture and an empty menu, whatever was remembered.
  const afresh = () => { void recalled().then(() => { shown = null; soon(); }); };
  browser.runtime.onStartup?.addListener(afresh);
  browser.runtime.onInstalled?.addListener(afresh);
  browser.alarms?.onAlarm.addListener((alarm) => { if (alarm?.name === LATER) { alarmAt = 0; void refresh(); } });
  browser.permissions?.onAdded?.addListener(() => soon());
  browser.permissions?.onRemoved?.addListener(() => soon());
  browser.menus?.onClicked?.addListener((info) => {
    if (info?.menuItemId === POINTER) void turnPointer(info.checked).catch(() => {});
    else obey(info?.menuItemId);
  });
  browser.commands?.onCommand?.addListener(obey);
})(globalThis);
