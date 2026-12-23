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
    var href = anchor && anchor.href && !anchor.href.startsWith('javascript:') ? anchor.href : '';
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
    // Exactly one click (#208). A dispatched click runs the element's own activation
    // behaviour, as a real click does: it follows a link, toggles a checkbox with one
    // `input` and one `change`, and submits the form of a submit button; preventDefault
    // cancels all of it. A `.click()` used to run before it, so every click handler ran
    // twice: a counter went up by two and a toggle switched on and straight back off.
    // Watch what the click itself did, so the fallbacks below never repeat it.
    var form = window.mcpSubmitsForm(target);
    var seen = window.mcpWatchActivation(target, form);
    var notPrevented;
    try {
      notPrevented = from.dispatchEvent(new MouseEvent('click', { ...s, buttons: 0 }));
    } finally {
      seen.stop();
    }
    // Navigate only if nothing claimed the click. A handler that called preventDefault owns
    // it — it just opened a dialog or pushed an SPA route, and forcing location.href here
    // would tear that down. (dispatchEvent returns false iff preventDefault was called.)
    if (href && notPrevented && location.href === beforeUrl) {
      location.href = href;
    }
    // Checkbox/radio sync for Vue v-model and Lit @change. The click above already fired
    // `input` and `change` once; these were added when the old sequence toggled the box
    // twice and left it unchanged. Fire them only if the click did not, so a change
    // handler never runs twice. Resetting React's _valueTracker lets a later submit see
    // the new value.
    if (target.tagName === 'INPUT' && (target.type === 'checkbox' || target.type === 'radio')) {
      try { if (target._valueTracker && typeof target._valueTracker.setValue === 'function') target._valueTracker.setValue(''); } catch (_e) {}
      if (notPrevented && !seen.change) {
        var toggleOpts = { bubbles: true, cancelable: true, composed: true };
        target.dispatchEvent(new Event('input', toggleOpts));
        target.dispatchEvent(new Event('change', toggleOpts));
      }
    }
    // (Navigation is handled above, gated on notPrevented. A second unconditional
    // `location.href = href` used to live here and fired even when a handler had called
    // preventDefault — tearing down the dialog/route it had just opened.)
    // Submit only if the click did not already (or validated the form and stopped), and
    // only if no handler cancelled it: a handler that called preventDefault owns it.
    if (form && notPrevented && !seen.submit) {
      var nativeSubmitter = (target.tagName === 'BUTTON' || target.tagName === 'INPUT') ? target : undefined;
      try { form.requestSubmit ? form.requestSubmit(nativeSubmitter) : form.submit(); } catch (e) {}
    }
    return true;
  };
  // The form a click on `el` submits, or null. `el.form` follows a form= attribute;
  // closest('form') covers custom elements that act as submit buttons.
  window.mcpSubmitsForm = function(el) {
    if (!el || el.disabled) return null;
    if ((el.tagName === 'BUTTON' || el.tagName === 'INPUT') && (el.type === 'submit' || el.type === 'image')) return el.form || null;
    if (el.type === 'submit' && el.closest) return el.closest('form');
    return null;
  };
  // Records, while a click is dispatched, whether it submitted `form` (or ran its
  // validation, which stops a submit with an `invalid` event) and whether `target` fired
  // `change`. Capture listeners on window see these first, non-bubbling `invalid` included.
  window.mcpWatchActivation = function(target, form) {
    var seen = { submit: false, change: false };
    var onSubmit = function(e) { if (form && e.target === form) seen.submit = true; };
    var onInvalid = function(e) { if (form && e.target && (e.target.form === form || form.contains(e.target))) seen.submit = true; };
    var onChange = function(e) { if (e.target === target) seen.change = true; };
    window.addEventListener('submit', onSubmit, true);
    window.addEventListener('invalid', onInvalid, true);
    window.addEventListener('change', onChange, true);
    seen.stop = function() {
      window.removeEventListener('submit', onSubmit, true);
      window.removeEventListener('invalid', onInvalid, true);
      window.removeEventListener('change', onChange, true);
    };
    return seen;
  };
  window.mcpReactClick = function(el) {
    var startNode = window.mcpResolveTarget(el) || el;
    if (!startNode) return false;
    // React 18-compatible SyntheticEvent — includes isDefaultPrevented/isPropagationStopped
    // methods that React internally checks. Without them, some portal-rendered components
    // (HackerNoon modal Submit, Radix dropdowns) silently no-op.
    function makeSynth(targetNode, type) {
      var r = targetNode.getBoundingClientRect();
      var native = type === 'click' || type === 'mousedown' || type === 'mouseup' || type === 'mousemove'
        ? new MouseEvent(type, { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
        : type === 'pointerdown' || type === 'pointerup'
        ? new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse' })
        : new Event(type || 'click', { bubbles: true, cancelable: true });
      var defaultPrevented = false, propagationStopped = false;
      return {
        type: type || 'click', target: targetNode, currentTarget: targetNode,
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
        pageX: r.left + r.width / 2 + window.scrollX, pageY: r.top + r.height / 2 + window.scrollY,
        screenX: r.left + r.width / 2, screenY: r.top + r.height / 2,
        button: 0, buttons: 0, detail: 1,
        altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
        preventDefault: function() { defaultPrevented = true; if (native.preventDefault) native.preventDefault(); },
        stopPropagation: function() { propagationStopped = true; if (native.stopPropagation) native.stopPropagation(); },
        stopImmediatePropagation: function() { propagationStopped = true; },
        isDefaultPrevented: function() { return defaultPrevented; },
        isPropagationStopped: function() { return propagationStopped; },
        defaultPrevented: false, cancelBubble: false,
        nativeEvent: native, persist: function() {},
        bubbles: true, cancelable: true, eventPhase: 2, isTrusted: false,
        timeStamp: Date.now(), composed: true, view: window
      };
    }
    // For React radio/checkbox inputs, onChange is the primary handler (not onClick)
    var isToggle = startNode.tagName === 'INPUT' && (startNode.type === 'radio' || startNode.type === 'checkbox');
    function tryOnChange(propsObj, targetNode) {
      if (!isToggle || !propsObj.onChange) return false;
      var newChecked = startNode.type === 'radio' ? true : !startNode.checked;
      var ev = makeSynth(targetNode, 'change');
      ev.target = { value: startNode.value, checked: newChecked, type: startNode.type, name: startNode.name, id: startNode.id, tagName: 'INPUT' };
      propsObj.onClick && propsObj.onClick(ev);
      propsObj.onChange(ev);
      return true;
    }
    // Try a single React props bag: returns true if ANY handler fired.
    // Order matters — onPointerDown/onMouseDown sometimes opens modals, then onClick commits.
    function tryProps(propsObj, targetNode) {
      if (!propsObj) return false;
      if (tryOnChange(propsObj, targetNode)) return true;
      var fired = false;
      if (typeof propsObj.onPointerDown === 'function') { try { propsObj.onPointerDown(makeSynth(targetNode, 'pointerdown')); fired = true; } catch (_e) {} }
      if (typeof propsObj.onMouseDown === 'function') { try { propsObj.onMouseDown(makeSynth(targetNode, 'mousedown')); fired = true; } catch (_e) {} }
      if (typeof propsObj.onMouseUp === 'function') { try { propsObj.onMouseUp(makeSynth(targetNode, 'mouseup')); fired = true; } catch (_e) {} }
      if (typeof propsObj.onPointerUp === 'function') { try { propsObj.onPointerUp(makeSynth(targetNode, 'pointerup')); fired = true; } catch (_e) {} }
      if (typeof propsObj.onClick === 'function') { try { propsObj.onClick(makeSynth(targetNode, 'click')); fired = true; } catch (_e) {} }
      return fired;
    }
    var node = startNode;
    for (var depth = 0; depth < 15 && node; depth++) {
      var pk = Object.keys(node).find(function(k) { return k.startsWith('__reactProps$'); });
      if (pk && node[pk] && tryProps(node[pk], node)) return true;
      var fk = Object.keys(node).find(function(k) { return k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'); });
      if (fk) {
        // Walk fiber chain UP via .return (covers portals — Fiber tree is logical, not DOM-shaped).
        var f = node[fk], hops = 0;
        while (f && hops < 30) {
          if (tryProps(f.memoizedProps, node)) return true;
          // Components written as forwardRef put the click handler on stateNode.props
          if (f.stateNode && f.stateNode.props && tryProps(f.stateNode.props, node)) return true;
          f = f.return; hops++;
        }
      }
      node = node.parentElement;
    }
    return false;
  };
  window.mcpClickWithReact = function(el) {
    var target = window.mcpResolveTarget(el) || el;
    var reactFired = false;
    try { reactFired = window.mcpReactClick(target); } catch (e) {}
    var anchor = target && target.closest ? target.closest('a[href]') : null;
    if (!reactFired || anchor) window.mcpClick(target);
    return target;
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
