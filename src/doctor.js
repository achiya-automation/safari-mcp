// What safari_doctor says. safari.js collects what macOS allows, setup.js knows how the extension
// stands, and this module puts it into words.
//
// The extension comes first, because every tool goes through it. Someone who turned it on and did
// nothing else has to read that all is well, so only what every tool needs is a check that can fail.
// What macOS has to allow for a few tools stands below the checks, with the tools it is for: off is
// how it starts on every Mac, and nobody has to change it before one of those tools is wanted.
import { EXTENSION_ONLY, NEEDS_MORE_THAN_THE_EXTENSION, STARTER } from "./extension-only.js";

const PRIVACY = "System Settings > Privacy & Security";

const usedBy = (permission) => NEEDS_MORE_THAN_THE_EXTENSION.filter(({ needs }) => needs.includes(permission)).map(({ name }) => name).join(", ");

/**
 * @param {{
 *   extension?: { connected: boolean, noSites?: boolean, quiet: boolean, say: string, where: string, note?: string } | null,
 *   safariOpen: boolean,
 *   profile?: string,
 *   provesProfile?: boolean,
 *   automation?: { state: "allowed" | "denied" | "unasked" | "closed" | "unknown", why?: string } | null,
 *   helper?: { accessibility?: boolean, screenRecording?: boolean, error?: string, signedAs?: string, sign?: string } | null,
 *   pageScripts?: boolean | null,
 *   launcher?: string,
 *   macos?: string,
 *   staleNode?: string | null,
 *   locked?: boolean,
 *   resting?: boolean,
 *   userTabs?: boolean,
 *   raises?: boolean,
 *   pause?: string[],
 *   extensionOnly?: boolean,
 * }} facts `extension` is setup.js's glance(). `provesProfile`: this server is the one that asks
 * Safari which window belongs to the profile. `automation.why` is what went wrong when Safari was
 * asked something. `pageScripts` is the hidden setting "Allow JavaScript from Apple Events", or null
 * when nobody looked. `resting`: macOS gives Safari only what background work gets (App Nap).
 * `raises`: SAFARI_MCP_RAISE_ON_NAVIGATE is on.
 */
