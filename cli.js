#!/usr/bin/env node
// These two must not start the server: importing index.js boots the Safari helper.
if (process.argv[2] === "pair") (await import("./pairing.js")).printPairingCode();
else if (process.argv[2] === "setup") await (await import("./setup.js")).setupCommand();
else await import("./index.js");
