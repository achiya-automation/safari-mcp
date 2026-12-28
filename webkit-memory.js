import { execFileSync } from "node:child_process";

// Total resident memory of Safari's WebKit processes, in MB. 0 when it can't be read.
//
// `ps` lists every process and the filtering happens here: on macOS `ps -p` with a long pid
// list is over ten times slower (0.32s against 0.026s for 47 pids), and every instance runs
// this on a timer.
/** @param {Function} [run] execFileSync, or a stand-in for it in the tests */
export function webkitMemoryMB(run = execFileSync) {
  try {
    const pids = run("pgrep", ["-f", "WebKit|WebContent"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!pids) return 0;
    return sumRssKB(new Set(pids.split("\n")), run("ps", ["-axo", "pid=,rss="], { encoding: "utf8" })) / 1024;
  } catch { return 0; }
}

function sumRssKB(pids, psOutput) {
  let total = 0;
  for (const line of psOutput.split("\n")) {
    const [pid, rss] = line.trim().split(/\s+/);
    if (pids.has(pid)) total += parseInt(rss, 10) || 0;
  }
  return total;
}
