#!/usr/bin/env node
/**
 * `safari-mcp skill install` as the person who types it sees it: a process of its own, in a home folder of its own. The
 * package is a copy, so that it can also be an older or a newer one. What the skill itself says is in skill.test.mjs.
 *
 * Run:  node --test test/skill-install.test.mjs
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { olderSkill, SKILL_FILES } from "../src/skill-install.js";
import { startSafari } from "./fake-extension.mjs";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "safari-mcp-skill-")));
after(() => rmSync(root, { recursive: true, force: true }));

/** The package of one version. `news` is a line that its skill has and the others do not. */
function packageOf(version, news = "") {
  const place = join(root, `package-${version}`);
  mkdirSync(place);
  for (const file of ["cli.js", "src/skill-install.js", ...SKILL_FILES.map((name) => `skills/safari/${name}`)]) {
    mkdirSync(dirname(join(place, file)), { recursive: true });
    copyFileSync(join(CHECKOUT, file), join(place, file));
  }
  writeFileSync(join(place, "package.json"), JSON.stringify({ type: "module", version }));
  if (news) appendFileSync(join(place, "skills/safari/references/editors.md"), `${news}\n`);
  return place;
}
const first = packageOf("1.9.0", "What was said at first.");
const second = packageOf("1.10.0", "What is said now.");

let people = 0;
/** Somebody at a Mac of their own. `types` is what they type after `safari-mcp skill`. */
function person(home = join(root, `home-${people += 1}`)) {
  mkdirSync(home, { recursive: true });
  const skill = join(home, ".claude/skills/safari");
  const types = (words, { from = first, cwd = home, env = {} } = {}) => new Promise((done) => {
    const options = { cwd, env: { PATH: process.env.PATH, HOME: home, ...env } };
    execFile(process.execPath, [join(from, "cli.js"), "skill", ...words], options, (error, out, err) => done({ code: error ? error.code : 0, out: out.trim(), err: err.trim() }));
  });
  const write = (file, text) => { mkdirSync(dirname(join(home, file)), { recursive: true }); writeFileSync(join(home, file), text); };
  return { home, skill, types, write, read: (file) => readFileSync(join(skill, file), "utf8") };
}
const filesIn = (dir) => readdirSync(dir, { recursive: true }).filter((file) => statSync(join(dir, file)).isFile()).sort();
const HERE = "~/.claude/skills/safari";

test("it puts the skill where Claude Code finds it, and the second time there is nothing to do", async () => {
  const { home, skill, types, read } = person();
  assert.deepEqual(await types([]), { code: 0, err: "", out: "The skill teaches Claude Code to use Safari with few and short calls. It is not installed. To install it: npx safari-mcp skill install" });
  const installed = { code: 0, err: "", out: `The skill is in ${HERE} (version 1.9.0). Claude Code uses it in every session that starts from now on.` };
  assert.deepEqual(await types(["install"]), installed);
  assert.deepEqual(filesIn(home), SKILL_FILES.map((file) => `.claude/skills/safari/${file}`).sort());
  for (const file of SKILL_FILES) {
    const shipped = readFileSync(join(first, "skills/safari", file), "utf8");
    assert.equal(read(file).replace(/^ {2}(?:version: "1\.9\.0"|checksum: "[0-9a-f]{32}")\n/gm, ""), shipped, file);
  }
  const written = statSync(join(skill, "SKILL.md")).mtimeMs;
  assert.equal((await types(["install"])).out, `The skill in ${HERE} is up to date (version 1.9.0).`);
  assert.equal(statSync(join(skill, "SKILL.md")).mtimeMs, written);
  assert.equal((await types([])).out, `The skill is in ${HERE} (version 1.9.0).`);
  // Claude Code can keep its folder somewhere else.
  assert.equal((await types(["install"], { env: { CLAUDE_CONFIG_DIR: join(home, "elsewhere") } })).code, 0);
  assert.deepEqual(filesIn(join(home, "elsewhere")), SKILL_FILES.map((file) => `skills/safari/${file}`).sort());
});

test("a newer version takes its place, and what the person wrote about their Mac stays", async () => {
  const { skill, types, write, read } = person();
  await types(["install"]);
  write(".claude/skills/safari/references/this-mac.md", "My own notes.\n");
  assert.equal((await types([], { from: second })).out, `The skill is in ${HERE} (version 1.9.0). This is version 1.10.0. To update it: npx safari-mcp skill install`);
  assert.match((await types(["install"], { from: second })).out, /\(version 1\.10\.0\)/);
  assert.match(read("references/editors.md"), /\nWhat is said now\.\n$/);
  assert.equal(read("references/this-mac.md"), "My own notes.\n");
  assert.deepEqual(filesIn(skill), [...SKILL_FILES, "references/this-mac.md"].sort());
});

