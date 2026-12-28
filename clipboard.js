// What the person had copied, while Safari MCP needs the clipboard for a text of its own.
//
// Some editors take only a real paste, and safari_clipboard_write is there to fill the clipboard. What had been on it was
// read with pbpaste and put back with pbcopy, and those two know nothing but text: a copied picture or file was gone.
//
// So a program of its own holds it in the meantime. It is osascript, which every Mac has. It keeps every type of every
// item, puts the text there, and gives everything back. None of it comes into this process, onto a disk or onto a command
// line. And it is told to give back by the end of its input, which also comes when this process crashes or is killed.
//
// Several servers can be at work on one Mac, and each knows only its own calls. So the program also holds the lock of a
// file, from its look at the clipboard until it has given back. macOS takes the lock from it when it ends, however it ends.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { within } from "./native-window.js";
import { PAGE_FIELD_JS } from "./sensitive-fields.js";

/* global $, ObjC -- what osascript gives the function below. */

/**
 * The program that holds it. It says one word at a time: `kept` (it has everything, and nothing is changed yet) or `no`
 * and why. Then it reads one line, the text as JSON, and says `lent` (that is on the clipboard now) and `taken` (somebody
 * has read it). Or that line is `null`: it says `watching`, and `copied` with the text of what is copied next. After
 * `patience` it gives back without being told.
 */
