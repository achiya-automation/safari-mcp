// What "choose X in this list" means, wherever a native <select> is set: safari_select_option,
// safari_fill and safari_fill_form. The extension runs the same function (background.js,
// _chooseInList) and test/choose-option.test.mjs holds the two together.
//
// An option is meant by the value it sends, by the words it shows, or by whole words that only one
// option has. With no such option the list stays as it was, and the reply says what there is: a
// value the list does not know would empty it.
export function chooseOption(el, wanted) {
  if (el.tagName !== "SELECT") {
    return `Nothing was chosen: this is no native list but a ${el.tagName}. Click it, then click the option`;
  }
  if (el.matches(":disabled")) return "Nothing was chosen: this list is disabled";
  const options = Array.from(el.options);
  const words = (o) => (o.label || o.text || "").replace(/\s+/g, " ").trim();
  const off = (o) => o.disabled || (o.parentElement.tagName === "OPTGROUP" && o.parentElement.disabled);
  /* LinkedIn writes "2-10" with direction marks and another dash, which nobody who asks can see. */
  const plain = (s) => String(s).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-").replace(/\s*-\s*/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
  const apart = (s) => " " + plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  const told = (list) => list.slice(0, 40).map((o) => words(o).substring(0, 60) + (off(o) ? " (disabled)" : "")).join(" | ") +
    (list.length > 40 ? ` | and ${list.length - 40} more` : "");
  const want = plain(wanted);
  let found = options.find((o) => o.value === String(wanted)) ||
    options.find((o) => plain(words(o)) === want) || options.find((o) => plain(o.value) === want);
  if (!found && apart(want).trim()) {
    const near = options.filter((o) => {
      const has = apart(words(o));
      return o.value !== "" && has.trim() && !off(o) && (has.includes(apart(want)) || apart(want).includes(has));
    });
    if (near.length > 1) return `Nothing was chosen: "${wanted}" fits more than one option: ${told(near)}`;
    found = near[0];
  }
  if (!found) {
    const alike = options.length > 40 ? options.filter((o) => plain(words(o)).charAt(0) === want.charAt(0)) : options;
    return `Nothing was chosen: this list has no "${wanted}". It has: ${told(alike.length ? alike : options)}` +
      (alike.length && alike.length < options.length ? ` (${options.length} options in all)` : "");
  }
  if (off(found)) return `Nothing was chosen: "${words(found)}" is disabled. The list has: ${told(options)}`;
  el.focus();
  el.selectedIndex = found.index;
  /* Leaving the field makes a form check it, but a dialog may take that for a click outside. */
  for (const type of el.closest('[role="dialog"]') ? ["input", "change"] : ["input", "change", "blur", "focusout"]) {
    el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }
  return `Selected: "${words(found)}" (${found.value === words(found) ? "" : `value ${found.value || "empty"}, `}index ${found.index})`;
}

// The same for the page scripts safari.js runs. They go out as one line, so the function has no
// comment that ends with its line.
export const PAGE_CHOOSE_JS = `var __mcpChooseOption=${chooseOption};`;
