// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.4, §13.5, §13.6, §13.8 product guide row; restore DD domain rows product-guide.ts lip-sync
 * paragraph and transitions paragraph, product-guide.test PG01–PG04; frames-split §7.19): the guide describes lip-sync and
 * transitions again, through `/product-guide-sync`.
 *
 * Lip-sync keeps the old paragraph's operating sentences (dialogue rows, person dropdown, identify again, outlines on the
 * node, audio slot, start time, the five length modes on the bottom row, the range toasts and the caps), with
 * three changes: a failed run is one sentence on its output node's task row, which
 * may name the person, with Clear only, and is run again from the panel, never one line per person or a retry of the failed
 * people; a failed identification shows its task row's reason with that row's Retry, not the identify button offering a
 * retry. inner#2403: the run uses one model, so the guide offers no model choice.
 *
 * Transitions keeps what still holds (two clips, swap, at most half the shorter clip, only Cut when too short, a shorter
 * picked video turns it into Cut, one new video node from the timeline) and quotes none of the removed timeline controls.
 * Its failure is one task-row reason with no retry (§13.6 last row). The trimming and playback words follow the Timeline
 * tracks (§13.5 preview row); only "drag either end of a clip" is pinned here, the play buttons' words are left to the new controls.
 */
import { describe, expect, it, beforeAll } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { t } from "@breatic/shared";

import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { initGuideProvider } from "./guide-provider.js";

let guide = "";

beforeAll(() => {
  initGuideProvider();
  loadLocales();
  guide = runWithLocale("en", renderProductGuide);
});

/**
 * A message as the guide quotes it, after checking the catalog has it (a missing key would quote its own id).
 * @param key - The message id.
 * @returns The English message between double quotes.
 */
function quote(key: string): string {
  const message = t(key);
  expect(message, key).not.toBe(key);
  return `"${message}"`;
}

/**
 * One section of the guide, as the model reads it.
 * @param heading - The section's heading, without the hashes.
 * @returns The section's body.
 */
function section(heading: string): string {
  return guide.split(`## ${heading}`)[1]?.split("\n## ")[0] ?? "";
}

/**
 * The guide's paragraph about one video tool: from that tool's `In "<label>",` opening to the end of its line.
 * @param labelKey - The tool's label key.
 * @returns The paragraph, empty when the guide has none.
 */
function toolParagraph(labelKey: string): string {
  const at = guide.indexOf(`In ${quote(labelKey)},`);
  if (at < 0) return "";
  const rest = guide.slice(at);
  const end = rest.indexOf("\n");
  return end < 0 ? rest : rest.slice(0, end);
}

const LIP_SYNC = "canvas.miniTool.video.lip-sync.label";
const TRANSITIONS = "canvas.miniTool.video.transitions.label";