function run([name, limit, patience]) {
  const board = name ? $.NSPasteboard.pasteboardWithName(name) : $.NSPasteboard.generalPasteboard;
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  const MARK = "com.achiya-automation.safari-mcp.lent-until";
  const WITH_LOCK = "com.achiya-automation.safari-mcp.lent-with-lock";
  const THIS_MAC_ONLY = 1; // the other option, 0, also offers it to the person's other devices
  let kept, lent, text;
  let watching = false;
  let over = false;
  // Saying something to a server that is gone must not end this program before it has given back.
  ObjC.bindFunction("signal", ["long", ["int", "long"]]);
  $.signal(13, 1); // SIGPIPE, ignored
  ObjC.bindFunction("flock", ["int", ["int", "int"]]);
  const locked = $.flock(3, 2) === 0; // LOCK_EX on the file that came as number 3: this waits until no other server has the clipboard
  const say = (words) => {
    try { output.writeData($(`${words}\n`).dataUsingEncoding($.NSUTF8StringEncoding)); } catch { /* nobody listens any more */ }
  };

  const size = (list) => (list.isNil() ? 0 : Number(list.count));
  /** Copies of everything on the pasteboard, or `no` and why there can be none. */
  const keep = () => {
    let count, until;
    for (let empty = 0; ; $.NSThread.sleepForTimeInterval(0.05)) {
      count = Number(board.changeCount); // before all the rest: what changes after this is noticed in upToDate()
      until = Number(ObjC.unwrap(board.stringForType(MARK)));
      // Lent by a server from before the lock, and so not the person's: theirs comes back first. One that has the lock would
      // still have it, so its text is a leftover: its program was killed.
      if (until > Date.now() && !(locked && !board.stringForType(WITH_LOCK).isNil())) continue;
      // It is empty for a moment while an app, or a server that gives back, puts its things there.
      if (until || size(board.types) || ++empty > 10) break;
    }
    const copies = [];
    if (until) return { count, copies }; // left behind by a server that could not give back
    let bytes = 0;
    let secret = false;
    const items = board.pasteboardItems;
    for (let i = 0; i < size(items); i++) {
      const copy = $.NSPasteboardItem.alloc.init;
      for (const type of ObjC.deepUnwrap(items.objectAtIndex(i).types)) {
        // Only the app that promised a file can write it, and only while its promise is on the clipboard.
        if (/^com\.apple\.pasteboard\.promised-file/.test(type)) return { count, no: "promised" };
        const data = items.objectAtIndex(i).dataForType(type);
        if (data.isNil()) continue; // its app does not give it, to anybody
        bytes += Number(data.length);
        if (bytes > Number(limit)) return { count, no: "big" };
        copy.setDataForType(data, type);
        if (type === "org.nspasteboard.ConcealedType") secret = true;
      }
      if (size(copy.types)) copies.push(copy);
    }
    return size(board.types) && !copies.length ? { count, no: "unreadable" } : { count, copies, secret };
  };
  /** Whether everything is kept, also what the person has copied a moment ago. */
  const upToDate = () => {
    while (Number(board.changeCount) !== kept?.count) kept = keep();
    if (kept.no) say(`no ${kept.no}`);
    return !kept.no;
  };

  const lend = () => {
    if (!upToDate()) return;
    const item = $.NSPasteboardItem.alloc.init;
    item.setDataProviderForTypes(holder, $(["public.utf8-plain-text"])); // asked for the text when somebody reads it
    // The first two are the usual way to tell a clipboard manager to pass over this. The third tells another server when
    // this can only be a leftover, and not before: on a busy Mac everything comes late.
    item.setStringForType("", "org.nspasteboard.TransientType");
    item.setStringForType("", "org.nspasteboard.AutoGeneratedType");
    item.setStringForType(String(Date.now() + 2 * Number(patience)), MARK);
    if (locked) item.setStringForType("1", WITH_LOCK);
    lent = Number(board.prepareForNewContentsWithOptions(THIS_MAC_ONLY));
    board.writeObjects($([item]));
    say("lent");
  };

  /** The next thing that is copied comes from the agent's own key: its text is said, and the person's things come back. */
  const watch = () => {
    if (!upToDate()) return;
    watching = true;
    say("watching");
  };
  const look = () => {
    if (Number(board.changeCount) === kept.count) return;
    watching = false;
    let words;
    // Whoever copies puts one type after the other there, and the text may be the last of them.
    for (let i = 0; i < 15 && (!i || words.isNil()); i++, $.NSThread.sleepForTimeInterval(0.02)) words = board.stringForType("public.utf8-plain-text");
    lent = Number(board.changeCount);
    // The two are line ends for whoever reads this.
    say(`copied ${JSON.stringify(words.isNil() ? null : ObjC.unwrap(words)).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")}`);
  };

  const giveBack = () => {
    over = true;
    // Another number: the person has copied something new, and that stays.
    if (!lent || Number(board.changeCount) !== lent) return;
    // A password manager marks what it copies as concealed, and keeps it from the other devices.
    board.prepareForNewContentsWithOptions(kept.secret ? THIS_MAC_ONLY : 0);
    if (kept.copies.length) board.writeObjects($(kept.copies));
  };

  const heard = $.NSMutableData.data;
  const NEWLINE = $("\n").dataUsingEncoding($.NSUTF8StringEncoding);
  ObjC.registerSubclass({
    name: "SafariMCPClipboardHolder",
    protocols: ["NSPasteboardItemDataProvider"],
    methods: {
      "pasteboard:item:provideDataForType:": {
        types: ["void", ["id", "id", "id"]],
        implementation(_board, item, type) {
          item.setStringForType(text, type);
          say("taken");
        },
      },
      "heard:": {
        types: ["void", ["id"]],
        implementation() {
          const more = input.availableData;
          const length = Number(more.length);
          if (!length) return giveBack();
          heard.appendData(more);
          if (more.subdataWithRange($.NSMakeRange(length - 1, 1)).isEqualToData(NEWLINE)) { // JSON has none inside
            text = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(heard, $.NSUTF8StringEncoding)));
            if (text === null) watch(); else lend();
          }
          input.waitForDataInBackgroundAndNotify;
        },
      },
    },
  });
  const holder = $.SafariMCPClipboardHolder.alloc.init;

  if (upToDate()) say("kept");
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(holder, "heard:", $.NSFileHandleDataAvailableNotification, input);
  input.waitForDataInBackgroundAndNotify;
  const end = $.NSDate.dateWithTimeIntervalSinceNow(Number(patience) / 1000);
  const soon = () => (watching ? $.NSDate.dateWithTimeIntervalSinceNow(0.02) : end);
  while (!over && $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, soon()) && Number(end.timeIntervalSinceNow) > 0) {
    if (watching) look();
  }
  if (!over) giveBack();
}

const HOLDER = `ObjC.import("AppKit");\n${run}`;

/** The file whose lock says which server has the clipboard. A pasteboard of the tests has one of its own. */
function lockFile(board) {
  const folder = board ? tmpdir() : join(homedir(), ".safari-mcp");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return openSync(join(folder, `${board || "clipboard"}.lock`), "a", 0o600);
}

/** A question that has had no answer yet: an app still makes what it has promised, or macOS asks the person. */
let unanswered = null;

