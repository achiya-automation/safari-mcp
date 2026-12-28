# Something does not work

Here you find what a message means and what to press, what macOS may ask for, and how to update or remove Safari MCP.

## Start here

Write this to your agent. It looks at the setup and tells you the one next step:

```text
Check the Safari setup.
```

If your agent cannot help, leave its app open and type one of these in Terminal:

| Command | What it does |
|---|---|
| `npx safari-mcp doctor` | lists what works and what does not, and says what to press |
| `npx safari-mcp setup` | goes through the setup with you, one step at a time |

Terminal is an app of your Mac, in `Applications > Utilities`. These commands need [Node.js](https://nodejs.org) 20 or newer: without it, Terminal answers `command not found: npx`.

If that is not enough:

- Search this page for the words on your screen. Where it says Claude, your screen may name another AI app.
- If they are not here, [open an issue](https://github.com/achiya-automation/safari-mcp/issues). Say what you did, what you saw and what the doctor says, without anything private.

## While you set it up

### Safari MCP is not in Safari's list

1. Open **Safari MCP** from your Applications folder once more.
2. Choose `Safari > Quit Safari`, and open Safari again. Closing its windows is not enough.
3. Look at `Safari > About Safari`. The version has to be 18.4 or newer, and updates are in `System Settings > General > Software Update`.

Every Safari profile has a list of its own: `Safari > Settings > Profiles`, the profile, then **Extensions**.

### "Can't tick it? Close screen sharing and try again"

Safari can refuse to turn an extension on while another app records or controls your screen.

1. Stop sharing it, close that app, and tick **Safari MCP** again.
2. If that changes nothing, follow [Apple's steps](https://support.apple.com/en-us/108379): update macOS, and if need be turn the extension on in safe mode.

### "Move Safari MCP to the Applications folder"

Safari loses the extension when its app runs from Downloads. Quit **Safari MCP**, drag it from Downloads to Applications, and open it there.

### "Claude is almost connected"

The Safari MCP app hands a key to the extension by itself. When that did not work, or the key has changed ("Claude isn't connected any more"), the **Safari MCP** button in Safari's toolbar asks for a code:

1. Write *Check the Safari setup.* to your agent. It gives you eight digits, which work once, for ten minutes.
2. Press the **Safari MCP** button, then **I have a code**.
3. Type the digits and press **Connect**.

In Terminal, `npx safari-mcp pair` gives a code too. The button may answer:

| It says | What to do |
|---|---|
| That code isn't right. | Compare the digits, and type them again. |
| That code no longer works. | Ask for a new one. |
| Too many tries. | Wait until the time it names, and ask for a new one. |
| Claude isn't open. | Open your AI app. It starts the server that gave you the code. |
| Safari MCP has to be updated first. | [Update the server](#update-safari-mcp). It is older than the extension. |

### "Claude isn't open", or "Claude isn't connected yet"

Open your AI app, and it connects by itself. If it is open already, Safari MCP still has to be [added to it](apps.md), or it did not start, which is the next part.

### The agent knows nothing about Safari

Start a new chat. If that changes nothing, quit the AI app, open it again, and check these:

- The app lists `safari` and shows it as turned on. [Connect your AI app](apps.md) says where.
- `node --version` in Terminal says 20 or newer. The file for the Claude app needs no Node.js.
- The download is done. An app can stop waiting before npm has fetched Safari MCP: quit it, and open it once more.
- Safari MCP is in the app once. If there are two, such as a plugin and a server you added by hand, take one of them out.
- The Claude app writes what went wrong into the folder `~/Library/Logs/Claude`.

## When the agent cannot reach Safari

### "Claude can't reach Safari"

Press the **Safari MCP** button in Safari's toolbar, then **connect them again**. The line above it says what is wrong:

| It says | What it means |
|---|---|
| The connection fell asleep. | Safari puts an extension to sleep when it has nothing to do. The button wakes it. |
| Safari is closed. | You read this in the window of the Safari MCP app. Nothing is wrong: Safari opens by itself when an agent needs it. |
| They aren't connected any more. | The key has changed. [A code](#claude-is-almost-connected) connects them again. |
| There's no answer. | The extension has not connected since your AI app was opened. |
| Still no answer. | Choose `Safari > Quit Safari`, and open Safari again. |

If the button is missing, look in `Safari > Settings > Extensions`:

- **Safari MCP** is off. An update of Safari can do that, so do [step 2 of the setup](setup.md#2-turn-it-on-in-safari) again.
- **Safari MCP** is on. Bring the button back with `View > Customize Toolbar…`.

### It works, but it is very slow

macOS gives less of its power to an app nobody can see. While the screen is locked, or other windows cover Safari completely, a step can take many times as long, most of all when the Mac is busy. If you are waiting for the agent, leave a part of a Safari window in view.

### "Safari asks on every site"

The agent reports it as `SITE_ACCESS_NEEDED`. Safari lets an extension into a website after you allow it, and until then the work stops at each new one.

1. Press the **Safari MCP** button in Safari's toolbar, then **allow all sites**.
2. If Safari does not allow it there, open `Safari > Settings > Extensions`, choose **Safari MCP**, and press **Always Allow on Every Website**.

### "You stopped it. Safari is yours"

The agent reports it as `PAUSED_BY_USER`, and every agent waits for you. To let them go on, do one of these:

- Press the **Safari MCP** button in Safari's toolbar, then **let Claude go on**.
- Type `npx safari-mcp resume` in Terminal.

If it names a time, such as "You stopped it until 14:30", they also go on by themselves then.

### "Another app on this Mac already uses Safari MCP"

Two AI apps are set to two different Safari profiles. You can do one of these:

- Quit one of the two apps.
- Give both the same [`SAFARI_PROFILE`](settings.md#which-safari-it-works-in).
- Give each server a port of its own, and use [two profiles side by side](several-agents.md#two-profiles-side-by-side).

### "Another program on this Mac is in the way of Safari MCP"

Often this is the Safari MCP of somebody else who is logged in on this Mac, so log them out. If nobody else is, restart the Mac.

Both can also work side by side. Set [`SAFARI_MCP_BRIDGE_PORT`](settings.md#ports) to `9228` in your AI app.

### Messages about two versions

| The message starts with | What to do |
|---|---|
| Safari is still running an older Safari MCP. | Choose `Safari > Quit Safari`, and open Safari again. |
| A Safari MCP from before the last update is still running | Quit the AI app that uses it, and open it again. |
| An older copy of Safari MCP | Another AI app still runs an older version. Quit that app, and open it again. |
| A newer copy of Safari MCP | This AI app runs an older version than another one does. Quit it, and open it again. |
| This Safari MCP server is too old to pair. | [Update the server](#update-safari-mcp). |
| This Mac has Safari …, or: This Safari is too old | Safari is older than 18.4. Update it in `System Settings > General > Software Update`. |

### Messages about a Safari profile

| The message starts with | What to do |
|---|---|
| Safari profile "Work" window not found. | Choose `File > New Work Window` in Safari. If such a window is open, compare the name in `SAFARI_PROFILE` with the profile's name, letter by letter. |
| Safari MCP is on, but I cannot reach it in the Safari profile "Work" yet. | Open a web page in a window of that profile, and look for the **Safari MCP** button in its toolbar. |
| Safari MCP is on in another Safari profile, and I work in "Work". | Open `Safari > Settings > Profiles`, the profile, then **Extensions**. Tick **Safari MCP**, press **Turn On**, and then **Always Allow on Every Website**. |
| Claude isn't using Safari here | Nothing is wrong. The agent works in another profile than this window. |

## What the agent reports

These answers are written for the agent. Most of the time it does the next step by itself.

### "Nothing ran."

The step was not done, because Safari was busy with other tabs or the extension was asleep. The agent repeats it, and if the answer stays the same for some minutes, write *Check the Safari setup.*

### "It may have happened"

The page took a click and did not answer in time, so the agent looks at the page before it repeats it. After an order, a payment or a message, look for yourself.

### "Tab safety: refusing"

The agent named a tab that it did not open, and nothing was done there. To have it work on a page of yours, let it [open the same address in a tab of its own](settings.md#a-page-you-have-open).

### A tab of the agent closed by itself

| When this happens | The setting that changes it |
|---|---|
| The agent opened more than six tabs, and its oldest one closed. | [`MCP_MAX_TABS`](settings.md#tabs) |
| Nothing was done in the tab for two hours. | [`SAFARI_MCP_TAB_IDLE_MIN`](settings.md#tabs) |
| You quit the AI app that opened it. | none |
| All open pages together, yours too, took more than 3,000 MB of memory. | [`MCP_WEBKIT_LIMIT_MB`](settings.md#memory-and-temperature) |

Your own tabs stay open, and so does a page where the agent asked you for something. Before Safari 27.3, and when Safari is slow, a tab can stay open after you quit the AI app. Close it like any other.

### "2 pages were left open, and nobody is using them"

The agent that opened them is gone, or has done nothing in Safari for ten minutes:

- If it waits for your answer in the chat, it may still need them.
- Otherwise press **close them** below that line, or type `npx safari-mcp close-tabs`.

### A site ignores the agent's clicks

Some sites accept nothing but the real mouse. Ask the agent for a real click, and allow it [Automation](#automation) and [Accessibility](#accessibility).

### The agent says that a page is empty

1. [Update](#update-safari-mcp) the server and the Mac app. Version 2.25.0 and older missed parts of long pages, and of GitHub.
2. Ask the agent for a picture of the page.
3. If the page still looks empty to it, [open an issue](https://github.com/achiya-automation/safari-mcp/issues) with the address.

### "Not authorized to send Apple events to Safari"

macOS does not let your AI app control Safari. With the extension connected, the page tools do not need that; for the others, [allow Automation](#automation).

### "screencapture failed", or an empty picture

The extension was not connected, and without it a picture needs a permission from macOS. Write *Check the Safari setup.*, or allow [the recording of the screen](#screen-and-system-audio-recording).

### "Blocked: sensitive path"

The file is in a folder for keys and sign-ins, or its name looks like one of those, so the agent may not attach it. If it belongs on that page, attach it yourself.

### Other answers

| The answer starts with | What it means, and what to do |
|---|---|
| `BLOCKED`, and it speaks of Safari's settings | You closed that site to Safari MCP. To allow it, open `Safari > Settings > Extensions`, choose **Safari MCP**, and change it in the list of websites. |
| `BLOCKED`, and it speaks of the file `blocked-hosts` | The site is on your list of [sites no agent may open](settings.md#sites-no-agent-may-open). To allow it, take its line out of the file. If the answer names a line that is no site, correct that line: until then the agents can open and read nothing. |
| `BLOCKED`, and it speaks of a site inside the page | The page shows a site from your list inside itself. The agent can go on with the ordinary tools, only without the real mouse and keys. |
| `EXTENSION_ONLY` | [The file for the Claude app](apps.md#claude) works through the extension alone, and this tool needs more. If you want it, [connect Claude with every tool](apps.md#claude-with-every-tool). |
| `SCREEN_LOCKED` | The step needs the real mouse or keys, and your Mac is locked. Unlock it, or let the agent use the ordinary tools. |
| `Tab tracking lost` | Safari MCP cannot tell any more which tab is the agent's, and it leaves yours alone. The agent opens a new one. |
| `File path must be under /Users/` | The file is on another disk. Copy it to your Downloads folder, and tell the agent where it is. |
| `Safari is closed` | Open Safari, and let the agent repeat the step. |
| `PAGE_NOT_OPENED` | Safari could not open the address. The site may be down, the address wrong, its certificate bad, or your Mac offline. Open the address yourself to see which it is. |
| `NO_ANSWER_YET` | The site has not sent its page yet. The agent waits, or closes the tab. If it goes on, the site is slow or down. |
| `NO_PAGE` | The tab shows no page: it is blank, or its address gave a file that Safari downloads. Or the tab went to another page in the middle of a step, and the agent looks what was done. If you closed that site to Safari MCP, [step 2 of the setup](setup.md#2-turn-it-on-in-safari) says where to change that. |
| `[This tab shows a PDF, and its text cannot be read` | The answer says why: the file is a scan, is locked with a password, may not be copied, or is too large. The agent can take a picture of the part in view. |

## What macOS may ask for

With the extension connected, opening, reading, clicking, filling in and attaching files need no permission from macOS. It asks when an agent uses [a tool that goes past the extension](tools.md#what-the-plus-means), and you can say no.

| macOS asks about | When | Without it |
|---|---|---|
| Automation | An agent changes the size of the window or uses the real mouse or keys, the extension is not connected, or you set `SAFARI_PROFILE`. In Safari older than 27.3, also when Safari MCP [wakes the extension](settings.md#when-safari-is-asleep). | These tools say that they could not. With a profile, no tool works. In Safari older than 27.3, the agent can wait some minutes for the extension. |
| Accessibility | An agent uses the real mouse or keys, or the Mac's own file window. | The agent uses the ordinary click, which some sites ignore. |
| Screen & System Audio Recording | An agent takes a picture while the extension is not connected, or saves the tab on show as a PDF on macOS 15 or older. | Pictures go through the extension. |
| Notifications | **Safari MCP** wants to tell you that an agent needs you. | The red number on the button still tells you. |
| Opening an app from the internet | You open **Safari MCP** after the download. Press **Open**: it is signed, and notarized by Apple. | Safari has no extension to turn on. |

### Automation

1. Open `System Settings > Privacy & Security > Automation`.
2. Find the program that started Safari MCP: your AI app or your terminal. For a chat in the Claude app, and for a server that starts at login, it is `node`. For the Code tab of the Claude app it is Claude Code.
3. Turn on **Safari** below it.

A program that is not in the list has not asked yet. Each AI app asks for itself, so a second one asks again.

### Accessibility

`safari-helper`, a small program inside Safari MCP, presses the real mouse and keys. macOS gives the permission to the program that started it, and does not always ask, so you may have to add that one yourself:

1. Open `System Settings > Privacy & Security > Accessibility`. macOS 27 calls it "Device Control and Data Access".
2. Turn on the program that started Safari MCP, the same one as under [Automation](#automation). If **safari-helper** is in the list, turn it on too.
3. If the program is not there, press **+** below the list, choose the app in Applications, and press **Open**.

`node` is not in Applications. To add it:

1. Type this in Terminal. It copies the place of the file:

   ```bash
   node -p process.execPath | tr -d '\n' | pbcopy
   ```

2. Press **+** below the list. In the window that opens, press Shift-Command-G.
3. Paste with Command-V, press Return, and press **Open**.

Other programs that run in `node` may then use the mouse and keys too. If real clicks stop after an update, choose the program in the list, press **−**, and add it again.

### Screen and system audio recording

1. Open `System Settings > Privacy & Security > Screen & System Audio Recording`.
2. Turn on the program that started Safari MCP, the same one as under [Automation](#automation).
3. Quit your AI app, and open it again.

## Update Safari MCP

There are two parts: the server, which your AI app starts, and the Mac app, which holds the extension. Update the server before the app.

| What you have | How to update it |
|---|---|
| `npx -y safari-mcp` in your AI app | Quit the app, and open it again. npm looks for a newer version each time. If the old one starts, see [below](#npx-starts-an-old-version). |
| the file for the Claude app | [Download it](https://github.com/achiya-automation/safari-mcp/releases/latest/download/safari-mcp.mcpb) again and open it. Claude asks you in its own window. |
| the plugin for Claude Code | Type `claude plugin update safari@safari-mcp`, and start a new session. |
| a server that starts at login | Type `launchctl kickstart -k gui/$(id -u)/safari-mcp`. |
| the Mac app | [Download it](https://github.com/achiya-automation/safari-mcp/releases/latest/download/Safari-MCP.app.zip) again, and put it in Applications in place of the old one. Then choose `Safari > Quit Safari`, and open Safari again. |

The two parts stay connected. Replace the Mac app while you sit at the Mac: Safari may ask you again to **Always Allow on Every Website**, in each profile, and does nothing else until you answer.

### Stay on one version

In your AI app, write `safari-mcp@<version>` in place of `safari-mcp`. [npm lists the versions](https://www.npmjs.com/package/safari-mcp?activeTab=versions).

### npx starts an old version

npx keeps what it downloaded in the folder `~/.npm/_npx`.

- Quit your AI apps, delete the folder with `rm -rf ~/.npm/_npx`, and open them again: npm downloads what they need.
- The npx of Node.js 20.0 and 20.1 does not look for a newer version. `node --version` says which one you have, and a newer one is on [nodejs.org](https://nodejs.org).

## Remove everything

1. Take `safari` out of every AI app, and quit these apps. After **connect Claude** it is called Safari MCP there: [where Claude lists it](apps.md#claude).
2. If you made [one server for several apps](several-agents.md#4-start-it-at-login), stop it for good. Then delete its token and its log: `rm -f ~/.config/safari-mcp-token ~/Library/Logs/safari-mcp.log`
3. Take the tick off **Safari MCP** in `Safari > Settings > Extensions`, and move the app from Applications to the Trash. macOS keeps the settings of the app itself in `~/Library/Containers`.
4. In Terminal, delete what it kept in your home folder. Copy this line as it is, because a space in the wrong place deletes files of yours: `rm -rf ~/.safari-mcp*`
5. Delete the copy that npx keeps: `rm -rf ~/.npm/_npx`. Other tools you start with npx are downloaded again when you use them.
6. In `System Settings > Privacy & Security`, take back what you allowed under [Automation, Accessibility and Screen & System Audio Recording](#what-macos-may-ask-for).
7. If you turned on "Allow JavaScript from Apple Events" for version 2.25.0 or older, turn it off in `Safari > Settings > Developer`. The extension does not need it.

For step 1, some apps have a command:

| App | Command |
|---|---|
| Claude Code | `claude mcp remove safari`, or for the plugin `claude plugin uninstall safari@safari-mcp` |
| Copilot CLI, Grok Build | `copilot mcp remove safari`, `grok mcp remove safari` |
| Antigravity, Cline, Devin CLI | `agy mcp remove safari`, `cline mcp remove safari`, `devin mcp remove safari` |
| Gemini CLI | `gemini mcp remove --scope user safari` |
| OpenClaw | `openclaw mcp unset safari` |

In the others, take `safari` out of the list or the file where you put it. [Connect your AI app](apps.md) says where that is.

If you typed `npx safari-mcp skill install` for Claude Code, delete the folder `~/.claude/skills/safari` too.

## Messages in a terminal

These come from `npx safari-mcp`, and from [a server you start yourself](several-agents.md#one-server-for-several-apps). In front of some of them stands `[Safari MCP]` or `Error:`.

| The message starts with | What to do |
|---|---|
| No app is using Safari MCP right now. | Open the AI app that should use it, leave it open, and type the command again. |
| SAFARI_MCP_HTTP_TOKEN_FILE can be read by other accounts | Type the `chmod 600` command that it shows. |
| SAFARI_MCP_HTTP_TOKEN_FILE is empty | [Make the token](several-agents.md#1-make-a-token) again. |
| The HTTP token is 12 characters | It needs 32 or more. [Make the token](several-agents.md#1-make-a-token) again. |
| ENOENT: no such file or directory | Write the full path of the file, such as `/Users/you/.config/safari-mcp-token`. In a settings file, `~` does not work. |
| HTTP mode without a token | The server runs, and every program on this Mac can use your Safari through it. [Give it a token](several-agents.md#1-make-a-token). |
| HTTP port 9224 in use | This is normal when two AI apps use Safari MCP: one holds the connection to Safari, and the other works through it. |
| pgrep: illegal option -- E | This copy is older than version 2.7.9. If it came from Homebrew, type `brew uninstall safari-mcp`. Then let your AI app start `npx -y safari-mcp`. |
| safari-helper crashed | It starts again by itself. If the line keeps coming, [update Safari MCP](#update-safari-mcp). |

## For developers

- The server writes its log to stderr. `MCP_DEBUG=1` adds the beginning of a script that `safari_evaluate` runs without the extension.
- To make macOS ask for Automation in a terminal, type `osascript -e 'tell application "Safari" to get URL of current tab of window 1'`.
- For a global install, `safari-helper` is in `$(npm root -g)/safari-mcp`. For a clone, it is in its folder, and with npx in a folder below `~/.npm/_npx`.
- `safari_doctor` says when `safari-helper` is signed under another name than its own, and prints the `codesign` command that signs it again.
- An extension you built yourself needs **Allow unsigned extensions** after each start of Safari. It is under `Safari > Settings > Developer`, which shows once **Show features for web developers** is ticked under Advanced.
- If your own build is missing from the list on macOS 27.0, build it again (Apple's known issue 183044008).
- Do not sign the app again with `codesign --deep`: Safari can then turn the extension off without a word. [Contributing](../CONTRIBUTING.md) says how to build it.
