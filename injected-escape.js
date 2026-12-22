// Pure string-escaping helpers for the two injection contexts safari-mcp builds:
//  - escJsSingleQuote: a value going into a SINGLE-QUOTED JS string literal (selectors,
//    keys, text passed through `do JavaScript`).
//  - escAppleScriptString: a value going into a DOUBLE-QUOTED AppleScript literal.
// Extracted into their own module so this security-critical recipe lives in one place,
// free of the daemon/runtime code in safari.js, and is trivially importable by tests.
// ORDER MATTERS: backslash is escaped BEFORE the quote, or the backslash inserted in front
// of the quote gets doubled and the string breaks out. Locked by test/escaping.test.mjs
// and test/injection-safety.test.mjs.
// NOTE: \r and \n are escaped to \\r/\\n so that multiline values round-trip as escape
// sequences inside the single-quoted JS literal rather than being silently space-flattened
// by runJS. U+2028/U+2029 are ECMAScript LineTerminators and must also be spelled as
// escape sequences -- raw U+2028/U+2029 inside a regex literal is a SyntaxError.

export function escJsSingleQuote(s) {
  return String(s)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// Also strips CR/LF: a raw newline would close the AppleScript string and allow injection.
export function escAppleScriptString(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, "");
}

// AppleScript statements that set the variable `out` to whether Safari window `win` is a
// window of the profile `profile`. Safari names a profile's window "<profile> — <title of its
// current tab>" and any other window just "<title>". Matching only the "<profile> —" prefix
// let a page in the personal profile whose own title starts that way pass for the profile's
// window: the page that wakes the extension could open there, and a worker in that window could
// prove the wrong profile. A name that starts with the profile but does not match is read once more, in case
// the page changed its title between the two reads.
// While the screen is locked every window's name reads as "Safari", or as nothing. `provenId` is
// the id of the window that last passed this test (safari.js provenWindowId): a window keeps its
// id for as long as Safari runs, so that window passes on its id when its name cannot be read.
export function profileWindowTest(profile, win, out, provenId = 0) {
  const p = escAppleScriptString(profile);
  const byId = Number(provenId) > 0 ? `
if ${out} is false and (mcpWinName is "" or mcpWinName is "Safari") then
  try
    if id of ${win} is ${Number(provenId)} then set ${out} to true
  end try
end if` : "";
  return `set ${out} to false
repeat 2 times
  set mcpWinName to ""
  set mcpTabName to ""
  try
    set mcpTabName to name of current tab of ${win}
  end try
  try
    set mcpWinName to name of ${win}
  end try
  if mcpTabName is missing value then set mcpTabName to ""
  if mcpWinName is missing value then set mcpWinName to ""
  if mcpWinName is ("${p} — " & mcpTabName) or (mcpTabName is "" and (mcpWinName is "${p}" or mcpWinName is "${p} —")) then
    set ${out} to true
    exit repeat
  end if
  if mcpWinName does not start with "${p}" then exit repeat
end repeat${byId}`;
}
