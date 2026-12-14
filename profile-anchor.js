// profile-anchor.js — lets a profile's extension worker prove its profile when that
// profile's window holds no page it can script.
//
// The worker proves its profile by stamping a nonce into the title of an existing
// http(s)/file tab, which this host then finds by AppleScript in the profile's window
// (extension/background.js `_verifyProfileMatch`). It deliberately never opens a tab of
// its own: Safari's WebExtension APIs cannot say which profile a new tab lands in, and an
// earlier verifier popped tabs into the user's personal window. So a profile whose only
// window shows the Favorites page (14.12.26: «מחקר אנונימי» after its last search tab
// closed) can never prove itself, and every named-profile tool fails with "extension
// unavailable" until someone opens a web page there by hand.
//
// This host can do what the worker cannot: it finds its own profile's window by name and
// can open a background tab in exactly that window. The tab loads this daemon's own local
// page, so nothing leaves the Mac, and it is closed as soon as a worker proved the profile.
// Pure helpers only — index.js owns the timers and the osascript calls.

import { escAppleScriptString, profileWindowTest } from "./injected-escape.js";

export const ANCHOR_PATH = "/profile-anchor";
// One attempt per window of this length: a profile whose worker never probes (disabled
// extension, stale build) must not get a new tab every few seconds.
export const ANCHOR_RETRY_MS = 120000;
// Grace period after the first unverified /connect: a worker that does have a page to
// stamp proves itself within a few seconds, and then no anchor is needed.
export const ANCHOR_DELAY_MS = 8000;
// An anchor left open this long without a verification is closed anyway.
export const ANCHOR_MAX_OPEN_MS = 90000;

export const ANCHOR_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Safari MCP · profile check</title>' +
  '<meta name="robots" content="noindex"></head><body><p>Safari MCP is confirming which Safari ' +
  "profile this window belongs to. This tab closes itself in a few seconds.</p></body></html>";

export function anchorUrl(port) {
  return `http://127.0.0.1:${Number(port)}${ANCHOR_PATH}`;
}

// Whether to run the anchor script now.
export function shouldOpenAnchor({ profile, verified, isExtensionHost, now, lastAttemptAt }) {
  if (!profile || verified || !isExtensionHost) return false;
  return !lastAttemptAt || now - lastAttemptAt >= ANCHOR_RETRY_MS;
}

// AppleScript string literal body: backslashes and quotes escaped, line breaks dropped.
const asString = escAppleScriptString;

// Opens the anchor in the profile's own window only when no tab there can host the
// worker's nonce. Answers "nowindow", "has-page" or "opened".
export function openAnchorScript(profile, url) {
  const u = asString(url);
  return `tell application "Safari"
  repeat with w in every window
${profileWindowTest(profile, "w", "isProfileWindow")}
    if isProfileWindow then
      repeat with t in every tab of w
        set tabUrl to ""
        try
          set tabUrl to URL of t
        end try
        if tabUrl is missing value then set tabUrl to ""
        if tabUrl starts with "http:" or tabUrl starts with "https:" or tabUrl starts with "file:" then return "has-page"
      end repeat
      tell w to make new tab at end of tabs with properties {URL:"${u}"}
      return "opened"
    end if
  end repeat
  return "nowindow"
end tell`;
}

// Closes every anchor tab in the profile's window. Answers the number closed.
export function closeAnchorScript(profile, url) {
  const u = asString(url);
  return `tell application "Safari"
  set closedCount to 0
  repeat with w in every window
${profileWindowTest(profile, "w", "isProfileWindow")}
    if isProfileWindow then
      repeat with i from (count of tabs of w) to 1 by -1
        set tabUrl to ""
        try
          set tabUrl to URL of tab i of w
        end try
        if tabUrl is missing value then set tabUrl to ""
        if tabUrl starts with "${u}" then
          close tab i of w
          set closedCount to closedCount + 1
        end if
      end repeat
    end if
  end repeat
  return closedCount as text
end tell`;
}
