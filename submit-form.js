// Which button sends the fields that safari_fill_and_submit has filled, when the call does not name one.
//
// The first submit button of a page is often the search box in its header. So the field that was filled last is asked, as
// a press of Enter in it asks: its form's first submit button, or the form itself where it has one text field and no
// button. Fields that no form holds are sent by the nearest button, if there is exactly one that could mean it. Where two
// could, nothing is pressed and the reply names them: the wrong one may cancel, delete or pay.
//
// It runs in the page, as one line, so it has no comment that ends with its line.
/* global window, document, getComputedStyle, Node -- the page's own. */
export function submitFields(selectors, named) {
  const roots = window.mcpCollectRoots ? window.mcpCollectRoots() : [];
  const find = (selector) => {
    let el = document.querySelector(selector);
    for (let i = 0; i < roots.length && !el; i++) {
      try { el = roots[i].querySelector(selector); } catch { continue; }
    }
    return el;
  };
  const submits = (el) => (/^(BUTTON|INPUT)$/.test(el.tagName) ? /^(submit|image)$/.test(el.type) : el.getAttribute("type") === "submit");
  const words = (el) => String(el.ariaLabel || (el.tagName === "INPUT" ? el.value || el.alt : el.textContent) || el.title || "")
    .replace(/\s+/g, " ").trim().slice(0, 50);
  const told = (el) => `${el.tagName} "${words(el)}"`;
  const no = (why) => JSON.stringify({ no: why });
  const press = (el, form) => {
    if (el && (el.matches(":disabled") || el.disabled === true || el.getAttribute("aria-disabled") === "true")) {
      return JSON.stringify({ no: `${told(el)} is disabled`, off: true });
    }
    const clicked = el ? told(el) : "no button: the form has none, so it was submitted as Enter would";
    /* The browser holds a form back while a field of it is not valid, and says so only to the eye. */
    let field = null;
    let went = false;
    const heard = (event) => { if (event.type === "submit") went = true; else field = field || event.target; };
    const root = form && form.getRootNode();
    for (const type of root ? ["invalid", "submit"] : []) root.addEventListener(type, heard, true);
    if (el) el.click(); else form.requestSubmit();
    for (const type of root ? ["invalid", "submit"] : []) root.removeEventListener(type, heard, true);
    return JSON.stringify({ clicked, ...(field && !went ? { held: `${field.name || field.id || field.type} (${field.validationMessage})` } : {}) });
  };

  if (named) {
    const el = find(named);
    return el ? press(el, el.form && submits(el) ? el.form : null) : no(`nothing on the page matches the submitSelector ${named}`);
  }
  const fields = selectors.map(find).filter(Boolean);
  const last = fields[fields.length - 1];
  if (!last) return no(selectors.length ? "the filled fields are gone. The page may have moved on by itself: look at it first" : "no field was given");

  /* Out of a web component too: its fields are sent by the form around it. */
  const around = (node) => node.parentNode || node.host || null;
  const up = (el) => el.parentElement || el.getRootNode().host || null;
  const formOf = (el) => {
    for (let at = el; at; at = up(at)) {
      if (at.tagName === "FORM") return at;
      if (at.form && at.form.tagName === "FORM") return at.form;
    }
    return null;
  };
  const shown = (el) => {
    for (let at = el; at; at = up(at)) if (getComputedStyle(at).display === "none") return false;
    return getComputedStyle(el).visibility !== "hidden";
  };
  /* What could send the fields: every button on show but those that open, switch, clear or leave something. */
  const mayMean = (scope) => {
    const group = Array.from(scope.querySelectorAll("*")).filter((el) =>
      (el.tagName === "BUTTON" || submits(el) || (el.tagName === "INPUT" && el.type === "button") ||
        el.getAttribute("role") === "button" || /-(button|btn)$/.test(el.localName)) &&
      !el.matches('[type="reset"],[aria-expanded],[aria-haspopup],[aria-pressed],[aria-checked],[aria-selected]') &&
      !/^((cancel|close|clear|reset(?!.*password)|back|previous|delete|remove|dismiss|skip|undo|show|hide|toggle|menu|help|forgot|lost|browse|attach|resend)\b|[x\u00D7\u2715\u2716]$)/i.test(words(el)) &&
      shown(el));
    /* A button in a wrapper that calls itself one is one button. */
    return group.filter((el) => !group.some((inner) => inner !== el && el.contains(inner)));
  };
  /* The words that stand on it. A picture is none, drawn or as a letter of an icon font, nor is what only a screen reader
     gets. Of the fonts only the first counts: "Segoe UI Symbol" stands at the end of many lists. */
  const written = (node) => {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1 || node.localName === "svg") return "";
    const { display, width, fontFamily } = getComputedStyle(node);
    return display === "none" || width === "1px" || /icon|symbol/i.test(fontFamily.split(",")[0]) ? "" : Array.from(node.childNodes, written).join("");
  };
  /* A button that shows no word may as well show the password, take a file or delete the line. Its name helps only in English. */
  const known = (el) => /^(submit|image)$/.test(el.getAttribute("type")) || /\p{L}/u.test(el.tagName === "INPUT" ? el.value : written(el)) ||
    [words(el), el.textContent.trim()].some((name) =>
      /^(send|submit|search|go|post|reply|comment|save|next|continue|done|enter|log ?in|sign ?(in|up))( (a |the )?(message|prompt|question|reply|comment|form|query|button|now))?$/i.test(name));
  const take = (el, where) => (known(el) ? press(el) : no(`${where}, and the one button near the fields is a picture whose name does not say that it sends them: ${told(el)}`));
  const list = (group) => group.slice(0, 6).map(told).join(", ") + (group.length > 6 ? ` and ${group.length - 6} more` : "");

  const form = formOf(last);
  if (form) {
    const own = Array.from(form.getRootNode().querySelectorAll('button,input,[type="submit"]')).find((el) => submits(el) && formOf(el) === form);
    if (own) return press(own, form);
    /* Enter sends a form without a button only from its one text field. */
    const typed = Array.from(form.elements).filter((el) => el.tagName === "INPUT" &&
      /^(text|search|tel|url|email|password|number|date|month|week|time|datetime-local)$/.test(el.type));
    const enter = typed.length === 1 && typed[0] === last;
    const others = mayMean(form);
    if (enter && !others.length) return press(null, form);
    if (!enter && others.length === 1) return take(others[0], "the form has no submit button");
    return no(`the form has no submit button${others.length ? `, and ${enter ? "Enter would send it as well as" : "it could be"} ${list(others)}` : ""}`);
  }

  /* No form: from the nearest element around all the fields up, and never out of a dialog or the page's main part. */
  const holds = (box, node) => { while (node && node !== box) node = around(node); return Boolean(node); };
  let scope = around(last);
  while (around(scope) && !fields.every((el) => holds(scope, el) || formOf(el))) scope = around(scope);
  for (; scope; scope = scope.matches?.('dialog,main,[role="dialog"],[role="alertdialog"],[role="main"]') ? null : around(scope)) {
    const near = mayMean(scope).filter((el) => !formOf(el));
    if (!near.length) continue;
    const sure = near.filter(submits);
    const one = near.length === 1 ? near[0] : sure.length === 1 && known(sure[0]) ? sure[0] : null;
    /* A button above the fields belongs to something else: the page's menu, its search. */
    let field = last;
    while (field.getRootNode() !== scope.getRootNode()) field = field.getRootNode().host;
    if (one && field.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING) return take(one, "the fields are in no form");
    return no(`the fields are in no form, and ${one ? "the only button near them stands above them" : "more than one button near them could send them"}: ${list(near)}`);
  }
  return no("the fields are in no form, and no button near them looks like the one that sends them");
}

export const PAGE_SUBMIT_JS = `var __mcpSubmitFields=${submitFields};`;
