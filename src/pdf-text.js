// The words of a PDF.
//
// Safari shows a PDF in a document of its own, which holds none of its words. They are in the file: its tab hands that over
// (fileOfPage), and macOS reads it with PDFKit, as Preview does. That runs in osascript, which every Mac has. It gets the
// file through its input and can reach nothing else (inClosedRoom), so macOS has nothing to ask the person, also in the
// extension-only mode. The file comes onto no disk.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

/* global $, ObjC, window, location, FileReader -- `run` runs in osascript, fileOfPage in a page. */

// ---------- in the tab ----------

/**
 * A part of the file that a tab shows, in base64: the `part` characters after `from`, of `length` in all. `{}` when Safari
 * takes long to give it. It has the file in its memory, so the site is not asked again.
 *
 * It goes into the tab as text, and the extension has a copy (a test compares the two).
 */
export async function fileOfPage(url, from, part, most) {
  if (location.href.split("#")[0] !== url.split("#")[0]) return { error: "it went on to another page" };
  window.__mcpFile ||= (async () => {
    const file = await (await fetch(location.href, { credentials: "include", cache: "force-cache" })).blob();
    if (file.size > most) throw new Error(`it has ${Math.ceil(file.size / 1e6)} MB, and ${most / 1e6} is the most`);
    return new Promise((done, failed) => {
      const reader = new FileReader();
      reader.onload = () => done({ data: reader.result.slice(reader.result.indexOf(",") + 1) });
      reader.onerror = () => failed(reader.error);
      reader.readAsDataURL(file);
    });
  })().catch((error) => ({ error: error.message }));
  const file = await Promise.race([window.__mcpFile, new Promise((late) => { setTimeout(late, 5000); })]);
  if (!file) return {};
  if (file.error || from + part >= file.data.length) delete window.__mcpFile;
  return file.error ? file : { data: file.data.slice(from, from + part), length: file.data.length };
}

const PART = 4e6; // the extension's answer to the server may have 10 MB
const MOST = 30e6;
/** What a tab is asked to run where there is no extension. */
export const askForFile = (url, from) => `(${fileOfPage})(${JSON.stringify(url)}, ${from}, ${PART}, ${MOST})`;

// ---------- on this Mac ----------

