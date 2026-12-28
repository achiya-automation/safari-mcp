/**
 * How the Claude app starts Safari MCP. scripts/build-mcpb.mjs puts this file beside index.js.
 *
 * Claude runs it inside a program of its own, which already listens for three things. At the first
 * promise that fails without a reader it exits, although the server only writes such a failure down and
 * goes on. When it is told to stop it exits at once, before the server has closed the tabs it opened.
 * So its listeners go first, and the server then adds its own.
 */
for (const event of ["unhandledRejection", "SIGTERM", "SIGINT"]) process.removeAllListeners(event);
await import("./index.js");
