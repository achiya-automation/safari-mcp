# Connect your AI app

Here you find what to press in each AI app, or to type in Terminal, so that its agent can work in your Safari. Terminal is an app of your Mac, in `Applications > Utilities`, and the commands on this page go there, not into the chat.

[Claude](#claude) · [Claude Code](#claude-code) · [Codex](#codex) · [Cursor](#cursor) · [VS Code](#vs-code) · [Copilot CLI](#copilot-cli) · [Devin Desktop](#devin-desktop) · [Gemini CLI](#gemini-cli) · [Antigravity](#antigravity) · [Grok Build](#grok-build) · [OpenCode](#opencode) · [OpenClaw](#openclaw) · [Cline](#cline) · [Goose](#goose) · [LM Studio](#lm-studio) · [Zed](#zed) · [More apps](#more-apps)

Checked on 22 December 2026 against each maker's own documentation. The maintainer uses Claude Code every day; the steps for the other apps were read there and not tried.

## The same for every app

Turn Safari MCP on in Safari before you connect an app: steps 1 and 2 of [Set up Safari MCP](setup.md). After that, every AI app asks for the same three things.

| It asks for | You give it |
|---|---|
| a name | `safari` |
| a command | `npx` |
| arguments | `-y` and `safari-mcp` |

In a settings file they look like this:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["-y", "safari-mcp"]
    }
  }
}
```

- `npx` comes with [Node.js](https://nodejs.org). It has to be version 20 or newer. The file for the Claude app needs no Node.js.
- `~` is your home folder. In the Finder, `Go > Go to Folder…` takes you to a path that begins with it.
- If the file has `"mcpServers"` already, add the `"safari"` part inside its braces, with a comma between two servers.
- If the file has other text and no `"mcpServers"`, put the block in without its first and last line, right behind the opening `{`. Type a comma after it, unless the next sign is `}`.
- Keep the name `safari`. Apple calls its own server `safari-mcp`, and two servers with one name clash.
- `-y` answers a question that npm asks before it downloads something.
- To add a setting, see [Settings](settings.md). To stay on one version, see [Update Safari MCP](troubleshooting.md#update-safari-mcp).

## Check that it worked

1. Start a new chat in your AI app.
2. Write: *Open example.com in Safari and tell me the heading.*
3. If the app asks whether the agent may use `safari`, allow it.

The page opens in a tab behind yours, and the answer is "Example Domain". If something else happens, write *Check the Safari setup.* and your agent tells you the one next step.

## Claude

1. In the window of the Safari MCP app, press **connect Claude**. If it has no such button, [download the file for Claude](https://github.com/achiya-automation/safari-mcp/releases/latest/download/safari-mcp.mcpb) and open it.
2. Press **Install** in the window of Claude that opens. Its warning, that an extension gets access to everything on your computer, stands there for every extension that comes from a file.

Claude then lists Safari MCP under `Settings > Desktop app`, behind **Manage** next to Extensions. In an older Claude it is under `Settings > Extensions`.

### Claude with every tool

The file brings the everyday tools, and macOS asks you for no permission. For every tool, or for settings of your own, use Claude's settings file in place of it:

1. Open `Settings > Desktop app` in Claude, press **Manage** next to Extensions, and then **Edit config** next to Local MCP servers. In an older Claude it is under `Settings > Developer`.
2. The Finder shows the file `claude_desktop_config.json`. Quit Claude completely, and open the file with TextEdit.
3. Add the [block from above](#the-same-for-every-app) to the text in it, and save the file.
4. Open Claude again. The **+** below the text box then shows `safari` under Connectors.

Keep one of the two ways, not both.

[Claude's page about local servers](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)

## Claude Code

```bash
claude plugin install safari --marketplace achiya-automation/safari-mcp
```

Start a new session, and `/mcp` lists the server. The Code tab of the Claude app reads the same settings, so this covers both.

To give the server settings of your own, add it by hand in place of the plugin:

```bash
claude mcp add --scope user safari -- npx -y safari-mcp
```

The plugin also brings a skill that teaches Claude to use Safari with few, short calls. To have it with this way too, type `npx safari-mcp skill install`.

Keep one of the two ways:

| To take away | Type |
|---|---|
| the plugin | `claude plugin uninstall safari@safari-mcp` |
| the server you added by hand | `claude mcp remove safari` |

If npm is still downloading the server when the session starts, `MCP_TIMEOUT=60000 claude` waits a minute for it.

[Claude Code's page about MCP](https://code.claude.com/docs/en/mcp-quickstart)

## Codex

```bash
codex mcp add safari -- npx -y safari-mcp
```

Codex in the terminal, in an editor and in the ChatGPT app share one settings file, so once is enough. `/mcp` in a session shows the server.

In the ChatGPT app you can press instead of type:

1. Open `Settings > MCP servers`, and press **Add server**.
2. Type the name, choose **STDIO**, and fill in the command and its arguments.
3. Save it, and press **Restart**.

Codex waits 10 seconds for a server to start. If the download takes longer, add this line under `[mcp_servers.safari]` in `~/.codex/config.toml`:

```toml
startup_timeout_sec = 60
```

[Codex's page about MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## Cursor

[**Add it to Cursor**](https://cursor.com/en/install-mcp?name=safari&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInNhZmFyaS1tY3AiXX0%3D)

- Cursor shows the server, and asks whether to install it.
- By hand, put the [block from above](#the-same-for-every-app) into `~/.cursor/mcp.json`.
- **Customize** in the sidebar lists the server. Cursor asks before each use, unless you changed that.

[Cursor's page about MCP](https://docs.grok.com/build/agents-window/mcp), which calls the app Grok Build

## VS Code

[**Add it to VS Code**](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522safari%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522safari-mcp%2522%255D%257D), or [to VS Code Insiders](https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522safari%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522safari-mcp%2522%255D%257D). VS Code shows what it is about to add, and may ask whether you trust the server when it starts.

By hand:

1. Open the Command Palette and choose **MCP: Add Server**.
2. Choose **Command (stdio)** and type `npx -y safari-mcp`.
3. Name it `safari`, and choose **Global**, then **Copilot Global**.

The setting is kept in `~/.copilot/mcp-config.json`, which Copilot CLI reads too. If you have `safari` in a `.vscode/mcp.json`, that file belongs to a mode of VS Code that ends in February 2027.

[VS Code's page about MCP](https://code.visualstudio.com/docs/agent-customization/mcp-servers)

## Copilot CLI

```bash
copilot mcp add safari -- npx -y safari-mcp
```

`/mcp` in a session shows the server. VS Code reads the same file, so once is enough for both.

[Copilot CLI's page about MCP](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)

## Devin Desktop

This is the app that was called Windsurf. Put the [block from above](#the-same-for-every-app) into `~/.config/devin/mcp_config.json`.

- `Customize > MCPs` lists the server under **This computer**, and Devin asks before it uses a tool.
- If you have the [Devin CLI](https://docs.devin.ai/cli) too, this command does the same:

```bash
devin mcp add -s user safari -- npx -y safari-mcp
```

[Devin's page about MCP](https://docs.devin.ai/desktop/devin-local/customizations)

## Gemini CLI

```bash
gemini mcp add --scope user safari npx -y safari-mcp
```

In a folder you trust, `gemini mcp list` shows the server as connected. Gemini asks before each call.

[Gemini CLI's page about MCP](https://geminicli.com/docs/tools/mcp-server/)

## Antigravity

```bash
agy mcp add safari -- npx -y safari-mcp
```

- `/mcp` in a session lists the server.
- The Antigravity app shows it under `Plugins > Installed`, in the part called MCP Servers. If that part is missing, choose **Software Engineering** under `Settings > General > Interface Layout`.

[Antigravity's page about MCP](https://antigravity.google/docs/mcp/)

## Grok Build

```bash
grok mcp add safari -- npx -y safari-mcp
```

`grok mcp list` shows the server, and so does `/mcps` in a session.

[Grok Build's page about MCP](https://docs.grok.com/build/features/mcp-servers)

## OpenCode

```bash
opencode mcp add safari --global -- npx -y safari-mcp
```

`opencode mcp list` shows `safari` as connected.

[OpenCode's page about MCP](https://opencode.ai/docs/mcp-servers)

## OpenClaw

```bash
openclaw mcp add safari --command npx --arg -y --arg safari-mcp
```

- While the Gateway runs, add `--no-probe` at the end.
- Start a new chat afterwards. `openclaw mcp list` shows the server.
- With the Gateway stopped, `openclaw mcp probe safari` connects to it and lists its tools.

[OpenClaw's page about MCP](https://docs.openclaw.ai/cli/mcp/registry)

## Cline

```bash
cline mcp add safari --yes -- npx -y safari-mcp
```

In an editor, press the **MCP Servers** icon at the top of Cline's panel, open **Configure**, and press **Configure MCP Servers**. The [block from above](#the-same-for-every-app) goes into the file that opens, and the server appears in the list.

[Cline's page about MCP](https://docs.cline.bot/mcp/mcp-overview)

## Goose

[**Add it to Goose**](https://goose-docs.ai/extension/?cmd=npx&arg=-y&arg=safari-mcp&timeout=300&id=safari&name=Safari), and Goose lists it under **Extensions**. By hand:

1. Open **Extensions** in the sidebar, and press **Add custom extension**.
2. Choose the type **Standard IO**, and give it the command `npx -y safari-mcp`.

Goose does not ask you before it uses a tool, unless you change its mode. An agent in your Safari acts as you, so choose [a mode that asks](https://goose-docs.ai/docs/guides/managing-tools/goose-permissions).

[Goose's page about extensions](https://goose-docs.ai/docs/getting-started/using-extensions/)

## LM Studio

[**Add it to LM Studio**](https://lmstudio.ai/install-mcp?name=safari&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInNhZmFyaS1tY3AiXX0%3D)

- By hand, open the **Program** tab on the right, choose `Install > Edit mcp.json`, and add the `"safari"` part of the [block from above](#the-same-for-every-app) inside the braces of `"mcpServers"`.
- The Program tab lists the server.
- A model on your Mac has less room for long lists of tools, and [a smaller set](settings.md#smaller-tool-sets) helps it.

[LM Studio's page about MCP](https://lmstudio.ai/docs/app/mcp)

## Zed

Open `Settings > AI > MCP Servers`, press **Add Server**, and choose **Add Local Server**. In Zed's settings file it looks like this:

```json
{
  "context_servers": {
    "safari": {
      "command": "npx",
      "args": ["-y", "safari-mcp"],
      "env": {}
    }
  }
}
```

A green dot next to the name says that it works.

[Zed's page about MCP](https://zed.dev/docs/ai/mcp)

## More apps

These take the same name, command and arguments:

- [Raycast](https://manual.raycast.com/ai/model-context-protocol) Pro: the command **Install MCP Server**
- [Warp](https://docs.warp.dev/agents/capabilities/mcp/): `Settings > Agents > MCP servers`
- [Kiro](https://kiro.dev/docs/mcp/configuration/): the block from above, in `~/.kiro/settings/mcp.json`
- [Factory](https://docs.factory.com/harness/mcp): `droid mcp add safari "npx -y safari-mcp"`
- [Continue](https://docs.continue.dev/customize/deep-dives/mcp): `mcpServers` in `~/.continue/config.yaml`, for its agent mode

Any other app works too, if it runs on this Mac and can start an MCP server there. A chat in a web page cannot do that.

## For developers

- To keep one copy for every app, install it with `npm install -g safari-mcp`. The command is then `safari-mcp`, without arguments, and you update it yourself.
- To run it from a clone of the repository, the command is `node`, with the full path of `index.js` as its argument. [Contributing](../CONTRIBUTING.md) has the steps.

Two apps keep their servers in YAML. Goose, in `~/.config/goose/config.yaml`:

```yaml
extensions:
  safari:
    name: safari
    type: stdio
    cmd: npx
    args: ["-y", "safari-mcp"]
    enabled: true
```

Continue, in `~/.continue/config.yaml`:

```yaml
mcpServers:
  - name: safari
    command: npx
    args: ["-y", "safari-mcp"]
```
