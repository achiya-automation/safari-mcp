# Comparison

Which browser server suits which job, checked on 28 December 2026.

What stands here about the other projects comes from their own pages. We did not run them.

## Start with the job

| You want to | Take |
|---|---|
| Have an agent work in Safari, on sites where you are signed in | Safari MCP, [MCPSafari](#mcpsafari) or [SafariPilot](#safaripilot). [How they differ](#three-that-work-in-your-own-safari) |
| Have it work in a tab you already have open | [MCPSafari](#mcpsafari) |
| Hold an agent in your Safari to a list of sites | [MCPSafari](#mcpsafari) |
| Approve each AI app before it may use Safari | [SafariPilot](#safaripilot) |
| Test your own site in a clean Safari window | [Apple's own server](#apples-own-server) |
| See your site on an iPhone, an iPad or in the simulator | [safari-devtools-mcp](#safari-devtools-mcp) |
| Measure speed, run Lighthouse or find a memory leak | [chrome-devtools-mcp](#chrome-devtools-mcp) |
| Run tests that repeat, in several browsers or without a Mac | [playwright-mcp](#playwright-mcp) |
| Have Claude work in the Chrome you use | [Claude in Chrome](#claude-in-chrome) |

## Where each one works

| Server | Works in | Signed in as you |
|---|---|---|
| **Safari MCP** | Your own Safari | Yes |
| [Apple's own server](https://developer.apple.com/documentation/safari-developer-tools/connecting-an-ai-agent-to-safari) | A clean Safari window of its own | No |
| [MCPSafari](https://github.com/Epistates/MCPSafari) | Your own Safari | Yes |
| [SafariPilot](https://github.com/johnsusek/SafariPilotMCP) | Your own Safari | Yes |
| [safari-devtools-mcp](https://github.com/HayoDev/safari-devtools-mcp) | A clean Safari window of its own, on the Mac, on an iPhone or iPad, or in the simulator | No |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | A Chrome of its own that keeps its sign-ins, or the Chrome you use | In the one you use |
| [playwright-mcp](https://github.com/microsoft/playwright-mcp) | A browser of its own that keeps its sign-ins, or the Chrome or Edge you use | In the one you use |
| [Claude in Chrome](https://code.claude.com/docs/en/chrome) | Your own Chrome, Edge, Brave, Arc, Vivaldi or Opera | Yes |

## What each one needs

| Server | It needs | You turn on |
|---|---|---|
| **Safari MCP** | macOS 13 and Safari 18.4. Node.js 20, except with the file for the Claude app | Its Safari extension |
| Apple's own server | Safari 27, nothing to download | Features for web developers, then "Allow remote automation and external agents" in `Safari > Settings > Developer` |
| MCPSafari | macOS 15 | Its extension, and access for each site. Accessibility for real clicks and keys |
| SafariPilot | macOS 26 and Safari 27 | Its extension, Accessibility, and each AI app |
| safari-devtools-mcp | Node.js 18. For an iPhone or iPad a cable | Features for web developers and remote automation, on the iPhone as well |
| chrome-devtools-mcp | Chrome, and a current Node.js | For the Chrome you use, from version 144: remote debugging |
| playwright-mcp | Node.js 20 | For the browser you use: its extension |
| Claude in Chrome | A paid plan from Anthropic | Its extension, and each site |

## Three that work in your own Safari

| | Safari MCP | MCPSafari | SafariPilot |
|---|---|---|---|
| Its pages open | Behind your tab | In your window, or in one of their own | In a window of their own |
| It can read your tabs | The one in front | Yes, unless you limit it | No |
| It can work in your tabs | No | Yes, unless you limit it | No |
| Real clicks | A tool of its own | An option | Every plain click |
| Sites | You list those it may not open | You list those it may work on, or block one | No list |

## When another one suits you better

### Apple's own server

Take it when you test a site you build, and nobody has to be signed in. It is part of Safari 27.

- Every session starts in a clean window, signed in to nothing.
- It shows the headers, the contents and the timing of a network request.
- It sets the window size, dark mode and reduced motion, and answers a page's dialogs.

### MCPSafari

Take it when an agent should work in tabs you already have open, or keep to certain sites. It needs no Node.js.

- You can also keep an agent to its own tabs, or to reading.
- Its list of sites limits the agent's steps. Links and requests of a page can still reach other sites, its documentation says.
- You choose the Safari profile for each tab.
- It checks what an action did, and hides more kinds of secret fields.

### SafariPilot

Take it when you have macOS 26 or newer and work on a site that takes nothing but real clicks. Take it too when you want to approve each AI app.

- Its plain clicks and typing are real input, and your pointer does not move.
- An agent sees the tabs it opened, and no others.
- It masks tokens in what an agent reads, and updates itself.

### safari-devtools-mcp

Take it when your site looks right on the Mac and wrong on an iPhone.

- It works in the real Safari of an iPhone, an iPad or the simulator, as well as on the Mac.
- Its tools have the names of those in chrome-devtools-mcp.
- It shows what a network request sent and got back.

### chrome-devtools-mcp

Take it when you measure speed or look for a memory leak.

- It has performance traces, Lighthouse and heap snapshots.
- A message in the console leads to the line in your source.
- You can list the addresses it may open, or may not.
- It also runs on Windows and Linux.

### playwright-mcp

Take it when a test runs again and again, in several browsers, or when you have no Mac.

- It runs Chrome, Firefox, WebKit and Edge. Its WebKit is not Safari itself.
- It works on Windows, on Linux, in Docker and on a build server.
- It records traces and video, and checks what a page shows.
- You can list the sites it may load from. Its page says that this is no security boundary.

### Claude in Chrome

Take it when you use Chrome and pay for a Claude plan. Anthropic makes it.

- It asks you before it works on a new site. In some modes of Claude Code it does not.
- It hands sign-in pages and CAPTCHAs back to you.

## What Safari MCP does not have

- A list of sites an agent has to keep to
- An approval of its own for each AI app
- A mask for tokens in the text of a page
- The contents of network requests: it shows their addresses, status and times
- Lighthouse, performance traces and heap snapshots
- Work in a tab you already have open: it can read the one in front of you
- Private windows, other browsers, Windows and Linux

## Two servers with one name

An AI app keeps one server for each name. Ours is called `safari` and Apple's guide calls its own `safari-mcp`, so both fit side by side.

This adds Apple's server to Claude Code:

```sh
claude mcp add safari-mcp -- /usr/bin/safaridriver --mcp
```

If you added ours under the name `safari-mcp`, remove it there and add it again as `safari`.

## More projects

| Project | What it is | License |
|---|---|---|
| [cupertino](https://github.com/mgcrea/cupertino) | Reads Safari's history, bookmarks and Reading List, and acts in pages on the sites you allow, through an extension of its own | MIT |
| [BrowserMCP](https://github.com/BrowserMCP/mcp) | Works in your own Chrome | Apache-2.0 |
| [browser-harness](https://github.com/browser-use/browser-harness) | Works in your own Chrome | MIT |
| [browse](https://github.com/anomalyco/browse) | Works in your own Chrome, another Chromium browser, or Firefox (beta) | MIT |

## License and latest release

| Server | License | Latest release |
|---|---|---|
| **Safari MCP** | [MIT](../LICENSE) | [Changelog](../CHANGELOG.md) |
| Apple's own server | None named | Safari 27.3.1, 21 December 2026 |
| MCPSafari | MIT | 0.7.1, 27 December 2026 |
| SafariPilot | MIT | 0.5.3, 9 December 2026 |
| safari-devtools-mcp | MIT | 1.11.0, 27 December 2026 |
| chrome-devtools-mcp | BSD-3-Clause | 1.17.0, 17 December 2026 |
| playwright-mcp | Apache-2.0 | 0.0.88, 17 December 2026 |
| Claude in Chrome | None named | 1.0.121, 21 December 2026 |
