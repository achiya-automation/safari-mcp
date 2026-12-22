#!/usr/bin/env node
// How long a fix has been on main without a release.
// Prints age_hours=<n> for GITHUB_OUTPUT. 0 means that there is nothing to release.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Only what the [Unreleased] section holds, without its heading and the version after it. */
export function unreleasedBody(changelog) {
  const start = changelog.search(/^## \[Unreleased\]\s*$/m);
  if (start === -1) return "";
  const rest = changelog.slice(start).replace(/^## \[Unreleased\]\s*$/m, "");
  const next = rest.search(/^## \[/m);
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function main() {
  if (!unreleasedBody(readFileSync("CHANGELOG.md", "utf8"))) {
    console.log("age_hours=0");
    return;
  }
  // The last tag by date, not by semver: the tags here are made one after the other.
  let tag = null;
  try {
    tag = git("describe", "--tags", "--abbrev=0");
  } catch {
    /* a repository without tags */
  }
  const range = tag ? `${tag}..HEAD` : "HEAD";
  const since = (...paths) =>
    git("log", range, "--format=%cI", "--", ...paths)
      .split("\n")
      .filter(Boolean)
      .at(-1);

  // Falls back to an earlier date, never to zero: text under [Unreleased] always stands for something that did
  // not ship, and a watcher that gives up here is silent in the one case it is there for.
  const oldest = since("CHANGELOG.md") ?? since() ?? (tag && git("log", "-1", "--format=%cI", tag));
  if (!oldest) {
    console.log("age_hours=0");
    return;
  }
  console.log(`age_hours=${Math.floor((Date.now() - Date.parse(oldest)) / 36e5)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
