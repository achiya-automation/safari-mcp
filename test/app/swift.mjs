// Compiles the Mac app's own Swift files into small command-line tools, so that their logic is tested
// without building the app. Building the app on a developer's Mac registers a second copy of the Safari
// extension, and Safari may then switch to it.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const APP = fileURLToPath(new URL("../../xcode/Safari MCP/", import.meta.url));
const DRIVERS = fileURLToPath(new URL("./", import.meta.url));

const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function findCompiler() {
  if (process.platform !== "darwin") return null;
  try {
    const sdk = run("/usr/bin/xcrun", ["--show-sdk-path"]);
    return { sdk, major: parseInt(run("/usr/bin/xcrun", ["--show-sdk-version"]), 10), swiftc: run("/usr/bin/xcrun", ["-f", "swiftc"]) };
  } catch {
    return null;
  }
}

const compiler = findCompiler();
/** For node:test's `skip`: false when Swift can be compiled here, else the reason. */
export const noSwift = compiler ? false : "needs the Swift compiler of Xcode or its command-line tools";
/** For `skip`: false when the catalog with the app's words can be read here, else the reason. */
export const noWords = noSwift || (spawnSync("/usr/bin/xcrun", ["-f", "xcstringstool"]).status === 0 ? false : "needs Xcode, not only its command-line tools");
/** For `skip`: false when the switch for Control Center can be compiled here, else the reason. */
export const noControls = noSwift || (compiler.major >= 26 ? false : "needs the SDK of macOS 26");

/** Whether an app can start here at all. A build machine without a logged-in person has no screen to show it on. */
export function hasScreen() {
  try { return run("/bin/launchctl", ["managername"]) === "Aqua"; } catch { return false; }
}

const arch = process.arch === "x64" ? "x86_64" : "arm64";
let folder;

export function temporaryFolder(name) {
  if (!folder) {
    folder = mkdtempSync(join(tmpdir(), "safari-mcp-app-"));
    // Not a test hook: a hook set inside a test runs when that test ends, before the next one needs the tool.
    process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
  }
  const path = join(folder, name);
  mkdirSync(path, { recursive: true });
  return path;
}

/** Compiles files of the app and one driver of this folder, with what it needs from here, and returns the path of the tool. */
export function compileTool(driver, sources, helpers = []) {
  const tool = join(temporaryFolder("tools"), driver);
  const { status, stderr } = spawnSync(compiler.swiftc, [
    "-parse-as-library", "-swift-version", "6", "-Onone",
    "-sdk", compiler.sdk, "-target", `${arch}-apple-macos13.0`,
    ...sources.map((file) => join(APP, file)), ...[driver, ...helpers].map((name) => join(DRIVERS, `${name}.swift`)), "-o", tool,
    // The linker notes the version of the SDK only when it finds it here, and macOS treats a tool without that
    // note like an app from years ago.
  ], { encoding: "utf8", env: { ...process.env, SDKROOT: compiler.sdk } });
  if (status !== 0) throw new Error(`swiftc could not compile ${driver}:\n${stderr}`);
  return tool;
}

/** Puts the words of a catalog beside a tool, where it finds them the way an app finds them in its bundle. */
export function addWords(tool, catalog = "App/Localizable.xcstrings") {
  run("/usr/bin/xcrun", ["xcstringstool", "compile", join(APP, catalog), "--output-directory", dirname(tool)]);
  return tool;
}

/** The languages an app gets from a catalog. One without an entry of its own is left out, and so is the original. */
export function languagesOf(catalog) {
  const files = run("/usr/bin/xcrun", ["xcstringstool", "compile", join(APP, catalog), "--dry-run", "--output-directory", "/"]).split("\n");
  return [...new Set(files.map((file) => basename(dirname(file), ".lproj")))].sort();
}

/** Type-checks a whole target the way Xcode will compile it, without producing anything. */
export function typecheck(sources, { macos, flags = [] }) {
  const { status, stderr } = spawnSync(compiler.swiftc, [
    "-typecheck", "-parse-as-library", ...flags,
    "-sdk", compiler.sdk, "-target", `${arch}-apple-macos${macos}`, ...sources,
  ], { encoding: "utf8" });
  return { ok: status === 0, stderr };
}

/** The Swift files of one or more folders of the app. */
export const sourcesIn = (...folders) => folders.flatMap((name) => readdirSync(join(APP, name)).filter((file) => file.endsWith(".swift")).map((file) => join(APP, name, file)));

/**
 * What a catalog of strings looks like after Xcode has compared it with the code: a new string is added without
 * a translation, and one that no code uses any more is marked "stale".
 */
export function syncedCatalog(catalog, sources, { macos = "13.0" } = {}) {
  const folder = temporaryFolder(`words of ${dirname(catalog)}`);
  const extracted = spawnSync(compiler.swiftc, [
    "-emit-module", "-module-name", "Words", "-o", join(folder, "Words.swiftmodule"), "-parse-as-library", "-swift-version", "6",
    "-sdk", compiler.sdk, "-target", `${arch}-apple-macos${macos}`, "-emit-localized-strings", "-emit-localized-strings-path", folder, ...sources,
  ], { encoding: "utf8" });
  if (extracted.status !== 0) throw new Error(`swiftc could not read the words:\n${extracted.stderr}`);
  const copy = join(folder, "Localizable.xcstrings");
  copyFileSync(join(APP, catalog), copy);
  const found = readdirSync(folder).filter((file) => file.endsWith(".stringsdata")).map((file) => join(folder, file));
  run("/usr/bin/xcrun", ["xcstringstool", "sync", copy, "--stringsdata", ...found]);
  return JSON.parse(readFileSync(copy, "utf8"));
}