test("the person's own words bring it up as well, and stay out of a project, which others may share", async () => {
  const { home, types, write, read } = person();
  const words = ".safari-mcp/skill-triggers.txt";
  write(words, "# one in a line\nouvre la page\n\n  look at \"my shop\"   # as I call it\n");
  await types(["install"]);
  const line = `when_to_use: ${JSON.stringify('The user\'s own words for it: ouvre la page, look at "my shop"')}\n`;
  assert.ok(read("SKILL.md").split("---\n")[1].includes(line), read("SKILL.md").slice(0, 900));

  const project = join(home, "project");
  mkdirSync(project);
  const there = await types(["install", "--project"], { cwd: project });
  assert.equal(there.out, "The skill is in ~/project/.claude/skills/safari (version 1.9.0). Claude Code uses it in every session that starts from now on.\n" +
    "Your own words from ~/.safari-mcp/skill-triggers.txt stay out of a project, which others may share.");
  assert.doesNotMatch(readFileSync(join(project, ".claude/skills/safari/SKILL.md"), "utf8"), /when_to_use|ouvre/);
  assert.equal((await types([], { cwd: project })).out.split("\n").length, 2, "it tells of both places");

  write(words, "a word that is one of too many\n".repeat(40));
  const before = read("SKILL.md");
  const { code, err } = await types(["install"]);
  assert.equal(code, 2);
  assert.match(err, /^safari-mcp: Nothing was changed\. Claude Code reads 1536 characters about a skill, and with your own words there are \d{4}\. Take some out of ~\/\.safari-mcp\/skill-triggers\.txt\.$/);
  assert.equal(read("SKILL.md"), before);
  write(words, "# none any more\n");
  assert.equal((await types(["install"])).code, 0);
  assert.doesNotMatch(read("SKILL.md"), /when_to_use/);
});

test("what somebody edited, and another skill of this name, are never written over", async () => {
  const editor = person();
  await editor.types(["install"]);
  appendFileSync(join(editor.skill, "SKILL.md"), "Always ask me first.\n");
  const edited = await editor.types(["install"], { from: second });
  assert.equal(edited.code, 2);
  assert.match(edited.err, /^safari-mcp: Nothing was changed\. The skill in ~\/\.claude\/skills\/safari was edited, .* references\/this-mac\.md .* delete its SKILL\.md and install again\.$/);
  assert.match(editor.read("SKILL.md"), /\nAlways ask me first\.\n$/);
  assert.match(editor.read("references/editors.md"), /\nWhat was said at first\.\n$/);
  assert.match((await editor.types([])).out, /\(version 1\.9\.0, edited\)/);

  const other = person();
  const own = "---\nname: safari\ndescription: A trip to Kenya.\n---\n";
  other.write(".claude/skills/safari/SKILL.md", own);
  const refused = await other.types(["install"]);
  assert.deepEqual([refused.code, refused.err], [2, `safari-mcp: Nothing was changed. In ${HERE} there is another skill of this name. Move it away, and install again.`]);
  assert.deepEqual([filesIn(other.skill), other.read("SKILL.md")], [["SKILL.md"], own]);
});

test("a copy that was made by hand is taken over, and a link to the package is left as it is", async () => {
  const copied = person();
  cpSync(join(first, "skills/safari"), copied.skill, { recursive: true });
  assert.equal((await copied.types(["install"])).code, 0);
  assert.match(copied.read("SKILL.md"), /^ {2}version: "1\.9\.0"$/m);

  const linked = person();
  mkdirSync(dirname(linked.skill), { recursive: true });
  symlinkSync(join(first, "skills/safari"), linked.skill);
  const shipped = linked.read("SKILL.md");
  assert.deepEqual(await linked.types(["install"]), { code: 0, err: "", out: `${HERE} leads to the skill of this installation, so it is always up to date.` });
  assert.ok(lstatSync(linked.skill).isSymbolicLink());
  assert.equal(linked.read("SKILL.md"), shipped);
});

test("a slip of the keyboard installs nothing", async () => {
  const { home, types } = person();
  for (const words of [["instal"], ["install", "--projct"], ["install", "here"]]) {
    const { code, out, err } = await types(words);
    assert.deepEqual([code, out], [2, ""], words.join(" "));
    assert.match(err, /^safari-mcp: Nothing was changed\. This is how it goes: npx safari-mcp skill install, or /);
  }
  assert.deepEqual(filesIn(home), []);
});

test("safari_doctor says when the skill is of an older version, and says nothing of one that is as good", async () => {
  const s = await startSafari({ env: { CLAUDE_CONFIG_DIR: "" } });
  try {
    const { version } = JSON.parse(readFileSync(join(CHECKOUT, "package.json"), "utf8"));
    const { types } = person(join(s.root, "home"));
    const says = async () => (await s.call("safari_doctor")).text.split("\n").filter((line) => line.includes("skill"));
    assert.deepEqual(await says(), []);
    await types(["install"], { from: packageOf("0.0.1", "What was said long ago.") });
    assert.deepEqual(await says(), [`⚠️ The skill in ${HERE} is of version 0.0.1, older than this server (${version}). To update it: npx safari-mcp skill install`]);
    await types(["install"], { from: packageOf(version) });
    assert.deepEqual(await says(), []);
  } finally { await s.close(); }
});

test("a server that carries no skill, as in the file for the Claude app, calls none old", async (t) => {
  const { home, types } = person();
  await types(["install"]);
  const without = join(root, "without-a-skill");
  mkdirSync(without);
  writeFileSync(join(without, "package.json"), JSON.stringify({ version: "1.10.0" }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  assert.match(olderSkill(second)[0], /is of version 1\.9\.0, older than this server \(1\.10\.0\)/);
  assert.deepEqual(olderSkill(without), []);
});
