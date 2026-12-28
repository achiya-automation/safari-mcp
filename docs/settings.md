# Settings

Here you find every setting of Safari MCP, where to write it, and the commands you can type in a terminal.

You need none of them to begin.

## Where to write a setting

Your AI app hands the settings to Safari MCP when it starts it. In the app's settings file they go into `env`:

```json
{
  "mcpServers": {
    "safari": {
      "command": "npx",
      "args": ["-y", "safari-mcp"],
      "env": {
        "SAFARI_PROFILE": "Work"
      }
    }
  }
}
```

[Connect your AI app](apps.md) says where each app keeps this file. Some apps take a setting in the command that adds the server:

| App | Command |
|---|---|
| Claude Code | `claude mcp add --scope user safari -e SAFARI_PROFILE=Work -- npx -y safari-mcp` |
| Codex | `codex mcp add safari --env SAFARI_PROFILE=Work -- npx -y safari-mcp` |
| Copilot CLI | `copilot mcp add safari --env SAFARI_PROFILE=Work -- npx -y safari-mcp` |
| Antigravity | `agy mcp add -e SAFARI_PROFILE=Work safari -- npx -y safari-mcp` |
| OpenCode | `opencode mcp add safari --global --env SAFARI_PROFILE=Work -- npx -y safari-mcp` |

