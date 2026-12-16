# On-demand shared daemon over a Unix socket — design

**Status:** implemented. Opt-in: the default stdio behavior and the HTTP daemon are unchanged.

## Why

Every Claude Code session starts its own stdio safari-mcp (a node process of about 18-30 MB RSS plus a safari-helper of about 2 MB, measured on one Mac). The opt-in HTTP daemon ([http-transport-design.md](http-transport-design.md)) fixes the count, but it has to be kept running by launchd or `brew services`, and then macOS charges its permission requests (Accessibility, Screen Recording, Automation) to `node` itself. The user must grant those to the node binary, which covers every node script and breaks on each node upgrade. Under an IDE, the IDE is the "responsible" process and its existing grants apply, which is why stdio mode never needed a grant.

The goal is one shared safari-mcp per user and configuration, started on demand by the first client, reached by later clients, and exiting on its own when idle, like ssh's ControlMaster and ControlPersist. Because the first client starts it, macOS keeps charging its permission requests to the app that launched that client.

## Spike results (macOS 27.3, VS Code)

- A process started from a VS Code-launched shell as `( nohup sh -c '...' & )` (the subshell exits at once, so launchd adopts the worker) still passed safari-helper's preflight for Accessibility and Screen Recording, and the TCC log charged every request to `com.microsoft.VSCode`. The same helper run by a brew service was charged to node and failed.
- MCP over a Unix socket works with the SDK as is: a `net` server that gives each connection `new StdioServerTransport(socket, socket)` and its own `McpServer` served two concurrent clients whose transport was `/usr/bin/nc -U <socket>`. Both got the same daemon pid, and each connection's close was seen when its client exited.
- macOS `nc -U` pipes both ways and passes stdin EOF on to the server. `nc -U sock </dev/null` exits 0 when a listener accepts and 1 when none does, which makes a usable probe. `nc -zU` does not work (it exits 1 even with a listener).
- Checked again on the finished implementation: a daemon started by `safari-mcp-attach` from VS Code passed `safari_doctor`'s Accessibility and Screen Recording checks, and macOS charged its safari-helper to VS Code (the launching app), not to node.
- Not tested: what happens to the grants when the app that started the daemon quits while the daemon lives on.

## Goals

- Opt-in: the default stdio behavior and the HTTP daemon are unchanged.
- The client config is one stdio command: `{"command": "safari-mcp-attach"}`.
- Per-session cost is one `nc` (about 2-3 MB measured on one Mac), since the attacher's shell execs into it. Each daemon is one node and one helper.
- No token. The socket lives in a private per-user directory, so file permissions are the authentication: any process running as the user can connect, as it can run safari-mcp.
- The daemon exits after an idle period with no sessions, and the next client starts a new one.
- Several clients starting at once leave exactly one daemon serving a socket.

## Non-goals

- Memory savings for `npx safari-mcp ...` users, since npx keeps a node process alive. The docs point them at the installed command.
- Replacing or changing the HTTP daemon, and Linux or Windows support.
- Picking up environment changes in a running daemon, which reads its environment at start.

## Design

### Pieces

1. `safari-mcp-attach`, a POSIX `sh` script and a `bin` entry in package.json. It is the process the MCP client starts.
2. `safari-mcp daemon --socket <path>`, a `cli.js` subcommand next to `pair`. `transport.js` has a third transport kind, "socket", implemented in `socket-transport.js`.

### Attacher

