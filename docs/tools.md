# Tools (100)

Here you find how an agent works with a page in Safari, and what each of its [100 tools](#every-tool) does.

You do not need these names: ask in your own words, and the agent picks the tools.

## How an agent works with a page

Your AI app gets these habits from Safari MCP when it starts. If your agent does not keep to them, copy the list into its instructions.

1. Open a tab with `safari_new_tab`, and pass the receipt it returns with every later call. That keeps the work in this tab.
2. Look with `safari_snapshot`: the page as text, in which every button and field has its state and a ref, such as `0_3`.
3. Act by ref, with `safari_click` and `safari_fill`. A CSS selector or the words on a button do too, and are waited for up to 3 seconds.
4. See what changed with `safari_snapshot` and `diff: true`.
5. Read long text with `safari_read_page`. Take a picture with `safari_screenshot` when the question is how something looks.
6. Ask the person with `safari_ask_person` for what they alone can do, such as a sign-in.
7. Close the tab with `safari_close_tab`. An agent may have six open, and its oldest one closes when it opens one more.

`safari_new_tab` also takes a `task`, a few words on what the tab is for. You read them under the **Safari MCP** button in Safari's toolbar.

### What a snapshot looks like

A page that sells concert tickets, asked for with `interactiveOnly: true`:

```text
5 elements you can act on, by ref (a named link's address is left out: find shows it; # lines are headings):
# Evening concert
<input ref="0_1" label="Email" type="email" required>
<select ref="0_2" label="Day" value="Friday" options="Thursday | Friday">Friday
<input ref="0_3" type="checkbox">I have read the house rules
<button ref="0_4" disabled>Book
<a ref="0_5">Help
```

Friday is chosen, the box is not ticked, and Book cannot be pressed yet. The agent ticks the box with `safari_click` and `ref: "0_3"`, and asks with `diff: true` what changed:

```text
Changes since the previous snapshot (2 added, 2 removed):
+ <label><input ref="0_3" id="rules" type="checkbox" checked/>I have read the house rules</label>
+ <button ref="0_4">Book</button>
- <label><input id="rules" type="checkbox"/>I have read the house rules</label>
- <button disabled>Book</button>
```

The box is ticked, and Book can be pressed. Their refs are the same as before: an element keeps its ref while it is on the page.

- What is typed into a password field shows as `[redacted 12 chars]`. So does a code or a card number, in a field that the site marks as one.
- The text of the page itself is not hidden. [Safety](safety.md#what-it-can-reach-and-what-it-cannot) says what an agent can reach.

### Asking for less

What a reply holds takes room in the conversation, so the agent asks for the part it needs:

| The agent wants | It adds |
|---|---|
| what it can click or fill in | `interactiveOnly: true` |
| what changed since the last look | `diff: true` |
| the lines with certain words | `find: "Sign in"` |
| one part of the page | `selector: "main"` |
| the next part of a text, after 20,000 characters | `offset: 20000`, to `safari_read_page` |
| more than the 25,000 characters a snapshot gives | a higher `maxChars` |
| the whole reply as a private file, in `~/.safari-mcp/output` | `toFile: true` |

On the front page of Hacker News a whole snapshot took 18,052 characters, `interactiveOnly` 8,091 and the text alone 4,162. That was [measured](token-bench.json) on 14 December 2026 with version 2.25.0; this release also writes labels and states, so its numbers differ.

## Several steps in one call

For a look at a page, one call of `safari_run_script` is enough. This one opens the page in a tab of its own, reads it, takes a picture, counts the links and closes the tab:

```json
{
  "url": "https://example.com",
  "steps": [
    { "do": "read" },
    { "do": "shot" },
    { "do": "eval", "js": "return document.links.length" }
  ]
}
```

- A step is any other tool, with or without `safari_` in front, and what that tool takes.
- Short names are `read`, `see` for a snapshot, `shot`, `eval`, `go`, and `wait` with one of `text`, `selector`, `js`, `url` or `ms`.
- `{ "do": "help" }` lists every step. One is not a tool: `click_and_open_popup` opens a sign-in window as a tab, and needs [a Safari profile](settings.md#which-safari-it-works-in).
- All steps are checked before any of them runs. When one fails, those after it do not run.
- The tab closes after a failure too. With `keepOpen: true` it stays, and the reply holds its receipt.
- `receipt` in place of `url` runs the steps in a tab the agent has open already.
- A call has 45 seconds, or up to 110 with `timeout`, and returns at most three pictures.

Steps in the form of version 2.25.0, `{ "action": …, "args": … }`, still run. Without a Safari profile they need AppleScript, which macOS has to allow, so write new ones with `do`.

## When something did not work

The reply says what happened, and in most cases whether anything ran, so that the agent does not do a thing twice.

| The reply says | What it means |
|---|---|
| `Element not found` | Nothing on the page matches, or the element with this ref has left the page. The agent takes a new snapshot. |
| `Nothing ran.`, `Nothing was clicked` or `No key was sent` | Nothing happened in the page, and the reply says why. The call can be made again. |
| `It may have happened: look at the page before repeating it.` | The page did not answer in time. The agent looks before it does anything twice. |
| `Step 2 of 3 (click):` | This step failed. Step 1 ran, step 3 did not, and what was read before follows. |
| `Tab safety:` | The call did not name a tab that the agent opened, so it was refused. The agent passes a receipt, or opens a tab of its own. |
| `The Safari extension is not connected` | The agent calls `safari_setup`, which says the one next step. |
| `PAGE_NOT_OPENED` | Safari could not open the address and shows a page of its own there. The agent checks the address, or loads it again. |
| `NO_ANSWER_YET` | The site has not sent its page yet. Safari waits about a minute for one, and the agent waits longer or closes the tab. |
| `NO_PAGE` | The tab is blank, or its address gave a file that Safari downloads. Or it went to another page in the middle of the step: then the reply says that the step may be done in part, and the agent looks before it repeats it. |
| `SITE_ACCESS_NEEDED` | Safari does not let Safari MCP work on websites yet. [Step 2 of the setup](setup.md#2-turn-it-on-in-safari) says what to press. |
| `PAUSED_BY_USER` | You stopped the agents. They do work that needs no browser, or stop and tell you. |
| `BLOCKED` | You closed this site to agents, in Safari's settings or on your list of [sites no agent may open](settings.md#sites-no-agent-may-open), so the agent leaves it alone. Or the page shows a site from the list inside itself, and the call needs the real mouse or keys. |
| `SCREEN_LOCKED` | Your Mac is locked, and this step needs the real mouse or keys. Other steps go on. |

After two errors in a row the agent calls `safari_doctor`, which says what is wrong. What you can do yourself is in [Something does not work](troubleshooting.md).

## Every tool

### What the plus means

Most tools work through the Safari extension: the page hears of a click or a key (a page event), and your own pointer and keyboard stay yours. A tool marked (+) can go past the extension, and macOS may ask you to allow that:

| What goes past it | macOS asks for | You see |
|---|---|---|
| the four `safari_native_…` tools | Automation and Accessibility | the agent's tab in its window for a moment, then yours again |
| `safari_resize`, `safari_emulate` and `safari_reset_emulation` | Automation | the window change its size |
| `safari_upload_file` when the page does not take the file, or with `forceNative: true` | Automation and Accessibility | the Mac's own file window, and your pointer move for a moment. It opens while Safari is the app in front, and not otherwise. |
| `safari_save_pdf` of a tab on show, on macOS 15 and older | Automation and Screen Recording | the window grow for a moment |

- Real keys are sent while the agent's window is the front one in Safari, and not otherwise. `safari_type_text` and `safari_press_key` need no window in front.
- Command with Q, W, H or M is never sent, because it would close or hide your Safari.
- On a locked Mac, real clicks and keys become page events, which some sites ignore. The reply says so.
- The [file for the Claude app](apps.md#claude) works through the extension alone, so macOS asks for none of this. Real clicks become page events there too, and what has no other way is not done.

[What macOS may ask for](troubleshooting.md#what-macos-may-ask-for) says where to allow it; macOS 27 calls Accessibility "Device Control and Data Access". In the rows below, "up to" is a default the agent can change, and "at most" is a limit.

### Tabs (5)

| Tool | What it does |
|---|---|
| `safari_new_tab` | Opens an address in a tab behind yours, and returns its receipt. |
| `safari_close_tab` | Closes a tab the agent opened. It never closes one of yours. |
| `safari_switch_tab` | Makes another of the agent's tabs the current one. Safari does not come forward. |
| `safari_list_tabs` | Lists the tabs in the agent's Safari window with titles and addresses, yours included. |
| `safari_wait_for_new_tab` | Waits up to ten seconds for a new tab, and returns its title and address. |

### Go to a page (5)

| Tool | What it does |
|---|---|
| `safari_navigate` | Sends the tab to an address and waits for the page to load. |
| `safari_navigate_and_read` | Goes to an address and returns the page's text in the same reply. |
| `safari_go_back` | Goes back one page in the tab's history. |
| `safari_go_forward` | Goes forward one page in the tab's history. |
| `safari_reload` | Loads the page again, past the cache if asked. |

### Read a page (7)

| Tool | What it does |
|---|---|
| `safari_snapshot` | Shows the page as text, with a ref and the state of every control. |
| `safari_read_page` | Returns the title, the address and the text of the page, or of a PDF, in parts. |
| `safari_get_source` | Returns the page's HTML, up to 200,000 characters. |
| `safari_get_element` | Describes one element: its tag, text, place, attributes, and whether it is visible. |
| `safari_query_all` | Lists up to 20 elements that match a CSS selector. |
| `safari_list_frames` | Lists the page and its embedded frames, so that a script can run inside one. |
| `safari_analyze_page` | Sums up a page: description, headings, counts of links, images and forms, and the opening text. |

### Extract data (5)

| Tool | What it does |
|---|---|
| `safari_extract_tables` | Returns up to ten tables as JSON, headings apart from rows: at most 100 rows each, 200 characters a cell. |
| `safari_extract_links` | Returns up to 100 links with their text, and marks those that leave the site. |
| `safari_extract_images` | Returns up to 50 images with their address, alternative text and size, and says where that text is missing. |
| `safari_extract_meta` | Returns the page's description, canonical address, social tags, structured data, languages and feeds. |
| `safari_detect_forms` | Finds the page's forms, with a selector for each field and each button that sends, at most 30 fields per form. |

### Click and point (8)

| Tool | What it does |
|---|---|
| `safari_click` | Clicks an element by ref, selector, text or position. Your own pointer does not move. |
| `safari_click_and_read` | Clicks, waits for a page to follow, and returns what was clicked and the page's text. |
| `safari_click_and_wait` | Clicks, then waits for an element or for the page to load, and says when that did not come in time. |
| `safari_double_click` | Double-clicks an element or a position. |
| `safari_right_click` | Right-clicks an element or a position, for a page's own menu. |
| `safari_hover` | Tells the page that a pointer is over an element, so its menu can open. |
| `safari_drag` | Drags an element onto another one or to a position, and says where it stands afterwards. |
| `safari_handle_dialog` | Answers the page's next alert, question or prompt in advance: one, within two minutes. |

### Forms and text (11)

| Tool | What it does |
|---|---|
| `safari_fill` | Replaces what a field, a list or a rich text editor holds, and says so when an editor did not take it. |
| `safari_fill_form` | Fills several fields in one call, and says which did not take what they were given. |
| `safari_fill_and_submit` | Fills fields and presses the button that sends them. In doubt it sends nothing, and names the buttons. |
| `safari_clear_field` | Empties a field or a rich text editor. |
| `safari_select_option` | Chooses an option in a native list by its value or its visible words. |
| `safari_react_select_set` | Chooses in a react-select list without opening its menu. |
| `safari_react_select_list_options` | Lists what a react-select list offers, without opening it. |
| `safari_type_text` | Adds text where the caret is, beside what is there. A field gets up to 200 characters one by one, with the key events a page may listen for. |
| `safari_press_key` | Presses a key in the page: Enter submits, Tab moves to the next field. With Command-C the agent gets the marked text, and your clipboard stays as it is. |
| `safari_replace_editor` | Replaces everything in a code editor: Monaco, CodeMirror or Ace. |
| `safari_verify_state` | Checks that a field, a box, a list or an editor holds all that it should, and says where the two first differ. |

### Files and clipboard (4)

| Tool | What it does |
|---|---|
| `safari_upload_file` | Gives the page a file from your Mac: in its file field, through the button that opens one, or where files are dropped. Tried with 12 MB. [(+)](#what-the-plus-means) |
| `safari_paste_image` | Puts a picture from a file into the editor that has the focus. Your clipboard stays as it was. |
| `safari_clipboard_read` | Reads the text on your clipboard. |
| `safari_clipboard_write` | Puts text on your clipboard for two seconds. What you had copied comes back then. With `keep` the text stays, for when you ask for a copy. |

What you had copied comes back whole, a picture or a file as well as text. Where that is not possible, as with more than 20 MB, your clipboard is left alone, and `safari_clipboard_write` says that it did nothing.

### Scroll (3)

| Tool | What it does |
|---|---|
| `safari_scroll` | Scrolls the page up or down, by 500 pixels or as far as asked. |
| `safari_scroll_to` | Scrolls to an exact position on the page. |
| `safari_scroll_to_element` | Scrolls to an element, or down until some words can be seen, on the page or in the list that scrolls, for up to ten seconds. |

### Wait (2)

| Tool | What it does |
|---|---|
| `safari_wait_for` | Waits up to ten seconds for an element or some words to appear. |
| `safari_wait` | Waits a number of milliseconds, 60 seconds at most. |

### Several steps and scripts (3)

| Tool | What it does |
|---|---|
| `safari_run_script` | Does several steps in one call, in a tab of its own or a given one. |
| `safari_evaluate` | Runs JavaScript in the page, for 25 seconds at most, and returns its value. |
| `safari_eval_file` | Runs a JavaScript file from your Mac in the page and returns its value. |

- In a script, `return` and `await` work at the top level. A script that fails comes back as an error.
- On a site that refuses scripts, a script sees the page's elements, cookies and storage, but not its variables. The reply says so.

### Pictures and PDF (3)

| Tool | What it does |
|---|---|
| `safari_screenshot` | Takes a JPEG picture of the part in view, or of the whole page. |
| `safari_screenshot_element` | Takes a picture of one element. |
| `safari_save_pdf` | Saves the whole page as a picture in a PDF, so its text cannot be selected. [(+)](#what-the-plus-means) |

- A tab behind another one, a whole page, and any tab of a locked Mac are drawn by the page itself, so your tab stays where it is. Videos, frames of other sites and some images can be missing, and the reply says so.
- `exact: true` brings the agent's tab in front of yours for a moment, and takes the picture from Safari.
- A picture ends after 8,000 pixels of a long page, and a PDF after 16,000.

What a PDF in a tab says comes from `safari_read_page`:

- It comes page by page, a table row by row with a tab between the cells, and Hebrew and Arabic in their order.
- A scan, a file with a password, and one whose maker does not allow copying say so. `safari_screenshot` with `exact: true` shows the part in view instead.
- A file of more than 30 MB is not read.

### Real mouse and keys (4)

| Tool | What it does |
|---|---|
| `safari_native_click` | Clicks with a real press, for a page that ignores page events. Your pointer stays put. [(+)](#what-the-plus-means) |
| `safari_native_hover` | Tells Safari for a moment that the real mouse is over an element, so its menu or hint can open. [(+)](#what-the-plus-means) |
| `safari_native_type` | Types into a field or a rich editor as real input. [(+)](#what-the-plus-means) |
| `safari_native_keyboard` | Presses a real key, with Command, Shift, Option or Control if asked. What it copies goes to the agent, and what you had copied comes back. [(+)](#what-the-plus-means) |

### Window and device (4)

| Tool | What it does |
|---|---|
| `safari_resize` | Changes the size of the window that holds the agent's tab, and moves it to the top left corner of the screen. [(+)](#what-the-plus-means) |
| `safari_emulate` | Sizes the window as a phone or tablet. Page scripts see that device until a reload. [(+)](#what-the-plus-means) |
| `safari_reset_emulation` | Gives the window its size back and removes the device's name from the page. [(+)](#what-the-plus-means) |
| `safari_override_geolocation` | Gives the page a made-up location in place of the real one. |

### Console (4)

| Tool | What it does |
|---|---|
| `safari_start_console` | Starts to record the page's console messages, until the page is left or reloaded. |
| `safari_get_console` | Returns the recorded console messages. The first look at a page starts the recording. |
| `safari_console_filter` | Returns the recorded messages of one level, such as errors. |
| `safari_clear_console` | Forgets the recorded messages. |

### Network (7)

| Tool | What it does |
|---|---|
| `safari_network` | Lists up to 50 requests of the page, with addresses, sizes and times. |
| `safari_start_network_capture` | Starts to record the requests of the page's scripts, until the page is left or reloaded. |
| `safari_network_details` | Returns up to 50 recorded requests: address, method, status and time, and the response headers of those made with `fetch`. The first look at a page starts the recording. |
| `safari_clear_network` | Forgets the recorded requests. |
| `safari_mock_route` | Answers the page's own requests to an address with a reply the agent writes. |
| `safari_clear_mocks` | Takes back every reply set with `safari_mock_route`. |
| `safari_throttle_network` | Delays the page's `fetch` requests, or makes them fail as if offline. |

### Cookies and storage (13)

| Tool | What it does |
|---|---|
| `safari_get_cookies` | Reads the cookies that the page's scripts can see, so not the HttpOnly ones. |
| `safari_set_cookie` | Sets a cookie for the page's site. |
| `safari_delete_cookies` | Deletes one cookie, or all that the page's scripts can see, so not the HttpOnly ones. It says which are gone. |
| `safari_local_storage` | Reads what the site keeps in localStorage: one value whole, or all of them shortened. |
| `safari_set_local_storage` | Writes a value to localStorage. |
| `safari_delete_local_storage` | Deletes one value from localStorage, or all of them. |
| `safari_session_storage` | Reads what the site keeps in sessionStorage: one value whole, or all of them shortened. |
| `safari_set_session_storage` | Writes a value to sessionStorage. |
| `safari_delete_session_storage` | Deletes one value from sessionStorage, or all of them. |
| `safari_export_storage` | Returns the readable cookies and both storages as JSON. HttpOnly sign-in cookies are not in it. |
| `safari_import_storage` | Puts an exported JSON back into the page: cookies and both storages. |
| `safari_list_indexed_dbs` | Lists the site's IndexedDB databases. |
| `safari_get_indexed_db` | Reads up to 20 records from an IndexedDB database. |

### Check a page (8)

| Tool | What it does |
|---|---|
| `safari_accessibility_snapshot` | Shows the roles, names and states of the page's elements, up to five levels deep. |
| `safari_get_computed_style` | Returns the CSS values an element ends up with. |
| `safari_css_coverage` | Finds CSS rules that match nothing on the page. |
| `safari_performance_metrics` | Returns load times, paint times, and how much the page loaded. |
| `safari_inspect_viewport` | Checks the viewport tag for iPhone problems. |
| `safari_safe_area_insets` | Checks whether the page makes room for an iPhone's notch (safe areas). |
| `safari_check_pwa` | Checks whether the page is ready for "Add to Home Screen" on iPhone. |
| `safari_webkit_compat` | Checks the page's CSS against this Safari, and names what it does not know. |

### You, setup and help (4)

| Tool | What it does |
|---|---|
| `safari_ask_person` | Asks you for what you alone can do, such as a sign-in, and waits. |
| `safari_setup` | Finds out what is missing between the agent and Safari, and says the next step. |
| `safari_doctor` | Says what works, what is missing, and what to do about it. |
| `safari_reload_extension` | Reloads the extension from disk, for people who change its code. |

## Loading tools on demand

Some AI apps, such as Claude Code, load a tool when it is needed. Safari MCP asks the agent to load the usual ones in one search, and again after a long conversation was compacted:

```text
safari_run_script, safari_new_tab, safari_evaluate, safari_screenshot, safari_snapshot, safari_read_page,
safari_navigate, safari_click, safari_fill, safari_wait_for, safari_eval_file, safari_close_tab
```

- Write a name as your app's own list spells it, such as `mcp__safari__safari_click`.
- A tool that is not loaded can still run as a step of `safari_run_script`.

## Approvals

Your AI app decides when it asks you before a tool runs, as [Safety](safety.md#the-approvals-of-your-ai-app) explains. Safari MCP tells it what kind of tool each one is:

| Tools | Their mark |
|---|---|
| 32 that change nothing, such as those that read a page | `readOnlyHint`. An app can run them side by side, and ask you less about them. |
| 23 whose work can be put back, such as opening a tab or scrolling | `destructiveHint: false` |
| seven that read secrets: cookies, stored data, your clipboard, recorded requests | none, on purpose, so that an app goes on asking you |
| the rest, such as clicks, forms, uploads and scripts | neither of the two, so that an app goes on asking you |

## A smaller set

`SAFARI_MCP_TOOLS` sets which tools your AI app gets, so that their descriptions take less room in the conversation. [Settings](settings.md#where-to-write-a-setting) says where to write it.

| `SAFARI_MCP_TOOLS` | Your AI app gets |
|---|---|
| not set, or `all` | every tool |
| `core` | the 34 everyday ones below |
| `core,safari_save_pdf` | those, and each one you name |

These are in `core`, each with `safari_` in front:

```text
new_tab, close_tab, list_tabs, switch_tab, wait_for_new_tab, navigate, navigate_and_read, go_back, reload,
snapshot, read_page, get_element, extract_links, screenshot,
click, click_and_wait, hover, scroll, handle_dialog, wait_for,
fill, fill_form, type_text, press_key, select_option, upload_file,
run_script, evaluate, eval_file, get_console, network, ask_person, setup, doctor
```

- The [file for the Claude app](apps.md#claude) is set to `core`.
- With `core`, the steps of `safari_run_script` still reach every tool. A list of names of your own holds for the steps too. To use it as a limit, see [Fewer tools](safety.md#fewer-tools).
