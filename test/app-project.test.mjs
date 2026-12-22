// The Xcode project is edited by hand and is never built on a developer's Mac, because a build registers a
// second copy of the extension. These tests read what a build would use, so that a forgotten file is found
// here and not in the one build that people install.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { findProblems, findWrongRights, readList } from "../scripts/check-app.mjs";
import { APP, noControls, noSwift, sourcesIn, temporaryFolder, typecheck } from "./app/swift.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const skip = process.platform === "darwin" ? false : "needs plutil, which comes with macOS";
const text = (file) => readFileSync(join(ROOT, file), "utf8");
const manifest = JSON.parse(text("extension/manifest.json"));

const objects = skip ? {} : readList(join(APP, "Safari MCP.xcodeproj/project.pbxproj")).objects;
const all = (isa) => Object.entries(objects).filter(([, object]) => object.isa === isa).map(([id, object]) => ({ id, ...object }));
const target = (name) => all("PBXNativeTarget").find((one) => one.name === name);
const app = target("Safari MCP (macOS)"), extension = target("Safari MCP Extension (macOS)"), controls = target("Safari MCP Controls (macOS)");

/** Where every file of the project is on the disk, by its id. */
const paths = new Map();
(function walk(id, folder) {
  for (const child of objects[id]?.children ?? []) {
    const object = objects[child];
    if (object.sourceTree === "BUILT_PRODUCTS_DIR") continue;
    const path = object.path ? join(folder, object.path) : folder;
    if (object.isa === "PBXGroup") walk(child, path);
    else paths.set(child, path);
  }
})(all("PBXProject")[0]?.mainGroup, APP);

const phases = (one, isa) => one.buildPhases.map((id) => objects[id]).filter((phase) => phase.isa === isa);
const filesOf = (one, isa) => phases(one, isa).flatMap((phase) => phase.files).map((id) => relative(APP, paths.get(objects[id].fileRef))).sort();
/** The settings of a target as a release build sees them. */
function settings(one) {
  const of = (list) => objects[objects[list].buildConfigurations.find((id) => objects[id].name === "Release")].buildSettings;
  return { ...of(all("PBXProject")[0].buildConfigurationList), ...of(one.buildConfigurationList) };
}

test("the project has the Mac app, its extension, its switch and nothing else", { skip }, () => {
  assert.deepEqual(all("PBXNativeTarget").map((one) => one.name).sort(), ["Safari MCP (macOS)", "Safari MCP Controls (macOS)", "Safari MCP Extension (macOS)"]);
  assert.doesNotMatch(text("xcode/Safari MCP/Safari MCP.xcodeproj/project.pbxproj"), /iphone|IPHONEOS|storyboard|\(iOS\)/i);
  assert.deepEqual(app.dependencies.map((id) => objects[id].target), [extension.id, controls.id]);
  // The release script, the README and people's own scripts build this scheme, and Xcode names it after the target.
  assert.match(text("scripts/release-app.sh"), /-scheme "Safari MCP \(macOS\)"/);
});

test("nothing in the project points at something that is not there", { skip }, () => {
  const known = new Set(Object.keys(objects));
  for (const [id, object] of Object.entries(objects)) {
    for (const value of Object.values(object).flat()) {
      if (typeof value === "string" && /^[0-9A-F]{24}$/.test(value)) assert.ok(known.has(value), `${object.isa} ${id} names ${value}`);
    }
  }
  for (const path of paths.values()) assert.ok(existsSync(path), `${path} is in the project and not on the disk`);
  const files = readdirSync(APP, { recursive: true }).filter((file) => /\.(swift|plist|entitlements|xcstrings|icon)$/.test(file));
  const listed = new Set([...paths.values()].map((path) => relative(APP, path)));
  assert.deepEqual(files.filter((file) => !listed.has(file)), [], "on the disk and not in the project");
});

