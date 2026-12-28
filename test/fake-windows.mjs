/**
 * A Safari of windows and tabs, as the two parties that look for a tab in it see it. `apple(script)`
 * answers AppleScript: it lists the windows, selects tabs, and knows a window by one id. `ask(ms)`
 * answers the extension's get_tab_locus for `session`, the id of the session's tab: it knows each
 * tab by its own id, and a window by another id than AppleScript does.
 *
 * A script is answered only in the exact form native-window.js writes it, so a change to a script
 * reaches the tests instead of being answered the way the fake assumes. Everything the two were
 * asked is in `log`, in order. `after(what, action)` runs `action` once, right after the first step
 * whose log line matches `what`: the person at the Mac moves things while a call runs. A test that
 * runs more than this module answers the rest itself: `other(script)` for further scripts, and
 * `step(line, run)` for steps of its own. `inside` is a site that the person keeps agents out of and
 * that the session's page shows inside itself, as the extension says it, or null when nobody could ask.
 */
import { windowsScript } from "../src/native-window.js";

export const TAB = (id, url, title = url) => ({ id, url, title });

export function fakeWindows({ windows, session, front = windows[0].id, profile = "", extension = "on" }) {
  const app = {
    windows: windows.map((w) => ({ bounds: [0, 25, 1200, 825], ...w, tabs: [...(w.tabs || [])] })),
    front, session, extension, log: [], hooks: [],
  };
  const byId = (id) => {
    const w = app.windows.find((x) => x.id === Number(id));
    if (!w) throw new Error(`Safari got an error: Can’t get window 1 whose id = ${id}. Invalid index. (-1719)`);
    return w;
  };
  const selected = (w) => w.tabs[w.current - 1];
  const step = (line, run) => {
    app.log.push(line);
    try { return run(); } finally {
      const at = app.hooks.findIndex(([what]) => what.test(line));
      if (at >= 0) app.hooks.splice(at, 1)[0][1](app);
    }
  };
  app.step = step;
  app.after = (what, action) => { app.hooks.push([what, action]); return app; };
  app.selected = (id) => selected(byId(id));
  app.window = byId;
  app.shows = () => Object.fromEntries(app.windows.filter((w) => !w.unread).map((w) => [w.id, w.current]));

  function list(script, field, row, index) {
    if (script !== windowsScript({ index, profile, field, row })) throw new Error(`not the script of windowsScript():\n${script}`);
    return step(`list ${index}`, () => app.windows.map((w) => {
      if (w.unread) return `${w.id}${field}unread${row}`;
      const at = w.tabs[index - 1];
      const now = selected(w);
      return [w.id, !profile || w.profile === profile, w.tabs.length, w.current, w.bounds.join(","),
        at?.url ?? "", at?.title ?? "", now?.url ?? "", now?.title ?? ""].join(field) + row;
    }).join(""));
  }

  app.apple = async (script) => {
    let hit;
    const is = (re) => (hit = re.exec(script));
    if (app.deaf?.test(script)) throw new Error("AppleEvent timed out. (-1712)");
    if (is(/^tell application "Safari"\n {2}set mcpRows to ""\n/)) {
      return list(script, /& "([0-9a-f-]{36}f)unread"/.exec(script)?.[1], /& "([0-9a-f-]{36}r)"\n {2}end repeat/.exec(script)?.[1],
        Number(/URL of tab (\d+) of mcpWin/.exec(script)?.[1]));
    }
    if (is(/^tell application "Safari"\n {2}set w to \(first window whose id is (\d+)\)\n {2}if \(count of tabs of w\) is not (\d+) then return "changed"\n {2}if \(index of current tab of w\) is not (\d+) then return "changed"\n {2}set current tab of w to tab (\d+) of w\n {2}return "shown"\nend tell$/)) {
      const [, id, count, current, index] = hit.map(Number);
      return step(`select ${index} in ${id}`, () => {
        const w = byId(id);
        if (w.tabs.length !== count || w.current !== current) return "changed";
        w.current = index;
        return "shown";
      });
    }
    if (is(/^tell application "Safari"\n {2}set w to \(first window whose id is (\d+)\)\n {2}set n to count of tabs of w\n {2}if n is not (\d+) then return n as text\n {2}if \(index of current tab of w\) is (\d+) then set current tab of w to tab (\d+) of w\n {2}return "done"\nend tell$/)) {
      const [, id, count, ours, theirs] = hit.map(Number);
      return step(`give back ${theirs} in ${id}`, () => {
        const w = byId(id);
        if (w.tabs.length !== count) return String(w.tabs.length);
        if (w.current === ours) w.current = theirs;
        return "done";
      });
    }
    if (is(/^tell application "Safari" to return \(URL of tab (\d+) of \(first window whose id is (\d+)\)\) as text$/)) {
      const [, index, id] = hit.map(Number);
      return step(`address of ${index} in ${id}`, () => byId(id).tabs[index - 1].url);
    }
    if (is(/^tell application "Safari" to tell \(first window whose id is (\d+)\) to set current tab to tab (\d+)$/)) {
      const [, id, index] = hit.map(Number);
      return step(`give back ${index} in ${id}`, () => { byId(id).current = index; return ""; });
    }
    if (is(/^tell application "Safari"\n {2}set w to (front window|\(first window whose id is (\d+)\))\n {2}return \(\(id of w\) as text\) & ":" & \(\(index of current tab of w\) as text\) & ":" & \(\(count of tabs of w\) as text\)\nend tell$/)) {
      const id = hit[2] ? Number(hit[2]) : app.front;
      return step(hit[2] ? `check ${id}` : "check the front window", () => {
        const w = byId(id);
        if (w.unread) throw new Error("Safari got an error: Can’t get current tab of window 1. (-1728)");
        return `${w.id}:${w.current}:${w.tabs.length}`;
      });
    }
    if (app.other) return app.other(script);
    throw new Error(`the fake Safari does not answer this script:\n${script}`);
  };

  app.ask = async () => step("ask", () => {
    if (app.extension === "off") return null;
    if (app.extension === "old") throw new Error("Unknown command: get_tab_locus");
    if (app.extension instanceof Error) throw app.extension;
    const w = app.windows.find((x) => x.tabs.some((t) => t.id === app.session));
    if (!w) throw new Error("Tab safety: this receipt's tab is closed.");
    const index = w.tabs.findIndex((t) => t.id === app.session) + 1;
    const tab = w.tabs[index - 1];
    const active = w.current === index;
    const [x1, y1, x2, y2] = w.bounds;
    return {
      ...(app.inside === undefined ? {} : { inside: app.inside }),
      tabId: tab.id, windowId: 1000 + w.id, index, url: tab.url, title: tab.title, active,
      activeTabTitle: selected(w).title, windowTabCount: w.tabs.length,
      // A page in a background tab still reports the frame it had when it was last on show.
      screenGeom: active ? { sx: x1, sy: y1, ow: x2 - x1, oh: y2 - y1, iw: x2 - x1, ih: y2 - y1 - 90, dpr: 2 } : { sx: 5, sy: 5, ow: 5, oh: 5, iw: 5, ih: 5, dpr: 2 },
    };
  });
  return app;
}
