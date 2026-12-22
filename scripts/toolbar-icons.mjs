#!/usr/bin/env node
// Draws the toolbar button: one set of shapes, five states. Run it to write extension/images/toolbar/*.svg.
//
// Safari paints a one-color picture with transparency in the color of its own toolbar, trims the empty border and lays
// its red badge over the lower corner. So a state is a shape and never a color, every picture fills the same 38 x 34
// box, and "needs", the one that carries a number, still reads as a window and a pointer when that corner is covered.
//
// A developer tool: not in the npm package. test/face-icon.test.mjs fails when the files and this drawing differ.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const line = (d, width, extra = "") => `<path d="${d}" fill="none" stroke="#000" stroke-width="${width}"${extra}/>`;
const solid = (d, extra = "") => `<path${extra} d="${d}" fill="#000"/>`;

// A browser window, left open at the corner where the sign sits.
const window = (right, bottom) =>
  line(`M30.8 ${right}V6.6A5.4 5.4 0 0 0 25.4 1.2H6.6A5.4 5.4 0 0 0 1.2 6.6V19.4A5.4 5.4 0 0 0 6.6 24.8H${bottom}`, 2.4) +
  line("M1.2 8.6H30.8", 2);
const fullWindow = solid(
  "M0 7.7V6.6A6.6 6.6 0 0 1 6.6 0H25.4A6.6 6.6 0 0 1 32 6.6V7.7ZM0 9.6H32V15.33L19.5 10.89A3.3 3.3 0 0 0 15.28 15.08L19.08 26H6.6A6.6 6.6 0 0 1 0 19.4Z");
const POINTER = "M18.4 14L36.7 20.5L28.4 24.2L24.9 32.7Z";
const pointer = `<path d="${POINTER}" fill="#000" stroke="#000" stroke-width="2.6" stroke-linejoin="round"/>`;
const hollowPointer = line(POINTER, 2.2, ' stroke-linejoin="round" transform="translate(-.1 -.1)"');
// A disc with the sign cut out of it.
const disc = (sign) => solid(`M19.2 24.6a9.4 9.4 0 1 0 18.8 0a9.4 9.4 0 1 0-18.8 0z${sign}`, ' fill-rule="evenodd"');
const bar = (x) => `M${x} 20.4h0.9a0.8 0.8 0 0 1 0.8 0.8v6.8a0.8 0.8 0 0 1-0.8 0.8h-0.9a0.8 0.8 0 0 1-0.8-0.8v-6.8a0.8 0.8 0 0 1 0.8-0.8z`;
const mark = "M28.5 19.4h0.2a1.2 1.2 0 0 1 1.2 1.2v4.2a1.2 1.2 0 0 1-1.2 1.2h-0.2a1.2 1.2 0 0 1-1.2-1.2v-4.2a1.2 1.2 0 0 1 1.2-1.2zM27.1 28.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0z";

const STATES = {
  resting: window(14.9, 18.66) + pointer,
  working: fullWindow + pointer,
  needs: window(14.9, 18.66) + hollowPointer,
  paused: window(13.41, 17.2) + disc(bar(25.7) + bar(30.6)),
  trouble: window(13.41, 17.2) + disc(mark),
};

export const icons = Object.fromEntries(Object.entries(STATES).map(([state, shapes]) =>
  [state, `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="34" viewBox="0 0 38 34">${shapes}</svg>\n`]));

export const ICON_FOLDER = fileURLToPath(new URL("../extension/images/toolbar/", import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(ICON_FOLDER, { recursive: true });
  for (const [state, svg] of Object.entries(icons)) writeFileSync(`${ICON_FOLDER}${state}.svg`, svg);
  console.log(`${Object.keys(icons).length} pictures written to extension/images/toolbar/`);
}
