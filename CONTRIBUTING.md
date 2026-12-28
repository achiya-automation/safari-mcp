# Contributing to Safari MCP

Thanks for your interest in contributing! Community contributions make Safari MCP better for everyone.

## Architecture Overview

Two files do most of the work, and the small modules in `src/` hold one thing each:

```
safari-mcp/
├── index.js          # MCP server — tool definitions, request routing, the bridge to the extension
├── safari.js         # Safari automation — AppleScript and the native helper
├── src/              # The modules they load
├── extension/        # Safari Web Extension — what the page tools run through
├── xcode/            # The Mac app that carries the extension
└── examples/         # Usage examples
```

**Two ways into Safari:**
- **The Safari extension** comes first. Every page tool goes through it: in a background tab, on a locked screen, with no permission from macOS and no hidden Safari setting. A new page tool belongs here (`extensionOrFallback` in `index.js`).
- **AppleScript and the Swift helper** do what an extension cannot: real mouse clicks and key presses, the size of the window, which window belongs to which Safari profile. They also stand in for the extension while it is not connected, and only then do the page tools need Safari's "Allow JavaScript from Apple Events".

## Requirements

- **macOS** (Safari MCP is macOS-only by design)
- **Node.js 20 or newer**
- **Safari 18.4 or newer**, with the Safari MCP extension turned on

## Setup

```bash
git clone https://github.com/achiya-automation/safari-mcp.git
cd safari-mcp
npm install
```

Put the app on your Mac and turn the extension on, as steps 1 and 2 of [the setup guide](docs/setup.md) say. Then start the server from this folder and not from npm: in your MCP client's configuration the command is `node`, with the full path of `index.js` as its argument. `node cli.js setup` says what is still missing until Safari is connected.

*(Only to change the extension)* Its source is `extension/`. To try it, open `xcode/Safari MCP/Safari MCP.xcodeproj`, build "Safari MCP (macOS)" and open the app once. Safari runs a build of your own only after Safari > Settings > Advanced > **Show features for web developers** and Safari > Settings > Developer > **Allow unsigned extensions**, and it forgets the second one each time it restarts.

## Running & Testing

```bash
node index.js
```

This starts the MCP server on stdio. Connect it to any MCP client (Claude Code, Cursor, VS Code) to test changes interactively.

`npm test` runs the unit tests, which need no Safari; CI runs them on macOS with Node 20, 22 and 24. A change to what a tool sees or clicks still needs a check in real Safari.

A change to what replies hold (snapshots, page text, lists) should say what it costs an agent: run `node scripts/token-bench.mjs --compare docs/token-bench.json` with Safari open and put the table in the PR. It opens three public pages in tabs of its own, takes the usual reads and closes the tabs again.

## What We're Looking For

Check out issues labeled [`good first issue`](https://github.com/achiya-automation/safari-mcp/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) for beginner-friendly tasks.

Areas where help is especially welcome:
- **Testing** — automated test framework (issue [#5](https://github.com/achiya-automation/safari-mcp/issues/5))
- **CI improvements** — multi-Node.js version matrix (issue [#6](https://github.com/achiya-automation/safari-mcp/issues/6))
- **Documentation** — FAQ, more examples, tutorials
- **New tools** — browser capabilities we haven't covered yet
- **Bug fixes** — especially cross-macOS-version compatibility

## Submitting a PR

1. Fork the repo and create a branch from `main`
2. Make your changes
3. Test on macOS with a real Safari instance
4. Describe **what** you changed and **why**
5. Keep PRs focused — one feature or fix per PR

**Typical PR review time:** 1-2 days.

## Code Style

- Vanilla JavaScript, ESM modules (`import`/`export`)
- No transpilation, no TypeScript, no bundler
- Keep dependencies minimal — the project intentionally has very few
- Comments in English

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Please read it before participating.

## Questions?

Open an [issue](https://github.com/achiya-automation/safari-mcp/issues) or start a [discussion](https://github.com/achiya-automation/safari-mcp/discussions) — we're happy to help!
