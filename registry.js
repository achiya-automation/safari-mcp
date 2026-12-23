// What every tool of the server shares: a call can name its tab, and a tool has one name for everybody who calls it.
//
// The MCP SDK drops, without a word, every argument a tool's schema does not list. A tool without a `receipt` parameter
// therefore took a call that named its tab and worked on the session's current tab, which was sometimes another one.
// buildServer passes every registration through here, so a tool that is added later cannot forget the parameter.

// These work on no tab, or on none yet. Two of them take a receipt all the same: safari_run_script hands it to its steps,
// and with safari_ask_person it says which page the question is about.
export const ACTS_ON_NO_TAB = new Set([
  "safari_new_tab", "safari_list_tabs", "safari_run_script", "safari_wait", "safari_setup", "safari_doctor", "safari_ask_person",
  "safari_reload_extension", "safari_clipboard_read", "safari_clipboard_write",
]);

// A step of safari_run_script and a command of the shell (client.js) may leave out the prefix, use a shorter word, or the
// name of an action of the first version whose tool goes by another one.
const SHORT = { read: "read_page", see: "snapshot", shot: "screenshot", eval: "evaluate", go: "navigate" };
const FORMER = {
  getElementInfo: "get_element", querySelectorAll: "query_all", getPageSource: "get_source", waitForTime: "wait",
  getLocalStorage: "local_storage", getSessionStorage: "session_storage", getAccessibilityTree: "accessibility_snapshot",
  getPerformanceMetrics: "performance_metrics", replaceEditorContent: "replace_editor", mockNetworkRoute: "mock_route",
};
const snake = (verb) => verb.replace(/^.*safari_/, "").replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** The tool that a step calls "shot", "readPage" or "safari_read_page". */
export const toolName = (verb) => `safari_${SHORT[verb] || FORMER[verb] || snake(verb)}`;

/**
 * A tool's description, parameters and handler, with a receipt for a tool that has none of its own.
 * `param` is the parameter; `useTab(receipt)` makes the tab it names the session's current one, where such a tool works.
 */
export function withReceipt(name, [description, shape, handler], { param, useTab }) {
  if (shape.receipt || ACTS_ON_NO_TAB.has(name)) return [description, shape, handler];
  return [description, { ...shape, receipt: param }, ({ receipt, ...args } = {}, extra) => {
    if (receipt) useTab(receipt);
    return handler(args, extra);
  }];
}
