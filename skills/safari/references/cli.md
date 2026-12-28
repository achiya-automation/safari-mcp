# safari-mcp in a shell

Safari for scripts, loops and pipes, and for agents that do not have the tools. A command goes to the Safari MCP server that is running, the one an agent's client has started, and never starts one itself. Where nothing is installed, `npx -y safari-mcp` is the same command. `safari-mcp guide` prints this page for the version that is installed.

A command prints one line about the tab, `t1 https://… · "Title" · 1.1s`, and then its answer. Errors go to stderr, and the number at the end says what happened.

## Commands

```
safari-mcp look <url>              open a page, read it or do what the flags say, and close it
    --wait <text|css|ms>           first wait for this
    --text  --see  --find "A|B"    its text, what can be clicked or filled in, the lines with one of these
    --eval <script>  --shot a.jpg  what a script returns, a picture
    --keep                         leave the tab open. --all and the flags of read and shot work here too
safari-mcp open <url>              open a page and keep it, under a short name such as t1
    --wait <text|css|ms>           first wait for this
safari-mcp see [css]               what can be clicked or filled in, with a ref for each
    --find "A|B"  --diff  --all    only the lines with one of these, only what changed, or the whole page
    --max N  --file                at most N characters, or all of it in a private file
safari-mcp read [css]              the text of the page, or of one element
    --max N  --offset N  --file    at most N characters, from the Nth on, or all of it in a private file
safari-mcp click <text|ref|css>    click it
    --see                          then show what changed
safari-mcp fill <ref|css> <value|->    put a value in a field
safari-mcp type <text|->           type where the cursor is
safari-mcp key <key>               press Enter, Escape or cmd+a
safari-mcp run <script|-|@file>    run JavaScript in the page and print what it returns
    --until                        again and again, until it returns something true
safari-mcp wait <text|css|ms>      for up to 10 seconds; url=/thanks waits for the address
safari-mcp shot [file]             a picture, 800 pixels wide
    --width N  --full  --el <css>  another width, the page from top to bottom, or one element
safari-mcp go <url>                send the tab to another address
safari-mcp back
safari-mcp reload
safari-mcp do <json|-|@file>       several steps in one go, as safari_run_script takes them
safari-mcp call <tool> [json|-|@file]  any other tool, by its name
safari-mcp tools [word]            find a tool, or see what one takes
safari-mcp tabs                    your open tabs
safari-mcp close [name…]           close a tab
    --all                          close them all
safari-mcp doctor                  what is wrong
safari-mcp guide
safari-mcp help [command]
```

With every command: `--tab <name>` or `-t`, `--quiet` or `-q` for the answer alone, `--json`, `--timeout <seconds>` (60, at most 110), `--task <words>` (what this is for, in the person's own language: they see it on their Mac), `--as <name>`, and `--profile <name>` or `--port <number>` when several servers are running.

## Which tab

- With one tab open, no command needs its name. With more, add `-t t2`.
- The names belong to the caller: a script, a shell at a prompt, or a session of Claude Code. What works side by side inside one of these, such as agents, `&` or `xargs -P`, needs a name for each: `--as shop`, or `SAFARI_MCP_AS=shop`. So does an agent that starts a new shell for every command.
- Close what you open. The tabs of a caller that has been silent for 30 minutes close by themselves.

## What a word points at

| You write | It is |
|---|---|
| `click "Sign in"` | the text that a person reads |
| `click 5_12` | a ref from `see`, good while that element is on the page |
| `click "#buy"`, `click "form > button"` | a CSS selector |
| `click "text=#1"`, `click css=button` | what it says, where there is a doubt |

An address with a `?` or a `&` in it goes in quotes. What has quotes in it goes through stdin with `-`, and a script or JSON can come from a file:

```bash
safari-mcp run - <<'JS'
const rows = [...document.querySelectorAll("tr")];
return rows.map((row) => row.innerText);
JS
safari-mcp run @count.js
safari-mcp fill "#note" - < note.txt
```

`return` and `await` work at the top level of a script. It runs once, for up to 25 seconds.

## What comes back

- The text of a page comes 20,000 characters at a time, and a note says where the next part begins. `--file` puts all of it in a private file, to search with grep.
- A picture is a file, `.jpg` or `.png`. Without a name it goes to a private folder. Private files are kept for an hour.
- `--json` prints one object: `ok`, `exit`, `tab`, `url`, `title`, `seconds`, `answers`, `notes` and `done` (how many steps ran), and after an error `code`, `ran` (`no`, `maybe` or `yes`), `message` and `next`.

| Exit | What happened | Did it run? |
|---|---|---|
| 0 | done | yes |
| 1 | it is not on the page, or the message says what else went wrong | the message says |
| 2 | the command is not written right | no |
| 3 | no server is running, or one of another version | no |
| 4 | Safari's extension is asleep, off, or not allowed on websites yet | no |
| 5 | there is no such tab, or it is not clear which | no |
| 6 | the script made an error | up to the error |
| 7 | the site refuses scripts | no |
| 8 | it was sent, and no answer came | maybe: look at the page first |
| 9 | Safari is busy with other sessions, or the page is stuck | no |
| 10 | the person paused the agents, or keeps them out of this site or this tool: do not try again | no |
| 11 | the tab has no page: Safari could not open the address, the site has not answered yet, or the address gave no page | the message says |
| 124 | what it waited for did not come | only the steps before it |

## In a script

```bash
# many pages, one line for each
while read -r url; do safari-mcp look "$url" --eval 'return document.title' -q; done < urls.txt

# one value
price=$(safari-mcp look https://example.com/pricing --wait "per month" --eval 'return document.querySelector(".price").innerText' -q)

# a form in one go: a tab of its own, which closes at the end
safari-mcp do - <<'JSON'
{"url": "https://example.com/contact", "steps": [
  {"do": "fill", "selector": "#name", "value": "Dana"},
  {"do": "click", "text": "Send"},
  {"do": "wait", "text": "Thank you"}]}
JSON

# step by step, in a tab that stays
tab=$(safari-mcp open https://example.com/search -q)
safari-mcp fill "#q" lamp -t "$tab" && safari-mcp key Enter -t "$tab"
safari-mcp wait results -t "$tab" && safari-mcp read main -t "$tab" -q | grep -i price
safari-mcp close "$tab"
```

At most three pages are looked at at the same time. More wait their turn.

## The person's own commands

`safari-mcp help` lists them. They are for the person at this Mac, and an agent leaves them alone.

- `safari-mcp block mail.example.com` keeps every agent out of a site and everything under it, from the next call on. The list is the file `~/.safari-mcp/blocked-hosts`, and agents are let in again only there: a command for it would be open to an agent as well. Where a page of another site shows a blocked one inside itself, that part stays closed too.
- `safari-mcp skill install` teaches Claude Code to use Safari with few and short calls. With `--project` it goes into the project in the current folder. Words of your own that should bring it up go in `~/.safari-mcp/skill-triggers.txt`, one in a line. What Claude should know about your Mac goes in `references/this-mac.md`, beside the installed `SKILL.md`. A newer version leaves both as they are.