1. **Directory.** `${SAFARI_MCP_SOCKET_DIR:-${TMPDIR:-/tmp}/safari-mcp}`. On macOS `$TMPDIR` is the private per-user `/var/folders/.../T/`. Trailing slashes are stripped first, because `link/` resolves a symlink and would slip past the symlink test. The path must be absolute. A missing directory is created with mode 700. The attacher refuses, with a message on stderr and a non-zero exit, a directory that is a symlink, is not a directory, or is not owned by the user with mode 700.
2. **Socket name.** A fingerprint of the configuration, so clients with different settings never share a daemon: the sorted `NAME=value` lines of the environment variables named `SAFARI_PROFILE`, `SAFARI_MCP_*` and `MCP_*`, excluding `SAFARI_MCP_HTTP*`, `SAFARI_MCP_SOCKET_DIR` and `SAFARI_MCP_IDLE_EXIT_SEC`, plus the installed package version, hashed with `shasum -a 256` and cut to 16 hex characters: `<dir>/<fp>.sock`. After an upgrade new clients start a new daemon instead of attaching to old code, and the old one idles out when its sessions end. A socket path of 104 bytes or more is refused with a message, since `sun_path` holds 104 bytes on macOS including the terminating NUL.
3. **Attach.** If `nc -w 1 -U <sock> </dev/null` succeeds, the attacher runs `exec nc -U <sock>`.
4. **Start.** Otherwise it starts the daemon detached, in plain sh, since macOS has no `setsid` command and the attacher needs nothing beyond what base macOS ships (it uses `nc`, `shasum` and `stat` from there). The launch is a command substitution that runs `set -m`, so the background job gets its own process group, then `cd /` so the daemon pins no client directory, then `nohup <daemon> </dev/null >>$dir/<fp>.log 2>&1 &`. A client that kills the attacher's process group, or a Ctrl-C in the client's terminal, therefore does not take down a daemon other clients share. This needs bash as `/bin/sh`, the macOS default. Under dash `set -m` has no effect and the daemon stays in the client's group. The daemon runs with the attacher's environment minus `SAFARI_MCP_HTTP`, `SAFARI_MCP_HTTP_PORT`, `SAFARI_MCP_HTTP_TOKEN` and `SAFARI_MCP_HTTP_TOKEN_FILE`. The attacher then polls the probe for up to 15 s and runs `exec nc -U <sock>`. If the daemon exits without serving the socket, or does not answer in time, the attacher exits non-zero with a message that names the log file. A daemon that lost a start race exits 0 while the winner answers, so a dead pid counts as a failure only if the probe fails too.
5. **Which node and cli.js.** The package directory is found from the script's real path (following symlinks), and the daemon is `<pkg>/cli.js daemon ...`, the same entry point the installed `safari-mcp` command uses. A GUI client may start the attacher with a `PATH` such as `/usr/bin:/bin:/usr/sbin:/sbin` that has no `node` for `cli.js`'s `#!/usr/bin/env node`. When `node` is not on `PATH` but an executable `node` sits in the directory the attacher was run from (before symlinks are resolved: true for Homebrew, nvm, fnm and standard npm global installs), the attacher puts that directory first on the daemon's `PATH`.

### Daemon