export function doctorReport({
  extension = null, safariOpen, profile = "", provesProfile = false, automation = null, helper = null, pageScripts = null,
  launcher = STARTER, macos = "", staleNode = "",
  locked = false, resting = false, userTabs = false, raises = false, pause = [], extensionOnly = EXTENSION_ONLY,
}) {
  const checks = [];
  const check = (ok, name, says, todo = "") => checks.push({ ok, lines: [`${ok ? "✅" : "❌"} ${name}: ${says}`, ...(!ok && todo ? [`   → ${todo}`] : [])] });
  const allowAutomation = `${PRIVACY} > Automation: turn on Safari under ${launcher}, or under safari-helper if that is in the list.`;
  const offUntil = (place) => `. To turn it on: ${place}`;

  const goesThroughIt = `Call safari_setup: it goes through it with the person. The next step is: ${extension?.say}`;
  if (extension?.noSites) {
    check(false, "Safari extension", "connected, but Safari does not let it work on websites yet.", goesThroughIt);
  } else if (extension?.connected) {
    check(true, "Safari extension", `connected. ${extension.where}`.trim());
    if (extension.note) checks.at(-1).lines.push(`   ${extension.note}`);
  } else if (extension && !safariOpen) {
    check(false, "Safari extension", "it answers only while Safari is open.");
  } else if (extension?.quiet) {
    check(false, "Safari extension", "no answer right now.", "Call safari_setup: it waits for the extension, and says what to do if it stays away.");
  } else if (extension) {
    check(false, "Safari extension", "not connected.", goesThroughIt);
  }
  check(safariOpen, "Safari", safariOpen ? "open." : "closed.", "Open Safari. The extension connects by itself then.");

  // A named profile is the one case in which every tool depends on a permission: only AppleScript
  // can tell which profile a window belongs to. With Safari closed there is no answer yet.
  if (provesProfile && automation && automation.state !== "closed") {
    const { state, why } = automation;
    const question = `whether Safari MCP may ask Safari which window belongs to the profile "${profile}"`;
    if (state === "unasked") check(false, "Automation", `macOS has not asked yet ${question}.`, "It asks as soon as the extension connects. The answer is Allow.");
    else if (state === "denied") check(false, "Automation", `macOS does not let Safari MCP ask Safari which window belongs to the profile "${profile}".`, allowAutomation);
    else if (why) check(false, "Automation", `Safari was asked for its windows and did not answer (${why}).`, "Run safari_doctor again in a minute. If it stays like this, quit Safari and open it again.");
    else check(true, "Automation", `allowed, so Safari says which window belongs to the profile "${profile}".`);
  }

  const lines = [`Safari MCP doctor — ${checks.filter(({ ok }) => ok).length}/${checks.length} checks passed`, ""];
  if (staleNode && !extensionOnly) lines.push(staleNode, "");
  for (const { lines: said } of checks) lines.push(...said);
  lines.push(...pause, "");

  if (extensionOnly) {
    lines.push("Safari MCP works only through its extension here (SAFARI_MCP_EXTENSION_ONLY=1), so macOS is asked for nothing. What needs more:");
    for (const { name, what, here } of NEEDS_MORE_THAN_THE_EXTENSION) if (here) lines.push(`• ${name} (${what}): ${here}.`);
  } else {
    lines.push("For a few tools only. What is off here is no fault: turn it on when one of its tools is wanted.");
    if (automation && !provesProfile) {
      const tools = usedBy("automation");
      lines.push(`• Automation: ${{
        allowed: automation.why ? `allowed, but Safari did not answer (${automation.why}). It is for ${tools}.` : `allowed, for ${tools}.`,
        denied: `off, for ${tools}${offUntil(allowAutomation)}`,
        unasked: `not asked yet. macOS asks once, when one of these is used for the first time: ${tools}.`,
        closed: `can be looked at only while Safari is open. It is for ${tools}.`,
        unknown: `could not be looked at (${automation.why || "no answer"}). It is for ${tools}.`,
      }[automation.state]}`);
    }
    if (helper) {
      // Both are counted against whoever started this server, also what safari-helper does. A click
      // only looks whether it is allowed and makes macOS ask nobody, so that program can be missing
      // from the list of Accessibility.
      const permission = (name, allowed, tools, place) => lines.push(
        `• ${name}: ${helper.error ? "unknown, because safari-helper does not answer" : allowed ? "allowed" : "off"}, for ${tools}${helper.error || allowed ? "." : offUntil(place)}`);
      permission("Accessibility", helper.accessibility, usedBy("accessibility"),
        `${PRIVACY} > Accessibility (macOS 27 calls it "Device Control and Data Access"): turn on ${launcher}, or add it with + if it is missing, and turn on safari-helper too if it is in the list.`);
      permission("Screen Recording", helper.screenRecording, "screenshots while the extension is not connected; without it the page draws itself",
        `${PRIVACY} > Screen & System Audio Recording: turn on ${launcher}.`);
      if (helper.error) lines.push(`• safari-helper, which does the real clicks and key presses, does not answer (${helper.error}). It starts again by itself; if this stays, reinstall Safari MCP.`);
      if (helper.signedAs) lines.push(`• safari-helper is signed as "${helper.signedAs}", not as the package signs it, so a permission given to safari-helper itself can be lost. To sign it again: ${helper.sign}`);
    }
    if (!profile) {
      const seen = pageScripts === null ? "" : pageScripts ? " It is on." : " It is off.";
      lines.push(`• "Allow JavaScript from Apple Events" in Safari's Developer settings: for ${usedBy("pageScripts")}, and for working without the extension. ` +
        `With the extension nothing else needs it.${seen}`);
    }
    if (macos) lines.push(`• ${macos}`);
  }

  // Neither passes nor fails, but "why did it touch my tab" and "why did a real click become a page
  // event" have to have an answer here, and not in the settings of the app that started the server.
  // The first one acts only where AppleScript does the switching (ownership-state.js, allowUserTabs).
  const appleScript = !extension?.connected && !profile && !extensionOnly;
  lines.push("",
    `ℹ️ Tab adoption (SAFARI_MCP_ALLOW_USER_TABS): ${!userTabs
      ? "off (default) — the session acts only on tabs it opened itself."
      : appleScript
        ? "ON — while the extension is not connected, safari_switch_tab may take over a tab you already had open. safari_close_tab still refuses that tab."
        : "ON, but it changes nothing here — with the extension, or in a profile, safari_switch_tab goes only to tabs that Safari MCP opened."}`,
    extensionOnly
      ? `${locked ? "🔒 Screen: locked" : "🔓 Screen: unlocked"} — the tools work the same either way.`
      : locked
        ? "🔒 Screen: locked — page tools keep working, screenshots and safari_save_pdf are drawn by the page itself, safari_native_* fall back to page events (isTrusted=false) unless requireTrusted:true."
        : "🔓 Screen: unlocked — every tool, native input and screen captures included.");
  // So does this one, and it is spoken of only where somebody turned it on: whoever did waits for a
  // page to come to the front.
  if (raises) {
    lines.push(`ℹ️ Safari to the front (SAFARI_MCP_RAISE_ON_NAVIGATE): ${appleScript
      ? "ON — while the extension is not connected, safari_navigate and safari_navigate_and_read bring Safari to the front."
      : "ON, but nothing comes to the front here — with the extension, or in a profile, a page opens behind what you look at. `npx safari-mcp show-tabs` brings the page an agent works in to the front."}`);
  }
  if (resting) {
    lines.push("🐢 Safari: macOS slows it down right now, because the screen is locked or its windows are covered. Every tool works, and a call can take longer.");
  }
  return lines.join("\n");
}
