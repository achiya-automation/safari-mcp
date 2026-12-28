// ~/.safari-mcp/blocked-hosts: the sites that the person at this Mac keeps agents out of, one in a line, and the wall that
// holds them out.
//
// The person may write the list by hand, so it is read the way it is meant: `bank.example`, `*.bank.example`, `www.bank.example`
// and an address pasted from the browser all stand for that site and everything under it. What follows a # is a remark. The
// file is read for every call, so a change counts at once. A line that names no site, or a file that cannot be read, stops
// the calls and says so: a wall that is quietly not there is worse than none.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ACTS_ON_NO_TAB, toolName } from "./registry.js";

// ---------- the list ----------

const LIST = "~/.safari-mcp/blocked-hosts";

/** The host of an address as the browser has it: in lower case, and a name in another script as it goes over the net. */
function hostOf(address) {
  try { return new URL(address.replace(/^blob:/i, "")).hostname.replace(/\.$/, ""); } catch { return ""; }
}

/** The site that a line stands for, "" when it is empty or a remark, or null when it names none. */
function siteIn(line) {
  const named = line.replace(/#.*/, "").trim();
  if (!named) return "";
  const host = hostOf(`https://${named.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^\*?\./, "")}`);
  return /^(?:[\w.-]+|\[[\da-f:.]+\])$/.test(host) ? host.replace(/^www\.(?=.*\.)/, "") : null;
}

const stop = (began, what, why) => Object.assign(new Error(`BLOCKED: ${began ? what : "nothing ran"}. ${why}`), { code: "BLOCKED", ran: began ? "yes" : "no" });

/** The hosts that `file` lists. Without a file there are none. `began`: the call that asks had already done something. */
export function blockedHosts(file, began = false) {
  const unclear = (why) => Object.assign(stop(began, "this call had to stop", `${why}, so it is not clear where the person at this Mac wants no agent. Ask them to correct that file.`), { why });
  let text;
  try { text = readFileSync(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return [];
    throw unclear(`${LIST} cannot be read (${error.code})`);
  }
  return text.split("\n").map((line, at) => {
    const site = siteIn(line);
    if (site === null) throw unclear(`Line ${at + 1} of ${LIST} names no site`);
    return site;
  }).filter(Boolean);
}

/** Which of `hosts` an address belongs to, or "". */
export function blockedBy(address, hosts) {
  const host = hosts.length ? hostOf(String(address)) : "";
  return hosts.find((one) => host === one || host.endsWith(`.${one}`)) || "";
}

/**
 * What takes the whole window, a picture of it or the real mouse, cannot leave out the part of a page where it shows a listed
 * site inside itself. A picture is then drawn by the page (_pictured in safari.js), and for real input this is the answer.
 */
export const shownInside = (site) => stop(false, "", `This page shows ${site} inside itself, and the person at this Mac keeps agents out of that site. ` +
  "Real input goes to the window, so it could reach that part. Use safari_click, safari_fill or safari_press_key, which act on one element of the page.");

// ---------- the wall ----------

const tools = (names) => new Set(names.split(" ").map(toolName));
const OPENS_AN_ADDRESS = tools("new_tab navigate navigate_and_read");
const LEAVES_THE_PAGE = tools("close_tab switch_tab");
// A page can send these on to another site, and their reply tells of the page where they ended.
const ENDS_SOMEWHERE = tools("navigate navigate_and_read click_and_read click_and_wait fill_and_submit go_back go_forward reload");
// These tell of tabs, the person's own among them, with the title and the address of each.
const TELLS_OF_TABS = tools("list_tabs new_tab switch_tab click_and_open_popup");

const parsed = (given) => { if (typeof given !== "string") return given; try { return JSON.parse(given); } catch { return null; } };

/**
 * Every tool stands behind it, so a client's call, a step of safari_run_script and a command from a shell stop at the same
 * wall: an address is looked at before it is opened, and a tab before anything is read or done in it. To leave is always
 * allowed.
 *   file       the person's list
 *   context    the AsyncLocalStorage of a call. The wall goes along in it, for a tab that moves to such a site by itself
 *              (_followTab in index.js) and for steps that are no tools (host.js)
 *   addressOf  the address of the tab that a call works in, by its receipt or, without one, of the session's current tab
 */
export function createWall({ file, context, addressOf }) {
  /** Stops a call at the address of a listed site. `began`: it had already done something when it came there. */
  function site(address, began = false) {
    const host = blockedBy(address, blockedHosts(file, began));
    if (!host) return;
    throw stop(began, "this call was led to a site where it had to stop", `The person at this Mac keeps agents out of ${host}. ` +
      `Do not look for another way in, and leave the list as it is (${LIST}). Go on without that site, or say what you needed there.`);
  }

  /**
   * Stops a call before it runs. `name` is a tool, or what a step calls one, and `where` tells the address of the tab that it
   * would work in. There is a promise to wait for only when a page has to be asked: a call that names no tab works in the one
   * that is the session's when it comes, and even one turn of the event loop would let a call alongside change that.
   */
  function tool(name, { url, receipt } = {}, where = addressOf) {
    const called = toolName(name);
    if (OPENS_AN_ADDRESS.has(called)) return site(url);
    if (ACTS_ON_NO_TAB.has(called) || LEAVES_THE_PAGE.has(called) || !blockedHosts(file).length) return undefined;
    const address = where(receipt);
    return typeof address === "string" ? site(address) : address.then((one) => site(one));
  }

  /**
   * What a reply may tell of a listed site. A call that ended there ends here, before its caller sees the page. Of a tab it
   * says that there is one, and not what it shows. The older form of safari_run_script gives what its steps gave as a list,
   * [{ action, result }…].
   */
  function cleared(name, given) {
    const called = toolName(name);
    const [ended, tells] = [ENDS_SOMEWHERE, TELLS_OF_TABS].map((those) => those.has(called));
    if (!ended && !tells && called !== "safari_run_script") return given;
    const hosts = blockedHosts(file, true);
    const told = hosts.length ? parsed(given) : null;
    if (ended) site(told?.url, true);
    if (ended || !told || typeof told !== "object" || !(tells || Array.isArray(told))) return given;
    const without = (tab) => {
      const blocked = blockedBy(tab.safeUrl ?? tab.url, hosts);
      if (!blocked) return tab;
      const { title: _title, url: _url, safeUrl: _safeUrl, ...rest } = tab;
      return { ...rest, blocked };
    };
    const one = tells ? without : (step) => (step?.action ? { ...step, result: cleared(String(step.action), step.result) } : step);
    const clear = Array.isArray(told) ? told.map(one) : one(told);
    return typeof given === "string" ? JSON.stringify(clear) : clear;
  }

  /**
   * The list for the extension: it alone sees that a page shows such a site inside itself, and lets no command into that
   * part (_executeAllFrames in background.js). A list that is not clear has stopped every call before this one, except those
   * that only leave a page.
   */
  const hosts = () => { try { return blockedHosts(file); } catch { return []; } };

  const wall = { site, tool };
  return {
    ...wall,
    hosts,
    /** The handler of a tool, behind the wall. */
    guard: (name, handler) => (args, extra) => context.run({ ...context.getStore(), wall }, async () => {
      const asked = tool(name, args);
      if (asked) await asked;
      const reply = await handler(args, { ...extra, wall });
      const [first, ...more] = reply?.content ?? [];
      const text = cleared(name, first?.text);
      return text === first?.text ? reply : { ...reply, content: [{ type: "text", text }, ...more] };
    }),
  };
}

// ---------- the command ----------

/**
 * `safari-mcp block <site…>` puts sites on the list, and without a site it shows the list. No command takes one out again,
 * because an agent could use it as well: the person does that in the file. It returns the number the process ends with.
 */
export function blockCommand(words, file = join(homedir(), ".safari-mcp/blocked-hosts")) {
  const refuse = (why) => { console.error(`safari-mcp: Nothing was changed. ${why}`); return 2; };
  const edit = `open -e ${LIST}`;
  let listed;
  try { listed = blockedHosts(file); } catch (error) { return refuse(`${error.why}. Correct that first: ${edit}`); }
  if (!words.length) {
    console.log(listed.length
      ? `No agent can open these sites, or anything under them:\n${listed.map((site) => `  ${site}`).join("\n")}\nTo let agents in again, take the line out: ${edit}`
      : "Agents can open every site. To keep them out of one: npx safari-mcp block mail.example.com");
    return 0;
  }
  // A word without a dot, such as gmail, would be taken for a computer of that name, and Gmail would stay open.
  const odd = words.find((word) => !siteIn(word) || !(/[.:]/.test(word) || siteIn(word) === "localhost"));
  if (odd !== undefined) return refuse(`"${odd}" is not the address of a site. Type it the way Safari's address bar shows it, such as mail.example.com.`);
  const sites = [...new Set(words.map(siteIn))];
  const added = sites.filter((site) => !blockedBy(`https://${site}/`, listed));
  if (added.length) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    let text = "";
    try { text = readFileSync(file, "utf8"); } catch { /* the list begins with this one */ }
    // A list that was typed by hand often ends without a line break, and a second site in that line would make both of them another.
    appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${added.join("\n")}\n`, { mode: 0o600 });
  }
  console.log(`No agent can open ${sites.join(" or ")}, or anything under it${added.length ? ", from now on" : ". The list had it already"}.\nTo let agents in again, take the line out: ${edit}`);
  return 0;
}