describe("lip-sync in the guide (§13.4, §13.6)", () => {
  it("has its own paragraph, and the Mini-tools list names the tool", () => {
    expect(toolParagraph(LIP_SYNC)).not.toBe("");
    expect(section("Mini-tools")).toContain(t(LIP_SYNC));
  });

  it("names the dialogue rows, the person dropdown, the audio slot, the start time and identifying people again", () => {
    const paragraph = toolParagraph(LIP_SYNC);
    for (const key of [
      "canvas.miniTool.videoUI.dialoguePairs",
      "canvas.miniTool.videoUI.targetPerson",
      "canvas.miniTool.videoUI.dialogueAudio",
      "canvas.miniTool.videoUI.dialogueStartTime",
      "canvas.miniTool.videoUI.choosePerson",
      "canvas.miniTool.videoUI.chooseDialogueAudio",
      "canvas.miniTool.videoUI.redetectPeople",
      "canvas.miniTool.videoUI.addDialogue",
    ]) expect(paragraph, key).toContain(quote(key));
  });

  it("PG03 says the bottom row picks the five length modes and no model, and states the run's people and dialogue caps", () => {
    const paragraph = toolParagraph(LIP_SYNC);
    expect(paragraph).not.toMatch(/lip-sync model|or the model|another model/);
    for (const mode of ["Cut off", "Silence", "Loop", "Bounce", "Remap"]) expect(paragraph, mode).toContain(mode);
    expect(paragraph).toMatch(/A run takes up to \d+ people and \d+ dialogue rows/);
  });

  it("says Run waits, with a toast giving the range, while the result or the used part of the video is out of range", () => {
    const paragraph = toolParagraph(LIP_SYNC);
    expect(paragraph).toMatch(/with a toast giving the range, while the result is outside the model's duration range/);
    expect(paragraph).toMatch(/the used part of the video is outside what person tracking takes/);
  });

  it("says identified people are outlined on the video node and pressing one fills the row being edited", () => {
    expect(toolParagraph(LIP_SYNC)).toMatch(/each is outlined on the video node with its number/);
  });

  it("PG04 says a failed run shows one reason on its output node's task row, which can name the person, with Clear only", () => {
    const paragraph = toolParagraph(LIP_SYNC);
    expect(paragraph).toMatch(/task row/);
    expect(paragraph).toMatch(/Person N|names the person|which person/);
    expect(paragraph).toContain(quote("canvas.task.action.clear"));
    expect(paragraph).not.toMatch(/one line per person/);
    expect(paragraph).not.toMatch(/reruns only the failed people/);
    expect(paragraph).not.toMatch(/retry is offered only when/);
  });

  it("says a failed identification shows its reason on the task row with that row's Retry, not on the identify button", () => {
    const paragraph = toolParagraph(LIP_SYNC);
    expect(paragraph).toContain(quote("canvas.task.action.retry"));
    expect(paragraph).not.toMatch(/the same button offers to retry it/);
  });
});

describe("transitions in the guide (§13.5, §13.6)", () => {
  it("has its own paragraph, and the Mini-tools list names the tool", () => {
    expect(toolParagraph(TRANSITIONS)).not.toBe("");
    expect(section("Mini-tools")).toContain(t(TRANSITIONS));
  });

  it("PG01 quotes none of the removed timeline controls", () => {
    const paragraph = toolParagraph(TRANSITIONS);
    expect(paragraph).not.toBe("");
    for (const key of ["addToTimeline", "duplicateClip", "removeClip", "timelineAssets", "earlier", "later"]) {
      expect(paragraph, key).not.toContain(`"canvas.miniTool.videoUI.${key}"`);
      const message = t(`canvas.miniTool.videoUI.${key}`);
      if (message !== `canvas.miniTool.videoUI.${key}`) expect(paragraph, key).not.toContain(`"${message}"`);
    }
  });

  it("PG02 says the timeline holds two clips the user can swap, and a transition lasts at most half the shorter clip", () => {
    const paragraph = toolParagraph(TRANSITIONS);
    expect(paragraph).toMatch(/two clips/);
    expect(paragraph).toContain(quote("canvas.miniTool.videoUI.swapClips"));
    expect(paragraph).toContain(`any type but ${quote("canvas.miniTool.videoUI.transitionCut")} lasts at most half the shorter clip`);
    expect(paragraph).toContain(`clips too short for one leave only ${quote("canvas.miniTool.videoUI.transitionCut")}`);
  });

  it("names the four transition types and the duration", () => {
    const paragraph = toolParagraph(TRANSITIONS);
    for (const key of [
      "canvas.miniTool.videoUI.transition",
      "canvas.miniTool.videoUI.transitionCut",
      "canvas.miniTool.videoUI.transitionFade",
      "canvas.miniTool.videoUI.transitionWipeLeft",
      "canvas.miniTool.videoUI.transitionWipeRight",
      "canvas.miniTool.videoUI.transitionDuration",
    ]) expect(paragraph, key).toContain(quote(key));
  });

  it("says each clip is trimmed by dragging either end on its track", () => {
    expect(toolParagraph(TRANSITIONS)).toMatch(/drag either end of a clip on (its|the) track/);
  });

  it("says a shorter picked video turns the transition into the cut type, and the export makes one new video node", () => {
    const paragraph = toolParagraph(TRANSITIONS);
    expect(paragraph).toContain(`shorter video turns the transition into ${quote("canvas.miniTool.videoUI.transitionCut")}`);
    expect(paragraph).toContain(quote("canvas.miniTool.videoUI.export"));
    expect(paragraph).toMatch(/makes one new video node from the timeline/);
  });

  it("offers no retry for a failed transition", () => {
    const paragraph = toolParagraph(TRANSITIONS);
    expect(paragraph).not.toBe("");
    expect(paragraph).not.toMatch(/Retry failed/);
    expect(paragraph).not.toContain(quote("canvas.task.action.retry"));
  });
});

describe("the task rows that offer Retry (§13.6; frames-split §7.19)", () => {
  it("leaves lip-sync and transitions out of them: their failed rows offer only Clear", () => {
    const row = guide.split("\n").find((line) => line.includes(quote("canvas.task.action.finish")) && line.includes("a failed one says why")) ?? "";
    expect(row).not.toBe("");
    const retrySentence = row.split("a failed one says why")[1]?.split(";")[0] ?? "";
    expect(retrySentence).not.toContain(quote(LIP_SYNC));
    expect(retrySentence).not.toContain(quote(TRANSITIONS));
  });
});
