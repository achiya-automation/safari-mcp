// The page that the agents' window shows while none of their pages is in front (background.js, _goHome).
//
// It writes one sentence and then does nothing. It has no timer, no motion and no request, because Safari never puts
// the page in front to sleep. The words are looked up again only when the page comes to the front.
//
// A plain script. Only ASCII outside comments: Safari does not read scripts as UTF-8.
(() => {
  "use strict";
  const NAME = "\uE000"; // where the agent's name goes in the sentence

  function words(key, ...values) {
    try { return browser.i18n.getMessage(key, values) || ""; } catch { return ""; }
  }

  // The name comes from the agent's app. As in the popover it is one line of twenty characters at most, without the
  // signs that turn the direction in which the sentence is read.
  function plain(value) {
    const text = String(value ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\p{Cf}+/gu, "")
      .normalize("NFC").replace(/\s+/g, " ").trim();
    const characters = [...text];
    return characters.length <= 20 ? text : `${characters.slice(0, 19).join("").trimEnd()}\u2026`;
  }

  async function write() {
    const kept = await browser.storage.local.get("mcpFaceAgent").catch(() => null);
    const known = plain(kept?.mcpFaceAgent);
    const name = document.createElement("bdi");
    name.textContent = !known ? words("agent_unknown") || "The agent"
      : known.toLowerCase() === "claude" ? words("agent_claude") || "Claude" : known;
    const tag = document.createElement("span");
    tag.className = "agent";
    tag.append(name);

    const lang = words("lang") || "en";
    document.documentElement.lang = lang;
    document.documentElement.dir = /^(he|ar|fa|ur|yi)$/.test(lang) ? "rtl" : "ltr";
    // The catalogue has its sentences without the full stop.
    const [before, after] = `${words("home_sentence", NAME) || `${NAME} works in this window`}.`.split(NAME);
    document.querySelector("p").replaceChildren(before, tag, after);
  }

  void write();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void write(); });
})();
