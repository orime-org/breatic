// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The sides the product guide names in a right-to-left interface (inner#2466).
 *
 * Arabic lays the interface out right to left, so what stands at the left on
 * an English screen stands at the right on an Arabic one, except on the
 * canvas, in media players and tracks, in the 3D view and in pictures, which
 * run left to right in every language. What hangs above a card on the canvas
 * (its name, size, draft badge and full-screen button) follows the interface.
 * The web package's logical classes, its `DirectionRegion`s and `ABOVE_CARD`
 * decide which is which.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { INTERFACE_LOCALES, directionOf } from "@breatic/shared";

import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { initGuideProvider } from "./guide-provider.js";

type Locale = (typeof INTERFACE_LOCALES)[number]["code"];

const LOCALES: readonly Locale[] = INTERFACE_LOCALES.map(({ code }) => code);
const LEFT_TO_RIGHT = LOCALES.filter((code) => directionOf(code) === "ltr");
const RIGHT_TO_LEFT = LOCALES.filter((code) => directionOf(code) === "rtl");

/** The whole guide in each language. */
const guides = new Map<Locale, string>();

beforeAll(() => {
  initGuideProvider();
  loadLocales();
  for (const locale of LOCALES) guides.set(locale, runWithLocale(locale, renderProductGuide));
});

/**
 * One section of the guide in a language.
 * @param locale - The language.
 * @param heading - The section's heading, without the hashes.
 * @returns The section's body.
 */
function section(locale: Locale, heading: string): string {
  const body = `\n${guides.get(locale) ?? ""}`.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
  if (body === undefined) throw new Error(`the guide has no section ${heading}`);
  return body;
}

/** What the guide says where the interface runs left to right, and what it says where it runs right to left. */
const MIRRORED: readonly (readonly [heading: string, ltr: string, rtl: string])[] = [
  ["The top bar", "Left to right: the brand mark", "Right to left: the brand mark"],
  ["The top bar", "On the right: the members' pictures", "On the left: the members' pictures"],
  ["The top bar", "with a blue dot stays on the right", "with a blue dot stays on the left"],
  ["Spaces", "A small spinning mark at the far left", "A small spinning mark at the far right"],
  ["Spaces", "a small X at its right end", "a small X at its left end"],
  ["Spaces", "Just right of the tabs a crosshair button", "Just left of the tabs a crosshair button"],
  ["Spaces", "To the right of the tabs, past a thin divider", "To the left of the tabs, past a thin divider"],
  ["Spaces", "in one row that starts at the left", "in one row that starts at the right"],
  ["Spaces", "shows three dots at its right end", "shows three dots at its left end"],
  ["The chat panel", "sits to the left of whichever space is open", "sits to the right of whichever space is open"],
  ["The chat panel", "at the far left of the tab bar", "at the far right of the tab bar"],
  ["The chat panel", "runs down the panel's left edge", "runs down the panel's right edge"],
  ["The chat panel", "At the top of the chat, left to right:", "At the top of the chat, right to left:"],
  ["The chat panel", "with an upward arrow at the right of the box", "with an upward arrow at the left of the box"],
  ["The chat panel", "a red square left of the send button", "a red square right of the send button"],
  ["The chat panel", "The plus sign at the bottom left of the box", "The plus sign at the bottom right of the box"],
  ["Making nodes", "a floating menu of icons runs along the left edge", "a floating menu of icons runs along the right edge"],
  ["Filling a node", "just outside its top-right corner, on the line its name is on", "just outside its top-left corner, on the line its name is on"],
  ["Filling a node", "just above its top-left corner", "just above its top-right corner"],
  ["Filling a node", "opposite corners) above its top-right corner", "opposite corners) above its top-left corner"],
  ["Filling a node", "A group's name sits at its top-left", "A group's name sits at its top-right"],
  ["Filling a node", "an X at the top right of the screen", "an X at the top left of the screen"],
  ["Node menus", "at the bottom left of the page's working area", "at the bottom right of the page's working area"],
  ["Node menus", "a list down the right with", "a list down the left with"],
  ["Notes", "Below a thin line the left menu has", "Below a thin line the right menu has"],
  ["Moving around the canvas", "At the bottom right of a canvas is a bar, left to right:", "At the bottom left of a canvas is a bar, right to left:"],
  ["Generating", "The panel closes with the X at its top-right", "The panel closes with the X at its top-left"],
  ["Generating", "Left of the X is", "Right of the X is"],
  ["Generating", "under the left menu, the toolbar at the bottom right", "under the right menu, the toolbar at the bottom left"],
  ["Generating", "at the right end of the panel's bottom row", "at the left end of the panel's bottom row"],
  ["Inside the generation panel", "above its top-right corner, on the line its name is on", "above its top-left corner, on the line its name is on"],
  ["Inside the generation panel", "The bottom row, left to right:", "The bottom row, right to left:"],
  ["Inside the generation panel", "an X at the far right that closes the panel", "an X at the far left that closes the panel"],
  ["Mini-tools", "a list opens to its right with every tool", "a list opens to its left with every tool"],
  ["Mini-tools", "opens a wider panel in two columns: on the left a", "opens a wider panel in two columns: on the right a"],
  ["Video mini-tools", "The column on the right holds the clip settings", "The column on the left holds the clip settings"],
  ["Recording sound", "the undo and redo buttons at the bottom right are greyed", "the undo and redo buttons at the bottom left are greyed"],
  ["Groups and undo", "the bar at the bottom right has both", "the bar at the bottom left has both"],
  ["Proposal cards", "clear of the left menu, the toolbar at the bottom right", "clear of the right menu, the toolbar at the bottom left"],
  ["Timeline spaces", "the panel on the right shows its kind's icon", "the panel on the left shows its kind's icon"],
  ["Timeline spaces", "pushed to the right end of the toolbar", "pushed to the left end of the toolbar"],
  ["Motion spaces", "open a panel on the right of the Space", "open a panel on the left of the Space"],
  ["3D spaces", "The floating left rail starts with", "The floating right rail starts with"],
  ["3D spaces", "The floating bar at the bottom right orders", "The floating bar at the bottom left orders"],
  ["3D appearance", "opens the properties panel on the right", "opens the properties panel on the left"],
  ["3D appearance", "the notice at the top left says", "the notice at the top right says"],
  ["Document spaces", "Selecting text shows a bar, left to right:", "Selecting text shows a bar, right to left:"],
  ["Document spaces", "opens a list on its right", "opens a list on its left"],
  ["Document spaces", "shows a handle of six dots at its left", "shows a handle of six dots at its right"],
  ["Document spaces", "a table icon left of its first row", "a table icon right of its first row"],
  ["Document spaces", "an empty cell goes with the page: the right", "an empty cell goes with the page: the left"],
  ["Document spaces", "an icon at the top left of the body", "an icon at the top right of the body"],
  ["Document comments", "in the column at the body's top right", "in the column at the body's top left"],
  ["Document columns", "in the gap left of its column", "in the gap right of its column"],
  ["Document snapshots", "in the column at the top right of the body", "in the column at the top left of the body"],
  ["Document opening files", "at the top of the column at the top right of the body", "at the top of the column at the top left of the body"],
  ["Document setting cards", "An X at the top right of the extract panel", "An X at the top left of the extract panel"],
];

