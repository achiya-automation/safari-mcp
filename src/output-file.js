// toFile: a reply too long to read in one piece is written to a file the agent searches with its
// own tools (grep, a file reader), so it pays for the lines it looks at instead of the whole page.
// Playwright MCP (`filename`) and Chrome DevTools MCP (`filePath`) offer the same.
//
// The agent does not choose the path. The text comes from a page, and a page that could talk an
// agent into a path could plant a file anywhere the user can write. Every file goes to one
// private folder, gets a fresh name, is readable by this account only, and is deleted after an
// hour. The process that wrote it does that. When it ended before, the next one that writes does.

import { chmodSync, lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const OUTPUT_KEEP_MS = 60 * 60 * 1000;
export const OUTPUT_KEEP_FILES = 50;

export const outputDir = () => join(homedir(), ".safari-mcp", "output");

function _privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || (typeof process.getuid === "function" && st.uid !== process.getuid())) {
    throw new Error(`${dir} is not a folder of this account, so nothing was written to it`);
  }
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}

// Old files first, so the folder stays small however often this runs. `room` is for a file that is about to be written.
function _prune(dir, now, room = 0) {
  let files = [];
  try {
    files = readdirSync(dir)
      .filter((name) => /\.(?:txt|jpg|png)$/.test(name))
      .map((name) => {
        try { return { name, at: statSync(join(dir, name)).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => a.at - b.at);
  } catch { return; }
  files.forEach((file, i) => {
    if (now - file.at > OUTPUT_KEEP_MS || files.length - i > OUTPUT_KEEP_FILES - room) {
      try { unlinkSync(join(dir, file.name)); } catch { /* already gone */ }
    }
  });
}

/** Writes `data` to a new private file in the folder, and returns its path. */
function _save(data, kind, ext, { dir = outputDir(), now = Date.now() }) {
  _privateDir(dir);
  _prune(dir, now, 1);
  const safeKind = String(kind).replace(/[^a-z0-9_-]/gi, "") || "output";
  const file = join(dir, `${safeKind}-${now}-${randomBytes(4).toString("hex")}.${ext}`);
  writeFileSync(file, data, { mode: 0o600, flag: "wx" });
  setTimeout(() => _prune(dir, Date.now()), OUTPUT_KEEP_MS + 1000).unref(); // the last file of a day would stay else
  return file;
}

/** Writes `text` to a new private file and returns the reply that names it. */
export function saveOutput(text, kind, options = {}) {
  const body = String(text ?? "");
  const file = _save(body, kind, "txt", options);
  const lines = body ? body.split("\n").length : 0;
  return `Saved to ${file} (${body.length.toLocaleString("en-US")} characters, ${lines.toLocaleString("en-US")} lines). Search or read it with your own file tools; it is deleted after an hour.`;
}

/** Writes a picture ("jpg" or "png") that a shell command took and gave no name, and returns its path. */
export const savePicture = (data, type, options = {}) => _save(data, "picture", type, options);

/** A read_page reply ({title, url, text}, or that as JSON) as plain text, so a search tool sees real line breaks. */
export function pageAsText(reply) {
  let page = reply;
  try { if (typeof reply === "string") page = JSON.parse(reply); } catch { return reply; }
  if (!page || typeof page !== "object" || typeof page.text !== "string") return String(reply ?? "");
  const head = [page.title && `Title: ${page.title}`, page.url && `URL: ${page.url}`].filter(Boolean).join("\n");
  return head ? `${head}\n\n${page.text}` : page.text;
}
