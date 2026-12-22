/**
 * The page tools of safari.js over a page in jsdom. Every script a tool sends to its page runs there, so a test sees what
 * the tool says and what became of the page.
 */
import { JSDOM } from "jsdom";
import { wholeSafari } from "./whole-safari.mjs";

// What AppleScript makes of a script on its way to the page (runJS in safari.js).
const asAppleScriptSends = (script) => script.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/[\n\t]/g, " ").replace(/\r/g, "");

/**
 * `tools` names the functions of safari.js the test calls: `const { verifyState } = pageLab(html, ["verifyState"]).tools`.
 * With `asOneLine` the page gets each script as AppleScript sends it, without it as the extension does.
 */
export function pageLab(html, tools, { url = "https://example.com/", asOneLine = false, ...world } = {}) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const run = async (script) => window.eval(asOneLine ? asAppleScriptSends(script) : script);
  const safari = wholeSafari({ replaced: "", give: `withPageRoute, ${tools.join(", ")}`, ...world });
  return {
    window, document: window.document,
    tools: Object.fromEntries(tools.map((name) => [name, (args) => safari.withPageRoute({ run }, () => safari[name](args))])),
  };
}
