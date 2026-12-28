# Questions

Short answers to what people ask about Safari MCP, with links to the pages that say more.

## Which Mac do I need?

One with macOS 13 and Safari 18.4, or newer. Every AI app also needs [Node.js](https://nodejs.org) 20 or newer, except the Claude app when you connect it with **connect Claude**. The steps are in [the setup guide](setup.md).

## Which AI apps does it work with?

Any app that can start an MCP server on your Mac. The maintainer uses it every day with Claude Code, and the steps for the others come from their own documentation. See [Connect your AI app](apps.md).

## Does it work with ChatGPT?

Yes, with the ChatGPT app on a Mac, according to OpenAI's documentation. Not with ChatGPT on the web or on a phone, because the server runs on your Mac. The steps are under [Codex](apps.md#codex).

## Does it work on an iPhone, or on Windows?

No, it needs Safari on a Mac. It can make the Safari window the size of an iPhone or iPad, which is not the real device. The file for the Claude app, the one **connect Claude** gets, leaves that out.

## Does it cost anything?

Safari MCP is free and open source, under the [MIT license](../LICENSE). What your AI app and its model cost is up to the company that makes them.

## Am I signed in, in that window?

Yes. The agent works in your own Safari, so a site where you are signed in knows it as you. [Safety](safety.md#what-it-can-reach-and-what-it-cannot) says what it can reach there.

## How is this different from Apple's own server?

Apple's server opens a clean Safari window without your logins, which suits testing a site you build. This one works in the Safari you already use. [Comparison](comparison.md#apples-own-server) says when to take which.

## How is it different from Playwright, or a script?

Those suit a test that runs the same way again and again. This suits work you do once, where the agent decides the next step from what the page says. See [Comparison](comparison.md).

## Can I keep using Safari meanwhile?

Yes. The agent works in tabs behind yours, and a notification or a red number on the **Safari MCP** button tells you when it needs you. [In a few cases](tools.md#what-the-plus-means) its tab comes in front of yours for a moment, such as for a real click.

## Will it take over my Mac?

No. It clicks and types inside its own pages, and your mouse and keyboard stay yours. The tools with `native` in their name send real clicks and keys, once you [allow that in macOS](troubleshooting.md#what-macos-may-ask-for). One of them moves your pointer for a moment, and so does [attaching a file](tools.md#what-the-plus-means) that a page does not take the usual way.

## Does it work when Safari is closed?

Yes. Safari opens behind your other apps as soon as an agent needs it.

## Does it work when the screen is locked?

Yes, as long as the Mac is awake. It can be much slower then, because macOS gives less of its power to an app nobody can see. Pictures are drawn by the page itself, and can lack a video or a part that comes from another site. The real mouse and keys stay still until you unlock.

## Can several agents work at once?

Yes, each in its own tabs. Commands for up to three tabs run side by side, and the next one waits for its turn. See [Several agents at once](several-agents.md).

## Can it use the tab I already have open?

It can read the page in front of you, and cannot click or type there. To have it work on that page, tell it to open the same address in a tab of its own, where it is signed in as you are. [What to say](settings.md#a-page-you-have-open)

## Will it close my tabs?

No. It knows the tabs it opened by a mark of its own, and closes those. Its own pages close when you quit the AI app, or when nobody has used them for two hours. Without the Safari extension there is [one exception](safety.md#a-tab-you-already-have-open).

## Does it work with several Safari windows?

Yes. An agent knows its tab by a mark, and not by its place, so you can move windows and tabs around.

## Can I choose the Safari profile?

Yes, one for each server, with the setting `SAFARI_PROFILE`. You cannot choose it for a single command, and [the file for the Claude app](apps.md#claude-with-every-tool) takes no settings. The steps are in [A Safari profile for the agents](several-agents.md#a-safari-profile-for-the-agents).

## Can it use a private window, or one where I am signed out?

Private windows are not supported. To work signed out, make a Safari profile without sign-ins, or take [Apple's own server](comparison.md#apples-own-server).

## Does it see my passwords?

Not the ones Safari has saved, and what is typed in a password field is hidden when it reads the page. A script or a picture can still show what a page shows. You do not have to tell it a password: when it asks, sign in yourself, and it goes on.

## Is my data sent anywhere?

Not by Safari MCP: there is no account and no tracking. What the agent reads goes to your AI app, and from there to its model. [Safety](safety.md#what-stays-on-your-mac-and-what-goes-to-your-ai-app) says what stays on your Mac.

## How do I stop it?

Press the **Safari MCP** button in Safari's toolbar, then **stop it** or **stop everything**. Every agent stops until you let them go on. If you do not see the button or the words, [Safety](safety.md#stop-it) has other ways.

## How do I tell its actions from mine?

Its work is in the tabs it opened, its pointer is orange, and your AI app lists its steps. [Safety](safety.md#what-you-see-while-it-works) says where else you see it.

## How do I limit it?

Give it a Safari profile of its own, or list the sites it may not open. [Limit it](safety.md#limit-it) has the steps, and says what each limit leaves open.

## Why is there a second pointer on the page?

The orange one shows what the agent clicks, with its name beside it, and leaves about a minute after the last step. Your own clicks go through it. To hide it, Control-click the **Safari MCP** button and take the tick off **Show the Agent’s Pointer on Pages**.

## Why does it want access to every website?

Because Safari would otherwise stop the work at each new site to ask you. On the pages you browse yourself, the extension reads nothing until an agent asks for the one in front of you.

## Can a web page trick it?

Yes. A page can hold words meant for the agent, and Safari MCP does not recognize them. Keep the approvals of your AI app on, and read [what you can do](safety.md#what-a-web-page-could-try).

## How many tokens does it use?

That depends on the page, and on how much of it the agent asks for. On the front page of Hacker News, version 2.25.0 took 18,052 characters for the whole page and 8,091 for what can be clicked. [Tools](tools.md#asking-for-less) shows how an agent asks for less.

## Can it read the contents of network requests?

Not with its network tools: they show addresses, status and times, with secret headers masked. A script that an agent runs in the page could still read them. Apple's own server shows the contents as well.

## Does it work with Safari Technology Preview?

No. It works with the Safari that comes with macOS.

## Does the Safari MCP app have to stay open?

No. Leave it in Applications, because Safari takes the extension from it, and close its window when you like. When an agent needs you, it starts out of sight, sends the notification, and quits by itself afterwards.

## What is the tab "One moment" that opens and closes?

It wakes the Safari extension, which [Safari puts to sleep](settings.md#when-safari-is-asleep) when it has nothing to do. It opens behind your tab and closes by itself after a few seconds. From Safari 27.3 on, the extension has another way to wake, and this tab opens when that one fails.

## Why does the button ask for a code?

The extension and the server on your Mac recognize each other by a key, which the app hands over by itself. When that did not work, the button asks for a code instead. Write *Check the Safari setup.* to your agent, which gives you eight digits, and [type them under the button](troubleshooting.md#claude-is-almost-connected).

## Do my other extensions keep working?

Yes. It is the same Safari, so content blockers and password managers do what they do for you. In a new Safari profile every extension is off until you turn it on there.

## Do I need "Allow JavaScript from Apple Events" with the extension?

No. If you turned it on for version 2.25.0 or older, turn it off again, because it lets every program that controls Safari run scripts in your pages.

## What does "Not authorized to send Apple events to Safari" mean?

macOS has not allowed your AI app to control Safari. Allow it in `System Settings > Privacy & Security > Automation`. With the extension connected, the page tools do not need it, as [What macOS may ask for](troubleshooting.md#what-macos-may-ask-for) says.

## Why are screenshots empty, or why does nothing switch tabs?

Write *Check the Safari setup.* to your agent, and it says what is missing. With the extension connected, a picture needs no permission from macOS. See [Something does not work](troubleshooting.md).

## A click happened twice. Why?

That was a fault in version 2.25.0 and older: a click whose answer came late was sent again. Newer versions send it once and tell the agent to look at the page. See [how to update](troubleshooting.md#update-safari-mcp).

## Why does it not start after `brew install`?

The version in Homebrew is old. Remove it with `brew uninstall safari-mcp`, and let your AI app start `npx -y safari-mcp`, as in [Connect your AI app](apps.md).

## Why is the extension not in Safari's list?

Safari takes it from the Safari MCP app: download the [latest release](https://github.com/achiya-automation/safari-mcp/releases/latest), move the app to Applications and open it once, as in [the setup guide](setup.md). It needs Safari 18.4 or newer. If it is still missing, see [Something does not work](troubleshooting.md#safari-mcp-is-not-in-safaris-list).