- The `daemon` subcommand selects the socket transport, and `planTransport(env, argv)` keeps working for the stdio and HTTP kinds. The stdio "stdin closed, shut down" path is not installed in socket mode. Idle exit and SIGTERM, SIGINT and SIGHUP go through the existing `_shutdown`.
- **Exactly one daemon per path, by a kernel lock.** A daemon first opens `<socket>.lock` with `O_EXLOCK | O_NONBLOCK`, which takes an exclusive `flock()` as part of the open. If another daemon holds it, this one waits up to 2 s for that daemon to answer on the socket and then exits 0 ("superseded") before it opens anything else. It does not exit at once, because the holder may still be starting and the attacher counts a daemon that exits before anything answers as a failed start. If the holder lets go of the lock instead (a failed start or a shutdown), this daemon takes it; if it neither answers nor lets go, this daemon fails with an error. The lock is held for as long as the daemon serves, and only its holder ever changes the socket path, so nothing can race a check of the path against a change to it. The kernel drops the lock when its process dies, even on `SIGKILL`, so the lock file never goes stale; it stays in the directory and is never deleted, since deleting a lock file reopens the race it closes. The descriptor is close-on-exec, so `safari-helper` and other children never hold the lock. Holding the lock, the daemon removes a socket already at the path, which can only be a dead daemon's leftover, then listens on the path and sets its mode to 600. Clients that connect in the microseconds between the bind and the listen are refused and retry, and with any usual umask nobody else can connect before the chmod, since connecting to a Unix socket on macOS needs write permission on it. Anything else at the path (a file, a directory or a symlink) is refused and never deleted. `O_EXLOCK` is a macOS and BSD flag that Node does not export, so the transport uses its value, `0x20`, and refuses to start on other platforms.
- **A losing daemon leaves the bridge alone.** The second daemon exits 0 before the extension bridge (ports 9223 and 9224), the memory monitor or the helper identity check start, so it never takes or contends for those ports. (Importing the module has already started safari-helper.)
- **Sessions.** Each connection is one MCP session: a fresh `McpServer` from the existing factory, `StdioServerTransport(socket, socket)` and a new session id (a UUID). A session starts on the connection's first byte, so a probe that connects and closes without sending anything creates no session and does not count as one. Socket data callbacks do not inherit async context, so each message handler runs inside `sessionCtx.run({ sessionId })`, which isolates per-session tab state as in HTTP mode. A closed connection ends its session: `_dropSession(id)` and the `onSessionClosed` hook (`_closeSessionTabs`), as HTTP mode does on DELETE. This matches stdio, whose exit already cleans up its tabs.
- **Idle exit.** The idle timer is armed at startup (a daemon nobody connects to must exit too) and whenever the last session ends. It lasts `SAFARI_MCP_IDLE_EXIT_SEC` seconds (default 300, 0 means never), and a new session cancels it.
- **Shutdown.** On idle exit or a signal the daemon closes its socket first and then cleans up its tabs, which can take a few seconds. A client that arrives meanwhile starts a fresh daemon instead of attaching to a dying one. Closing the transport ends the open sessions and waits for each one's `_closeSessionTabs`, the only cleanup that closes profile tabs, before the remaining tracked tabs are closed; all of it shares the existing 3 s cap. Idle exit likewise waits for the last session's tab cleanup before it starts, for up to 3 s, so a tab close that never returns cannot keep the daemon alive. The accepted residual: the dying daemon holds the extension bridge ports until it exits, so a fresh daemon that starts during that cleanup finds them taken: it proxies through the dying one until its 10 s check takes the HTTP bridge port over, and its WebSocket bridge stays off. Closing the socket removes the path and then releases the lock, before any tab cleanup, so a successor can claim the path at once, and the dying daemon never touches the path again.
- Everything else (the extension bridge, proxying, safari-helper) is unchanged: the daemon is an ordinary safari-mcp process. Several daemons with different fingerprints relate as several stdio processes do today: the first takes the bridge port of its profile and the others proxy through it, and a different `SAFARI_PROFILE` uses its own bridge port.

### Permissions

The daemon inherits the macOS "responsible" app of the client that started it, so the grants that apply are that app's: VS Code, Terminal or the Claude app, whichever started the first session. This is documented, not engineered around. If that app quits while the daemon lives on and macOS then refuses its requests, `safari_doctor` reports the failed permission, and the README says to let the daemon idle out or end it. It restarts on the next client.

### Tests

- `test/transport-socket.test.mjs` covers the transport: two concurrent sessions with isolated session ids, the session-closed hook, idle exit and its cancellation, stale socket recovery, N daemons started at once leaving exactly one serving, a daemon that finds the lock taken waiting for its holder to serve or let go, a symlink at the lock path refused, a successor that starts during shutdown keeping its socket, the lock released on `SIGKILL` and not held by child processes, and the socket path removed on close.
- `test/attach.test.mjs` runs the real script against a stub daemon in a temporary `SAFARI_MCP_SOCKET_DIR`: one daemon for two clients, reuse, different settings giving different sockets, and refusal of a bad directory.
- `test/socket-daemon-smoke.test.mjs` runs the daemon end to end.
