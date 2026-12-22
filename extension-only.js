// Extension-only mode: SAFARI_MCP_EXTENSION_ONLY=1.
//
// Almost everything Safari MCP does goes through its Safari extension, and macOS asks nobody for
// anything on that way. Three things go past it: AppleScript (macOS asks whether the program may
// control Safari), a capture of the screen (Screen Recording), and a real mouse click or key press
// (Accessibility). Someone who installed the extension and nothing else should never meet those
// windows: they name a program the person never heard of, and they ask for more than the work needs.
// So in this mode AppleScript is never called and the native helper never starts. A tool that has
// another way takes it, and one that has none says so in a sentence and does nothing.
//
// SAFARI_PROFILE wins over the mode: only AppleScript can tell which profile a Safari window belongs
// to, and without it the work could land in the person's private profile.

const _asked = process.env.SAFARI_MCP_EXTENSION_ONLY === "1";
export const EXTENSION_ONLY = _asked && !process.env.SAFARI_PROFILE;
if (_asked && !EXTENSION_ONLY) {
  console.error(
    "[Safari MCP] SAFARI_MCP_EXTENSION_ONLY is ignored next to SAFARI_PROFILE: " +
    "only AppleScript can tell which profile a Safari window belongs to."
  );
}

// The first line of everything that would make macOS ask. `what` is what the caller was about to
// do, in the words of the person who reads the answer: "Resizing Safari's window".
export function needsMacPermission(what) {
  if (!EXTENSION_ONLY) return;
  throw new Error(
    `EXTENSION_ONLY: ${what} needs a permission from macOS, and Safari MCP works only through its Safari ` +
    "extension here (SAFARI_MCP_EXTENSION_ONLY=1), so it was not done."
  );
}

// The few tools that need more than the extension, for safari_doctor. Everything else works without
// any permission. `needs` names what macOS has to allow, `here` is what the tool does instead while
// this mode is on. A tool without `here` does the same thing in another way.
export const NEEDS_MORE_THAN_THE_EXTENSION = [
  {
    tools: ["safari_native_click", "safari_native_hover", "safari_native_keyboard", "safari_native_type"],
    name: "safari_native_*",
    what: "a real mouse click, a real key press",
    needs: ["automation", "accessibility"],
    here: "done with page events instead",
  },
  {
    tools: ["safari_resize", "safari_emulate", "safari_reset_emulation"],
    name: "safari_resize, safari_emulate, safari_reset_emulation",
    what: "the size of Safari's window",
    needs: ["automation"],
    here: "not done",
  },
  {
    tools: ["safari_upload_file"],
    name: "safari_upload_file with forceNative",
    what: "choosing the file in the Mac's own window",
    needs: ["automation", "accessibility"],
    here: "not done; without forceNative the page gets the file",
  },
  { tools: ["safari_save_pdf"], name: "safari_save_pdf", what: "a picture of the whole page", needs: ["automation", "screenRecording"] },
  { tools: ["safari_run_script"], name: "safari_run_script with {action, args} steps", what: "the old kind of steps", needs: ["automation", "pageScripts"] },
];
