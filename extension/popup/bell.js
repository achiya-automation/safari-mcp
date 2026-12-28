// The bell: a page nobody sees, so that the background can sleep.
//
// Safari unloads the background about 30 seconds after the last event it was given, and an open request
// is not an event. This page stays (the background opens it with browser.offscreen, Safari 27.3 and
// later) and holds one request at the server on this Mac. When a command waits there, the server answers
// it, this page passes that on as one message, and Safari loads the background for the message.
//
// A ring says "ask" and nothing else: no command, no tab, no receipt. The page does not know the key the
// background and the server share either, only a value made from it that opens nothing but this route.
(() => {
  "use strict";

  // The server answers within 50 seconds, and Safari gives up on a request after 60.
  const HELD_MS = 58000;
  // Between two tries while nobody answers, or while answers come at once. The background hears nothing
  // of it, except once when a server has gone.
  const PAUSES = [1000, 2000, 5000, 15000];
  // Before the background is asked for the orders once more.
  const ORDERS_MS = 5000;

  const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const tell = (message) => browser.runtime.sendMessage(message).catch(() => null);

  // Safari may be unloading the background at this very moment, and then nobody hears it.
  async function ring(n) {
    for (const wait of [1000, 2000, 4000]) {
      if ((await Promise.race([tell({ type: "mcpRing", n }), rest(wait)]))?.ok) return;
      await rest(200);
    }
  }

  // Where to ask, and as whom. That answer can get lost like any other of Safari's. Then this page would be there and never
  // ask the server anything, and nobody could ring for the extension until Safari starts again. The first answer counts.
  const askForOrders = () => new Promise((resolve) => {
    let timer = null;
    const once = () => {
      timer = setTimeout(once, ORDERS_MS);
      void tell({ type: "mcpBell" }).then((answer) => { clearTimeout(timer); resolve(answer); });
    };
    once();
  });

  async function call({ url, ctx, cap, on }) {
    const reply = await fetch(`${url}/bell?ctx=${ctx}&cap=${cap}&on=${on}`, {
      cache: "no-store", signal: AbortSignal.timeout(HELD_MS),
    });
    if (reply.status === 204) return {};
    if (reply.status === 404) return { retire: true }; // a server from before the bell
    if (!reply.ok) throw new Error(`the server answered ${reply.status}`);
    return reply.json();
  }

  async function listen() {
    let orders = null; // where to ask, and as whom
    let quick = 0; // answers and errors in a row that came at once
    let missed = 0; // requests in a row that got no answer
    for (;;) {
      const asked = Date.now();
      let answer = null;
      try {
        orders = orders || await askForOrders();
        if (orders) answer = await call(orders);
        missed = 0;
      } catch {
        // Nobody there, as while the server starts again. The first one that fails can be a request that was cut off.
        // After the second the server is gone, and its agents with it. That is news as well: the toolbar button says what
        // they did last, and a question of theirs may stand on a page.
        missed += 1;
        if (missed === 2) void ring();
      }
      if (answer?.retire || (!orders && quick >= PAUSES.length)) {
        await tell({ type: "mcpBellRetire" }); // the background closes this page
        return;
      }
      if (Number.isInteger(answer?.ring)) void ring(answer.ring);
      quick = Date.now() - asked < 900 ? quick + 1 : 0;
      if (quick) await rest(PAUSES[Math.min(quick, PAUSES.length) - 1]);
    }
  }
  void listen();
})();
