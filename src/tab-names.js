// The tabs of a shell, under the names t1, t2 and so on, each with the receipt that proves the tab is its own.
//
// Nobody has to see or type a receipt, and none is printed. A shell starts a new process for every command, so names and
// receipts are kept in one small file per caller, which only this account can read. The server says with every reply which
// tabs are open (endpoint.js), and the file is brought in step with that.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAY = 24 * 60 * 60 * 1000;
// A change takes a moment. A lock this old was left by a process that ended in the middle of one.
const LEFT_MS = 5000;
const PATIENCE_MS = 15_000;

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function lock(path) {
  for (const began = Date.now(); ; pause(10)) {
    try { return mkdirSync(path); } catch (error) { if (error.code !== "EEXIST") throw error; }
    try { if (Date.now() - statSync(path).mtimeMs > LEFT_MS) rmSync(path, { recursive: true, force: true }); } catch { /* it is free now */ }
    if (Date.now() - began > PATIENCE_MS) throw new Error(`Other commands have held ${path} for ${PATIENCE_MS / 1000} seconds`);
  }
}

/** Shells come and go. What one kept is of no use a day later: the server closed its tabs long ago. */
function forgetOld(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try { if (Date.now() - statSync(path).mtimeMs > DAY) rmSync(path, { recursive: true, force: true }); } catch { /* another command took it away */ }
  }
}

export function tabNames(dir, caller) {
  const file = join(dir, `${caller}.json`);
  const read = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { next: 1, tabs: [] }; } };

  function change(edit) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existsSync(file)) forgetOld(dir);
    lock(`${file}.lock`);
    try {
      const state = read();
      const answer = edit(state);
      writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${file}.new`, file);
      return answer;
    } finally {
      rmSync(`${file}.lock`, { recursive: true, force: true });
    }
  }

  return {
    /** The tabs this caller has open, oldest first: { name, id, receipt, where }. */
    tabs: () => read().tabs,

    /**
     * Brings the names in step with the server's reply. `dropped` is a tab that the caller closed itself. It returns the
     * name of the tab that the command worked in, and tells of tabs that closed without the caller having asked for it.
     */
    sync({ tabs = [], held = [], tab: worked, page }, dropped = "") {
      if (!tabs.length && !held.length && !dropped) return { name: "", told: [] };
      return change((state) => {
        const told = [];
        state.tabs = state.tabs.filter(({ name }) => name !== dropped);
        for (const { was, now, closed } of held) {
          const tab = state.tabs.find(({ receipt }) => receipt === was);
          if (!tab) continue;
          if (!closed) tab.receipt = now;
          else state.tabs.splice(state.tabs.indexOf(tab), 1);
          if (closed && closed !== "already") told.push(`${tab.name} was closed ${closed}.`);
        }
        for (const { id, receipt, url } of tabs) {
          const known = state.tabs.find((tab) => tab.id === id || (receipt && tab.receipt === receipt));
          if (known) Object.assign(known, { id, receipt });
          else state.tabs.push({ name: `t${state.next++}`, id, receipt, where: url }); // a name is never given twice
        }
        // A tab without a receipt is one that only the server's own list can find again.
        state.tabs = state.tabs.filter(({ id, receipt }) => receipt || tabs.some((tab) => tab.id === id));
        const tab = state.tabs.find(({ id }) => id === worked);
        if (tab && page?.url) tab.where = page.url;
        return { name: tab?.name || "", told };
      });
    },
  };
}
