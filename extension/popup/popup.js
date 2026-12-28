// The popover: shows what is happening while it is open and passes on what the person presses.
//
// It draws what was true a moment ago at once, then follows the server until it closes. Closing it ends the page and
// everything the page waits for, so nothing here runs while nobody looks.
//
// A plain script (see state.js for why). Only ASCII outside comments.
(function (root) {
  "use strict";

  const { browser, document, FaceState, FaceControl, FaceRender } = root;

  // Not "<all_urls>": WebKit does not recognise that in a permission it stored as *://*/*.
  const EVERY_SITE = { origins: ["*://*/*"] };
  // What the person is asked for has to be what the manifest names, letter by letter. Asked for anything else, WebKit
  // answers yes at once, asks nobody and gives nothing.
  const ALL_SITES = { origins: browser.runtime.getManifest().host_permissions };
  // Site names and questions stay in memory, never on disk. Safari empties this area when it quits.
  const LAST = "mcpFaceLast"; // written by the background as well (face.js)
  const VISITED = "mcpFaceVisited";
  const FRESH_MS = 2 * 60 * 1000;
  const PATIENCE_MS = 3000;
  const STEADY_MS = 500; // two clicks of a double click are not further apart

  const message = (key, values) => browser.i18n.getMessage(key, values);
  const lang = message("lang") || "en";
  const container = document.getElementById("face");
  const closing = new AbortController();
  const opened = Date.now();
  const control = FaceControl.create({ tokens: FaceControl.ownTokens });

  let status = null;
  let seenAt = 0;
  let page = null;
  const connection = {
    link: "moment", enabled: true, here: false, perhaps: false, idle: false, sites: true, shut: false, auth: "", agent: "",
    shown: [], repair: "", refused: false, failed: false,
  };

  // ---------- drawing ----------

  let offered = []; // what can be pressed as it stands: the two buttons in the sentence, then the rows of the list
  let acts = [];
  const steadyAt = [];
  let at = null;
  function draw() {
    const view = FaceState.describe(status, {
      lang, locale: root.navigator.language || lang, now: Date.now(), seenAt, page, message,
      connection: { ...connection, rows: offered.slice(2).map((row) => row.id), ...(connection.shut && { sites: false, refused: true }) },
    });
    // A button that has just turned into another one is not pressed by the click that was meant for the first:
    // two quick clicks on Stop would otherwise stop and continue. Every question is another one. And nobody can say of
    // one that it is done before they have read it, so its answer needs that moment wherever it appears.
    offered = [view.primary, view.secondary, ...view.jobs];
    const now = offered.map((button) => (button ? `${button.act} ${button.id || ""}` : ""));
    now.forEach((act, index) => {
      if (act && act !== acts[index] && (acts[index] || act.startsWith("done"))) steadyAt[index] = Date.now() + STEADY_MS;
    });
    acts = now;
    at = FaceRender.render(view, container, press);
    tellBusy();
  }

  function tellBusy() {
    if (busy) at.face.dataset.busy = busy.act;
    else delete at.face.dataset.busy;
  }

  // ---------- what is known ----------

  const ask = (question) => browser.runtime.sendMessage(question).catch(() => null);

  async function recall() {
    const [kept, before] = await Promise.all([
      browser.storage.local.get(["mcpEnabled", "mcpFaceAgent"]).catch(() => ({})),
      Promise.resolve(browser.storage.session?.get([LAST, VISITED])).catch(() => ({})),
    ]);
    connection.enabled = kept?.mcpEnabled !== false;
    connection.agent = String(kept?.mcpFaceAgent || "");
    if (Array.isArray(before?.[VISITED])) connection.shown = before[VISITED];
    const last = before?.[LAST];
    if (last?.status && Date.now() - Number(last.at) < FRESH_MS) {
      status = last.status;
      seenAt = Number(last.at);
      connection.link = "live";
    }
  }

  function remember() {
    const open = new Set((status?.asks || []).map((one) => one?.id));
    connection.shown = connection.shown.filter((id) => open.has(id));
    return Promise.resolve(browser.storage.session?.set({ [LAST]: { status, at: seenAt }, [VISITED]: connection.shown })).catch(() => {});
  }

  let known = "";
  function learn(next) {
    // A question that is asked while the popover is open may stand on the page in front, and an agent may begin there.
    const listed = [...(next.asks || []), ...(next.jobs || [])].map((one) => one?.id).sort().join();
    if (listed && listed !== known) void lookAround().catch(() => {});
    known = listed;
    status = next;
    seenAt = Date.now();
    connection.link = "live";
    if (next.state !== "trouble") connection.repair = "";
    if (next.agent && next.agent !== connection.agent) {
      connection.agent = next.agent;
      browser.storage.local.set({ mcpFaceAgent: next.agent }).catch(() => {});
    }
    void remember();
    draw();
  }

  // The background knows whether agents work through this profile or wait for it, and whether the switch of an earlier
  // version is off.
  async function askBackground(live = false) {
    const reply = await ask({ action: "getStatus", live });
    if (!reply) return;
    connection.enabled = reply.enabled !== false;
    connection.here = reply.connected === true;
    connection.perhaps = reply.perhaps === true;
    connection.shut = reply.shut === true; // Safari counts the permission as given, and shows no page all the same
    connection.auth = String(reply.auth || "");
  }

  // The popover finds a key or a server by itself, and the background may have looked just before. Its own next look can be
  // a minute away, and until then every call of an agent fails while the server says here that all is well. A question
  // makes it look, so it is asked until it is there. In a profile where no agent works it never will be.
  let bringing = false;
  async function bringBackground() {
    if (bringing) return;
    bringing = true;
    for (let pause = 1000; !closing.signal.aborted; pause = Math.min(pause * 2, 10000)) {
      await new Promise((resolve) => setTimeout(resolve, pause));
      if (connection.here || connection.idle || !connection.enabled || connection.link !== "live") break;
      await askBackground(true);
      draw();
    }
    bringing = false;
  }

  async function lookAround() {
    const allowed = await browser.permissions.contains(EVERY_SITE).catch(() => true);
    connection.idle = await browser.storage.local.get("mcpRole").then((kept) => kept?.mcpRole === "idle", () => false);
    connection.sites = allowed;
    // Without that permission even a question about the page in front would make Safari ask the person first.
    if (allowed) {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      const reply = await ask({ type: "mcpFacePage", tabId: tab?.id });
      page = tab?.url ? { host: new URL(tab.url).hostname, owned: reply?.owned === true, asks: reply?.asks, jobs: reply?.jobs } : null;
    }
    draw();
  }

  // ---------- following the server ----------

  let wake = null;
  const rest = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });

  async function follow() {
    let rev = null;
    let pause = 500;
    while (!closing.signal.aborted) {
      const asked = Date.now();
      const { link, status: next } = await (rev === null
        ? control.status({ signal: closing.signal })
        : control.watch(rev, { signal: closing.signal })).catch(() => ({ link: "none", status: null }));
      if (closing.signal.aborted) return;
      if (next) {
        const news = next.rev !== rev;
        rev = next.rev;
        pause = 500;
        learn(next);
        if (!connection.here) void bringBackground();
        // The server holds an unchanged answer for up to 25 s. One that comes back at once is not asked for at once.
        if (!news && Date.now() - asked < 1000) await rest(1000);
        continue;
      }
      rev = null;
      await askBackground();
      if (closing.signal.aborted) return;
      notLive(link);
      await rest(pause);
      pause = Math.min(pause * 2, 5000);
    }
  }

  function notLive(link) {
    // A server that restarts is away for a moment. What was true a second ago is still the best thing to show.
    if (status && Date.now() - seenAt < PATIENCE_MS) return;
    status = null;
    const early = Date.now() - opened < PATIENCE_MS;
    // The background may have been asleep and is only now connecting, so "not here" needs a moment to be true.
    const starting = link === "old" && early && connection.enabled && !connection.here && !connection.auth;
    // "live" without a status is a server that answers and cannot say more yet.
    connection.link = link !== "live" && !starting ? link : early ? "moment" : "connecting";
    draw();
  }

  // ---------- what the person presses ----------

  let busy = null; // the button that was pressed, until what it does is done
  const until = async (test, limitMs) => {
    const end = Date.now() + limitMs;
    while (!test() && Date.now() < end && !closing.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 100));
  };

  // The switch in the background, which is all a server from before the control channel has.
  async function setSwitch(enabled) {
    await browser.storage.local.set({ mcpEnabled: enabled });
    connection.enabled = enabled;
    return Boolean(await ask({ action: "setEnabled", enabled }));
  }

  async function order(path, worked = () => true) {
    const { status: next } = await control.act(path, { signal: closing.signal });
    if (next) learn(next);
    return Boolean(next) && worked(next);
  }

  const actions = {
    pause: () => (connection.link === "live" ? order("pause/0", (next) => Boolean(next.paused)) : setSwitch(false)),
    async resume() {
      if (!connection.enabled && !(await setSwitch(true))) return false;
      wake?.();
      return status?.paused ? order("resume", (next) => !next.paused) : true;
    },
    async show(button) {
      if (!(await order(`show/${button.id}`))) return false;
      connection.shown.push(button.id);
      await remember();
      if (busy === button) root.close(); // what else is on its way would end with it
      return true;
    },
    // The button says that the agent goes on, so it does, also when everything was stopped a moment ago.
    done: async ({ id }) => (await order(`ask/${id}/done`)) && (!status?.paused || order("resume", (next) => !next.paused)),
    close: () => order("close-tabs/idle"),
    async fix() {
      connection.repair = "trying";
      draw();
      // Both ends try: this profile's extension looks for the server, and the server looks for its extension.
      await Promise.all([setSwitch(true), order("reconnect")]);
      wake?.();
      await until(() => status?.state !== "trouble", 6000);
      if (status?.state === "trouble") connection.repair = "failed";
      return true;
    },
    // Safari shows its own question, and only as the direct answer to a click: nothing may come before it. It answers yes
    // also when it asks nobody, because its settings say no, so what counts is what it has written down.
    async allow() {
      await browser.permissions.request(ALL_SITES);
      connection.sites = await browser.permissions.contains(EVERY_SITE);
      connection.refused = !connection.sites;
      if (connection.shut) await askBackground();
      if (connection.sites) {
        void lookAround().catch(() => {}); // the page in front can be asked about now
        await setSwitch(true);
      }
      wake?.();
      return true;
    },
    async code({ code, say }) {
      const tell = (reply) => say(FaceState.codeReply(reply, { agent: connection.agent || "Claude", message }));
      if (!code) return tell("empty");
      tell("checking");
      const reply = await ask({ action: "pairBridge", code });
      tell(reply);
      if (reply?.ok) {
        control.forget();
        wake?.();
      }
    },
  };

  async function press(button) {
    // Stopping waits for nothing. Bringing a page to the front or closing some can take Safari many seconds.
    if (busy && (button.act !== "pause" || busy.act === "pause")) return;
    if (Date.now() < steadyAt[offered.indexOf(button)]) return;
    busy = button;
    connection.failed = false;
    tellBusy();
    let worked;
    try {
      worked = await actions[button.act](button);
    } catch {
      worked = false;
    }
    if (busy !== button) return; // the person has stopped everything since, and that is what they read about now
    busy = null;
    connection.failed = worked === false;
    draw();
  }

  // ---------- keyboard ----------

  const LATIN = /^[a-z0-9]$/i;
  // The code is typed by key as well as by letter: with a Hebrew or Arabic layout the same key gives another sign,
  // and a French one gives digits only with Shift.
  function typed(event) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.key.length > 1) return "";
    if (LATIN.test(event.key)) return event.key;
    const [, digit, letter] = /^(?:(?:Digit|Numpad)(\d)|Key([A-Z]))$/.exec(event.code) || [];
    return digit || (letter && !/\p{Script=Latin}/u.test(event.key) ? letter : "") || "";
  }

  // Digits of any script become 0-9, and the code is shown as XXXX-XXXX however it is typed or pasted.
  function tidy(value) {
    const plain = value.normalize("NFKC").replace(/\p{Nd}/gu, (sign) => {
      let zero = sign.codePointAt(0);
      while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
      return String(sign.codePointAt(0) - zero);
    }).toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 8);
    return plain.length > 4 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.repeat) return event.preventDefault(); // held down, it is one press
    const sign = typed(event);
    if (event.target === at?.field) {
      if (sign && !LATIN.test(event.key)) {
        event.preventDefault();
        at.field.setRangeText(sign, at.field.selectionStart, at.field.selectionEnd, "end");
        at.field.value = tidy(at.field.value);
      }
    } else if (/\d/.test(sign) && [at?.primary, at?.secondary].some((button) => button?.view?.act === "type")) {
      // Whoever was told to click here and type the code does just that. The first digit opens the field.
      event.preventDefault();
      FaceRender.typing(at, true);
      at.field.value = tidy(at.field.value + sign);
    } else if (event.key === "Enter" && !event.target?.closest?.("button") && at?.primary.view?.main) {
      // Return presses the main button, as in any Mac window. With the field for the code open, it leads there.
      event.preventDefault();
      if (at.code.hidden) at.primary.click();
      else at.field.focus();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (at && !at.code.hidden) FaceRender.typing(at, false);
      else root.close();
    }
  });
  document.addEventListener("input", (event) => {
    if (event.target === at?.field && at.field.value !== tidy(at.field.value)) at.field.value = tidy(at.field.value);
  }, true);

  // ---------- start ----------

  root.addEventListener("pagehide", () => closing.abort());
  document.title = message("app_name");
  document.documentElement.lang = lang;

  void (async () => {
    await recall();
    draw();
    document.documentElement.dir = at.face.dir;
    setTimeout(() => {
      if (connection.link !== "moment") return;
      connection.link = "connecting";
      draw();
    }, Math.max(0, opened + PATIENCE_MS - Date.now()));
    void lookAround().catch(() => {});
    // Asked twice: the first question may be what wakes the background, and it says "not connected" while it starts.
    void askBackground().then(draw);
    setTimeout(() => { if (!connection.here && !closing.signal.aborted) void askBackground().then(draw); }, 1500);
    void follow();
  })();
})(globalThis);