/** The program that reads it: the text of each page, or `no` and why there is none. `most`: characters, `within`: ms. */
function run([most, within]) {
  const until = Date.now() + Number(within);
  const inNoHurry = Date.now() + Number(within) / 3;
  ObjC.import("PDFKit");
  const pdf = $.PDFDocument.alloc.initWithData($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile);
  if (pdf.isNil()) return JSON.stringify({ no: "broken" });
  if (pdf.isLocked) return JSON.stringify({ no: "locked" });
  if (!pdf.allowsCopying) return JSON.stringify({ no: "kept" });

  const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/g;
  const count = (text, letters) => (text.match(letters) || []).length;
  const words = (selection) => ObjC.unwrap(selection.string) || "";

  // PDFKit goes from left to right through what stands side by side: the cells of a row, the columns of a page. Where the
  // text runs from right to left, each of them comes before what stands to the left of it.
  const fromTheRight = (lines) => {
    const middle = (one) => (one.top + one.bottom) / 2;
    const goesOnIn = (one, below) => below && lines[lines.indexOf(one) + 1] === below && one.bottom - below.bottom < 2.2 * (one.top - one.bottom);
    const read = [];
    const places = []; // where the text goes on: before the last `behind` lines, which end left of `wall`, down to `floor`
    let last;
    for (const line of lines) {
      if (last && line.left > last.right - 1 && middle(line) > last.bottom) {
        const place = { wall: -Infinity, floor: Infinity, behind: places.at(-1)?.behind || 0 };
        let one, below; // the column on the left may begin higher up
        while ((one = read.at(-1 - place.behind)) && one.right < line.left + 1 && (middle(one) < line.top || goesOnIn(one, below))) {
          place.wall = Math.max(place.wall, one.right);
          place.floor = Math.min(place.floor, one.bottom);
          place.behind++;
          below = one;
        }
        if (place.floor < line.bottom - (line.top - line.bottom) / 2) place.floor = -Infinity; // a column, and no row of cells
        places.push(place);
      }
      while (places.length && !(line.left > places.at(-1).wall - 1 && line.top > places.at(-1).floor)) places.pop();
      read.splice(read.length - (places.at(-1)?.behind || 0), 0, line);
      last = line;
    }
    return read;
  };
  // A bracket there comes out as it is drawn, the wrong way round. One that belongs to words from left to right does not.
  const turned = (text) => (/^[^()]*\)/.test(text)
    ? text.replace(/\)(\S[^()]*)\(/g, (all, inside, at) => {
      const [before = ""] = text.slice(0, at).match(/\p{L}(?=\P{L}*$)/u) || [];
      return count(inside, RIGHT_TO_LEFT) || !/\p{L}/u.test(inside) || !before || count(before, RIGHT_TO_LEFT) ? `(${inside})` : all;
    })
    : text);
  // PDFKit ends a line where the font changes, also in the middle of a word.
  const gap = (line, last) => Math.max(line.left - last.right, last.left - line.right);
  const sameRow = (line, last) => Math.abs(last.bottom - line.bottom) < 4;

  // PDFKit reads a table column by column, and there an amount has lost what it stands for. In a table short cells stand
  // above each other, each in a row with others. A short line in a column of text may have one beside it by chance: it ends
  // a paragraph of long ones, or those above and below it have none beside them.
  const tablesIn = (lines, fromRight) => {
    const rows = [];
    for (const line of [...lines].sort((a, b) => b.bottom - a.bottom)) {
      if (rows.length && sameRow(line, rows.at(-1)[0])) rows.at(-1).push(line);
      else rows.push([line]);
    }
    const table = rows.map((row, at) => row.sort((a, b) => (fromRight ? b.left - a.left : a.left - b.left)).reduce((cells, line) => {
      const last = cells.at(-1);
      if (last && Math.abs(gap(line, last) - 1) < 3) {
        last.text += (gap(line, last) < 1.5 ? "" : " ") + line.text;
        last.left = Math.min(line.left, last.left);
        last.right = Math.max(line.right, last.right);
      } else {
        cells.push({ ...line, at });
      }
      return cells;
    }, []));
    const short = (cell) => cell.text.trim().length < 25;
    const next = (cell, way) => table.flat()
      .filter((one) => gap(one, cell) < 0 && !sameRow(one, cell) && way * (one.bottom - cell.bottom) > 0 && way * (one.bottom - cell.bottom) < 3.5 * (cell.top - cell.bottom))
      .sort((a, b) => way * (a.bottom - b.bottom))[0];
    const near = (a, b) => Math.abs(a - b) < 3;
    const inLine = (one, cell) => near(one.left, cell.left) || near(one.right, cell.right) || near(one.left + one.right, cell.left + cell.right);
    const endsParagraph = (cell) => {
      const above = next(cell, 1);
      return above && !short(above) && inLine(above, cell);
    };
    const standsAlone = (cell) => [next(cell, 1), next(cell, -1)].some((one) => one && short(one) && inLine(one, cell) && table[one.at].length < 2);
    const isCell = (cell) => short(cell) && !endsParagraph(cell) && !standsAlone(cell);

    const found = [];
    table.forEach((row, at) => {
      if (row.length < 2 || !row.some(isCell)) return;
      if (found.length && at - found.at(-1).end < 4) Object.assign(found.at(-1), { end: at, sure: true }); // a cell may have several lines
      else found.push({ begin: at, end: at });
    });
    return found.filter(({ sure }) => sure).map(({ begin, end }) => {
      const headings = table[begin - 1] || [];
      const from = headings.length > 1 && headings.every(short) && !headings.every(endsParagraph) ? begin - 1 : begin;
      return {
        lines: rows.slice(from, end + 1).flat(),
        text: table.slice(from, end + 1).map((row) => row.map(({ text }) => text.trim()).join("\t")).join("\n"),
      };
    });
  };

  const textOf = (page) => {
    const text = words(page);
    const fromRight = count(text, RIGHT_TO_LEFT) > count(text, /\p{L}/gu) / 2;
    // Its own text is there at once. The places of the lines, for a table and for text from right to left, take 20 times as long.
    if (!fromRight && (Date.now() > inNoHurry || (count(text, /^.{1,20}$/gm) < 3 && count(text, /\d[\d.,]*/g) < 6))) return text;
    const found = page.selectionForRect(page.boundsForBox(0)).selectionsByLine;
    let lines = [];
    for (let i = 0; i < Number(found.count); i++) {
      const line = found.objectAtIndex(i);
      const { origin, size } = line.boundsForPage(page);
      lines.push({ text: words(line), left: origin.x, right: origin.x + size.width, bottom: origin.y, top: origin.y + size.height });
    }
    if (fromRight) lines = fromTheRight(lines.map((line) => ({ ...line, text: turned(line.text) })));
    const tables = tablesIn(lines, fromRight);
    if (!fromRight && !tables.length) return text;
    let all = "";
    let last;
    for (const line of lines) {
      const table = tables.find((one) => one.lines.includes(line));
      if (table) {
        if (!table.read) all += `\n${table.text}`;
        table.read = true;
      } else {
        all += (last && sameRow(line, last) && Math.abs(fromRight ? last.left - line.right : line.left - last.right) < 1.5 ? "" : "\n") + line.text;
      }
      last = table ? null : line;
    }
    return all;
  };

  const pages = [];
  for (let i = 0, length = 0; i < Number(pdf.pageCount) && length < Number(most) && Date.now() < until; i++) {
    pages.push(textOf(pdf.pageAtIndex(i)).trim());
    length += pages[i].length;
  }
  const about = pdf.documentAttributes;
  return JSON.stringify({ pages, of: Number(pdf.pageCount), title: about.isNil() ? "" : ObjC.unwrap(about.objectForKey("Title")) });
}
const READER = String(run);

