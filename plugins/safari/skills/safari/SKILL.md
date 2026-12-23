---
name: safari
description: Works in the user's own signed-in Safari on this Mac. Opens a page, reads it, checks how it looks, clicks, fills in forms, uploads files, takes screenshots, runs JavaScript, tests a site. Use it before the first safari_* tool call or safari-mcp command of a session, and whenever a task needs a real browser, such as open the site, check the page, take a screenshot, fill in the form, log in, test it live, see how it looks on a phone. Not for what curl answers (status codes, headers, public JSON or plain text).
license: MIT
metadata:
  source: https://github.com/achiya-automation/safari-mcp
---

# Safari

All sessions on this Mac share one Safari with the person who uses it, and it takes only a few commands at a time. So: few calls, short calls, no loops.

## 1. Pick the route

| You need | Use |
|---|---|
| A status code, headers, public JSON or text | `curl`, no browser |
| One look at a page: what it says, a value, is X there | `safari-mcp look <url>` in a shell, or the tool `safari_run_script {url}` |
| To see how it looks | `safari_run_script {url, steps:[{do:"shot", maxWidth:800}]}`: the picture is in the reply |
| To work in a page: fill, click, look again | the tools, section 2 |
| A loop, a script, a pipe, a subagent without these tools | `safari-mcp`: [references/cli.md](references/cli.md), which `safari-mcp guide` prints for a subagent |
| Something rare: console, network, PDF, cookies, tables | any tool can be a step: `{do:"help", word:"pdf"}` finds its name, `{do:"help", tool:"save_pdf"}` says what it takes |

```bash
safari-mcp look https://example.com                                    # its text (no such command? npx -y safari-mcp look …)
safari-mcp look https://example.com --find "Pro|Team"                  # only the lines with one of these
safari-mcp look https://example.com --eval 'return document.title' -q  # only the answer
```

Where tools load on demand, load these in one ToolSearch `select:` call, spelled as your tool list spells them, and again after the conversation was compacted: safari_run_script, safari_new_tab, safari_evaluate, safari_screenshot, safari_snapshot, safari_read_page, safari_navigate, safari_click, safari_fill, safari_wait_for, safari_eval_file, safari_close_tab.

## 2. Work in a page

1. **Open** with `safari_new_tab {url, task}`, at the final address. `task` says in a few words what this is for, in the person's own language: they see it on their Mac. Keep the `receipt` and pass it on **every** call, to a subagent too: it proves that the tab is yours.
2. **Look** with `safari_snapshot {find:"Save|Price"}` (a few hundred characters) or `{interactiveOnly:true}`. The whole page only when you don't know what is there.
3. **Act** with `safari_click {ref}` or `{text}`, `safari_fill {ref, value}`. What is not on the page yet is waited for, 3 seconds. An element keeps its ref while it is on the page.
4. **Check** with `safari_snapshot {diff:true}`: only what changed.
5. **Close** with `safari_close_tab {receipt}`, also after a failure. A session has 6 tabs; the seventh closes the oldest.

Steps with no decision between them go in one `safari_run_script`. With `url` it opens a tab of its own and closes it; with `receipt` it works in yours. It has 45 seconds, at most 110 with `{timeout:110000}`, and brings at most 3 pictures.

```json
{"url":"https://example.com/pricing","steps":[{"do":"wait","text":"per month"},{"do":"see","find":"Pro|Team"},{"do":"shot","maxWidth":800}]}
{"receipt":"…","steps":[{"do":"fill","selector":"#q","value":"lamp"},{"do":"press_key","key":"Enter"},{"do":"wait","text":"results"},{"do":"read","maxLength":3000}]}
```

## 3. The cheapest tool for the question

