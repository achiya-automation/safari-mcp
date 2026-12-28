// background.js asks Safari through _ask, which asks again when no answer comes (extension-stuck.test.mjs is about
// that). A test that takes a function out of background.js and runs it alone imports this file, and gets one that
// asks once.
globalThis._ask = (question) => question();
