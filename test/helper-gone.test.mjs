#!/usr/bin/env node
/**
 * The native helper dies while the server writes to it.
 *
 * Node reports a failed write to a child on its stdin, and an error nobody listens to ends the process.
 * So a helper that crashed at the wrong moment took the whole server with it, and every agent on this
 * Mac lost its connection. Now only the call that needed the helper hears of it, and a new one starts.
 *
 * Run:  node --test test/helper-gone.test.mjs
 */
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeMac, freePort, serverCopy, startServer, until } from "./server-lab.mjs";

test("a helper that dies in the middle of a line does not take the server with it", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  const folder = serverCopy(t, mac);
  // The first helper stops reading and stays, which is what the server sees of one that is dying. The
  // next one answers.
  const deaf = join(folder, "deaf");
  writeFileSync(join(folder, "safari-helper"), `#!/bin/sh
if [ ! -f "${deaf}" ]; then
  exec 0<&-
  : > "${deaf}"
  exec sleep 60
fi
while read -r line; do
  id=\${line##*'"id":"'}
  printf '{"id":"%s","result":"","accessibility":true,"screenRecording":true}\\n' "\${id%%'"'*}"
done
`);
  const server = await startServer(t, mac, { port: await freePort(), cwd: folder });
  await until("the helper stopped reading", () => existsSync(deaf));

  const doctor = async () => (await server.call("safari_doctor")).content[0].text;
  assert.match(await doctor(), /^Safari MCP doctor/, "the call that wrote to it is answered");
  await until("the next helper answers", async () => /^• Accessibility: allowed/m.test(await doctor()));
});
