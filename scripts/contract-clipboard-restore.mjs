#!/usr/bin/env node
// MANUAL contract test — touches the SYSTEM CLIPBOARD. Run only when you are not
// actively copying/pasting. Not part of `npm test`: test/clipboard.test.mjs covers the
// same, and more, on pasteboards of its own.
//
// Contract under test (the clipboard-safety rule): clipboardWrite() must put the user's
// ORIGINAL clipboard back after the ~2s restore window, also when the process ends
// inside that window.
//
// Run: node scripts/contract-clipboard-restore.mjs
import { execFileSync } from "node:child_process";
import * as safari from "../safari.js";

const pbpaste = () => {
  try { return execFileSync("pbpaste", { encoding: "utf8" }); } catch { return ""; }
};

const original = pbpaste();
console.log(`1. saved current clipboard (${original.length} chars)`);

await safari.clipboardWrite({ text: "__MCP_CONTRACT_TEST__" });
if (pbpaste() !== "__MCP_CONTRACT_TEST__") {
  console.error("FAIL: tool text never landed on the clipboard");
  process.exit(1);
}
console.log("2. tool text on clipboard — waiting out the restore window...");

await new Promise((r) => setTimeout(r, 2600));
const after = pbpaste();
if (after === original) {
  console.log("PASS: original clipboard restored after the window");
} else {
  console.error(`FAIL: clipboard left as: ${JSON.stringify(after.slice(0, 60))}`);
  process.exit(1);
}

// Second leg: a process that exits INSIDE the window. Whoever holds the clipboard for it gives it back.
execFileSync(process.execPath, ["-e", `import(${JSON.stringify(new URL("../safari.js", import.meta.url).href)})
  .then((safari) => safari.clipboardWrite({ text: "__MCP_CONTRACT_TEST_2__" })).then(() => process.exit(0));`]);
await new Promise((r) => setTimeout(r, 1000));
const left = pbpaste();
if (left === original) {
  console.log("PASS: original clipboard restored after the process had exited");
  process.exit(0);
}
console.error(`FAIL: a process that exited left the clipboard as: ${JSON.stringify(left.slice(0, 60))}`);
process.exit(1);
