// What a person is told, as one pure function.
//
// describe() turns the status the server sends (or the lack of one) into a view: one sentence with at most two buttons
// in it, at most three jobs, and the shape, tooltip and number of the toolbar button. It draws nothing and asks
// nobody, so the look can be replaced without touching it, and every state can be checked without Safari.
// The words live in _locales; this file only chooses between them and puts them in one order:
//
//   Claude is reading example.com. Checking the prices. You can [stop it] or [go there]
//   sentence                       detail               lead    primary   or secondary
//
// The popover, the background and the tests all load this one file. It is a plain script that leaves a single name
// behind, because plain scripts share one scope: a second top-level `const` with a name another script already uses
// stops that whole script from loading. Only ASCII outside comments: Safari does not read scripts as UTF-8.
(function (root) {
  "use strict";

  // The server counts a page as worked in for a minute after the last action there.
  const ACTIVE_MS = 60 * 1000;
  const LISTED = 3;
  const DOING = new Set(["opening", "reading", "looking", "clicking", "filling", "waiting", "running"]);
  const RIGHT_TO_LEFT = new Set(["he", "ar", "fa", "ur", "yi"]);

  // Which shape the toolbar button has. Anything not listed is calm: resting is never drawn as a fault.
  const ICONS = { waiting: "needs", working: "working", paused: "paused", trouble: "trouble", sites: "trouble", code: "trouble" };

  // Task names and questions are written by an agent, which may have read them on a web page. They are shown as
  // plain text on one line: no control characters, nothing that turns the reading direction of our own words, and not
  // the two signs that mark the agent's tag. What is too long ends with a whole word, when there is one near its end.
  function plain(value, max) {
    const text = String(value ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\uE000\uE001]+/gu, "")
      .normalize("NFC").replace(/\s+/g, " ").trim();
    const characters = [...text];
    if (characters.length <= max) return text;
    const start = characters.slice(0, max - 1).join("");
    const whole = /^\p{P}*(?:\s|$)/u.test(characters.slice(max - 1).join(""));
    const words = whole ? start : start.slice(0, Math.max(0, start.lastIndexOf(" ")));
    return `${(words.length > start.length / 2 ? words : start).replace(/[\s,;:(\u2013\u2014-]+$/, "")}\u2026`;
  }

  // The name of a site as people know it, and never an address.
  function host(value) {
    const name = plain(value, 253).toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    return /[\s/@?#]/.test(name) ? "" : name;
  }

  // The end of the name says whose site it is, so a long one is shown without its beginning, cut at a dot when one is near.
  function site(value) {
    const name = host(value);
    // The word joiner keeps the dots at the name when a line ends there.
    return name.length <= 34 ? name : `\u2026\u2060${name.slice(-34).replace(/^[^.]{0,12}\./, "").slice(-33)}`;
  }

  // Isolates a name or a foreign text, so it reads correctly inside a sentence of the other direction.
  const apart = (text) => (text ? `\u2068${text}\u2069` : "");
  // The agent's name between these two is drawn as its tag. Once in a sentence, and never from outside (see plain).
  const tag = (name) => `\uE000${name}\uE001`;
  const untagged = (text) => text.replace(/[\uE000\uE001]/g, "");

  // Hebrew writes a short word in one with the name after it. When the name is in other letters a hyphen comes between.
  const joined = (name, lang) => (lang === "he" && !/^\u2068?[\u0590-\u05ff]/.test(name) ? `\u2011${name}` : name);

  // The catalogue has sentences without a full stop, because some stand alone (the tooltip). Here the text goes on.
  const ended = (text) => (!text || /[.!?:;\u2026\u061f]["')\u201d\u05f4\u2069]*$/.test(text) ? text : `${text}.`);
  // A button's words go on with the sentence. Where they open it, the first letter is a capital.
  const opening = (text, lang) => text.charAt(0).toLocaleUpperCase(lang) + text.slice(1);

  function speaker(message) {
    const say = (key, ...values) => String(message(key, values.map(String)) || "");
    // One, two and many have their own wording in Hebrew, and English follows the same three keys.
    say.count = (key, number, ...before) =>
      say(`${key}_${number === 1 ? "one" : number === 2 ? "two" : "many"}`, ...before, number);
    return say;
  }

  function ago(then, now, lang, say) {
    const minutes = Math.floor(Math.max(0, now - then) / 60000);
    if (minutes < 1) return say("just_now");
    const [number, unit] = minutes < 60 ? [minutes, "minute"]
      : minutes < 24 * 60 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / (24 * 60)), "day"];
    // The system's Hebrew adds the number in brackets where the word already says it. Kept in one piece at the end of a line.
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-number, unit)
      .replace(/\s*\(\d+\)$/, "").replace(/ /g, "\u00a0");
  }

  function agentName(value, say, inside = false) {
    const name = plain(value, 20); // the tag fits one line
    if (!name) return say(inside ? "agent_unknown_inside" : "agent_unknown");
    return name.toLowerCase() === "claude" ? say("agent_claude") : apart(name);
  }

  /**
   * @param {object|null} status  the status object of the control channel, or null when there is none
   * @param {object} options
   * @param {string} options.lang        language of the catalogue, "en" or "he"
   * @param {string} [options.locale]    how the person writes a time, for example "en-GB"
   * @param {number} [options.now]       the time now
   * @param {number} [options.seenAt]    when the status was true, for one drawn from memory
   * @param {{host: string, owned: boolean, asks?: Record<string, boolean>, jobs?: Record<string, boolean>}|null} [options.page]
   *   the page in front, when it is known. asks: of each question that the extension has put on a page, whether it is
   *   this one. jobs: of each page in the status whose tab the extension knows, whether it is this one
   * @param {object} [options.connection]
   *   link     "live" | "old" | "none" | "code" | "connecting" | "moment"
   *   enabled  false when the switch of an earlier version is still off
   *   here     true when the agents work through this Safari profile
   *   perhaps  true when an agent waits for a profile that this one may be: only access to websites can show it
   *   idle     true when no agent works in this profile, so it has nothing to ask the person for
   *   sites    false when Safari still asks on every site
   *   auth     "" | "unpaired" | "rejected", as the background reports it
   *   agent    the last agent's name, for sentences without a status
   *   shown    ids of questions whose page the person has already been taken to
   *   rows     ids of the pages in the list as it stands, from top to bottom
   *   repair   "" | "trying" | "failed", after "connect them again" was pressed
   *   refused  true when Safari just said no to all sites
   *   failed   true when the last button did not do what it says
   * @param {(key: string, values: string[]) => string} options.message  looks a text up
   */
  function describe(status, options = {}) {
    const {
      lang = "en", locale = lang, now = Date.now(), seenAt = now, page = null, connection = {},
      message = (key, values) => root.browser.i18n.getMessage(key, values),
    } = options;
    const say = speaker(message);
    const link = connection.link || (status ? "live" : "moment");
    const live = link === "live" && status !== null && typeof status === "object";
    const called = live ? status.agent || onlyName(status.jobs) : connection.agent || "Claude";
    const agent = agentName(called, say);

    const view = {
      kind: "moment", sentence: "", detail: "", lead: "", primary: null, or: "", secondary: null,
      jobs: [], more: "", here: "", left: null, note: "",
      code: null, failed: "", icon: "resting", badge: "", title: say("app_name"), long: false,
      lang, dir: RIGHT_TO_LEFT.has(lang) ? "rtl" : "ltr",
    };
    const button = (act, label, extra = {}) => ({ act, label: say(label), main: false, ...extra });
    const goOn = (act, extra = {}) => ({ act, label: say("go_on", joined(agentName(called, say, true), lang)), main: false, ...extra });
    const tell = (kind, sentence, detail = "") => Object.assign(view, { kind, sentence, detail });
    const kit = { say, agent, tagged: tag(agent), button, goOn, tell, view, connection, page, now, seenAt, lang, locale };

    // An earlier version's switch, still off, holds Safari back whatever the server says, and never ends by itself.
    if (connection.enabled === false) stopped(kit, live ? { held: status.held, tabs: status.tabs } : null, "you");
    else if (live) describeLive(status, kit);
    else describeBefore(link, kit);

    view.icon = ICONS[view.kind] || "resting";
    if (live) view.badge = badge(status, view.kind);
    // The tooltip changes only with the state, not with every page that comes and goes.
    const short = view.kind === "working" ? say("working_some", agent)
      : view.kind === "waiting" && view.detail ? `${say("ask", agent)}: ${view.detail}`
        : view.icon === "resting" ? "" : untagged(view.sentence);
    if (short) view.title = say("tip", short);
    if (connection.failed) view.failed = say("failed");

    view.sentence = ended(view.sentence);
    view.detail = ended(view.detail);
    if (view.left) view.left.text = ended(view.left.text);
    if (view.primary && !view.lead) view.primary.label = opening(view.primary.label, lang);
    view.long = [...view.sentence, ...view.detail].length > 110;
    return view;
  }

  // Safari paints every badge red, so it is kept for the one thing that needs the person: open questions. While they
  // have stopped the agents none does.
  function badge(status, kind) {
    const count = kind !== "paused" && Array.isArray(status.asks) ? status.asks.length : 0;
    return count > 99 ? "99+" : count ? String(count) : "";
  }

  // The name to use when the status has none: several agents are connected, but only one of them holds pages.
  function onlyName(jobs) {
    const names = new Set((Array.isArray(jobs) ? jobs : []).map((job) => job?.agent || ""));
    return names.size === 1 ? [...names][0] : "";
  }

  // Whether a question, or a page of the list, is the one in front. The server knows no tabs, so the extension keeps what
  // it was told about a tab. Where it knows nothing the site decides, and a page known as another one is not this one.
  function isHere(page, known, one) {
    return known?.[one.id] ?? (Boolean(page?.owned && host(one.host)) && host(page.host) === host(one.host)
      && !Object.values(known || {}).includes(true));
  }

  function describeLive(status, kit) {
    const { say, agent, tagged, button, goOn, tell, view, connection, page, seenAt } = kit;
    const jobs = (Array.isArray(status.jobs) ? status.jobs : []).filter((job) => job && typeof job === "object");
    const active = jobs.filter((job) => seenAt - Number(job.at || 0) <= ACTIVE_MS);
    const asks = (Array.isArray(status.asks) ? status.asks : []).filter((ask) => ask && typeof ask === "object");
    const leftOver = Math.max(0, Math.trunc(Number(status.left?.tabs) || 0));
    const connected = Number(status.sessions) > 0; // so an agent could start at any moment

    // Whoever stopped the agents reads that before everything else, also before what Safari or an agent wants of them.
    if (status.state === "paused") return stopped(kit, status, status.paused?.by === "focus" ? "focus" : "you");

    if (status.state === "waiting" && asks.length) {
      // A question belongs to one tab. Another one can show the same site, also one of the person's own.
      const ask = asks.find((one) => isHere(page, page?.asks, one)) || asks[0];
      const where = site(ask.host);
      const near = isHere(page, page?.asks, ask);
      tell("waiting", near ? say("ask_here", tagged) : where ? say("ask_on", tagged, apart(where)) : say("ask", tagged),
        apart(plain(ask.what, 160)));
      // On the page itself the next thing to press is that it is done; from anywhere else it is the way there.
      if (near) {
        view.lead = say("when_done");
        view.primary = goOn("done", { id: ask.id, main: true });
      } else {
        view.primary = button("show", "do_take", { id: ask.id, main: true });
      }
      if (!near && connection.shown?.includes(ask.id)) {
        view.or = say("or_done");
        view.secondary = goOn("done", { id: ask.id });
      } else orStop(kit);
      if (asks.length > 1) view.more = say.count("asks", asks.length - 1);
      else if (active.some((job) => host(job.host) !== host(ask.host))) view.more = say("others");
      return;
    }

    // Safari would stop an agent at every new site. That is this profile's own matter, which the server cannot see.
    if (connection.sites === false && (connection.here || connection.perhaps)) return asksPerSite(kit, status.state === "working");

    if (status.state === "trouble") {
      const code = String(status.trouble?.code || "");
      const why = ["asleep", "not_paired", "safari_closed"].includes(code) ? code : "no_extension";
      const tried = connection.repair === "failed";
      tell("trouble", say("trouble", tagged), say(tried ? "trouble_tried" : `trouble_${why}`));
      // The button itself says that it is at work.
      view.primary = button("fix", connection.repair === "trying" ? "connecting" : tried ? "do_again" : "do_fix", { main: true });
      if (why === "not_paired") {
        view.or = say("or");
        askForCode(view, "secondary", button("type", "do_code"), say);
      }
      return;
    }

    if (status.state === "working" || (active.length && !["left", "resting"].includes(status.state))) {
      describeWork(active, kit);
      if (leftOver) view.left = { text: say.count("leftover", leftOver), lead: say("can"), ...closing(leftOver, kit) };
      return;
    }

    const [done] = Array.isArray(status.done) ? status.done : [];
    const what = done ? plain(done.task, 80) || site(done.host) : "";
    if (what && Number(done.at) > 0) view.note = say("last", apart(what), ago(Number(done.at), kit.now, kit.lang, say));

    if (leftOver) {
      tell("left", say.count("left", leftOver));
      view.lead = say("can");
      view.primary = closing(leftOver, kit);
      if (connected) orStop(kit);
      return;
    }
    const first = connected && !what && !page?.owned && !(Number(status.tabs?.open) > 0);
    tell("resting", say("resting", tagged), first ? say("resting_ready") : "");
    if (page?.owned) view.here = say("here_held", agent);
    // An agent that thinks between two steps looks like one that is done. Before the first page of all there is nothing
    // to stop.
    if (connected && !first) {
      view.lead = say("to_be_sure");
      view.primary = button("pause", "do_stop_all");
    }
  }

  function orStop({ say, button, view }) {
    view.or = say("or");
    view.secondary = button("pause", "do_stop_all");
  }

  // Closing is not the main button: a page the agent left may hold something the person still wants to see.
  function closing(count, { button }) {
    return button("close", count === 1 ? "do_close_one" : "do_close_many");
  }

  function describeWork(active, { say, agent, tagged, button, tell, view, page, lang, connection }) {
    const names = new Set(active.map((job) => job.agent || ""));
    const here = page?.owned ? active.find((job) => isHere(page, page.jobs, job)) : null;
    const hereSentence = (name) => (!page?.owned ? ""
      : !here ? say("here_held", name)
        : say(["reading", "looking", "clicking", "filling"].includes(here.doing) ? `here_${here.doing}` : "here_working", name));

    view.lead = say("can");
    view.primary = button("pause", "do_stop");
    if (active.length === 0) {
      tell("working", say("working_some", tagged));
      view.here = hereSentence(agent);
    } else if (active.length === 1) {
      const [job] = active;
      const where = site(job.host);
      const task = plain(job.task, 80);
      const doing = task || !DOING.has(job.doing) ? "running" : job.doing;
      tell("working",
        here ? hereSentence(tagged) : where ? say(`now_${doing}`, tagged, apart(where)) : say("working_one", tagged),
        apart(task));
      if (!here) {
        view.here = hereSentence(agent);
        view.or = say("or");
        view.secondary = button("show", "do_show", { id: job.id });
      }
    } else {
      tell("working", say.count("working", active.length, tagged));
      view.here = hereSentence(agent);
      // The server names the page that was used last first, and with several agents at work that is another one every moment.
      // A person reads the list and then presses a row, so a page keeps its row for as long as somebody works in it.
      const standing = (connection.rows || []).map((id) => active.find((job) => job.id === id));
      const others = active.filter((job) => !standing.includes(job));
      const listed = Array.from({ length: LISTED }, (_, row) => standing[row] || others.shift()).filter(Boolean);
      view.jobs = listed.map((job) => {
        const where = site(job.host);
        const task = plain(job.task, 80);
        const who = names.size > 1 ? agentName(job.agent, say) : "";
        return {
          act: "show",
          id: job.id,
          text: task ? apart(task)
            : where ? say(`job_${DOING.has(job.doing) ? job.doing : "running"}`, apart(where)) : say("job_page"),
          place: [task ? apart(where) : "", who].filter(Boolean).join(" \u00b7 "),
          hint: opening(say("do_show"), lang),
        };
      });
      if (active.length > LISTED) view.more = say.count("more", active.length - LISTED);
    }
  }

  function stopped({ say, goOn, tell, view, locale }, status, by) {
    const held = Math.max(0, Math.trunc(Number(status?.held) || 0));
    const until = Number(status?.paused?.until) || 0;
    const time = until && new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(until);
    tell("paused", by === "focus" ? say("stopped_focus") : until ? say("stopped_until", time) : say("stopped_you"));
    if (held) view.note = say.count("held", held);
    else if (Number(status?.tabs?.open) > 0) view.note = say("pages_kept");
    view.lead = say("whenever");
    view.primary = goOn("resume", { main: true });
  }

  function asksPerSite(kit, working = false) {
    const { say, button, tell, view, connection } = kit;
    if (connection.refused) {
      tell("sites", say("sites_no"), say("sites_refused"));
      view.primary = button("allow", "do_again", { main: true });
      return;
    }
    tell("sites", say("sites"));
    view.lead = say("sites_lead");
    view.primary = button("allow", "do_allow", { main: true });
    if (working) orStop(kit);
  }

  // The way in by a code, for a Mac where the two did not find each other by themselves. The button opens the form.
  function askForCode(view, slot, opener, say) {
    view[slot] = opener;
    view.code = { label: say("code_label"), submit: say("do_connect") };
  }

  // What the form says back: "checking", "empty", or the background's reply. That reply carries a sentence in English,
  // which in some versions is written for a log, so only its meaning is taken from it.
  function codeReply(reply, { agent = "Claude", message = (key, values) => root.browser.i18n.getMessage(key, values) } = {}) {
    const say = speaker(message);
    if (reply === "checking" || reply === "empty") return say(`code_${reply}`);
    if (reply?.ok) return say("code_ok");
    const reason = String(reply?.error || "");
    const [free] = /too many/i.test(reason) ? reason.match(/\d{1,2}:\d{2}/) || [] : [];
    if (free) return say("code_locked", free);
    if (/expired|ran out|too many|waiting/i.test(reason)) return say("code_expired");
    if (/too old/i.test(reason)) return say("code_old");
    if (/no safari mcp server/i.test(reason)) return say("code_closed", agentName(agent, say));
    if (/not valid|not right/i.test(reason)) return say("code_wrong");
    return say("failed");
  }

  function describeBefore(link, kit) {
    const { say, tagged, button, tell, view, connection } = kit;
    if (!["old", "none", "code", "connecting"].includes(link)) return tell("moment", say("moment"));
    if (connection.sites === false && !connection.idle) return asksPerSite(kit);
    if (link === "connecting") return tell("connecting", say("connecting"));
    if (link === "none") {
      // Nobody answers. Before the first connection the app may be open and simply not know Safari MCP yet.
      tell("closed", say(connection.agent ? "closed" : "closed_new", tagged), say("closed_how"));
      if (!connection.agent) view.note = say("closed_note");
      return;
    }
    if (link === "code" || connection.auth) {
      tell("code", say(connection.auth === "rejected" ? "code_again" : "code", tagged), say("code_how"));
      askForCode(view, "primary", button("type", "do_code", { main: true }), say);
      return;
    }
    // A server from before the control channel. The background's own switch is all there is, so say only what it knows.
    if (!connection.here) return tell("elsewhere", say("elsewhere", tagged));
    tell("connected", say("connected", tagged));
    view.lead = say("can");
    view.primary = button("pause", "do_stop");
  }

  root.FaceState = { describe, codeReply, joined, plain };
})(globalThis);
