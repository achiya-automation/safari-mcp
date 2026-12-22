// Every tool of the server, by name, and the one rule they share: a call can name its tab.
//
// The MCP SDK drops, without a word, every argument a tool's schema does not list. A tool without a `receipt` parameter
// therefore took a call that named its tab and worked on the session's current tab, which was sometimes another one.
// buildServer passes every registration through here, so a tool that is added later cannot forget the parameter.

// These work on no tab, or on none yet.
export const ACTS_ON_NO_TAB = new Set([
  "safari_new_tab", "safari_list_tabs", "safari_run_script", "safari_wait", "safari_doctor",
  "safari_reload_extension", "safari_clipboard_read", "safari_clipboard_write",
]);

// name → { description, shape, handler, listed }: the finished tool, as a client's call reaches it. `listed` is false for
// one that SAFARI_MCP_TOOLS leaves out. In HTTP mode every session builds its own server; their tools are the same.
export const tools = new Map();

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