function leftAlone(said) {
  const [what, when] = {
    "no big": ["The clipboard holds more than 20 MB", "after they have copied something smaller"],
    late: ["The clipboard gave no answer in time", "in a moment"],
  }[said] || ["The clipboard holds something that cannot be read whole", "after they have copied something else"];
  return new Error(
    `CLIPBOARD_KEPT: nothing was done. ${what}, so what the person has copied could not be put back afterwards, and it was ` +
    `left alone. Call again ${when}.`
  );
}

/**
 * Keeps what the person has copied, and changes nothing yet.
 *
 *   await held.lend(text)    puts `text` on the clipboard in its place
 *   await held.taken()       waits until somebody has read that, and throws when nobody does
 *   await held.giveBack()    puts back what the person had copied, unless they have copied something new since
 *
 * Or, where a real key copies something for the agent:
 *   await held.watch()       before the key
 *   await held.copied()      the text that has come, or null when what has come is no text
 *
 * After a paste that nobody has answered, giveBack(ms) lets the text stay until it has been read, for `ms` at most. The key
 * may still be on its way to a page that is busy, and that page must not get what the person had copied.
 *
 * What could not be put back is never replaced: then nothing is changed, and the error begins with CLIPBOARD_KEPT.
 * `board` is the name of another pasteboard, for the tests.
 */
export async function holdClipboard({ board = "", limit = 20_000_000, answerMs = 10_000, loanMs = 60_000 } = {}) {
  // A second question would wait like the first, and macOS would show the person one window after the other.
  if (unanswered) throw leftAlone("late");
  let lock = "ignore"; // where no file can be made it goes on without one
  try { lock = lockFile(board); } catch { /* such as a home folder that is read-only */ }
  const holder = spawn("osascript", ["-l", "JavaScript", "-e", HOLDER, board, String(limit), String(loanMs)], {
    stdio: ["pipe", "pipe", "ignore", lock],
    detached: true, // Ctrl+C, or launchd when it ends the server, would otherwise stop both at once
  });
  if (lock !== "ignore") closeSync(lock); // it is the program's alone now, and goes with it
  const gone = new Promise((resolve) => { holder.on("close", resolve).on("error", resolve); });
  holder.stdin.on("error", () => {}); // it has ended already
  const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
  const says = (line, ms) => within(line, ms).then(({ value = "gone" }) => value, () => "late");
  const answers = async (word) => {
    const said = await says(lines.next(), answerMs);
    if (said === word) return;
    if (said === "late") {
      unanswered = holder;
      gone.then(() => { unanswered = null; });
    }
    holder.stdin.end();
    throw leftAlone(said);
  };

  await answers("kept");
  let next;
  const held = {
    async lend(text) {
      // Half an emoji, as where a text was cut, is no text for macOS: it would paste nothing. It becomes the usual mark (\uFFFD).
      holder.stdin.write(`${JSON.stringify(text.toWellFormed())}\n`);
      await answers("lent");
      next = lines.next();
    },
    async watch() {
      holder.stdin.write("null\n");
      await answers("watching");
      next = lines.next();
    },
    async copied() {
      const { value = "copied null" } = await next;
      await new Promise((r) => setTimeout(r, 200)); // the last of its types may still be on the way
      return JSON.parse(value.slice("copied ".length));
    },
    async taken(ms = 5_000) {
      if ((await says(next, ms)) !== "taken") throw new Error(`native paste timeout: nobody read the text from the clipboard within ${ms / 1000} s`);
      await new Promise((r) => setTimeout(r, 200)); // whoever reads it may look at it more than once
    },
    async giveBack(lateMs = 0) {
      if (lateMs) await held.taken(lateMs).catch(() => {});
      holder.stdin.end();
      await within(gone, answerMs).catch(() => {});
    },
  };
  return held;
}

// ---------- what is on it ----------

/** The program that reads it, when no other server has it. */
function readBoard([name]) {
  ObjC.bindFunction("flock", ["int", ["int", "int"]]);
  $.flock(3, 2);
  const board = name ? $.NSPasteboard.pasteboardWithName(name) : $.NSPasteboard.generalPasteboard;
  const words = board.stringForType("public.utf8-plain-text"), items = board.pasteboardItems, files = [], types = new Set();
  for (let i = 0; i < (items.isNil() ? 0 : Number(items.count)); i++) {
    const item = items.objectAtIndex(i), url = item.stringForType("public.file-url");
    const file = url.isNil() ? url : $.NSURL.URLWithString(url).filePathURL; // the Finder may name it by a number
    if (!file.isNil()) files.push(ObjC.unwrap(file.path));
    for (const type of ObjC.deepUnwrap(item.types)) types.add(type);
  }
  return JSON.stringify({ text: words.isNil() ? "" : ObjC.unwrap(words), files, types: [...types] });
}

