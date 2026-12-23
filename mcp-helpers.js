// MCP Click/Interaction Helpers — injected into every page
// This file is loaded by safari.js at startup, escaped, and injected via AppleScript `do JavaScript`.
// It is also used by the extension's execInTab for the AppleScript fallback path.
// IMPORTANT: Keep compatible with all browsers — no ES6+ modules, use var where possible.

if (window.__mcpVersion !== 10) {
  window.__mcpVersion = 10;
  window.__mcpCachedRoots = null;
  window.__mcpRootsDirty = true;
  if (!window.__mcpRootsObserver) {
    window.__mcpRootsObserver = new MutationObserver(function() { window.__mcpRootsDirty = true; });
    window.__mcpRootsObserver.observe(document.documentElement, { childList: true, subtree: true });
  }
  window.mcpCollectRoots = function() {
    if (!window.__mcpRootsDirty && window.__mcpCachedRoots) return window.__mcpCachedRoots;
    var roots = [];
    // Closed roots come from the getter the extension's content.js installs at
    // document_start; without it a ref inside one is not found.
    var getShadowRoot = window.__mcpGetShadowRoot || function(el) { return el.shadowRoot; };
    function collect(root) {
      roots.push(root);
      var all = root.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var shadow = getShadowRoot(all[i]);
        if (shadow) collect(shadow);
      }
    }
    collect(document);
    var iframes = document.querySelectorAll('iframe');
    for (var i = 0; i < iframes.length; i++) {
      try { var doc = iframes[i].contentDocument; if (doc) collect(doc); } catch (e) {}
    }
    window.__mcpCachedRoots = roots;
    window.__mcpRootsDirty = false;
    return roots;
  };
  window.mcpQuerySelectorDeep = function(selector) {
    try {
      var direct = document.querySelector(selector);
      if (direct) return direct;
    } catch (e) { return null; }
    var roots = window.mcpCollectRoots();
    for (var i = 1; i < roots.length; i++) {
      try {
        var found = roots[i].querySelector(selector);
        if (found) return found;
      } catch (e) {}
    }
    var iframes = document.querySelectorAll('iframe');
    for (var i = 0; i < iframes.length; i++) {
      try {
        var doc = iframes[i].contentDocument;
        if (doc) { var found = doc.querySelector(selector); if (found) return found; }
      } catch (e) {}
    }
    return null;
  };
  window.mcpElementFromPoint = function(x, y) {
    var el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) {
      try {
        if (typeof el.shadowRoot.elementFromPoint !== 'function') break;
        var inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      } catch (e) { break; }
    }
    return el;
  };
  window.mcpIsVisible = function(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    var cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  window.mcpIsActionable = function(el) {
    if (!window.mcpIsVisible(el)) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (el.matches && el.matches('input[type="hidden"]')) return false;
    var cs = window.getComputedStyle(el);
    if (cs && cs.pointerEvents === 'none') return false;
    return true;
  };
  window.mcpPickActionable = function(el) {
    var node = el && el.nodeType === 1 ? el : (el && el.parentElement) || null;
    while (node) {
      if (window.mcpIsActionable(node) && node.matches && node.matches('a[href],button,input:not([type="hidden"]),textarea,select,summary,label,option,[role],[onclick],[tabindex],[contenteditable=""],[contenteditable="true"]')) return node;
      node = node.parentElement;
    }
    return el && el.nodeType === 1 ? el : null;
  };
  window.mcpNormalizeText = function(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  };
  window.mcpResolveTarget = function(el) {
    var base = window.mcpPickActionable(el) || el;
    if (!base) return null;
    // A form control stays the target. A consent checkbox's label often wraps a policy link,
    // and the probe points below can land on that link (or on the label around a hidden
    // input), so the click would follow the link instead of toggling the box.
    var baseIsControl = !!(base.matches && base.matches('input:not([type="hidden"]),select,textarea,label'));
    var stealsControl = function(cand) {
      if (!baseIsControl || cand === base) return false;
      return cand.contains(base) || !!(cand.matches && cand.matches('a[href],button,input,select,textarea'));
    };
    try { base.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = base.getBoundingClientRect();
    var dx = Math.min(12, Math.max(4, r.width / 4));
    var dy = Math.min(12, Math.max(4, r.height / 4));
    var pts = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + dx, r.top + r.height / 2],
      [r.right - dx, r.top + r.height / 2],
      [r.left + r.width / 2, r.top + dy],
      [r.left + r.width / 2, r.bottom - dy]
    ];
    for (var i = 0; i < pts.length; i++) {
      var x = pts[i][0], y = pts[i][1];
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      var hit = window.mcpElementFromPoint(x, y);
      if (!hit) continue;
      if (base === hit || base.contains(hit) || hit.contains(base)) {
        var picked = window.mcpPickActionable(hit) || hit;
        return stealsControl(picked) ? base : picked;
      }
      // Overlay pattern: transparent button/link overlays a text label (e.g. dropdown items).
      // If the hit is an interactive element sharing a nearby common ancestor, prefer it.
      var hitAction = window.mcpPickActionable(hit);
      if (hitAction && hitAction !== base && !stealsControl(hitAction) && hitAction.matches && hitAction.matches('button,a[href],[role="button"],[role="option"],[role="menuitem"]')) {
        var p = base.parentElement;
        for (var k = 0; k < 4 && p; k++) {
          if (p.contains(hitAction)) return hitAction;
          p = p.parentElement;
        }
      }
    }
    return base;
  };
  window.mcpClick = function(el) {
    var target = window.mcpResolveTarget(el);
    if (!window.mcpIsActionable(target)) return false;
    var r = target.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var beforeUrl = location.href;
    var anchor = target.closest ? target.closest('a[href]') : null;
    var href = anchor && typeof anchor.href === 'string' && !/^javascript:/i.test(anchor.href) ? anchor.href : '';
    // Dispatch from the LEAF under the click point, not from the actionable ancestor.
    // A real click's `event.target` is the topmost node at that pixel — the inner label —
    // while `currentTarget` is the <a>/<button>. Handlers that gate on e.target (Facebook's
    // rel="dialog" links, most SPA routers) see a target they never expected when the event
    // is fired straight at the <a>, bail out, and the click silently degrades into a plain
    // navigation. Firing from the leaf reproduces the real bubble path exactly.
    var from = window.mcpElementFromPoint(x, y);
    if (!from || !(target === from || target.contains(from))) from = target;
    // A leaf inside a link nested in the target (the policy link in a checkbox's label)
    // would carry the click into that link.
    var leafLink = from.closest ? from.closest('a[href]') : null;
    if (leafLink && leafLink !== target && target.contains(leafLink)) from = target;
    var s = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, detail: 1 };
    var p = { ...s, pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: 0.5 };
    from.dispatchEvent(new PointerEvent('pointerover', { ...p, buttons: 0 }));
    from.dispatchEvent(new MouseEvent('mouseover', { ...s, buttons: 0 }));
    from.dispatchEvent(new PointerEvent('pointerenter', { ...p, buttons: 0 }));
    from.dispatchEvent(new MouseEvent('mouseenter', { ...s, buttons: 0 }));
    from.dispatchEvent(new PointerEvent('pointermove', { ...p, buttons: 0 }));
    from.dispatchEvent(new MouseEvent('mousemove', { ...s, buttons: 0 }));
    from.dispatchEvent(new PointerEvent('pointerdown', { ...p, buttons: 1 }));
    from.dispatchEvent(new MouseEvent('mousedown', { ...s, buttons: 1 }));
    // Focus the actionable element, not the leaf — a <span> inside a button isn't focusable.
    if (target.focus) { try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (_) {} } }
    from.dispatchEvent(new PointerEvent('pointerup', { ...p, buttons: 0, pressure: 0 }));
    from.dispatchEvent(new MouseEvent('mouseup', { ...s, buttons: 0 }));
    // Exactly one click (#208), and nothing by hand after it. A dispatched click runs the element's
    // own activation behaviour, as a real click does: it follows a link, toggles a checkbox with one
    // `input` and one `change`, and submits the form of a submit button; preventDefault cancels all
    // of it. A `.click()` before it ran every handler twice, and a form that was submitted here as
    // well went out twice when it stood in a shadow root, which keeps its submit event to itself, or
    // when its button switched itself off in its own click, which sends nothing on purpose.
    var notPrevented = from.dispatchEvent(new MouseEvent('click', { ...s, buttons: 0 }));
    // Safari follows a link by itself. Sent to its address as well, the tab asked the site twice, and a link
    // that works once (to sign in, to confirm an address) was used up by the first of the two. Only a link that
    // opens another tab is followed here, in this one: Safari opens none without a person's hand. Not if a
    // handler called preventDefault: it owns the click, it just opened a dialog or pushed a route.
    if (href && notPrevented && location.href === beforeUrl && window.mcpOpensTab(anchor)) {
      location.href = href;
    }
    return true;
  };
  // Whether a link opens its page in another tab: _blank, or a name that no frame of this page has.
  window.mcpOpensTab = function(link) {
    var base = document.querySelector('base[target]');
    var name = link.getAttribute('target') || (base && base.getAttribute('target')) || '';
    if (!name || /^_(?:self|top|parent)$/i.test(name)) return false;
    try { return /^_blank$/i.test(name) || !window.frames[name]; } catch (e) { return false; }
  };
  // By its mark alone, which the page's book of refs has set right before this runs (_askingForRefs
  // in safari.js; snapshot-refs.js says why). An element that looks like the one that is gone, by its id,
  // its words or its place, can be another one: the next "Delete" on the page.
  window.mcpFindRef = function(ref) {
    return window.mcpQuerySelectorDeep('[data-mcp-ref="' + ref + '"]');
  };
  window.mcpFindText = function(text, exact) {
    var needle = window.mcpNormalizeText(text);
    var best = null, bestScore = Infinity;
    function consider(node) {
      var target = window.mcpPickActionable(node) || node;
      if (!window.mcpIsVisible(target)) return;
      var r = target.getBoundingClientRect();
      var area = r.width * r.height;
      var interactive = target.matches && target.matches('a[href],button,input:not([type="hidden"]),textarea,select,summary,label,[role=button],[role=link],[role=tab],[onclick],[tabindex]');
      var score = area + (interactive ? 0 : 1000000);
      if (score < bestScore) { best = target; bestScore = score; }
    }
    var roots = window.mcpCollectRoots();
    for (var i = 0; i < roots.length; i++) {
      var attrEls = roots[i].querySelectorAll('[aria-label],[placeholder],[title],[data-testid],[alt]');
      for (var j = 0; j < attrEls.length; j++) {
        var a = attrEls[j];
        var vals = [a.getAttribute('aria-label'), a.getAttribute('placeholder'), a.getAttribute('title'), a.getAttribute('data-testid'), a.getAttribute('alt')];
        for (var k = 0; k < vals.length; k++) {
          var val = vals[k];
          if (!val) continue;
          var normalized = window.mcpNormalizeText(val);
          if (exact ? normalized === needle : normalized.includes(needle)) { consider(a); break; }
        }
      }
      var tw = document.createTreeWalker(roots[i], NodeFilter.SHOW_TEXT, null);
      while (tw.nextNode()) {
        var n = tw.currentNode;
        var t = window.mcpNormalizeText(n.textContent);
        if (!t) continue;
        if (exact ? (t !== needle) : !t.includes(needle)) continue;
        if (n.parentElement) consider(n.parentElement);
      }
    }
    if (!best) {
      var allEls = document.querySelectorAll('*');
      for (var i = 0; i < allEls.length; i++) {
        var el = allEls[i];
        var it = window.mcpNormalizeText(el.innerText);
        if (!it) continue;
        if (exact ? (it !== needle) : !it.includes(needle)) continue;
        consider(el);
      }
    }
    return best;
  };
  // react-select v5: walks the fibers up from an element to the list's component and hands the choice to its
  // `onChange`, as a click on the option does, without the menu. Critical for Cloudflare custom-token forms,
  // where the arrow stops responding to dispatched clicks after a few rows.
  window.mcpReactSelectFindInstance = function(el) {
    if (!el) return null;
    var node = el;
    for (var d = 0; d < 25 && node; d++) {
      var keys = Object.keys(node);
      var fk;
      for (var ki = 0; ki < keys.length; ki++) {
        if (keys[ki].indexOf('__reactFiber$') === 0 || keys[ki].indexOf('__reactInternalInstance$') === 0) { fk = keys[ki]; break; }
      }
      if (fk) {
        var fiber = node[fk], hops = 0;
        while (fiber && hops < 60) {
          // The list is a class and has its props of now. A fiber can be one drawing old, and a choice
          // that is added to what a list held then would drop the one made in between.
          var list = fiber.stateNode && typeof fiber.stateNode.setState === 'function' && fiber.stateNode.props;
          var p = list || fiber.memoizedProps || fiber.pendingProps;
          // The parts of a list have `options` too, and the `onChange` of its input is about typing. They
          // carry the list's props as `selectProps`: the list itself is further up.
          if (p && !p.selectProps && Array.isArray(p.options) && typeof p.onChange === 'function') {
            return { props: p, fiber: fiber, isList: Boolean(list) };
          }
          fiber = fiber.return;
          hops++;
        }
      }
      node = node.parentElement;
    }
    return null;
  };
  window.mcpReactSelectFlatten = function(options) {
    var flat = [];
    for (var i = 0; i < options.length; i++) {
      var o = options[i];
      if (o && Array.isArray(o.options)) {
        for (var j = 0; j < o.options.length; j++) flat.push(o.options[j]);
      } else if (o) {
        flat.push(o);
      }
    }
    return flat.filter(Boolean);
  };
  // What a list says of its options. A page can name, compare and switch them off by rules of its own.
  window.mcpReactSelectRead = function(p) {
    function ask(rule, args, otherwise) {
      var said;
      try { if (typeof p[rule] === 'function') said = p[rule].apply(p, args); } catch (e) {}
      return said === undefined ? otherwise : said;
    }
    // A label can be a piece of the page, such as a flag and a name, in place of words.
    function words(label) {
      if (Array.isArray(label)) return label.map(words).join('');
      if (label && typeof label === 'object') return label.props ? words(label.props.children) : '';
      return label === undefined || label === null || typeof label === 'boolean' ? '' : String(label);
    }
    var read = {
      options: window.mcpReactSelectFlatten(p.options),
      chosen: [].concat(p.value === undefined ? [] : p.value).filter(Boolean),
      label: function(o) { return words(ask('getOptionLabel', [o], typeof o === 'object' ? o.label : o)) || words(read.value(o)); },
      value: function(o) { return ask('getOptionValue', [o], typeof o === 'object' ? o.value : o); },
      isOff: function(o) { return Boolean(ask('isOptionDisabled', [o, read.chosen], o.isDisabled || o.disabled)); },
      isChosen: function(o) {
        var value = read.value(o);
        return read.chosen.indexOf(o) >= 0 || Boolean(ask('isOptionSelected', [o, read.chosen], value !== undefined &&
          read.chosen.some(function(held) { return read.value(held) === value; })));
      },
      // By its label, else its value, else its label in any case and spacing.
      named: function(name) {
        var loose = window.mcpNormalizeText(name).toLowerCase();
        var ways = [
          function(o) { return read.label(o) === name; },
          function(o) { var value = read.value(o); return typeof value !== 'object' && String(value) === name; },
          function(o) { return window.mcpNormalizeText(read.label(o)).toLowerCase() === loose; }
        ];
        for (var i = 0; i < ways.length; i++) {
          var those = read.options.filter(ways[i]);
          if (those.length) return those;
        }
        return [];
      }
    };
    return read;
  };
  window.mcpReactSelectSet = function(el, optionLabel) {
    function nothing(error, more) { return JSON.stringify(Object.assign({ ok: false, error: error }, more)); }
    var found = window.mcpReactSelectFindInstance(el);
    if (!found) return nothing('No react-select list is around this element, so nothing was chosen. Name the input or the box of the list; for another kind of dropdown there are safari_select_option and safari_click.');
    var p = found.props, list = window.mcpReactSelectRead(p), needle = String(optionLabel);
    if (p.isDisabled || p.disabled) return nothing('This list is switched off, so nothing was chosen.');
    if (!list.options.length) return nothing('This list has no options yet, so nothing was chosen. Some lists fetch them when they are opened or typed into.');
    var those = list.named(needle);
    // In a list for several, a click on an option that is chosen takes it away again.
    var held = p.isMulti && those.filter(list.isChosen)[0];
    if (held) return JSON.stringify({ ok: true, selected: list.label(held), note: 'It was chosen already.' });
    var target = those.filter(function(o) { return !list.isOff(o); })[0];
    if (!target) {
      return nothing(those.length ? 'This option is switched off in the list now, so nothing was chosen.' : 'option not found', {
        searched: needle,
        total: list.options.length,
        available: list.options.filter(function(o) { return !list.isOff(o); }).slice(0, 30).map(list.label)
      });
    }
    var label = list.label(target), choice = target;
    if (p.isMulti) {
      // Such a list is handed all that is to be chosen, so the choices that are there have to be known.
      if (!found.isList || list.chosen.some(function(o) { return typeof o !== typeof target; })) {
        return nothing('This list takes several choices, and which it holds already cannot be told from here, so nothing was chosen. Name the input of the list, or open the list and click the option.');
      }
      choice = list.chosen.concat([target]);
    }
    try {
      p.onChange(choice, { action: 'select-option', option: target, name: p.name });
      return JSON.stringify({ ok: true, selected: label });
    } catch (e) {
      return nothing('The page failed when it was handed the choice: ' + e.message);
    }
  };
  // Whether the list shows the option as chosen, and what it shows. Empty where it does not say.
  window.mcpReactSelectShows = function(el, optionLabel) {
    var found = window.mcpReactSelectFindInstance(el);
    if (!found || !found.isList) return '{}';
    var list = window.mcpReactSelectRead(found.props), chosen = list.chosen.map(list.label);
    return JSON.stringify({ chosen: chosen, several: Boolean(found.props.isMulti), it: chosen.indexOf(optionLabel) >= 0 || list.named(optionLabel).some(list.isChosen) });
  };
  window.mcpReactSelectListOptions = function(el) {
    var found = window.mcpReactSelectFindInstance(el);
    if (!found) return JSON.stringify({ ok: false, error: 'No react-select list is around this element. Name the input or the box of the list.' });
    var list = window.mcpReactSelectRead(found.props);
    return JSON.stringify({
      ok: true,
      disabled: Boolean(found.props.isDisabled || found.props.disabled) || undefined,
      total: list.options.length,
      options: list.options.map(function(o) {
        return { label: list.label(o), value: list.value(o), disabled: list.isOff(o) || undefined, chosen: list.isChosen(o) || undefined };
      })
    });
  };
}
