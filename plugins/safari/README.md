# Safari MCP for Claude Code

Claude works in your own Safari, on the sites you are signed in to, while you keep using the Mac.

## Install

In a terminal:

```bash
claude plugin install safari --marketplace achiya-automation/safari-mcp
```

Open a new Claude Code session and write: **Check the Safari setup.** Claude says the one next step, and goes on until Safari is connected. The same three steps are written out in [Set up Safari MCP](https://github.com/achiya-automation/safari-mcp/blob/main/docs/setup.md).

If you added Safari MCP to Claude Code by hand before, keep only one of the two: `claude mcp remove safari` takes the older one away.

## What it brings

- **The Safari tools.** Claude Code starts them with `npx`, in the one version this plugin was released with. A newer version arrives when you update the plugin: `claude plugin update safari@safari-mcp`. Needs macOS and Node.js 20 or newer.
- **A skill** that teaches Claude to use the tools with few and short calls.

## What runs, and what leaves the Mac

The server runs on this Mac and talks to the Safari MCP extension in your Safari, over a connection that never leaves the Mac. What Claude reads on a page goes to Claude, like everything else it reads. Nothing is sent anywhere else. [SECURITY.md](https://github.com/achiya-automation/safari-mcp/blob/main/SECURITY.md) has the details.