- The file for the Claude app and the plugin for Claude Code take no settings. [Claude](apps.md#claude-with-every-tool) and [Claude Code](apps.md#claude-code) each have a second way, which does.
- A value is always text, so a number stands in quotes too: `"MCP_MAX_TABS": "10"`.
- If your app has `safari` already, take it out, and add it again with the setting.
- Quit the AI app and open it again. The setting counts from then on.
- Each AI app starts a Safari MCP of its own, so write the setting in every app that should have it.

## Which Safari it works in

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_PROFILE` | your ordinary Safari. If the extension is on in several profiles, the one that connects before the others | The name of a Safari profile, letter by letter. The agents work there and nowhere else. [How to set one up](several-agents.md#a-safari-profile-for-the-agents) |
| `SAFARI_MCP_EXTENSION_ONLY` | off | `1`: everything goes through the Safari extension, and macOS asks you for nothing. [A few tools](troubleshooting.md#what-macos-may-ask-for) then do less, or say that they cannot. It has no effect next to `SAFARI_PROFILE`. |

### A page you have open

An agent clicks and types in tabs it opened itself. For a page that is open already, there are two ways:

| You want it to | Say |
|---|---|
| read the page | *Read the page in front of me and sum it up.* This works while the agent has no tab of its own. |
| work in the page | *Open this address in a tab of your own:* and paste the address. It is signed in there as you are. What you typed and did not send stays in your tab. |

### Sites no agent may open

Name them in Terminal, the way Safari's address bar shows them:

```bash
npx safari-mcp block mail.example.com
```

This adds them to the file `~/.safari-mcp/blocked-hosts`, which has one site on each line:

```text
# no agent may open these
example.com
intranet.example.org
```

- A line covers a site and everything under it: `example.com` also covers `mail.example.com`.
- On such a site an agent can go to another address or close its tab. Anything else, and opening the site, gets an answer that starts with `BLOCKED`.
- Where another page shows such a site inside itself, that part of the page stays closed.
- To allow a site again, type `open -e ~/.safari-mcp/blocked-hosts`, delete its line and save the file. No command does that, because an agent could use it too.
- The file counts for every AI app on this Mac, without a restart.
- It is a file in your home folder. An agent that may change files on your Mac can change this one.

## Tabs

| Setting | If you leave it out | What it does |
|---|---|---|
| `MCP_MAX_TABS` | `6` | How many tabs an agent may have open. When it opens one more, its oldest one closes, and it is told. |
| `SAFARI_MCP_TAB_IDLE_MIN` | `120` | A tab of an agent closes after so many minutes without work. `0` keeps it open. It also stays open during a pause, and while the agent waits for you there. |
| `SAFARI_MCP_LANES` | `3` | How many tabs may work at the same time: `1`, `2` or `3`. [What that means](several-agents.md#up-to-three-pages-at-the-same-time) |

## What you see

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_POINTER` | on | `off`: the page you look at shows no orange pointer, and no line that says what the agent waits for. |
| `SAFARI_MCP_NOTICES` | on | `off`: the Mac app sends you no notifications. |

Both have a switch as well, which counts for every AI app:

- the pointer: click the Safari MCP button in Safari's toolbar with the right mouse button, and take the tick off **Show the Agent’s Pointer on Pages**
- the notifications: **Call me when Claude needs me**, in the window of the Safari MCP app

## Tools and pictures

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_TOOLS` | every tool | `core`, or a list of names. See [Smaller tool sets](#smaller-tool-sets). |
| `SAFARI_MCP_SCREENSHOT_MAX_WIDTH` | the full size | The widest a picture of a page may be, in pixels, such as `1280`. A smaller one takes less room in the chat. An agent that asks for a width of its own gets that. |

## One server for several apps

[Several agents at once](several-agents.md#one-server-for-several-apps) says what this is good for, and how to start it.

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_HTTP` | off | `1`: one server that several apps connect to |
| `SAFARI_MCP_HTTP_PORT` | `9225` | the port in its address |
| `SAFARI_MCP_HTTP_TOKEN_FILE` | no token | the file that holds its token, such as `~/.config/safari-mcp-token` |
| `SAFARI_MCP_HTTP_TOKEN` | no token | the token itself, where a file is not possible |
| `SAFARI_MCP_SESSION_IDLE_MIN` | never | after so many minutes without a call, an app's connection ends and its tabs close |

## When Safari is asleep

Safari puts an extension to sleep when it has nothing to do, and Safari MCP wakes it when an agent needs it. Change these if that takes long on your Mac.

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_WAKE` | `bell` | how the extension is woken: `bell`, `tab` or `legacy`, see below |
| `SAFARI_MCP_KEEPALIVE_TAB` | off | `1`: keeps one small page open in Safari, so that the extension stays awake |
| `SAFARI_MCP_OPEN_WINDOW_CMD` | none | For use with `SAFARI_PROFILE`: the full path of a program of yours that opens a window of that profile. It is started, with the name of the profile, when no such window is open. |

`SAFARI_MCP_WAKE` takes one of three values:

| Value | What wakes the extension |
|---|---|
| `bell` | a hidden page of its own. It needs Safari 27.3 or newer. An older one gets `tab`, and with [the extension alone](safety.md#the-extension-alone) it stays awake by itself. |
| `tab` | a small page that opens behind yours for a moment. macOS asks for [Automation](troubleshooting.md#automation) for it. |
| `legacy` | nothing from outside: the extension looks by itself, once a minute |

## Commands

These are for a terminal, and need [Node.js](https://nodejs.org) 20 or newer. If npm asks whether it may download Safari MCP, press Return.

| Command | What it does | What it says, for example |
|---|---|---|
| `npx safari-mcp setup` | goes through the setup with you, one step at a time | `Connected. Now ask your agent to do something in Safari.` |
| `npx safari-mcp doctor` | checks everything, and says what is missing | `2/2 checks passed` |
| `npx safari-mcp pair` | gives you a code, if the button in Safari's toolbar asks for one | `Your Safari MCP code: 4829-1376` |
| `npx safari-mcp status` | says what the agents are doing | `Claude is working in github.com.` |
| `npx safari-mcp pause 30` | stops every agent on this Mac for 30 minutes. It can be `60` or `120`, or no number: then until you let them go on | `The agents are paused until 14:30. To let them go on: npx safari-mcp resume` |
| `npx safari-mcp resume` | lets them go on | `The agents can use Safari again.` |
| `npx safari-mcp close-tabs` | closes the tabs the agents left open. With `--all`, also those they work in | `Closed 2 pages.` |
| `npx safari-mcp show-tabs` | brings a tab of an agent to the front | `The page is in front of you in Safari.` |
| `npx safari-mcp block mail.example.com` | keeps every agent out of that site. Without a site, it shows [your list](#sites-no-agent-may-open) | `No agent can open mail.example.com, or anything under it, from now on.` |

- With a profile, `setup` needs its name: `SAFARI_PROFILE="Work" npx safari-mcp setup`.
- A pause also holds for an agent that starts later, and after a restart of the Mac.
- `resume` needs a terminal window, and the shell in which most agents run their commands has none, so they get a refusal. It is no wall against an agent with a terminal of its own.
- `npx safari-mcp skill install` is for [Claude Code without the plugin](apps.md#claude-code). It adds a skill that teaches Claude to use Safari with few, short calls.

## Smaller tool sets

A long list of tools takes room in the chat, and some apps and models take a short one better. Set `SAFARI_MCP_TOOLS` to one of these:

| Value | Your AI app gets |
|---|---|
| `core` | the everyday tools: open, read, click, fill in, wait, take a picture |
| `core,safari_save_pdf` | the everyday tools, and each one you name |
| `safari_new_tab,safari_snapshot,safari_click,safari_close_tab` | these and no others |

The file for the Claude app is set to `core`. [Tools](tools.md#a-smaller-set) has the names, and says how an agent still reaches the rest.

## For developers

### Page commands and scripts

- `npx safari-mcp help` lists the commands that open a page, read it and act in it. They are for scripts, and for agents without the tools.
- [The manual](../skills/safari/references/cli.md) has them all, with their exit codes.
- `SAFARI_MCP_AS` gives these commands a name, and each name has tabs of its own. It is for agents that work side by side.
- `status`, `pause`, `resume`, `close-tabs` and `show-tabs` end with `0` when it is done, `1` when it is not, and `2` when there is no such command.

### Without the extension

Safari MCP can also work through AppleScript, for example before the extension is turned on. These two count then. While the extension is connected, or when the agents have [a Safari profile](#which-safari-it-works-in), they do nothing:

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_ALLOW_USER_TABS` | off | `1`: `safari_switch_tab` may take over a tab you have open. The agent works in that one tab until its session ends, and cannot close it. |
| `SAFARI_MCP_RAISE_ON_NAVIGATE` | off | `1`: Safari comes to the front each time an agent opens an address |

### Ports

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_BRIDGE_PORT` | `9224` | where the extension finds the server. It looks at 9224, 9228, 9232 and 9236, so use one of these. |
| `SAFARI_MCP_BRIDGE_WS_PORT` | one below that | the port for WebSocket connections |
| `SAFARI_MCP_WS_ORIGINS` | none, so WebSocket is off | the extension origins that may connect by WebSocket, with commas between them |
| `SAFARI_MCP_BRIDGE_LEGACY_TOKEN` | accepted | `0`: refuses extensions up to 2.10.35, which still send the key itself |

### Memory and temperature

| Setting | If you leave it out | What it does |
|---|---|---|
| `MCP_WEBKIT_LIMIT_MB` | `3000` | When all of WebKit's processes on this Mac, those of your own tabs included, take more than this together, the server closes up to two of its own oldest tabs. It keeps its last one. Not used with `SAFARI_PROFILE`. |
| `MCP_MEMORY_CHECK_MS` | `30000` | how often it looks while agents work and it has two pages or more open, in milliseconds. `5000` is the shortest. |
| `SAFARI_MCP_THERMAL_FILE` | none | a JSON file that a program of yours keeps up to date: `_t` is the temperature of the chip, `_ts` the time in epoch seconds. While the chip is hot, commands to pages wait. |
| `SAFARI_MCP_THERMAL_MAX` | `80` | From how many degrees Celsius they wait, until it is 2 degrees cooler. From 5 degrees below it, they run one after the other. |
| `SAFARI_MCP_THERMAL_WAIT_MS` | `20000` | how long a command waits at most |

A reading that is older than 15 seconds is ignored. Closing and listing tabs never wait.

### Log and updates

| Setting | If you leave it out | What it does |
|---|---|---|
| `SAFARI_MCP_NO_AUTO_UPGRADE` | off | `1`: does not reload an extension that Safari kept from an older app |
| `SAFARI_MCP_QUIET` | off | `1`: leaves out the greeting that the server writes to its log once a day |
| `MCP_DEBUG` | off | `1`: writes the beginning of a script to the log when `safari_evaluate` runs it without the extension |
| `SAFARI_MCP_SILENT_INSTALL` | off | `1`: no message after `npm install` |
