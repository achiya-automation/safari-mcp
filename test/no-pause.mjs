// Many tests cut functions out of index.js and run them alone. Those functions ask the pause (control.js) before
// they wait for the extension or go another way into the browser, and in these tests nobody paused anything.
// test/control.test.mjs and test/control-server.test.mjs are the ones about the pause. Before a tab is closed they also
// ask whether the person was asked about it and who works in it, and here nobody was and nobody does.
export const noPause = {
  whileWaiting() {},
  beforeStep() {},
  async beforeAppleScript() {},
  refuseCommand: () => null,
  extensionIsBack() {},
  asking: () => false,
  holder: () => "",
};
globalThis._control = noPause;