/** `{ text, files, types }` of what is on the clipboard now. */
export async function readClipboard({ board = "", answerMs = 10_000 } = {}) {
  let lock = "ignore";
  try { lock = lockFile(board); } catch { /* as for holdClipboard */ }
  const script = `ObjC.import("AppKit");\n${readBoard}\nfunction run(argv) { return readBoard(argv); }`;
  const reader = spawn("osascript", ["-l", "JavaScript", "-e", script, board], { stdio: ["ignore", "pipe", "ignore", lock] });
  if (lock !== "ignore") closeSync(lock);
  const said = [];
  reader.stdout.on("data", (part) => said.push(part));
  const ended = new Promise((resolve) => { reader.on("close", resolve).on("error", resolve); });
  if (await within(ended, answerMs).catch(() => reader.kill()) !== 0) {
    throw new Error("The clipboard gave no answer in time. Nothing was read and nothing was changed. Call again in a moment.");
  }
  return JSON.parse(Buffer.concat(said).toString());
}

/** The text, or in parentheses what is there in place of one. */
export function toldClipboard({ text, files, types }) {
  // The Finder puts the names of the files beside them, as a text.
  if (files.length) return `(The clipboard holds ${files.length === 1 ? "a file" : `${files.length} files`}, and no text of its own: ${files.join(", ")})`;
  if (text) return text;
  if (!types.length) return "(The clipboard is empty.)";
  const picture = types.some((type) => /^public\.(png|tiff|jpe?g|heic|heif|webp|gif|svg-image|image)$|^com\.(compuserve\.gif|adobe\.pdf)$/.test(type));
  return `(The clipboard holds ${picture ? "a picture" : "something"} and no text: ${types.slice(0, 8).join(", ")})`;
}

// ---------- Cmd+C and Cmd+X as page events ----------

/** A key that takes the marked text along. With Shift, Option or Control beside Command it is another key. */
export const takesText = ({ key, modifiers }) => /^[cx]$/i.test(key) && /^(cmd|meta|ctrl)$/i.test([modifiers ?? []].flat().join());

/**
 * A key that a script presses copies nothing. So the text that is marked goes to the agent, and the clipboard, which is the
 * person's, stays as it is. The page hears the `copy` that it would hear, and may put words of its own in, as editors do.
 */
export const markedJS = (cut) => `(function(){${PAGE_FIELD_JS}
  var el = document.activeElement || document.body;
  for (var within; (within = (el.shadowRoot && el.shadowRoot.activeElement) || (el.contentDocument && (el.contentDocument.activeElement || el.contentDocument.body)));) el = within;
  if (/^I?FRAME$/.test(el.tagName)) return JSON.stringify({ frame: true });
  var field = /^(INPUT|TEXTAREA)$/.test(el.tagName);
  if (field && __mcpIsSensitive(el.type, el.getAttribute('autocomplete'))) return JSON.stringify({ secret: true });
  field = field && typeof el.selectionStart === 'number';
  var page = el.ownerDocument, view = page.defaultView, load = new view.DataTransfer();
  var its = !el.dispatchEvent(new view.ClipboardEvent('${cut ? "cut" : "copy"}', { bubbles: true, cancelable: true, composed: true, clipboardData: load }));
  var text = its ? load.getData('text/plain') : field ? el.value.slice(el.selectionStart, el.selectionEnd) : String(view.getSelection());
  ${cut ? "if (!its && text && !page.execCommand('delete')) return JSON.stringify({ text: text, stays: true });" : ""}
  return JSON.stringify({ text: text });
})()`;

const MOST = 20_000;
/** The reply about a copy that the agent made. `where` says what became of the person's clipboard. */
export function toldCopy({ text, frame, secret, stays }, where, cut) {
  if (frame) return "The caret is in a frame of another site, where no script can see what is marked. safari_native_keyboard copies there.";
  if (secret) return "This field holds a password, a code or a card's number, so nothing was copied from it.";
  if (text === null) return `What was copied holds no text. ${where}`;
  if (!text) return "Nothing was copied: nothing is marked.";
  const more = text.length > MOST ? `, the first ${MOST} here` : "";
  return `${cut ? "Cut" : "Copied"} for you, ${text.length} characters${more}${stays ? ", which the page has kept as well" : ""}. ${where} The text:\n${text.slice(0, MOST)}`;
}
