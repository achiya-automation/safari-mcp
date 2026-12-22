// What a person is told, as one pure function.
//
// describe() turns the status the server sends (or the lack of one) into a view: one sentence, at most one main
// button, at most three jobs, and the shape, tooltip and number of the toolbar button. It draws nothing and asks
// nobody, so the look can be replaced without touching it, and every state can be checked without Safari.
// The words live in _locales; this file only chooses between them.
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
  // plain text on one line: no control characters, nothing that turns the reading direction of our own words.
  function plain(value, max) {
    const text = String(value ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\p{Cf}+/gu, "")
      .normalize("NFC").replace(/\s+/g, " ").trim();
    const characters = [...text];
    return characters.length <= max ? text : `${characters.slice(0, max - 1).join("").trimEnd()}\u2026`;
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
    const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    if (minutes < 60) return relative.format(-minutes, "minute");
    if (minutes < 24 * 60) return relative.format(-Math.floor(minutes / 60), "hour");
    return relative.format(-Math.floor(minutes / (24 * 60)), "day");
  }

  function agentName(value, say) {
    const name = plain(value, 24);
    if (!name) return say("agent_unknown");
    return name.toLowerCase() === "claude" ? say("agent_claude") : apart(name);
  }

  /**
   * @param {object|null} status  the status object of the control channel, or null when there is none
   * @param {object} options
   * @param {string} options.lang        language of the catalogue, "en" or "he"
   * @param {string} [options.locale]    how the person writes a time, for example "en-GB"
   * @param {number} [options.now]       the time now
   * @param {number} [options.seenAt]    when the status was true, for one drawn from memory
   * @param {{host: string, owned: boolean}|null} [options.page]  the page in front, when it is known
   * @param {object} [options.connection]
   *   link     "live" | "old" | "none" | "code" | "connecting" | "moment"
   *   enabled  false when the switch of an earlier version is still off
   *   here     true when the agents work through this Safari profile
   *   sites    false when Safari still asks on every site and this profile needs it not to
   *   auth     "" | "unpaired" | "rejected", as the background reports it
   *   agent    the last agent's name, for sentences without a status
   *   shown    ids of questions whose page the person has already been taken to
   *   repair   "" | "trying" | "failed", after Fix It was pressed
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
    const agent = live
      ? agentName(status.agent || onlyName(status.jobs), say)
      : agentName(connection.agent || "Claude", say);

    const view = {
      kind: "moment", sentence: "", detail: "", place: "", here: "",
      primary: null, secondary: null, jobs: [], more: "", left: null, last: "",
      code: null, failed: "", icon: "resting", badge: "", title: say("app_name"),
      lang, dir: RIGHT_TO_LEFT.has(lang) ? "rtl" : "ltr",
    };
    const button = (act, label, extra = {}) => ({ act, label: say(label), main: false, ...extra });
    const tell = (kind, sentence, detail = "") => Object.assign(view, { kind, sentence, detail });
    const kit = { say, agent, button, tell, view, connection, page, now, seenAt, lang, locale };

    // An earlier version's switch, still off, holds Safari back whatever the server says, and never ends by itself.
    if (connection.enabled === false) stopped(kit, live ? { held: status.held, tabs: status.tabs } : null, "you");
    else if (live) describeLive(status, kit);
    else describeBefore(link, kit);

    view.icon = ICONS[view.kind] || "resting";
    if (live) view.badge = badge(status);
    // The tooltip changes only with the state, not with every page that comes and goes.
    const short = view.kind === "working" ? say("working_some", agent)
      : view.kind === "waiting" ? [view.sentence, view.detail || view.place].filter(Boolean).join(": ")
        : view.icon === "resting" ? "" : view.sentence;
    if (short) view.title = say("tip", short);
    if (connection.failed) view.failed = say("failed");
    return view;
  }

  // Safari paints every badge red, so it is kept for the one thing that needs the person: open questions.
  function badge(status) {
    const count = Array.isArray(status.asks) ? status.asks.length : 0;
    return count > 99 ? "99+" : count ? String(count) : "";
  }

  // The name to use when the status has none: several agents are connected, but only one of them holds pages.
  function onlyName(jobs) {
    const names = new Set((Array.isArray(jobs) ? jobs : []).map((job) => job?.agent || ""));
    return names.size === 1 ? [...names][0] : "";
  }

  function describeLive(status, kit) {
    const { say, agent, button, tell, view, connection, page, seenAt } = kit;
    const jobs = (Array.isArray(status.jobs) ? status.jobs : []).filter((job) => job && typeof job === "object");
    const active = jobs.filter((job) => seenAt - Number(job.at || 0) <= ACTIVE_MS);
    const asks = (Array.isArray(status.asks) ? status.asks : []).filter((ask) => ask && typeof ask === "object");
    const leftOver = Math.max(0, Math.trunc(Number(status.left?.tabs) || 0));

    if (status.state === "waiting" && asks.length) {
      const [ask] = asks;
      const where = site(ask.host);
      tell("waiting", say("ask", agent), apart(plain(ask.what, 140)));
      view.place = apart(where);
      // On the page itself the next thing to press is "I'm done"; from anywhere else it is the way there.
      const there = button("show", "do_show", { id: ask.id });
      const done = button("done", "do_done", { id: ask.id });
      const everything = button("pause", "do_stop_all");
      if (where && host(page?.host) === host(ask.host)) {
        view.primary = { ...done, main: true };
        view.secondary = everything;
      } else {
        view.primary = { ...there, main: true };
        view.secondary = connection.shown?.includes(ask.id) ? done : everything;
      }
      if (asks.length > 1) view.more = say.count("asks", asks.length - 1);
      else if (active.some((job) => host(job.host) !== host(ask.host))) view.more = say("others");
      return;
    }

    // Safari would stop an agent at every new site. That is this profile's own matter, which the server cannot see.
    if (connection.sites === false && connection.here) return asksPerSite(kit);

    if (status.state === "trouble") {
      const code = String(status.trouble?.code || "");
      const why = ["asleep", "not_paired", "safari_closed"].includes(code) ? code : "no_extension";
      tell("trouble", say("trouble", agent), say(
        connection.repair === "trying" ? "trouble_trying" : connection.repair === "failed" ? "trouble_tried" : `trouble_${why}`));
      view.primary = button("fix", "do_fix", { main: true });
      if (why === "not_paired") view.code = codeForm(say);
      return;
    }

    if (status.state === "paused") return stopped(kit, status, status.paused?.by === "focus" ? "focus" : "you");

    if (status.state === "working" || (active.length && !["left", "resting"].includes(status.state))) {
      describeWork(active, kit);
      if (leftOver) view.left = { text: say.count("leftover", leftOver), ...closing(leftOver, kit) };
      return;
    }

    const [done] = Array.isArray(status.done) ? status.done : [];
    const what = done ? plain(done.task, 80) || site(done.host) : "";
    if (what && Number(done.at) > 0) view.last = say("last", apart(what), ago(Number(done.at), kit.now, kit.lang, say));

    if (leftOver) {
      tell("left", say.count("left", leftOver));
      view.primary = closing(leftOver, kit);
      return;
    }
    const first = !what && !page?.owned && Number(status.sessions) > 0;
    tell("resting", say("resting", agent), first ? say("resting_ready") : "");
    if (page?.owned) view.here = say("here_held", agent);
  }

  // Closing is not the main button: a page the agent left may hold something the person still wants to see.
  function closing(count, { button }) {
    return button("close", count === 1 ? "do_close_one" : "do_close_many");
  }

  function describeWork(active, { say, agent, button, tell, view, page }) {
    const names = new Set(active.map((job) => job.agent || ""));
    const here = page?.owned ? active.find((job) => host(job.host) === host(page.host)) : null;
    const hereSentence = !page?.owned ? ""
      : !here ? say("here_held", agent)
        : say(["reading", "looking", "clicking", "filling"].includes(here.doing) ? `here_${here.doing}` : "here_working", agent);

    if (active.length === 0) {
      tell("working", say("working_some", agent));
      view.here = hereSentence;
    } else if (active.length === 1) {
      const [job] = active;
      const where = site(job.host);
      const task = plain(job.task, 80);
      const doing = task || !DOING.has(job.doing) ? "running" : job.doing;
      tell("working",
        here ? hereSentence : where ? say(`now_${doing}`, agent, apart(where)) : say("working_one", agent),
        apart(task));
      if (!here) {
        view.here = hereSentence;
        view.secondary = button("show", "do_show", { id: job.id });
      }
    } else {
      tell("working", say.count("working", active.length, agent));
      view.here = hereSentence;
      view.jobs = active.slice(0, LISTED).map((job) => {
        const where = site(job.host);
        const task = plain(job.task, 80);
        const who = names.size > 1 ? agentName(job.agent, say) : "";
        return {
          act: "show",
          id: job.id,
          text: task ? apart(task)
            : where ? say(`job_${DOING.has(job.doing) ? job.doing : "running"}`, apart(where)) : say("job_page"),
          place: [task ? apart(where) : "", who].filter(Boolean).join(" \u00b7 "),
          hint: say("do_show"),
        };
      });
      if (active.length > LISTED) view.more = say.count("more", active.length - LISTED);
    }
    view.primary = button("pause", "do_stop");
  }

  function stopped({ say, agent, button, tell, view, locale }, status, by) {
    const held = Math.max(0, Math.trunc(Number(status?.held) || 0));
    const until = Number(status?.paused?.until) || 0;
    const lines = [];
    if (held) lines.push(say.count("held", held));
    if (until) {
      const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(until);
      lines.push(say("until", agent, time));
    } else if (Number(status?.tabs?.open) > 0) {
      lines.push(say("pages_kept"));
    }
    tell("paused", say(by === "focus" ? "stopped_focus" : "stopped_you"), lines.join(" "));
    view.primary = button("resume", "do_continue", { main: true });
  }

  function asksPerSite({ say, button, tell, view, connection }) {
    tell("sites", say("sites"), say(connection.refused ? "sites_refused" : "sites_why"));
    view.primary = button("allow", "do_allow", { main: true });
  }

  // The way in by a code, for a Mac where the two did not find each other by themselves.
  function codeForm(say) {
    return { open: say("do_code"), label: say("code_label"), submit: say("do_connect") };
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
    const { say, agent, button, tell, view, connection } = kit;
    if (!["old", "none", "code", "connecting"].includes(link)) return tell("moment", say("moment"));
    if (connection.sites === false) return asksPerSite(kit);
    if (link === "connecting") return tell("connecting", say("connecting"));
    if (link === "none") {
      // Nobody answers. Before the first connection the app may be open and simply not know Safari MCP yet.
      const known = connection.agent ? "closed" : "closed_new";
      return tell("closed", say(known, agent), say(`${known}_how`));
    }
    if (link === "code" || connection.auth) {
      tell("code", say(connection.auth === "rejected" ? "code_again" : "code", agent), say("code_how"));
      view.code = codeForm(say);
      return;
    }
    // A server from before the control channel. The background's own switch is all there is, so say only what it knows.
    if (!connection.here) return tell("elsewhere", say("elsewhere", agent));
    tell("connected", say("connected", agent));
    view.primary = button("pause", "do_stop");
  }

  root.FaceState = { describe, codeReply };
})(globalThis);