test("every Swift file is compiled into the targets that need it", { skip }, () => {
  const names = (...folders) => sourcesIn(...folders).map((path) => relative(APP, path)).sort();
  assert.deepEqual(filesOf(app, "PBXSourcesBuildPhase"), names("App", "Shared"));
  assert.deepEqual(filesOf(extension, "PBXSourcesBuildPhase"), names("Extension", "Shared"));
  assert.deepEqual(filesOf(controls, "PBXSourcesBuildPhase"), names("Controls", "Shared"));
  assert.deepEqual(filesOf(app, "PBXResourcesBuildPhase"), ["App/AppIcon.icon", "App/Localizable.xcstrings"]);
  assert.deepEqual(filesOf(controls, "PBXResourcesBuildPhase"), ["Controls/Localizable.xcstrings"]);
  const inside = phases(app, "PBXCopyFilesBuildPhase").flatMap((phase) => phase.files).map((id) => objects[id].fileRef);
  assert.deepEqual(inside, [extension.productReference, controls.productReference], "the extension and the switch are not put into the app");
});

test("the settings build what the tests compile, for the version in the manifest", { skip }, () => {
  for (const one of [app, extension, controls]) {
    const its = settings(one);
    assert.equal(its.MARKETING_VERSION, manifest.version);
    // An older macOS passes over the switch, and the app and its extension run there all the same.
    assert.equal(its.MACOSX_DEPLOYMENT_TARGET, one === controls ? "26.0" : "13.0");
    assert.equal(its.SWIFT_VERSION, "6.0");
    assert.equal(its.ENABLE_HARDENED_RUNTIME, "YES");
    assert.equal(its.SDKROOT, "macosx");
    for (const key of ["INFOPLIST_FILE", "CODE_SIGN_ENTITLEMENTS"]) assert.ok(existsSync(join(APP, its[key])), `${key} is ${its[key]}`);
    // The tests compile without these, so what they prove would not hold for a build that has them.
    for (const key of ["SWIFT_DEFAULT_ACTOR_ISOLATION", "SWIFT_APPROACHABLE_CONCURRENCY"]) assert.equal(its[key], undefined);
  }
  assert.equal(settings(app).PRODUCT_BUNDLE_IDENTIFIER, "com.achiya-automation.safari-mcp");
  assert.equal(settings(extension).PRODUCT_BUNDLE_IDENTIFIER, "com.achiya-automation.safari-mcp.Extension");
  assert.equal(settings(controls).PRODUCT_BUNDLE_IDENTIFIER, "com.achiya-automation.safari-mcp.Controls");
  assert.equal(settings(app).ASSETCATALOG_COMPILER_APPICON_NAME, "AppIcon");
});

test("the whole app and its extension compile", { skip: noSwift }, () => {
  const flags = ["-swift-version", "6", "-warnings-as-errors"];
  const whole = typecheck(sourcesIn("App", "Shared"), { macos: "13.0", flags });
  assert.ok(whole.ok, whole.stderr);
  const helper = typecheck(sourcesIn("Extension", "Shared"), { macos: "13.0", flags: [...flags, "-application-extension"] });
  assert.ok(helper.ok, helper.stderr);
});

test("the switch for Control Center compiles", { skip: noControls }, () => {
  const { ok, stderr } = typecheck(sourcesIn("Controls", "Shared"), { macos: "26.0", flags: ["-swift-version", "6", "-warnings-as-errors", "-application-extension"] });
  assert.ok(ok, stderr);
});

test("the app and its helpers ask macOS for these rights and no others", { skip }, () => {
  const helper = {
    "com.apple.security.app-sandbox": true,
    "com.apple.security.application-groups": ["$(SAFARI_MCP_APP_GROUP)"],
    // One file, for reading: with it the app can prove who it is without asking the person to pair.
    "com.apple.security.temporary-exception.files.home-relative-path.read-only": ["/.safari-mcp-bridge-token"],
  };
  assert.deepEqual(readList(join(APP, "Extension/Extension.entitlements")), helper);
  for (const file of ["App/App.entitlements", "Controls/Controls.entitlements"]) assert.deepEqual(readList(join(APP, file)), { ...helper, "com.apple.security.network.client": true });
  // A group that starts with the team needs no provisioning profile, which a Developer ID build would have to carry.
  assert.equal(settings(app).SAFARI_MCP_APP_GROUP, "$(DEVELOPMENT_TEAM).com.achiya-automation.safari-mcp");
  assert.match(text("xcode/Safari MCP/Shared/SharedStore.swift"), /SafariMCPAppGroup/);
});

