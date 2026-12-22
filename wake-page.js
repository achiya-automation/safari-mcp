// wake-page.js: the small local page that wakes the extension where it holds no bell, and the
// AppleScript that opens and closes it. wake.js decides when.
//
// Two things need a page in the profile's own window, and only this host can put one exactly there:
// Safari's WebExtension APIs cannot say which profile a new tab lands in, and an earlier version that
// let the extension open one popped tabs into the user's personal window.
//   Waking. A page that loads is an event for the extension, and Safari loads its background script
//   for it.
//   Proving the profile. The first time, a worker proves its profile by writing a nonce into the title
//   of a web page, which this host then finds in the profile's window (extension/background.js
//   `_verifyProfileMatch`). A window that shows nothing but Favorites has no such page (14.12.26: a
//   profile lost its extension that way after its last web tab was closed), and this one serves.
//
// The page comes from this server, so nothing leaves the Mac. It opens behind the window's current tab,
// never in front of it, and is closed as soon as the extension asks for a command.

import { escAppleScriptString, profileWindowTest } from "./injected-escape.js";

export const WAKE_PAGE_PATH = "/wake";

export const WAKE_PAGE_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>One moment</title>' +
  '<meta name="robots" content="noindex"></head><body><p>This tab wakes the Safari extension ' +
  "and closes by itself in a few seconds.</p></body></html>";

export function wakePageUrl(port) {
  return `http://127.0.0.1:${Number(port)}${WAKE_PAGE_PATH}`;
}

// AppleScript that sets `target` to the window the page belongs in, and `unnamed` when a window did
// not say its name, as on a locked screen: then nobody knows whether the profile has one. A window is
// named by its id from here on: "front window" is another one as soon as the user clicks it.
function findWindow(profile, provenWindowId) {
  const start = "  set target to missing value\n  set unnamed to false\n";
  if (!profile) return `${start}  if (count of windows) is greater than 0 then set target to window id (id of front window)`;
  return `${start}  repeat with w in every window
${profileWindowTest(profile, "w", "isProfileWindow", provenWindowId)}
    if isProfileWindow then
      set target to window id (id of w)
      exit repeat
    end if
    if mcpWinName is "Safari" or (mcpWinName is "" and mcpTabName is not "") then set unnamed to true
  end repeat`;
}

/**
 * Opens the page. Answers "opened <window id>", "nowindow" when the profile has no window, or
 * "unreadable" when no window says its name. A page that an earlier run of this server left behind is
 * loaded again instead of opening a second one.
 * @param {{ profile?: string, url: string, provenWindowId?: number }} options
 */
export function openWakePageScript({ profile = "", url, provenWindowId = 0 }) {
  const u = escAppleScriptString(url);
  return `tell application "Safari"
${findWindow(profile, provenWindowId)}
  if target is missing value and unnamed then return "unreadable"
  if target is missing value then return "nowindow"
  repeat with t in every tab of target
    set tabUrl to ""
    try
      set tabUrl to URL of t
    end try
    if tabUrl is missing value then set tabUrl to ""
    if tabUrl starts with "${u}" then
      set URL of t to "${u}"
      return "opened " & (id of target as text)
    end if
  end repeat
  tell target to make new tab at end of tabs with properties {URL:"${u}"}
  return "opened " & (id of target as text)
end tell`;
}

/**
 * Closes the page in the window it was opened in, or in the profile's window when that is not known.
 * Answers how many were closed.
 * @param {{ profile?: string, url: string, windowId?: number, provenWindowId?: number }} options
 */
export function closeWakePageScript({ profile = "", url, windowId = 0, provenWindowId = 0 }) {
  const u = escAppleScriptString(url);
  return `tell application "Safari"
${windowId ? `  set target to window id ${Number(windowId)}` : findWindow(profile, provenWindowId)}
  if target is missing value then return "0"
  try
    set tabCount to count of tabs of target
  on error
    return "0" -- the window is gone, and the page with it
  end try
  set closedCount to 0
  repeat with i from tabCount to 1 by -1
    set tabUrl to ""
    try
      set tabUrl to URL of tab i of target
    end try
    if tabUrl is missing value then set tabUrl to ""
    if tabUrl starts with "${u}" then
      close tab i of target
      set closedCount to closedCount + 1
    end if
  end repeat
  return closedCount as text
end tell`;
}
