<div align="center">

<img src="social-preview.png" alt="Safari MCP Server — 100 native browser automation tools for AI agents on macOS" width="100%">

<br/>

# 🦁 Safari MCP

**The browser for your coding agent.**

*Your real Safari, logged in — no Chrome, no heat, no headless.*

[![npm version](https://img.shields.io/npm/v/safari-mcp)](https://www.npmjs.com/package/safari-mcp)
[![npm downloads](https://img.shields.io/npm/dm/safari-mcp)](https://www.npmjs.com/package/safari-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![macOS](https://img.shields.io/badge/macOS-only-blue)](https://www.apple.com/macos/)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/achiya-automation/safari-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/achiya-automation/safari-mcp)

[Install in VS Code](vscode:mcp/install?%7B%22safari-mcp%22%3A%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22safari-mcp%22%5D%7D%7D) ·
[VS Code Insiders](https://insiders.vscode.dev/redirect?url=vscode-insiders:mcp/install?%7B%22safari-mcp%22%3A%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22safari-mcp%22%5D%7D%7D) ·
[Install in Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=safari-mcp&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22safari-mcp%22%5D%7D)

**100 tools** · **No Chrome/Puppeteer/Playwright needed** · **~5ms per command** · **60% less CPU than Chrome**

[Quick Start](#quick-start) · [All 100 Tools](#tools-100) · [Examples](examples/) · [Why Safari MCP?](#safari-mcp-vs-alternatives) · [Architecture](#architecture) · [Changelog](CHANGELOG.md)

![Safari MCP Demo](https://github.com/achiya-automation/safari-mcp/raw/main/assets/safari-mcp-promo.gif)

</div>

## ❌ Without Safari MCP

Your AI agent needs to browse. So it either:

- **Spins up Chromium via Playwright** — with no logins, no cookies, no sessions
- **Uses Chrome DevTools MCP** — and melts your fan running a second browser
- **Relies on headless scrapers** — blocked by Cloudflare, reCAPTCHA, and bot detection

## ✅ With Safari MCP

Your AI drives the **Safari you're already logged into** — Gmail, GitHub, Ahrefs, Slack, banking.

Native WebKit. ~60% less CPU. Background operation. 100 tools. One `npx` command. macOS only.

> 📰 **Featured on freeCodeCamp:** [How to Connect Your AI Coding Agent to a Browser on macOS](https://www.freecodecamp.org/news/how-to-connect-your-ai-coding-agent-to-a-browser-on-macos/) · [HackerNoon: Reverse-Engineering React, Shadow DOM, and CSP](https://hackernoon.com/i-had-to-reverse-engineer-react-shadow-dom-and-csp-to-automate-safari-without-chrome)

> 🍎 **Apple ships an official Safari MCP** — `safaridriver --mcp`, first in Safari Technology Preview 247 (July 2026) and in stable Safari since 27.0. It drives an isolated automation session for debugging. safari-mcp drives the **real Safari you're already logged into** — your cookies and sessions, in the background, with 100 tools. See the full comparison below.

---

## Highlights

- **100 tools** — navigation, clicks, forms, screenshots, network, storage, accessibility, and more
- **Zero heat** — native WebKit on Apple Silicon, ~60% less CPU than Chrome
- **Your real browser** — keeps all logins, cookies, sessions (Gmail, GitHub, Ahrefs, etc.)
- **Background operation** — Safari stays in the background, no window stealing
- **No browser dependencies** — no Puppeteer, no Playwright, no WebDriver, no Chrome
- **Persistent process** — reuses a single osascript process (~5ms per command vs ~80ms)
- **Framework-compatible** — React, Vue, Angular, Svelte form filling via native setters

---

## In users' own words

Not solicited testimonials — quotes lifted from the public issue tracker, each linked to the thread it came from.

> "I run multiple Pi sessions/subagents against my normal Safari profile in parallel. **Sharing its cookies and logins is intentional.**"
> — [@maxim](https://github.com/achiya-automation/safari-mcp/issues/76), on running concurrent agents against a real browser

> "The server has a deliberate tab-ownership model … **the code is careful about this, and for the default case that's the right safety posture.**"
> — [@turner-moore](https://github.com/achiya-automation/safari-mcp/issues/92), on why the guards refuse to touch your tabs

> "Direct local validation from the package: **Safari MCP doctor 6/6.**"
> — [@jrepp](https://github.com/achiya-automation/safari-mcp/pull/53), who found and fixed a queue-alignment bug in the focus helper

---

<a name="connect-your-ai-app"></a>

## Quick Start

### Prerequisites

- macOS (any version with Safari)
- Node.js 20+
- Safari → Settings → Advanced → **Show features for web developers** ✓
- Safari → Settings → Developer → **Allow JavaScript from Apple Events** ✓

### Install (one command)

```bash
npx safari-mcp
```

That's it — no global install needed. Or install permanently:

```bash
npm install -g safari-mcp
```

### Configure your MCP client

All clients run Safari MCP the same way — `npx safari-mcp`. Pick your editor:

<details>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add safari -- npx safari-mcp
```

Or edit `~/.mcp.json`:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Claude Desktop</b></summary>

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```

Restart Claude Desktop after saving.
</details>

<details>
<summary><b>Cursor</b></summary>

One-click: [**Install in Cursor**](cursor://anysphere.cursor-deeplink/mcp/install?name=safari-mcp&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22safari-mcp%22%5D%7D)

Or edit `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>VS Code / VS Code Insiders</b></summary>

One-click: [**Install in VS Code**](vscode:mcp/install?%7B%22safari-mcp%22%3A%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22safari-mcp%22%5D%7D%7D)

Or edit `.vscode/mcp.json`:

```json
{
  "servers": {
    "safari": {
      "type": "stdio",
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Windsurf</b></summary>

Edit `.windsurf/mcp.json` in your project (or `~/.codeium/windsurf/mcp_config.json` globally):

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Cline</b></summary>

Open Cline in VS Code → click the MCP icon → **Edit MCP Settings** → add:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["safari-mcp"]
    }
  }
}
```
</details>

<details>
<summary><b>Continue</b></summary>

Edit `~/.continue/config.yaml` (or `.continue/config.yaml` in workspace):

```yaml
mcpServers:
  - name: safari
    command: npx
    args:
      - safari-mcp
```
</details>

<details>
<summary><b>Goose</b></summary>

Edit `~/.config/goose/config.yaml`:

```yaml
extensions:
  safari:
    name: safari
    type: stdio
    cmd: npx
    args:
      - safari-mcp
    enabled: true
```
</details>

<details>
<summary><b>LM Studio</b></summary>

Open LM Studio → **Settings** → **MCP Servers** → **Add Server**:

- **Name:** `safari`
- **Command:** `npx`
- **Args:** `safari-mcp`
</details>

<details>
<summary><b>Zed</b></summary>

Open Zed → **Settings** → search for "Context Servers" and add:

```json
{
  "context_servers": {
    "safari": {
      "command": {
        "path": "npx",
        "args": ["safari-mcp"]
      }
    }
  }
}
```
</details>

<details>
<summary><b>Alternative: Homebrew</b></summary>

```bash
brew install achiya-automation/tap/safari-mcp
```
</details>

<details>
<summary><b>Alternative: from source</b></summary>

```bash
git clone https://github.com/achiya-automation/safari-mcp.git
cd safari-mcp && npm install
```
</details>

---

## Usage Workflow

The recommended pattern for AI agents using Safari MCP:

```
1. safari_snapshot        → Get page state (accessibility tree)
2. safari_click/fill/...  → Interact with elements by ref
3. safari_snapshot        → Verify the result
```

**Element targeting** — tools accept multiple targeting strategies:

| Strategy | Example | Best for |
|----------|---------|----------|
| CSS selector | `#login-btn`, `.submit` | Unique elements |
| Visible text | `"Sign In"`, `"Submit"` | Buttons, links |
| Coordinates | `x: 100, y: 200` | Canvas, custom widgets |
| Ref from snapshot | `ref: "e42"` | Any element from accessibility tree |

> **Tip:** Start with `safari_snapshot` to get element refs, then use refs for precise targeting. This is faster and more reliable than CSS selectors.

After a click or a fill, `safari_snapshot` with `diff: true` returns only the lines that changed since that tab's previous snapshot: `+` lines are new, `-` lines are gone, and `~` is an element with the same words and another ref. The first call for a tab returns the full snapshot. An element keeps its ref while it is on the page, so a ref from an earlier snapshot still leads to it, or says that it is gone.

`safari_click`, `safari_fill` and `safari_type_text` wait up to 3 seconds for a `selector` or `text` that is not on the page yet, as a single-page app draws a form a moment after its URL changes; `timeout` changes the wait and `0` fails at once. A `ref` is not waited for: it names an element that was on the page already.

**Keeping replies small.** Every reply an agent reads is paid for in tokens, and Claude Code moves a reply over 50,000 characters out of the conversation into a file. So:

- `safari_snapshot` with `find: "Sign in"` returns only the lines that contain those words, each with its refs (`"a|b"` matches either). A snapshot longer than 25,000 characters is cut at a line break and says so; `selector`, `find` or `maxChars` get the rest.
- `safari_snapshot` with `interactiveOnly: true` returns only what can be clicked or typed into, each with its ref and name, and the headings that place them: 7,908 characters instead of 32,120 for the whole Wikipedia article on Safari, and 8,091 instead of 18,052 for the Hacker News front page.
- `toFile: true` on `safari_snapshot`, `safari_read_page` and `safari_get_source` writes the whole reply to a private file (`~/.safari-mcp/output`, readable by your account only, deleted after an hour) and returns just its path and size, for an agent that searches files with its own tools.
- `safari_read_page`, `safari_navigate_and_read` and `safari_click_and_read` return 20,000 characters at a time. A longer page ends with where the part stopped and the `offset` that reads the next one.
- `safari_extract_links` leaves out the fields that say nothing (empty `rel` and `target`, `false` flags).

The server also tells the agent these habits up front (MCP `instructions`, about 1,900 characters), and marks 67 of its 100 tools with MCP annotations: read-only tools carry `readOnlyHint`, so a client such as Claude Code can run them side by side, and tools that change a page without destroying anything carry `destructiveHint: false`. Tools that click, submit or delete keep the cautious defaults, and tools that read session secrets (cookies, storage, clipboard, captured request headers) are deliberately left unmarked.

---

## You stay in charge

What the agents do in your Safari is shown in Safari's toolbar, in the Mac app, and in a terminal:

```bash
npx safari-mcp status        # Claude is working in github.com.
npx safari-mcp pause 30      # or 60 or 120 minutes; without a number, until you resume
npx safari-mcp resume
npx safari-mcp close-tabs    # the pages agents left open; with --all, every page they have open
npx safari-mcp show-tabs     # brings the page an agent works in to the front
```

- **A pause stops every agent on this Mac.** What has already started finishes, and nothing new starts. A call made during the pause answers at once that you paused the agents and that nothing was done, and tells the agent not to try again or look for another way into the browser. It also holds for an agent that starts later, and ends by itself when its time is over.
- **Only you end it.** `resume` works in a terminal, and the shell an agent runs its commands in has none. That keeps an agent from ending the pause in passing. It is no wall against a program that runs as you.
- **An agent asks you for what only you can do:** a sign-in, the code from your phone, a CAPTCHA, a payment. `safari_ask_person` shows you one sentence and a button for when it is done, and the agent goes on from there. It is told never to ask you for the password or the code itself.
- **The Mac app tells you when it matters:** when an agent needs you, when it cannot reach Safari, and when a job you helped with is done.
- **Pages nobody uses close by themselves,** two hours after the agent's last call in them. Never a tab of yours, never during a pause, and never one where an agent waits for you.

---

## Running several agents at once

Multiple agents or subagents driving one Safari at the same time will fight over the active tab — unless you run them against a **shared HTTP daemon** instead of one process per client:

```bash
SAFARI_MCP_HTTP=1 SAFARI_MCP_HTTP_PORT=9225 npx safari-mcp
```

Then point every client at it:

```json
{ "mcpServers": { "safari-mcp": { "type": "http", "url": "http://127.0.0.1:9225/mcp" } } }
```

One daemon, many sessions — and each session gets its **own tab state**. The server keys `activeTabIndex`, the ownership flag and a unique tab marker off the MCP session id, so session A physically cannot read or steer session B's tab.

Two properties make this safe rather than merely tidy:

- **Tab identity is a marker, not an index.** Each session stamps a unique id into the page it opens, so ownership survives navigation *and* survives the user reordering or closing other tabs. An index alone would silently drift onto the wrong tab.
- **It fails closed.** If a session's marked tab can't be re-found, every tool refuses instead of falling back to whatever tab is in front — because that tab is usually yours:

  ```
  Tab tracking lost — refusing to fall back to "current tab of window"
  (would target the user's active tab). Call safari_new_tab to reopen.
  ```

### Requiring a token

The daemon listens on loopback only and rejects requests whose `Host` or `Origin` is not loopback, so other machines and web pages cannot reach it. Any process on your Mac still can, and every tool runs in your logged-in Safari. To close that, give the daemon a bearer token:

```bash
mkdir -p ~/.config && (umask 077; openssl rand -hex 32 > ~/.config/safari-mcp-token)
SAFARI_MCP_HTTP=1 SAFARI_MCP_HTTP_TOKEN_FILE=~/.config/safari-mcp-token npx safari-mcp
```

Every request must then carry the token, and anything else gets `401`:

```json
{ "mcpServers": { "safari-mcp": { "type": "http", "url": "http://127.0.0.1:9225/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

`SAFARI_MCP_HTTP_TOKEN` takes the token itself instead of a file. The daemon refuses to start, rather than leave the port open, when the token file is missing or empty, when the token is shorter than 32 characters, or when the file can be read by anyone but you (`chmod 600` it). The token keeps out processes that cannot read it, such as sandboxed apps and other user accounts; a process running as you can read the file. Without a token the daemon starts as before and prints a warning. A request body over 10 MB is refused with `413`.

This also drops process count sharply: ~17 node processes for 17 concurrent sessions becomes 1.

`SAFARI_PROFILE` stays optional — leave it unset and sessions bind to your ordinary Safari windows, cookies and logins intact. Details in [docs/http-transport-design.md](docs/http-transport-design.md).

Prefer stdio (one process per agent) over a persistent daemon? That works too — isolation then comes from the process boundary itself. One caveat: if your client multiplexes agents through [mcporter](https://github.com/openclaw/mcporter), mcporter caches a single MCP client for all of them — whichever transport you pick — so the server never sees distinct sessions and per-session isolation can't engage. [mcporter-lanes](https://pi.dev/packages/mcporter-lanes) (a pi extension by [@maxim](https://github.com/maxim), born out of [#76](https://github.com/achiya-automation/safari-mcp/issues/76)) fixes this upstream: each agent session gets its own daemon dir — and therefore its own safari-mcp — with an idle timeout so processes don't pile up.

---

## Acting on a tab you already have open

By default the server touches only tabs it opened itself. Point it at one of yours and it refuses:

```
Tab safety: refusing "click" — current tab (https://mail.example.com/inbox) was not
opened by this MCP session. Use safari_new_tab or safari_switch_tab to target your own tab.
```

That default exists because early versions did click into and close people's tabs. But "read the article I'm looking at" and "fill in the form on my screen" are real, and reopening the page loses the session state that made your tab worth using. Set `SAFARI_MCP_ALLOW_USER_TABS=1` and an **explicit** `safari_switch_tab` adopts the tab instead of refusing it; from then on the session works in it like one of its own, and says so:

```json
{ "tabIndex": 3, "safeUrl": "https://mail.example.com/inbox", "note": "(user tab, opted-in)" }
```

What the flag deliberately does *not* do:

- **It unlocks adoption, not the guards.** Only `safari_switch_tab` adopts, and only the tab you named. An ordinary click or navigate still never lands on whatever tab happens to be in front — the server acts on the tab you pointed it at, not the one you wandered to.
- **`safari_close_tab` still refuses.** Closing is the one action whose cost you cannot undo, so an adopted tab is writable, never disposable. Close it yourself.
- **Adoption is session-local.** Nothing is written to the shared ownership file, so it ends with the session rather than leaking to the next process on the machine.

`safari_doctor` prints the flag's state, and every operation on an adopted tab logs `(user tab, opted-in)` — so "why did it touch my tab" has an answer instead of being a mystery. Default off; set it only for agents you want working inside your own browsing session. Designed in [#92](https://github.com/achiya-automation/safari-mcp/issues/92).

---

## Environment variables

| Variable | Default | What it does |
|----------|---------|--------------|
| `SAFARI_MCP_HTTP` | off | Run one shared HTTP daemon instead of a process per client (see above). |
| `SAFARI_MCP_HTTP_PORT` | `9225` | Port for that daemon. |
| `SAFARI_MCP_HTTP_TOKEN` | unset | Require `Authorization: Bearer <token>` on every request to that daemon. Unset = no authentication. |
| `SAFARI_MCP_HTTP_TOKEN_FILE` | unset | Read that token from a file instead, so a launchd plist or shell profile need not contain it. Takes precedence over `SAFARI_MCP_HTTP_TOKEN`. |
| `SAFARI_PROFILE` | unset | Bind sessions to a named Safari profile. Unset = your ordinary windows. |
| `SAFARI_MCP_ALLOW_USER_TABS` | off | Let `safari_switch_tab` adopt a tab **you** already had open, instead of refusing it (see below). |
| `MCP_MAX_TABS` | `6` | Tabs one session may keep open. Opening one more closes that session's oldest tab, and `safari_new_tab` or a run_script `newTab` step names it in `evictedTab` (its `receipt` when the Safari extension opened it, and the `safeUrl` it was opened on). |
| `SAFARI_MCP_LANES` | `3` | Commands the Safari extension may be given at once, each in another tab, from `1` to `3`. Commands of one tab always run in the order they were sent. `1` = one at a time, which is also what an extension gets that cannot do more. |
| `SAFARI_MCP_RAISE_ON_NAVIGATE` | off | Without the extension: let navigation bring Safari to the front, and stop the focus guard from putting your previous app back. With the extension, or in a profile, a page opens in the background all the same. |
| `SAFARI_MCP_TOOLS` | all | `core` registers only the everyday tools (tabs, navigation, snapshot, reading, clicks, forms, evaluate, console, network, doctor), or give a comma list of tool names. For clients that load every tool definition up front. A list of names holds for the steps of `safari_run_script` and for commands from a shell as well; with `core`, or with `safari_run_script` alone, they reach every tool. |
| `SAFARI_MCP_SCREENSHOT_MAX_WIDTH` | unset | Downscale every `safari_screenshot` to this pixel width (Retina captures are 2× the viewport). Per-call `maxWidth` overrides it. |
| `SAFARI_MCP_TAB_IDLE_MIN` | `120` | Close a page no agent has used for this many minutes. `0` = never. A page stays while you have paused the agents, and while one of them waits for you there. |
| `SAFARI_MCP_NOTICES` | on | `off` = the Mac app sends no notifications: not when an agent needs you, not when it cannot reach Safari, not when a job you helped with is done. |
| `SAFARI_MCP_POINTER` | on | `off` = the page in front of you does not show the agent's pointer, nor what the agent waits for. |
| `SAFARI_MCP_KEEPALIVE_TAB` | off | Keep one daemon-served page open in the profile window so Safari never parks the extension worker between commands. |
| `SAFARI_MCP_OPEN_WINDOW_CMD` | unset | Command run with the profile name when the profile window is absent (e.g. after a reboot). Must open the window without focusing Safari. |

`SAFARI_MCP_RAISE_ON_NAVIGATE=1` is for agents whose whole point is *showing* you a page — a voice assistant answering "open YouTube", a demo driver. It acts only while the extension is not connected; with it, `npx safari-mcp show-tabs` brings the page an agent works in to the front. Everything else should leave it off: by default Safari MCP works in the background and hands focus back to whatever app you were using, so an agent can drive a page while you keep typing somewhere else.

---

## Tools (100)

<details>
<summary><b>Click to expand the full tool list — organized by category</b></summary>

### Navigation (4)
| Tool | Description |
|------|-------------|
| `safari_navigate` | Navigate to URL (auto HTTPS, wait for load) |
| `safari_go_back` | Go back in history |
| `safari_go_forward` | Go forward in history |
| `safari_reload` | Reload page (optional hard reload) |

### Page Reading (3)
| Tool | Description |
|------|-------------|
| `safari_read_page` | Get title, URL, and text content, 20,000 characters at a time (`offset` reads the next part) |
| `safari_get_source` | Get full HTML source |
| `safari_navigate_and_read` | Navigate + read in one call |

### Click & Interaction (6)
| Tool | Description |
|------|-------------|
| `safari_click` | Click by CSS selector, visible text, or coordinates |
| `safari_double_click` | Double-click (select word, etc.) |
| `safari_right_click` | Right-click (context menu) |
| `safari_hover` | Hover over element |
| `safari_click_and_wait` | Click + wait for navigation |
| `safari_click_and_read` | Click then return the updated page — saves a round-trip (React Router + full loads) |

### Form Input (11)
| Tool | Description |
|------|-------------|
| `safari_fill` | Fill input (React/Vue/Angular compatible) |
| `safari_clear_field` | Clear input field |
| `safari_select_option` | Select dropdown option |
| `safari_fill_form` | Batch fill multiple fields |
| `safari_fill_and_submit` | Fill a form and press its own submit button, in one call |
| `safari_type_text` | Type real keystrokes (JS-based, no System Events) |
| `safari_press_key` | Press key with modifiers |
| `safari_react_select_set` | Set a react-select v5 value via React fiber — bypasses the menu UI |
| `safari_react_select_list_options` | List a react-select v5 dropdown's options without opening it |
| `safari_replace_editor` | Replace all content in a code editor (Monaco, CodeMirror, Ace, ProseMirror) |
| `safari_verify_state` | Verify that a field or editor holds the whole expected text, by the framework's own state, or that a box is checked and an option chosen — catch stale DOM before Submit |

### Screenshots & PDF (3)
| Tool | Description |
|------|-------------|
| `safari_screenshot` | Screenshot of the viewport or the full page |
| `safari_screenshot_element` | Screenshot a specific element |
| `safari_save_pdf` | Export page as PDF |

None of the three takes away the tab you are looking at, and all of them work on a locked Mac. A tab behind another one, a whole page and any tab of a locked Mac cannot be captured as they are, so there the page draws itself with html2canvas-pro, and the reply says so. Such a picture can lack videos, frames of other sites, closed web components and images that other sites do not share (no CORS). On an unlocked Mac, `exact: true` on the two screenshot tools shows the tab for a moment instead and captures what is in view. Icons drawn with a CSS mask or an SVG `<use>` keep their own colour and size, and an SVG element is drawn inside its nearest HTML parent, cropped to its box.

### Scroll (3)
| Tool | Description |
|------|-------------|
| `safari_scroll` | Scroll up/down by pixels |
| `safari_scroll_to` | Scroll to exact position |
| `safari_scroll_to_element` | Scroll to an element, or down to a text, also in lists that load as you scroll |

### Tab Management (5)
| Tool | Description |
|------|-------------|
| `safari_list_tabs` | List all tabs (index, title, URL) |
| `safari_new_tab` | Open new tab (background, no focus steal) |
| `safari_close_tab` | Close tab |
| `safari_switch_tab` | Switch to tab by index |
| `safari_wait_for_new_tab` | Wait for a tab that opens from now on, and say which one it is |

### Wait (3)
| Tool | Description |
|------|-------------|
| `safari_wait_for` | Wait for element, text, or URL change |
| `safari_wait` | Wait for specified milliseconds |
| `safari_ask_person` | Ask the person at the Mac for the one thing only they can do (sign in, a code from their phone), and wait until they say it is done |

### JavaScript (3)
| Tool | Description |
|------|-------------|
| `safari_evaluate` | Run JavaScript in the page and return its value; `return` and `await` work at the top level, and a script that threw is an error |
| `safari_eval_file` | Run the JavaScript in a file on the Mac the same way (for a script too long to pass inline) |
| `safari_list_frames` | List every document in the tab (main page + each iframe) with frameId, URL and text length — pass a frameId to `safari_evaluate`'s `frame` to run inside a cross-origin iframe |

### Element Inspection (4)
| Tool | Description |
|------|-------------|
| `safari_get_element` | Element details (tag, rect, attrs, visibility) |
| `safari_query_all` | Find all matching elements |
| `safari_get_computed_style` | Computed CSS styles |
| `safari_detect_forms` | Auto-detect all forms with field selectors |

### Accessibility (2)
| Tool | Description |
|------|-------------|
| `safari_accessibility_snapshot` | Full a11y tree: roles, ARIA, focusable elements |
| `safari_snapshot` | Accessibility tree with ref IDs for every interactive element — preferred way to see page state |

### Drag & Drop (1)
| Tool | Description |
|------|-------------|
| `safari_drag` | Drag between elements or coordinates |

### File Operations (2)
| Tool | Description |
|------|-------------|
| `safari_upload_file` | Give a file to a file field, to the button that opens one, or to a drop zone (no file dialog!) |
| `safari_paste_image` | Paste an image file into the focused editor (no clipboard touch!) |

### Dialog & Window (2)
| Tool | Description |
|------|-------------|
| `safari_handle_dialog` | Handle alert/confirm/prompt |
| `safari_resize` | Resize the window the agent's tab is in |

### Device Emulation (2)
| Tool | Description |
|------|-------------|
| `safari_emulate` | Emulate device (iPhone, iPad, Pixel, Galaxy) |
| `safari_reset_emulation` | Reset to desktop |

### Cookies & Storage (11)
| Tool | Description |
|------|-------------|
| `safari_get_cookies` | Cookies the page's scripts can see (not the HttpOnly ones) |
| `safari_set_cookie` | Set cookie with all options |
| `safari_delete_cookies` | Delete one of those cookies, or all of them |
| `safari_local_storage` | Read localStorage |
| `safari_set_local_storage` | Write localStorage |
| `safari_delete_local_storage` | Delete/clear localStorage |
| `safari_session_storage` | Read sessionStorage |
| `safari_set_session_storage` | Write sessionStorage |
| `safari_delete_session_storage` | Delete/clear sessionStorage |
| `safari_export_storage` | Those cookies, localStorage and sessionStorage as JSON |
| `safari_import_storage` | Import storage state from JSON |

### Clipboard (2)
| Tool | Description |
|------|-------------|
| `safari_clipboard_read` | Read clipboard text, or say which files or what kind of picture it holds |
| `safari_clipboard_write` | Put text on the clipboard for two seconds, then give back what you had copied; `keep` leaves it there |

### Network (6)
| Tool | Description |
|------|-------------|
| `safari_network` | Quick network requests via Performance API |
| `safari_start_network_capture` | Start detailed capture (fetch + XHR) |
| `safari_network_details` | Get captured requests with headers/timing. The first call in a page starts the capture |
| `safari_clear_network` | Clear captured requests |
| `safari_mock_route` | Mock network responses (intercept fetch/XHR) |
| `safari_clear_mocks` | Remove all network mocks |

### Console (4)
| Tool | Description |
|------|-------------|
| `safari_start_console` | Start capturing console messages |
| `safari_get_console` | Get all captured messages. The first call in a page starts the capture |
| `safari_clear_console` | Clear captured messages |
| `safari_console_filter` | Filter by level (log/warn/error) |

### Performance (2)
| Tool | Description |
|------|-------------|
| `safari_performance_metrics` | Navigation timing, Web Vitals, memory |
| `safari_throttle_network` | Delay the page's `fetch` (slow-3g/fast-3g/4g), or fail it (offline) |

### Data Extraction (4)
| Tool | Description |
|------|-------------|
| `safari_extract_tables` | Tables as structured JSON |
| `safari_extract_meta` | All meta: OG, Twitter, JSON-LD, canonical |
| `safari_extract_images` | Images with dimensions and loading info |
| `safari_extract_links` | Links with rel, external/nofollow detection |

### Advanced (8)
| Tool | Description |
|------|-------------|
| `safari_override_geolocation` | Override browser geolocation |
| `safari_list_indexed_dbs` | List IndexedDB databases |
| `safari_get_indexed_db` | Read IndexedDB records |
| `safari_css_coverage` | Find unused CSS rules |
| `safari_analyze_page` | Full page analysis in one call |
| `safari_setup` | Connect Safari one step at a time: finds out by itself what is missing and says the one next step |
| `safari_doctor` | What works and what is missing: the extension first, then the macOS permissions a few tools need, then the connection in detail |
| `safari_reload_extension` | Hot-reload the Safari MCP extension without a manual toggle |

### Automation (1)
| Tool | Description |
|------|-------------|
| `safari_run_script` | Several steps in one call: open a page in a tab of its own, read, act, take pictures, and close it |

One look at a page is one call. It opens a background tab, waits for the page, runs the steps, and closes the tab, also when a step fails:

```json
{ "url": "https://example.com", "steps": [{ "do": "read" }, { "do": "shot" }, { "do": "eval", "js": "return document.links.length" }] }
```

A step is any tool by its name (`read`, `see`, `shot`, `eval`, `go` and `wait` are short for the common ones) with that tool's parameters. `receipt` in place of `url` runs the steps in a tab you already have, and `{ "do": "help" }` lists every action.

### Native Input — CGEvent (4)
| Tool | Description |
|------|-------------|
| `safari_native_click` | OS-level mouse click (CGEvent, `isTrusted: true`) — bypasses WAF/bot detection when `safari_click` is blocked (405/403) |
| `safari_native_hover` | OS-level cursor hover — triggers real `:hover`/`mouseenter` for tooltips and obfuscated UIs |
| `safari_native_type` | Insert text via the real paste pipeline — ProseMirror/Slate/Draft.js process it natively so Submit sends real data |
| `safari_native_keyboard` | OS-level keypress + modifiers to Safari, no focus steal — reaches React trust-gated handlers (Discord/Slack send) |

With the extension connected, the native tools need no "Allow JavaScript from Apple Events": the extension reads the page and says where its tab stands, and the window is found from that. Right before a real event the tab is checked once more. When it is not the one on show in its window, or when a key or text would go to another Safari window that is in front, nothing is sent, and the reply says why and what to do.

macOS does not deliver OS-level input to a locked screen, so the native tools check the lock first and send nothing native while it is locked. They then do the same thing with page events (`isTrusted: false`) and say so in the reply; pass `requireTrusted: true` to get an error instead. A few in-page tools reach for native input on their own: typing into a cross-origin iframe, a rich editor that ignores a scripted paste, and `safari_upload_file` with `forceNative`. On a locked screen those stop with `SCREEN_LOCKED` and send nothing.

### iOS & WebKit Validation (4)
| Tool | Description |
|------|-------------|
| `safari_inspect_viewport` | Validate the `<meta name=viewport>` tag for iOS Safari (device-width, zoom/WCAG, viewport-fit) |
| `safari_safe_area_insets` | Read live safe-area-inset values + viewport-fit / `env()` usage (notch / Dynamic Island) |
| `safari_check_pwa` | Audit iOS "Add to Home Screen" / PWA readiness (apple-touch-icon, manifest, theme-color, splash) |
| `safari_webkit_compat` | Check page CSS against this Safari via `CSS.supports()` — unsupported props, missing `-webkit-` prefixes, known quirks |

</details>

---

## Security

Safari MCP runs locally on your Mac with minimal attack surface:

| Aspect | Detail |
|--------|--------|
| Network | **No remote connections** — all communication is local (stdio + localhost) |
| Permissions | macOS Automation for Safari, Accessibility for the native tools, and Screen Recording for captures without the extension |
| Data | No telemetry, no analytics, no data sent anywhere |
| Extension | Communicates only with the local profile bridges (`localhost:9224/9228/9232/9236`), validated by Safari |
| Pairing | The bridge token never leaves your Mac and is not in the app. `npx safari-mcp pair` prints a one-time 8-character code (10 minutes, 5 tries); the bridge hands its token only to an extension origin that presents it |
| Form secrets | Read tools never return what a password, one-time-code or card field holds (`type="password"`, or `autocomplete` of `current-password`, `new-password`, `one-time-code` or `cc-*`). They report `[redacted N chars]` instead |
| URLs in replies | A page's URL in a reply (navigate, read, history, frames, batch steps) has its credentials replaced by `[redacted]`: parameters such as `token`, `code`, `state` or `rapt` in the query or the fragment, and path segments that look like a token (a signing or reset link, a JWT, a UUID). The rest of the URL is kept. Link and image addresses in a snapshot or the accessibility tree are masked the same way (a vote or logout link's `auth=`); the link is still clicked by its ref. `safari_network` and `safari_network_details` mask the same parameters in request URLs, and the headers that carry cookies, tokens, keys or sessions |
| HTTP daemon | Loopback only, `Host`/`Origin` checked, optional bearer token (private file, 32+ characters), 10 MB body cap |
| Code | Fully open source (MIT) — audit every line |

---

## Safari MCP vs Alternatives

| Feature | Safari MCP | Chrome DevTools MCP | Playwright MCP |
|---------|:----------:|:-------------------:|:--------------:|
| CPU/Heat | 🟢 Minimal | 🔴 High | 🟡 Medium |
| Your logins | ✅ Yes | ✅ Yes | ❌ No |
| macOS native | ✅ WebKit | ❌ Chromium | ❌ Chromium/WebKit |
| Browser dependencies | None | Chrome + debug port | Playwright runtime |
| Tools | 100 | ~30 | ~25 |
| File upload | JS (no dialog) | CDP | Playwright API |
| Image paste | JS (no clipboard) | CDP | Playwright API |
| Focus steal | ❌ Background | ❌ Background | ❌ Headless |
| Network mocking | ✅ | ❌ | ✅ |
| Lighthouse | ❌ | ✅ | ❌ |
| Performance trace | ❌ | ✅ | ❌ |

> **Tip:** Use Safari MCP for daily browsing tasks (95% of work) and Chrome DevTools MCP only for Lighthouse/Performance audits.

### vs Apple's Official Safari MCP (safaridriver)

In July 2026 Apple shipped an **official** Safari MCP server built on `safaridriver` — first in Safari Technology Preview 247, and in stable Safari since 27.0. That's great validation for the category — and it's built for a different job. Apple's server drives an **isolated WebDriver automation session** for debugging; safari-mcp drives the **real Safari you're already logged into**.

On macOS 27.0 with Safari 27.0, `safaridriver --help` lists `--mcp` and its `tools/list` answers with 17 entries (verified 2026-09-15); Safari 26.5.2 had no `--mcp` (verified 2026-07-23). Check your own machine with `safaridriver --help | grep mcp`.

> **Running both?** Apple's setup guide registers its server under the name `safari-mcp` (`claude mcp add safari-mcp -- /usr/bin/safaridriver --mcp`) — the same name as this package. Give one of them a different name, e.g. `claude mcp add safari-webdriver -- /usr/bin/safaridriver --mcp`, so your client doesn't overwrite one with the other or leave you guessing which server answered.

| | 🦁 safari-mcp *(this repo)* | Apple `safaridriver --mcp` |
|---|:---:|:---:|
| **Your real logins / cookies** | ✅ Your actual Safari | ⚠️ Isolated automation session — no access to AutoFill or browsing activity |
| **Runs on** | ✅ Stable Safari, every Mac | ⚠️ Safari 27 or later, or Safari Technology Preview 247+ |
| **Background (no focus steal)** | ✅ Yes | ❌ Dedicated window with a "controlled by automation" banner |
| **Page sees `navigator.webdriver`** | ✅ `false` — an ordinary tab | ⚠️ `true` — required of every WebDriver session |
| **Tools** | **100** | 17 |
| **Storage** (cookies, localStorage, IndexedDB) | ✅ 10 tools | ❌ |
| **Network mocking + throttling** | ✅ Yes | ❌ Read-only network inspection |
| **Device emulation** (iPhone, iPad) | ✅ Yes | ⚠️ Viewport + media type only |
| **Setup** | `npx safari-mcp` | Enable "Allow remote automation and external agents" in Safari's Developer settings, then point your client at `safaridriver --mcp` |
| **Official Apple support** | ❌ Community (MIT) | ✅ Apple, WebDriver-standard |

> **About that `navigator.webdriver` row:** the WebDriver standard requires every remote-controlled session to report `true`, so Apple's server does. safari-mcp evaluates JavaScript in an ordinary tab, so it reads `false` (checked on Safari 27.0, 2026-09-17). That is the difference if a site refuses WebDriver traffic. It is not an anti-detection feature — nothing else about the browser is disguised, and your real logins are in use, so treat every page as if it knows exactly who you are.

> **When Apple's server is the right pick:** you specifically want a clean-room, WebDriver-standard session for compatibility debugging on Safari 27 or later. **For everything else — daily automation on the browser you're already signed into, in the background — safari-mcp is built for exactly that.**

### Why Safari MCP and Not the Other Safari MCP Projects?

There are several "safari-mcp" projects floating around. Here's how they compare:

| Feature | **🦁 safari-mcp** *(this repo)* | [lxman/safari-mcp-server](https://github.com/lxman/safari-mcp-server) | [Epistates/MCPSafari](https://github.com/Epistates/MCPSafari) | [HayoDev/safari-devtools-mcp](https://github.com/HayoDev/safari-devtools-mcp) |
|---------|:------------------------------:|:----------------------:|:------------:|:----------------------:|
| **Tools** | **100** | ~10 | 23 | ~15 |
| **Install** | `npx safari-mcp` | Manual | Binary | `npx` |
| **Engine** | **Dual** (Extension + AppleScript) | WebDriver | Extension only | DevTools Protocol |
| **Keeps your real Safari logins** | ✅ Yes | ⚠️ Limited | ✅ Yes | ❌ Debug session |
| **Background (no focus steal)** | ✅ Yes | ❌ No | ⚠️ Sometimes | ✅ Yes |
| **Storage tools** (cookies, localStorage, IndexedDB) | **10** | 0 | 0 | 2 |
| **Data extraction** (tables, meta, images, links) | **4** | 0 | 0 | 0 |
| **Network mocking** | ✅ Yes | ❌ No | ❌ No | ❌ No |
| **Device emulation** (iPhone, iPad, Pixel) | ✅ Yes | ❌ No | ❌ No | ❌ No |
| **File upload** (no dialog) | ✅ JS DataTransfer | ❌ No | ❌ No | ❌ No |
| **Image paste** (no clipboard touch) | ✅ Yes | ❌ No | ❌ No | ❌ No |
| **PDF export** | ✅ Yes | ❌ No | ❌ No | ❌ No |
| **Console capture** | **4 tools** | 0 | 1 | 1 |
| **Performance metrics + Web Vitals** | ✅ Yes | ❌ No | ❌ No | ⚠️ Partial |
| **Active maintenance** | ✅ Multiple releases/week | 🟡 Sporadic | 🟡 Slow | 🟡 Slow |
| **License** | **MIT** | MIT | None specified | MIT |
| **In MCP Registry** | ✅ | ❌ | ❌ | ✅ |
| **In Awesome MCP** | ✅ | ❌ | ❌ | ❌ |

> **TL;DR** — if you want the most complete Safari MCP with the smoothest install, the most tools, and active maintenance, **this is the one**.

---

## Architecture

Safari MCP uses a **dual-engine** architecture — the Extension is preferred for speed and advanced capabilities, with AppleScript as an always-available fallback:

```
Claude/Cursor/AI Agent
        ↓ MCP Protocol (stdio)
   Safari MCP Server (Node.js)
        ↓                    ↓
   Extension (HTTP)     AppleScript + Swift daemon
   (~5-20ms/cmd)        (~5ms/cmd, always available)
        ↓                    ↓
   Content Script       do JavaScript in tab N
        ↓                    ↓
   Page DOM ←←←←←←←←←← Page DOM
```

**Key design decisions:**
- **Dual engine with automatic fallback** — Extension is preferred; if not connected, AppleScript handles everything seamlessly
- **Persistent Swift helper** — one long-running process instead of spawning per command (16x faster)
- **Tab-indexed operations** — all JS runs on a specific tab by index, never steals visual focus
- **JS-first approach** — typing, clicking, file upload all use JavaScript events (no System Events keyboard conflicts)
- **No `activate`** — Safari is never brought to foreground

---

## Safari Extension (Optional)

The Safari MCP Extension is **optional but recommended**. Without it, ~80% of functionality works via AppleScript alone. The extension adds capabilities that AppleScript cannot provide:

### What the Extension Adds

| Capability | With Extension | AppleScript Only |
|-----------|:--------------:|:----------------:|
| Closed Shadow DOM (Reddit, Web Components) | ✅ Full access | ❌ Invisible |
| Strict CSP sites | ✅ Bypasses via MAIN world | ❌ Often blocked |
| React/Vue/Angular state manipulation | ✅ Deep (Fiber, ProseMirror) | ⚠️ Basic |
| Loading state detection (spinners, skeletons) | ✅ Smart detection | ❌ No |
| Dialog handling (alert/confirm) | ✅ Yes | ⚠️ With JavaScript from Apple Events |
| Native clicks, keys, hover and text | ✅ Yes | ⚠️ With JavaScript from Apple Events |
| PDF export | ✅ Yes | ⚠️ With JavaScript from Apple Events |

> **When do you need the extension?** If you're automating modern SPAs with closed shadow DOM (e.g., Reddit), sites with strict Content Security Policy, or framework-heavy editors (Draft.js, ProseMirror, Slate).

### Installing the Extension

No Xcode needed. The app is signed with a Developer ID and notarized by Apple.

1. **Download** [`Safari-MCP.app.zip`](https://github.com/achiya-automation/safari-mcp/releases/latest/download/Safari-MCP.app.zip) from the latest release, unzip it, and move **Safari MCP.app** to `/Applications`.
2. **Open the app.** Its window is one sentence that says what is left to do, with the next step to press in it.
3. **Turn it on in Safari.** The app opens Safari's settings. Tick **Safari MCP**, click **Turn On**, and then **Always Allow on Every Website**: the extension needs page access to run commands, and it talks only to the local bridge. If you use Safari profiles, turn it on in each profile you automate (Settings → Profiles → *profile* → Extensions).
4. **Connect your agent.** For the Claude app, press **connect Claude** in the window, and **Install** in Claude's own. Any other MCP client only has to be running: it starts safari-mcp, and the extension finds it and gets this Mac's key from the app.

Afterwards the same window says what your agents are doing in Safari, and stops them when you press. macOS notifies you when one of them needs you, also while the app is closed.

On macOS 26 and later the same can be one switch in Control Center or in the menu bar. Open Control Center, click **Edit Controls**, and add **Agents in Safari**. Switch it off, and every agent waits until you switch it on again.

If the Safari MCP button in Safari's toolbar asks for a code, run `npx safari-mcp pair` while your MCP client is running, and enter the code there. A code works once and expires after 10 minutes, and each Safari profile asks for one of its own.

To update, download the new zip when a release says the extension changed and replace the app. The pairing stays.

The extension connects to the first local bridge whose declared Safari profile matches its own. The default bridge ports are `9224`, `9228`, `9232`, and `9236`; a single-profile setup normally uses `9224`.

<details>
<summary><b>Building the extension from source (contributors)</b></summary>

A build from source needs Xcode 26 or later (free in the App Store). The npm package does not include the `xcode/` directory, so clone the repository:

```bash
# 1. Clone the repo
git clone https://github.com/achiya-automation/safari-mcp.git
cd safari-mcp

# 2. Build a clean, Apple Development-signed app
# If needed, first choose your Team in Xcode → Signing & Capabilities.
xcodebuild -project "xcode/Safari MCP/Safari MCP.xcodeproj" \
  -scheme "Safari MCP (macOS)" -configuration Release \
  -allowProvisioningUpdates clean build

# 3. Locate the signed app
APP_PATH=$(find ~/Library/Developer/Xcode/DerivedData/Safari_MCP-*/Build/Products/Release -name "Safari MCP.app" -maxdepth 2 | head -1)

# 4. Re-sign safari-helper with the Apple Events entitlement
# (helps macOS surface the TCC Automation prompt reliably).
# Keep the stable identifier: macOS keys the Accessibility grant to it.
codesign --sign - --force --identifier com.achiya-automation.safari-mcp \
  --entitlements safari-helper.entitlements safari-helper

# 5. Open the app (needed once so Safari registers the extension)
open "$APP_PATH"
```

A local build embeds this Mac's bridge token (`~/.safari-mcp-bridge-token`) as a private resource, so it connects without pairing. Pairing still works on a local build and takes precedence over the built-in token.

> **Do not ad-hoc re-sign `Safari MCP.app` with `codesign --deep --sign -`.** That replaces the Apple Development identity on the wrapper and embedded extension; current Safari can then silently disable or mark the extension as removed. If a previous build was ad-hoc signed, run the `clean build` command above again.

Alternatively, open `xcode/Safari MCP/Safari MCP.xcodeproj` directly in Xcode, select your Apple ID under Signing & Capabilities, and click Run. A free personal Apple Developer account is sufficient for local use.

Then in Safari:
1. Safari → Settings → Advanced → enable **Show features for web developers**
2. Safari → Settings → Developer → **Allow unsigned extensions** (required each Safari restart)
3. Safari → Settings → Extensions → enable **Safari MCP**

> **Note:** "Allow unsigned extensions" resets every time Safari restarts. You'll need to re-enable it in Safari → Settings → Developer after each restart. The extension itself stays installed. The downloaded, notarized app does not need this setting.

Maintainers publish the downloadable app with `scripts/release-app.sh`, which archives without a bridge token, exports with a Developer ID, notarizes, staples, and attaches `Safari-MCP.app.zip` to the GitHub release.

</details>

**Toolbar icon status:**
- **ON** — connected to MCP server
- **PAIR** — not paired yet, or the bridge no longer accepts its pairing: run `npx safari-mcp pair` and enter the code in the popup
- **OFF** — manually disabled via popup
- *(no badge)* — server not running, will auto-reconnect

---

## macOS Permissions

Safari MCP needs these one-time permissions:

| Permission | Where | Why |
|-----------|-------|-----|
| JavaScript from Apple Events | Safari → Settings → Developer | Required for `do JavaScript` |
| Automation → Safari | System Settings → Privacy & Security → Automation | Required for all AppleScript-backed tools |
| Screen Recording | System Settings → Privacy & Security → Screen & System Audio Recording | Captures Safari's window for a session without the extension. Without this permission the page draws itself |
| Accessibility (safari-helper) | System Settings → Privacy & Security → Accessibility (named **Device Control and Data Access** on macOS 27) | Required for `safari_native_click`, `safari_native_keyboard`, `safari_native_type` and `safari_native_hover` |

### Granting Accessibility to safari-helper (required for `safari_native_*`)

The `safari_native_click`, `safari_native_keyboard` and `safari_native_hover` tools inject OS-level `CGEvent` events into Safari without stealing focus. macOS requires the underlying helper binary to be approved in **Accessibility** before those events can reach a non-frontmost window.

1. Open **System Settings → Privacy & Security → Accessibility** (on macOS 27 the pane is named **Device Control and Data Access**).
2. Click `+` (unlock with your password if needed).
3. Navigate to the helper binary and add it:
   - npm global install: `$(npm root -g)/safari-mcp/safari-helper`
   - npx / project install: `./node_modules/safari-mcp/safari-helper`
   - From source clone: `/path/to/safari-mcp/safari-helper`
4. Make sure the toggle next to it is **ON**.

The postinstall script re-signs the helper with a stable identifier (`com.achiya-automation.safari-mcp`) so this permission survives future upgrades — without that step, every `npm update` would silently revoke approval because the binary's adhoc-signed identifier changes per build.

If `safari_native_click` reports success but the page doesn't react (no `isTrusted: true` click events fire), the helper is most likely missing this approval. The `safari_*` (non-`native_`) tools don't need it.

### Granting Automation → Safari (important for IDE users)

macOS TCC grants Automation permission to the **parent process** that spawns the MCP server, not to `safari-mcp` itself. So you need to grant **Automation → Safari** to the app that runs Claude Code / Cursor / Windsurf — typically **Visual Studio Code** or **Terminal**.

If the permission dialog never appears automatically, run this command once from a Terminal that already has Automation permission:

```bash
osascript -e 'tell application "Safari" to get URL of current tab of window 1'
```

That call registers the Terminal app in the Automation database and then triggers the prompt for Safari. After you approve it, subsequent MCP calls from any child process chain will work.

---

## Troubleshooting

| Issue | Fix |
|-------|-----|
| Safari MCP won't start / the MCP client shows it as failed | Run the `safari_doctor` MCP tool (the `safari-mcp` CLI does not support `--doctor`). Check that `node --version` is 20 or newer. If the doctor warns that its Node path no longer exists, restart the server with the current Node binary and re-grant permissions to that binary if macOS asks. |
| `safari_switch_tab` or screenshots stop working despite permissions | Run `safari_doctor`. For screenshots, grant Screen & System Audio Recording to the parent IDE/Terminal that launched the MCP server, or to the `node` binary when it runs as a LaunchAgent; fully quit and reopen the host after changing the grant. For Apple Events/tab switching, grant Automation → Safari to that host. After updating safari-mcp, re-issue the Automation grant using the `osascript` command above. |
| "AppleScript error" | Enable "Allow JavaScript from Apple Events" in Safari → Settings → Developer |
| "Not authorized to send Apple events to Safari" | Grant Automation → Safari to your IDE (see above) |
| "Not authorized" after `npm update` | Updating changes the binary's cdhash — macOS silently revokes Automation permission. Re-run the `osascript` one-liner above to re-grant it |
| `safari_native_click` reports success but page doesn't react | Add `safari-helper` to **System Settings → Privacy & Security → Accessibility** (see [Granting Accessibility](#granting-accessibility-to-safari-helper-required-for-safari_native_) above). Confirm by attaching a `click` listener with `{capture:true}` in the page console — without the grant, no `isTrusted: true` event fires |
| Screenshots empty | Grant Screen & System Audio Recording to Terminal/VS Code — or, when safari-mcp runs as a LaunchAgent, to the `node` binary itself (a Homebrew node upgrade changes its path, so re-grant after upgrading). `safari_doctor` names the exact binary |
| Extension missing after enabling "Allow unsigned extensions" (macOS 27) | Known macOS 27.0 issue (183044008): with the setting on, rebuild the extension app (see [Installing the Extension](#installing-the-extension)) and it appears |
| Popup says **Not paired** or **Pairing needed** | Run `npx safari-mcp pair` while your MCP client is running and enter the code in the popup. "Pairing needed" means the bridge's token changed since the last pairing (for example, `~/.safari-mcp-bridge-token` was deleted) |
| Popup says the server is **too old to pair** | Your MCP client runs a safari-mcp from before pairing existed. Update it (`npx safari-mcp@latest`) and restart the client |
| Tab not found | Call `safari_list_tabs` to refresh tab indices |
| Hebrew keyboard issues | All typing uses JS events — immune to keyboard layout |
| HTTPS blocked | `safari_navigate` auto-tries HTTPS first, falls back to HTTP |
| Safari steals focus | Ensure you're on latest version — `newTab` restores your active tab |

---

## FAQ

<details>
<summary><b>Does it work with Safari Technology Preview?</b></summary>

No. Every AppleScript path targets `application "Safari"` and the native helper looks for the bundle id `com.apple.Safari`, so STP (`com.apple.SafariTechnologyPreview`) is a different application that safari-mcp never addresses. Run it against stable Safari.

Note that Apple's *own* `safaridriver --mcp` server is the one that needs STP 247+ (or Safari 27+) — see [Safari MCP vs Alternatives](#safari-mcp-vs-alternatives). The two are unrelated.
</details>

<details>
<summary><b>Can it handle private/incognito tabs?</b></summary>

Not as a supported mode, and it is untested. No tool opens a private window, and Safari disables extensions in Private Browsing unless you turn each one on explicitly, so the extension bridge — and everything in the "With Extension" column of [Safari Extension (Optional)](#safari-extension-optional) — is off there by default.

If you want an isolated identity, use a separate Safari **profile** instead: profile windows are a first-class concept here (see [Running several agents at once](#running-several-agents-at-once)).
</details>

<details>
<summary><b>Does it work with multiple Safari windows?</b></summary>

Yes. Tab lookups walk `every window` rather than assuming window 1, and a tab is pinned by its window's `(index, tabCount)` pair, because an index on its own is ambiguous once two windows are open. Profile windows are recognised by Safari's `ProfileName — Tab Title` window naming.

The reliable handle is still the **receipt** that `safari_new_tab` returns: pass it to every later call and the tab is addressed directly, no matter how many windows move around it.
</details>

<details>
<summary><b>What macOS versions are supported?</b></summary>

Any macOS with Safari — the package declares `"os": ["darwin"]` and no minimum OS, and there is no version gate in the code. Node.js 20+ is the hard requirement (`"engines": { "node": ">=20" }`).

Two places where the OS does matter in practice:
- On **macOS 27** the Accessibility pane is renamed **Device Control and Data Access** — same grant, new name (see [macOS Permissions](#macos-permissions)).
- Safari 26 and 27 changed several web-platform behaviours that specific tools account for; those are handled, not blocked.
</details>

<details>
<summary><b>Can I run multiple instances simultaneously?</b></summary>

Yes — that is what [Running several agents at once](#running-several-agents-at-once) covers. Each session owns its own tabs, and ownership is tracked per session rather than by tab index, so one agent cannot act on (or close) a tab another agent owns.

One process binds the extension bridge port; the others proxy through it and take the port over if that process exits.
</details>

<details>
<summary><b>Do I need to keep Safari in the foreground?</b></summary>

No. `safari_new_tab` opens a **background** tab and never steals focus, and the few commands macOS forces an implicit activate on restore your previous frontmost app afterwards — with a guard that leaves focus alone if you were typing in Safari yourself a moment earlier.

The exceptions are the deliberately native tools, which send real OS input. `safari_native_click` presses the element in its own window, and shows the agent's tab there for that moment. `safari_native_hover` moves the pointer. Safari gives a key to its front window, whatever window it was meant for, so `safari_native_keyboard` and `safari_native_type` send nothing unless that window is the agent's, and say so. While you work in Safari yourself, `safari_click`, `safari_type_text` and `safari_press_key` need no window in front.
</details>

<details>
<summary><b>How does it interact with Safari extensions?</b></summary>

Your existing extensions keep running normally; safari-mcp drives the same Safari you use, so content blockers and password managers behave exactly as they do for you.

safari-mcp also ships **its own optional extension**. Without it roughly 80% of the tools still work over AppleScript alone; with it you additionally get closed shadow DOM, strict-CSP sites, deep framework state and loading-state detection, and the tools that read or change a page run without "Allow JavaScript from Apple Events". The full split is in [Safari Extension (Optional)](#safari-extension-optional).
</details>

<details>
<summary><b>What happens if "Allow JavaScript from Apple Events" is not enabled?</b></summary>

Anything that evaluates JavaScript fails — `safari_evaluate`, `safari_read_page`, form filling, extraction — while pure AppleScript actions such as opening or switching tabs still work. That is the usual cause of "it opens the tab but reads nothing".

Turn it on in **Safari → Settings → Advanced → Show features for web developers**, then **Safari → Settings → Developer → Allow JavaScript from Apple Events**. Both are listed under [Prerequisites](#prerequisites). `safari_doctor` walks the rest of the chain (Automation, native helper, Accessibility, Screen Recording) and names this setting in its fix hint — but its Apple Events check only counts windows, which Automation permission alone satisfies, so it will not fail on this one for you.
</details>

## Works With

Safari MCP works with any MCP-compatible client:

| Client | Status |
|--------|--------|
| [Claude Code](https://claude.ai/claude-code) | ✅ Tested daily |
| [Claude Desktop](https://claude.ai/download) | ✅ Tested |
| [Cursor](https://cursor.sh) | ✅ Tested |
| [Windsurf](https://codeium.com/windsurf) | ✅ Compatible |
| [VS Code + Continue](https://continue.dev) | ✅ Compatible |

---

## Contributing

PRs welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions.

The codebase is two files:
- `safari.js` — Safari automation layer (AppleScript + JavaScript)
- `index.js` — MCP server with tool definitions

---

## Sponsors

Safari MCP is free and open source. If it saves you time or CPU cycles, consider supporting its development:

<a href="https://paypal.me/achiyaC123"><img src="https://img.shields.io/badge/Sponsor-PayPal-blue?logo=paypal" alt="Sponsor via PayPal"></a>

Your support funds:
- 🧪 Testing across macOS versions and Safari releases
- 🛠️ New tools and features
- 📖 Documentation and examples

[Become the first sponsor!](https://paypal.me/achiyaC123)

---

## Commercial Support

**Need Safari MCP integrated into your product or agent stack?** [Achiya Automation](https://achiya-automation.com/en/blog/safari-mcp-browser-automation/) offers:

- **Priority bug fixes** and custom tool development for your use case
- **Integration consulting** — wiring Safari MCP into production agent systems (Claude, Cursor, n8n, custom)
- **Private deployment support** — multi-user Safari MCP, non-standard macOS environments, CI/CD
- **Training workshops** for engineering teams adopting MCP-based automation

Built by the author of Safari MCP. [Start a conversation →](https://achiya-automation.com/en/contact/)

---

## What agents unlock with Safari MCP

When an AI agent drives Safari MCP, it gets things a headless browser can't:

- **Real authenticated sessions** — Gmail, GitHub, Ahrefs, Slack, banking dashboards are all already logged in
- **Framework-aware form filling** — `safari_fill_and_submit` calls React/Vue/Angular setters natively, no guessing whether `input` events fired
- **Background operation** — the agent works in parallel while you keep using your Mac
- **One MCP call per workflow** — `safari_run_script` opens a page, waits, clicks and reads in a single round trip, and closes its tab

The pattern holds across models: **drive the browser the human already trusts** — you inherit logins, cookies, extensions, and the user's exact environment in one step.

---

## Community

**6,000+ monthly npm downloads** — developers are building AI agents on macOS with Safari MCP.

- [GitHub Discussions](https://github.com/achiya-automation/safari-mcp/discussions) — ask questions, share use cases
- [Issues](https://github.com/achiya-automation/safari-mcp/issues) — bug reports and feature requests
- [![Good First Issues](https://img.shields.io/github/issues/achiya-automation/safari-mcp/good%20first%20issue?color=7057ff&label=good%20first%20issues)](https://github.com/achiya-automation/safari-mcp/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) — start contributing

---

## Ecosystem

Other macOS MCP servers that complement Safari MCP:

| Project | What it does | When to use |
|---------|-------------|-------------|
| [mcp-server-macos-use](https://github.com/mediar-ai/mcp-server-macos-use) | OS-level macOS automation (accessibility, screen control) | System-wide interactions beyond Safari |
| [chrome-devtools-mcp](https://github.com/anthropics/chrome-devtools-mcp) | Chrome DevTools Protocol | Lighthouse audits, Chrome-specific performance traces |

> Using Safari MCP alongside Chrome DevTools MCP? Safari handles 95% of daily browsing (zero overhead), Chrome handles the 5% that needs Lighthouse or Chrome-specific traces.

---

## Listed On

[![Glama](https://glama.ai/mcp/servers/achiya-automation/safari-mcp/badges/score.svg)](https://glama.ai/mcp/servers/achiya-automation/safari-mcp) [![MCP Registry](https://img.shields.io/badge/MCP-Registry-purple)](https://registry.modelcontextprotocol.io/) [![MCP Scoreboard](https://mcpscoreboard.com/badge/05977769-8762-4e89-aff3-a0c5776843bb.svg)](https://mcpscoreboard.com/server/05977769-8762-4e89-aff3-a0c5776843bb/) [![CI](https://github.com/achiya-automation/safari-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/achiya-automation/safari-mcp/actions/workflows/ci.yml)

---

## License

MIT — use it however you want.

---

Built by **[Achiya Automation](https://achiya-automation.com)** — automation & AI agents for business.
