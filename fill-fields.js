// How a form field is given its value, each kind in the way it takes, and what it holds afterwards: safari_fill_form,
// safari_fill_and_submit, and the answer of safari_verify_state.
//
// A script can write anything into a field, and the browser drops in silence what does not fit: "1,200" leaves a number
// empty, "25/12/2026" a date, "true" a check box as it was. The page may drop it too, or write it in its own way. So a value
// is read for what it means to that kind of field, and the field is looked at again once the page has had its say.
//
// What stands above PAGE_FILL_JS runs in the page, as one line, so it has no comment that ends with its line.
/* global document, InputEvent -- the page's own. */
import { PAGE_FIND_JS, bestOf, everyMatch, forPage, isShown } from "./page-find.js";
import { chooseOption } from "./choose-option.js";
import { isSensitiveField, maskValue } from "./sensitive-fields.js";

// ---------- what a text means ----------

/** A text with plain digits and spaces, and without the marks nobody sees that a right-to-left page puts around a number. */
export function plainText(text) {
  return String(text).normalize("NFKC").replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => digit.charCodeAt(0) & 15).replace(/\u066B/g, ".").replace(/\u066C/g, ",")
    .replace(/\u2212/g, "-").replace(/\s+/g, " ").trim();
}

/**
 * The numbers that a text can mean, written as a script writes them. None, one, or two: "1,200" is 1200 to one half of the
 * world and 1.2 to the other, whose reading comes second. With `loose` any words may stand around the number.
 */