test("the build puts every file of the extension folder into the extension", { skip }, () => {
  const scripts = phases(extension, "PBXShellScriptBuildPhase").map((phase) => phase.shellScript);
  assert.deepEqual(scripts, ["copy-web-extension", "embed-bridge-token"].map((name) => `/bin/sh "\${SRCROOT}/../../scripts/${name}.sh"`));

  // The names are plain on purpose: macOS must not take this folder for an app or an extension.
  const work = temporaryFolder("copied"), resources = join(work, "target", "resources");
  mkdirSync(join(resources, "popup"), { recursive: true });
  for (const old of ["gone.js", "popup/gone.html"]) writeFileSync(join(resources, old), "");
  execFileSync("/bin/sh", [join(ROOT, "scripts/copy-web-extension.sh")], {
    env: { SRCROOT: APP, TARGET_BUILD_DIR: join(work, "target"), UNLOCALIZED_RESOURCES_FOLDER_PATH: "resources" }, stdio: "ignore",
  });
  const files = (folder) => readdirSync(folder, { recursive: true }).filter((file) => !file.endsWith(".DS_Store")).sort();
  assert.deepEqual(files(resources), files(join(ROOT, "extension")));
});

test("a link from the window leads to a part of the README that is there", () => {
  const [, part] = /open\(Self\.help \+ "#([\w-]+)"\)/.exec(text("xcode/Safari MCP/App/GuideModel.swift")), readme = text("README.md");
  // GitHub makes the address of a heading out of its words.
  const headings = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, words]) => words.toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-"));
  assert.ok(headings.includes(part) || readme.includes(`<a name="${part}"></a>`), `README.md has no part #${part}`);
});

test("the manifest names only files that exist", () => {
  // The icon of the button is one file, or one for every size.
  const button = manifest.action.default_icon;
  const named = [
    ...Object.values(manifest.icons), ...manifest.background.scripts, ...manifest.content_scripts.flatMap((one) => one.js),
    manifest.action.default_popup, ...(typeof button === "string" ? [button] : Object.values(button)),
  ];
  for (const file of named) assert.ok(existsSync(join(ROOT, "extension", file)), `the manifest names ${file}`);
});

/** Something with the shape of a finished build, in folders that macOS takes for neither an app nor an extension. */
function pretendBuild(name) {
  const built = temporaryFolder(name), helper = join(built, "helper"), button = join(built, "switch");
  const place = (folder, files) => { for (const [file, value] of Object.entries(files)) { mkdirSync(join(folder, file, ".."), { recursive: true }); writeFileSync(join(folder, file), value); } };
  const list = (values) => execFileSync("/usr/bin/plutil", ["-convert", "binary1", "-o", "-", "-"], { input: JSON.stringify(values) });
  const fill = (file, more) => {
    const filled = JSON.stringify(readList(join(APP, file))).replaceAll("$(SAFARI_MCP_APP_GROUP)", "ABCDE12345.com.achiya-automation.safari-mcp").replaceAll("$(PRODUCT_MODULE_NAME)", "Safari_MCP_Extension");
    return { ...JSON.parse(filled), CFBundleShortVersionString: manifest.version, CFBundleVersion: "9", ...more };
  };
  const about = fill("App/Info.plist", { CFBundleIdentifier: "com.achiya-automation.safari-mcp" });
  place(built, {
    "Contents/Info.plist": list(about),
    "Contents/Resources/en.lproj/Localizable.strings": "", "Contents/Resources/he.lproj/Localizable.strings": "",
    "Contents/Resources/AppIcon.icns": "", "Contents/Resources/Assets.car": "",
  });
  place(helper, { "Contents/Info.plist": list(fill("Extension/Info.plist", { CFBundleIdentifier: "com.achiya-automation.safari-mcp.Extension" })) });
  cpSync(join(ROOT, "extension"), join(helper, "Contents/Resources"), { recursive: true });
  const control = fill("Controls/Info.plist", { CFBundleIdentifier: "com.achiya-automation.safari-mcp.Controls" });
  place(button, {
    "Contents/Info.plist": list(control), "Contents/Resources/Metadata.appintents/extract.actionsdata": "",
    "Contents/Resources/en.lproj/Localizable.strings": "", "Contents/Resources/he.lproj/Localizable.strings": "",
  });
  return { built, helper, button, about, control, place, list };
}

