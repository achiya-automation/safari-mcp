import { once } from "node:events";
import { createServer } from "node:net";

/** A port that nobody on this Mac listens on. Other runs of these tests, and other programs, hold any fixed one now and then. */
export async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  server.close();
  await once(server, "close");
  return port;
}
