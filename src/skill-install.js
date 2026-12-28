// `safari-mcp skill install`: puts the skill, which teaches Claude Code to use Safari with few and short calls, where Claude
// Code finds it. The skill itself is in skills/safari.
//
// The installed copy is the person's. What this command wrote it writes again when there is a newer version. What the person
// added beside it stays as it is, and a copy that they edited is never written over: they hear where their part belongs.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** What is installed, and nothing else: references/this-mac.md, for one, is the person's own. */
export const SKILL_FILES = ["SKILL.md", "references/cli.md", "references/editors.md"];

const PACKAGE = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const SOURCE = "https://github.com/achiya-automation/safari-mcp"; // by this line of its own a skill is known
const WORDS = "~/.safari-mcp/skill-triggers.txt";
const MOST_READ = 1536; // so many characters of a skill's description and when_to_use does Claude Code show Claude
const INSTALL = "npx safari-mcp skill install";

const shown = (path) => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);
const everywhere = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills/safari");
const versionIn = (root) => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

// ---------- the files ----------

const textOf = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const filesIn = (dir) => Object.fromEntries(SKILL_FILES.map((file) => [file, textOf(join(dir, file))]));
const real = (path) => { try { return realpathSync(path); } catch { return ""; } };

/** The text of the skill, without the lines that this command puts in. */
const bare = ({ "SKILL.md": text, ...rest }) => JSON.stringify({ ...rest, text: text?.replace(/^(?: {2}(?:version|checksum)|when_to_use): .*\n/gm, "") });
const checksum = ({ "SKILL.md": text, ...rest }) => createHash("sha256").update(JSON.stringify({ ...rest, text: text?.replace(/^ {2}checksum: .*\n/m, "") })).digest("hex").slice(0, 32);

/** The skill as it is installed: with its version, a checksum that tells an edited copy, and the person's own words. */
function made(root, words) {
  const files = filesIn(join(root, "skills/safari"));
  const add = (after, line) => { files["SKILL.md"] = files["SKILL.md"].replace(after, (found) => `${found}${line}\n`); };
  add(/^ {2}source: .*\n/m, `  version: ${JSON.stringify(versionIn(root))}`);
  if (words) add(/^description: .*\n/m, `when_to_use: ${JSON.stringify(words)}`);
  add(/^ {2}version: .*\n/m, `  checksum: ${JSON.stringify(checksum(files))}`);
  return files;
}

/** What is at a place: "none", this skill as it was written there ("ours"), this skill after somebody "edited" it, or "other". */
function at(dir) {
  const files = filesIn(dir);
  const text = files["SKILL.md"];
  if (text === null) return { state: "none", files };
  const head = text.split(/^---$/m)[1] || "";
  if (!head.includes(`source: ${SOURCE}`)) return { state: "other", files };
  const [version = "", sum] = ["version", "checksum"].map((name) => head.match(new RegExp(`^ {2}${name}: "(.*)"$`, "m"))?.[1]);
  return { state: sum === checksum(files) ? "ours" : "edited", version, files };
}

/** Whether an installed skill says something else than this version does, and was installed by an older one. The file for the
 *  Claude app carries no skill to compare with. */
function isOlder({ version, files }, root) {
  if (!version || version.localeCompare(versionIn(root), undefined, { numeric: true }) >= 0) return false;
  const mine = filesIn(join(root, "skills/safari"));
  return mine["SKILL.md"] !== null && bare(files) !== bare(mine);
}

/** For safari_doctor: the lines that say that Claude Code works by an older version of the skill, or none. */
export function olderSkill(root = PACKAGE) {
  try {
    const place = everywhere();
    const skill = at(place);
    return isOlder(skill, root) ? [`⚠️ The skill in ${shown(place)} is of version ${skill.version}, older than this server (${versionIn(root)}). To update it: ${INSTALL}`] : [];
  } catch { return []; }
}

// ---------- the command ----------

/** The person's own words, a line for each. What follows a # is a remark. */
function ownWords() {
  const lines = (textOf(WORDS.replace("~", homedir())) ?? "").split("\n").map((line) => line.replace(/(?:^|\s)#.*/, "").trim()).filter(Boolean);
  return lines.length ? `The user's own words for it: ${lines.join(", ")}` : "";
}

function install(root, project) {
  const place = project ? join(process.cwd(), ".claude/skills/safari") : everywhere();
  const name = shown(place);
  const no = (why) => { console.error(`safari-mcp: Nothing was changed. ${why}`); return 2; };
  if (real(place) && real(place) === real(join(root, "skills/safari"))) {
    console.log(`${name} leads to the skill of this installation, so it is always up to date.`);
    return 0;
  }
  const before = at(place);
  if (before.state === "other") return no(`In ${name} there is another skill of this name. Move it away, and install again.`);
  // One that was copied there by hand and never edited is as good as installed.
  if (before.state === "edited" && bare(before.files) !== bare(filesIn(join(root, "skills/safari")))) {
    return no(`The skill in ${name} was edited, and installing would take that away. Put what you added in references/this-mac.md beside it, which always stays as it is. Then delete its SKILL.md and install again.`);
  }
  const own = ownWords();
  const files = made(root, project ? "" : own); // a project goes to other people as well
  const read = files["SKILL.md"].match(/^description: (.*)$/m)[1].length + (project ? 0 : own.length);
  if (read > MOST_READ) return no(`Claude Code reads ${MOST_READ} characters about a skill, and with your own words there are ${read}. Take some out of ${WORDS}.`);
  const version = versionIn(root);
  if (SKILL_FILES.every((file) => files[file] === before.files[file])) {
    console.log(`The skill in ${name} is up to date (version ${version}).`);
    return 0;
  }
  // SKILL.md comes last: it is what Claude Code finds.
  for (const file of [...SKILL_FILES].reverse()) {
    mkdirSync(dirname(join(place, file)), { recursive: true });
    writeFileSync(join(place, file), files[file]);
  }
  console.log([
    `The skill is in ${name} (version ${version}). Claude Code uses it in every session that starts from now on.`,
    project && own && `Your own words from ${WORDS} stay out of a project, which others may share.`,
  ].filter(Boolean).join("\n"));
  return 0;
}

function tell(root) {
  const places = [everywhere(), join(process.cwd(), ".claude/skills/safari")];
  const found = [...new Set(places)].map((place) => [place, at(place)]).filter(([, { state }]) => state === "ours" || state === "edited");
  if (!found.length) console.log(`The skill teaches Claude Code to use Safari with few and short calls. It is not installed. To install it: ${INSTALL}`);
  for (const [place, skill] of found) {
    const how = [skill.version && `version ${skill.version}`, skill.state === "edited" && "edited"].filter(Boolean).join(", ");
    console.log(`The skill is in ${shown(place)}${how && ` (${how})`}.${isOlder(skill, root) ? ` This is version ${versionIn(root)}. To update it: ${INSTALL}${place === places[0] ? "" : " --project"}` : ""}`);
  }
  return 0;
}

/** `safari-mcp skill [install [--project]]`. `root` is the folder of the package. It returns the number the process ends with. */
export function skillCommand([word, ...flags], { root = PACKAGE } = {}) {
  if (!word) return tell(root);
  if (word !== "install" || flags.some((flag) => flag !== "--project")) {
    console.error(`safari-mcp: Nothing was changed. This is how it goes: ${INSTALL}, or ${INSTALL} --project for the project in this folder alone.`);
    return 2;
  }
  return install(root, flags.length > 0);
}
