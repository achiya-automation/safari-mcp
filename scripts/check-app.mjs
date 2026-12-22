#!/usr/bin/env node
// Looks into a built Safari MCP.app and says everything that is wrong with it.
//
// An app that replaces the installed one makes Safari forget what the extension may do, so a person should
// have to go through that once. What can go wrong with a build has to be found before that: here, by the
// release script and by the build on GitHub.
//
//   node scripts/check-app.mjs <Safari MCP.app> [--unsigned]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const XCODE = join(ROOT, "xcode/Safari MCP");
const GROUP = "com.achiya-automation.safari-mcp";

const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
/** Reads a property list of any format. */
export const readList = (file) => JSON.parse(run("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]));

/** The files below a folder. Finder's own notes do not count. */
function filesIn(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true }).filter((file) => basename(file) !== ".DS_Store" && !statSync(join(folder, file)).isDirectory()).sort();
}

/**
 * What is wrong with the files, the Info.plist files and the versions. `appex` is the extension inside the app,
 * and `controls` is the switch for Control Center.
 */
export function findProblems(app, appex, controls, { web = join(ROOT, "extension") } = {}) {
  const problems = [];
  const expect = (isRight, problem) => { if (!isRight) problems.push(problem); };

  // A release with the builder's own token would hand it to everyone.
  for (const file of filesIn(app)) expect(basename(file) !== "bridge-auth-token", `it carries a bridge token: ${file}`);

  const inside = join(appex, "Contents/Resources");
  const wanted = filesIn(web), found = new Set(filesIn(inside));
  for (const file of wanted) {
    if (!found.delete(file)) problems.push(`the extension lacks ${file}`);
    else expect(readFileSync(join(web, file)).equals(readFileSync(join(inside, file))), `the extension has another ${file}`);
  }
  for (const file of found) if (basename(file) !== "bridge-auth-token") problems.push(`the extension has a file too many: ${file}`);

  const manifest = JSON.parse(readFileSync(join(web, "manifest.json"), "utf8"));
  const [about, extension, control] = [app, appex, controls].map((one) => readList(join(one, "Contents/Info.plist")));
  for (const [name, list] of [["app", about], ["extension", extension], ["switch", control]]) {
    expect(list.CFBundleShortVersionString === manifest.version, `the ${name} is version ${list.CFBundleShortVersionString}, and the extension's manifest says ${manifest.version}`);
    expect(list.CFBundleDisplayName === "Safari MCP", `the ${name} is called ${list.CFBundleDisplayName}`);
    expect(!JSON.stringify(list).includes("$("), `the Info.plist of the ${name} has a setting that was not filled in`);
  }
  expect([extension, control].every((list) => list.CFBundleVersion === about.CFBundleVersion),
    `the app is build ${about.CFBundleVersion}, the extension is build ${extension.CFBundleVersion} and the switch is build ${control.CFBundleVersion}`);
  // Safari and macOS remember the person's choices by these names.
  expect(about.CFBundleIdentifier === GROUP, `the app is known as ${about.CFBundleIdentifier}`);
  expect(extension.CFBundleIdentifier === `${GROUP}.Extension`, `the extension is known as ${extension.CFBundleIdentifier}`);
  expect(control.CFBundleIdentifier === `${GROUP}.Controls`, `the switch is known as ${control.CFBundleIdentifier}`);
  expect(extension.NSExtension?.NSExtensionPointIdentifier === "com.apple.Safari.web-extension", "the extension is not one for Safari");
  expect(control.NSExtension?.NSExtensionPointIdentifier === "com.apple.widgetkit-extension", "the switch is not one for Control Center");
  expect(about.LSUIElement === true, "started for a notice, the app would show an icon in the Dock");
  expect(about.CFBundleURLTypes?.some((type) => type.CFBundleURLSchemes?.includes("safari-mcp-app")), "the app cannot be started for a notice");
  expect(!about.NSMainStoryboardFile && !about.NSMainNibFile, "the app looks for a window that is no longer there");
  for (const [name, list] of [["app", about], ["switch", control]]) expect(list.NSAppTransportSecurity?.NSAllowsLocalNetworking === true, `the ${name} may not talk to Safari MCP on this Mac`);

  const words = ["en.lproj/Localizable.strings", "he.lproj/Localizable.strings"];
  for (const file of [...words, "AppIcon.icns", "Assets.car"]) expect(existsSync(join(app, "Contents/Resources", file)), `the app lacks ${file}`);
  // macOS finds what the switch can do in a list that Xcode makes while it builds.
  for (const file of [...words, "Metadata.appintents/extract.actionsdata"]) expect(existsSync(join(controls, "Contents/Resources", file)), `the switch lacks ${file}`);
  return problems;
}

/** The rights a target asks for in the project, for one developer team. */
const rights = (file, team) => JSON.parse(JSON.stringify(readList(join(XCODE, file))).replaceAll("$(SAFARI_MCP_APP_GROUP)", `${team}.${GROUP}`));

/** What is wrong with the rights of a signed program. `signed` is what its signature says. */
export function findWrongRights(name, signed, wanted) {
  const added = new Set(["com.apple.application-identifier", "com.apple.developer.team-identifier"]);
  return [
    ...Object.keys(wanted).filter((right) => JSON.stringify(signed[right]) !== JSON.stringify(wanted[right])).map((right) => `the ${name} was signed without ${right}`),
    ...Object.keys(signed).filter((right) => !(right in wanted) && !added.has(right)).map((right) => `the ${name} was signed with ${right}`),
  ];
}

function signedRights(program) {
  const xml = run("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", program]);
  return xml.trim() ? JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: xml, encoding: "utf8" })) : {};
}

function main([app, ...options]) {
  if (!app) throw new Error("say which app: node scripts/check-app.mjs <Safari MCP.app> [--unsigned]");
  const [appex, controls] = ["Extension", "Controls"].map((name) => join(app, `Contents/PlugIns/Safari MCP ${name}.appex`));
  const missing = [appex, controls].filter((one) => !existsSync(one));
  if (missing.length) return missing.map((one) => `there is no ${one}`);
  const problems = findProblems(app, appex, controls);
  if (options.includes("--unsigned")) return problems;

  const [group = "", ...groups] = [app, appex, controls].map((one) => readList(join(one, "Contents/Info.plist")).SafariMCPAppGroup);
  const team = group.split(".")[0];
  if (!/^[A-Z0-9]{10}$/.test(team) || groups.some((one) => one !== group)) problems.push("the app, its extension and its switch have no folder in common");
  problems.push(...findWrongRights("app", signedRights(app), rights("App/App.entitlements", team)));
  problems.push(...findWrongRights("extension", signedRights(appex), rights("Extension/Extension.entitlements", team)));
  problems.push(...findWrongRights("switch", signedRights(controls), rights("Controls/Controls.entitlements", team)));
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = main(process.argv.slice(2));
  for (const problem of problems) console.error(`check-app: ${problem}.`);
  if (problems.length) process.exit(1);
  console.log("check-app: everything is in its place.");
}