const WHY_NOT = {
  broken: "its address gives a damaged file, or no PDF when it is asked again",
  locked: "the file is locked with a password",
  kept: "whoever made it does not allow its text to be copied",
  empty: "it holds pictures and no text, as a scan does",
  slow: "that takes this Mac too long",
  refused: "macOS did not read it",
};
const cannotRead = (why) => `[This tab shows a PDF, and its text cannot be read: ${why}. safari_screenshot with exact: true takes a picture of the part in view.]`;

/** Whether the text of a tab is no text of a page, but what stands for a PDF. Older extensions give the style of Safari's document. */
export function showsPdf(text) {
  return /^(?:\[This tab shows a PDF\b|\s*#annotationContainer\b)/.test(text);
}

// A PDF comes from the web, and one may be made to break what reads it. Safari reads such things in a closed room, and so does
// this: no network, no file but those of macOS, no other program and no way to ask one.
const ROOM = `(version 1) (allow default)
(deny network* file-read* file-write* appleevent-send mach-lookup mach-register iokit-open job-creation process-fork process-exec*)
(allow file-read* (literal "/") (subpath "/System") (subpath "/usr") (subpath "/dev"))
(allow process-exec* (literal "/usr/bin/osascript"))`;
const start = promisify(execFile);
// Where the server runs in a room itself, macOS refuses a second one (71). What it starts is in the first one then.
let own;
const hasRoomOfItsOwn = () => (own ??= start("/usr/bin/sandbox-exec", ["-p", "(version 1) (allow default)", "/usr/bin/true"]).then(() => true, ({ code }) => code !== 71));

/** What a program for osascript answers to `input`, run where it reaches nothing else. After `timeout` ms it is ended. */
export async function inClosedRoom(program, args, input, timeout) {
  const command = ["/usr/bin/osascript", "-l", "JavaScript", "-e", program, ...args.map(String)];
  if (await hasRoomOfItsOwn()) command.unshift("/usr/bin/sandbox-exec", "-p", ROOM);
  const running = start(command[0], command.slice(1), { timeout, killSignal: "SIGKILL", maxBuffer: 100_000_000 });
  running.child.stdin.on("error", () => {}).end(input); // it may have ended already
  return (await running).stdout;
}

// A long text goes out in parts, one call for each, and the file is the same every time.
let lastRead = {};

/**
 * The text of the PDF in `file`, a Buffer, and the title it has. After `most` characters or `within` ms it begins no further
 * page and says how many are left.
 */
export async function textOfPdf(file, { most = 1_000_000, within = 20_000 } = {}) {
  const key = [createHash("sha256").update(file).digest("hex"), most].join();
  if (lastRead.key === key) return lastRead.found;
  const { no, pages = [], of, title } = await inClosedRoom(READER, [most, within], file, within + 5_000)
    .then(JSON.parse).catch(({ killed }) => ({ no: killed ? "slow" : "refused" }));
  if (no || !pages.some(Boolean)) return { text: cannotRead(WHY_NOT[no || (pages.length ? "empty" : "slow")]) };
  const words = of === 1 ? pages : pages.map((page, i) => (
    page ? `[Page ${i + 1} of ${of}]\n${page}` : `[Page ${i + 1} of ${of} is a picture, with no text in it]`));
  const text = words.join("\n\n").slice(0, most);
  if (pages.length < of) return { title, text: `${text}\n\n[Of ${of} pages, the last ${of - pages.length} were not read: this is very long.]` };
  lastRead = { key, found: { title, text } };
  return lastRead.found;
}

/**
 * The same of the PDF that a tab shows. `part(from)` asks the tab for its file from that character on: what fileOfPage gives,
 * or `{ error }`.
 */
export async function textOfTab(part, { most, within = 35_000 } = {}) {
  const until = Date.now() + within;
  let file = "";
  for (let length = 1; file.length < length;) {
    if (until - Date.now() < within / 3) return { text: cannotRead("its tab takes too long to hand over the file") };
    const { data = "", length: all = length, error } = await part(file.length);
    if (error) return { text: cannotRead(`its tab does not hand over the file (${error})`) };
    file += data;
    length = all;
  }
  return textOfPdf(Buffer.from(file, "base64"), { most, within: until - Date.now() });
}
