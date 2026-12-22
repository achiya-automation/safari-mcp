// What the server tells an agent before its first call: the MCP `instructions` string and the
// tool annotations (MCP spec 2025-03-26+).
//
// Instructions are shown to the model once per session (Claude Code puts them in the system
// prompt even while the tools themselves are deferred), so they carry the few habits that save
// the most: which tools to load, how a ref flow goes, and how to keep replies small. Every
// sentence costs tokens in every session, so the text stays short; the tool descriptions hold
// the details.
//
// Annotations are hints a client may use: Claude Code runs read-only tools side by side and
// lists them as read-only. A tool that reads session secrets (cookies, storage, clipboard,
// captured headers) is deliberately left unannotated, so a client that eases approval for
// read-only tools does not ease it for those.

export const SERVER_INSTRUCTIONS = [
  "Safari MCP drives the user's own Safari, signed in as them. Habits that keep it fast and cheap:",
  "- Where tools load on demand (Claude Code), load the usual set in one ToolSearch \"select:\" call: safari_new_tab, safari_snapshot, safari_click, safari_fill, safari_read_page and safari_close_tab, spelled as your tool list spells them.",
  "- Open a tab with safari_new_tab and pass its receipt on every later call, so you never act on another tab. Close it with safari_close_tab when done.",
  "- See a page with safari_snapshot (text with refs), not a screenshot. Act by ref: safari_click {ref}, safari_fill {ref, value}. Refs expire with the next snapshot. A selector or text not on the page yet is waited for up to 3 seconds.",
  "- After an action, safari_snapshot {diff:true} returns only what changed. {find:\"Sign in\"} returns just the matching lines, and {interactiveOnly:true} only what can be clicked or typed into. A long page is cut short; narrow it with selector or find.",
  "- For article text use safari_read_page or safari_navigate_and_read. Long text arrives in parts: the reply says where it stopped; call again with offset.",
  "- Take safari_screenshot only for visual checks, with maxWidth 800 when layout is enough.",
  "- safari_evaluate runs JavaScript in the page for anything the tools miss.",
  "- Screen locked: page tools keep working, and screenshots and PDFs are drawn by the page itself. safari_native_* fall back to page events (isTrusted=false; requireTrusted:true fails instead). Only real OS input, such as typing into a cross-origin iframe, stops with SCREEN_LOCKED.",
  "- When a call fails for no clear reason, safari_doctor says what is wrong.",
].join("\n");

const READ_ONLY = [
  "safari_read_page", "safari_get_source", "safari_snapshot", "safari_screenshot",
  "safari_screenshot_element", "safari_list_tabs", "safari_list_frames", "safari_get_element",
  "safari_query_all", "safari_accessibility_snapshot", "safari_wait", "safari_wait_for",
  "safari_verify_state", "safari_react_select_list_options",
  "safari_console_filter", "safari_get_console", "safari_network", "safari_performance_metrics",
  "safari_extract_tables", "safari_extract_meta", "safari_extract_images", "safari_extract_links",
  "safari_get_computed_style", "safari_list_indexed_dbs", "safari_css_coverage",
  "safari_inspect_viewport", "safari_safe_area_insets", "safari_check_pwa", "safari_webkit_compat",
  "safari_doctor", "safari_detect_forms", "safari_analyze_page",
];

// Change state, but nothing a second call or a reload cannot put back. Switching which tab the
// session acts on counts as a change: run side by side with a read, it would move that read.
const NON_DESTRUCTIVE = [
  "safari_ask_person", "safari_wait_for_new_tab",
  "safari_new_tab", "safari_navigate", "safari_navigate_and_read", "safari_go_back",
  "safari_go_forward", "safari_reload", "safari_switch_tab", "safari_scroll", "safari_scroll_to",
  "safari_scroll_to_element", "safari_hover", "safari_native_hover", "safari_resize",
  "safari_emulate", "safari_reset_emulation", "safari_throttle_network",
  "safari_override_geolocation", "safari_start_console", "safari_start_network_capture",
  "safari_clear_mocks",
];

// The same call twice leaves the same state as once.
const IDEMPOTENT = [
  "safari_navigate", "safari_switch_tab", "safari_scroll_to", "safari_scroll_to_element",
  "safari_resize", "safari_emulate", "safari_reset_emulation", "safari_throttle_network",
  "safari_override_geolocation", "safari_start_console", "safari_start_network_capture",
  "safari_clear_mocks", "safari_fill", "safari_clear_field", "safari_select_option",
  "safari_react_select_set", "safari_replace_editor", "safari_set_cookie",
  "safari_set_local_storage", "safari_set_session_storage", "safari_delete_cookies",
  "safari_delete_local_storage", "safari_delete_session_storage", "safari_close_tab",
];

// Read session secrets: annotated as nothing on purpose (see the top of this file).
export const SECRET_READERS = new Set([
  "safari_get_cookies", "safari_local_storage", "safari_session_storage", "safari_export_storage",
  "safari_get_indexed_db", "safari_clipboard_read", "safari_network_details",
]);

const _readOnly = new Set(READ_ONLY);
const _nonDestructive = new Set(NON_DESTRUCTIVE);
const _idempotent = new Set(IDEMPOTENT);

/** MCP tool annotations for a tool name, or undefined when the defaults should stand. */
export function annotationsFor(name) {
  if (SECRET_READERS.has(name)) return undefined;
  if (_readOnly.has(name)) return { readOnlyHint: true };
  const hints = {};
  if (_nonDestructive.has(name)) hints.destructiveHint = false;
  if (_idempotent.has(name)) hints.idempotentHint = true;
  return Object.keys(hints).length ? hints : undefined;
}

/** Every name this module classifies, for the test that keeps it in step with index.js. */
export const CLASSIFIED = new Set([...READ_ONLY, ...NON_DESTRUCTIVE, ...IDEMPOTENT, ...SECRET_READERS]);
