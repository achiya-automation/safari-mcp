// What the page scripts of drag.js and give-file.js share, and how one that has to wait gives its answer.
//
// The functions below run in the page. They are written into a script as they stand, and it goes out as one line: no
// comment inside them ends with its line, and they name only the page's own things and each other.
/* global document -- the page's own. */

/** Waits. Each wait begins from a message: in a page that is not in front, a chain of timers soon ticks only once a second. */
export function rest(ms) {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); setTimeout(done, ms); };
    port2.postMessage(0);
  });
}

/** Where to look for something: the page, and what a search in it does not reach, open web components and frames of the same site. */
export function roots(root = document) {
  const all = [root];
  for (const el of root.querySelectorAll("*")) {
    const inner = el.shadowRoot || (el.localName === "iframe" && el.contentDocument);
    if (inner) all.push(...roots(inner));
  }
  return all;
}

export function find(selector) {
  return document.querySelector(selector) || roots().map((root) => root.querySelector(selector)).find(Boolean) || null;
}

/** An element in the words of a reply: its tag, its id or its name, and how its text begins. */
export function nameOf(el, said = /^(HTML|BODY)$/.test(el.tagName) ? "" : el.getAttribute("aria-label") || el.textContent || "") {
  let text = said.replace(/\s+/g, " ").trim();
  /* Much text is told by its first words, which are mostly a title. */
  const texts = text.length > 40 && !el.getAttribute("aria-label") ? el.ownerDocument.createTreeWalker(el, 4) : null;
  if (texts) text = "";
  while (!text && texts?.nextNode()) text = texts.currentNode.data.replace(/\s+/g, " ").trim();
  const field = el.getAttribute("name");
  return el.tagName + (el.id ? `#${el.id}` : field ? `[name=${field}]` : "") + (text ? ` "${text.length > 40 ? `${text.slice(0, 40)}\u2026` : text}"` : "");
}

/**
 * The script that runs `main` with `args` in the page, `helpers` beside it. `more` is JavaScript for one argument after these.
 * The extension waits for the promise it gives. AppleScript cannot, so the answer also stays on the page until it is asked for.
 * What such a script does may lead the page on to another one, and a script whose answer is lost on the way is started again
 * there. So a page that came after the call says `gone`, and does nothing.
 */
export function waitingScript(main, helpers, args, more = "") {
  const given = [...args.map((arg) => JSON.stringify(arg ?? null)), more].filter(Boolean).join(",");
  return `(function(){if(performance.timeOrigin>${Date.now()})return Promise.resolve('{"gone":true}');${helpers.join("")}` +
    `var said=window.__mcpSaid={};var run=(${main})(${given});` +
    "run.then(function(facts){said.facts=facts},function(e){said.failed=String(e&&e.message||e)});return run})()";
}
export const SAID_JS = "JSON.stringify(window.__mcpSaid||{gone:true})";
