# Several agents at once

Here you find how several agents share your Safari, how to give them a Safari profile of their own, and how to run one server for all of them.

## What works without doing anything

Each AI app starts its own Safari MCP, called a server here, and these servers find each other. An app such as Claude Code starts one for every session you open.

| Each agent has | All of them share |
|---|---|
| tabs of its own, behind yours | the sites you are signed in to |
| a pointer with its name | [the stop](safety.md#stop-it): one press, and every agent stops |
| its own place in the line to Safari | [the sites no agent may open](settings.md#sites-no-agent-may-open) |

You can quit one app while the others work: only the tabs of its own agents close. If its server held the connection to Safari, another one takes it over within 10 seconds.

## Each agent keeps to its own tabs

Safari MCP puts a mark on every tab an agent opens, and the agent names its tab with each step.

| When | What happens |
|---|---|
| you move tabs and windows around, or close some | the agent still finds its own |
| a step is meant for your tab, or for another agent's | it is refused, and nothing is clicked or typed |
| the agent's tab is gone | the agent is told, and has to open a new one. It does not go on in the tab in front of you. |
| the agent is done with a tab | it closes that one. It cannot close yours. |

- This is how it works while the Safari extension is on. Without it there are [two exceptions](safety.md#a-tab-you-already-have-open).
- Agents that share a server, such as the subagents of one session or the chats of the Claude app, may have six tabs open together. [`MCP_MAX_TABS`](settings.md#tabs) changes that number.

### A tab that a page opens

Some links open a new tab. Safari MCP cannot tell whether the page opened it or you did, so it leaves that tab alone, and the agent goes on in one of two ways:

- It opens the same address in a tab of its own. You can close the other one.
- A sign-in window has to stay in touch with the page behind it. The agent opens that window itself, and it keeps the connection. This works in [a Safari profile](#a-safari-profile-for-the-agents).

## Up to three pages at the same time

Agents can work in three tabs at the same time. What comes after that waits for its turn.

- Steps in the same tab keep their order.
- Pictures are taken one after the other, because a picture shows the tab that its window shows.
- An agent that has not had a turn for a while goes before one that sends a lot.
- A step waits 50 seconds at most. Then the agent is told that nothing ran, and can ask again.
- An older Safari MCP app does one step after the other. [Update it](troubleshooting.md#update-safari-mcp) to change that.

If you want one step after the other, set [`SAFARI_MCP_LANES`](settings.md#tabs) to `1`, in every AI app.

## A Safari profile for the agents

A Safari profile has its own sign-ins, history and cookies. An agent that works in one reaches the accounts you sign in to there, and none of your others.

1. Choose `Safari > Create Profile`. If Safari asks, press **Start Using Profiles**.
2. Give the profile a name, such as `Agents`, and press **Create Profile**.
3. In the File menu, choose **New Agents Window**. Sign in there to what the agents need.
4. Open `Safari > Settings > Profiles`, choose the profile, and then **Extensions**. Tick **Safari MCP**, press **Turn On**, and then **Always Allow on Every Website**.
5. Give your AI app the setting `SAFARI_PROFILE`, with the name letter by letter. [Where to write a setting](settings.md#where-to-write-a-setting) says how.
6. Quit the app and open it again.

What to know about it:

- macOS asks once whether your AI app may control Safari. Allow it: this is how Safari MCP learns which window belongs to the profile.
- Leave a window of the profile open. Without one, the agents cannot work there.
- An AI app without this setting can still work in your other profiles. Give the setting to every app, or take the tick off **Safari MCP** in those profiles.

### Two profiles side by side

A server works in one profile. For a second profile, connect a second server, with that profile and a port of its own:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["-y", "safari-mcp"],
      "env": {
        "SAFARI_PROFILE": "Research",
        "SAFARI_MCP_BRIDGE_PORT": "9228"
      }
    }
  }
}
```

- The server you have keeps its settings as they are. It needs a profile too.
- A third and a fourth take the ports `9232` and `9236`. The extension does not look at any others.
- The two can belong to two AI apps, or to one. In one app, give them different names, such as `safari` and `safari-research`.

## One server for several apps

You can also start one server yourself, and connect the apps to it by its address. The agents work side by side without this, so it is worth the work if you want one of these:

- one program in place of many, because you run many sessions at the same time
- the settings in one place

You need a terminal for it, and [Node.js](https://nodejs.org) 20 or newer.

| What | How it is with one server |
|---|---|
| Settings | They belong to the server you start. Those in the apps no longer count. |
| Tabs | Each connection has its own. They close when the app ends the connection, or after [two hours without work](settings.md#tabs). |
| Permissions | macOS gives them to the program that started the server: Terminal, or `node` if it starts at login. |
| The Claude app | It takes no address on this Mac, and keeps its own server. That one sends its steps through yours. If yours has a profile, the Claude app needs [the same one](apps.md#claude-with-every-tool). |

### 1. Make a token

The token is the password of your server. Without it, every program on this Mac could use your Safari through the server.

```bash
mkdir -p ~/.config
(umask 077; openssl rand -hex 32 > ~/.config/safari-mcp-token)
```

It keeps out apps that cannot read this file, and other accounts on this Mac. A program that runs as you can read it.

### 2. Start the server

```bash
SAFARI_MCP_HTTP=1 SAFARI_MCP_HTTP_TOKEN_FILE=~/.config/safari-mcp-token npx -y safari-mcp
```

It runs until you press Control-C or close the window. Other settings go in front in the same way, such as `SAFARI_PROFILE="Agents"`.

### 3. Connect each app

[Take the `safari` you have out of the app](troubleshooting.md#remove-everything). Then open a second terminal window, and let it read the token:

```bash
TOKEN=$(cat ~/.config/safari-mcp-token)
```

In the same window, type the command for your app, and then start a new session in the app:

| App | Command |
|---|---|
| Claude Code | `claude mcp add --transport http --scope user safari http://127.0.0.1:9225/mcp --header "Authorization: Bearer $TOKEN"` |
| Copilot CLI and VS Code | `copilot mcp add --transport http --header "Authorization: Bearer $TOKEN" safari http://127.0.0.1:9225/mcp` |
| Gemini CLI | `gemini mcp add --scope user --transport http --header "Authorization: Bearer $TOKEN" safari http://127.0.0.1:9225/mcp` |
| Grok Build | `grok mcp add --transport http safari http://127.0.0.1:9225/mcp --header "Authorization: Bearer $TOKEN"` |
| Antigravity | `agy mcp add --type http -H "Authorization: Bearer $TOKEN" safari http://127.0.0.1:9225/mcp` |
| Cline | `cline mcp add safari http://127.0.0.1:9225/mcp --transport http --header "Authorization: Bearer $TOKEN" --yes` |
| OpenCode | `opencode mcp add safari --global --url http://127.0.0.1:9225/mcp --header "Authorization=Bearer $TOKEN"` |
| OpenClaw | `openclaw mcp add safari --url http://127.0.0.1:9225/mcp --transport streamable-http --header "Authorization=Bearer $TOKEN"`. While its Gateway runs, add `--no-probe` at the end. |

Cursor, Devin Desktop and LM Studio take it in [their settings file](apps.md). Zed does too, under `context_servers`:

```json
{
  "mcpServers": {
    "safari": {
      "url": "http://127.0.0.1:9225/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.safari]
url = "http://127.0.0.1:9225/mcp"
http_headers = { Authorization = "Bearer <token>" }
```

This puts the token on the clipboard, to paste it where `<token>` stands:

```bash
tr -d '\n' < ~/.config/safari-mcp-token | pbcopy
```

### 4. Start it at login

This writes a small file that tells macOS to start the server when you log in, and to start it again if it stops:

```bash
mkdir -p ~/Library/LaunchAgents
cat > ~/Library/LaunchAgents/safari-mcp.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>safari-mcp</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(which npx)</string>
    <string>-y</string>
    <string>safari-mcp</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$(which npx)"):/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>SAFARI_MCP_HTTP</key><string>1</string>
    <key>SAFARI_MCP_HTTP_TOKEN_FILE</key><string>$HOME/.config/safari-mcp-token</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/safari-mcp.log</string>
</dict>
</plist>
EOF
```

Stop the server from step 2, and start this one:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/safari-mcp.plist
```

macOS tells you that an item was added that can run in the background. That is this file.

| To | Type |
|---|---|
| start it again, for example to get a newer version | `launchctl kickstart -k gui/$(id -u)/safari-mcp` |
| see what it wrote | `tail ~/Library/Logs/safari-mcp.log` |
| stop it for good | `launchctl bootout gui/$(id -u)/safari-mcp && rm ~/Library/LaunchAgents/safari-mcp.plist` |

If Node.js moves to another folder, write the file again. Another setting goes into its `EnvironmentVariables`, as one more line.

## For developers

- One server holds port 9224, where the extension asks for work. The others send their commands through it.
- `safari_doctor` says how many commands wait, how many run, and which one takes the longest.
- [HTTP transport](http-transport-design.md) is the design of the shared server, from July 2026. The token came later.
- [mcporter](https://github.com/openclaw/mcporter) keeps one MCP client for all the agents behind it, so the server cannot tell them apart. [mcporter-lanes](https://pi.dev/packages/mcporter-lanes) by [@maxim](https://github.com/maxim) gives each agent a server of its own ([#76](https://github.com/achiya-automation/safari-mcp/issues/76)).

The shared server listens on `127.0.0.1` alone. It answers a request it does not take with one of these:

| Answer | Why |
|---|---|
| `400` No valid session | the session did not begin with an `initialize` request |
| `401` Unauthorized | the token is missing or wrong |
| `403` Forbidden | `Host` or `Origin` is not this Mac |
| `404` Session not found | the session has ended. The client begins a new one. |
| `413` Request body over 10485760 bytes | the request is larger than 10 MB |

It does not start when the token file is missing, empty or readable by other accounts, or when the token is shorter than 32 characters. What it says then is in [Something does not work](troubleshooting.md#messages-in-a-terminal).
