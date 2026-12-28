# Set up Safari MCP

Three steps, done once. After them Claude can work in your own Safari, on the sites you are signed in to.

You need a Mac with macOS 13 and Safari 18.4, or newer, and the [Claude app](https://claude.com/download). For another AI app, do steps 1 and 2 here, and then [connect it](apps.md).

## 1. Put the app on your Mac

[**Download Safari MCP**](https://github.com/achiya-automation/safari-mcp/releases/latest/download/Safari-MCP.app.zip). In your Downloads folder, drag **Safari MCP** onto **Applications**, and open it from there.

If Downloads holds only a zip file, double-click it first. If the Mac asks whether to open an app from the internet, click **Open**.

## 2. Turn it on in Safari

Click the button in the app's window. Safari's settings open, and there:

1. Tick **Safari MCP** and click **Turn On**.
2. Click **Always Allow on Every Website** and confirm.

With that, Safari does not ask you again on every site. Claude clicks and types only in tabs it opened itself, and never closes yours. It can read the page in front of you, and see which other tabs are open.

## 3. Connect Claude

Click **connect Claude** in the app's window. A Claude window opens, and there you click **Install**.

If the app has no such button, [download the file for Claude](https://github.com/achiya-automation/safari-mcp/releases/latest/download/safari-mcp.mcpb) and open it. The same Claude window opens.

Now tell Claude what to do, for example: *Open Wikipedia in Safari and tell me in one sentence what today's featured article is.* Claude asks first whether it may use Safari MCP. Then the page opens in a tab behind yours, and Claude answers in the chat.

The Mac may ask once whether Safari MCP may send notifications. Allow it, so that Claude can call you when it needs you, for example for a code from your phone.

## If something does not work

Write to Claude: **Check the Safari setup.** It finds out by itself what is missing and tells you the one next step.

| What you see | What to do |
|---|---|
| Safari MCP is not in Safari's list | Open the app once more from Applications. If that does not help, quit Safari and open it again. |
| You cannot tick it | Stop sharing your screen, and close any app that controls it. Safari turns nothing on while somebody else may be watching. |
| The Safari MCP button in Safari's toolbar asks for a code | Write to Claude: *Check the Safari setup.* It gives you eight digits. Type them there and press Return. A code works once, for ten minutes. |
| It worked before, and now it does not | Click the Safari MCP button in Safari's toolbar, which wakes it. If the button is gone, do step 2 again: an update of Safari can turn it off. |
| Claude knows nothing about Safari | Start a new chat. If that changes nothing, look whether Claude [lists Safari MCP](apps.md#claude) and shows it as turned on. |
| You use more than one Safari profile | Each profile has a list of its own. Open Safari > Settings > Profiles, choose the one Claude should work in, and do step 2 under its Extensions. |
| Your Safari is older than 18.4 | Update it in System Settings > General > Software Update. |

Still stuck? [Something does not work](troubleshooting.md) explains every message, or [tell us](https://github.com/achiya-automation/safari-mcp/issues) which step it was and what you saw.

**A newer version** comes the same way: download the [file for Claude](https://github.com/achiya-automation/safari-mcp/releases/latest/download/safari-mcp.mcpb) again and open it.

**To turn it off**, remove the tick in Safari > Settings > Extensions. To take it away altogether, there are [a few more steps](troubleshooting.md#remove-everything).

## If you use a terminal

Steps 1 and 2 are the same. Instead of step 3, Claude Code takes one command. Start a new session after it:

```bash
claude plugin install safari --marketplace achiya-automation/safari-mcp
```

Every other app that can start an MCP server on your Mac takes the command `npx` with the arguments `-y safari-mcp`. [Connect your AI app](apps.md) says where each app keeps it. Both ways need Node.js 20 or newer.

To see what is missing, keep that app open and run:

```bash
npx safari-mcp setup
```

It goes through the same steps with you until Safari is connected. If Safari MCP should work in one certain Safari profile, start it with `SAFARI_PROFILE="Work"` in its environment, and ask with the same name: `SAFARI_PROFILE="Work" npx safari-mcp setup`.
