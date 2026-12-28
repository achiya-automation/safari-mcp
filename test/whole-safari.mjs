/**
 * The whole of safari.js in this process, over a Safari that a test makes up.
 *
 * Importing safari.js starts the native helper, which sends real input and runs real AppleScript in
 * the Safari of whoever runs the tests. Here its source is evaluated instead. It gets what it
 * imports, and the functions a test names in `replaced` instead of its own: of two functions with
 * one name in a function body, the later counts. What would leave the process and was not replaced
 * throws.
 */
import { readFileSync } from "node:fs";

const file = new URL("../safari.js", import.meta.url);
const text = readFileSync(file, "utf8");
const IMPORT = /^import \{([^}]*)\} from "([^"]+)";\n/gm;

const imported = {};
for (const [, names, from] of text.matchAll(IMPORT)) {
  const module = await import(from.startsWith(".") ? new URL(from, file) : from);
  for (const [theirs, ours = theirs] of names.split(",").map((name) => name.trim().split(" as "))) {
    if (theirs) imported[ours] = module[theirs];
  }
}

const source = text
  .replace(IMPORT, "")
  .replace(/^export \{[^}]*\};\n/gm, "")
  .replace(/^export (?=async |function |const |let )/gm, "")
  .replaceAll("import.meta.url", JSON.stringify(file.href));

const leaves = (what) => () => { throw new Error(`the test let safari.js reach ${what}`); };

/** `give` names what the caller gets of safari.js. Any other key takes the place of an import or a global. */
export function wholeSafari({ replaced, give, env = {}, ...world }) {
  const all = {
    ...imported,
    spawn: leaves("spawn"), spawnSync: leaves("spawnSync"), holdClipboard: leaves("the clipboard"), readClipboard: leaves("the clipboard"),
    promisify: () => async (command) => leaves(command)(),
    writeFile: leaves("writeFile"), unlink: leaves("unlink"),
    appendFile: async () => {}, mkdir: async () => {}, // its log files
    process: { env, on() {}, pid: 1, ppid: 1, platform: "darwin", argv: [], versions: {} },
    console: { log() {}, warn() {}, error() {} },
    // Short waits pass at once. The polls and the deadlines, longer than a second, never come.
    setTimeout: (done, ms) => (ms <= 1000 ? setImmediate(done) : 0), clearTimeout() {},
    setInterval: () => ({ unref() {} }), clearInterval() {},
    ...world,
  };
  return new Function(...Object.keys(all), `${source}\n${replaced}\nreturn { ${give} };`)(...Object.values(all));
}