export function readNumbers(text, loose) {
  const all = plainText(text);
  if (/^-?\d+(\.\d+)?e[-+]?\d+$/i.test(all)) return [all];
  const [, before, body, after] = /^(\D*?)([.,]?\d(?:.*\d)?)(\D*)$/.exec(all) || [];
  const money = /^(?:[\s%+.,-]|\p{Sc}|\b[A-Z]{3}\b)*$/u;
  if (!body || (!loose && !(money.test(before) && money.test(after)))) return [];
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
 * can tell the day from the month, as in 3/4/2026: first the one that begins with the day.
 */
export function readWhen(text, languages) {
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
  const short = /^\D*(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4})\D*$/.exec(rest);
  if (year) days = [day(year[1], year[2], year[3])];
  else if (short) {
    const [, a, mark, b, y] = short;
    /* With dots the day always comes first. */
    days = [day(y, b, a), day(y, a, b)].filter(Boolean).slice(0, mark === "." ? 1 : 2);
  } else {
    const numbers = rest.match(/\d+/g) || [];
    const y = numbers.find((one) => one.length === 4);
    const d = numbers.find((one) => one.length < 3);
    const months = new Set();
    for (const word of (numbers.length === 2 && y && d && rest.toLowerCase().match(/\p{L}[\p{L}\p{M}]{2,}/gu)) || []) {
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
 * Whether a text field still holds what it was given: "kept", "shown" in the page's own way (1,200.50, 050-1234567, spaces in
 * a card number), or "lost". An amount goes by what it is worth: 120050 has all the digits of 1200.50, and is another one.
 */
export function sameText(wanted, held, { password, phone, comma, languages }) {
  if (held === wanted.replace(/\r\n?/g, "\n")) return "kept";
  if (password) return "lost";
  const [asked, now] = [wanted, held].map((text) => plainText(text).toLowerCase());
  if (asked.replace(/ /g, "") === now.replace(/ /g, "")) return "shown";
  if (!asked || !now) return "lost";
  /* What begins with a zero is no amount but a phone number, a postcode or an ID. */
  const worth = /^\D*0\d/.test(asked) ? [] : readNumbers(wanted);
  const shows = readNumbers(held, true);
  if (worth.length && shows.length) {
    const mine = worth.length > 1 && comma ? 1 : 0;
    /* Two numbers with two readings each are read in one way: 1.200 did not stay what it was when it became 1,200. */
    const its = worth.length > 1 && shows.length > 1 ? [shows[mine]] : shows;
    return its.map(bareNumber).includes(bareNumber(worth[mine])) ? "shown" : "lost";
  }
  if (asked.startsWith(now) && /\p{L}/u.test(asked.slice(now.length))) return "lost";
  if (asked.length < 40) {
    const [when, then] = [wanted, held].map((text) => readWhen(text, languages));
    const sameDay = when.days.length === then.days.length ? when.days[0] === then.days[0] : when.days.length === 1 && then.days.includes(when.days[0]);
    if ((when.days.length || when.time) && sameDay && when.time === then.time && when.zone === then.zone) return "shown";
  }
  /* The month in which a card ends. */
  const ends = (text) => { const [, m, y] = /^(\d{1,2}) ?\/ ?(?:20)?(\d{2})$/.exec(text) || []; return m && `${Number(m)}/${y}`; };
  if (ends(asked) && ends(asked) === ends(now)) return "shown";
  const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
  const [a, b] = [bare(asked), bare(now)];
  /* Marks that the page has put in take nothing away. Marks that it has taken out do, but not from a number. */
  if (a === b && (a === asked.replace(/ /g, "") || (!asked.includes("@") && a.replace(/\D/g, "").length * 2 >= a.length))) return "shown";
  if (phone || /^[+0]/.test(asked)) {
    /* The country in front of the number, or the zero that stands for it at home. */
    const [one, other] = [a, b].map((text) => text.replace(/^0+/, "")).sort((x, y) => x.length - y.length);
    if (/^\d{7,}$/.test(one) && /^\d+$/.test(other) && other.endsWith(one) && other.length - one.length < 4 &&
        (phone || a !== `0${b}`)) return "shown";
  }
  const site = (text) => text.replace(/^https?:\/\/|\/$/g, "");
  const around = site(now).split(site(asked));
  return around.length === 2 && !/[\p{L}\p{N}]/u.test(around.join("")) ? "shown" : "lost";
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
  const fields = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="checkbox"],[role="switch"],[role="radio"]';
  if (el.matches(fields) || el.isContentEditable) return el;
  if (el.control) return el.control;
  const inside = everyMatch(fields, el).filter((one) => one.type !== "hidden");
  const shown = inside.filter(isShown);
  const [one, ...more] = shown.length ? shown : inside;
  /* The buttons of one question are one field. */
  const radio = (some) => some.type === "radio" || some.getAttribute("role") === "radio";
  return one && more.every((other) => radio(one) && radio(other)) ? one : null;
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
  const not = (why) => ({ no: `Not filled: ${selector} ${why}` });
  let all;
  try { all = everyMatch(selector); } catch {
    const [, id] = /^#(\S+)$/.exec(selector) || [];
    return { no: `Not found: ${selector} is no CSS selector${id ? `. Such an id is written [id=${JSON.stringify(id)}]` : ""}` };
  }
  const found = bestOf(all);
  if (!found) return { no: `Not found: ${selector}`, later: true, nowhere: true };
  const el = fieldIn(found);
  if (!el) {
    return not(`is no field but a ${found.tagName}. ${everyMatch("input,textarea,select", found).length > 1
      ? "It has several fields in it: name one of them" : "Press it with safari_click, and choose in what it opens"}`);
  }
  const type = el.tagName === "INPUT" ? el.type : "";
  if (/^(checkbox|radio)$/.test(type) || /^(checkbox|switch|radio)$/.test(el.getAttribute("role"))) {
    /* Whether the selector names this one box, or all the boxes of its question. */
    const several = all.filter((one) => one.type === found.type).length > 1 || (el !== found && everyMatch('input,[role="radio"]', found).length > 1);
    return boxPlan(selector, wanted, el, !several);
  }
  if (el.tagName === "SELECT") return listPlan(selector, wanted, el);
  if (type === "file") return not("takes a file: give it one with safari_upload_file");
  if (/^(submit|button|reset|image)$/.test(type)) return not("is a button and no field: press it with safari_click");
  return type || el.tagName === "TEXTAREA" ? textPlan(selector, wanted, el, type) : { editor: true };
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

/** A check box is ticked and a radio button chosen by a click: for true or false, or for the words that stand beside it. */
export function boxPlan(selector, wanted, el, alone) {
  const native = el.tagName === "INPUT";
  const radio = (native ? el.type : el.getAttribute("role")) === "radio";
  const on = (one) => (native ? one.checked : one.getAttribute("aria-checked") === "true");
  const words = (one) => {
    const named = (one.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && one.getRootNode().getElementById(id)).filter(Boolean);
    let beside = one.nextSibling;
    while (beside && !beside.textContent.trim() && beside.tagName !== "INPUT") beside = beside.nextSibling;
    return [one.getAttribute("aria-label") || "", (named.length ? named : Array.from(one.labels || [])).map((label) => label.textContent).join(" "),
      one.textContent, beside ? beside.textContent : ""].map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean) || "";
  };
  const around = el.closest('[role="radiogroup"],[role="group"],fieldset');
  const group = native
    ? Array.from(el.name ? el.getRootNode().querySelectorAll("input") : [el]).filter((one) => one === el || (one.type === el.type && one.name === el.name && one.form === el.form))
    : Array.from(around ? around.querySelectorAll(`[role="${el.getAttribute("role")}"]`) : [el]);
  /* By its value or its words, as an option of a list: one rule for both. */
  const list = document.createElement("select");
  for (const one of group) {
    const option = document.createElement("option");
    option.value = one.getAttribute("value") || `\u0000${list.length}`;
    option.text = words(one) || one.getAttribute("value") || "";
    option.disabled = Boolean(whyOff(one));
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
    else if (plain && on(el)) return not("is a radio button, which goes off only when another one is chosen: choose that one");
    else if (!plain && group.length === 1) return not(`is a ${radio ? "radio button" : "check box"}: give it true or false, not ${quoted(wanted)}`);
    else if (!plain) return { no: no.replace(/^Nothing was chosen/, `$& in ${selector}`), later: true };
  }
  const named = alone && goal[0][0] === el ? "" : ` ${goal.map(([one]) => quoted(words(one))).join(", ")}`;
  return {
    off: goal.filter(([one, want]) => on(one) !== want).map(([one]) => whyOff(one)).find(Boolean),
    set() { for (const [one, want] of goal) if (on(one) !== want) { one.focus(); one.click(); fire(one); } },
    look: () => (goal.every(([one, want]) => on(one) === want) ? "kept" : "lost"),
    line(state) {
      const [[, want]] = goal;
      if (state === "lost") return `Not filled: ${selector}${named} was to be ${want ? "checked, and is not" : "unchecked, and is still checked"}`;
      const also = radio || alone ? [] : group.filter((one) => on(one) && !goal.some(([mine]) => mine === one)).map((one) => quoted(words(one)));
      return `${want ? "Checked" : "Unchecked"}: ${selector}${named}${also.length ? ` (still checked, as before: ${also.join(", ")})` : ""}`;
    },
  };
}

/** A list. One for several choices gets exactly those that are named, with commas between them. */
export function listPlan(selector, wanted, el) {
  /* Asked on a copy of its options, so that a question changes nothing, and without the page's own onchange. */
  const copy = document.createElement("select");
  copy.append(...Array.from(el.cloneNode(true).childNodes));
  const { chosen, no } = el.multiple && !wanted.trim() ? { chosen: [], no: "" } : chosenFrom(copy, wanted, el.multiple);
  if (no) return { no: whyOff(el) ? `Not filled: ${selector} ${whyOff(el)}` : no.replace(/^Nothing was chosen/, `$& in ${selector}`), later: true };
  const goal = new Set(chosen.map(({ at }) => at));
  const now = () => Array.from(el.options).filter((option) => option.selected);
  const names = () => now().map((option) => quoted((option.label || option.text).replace(/\s+/g, " ").trim())).join(", ") || "nothing";
  return {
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

/** What is typed: a text, and the numbers, dates and colours that the browser takes in one form only. */
export function textPlan(selector, wanted, el, type) {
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

  /* A code in boxes for one character each. */
  let boxes = [el];
  const most = /^(text|search|tel|url|email|password|)$/.test(type) ? Number(el.getAttribute("maxlength")) : 0;
  if (most && value.length > most) {
    const bare = /^\(?\d[\d ()/-]*\d$/.test(is) ? is.replace(/[ ()/-]/g, "") : is;
    const row = Array.from(el.getRootNode().querySelectorAll("input")).filter((one) => one.type === type && one.form === el.form && Number(one.getAttribute("maxlength")) === 1);
    if (bare.length > most) {
      if (most > 1 || row.length - row.indexOf(el) < bare.length) return not(`takes ${most} characters at most, and this has ${value.length}`);
      boxes = row.slice(row.indexOf(el), row.indexOf(el) + bare.length);
    }
    value = bare;
  }
  const secret = isSensitiveField(type, el.getAttribute("autocomplete"));
  const phone = type === "tel" || /tel|phone|mobile/i.test(`${el.name} ${el.id} ${el.getAttribute("autocomplete")}`);
  const now = () => boxes.map((one) => one.value).join("");
  const told = (text) => (secret ? maskValue(text) : quoted(text));
  return {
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
        one.dispatchEvent(new InputEvent("input", { inputType: "insertReplacementText", data: text, bubbles: true, composed: true }));
        fire(one, "change");
      });
    },
    look() {
      const held = now();
      if (held === wanted) return "kept";
      if (number) return held && value && bareNumber(held) === bareNumber(value) ? "shown" : "lost";
      const minutes = (text) => text.replace(/(:\d\d):00(\.0+)?$/, "$1");
      if (moment || type === "color") return held && minutes(held) === minutes(value) ? "shown" : "lost";
      if (sameText(value, held, { password: type === "password", phone, comma, languages }) === "lost") return "lost";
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
 * Goes over the fields once, in their order: gives its value to each that has none yet, and looks at the others again. It
 * stops at an editor. The answer has a `state` for each field that it came to: "set" just now; "kept", "shown" or "lost";
 * "gone" from the page; "later" or "no" when something stands in the way; "editor"; "done" for one that needs no look.
 */
export function fillPass(fields) {
  const told = [];
  for (const { selector, value, state } of fields) {
    if (state === "done") { told.push({ state }); continue; }
    const plan = fieldPlan(selector, value);
    if (plan.editor) { told.push({ state: "editor" }); break; }
    if (state === "set") {
      const now = plan.nowhere ? "gone" : plan.no ? "lost" : plan.look();
      told.push({ state: now, line: plan.nowhere ? `Filled: ${selector}, which is gone from the page now` : plan.no || plan.line(now) });
    } else if (plan.no) told.push({ state: plan.later ? "later" : "no", line: plan.no, nowhere: plan.nowhere });
    else if (plan.off) told.push({ state: "later", line: `Not filled: ${selector} ${plan.off}` });
    else { plan.set(); told.push({ state: "set" }); }
  }
  return told;
}

export const PAGE_FILL_JS = PAGE_FIND_JS + forPage(isSensitiveField, `const maskValue = ${maskValue};`, chooseOption, plainText, readNumbers,
  bareNumber, readWhen, sameText, quoted, whyOff, fire, fieldIn, fieldPlan, chosenFrom, boxPlan, listPlan, textPlan, fillPass);

// ---------- the server's part ----------

/**
 * Fills the fields and answers with what became of each: { fields: [{ selector, state, line }], sent }.
 *   run(script)              runs a script in the page
 *   editor(selector, value)  fills a rich text editor, or a field in a frame of another site
 *   last                     statements for the page once every field holds its value, in one breath with the look that saw it:
 *                            they answer { told, sent }
 * The first look comes a round trip after the writing. A field that is not there yet, is switched off or lacks the option, and
 * one that lost its value, are looked at twice more within a second: the page may be at work on them.
 */
export async function fillFields(fields, { run, editor, wait, last = "" }) {
  const all = Array.from(fields, ({ selector, value }) => (value === undefined || value === null
    ? { selector, state: "no", line: `Not filled: ${selector} was given no value` }
    : { selector, value: String(value), state: "", line: `Not filled: ${selector}, because the page gave no answer` }));
  const waits = [300, 700];
  let sent = null;
  for (;;) {
    const asked = all.map(({ selector, value, state }) => ({
      selector, value, state: /^(no|done)$/.test(state) ? "done" : state && state !== "later" ? "set" : "",
    }));
    const ready = last && !all.some(({ state }) => !state || /^(no|later)$/.test(state));
    const answer = await run(`(function(){${PAGE_FILL_JS}var told=fillPass(${JSON.stringify(asked)});${ready
      ? `if(told.every(function(one){return /^(kept|shown|gone|done)$/.test(one.state);})){${last}}` : ""}return JSON.stringify({told:told});})()`);
    let said = null;
    try { said = JSON.parse(answer); } catch { /* the page left before it could answer */ }
    if (!said || !Array.isArray(said.told)) {
      if (ready) sent = {};
      break;
    }
    said.told.forEach((one, i) => { if (one.state !== "done") Object.assign(all[i], { nowhere: false }, one); });
    sent = said.sent || null;

    // An editor has a way of its own. A field that no part of the page has may stand in a frame of another site.
    const other = all.find(({ state, nowhere }) => state === "editor" || (nowhere && !waits.length));
    if (other) {
      const reply = String(await editor(other.selector, other.value));
      const took = /^(?:Filled|Emptied)\b/.test(reply);
      const how = reply.replace(/^Filled:? ?/, "").replace(/^\((.*)\)$/, "$1");
      if (took) other.line = `Filled: ${other.selector}${how && how !== other.selector ? ` (${how})` : ""}`;
      else if (!other.nowhere) other.line = `Not filled: ${other.selector}. ${reply}`;
      Object.assign(other, { state: took ? "done" : "no", nowhere: false });
      continue;
    }
    if (all.some(({ state }) => state === "set")) continue;
    if (!waits.length || !((sent && sent.off) || all.some(({ state }) => /^(later|lost)$/.test(state)))) break;
    await wait(waits.shift());
  }
  return { fields: all, sent };
}