test("a finished build is looked through before anyone gets it", { skip }, () => {
  const { built, helper, button, about, control, place, list } = pretendBuild("built");
  const problems = () => findProblems(built, helper, button);
  assert.deepEqual(problems(), []);

  const resources = join(helper, "Contents/Resources");
  place(resources, { "bridge-auth-token": "x" });
  assert.match(problems().join("\n"), /^it carries a bridge token: helper\/Contents\/Resources\/bridge-auth-token$/);
  rmSync(join(resources, "bridge-auth-token"));

  place(resources, { "old.js": "x", "background.js": "x" });
  rmSync(join(resources, "command-content.js"));
  assert.deepEqual(problems().sort(), [
    "the extension has a file too many: old.js", "the extension has another background.js", "the extension lacks command-content.js",
  ]);
  rmSync(join(resources, "old.js"));
  for (const file of ["background.js", "command-content.js"]) cpSync(join(ROOT, "extension", file), join(resources, file));

  for (const [folder, right, change, problem] of [
    [built, about, { CFBundleShortVersionString: "1.0" }, /the app is version 1\.0/],
    [built, about, { CFBundleVersion: "8" }, /the app is build 8, the extension is build 9 and the switch is build 9/],
    [built, about, { CFBundleIdentifier: "com.example" }, /the app is known as com\.example/],
    [built, about, { LSUIElement: false }, /an icon in the Dock/],
    [built, about, { CFBundleURLTypes: [] }, /cannot be started for a notice/],
    [built, about, { NSMainStoryboardFile: "Main" }, /looks for a window/],
    [built, about, { NSAppTransportSecurity: {} }, /the app may not talk/],
    [built, about, { SafariMCPAppGroup: "$(SAFARI_MCP_APP_GROUP)" }, /was not filled in/],
    [button, control, { CFBundleVersion: "8" }, /and the switch is build 8/],
    [button, control, { CFBundleIdentifier: "com.example" }, /the switch is known as com\.example/],
    [button, control, { NSExtension: {} }, /not one for Control Center/],
    [button, control, { NSAppTransportSecurity: {} }, /the switch may not talk/],
  ]) {
    place(folder, { "Contents/Info.plist": list({ ...right, ...change }) });
    const found = problems();
    assert.equal(found.length, 1, `${JSON.stringify(change)}: ${found.join(" / ")}`);
    assert.match(found[0], problem);
    place(folder, { "Contents/Info.plist": list(right) });
  }
  rmSync(join(built, "Contents/Resources/he.lproj"), { recursive: true });
  for (const part of ["en.lproj", "Metadata.appintents"]) rmSync(join(button, "Contents/Resources", part), { recursive: true });
  assert.deepEqual(problems(), [
    "the app lacks he.lproj/Localizable.strings", "the switch lacks en.lproj/Localizable.strings", "the switch lacks Metadata.appintents/extract.actionsdata",
  ]);
});

test("the rights in a signature are compared one by one", () => {
  const wanted = { sandbox: true, groups: ["A.b"] };
  assert.deepEqual(findWrongRights("app", { groups: ["A.b"], sandbox: true, "com.apple.developer.team-identifier": "A" }, wanted), []);
  assert.deepEqual(findWrongRights("app", { sandbox: true, groups: ["b"] }, wanted), ["the app was signed without groups"]);
  // The right that lets another program read the app's memory. Xcode adds it to a build that is not meant for others.
  assert.deepEqual(findWrongRights("app", { ...wanted, "com.apple.security.get-task-allow": true }, wanted), ["the app was signed with com.apple.security.get-task-allow"]);
});

test("the release goes out only after the check, and GitHub builds without a signature", () => {
  const release = text("scripts/release-app.sh");
  assert.ok(release.indexOf('node "$ROOT/scripts/check-app.mjs" "$APP"') > 0, "the release script does not check the app");
  assert.ok(release.indexOf("check-app.mjs") < release.indexOf("notarytool submit"), "the check has to come before the app leaves this Mac");
  const workflow = text(".github/workflows/ci.yml");
  assert.match(workflow, /CODE_SIGNING_ALLOWED=NO/);
  assert.match(workflow, /node scripts\/check-app\.mjs [^\n]+ --unsigned/);
});
