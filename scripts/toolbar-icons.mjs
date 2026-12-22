#!/usr/bin/env node
// Draws the toolbar button: the agent's pointer, in five states. Run it to write extension/images/toolbar/*.svg.
//
// It is the pointer a person sees at work on the page, with the tag that carries its name. Filled means that something
// goes on, an outline that nothing does.
//
// Safari paints a one-color picture with transparency in the color of its own toolbar, trims the empty border and lays
// its red badge over the lower corner. So a state is a shape and never a color, every picture fills the same 38 x 34
// box, and "needs", the one that carries a number, still reads as a pointer when that corner is covered.
//
// A developer tool: not in the npm package. test/face-icon.test.mjs fails when the files and this drawing differ.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const solid = (d) => `<path d="${d}" fill="#000"/>`;
const line = (d, width) => `<path d="${d}" fill="none" stroke="#000" stroke-width="${width}" stroke-linejoin="round"/>`;

// The same outline as extension/presence.js draws on a page, 1.5 times as large. A stroke rounds its corners.
const POINTER = "M1.2 1.2v24.6l5.7-5.4 3.9 9.2 4.5-2-3.9-8.9h8.4z";
const filled = `<path d="${POINTER}" fill="#000" stroke="#000" stroke-width="2.4" stroke-linejoin="round"/>`;
const hollow = line(POINTER, 2.4);

// The tag hangs at the lower right. Its small corner is the one at the pointer.
const tag = (inset) => {
  const [left, top, right, bottom, small, round] = [19 + inset, 21.4 + inset, 38 - inset, 34 - inset, 1.6, 5.4 - inset];
  return `M${left + small} ${top}H${right - round}a${round} ${round} 0 0 1 ${round} ${round}V${bottom - round}a${round} ${round} 0 0 1-${round} ${round}`
    + `H${left + round}a${round} ${round} 0 0 1-${round}-${round}V${top + small}a${small} ${small} 0 0 1 ${small}-${small}z`;
};
const filledTag = solid(tag(0));
const hollowTag = line(tag(1.2), 2.4);

const bar = (x) => `M${x} 19.5h2.2a1.3 1.3 0 0 1 1.3 1.3v11.9a1.3 1.3 0 0 1-1.3 1.3h-2.2a1.3 1.3 0 0 1-1.3-1.3v-11.9a1.3 1.3 0 0 1 1.3-1.3z`;
const bars = solid(bar(24.7) + bar(34.5));
const mark = solid("M33.3 12.5h1.9a2.7 2.7 0 0 1 2.7 3l-1 9.2a2.2 2.2 0 0 1-2.2 2h-.9a2.2 2.2 0 0 1-2.2-2l-1-9.2a2.7 2.7 0 0 1 2.7-3zM31 30.75a3.25 3.25 0 1 0 6.5 0a3.25 3.25 0 1 0-6.5 0z");

const STATES = {
  resting: hollow + hollowTag,
  working: filled + filledTag,
  needs: filled + hollowTag,
  paused: hollow + bars,
  trouble: hollow + mark,
};

export const icons = Object.fromEntries(Object.entries(STATES).map(([state, shapes]) =>
  [state, `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="34" viewBox="0 0 38 34">${shapes}</svg>\n`]));

export const ICON_FOLDER = fileURLToPath(new URL("../extension/images/toolbar/", import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(ICON_FOLDER, { recursive: true });
  for (const [state, svg] of Object.entries(icons)) writeFileSync(`${ICON_FOLDER}${state}.svg`, svg);
  console.log(`${Object.keys(icons).length} pictures written to extension/images/toolbar/`);
}
