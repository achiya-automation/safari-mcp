<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/banner-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/banner-light.webp" width="100%" alt="Claude works in your Safari. So do you. Beside the words, a Safari window in which Claude has one tab and you have another."></picture>

# Safari MCP

**Safari MCP lets your AI agent work in the Safari you already use.** It opens tabs of its own, signed in as you, while you get on with something else. A free and open source MCP server for macOS.

<p>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-claude-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-claude-light.png" height="40" alt="Claude"></picture></a>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-claude-code-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-claude-code-light.png" height="40" alt="Claude Code"></picture></a>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-codex-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-codex-light.png" height="40" alt="Codex"></picture></a>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-cursor-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-cursor-light.png" height="40" alt="Cursor"></picture></a>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-vs-code-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-vs-code-light.png" height="40" alt="VS Code"></picture></a>
<a href="#get-started"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-other-apps-dark.png"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/tag-other-apps-light.png" height="40" alt="Other apps"></picture></a>
</p>

## Ask for it in your own words

<picture><source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark) and (max-width: 600px)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-phone-still-dark.webp"><source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-phone-still-light.webp"><source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-still-dark.webp"><source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-still-light.webp"><source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-phone-dark.webp"><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-phone-light.webp"><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/film-light.webp" width="100%" alt="You ask Claude to move the dentist to Friday. An orange pointer named Claude picks Friday and confirms it, in a tab of its own."></picture>

The clinic is [a practice page](https://achiya-automation.github.io/safari-mcp/try/) that your own agent can open too. On real sites, ask for things like these:

> Open my orders and tell me what hasn't arrived yet.

> Which pull requests are waiting for my review, and what does each one change?

> Find the first free appointment next week, and ask me before you book.

It reads, clicks, types, fills in forms, attaches files and takes pictures, in tabs behind yours. It goes on while the screen is locked, as long as the Mac is awake.

## Get started

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/setup-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/setup-light.webp" align="right" width="420" alt="The window of the app says: Turn it on in Safari, connect Claude, and try it. The first part is a button, and a picture under it shows the box to tick."></picture>

You need a Mac with macOS 13 and Safari 18.4, or newer.

1. [**Download Safari MCP**](https://github.com/achiya-automation/safari-mcp/releases/latest/download/Safari-MCP.app.zip), drag it onto **Applications** and open it.
2. The app takes you to Safari's settings. Tick **Safari MCP**, press **Turn On**, and then **Always Allow on Every Website**.
3. Connect your AI app, as below.

<br clear="right">

### Connect your AI app

| Your app | What to do |
|---|---|
| **Claude** | Press **connect Claude** in the app's window, then **Install** |
| **Claude Code** | `claude plugin install safari --marketplace achiya-automation/safari-mcp` |
| **Codex** | `codex mcp add safari -- npx -y safari-mcp` |
| **Cursor** | [Add it to Cursor](https://cursor.com/en/install-mcp?name=safari&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInNhZmFyaS1tY3AiXX0%3D) |
| **VS Code** | [Add it to VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522safari%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522safari-mcp%2522%255D%257D) |
| **Other apps** | The command is `npx`, with `-y safari-mcp`. [Where each app keeps it](docs/apps.md) |

All but the first need [Node.js](https://nodejs.org) 20 or newer.

Then ask for something, such as *Open Wikipedia in Safari and tell me in one sentence what today's featured article is.* If a piece is missing, ask your agent to **check the Safari setup**, and it tells you the one next step. There is also [a guide with every step](docs/setup.md).

## You stay in charge

### You see where it works

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/see-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/see-light.webp" align="right" width="420" alt="A page of a clinic in Safari. An orange pointer with the name Claude is on Friday, 9:30."></picture>

Look at a page your agent works on, and an orange pointer with its name shows what it clicks.

<br clear="right">

### You can stop it

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/stop-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/stop-light.webp" align="right" width="420" alt="Under the button in Safari’s toolbar: Claude is working on clinic.example. Moving the dentist to Friday. You can stop it or go there. Your pointer is on “stop it”."></picture>

Safari's toolbar tells you in one sentence what is going on. One click stops every agent, and they go on only when you say so.

<br clear="right">

### It calls you when it needs you

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/call-dark.webp"><img src="https://raw.githubusercontent.com/achiya-automation/safari-mcp/main/assets/readme/call-light.webp" align="right" width="420" alt="A notification on the Mac: Claude needs you. The code from your phone, on clinic.example. Below it you are writing a note."></picture>

For a code from your phone, or a sign-in, your Mac tells you. One click takes you to the right page.

<br clear="right">

## Is it safe?

- **It acts as you.** On a site you are signed in to, it can do what you can do. Keep your AI app's approvals on.
- **It clicks and types only in tabs it opened,** and never closes yours. It can read the page in front of you, and see which other tabs are open.
- **It runs on your Mac.** No account, no tracking. What it reads goes to the AI app you use.
- **A web page can try to give it orders.** Give it a Safari profile of its own, with only the accounts it needs.

[What it can reach, and how to limit it](docs/safety.md)

## Which one should I use?

### vs Apple's Official Safari MCP (safaridriver)

Apple's server opens a clean Safari window without your logins, which suits testing your own site. This one works in the Safari you already use.

| You want to | A good choice |
|---|---|
| Have an agent work on sites you are signed in to | Safari MCP |
| Test your own site in a clean Safari window | `safaridriver --mcp`, built into Safari 27 |
| Measure speed, or run Lighthouse | [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) |
| Run tests in several browsers, or on a server | [Playwright MCP](https://github.com/microsoft/playwright-mcp) |

[The full comparison](docs/comparison.md), with the other servers for Safari. Checked on 28 December 2026.

## More

- **Use it:** [all 100 tools](docs/tools.md), [settings](docs/settings.md), [several agents at once](docs/several-agents.md)
- **Get help:** [something does not work](docs/troubleshooting.md), [questions](docs/faq.md), [discussions](https://github.com/achiya-automation/safari-mcp/discussions)
- **Take part:** [contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md), [report a weakness](SECURITY.md)
- **Read:** [examples](examples/), [a step-by-step guide on freeCodeCamp](https://www.freecodecamp.org/news/how-to-connect-your-ai-coding-agent-to-a-browser-on-macos/)

Made by [Achiya Cohen](https://achiya-automation.com), who can also [help you build it into your product](https://achiya-automation.com/en/contact/). [MIT license](LICENSE). If Safari MCP is useful to you, a star helps other Mac users find it.
