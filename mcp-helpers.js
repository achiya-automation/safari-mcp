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
  // React-Select v5 / Radix-style controlled-select bypass: walks fiber up from the
  // target element to find a Select component (props.options + props.onChange), then
  // invokes onChange directly with the matching option. Avoids menu UI entirely —
  // critical for Cloudflare custom-token forms where the dropdown indicator stops
  // responding to dispatched clicks after a few rows.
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
          var p = fiber.memoizedProps || fiber.pendingProps || (fiber.stateNode && fiber.stateNode.props);
          if (p && Array.isArray(p.options) && typeof p.onChange === 'function') {
            return { props: p, fiber: fiber };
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
    return flat;
  };
  window.mcpReactSelectSet = function(el, optionLabel) {
    var found = window.mcpReactSelectFindInstance(el);
    if (!found) return JSON.stringify({ ok: false, error: 'no react-select Select component found in fiber tree' });
    var p = found.props;
    var flat = window.mcpReactSelectFlatten(p.options);
    if (!flat.length) return JSON.stringify({ ok: false, error: 'Select component has no options (try opening the menu first to populate)' });
    var needle = String(optionLabel);
    var target = null;
    for (var i = 0; i < flat.length; i++) {
      if (flat[i] && (flat[i].label === needle || flat[i].value === needle)) { target = flat[i]; break; }
    }
    if (!target) {
      var lcNeedle = needle.toLowerCase();
      for (var k = 0; k < flat.length; k++) {
        var lab = String(flat[k] && (flat[k].label !== undefined ? flat[k].label : flat[k].value) || '').toLowerCase();
        if (lab === lcNeedle) { target = flat[k]; break; }
      }
    }
    if (!target) {
      return JSON.stringify({
        ok: false,
        error: 'option not found',
        searched: needle,
        total: flat.length,
        available: flat.slice(0, 30).map(function(o) { return o && (o.label !== undefined ? o.label : o.value); })
      });
    }
    var action = { action: 'select-option', option: target, name: p.name };
    try {
      p.onChange(target, action);
      return JSON.stringify({ ok: true, selected: target.label !== undefined ? target.label : target.value });
    } catch (e) {
      return JSON.stringify({ ok: false, error: 'onChange threw: ' + e.message });
    }
  };
  window.mcpReactSelectListOptions = function(el) {
    var found = window.mcpReactSelectFindInstance(el);
    if (!found) return JSON.stringify({ ok: false, error: 'no react-select Select component found' });
    var flat = window.mcpReactSelectFlatten(found.props.options);
    return JSON.stringify({
      ok: true,
      total: flat.length,
      options: flat.map(function(o) { return { label: o && o.label, value: o && o.value }; })
    });
  };
}