/** What stands on the same side in every language, or names no side at all. */
const UNCHANGED: readonly (readonly [heading: string, phrase: string])[] = [
  // The canvas: coordinates, connection dots, and what stands beside or on a node.
  ["Making nodes", "Right-click an empty spot on the canvas"],
  ["Making nodes", "a step down and to the right while another node already starts at that spot"],
  ["Making nodes", "Drag from the dot on a node's right edge"],
  ["Making nodes", "creates that node to the right"],
  ["Node menus", "slightly below and to the right"],
  ["Node menus", "a small padlock at its top-right corner"],
  ["Generating", "just past the node's right edge"],
  ["Connections", "a small dot on their left and right edges"],
  ["Connections", "Drag from a node's right dot to another node's left dot"],
  ["Mini-tools", "as they lie on the canvas, left to right"],
  ["Mini-tools", "in new nodes to the right of the source"],
  ["Node menus", "node connected to the video, to its right, holding that frame"],
  ["Groups and undo", "(rows from the top, left to right) from the selection's top-left corner"],
  ["Proposal cards", "at the first spot to its right"],
  // Pictures, players, tracks and the 3D view.
  ["Mini-tools", "moves the sound left or right"],
  ["Mini-tools", "moves its right or bottom edge"],
  ["Mini-tools", "the subject's own right, back, the subject's own left"],
  ["Video mini-tools", "the chip at the top left of the video"],
  ["Timeline spaces", "at the left control playback"],
  ["Timeline spaces", "(its left edge stops at frame 0)"],
  ["Timeline spaces", "is noted at the top right of the preview"],
  ["3D spaces", "above and in front of the centre of your view, to the left"],
  // Mouse buttons and arrow keys.
  ["Node menus", "The left and right arrow keys move the playhead"],
  ["Mini-tools", "drag with the left button to draw"],
  ["3D spaces", "a left drag turns it around a point ahead of it without rolling it, a right drag"],
  // "Left" as in remaining, and "right" as in directly.
  ["The top bar", "shows how long is left"],
  ["Spaces", "finds a Canvas or Document as it was left"],
  ["Making nodes", "the others are simply left out"],
  ["Document spaces", "Backspace right after a Markdown change undoes it"],
];

describe("the sides the guide names", () => {
  it.each(MIRRORED)("%s: \"%s\" in every left-to-right language", (heading, ltr, rtl) => {
    for (const locale of LEFT_TO_RIGHT) {
      const text = section(locale, heading);
      expect(text, locale).toContain(ltr);
      expect(text, locale).not.toContain(rtl);
    }
  });

  it.each(MIRRORED)("%s: \"%s\" becomes \"%s\" right to left", (heading, ltr, rtl) => {
    for (const locale of RIGHT_TO_LEFT) {
      const text = section(locale, heading);
      expect(text, locale).toContain(rtl);
      expect(text, locale).not.toContain(ltr);
    }
  });

  it.each(UNCHANGED)("%s: \"%s\" in every language", (heading, phrase) => {
    for (const locale of LOCALES) expect(section(locale, heading), locale).toContain(phrase);
  });

  it("includes a right-to-left language, without which the mirrored rows check nothing", () => {
    expect(RIGHT_TO_LEFT).toContain("ar");
  });
});

describe("how many interface languages the guide counts", () => {
  const count = String(INTERFACE_LOCALES.length);

  it("says what the globe in the top bar lists", () => {
    for (const locale of LOCALES) expect(section(locale, "The top bar"), locale).toMatch(new RegExp(`\\ba globe [^;]*\\b${count}\\b[^;]*\\blanguages\\b`));
  });

  it("says what the document's Translate row lists", () => {
    for (const locale of LOCALES) expect(section(locale, "Document spaces"), locale).toMatch(new RegExp(`opens a list on its (?:left|right)\\b[^.;]*\\b${count}\\b[^.;]*\\blanguages\\b`));
  });

  it("no longer counts five", () => {
    for (const locale of LOCALES) expect(guides.get(locale), locale).not.toMatch(/\bfive (?:interface )?languages\b/);
  });
});
