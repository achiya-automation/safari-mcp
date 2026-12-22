# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **You can stop the agents, and they stop.** The switch in the toolbar silenced the extension and told nobody: a call waited until its time ran out, failed, and the agent looked for another way into the browser. A pause, for 30 minutes, for one or two hours, or until you resume, is now a record on the Mac that every Safari MCP process reads before it does anything. What has started finishes and nothing new starts. Each call answers at once that you paused the agents and that nothing was done, and asks the agent not to try again and not to go another way. A script stops at the step where the pause began. The pause outlives a restart and ends by itself when its time is over, and the switch of an older extension now counts as one too. `test/control.test.mjs`, `test/control-server.test.mjs`.
- **An agent asks you for what only you can do.** An agent that met a sign-in page could only give up, or ask in a chat you may not be looking at. `safari_ask_person` shows one short sentence, such as "Sign in to LinkedIn", where you look: in the toolbar's popup, in the Mac app, and on the page itself, with a button to press when it is done. The call waits up to 50 seconds and can be made again to go on waiting. The question goes away when it is answered, when the page closes, when the agent goes on by itself, or after half an hour. `test/control.test.mjs`, `test/jobs.test.mjs`.
- **You see what every agent is doing.** One list for the popup and the Mac app names each page an agent has open by its site, what it is doing there, and what for, when the agent said so (`safari_new_tab` takes an optional `task`). It holds host names only: never an address, a title or a receipt. The requests are signed with a key that opens nothing else. `test/jobs.test.mjs`, `test/control-server.test.mjs`.
- **The Mac app tells you when it matters.** It is told when an agent needs you, when one has waited 20 seconds for Safari without an answer, and when a job you helped with is done; when you ask for it, also when any job of more than a minute is done. `SAFARI_MCP_NOTICES=off` turns this off. `test/notices.test.mjs`.
- **The page in front of you shows what the agent waits for.** An extension that draws the agent's pointer hears when a question starts and ends, and when you pause and resume. `SAFARI_MCP_POINTER=off` turns this off. `test/control.test.mjs`.
- **Pages nobody uses close by themselves.** A tab that an agent opened and forgot stayed open until its session ended. It now closes by its receipt two hours after the last call in it, not during a pause, and not while an agent waits for you there. `SAFARI_MCP_TAB_IDLE_MIN` sets another time, and 0 turns it off. `test/jobs.test.mjs`, `test/control-server.test.mjs`.
- **The same buttons in a terminal.** `npx safari-mcp status`, `pause`, `resume`, `close-tabs` and `show-tabs` print one plain line and end with a code a script can read. A pause needs no running Safari MCP. `test/control-client.test.mjs`.
- **A command wakes the extension at once.** Safari unloads an extension's background script about 30 seconds after its last event. A one-minute alarm used to bring it back, all day, in every profile, and a command that found it unloaded waited for the next alarm. Now the server wakes it when a command comes. In Safari 27.3 and later a hidden page of the extension holds one request open, and the answer to it is enough: no tab, no process, and no window name, so it also works on a locked screen. Otherwise, as with an extension from before this release, a small local page opens for a moment in the profile's window, behind the current tab and without taking the focus, and closes at the extension's first request. A Safari that is closed is opened in the background first. The same page tells the toolbar of every profile at once that you paused the agents, or that one needs you. `safari_doctor` says how the extension is woken and how long the last wake took. `SAFARI_MCP_WAKE` sets how far the server goes: `bell` (the default), `tab` for the local page only, `legacy` for the alarm alone. `test/wake.test.mjs`, `test/wake-page.test.mjs`, `test/wake-bridge.test.mjs`.
- **One look at a page is one call.** `safari_run_script` takes a `url`: it opens the address in a background tab of its own, waits until the page is there, runs the steps, and closes the tab, also after a failure. Opening, reading and closing used to be a call each. Every tool is a step, by its name and with its own parameters, and `read`, `see`, `shot`, `eval`, `go` and `wait` are short for the common ones. All steps are checked before the first one runs. The reply holds what the steps read, up to three pictures included, and a call that stops says which steps ran, which did not, and why. With `receipt` the steps run in a tab you already have, `keepOpen` leaves the new one open, and `{do:"help"}` describes any action to an agent that has only this tool loaded. A look does not count among the session's tabs, and at most three run at once. The first form of the tool, steps of `{action, args}`, answers as before. `test/run-script.test.mjs`, `test/batch.test.mjs`.
- **`safari_press_key` does what the key would have done.** A key event made by a script has no default action, so Enter submitted no form, Tab moved no focus and Backspace deleted nothing, while the reply said "Pressed" (and native keys are not an option on a locked screen). The extension now runs the default action of the key the page did not cancel, the way Safari does for a real key: Enter submits a form by HTML's implicit submission (it clicks the form's default button, does nothing when that button is disabled, and submits a form without one only when it has at most one field that blocks it), adds a line break in a textarea and activates a focused button or link; Space activates a focused button or checkbox when the key is released; Tab and Shift+Tab move focus through the tab order, also from inside a frame or a shadow root; the arrow keys move between the radio buttons of a group; Backspace, Delete and a printable key edit a text field and fire `input`, except in a read-only or disabled field or past its `maxlength`; the navigation keys scroll outside an editable element. As in a browser, a cancelled keydown sends no keypress, and a `div` acting as a button gets no click from Enter. A key the page cancels, or one held with a modifier, runs nothing, and the reply says what happened. `test/press-key-defaults.test.mjs`.
- **`safari_extract_links` goes through the extension and takes a receipt.** It ran only through AppleScript, read whichever tab the session had current, and needed Apple Events. It now asks the extension first, pinned to the receipt's tab, which also works on a locked screen and under a strict CSP; the reply keeps the same fields. `test/extract-links-extension.test.mjs`.
- **Sessions take turns in the line to Safari.** Every command reaches the extension through one line. It was first in, first out, so a session that had sent many commands held up everyone who came after it. The session that was served longest ago now goes first; inside one session the order stays as it was. The time a command may take now starts when the extension takes it, not when it was sent, so a wait in the line no longer uses it up. `test/lane.test.mjs`, `test/line.test.mjs`.
- **An extension that can work in several tabs gets up to three commands at once.** One slow page used to hold up every other tab. Commands of one tab still run in the order they were sent, and pictures are taken one at a time, because a picture shows whatever tab its window shows. A command that never ends keeps only its own tab, no session takes every place while another one is around, and close to `SAFARI_MCP_THERMAL_MAX` the commands go one by one. `SAFARI_MCP_LANES=1` turns this off, and an extension that does not say it can do this gets one command at a time, as before. `test/lane.test.mjs`, `test/line.test.mjs`.
- **`safari_doctor` says who waits for Safari.** One line tells how many calls are waiting, which command holds Safari and for how long, and, when nothing runs, how long ago the extension last asked for work. `test/lane.test.mjs`, `test/line.test.mjs`.
- **A profile session's screenshots work on a locked screen.** While the Mac is locked the page draws itself through the extension, in the very tab the receipt names, where it used to need AppleScript, which a profile refuses. The same drawing stands in when the extension cannot capture an unlocked tab. `test/locked-shot-extension.test.mjs`, `test/locked-shot-no-capture.test.mjs`.
- **The native tools work on a Mac without the hidden Safari setting.** `safari_native_click`, `safari_native_hover`, `safari_native_type` and `safari_native_keyboard` proved their tab with AppleScript's `do JavaScript`, which Safari allows only behind "Allow JavaScript from Apple Events", a developer setting that is off on every new Mac. There each of them failed with "Tab tracking lost". With the extension connected they read and prepare the page through it. The extension also says where the tab stands, and its window is the one where the place, the titles, the address and the size all agree; with two that agree, none is taken. Right before the event the tab is checked once more. An event that would reach another tab, or a key or text that would go to another window in front, is not sent, and the reply starts with "Nothing was clicked" (hovered, typed), then says why and what to do. An element that is not on the page is reported before any tab is switched, and the user's tab is given back after the event. A session without the extension works as before, with the setting on. `test/native-window.test.mjs`, `test/native-tools.test.mjs`.
- **`exact: true` on `safari_screenshot` and `safari_screenshot_element`.** It is for what a page cannot draw of itself (video, WebGL, frames of other sites): a tab behind another one is shown for a moment and captured. Without it that tab stays where it is (see Fixed). `test/screenshot-tab-guard.test.mjs`.

### Changed
- **Tool descriptions are shorter and say what is true.** They promised things the tools do not do: `safari_export_storage` offered to restore a signed-in session, but it cannot see the HttpOnly cookies such a session rests on; `safari_throttle_network` offered to slow a connection down, but it only delays the page's `fetch`; the recorded network requests hold no bodies. Each says now what it covers and what it leaves out. The advice to take a fresh snapshot before every click is gone too, since a ref holds until the next snapshot.

