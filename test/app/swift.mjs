// Compiles the Mac app's own Swift files into small command-line tools, so that their logic is tested
// without building the app. Building the app on a developer's Mac registers a second copy of the Safari
// extension, and Safari may then switch to it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
/** The major version of the macOS SDK, 0 without one. Controls and intents need 26. */
export const sdkMajor = compiler?.major ?? 0;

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

/** Compiles files of the app and one driver of this folder, and returns the path of the tool. */
export function compileTool(driver, sources) {
  const tool = join(temporaryFolder("tools"), driver);
  const { status, stderr } = spawnSync(compiler.swiftc, [
    "-parse-as-library", "-swift-version", "6", "-Onone",
    "-sdk", compiler.sdk, "-target", `${arch}-apple-macos13.0`,
    ...sources.map((file) => join(APP, file)), join(DRIVERS, `${driver}.swift`), "-o", tool,
    // The linker notes the version of the SDK only when it finds it here, and macOS treats a tool without that
    // note like an app from years ago.
  ], { encoding: "utf8", env: { ...process.env, SDKROOT: compiler.sdk } });
  if (status !== 0) throw new Error(`swiftc could not compile ${driver}:\n${stderr}`);
  return tool;
}

/** Type-checks a whole target the way Xcode will compile it, without producing anything. */
export function typecheck(sources, { macos, flags = [] }) {
  const { status, stderr } = spawnSync(compiler.swiftc, [
    "-typecheck", "-parse-as-library", ...flags,
    "-sdk", compiler.sdk, "-target", `${arch}-apple-macos${macos}`, ...sources,
  ], { encoding: "utf8" });
  return { ok: status === 0, stderr };
}
