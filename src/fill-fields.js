// How a form field is given its value, each kind in the way it takes, and what it holds afterwards: safari_fill_form,
// safari_fill_and_submit, and the answer of safari_verify_state.
//
// A script can write anything into a field, and the browser drops in silence what does not fit: "1,200" leaves a number
// empty, "25/12/2026" a date, "true" a check box as it was. The page may drop it too, or write it in its own way. So a value
// is read for what it means to that kind of field, and the field is looked at again once the page has had its say.
//
// What stands above PAGE_FILL_JS runs in the page, as one line, so it has no comment that ends with its line.
/* global document, window, InputEvent -- the page's own. */
import { PAGE_FIND_JS, bestOf, everyMatch, forPage, isShown } from "./page-find.js";
import { chooseOption } from "./choose-option.js";
import { PAGE_EDITOR_TEXT_JS, textDiff } from "./editor-text.js";
import { isSensitiveField, maskValue } from "./sensitive-fields.js";

// ---------- what a text means ----------

/** A text with plain digits and spaces, and without the marks nobody sees that a right-to-left page puts around a number. */
export function plainText(text) {
  return String(text).normalize("NFKC").replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => digit.charCodeAt(0) & 15).replace(/\u066B/g, ".").replace(/\u066C/g, ",")
    .replace(/\u2212/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ").trim();
}

/**
 * The numbers that a text can mean, written as a script writes them. None, one, or two: "1,200" is 1200 to one half of the
 * world and 1.2 to the other, whose reading comes second. With `loose` a unit may stand beside it, as a page writes one:
 * "1,200 km", "30 days", "Rs 1,200". "12 Main Street" is no such number, and neither is "5K".
 */