| Question | Tool |
|---|---|
| What does it say, page or PDF? | `safari_read_page`: 20,000 characters, the next with `{offset:20000}`, or all of it in a file to grep with `{toFile:true}` |
| Is X there, which button is it? | `safari_snapshot {find:"X"}` |
| Is this element visible, how big, where? | `safari_get_element {selector}` |
| The same for many elements, or any sum | one `safari_evaluate` that returns one small JSON |
| Did it load, did the row appear? | the step `{do:"wait", text:"Saved"}`, or `selector`, `js`, `url`; else `safari_wait_for`. Never sleep and look in turns |
| How does it look? | `safari_screenshot {maxWidth:800}`, 1280 when small text must be readable |
| How does it look on a phone? | the `safari_run_script` below. It answers how wide the page came out: above 375, something sticks out |
| What is in a frame of another site? | `safari_list_frames`, then `safari_evaluate {script, frame}` |

```json
{"url":"https://example.com/pricing","steps":[{"do":"eval","script":"const f = document.createElement('iframe'); Object.assign(f, { src: location.href, width: 375, height: 812 }); f.style.border = 0; document.body.replaceChildren(f); await new Promise((done) => { f.onload = done; }); return f.contentDocument?.documentElement.scrollWidth ?? 'this site forbids frames'"},{"do":"screenshot_element","selector":"iframe"}]}
```

## 4. JavaScript in a page

- `return` and `await` work at the top level. A long script goes in a file: `safari_eval_file {path}`.
- One script has 25 seconds. Start long work, return at once, then `{do:"wait", js:"window.done"}`.
- A script runs once. After "may have run", look at the page before you run it again.
- Some sites refuse scripts, such as GitHub. Yours then runs beside the page: it sees the elements, cookies and storage, but not the page's variables. The reply says so.
- Don't call a site's private API with your own `fetch` to save a click: some sites answer by signing the person out. `safari_network` shows what the page itself loaded.

## 5. Forms

- `<select>`: `safari_select_option {selector, value}`, where `value` is what the option says. A drawn dropdown: click it, snapshot, click the option.
- A rich text editor: `safari_fill`, then see that the page noticed it (a counter, an enabled button). If not, or for formatted text: [references/editors.md](references/editors.md).
- A file: `safari_upload_file {selector, filePath}`, where the selector names the file field, the button that opens it or the place for dropped files. Don't click it first. Then check that the page shows the file.
- "Are you sure?" is answered before the click that asks it: `safari_handle_dialog {action:"accept"}`.
- **Send, post, pay, delete: one click.** Then look for the result: the item in the list, the "sent" line. Seeing nothing yet is no reason to click again.

## 6. The person

- What only they can do, such as signing in, a code from their phone or a payment: `safari_ask_person {what, receipt}`, in their language. They get a notification on the Mac. It waits up to 50 seconds; "still waiting" means call it again with the same receipt, now or after other work. Never ask for a password or a code in the chat, and never type one.
- PAUSED_BY_USER: they paused browser agents. BLOCKED: they keep agents out of that site. Neither is an error: don't retry, and don't look for another way in. Go on without it, or say so and stop.
- Never bring Safari to the front, and never touch a tab that you didn't open.
- Never open an address whose path is a key (a signing, reset or magic login link). Never snapshot, read or photograph a page that shows a password or an API key: click its copy button by selector.

## 7. When a call fails

The message says what happened, whether anything ran, and what to do. Go by the middle part.

- **Nothing ran** (Safari was busy, its extension was asleep, the tab had moved on): do what it says, once. The second time call `safari_doctor`, and not before the first call.
- **It may have run**: look first (`find`, `safari_read_page`), then repeat only what did not happen.
- **No such tab**: it was closed. Open the address again. Don't restart anything yourself.

Locked screen: all of this still works, screenshots included. File dialogs and typing into a frame of another site don't, and `safari_native_*` become page events that a strict site ignores. Leave that step, finish the rest, say so.

`references/this-mac.md` holds what this person wrote about their own Mac. If it exists, read it before you sign in or publish.
