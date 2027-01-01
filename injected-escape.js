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

// A finished page script as it goes between the quotes of `do JavaScript "..."`: on one line, without the lines that are
// only a comment (on one line a comment would hide all that follows it), and escaped for AppleScript's string.
// This step comes after every value is inside its string, so it must not be able to cut a string open again. It could:
// JSON.stringify leaves U+2028 and U+2029 as they are, `^` with the m flag matches behind them as behind a line break, and
// so the text "\u2028// ..." in a value was taken for a comment and removed together with the quote that closes it. The
// rest of the value then ran as code. Both are written as escapes before anything is removed, and a comment begins only
// behind a real line break. test/argument-injection.test.mjs reads the scripts as they come out of here.
export function doJavaScriptLiteral(js) {
  return js
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
    .replace(/(^|\n)[^\S\n]*\/\/[^\n]*/g, "$1")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, " ")
    .replace(/\r/g, "")
    .replace(/\t/g, " ");
}

// Also strips CR/LF: a raw newline would close the AppleScript string and allow injection.
export function escAppleScriptString(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, "");
}