export function readNumbers(text, loose) {
  const all = plainText(text);
  if (/^-?\d+(\.\d+)?e[-+]?\d+$/i.test(all)) return [all];
  const [, before, body, after] = /^(\D*?)([.,]?\d(?:.*\d)?)(\D*)$/.exec(all) || [];
  const money = /^(?:[\s%.,-]|\p{Lu}{0,3}\p{Sc}|\b[A-Z]{3}\b)*$/u;
  const unit = (side) => money.test(loose ? side.replace(/[\p{Ll}\p{Lo}\p{M}"'\u05F4]+|\p{Lu}\p{L}(?!\p{L})/u, "") : side);
  if (!body || !unit(before.replace("+", "")) || !unit(after)) return [];
  const sign = before.includes("-") ? "-" : "";
  const number = body.replace(/(\d)[ '\u2019](?=\d{3}(?!\d))/g, "$1");
  const marks = number.replace(/\d/g, "");
  if (/[^.,]/.test(marks)) return [];
  if (!marks) return [sign + number];
  const last = marks.slice(-1);
  const at = number.lastIndexOf(last);
  const [whole, part] = [number.slice(0, at), number.slice(at + 1)];
  const digits = (some) => some.replace(/[.,]/g, "");
  /* 1,200,000 and also 12,00,000, as India writes it. */
  const grouped = (some) => /^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(some);
  if (marks.length > 1 && marks === last.repeat(marks.length)) return grouped(number) ? [sign + digits(number)] : [];
  if (marks.length > 1) return grouped(whole) && !whole.includes(last) ? [`${sign}${digits(whole)}.${part}`] : [];
  const decimal = `${sign}${whole || "0"}.${part}`;
  if (part.length !== 3 || !/^[1-9]\d{0,2}$/.test(whole)) return [decimal];
  return last === "," ? [sign + whole + part, decimal] : [decimal, sign + whole + part];
}

/** One way to write each number: 01200.50 and 1200.5 are the same. */
export function bareNumber(number) {
  return (/e/i.test(number) ? String(Number(number)) : number).replace(/^(-?)0+(?=\d)/, "$1").replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "").replace(/^-0$/, "0");
}

/**
 * The day and the time that a text names: { days: ["2026-12-25"], time: "14:30", zone: "" }. There are two days when nobody
 * can tell the day from the month, as in 3/4/2026: first the one that begins with the day. When the year is known, a text may
 * leave it out, or half of it: "Fri, Dec 25", "12/25/26".
 */
export function readWhen(text, languages, known = "") {
  const pad = (some) => String(some).padStart(2, "0");
  let rest = plainText(text).replace(/\u05D0\u05D7\u05D4["'\u05F4]+\u05E6/, "pm").replace(/\u05DC\u05E4\u05E0\u05D4["'\u05F4]+\u05E6/, "am");
  let time = "";
  /* 14:30, 14:30:15, 2:30 PM, 14.30, 14h30. An hour alone needs a word that says so: 2pm, 14 Uhr. */
  const clock = /(?:^|[\sT,])(\d{1,2})(?::(\d{2})(?::(\d{2})(?:\.\d+)?)?|[.h](\d{2})|(?=\s?(?:[ap]\.?\s?m\b|uhr|h\b)))\s?(?:uhr|h\b)?\s?(?:([ap])\.?\s?m\b\.?)?\s?(z|utc|gmt|[+-]\d{2}:?\d{2})?$/i.exec(rest);
  if (clock) {
    const [found, hour, colon, second, point, half] = clock;
    const h = half && hour <= 12 ? (hour % 12) + (/p/i.test(half) ? 12 : 0) : Number(hour);
    const m = colon || point || "00";
    if (h < 24 && m < 60 && (second || 0) < 60) time = `${pad(h)}:${m}${second ? `:${second}` : ""}`;
    rest = rest.slice(0, rest.length - found.length);
  }
  const day = (y, m, d) => {
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === Number(d) ? `${y}-${pad(m)}-${pad(d)}` : "";
  };
  let days = [];
  const year = /^\D*(\d{4})\s?[-/.\u5E74\uB144]\s?(\d{1,2})\s?[-/.\u6708\uC6D4]\s?(\d{1,2})\D*$/.exec(rest);
  const short = /^\D*(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})\D*$/.exec(rest);
  if (year) days = [day(year[1], year[2], year[3])];
  else if (short && (known || short[4].length > 2)) {
    const [, a, mark, b, end] = short;
    const y = end.length > 2 ? end : known.slice(0, 2) + end;
    /* With dots the day always comes first. */
    days = [day(y, b, a), day(y, a, b)].filter(Boolean).slice(0, mark === "." ? 1 : 2);
  } else {
    const numbers = rest.match(/\d+/g) || [];
    const said = numbers.find((one) => one.length === 4);
    const y = said || known;
    const d = numbers.find((one) => one.length < 3);
    const months = new Set();
    for (const word of (numbers.length === (said ? 2 : 1) && y && d && rest.toLowerCase().match(/\p{L}[\p{L}\p{M}]{2,}/gu)) || []) {
      /* Hebrew writes "in December" as one word. */
      const own = [word, word.replace(/^\u05D1/, "")].filter((one) => one.length > 2);
      for (const language of languages) for (const beside of [undefined, "numeric"]) {
        let form;
        try { form = new Intl.DateTimeFormat(language, { month: "long", day: beside, calendar: "gregory", timeZone: "UTC" }); } catch { continue; }
        for (let m = 1; m <= 12; m++) {
          const name = form.formatToParts(Date.UTC(2026, m - 1, 15)).find((part) => part.type === "month").value.toLowerCase();
          if (own.some((one) => name.startsWith(one))) months.add(m);
        }
      }
    }
    if (months.size === 1) days = [day(y, [...months][0], d)];
  }
  return { days: [...new Set(days.filter(Boolean))], time, zone: (clock && clock[6]) || "" };
}

/**
 * Whether a text field holds what it was given: "kept", "shown" in the page's own way (1,200.50, 050-1234567, spaces in a card
 * number), or "lost". What is not plainly the same is lost: then nothing is sent, and the answer says what the field shows.
 * With `letters` words have to be the same letter by letter, and only numbers and dates may be written in another way.
 */
export function sameText(wanted, held, { password, phone, comma, languages, letters }) {
  if (held === wanted.replace(/\r\n?/g, "\n")) return "kept";
  const [asked, now] = [wanted, held].map((text) => plainText(text).toLowerCase());
  if (password || !asked || !now) return "lost";
  const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
  const [a, b] = [bare(asked), bare(now)];

  /* The country in front of a phone number, or the zero that stands for it at home. */
  const [one, other] = [a, b].map((text) => text.replace(/^0+/, "")).sort((x, y) => x.length - y.length);
  if ((phone || /^\+/.test(asked) || /^\+/.test(now)) && /^\d{7,}$/.test(one) && /^\d+$/.test(other) && other.endsWith(one) &&
      other.length - one.length < 4) return "shown";

  /* What begins with a zero is no amount but a postcode or an ID. */
  const worth = /^\D*0\d/.test(asked) ? [] : readNumbers(wanted);
  const shows = readNumbers(held, !letters);
  if (worth.length && shows.length) {
    const [mineIn, itsIn] = [wanted, held].map((text) => (/\p{Lu}{0,3}\p{Sc}|%|\b[A-Z]{3}\b/u.exec(plainText(text)) || [""])[0]);
    if (mineIn && itsIn && mineIn !== itsIn) return "lost";
    const mine = worth.length > 1 && comma ? 1 : 0;
    /* Two numbers with two readings each are read in one way: 1.200 did not stay what it was when it became 1,200. */
    const its = worth.length > 1 && shows.length > 1 ? [shows[mine]] : shows;
    return its.map(bareNumber).includes(bareNumber(worth[mine])) ? "shown" : "lost";
  }

  if (asked.length < 40) {
    const when = readWhen(wanted, languages);
    const then = readWhen(held, languages, letters ? "" : (when.days[0] || "").slice(0, 4));
    const sameDay = when.days.length === then.days.length ? when.days[0] === then.days[0] : when.days.length === 1 && then.days.includes(when.days[0]);
    if ((when.days.length || when.time) && sameDay && when.time === then.time && when.zone === then.zone) return "shown";
  }
  /* The month in which a card ends. */
  const ends = (text) => { const [, m, y] = /^(\d{1,2}) ?\/ ?(?:20)?(\d{2})$/.exec(text) || []; return m && `${Number(m)}/${y}`; };
  if (ends(asked) && ends(asked) === ends(now)) return "shown";

  if (letters && asked.replace(/\P{L}/gu, "").length >= asked.replace(/\D/g, "").length) return "lost";
  const [mineTight, itsTight] = [asked, now].map((text) => text.replace(/ /g, ""));
  /* Marks that the page has put in take nothing away. Marks that it has taken out do, 1/2 is not 12, but for a long number
     such as that of a card. */
  if (mineTight === itsTight || (a === b && (a === mineTight || /^(?:[ ()+./-]*\d){6,}$/.test(asked)))) return "shown";
  /* A place that the page completes: "Tel Aviv, Israel", "London (LHR)". */
  if (/\p{L}/u.test(asked) && now.startsWith(asked) && /^ ?[,(]/.test(now.slice(asked.length))) return "shown";
  /* What stands before the field already, or behind it: @ann, #news, https://example.com/ */
  const core = (text) => text.replace(/^(?:https?:\/\/|[@#])|[/,;]$/g, "");
  return core(asked) === core(now) ? "shown" : "lost";
}

// ---------- what a field takes ----------

/** A text for the answer, only its beginning when it is long. */
export function quoted(text) {
  return text.length > 60 ? `${JSON.stringify(`${text.slice(0, 57)}\u2026`)} (${text.length} characters)` : JSON.stringify(text);
}

/** Why a person cannot use a field now, or "". */
export function whyOff(el) {
  return el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" ? "is switched off now (disabled)" : "";
}

/** Tells the page that a field has changed and that the person has left it. */
export function fire(el, ...names) {
  /* Leaving the field makes a form check it, but a dialog may take that for a click outside. */
  for (const name of el.closest('[role="dialog"]') ? names : [...names, "blur", "focusout"]) {
    el.dispatchEvent(new Event(name, { bubbles: true, composed: true }));
  }
}

/** The field that an element stands for: itself, the one its label belongs to, or the only one in it, as in a component. */
export function fieldIn(el) {
  const drawn = '[role="checkbox"],[role="switch"],[role="radio"]';
  const fields = `input,textarea,select,[contenteditable]:not([contenteditable="false"]),${drawn}`;
  /* A page that draws its own box may keep the browser's right behind it, hidden from everybody, for the form to send. */
  const before = isBox(el) && el.getAttribute("aria-hidden") === "true" && el.previousElementSibling;
  if (before && before.matches(drawn)) return before;
  if (el.matches(fields) || el.isContentEditable) return el;
  if (el.control) return el.control;
  const inside = everyMatch(fields, el).filter((one) => one.type !== "hidden");
  const shown = inside.filter(isShown);
  const [one, ...more] = shown.length ? shown : inside;
  /* The buttons of one question are one field. */
  const radio = (some) => some.type === "radio" || some.getAttribute("role") === "radio";
  return one && more.every((other) => radio(one) && radio(other)) ? one : null;
}

/** Whether a field is a check box, a switch or a radio button: the browser's own, or one that the page has drawn. */
export function isBox(el) {
  return /^(checkbox|switch|radio)$/.test(el.tagName === "INPUT" ? el.type : el.getAttribute("role"));
}

/** Whether a box is checked. */
export function isOn(box) {
  return box.tagName === "INPUT" ? box.checked : box.getAttribute("aria-checked") === "true";
}

/** The words that stand beside a box, or its value when there are none. */
export function boxWords(box) {
  const named = (box.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && box.getRootNode().getElementById(id)).filter(Boolean);
  /* The next field has words of its own. */
  const fields = "input,select,textarea,button";
  const field = (node) => node.nodeType === 1 && (node.matches(fields) || node.querySelector(fields));
  let beside = box.nextSibling;
  while (beside && !field(beside) && !beside.textContent.trim()) beside = beside.nextSibling;
  return [box.getAttribute("aria-label") || "", (named.length ? named : Array.from(box.labels || [])).map((label) => label.textContent).join(" "),
    box.textContent, beside && !field(beside) ? beside.textContent : "", box.getAttribute("value") || ""].map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean) || "";
}

/** All the boxes of the question that a box belongs to. */
export function boxGroup(box) {
  if (box.tagName === "INPUT") {
    return Array.from(box.name ? box.getRootNode().querySelectorAll("input") : [box])
      .filter((one) => one === box || (one.type === box.type && one.name === box.name && one.form === box.form));
  }
  const around = box.closest('[role="radiogroup"],[role="group"],fieldset');
  return Array.from(around ? around.querySelectorAll(`[role="${box.getAttribute("role")}"]`) : [box]);
}

/**
 * The field that a selector means: `el`, its `type`, and `alone` when the selector names this one box and not all the boxes
 * of its question. Or `no`, which says why there is none, and `code` for a code editor. `found` is the element that has the
 * selector.
 */
export function fieldOf(selector) {
  let all;
  try { all = everyMatch(selector); } catch {
    const [, id] = /^#(\S+)$/.exec(selector) || [];
    return { no: `Not found: ${selector} is no CSS selector${id ? `. Such an id is written [id=${JSON.stringify(id)}]` : ""}` };
  }
  const found = bestOf(all);
  if (!found) return { no: `Not found: ${selector}`, later: true, nowhere: true };
  const el = fieldIn(found);
  /* A code editor catches the keys in a small field, and its text is not in there. */
  if (el && el.matches(".monaco-editor .inputarea, .CodeMirror > div > textarea, .ace_text-input")) {
    return { found, code: true, no: `Not filled: ${selector} is a code editor. Give it its text with safari_replace_editor` };
  }
  if (!el) {
    return { found, no: `Not filled: ${selector} is no field but a ${found.tagName}. ${everyMatch("input,textarea,select", found).length > 1
      ? "It has several fields in it: name one of them" : "Press it with safari_click, and choose in what it opens"}` };
  }
  const several = all.filter((one) => one.type === found.type).length > 1 || (el !== found && everyMatch('input,[role="radio"]', found).length > 1);
  return { found, el, alone: !several, type: el.tagName === "INPUT" ? el.type : "" };
}

/**
 * What there is to say of a field that the page does not have. It may stand in a frame of another site, as that of a card
 * number does. What was meant for this page is not handed on to such a site, which could be anybody's and have a field of the
 * same name: that takes a call of its own, and the site is named.
 */
export function inOtherSites() {
  const hosts = everyMatch("iframe,frame").filter((frame) => !frame.contentDocument && isShown(frame) && frame.clientWidth > 20)
    .map((frame) => { try { return new URL(frame.src).host; } catch { return ""; } });
  const some = Array.from(new Set(hosts.filter(Boolean))).slice(0, 3).join(" or ");
  return some && ` in this page. If it is in the frame of ${some}, and the value is meant for that site, fill it with safari_fill`;
}

/**
 * What it takes to give the field of a selector its value:
 *   off       why a person could not give it now, when that is so
 *   set()     gives it, as a person would
 *   look()    "kept", "shown" in the page's own way, or "lost"
 *   line(it)  the same in words
 * or `editor`, for a rich text editor, which has a way of its own; or `no`, what stands in the way, with `later` when that
 * may pass by itself.
 */
export function fieldPlan(selector, wanted) {
  const field = fieldOf(selector);
  const { el, type } = field;
  const not = (why) => ({ no: `Not filled: ${selector} ${why}` });
  if (!el) return field;
  if (isBox(el)) return boxPlan(selector, wanted, field);
  if (el.tagName === "SELECT") return listPlan(selector, wanted, field);
  if (type === "file") return not("takes a file: give it one with safari_upload_file");
  if (/^(submit|button|reset|image)$/.test(type)) return not("is a button and no field: press it with safari_click");
  return type || el.tagName === "TEXTAREA" ? textPlan(selector, wanted, field) : { editor: true };
}

/**
 * The options that a text names. With `several` they are all those in "Red, Blue", or in lines, or between semicolons. `no`
 * says what the list has when it does not have one of them.
 */
export function chosenFrom(list, wanted, several) {
  const pick = (name) => { const reply = chooseOption(list, name); return { reply, at: /^Selected/.test(reply) ? list.selectedIndex : -1 }; };
  const mark = several && ["\n", ";", ","].find((one) => wanted.includes(one));
  const names = mark ? wanted.split(mark).map((name) => name.trim()).filter(Boolean) : [wanted];
  const each = names.map(pick);
  const missing = each.find(({ at }) => at < 0);
  if (each.length > 1 && (missing || new Set(each.map(({ at }) => at)).size < each.length)) {
    /* A name can have a comma of its own: "Carl, Jr." */
    const whole = pick(wanted);
    const option = list.options[whole.at];
    const words = (text) => plainText(text).toLowerCase();
    if (option && (option.value === wanted || names.every((name) => words(option.label || option.text).includes(words(name))))) return { chosen: [whole], no: "" };
  }
  return { chosen: each, no: missing ? missing.reply : "" };
}

/**
 * A check box is ticked and a radio button chosen by a click: for true or false, or for the words that stand beside it. When
 * it is only `asked` whether they are, one that is switched off can be the answer too.
 */
export function boxPlan(selector, wanted, { el, alone, asked }) {
  const radio = (el.tagName === "INPUT" ? el.type : el.getAttribute("role")) === "radio";
  const group = boxGroup(el);
  /* By its value or its words, as an option of a list: one rule for both. */
  const list = document.createElement("select");
  for (const one of group) {
    const option = document.createElement("option");
    option.value = one.getAttribute("value") || `\u0000${list.length}`;
    option.text = boxWords(one);
    option.disabled = !asked && Boolean(whyOff(one));
    list.append(option);
  }

  const not = (why) => ({ no: `Not filled: ${selector} ${why}` });
  const [word, yes] = /^\s*(?:(true|yes|on|1|checked)|false|no|off|0|unchecked|)\s*$/i.exec(wanted) || [];
  const plain = word !== undefined && (alone || group.length === 1);
  let goal = [[el, Boolean(yes)]];
  /* "no" for the radio button "Yes" chooses the "No" beside it. */
  if (!plain || (radio && !yes)) {
    const { chosen, no } = chosenFrom(list, wanted, !radio);
    if (!no) goal = chosen.map(({ at }) => [group[at], true]);
    else if (plain && isOn(el) && !asked) return not("is a radio button, which goes off only when another one is chosen: choose that one");
    else if (!plain && group.length === 1) return not(`is a ${radio ? "radio button" : "check box"}: give it true or false, not ${quoted(wanted)}`);
    else if (!plain) return { no: no.replace(/^Nothing was chosen/, `$& in ${selector}`), later: true };
  }
  const named = alone && goal[0][0] === el ? "" : ` ${goal.map(([one]) => quoted(boxWords(one))).join(", ")}`;
  return {
    goal: goal.map(([one]) => one),
    off: goal.filter(([one, want]) => isOn(one) !== want).map(([one]) => whyOff(one)).find(Boolean),
    set() { for (const [one, want] of goal) if (isOn(one) !== want) { one.focus(); one.click(); fire(one); } },
    look: () => (goal.every(([one, want]) => isOn(one) === want) ? "kept" : "lost"),
    line(state) {
      const [[, want]] = goal;
      if (state === "lost") return `Not filled: ${selector}${named} was to be ${want ? "checked, and is not" : "unchecked, and is still checked"}`;
      const also = radio || alone ? [] : group.filter((one) => isOn(one) && !goal.some(([mine]) => mine === one)).map((one) => quoted(boxWords(one)));
      return `${want ? "Checked" : "Unchecked"}: ${selector}${named}${also.length ? ` (still checked, as before: ${also.join(", ")})` : ""}`;
    },
  };
}

/** The words that a list shows for an option. */
export function optionWords(option) {
  return (option.label || option.text).replace(/\s+/g, " ").trim();
}

/** A list. One for several choices gets exactly those that are named, with commas between them. */
export function listPlan(selector, wanted, { el, asked }) {
  /* Asked on a copy of its options, so that a question changes nothing, and without the page's own onchange. */
  const copy = document.createElement("select");
  copy.append(...Array.from(el.cloneNode(true).childNodes));
  if (asked) for (const one of copy.querySelectorAll("option,optgroup")) one.disabled = false;
  const { chosen, no } = el.multiple && !wanted.trim() ? { chosen: [], no: "" } : chosenFrom(copy, wanted, el.multiple);
  if (no) return { no: whyOff(el) ? `Not filled: ${selector} ${whyOff(el)}` : no.replace(/^Nothing was chosen/, `$& in ${selector}`), later: true };
  const goal = new Set(chosen.map(({ at }) => at));
  const now = () => Array.from(el.options).filter((option) => option.selected);
  const names = () => now().map((option) => quoted(optionWords(option))).join(", ") || "nothing";
  return {
    goal: [...goal].map((at) => el.options[at]),
    off: whyOff(el),
    set() {
      if (!el.multiple) { chooseOption(el, wanted); return; }
      el.focus();
      for (const option of el.options) option.selected = goal.has(option.index);
      fire(el, "input", "change");
    },
    look: () => (now().length === goal.size && now().every((option) => goal.has(option.index)) ? "kept" : "lost"),
    line(state) {
      if (state === "lost") return `Not filled: ${selector} was given ${quoted(wanted)} and shows ${names()}`;
      return el.multiple ? `Selected in ${selector}: ${names()}` : chosen[0].reply.replace(/^Selected/, `$& in ${selector}`);
    },
  };
}

/**
 * What is typed: a text, and the numbers, dates and colours that the browser takes in one form only. When it is only `asked`
 * whether a text is there, its words have to be the same letter by letter.
 */
export function textPlan(selector, wanted, { el, type, asked }) {
  const not = (why) => ({ no: `Not filled: ${selector} ${why}` });
  const unread = (kind, as) => not(`takes ${kind}, and ${quoted(is)} is none. Write it as ${as}`);
  const either = (kind, some) => not(`takes ${kind}, and ${quoted(is)} can mean ${some.join(" or ")}. Write it like one of these`);
  const page = el.ownerDocument.documentElement.lang;
  const languages = [page, ...(navigator.languages || []), "en"].filter(Boolean);
  let comma = false;
  try { comma = new Intl.NumberFormat(page || navigator.language).format(1.5).includes(","); } catch { /* the page names no language there is */ }
  const is = wanted.trim();
  const number = /^(number|range)$/.test(type);
  const moment = /^(date|time|datetime-local)$/.test(type);
  let value = number || moment || type === "color" ? is : wanted;

  if (is && number) {
    const some = readNumbers(is);
    if (!some.length) return unread("a number", "1200.5");
    if (some.length > 1 && comma) return either("a number", some.map(bareNumber));
    value = some[0];
  }
  if (is && moment) {
    const { days, time, zone } = readWhen(is, languages);
    if (type !== "time" && days.length > 1) return either("a date", days);
    if (type !== "date" && zone) return not(`takes a time without its zone, and ${quoted(is)} has one. Write it as ${type === "time" ? "14:30" : "2026-12-25T14:30"}`);
    if (type === "date" && !days.length) return unread("a date", "2026-12-25");
    if (type === "time" && !time) return unread("a time", "14:30");
    if (type === "datetime-local" && !(days.length && time)) return unread("a date with a time", "2026-12-25T14:30");
    value = type === "date" ? days[0] : type === "time" ? time : `${days[0]}T${time}`;
  }
  if (type === "color") {
    const brush = document.createElement("canvas").getContext("2d");
    /* What a brush cannot read leaves it as it was. */
    const [one, other] = ["#000000", "#ffffff"].map((before) => { brush.fillStyle = before; brush.fillStyle = is; return brush.fillStyle; });
    if (one !== other || !/^#[\da-f]{6}$/.test(one)) return unread("a colour", "#ff8800");
    value = one;
  }

  /* A code in boxes for one character each: the row that begins with this field, one for each character. */
  let boxes = [el];
  const code = /^\(?\d[\d ()/-]*\d$/.test(is) ? is.replace(/[ ()/-]/g, "") : is;
  const rowOf = (fits) => {
    const all = Array.from(el.getRootNode().querySelectorAll("input")).filter((one) => one.type === type && one.form === el.form && fits(one));
    return all.slice(all.indexOf(el), all.indexOf(el) + code.length);
  };
  const lengthOf = (one) => Math.max(0, Number(one.getAttribute("maxlength")) || 0); /* React writes "no limit" as -1 */
  const most = /^(text|search|tel|url|email|password|)$/.test(type) ? lengthOf(el) : 0;
  if (most && value.length > most) {
    if (code.length > most) {
      const row = most > 1 ? [] : rowOf((one) => lengthOf(one) === 1);
      if (row.length < code.length) return not(`takes ${most} characters at most, and this has ${value.length}`);
      boxes = row;
    }
    value = code;
  }
  const secret = isSensitiveField(type, el.getAttribute("autocomplete"));
  const phone = type === "tel" || /tel|phone|mobile/i.test(`${el.name} ${el.id} ${el.getAttribute("autocomplete")}`);
  const now = () => boxes.map((one) => one.value).join("");
  const told = (text) => (secret ? maskValue(text) : quoted(text));
  return {
    now,
    off: whyOff(el) || (el.readOnly && !/^(range|color|hidden)$/.test(type)
      ? "is read-only: nobody can type into it. If it opens a calendar or a list, press it with safari_click and choose there" : ""),
    set() {
      const view = el.ownerDocument.defaultView;
      const kind = el.tagName === "TEXTAREA" ? view.HTMLTextAreaElement : view.HTMLInputElement;
      boxes.forEach((one, at) => {
        const text = boxes.length > 1 ? value[at] : value;
        one.focus();
        /* React keeps the value that it saw last beside the field, and hears only of another one. */
        if (one._valueTracker) one._valueTracker.setValue(text ? "" : "x");
        Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(one, text);
        const how = { bubbles: true, composed: true };
        /* A page can have an InputEvent of its own (a game, a drawing board) that is no event. */
        try { one.dispatchEvent(new InputEvent("input", { inputType: "insertReplacementText", data: text, ...how })); }
        catch { one.dispatchEvent(new Event("input", how)); }
        fire(one, "change");
      });
    },
    look() {
      const held = now();
      if (held === wanted) return "kept";
      /* The page has spread the code over its boxes, as it does with one that is pasted into the first. */
      if (held.length === 1 && code.length > 1) {
        const row = rowOf(() => true);
        if (row.length === code.length && row.every((one, at) => one.value === code[at])) return "kept";
      }
      if (number) return held && value && bareNumber(held) === bareNumber(value) ? "shown" : "lost";
      const minutes = (text) => text.replace(/(:\d\d):00(\.0+)?$/, "$1");
      if (moment || type === "color") return held && minutes(held) === minutes(value) ? "shown" : "lost";
      if (sameText(value, held, { password: type === "password", phone, comma, languages, letters: asked }) === "lost") return "lost";
      return secret ? "kept" : "shown"; /* how the page writes a card number is nothing to tell */
    },
    line(state) {
      const held = now();
      if (state === "kept") return `Filled: ${selector}`;
      if (state === "shown") return `Filled: ${selector}, which shows ${quoted(held)}`;
      const range = type === "range" ? `. It goes from ${el.min || 0} to ${el.max || 100}${/\d/.test(el.step) ? ` in steps of ${el.step}` : ""}` : "";
      const list = el.getAttribute("role") === "combobox" || /^(list|both)$/.test(el.getAttribute("aria-autocomplete"))
        ? ". It takes only what is chosen from its list: type with safari_type_text, then click the line you want" : "";
      return `Not filled: ${selector} was given ${told(wanted)} and ${held ? `holds ${told(held)}` : "is empty now"}` +
        (range || list || (held ? "" : ". The page took it out, or made something else of it: see safari_snapshot"));
    },
  };
}

/**
 * Whether a field holds what it should, for the last look before something is sent: { match, actual, hint }. A box answers by
 * being checked, and a list by everything that is chosen in it. An amount or a date may stand there in the page's own way.
 * `hint` says how the two differ, and nothing about a secret.
 */
export function fieldHolds({ el, alone, type }, wanted) {
  const field = { el, alone, type, asked: true };
  const say = (names, none) => names.map(quoted).join(", ") || none;
  /* "Not filled: It takes a date, ...": the part that answers a question. */
  const why = (no) => (no ? `${no.replace(/^[^:]+: (.)/, (all, first) => first.toUpperCase())}. ` : "");
  if (isBox(el)) {
    const { goal = [], look, no } = boxPlan("It", wanted, field);
    const on = boxGroup(el).filter(isOn);
    /* The question is about this one box, or about its group, of which nothing else may be checked either. */
    const mine = alone && goal.every((one) => one === el);
    const match = !no && look() === "kept" && (mine || goal.length === on.length);
    const now = isOn(el) ? "checked" : "unchecked";
    const other = (type || el.getAttribute("role")) === "radio" && !isOn(el) && on[0];
    const stands = mine ? `It is ${now}${other ? `: ${quoted(boxWords(other))} is chosen` : ""}.` : `Checked: ${say(on.map(boxWords), "none of them")}.`;
    return { match, actual: mine ? now : on.map(boxWords).join(", "), hint: match ? "" : why(no) + stands };
  }
  const secret = isSensitiveField(type, el.getAttribute("autocomplete"));
  const told = (match, actual, hint) => ({ match, actual: secret && actual ? maskValue(actual) : actual, hint: secret ? "" : hint });
  if (el.tagName === "SELECT") {
    const { goal } = listPlan("It", wanted, field);
    const on = Array.from(el.options).filter((option) => option.selected);
    /* The usual countries stand on top and once more below: either is the one that was meant. */
    const twin = (option) => (other) => option.value === other.value && optionWords(option) === optionWords(other);
    const match = (!el.multiple && el.value === wanted) || Boolean(goal && goal.length === on.length && goal.every((option) => on.some(twin(option))));
    const shows = say(on.map(optionWords), "nothing");
    if (el.multiple) return told(match, on.map(optionWords).join(", "), match ? "" : `Chosen in the list: ${shows}.`);
    return told(match, el.value, match ? "" : `The list shows ${shows}${on.length ? `, which sends ${quoted(el.value)}` : ""}.`);
  }
  const { no, look, now } = textPlan("It", wanted, field);
  const held = no ? String(el.value) : now();
  const state = no ? "lost" : look();
  return told(state !== "lost", held, state === "shown" ? "It is the same, written in the page's own way." : no ? why(no).trim() : textDiff(wanted, held, true));
}

/**
 * Goes over the fields once, in their order: gives its value to each that has none yet, and looks at the others again. It
 * stops at an editor. The answer has a `state` for each field that it came to: "set" just now; "kept", "shown" or "lost";
 * "gone" from the page; "later" or "no" when something stands in the way; "editor"; "done" for one that needs no look. One
 * that is lost and holds nothing at all is `emptied`.
 */
export function fillPass(fields) {
  const told = [];
  for (const { selector, value, state } of fields) {
    if (state === "done") { told.push({ state }); continue; }
    const plan = fieldPlan(selector, value);
    if (plan.editor) { told.push({ state: "editor" }); break; }
    if (state === "set") {
      const now = plan.nowhere ? "gone" : plan.no ? "lost" : plan.look();
      told.push({
        state: now, emptied: now === "lost" && Boolean(plan.now) && !plan.now(),
        line: plan.nowhere ? `Filled: ${selector}, which is gone from the page now` : plan.no || plan.line(now),
      });
    } else if (plan.no) told.push({ state: plan.later ? "later" : "no", line: plan.no + (plan.nowhere ? inOtherSites() : "") });
    else if (plan.off) told.push({ state: "later", line: `Not filled: ${selector} ${plan.off}` });
    else { plan.set(); told.push({ state: "set", line: `Filled: ${selector}` }); }
  }
  return told;
}

export const PAGE_FILL_JS = PAGE_FIND_JS + forPage(isSensitiveField, `const maskValue = ${maskValue};`, chooseOption, plainText, readNumbers,
  bareNumber, readWhen, sameText, quoted, whyOff, fire, fieldIn, isBox, isOn, boxWords, boxGroup, fieldOf, inOtherSites, fieldPlan, chosenFrom,
  boxPlan, optionWords, listPlan, textPlan, fillPass);
export const PAGE_HOLDS_JS = PAGE_FILL_JS + PAGE_EDITOR_TEXT_JS + forPage(fieldHolds);

/**
 * Hears what the page does by itself once it has the values: it submits the form, or leaves for another page. A form that a
 * script submits tells nobody, so only the leaving shows. `__mcpOn` keeps the buttons that were on: one of these that is off
 * now was switched off because of what was typed. The answer is whether the page is another one than at the last look.
 */
export function watchPage(begins) {
  const anew = !document.__mcpFilled;
  document.__mcpFilled = true;
  if (!window.__mcpHears && window.addEventListener) {
    window.__mcpHears = true;
    window.addEventListener("submit", () => { window.__mcpSubmits = true; }, true);
    /* A page may have something of its own under this name. */
    if (window.navigation && typeof window.navigation.addEventListener === "function") {
      window.navigation.addEventListener("navigate", (event) => { if (!event.destination.sameDocument) window.__mcpLeaves = true; });
      /* Heard only by a page that is still there: a script showed the other address in it, or the way was given up. */
      for (const type of ["navigatesuccess", "navigateerror"]) window.navigation.addEventListener(type, () => { window.__mcpLeaves = false; });
    }
  }
  if (begins || anew) {
    window.__mcpSubmits = window.__mcpLeaves = false;
    window.__mcpOn = new WeakSet(everyMatch("button,input").filter((el) => !el.matches(":disabled") && el.getAttribute("aria-disabled") !== "true"));
  }
  return anew;
}

const PAGE_WATCH_JS = forPage(watchPage);

// ---------- the server's part ----------

/**
 * Fills the fields and answers with what became of each: { fields: [{ selector, state, line }], sent, went }.
 *   run(script)              runs a script in the page
 *   editor(selector, value)  fills a rich text editor
 *   last                     statements for the page once every field holds its value, in one breath with the look that saw it:
 *                            they answer { told, sent }
 * `went` says how the page has gone on by itself, as one does that sends a code at its last digit. Nothing is pressed then:
 * it would be a button of the next page, or the code would go a second time. One that loads the same form anew after a choice
 * is waited for, up to eight seconds, and filled to the end.
 * The first look comes a round trip after the writing. A field that is not there yet, is switched off or lacks the option, and
 * one that lost its value or is gone, are looked at twice more within a second: the page may be at work on them.
 */
export async function fillFields(fields, { run, editor, wait, last = "" }) {
  const all = Array.from(fields, ({ selector, value }) => (value === undefined || value === null
    ? { selector, state: "no", line: `Not filled: ${selector} was given no value` }
    : { selector, value: String(value), state: "", line: `Not filled: ${selector}, because the page gave no answer` }));
  const waits = [300, 700];
  let sent = null;
  let anew = false;
  let begins = true;
  let submits = false;
  let leaves = false;
  let looks = 40;
  for (;;) {
    const asked = all.map(({ selector, value, state }) => ({
      selector, value, state: /^(no|done)$/.test(state) ? "done" : state && state !== "later" ? "set" : "",
    }));
    const ready = last && !submits && !all.some(({ state }) => !state || /^(no|later)$/.test(state));
    const wrote = all.some(({ state }) => state && !/^(no|later)$/.test(state));
    const answer = await run(`(function(){${PAGE_FILL_JS}${PAGE_WATCH_JS}var anew=watchPage(${begins});var told=fillPass(${JSON.stringify(asked)});${ready
      ? `if(!window.__mcpSubmits&&!window.__mcpLeaves&&told.every(function(one){return /^(kept|shown|done)$/.test(one.state);})){${last}}` : ""}` +
      "return JSON.stringify({told:told,anew:anew,submits:window.__mcpSubmits===true,leaves:window.__mcpLeaves===true});})()");
    begins = false;
    let said = null;
    try { said = JSON.parse(answer); } catch { /* the page left before it could answer */ }
    if (!said || !Array.isArray(said.told)) {
      if (ready && !leaves) sent = {};
      break;
    }
    said.told.forEach((one, i) => { if (one.state !== "done") Object.assign(all[i], one); });
    sent = said.sent || null;
    if (wrote && said.anew) anew = true;
    submits = submits || Boolean(last && said.submits);
    leaves = Boolean(last && said.leaves);
    // What became of the fields shows only on the page that comes: it says "Welcome", or it is the same form with its cities.
    if (leaves && looks > 0) { looks--; await wait(200); continue; }

    // An editor has a way of its own.
    const other = all.find(({ state }) => state === "editor");
    if (other) {
      const reply = String(await editor(other.selector, other.value));
      const took = /^(?:Filled|Emptied)\b/.test(reply);
      const how = reply.replace(/^Filled:? ?/, "").replace(/^\((.*)\)$/, "$1");
      other.line = took ? `Filled: ${other.selector}${how && how !== other.selector ? ` (${how})` : ""}` : `Not filled: ${other.selector}. ${reply}`;
      other.state = took ? "done" : "no";
      continue;
    }
    // A page that sends by itself begins to leave a moment after the writing.
    if (all.some(({ state }) => state === "set")) { if (last) await wait(20); continue; }
    if (submits || leaves || (sent && sent.turned)) break;
    if (!waits.length || !((sent && sent.off) || all.some(({ state }) => /^(later|lost|gone)$/.test(state)))) break;
    await wait(waits.shift());
  }
  const went = submits ? "the page has submitted the form by itself" : leaves ? "the page is on its way to another one by itself" : all.every(({ state }) => state === "gone") ? "the filled fields are not on the page any more"
    : anew && all.some(({ state }) => /^(lost|gone)$/.test(state)) ? "the page has loaded anew since they were filled"
      : all.every(({ emptied }) => emptied) ? "the page has emptied the fields again" : "";
  return { fields: all, sent, went };
}