### Fixed
- **Nothing runs while nobody works.** A server nobody used asked Safari about its windows every 15 seconds, or measured WebKit's memory every 30 without a profile, and looked every 5 seconds whether the extension had gone silent. The first two now stop five minutes after the last tool call, and the third runs only for an extension that comes back by itself. The answers to the extension started `pgrep` and `ps` up to once a second, which stopped the whole server for about 50 ms each time; the running Safari is now recognised without a process. What is left in an unused server is the answer to the request the extension holds, once in 50 seconds. `test/wake-bridge.test.mjs`, `test/safari-session-hint.test.mjs`.
- **A command whose extension restarted in the middle of it is settled at once.** Safari can end the extension's background script at any time. The answer then never came: the call waited until its time ran out, and for as long the new script could not take over. With the hidden page above, the server notices after about 10 seconds and calls the extension. A command that changes nothing is then sent to the new script again, once. Any other ends with "The extension restarted in the middle of this command, so it may have run: look at the page before repeating it". When Safari itself was closed, the call says so. `test/worker-replaced.test.mjs`.
- **Without a profile, a call waits for the extension that is being woken.** A call that found the extension gone turned to AppleScript at once, which can do less and works in another tab. It now waits while a wake may still succeed, eight seconds at the most. When the extension was never here, or did not answer three wakes in a row, AppleScript gets the call at once, as before. `test/wake-bridge.test.mjs`, `test/page-route.test.mjs`.
- **A profile is proven on a locked screen too.** While the Mac is locked no window says which profile it belongs to, so an extension that had to prove its profile waited until somebody unlocked the Mac. The window that proved the profile before is now known by its id. `test/wake-bridge.test.mjs`.
- **A script that threw is an error, and `return` and `await` work at the top level.** `safari_evaluate`, `safari_eval_file` and the `evaluate` step of `safari_run_script` took a script with a top-level `return` or `await` for a syntax error, and handed back what a script threw as the text "Error: ..." marked as a success. The reply is now an error that says what was thrown and that the script ran up to there, or that nothing ran when Safari cannot read the script. A page text that starts with "Error:" stays a value, and a script that needs more than one run's 25 seconds is told how to get its result. `test/evaluate-answers.test.mjs`, `test/script-repair.test.mjs`.
- **In a named profile, scripts run on sites that refuse them.** Where a site's Content-Security-Policy refuses every script, github.com for one, `safari_evaluate` failed. The script now runs in the extension's own world beside the page, with the page's elements, cookies and storage but not its variables, and the reply says so once per site. `test/evaluate-answers.test.mjs`.
- **A tab that its page took to another site keeps its receipt.** A receipt is good for the site its tab showed when it was issued, so a redirect, a login page or a followed link ended it: the next call was refused with "receipt is not valid for this origin", and getting a new one took a step of `safari_run_script` and two or three more calls. The server renews it by itself now, and the receipt the agent holds keeps working. Reads, waits, closing, a navigation and the first command after opening an address go on where the tab is now, and the reply says so once. Any other action was meant for the page the agent last saw, so it is not repeated on another site: the error says that nothing ran and where the tab is. A call on a tab this server closed says when and why it was closed. `test/receipt-renewal.test.mjs`, `test/receipt-rotation-default-mode.test.mjs`.
- **A call that names its tab is never served in another one.** `safari_wait_for_new_tab`, `safari_resize`, `safari_emulate`, `safari_reset_emulation` and `safari_save_pdf` had no `receipt` parameter, so the server dropped a receipt without a word and used the session's current tab. They take one now, like every tool that works on a tab. A receipt that is not whole (cut short, or the `<receipt>` of an example) also meant "the current tab"; it is refused now, and nothing runs. The tools that find their tab through AppleScript, such as `safari_native_click`, say where a tab went and renew its receipt, where they used to say that the tab was lost. `test/registry.test.mjs`.
- **`safari_click_and_wait` says when what it waited for did not come.** At its deadline it answered `{title, url, clicked}`, the same as when the element was there. The reply now has an `error` that names what was missing and says that the click was done, and as a step of `safari_run_script` it stops the call, as a missing element to click does. `test/wait-outcome.test.mjs`.
- **`safari_wait_for_new_tab` says which tab opened.** The reply names the new tab's receipt. For a tab that a page opened, which the extension does not take over, it only said to use `safari_new_tab`; it now says which address opened, that the current tab is the same as before, and what to do for a window that has to talk to the page that opened it. `test/wait-outcome.test.mjs`.
- **A script that goes through AppleScript keeps its lines.** Without the extension a script went to the page on one line, where a `//` comment took the rest of it along and a missing semicolon broke it, and both came back as an empty value. `test/evaluate-wrapping.test.mjs`.
- **A screenshot on a locked screen no longer stalls the extension.** The extension captures a tab by selecting it and calling `captureVisibleTab`. For a tab Safari had not painted since the lock, that call never settled, and while it hung the extension answered no other call of that profile, on any tab: a screenshot of a background tab timed out after 30 s, and every call kept timing out for 3 more minutes, until the tab was closed. On a locked screen the capture is no longer sent. The page draws itself through the extension's evaluate, and a session without a profile falls back to AppleScript, which draws it too. The retry that sent the capture again after a failed AppleScript screenshot is skipped while the screen is locked. `test/locked-shot-no-capture.test.mjs`.
- **Locked-screen screenshots of heavy pages finish, and the page stays responsive.** Four things held them up. html2canvas copied and measured the whole page even for one screen: it now leaves out what lies more than 256px outside the drawn area. Its style copy read every property name through `CSSStyleDeclaration.item()`, which WebKit answers in time that grows with the list, so on a page with many CSS variables each element cost the square of their number (the copy of a GitHub page alone took 336 s): the copy now reads the standard names once per drawing. WebKit waited without limit for each image of the copy: an image still loading 3 s after the copy appeared is let go, and an image load gives up after 4 s instead of 15. And an image on the page's own site that redirects elsewhere (GitHub's README images go to raw.githubusercontent.com) loaded without CORS and made the canvas unreadable; reading it back then threw where nothing caught it, so the screenshot waited out its deadline. Every image is now fetched with CORS, and a canvas that still cannot be read back ends as an error. Measured in WebKit at 1280x800: Wikipedia's Safari article took 19-20 s for one screen, with the page not answering for up to 12 s, and now takes 6-8 s, with pauses of about 3 s; its full page went from 18.7 to 6.8 s. A GitHub repository page took 345 s for one screen and never finished as a full page; it now takes about 8 and 10 s. A one-screen shot matches the uncut drawing (at most 0.003% of its pixels differ). `test/dom-shot-cull.test.mjs`, `test/dom-shot-patch.test.mjs`, `test/locked-capture.test.mjs`.
- **`safari_snapshot` walks deep and long pages to the end and says when it stops.** Depth now counts only the elements written out, so GitHub's README and file list (some 30 bare `div`s deep) are no longer dropped. The element budget matches what the server can cut and filter (6,000 visited elements, 400,000 characters) instead of 800, so a long article is walked to its footer. A walk cut by a budget starts with a note. Images carry their alt text, images with nothing to say are left out, and a link to a place on the same page is written as its fragment. `test/snapshot-budgets.test.mjs`.
- **A call that gets no answer says whether anything ran.** It ended with "Extension timeout after 30000ms" or "refusing AppleScript fallback", so an agent repeated a click that had landed, or gave up on one that had never started. The error now says what happened, whether anything ran, and what to do next: nothing ran because another session's command holds Safari, nothing ran because Safari put the extension to sleep, or the page took the click and may have done it, so look before repeating it. Behind a command that has held Safari for 20 seconds a call is answered after 10, so the agent can do something else meanwhile. A second client, whose server works through the first one's, is told the same. Each failed command leaves one line in the log, with its name, its times and the reason, never an address, a title or a receipt. `test/lane.test.mjs`, `test/line.test.mjs`.
- **What may have run is not done a second time.** Without a named profile, an action whose page did not answer in time, or whose page was gone when the answer was due, was sent once more through AppleScript, so a button could be pressed twice. AppleScript now stands in only for what surely did not run and for what only reads. `test/line.test.mjs`.
- **A call waits for a sleeping extension until it is back, and for no longer than 50 seconds.** Safari puts the extension to sleep and may take a minute to wake it. In a named profile a new tab was told after 60 seconds that it had not come back, and one that found it back behind another command was answered after 111, long after the minute that many clients wait. A call now goes on the moment the extension is back, keeps its place in the line, and is told after 50 seconds at most that nothing ran. `test/line.test.mjs`.
- **An extension with nothing to do asks for work every 25 seconds, not every 5.** A new command is still handed over at once. One that the server can ring is answered every 5 seconds as before, because it stops asking by itself. `test/line.test.mjs`, `test/poll-wake.test.mjs`.
- **`safari_type_text` types into a field inside a frame.** With the focus in an iframe, the extension typed nothing (the page's focused element is the iframe itself) and still replied "Typed N chars". The text now goes to the frame that holds the focused field, cross-origin included, and the reply says so when no frame takes it. `test/type-text-frame-focus.test.mjs`.
- **`safari_fill` and `safari_replace_editor` finish a rich-editor paste on a locked screen.** Their fallback pressed Cmd+V, which a locked screen does not take, and left the text on the clipboard. It now selects the field's content and replaces it with the page's own `insertText` command, which goes through the editor's input pipeline (ProseMirror, Lexical, React), closes no dialog and leaves the clipboard alone. When the field ends up with something else, the reply says so without quoting the field, which may hold a password or a one-time code. `test/locked-editor-paste.test.mjs`, `test/sensitive-field-values.test.mjs`.
- **A profile proves itself when its window shows only Favorites.** A worker proves its profile by stamping a nonce on a web page of that profile. A window holding only the Favorites page left nothing to stamp, so the profile never verified and every named-profile tool failed. When a call needs the extension, the server now opens its own local page in that profile's window (and nowhere else) and closes it once a worker has verified. `test/wake-page.test.mjs`.
- **A profile's server takes only its own profile's window.** Window names were compared with "starts with", so the server of a profile named `Work` also took a window of `Work 2` for its own, both when it verified a worker and when it chose the window to act in, and commands could run signed in as the other profile's account. The name is now matched exactly (`Work — <tab title>`). Choosing the window no longer writes window names, which are page titles, to the log. `test/wake-page.test.mjs`, `test/injection-safety.test.mjs`.
- **A locked screen no longer makes a worker rule itself out.** While the Mac is locked, Safari reads a window's name back as just "Safari". The server passed that on as the window's profile, so the worker stored "Safari" as its identity and every server refused it until the extension was reloaded. The answer is now inconclusive and the worker tries again, and an identity stored that way is dropped. `test/profile-verdict-locked.test.mjs`.
- **A worker whose profile no running server wants stops knocking.** Each wake rescanned every bridge port, and Safari restarts a parked worker every minute, so every server saw three connection attempts a minute from each such worker, without end (ten such workers in an hour on 14.12.26). After two scans in a row where servers answered and none took its profile, the worker waits 1, 2, 4, then at most 5 minutes, and the wait survives a restart; pairing or switching the bridge on looks again at once. `test/orphan-backoff.test.mjs`.
- **A server restart no longer reads as a token mismatch.** Each worker's first request after the server restarts carries a nonce that the earlier process issued, so it is refused, and the worker takes a new challenge and signs again in the same second. The log named that refusal a token mismatch and advised pairing again or relaunching Safari. It now says the nonce is from before the restart, or expired; a wrong token is still named as before. `test/bridge-challenge.test.mjs`.
- **One `safari_click` or `safari_fill` acts once on a busy page too** ([#270](https://github.com/achiya-automation/safari-mcp/issues/270), reported and first fixed in [#271](https://github.com/achiya-automation/safari-mcp/pull/271) by [@talonwr](https://github.com/talonwr)). The extension waits 1.5 seconds for the page to answer and then has it do the same action through a fallback. While the page's main thread was busy the first request still waited in line, so when the page freed up both ran, and a "Buy" button was pressed twice. Each click and fill now carries an id that whichever path gets there first claims in the page, and the other leaves it alone. A page that answers late gives its own answer ("Clicked: ..."); when no answer comes, the reply starts with "Scheduled ... (unconfirmed)" and asks to check the page before repeating the action. `test/click-once-busy-page.test.mjs`.
- **One key, typed text or double click acts once on a busy page too.** `safari_press_key`, `safari_type_text`, `safari_double_click`, `safari_fill_form` and the other tools that act through an injected function sent it a second time when the page had not answered for 3 seconds, since some pages block the first way in. A page that was only busy still had the first one in line and ran both, so one Enter submitted a form twice; and when the page stayed busy, a session without a profile sent the action once more through AppleScript. The extension now finds out whether the page is busy or blocks injection before it sends anything again. When no answer comes, the action is not repeated: the error says that it may still run, and to check the page before repeating it. `test/injection-stall.test.mjs`, `test/csp-terminal-state.test.mjs`.
- **`safari_press_key` reaches widgets that read `keyCode`.** A key event made by a script reports `keyCode` 0, and many widgets compare nothing else. Enter in the address box of Google Cloud's access dialog (an Angular Material chip input) added no address, and the key's default action then submitted the form without it. Key events now carry the `keyCode` and `which` of the real key, and the character code on `keypress`, both through the extension and through AppleScript; a digit reports `Digit1` as its `code`, not `Key1`. `test/press-key-chip-input.test.mjs`.
- **A page the tab left stops rendering.** An automation tab keeps painting while it is hidden, through a 50 ms timer that stands in for the frames Safari withholds. Safari can keep a document alive after the tab navigated away or closed, and nothing stopped that timer: chatgpt.com documents left that way ran at full CPU for over an hour, filled the web process they shared with the live tab, and every later command in that tab stalled. The page now goes back to Safari's own frames when the tab leaves it, resumes if the tab comes back to it, and ignores an answer about who owns the tab that arrives in between. `test/keep-rendering.test.mjs`.
- **A page that hangs is named as one.** When a page answered no injection at all, the error said "MAIN world injection stalled", as if only that world were blocked. It now says that both worlds stalled and that the page is not answering. `test/injection-stall.test.mjs`.
- **In a named profile, a run_script `newTab` step keeps the session under the tab cap.** The step recorded the tab it opened but never closed the session's oldest one, as `safari_new_tab` does, so seven `newTab` steps left seven tabs where seven `safari_new_tab` calls leave six, and a caller that opens a tab per batch kept them all. At `MCP_MAX_TABS` (default 6) the step now closes the session's oldest tab by its receipt before it opens the new one, and names it in `evictedTab`. A session that needs more tabs open at once raises `MCP_MAX_TABS`. Covered in `test/fresh-session-tab-guard.test.mjs`.
- **In a named profile, no tab opens over the cap when the oldest one cannot be closed.** With the profile's extension worker suspended, the close was never sent, yet the open went ahead, waited the worker back and left the session over the cap with no `evictedTab` to say so. `safari_new_tab` and the `newTab` step now open nothing and say why; a session below the cap still waits for a late worker. Covered in `test/fresh-session-tab-guard.test.mjs`.
- **A key, a click or a full-screen capture is refused when another page is in front.** Safari gives a key to its front window, whatever window it was meant for. The server looked at the front window before a key, but not at the tab selected in it, and sent the key anyway when Safari did not answer; the click that opens the file dialog, and the full-screen capture used where a window cannot be captured, were not checked at all. One script right before each of them now asks Safari for the front window and for the session's marker in its selected tab, and anything else is refused with the reason. A session whose window does not say which tab is selected is refused too, instead of acting in the user's tab. `test/native-input-window-proof.test.mjs`.
- **A capture and the file dialog stay on the session's own window.** The AppleScript screenshots and `safari_save_pdf` looked their window up again at every step, as the front one or a profile's first. When the user brought another window forward midway, or a profile's session had its tab in another of its windows, the user's window was resized and captured. The click that opens the file dialog was measured the same way and missed the file input. All of them now use the window the tab was found in. `test/native-input-window-proof.test.mjs`.
- **Back, forward and reload hand back a receipt that works where they land.** A tab's receipt is good for one site. When `safari_go_back`, `safari_go_forward` or `safari_reload` took the tab to another one (the search page before a result, the login a reload is sent to), the next call was refused with "receipt is not valid for this origin". They now return a fresh `receipt`, as `safari_navigate` does, and so do run_script's `goBack`, `goForward` and `reload` steps in a named profile; the receipt the caller held keeps working. `test/receipt-alias-shared-daemon.test.mjs`.
- **`safari_upload_file` types nothing when no file dialog opened.** It typed the path and pressed Return twice into the page, and only then said that the dialog never opened. `test/native-input-window-proof.test.mjs`.
- **A screenshot or a PDF no longer takes away the tab the user looks at.** A window shows only its selected tab, so a picture of a tab behind another one selected it for a moment, and `safari_save_pdf` made the user's window as tall as the page too. That tab stays behind now and its page draws itself, as on a locked screen; the reply says so, why, and what such a picture can lack. A full-page screenshot draws itself as well: the extension captured only the part in view and called it the page. From macOS 26 on, where no window of Safari is captured by its id, the PDF is drawn at once and needs no Screen Recording. A page with a strict CSP can draw itself too, and `safari_screenshot_element` finds an element in web components and in frames of the same site. `test/screenshot-tab-guard.test.mjs`, `test/locked-capture.test.mjs`.
- **`safari_resize`, `safari_emulate` and `safari_reset_emulation` change the window of the session's own tab.** They changed the window in front, or a profile's first one, which was often the user's, while the emulated page sat in another window with its old size. They now find the window the way the native tools do, take a receipt, and work without "Allow JavaScript from Apple Events". The page is asked before its window changes, and the reset gives each window the size it had. `test/session-window-size.test.mjs`.

### Security
- **The extension never sends the bridge token.** It opens with `GET /challenge`, checks the server's HMAC proof of the token (bound to the extension's own nonce and the port), and signs each request with an HMAC over the server's nonce, its worker id, the port, the method and the path. A process that takes over a bridge port learns nothing it could sign with, and the extension does not trust it. Every request must name the loopback in `Host` (DNS rebinding), and CORS answers only an extension origin. A server nonce carries its own issue time and a MAC, so the server keeps state only for nonces a signed request has used: a web page that called `/challenge` in a loop (an `<img>` sends no `Origin`) could otherwise push the extension's nonce out and keep the bridge from settling. The WebSocket transport (off unless `SAFARI_MCP_WS_ORIGINS` names an extension origin) signs in the same way, with the subprotocol `safari-mcp-proof.<nonce>.<workerId>.<proof>`, instead of carrying the token. Extensions up to 2.10.35 still send the raw token, and servers accept it until `SAFARI_MCP_BRIDGE_LEGACY_TOKEN=0`; a later release turns that off by default. `test/bridge-challenge.test.mjs`, `test/bridge-auth.test.mjs`.
- **A page can neither read nor forge the scripts the extension runs in it.** Scripts went to the page-world runner by `window.postMessage` and came back the same way, so every message listener of the page read each script and its result, and the page could post a forged answer. Each request now carries its own `MessageChannel` port, the runner answers only over it, and its listener, added at `document_start` before any page script, stops the request before the page's listeners see it. The runner keeps the `eval` it found at `document_start`, so a page that replaces `window.eval` sees nothing either. `test/eval-once-channel.test.mjs`, `test/evaluate-at-most-once.test.mjs`.
- **Locked-screen screenshots draw with a private html2canvas and come back through a secret.** The page drew itself with `window.html2canvas` and left the image in `window.__safariMcpShot`, two globals a page could define first or overwrite, so the agent could be shown a forged image. Our own copy is now installed from its source under a random property that cannot be overwritten, and only a call carrying this process's secret can hand a picture back. A page written to target safari-mcp can still change what it draws (SECURITY.md). `test/dom-shot-private.test.mjs`.
- **No tool argument can leave its string in a script the server builds.** `safari_run_script` hands a step's arguments to the action with no schema in between, and fifteen of them went into page JavaScript unescaped: the `ref` of a click and a native hover, the key of a Cmd shortcut, the scroll direction and amount, the coordinates repeated in a reply, the scroll alignment, a cookie's `sameSite`, and the profile name and speed of a network throttle. Text copied from a page into one of these ran as code in the tab. They are now escaped or read as numbers, and `test/argument-injection.test.mjs` tries hostile values in every argument of every function, so a new one that is not escaped fails there.

### Compatibility
- **Update the server before the extension.** Since 2.10.37 the extension signs in by challenge, and a server older than this release answers `/challenge` with 404: the extension then reports that the server is too old. An older extension keeps working with this server through the raw token until `SAFARI_MCP_BRIDGE_LEGACY_TOKEN=0`.
- **Some fixes live in the extension.** A page that stops rendering once the tab left it, the error that names a page that hangs, `keyCode` on the keys it sends, and clicks, fills, keys and typed text that act once need Safari MCP 2.10.38. With an older extension they stay as they were.

## [2.25.0] - 2026-12-14

### Added
- **The server tells the agent how to use it.** `initialize` now returns MCP `instructions` (1,639 characters, `agent-guide.js`): load the usual tools in one `ToolSearch` call where tools load on demand, pin every call to a tab with its receipt, see a page with `safari_snapshot` and act by ref, ask for a `diff` after an action, `find` for one control and `interactiveOnly` for the controls alone, read long text in parts, keep screenshots for visual checks, and what changes on a locked screen. Claude Code puts the instructions in its system prompt even while the tools themselves are deferred. `test/agent-guide.test.mjs` keeps them under 2,000 characters and checks that every tool they name exists.
- **65 of the 98 tools carry MCP tool annotations.** 32 are `readOnlyHint`, which Claude Code runs side by side and lists as read-only; 21 are `destructiveHint: false` and 24 are `idempotentHint`. Clicks, submits and deletes keep the cautious defaults. Tools that read session secrets (cookies, storage, the clipboard, captured request headers) are left unannotated on purpose, so a client that eases approval for read-only tools does not ease it for them. `safari_wait_for_new_tab` is not read-only: it changes which tab the session acts on.
- **`safari_snapshot` takes `find` and `maxChars`.** `find: "Sign in"` returns only the lines that contain the words, each with its refs, up to 40 lines (`"a|b"` matches either). A snapshot longer than `maxChars` (default 25,000) is cut at a line break and says how to narrow it; `maxChars: 0` returns all of it, and refs further down still work. On the Wikipedia article on Safari the snapshot came back in 21,543 characters instead of 34,567, and `find: "Safari|WebKit"` in 8,155. `test/snapshot-find-cap.test.mjs`.
- **`safari_snapshot` takes `interactiveOnly`.** It returns only what can be clicked or typed into, each with its ref and its own name, and the headings that place them. Prose is left out, and so are the address of a link that has a name, an `id` beside a name or an address, and a `placeholder` that repeats the `aria-label`; a link with no text is named by its `title`. Measured on live pages: the Wikipedia article on Safari 7,908 characters instead of 32,120, the Hacker News front page 8,091 instead of 18,052. `test/snapshot-interactive.test.mjs`.
- **`toFile` writes a long reply to a file.** On `safari_snapshot`, `safari_read_page` and `safari_get_source`, `toFile: true` writes the whole reply to a new file in `~/.safari-mcp/output` (folder 700, file 600, deleted after an hour, 50 files at most) and returns its path and size, so an agent searches it with its own tools instead of reading it whole. The agent cannot choose the path, so a page cannot steer a file to a place of its choosing. `safari_get_source` also takes a `receipt` now. `test/output-file.test.mjs`.
- **Clicks and typing wait for their element.** `safari_click`, `safari_fill` and `safari_type_text` look again, for up to 3 seconds, for a `selector` or `text` that is not on the page yet, as Playwright does; `timeout` changes the wait (`0` fails at once, 30 seconds at most). A `ref` is not waited for, and its reply says to take a fresh snapshot. `test/auto-wait.test.mjs`.
- **`scripts/token-bench.mjs` measures what an agent's reads cost.** It opens three public pages in live Safari, takes the usual reads and prints each reply's size, with `--compare` against an earlier run; `docs/token-bench.json` holds this release's. Against 2.24.4, run one after the other from one profile: the Wikipedia article's default snapshot 22,077 characters instead of 32,230 (with `interactiveOnly` 7,908, with `find` 2,610), its `safari_read_page` 20,413 instead of 50,849, and GitHub's 21,059 instead of 32,577. All the tool definitions together grew from 58,532 to 63,955 characters, and the instructions add 1,639; where tools load on demand, as in Claude Code, a session pays only for the tools it uses.
- **Long text arrives in parts.** `safari_read_page`, `safari_navigate_and_read` and `safari_click_and_read` return 20,000 characters at a time (it was 50,000, cut without a word), and a longer page ends with where the part stopped and the `offset` that reads the next one; `maxLength` still sets the size of a part. The same article: 20,413 characters for the first of five parts, against 50,849 before. `test/text-window.test.mjs`.
- **The native tools keep working on a locked screen.** `safari_native_click`, `safari_native_hover`, `safari_native_keyboard` and `safari_native_type` refused while the Mac was locked, since macOS delivers OS-level input to the lock screen. They now do the same thing with page events and say so in the reply (`isTrusted: false`); `requireTrusted: true` keeps the refusal for a page that ignores events a script made. `test/native-locked-fallback.test.mjs`.
- **`safari_screenshot_element` and `safari_save_pdf` work on a locked Mac.** As `safari_screenshot` has since 2.24.3, the page draws itself with html2canvas-pro, without fronting the tab or resizing the window: the element alone, or the page (up to 8,000px) as the PDF's image. An SVG element, an icon say, is drawn inside its nearest HTML parent and cropped to its box, because html2canvas takes only an HTML element as the root; before, it failed with "Unable to find element in cloned iframe". `safari_doctor` says whether the screen is locked and what that changes. `test/locked-capture.test.mjs`.

### Changed
- **`safari_snapshot`'s description is shorter** and says what the snapshot is: compact text with a ref for each element that can be acted on.
- **Smaller replies.** `safari_extract_links` leaves out empty fields and `false` flags (100 links: 11,181 characters instead of 16,530), and `safari_list_tabs` returns compact JSON (2,323 characters instead of 2,816 for the same tabs).

### Fixed
- **Icons in locked-screen shots keep their colour and size.** html2canvas draws no CSS mask, so an icon made of a coloured box seen through a mask came out as a solid square, and an `<svg><use href="#symbol">` drew nothing. On the copy of the page that html2canvas paints, each mask icon (a solid box of at most 128px) is now drawn on a small canvas in the box's own colour, with its `mask-size` (`contain`, px) and `mask-position`, and each `<use>` gets its symbol inline. A mask over a photo, over text or over a larger box is left alone, and an image that does not load within 3 seconds leaves the plain mask image. Measured in Safari 27.2 on four common styles (an SVG data URL with only a viewBox, an Iconify-style SVG, a same-origin file, a 24px mask in a 48px box): before, four solid squares; after, a red ring, a red house, a green ring and a small blue ring, each 0.16 to 0.7 s to draw. Icon fonts (Font Awesome 6, Material Symbols) drew correctly before and after, also when the shot started before the fonts had loaded; the script now waits for the page's fonts as well. The server looks for a finished shot after 250 ms and 500 ms, then every second (it was every second from the start). `test/locked-capture.test.mjs`.
- **`safari_type_text` on the AppleScript path no longer types into whatever has focus when its field is missing.** It now answers `Element not found`, as the extension's path did, instead of sending the text to the field or chat box that happened to have focus.
- **`safari_go_back`, `safari_go_forward` and `safari_reload` return a JSON object.** They returned the extension's reply encoded a second time, as one quoted string full of `\"`.

### Security
- **Credentials in URLs are masked in replies.** The tools that report a page's URL (`safari_navigate`, `safari_go_back`, `safari_go_forward`, `safari_reload`, `safari_read_page`, `safari_navigate_and_read`, `safari_click_and_read`, `safari_click_and_wait`, `safari_fill_and_submit`, `safari_analyze_page`, `safari_list_frames`, `safari_query_all`, `safari_wait_for_new_tab`, the steps of `safari_run_script`) replace credential parameters in the query or the fragment with `[redacted]`: `token`, `code`, `state`, `rapt`, `sig`, `key` and the like, any name that says token, secret, password, signature, credential, session id or API key, and the signing parameters of AWS and Google URLs. Path segments that look like a token (a JWT, a UUID, 12 or more characters mixing letters and digits, as in a signing or password-reset link) are masked the same way, as is the segment after `/sign/`, `/s/`, `/invite/`, `/reset/` and the like when it is a random code of 16 or more characters, even one that `-` or `_` splits; the rest of the URL is kept. A parameter with any other name is masked when its value is a JWT or 20 or more characters mixing letters and digits, except text typed into a search box (`q`, `search_query` and the like), and `oobCode` (Firebase) and `code_verifier` (PKCE) are masked by name. A single-page app's route in the fragment (`#/oauth/callback?code=…`) gets the same rules as a real path and query. A redirect after a Google sign-in used to hand the agent `?rapt=`, a proof of that sign-in. `safari_network` and `safari_network_details` mask request URLs by parameter name, and a response header that holds a URL (`Location`, `Refresh`) the same way; the `safeUrl` that `safari_list_tabs` and `safari_new_tab` give (origin and path) masks token-like path segments, and `safari_click` masks the link in its `Navigated to:` reply. `test/url-redact.test.mjs`.
- **A snapshot no longer hands the agent the secrets in a page's links.** `safari_snapshot` (with its `find`, `diff` and `interactiveOnly`), the snapshot step of `safari_run_script` and `safari_accessibility_snapshot` mask the secret part of every link and image address the same way as a page's URL: on Hacker News, the vote, hide and logout links of a signed-in user each carried a value tied to that user (`auth=`), and a signed S3 image or a `/sign/<token>` link carries its credential the same way. The agent clicks such a link by its ref, which still works; the tool's description says so. What an agent reads on purpose (`safari_get_source`, `safari_extract_links`, `safari_evaluate`) is unchanged. `test/url-redact.test.mjs`.
- **The HTTP daemon checks its token before trusting it.** A token file that other accounts can read (`chmod 600` fixes it) or a token shorter than 32 characters stops the daemon at startup, and a daemon started without any token prints a warning. A request body over 10 MB is refused with `413` before it is buffered. `test/transport-http.test.mjs`.
- **An empty proxy-token file no longer lets any local process in.** `~/.safari-mcp-proxy-token` guards `/proxy-command`, through which a second server instance runs commands in the first one's Safari. When the file was empty, a request with an empty `X-Local-Token` header matched it. The proxy and bridge token files are now used only when they hold 64 hex characters: an empty or malformed file is replaced with a new random token at startup (mode 600), and a presented token that is not 64 hex characters never matches. A valid token file that other accounts can read is made private (600) at startup and kept, since the signed extension was built with it. `/proxy-check`, which tells a second instance whether the first one's extension is connected, now asks for the same local token, so another local account can no longer learn which Safari profile this instance drives by guessing names; an instance older than this release that runs beside a newer one gets no answer there and falls back to AppleScript until it is updated. The extension-reload handoff compares its secret in constant time. `test/injection-safety.test.mjs`, `test/bridge-auth.test.mjs`.
- **Values that go into page script or AppleScript are checked first.** A `ref` is accepted only as 1 to 64 letters, digits, `_` or `-` before it becomes a selector. The profile name, a tracked tab's URL and domain, and an upload path are escaped before they go into AppleScript strings, and the profile check that runs as page script no longer lets a newline through. `test/injection-safety.test.mjs`.
- **The file tools refuse more secrets.** Besides SSH, GnuPG, AWS and gcloud files, `.env`, `.npmrc` and `.netrc`, the path check behind `safari_upload_file`, `safari_paste_image`, `safari_save_pdf` and `safari_eval_file` refuses:
  - this server's own token files (`~/.safari-mcp*`) and `~/Library/LaunchAgents` (a plist can hold the HTTP token);
  - where command-line tools and AI clients keep their tokens: anything under a `.config` folder, `~/.claude*`, Claude Desktop's settings, `~/.wrangler`, `~/.cloudflared`, `~/.azure`, `~/.oci`, `~/.vault-token`, `~/.mcp-auth`, App Store Connect keys, `~/.docker`, `~/.kube`, `~/.git-credentials`, `~/.pgpass`, `.boto`, `.my.cnf`, and shell and REPL histories;
  - `~/Library/Keychains`, `~/Library/Cookies`, Safari's history and site data (`~/Library/Safari`, `~/Library/WebKit`), the Messages history, the profile folders of Chrome, Brave, Edge, Arc and Firefox, and in any Chromium or Mozilla browser the password, card and cookie stores themselves (`Login Data`, `Web Data`, `Cookies`, `logins.json`, `key4.db`, `cookies.sqlite`);
  - key stores (`.p12`, `.pfx`, `.jks`, `.keystore`, `.kdbx`, `.ppk`), and any file whose first 4 KB hold a private key (PEM, OpenSSH, PGP, PuTTY), whatever its name.

  A symlink is judged by where it points, and a file that does not exist yet (`safari_save_pdf`'s output) by where its nearest existing folder really is, so a symlinked folder cannot route it into `~/.ssh`. `safari_eval_file` now goes through that check at all, and reads only `.js`, `.mjs` or `.cjs` files of up to 1 MB, so it cannot hand an SSH key or a token file to a web page. `test/file-path-policy.test.mjs`.
- **On a locked screen the native tools stop before they touch anything.** They used to front the tab and focus the field before the lock check further down refused, and `safari_native_type` briefly put its text on the clipboard, where Universal Clipboard can pass it to the user's other devices. The bridge's WebSocket now takes messages of up to 64 MB (the `ws` default is 100 MB), and the set of rejected worker ids it logs once each is cleared at 200 entries.
- **A page cannot make the icon fix in locked-screen shots draw without bound.** The page sets the mask sizes and the number of icons itself, so a shot redraws at most 500 icons and draws a mask no larger than 4,096px, whatever `mask-size` it claims. `test/locked-capture.test.mjs`.

## [2.24.4] - 2026-12-10

### Added
- **The HTTP daemon can require a bearer token** ([#229](https://github.com/achiya-automation/safari-mcp/pull/229), thanks [@nnemirovsky](https://github.com/nnemirovsky)). `SAFARI_MCP_HTTP_TOKEN`, or `SAFARI_MCP_HTTP_TOKEN_FILE` for a token kept in a file, makes every request to the shared daemon carry `Authorization: Bearer <token>`; anything else gets `401`. The loopback bind and the Host/Origin check already keep other machines and web pages out, but any local process could open the port and drive the logged-in Safari under the daemon's Automation grant. Unset, nothing changes. A token file that is missing or empty stops the daemon at startup.

## [2.24.3] - 2026-12-10

### Fixed
- **One `safari_click` activates the page once** ([#208](https://github.com/achiya-automation/safari-mcp/issues/208)). The AppleScript engine's `mcpClick` called `.click()` and then dispatched a second `click`, so every handler on a plain button ran twice: a counter went up by two and a toggle switched on and straight back off. A submit button sent its form three times (`.click()`, the dispatched click, then `requestSubmit()`), and a submit whose click handler called `preventDefault` was sent anyway. A checkbox's `change` handler ran twice. Both extension click paths sent a form twice and also ignored a cancelled submit. Now one click is dispatched from the node under the pointer, and it does what a real click does: it follows a link, toggles a checkbox, and submits a form once. The explicit submit runs only when that click neither submitted nor validated the form and no handler cancelled it, so a custom element acting as a submit button still works. Disabled buttons get no click. A tab that already holds older helpers gets the new ones on its next click (helpers version 8). Measured in Safari 27.2 on the issue's page: before, one click gave counter 2, form sent 3 times, cancelled form sent once; after, 1, 1 and 0. `test/click-once.test.mjs`. The extension app has to be rebuilt for the extension paths. Manifest 2.10.36.
- **`safari_screenshot` works on a locked Mac.** With the screen locked, `screencapture` returned the lock screen and ScreenCaptureKit refused to start (-3811), so the tool could only refuse. Now, when the screen is locked, the tab draws its own page with html2canvas-pro and the tool returns that JPEG: 7 to 10 seconds a shot, measured on a locked Mac. Icon fonts can show as squares, and video frames and cross-origin images served without CORS are missing. html2canvas-pro is pinned to 1.5.8, because 2.6.4 throws "Error parsing CSS component value" on a real Chatwoot page.
- **The data-extraction example passes `script` to `safari_evaluate`.** It passed `expression`, which the tool does not take (spotted in [#216](https://github.com/achiya-automation/safari-mcp/pull/216)). Every tool call in `examples/` now uses argument names the tools accept.

### Security
- **`ws` 8.23.1 and `cross-spawn` 7.1.2.** `npm audit` flagged two production dependencies: `ws` below 8.22.2 lets a peer exhaust memory through unbounded automatic pong replies ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)), and `cross-spawn` 7.0.x, pulled in by `@modelcontextprotocol/sdk`, allows command and argument injection when spawning on Windows ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)). The `ws` range now starts at 8.23.0, so a fresh install cannot resolve an affected version. The lockfile pins both fixes.
- **`minimatch` 11.0.10 in development tooling.** The `minimatch` override now starts at 11.0.10, the first version without the proto-key cache bypass (a low-severity advisory). It is only used by the lint and test tooling, not by the published package.

## [2.24.2] - 2026-11-24

### Security
- **No read tool returns what a password, one-time-code or payment-card field holds.** `safari_snapshot` printed `value="…"` for every filled input, so on a sign-up form it returned the password the user had just typed, and the password reached the agent's transcript. A field is sensitive when it is `type="password"` or its `autocomplete` names `current-password`, `new-password`, `one-time-code` or a `cc-*` token. Its value is now reported as `[redacted N chars]`, so an agent still sees that the field is filled and how long the value is. This covers `safari_snapshot` (also with `selector` and `diff`), `safari_read_page` with a selector, `safari_get_element` (its `value` and its `value` attribute), `safari_query_all`, `safari_get_source`, `safari_accessibility_snapshot`, `safari_detect_forms`, `safari_verify_state`, the result of `safari_fill`, and the label a native click reports. Other fields keep their values. The server also masks every extension reply (`sensitive-fields.js`), so an extension app built before this release is already covered in `safari_get_element`, `safari_get_source` and `safari_read_page` with a selector (there the server asks `get_element` what the field is, and masks the value when it cannot tell), and for password fields in `safari_snapshot` and `safari_query_all`. One-time-code and card fields in that app's snapshots and `safari_query_all` results are masked once the extension app is rebuilt. `test/sensitive-field-values.test.mjs`. Manifest 2.10.35.

## [2.24.1] - 2026-11-15

### Fixed
- **Native input no longer takes the user's focus.** `safari_native_click`, and `safari_click`'s native fallback, used to activate Safari, raise its window and move the cursor. They now go through WebKit's accessibility tree (the helper's new `axDom` command, by DOM id): `press` fires a trusted `mousedown`/`mouseup`/`click`, and `value` fires a trusted `beforeinput`/`input` without touching the clipboard. Safari is never activated and the cursor does not move. `safari_native_type` sets inputs and textareas the same way; rich editors keep the paste, sent to the Safari window without activating it. Native keystrokes are refused when another Safari window is in front, and the native file-dialog escalation in `safari_upload_file` runs only when Safari is already in front.
- **`pbcopy`/`pbpaste` run with a UTF-8 locale.** Under launchd they fell back to MacRoman, so non-ASCII text (Hebrew) was pasted, and the user's clipboard restored, as mojibake.

## [2.24.0] - 2026-11-15

### Added
- **The Safari extension pairs with `npx safari-mcp pair` instead of carrying your bridge token from the build.** A local Xcode build bakes this Mac's bridge token into the extension, so one signed app could not serve everyone. Now `npx safari-mcp pair` prints an 8-character code. It works once, expires after 10 minutes, burns after 5 wrong tries, and is stored only as a SHA-256 in `~/.safari-mcp-pairing`. The user enters it in the extension popup. The bridge's new `POST /pair` endpoint answers only an extension origin and returns the token, which the extension keeps in `browser.storage.local`. The token never appears in a URL or a log. Until the extension is paired, the toolbar badge reads **PAIR** and the popup shows the two steps. The same happens when the bridge stops accepting the token. A local build still embeds the token and connects without pairing; a paired token takes precedence. `test/pairing.test.mjs`. Manifest 2.10.34.
- **`scripts/release-app.sh` builds the downloadable app.** It archives with no bridge token inside (`SAFARI_MCP_EMBED_BRIDGE_TOKEN=NO`), exports with a Developer ID, notarizes with `notarytool`, staples, checks Gatekeeper, and attaches `Safari-MCP.app.zip` to the GitHub release. The README now installs the extension from `releases/latest/download/Safari-MCP.app.zip`, and building from source is the contributor path. A release cut without a new build gets the newest zip from an older release (`release.yml`), so the link keeps working. Xcode registers each copy it builds with LaunchServices, so the script unregisters them as they appear: a Mac that already runs Safari MCP keeps using its installed extension.

### Fixed

- **`safari_click` opens menus when the tab's content bridge does not answer.** The recovery path in `sendContentCommand` sent only a focus and a `click`, and answered `Scheduled mcp-content-click` as if it had worked. Radix dropdowns and anything else that opens on `pointerdown` stayed shut (reproduced with `@radix-ui/react-dropdown-menu` 2.1.6 on Safari 27.2). The recovery path now sends the same pointer and mouse sequence as the bridge. `rel="dialog"` links keep their bare click. The Safari extension has to be rebuilt to get this.
- **`safari_press_key` sends the key names it documents.** With the extension, `down` or `enter` reached the page as the literal strings `"down"` and `"enter"`, which pages ignore. Only `ArrowDown` and `Enter` worked. The server now translates the short names before sending them.

### Changed
- **The macOS app's `MARKETING_VERSION` matches the extension manifest again (2.10.34).** It had stayed at 2.10.27 while the manifest moved on, so the app and the extension inside it reported different versions from the bundled manifest.
- **The npm `bin` is `cli.js`.** It runs `safari-mcp pair` without starting the server, and otherwise loads `index.js` as before.

## [2.23.0] - 2026-10-28

### Added
- **`safari_snapshot({ diff: true })` returns only what changed since that tab's previous snapshot.** After a click or a fill an agent usually needs the few lines that changed, not the whole page again. Lines compare without their refs, which every snapshot renumbers in page order, so an element inserted near the top changes one line instead of all the lines after it. `+` lines are new and carry fresh refs; `-` lines are gone and are shown without their dead refs, at most 50 of them. The first call for a tab returns the full snapshot. Every snapshot is remembered (the newest 50 tabs per process), so a plain snapshot is a base for the next diff. Idea and tests from PR #201 by @fahadjibransheikh. `test/snapshot-diff.test.mjs`.
- **`SAFARI_MCP_TOOLS=core` registers only the everyday tools** (tabs, navigation, snapshot, reading, clicks, forms, evaluate, console, network, doctor), or a comma list of tool names, `core` allowed among them. For clients that load every tool definition up front. Unset or `all` registers every tool, as before. Idea from PR #204 by @fahadjibransheikh. `tests/smoke.test.js`.
- **An HTTP session that ends closes the tabs it opened.** A session's `DELETE` used to leave its tabs open until the daemon restarted, up to `MCP_MAX_TABS` for every finished session. A tab whose close fails stays tracked for the shutdown cleanup. `SAFARI_MCP_SESSION_IDLE_MIN` can also end a session after that many idle minutes; unset or `0`, the default, never ends a session for being quiet, so a client that is only waiting keeps its tabs and receipts. Idea and tests from PR #202 by @fahadjibransheikh. `test/transport-http.test.mjs`.

### Changed
- **`safari_snapshot` is smaller on table and div layouts.** A `div`, `span`, `table`, `tr`, `td` or `th` with nothing of its own (no ref, role, id, label or title) is now only its content, with a line break after block ones and a space after cells and spans, so neighbouring texts stay apart. A link on the page's own origin is shown as its path. On a table layout these tags and the repeated origin were most of the snapshot. Idea and tests from PR #200 by @fahadjibransheikh. `test/snapshot-compact.test.mjs`. Manifest 2.10.32; the extension path picks it up once the extension app is rebuilt.

### Fixed

- **An automation tab keeps rendering while hidden or while the screen is locked.** Safari stops `requestAnimationFrame` in every hidden page, a background tab or every tab while the Mac is locked, so apps that paint a streamed answer on the next frame froze mid-answer: on 2026-10-26, with the screen locked, Perplexity stayed at the first 173 characters of its answer for minutes. The post-load visibility spoof did not help, since the page had already captured the native frame clock and the spoof never reached a page that redirected before it was stamped. `content.js` now wraps `requestAnimationFrame` at `document_start`; a tab the extension owns (`command-content.js` asks the background, which answers a boolean for the sender's own top frame) gets a 50 ms timer fallback for every frame the browser withholds, and reads as visible. The user's own tabs keep the native behaviour and cost nothing while hidden. `test/keep-rendering.test.mjs`. Manifest 2.10.31.
- **`safari_upload_file` no longer reports a failed upload when the page read the file and emptied the input.** Google Business Profile's composer clears its file input as soon as it takes the file, so the check saw `verified 0 file(s)` and went to the native file dialog, which cannot open on a locked screen, and the answer read as a failure while the image sat in the post. With `verifyPreview`, a preview that appears within 3 s (90 s on a locked screen) now counts as the upload.
- **A profile no longer loses its extension for good after the Mac sleeps.** On waking, the daemon's stale timer saw a poll older than the timeout, dropped the profile's worker with no successor, and woke the worker's own open `/poll`. That poll's check compared the worker against an empty lease holder and answered `423 Worker superseded`, which tells a worker that a replacement verified, so it went dormant until Safari reloads it. In a profile with open pages the content-script keepalive pings that worker every few seconds, so Safari never recycled it: on 2026-10-26 the automation profile answered every tool call with `Safari profile extension unavailable` from 00:03 until the extension was reloaded, its heartbeat frozen at the last tick before sleep, while `safari_doctor` showed only other profiles' workers. An open poll whose worker was dropped with no successor now answers `409 Worker reconnect required`, as the `/poll` gate already does, and the worker reconnects. `test/poll-wake.test.mjs` checks the order. Manifest 2.10.27 — rebuilding the extension app makes Safari reload the extension, which also releases a worker already stuck this way.

## [2.22.19] - 2026-10-26

### Security
- **`body-parser` 2.3.0 → 2.4.0 and `zod` 4.4.3 → 4.6.7, both through `@modelcontextprotocol/sdk`**, close two high advisories that failed CI's production audit: a denial of service from trailing bytes after a compressed request body in HTTP mode (GHSA-27r3-jxmh-p828), and memory exhaustion while validating oversized constrained collections (GHSA-mrhx-c7xc-m3w5). The same update takes `fast-uri` 3.1.8 → 3.1.9 (four moderate advisories, via `ajv`), `ip-address` 10.7.2 → 10.7.5 (GHSA-rxp7-6hxx-x8q5, via `express-rate-limit`) and `qs` 6.16.0 → 6.16.1. Lockfile only; the declared ranges are unchanged.
- **`undici` 7.30.0 → 7.30.1** (dev, through `jsdom`): a denial of service from an unhandled error on excessive content encodings (GHSA-xjj6-f33q-929c). Lockfile only. Together with the entry above this covers Dependabot #192–#196.

### Fixed
- **`safari_snapshot` no longer comes back empty when the page sits inside a `display: contents` wrapper (#187).** Such an element has no box of its own, so its rect is 0×0, and the extension's snapshot walk stopped at any node it judged invisible, children included. A page whose app root used `display: contents` returned an empty snapshot while `safari_read_page`, `safari_query_all` and clicks all worked. The walk now looks through those wrappers to their children; `display: none` still hides a subtree. Reported, with a minimal reproduction and the exact line, by @fakepooh.
- **`safari_click` checks a checkbox instead of leaving it unchanged, and no longer follows a link inside its label, on the AppleScript path.** The page helpers called `.click()` and then dispatched a click, and a checkbox, a radio or a label bound to one toggles on each, so the box ended where it started. When the box's label wrapped a link (a consent line with a policy link), the probe points could also land on that link and follow it. A form control now stays the click target, and a toggle gets one click. The extension path already dispatched a single click. Idea and test cases from PR #176 by @kad-xyz. The page helpers move to version 7, so pages that still hold the old ones pick up the fix.
- **`safari_new_tab` waits briefly for the extension after a short drop-out instead of opening a tab without a receipt.** Safari suspends the extension's worker now and then. A new tab requested in that gap went to AppleScript, came back with no receipt, and the extension refused that tab once it was back. When the extension served the daemon in the last two minutes, `safari_new_tab` now waits up to about 10 seconds for it before falling back, and a tab AppleScript does open says so in its result (`receipt: null`, `via: "applescript"`, with a note). Idea and diagnosis from PR #190 by @kad-xyz.
- **Safari no longer stays in front after an operation steals focus while the user is typing in another app.** On macOS Tahoe some AppleScript commands implicitly activate Safari, and the focus guard gives the foreground back to the app the user was in. It skipped that restore whenever there was any keyboard or mouse input in the last 2.5 seconds, reading it as "the user switched into Safari". A user typing in another app always has recent input, so Safari kept the foreground and took their keystrokes. Typing cannot switch apps; the guard now skips the restore only when a mouse button or a modifier key (Cmd+Tab, Spotlight) was pressed after the operation began.
- **A profile's extension finds its own daemon when the bridge it remembered now belongs to another profile.** The extension tries the bridge it connected to last before scanning the ports. When daemons come back on different ports, that bridge can be another profile's daemon, which answers `/connect` with 423 while its own worker holds the lease. The extension stopped at that 423 and retried the same bridge every 3 seconds, so the profile never reconnected until its stored bridge was cleared by hand. A 423 now moves on to the next port, and the short lease retry runs only when no bridge accepts the worker.

### Changed
- **`zod` is declared as a dependency** (`^3.25 || ^4.0`, the range `@modelcontextprotocol/sdk` uses). `index.js` imports it directly but relied on npm hoisting the SDK's copy, which a strict installer such as pnpm does not do. Idea from PR #177 by @fahadjibransheikh.
- **`eslint` 10.12.0 → 10.13.0** (#175). Dev dependency only.

## [2.22.18] - 2026-10-19

### Fixed
- **A client that navigates its tab to another origin keeps working in it, without `SAFARI_PROFILE` (#172).** When the extension served `safari_navigate` or `safari_navigate_and_read`, safari.js kept the URL the tab had left as the session's current page, and the tool then released that URL from the session's ownership. Every later write of the same client (click, fill, evaluate) was refused with "current tab (<the URL it left>) was not opened by this MCP session", whichever receipt it passed. A same-origin navigation hid it, because an owned URL that differs only in its query still matches. Both tools now pin the session's current page to the URL they were asked for, which the navigation has already claimed, as `safari_new_tab` does. Where a redirect took the tab is not claimed: that is the site's choice, not the caller's. Nothing is pinned when a call alongside has made another tab the session's current one. Named-profile mode was not affected. Reported, with a live reproduction, by @jkrygel.

### Docs
- **The README's extension build step re-signs `safari-helper` with the stable identifier** (`--identifier com.achiya-automation.safari-mcp`), as `scripts/postinstall.cjs` already does. Without it the re-sign replaced the identifier with a hash-based one, and macOS keys the Accessibility grant to the identifier, so native clicks stopped working after the next reinstall (#173, by @jkrygel).

### Changed
- **`actions/setup-node` 7.0.0 → 7.1.0** (#164), **`@types/node` 26.6.4 → 26.6.5** (#167), **`prettier` 3.9.9 → 3.9.10** (#166). CI and dev dependencies only.

## [2.22.17] - 2026-10-14

### Changed
- **`@modelcontextprotocol/sdk` 1.31.0 → 1.32.1** (#165). Lockfile only; the declared range is unchanged.

### Fixed
- **Contexts Safari kept from an older app no longer break receipts, and the daemon retires them (#143).** Replacing the extension app does not stop the contexts Safari had already started. Each keeps its own in-memory receipts, writes its own envelope under an epoch of its own, and becomes the daemon's lease holder again every time it verifies, so a lease moving between an old context and a new one lost the receipts the other had minted. Measured on 13.10.26 after the epoch change above shipped: an old context's envelope replaced the new one's twice in ten minutes, and a receipt minted by the new build was refused one command later when an old context held the lease.
  - **The build stores its state under keys no older build touches** (`mcpOwnedTabReceiptsV4`, `mcpOwnedTabsLocalV2`; earlier builds use `...V3` and `mcpOwnedTabsLocal`), so an old context that is still alive cannot replace what this build stored.
  - **The extension announces its build on `/connect`** (`&build=isolated-envelopes-1`). The daemon remembers it with the connecting worker.
  - **The daemon reloads a lease holder that announced no build**, through the same `reload_extension` command `safari_reload_extension` sends, with the reload handoff that lets the replacement worker take the lease (a reload that fails is logged, not swallowed): asked on every poll of the lease holder until it has been reloaded (a command in flight, or a reload a moment ago, only delays it), at most one reload per 20 s and ten per ten minutes. The reload restarts that context from the app now on disk, and the replacement announces the build. A worker that announces any build is never reloaded, so a newer extension talking to an older daemon is left alone. `SAFARI_MCP_NO_AUTO_UPGRADE=1` turns it off.
  - **Reloading turned out not to remove an old context, so the daemon now decides who leads instead (measured 13.10.26).** Safari keeps the extension context of every app generation it ever loaded: its process had the resources of a dozen builds mapped, the deleted ones included, and each context wakes every minute and verifies. Reloading an old lease holder restarts the same old generation, so 45 reloads in 90 minutes never ran out of old contexts. A worker that announced no build now never takes the lease while a current one has verified in the last 15 minutes (it gets the same `worker_lease_held` answer as any worker refused the lease), and a current worker takes it from an old holder at once, unless a command is in flight to that holder or a reload handoff is pending. Reloading is skipped while a current context is around and remains the fallback when none is. The daemon logs every lease change with the build and a short hash of the extension origin of both holders (`lease: 1a2b3c4d (no build, origin 9f3c1a) -> 5e6f7a8b (isolated-envelopes-1, origin 77b2e0)`). Quitting and reopening Safari still removes the old contexts for good.
  - **Current contexts are told apart by extension origin, and one of them leads (measured 13.10.26).** Safari can keep more than one context of the current build alive as well, and each has tab ids of its own: a receipt resolved only in the context that minted it, and any write from another context rewrote the shared envelope without the records it could not resolve (an empty envelope after one `close_tab`). The extension origin of a request identifies the context, so the first current context to lead becomes the home context, and no instance of another origin takes the lease while the home context has been seen within 100 seconds (as a lease holder's poll, or as an instance verifying). When it goes quiet, another current context may lead and becomes the home context. The log says so: `home context: af194c -> 77b2e0`, and `lease: worker 1a2b3c4d of context 77b2e0 waits, context af194c leads` (at most once per context every five minutes).
  New: `worker-upgrade.js`, `test/worker-upgrade.test.mjs`. Existing harnesses that run the connect handshake or read the envelope keys gained the new constants. The extension part takes effect once the extension app is rebuilt; the daemon part once the daemon restarts.

### Fixed
- **A receipt from `safari_new_tab` survives the extension worker being replaced (#143).** The extension named the browser session with a value kept in `storage.session`, and Safari gives every worker instance its own `storage.session`. So the epoch rotated with each worker succession, instances alive together held different ones, and the first tab removal afterwards made every instance rewrite the shared receipt envelope under its own epoch and drop what the others had stored. On 13.10.26 a receipt stopped resolving about a minute after it worked while Safari's process kept running, and four envelopes written in the same millisecond carried four different epochs. Three changes:
  - **The daemon names the browser session.** Every authenticated bridge response now carries `X-Safari-MCP-Browser-Epoch`, the identity of the running Safari process (`<pid>:<start time>`, read from the process table at most once a second). The extension derives its epoch from it and keeps the last one in `storage.local`, so every worker instance agrees on the epoch and only a Safari restart changes it. A daemon that sends no hint leaves `storage.session` as the authority, as before.
  - **Only the worker that holds the daemon's lease writes the shared envelopes.** A superseded, retiring, disabled or disconnected instance still receives tab events and still holds the maps from when it last hydrated; it no longer writes them over the live worker's receipts. A command's own durable write is refused only once its worker has been superseded.
  - **A receipt this instance has never seen is looked up in the shared envelope again before it is refused**, in case another instance minted it after this one hydrated. A string that is not shaped like a receipt still causes no storage read.
  New: `safari-session-hint.js`, `test/safari-session-hint.test.mjs`, `test/stable-browser-epoch.test.mjs`. The two existing harnesses that run the changed functions directly (`browser-epoch-rotation`, `envelope-writer`) gained the new dependencies. The extension part takes effect once the extension app is rebuilt; the daemon part once the daemon restarts.

## [2.22.16] - 2026-10-13

### Added
- **Every ownership envelope the extension writes names the worker that wrote it.** `mcpOwnedTabReceiptsV3` and `mcpOwnedTabsLocal` in `storage.local` now carry `writer`, the first eight hex characters of the worker id that the server log prints (`worker 88d445b4`). On 13.10.26 a receipt from `safari_new_tab` stopped resolving about a minute after it worked, while Safari kept running, and the profile's storage history held four browser-session epochs in five minutes, four envelopes of them written in the same millisecond. That reads as several live worker instances in one profile, each with its own `storage.session`, but an envelope could not say who wrote it. With `writer`, a read-only look at `LocalStorage.db` and its WAL shows it directly and lines up with the server log (#143). Hydration never reads the field. It takes effect once the extension app is rebuilt.

## [2.22.15] - 2026-10-10

### Security
- **A tool argument can no longer end the JavaScript string it is placed in and run as code in the page.** Sixteen places in `safari.js` that hold a tool argument escaped a single quote but not a backslash in front of it, so a value containing a backslash and then a quote (`\'`) closed the string literal and the rest of the value ran as page JavaScript. Seven of them belong to read-only tools that skip the tab-ownership check: `filter` in `safari_network_details` and `safari_extract_links`, `level` in `safari_console_filter`, `selector` in `safari_snapshot`, `safari_accessibility_snapshot` and `safari_extract_tables`, and `dbName` and `storeName` in `safari_get_indexed_db`. A client that allowed only read-only tools could therefore still run any script, in a tab it does not own. The others are `ref` in `safari_select_option` and the two react-select tools, the key in `safari_press_key`, the file name in `safari_upload_file` and `safari_paste_image`, and the first line of the text in `safari_replace_editor`. All of them now use the shared `escJsSingleQuote`, which escapes the backslash before the quote; the server's own tab-marker check escapes it too, and a test fails if a quote-only escape comes back. Reported privately on 2026-10-09.

## [2.22.14] - 2026-10-09

### Fixed
- **The screen-lock gate reads `IOConsoleLocked` too, and a failed probe now blocks native input.** The gate in front of every CGEvent path counted only `CGSSessionScreenIsLocked` and treated a probe that failed as unlocked. On macOS 27.0.1 the Root registry entry carries `IOConsoleLocked`, `true` while the console is locked and `false` once it is unlocked (both read on 9.10.26), so the gate now treats either key set to `true` as locked, and an `ioreg` probe that fails or returns an unreadable value keeps native input off instead of letting it through.
- **`safari_doctor` warns when the server is running on a node binary that no longer exists.** A Homebrew upgrade deletes the node that a long-running LaunchAgent daemon still executes, and System Settings cannot grant anything to a deleted file. On 9.10.26 a daemon started two days before node 26.9.0 was replaced by 26.11.0 went from 6/6 to 3/6 (Apple Events -1743, both helper permissions false) while doctor still said to enable the deleted path. Doctor now names the missing binary and says to restart the server on the current node first.

## [2.22.13] - 2026-10-07

### Fixed
- **A blank tab from `safari_new_tab()` takes commands by its receipt.** Safari leaves `url` off a blank tab, and the extension read the missing URL as no origin at all instead of the `about:blank` the receipt was minted on. Measured on 7.10.26 in a named profile: a fresh blank tab's receipt was refused on its first command, `safari_navigate` included ("receipt is not valid for this origin"), `getReceipt` could not rotate it ("Cannot issue a receipt for this tab URL"), and the tab could be neither used nor closed. A tab Safari shows no URL for now counts as blank; a receipt minted on a web origin still takes no page command there. Like 2.22.12, the change is in the Safari extension and takes effect once the extension app is rebuilt from this version.

## [2.22.12] - 2026-10-07

### Fixed
- **`safari_close_tab` closes its receipt's tab after the page moved the tab to another origin.** The extension let only `getReceipt` follow a receipt across origins, so a close of a tab that a redirect or a login bounce had moved was refused with "receipt is not valid for this origin". The rotation that refusal suggests works only when the new page has an http(s) origin: a tab that landed on a page without one, or on a page whose URL Safari does not show the extension, could not be rotated, and nothing could close it (claude.ai/new, 6.10.26: two tabs left open in a named profile). A close runs nothing in the page, so it now locates its tab the way `getReceipt` does; every other command stays bound to the receipt's origin, and a receipt the extension never issued still closes nothing. The change is in the Safari extension, so it takes effect once the extension app is rebuilt from this version ([Installing the Extension](README.md#installing-the-extension)).

## [2.22.11] - 2026-10-06

### Fixed
- **A page that mentions CSP is read like any other page; it is no longer taken for a blocked command.** The server read any result containing "Content Security Policy", "unsafe-eval", "trusted-types" or "Trusted Type" as the extension saying CSP had blocked it, so reading a CSP guide, a security blog or a GitHub issue about Trusted Types failed in a named profile with `Safari profile extension unavailable for "read_page"; refusing AppleScript fallback`, and without one ran the command a second time through AppleScript: a click on a link titled "Content Security Policy" clicked it twice, since the click's result quotes the link text. The extension never reports a CSP block in a result: every other command's failure arrives as an error. Only `safari_evaluate`'s own marker counts now, matched as the whole reply rather than anywhere in it, and the screenshot permission marker likewise.
- **In a named profile, an evaluate on a page whose CSP refuses every way to run a script string says so.** It failed with `Safari profile extension unavailable for "evaluate"`, which sent callers after an extension that was working: copilot.microsoft.com allows no eval, and its Trusted Types list leaves out the policies the extension creates, so the script cannot start there. The error now names the page's Content-Security-Policy and the tools that run no script string, such as `safari_read_page` and `safari_snapshot`, which still work on that page.

## [2.22.10] - 2026-10-04

### Fixed
- **On Node 24, a secondary instance no longer exits when its primary goes away; it takes the bridge port over as intended.** Node 24's bundled undici calls `socket.setTypeOfService()` on every HTTP/1.1 write, outside any catch. On macOS, a socket whose peer has just reset makes that call throw `EINVAL` from inside an I/O callback, where no try/catch around `fetch()` can reach it, so the process ended: a secondary's `/proxy-check` to a primary that had just exited killed the secondary instead of letting it take the port over (#140; the takeover test hit it twice on CI, Node 24 on the macOS runner). undici 8.8.0 ignores these errors (nodejs/undici#5547) and Node 24 never got that fix: measured on 2026-10-04, one `fetch()` calls `setTypeOfService` once on Node 24.21.0 and not at all on Node 26.10.0. The server now wraps `Socket.prototype.setTypeOfService` so that `EINVAL` alone is ignored, and a request to a peer that is gone fails the ordinary way, as a rejected `fetch()`. Type of service is a QoS hint, so skipping it changes nothing else.

## [2.22.9] - 2026-10-03

### Fixed
- **`safari_upload_file` and `safari_paste_image` reach the session's tab when it sits in another window of a named profile, and take a `receipt`.** Both carry the file through AppleScript, which proves the session's tab by its marker and looked for it only in the first window of the profile, while a profile can hold several and the Safari extension opens or picks the tab in any of them. In Google Business Profile the upload failed with "Tab tracking lost during runJSLarge" right after `safari_new_tab`, and again after `safari_switch_tab` with the receipt. Once the first window has no tab carrying the marker, the upload now asks the extension which window holds the tab (`get_tab_locus`, as `safari_native_click` does) and looks there; the marker still has to be found, and it is checked again inside the script. Both tools also accept the `receipt` every other tool takes, so a caller whose MCP session was re-initialised can name its tab.
- **`safari_upload_file`'s `verifyPreview` counts an SVG `<image>` preview.** Google Business Profile draws its preview as `<svg role=img><image href="blob:…">`, which the count skipped, so a real upload read as a ghost pickup and was escalated to a native file dialog, which added a second copy of the image. The upload script and the recount after it now share one counter.

## [2.22.8] - 2026-10-02

### Fixed
- **`safari_navigate_and_read` hands back the tab's new receipt when the page lands on another origin, as `safari_navigate` does, and so do run_script's `navigate` and `navigateAndRead` steps in a named profile.** The extension binds a receipt to the origin it was minted on, and only `get_tab_receipt` may move it to another one. `safari_navigate` rotates the receipt after a cross-origin load the caller asked for and returns the new one; the other three navigations did not, so the tab's next call, with the receipt the tab was opened with or with none, was refused ("receipt is not valid for this origin") until the caller ran `getReceipt` itself. All four now go through one rotation: the receipt the navigation carried is read before it waits, aliased to its replacement so callers that keep the old one still reach the tab, and returned in the result.

## [2.22.7] - 2026-10-01

### Fixed
- **A call that names no receipt keeps working after another client of the same HTTP daemon rotates the tab's receipt.** In HTTP-daemon mode (`SAFARI_MCP_HTTP`) each MCP client has its own current receipt, while the table that keeps a rotated receipt resolving to the one that replaced it is shared by the whole process. The current receipt went through that table only when it was stored, and was read back as stored. Once one client rotated a tab's receipt (`safari_navigate` to another origin, run_script `getReceipt`), the extension retired the old one, and a second client holding it as its current receipt had every call without a `receipt` refused ("this extension has no record of that receipt"): the page tools, `safari_close_tab`, and the marker the AppleScript fallback has the extension write into the tab. The same calls passing the old receipt worked. The current receipt is now resolved through the table whenever it is read. Separate stdio processes each keep a table of their own, so this does not reach a receipt another process rotated. `test/receipt-alias-shared-daemon.test.mjs` runs two clients of one daemon through the real tool handlers and the extension's receipt code over a fake Safari window.
- **A receipt rotation no longer takes another tab's receipt, and `safari_navigate` hands back the receipt of the tab it navigated.** Without a `receipt` argument, `safari_navigate` took the receipt it rotates from the session only once the page had loaded, and both it and run_script `getReceipt` left the receipt the extension rotates to be read again after their own waits (for the profile's extension worker, among others). A call running alongside that names another tab of the session makes that tab the current one, so the rotation re-minted that tab's receipt instead: `safari_navigate` handed it back as its own tab's, and when the other call came during the rotation's own wait, the first tab's receipt was also aliased to it, so every later call that passed the first tab's receipt acted on the other tab, and with the entry above so would every client holding it as its current receipt. Both now read the receipt once, when the call starts, and name it in every command they send. Covered in `test/receipt-alias-shared-daemon.test.mjs`.
- **A receipt keeps resolving however often its tab has been rotated since.** Every rotation added a link to a chain the server follows for at most eight links, so after a handful of cross-origin navigations in one tab (`safari_navigate` rotates the receipt at every origin it leaves) the receipt the tab was opened with, which callers keep passing, was refused ("this extension has no record of that receipt"), and so was every call without a receipt from another client that held it. Every rotation now points all of the tab's older receipts straight at its newest one. Covered in `test/receipt-alias-shared-daemon.test.mjs`.
- **A call keeps its tab when another client rotates the tab's receipt while the call waits for the Safari extension.** A call reads the receipt it names, or the session's current one, when it starts, and may then wait: in a named profile, until Safari's suspended extension worker is back. A rotation by another client of the same HTTP daemon in that time retired the receipt, and the call was refused ("this extension has no record of that receipt"). The receipt is now looked up again when the command is sent, `safari_navigate` judges whether the tab left its receipt's origin by that receipt, and a rotation records the receipt it actually replaced, so the client that rotated first keeps its new receipt. Covered in `test/receipt-alias-shared-daemon.test.mjs`.

## [2.22.6] - 2026-10-01

### Fixed
- **A tab opened, closed or moved before the session's tab while a page loads no longer takes that page's probes, its marker or navigate's `set URL`.** Without `SAFARI_PROFILE` (and for `safari_click_and_wait` and `safari_fill_and_submit` in any mode), the steps that pin their scripts to `window id N` still addressed the session's tab by its index in that window, and AppleScript has no tab id. `newTab()` polled its new tab, stamped the session's identity marker on it and read its URL by the index its creation script reported. `navigate()`, `reload()`, `goBack()`, `goForward()`, `navigateAndRead()`, `clickAndWait()`, `fillAndSubmit()` and `scrollToElement()` proved the tab once by its marker, then ran `set URL`, the click or history move, the load polls and the re-stamp by that index. A tab the user opened before it meanwhile (a link opened in a new tab lands right after the tab it came from), a tab closed to its left and another opened, or another session's tab cap closing its oldest tab shifted the session's tab, and those scripts reached the tab now at its old index: `set URL` navigated the user's tab away, and the marker made it the session's, so every later write went there and every close path could close it. Now every script of those steps proves the tab again inside itself before it touches it, in one of three ways. First, by the session's marker on the tab, checked in the same `do JavaScript` that acts. Second, by the marker on another tab of the window; the script then acts there and the step follows the tab, so a tab opened or closed before it no longer fails a step whose page still carries the marker. Third, only when no tab of the window carries the marker: by the page being a document the step's own load brought (newer than the moment the step started its load), in a window that still looks the way the last script that proved the tab saw it. That means the same window, the same tab count, the tab selected or not as before, and the same URLs, compared considering case, in the three tabs before it. The third proof never takes a page carrying another session's marker. It is not used while a tab to the right of the session's does not answer, since that tab may be the session's, moved; the poll retries instead. It never serves the scripts that run before the step's load, which need the marker: `set URL` and navigate's two retried `set URL`s, the click, `history.back()`/`forward()`, `location.reload()` and a scroll step. Those scripts also stamp the page they are about to leave, so a page the back/forward cache brings back still carries the marker, and `goBack()`/`goForward()` stamp the page they land on in full. A page where no script runs, such as the Start Page, proves nothing. A page script that throws in a proven tab no longer reads as a lost tab or runs a second time. The load polls stamp a page that lost the marker, the script that makes a tab stamps it while it is still the blank page it made, and a blank `newTab()` opens `about:blank` rather than Safari's new-tab page, where no marker can go. The search for the marker gives each tab a second, and the first check ends the script when its tab does not answer within the call's own budget. So a tab that does not answer (an open dialog, a hung page) can no longer hold up the helper that every session shares, or let an abandoned script act minutes later. When nothing proves the tab, the step touches no tab after that and fails with "Tab tracking lost", and the error says that a URL the step had already loaded, or a click, submit or history move it had already made, happened in the session's tab. A `newTab()` that fails this way leaves the session's state on the new tab, as before, and stamps no other tab. `goBack()`, `goForward()`, `navigateAndRead()`, `clickAndWait()` and `fillAndSubmit()` now stamp the page a cross-site load brings when it arrives before their wait ends; they used to leave it unmarked, and the next call failed with "Tab tracking lost". Their wait still ends at the first complete page, which can be the page being left, so a slower load stays unmarked as before. `fillAndSubmit()` clicks its submit button in the tab its polls watch, and a step keeps the marker its own scan proved even when a parallel call of the same session changes the session's. The trade-off is this. Each of the following fails the step closed, and the session loses that tab, which stays open: a tab opened, closed or selected in that window, or a URL change in one of the three tabs before the session's, between a load that cleared the marker and the next poll; a cross-origin load that started more than a second before the step's write (a previous call's click, the page's own redirect) and commits while `clickAndWait()` or `fillAndSubmit()` waits; a page the back/forward cache restores that the session never stamped (one from before it took the tab). A Cmd+T or another session's new tab at any other time does not, since the marker proves the tab. Not caught: in that gap, while the window's fingerprint matches, any page at the session's index whose document started loading after the step's write less a second passes. That covers a tab created in the session's place and a tab shifted into it (the session's tab closed, or dragged right), including one that reloaded. The age test compares Node's wall clock with WebKit's time origin, so a wall-clock step back of more than a second during a step refuses the session's page, and a sleep during it widens what passes. The proof and the action are still two Apple events of one script, so a tab moved in the milliseconds between them still shifts it. `test/newtab-window-proof.test.mjs` opens, closes, selects and moves tabs before the session's tab at each step, over a fake Safari whose Start Page runs no page script, whose documents have an age and whose back/forward cache restores documents, and `test/fake-safari-scripts.mjs` answers the new scripts only in the exact form safari.js writes them.
- **A marker scan whose answer does not name the window it scanned proves no tab.** Without `SAFARI_PROFILE`, `_scanForMarker()` took such an answer as a tab index in whichever window was in front when the next script ran, so a navigation's `set URL`, its load polls and its re-stamp could follow it into a tab of the user's. It now reads as a scan that could not complete: the session keeps its marker, and the step refuses with "Tab tracking lost". The test fakes now run the marker scan and the one-script close in the exact form safari.js writes them, with the embedded marker check run against each tab's page (`test/fake-safari-scripts.mjs`).
- **After `safari_switch_tab` picks a tab whose page took it somewhere else, the session keeps working in that tab.** When the Safari extension served the switch, the server recorded the URL the extension reported for the tab as the session's current page. A page moves its tab by itself (a redirect, a login bounce, a clicked link), so that URL can be one the session never registered, and for a tab on another origin the extension hands back no receipt, since a receipt stays on the origin it was minted on. The ownership guard judges a write by that URL: without `SAFARI_PROFILE` always, and in a named profile when the session holds no receipt, as after a switch to a tab on another origin. Those writes (`safari_click`, `safari_fill`, `safari_evaluate`, `safari_navigate` and the rest) were refused ("current tab (…) was not opened by this MCP session"), and in a named profile so was the argument-free run_script `getReceipt`, the documented recovery after a redirect, although the extension had just proven by the tab's id that the session owns the tab. After a switch the extension served, the URL is now left unknown, as run_script `switchTab` already leaves it. A switch the AppleScript fallback served still records the page AppleScript read, so the guard judges writes there as before, and adoption with `SAFARI_MCP_ALLOW_USER_TABS` (#92) is unchanged. `test/switch-tab-redirected-tab.test.mjs` runs the extension's own switch and receipt code over a fake Safari window under the real tool handlers, in both modes. No extension change.
- **`safari_navigate` hands back a fresh receipt only when the tab lands off the origin its receipt is valid on.** It compared the landed page with the URL the server held for the session's current tab, and that URL can belong to another tab (when the call names its tab by `receipt`, as `safari_new_tab` advises for every call), be stale (a navigation the Safari extension served leaves it on the page the tab left) or, since the entry above, be unknown (after a switch the extension served). So a navigation that stayed on the receipt's origin could still count as leaving it, and rotated the receipt anyway. The receipt the caller kept then stopped working for any other MCP process and after a daemon restart, and after nine such rotations for this process too ("this extension has no record of that receipt"). The server now remembers the origin each receipt is valid on, from the extension's replies that carry one, and compares the landed page with that. The URL it held is only the fallback for a receipt it has not seen. Covered in `test/switch-tab-redirected-tab.test.mjs`. No extension change.
- **A session with no tab of its own no longer writes to the tab you are looking at.** The ownership guard in front of the AppleScript fallback asked whether a tab had been opened yet of two sets that hold every session's tabs, and through `~/.safari-mcp/owned-tabs.json` every process's. Once any session on the machine had opened a tab (another client of the HTTP daemon, another stdio process, the same agent before an MCP reconnect or restart), a session that had opened or claimed none passed it. With the extension absent or failing, its `safari_click`, `safari_fill`, `safari_evaluate`, run_script steps and native input then ran in the front document, which is your tab. `safari_navigate` and `safari_navigate_and_read` did it even on a clean machine: they registered their destination as owned before the guard ran, and a refused call still left it in `owned-tabs.json`. The guard now decides from the session's own state (a tab it opened, claimed or adopted, or a receipt passed with the call), the rule the extension already applied on its own path, and a navigation claims its destination only once the guard has passed. Reading the page in front stays allowed. After a reconnect or restart, pass the tab's `receipt` with the call or to `safari_switch_tab`; the error says so. `safari_navigate_and_read` now honours the `receipt` it already declared.
- **A run_script `newTab` step with a URL no longer locks the rest of the batch out of the tab it opened.** Without `SAFARI_PROFILE`, the step opened its tab through AppleScript and claimed nothing for it, where `safari_new_tab` claims the URL it opens. The page it opened became the session's current URL, so the next step that writes (`navigate`, `click`, `fill`, `evaluate`, …) was refused on the session's own tab with "current tab (…) was not opened by this MCP session"; only a blank `newTab` got through, having no URL to check. Once it has opened the tab, the step now does what `safari_new_tab` does: it claims the URL it asked for (and that URL's `https://` form when it has no scheme, as a `navigate` step does) and keeps it as the session's current URL, so the batch goes on in its tab after a redirect too. It claims nothing the page redirected to, since the site chose that URL, not the caller. A `newTab` step that fails claims nothing; it used to mark a blank tab as opened before it ran. `test/fresh-session-tab-guard.test.mjs` runs such batches through the real handler and `safari.runScript()` over a fake Safari window.
- **The tabs a run_script `newTab` step opens now count toward the tab cap and close when the MCP server exits.** Without `SAFARI_PROFILE`, the step opened its tab through AppleScript and recorded nothing, unlike `safari_new_tab`. The per-session tab cap counted none of a batch's tabs, so seven `newTab` steps and one `safari_new_tab` left eight tabs open, where seven `safari_new_tab` calls leave six. Shutdown cleanup and the memory-pressure sweep close only the tabs the server has recorded, so a batch's tabs stayed open after the MCP process ended. A `closeTab` step released nothing either, so the URL the tab was opened on stayed claimed in `~/.safari-mcp/owned-tabs.json` for 30 minutes after it closed. A `newTab` step now opens its tab the way `safari_new_tab` does. When the session already has its full cap of tabs (`MCP_MAX_TABS`, default 6), the step first closes the session's oldest tab and names it in its result (`evictedTab`, `note`). It records the new tab by the identity marker AppleScript stamps on it, so the cap, cleanup and the sweep can count and close it. A `closeTab` step now forgets a tab AppleScript opened and releases its URL, as `safari_close_tab` does. Covered in `test/fresh-session-tab-guard.test.mjs`.
- **A tab the session switches back to by index still counts toward the tab cap, closes when the server exits, and is forgotten when it closes.** Without `SAFARI_PROFILE`, a run_script `switchTab {index}` step runs through safari.js `switchTab()`, and so does `safari_switch_tab {index}` once the extension fails. `switchTab()` stamped a fresh identity marker on the tab even when the tab already carried one of the session's own. The server records each tab AppleScript opens by the marker stamped on it then, and finds the tab by that marker to close it, so after a switch back to one of the session's tabs nothing found that tab any more. Shutdown cleanup left it open. The tab cap and the memory-pressure sweep dropped it from the count as gone and left it open, so it no longer counted toward `MCP_MAX_TABS`. `safari_close_tab` and a run_script `closeTab` step closed it but forgot nothing, so its record stayed and the URL it was opened on stayed claimed in `~/.safari-mcp/owned-tabs.json`. A switch now keeps the marker a tab already carries when it is one of the session's own. A tab that carries none gets a fresh marker, as before, when `safari_wait_for_new_tab` claims it or `safari_switch_tab` adopts it, and a tab adopted from the user still gets a fresh adoption marker at every switch, so a switch never puts one marker on two tabs. The page reads the marker the tab keeps, and a page can write anything after the session's prefix, so only a whole marker counts, letters, digits and `_` as the session mints them, and the server checks the page's answer again: a quote in a marker would end the AppleScript string that every later marker scan puts it in. A tab whose marker is not whole gets a fresh one, as before, and a switch whose page answers with such a marker is refused. A tab recorded again under the same marker, as when `safari_wait_for_new_tab` takes one of the session's tabs that navigated while it waited for the new one, now keeps one record, and the URL it left is released. `test/fresh-session-tab-guard.test.mjs` switches between the session's tabs through the real `safari_switch_tab` and run_script handlers and safari.js over a fake Safari window, then runs shutdown cleanup, the tab cap, the sweep and both closes; `test/ownership-state.test.mjs` records a tab again.
- **`safari_wait_for_new_tab` no longer takes a tab another MCP session marked.** Without `SAFARI_PROFILE`, its AppleScript claim (`switchTab()` with `claim`) took any tab and stamped the claiming session's own marker on it, over a marker another session had put there: another client of the HTTP daemon, or the server before a restart. That session lost its tab to the claiming one. A tab it had adopted from the user with `SAFARI_MCP_ALLOW_USER_TABS` lost the adoption marker that keeps it from being closed, so the claiming session's tab cap, memory-pressure sweep, shutdown cleanup or `safari_close_tab` could close the user's tab. A claim now refuses a tab that carries another session's marker, whether the session opened or adopted it ("Tab safety: refusing to claim tab N"). A claim given the URL its listing saw (`expectUrl`) also checks, in the page and before it stamps anything, that the tab still shows that page: a tab that closed to its left in between had slid another tab, the user's included, under the index. Covered in `test/fresh-session-tab-guard.test.mjs`.
- **A tab that opened before `safari_new_tab` or a run_script `newTab` step failed is now the session's own.** Without `SAFARI_PROFILE`, AppleScript's `newTab()` makes the new tab the session's current tab as soon as the tab exists, and it can still throw after that, for example when its last read of the page times out. Neither `safari_new_tab` nor the step then claimed or recorded the tab. The session's next write was refused in its own tab with "current tab (…) was not opened by this MCP session", run_script replaced the `newTab` step's real error with that refusal, and the tab escaped the tab cap and shutdown cleanup. Both now claim and record the tab once `newTab()` reports the marker it minted for it, which it does only when the tab exists, and still report the error. A `newTab` that failed before its tab existed claims nothing.
- **A tab you let the session adopt is no longer closed because a new tab opened at the same moment.** With `SAFARI_MCP_ALLOW_USER_TABS` and without `SAFARI_PROFILE`, `safari_new_tab` took the session's marker after `newTab()` returned for the marker of the tab it had opened. When a `safari_switch_tab` of the same session adopted one of your tabs while the new tab was still loading, your tab was recorded among the tabs the session opened, and the tab cap, the memory-pressure sweep or shutdown cleanup then closed it. The tab is now recorded by the marker `newTab()` reports for the tab it made, not by the session's marker after the call, and those three never close a tab that carries an adoption marker.
- **Tab closes within one server process now take turns.** Without `SAFARI_PROFILE`, `closeTabByMarker()` checks a tab's marker and closes the tab in one AppleScript, but as two AppleEvents, and a close sent between them renumbered the window, so the close could land on the tab behind the one it checked, which could be yours. Two tab-cap evictions at once could do it, and so could an eviction next to `safari_close_tab`; with run_script `newTab` steps now enforcing the cap, a batch could too. Tab-cap evictions, the memory-pressure sweep, shutdown cleanup, `safari_close_tab` and run_script `closeTab` now run one at a time within a server process, which covers every client of one HTTP daemon (`SAFARI_MCP_HTTP`).
- **Closing a tab no longer takes the claim away from another open tab on the same URL.** A close released the URL the tab was opened on even when another tab the server had recorded, of the same session or of another client of the HTTP daemon, was open on it, and that tab's next write was refused with "not opened by this MCP session". A close now keeps the URL while another recorded tab was opened on it; a URL a tab only navigated to is still released, as before. For a URL with no scheme the close also releases the `https://` form that was claimed with it.
- **`safari_wait_for_new_tab` claims the tab that opened, not a tab of the user's that navigated or moved while it waited.** When AppleScript served the tool (the extension absent or failing), it took the first `index:url` pair it had not seen before once a poll had more tabs. A tab of the user's in the same window that had navigated during the wait came before the new one: the session stamped its own marker on it, later writes went there, and `safari_close_tab`, the tab cap and the shutdown cleanup would close it. A new tab still on about:blank was found again by its index, which by then could name a tab of the user's that had slid into its place. Now a new tab is one on a URL no listing of the wait showed, in a listing where every earlier tab is still there on its URL, in order. A new tab not claimed yet (still on about:blank, not matching `urlContains` yet, or refused) stays new while the window's other tabs only navigate in place, or only close and none next to it, as long as no other tab joins it on its URL; it is claimed once it can be. Any other change makes the listing the new baseline: when a tab changed as a tab opened, or a new tab shows another tab's URL, either could be the new one by URL, so the tool claims nothing rather than guess, and its TIMEOUT reply says a tab opened that it did not claim. A tab that left the window and came back is not new. A tab AppleScript listed is claimed through AppleScript at once, not after the extension's `switch_tab`, which numbers its own window and could hold the claim for 30 s while another tab slid under the index. The AppleScript claim names the URL its listing saw (`switchTab`'s `expectUrl`), and a switch the extension serves must land on the tab it listed. A claim refused with `otherSession` (a tab another session opened) or `moved` (another tab under the index) skips that tab, and the wait goes on. AppleScript gives tabs no id, so the comparison is by URL. A listing the extension answers is compared by its `safeUrl` (origin and path): the tool read a `url` field those listings do not have, so it told their tabs apart by index alone, and `urlContains` failed with a TypeError once a tab opened.
- **Without the Safari extension, `safari_wait_for_new_tab` watches the window the session's own tab is in.** Its first AppleScript listing pinned whichever window was in front. When the user's window was in front as the wait began, or came to the front before the extension stopped answering mid-wait, the wait watched the user's window: the popup the session's page opened was never seen, and a tab the user opened there was claimed as the session's. It now proves the session's tab by its marker in the window in front, as every other step does, and watches that window by id. A session whose tab is not there, or that has no marker to find it by, gets "Tab safety" and nothing is claimed, with the cause (no marker, a scan Safari did not finish, or the tab in another window) and what to do; a wait that saw a tab open before its listing failed says so. A session with no tab of its own yet still watches the window in front.
- **A tab that its page took to another origin gets a working receipt back through the step the refusal advises, with or without `SAFARI_PROFILE`.** The extension binds a receipt to the origin it was minted on, and only `get_tab_receipt` may follow its tab to another one. When the page moves the tab by itself — a clicked link, a JS or server redirect, a login bounce — the next call carrying the receipt is refused ("receipt is not valid for this origin"), and the server advises rotating it with a run_script `getReceipt` step. Without a profile, `safari_run_script` runs safari.js's legacy action table, which had no `getReceipt`: the step came back "Unknown action: getReceipt" and the batch carried on. `safari_navigate` and `safari_switch_tab` refuse the same receipt before they run, so a session that passes receipts had no way to get a receipt valid on the tab's new origin, short of `safari_new_tab`, which leaves the page behind. The step now goes to the extension's `get_tab_receipt`, as it does in a profile. It never falls back to AppleScript, and one that fails stops the batch, as a failed `switchTab` does. Without a profile it has to name its tab's receipt, since the batch's own AppleScript `newTab` and `switchTab` leave the session's receipt naming a tab the batch has left. The server's ownership check now leaves a `get_tab_receipt` that names its receipt to the extension, as a profile already does: without a profile it judged the rotation by the URL safari.js held for the tab, which after a redirect during an AppleScript load is one the session never registered. The same change lets `safari_navigate` without a profile return the fresh `receipt` its description promises when it takes a tab, named by its receipt, to another origin; the check had judged that rotation by the URL the tab left, which the navigation had just released. The advice itself put the receipt beside `"action"`, where the tool's schema drops it, so in a profile the step rotated whichever tab the session had used last, and after a reconnect it was refused; it now reads `{"action":"getReceipt","args":{"receipt":"<old receipt>"}}`. A step whose receipt is not one — the advice's `<old receipt>` left in, a token cut short — is now refused; in a profile it rotated the session's current tab instead. The rotation sends the extension the receipt it then aliases, resolved through earlier rotations: a call running alongside can no longer make the step rotate another tab, and in a profile a step that names no receipt now follows a rotation another session made of the session's current receipt, instead of being refused. The extension's origin binding is unchanged, and `getReceipt` still issues a receipt only to the holder of an earlier one for that tab or to the session that owns it. `test/receipt-rotation-default-mode.test.mjs` runs the extension's own receipt checks, `get_tab_receipt` handler and index switch under the real tool handlers and safari.js's `runScript()`, and follows the refusal's advice through the tool's schema in both modes. No extension change.

## [2.22.5] - 2026-09-30

### Fixed
- **A tab the session opens or navigates stays its own when the user brings another Safari window to the front while the page loads.** Without `SAFARI_PROFILE`, safari.js addressed every AppleScript to `front window`, which Safari resolves again for each script. `newTab()` made the tab in one script and read `count of tabs` in a second. Then, while the page loaded (up to 10 s), it polled the tab, stamped the session's identity marker on it and read its URL in more scripts. All of them used that index and skipped the marker check, since the page carried no marker yet. Once the user brought another window forward, those probes, the marker and the URL read went to the tab at that index in the user's window. A tab the user opened between the first two scripts took them in the same window. The marker then made the user's tab the session's own: `resolveActiveTab()` found it there, and later clicks, fills, evaluates and navigations ran in it. `safari_new_tab`'s AppleScript fallback and run_script `newTab` both went through this. `navigate()`, `reload()`, `goBack()`, `goForward()`, `navigateAndRead()`, `clickAndWait()`, `fillAndSubmit()` and `scrollToElement()` had the same gap. They prove the session's tab once by its marker, then act on its index across several scripts, `set URL`, the load polls and the re-stamp among them. A window brought forward mid-load took those steps into the user's window, where `set URL` navigated the user's tab away. Now the script that makes a tab also reports its window's id and the tab's index there, read off the tab it made, and every later script of `newTab()` addresses `tab N of window id W`. The marker scan reports the window it scanned. The steps above, `runJS`, `runJSLarge` and the helper injection address that window, and `navigateAndRead()` proves its tab once, as `navigate()` does. A stamp with no proven window marks nothing. A new tab that cannot be proven gets no marker, and `safari_new_tab` fails with "Tab tracking lost". That happens when Safari reports no window and index for the tab, or when the tab closes, its window closes or its page stops answering before the marker is on it; in the last three cases the error keeps what Safari said. The user's current tab stays current and nothing is activated, as before. A later call still looks for the session's tab in the front window, as before. If the tab is in another window, that call refuses and drops the tab's marker, so later calls also refuse until `safari_new_tab` or `safari_switch_tab` re-anchors. `test/newtab-window-proof.test.mjs` runs safari.js's `newTab()`, `navigate()`, `reload()`, `goBack()`, `goForward()`, `navigateAndRead()`, `clickAndWait()` and `runJS` over a fake Safari with two windows, and brings the user's window forward at each step.
- **`safari_wait_for_new_tab` no longer takes a tab of the user's other window for the one that opened.** Without `SAFARI_PROFILE`, when the extension did not serve it, the tool listed `every tab of front window` before the wait and again at every poll. Once a poll had more tabs, it took the first tab it had not seen and claimed it with `switchTab(i, { claim: true })`, which stamps the session's own marker on `tab i of front window`. When the user brought a window with more tabs to the front during the wait, one of their tabs looked new and became the session's tab. Later writes went there, and `safari_close_tab`, the tab cap and the shutdown cleanup would close it. Comparing a listing the extension answered with one AppleScript answered caused the same thing, because the two number tabs differently. Now AppleScript lists the window its first listing read, by id (`listWindowTabs`), and claims the new tab in that window. A listing from the other source starts the comparison over. AppleScript never claims a tab that only the extension's listing saw; that call fails with "Tab safety". `test/wait-new-tab-window.test.mjs` runs the tool's handler and safari.js's listing and claim over a fake Safari with two windows.
- **A close proves the tab it closes in the same script that closes it.** Without `SAFARI_PROFILE`, `closeTab()` found the session's tab with one AppleScript (the marker scan), counted the window's tabs with a second, and closed `tab N of front window` with a third. `safari_close_tab`'s fallback and run_script `closeTab` go through it. The per-session tab cap, the memory-pressure sweep and the shutdown cleanup ran `findTabByMarker()` and then, several awaits later, `closeTab(N)`. A close in between renumbered the window: another eviction, the extension closing a tab, the user, or a popup. Another front window renamed it. Either way, by the time the close ran, the index could name the user's tab. That tab was then closed, or blanked when it was its window's only tab. The new `closeTabByMarker()` finds the tab carrying the marker and closes it, or blanks a window's last tab, in one script. That script still sends the marker check and the close as two Apple events, so a close another process lands between them can still shift the index (two instances cleaning up at the same moment); the gap is one event wide instead of several scripts. A tab it could only blank no longer counts as closed. When an AppleScript close fails, for example on a page that never answers, the tab cap stops there instead of spending a timeout on every tracked tab. `closeTab()` with no index, the tab cap, the memory sweep and the shutdown cleanup all close through it, and it never closes a tab adopted from the user. `test/close-by-marker.test.mjs` runs the close paths of safari.js and index.js over a fake Safari with two windows, while the user's tabs renumber and their window comes to the front.
- **`navigate()` keeps its tab after reloading a page over http.** `navigate()` started the background click-helper injection before it re-stamped the page it loaded. The injection found the session's tab with a marker scan of its own. On the path that loads a blocked https page again over http, it ran while that load had cleared `window.name` (the page is on another site). It found no marker, dropped the session's marker, and the re-stamp that followed stamped nothing, so the next call failed with "Tab tracking lost". A late pgrep answer could reorder the two on any cross-site navigation, and a window the user brought forward during the load failed the scan too. The injection now starts only after the re-stamp, and goes into the tab the navigation proved, behind the marker check, without a scan. Covered in `test/newtab-window-proof.test.mjs`.
- **The AppleScript fallback acts on the tab the Safari extension opened or picked, not on the last tab AppleScript opened.** Without `SAFARI_PROFILE`, safari.js finds the session's tab by an identity marker before its index or URL, and only its own AppleScript `newTab`/`switchTab` set one. When the extension served `safari_new_tab`, `safari_switch_tab`, `safari_wait_for_new_tab` or run_script `newTab`/`switchTab`/`getReceipt`, the server moved safari.js to the new tab's index but left the marker naming the tab AppleScript had opened before. The next call without a receipt whose extension attempt failed ran its AppleScript fallback on that older tab, and `safari_close_tab` closed it — even a tab adopted from the user with `SAFARI_MCP_ALLOW_USER_TABS`, which is never closable. A tab the extension opens or picks now replaces the marker, index and URL together, and a URL the server does not track is left unknown instead of naming the previous tab. `safari_close_tab`'s fallback also forgets the tab it actually closed. `test/extension-tab-marker.test.mjs` runs the real server paths and safari.js's tab resolution over a fake Safari window.
- **A session whose tabs the Safari extension opened no longer falls back to the user's tab once it loses track of its own.** Without `SAFARI_PROFILE`, safari.js stops falling back to the front document — the tab the user is looking at — once a session has owned a tab, but it counted only tabs its own AppleScript `newTab`/`switchTab` had opened. A session whose tabs the extension opened still fell back, and closing its current tab through the extension got it there two ways: `safari_close_tab` left safari.js tracking the closed tab by index and URL, so the index named whichever tab had shifted into its place, and run_script `closeTab` cleared both, which sent the fallback to the front document. The next call without a receipt whose extension attempt failed — a timeout, a CSP-blocked evaluate — read that tab or ran its script there. A tab the extension opens or picks now counts as the session's own, `safari_close_tab` forgets the tab the extension closed, and the fallback fails with "Tab tracking lost" instead. A session that never opened a tab still reads the page in front of the user. `test/extension-tab-fail-closed.test.mjs` runs the real server paths and safari.js's `runJS` over a fake Safari window.
- **The AppleScript fallback no longer closes or claims a tab it cannot prove is the one the call named.** Without `SAFARI_PROFILE`, AppleScript can prove a tab only by the identity marker stamped on it, the rule the tab cap and shutdown cleanup already follow (#112). The close and switch paths guessed instead. `safari_close_tab`'s fallback and run_script `closeTab` found their tab through `resolveActiveTab()`, which, with no marker (a tab the extension opened never carries one), answered with a URL-prefix match, a domain match or the bare index: a user's tab on the URL or domain the session's tab had left, or whichever tab had shifted into its place. `safari_close_tab` with another tab's receipt closed the session's current tab instead; run_script `closeTab` with an `index` closed whatever tab sat there, while the ownership guard checked the current tab; and a switch by receipt alone (`safari_switch_tab`, run_script `switchTab`) claimed tab `NaN` under a marker stamped on no tab. A close now proves its tab by the marker alone, an `index` has to name that marked tab, and a close or switch that names its tab by receipt never runs through AppleScript, because only the extension can tell which tab a receipt names. These calls now fail instead ("Tab safety", or "Tab tracking lost" when no tab carries the session's marker), and a tab the extension opened closes only through the extension, not through the AppleScript close in the first entry above. A run_script `switchTab` step without a usable index stops the batch, so the steps meant for the other tab do not run in the current one. An unmarked front document stays readable for a session that owns no tab. `test/fallback-tab-proof.test.mjs` runs the real server paths and safari.js over a fake Safari window.
- **run_script `closeTab` no longer closes a tab adopted from the user.** A tab adopted with `SAFARI_MCP_ALLOW_USER_TABS` is never closable, but only `safari_close_tab` was refused on one: the ownership guard knew a run_script `closeTab` step as `run_script:closeTab`, not as a close, and let it close the adopted tab. The step is now checked as a close. Covered in `test/fallback-tab-proof.test.mjs`.
- **A close that names a receipt the server cannot parse is refused instead of closing the session's current tab.** `safari_close_tab` (with or without `SAFARI_PROFILE`) and run_script `closeTab` (in a named profile) fell back to the current tab's receipt whenever the receipt they were given did not parse: the `<old receipt>` placeholder of the getReceipt advice pasted as it is, a token cut to fewer than 24 characters, one with whitespace or quotes around it, or a page URL in the deprecated `url` parameter. The extension then closed the tab the caller was still working in, not the one it named. The refusal meant for such a receipt ("Tab safety: invalid tab receipt") fired only when the current tab had no receipt. Only the session's own current tab could close this way; a tab adopted from the user was refused. Both paths now refuse and close nothing, as `safari_switch_tab` and run_script `switchTab` already did, and a refused `closeTab` step stops the batch ("Tab safety: closeTab requires an extension-issued receipt"). A close that names no receipt, or an empty one, still closes the current tab. `test/close-tab-unparseable-receipt.test.mjs` runs the real tool handlers with the extension's receipt resolver and close over a fake Safari window, in both modes.
- **In a named profile, a run_script `closeTab` step whose `index` is not a tab number is refused instead of closing the current tab.** The step dropped an index of 0 or one that is not a number (`"abc"`), and sent -1 or 1.5 on to the extension, which ignores an index that is not a positive integer. Either way the close carried only the current tab's receipt, and that tab closed. Such an index is now refused ("Tab safety: closeTab index must be a positive integer when provided") and stops the batch. run_script `switchTab` already refused one, and so does `closeTab` without `SAFARI_PROFILE`. A `null` index still means none. Covered in `test/close-tab-unparseable-receipt.test.mjs`.
- **The AppleScript fallback acts on a tab the Safari extension opened or picked only once it has proven the tab is the session's, and closes none without that proof.** Without `SAFARI_PROFILE`, safari.js tracked such a tab by the index and URL the extension reported, with no identity marker, and finding it again was a guess. With no URL (a blank `safari_new_tab`), `resolveActiveTab()` returned the index unchecked, and `runJS`, `runJSLarge`, `navigate` and `closeTab` acted on whatever tab sat there, as did the paths that read the index directly (`goBack`, `goForward`, `reload`, `clickAndWait`, and the tab fronting that native input and screenshots use). That was one of the user's tabs once they closed a tab to its left, or the front window's when the extension had opened the tab in another window, so `safari_close_tab`'s fallback after a failed extension close could close the user's tab. With a URL, the lookup took any tab whose URL starts with it (every page under a site root), then any tab whose URL merely contains its domain, and a session without a marker had only the guard that refuses tabs another MCP session marked, so nothing checked the tab when the script ran. Now the extension, which knows the tab by its id, writes a fresh session marker into it (the new `mark_tab` command) when AppleScript first needs the tab, and again after a cross-site load has cleared `window.name`; safari.js acts only on the tab a scan finds carrying that marker, and without one every path refuses with "Tab tracking lost" instead of guessing. A `receipt` passed to a tool that names another tab now moves the fallback to that tab: before, it ran in the session's previous tab, or, for a session re-initialised after a reconnect, in the front document, the tab the user is looking at. A session that never opened a tab still reads the page in front of the user. `test/extension-tab-proof.test.mjs` runs the real tool handlers, `extensionOrFallback` and safari.js's `runJS`, `runJSLarge`, `navigate`, `closeTab` and tab fronting over fake Safari windows. Manifest 2.10.26 — rebuild the extension app to pick it up. An older build writes the marker through `evaluate`, which a strict CSP (github.com's) refuses, and on such a page the AppleScript fallback now refuses too.
- **A switch by index no longer claims a tab the session cannot show it opened.** Without `SAFARI_PROFILE`, run_script `switchTab {index}` runs through safari.js `switchTab()`, and so does `safari_switch_tab` once the extension fails. It stamped the session's identity marker on whatever tab sat at that index, the user's included, and from then on the marker made the tab the session's own: later writes went there, and `closeTab()`, which proves a tab by that marker, could close it. run_script checked nothing first (`switchTab` is exempt from the ownership guard), and `safari_switch_tab` checked only the target's URL, which the user's tab passes when it shows a page the session also opened. `switchTab()` now claims only a tab that already carries a marker of this session. Every marker a session stamps starts with the session's own marker id, whether on a tab it opened, one it switched to or adopted, or one the extension marked for it, so a session still moves between its own tabs by index wherever the user has dragged them. One script in the page checks the marker, reads the tab's title and URL, and only then stamps it, so a tab closed or dragged in between is not claimed in place of the proven one, and a switch that fails leaves the tab and the session as they were. A tab the extension opened carries a marker only once AppleScript has needed it as the current tab, so when the extension is connected, run_script hands it a `switchTab` that AppleScript cannot prove: the extension knows its tabs by their id. Any other tab is refused ("Tab safety"), and a refused run_script `switchTab` stops the batch, so the steps meant for that tab do not run in the current one. A session re-initialised after a reconnect or a restart has a new marker id, so AppleScript cannot prove the tabs it opened before either: open a new tab, or pass the receipt of a tab the extension opened to `safari_switch_tab`. With `SAFARI_MCP_ALLOW_USER_TABS`, `safari_switch_tab` still adopts the tab (#92), and now records as adopted the tab it actually claimed, even when the URL check passed, so `safari_close_tab` also refuses the user's tab on a URL the session owns; run_script `switchTab` never adopts. `safari_wait_for_new_tab` still claims the tab it saw open. `test/fallback-tab-proof.test.mjs` runs the real tool handlers and safari.js's `switchTab()` and `runScript()` over a fake Safari window that runs their page JavaScript for real. No extension change.
- **A tab adopted from the user can no longer be closed once it navigates to a URL the session owns.** With `SAFARI_MCP_ALLOW_USER_TABS`, an adoption (#92) was recorded by the tab's URL, while `safari_switch_tab` stamped the adopted tab with the same identity marker the session's own tabs carry. `safari_close_tab` and run_script `closeTab` refused only when the current URL was an adopted one, and without `SAFARI_PROFILE` the AppleScript close proves a tab by that marker alone. So once `safari_navigate` had taken the adopted tab anywhere, since every destination is registered as owned, the refusal let the close through and AppleScript closed the user's tab. The URL record also misfired the other way: adopting a page made every tab on it unclosable, the session's own included, and counted the URL as owned, for every session of an HTTP daemon. An adopted tab now carries a marker family of its own (`MCP_A<markerId>_`), kept in the session's state and never by URL. `safari_close_tab`, run_script `closeTab` and safari.js `closeTab()`/`closeOwnTab()` refuse a tab carrying it wherever it has navigated; every later switch to the tab keeps the family, so switching away and back does not make it closable; and `safari_wait_for_new_tab` no longer records such a tab among the tabs the session opened, which the tab cap and the shutdown cleanup close. Another tab on the adopted URL, this session's or another's, closes as before. `test/fallback-tab-proof.test.mjs` adopts a user's tab, navigates it through the real `safari_navigate` and safari.js `navigate()`, and checks every close path. No extension change.

### Security
- **A run_script `closeTab` step can no longer run AppleScript of its own.** Without `SAFARI_PROFILE`, the step's `index` went into the AppleScript that closes the tab exactly as written, so a string index could carry further statements, `do shell script` among them, which ran as the user. The index is now only compared with the tab the session proved, and `closeTab()` refuses any index that is not a positive integer.

## [2.22.4] - 2026-09-28

### Changed
- **A comment in `safari-helper.swift` uses a neutral example window name.** The example `axpressWindow` request named a real window; it now says `Example Window`. Comment only: the shipped `safari-helper` binary is unchanged, so its Accessibility grant is untouched.

## [2.22.3] - 2026-09-28

### Fixed
- **The per-session tab cap closes the session's oldest tab by its identity, not by the position it had when it opened.** `safari_new_tab` closed the index recorded at opening and sent the session's *current* receipt with it. In a named profile the extension then refused the close ("receipt and requested index identify different tabs") while `safari_new_tab` still reported the oldest tab as closed; with no current receipt — after a `safari_close_tab` — it closed whichever of the session's tabs sat at that position by then, and a tab the user had closed or moved in between guaranteed it. The geo-audit morning run hit this on 24.9: its receipt→tab mapping broke, and a read came back from another query's tab. The cap now closes the oldest tab through its own receipt (or, for a tab AppleScript opened, its marker) with no position in the command. A tab that has left its receipt's origin is closed after the receipt is rotated; a tab that is already gone, or can no longer be proven ours, only drops out of the count, and nothing is closed in its place. `test/tab-cap-eviction.test.mjs` runs the extension's own receipt resolver and close over a profile window whose tabs the user closes and moves.
- **`evictedTab` names the tab that was actually closed.** It is now `{ receipt, safeUrl }` — the closed tab's receipt and the origin+path it was opened on — instead of a window position that was stale by then, and it appears only when a tab really closed. The note says the same in words.
- **The tabs a session opened are tracked by identity.** The record was keyed by window position, so a new tab that landed on a shifted position overwrote a live tab's entry — that tab was never counted or evicted again — and `safari_close_tab` forgot whichever entry matched the current index rather than the tab it closed. Entries are now keyed by receipt or marker, `safari_close_tab` and run_script `closeTab` forget exactly the tab they closed, and a tab the extension opened no longer inherits the marker of an earlier AppleScript tab. The memory-pressure sweep closes the oldest tab the same way; it used to drop an extension-opened tab from the count without closing it.
- **A switch without a receipt makes that tab current.** run_script `switchTab` by index and `safari_wait_for_new_tab` left the previous tab's receipt in place, so the next receipt-less step went back to the previous tab. A receipt rotated by run_script `getReceipt` keeps resolving under its old name, as it already did after `safari_navigate`.

### Changed
- **In a named profile, a call that names no tab is refused when the session's current tab has closed and two or more of its tabs are still open.** Such a call went to the extension's guess — its cached tab, else the session's newest — which is how a caller that forgot its receipt read another tab's page. The error names the fix: pass the tab's `receipt`, or pick one with `safari_switch_tab`. Requiring a receipt on every call would break every single-tab flow, so only this ambiguous case is refused: a call without a receipt still goes to the session's current tab (the one it last opened, switched to or named), one remaining tab is not ambiguous, and the default mode without `SAFARI_PROFILE` is unchanged. Closing a tab other than the current one by its receipt now leaves the current tab current instead of clearing it.

## [2.22.2] - 2026-09-28

### Fixed
- **Native input refuses to run on a locked screen instead of reporting success.** On a locked Mac — the lid shut while the machine is kept awake, or the lock screen up — every CGEvent lands on loginwindow: `safari_native_click`, `safari_native_type`, `safari_native_keyboard` and `safari_native_hover` said "clicked" / "typed" while nothing reached Safari, and injected keystrokes could reach the lock screen's password field. Every raw CGEvent sender now checks the session first and fails with one `SCREEN_LOCKED` error that names the in-page tools (`safari_click`, `safari_fill`, `safari_type_text`, `safari_press_key`), which keep working while the screen is locked. `test/screen-lock-gate.test.mjs` pins the gate on every native path.
- **`safari_upload_file` no longer reports a file dialog that never opened as an upload.** The native file-dialog path returned "Uploaded via native file dialog" with `sheet=false, input.files=0`; that is now an error. The path is gated on the lock too, and the page's file input — restyled into an invisible full-size overlay so the dialog can be opened — is restored even when the click or the dialog fails, instead of being left behind to swallow clicks.
- **`verifyPreview` waits out a locked screen instead of escalating.** A locked screen occludes every window, Safari throttles the page, and a site can take 30–90 s to render the preview. With the screen locked the upload now polls for the preview for up to 90 s rather than judging after 1.4 s and escalating to a dialog that cannot open there; a result that still has no preview starts with `NO PREVIEW`.

## [2.22.1] - 2026-09-28

### Security
- **The HTTP transport refuses DNS-rebinding requests.** With `SAFARI_MCP_HTTP=1` the server bound to 127.0.0.1 and checked nothing else, and a loopback bind does not stop a web page: a page whose hostname re-resolves to 127.0.0.1 reaches the port as its own origin, can read the replies, and every tool here runs in the user's logged-in Safari. The MCP specification requires a local HTTP server to validate `Origin` for exactly this reason. Every request is now refused with 403, before it is parsed and before any session exists, unless its `Host` names loopback (`127.0.0.1`, `localhost` or `[::1]`) on the port the server is bound to; an `Origin`, which browsers send and MCP clients do not, must name the same. Clients configured as the README shows (`http://127.0.0.1:9225/mcp`) are unaffected. A client that reaches the daemon under another hostname, or through a port forward to a different port, now gets 403. Every version with the HTTP transport (2.15.0 onward) is affected when it runs in HTTP mode; stdio, the default, opens no socket and never had this exposure. `test/transport-http.test.mjs` covers the check and a rebinding `initialize` refused end to end. Reported by [@GodModeAI2025](https://github.com/GodModeAI2025) in [#114](https://github.com/achiya-automation/safari-mcp/pull/114).

## [2.22.0] - 2026-09-28

### Added
- **Opt-in thermal backpressure.** Set `SAFARI_MCP_THERMAL_FILE` to a JSON file whose `_t` is the chip temperature and `_ts` its epoch seconds (for example a thermal monitor's latest sample), and page-work commands wait while the chip is at or above `SAFARI_MCP_THERMAL_MAX` (default 80) — until it is 2° cooler, at most `SAFARI_MCP_THERMAL_WAIT_MS` (default 20000). Many agents working in many tabs then slow down instead of heating the Mac. Closing and listing tabs never wait, and a stale or missing reading holds nothing.

### Fixed
- **An idle daemon no longer wakes up 200 times a second.** The extension's `/poll` long-poll re-checked the command queue on a 5 ms `setInterval` for as long as it was open — which is always, since the extension re-polls at once. It now waits for an event (a command queued, the active worker switched or dropped) and answers immediately; delivery is as fast as before. The profile-window self-heal poll runs every 15 s instead of 3 s (each tick was a `pgrep` plus an Apple Event to Safari, and every AppleScript caller re-validates the window itself), and `isSafariRunning()` reuses a positive answer for 1 s instead of spawning `pgrep` on every AppleScript call.
- **Under a Safari profile, `safari_navigate` refuses non-http(s) URLs.** The extension cannot issue a receipt for `about:blank` or `file://`, so after such a navigation no tool could reach the tab again — not even `safari_close_tab` — and it stayed open for good.
- **The WebKit memory monitor is no longer started under a profile.** There it could only log: it may not close profile tabs, and its RSS reading hides compressed and swapped pages (433 MB of RSS against 6.8 GB of real footprint on a 16 GB Mac).
- **One `safari_evaluate` / `safari_eval_file` call no longer runs its script up to four times.** The extension bounded each `scripting.executeScript` at 3 seconds — a bound on the whole run, not on the injection starting — and on expiry started the *same* script again: in the ISOLATED world, then through the content bridge, whose own 4-second fallback started it once more. A script that merely took longer than 3 seconds ran up to four times, and every side effect in it repeated: on 2026-09-22 a Times of Israel blog flow produced four drafts and two live duplicate posts, and on 2026-09-27 a single `safari_eval_file` call created four identical drafts and uploaded its image twice (daemon log: `evaluate via extension (15835ms)` — 3 + 3 + ~10). The slow script also got its origin filed as injection-blocked, so later calls went bridge-first, hit the bridge's 10-second limit and re-probed the whole ladder: more runs. Now every evaluate carries a run id, and each path that can start the script — the injected runner, the MAIN-world bridge in `content.js`, and `command-content.js`'s ISOLATED fallback — first claims that id through a DOM event, which crosses the MAIN/ISOLATED boundary synchronously where window properties do not. The script starts once, in MAIN; three seconds without an answer only bring in the content bridge, which *joins* the run the injection started (on business.facebook.com the injected evaluate runs but its answer never arrives) or starts it when the injection never began. A slow page is no longer filed as injection-blocked, and an evaluate with no result after 25 seconds says it was started at most once and was not re-run, instead of trying again. A refused `eval` is now told apart from a script that throws by itself by probing `eval("0")` first, so a script whose own error mentions `unsafe-eval` is no longer re-run through the `<script>` strategy (the same probe in frame-targeted evaluate). The bridge's message types are new, so a listener left in an open tab by an older build cannot take these requests and start a script unclaimed. `test/evaluate-at-most-once.test.mjs` runs the real extension code with the real content scripts against a fake page whose MAIN and ISOLATED worlds have separate globals and one DOM: on the previous code a 5-second script recorded its side effect four times on an ordinary page and on a page whose injection runs without answering, three times without `content.js`, and twice where the injection never starts. Extension 2.10.25.
- **`safari_evaluate` runs on facebook.com again.** Its `script-src` no longer allows `'unsafe-eval'` — it did on 2026-08-23; on 2026-09-27 it is nonce-based with only `'wasm-unsafe-eval'` — so `eval` and the inline-`<script>` fallback were both refused, on the injected path and in the content bridge alike, and no path could run a script there. The inline script now carries the page's own nonce. It also goes in as an expression first, so `document.title` answers with its value as it would through `eval`; a statement list is a SyntaxError in that form, which runs nothing, and then goes in as a function body as before. Verified live on business.facebook.com: a 5-second script ran once and returned its value. On that page the injection now answers (in 90 ms on 2026-09-27); the content bridge stays for pages where it does not.
- **The AppleScript engine no longer runs a script twice either.** A sync script whose value turned out to be a thenable came back as `"[object Promise]"` and was evaluated again through the async poller; it is now awaited in place. A multi-statement script that threw was re-run as a plain body — a fallback meant only for a CSP that refuses `eval`, which is now probed first.
- **Without a named profile, an evaluate the extension may have started is not re-run through AppleScript.** Neither after a failed or timed-out command, nor because the script's own error mentions CSP (`unsafe-eval`, `Content Security Policy`, …) — such a script ran. The fallback still runs when the command never reached the extension (not connected, or still queued when it timed out), or when the extension reports that nothing ran (`CSP blocked all strategies`, now also sent when a Worker cannot start or its `eval` is refused).
- `safari_eval_file` accepts `receipt`, like `safari_evaluate`; it was silently dropped before.

## [2.21.14] - 2026-09-24

### Fixed
- **Shutdown cleanup no longer closes a tab of the user's that happens to sit on the URL our tab started from ([#112](https://github.com/achiya-automation/safari-mcp/issues/112)).** `_cleanupTabs()` closed the tabs this process had opened by looking their *recorded URL* up in the live tab list. Both coordinates it trusted go stale: the MCP tab navigates away from the URL it was opened on, and `find` returns the first tab matching a URL — usually the user's older one. So a session that opened `example.com/a` and clicked through to `/b` exited by closing the user's `/a` tab and leaving its own tab open. Reproduced from the report at the source: the pre-fix function picks tab 1 (the user's) over tab 2 (ours). Every tracked tab now records the identity marker stamped on it (`window.name` / `__mcpTabMarker`, the same one `resolveActiveTab()` proves ownership with), and the close paths resolve that marker to a current index through the new `findTabByMarker()` immediately before each close, so index shifts between closures cannot mis-target either. A tab whose marker is on no tab is left open: a stray MCP tab costs nothing, a closed user tab costs their work — the principle from [#68](https://github.com/achiya-automation/safari-mcp/issues/68), which the explicit-index path in `closeTab()` deliberately does not re-check. The same URL lookup sat in the memory-monitor sweep (`_closeOldestMCPTab`), and the per-session tab cap evicted by the index recorded at open time; both now prove the tab first, and the cap skips the eviction rather than close an unproven tab. `test/cleanup-tab-identity.test.mjs` covers the reported navigation case, two tabs on an identical URL, an unprovable marker, renumbering across consecutive closes, and the named-profile path that still defers to extension-safe cleanup. Reported by [@scarabone](https://github.com/scarabone). No extension change.

## [2.21.13] - 2026-09-22

### Fixed
- **The cookie and storage tools no longer die with a stuck Apple Events channel.** `safari_get_cookies`, `safari_set_cookie`, `safari_delete_cookies`, `safari_local_storage`, `safari_session_storage` and their set/delete/export/import siblings were the last page-JavaScript tools bound to AppleScript: every one of them went through `do JavaScript`, which first looks the profile window up over Apple Events. On 2026-09-20, with five morning sessions driving the same Safari and every `osascript` waiting out its 30-second timeout, `safari_delete_cookies` answered `Safari profile "…" window not found` while `safari_list_tabs`, `safari_run_script` and `safari_evaluate` on the same tab kept working through the extension — so a cold-session measurement that only needed its cookies cleared could not start. The eleven storage functions now run their page JavaScript through the same extension-first ladder as `safari_evaluate` (`safari.setPageJSRunner`, installed by the host); the AppleScript path is the fallback it always was, and a named profile stays extension-only like every other tool. `test/storage-page-js-runner.test.mjs` fails if any of them reaches for AppleScript directly again. No extension change.

## [2.21.12] - 2026-09-20

### Fixed
- **A Safari profile whose stored identity carried its window title is no longer rejected forever ([#109](https://github.com/achiya-automation/safari-mcp/issues/109)).** Twice in three days — 2026-09-18 and 2026-09-20 — one profile answered every tool call with `Safari profile extension unavailable` for the better part of an hour while the other three profiles worked and the failing worker was demonstrably alive (its 20-second heartbeat never stopped). Read from inside the running worker: Safari does not load `extension/background.js` as UTF-8. It decodes the file in the system's legacy text encoding — Mac Hebrew on the Mac where this was found, Mac Roman on an English one — so the literal `" — "` in `_canonicalProfileName` arrived as the char codes `20 5d2 20ac 201d 20` and never matched the real em dash in a window title. An identity persisted as `"אוטומציות — עמוד הפתיחה"` therefore never reduced to `"אוטומציות"`, `_verifyProfileMatch` compared the two and refused its own host, and every reconnect refused again. The 2026-09-18 recovery (a sqlite edit that removed the suffix by hand, then a Safari relaunch) worked for exactly that reason and was wrong about why. Every non-ASCII character in the extension's code is now written as an escape (`" \u2014 "`, `\u26a0\ufe0f`), and `test/extension-source-encoding.test.mjs` fails on any raw non-ASCII character outside a comment in `background.js`, `content.js` or `command-content.js` — and proves the defect by running the canonicalizer's own source through a legacy decoder. Found and verified in the running worker by the parallel GBP session on 2026-09-20. Extension 2.10.24.
- **The host names the workers it counts.** `⚠️ 3 extension workers connected but none proved profile` said nothing about which workers those were, and the advice beneath it prescribed the sqlite write above. The host now keeps a ledger of every worker that reaches `/connect`: how often, whether it was rejected (`426 upgrade_required` and `401` used to be silent — a worker Safari kept from an older build, or one whose bundled token no longer matches, retried forever without a trace), what the profile probe answered it (`match`, `wrong:<window>`, `notfound`, `error:<message>`), and when it verified. The warning prints that ledger, each distinct probe verdict is logged once (`Profile probe from worker 99ad2b3f for "אוטומציות": wrong:עבודה — mcp-profile-check-…`), and the verified line carries the worker id. On 2026-09-20 this is what showed the missing profile's worker among 45 "connected, never asked for a probe" entries — a worker that connects and silently rejects, which is exactly what the encoding defect produces.
- The bridge-token resource fetch — the one await before `/connect` with no timeout — is bounded to 5 seconds.

### Added
- **`safari_doctor` reports the extension bridge.** After the permission checklist: whether this process is the extension host, which worker holds the profile lease and when it last polled, the worker ledger above, and what each Safari profile's extension storage holds — stored identity (with its canonical form when a title suffix is present), heartbeat age and badge state — read through `sqlite3 -readonly`, so an outage like #109 is diagnosable from the tool instead of from sqlite by hand. A process that macOS keeps out of Safari's container says so and names the Full Disk Access grant that would open it.

## [2.21.11] - 2026-09-18

### Fixed
- **One slow page no longer freezes every other check in the session — or blocks a second session driving the same Safari.** Three layers each enforced strict one-at-a-time execution. The Swift daemon read one line from stdin, then waited on that command's semaphore for up to 30 seconds before reading the next, so a single `do JavaScript` against a heavy or still-loading page stalled everything behind it, including native clicks and keystrokes that never touch Apple Events. The Node side had to serialize as well, because responses were matched to callbacks by FIFO queue position — correct only with one request in flight. Measured on a busy profile, a trivial `count of windows` returned `AppleScript execution timed out (30s)` for minutes on end while `safari_list_tabs` kept answering, because the extension path was the only one not stuck behind Apple Events. Every request now carries an id the daemon echoes back, replies are matched by identity and may overtake each other, and the mutex lifts as soon as the running daemon proves it speaks the protocol (an older binary keeps the FIFO fallback). A native command now answers in ~0.5s alongside a 3-second script instead of queueing behind it.
- **AppleScript execution stays strictly serial, deliberately.** An intermediate version of the fix ran scripts on a concurrent queue and `NSAppleScript` — which is not thread-safe — handed a 3-second script the *next* script's result under its own request id. Silent cross-talk, the worst possible failure for anything that measures. Execution is pinned to one serial queue; Safari processes Apple Events one at a time regardless, so this costs no real throughput. `test/helper-concurrency.test.mjs` fails on either regression.
- **A busy profile no longer strands the tab `safari_new_tab` just created.** The extension gave Safari 2 seconds to expose a new tab's navigated URL before minting its receipt, and threw `Safari did not expose the new tab navigation before receipt issuance` otherwise — discarding a tab that already existed, was already owned, and whose destination Safari had already accepted. On a loaded profile that left a trail of orphan blank tabs and told the caller creation had failed, which locked a whole session out of opening tabs. Observed in the daemon log afterwards: real `new_tab` calls taking 10.5s, 12.2s and 14.8s, all of which the old budget would have failed. The wait is now 12 seconds (the caller's own budget is 30s, or 75s on a profile), and when even that is exceeded the receipt binds to the requested URL instead of throwing — same-origin navigations match it, and anything landing cross-origin re-mints through `get_tab_receipt` on the still-owned tab.
- **The daemon no longer exits before answering a one-shot invocation.** With replies emitted asynchronously, `echo '{"script":"…"}' | safari-helper` — the shape used by the AppleScript fallback and by ad-hoc probes — closed stdin immediately and the process exited through the read loop's `exit(0)` before the queued script ever responded, so the caller read nothing at all. Shutdown now drains work already in flight, bounded by one script timeout, and returns immediately when nothing is running.

## [2.21.10] - 2026-09-17

### Documentation
- **A FAQ section, eight collapsible entries, closing [#9](https://github.com/achiya-automation/safari-mcp/issues/9).** Safari Technology Preview, Private Browsing, multiple windows, which macOS versions are supported, running several instances, what "background" actually means, how this relates to other Safari extensions, and what breaks without "Allow JavaScript from Apple Events". Every answer is anchored in the code or in an existing README section rather than written from memory. Shipped to `main` on 2026-09-16; this is the release that carries it to npm.
- **The Apple comparison now answers the question the traffic is arriving with.** For two weeks the largest referrer to this repository has been a Hacker News comment linking straight to the `#vs-apples-official-safari-mcp` anchor and saying Apple's server is "not well suited for stealth use cases". The table said nothing about the one mechanical difference behind that: the W3C WebDriver standard requires every remote-controlled session to report `navigator.webdriver` as `true`, so `safaridriver --mcp` does, while safari-mcp evaluates JavaScript in an ordinary tab and reads `false` (checked on Safari 27.0, 2026-09-17). The row states the difference and the note beneath it states the limit — it is not an anti-detection feature, nothing else about the browser is disguised, and the session carries your real logins.

## [2.21.9] - 2026-09-16

### Fixed
- **The Safari extension app bundle no longer reports a version three months behind the extension it ships.** All eight build configurations in `xcode/Safari MCP/Safari MCP.xcodeproj` carried `MARKETING_VERSION = 2.10.5` while `extension/manifest.json` had moved on to 2.10.17, so a freshly rebuilt app showed 2.10.5 in Safari's extension list while `safari_reload_extension` — which answers with `browser.runtime.getManifest().version` (`extension/background.js`) — reported 2.10.17. With the two numbers disagreeing there was no way to tell from the outside whether an Xcode rebuild had actually replaced the running extension, which is exactly the check a profile reload needs. The bundle's marketing version now tracks the manifest (2.10.18, `CURRENT_PROJECT_VERSION` 4), so the version Safari shows and the version the reload reports are the same string.
- `test/profile-extension-routing.test.mjs` now also pins that a window title carrying a profile-check suffix (`מחקר אנונימי — mcp-profile-check-<epoch>`) still canonicalizes to the bare profile name, so the probe tab a profile check opens can never be read as a different profile.

## [2.21.8] - 2026-09-15

### Fixed
- **`safari_reload_extension` no longer times out when the extension worker has gone idle.** A reload prepares a one-shot handoff that pins the active worker's lease, so no other worker can slip in while that worker gets ready to reload. But the pin held even when the active worker had already parked and could never receive the command: the reload itself woke Safari's fresh worker, which was refused every 3s until the reload timed out at 30s. Diagnostic logging showed it live — `verify refused for worker f99a13: lease held by 8a80b9` seven times, then `reload_extension timed out: never delivered; … last poll 56s ago`. A reload that nobody has received no longer pins the lease; the ordinary rule applies (a worker silent for 20s may be replaced), and the undelivered reload moves to the successor, which runs it. A reload already delivered to a worker still fences the lease exactly as before. Covered in `test/profile-extension-routing.test.mjs`.
- **A command sent right after the extension wakes is no longer lost.** Whenever Safari woke the extension worker, a second `connect()` followed a few seconds after the first had already succeeded: the minute alarm scheduled a retry while the startup connect was still in flight, and a successful connect never cancelled that retry. The duplicate invalidated the healthy poll loop, which then returned without running the command it had just been handed, and the host waited out 30s for an answer that could never come. The host's own keepalive check is sent 3s after each verification, so it landed in that window almost every time — the `keepalive tab check skipped: Extension timeout` line that filled the daemon log every minute — and so could the first command after an idle wake. Diagnostic logging caught it exactly: `list_tabs delivered 30s ago to worker a65e8e … last heartbeat never`, between two verifications of that worker four seconds apart. A successful connect now cancels any pending retry, the alarm does not schedule one while a connect is in flight, and a loop that a reconnect invalidates still runs a command it already received. `test/reconnect-drops-command.test.mjs` covers all three.
- **A server that lost the bridge port no longer leaves the extension without a bridge until someone restarts it.** When another process holds the extension bridge port at startup, the server runs as a secondary and proxies through that primary — but it never tried the port again, so once the primary exited it kept proxying to nothing and every tool failed. Seen live on the HTTP LaunchAgent daemon: it restarted while a short-lived `node index.js` held 9224, came up as a secondary, and nothing listened on 9224 after that process exited. A secondary whose primary stops answering now takes the port over. `test/bridge-port-takeover.test.mjs` reproduces the sequence with two real server processes on free ports.
- **`npm test` no longer takes the production bridge ports.** `test/stdio-lifecycle.test.mjs` started a real server on the default ports 9224/9223, so a test run during a daemon restart was exactly what held the port in the incident above. It now runs on free ports, and a guard test fails when any test spawns `index.js` without `SAFARI_MCP_BRIDGE_PORT` and `SAFARI_MCP_BRIDGE_WS_PORT`.
- **The extension no longer answers every command a second time, five and a half minutes later.** Each command races a 330s wedge guard so a command that never settles cannot park the poll loop, but the guard's timer was never cancelled when the command finished normally. 330s after every command the worker posted "command did not settle" for an id the host had already answered, and the host logged a result for an unknown request each time. The poll loop now cancels the guard however the command ends; `test/long-command-heartbeat.test.mjs` runs the guard with fake timers and checks that a settled command gets no second answer while a wedged one gets exactly one. Manifest 2.10.16.
- **A refused tab receipt now says which check refused it, and only an origin change is told to rotate with `getReceipt`.** `_resolveReceiptTab` refuses for five different reasons — the extension holds no record of the token, the record is from an earlier browser session, its tab is closed, the tab has moved to a different page that no session owns, or the tab has left the receipt's origin — and all five came back as one sentence, "receipt is forged, stale, ambiguous, or not valid for this origin". The server matches "not valid for this origin" and appended "Likely cause: the tab moved to another origin … Rotate it with getReceipt" to every one of them. On 15.9.26 a receipt minted at 09:34:38 was refused after a daemon restart at 09:35:27 while its tab sat unchanged on the same page: the advice pointed at an origin change that never happened, `getReceipt` was refused with the same sentence, and "ambiguous" pointed at a second tab open at the same URL — which cannot make a receipt ambiguous: since 62644b9 a receipt resolves by its tab id and no URL is compared across tabs. Reproducing it showed the restart is not the cause: with one extension worker, receipts for a single tab and for two identical-URL tabs all resolved to their own tab after clean daemon restarts, and kept resolving across six worker restarts. The one condition the reproduction lacked is that at 09:34 Xcode's DerivedData build product was registered as a second copy of the extension; a copy that did not issue a receipt cannot resolve it, and the refusal now says that ("never issued by this extension instance") instead of blaming the origin. Each refusal names its check, only the origin refusal still carries the phrase the server decorates, and `test/receipt-refusal-reason.test.mjs` runs the real resolver over every refusal path, checks that the server's advice matches the origin case alone, and resolves two same-URL tabs to their own receipts. Manifest 2.10.17 — rebuild the extension app to pick it up.

## [2.21.7] - 2026-09-15

### Fixed
- **`safari_emulate` emulates the devices in people's hands on iOS 27, and the emulation now survives its own tool call.** The presets were iPhone 14 / iOS 17 strings, but since iOS 26 Safari freezes the OS token of its user agent (`iPhone OS 18_7`) and only `Version/` moves, and iPadOS requests desktop sites, so an iPad sends the Mac user agent and is told apart only by `navigator.maxTouchPoints`. New presets — iPhone 18 Pro, 18 Pro Max, Air, 17, 17e, 16; iPad (A16), iPad Air 11/13, iPad Pro 11/13 — carry the viewport, user agent, `platform` and touch points read from Mobile Safari on the iOS/iPadOS 27.0 simulator; the older names still resolve. The override itself never stuck: the tool set it and then reloaded the page, which hands the page a fresh `navigator`, so every emulation left only a resized window. The reload is gone, and so is the injected viewport meta, which desktop Safari ignores and which would have corrupted a later `safari_inspect_viewport` — together with the `scale` parameter it fed. An unknown device name is refused with the list instead of silently resizing to 375×812 while reporting the requested device, a custom user agent is escaped against backslash break-outs, and the result reports the viewport Safari actually produced — measured after showing the tab for a moment, because a background tab keeps its old layout until it is shown (on Safari 27 a resize to 402px left it at 1512px, media queries included), and noting when the screen is too short for the device's height. `safari_reset_emulation` puts back the window bounds from before the first emulation instead of forcing 1440×900, and removes only the getters emulation added, without reloading; it re-lays out the tab the same way.
- **Stylesheet scans see constructable stylesheets again on Safari 27.** Safari 27 stopped listing adopted style sheets in `document.styleSheets`, as the CSSOM spec requires (release notes, 174583340), so `safari_css_coverage`, `safari_webkit_compat` and the `env(safe-area-inset-*)` detection in `safari_safe_area_insets` silently lost every rule a web-component page ships that way. They now read `document.adoptedStyleSheets` as well, skipping any sheet an older Safari still lists, and coverage labels those sheets `(adopted)`.
- **`safari_check_pwa` reflects Home Screen web apps as iOS 26 and later ship them.** Every site added to the Home Screen now opens as a web app by default, with no installability requirements (WebKit, Safari 26.0), so a missing `apple-mobile-web-app-capable` no longer fails a page whose manifest sets the display mode, the manifest check no longer claims the manifest is "required for PWA install prompts" — Safari has none — and the theme-color check stops promising that Safari tints its tab bar with it: on iOS 27.0 a page with `theme-color: #ff0000` on a green background gets green bars, the page background and not the meta tag.
- **The Safari extension app builds with Xcode 27.** The project targeted macOS 10.14; Xcode 27 accepts deployment targets from 12.0 and stops the build with "The macOS deployment target 'MACOSX_DEPLOYMENT_TARGET' is set to 10.14", so the documented `xcodebuild` recipe failed. The target is now 12.0.
- **Setup instructions match Safari 27 and macOS 27.** "Allow JavaScript from Apple Events" and "Allow unsigned extensions" live in Safari → Settings → Developer; Safari 27 has no Develop-menu item for either, yet the README, `safari_doctor`, the install banner, CONTRIBUTING and SECURITY sent users there. macOS 27 renamed the Accessibility pane to "Device Control and Data Access" and the screen-capture pane reads "Screen & System Audio Recording"; both names now appear wherever the old ones did. `safari_doctor`'s Screen Recording line says the grant is needed by AppleScript screenshots and `safari_save_pdf` rather than by every screenshot (the extension captures without it), and under launchd it names the `node` binary to grant — a Homebrew node upgrade moves that path, and the grant does not follow. The README's comparison with Apple's `safaridriver --mcp` records that it ships in stable Safari 27.0 and that Apple's setup guide registers it under the name `safari-mcp`, and the troubleshooting table covers the macOS 27.0 issue where an unsigned extension does not appear until it is rebuilt (183044008).
- **The tool count was still stale in six places the guard never read.** The npm description published with 2.21.6, `glama.json` (the Glama directory listing), `mcp.json`, `.mcp.json` and the examples page said 97, and the postinstall banner said 96: the guard added in 2.21.4 read only the README and `server.json`. All now match the 98 registered tools, except the banner, which drops the number instead of keeping one more copy in step. `test/doc-tool-count.test.mjs` now reads each of them and fails CI when one states a different count, matching phrasings like the banner's "96 native browser tools" and not only "N tools".
- **`safari_screenshot_element` now works in a profile session.** The server routes it to the extension as `screenshot_element`, and both read-only command lists (the server's and the extension's) named that command, but the extension had no handler for it: every call came back `Unknown command: screenshot_element`. A profile session (`SAFARI_PROFILE`, as in the HTTP LaunchAgent) refuses the AppleScript fallback by design, so on that setup the tool could never return an image, while `safari_screenshot` on the same tab worked. The extension now selects the tab through the same helper as `screenshot` — so the two cannot drift apart — scrolls the element to the centre, captures the tab, gives the user's selected tab back, and crops the capture to the element: scaled by the capture's own width rather than `devicePixelRatio`, clipped to the viewport, and offset by the frame for a same-origin iframe match. A selector that matches nothing is now the error `Element not found: <selector>` instead of text wrapped in an image block, and the image is labelled by its own bytes — the AppleScript path's PNG crop had been sent as `image/jpeg`. `test/screenshot-element-extension.test.mjs` runs the new extension code against fake tabs, a fake page and a fake canvas, and fails whenever a command the server routes to the extension has no handler there. Found on macOS 27 / Safari 27; a code gap, not a Safari change. Manifest 2.10.13 — rebuild the extension app to pick it up.
- **`safari_click` reaches buttons inside closed shadow roots and same-origin iframes again, by ref, text or selector.** `safari_snapshot` listed both kinds of target, and the click answered `Element not found` for each (live audit, macOS 27 / Safari 27). Two faults stacked. The persistent click bridge runs in the top frame's ISOLATED world, which sees neither child documents nor closed shadow roots — a closed root is reachable only from MAIN, through the getter `content.js` installs at `document_start`, which is how clicks resolved these targets before the bridge replaced the MAIN-world lookup. The bridge's miss then fell to an all-frame fallback that walked open roots only, and that fallback never got its arguments: Safari's `scripting.executeScript` drops `undefined` entries from `args` and shifts the rest left, so a ref-only probe received the ref as its CSS selector and matched nothing (proved live: a text click for `#inner` clicked `#inner`). Every executor now sends `null` in place of `undefined`, and the fallback is one resolver, `_clickFrameAction`, that probes every frame including closed roots and clicks exactly once — in MAIN only when the match sits in a closed root, in ISOLATED otherwise, as before. Clicks the bridge can resolve never reach it. `test/frame-and-closed-shadow-targets.test.mjs` runs the real command cases against jsdom with an `executeScript` fake that drops `undefined` like Safari and hides page globals from ISOLATED. Manifest 2.10.14.
- **The same argument shift broke `safari_wait_for` by text.** The text arrived in the selector slot, so the wait timed out on text that was already on the page. `safari_double_click` and `safari_right_click` by coordinates route their arguments the same way; their coordinate checks now treat `null` as absent, so a lone `y` cannot turn into a click at `(0, y)`.
- **`safari_type_text` into a field inside a same-origin iframe no longer types into a different field.** The top frame's deep query found the iframe field, and every typing strategy then went through the top document's `execCommand` — into whichever top-frame field last had focus (reproduced: text meant for the frame's input landed in an input inside a closed shadow root on the parent page). A field that belongs to another document is now a miss in the top frame, and the existing frame fallback types inside its own document.
- **`safari_select_option` by ref reaches a `<select>` inside a closed shadow root.** `mcpFindRef` walked open roots only, fell back to the ref's stored coordinates and returned the shadow host; the script then threw on the host's missing `options`, and the tool printed an empty result with the value unchanged. `mcpCollectRoots` now uses the same closed-root getter, which also covers the other AppleScript-engine finders built on it.
- **With the content bridge gone, a click or fill no longer answers "Scheduled" for a target it cannot reach.** When a tab's content-script listener is invalid — every tab that was open during an extension update, and in the live audit after today's reinstall even fresh tabs — `sendContentCommand` scheduled a lookup of the top document only and answered `Scheduled mcp-content-click` before knowing whether it would find anything. Closed-root and iframe targets were skipped silently and neither fallback ran (reproduced: a fill into a closed-root field answered "Scheduled" and left the value unchanged). The target is now resolved before answering, and a miss comes back as `Element not found`, which sends a click through `_clickFrameAction` and a fill through the MAIN-world deep finder. A top-document target is still dispatched after the answer, as before. Manifest 2.10.15.

## [2.21.6] - 2026-09-15

### Fixed
- **A tab receipt minted while the browser-session epoch had rotated is caught at mint time instead of an hour later (#105).** `browser.storage.session` is the authority for that epoch, but the extension worker read it once and then returned its cached copy for the rest of its life. When the stored epoch rotated under a worker that stayed alive — a Safari session teardown clears it, a racing worker start can replace it — every receipt minted afterwards was stamped with the *old* epoch and handed to the caller as valid. Nothing noticed until the next cold start, where `_hydrateOwnedTabs()` does read storage, found every persisted record stamped with the previous epoch and dropped the whole array at once. That is why the report has two tabs minted five seconds apart dying together, `getReceipt` unable to rotate either, and `safari_switch_tab` calling an index "not opened by this MCP session" for a tab the session had just opened. The epoch is now re-read on every resolution and a value that disagrees with the cache is adopted rather than ignored.
- **The guard written to catch that could never fire.** `_browserEpochGeneration` was compared at six sites and assigned at exactly one — its own declaration — so the counter never moved: the three bare comparisons inside `_ensureBrowserSessionEpoch` were unreachable outright and the three compound ones survived only on their other clause. Adopting a rotated epoch now increments it, which is what tells an operation that captured the earlier generation to abort instead of persisting a record stamped with an epoch that is no longer current. `test/browser-epoch-rotation.test.mjs` runs the real functions against a fake session store to lock the rotation behaviour, and adds the source contract that would have caught the omission at review: a counter that is snapshotted and compared has to be written somewhere, or every guard built on it is decoration.

## [2.21.5] - 2026-09-14

### Fixed
- **A page that refuses every JavaScript injection no longer looks like a script that returned nothing (#106).** The extension's evaluate ladder ends in a terminal state whose own text reads "CSP blocked all strategies (script needs DOM). Falling back to AppleScript" — but the server never recognised that marker, so the promised fallback did not run and the marker itself was handed back as the tool's value. With the marker now matched, the AppleScript path actually runs; and when that also comes back empty, `safari_evaluate` raises instead of printing an empty result. This is the case that costs an agent the most: `(no return value)` from a script that never executed is byte-identical to `(no return value)` from a script that ran and returned nothing, so the agent concludes the element was not there and keeps building on it. The error names what happened and points at the paths that still work on such a page (`safari_read_page`, `safari_snapshot`, `safari_get_element`, `safari_extract_links`). A legitimately empty return is untouched: the new guard fires only on the CSP marker, never on emptiness alone, and `test/csp-terminal-state.test.mjs` asserts that distinction.

## [2.21.4] - 2026-09-14

### Fixed
- **The documented tool count was one short, and now it cannot drift again.** `safari_list_frames` was registered in v2.19.0 and never reached the README: the table listed 97 tools against 98 registrations, the JavaScript category header said 1 where it held 2, and `server.json` — the description the MCP Registry publishes to every directory that ingests it — carried the stale number outward. The count is now 98 everywhere and `safari_list_frames` has its table row. This is the third time these numbers have parted company (80 → 96, 96 → 97, 97 → 98) and each earlier fix corrected digits by hand, so `test/doc-tool-count.test.mjs` now derives the count from the registrations and fails CI when the heading, the table rows, any category header, the prose, the social-preview alt text, the share link, or `server.json` disagrees. Registering a tool and forgetting the docs is a red build now, not something a reader finds months later.

## [2.21.3] - 2026-09-14

### Fixed
- **`safari_query_all` now says when its `x`/`y` are not page coordinates.** When the main frame matches nothing, the query falls back to every child frame — and each element's `x`/`y` then come from `getBoundingClientRect()` inside *that* frame, so they are relative to the iframe's viewport, not the page. `safari_click`, `safari_double_click`, `safari_right_click`, `safari_native_click` and `safari_drag` all take page coordinates, so an agent that read a match out of an embedded checkout or app shell and clicked its reported position landed somewhere else on the page, silently and only on the pages this fallback exists for. The caveat had been written as a comment in the extension source, where no caller ever reads it: cross-frame matches now carry `frameRelative: true` in the payload and the tool result ends with a line naming the frame and pointing at selectors or a `safari_snapshot` ref instead. Raised by a reader of the write-up on the original find (dev.to #4413737), who asked whether the fix had been anything more than a corrected comment. It had not been.

## [2.21.2] - 2026-09-11

### Fixed
- **`safari_evaluate` no longer reports an empty-string return as "(no return value)".** The result text was built with a falsy check standing in for an existence check, so three different outcomes printed the same line: a script that returned `undefined`, a script that returned `""`, and an injection that never ran at all because the page's CSP refused it. `(() => 0)()` printed `0` while `(() => "")()` printed `(no return value)`, since `"0"` is a truthy string and `""` is not. An empty return is now shown as `""` and stays distinguishable from no return, which also makes a silently blocked evaluation visible instead of indistinguishable from success. Both `safari_evaluate` and `safari_eval_file` now share one `evalResult` envelope in `response.js` alongside every other tool response.

## [2.21.1] - 2026-09-11

### Fixed
- **A `safari_switch_tab` by index no longer leaves the previous tab's receipt attached.** A switch by index gets no receipt back, and the session kept the one it had minted for the tab before — which every later command auto-attaches. The switch reported `owned: true` and the next `safari_evaluate` died with "receipt is forged, stale, ambiguous, or not valid for this origin", with no way out but opening another tab (observed on a tab that had navigated across origins). The stale capability is now dropped, so the command targets the tab the switch just selected.

## [2.21.0] - 2026-09-10

### Added
- **Opt-in tab adoption (`SAFARI_MCP_ALLOW_USER_TABS=1`).** The server touches only tabs it opened itself, which is what stops it from clicking into and closing yours — but it also blocks "read the article I'm looking at" and "fill the form on my screen", where reopening the page throws away the very session state that made your tab worth using. With the flag set, an **explicit** `safari_switch_tab` adopts the tab you name instead of refusing it, and the session then works in it like one of its own. The flag unlocks adoption, not the guards: only `switch_tab` adopts, ambient operations still never land on whatever tab is frontmost, and `safari_close_tab` keeps refusing an adopted tab — closing is the one cost you cannot undo (#68). Adoption is session-local and is never written to the shared ownership file. `safari_doctor` reports the flag's state and every operation on an adopted tab logs `(user tab, opted-in)`. Default off. Design by @turner-moore in #92.

## [2.20.0] - 2026-09-09

### Added
- **Frame targeting: `safari_list_frames`, and a `frame` option on `safari_evaluate`.** Every command reached only the tab's main document, so a page whose content lives in a cross-origin iframe was unreadable and undrivable: `safari_read_page` returned the outer shell's loader text and `safari_evaluate` ran outside the app entirely. That is the normal shape of a micro-frontend console (GoHighLevel's workflow builder, an embedded checkout, a payment field) — the whole UI is one cross-origin child document, and page-context JS cannot cross into it, so the only remaining option was pixel-level native clicking, which steals focus and cannot verify what it hit. `safari_list_frames` enumerates every document with its `frameId`, URL and text length; passing that id — or a URL substring that matches exactly one frame — as `safari_evaluate`'s `frame` runs the script inside that document, with full read, mutate and `.click()` access. Ambiguous substrings are refused rather than guessed. MAIN world first, ISOLATED as the fallback for frames whose CSP blocks `eval`.


## [2.19.1] - 2026-09-08

### Fixed
- **A wedged extension worker no longer holds the profile "connected" forever.** A worker stuck inside one command kept beating every 5s for hours after that command's hard deadline had passed; each beat refreshed the poll clock, so the host's "HTTP poll timeout" never fired, no successor could take the lease, and every tool call died with "Extension timeout". A heartbeat now counts as a poll only while a command dispatched to that worker is still awaited, and a command that passes the hard ceiling drops that worker's lease at once instead of waiting for the stale timer.
- **The extension bounds a command that never settles (330s) and releases its poll loop.** A `handleCommand` that never resolved — a tab that stops answering, a runtime call that hangs — parked the poll loop for good: `/poll` went silent, `connectToServer` waited on the same claim, and only a Safari restart brought the profile back. Past the host's own ceiling (`max(4× timeout, 180s)`, longest tool timeout 75s) the worker answers with an error, releases the claim and keeps polling. Manifest 2.10.10.

## [2.19.0] - 2026-09-06

### Added
- **Keepalive tab (`SAFARI_MCP_KEEPALIVE_TAB=1`).** Safari parks an idle extension worker, and the first command afterwards waited for the 1-minute alarm (measured: `new_tab` 18s). The daemon now serves a tiny page at `/keepalive` on its bridge port and keeps exactly one such tab open in the profile window; its content script relays wake-ups instantly. Never creates a window — only a tab in an existing one.
- **Profile-window self-heal (`SAFARI_MCP_OPEN_WINDOW_CMD`).** When the profile window stays absent for three detection cycles (a reboot, a closed window — 198 refusals in one log), the daemon runs the configured command with the profile name, at most every 2 minutes, then rediscovers the window. The command must open the window without focusing Safari.

### Fixed
- **A receipt rotated by `safari_navigate` keeps working under its old name.** Callers routinely kept the first receipt and ignored the fresh one in the navigate result (nine consecutive "not valid for this origin" failures in one session); the daemon now maps old → new transparently.
- **`safari_new_tab` reports when it had to close the session's oldest tab** (`evictedTab` + a note) instead of saying so on stderr only.
- **A parked profile worker gets one alarm cycle (75s) before it counts as disconnected** — the daemon used to flag it after 30s and re-verify every minute (61 flaps in two hours) for no benefit.
- **The profile-window opener launches Safari in the background first** when it is not running (never hidden — a hidden Safari has no reachable menu bar).
- **Extension: a content-script ping makes a backed-off worker retry the bridge immediately**, and the daemon releases pending wake polls while it has no verified worker — after a daemon restart the profile re-verifies in seconds instead of sitting in a reconnect backoff (measured 9 minutes on 4.9.26). Manifest 2.10.9.

## [2.18.1] - 2026-09-04

### Security
- **`qs` 6.15.3 → 6.16.0** (transitive, via `express` in HTTP mode) — closes GHSA advisories for DoS via attacker-controlled `isBuffer` and array-limit bypass through bracket-key comma parsing (Dependabot #101).

## [2.18.0] - 2026-09-04

### Added
- **`safari_screenshot` can downscale before returning (`maxWidth`, or `SAFARI_MCP_SCREENSHOT_MAX_WIDTH` for a daemon-wide default).** Retina captures are 3024px wide — about 1,900 tokens each even after the API's own cap; 1280 keeps text readable at a third fewer tokens, 800 is plenty for layout checks. Uses the system `sips`, no new dependency; the original is returned untouched on any failure.
- **`receipt` on 14 more tools** (`safari_navigate`, `go_back`, `go_forward`, `reload`, `snapshot`, `query_all`, `get_element`, `scroll_to`, `screenshot_element`, `click_and_read`, `right_click`, `clear_field`, `fill_form`, `replace_editor`). `snapshot` and `clear_field` already forwarded it internally, but their schemas dropped it silently.
- **`safari_navigate` returns a fresh `receipt` when the navigation changed origin.** A receipt is bound to the origin it was minted on, so navigating your own tab to another site stranded every following call on "not valid for this origin" (~80 failures a week on one machine). That error now also says how to recover.
- **Daemon log lines carry a wall-clock prefix** (`SAFARI_MCP_HTTP=1` only), so focus-restore traces can be matched to the operation that was running.

### Changed
- **Tab results are compact.** `list_tabs` no longer echoes `"active": false`, empty titles, or titles beyond 80 characters — roughly a third of its bytes; it was returning up to 30KB per call.
- **Tool descriptions steer toward the receipt workflow:** keep the receipt from `safari_new_tab`, pass it on every call, skip `list_tabs`/`switch_tab`.

### Fixed
- **In a named profile, a parked extension worker no longer fails the first command after idle.** Safari suspends the idle worker; 30s later the daemon declared it gone and rejected everything queued with "Extension disconnected: HTTP poll timeout" — while nothing could have run those commands instead (a profile has no AppleScript fallback). Queued commands now wait for the worker's wake (Safari's 1-minute alarm at the latest), and `new_tab`/`list_tabs` get 75s to outlive that cycle.
- **Extension: screenshots put the user's selected tab back.** `captureVisibleTab` needs the owned tab selected; the extension path left it selected afterwards, so a user browsing the same window lost their tab on every screenshot (the AppleScript path already restored it).
- **Extension: a hardened site's injection block is remembered per origin.** business.facebook.com stalls script injection; the per-tab memory was cleared on every navigation, so the first `evaluate` after each navigate paid the ~10s probe again (356 evaluates ≥10s in one week). The origin now goes straight to the content bridge for six hours. Extension manifest 2.10.8.
- **A tab survives an MCP reconnect or daemon restart.** `SESSION_ID` was a fresh `randomUUID` on every start, so after any reconnect every tool fell through to the user's active tab and was stopped by the ownership guard. The HTTP daemon now persists its session identity to disk (stdio stays random per process), and a receipt minted before three restarts still reads and writes the right tab. Signal exits are logged with signal, ppid and uptime instead of appearing as an orphaned `Cleanup` line.
- **Background connection hardening.** Content-script wake-ups carry an HMAC token derived from the bridge token; a successor worker may take over only within a 20s grace and never while a mutation is already dispatched to the active worker; queued commands whose request timer expired are dropped instead of being delivered out of band. 40+ new tests across bridge auth, profile routing and worker keepalive.
- **The "profile extension unavailable" diagnosis names the real cause.** After three distinct workers fail profile proof, the daemon prints once that `mcpVerifiedProfile` in extension storage holds a nonce-suffixed value (`"<profile> — mcp-profile-check-<nonce>"`) instead of the bare profile name, the exact fix command, and the warning that a daemon restart cannot help because the stuck worker lives inside Safari (read the storage DB together with its WAL — `mode=ro` returns a stale value).

## [2.17.1] - 2026-09-01

### Fixed
- **Clicks now reach controls inside nested open Shadow DOM.** The persistent content bridge previously searched only `document`, so text, selector, snapshot-ref, and coordinate clicks stopped at a custom-element host even though snapshots could see the real control. Click resolution and hit-testing now recurse through open shadow roots, with regression coverage for nested PartnerStack/Impact-style components.
- **A hot-reloaded content bridge can no longer dispatch the same click twice.** Safari may retain an older message listener while installing the updated content script; both listeners used to execute the DOM mutation even though only the first response was returned. Listener generations are now revocable, so exactly one active bridge may handle a click, fill, or evaluation command.

## [2.17.0] - 2026-08-28

### Added
- **`SAFARI_MCP_RAISE_ON_NAVIGATE=1` lets navigation foreground Safari, for agents whose job is *showing* a page.** Voice assistants and demo drivers answer "open YouTube" by navigating, and the focus guard immediately handed the foreground back to the previous app — undoing the very raise the agent asked for. Under the flag, `navigate`/`navigateAndRead` raise the front window and `restoreFocusIfStolen` yields. Off by default: the background-operation posture, and every existing setup, is unchanged. Contributed by [@shinyobjectz](https://github.com/shinyobjectz) ([#96](https://github.com/achiya-automation/safari-mcp/pull/96)).
- **`safari_run_script` can safely recover OAuth popups opened from cross-origin iframes.** The new `clickAndOpenPopup` action accepts one selector or snapshot ref, proves that it resolves to exactly one visible element across all frames, installs a one-shot `window.open` capture in that frame's MAIN world, dispatches one click, and opens the captured HTTP(S) destination through the profile-scoped WebExtension with `active: false` and the exact owned source tab as `openerTabId`. Safari must confirm that direct opener relationship before the new tab receives ownership or a receipt; otherwise only that just-created tab is closed and the flow fails. CAPTCHA/challenge targets fail closed, ambiguous targets are never clicked, popup mutations are never retried, and the result exposes only origin+path plus the opaque tab receipt — never OAuth query or fragment data.

### Security
- **The `/proxy-command` local-token gate compared the shared secret with `!==`.** That comparison returns as soon as two bytes differ, so reply latency leaked how many leading bytes matched — a byte-at-a-time oracle that recovers the whole token from an unprivileged local process, which is exactly the caller the gate exists to keep out (a hostile `postinstall`, say). The comparison now runs through `crypto.timingSafeEqual` behind a length check, and a non-string header — absent, or sent twice so Node yields an array — fails closed instead of throwing where `timingSafeEqual` rejects unequal lengths. Covered by two tests in `test/injection-safety.test.mjs`, verified to fail when the old comparison is put back.

### Changed
- **Compatible dependencies brought current.** `ws` 8.21.1 → 8.21.3 (the only runtime dependency), and dev: `@types/node` 26.1.1 → 26.4.0, `eslint` 10.8.0 → 10.9.1, and `globals` 17.8.0 → 17.11.0. `jsdom` remains on 29.1.1 because version 30 drops Node 20, which this project still supports and tests.

### Fixed
- **The binary npm ships ran only on Apple Silicon Macs with macOS 26 — everyone else got "helper process exited" on every single tool call.** `safari-helper` is a prebuilt Mach-O, and it had been compiled with a bare `swiftc -O`, which stamps the *build* machine's architecture and SDK into the output: arm64-only, `minos 26.0`. dyld then refuses to load it on Intel Macs and on every macOS older than 26. Because the helper is spawned lazily on first use, there was no install-time error and no useful message — just a helper that died at launch behind every tool the user tried. Two people hit this independently from opposite directions ([#96](https://github.com/achiya-automation/safari-mcp/pull/96) reported the macOS 15 dyld rejection; [#98](https://github.com/achiya-automation/safari-mcp/pull/98) tried to add an x86_64 build). The shipped binary is now **universal (arm64 + x86_64) targeting macOS 13**, `scripts/build-helper.sh` pins both knobs so a future rebuild can't silently re-narrow them, and a new test in `test/helper-binary-portability.test.mjs` fails on a single-architecture or too-new binary — verified to fail against the binary this release replaces.
- **`readPage` reported an SPA that was still painting as an empty page.** `innerText` and the TreeWalker fallback both see an empty body mid-render, so the read returned `title + ""` and downstream agents concluded the page was broken. The read now gives the page up to ~2s (4 tries, 700ms apart) to produce any text before returning the honestly-empty result. Contributed by [@shinyobjectz](https://github.com/shinyobjectz) ([#96](https://github.com/achiya-automation/safari-mcp/pull/96)).
- **An OFF→ON toggle mid-`connect` left the old poll loop running beside its successor, and a dequeued command could execute twice over.** The extension had no way to tell an intentional reconnect's `AbortError` from a real one, so the invalidated attempt carried on with a still-true `isConnected`. Poll loops now carry a generation stamp that is bumped *before* the abort, an invalidated attempt hands off to one fresh generation after releasing the re-entrancy lock, and `_commandExecutionTail` holds sole execution ownership until the in-flight command's result POST completes — so the successor loop cannot dequeue a second non-idempotent command in parallel. A prepared reload handoff is also kept by object identity while its exact command is still pending, so an ACK lost after arming no longer blocks every future reload on a still-healthy worker.
- **A new tab's receipt could be minted against `about:blank`.** Safari can resolve `tabs.update()` with the requested URL while `tabs.get()` still reports the bootstrap URL, and a receipt issued in that window was unusable on the very next command. Receipt issuance now waits for Safari to actually expose the navigation.
- **A second retained Safari worker could steal the bridge from a healthy worker and immediately invalidate fresh tab receipts.** The first verified worker now keeps an activity-based lease; another worker is rejected without disabling the lease holder unless the holder is stale or `safari_reload_extension` grants that exact successor a short-lived, one-use handoff capability. Reload stores the capability only long enough to cross `runtime.reload()`, and the host arms it only after the old worker acknowledges the command. The profile handshake still carries a code-capability protocol marker, while reload remains tab-independent: it inherits no receipt, resolves no target tab, activates no window, and grants ownership to nothing.
- **A valid tab receipt could not recover an owned form after OAuth opened a second Safari window.** `switch_tab` reinterpreted the caller's index inside the popup/current window and rejected it even though the receipt had already resolved to one exact owned tab globally. Receipt-based switching now targets that concrete tab id directly across profile windows, accepts a receipt without an index, updates only the MCP session's logical target, and never activates or focuses a Safari tab/window. After an origin-changing OAuth redirect, argument-free `getReceipt` likewise prefers the exact cached/most-recent tab the session already owns across windows instead of the active tab in an older window. Index-only switching remains scoped to the session window, and neither recovery path mints a receipt for an unowned tab.
- **Opaque tab receipts were lost when Safari suspended the extension worker on SPAs or duplicate URLs.** Recovery required the tab's full URL digest to remain byte-identical and globally unique, so a `history.pushState` route change—or a second PartnerStack tab at the same URL—made the original receipt unusable after the worker woke. V3 receipts now bind to a per-Safari-run epoch plus the concrete tab/window identity, refresh URL identity after safe recovery, and keep the original origin boundary immutable. The epoch lives only in `storage.session`: worker suspension preserves it, a browser-session boundary invalidates it, and an unavailable or failed session store blocks authority instead of falling back to restart-persistent local state. Generation guards and serialized authority writes prevent races from republishing stale state, and every unowned write fails closed instead of mutating the active user tab.
- **The Node 20 CI job crashed before two jsdom-backed suites could load.** A bulk dependency update bypassed the existing Dependabot major-version guard and moved `jsdom` 29.1.1 → 30.0.1; jsdom 30 requires Node 22.22.2, 24.15.0, or 26+, while the project still promises and tests Node 20. The dev dependency is restored to 29.1.1, and a repository test now ties that ceiling to the Node 20 matrix row so a future manual bulk update fails with the compatibility reason instead of `webidl.util.markAsUncloneable is not a function` deep inside undici.
- **`safari_doctor` reported a healthy machine as broken whenever the Mac was under load.** The daemon/Accessibility/Screen-Recording checks all hang off one 3-second preflight probe, so a helper that merely answered *late* — swap thrashing, a dozen concurrent MCP hosts — was recorded as "not responding", and the two permission checks that depend on it collapsed to "unknown". Doctor then printed 3/6 with instructions to reinstall safari-mcp and re-grant permissions that had never been revoked. The probe is now retried once with an 8-second window before the daemon is declared down; an immediate re-run of the same command returned 6/6, which is exactly the false alarm this removes.
- **Native clicks silently did nothing on macOS 26 (issue #29).** `safari_native_click` posts a CGEvent, and on Tahoe those events are filtered on their way to a background window: the call returned success, the coordinate was verifiably correct, and the control simply never activated — the worst failure shape, since every caller believed it had clicked. `performNativeClick` now tries an Accessibility press first and only falls through to CGEvent when that finds nothing. The AX path does not travel the HID/CGEvent route at all; it asks the app to activate the control directly, and WebKit turns that into an `isTrusted` DOM click, which is what trust-gated forms actually require. Two helper commands come with it for the cases a coordinate cannot address: `axpress` presses a Safari button by title anywhere in the AX tree (immune to z-order and focus), and `axpressWindow` first locates a Safari window by title, raises it from inside the helper, then presses — so it targets the automation window by name rather than "window 1", and never routes through `osascript`. Both are helper-level commands; no MCP tool is wired to them yet.
- **`safari_doctor` kept steering callers away from a click path that now works.** The macOS 26 banner told every user to reach for `safari_evaluate` or extension clicks on trust-gated forms — advice written when raw CGEvent was the only path native clicks had. With the Accessibility press landing first, `safari_native_click` handles those forms itself, so the banner was sending people around a working door. It now says clicks are covered and scopes the remaining warning to native keyboard and hover, which do still travel CGEvent.

## [2.16.3] - 2026-08-23

### Fixed
- **The startup banner printed nothing at all from 2.16.2 onward.** The runtime tool count added in 2.16.2 read `server` at module scope, but `server` is a local of the per-session `buildServer()` factory — so the banner threw a `ReferenceError` that its own best-effort `catch` swallowed, silently taking the version line and the GitHub link with it. The banner is now a function that receives the server it counts, invoked from `buildServer()` and limited to once per process. CI additionally gates on ESLint's `no-undef`, which had already flagged the bad reference before it shipped; the rest of the lint backlog stays advisory.
- **`safari_switch_tab` could be talked into a tab the session never opened.** A tab that redirects away from the URL we registered (`/dashboard` → `/login`, any 302) stopped matching by URL, so the pre-check fell back to "is this index tracked?" — but `_openedTabs` is keyed by tab *index*, and Safari renumbers every index whenever any tab closes, so a stale key could name one of the user's tabs. The pre-check now requires the tracked index **and** the origin it was opened on, matching the second factor the extension already enforces. This is the only ownership check standing on the AppleScript fallback path.
- **A profile-scoped Safari MCP could become unusable after Apple Events error `-1743`.** Extension workers now discover profile-specific local bridge ports, verify against an existing background tab without opening or focusing a window, migrate the legacy poisoned profile verdict, and may safely carry commands when Apple Events is unavailable only after the profile match is proven.
- **Stateless MCP calls could lose their own form tab, and synthetic clicks failed on Meta Direct Support.** An exact, marked extension-owned tab can now be safely adopted after a transport/session change; duplicate URLs prefer the caller's owned tab; isolated-world click/fill handling dispatches from the real leaf target and preserves `preventDefault`; and `new_tab` returns ownership before slow authenticated pages finish loading.
- **The extension installation guide could disable the extension it had just built.** The documented ad-hoc deep-sign step has been removed in favor of a clean Apple Development-signed build, with an explicit warning not to overwrite the wrapper and embedded-extension signatures.

## [2.16.2] - 2026-08-20

### Fixed
- **Every "how many tools" surface said something different.** The code registers **97** tools, but the startup banner said 96, `package.json` and `glama.json` said 96, and `.mcp.json`/`mcp.json` still said 80 — the last of which is what the GitHub repo description and downstream directories (mcp.so, Glama) had been mirroring since launch. All of them now say 97, and the startup banner no longer carries a hardcoded number at all: it counts the registered tools at runtime, so it cannot drift again.

## [2.16.1] - 2026-08-18

### Fixed
- **Screenshots failed on macOS 26 (Tahoe) with a misleading "Screen Recording permission may have been lost" error.** Tahoe broke `screencapture -l<windowId>` for Safari — it exits 1 with "could not create image from window" for every window, while a plain full-screen capture from the same process succeeds, so permissions were never the problem. When the by-id capture fails, the server now falls back to a full-screen capture cropped to the Safari window's bounds (scaled by `devicePixelRatio`). A locked screen is detected up front and reported as such instead of returning a solid-black image.

## [2.16.0] - 2026-08-14

### Added
- **`safari_query_all` now sees inside cross-origin iframes.** When the main frame matches nothing, the extension re-runs the query across all frames (same fallback click/fill already use) and merges the results instead of reporting "no matches" — embedded editors and third-party widget lists (e.g. GoHighLevel's workflow list) become queryable. Each element now also reports `x`/`y` (center point, relative to its own frame's viewport) and `frame` (the frame's URL) so callers can tell which frame a match came from. Extension 2.10.3 — reload the extension after updating.

### Fixed
- **Screenshots from an MCP-owned background tab either failed with a false Screen Recording error or captured the user's selected tab.** `safari_screenshot` deliberately skipped window capture for background tabs, then fell into an async canvas fallback that Safari AppleScript cannot await. `safari_screenshot_element` took the opposite path and cropped the selected tab of the window, which could expose unrelated personal content. Both tools now reuse the existing select-capture-restore guard: the owned tab is selected only inside the background window, Safari is never raised, and the user's previous tab is restored even when capture fails.

## [2.15.12] - 2026-08-05

### Fixed
- **The WebKit memory guard could never fire in multi-instance setups (#83).** The monitor bailed out for every instance that was not the extension host (the one process that won the port-9224 bind race) — but the host can only sweep tabs *it* opened, so tabs held by the other instances were unreachable by any sweeper and the guard was inert exactly where it was needed. The `_isExtensionHost` gate was redundant with the existing cross-instance `memory-monitor.lock` (atomic `wx` create + stale reclaim), which already guarantees a single sweeper per cycle; the gate is gone, and every instance can now sweep its own tabs, still one at a time.
- **Concurrent instances silently dropped each other's tab-ownership entries (#82).** `_saveOwnershipFile` wrote a snapshot of only the writing process's in-memory Set over the shared `~/.safari-mcp/owned-tabs.json`, so with two live instances the second writer erased every entry the first added after the second hydrated — spurious "no tabs opened yet" refusals and lost restart recovery (fail-safe, but wrong). Saves now merge with the on-disk state (newest timestamp wins) and propagate deletions explicitly so removals aren't resurrected by the merge. The residual read-vs-rename race window shrinks from process-lifetime to sub-millisecond, and losing it still only ever *loses* ownership, never grants it.
- **The profile-window poll never backed off (#81).** With `SAFARI_PROFILE` set and that profile's window closed, the background verification loop retried every 3 seconds forever — and because a genuinely absent window returns the same answer as a flaky detection, the "retry once with a plain `osascript` subprocess" fallback fired on every cycle: ~1,200 process spawns and log lines per hour, per instance, with no cap on `/tmp/safari-mcp-profile.log`. The poll now backs off exponentially per consecutive miss (3s → 6s → … → 60s cap, reset on the first successful detection), the subprocess fallback disarms after 3 consecutive misses (re-armed by any success, so it still covers the flaky-helper case it was built for), and the "window not found" warning logs on the transition into the missing state and then at most once per 5 minutes.
- **`restore-trace.log` no longer lives inside the installed package (#81).** It was written to `__dirname` — wiped on reinstall, read-only in container setups, and mutable state inside `node_modules` either way. It now lives with the rest of the state in `~/.safari-mcp/`.

## [2.15.11] - 2026-07-29

### Fixed
- **All HTTP-daemon clients shared one extension session (#76).** Every client of a shared daemon sent the extension the same process-wide `SESSION_ID`, so the extension keyed all of them as ONE session and could serve one client another client's cached tab. The extension id is now a composite of the process id and the per-connection MCP session id, so per-session isolation holds across the extension bridge too. (Entry backfilled — the release shipped without one.)

## [2.15.10] - 2026-07-28

### Security
- **`npm audit`: 0 vulnerabilities** (was 1 high + 2 moderate). Bumped `@modelcontextprotocol/sdk` to 1.30.0 and pinned `@hono/node-server` to `^2.0.5` via an npm override — the SDK accepts `^1.19.9 || ^2.0.5`, but npm's resolver never crosses the major on its own, so the serve-static path-traversal advisory (GHSA, Windows-only; not reachable in safari-mcp, which is macOS-only and never serves static files) kept resolving to 1.x. Also cleared a high-severity `brace-expansion` unbounded-expansion DoS advisory via in-range `npm audit fix`.

## [2.15.9] - 2026-07-28

### Fixed
- **`safari_save_pdf` was broken end to end in daemon mode — four stacked failures, each unmasked by fixing the previous one.** The tool now works and is verified against a live page; the first three fixes also harden the screenshot fallback paths, which shared them:
  - **PATH:** launchd agents and MCP hosts commonly run with a trimmed PATH (e.g. `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`), and `do shell script` inherits it — so every capture path that spawned a bare `screencapture` died with `sh: screencapture: command not found` (127). All `screencapture` invocations plus the `ioreg` idle-time probe — the only two spawned binaries living in `/usr/sbin` — now use absolute paths.
  - **Screen Recording TCC:** with PATH fixed, capture failed with `could not create image from window`. Spawning `screencapture` from the node daemon (directly or via an `osascript` subprocess) attributes the TCC check to node, which has no Screen Recording grant under launchd — only the signed `safari-helper` does (`safari_doctor` was already green because its preflight runs in the helper). Every capture now routes through `osascriptFast` (NSAppleScript inside the helper), so the shell inherits the helper's grant; the element-screenshot crop path got the same helper fallback behind its direct `execFile` attempt.
  - **PNG→PDF conversion:** the converter ran `python3 -c 'from Quartz import …'`, but current macOS ships pyobjc for neither the system nor the homebrew python3 — `ModuleNotFoundError: Quartz`. Replaced ~30 lines of embedded Python with a single macOS-native call: `/usr/bin/sips -s format pdf`.
  - **Wrong tab captured:** `screencapture -l` grabs the window's *selected* tab, and `savePDF` never selected the session's target tab — so the PDF showed whatever tab the user last left in front, rendered at the target page's width. The measure/resize/capture sequence is now wrapped in `_withTargetTabFronted`, which selects our tab within the window (no app-level focus steal) and restores the user's selection afterwards.

## [2.15.8] - 2026-07-26

### Fixed
- **`safari_close_tab` could close one of the user's tabs.** With no tab index of its own, the close path fell back to `close current tab of window` — the tab the user is actually looking at. "No index of its own" is exactly what a session re-initialised after a transport drop reports while its own tab is still open, so the fallback fired at the worst moment; it closed a user's tab during a real run (#68). This is the destructive sibling of #64, and the fail-open sat in all three layers with one shape — *no ownership recorded* read as permission rather than as refusal: `close_tab` was listed among the ownership-exempt "tab management" operations next to `new_tab`/`list_tabs`/`switch_tab` (the only one of the four that destroys a user tab, and the only one with no compensating check), the AppleScript engine fell back to the front document, and the extension engine's "no tabs owned yet → allow" backward-compatibility branch let the close through. The read paths keep that leniency on purpose — a wrong read costs information, so "read the page I'm looking at" still works for a session that never opened a tab — but the destructive path now closes a tab it can prove it owns or throws. Blanking a window's last tab is pinned to the same proven index, internal cleanup names its tab explicitly, and the extension checks the tab it actually removes rather than the one the guard happened to resolve (#68).

## [2.15.7] - 2026-07-24

### Fixed
- Stdio servers now clean up and exit when their client closes stdin without sending a termination signal, preventing stale Safari MCP process trees from accumulating after sessions end. Thanks to @jgimeno for the fix (#67).

## [2.15.6] - 2026-07-23

### Fixed
- **A session that lost its transport could run caller JavaScript on the user's current tab.** Every fail-closed branch in the tab layer keys on `hasOwnedTab`, which lives in per-MCP-session state. In HTTP-daemon mode a dropped transport makes the client re-initialise, which mints a new session id, and `_st()` hands it a fresh empty state — `hasOwnedTab` false, `activeTabMarker` null. So the guards all read "this session owns nothing" at precisely the moment an agent is mid-task and already owns a tab, and the next op falls through to the front document: whatever the user is looking at. Reproduced live — a `safari_evaluate` issued right after a transport drop returned a user tab's DOM, which is the report in #64. The session state dies; the marker stamped on the tab does not, so the guard now uses it: with no marker of its own, a run refuses any front document whose `window.name` carries an `MCP_` marker (a tab some MCP session opened and this one does not own) and fails closed with no retry. An unmarked front document stays reachable, so "read the page I'm looking at" still works for a session that genuinely never opened a tab (#64).

## [2.15.5] - 2026-07-22

### Fixed
- **Two paths could run caller-supplied JavaScript on a tab this session does not own.** The atomic identity guard — the only check that does not depend on how the tab index was resolved — was built at a single call site instead of where the script is assembled, so two targeted paths went without it: `runJS`'s ghost-recovery retry dropped the prefix (the retry runs precisely when the index has already proven wrong, making the least trustworthy path the only unchecked one), and `runJSLarge` never carried it at all — that is `safari_upload_file` and `safari_paste_image`, the largest payloads in the toolset. The guard now lives in `_tabIdentityGuard()` and every tab-targeted path uses it; `runJSLarge` fails closed instead of retrying, since re-running a file payload on a freshly guessed tab is the exact guess the guard exists to prevent (#64).

## [2.15.4] - 2026-07-21

### Fixed
- **A tracked tab index past the end of the window no longer retargets the session at a user tab.** When the tracked index exceeded the window's tab count (the user closed a tab, or tore one into its own window), `resolveActiveTab()` clamped the index to the *last* tab in the window — which is whatever the user happens to have open there — and logged it as a "proactive fix". Every subsequent navigate/click/fill then landed on that tab, destroying page state (#54). The clamp predates the identity marker (`window.name` / `__mcpTabMarker`, v2.8.3) and was never rewired when its neighbouring branches were; it now fails closed like they do — the session drops ownership and returns `null` instead of guessing (#59).

## [2.15.3] - 2026-07-15

### Fixed
- Clicks and synthetic events are now dispatched with the owning tab fronted (`_withTargetTabFronted`), so they land on our tab and element instead of whatever tab was frontmost.
- `typeText` fires per-character key events on ARIA comboboxes, so async typeahead lists actually load.
- The focus-helper FIFO stays aligned when a request times out — a stale callback no longer swallows a later daemon reply and cascade-times-out `doctor`/`newTab`. Thanks to @jrepp (#53).

## [2.15.2] - 2026-07-05

### Fixed
- **Clean installs were broken since 2.14.0 — `ERR_MODULE_NOT_FOUND: transport.js`.** `index.js` imports `./transport.js`, but the file was missing from the `package.json` `files` allowlist, so every published tarball from 2.14.0 through 2.15.1 omitted it. A fresh `npx safari-mcp` (with no local git checkout) exited immediately and the MCP client saw "Connection closed". `transport.js` is now published. Thanks to @e3nemyMine for the precise report (#50). Workaround for older releases: pin `safari-mcp@2.13.0`.

### Internal
- Added `test/packaging.test.mjs` — asserts every relative import in a published JS file is itself published, so an imported-but-unshipped file turns CI red instead of shipping a broken tarball.

## [2.15.1] - 2026-07-03

### Fixed
- **Shared HTTP mode (`SAFARI_MCP_HTTP`) now self-heals when a session drops.** A request carrying an unknown/expired `Mcp-Session-Id` returned **HTTP 400**, which wedged the MCP client permanently on `"No valid session"` — every shared Claude Code session died the moment its session dropped (idle SSE close, daemon restart, eviction) with no recovery. It now returns **HTTP 404** per the StreamableHTTP spec, so the client transparently re-initializes a fresh session. (A no-session-id, non-`initialize` request still returns 400.)

## [2.15.0] - 2026-07-03

### Added
- **Shared HTTP transport (opt-in `SAFARI_MCP_HTTP`)** — run a single Safari MCP daemon that many Claude Code sessions share over StreamableHTTP, instead of a process per session (~17→1 in heavy use; lower memory and startup cost). The default transport stays **stdio**, so existing npm users see **zero behavior change** — this is fully opt-in. Set `SAFARI_MCP_HTTP=1` (and optional `SAFARI_MCP_HTTP_PORT`) to enable. Design notes in `docs/http-transport-design.md`.

### Changed
- **`safari_doctor`** now reports the macOS version and flags macOS 26+ (Tahoe), where `CGEvent.postToPid` native clicks/keys can silently no-op even with Accessibility granted (issue #29). Bug reports now carry the single most relevant diagnostic fact, and users on the affected range are steered toward `safari_evaluate` / extension-based clicks for trust-gated forms.

### Internal
- Extracted the tab-ownership state machine into `ownership-state.js` with dedicated behavioral tests asserting cross-client isolation and TTL expiry (#39).

## [2.14.0] - 2026-06-18

iOS/WebKit web-dev validation tools, a permission-chain diagnostic, and a reliability +
tooling hardening pass (see PR #37). 96 tools total.

### Added
- **`safari_inspect_viewport`** — validate the `<meta name=viewport>` tag against iOS Safari best practices (device-width, initial-scale, disabled-zoom/WCAG 1.4.4, viewport-fit).
- **`safari_safe_area_insets`** — read live `safe-area-inset` values + `viewport-fit`/`env()` usage (notch / Dynamic Island).
- **`safari_check_pwa`** — audit iOS "Add to Home Screen" / PWA readiness (apple-touch-icon incl. 180×180, manifest, theme-color, status bar, splash).
- **`safari_webkit_compat`** — check every CSS property on the page against THIS Safari via `CSS.supports()` (unsupported props, missing `-webkit-` prefixes, known rendering quirks).
- **`safari_doctor`** — one-shot diagnosis of the macOS permission + daemon chain (Apple Events / Accessibility / Screen Recording / native helper / codesign identity), with the exact System Settings fix per failure.

### Fixed
- **Native clicks no longer report phantom success (issue #29).** `safari-helper` now runs `CGPreflightPostEventAccess()` before posting CGEvents (click/hover/keyboard); when Accessibility / post-event access is missing it returns an actionable error instead of reporting "clicked" while the page never reacted.
- **`safari_evaluate` could return the literal `[object Promise]`** for scripts whose value is a thenable without a literal `await`/`.then` (e.g. `Promise.resolve(x)`, an async IIFE). It now detects that at runtime and resolves via the async poller.
- **Element screenshots cropped wrong on Retina** — `safari_screenshot_element` now scales the crop region by `devicePixelRatio`.
- **`postinstall` codesign re-sign failed silently.** It now warns loudly when the helper can't be re-signed to the stable identifier and verifies the result; fixed a latent bug where `codesign -d` (without `--verbose`) never emitted `Identifier=`, so the early-return/verify never fired. Added a runtime codesign-identity check at startup (catches `npm ci` / `--ignore-scripts` / Docker installs that skip postinstall).

### Changed
- Internal: extracted `response.js` (MCP-response helpers — replaced 82 hand-written envelopes), `injected-validators.js`, and `injected-escape.js`; added an `evalReturningJSON` builder.
- Tooling: added `jsconfig.json` (checkJs), ESLint + Prettier + TypeScript with `lint`/`format`/`typecheck` scripts; `npm test` now uses `--test-force-exit`.
- Tests: +17 behavioral tests (`evaluate-wrapping`, `injection-safety`, `validators` via jsdom) → 32 total.
- Removed the stale, hand-maintained `index.d.ts`.

## [2.13.0] - 2026-06-14

A second correctness/safety + dedup pass following a deep re-audit, and a third
full-codebase pass (2026-06-11) closing the tab-ownership enforcement gaps end to end.

### Fixed — third pass (2026-06-11)

#### Tab safety
- **~20 page-mutating tools called the engine directly with no ownership guard** (`safari_click_and_wait`, `safari_fill_and_submit`, `safari_set_cookie`/`safari_delete_cookies`, all local/session-storage writers, `safari_import_storage`, `safari_drag`, `safari_upload_file`, `safari_paste_image`, `safari_emulate`/`safari_reset_emulation`, `safari_select_option`, `safari_react_select_set`, `safari_mock_route`, `safari_throttle_network`, `safari_override_geolocation`, `safari_handle_dialog`, `safari_resize`) — while `safari_click`/`safari_fill` were guarded via `extensionOrFallback`. All now call `_assertTabOwnership()` first.
- **`safari_run_script` enforces ownership PER STEP while the batch runs.** The single pre-flight check could be defeated mid-batch: `evaluate` was exempt (arbitrary JS in an unowned tab via batching), and a `switchTab`/`navigate` step could move to the user's tab before a `click` executed. `navigate` steps now register ownership of their destination exactly like the standalone tool, and a refused step aborts the whole batch.
- **`_isURLOwned`'s path-prefix match required no segment boundary** — owning `https://site.com/org` also "owned" `https://site.com/org-evil` on the same origin. Matching now requires a real `/` boundary. The matching semantics moved to `ownership-match.js` with a unit suite locking them.
- **The ownership TTL is enforced during the session (touch-on-use)**, not only at file-load — a long-lived session no longer accumulates permanently-owned URLs; entries the session stops asserting against expire after 30 minutes.
- **`_injectHelpersfast()` could inject the MCP helpers into the user's front tab** when tab tracking was lost (it skipped runJS's resolution for speed and dropped its guard with it). Now guarded; the background-injection failure is logged instead of swallowed.
- **Extension: owned-tab state survives MV3 service-worker restarts** (`storage.session`). A worker restart wiped the in-memory Map, silently re-enabling the "no tabs owned yet" compatibility path — i.e. no guard at all — until the next `new_tab`.
- **Extension: `navigate_and_read` never updated the session tab cache**, so the next command inside the 3s cache window resolved against the pre-navigation URL and could fall through to the user's active tab.
- **Extension: a URL match in another window no longer silently retargets the profile window** (a URL collision with a tab in the personal window redirected every subsequent command there). The profile window is re-adopted only when the original window is actually gone.
- **Extension: `close_tab`'s last-tab guard resolved its target from a second `tabs.query`** — a TOCTOU window against concurrent tab changes. The count and the target now come from the same query.

#### Robustness
- **Swift daemon: GCD thread leak on AppleScript timeouts.** Every 30s timeout left a thread blocked in `executeAndReturnError` forever; enough of them exhausted the global pool and wedged the daemon silently. The daemon now counts in-flight executions and exits for a clean respawn once 8 are stuck (the Node watchdog restarts it).
- **Swift daemon: no `autoreleasepool` around the command loop** — command-line Swift never drains the implicit top-level pool, so every `NSAppleScript`/`NSDictionary` accumulated until process exit. The loop body now drains per command.
- **Swift daemon: explicit `exit(0)` on stdin EOF** — threads still blocked inside AppleScript kept the process alive as an orphan holding Apple Events/Accessibility grants after the parent Node process died.
- **Swift daemon: the mouse-restore no longer jumps to (0,0)** when the saved cursor position can't be read (hover + legacy click paths) — the restore is skipped instead.
- **Extension: `connect()` re-entrancy lock** — the startup promise and the keepalive alarm could race two poll loops into existence on a cold worker start.
- **Extension: `evaluate`'s script-injection result key is unguessable now** (`crypto.randomUUID`); the `Date.now()`-based name let a hostile page pre-seed a fabricated result object and steer the agent.
- **Extension: `__mcpGetShadowRoot` is non-writable/non-enumerable** — page scripts can no longer replace it to feed fake shadow roots into snapshots.
- **HTTP bridge: an oversized request body is no longer parsed.** `end` still fires after `destroy()`, so the JSON of a >10MB body was parsed anyway and a second `writeHead` threw `ERR_HTTP_HEADERS_SENT`.
- **`owned-tabs.json` writes are atomic** (tmp + rename) — two concurrent MCP instances could interleave partial writes and corrupt the shared ownership file.
- **Proxy-token write failures are logged** — a silent failure left every secondary instance getting 403 on `/proxy-command` with no trace.

#### Correctness
- **`safari_press_key` sent a bogus `code` for special keys** (`KeyEnter`, `KeyArrowUp`, … instead of the W3C `Enter`, `ArrowUp`); apps that route on `event.code` (Notion, Monaco, Google Docs) ignored the key entirely. Digits map to `Digit1`-style codes now too.
- **Lexical fill (Strategy 2) silently broke on values containing a double-quote or newline** — the value was interpolated into a JSON literal with JS-string escaping only, and `parseEditorState`'s silent catch hid the failure. That site now uses proper dual-layer (JSON-then-JS) encoding.
- **`safari_set_cookie`: `path`/`domain`/`expires` were embedded raw**, then "escaped" with a quote-only replace (no backslash-first) — legitimate values broke the injected JS. Every attribute goes through `escJsSingleQuote()` now.
- **`safari_mock_route`: `contentType` was interpolated with no escaping**; `status` is coerced to a number.
- **`runJSLarge` and `listTabs` ignored the tab marker** and only re-resolved by URL — after a redirect cleared the tracked URL, large-payload ops (upload/paste) could target a stale index, and `list_tabs` reset tracking, causing spurious "tab tracking lost" errors.
- **`_validateFilePath` rejected existing files under `/var/folders/`** — `realpathSync` resolves them to `/private/var/folders/…`, which wasn't on the allowlist.
- **In-page capture buffers are bounded** (console 2,000 / network 5,000 entries) — a chatty SPA grew them without limit, degrading the page (the same memory pressure the WebKit monitor exists to contain).

### Added — third pass (2026-06-11)
- `ownership-match.js` + `test/ownership-match.test.mjs` — the tab-ownership matching/TTL semantics extracted pure and locked by 12 CI-safe unit tests (including the `/org` vs `/org-evil` boundary).
- `scripts/contract-clipboard-restore.mjs` and `scripts/contract-focus-restore.mjs` — manual contract tests for the two historically regressing areas (clipboard restore, focus restore). Not in `npm test`: they need a GUI/pasteboard.
- `npm test` now also runs the unit suites in `test/` (escaping + ownership) alongside the smoke test.

### Changed — third pass (2026-06-11)
- `engines.node` raised to `>=20` (Node 18 is EOL; CI tests 20/22/24).
- Hebrew comments in `index.js` translated to English (public package).
- Dead `_lastNewTabAt`/`NEW_TAB_GRACE_MS` removed; stale comments corrected (idle threshold is 2.5s, helper kill threshold is 5, `newTab`'s count query is not atomic with creation).

### Fixed

#### Tab safety
- **`safari_run_script` and `safari_native_click`/`_type`/`_keyboard` bypassed the tab-ownership guard.** That guard lived only inside `extensionOrFallback`; these tools call the engine directly, so a `fill`/`click` step (or an OS-level native click) could land on the user's tab. The guard is extracted to `_assertTabOwnership()` and applied to `run_script` (per page-mutating step, unless the batch opens its own tab first) and the native tools.
- **`runJS`'s fallback guard required `SAFARI_PROFILE`.** Without a profile, `getFallbackTarget()` returns `"front document"` (the user's active tab), so the `_hasOwnedTab && SAFARI_PROFILE` condition was exactly backwards — it disabled the guard precisely where it mattered most. Now keys on `_hasOwnedTab` alone, matching `runJSLarge` and the ghost-recovery path.

#### Clipboard
- **The user's clipboard could be left holding the tool's text** if the process was signalled to exit inside the 2-second native-paste restore window. A new `flushClipboardRestore()` runs synchronously in the shutdown handler.

#### Daemon / robustness
- **Orphaned `safari-helper` daemons** under the consecutive-timeout kill path (the kill timer and the `exit` handler both scheduled a respawn). `startHelper()` is now idempotent and the kill-path respawn is guarded.
- **Shutdown could hang** — `_cleanupTabs()` is now capped at 3s (`Promise.race`) so a wedged daemon can't block exit.
- **An EPIPE on a `pbcopy` stdin write could crash the whole server** (it reached `uncaughtException` → `process.exit(1)`). All four clipboard writers now go through a single `_pbcopy()` helper with a stdin `error` handler.
- **Native-helper stdin writes** (click/hover/keyboard) now splice their queue callback out on a write error, preventing a FIFO desync where every later response is shifted by one.
- **`safari-helper` (Swift): a `keyCode` outside 0…65535 trapped the daemon** on the `UInt16()` conversion. Now validated.

#### State
- **Ownership TTL never expired** — `_saveOwnershipFile` rewrote every entry's timestamp to `now` on each save, so the 30-minute TTL leaked ownership across sessions (potentially onto the user's tabs). Original timestamps are now preserved.
- **A timed-out extension command was not removed from the HTTP poll queue**, so the extension could execute a stale `navigate`/`click` long after the caller gave up. The timeout now prunes the queue.

#### Other
- **`safari_screenshot_element` crop used a hardcoded 74px toolbar height** instead of the dynamic value, offsetting crops on Sequoia+ (~90px chrome).
- **`safari_run_script` rejected ~10 actions that exist as tools** (`verifyState`, `reactSelectSet`, `nativeClick`, `uploadFile`, …) — added to the dispatch map.

### Changed
- **String escaping deduplicated.** ~50 hand-inlined copies of the security-relevant `\\`-then-`'` recipe are replaced by `escJsSingleQuote()` / `escAppleScriptString()`, with `test/escaping.test.mjs` locking each helper to the historical inline pattern (escaping order is what prevents JS-string / AppleScript breakout).

## [2.12.0] - 2026-06-02

A correctness + security pass across the engine, server, and extension.

### Fixed

#### Async tools that never actually waited (`do JavaScript` can't await a Promise)
Several tools passed an `async` IIFE straight to AppleScript `do JavaScript`, which returns the moment the synchronous portion finishes — handing back an unsettled Promise (`[object Promise]`) instead of the result. This is the same constraint already handled for `safari_evaluate`/`safari_wait_for`; these tools now poll page state from the Node side:
- **`safari_navigate_and_read`** was fully broken — it returned `[object Promise]` instead of the page content. Now polls `readyState`, then reads.
- **`safari_go_back` / `safari_go_forward`** navigated but never updated the tracked URL, so the next operation could target the wrong tab.
- **`safari_reload`** reloaded but never waited for load or refreshed the URL.
- **`safari_click_and_wait`** clicked but never waited; **`safari_fill_and_submit`** submitted but didn't wait for the result page; **`safari_scroll_to`** (text mode) scrolled once instead of looping; **`safari_emulate` / `safari_reset_emulation`** didn't wait for the reload.
- **`safari_get_indexed_db` / `safari_list_indexed_dbs`** returned `[object Promise]` — now routed through the async poller.
- **`safari_screenshot_element`** (canvas path) returned a Promise and never fell through to the reliable screencapture+crop fallback; the `safari_screenshot` canvas fallback and `safari_upload_file` drop-fallback had the same flaw.

#### Injection / escaping correctness
- **`safari_mock_route`**: escape order was reversed (`'`→`\'` before `\`→`\\`), double-escaping quotes and breaking the injected JS. Backslash is now escaped first.
- **`safari_set_cookie` / `safari_set_local_storage` / `safari_set_session_storage` / `safari_delete_cookies`**: keys/values containing a backslash produced invalid JS (only `'` was escaped). Backslash is now escaped first.
- **`safari_get_computed_style`**: CSS property names were interpolated into injected JS unsanitized — now escaped.
- **`safari_navigate` / `safari_new_tab` / `safari_navigate_and_read`**: URLs were only quote-escaped — a backslash or newline could break out of the AppleScript string literal (potential AppleScript injection). Now backslash-escaped and CR/LF stripped.
- **Extension snapshot**: page-controlled attribute values (`aria-label`, `title`, `value`, `href`, …) are now HTML-escaped, so a crafted attribute can't inject a fake `ref=`/`role=` into the snapshot and steer the agent to the wrong element.
- **Extension ref lookup**: attribute values are escaped and the query is guarded, so a page-controlled `aria-label`/`name`/`placeholder` containing `"` no longer throws a DOMException that surfaced as a misleading "element not found".

#### Filesystem safety
- **`safari_save_pdf`**: now validates the output path (allowlist + sensitive-path block) — it could previously overwrite any file. The Python conversion receives paths via `argv` instead of interpolating them into source (the old shell-style escaping was wrong for a Python `-c` string and broke on any path containing a quote).
- **`_validateFilePath`**: the `..` check was dead (`path.resolve()` already strips `..`); it now rejects traversal in the raw input and resolves symlinks, so a symlink under `/Users/` pointing outside the allowlist is caught.
- **Temp-file leaks**: `safari_screenshot_element` (crop) reconstructed the wrong filename and leaked it on error; `safari_upload_file` never deleted the PNG produced by image conversion. Both now clean up.

#### Tab safety & focus
- **Tab-ownership same-origin hole**: once the session opened a single tab on an origin (github.com, google.com, …), *every* tab on that origin — including the user's own — counted as owned, so a click/fill could land in the user's tab. The over-broad rule was removed; same-origin redirects remain covered by the path-prefix check.
- **`safari_wait_for_new_tab`** never registered the found tab as owned, so the next interaction (e.g. after an OAuth popup) was blocked by the tab-safety guard. It now tracks ownership.
- **Focus restore** runs in `finally` inside `extensionOrFallback`, so a failed operation that brought Safari to the front still hands focus back.
- **Clipboard restore** for native paste runs in `finally` — if the helper daemon dies mid-paste, the user's clipboard is restored instead of being left with the tool's text.

#### Robustness
- **HTTP body-size guard** could call `res.writeHead(413)` twice on one oversized request (`ERR_HTTP_HEADERS_SENT`); guarded with `res.headersSent`.
- **Extension poll loop**: a single malformed `/poll` body used to tear down the loop and trigger a multi-second reconnect — it's now skipped. The safety-timeout path uses `continue` instead of re-entering `pollForCommands()` (no overlapping loops).
- **Extension navigate**: sparse pages that are OAuth/redirect callbacks (`code=`/`token=`/`state=` in the URL) are no longer hard-reloaded — the reload dropped POST data and could re-submit forms.
- **`safari_get_local_storage` / `safari_get_session_storage`** no longer throw on a key whose value is `null`.
- Window IDs are validated numeric before reaching `do shell script "screencapture -l<id>"`.
- Stale-detection and proxy-recheck timers are `unref()`'d, so they never keep the Node process alive on their own.
- **Extension Trusted-Types policy** registers only `createScript` now (dropped the unused, world-accessible `createHTML`/`createScriptURL` pass-throughs).

### Deferred (tracked, intentionally not changed here)
- The local HTTP/WebSocket bridge has no auth token — any local process can drive it. The CORS guard already blocks web pages (browsers always send an `Origin`), but a no-`Origin` local request passes. A proper fix needs a native-messaging handshake or a Unix-domain socket and is tracked separately, to avoid breaking the extension transport.
- `manifest.json` `host_permissions: ["<all_urls>"]` is broader than the `http(s)` the bridge needs; narrowing it may force a permission re-grant on installed extensions, so it's deferred.

## [2.11.9] - 2026-05-28

### Fixed

- **MCP `initialize` handshake no longer blocks on profile-window detection at startup.** When launched with `SAFARI_PROFILE=<name>`, the server used to run `await refreshTargetWindow(true)` on the module's top-level await before the stdio loop began responding to the MCP `initialize` request. That call shells out to AppleScript to enumerate Safari windows and match the profile — typically ~50–200ms, but it could exceed 30s if Safari was busy (Spotlight indexing, heavy tab churn, AppleScript daemon stalled). When it did, Claude Code's 30-second MCP handshake timeout fired, the server was killed, and `safari-*` tools silently disappeared from the conversation's tool catalog until the user started a new Claude Code session. The detection now runs in a fire-and-forget async IIFE so module init completes immediately; tool calls that arrive before it finishes already trigger lazy refresh inside `getTargetWindowRef()`, so the targeting behaviour is unchanged.

## [2.11.7] - 2026-05-26

### Fixed

- **Focus theft eliminated on macOS Tahoe.** Three independent gaps in the focus-preservation pipeline let Safari steal the user's foreground app during routine tool calls (`safari_navigate`, `safari_read_page`, `safari_snapshot`, `safari_screenshot`, and any tool that ultimately ran an AppleScript). On Tahoe, Safari implicitly activates itself when an AppleScript mutates one of its windows (`set URL`, `set bounds`, `set current tab`) and `screencapture -l<id>` flashes the window forward mid-capture, so the pre-existing save/restore had race windows that became visible to the user every few calls.
  - **`osascriptFast` is now focus-guarded.** It is the hot path (~5ms via the persistent Swift daemon, 18× faster than the subprocess fallback) and is called from `safari_navigate`, `safari_snapshot`, the tab-resolution layer, the profile-window detector, and dozens of internal helpers. It previously had no guard at all — only the slower `osascript` subprocess wrapper saved and restored the frontmost app. Added a mirror guard gated on `!_focusGuardActive` so nested calls inside `extensionOrFallback` / `runJSLarge` still skip duplicate save+restore work.
  - **Awaited restores.** Three sites (`osascript` subprocess, `runJSLarge`, `screenshot`'s screencapture path) previously called `_helperActivateApp(prev).catch(() => {})` without awaiting. `NSRunningApplication.activate()` is async at the OS level, so the function returned to user-space while Safari was still frontmost — keystrokes during the ~5–50ms race landed in Safari. All three now `await restoreFocusIfStolen(prev)`.
  - **Verify-and-hide fallback inside `restoreFocusIfStolen`.** macOS Tahoe's window-server policy can silently block `NSRunningApplication.activate()`, leaving the previously activated app stuck behind Safari. The function now: activates the saved bundle → settles 5ms (Tahoe needs time to honor the activate) → re-reads frontmost → falls back to `_helperHideSafari()` only if Safari is still on top. Hiding Safari is reliable because the OS auto-picks the next app — which is the one we saved.
- **Background profile-window polling no longer participates in focus-guard.** Every 3 seconds the server polls `tell application "Safari" to return name of window N` to detect profile-window changes. Once `osascriptFast` became focus-guarded this poll became a tiny ~5ms window during which a manual user switch to Safari could be misread as "Safari stole focus" and trigger the hide fallback against them. The polling now passes `noFocusGuard: true` because the script is read-only and provably can't activate Safari.

## [2.11.6] - 2026-05-26

### Security

- **Bumped transitive `qs` 6.15.0 → 6.15.2** via `npm audit fix` to close [Dependabot alert #18](https://github.com/achiya-automation/safari-mcp/security/dependabot/18). `qs` ships with Express (pulled in by `@modelcontextprotocol/sdk` for the HTTP control surface); `qs.stringify` would crash with a `TypeError` on null/undefined entries inside comma-format arrays when `encodeValuesOnly: true`. `safari-mcp` does not set that option, so this was not exploitable in our code path, but the upgrade clears the alert and any downstream user that does set it. No API changes.

## [2.11.5] - 2026-05-26

### Security

- **Bumped `ws` 8.20.1 → 8.21.0** to pick up the upstream fix for a remote memory-exhaustion DoS (CVE-class issue, responsibly disclosed by Nadav Magier). A peer streaming a high volume of tiny fragments or data chunks over modest network traffic could OOM a `ws` server or client. `safari-mcp` uses `ws` for the Safari extension WebSocket bridge, so the receiving side now caps retained fragments and chunks. No API changes.

## [2.11.4] - 2026-05-25

### Fixed

- **`/proxy-command` no longer leaks commands to the wrong Safari profile.** Secondary MCP instances and external HTTP clients can call this endpoint to route a command through the primary instance's extension WebSocket. The endpoint sent every command straight to `sendToExtension()` without checking `SAFARI_PROFILE`, so when the host instance was configured to target a specific profile but the connected extension belonged to a different profile window (e.g. the user's "personal" profile happened to be the one that won the extension-connect race), the command executed in the wrong profile — silently. A real example: a skill ran 8 parallel safari-mcp instances, the MCP tools failed to register, the skill fell back to direct `POST /proxy-command` calls, and every Reddit action ran against the personal profile's Reddit session instead of the dedicated automation profile. `/proxy-command` now returns HTTP 503 with a clear message when `SAFARI_PROFILE` is set on the host, pointing callers at the `safari_*` MCP tools — those route through AppleScript when a profile is configured and stay inside the configured profile window. Secondary instances running under the same `SAFARI_PROFILE` already skipped `/proxy-command` (because `_preferAppleScript` forced the AppleScript path), so they're unaffected; the gate only blocks callers that would have crossed the profile boundary.

## [2.11.3] - 2026-05-19

### Fixed

- **`safari_select_option` now reaches native `<select>` elements inside iframes and shadow DOM.** The tool resolved its target with a plain top-frame `document.querySelector(selector)`, so a `<select>` rendered inside an iframe (for example an embedded Salesforce/Lightning support form) or a shadow root was unreachable — every call returned `Element not found`, even though `safari_snapshot` had captured the element and `safari_click` could resolve it. `safari_select_option` now accepts a `ref` (from `safari_snapshot`): the ref path resolves the element through `mcpFindRef` — the same deep finder `click` uses, which traverses shadow roots and same-origin frames — and the selector path falls back to `mcpQuerySelectorDeep`. Pass `ref` for any select a top-document selector cannot reach.

## [2.11.2] - 2026-05-18

### Fixed

- **Concurrent MCP instances no longer kill each other on startup.** Each `safari-mcp` process used to `SIGTERM` every other instance running more than 10 seconds, to clear "stale" processes from previous sessions. But concurrent instances are supported by design — the first to bind the HTTP port becomes the extension host and the rest proxy commands through it — so this kill was wrong: with multiple Claude Code sessions open, or a restart racing the previous instance, each new process disconnected the others mid-task and the MCP server showed up as "not connected". The cross-instance kill is removed entirely; every instance is already cleaned up by its own MCP client on shutdown.
- **`safari_evaluate` now resolves single-line async scripts that end in a bare expression.** A script such as `const r = await fetch(url); r.status` — multiple statements separated by `;` on one line — returned `(no return value)`: the return-injection only scanned newline-separated lines, so a single line beginning with `const`/`let` was left without a return slot and the async IIFE discarded the trailing expression. `evaluate` now also splits at the last top-level `;` — skipping `;` inside strings, template literals and `for (;;)` headers — so the final expression becomes the awaited result.

## [2.11.1] - 2026-05-18

### Fixed

- **Blank tabs opened via `safari_new_tab` no longer trip "no tabs opened yet" after an MCP process restart.** A tab opened without a URL stays on `about:blank`, which has no unique identity and so was never written to the persisted ownership file (`~/.safari-mcp/owned-tabs.json`). When the host recycled the MCP process, the in-memory `_openedTabs` map was wiped and nothing in the ownership file restored it — every subsequent navigate/click/read was blocked with `Tab safety: no tabs opened yet`, even though the session had legitimately opened a tab. Opening a blank tab now persists a `__mcp-blank-tab__` sentinel (TTL-bounded like every other ownership entry). The sentinel is never a real tab URL, so it cannot falsely match a user's page in `_isURLOwned()`; it only keeps blank-tab ownership alive across a restart.
- **Unhandled promise rejections no longer crash the MCP process.** A single failed async operation — a proxy fetch to the primary instance mid-restart, or an aborted fetch timeout — bubbled to the `uncaughtException` handler (Node's default path for unhandled rejections) and exited the whole process, disconnecting every concurrent session. A dedicated `unhandledRejection` handler now logs the failure and continues: the failed operation stays localized, the process stays healthy.

## [2.11.0] - 2026-05-17

### Fixed

- **Tab targeting no longer drifts to the user's tab during concurrent browsing.** When the user switched Safari tabs while the agent was working, `resolveActiveTab()` could silently resolve to the wrong tab — the agent's reads, clicks and navigations landed on the user's page. Root cause was a chain of fragile heuristics (cached index → tracked URL → `window.__mcpTabMarker`), each of which breaks under concurrent activity: indices shift when the user inserts a tab, the tracked URL is ambiguous when the user has a same-domain tab open, and `window.__mcpTabMarker` is wiped by every navigation. Tab identity reworked:
  - The session tab is now marked with `window.name` as well as `window.__mcpTabMarker`. `window.name` survives full same-origin navigations, redirects and reloads, so the marker is no longer lost on every page load.
  - `resolveActiveTab()` finds the marked tab with a single AppleScript call that loops every tab internally — was N separate daemon round-trips, slow and prone to mis-resolving when a daemon call hiccupped mid-scan. Falls back to a reliable `osascript` subprocess if the daemon call fails.
  - **Fail-safe:** when the marker and URL can no longer positively identify the session tab, resolution refuses to return a stale index — `runJS` throws a clear re-anchor error instead of silently operating on whatever tab now sits at that index.
  - `navigate()` captures its tab index once and targets it explicitly for every internal `runJS`, instead of re-resolving mid-navigation. A cross-origin load transiently clears `window.name` and the tracked URL is stale until the new page settles, which previously made `navigate` lose its own tab.
  - `newTab()` polls `document.readyState` from the Node side before stamping the marker. The previous in-page wait loop was an `async` IIFE that `do JavaScript` never awaits, so it returned immediately and the marker was stamped onto a still-loading page and lost.
  - Tab-ghost recovery now matches Safari's typographic apostrophe (`Can’t`, U+2019); the plain-ASCII check never matched, so `Can’t get tab N` errors silently skipped recovery.

- **`safari_click` no longer reports success when the click was silently ignored.** Sites that gate handlers on `event.isTrusted` (Clutch, G2, Cloudflare-class WAFs) drop synthetic `dispatchEvent` / `.click()` events without error, so `click()` returned "Clicked: …" while nothing happened. `click()` now captures a synchronous page fingerprint (URL, element count, DOM size, focused element) on both sides of the click and reports whether a React handler fired or the page observably changed. When a synthetic click triggers no handler and no effect — re-checked once after a 320ms async grace window — it escalates automatically to a real OS-level CGEvent click (`isTrusted: true`) instead of falsely claiming success.
- **`safari_evaluate` now resolves async scripts instead of returning "(undefined)".** AppleScript `do JavaScript` returns the moment the synchronous portion of a script finishes — it never awaits a Promise — so any script using `await`, `.then()` or a leading `async` had its result discarded. Async scripts are now started fire-and-forget into a page global, and that global is polled synchronously from the Node side until the work settles (the same mechanism `navigate()` uses). The expression normalizer is shared between the sync and async paths: a multi-line script whose last line is `})()` no longer crashes with a `return })()` syntax error, and `fetch(` on its own is no longer misclassified as async (an un-awaited fetch is fire-and-forget), so a sync IIFE that merely mentions `fetch` keeps its return value.
- **`safari_wait_for` actually waits now.** Its in-page wait loop was an `async` IIFE that `do JavaScript` never awaits, so the tool checked the page exactly once and returned immediately — reporting success without ever waiting. The wait loop now runs on the Node side, re-evaluating a single synchronous check against the page each tick until the selector/text appears or the timeout elapses.
- **`navigate` no longer reports a stale page as a successful navigation.** The URL is set through the Swift helper daemon; a cold or crashed daemon could make that `set URL` silently no-op. `navigate` then polled `document.readyState`, saw the OLD page already `complete`, and returned it as if the navigation had succeeded. `navigate` now records the pre-navigation URL — if the page never leaves it, it retries the `set URL` once through the daemon-independent `osascript` subprocess, then throws a clear error if the page still did not move instead of silently returning the wrong page.

### Added

- **Visibility spoofing keeps backgrounded tabs rendering.** The agent's tab is almost always backgrounded while the user browses, and many SPAs (the Meta/Facebook developer console is the canonical case) blank or stop laying out their main content when `document.visibilityState` is `hidden`. Every stamped tab now has `document.visibilityState` / `document.hidden` pinned to `visible` / `false` and `visibilitychange` events suppressed, so a backgrounded automation tab keeps rendering normally.

### Changed

- Swift-helper daemon requests are serialized on the Node side so FIFO response/callback matching holds regardless of the helper's execution model.

## [2.10.9] - 2026-05-14

### Fixed

- **Stable codesign identifier for Accessibility-permission persistence.** The shipped `safari-helper` binary is adhoc-signed with a hash-based identifier (e.g. `safari-helper-555549441c166aa237e130ddbe3d95629266ecaf`). macOS TCC keys Accessibility grants by that identifier, so every `npm install` / rebuild silently invalidated any previously-granted approval — the helper kept reporting success but CGEvent injections never reached non-frontmost Safari content (no `isTrusted` events fired on the page). The PartnerStack network application drawer was the canonical reproducer. `scripts/postinstall.cjs` now re-signs the helper with the fixed identifier `com.achiya-automation.safari-mcp` (preserving entitlements) so the Accessibility grant persists across upgrades. README now documents the one-time `Accessibility → +` step explicitly under "Granting Accessibility to safari-helper".

## [2.10.8] - 2026-05-14

### Fixed

- **Dynamic toolbar height for native click coordinates.** `_getSafariWindowGeometry` previously hardcoded `toolbarHeight: 74` for screen→viewport translation. On modern Safari (Sequoia+) the actual chrome above content is ~90 px, so `safari_native_click` was landing ~16 px above its target — close enough to hit a row but often missing button hit-targets, so the click silently no-op'd. Now computes `outerHeight - innerHeight` from JS at call time and uses that, with a 50–200 px sanity range and fallback to 74 if JS is unreachable. Restores reliable native_click on PartnerStack's network application drawer and any layout where buttons sit close to whitespace.

## [2.10.7] - 2026-05-14

### Fixed

- **Vue 3 v-model checkbox/radio sync.** `mcpClick` was calling `target.click()` and dispatching a synthetic click event for checkboxes and radios, but in some production-stripped Vue 3 apps (PartnerStack network application drawer is the canonical case) the v-model reactive binding silently dropped the state update — the DOM `.checked` flipped, but Vue's internal proxy state never updated, so the next form submission saw the OLD selection. Belt-and-suspenders: after the click, explicitly redispatch `input` and `change` events with `composed: true` (crosses Shadow DOM and Vue Teleport portals) and reset React's `_valueTracker` for the shared React-checkbox case. Restores reliable Next/Submit progression on multi-step Vue forms that gate validation on checkbox state.

## [2.10.6] - 2026-05-14

### Added

- **`safari_react_select_set`** — set a value in a react-select v5 dropdown by walking React fiber up from the target element to find the Select component, then invoking `onChange` directly with the matching option. Bypasses the menu UI entirely. Critical for forms where `safari_click` on the dropdown chevron stops responding after a few rows (Cloudflare custom token form is the canonical case — the indicator's pointer/click handlers silently no-op past row 4 even though the elements still have valid React fibers). Match priority: exact label → exact value → case-insensitive label. Returns `{ok, selected}` on success, or `{ok:false, error:'option not found', available:[…]}` listing up to 30 labels on miss. Either `ref` or `selector` required.
- **`safari_react_select_list_options`** — companion read-only tool. Returns `{ok, total, options:[{label,value}…]}` without opening the menu. Useful when `set` returns "option not found" and you need to see the exact labels (e.g. `Email Routing Rules` vs `Email Routing`).
- **`mcpReactSelectFindInstance` / `mcpReactSelectFlatten` / `mcpReactSelectSet` / `mcpReactSelectListOptions`** — underlying page-injected helpers. Bumps `__mcpVersion` to 6 so existing pages re-inject on next `ensureHelpers`.

### Implementation notes

The fiber walk has two passes: outer DOM-parent traversal (up to 25 levels) and inner fiber `.return` traversal (up to 60 hops) at each DOM level. This covers portal-rendered Select components where the React tree and DOM tree diverge. Grouped options (`{label, options:[…]}`) are flattened before matching. The synthetic action object passed to `onChange(target, action)` mirrors react-select's own `{action:'select-option', option, name}` shape so consumers that branch on `action.action` behave correctly.

### Fixed

- `ensureHelpers` check now requires `mcpReactSelectSet` in addition to `mcpClickWithReact` and `mcpFindText`, forcing re-injection on pages still holding the v5 helpers.

## [2.10.5] - 2026-05-12

### Security

- **Upgrade `fast-uri` 3.1.0 → 3.1.2 (CVE-2026-6321 / GHSA-q3j6-qgpj-74h6).** Resolves host-confusion via percent-encoded authority delimiters and path-traversal via percent-encoded dot segments. fast-uri is transitively pulled through `hono`'s URL parsing on the extension's lightweight HTTP surface.
- **Upgrade `hono` 4.12.14 → 4.12.18.** Rolls up multiple advisories — CSS declaration injection via JSX SSR style object values, JWT NumericDate claim validation in `verify()`, cache middleware ignoring `Vary: Authorization` / `Vary: Cookie`, JSX tag/attribute name HTML injection, non-breaking-space cookie-name bypass, `setCookie` cookie-name validation, IPv4-mapped IPv6 matching in `ipRestriction()`, repeated-slash bypass in `serveStatic`, path traversal in `toSSG()`, and `bodyLimit()` bypass for chunked / unknown-length requests.
- **Upgrade `ip-address` 10.1.0 → 10.2.0.** XSS in `Address6` HTML-emitting methods.

### CI

- **`npm audit` gate now fails the build on `high` or `critical` advisories in production dependencies.** Previously the gate logged but did not fail. Catches future Dependabot misses earlier.

No user-facing behavior changes. Recommended reinstall for transitive-dependency hardening.

## [2.10.4] - 2026-05-08

### Fixed

- **`safari_fill` no longer loses middle paragraphs in ProseMirror/Tiptap editors with no view access (Hashnode-style).**
  When a ProseMirror-based editor doesn't expose its `view` via `pmViewDesc` or React Fiber walk (Hashnode's contenteditable has neither), `safari_fill` previously fell through to char-by-char `beforeinput` + `execCommand('insertText')` per line. On multi-paragraph content with markdown-like first characters (`>`, `**`, `[`), the editor dropped middle paragraphs silently — the result was the first paragraph + a chain of empty paragraphs + the last paragraph. The fix verifies actual content length after the char-by-char pass; if the rendered text is less than 60% of the expected value length, it clears the editor and re-fills via `execCommand('insertHTML')` with paragraph-wrapped HTML. The new return marker `Filled CE (ProseMirror insertHTML fallback, <actual>/<expected>)` makes the path observable.
  Originally surfaced cross-posting a dev.to article body to a Hashnode draft — char-by-char filled 446 chars out of an expected 6800+, retaining only the first and last paragraphs.

- **`safari_fill` synthetic-paste path now explicitly clears pre-existing content before paste.**
  X's `tweetTextarea_0` at `/intent/post?text=...` pre-fills the textarea with the URL's `text` parameter before the page settles. Previous fill logic positioned cursor at the end of the existing content (via `selectNodeContents` + collapse) but didn't delete the selection before dispatching the synthetic `paste` event — most editors replace selection on paste, but X's React handler appended, resulting in duplicated text (`<URL prefill> <safari_fill value>`). The fix adds an explicit `document.execCommand('delete', false, null)` after the selection is set and before the `ClipboardEvent('paste')` dispatch. Affects any contenteditable whose initial content needs to be replaced via the synthetic-paste path (Quill in some configurations, X composer with URL-prefilled text, similar React-driven editors).

## [2.10.3] - 2026-05-06

### Fixed

- **Permanent tab-safety guard: `safari_navigate` (and friends) can no longer overwrite the user's active tab when MCP tab tracking is lost mid-session.**
  Previously, a 30-second `NEW_TAB_GRACE_MS` window guarded against fallback to "current tab of window" only briefly after `safari_new_tab`. After the grace expired, if `_activeTabIndex` was lost (e.g. the tab-ghost recovery path in `runJS` nullified it), `navigate` silently fell back to the user's current tab via `getFallbackTarget()` — and clobbered whatever page the user was working on.
  The fix introduces a session-scoped `_hasOwnedTab` flag set permanently the first time `safari_new_tab` succeeds. Once true, the four entry points that can target a tab — `_assertNotFallingBackToUserTab` (used by `navigate` and `navigateAndRead`), `runJS`'s tab-ghost fallback path, and `runJSLarge` — refuse to fall back to the user's current tab. They throw a descriptive error instead, prompting the caller to re-open a tab via `safari_new_tab`.
  Sessions that never call `safari_new_tab` (e.g. tools that operate on the user's current tab intentionally) are unaffected — the front-document fallback still works for them.
  Originally surfaced by an incident where `safari_navigate('https://old.reddit.com/...')` called ~30 minutes into a session navigated the user's localhost dev tab (which they had clicked back to between commands) instead of the MCP-owned tab.



### Fixed

- **`safari_fill` now handles Quill editors (the LinkedIn share composer 2026 reality).**
  LinkedIn migrated their post composer from ProseMirror to Quill in 2026, which made
  the v2.10.0 ProseMirror-targeted fix inapplicable to LinkedIn. Worse, fill attempts
  on Quill's contenteditable surface crashed the Swift helper daemon and dismissed the
  composer dialog. The fix detects `.ql-editor` ancestors first, locates the Quill
  instance via `.ql-container.__quill` (Quill 2.x) or by walking React Fiber
  (`memoizedProps.quill` / `stateNode.quill`), then commits the value through
  `quill.setContents(delta, 'api')` — bypassing the clipboard, generating no synthetic
  events, and respecting Quill's internal Delta state. If the Quill instance can't be
  located via direct or Fiber access, fill routes to `__NATIVE_PASTE_DIALOG__` (CGEvent
  Cmd+V) — Quill respects real isTrusted clipboard events. Verified post-fill that the
  Quill text actually committed; on mismatch the function returns the same fallback
  signal the wrapper uses for ProseMirror dialog-paste fallback.

## [2.10.1] - 2026-05-01

### Fixed

- **Tab tracking bug — new_tab + navigate could overwrite the user's active tab.** When
  `safari_new_tab(url)` was called with a URL that didn't load (file:// blocked by Safari,
  network error, etc.), the new tab stayed at about:blank, the marker injection ran in a
  context that was wiped by the next navigation, and the very next `safari_navigate` lost
  track of which tab was ours and silently fell back to "current tab of window" — i.e. the
  user's active tab. Real-world impact: testing v2.10.0 on the developer's own machine
  overwrote two of his open tabs (Chatwoot Meta Dashboard, n8n executions).

  Fixes:
  - New `_lastNewTabAt` grace window (30s) — within this window, ANY mutating operation
    that would otherwise fall back to the user's tab now throws a clear error pointing
    back to safari_new_tab. No more silent retargeting.
  - `safari_navigate` re-injects `window.__mcpTabMarker` after every successful navigation,
    so subsequent `resolveActiveTab` marker checks find the tab even after JS context
    was wiped by the navigation.

- **Trusted Types pages (Google Search Console, modern Google admin, banks).** Strategy 2
  of the extension's `evaluate` flow used to call `trustedTypes.createPolicy("mcpEval", …)`
  AFTER the page loaded, which fails on pages that reject new policy creation post-load.
  Now the content script (MAIN world, document_start) pre-registers `__mcpTrustedPolicy`
  BEFORE the page sets `require-trusted-types-for`, and Strategy 2 reuses it. Pages that
  used to silently fail under CSP-strict rules now have a working evaluation path. Take
  effect: reload the Safari extension after upgrading.

## [2.10.0] - 2026-05-01

### Added

- **`safari_verify_state` tool — verify framework state before Submit.** Modern editors
  (ProseMirror, Lexical, Closure, React-controlled inputs) keep state separately from the
  DOM. `el.value` or `el.textContent` can show new text while the framework store still
  holds the old value, so a Submit click sends stale data. Call `safari_verify_state`
  AFTER `safari_fill` and BEFORE clicking Submit; it returns
  `{match, mode, actual, expected, hint?}`. Modes: input, prosemirror, lexical, closure,
  contenteditable. The `hint` field surfaces `_valueTracker` desync — the most common
  Featured.com / Next.js RSC failure mode.

- **Auto-conversion of webp/heic/tiff uploads when the target rejects them.** `safari_upload_file`
  now reads the input's `accept` attribute. If the format isn't accepted (Quora's classic
  `accept="image/png,image/jpeg"` rejects webp), the file is converted to PNG via macOS
  `sips` (no extra deps) before encoding. No-op when `accept` is empty, `image/*`, or
  already includes the source format.

- **Native `<select>` guard in `safari_click`.** LinkedIn-style "select your industry"
  dropdowns look custom but are real `<select>` elements. Calling `.click()` on them
  hands off to the OS option list, which blocks AppleScript until dismissed → tool
  timeout. The click pipeline now detects `SELECT` early and throws a directive error
  pointing at `safari_select_option` plus the first 8 option labels.

### Fixed

- **`safari_fill` standard input/textarea path — Featured.com / HubSpot Formik / React 18.**
  Three coupled bugs caused silent value-mismatch on Next.js RSC and Formik forms:
  1. **`focus` was dispatched LAST** (after `blur` + `focusout`). Formik's onBlur
     validation runs on focused-state transition; firing focus after blur left the field
     in a stale state and validation never re-ran.
  2. **Plain `Event('input')` instead of `InputEvent`.** React 18's reconciler checks
     `inputType` and `data` on input events; without them, the controlled component's
     internal store rejects the change as "not a real edit."
  3. **No `composed: true`.** Events stayed inside Shadow DOM and never reached the
     framework's listeners on the host.

  All three fixed: focus first, real `InputEvent` with `inputType:"insertReplacementText"`
  + `data`, `composed: true` on every dispatched event, and post-fill verification that
  routes to native CGEvent Cmd+V paste if `el.value` doesn't match expected.

- **`safari_fill` ProseMirror dispatch verification.** LinkedIn's PM occasionally accepts
  the `tr.insertText` dispatch but rolls it back on the next tick (its readOnly plugin
  reasserts state). The dispatcher now reads back `view.state.doc.textContent` after
  `dispatch()`; if the value isn't present, fill falls through to `__NATIVE_PASTE_DIALOG__`
  → CGEvent Cmd+V (real isTrusted events).

- **`safari_fill` Reddit nested Shadow DOM events propagate.** All input/change/blur events
  ship with `composed: true`, so nested closed-shadow textareas (Reddit appeals reaches
  4 levels deep) actually notify host listeners.

- **`safari_fill_form` batch — was missing `_valueTracker` and InputEvent.** The single-call
  variant of `fill_form` skipped React state-sync entirely (only the contenteditable branch
  had treatment). Fixed: same setter + InputEvent + composed dispatch + dialog-aware blur
  as the per-field `safari_fill`. Also: prototype-correct setter for textarea and select,
  deep-query through Shadow DOM, and reports `PARTIAL` when post-fill `el.value` doesn't
  match expected.

- **Closure / Medium detection broader.** Used to only match `closure_uid_` keys on the
  element itself or `medium.com` hostname. Now also matches `closure_lm_` keys, walks 10
  levels of ancestors for closure markers, and falls back on `window.goog.events` /
  `window.goog.editor` globals — covers Closure-built editors outside Medium.

- **`mcpReactClick` Fiber walk — React 18 portals (HackerNoon Submit, Radix dropdowns).**
  The synthetic event used to omit `isDefaultPrevented()` / `isPropagationStopped()` methods
  React 18 internally checks. Some portal-rendered components silently no-op when those are
  missing. Now produces a fully-React-18-compatible SyntheticEvent (real
  `MouseEvent`/`PointerEvent` as `nativeEvent`, working flag accessors, `composed: true`,
  pageX/Y, screenX/Y, modifier keys). The walk also tries `onPointerDown` → `onMouseDown`
  → `onMouseUp` → `onPointerUp` → `onClick` in sequence — covers components that open the
  modal on pointerDown and commit on click. Fiber walk depth doubled (15 → 30) and now
  also reads `stateNode.props` for forwardRef components.

### Documented hard limits (still need manual fallback)

- **XPC Web Inspector Protocol.** Apple gates access with a private entitlement; no
  legitimate workaround exists. `safari_evaluate` continues to use AppleScript `do JavaScript`.
- **Trusted Types pages (Google Search Console, modern Google admin consoles).** Pages
  with `require-trusted-types-for 'script'` reject both `do JavaScript` and extension-issued
  evals when the policy is enforced page-wide. Recommended fallback is `safari_snapshot` +
  `ref`-based interactions which don't require JS execution.

## [2.9.3] - 2026-04-22

### Added

- **Lexical editor support (LinkedIn share composer, Meta/Shopify apps).** `safari_fill`
  locates the Lexical editor instance via three cascading strategies: (A) `[data-lexical-editor="true"]`
  ancestor with a `__lexicalEditor` property, (B) DOM-ancestor walk for the same property on
  nested wrappers, (C) React Fiber walk — duck-types any object on props/state/stateNode that
  exposes both `parseEditorState` and `setEditorState`. Once found, it drives the editor via
  its own API — entirely in-page, no CGEvent, no focus shift. Two fill strategies, both pure
  DOM events (the dialog stays open):
    1. Dispatch `beforeinput` with `inputType:"insertFromPaste"` + a synthetic `DataTransfer`.
       Lexical's `handleBeforeInput` reads `dataTransfer.getData('text/plain')` and commits
       through `editor.update()` internally, so state + DOM stay in sync.
    2. Fallback: `editor.parseEditorState()` + `editor.setEditorState()` with a minimal
       `root → paragraph → text` doc. Used when Lexical's paste path ignores the synthetic
       event (some wrapper configurations).

  Why this matters: LinkedIn's composer is a `[role="dialog"]` with a `focusout` listener
  that dismisses the modal. Our previous CGEvent Cmd+V path pasted the text correctly but
  caused the dialog to close mid-paste (the Safari window-activation side-effect briefly
  fired `focusout` on the editor). Lexical's own API never touches focus, so the dialog
  stays open and the Post button becomes enabled.

### Fixed

- **`safari_fill` now survives inside dialog-hosted rich editors.** Three issues previously
  made LinkedIn posting impossible:
  1. The contenteditable fallback dispatched a `blur` event at the end — LinkedIn's composer
     listens for `focusout` and dismissed the dialog, so every fill closed the post box.
  2. When ProseMirror was detected but its `EditorView` could not be reached via `pmViewDesc`
     or the React Fiber walk, fill fell back to `beforeinput`+`execCommand` char-by-char.
     Those events are `isTrusted:false` and ProseMirror's paste handler rejects them — text
     never landed in editor state.
  3. The synthetic `ClipboardEvent('paste')` returned "Filled CE (synthetic paste)" even when
     ProseMirror called `preventDefault` without accepting the payload.

  Primary fix is the Lexical path above. For ProseMirror editors whose view is not reachable,
  contenteditables inside `[role="dialog"]` now route to `_nativeTypeViaClipboard` (CGEvent
  Cmd+V, `isTrusted:true`) as a last resort. The `blur` dispatch is removed — React detects
  the change from `input` alone.

### Changed

- Default contenteditable fill no longer dispatches `blur`. This also fixes silent dismissal
  of other popover editors (Twitter/X composer, Medium inline-reply) that treated the blur
  as "user clicked away".

## [2.9.2] - 2026-04-21

### Documentation

- Added **Commercial Support** section to README — priority bug fixes, integration
  consulting, private deployment support, and training workshops for teams building
  on Safari MCP. Part of the OSS-to-services lead funnel pattern (Plausible, Cal.com,
  Documenso, Supabase).

## [2.9.1] - 2026-04-20

### Added

- **`safari_reload_extension` — hot-reload the Safari extension from disk.** After editing
  `extension/background.js` or `extension/content.js`, call this tool to trigger
  `browser.runtime.reload()` inside the extension. Safari re-reads the files from disk and
  the WebSocket auto-reconnects within ~2 seconds. Eliminates the manual toggle dance in
  Safari → Preferences → Extensions after every code change. This is the final piece that
  makes safari-mcp self-updating — once v2.9.1+ is loaded once, all future extension code
  changes deploy with a single MCP call.

## [2.9.0] - 2026-04-20

### Added

- **`safari_snapshot` — auto-detect open top-layer modals/dialogs.** When a dialog is visible
  (dialog[open], [role="dialog"], [aria-modal="true"], Radix/Headless/MUI containers, or
  Google's `c-wiz[role="dialog"]` / `[jscontroller][aria-modal]` overlays), the snapshot
  now walks the modal FIRST so its refs appear at the top of the tree. Solves the pattern
  where clicking a button opens a dialog but `snapshot` returns only the page behind it
  (common with Google Business Profile, Google Drive editors, Airtable rich dialogs).
  Deduplicates nested modals — the outermost visible modal wins.

## [2.8.9] - 2026-04-20

### Security

- Bump `hono` override from `^4.12.12` to `^4.12.14` to silence dependabot alert #9
  (GHSA: hono/jsx SSR HTML injection via improperly handled JSX attribute names).
  Not exploitable at runtime — safari-mcp only loads `StdioServerTransport` and does
  not render JSX on the server — but the pin is refreshed for clean `npm audit`.

## [2.8.8] - 2026-04-20

### Changed

- **`safari_replace_editor` — React wrapper onChange sync for Monaco embeds.** Two-channel
  write strategy: Monaco `model.setValue()` for the visual + walk the React fiber up from
  `.monaco-editor` until a component with `onChange` + `value` props is found, then call
  its `onChange(text)` to sync React state. Solves the "DOM updated, state stale" pattern
  on sites that wrap Monaco in React (Airtable automations, custom admin UIs) where the
  "Save" button reads from React state, not from the Monaco model.
- Preflight returns a structured JSON status (`{domOk, reactSynced, reactGuarded, hasWrapper, ...}`)
  so callers can distinguish plain Monaco embeds (`Monaco(model)`) from React-wrapped ones
  (`Monaco(model+react)`) and gracefully fall back to the native-paste CGEvent path when the
  wrapper's `onChange` is guarded (readOnly / permission check / no-op).
- Verification tightened: the React sync is only reported successful when the wrapper's
  `value` prop actually changes after the `onChange` call. If `onChange` silently swallows
  the write (common on readOnly previews), `reactGuarded=true` is reported and the fallback
  CGEvent Cmd+A/Cmd+V path runs — no false positives.

## [2.8.5] - 2026-04-19

### Changed

- **README: above-the-fold rewrite applied** — research-backed overhaul of the hero section based on patterns from the top non-corporate MCP projects (Context7 49K⭐, Serena 23K⭐, Desktop Commander 5.9K⭐, BrowserMCP 6K⭐):
  - **Tagline:** shortened from 11 words ("The only MCP server for Safari — native browser automation for AI agents") to a Serena-style category claim: **"The browser for your coding agent."** A second italic line (*"Your real Safari, logged in — no Chrome, no heat, no headless."*) carries the three wedges.
  - **Badges:** reduced from ~10 above the fold to 4 core badges (npm version, downloads, MIT, macOS). Registry/Glama/Awesome/HackerNoon/CLI-Anything moved to the "Listed On" section at the bottom where they belong.
  - **"❌ Without / ✅ With Safari MCP" block** added immediately after the hero — Context7's killer pattern. Framed against the three real alternatives (Playwright, Chrome DevTools MCP, headless scrapers) instead of the defensive "Why not just use X" question.
  - **80-tool list collapsed into `<details>`** — the full tool table is still there for depth, but no longer dominates the scroll experience. Top-level content is now skimmable in under 30 seconds.
  - **Star-scolding block removed** — the "Less than 1% star it" block was an anti-pattern per every top README analyzed. Kept the silent star-history chart at the bottom, which is what Context7/Desktop Commander/Serena all do.
  - **"What agents unlock with Safari MCP" section** added — Serena-style framing of the capabilities an LLM actually benefits from (authenticated sessions, framework-aware form setters, background operation, batched workflow calls).
  - **Community count corrected** — "2,000+ monthly" → "6,000+ monthly" to match current npm downloads (~1,500/week × 4).

No API, tool, or code changes — documentation/positioning only.

## [2.8.4] - 2026-04-16

### Fixed

- **`SESSION_ID is not defined` runtime error on `safari_new_tab`** — introduced by v2.8.3's bulletproof tab marker. The marker code at `safari.js:2151` references `SESSION_ID`, but that const was only declared in `index.js` (not exported), so the separate `safari.js` ES module threw `ReferenceError: SESSION_ID is not defined` whenever a new tab went through the marker path. Symptom: `safari_new_tab` returned `SESSION_ID is not defined` but the tab still opened in Safari — subsequent calls then failed the tab-ownership safety check, making the MCP unusable for form-driven workflows (HubSpot AEO, Semrush AI Visibility, GTmetrix, etc.). Fix: declare a local `const SESSION_ID = randomUUID().slice(0, 8)` in `safari.js` (each ES module gets its own, which is fine — the marker only needs per-process uniqueness).

## [2.8.3] - 2026-04-14

### Fixed

- **Tab tracking: bulletproof identity via `window.__mcpTabMarker`** — discovered during the v2.8.2 launch campaign that `safari_evaluate` could occasionally land on the wrong tab when `safari_new_tab` and `safari_evaluate` were called more than ~500 ms apart and a popup/redirect added a new tab in the meantime. Root cause: `resolveActiveTab` relied on URL prefix matching, which fails when the page redirects (e.g. LinkedIn `/feed/` → `/feed/?shareActive=true`) or when query strings change. Fix: every `safari_new_tab` now writes a unique marker into `window.__mcpTabMarker`, and `resolveActiveTab` uses that marker as the primary identification strategy. The URL/domain matching remains as a fallback for tabs created before the marker was set. Marker survives same-tab navigation, query changes, and history pushState.
- **Resolve cache reduced from 500 ms to 100 ms** — was masking the multi-tab race when calls were spaced more than 100 ms apart but less than 500 ms. The marker check above is cheap (~5 ms), so the tighter cache adds negligible latency.

## [2.8.2] - 2026-04-14

### Added

- **README: Featured on HackerNoon** — added prominent badge and quote linking to the new technical deep-dive [I Had to Reverse-Engineer React, Shadow DOM, and CSP to Automate Safari Without Chrome](https://hackernoon.com/i-had-to-reverse-engineer-react-shadow-dom-and-csp-to-automate-safari-without-chrome) (published 2026-04-14). The article walks through the three hardest problems behind safari-mcp: React's `_valueTracker` workaround, recursive Shadow DOM traversal with MutationObserver caching, and the 4-strategy CSP fallback chain.

## [2.8.1] - 2026-04-14

### Added

- **Auto-sync to MCP Registry on release** — `.github/workflows/release.yml` now publishes to `registry.modelcontextprotocol.io` on every GitHub release using `mcp-publisher` with GitHub OIDC. Previously, `server.json` had to be bumped manually and the publisher run by hand, which meant versions 2.7.7 → 2.8.0 never made it to the registry.

## [2.8.0] - 2026-04-14

### Added

- **Postinstall welcome banner** (`scripts/postinstall.cjs`) — printed once after `npm install`, shows next-step setup and a discoverable star CTA. Skipped silently in CI and when `SAFARI_MCP_SILENT_INSTALL=1` is set.
- **Once-per-day startup banner** in `index.js` — written to stderr (never stdout, so MCP protocol is untouched) on the first server start of the day. Includes version, capability summary, and a one-line star link. Suppressed by `SAFARI_MCP_QUIET=1`.
- **`smithery.yaml`** — Smithery deployment config, points at the existing `smithery-entry.js` (no top-level `await`).

### Changed

- **README revamp for discoverability:**
  - New social-proof badge row: MCP Registry, Glama, Awesome MCP, CLI-Anything.
  - Prominent star CTA block right after Quick Start (was buried at line 568).
  - New "Why Safari MCP and Not the Other Safari MCP Projects?" comparison table — clarifies how this project differs from `lxman/safari-mcp-server`, `Epistates/MCPSafari`, and `HayoDev/safari-devtools-mcp`.
  - Removed duplicate "vs. Chrome DevTools MCP / Playwright MCP" section.
- **GitHub topics** updated for better organic discovery — added `claude-code`, `safari-mcp`, `mcp` to the topic set.

## [2.7.14] - 2026-04-12

### Fixed

- **`safari-helper` now includes `com.apple.security.automation.apple-events` entitlement.** This helps macOS correctly identify the binary's intent and surface the TCC Automation prompt more reliably on first launch from an IDE. Previously, the ad-hoc signature had no entitlements, causing some setups to silently deny Apple Events without ever prompting.
- Added troubleshooting note for "Not authorized" errors after `npm update` — updating changes the binary's cdhash, which causes macOS to silently revoke Automation permission. Users need to re-grant via the `osascript` one-liner.
- Entitlements file (`safari-helper.entitlements`) now ships with the npm package for users building from source.

## [2.7.14] - 2026-04-12

### Fixed

- `safari_press_key` Enter on contenteditable now has a **native fallback** when the JS keydown isn't handled (isTrusted:false rejection by Discord/Slack/etc.). The fallback briefly activates Safari (~80ms), sends a real keystroke, then immediately restores the previous frontmost app — total visual flash <130ms, imperceptible to most users. This closes the last gap in Discord automation: text insertion via `cmd+v` (Slate state-aware) + Enter submission via native fallback. The fallback ONLY fires when the JS path fails (returns `__ENTER_NOT_HANDLED__`), so apps that accept synthetic events still use the zero-focus-steal JS path.

## [2.7.13] - 2026-04-12

### Fixed

- `safari_press_key` Enter on contenteditable no longer inserts a line break. Modern editors (Discord Slate, Slack, Notion, Medium) handle Enter in their own keydown handler to trigger submit/send. The old fallback `execCommand('insertLineBreak')` was double-acting — the app tries to submit AND MCP adds a newline, corrupting the editor state and preventing actual submission. Now:
  - **INPUT** → form submit (unchanged)
  - **TEXTAREA** → insertLineBreak (unchanged)
  - **ContentEditable + Enter** → keydown event only, let the app decide (fixed)
  - **ContentEditable + Shift+Enter** → insertLineBreak (newline, as expected)

## [2.7.12] - 2026-04-12

### Added

- `safari_native_type` tool — inserts text into any editor via OS-level clipboard paste (CGEvent Cmd+V targeted to Safari window). Unlike `safari_fill` which writes to the DOM directly (breaking ProseMirror/Slate/Draft.js internal state), `safari_native_type` goes through the browser's real paste pipeline. The framework processes the paste event natively, so its model stays in sync with the DOM. After calling `safari_native_type`, pressing Enter via `safari_native_keyboard` will actually submit the form — because the framework state matches the visible content. Saves and restores the user's clipboard. No focus stealing.

### Why this matters

This closes the last gap in the Discord/Slack automation chain:
1. `safari_hover` → find server by tooltip name
2. `safari_click` → enter channel
3. `safari_native_type` → paste message into ProseMirror editor (state-aware)
4. `safari_native_keyboard {key: "enter"}` → submit (no focus steal)

Previously step 3 used `safari_fill` which worked visually but the text wasn't "really there" from Discord's perspective — leading to empty submissions on Enter.

## [2.7.11] - 2026-04-12

### Added

- `safari_native_keyboard` tool — OS-level keyboard event via macOS CGEvent, targeted to the Safari window ID without activating Safari. Produces `isTrusted: true` events that bypass React trust checks in Discord ProseMirror, Slack virtualized editors, and similar trust-gated UIs. Supports all common keys (enter, tab, escape, arrows, letters, digits, punctuation) and modifiers (cmd, shift, alt, ctrl). **No focus stealing** — runs entirely in the background.

### Fixed

- Operations that required a real keypress previously had no zero-focus-steal path; users (and automation agents) had to fall back to `osascript "tell application \"Safari\" to activate"` which brings Safari to the foreground and interrupts whatever the user is doing. `safari_native_keyboard` closes this gap so pressing Enter in Discord, Slack, or any ProseMirror-backed editor no longer pops Safari in front of the user.

## [2.7.10] - 2026-04-12

### Added

- `safari_native_hover` tool — OS-level mouse move via macOS CGEvent. Triggers real `:hover` and `mouseenter` handlers on obfuscated UIs (Discord sidebars, portal-rendered tooltips) where JS-dispatched events aren't enough. Dwells for a configurable duration then restores the cursor position. Complements `safari_native_click`.

### Fixed

- **Tab ownership now survives MCP process restarts.** Previously, every time Claude Code (or any other MCP client) recycled the Safari MCP server, the in-memory `_ownedTabURLs` set was wiped, causing `⚠️ Tab safety: no tabs opened yet` errors on the next tool call. Ownership is now persisted to `~/.safari-mcp/owned-tabs.json` with a 30-minute TTL.
- **`safari-helper` now targets macOS 12.0+ instead of macOS 26.** The daemon was shipped in v2.7.9 compiled with `minos 26.0`, which silently failed to launch on macOS 15 and earlier (#15 root cause). Rebuilt with `swiftc -target arm64-apple-macos12.0` so it runs on Monterey through Tahoe.

## [2.7.9] - 2026-04-11

### Fixed

- Remove `pgrep -E` flag that doesn't exist on macOS — memory monitor was emitting `pgrep: illegal option -- E` on stderr on every check (#15)
- Move Safari extension popup inline `<script>` into `popup/popup.js` so MV3 `script-src 'self'` CSP stops blocking it; popup was stuck on "Checking..." indefinitely (#18, thanks @mikhailkogan17)
- Re-sign `safari-helper` daemon with an explicit ad-hoc signature (replaces the linker-signed fallback) so macOS TCC has a stable cdhash to anchor Automation permissions

### Documentation

- README: add **Automation → Safari** to the macOS Permissions table, plus instructions for granting it to the parent IDE and the `osascript` one-shot workaround (#16)
- README: add `codesign --sign - --force --deep` step to the extension build instructions so Safari will actually load the bundle produced by `xcodebuild` (#17)

### Security

- Pin `hono` to `^4.12.12` and `@hono/node-server` to `^1.19.13` via `package.json` overrides, silencing 6 transitive dependabot advisories (not exploitable at runtime — safari-mcp only loads `StdioServerTransport`)
- Add `.github/CODEOWNERS` and expand Dependabot to cover `github-actions` ecosystem
- Publishing to npm now uses OIDC Trusted Publisher instead of long-lived `NPM_TOKEN`; releases gate on a manual-approval `npm-publish` environment

## [2.7.3] - 2026-04-01

### Fixed

- Prevent Safari from auto-launching when closed — `tell application "Safari"` in AppleScript starts Safari automatically; added `pgrep` check before every osascript call to return an error instead of launching Safari

## [2.7.2] - 2026-03-31

### Changed

- Replace Hebrew text in code comments and author headers with English
- Use Unicode escapes for locale-dependent UI strings (Cancel button, error detection)
- Remove unused popup.js (logic is inline in popup.html)
- Add `lang="en"` to popup.html for accessibility

## [2.5.3] - 2026-03-31

### Fixed

- Tab targeting: always re-resolve tab by URL before every command (RESOLVE_CACHE_MS → 0). Cached indices go stale when tabs are opened/closed by other sessions, causing commands to land on wrong tabs

## [2.5.2] - 2026-03-31

### Fixed

- Type text in cross-origin iframes: Extension now falls back to `allFrames: true` when typing in main frame fails, preventing the AppleScript path from stealing focus

## [2.5.1] - 2026-03-31

### Fixed

- Click in cross-origin iframes: Extension now falls back to `allFrames: true` when element not found in main frame, enabling clicks on buttons inside Intercom, Zendesk, and other cross-origin iframe widgets — zero focus stealing

## [2.5.0] - 2026-03-31

### Added

- CGEvent native keyboard support in Swift helper — send keystrokes to Safari without activating the window or stealing focus
- Cross-origin iframe typing: `typeText` and `pressKey` (Cmd+V) now detect when the active element is an iframe and use native CGEvent paste instead of JavaScript

### Fixed

- Focus stealing: `_nativeTypeViaClipboard` and `pressKey` Cmd+V for iframes no longer activate Safari or use System Events — all done via background CGEvent targeting

## [2.1.5] - 2026-03-30

### Fixed

- Memory protection: prevent system crashes from WebKit memory leaks in long-running sessions

## [2.1.4] - 2026-03-29

### Fixed

- ClipboardEvent paste fallback for modern editors that block synthetic input events

## [2.1.3] - 2026-03-29

### Fixed

- Singleton process management: kill stale MCP instances on startup
- Sibling instance detection: don't kill instances started by Claude Code VSCode

## [2.1.2] - 2026-03-29

### Added

- Closure/Medium editor fill via `execCommand` line-by-line insertion
- Native paste for Closure/Medium editors via System Events `Cmd+V`
- Demo GIF in README

### Fixed

- Closure/Medium fill without focus stealing
- Closure/Medium editor fill via synthetic clipboard paste

## [2.1.1] - 2026-03-28

### Added

- Official MCP Registry support (`server.json`)
- `mcpName` field for registry identification
- `mcp.json` for Cursor Directory / Open Plugins

## [2.1.0] - 2026-03-28

### Added

- `safari_native_click` tool: OS-level mouse click via CGEvent (produces `isTrusted` events)
- Window-targeted native click: no mouse movement, no focus steal
- Extension reconnect with exponential backoff
- Architecture documentation for the dual-engine system

### Fixed

- Native click saves/restores mouse position (no cursor stealing)
- Window bounds fallback to direct osascript
- `navigate()` properly waits for page load via sync polling

## [2.0.1] - 2026-03-23

### Added

- Closed Shadow DOM support with screenshot verification
- React `_valueTracker` reset for LinkedIn/React app compatibility
- Fuzzy matching in `select_option` for RTL text and dashes
- CSP fallback strategy chain for `evaluate`
- Smart loading detection with auto hard reload
- Disabled element detection in `click` with clear error messages
- Per-session tab tracking with profile separation
- `glama.json` server metadata

### Changed

- Click text matching: 3-layer matching (exact, deepest, contains)
- `switch_tab` performs visual switch with stale ref warnings
- Richer `snapshot` output
- Closure editor fill improvements

### Fixed

- Tab targeting: commands run on the correct tab after `switch_tab`
- Extension blocked in personal profile to prevent window focus jumping
- Extension skipped when `SAFARI_PROFILE` is set (AppleScript avoids focus steal)
- LinkedIn ProseMirror view detection and paste behavior
- Medium editor: auto-detection, clear error on fill failure, character-by-character mode
- `fill_form`, `type_text`, `press_key`, `scroll`, and `click` bugs from deep audit
- Checkbox React state synchronization
- `select_option` retry via AppleScript fallback
- Screenshot fallback respects `_preferAppleScript`
- AppleScript `clearField` for contenteditable elements
- `requestSubmit` used instead of `form.submit` for WAF compatibility

### Performance

- Extension v2.1 with HTTP polling, profiles, and command queue

## [2.0.0] - 2026-03-19

### Added

- Safari Web Extension engine: 5-20ms operations with real cookies and logins
- Dual-engine architecture: Extension (preferred) + AppleScript daemon (fallback)
- WebSocket bridge connecting Safari Extension to MCP tools
- Pure JS React click with full PointerEvent sequence and Fiber fallback
- OS-level click for React/Airtable/virtual DOM apps via CGEvent
- Tab tracking by URL to prevent hijacking user tabs
- Profile separation via `SAFARI_PROFILE` environment variable

### Changed

- Extension always targets the MCP tab, not the active tab
- Reverted to AppleScript-first for `newTab` to preserve cookies/logins

### Fixed

- Handle `EADDRINUSE` on WebSocket port 9223 gracefully
- Click on `<a>` tags with href navigates directly as fallback
- React click with coordinates on synthetic events and parent traversal
- Evaluate return values and virtual DOM scroll-to-text
- Tab tracking: resolve by URL in single osascript call
- Screenshot: switch to target tab before capture, restore after
- Critical bugs in type casting, evaluate returns, virtual DOM clicks, and new tab navigation
- Removed broken persistent osascript process (136x faster)

### Performance

- Tab caching and `world:MAIN` context for faster execution
- `click_and_read` combined operation
- TreeWalker text search with cached click helpers
- Click payload reduced from 3KB to 200B with retry pattern
- Pre-inject helpers on navigate
- Cached tab resolve with attribute-aware text search
- Combined navigate + newTab into single osascript calls

## [1.0.0] - 2026-03-18

### Added

- Initial release with 80 MCP tools for native Safari browser automation
- Navigation: `navigate`, `go_back`, `go_forward`, `reload`, `new_tab`, `close_tab`, `switch_tab`, `list_tabs`
- Interaction: `click`, `fill`, `select_option`, `press_key`, `type_text`, `hover`, `drag`, `scroll`, `double_click`, `right_click`
- Forms: `fill_form`, `fill_and_submit`, `detect_forms`, `clear_field`, `upload_file`
- Reading: `read_page`, `snapshot`, `get_source`, `get_element`, `query_all`, `extract_links`, `extract_images`, `extract_tables`, `extract_meta`
- Screenshots: `screenshot`, `screenshot_element`, `save_pdf`
- JavaScript: `evaluate`, `run_script`, `click_and_read`, `click_and_wait`, `navigate_and_read`
- Network: `start_network_capture`, `network`, `network_details`, `clear_network`, `mock_route`, `clear_mocks`, `throttle_network`
- Storage: `get_cookies`, `set_cookie`, `delete_cookies`, `local_storage`, `set_local_storage`, `delete_local_storage`, `session_storage`, `set_session_storage`, `delete_session_storage`, `get_indexed_db`, `list_indexed_dbs`, `export_storage`, `import_storage`
- Console: `start_console`, `get_console`, `console_filter`, `clear_console`
- Accessibility: `accessibility_snapshot`, `analyze_page`, `get_computed_style`
- Clipboard: `clipboard_read`, `clipboard_write`, `paste_image`
- Emulation: `emulate`, `resize`, `reset_emulation`, `override_geolocation`
- Waiting: `wait`, `wait_for`, `wait_for_new_tab`
- Other: `handle_dialog`, `performance_metrics`, `css_coverage`, `replace_editor`
- Built on AppleScript + JavaScript injection via `osascript`
- Tab safety: per-session tracking to never hijack user tabs
- macOS-native: zero browser overhead, no Chrome/Chromium dependency

[2.1.5]: https://github.com/achiya-automation/safari-mcp/compare/v2.1.4...v2.1.5
[2.1.4]: https://github.com/achiya-automation/safari-mcp/compare/v2.1.3...v2.1.4
[2.1.3]: https://github.com/achiya-automation/safari-mcp/compare/v2.1.2...v2.1.3
[2.1.2]: https://github.com/achiya-automation/safari-mcp/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/achiya-automation/safari-mcp/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/achiya-automation/safari-mcp/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/achiya-automation/safari-mcp/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/achiya-automation/safari-mcp/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/achiya-automation/safari-mcp/releases/tag/v1.0.0
