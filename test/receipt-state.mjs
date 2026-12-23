// What the functions of background.js that keep the receipts share, next to the two maps: for the tests that run them on their own.
import { readFileSync } from "node:fs";

const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

export const RECEIPT_STATE = `
    let _persistTimer = null, _missedReceipts = new Map(); // nothing was started anew
    const _pageOfTab = new Map();
    const _lastEpochHint = ""; // no server has named the Safari that runs
    ${/const _recordOf = [\s\S]*?;\n/.exec(background)[0]}`;
