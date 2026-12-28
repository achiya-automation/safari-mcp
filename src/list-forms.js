// The forms of a page, as safari_detect_forms tells them: the fields of each, with a selector that leads to exactly that
// field, and the buttons that send it.
//
// It runs in the page, as one line, so it has no comment that ends with its line. What it needs goes with it.
/* global HTMLFormElement -- the page's own. */
import { isSensitiveField, maskValue } from "./sensitive-fields.js";
import { PAGE_FIND_JS, buttonWords, forPage, formOf, isSubmit, placesIn, selectorOf } from "./page-find.js";

/** Every form, and at the end the fields that no form holds. */
export function listForms() {
  const places = placesIn();
  const all = (selector) => places.flatMap((place) => Array.from(place.querySelectorAll(selector)));
  /* Where a field is called "action" or "id", form.action and form.id are that field. */
  const own = (form, name) => Reflect.get(HTMLFormElement.prototype, name, form);

  /* The words beside a field, without those of a list or a button that stands in the same label. */
  const text = (node) => (node.nodeType === 3 ? node.nodeValue
    : /^(SELECT|TEXTAREA|BUTTON|SCRIPT|STYLE)$/.test(node.tagName) ? "" : Array.from(node.childNodes, text).join(""));
  const labelOf = (el) => {
    const named = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && el.getRootNode().getElementById(id)).filter(Boolean);
    return (el.getAttribute("aria-label") || (named.length ? named : Array.from(el.labels || [])).map(text).join(" ")).replace(/\s+/g, " ").trim().slice(0, 80);
  };
  /* Two web components of one kind hold the same markup, and no selector reaches into one of them alone. */
  const wayTo = (el) => {
    const selector = selectorOf(el, places);
    return selector ? { selector } : { selector, note: "No selector leads to it alone. Take its ref from safari_snapshot." };
  };
  const tell = (el) => {
    const label = labelOf(el);
    return {
      tag: el.tagName, type: el.type, name: el.name, id: el.id, ...(label && { label }), placeholder: el.placeholder || "", required: el.required,
      value: el.value && isSensitiveField(el.type, el.getAttribute("autocomplete")) ? maskValue(el.value) : el.value.slice(0, 50),
      ...(/^(checkbox|radio)$/.test(el.type) && { checked: el.checked }), ...(el.matches(":disabled") && { disabled: true }), ...wayTo(el),
    };
  };

  const loose = { fields: [], buttons: [] };
  const parts = new Map(all("form").map((form) => [form, { fields: [], buttons: [] }]));
  const partOf = (el) => parts.get(formOf(el)) || loose;
  for (const el of all("input,textarea,select")) if (!/^(submit|image|button|reset)$/.test(el.type)) partOf(el).fields.push(el);
  const buttons = all('button,input,[type="submit"]').filter(isSubmit);
  /* The button inside a component that calls itself one is that component. */
  for (const el of buttons) if (!buttons.includes(el.getRootNode().host)) partOf(el).buttons.push(el);

  /* What a person fills in comes first: of a long form only the beginning is told. */
  const told = (fields) => ({ fieldCount: fields.length, fields: [false, true].flatMap((hidden) => fields.filter((el) => (el.type === "hidden") === hidden)).slice(0, 30).map(tell) });
  const forms = Array.from(parts, ([form, part]) => ({
    action: own(form, "action"), method: own(form, "method"), id: own(form, "id"), ...told(part.fields),
    hasSubmit: part.buttons.length > 0, submit: part.buttons.slice(0, 5).map((el) => ({ text: buttonWords(el), ...wayTo(el) })),
  }));
  if (loose.fields.length) forms.push({ action: "(no form tag)", method: "", ...told(loose.fields) });
  return forms.map((form, index) => ({ index, ...form }));
}

export const PAGE_FORMS_JS = PAGE_FIND_JS + forPage(isSensitiveField, `const maskValue = ${maskValue};`, listForms);
