// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 (execution design §12.6 product guide row, §12.2 §10.8 row, §12.3; frames-split §7.19): the guide describes
 * remove background, erase and expand again. Erase states its range, selection, tracking and the box that follows the
 * object; expand its fixed source and limits; neither takes a transparent source; remove background keeps its transparent
 * source. A failed run is one task-row reason with Clear only, never a list by step or by window, and a failed tracking
 * is retried with the task row's own Retry. The payer-key estimate paragraph shows the video tool footer and the tracking
 * estimate quoting the Processing sentences, and the rebind paragraph covers erase's range and anchor.
 */
import { describe, expect, it, beforeAll } from "vitest";
import { loadLocales, runWithLocale } from "@breatic/core";
import { t } from "@breatic/shared";

import { renderProductGuide } from "@domain/agent/tools/product-guide.js";
import { NOT_QUOTED, REASONS } from "./product-guide-coverage.js";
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

/**
 * The guide line (one paragraph) holding a quoted message.
 * @param key - The message id.
 * @returns The line, empty when no line quotes it.
 */
function lineQuoting(key: string): string {
  const quoted = quote(key);
  return guide.split("\n").find((line) => line.includes(quoted)) ?? "";
}

describe("erase in the guide (§12.6)", () => {
  it("has its own paragraph", () => {
    expect(toolParagraph("canvas.miniTool.video.erase.label")).not.toBe("");
  });

  it("names the range inputs, the two selection modes and the tracking controls", () => {
    const paragraph = toolParagraph("canvas.miniTool.video.erase.label");
    for (const key of [
      "canvas.miniTool.videoUI.rangeStart",
      "canvas.miniTool.videoUI.rangeEnd",
      "canvas.miniTool.videoUI.rectangle",
      "canvas.miniTool.videoUI.point",
      "canvas.miniTool.videoUI.trackObject",
      "canvas.miniTool.videoUI.tracked",
      "canvas.miniTool.videoUI.trackingReview",
      "canvas.miniTool.videoUI.trackingStale",
    ]) expect(paragraph, key).toContain(quote(key));
  });

  it("says the tracked box follows the object, not that a mask overlay shows", () => {
    const paragraph = toolParagraph("canvas.miniTool.video.erase.label");
    expect(paragraph).toMatch(/follows the object/);
    expect(paragraph).not.toMatch(/mask overlay/i);
  });

  it("says the marked frame must lie inside the range before Track selection and Run work", () => {
    expect(toolParagraph("canvas.miniTool.video.erase.label")).toMatch(/the frame the selection was marked on must lie inside the range/);
  });

  it("says a failed tracking shows its task row's reason and retries with the task row's Retry", () => {
    const paragraph = toolParagraph("canvas.miniTool.video.erase.label");
    expect(paragraph).toMatch(/task row/);
    expect(paragraph).toContain(quote("canvas.task.action.retry"));
    expect(t("canvas.task.action.retry")).toBe("Retry");
    expect(paragraph).not.toMatch(/Retry tracking/);
  });

  it("says a failed run shows one reason on the task row with Clear only, never by step or by window", () => {
    const paragraph = toolParagraph("canvas.miniTool.video.erase.label");
    expect(paragraph).toContain(quote("canvas.task.action.clear"));
    expect(paragraph).not.toMatch(/by step or by window/);
    expect(paragraph).not.toMatch(/Retry failed items/);
  });
});

describe("expand and transparency in the guide (§12.6)", () => {
  it("says video expansion keeps the source fixed and moves the frame", () => {
    expect(section("Video mini-tools")).toMatch(/Video expansion uses the frame around the fixed source/);
  });

  it("says neither erase nor expansion takes a video with transparency", () => {
    expect(section("Video mini-tools")).toMatch(/Neither erase nor expansion works on a video with transparency/);
  });

  it("never lists an expansion's failures by window", () => {
    expect(section("Video mini-tools")).not.toMatch(/by window/);
  });
});

describe("remove background in the guide (§12.6)", () => {
  it("keeps the transparent source and opens a ready result on a checkerboard", () => {
    const tools = section("Video mini-tools");
    expect(tools).toMatch(/Removing a video's background keeps the transparent source available for download and downstream tools/);
    expect(tools).toContain(quote("canvas.miniTool.videoUI.preserveAudio"));
    expect(tools).toContain(quote("canvas.miniTool.videoUI.resultsReady"));
    expect(tools).toMatch(/checkerboard/);
  });

  it("names the three tools in the Mini-tools list", () => {
    const tools = section("Mini-tools");
    for (const key of ["canvas.miniTool.video.remove-bg.label", "canvas.miniTool.video.erase.label", "canvas.miniTool.video.expand.label"]) {
      expect(tools, key).toContain(t(key));
    }
  });

  it("leaves remove background out of the task rows that offer Retry", () => {
    // "Mark read" is also the bell's button; the task row's line is the one that says what a failed row offers.
    const row = guide.split("\n").find((line) => line.includes(quote("canvas.task.action.finish")) && line.includes("a failed one says why")) ?? "";
    expect(row).not.toBe("");
    const retrySentence = row.split("a failed one says why")[1]?.split(";")[0] ?? "";
    expect(retrySentence).not.toContain(t("canvas.miniTool.video.remove-bg.label"));
    // The catalog's Clear reads "Mark read"; the row quotes it as the screen shows it.
    expect(row).toMatch(new RegExp(`a video tool's failed row .* offers only ${quote("canvas.task.action.clear")}`));
  });
});

describe("the payer-key estimate on the video tools (§12.6)", () => {
  it("has the Processing sentences in the catalog, apart from the plain key ones", () => {
    expect(t("canvas.generatePanel.usesOwnKeyProcessing")).not.toBe(t("canvas.generatePanel.usesOwnKey"));
    expect(t("canvas.generatePanel.usesStudioKeyProcessing")).not.toBe(t("canvas.generatePanel.usesStudioKey"));
  });

  it("quotes both Processing sentences in the key estimate paragraph", () => {
    const own = lineQuoting("canvas.generatePanel.usesOwnKeyProcessing");
    expect(own).not.toBe("");
    expect(own).toContain(quote("canvas.generatePanel.usesStudioKeyProcessing"));
    expect(own).toContain(quote("canvas.generatePanel.ownKeyLabel"));
    expect(own).toContain(quote("canvas.generatePanel.studioKeyLabel"));
  });

  it("describes the video tool footer and the tracking estimate as key name, plus, star and container credits", () => {
    const paragraph = lineQuoting("canvas.generatePanel.usesOwnKeyProcessing");
    expect(paragraph).toMatch(/video tool/i);
    expect(paragraph).toContain(quote("canvas.miniTool.videoUI.trackObject"));
    expect(paragraph).toMatch(/plus/);
    expect(paragraph).toMatch(/star/);
  });
});

describe("rebinding erase settings to an updated video (§12.6, §12.8 canvas design rows 96-97)", () => {
  it("extends the Apply to this video paragraph to erase's range and marked frame", () => {
    const paragraph = lineQuoting("canvas.miniTool.videoUI.applyToVideo");
    expect(paragraph).toContain(quote("canvas.miniTool.video.erase.label"));
    expect(paragraph).toContain(quote("canvas.miniTool.videoUI.settingsOutOfRange"));
    expect(paragraph).toMatch(/marked on/);
    expect(paragraph).toMatch(/red/);
  });

  it("says Track selection cannot be used either until it is pressed", () => {
    const paragraph = lineQuoting("canvas.miniTool.videoUI.applyToVideo");
    const until = paragraph.split("until it is pressed")[1]?.split(". ")[0] ?? "";
    expect(until).toContain(quote("canvas.miniTool.videoUI.trackObject"));
  });
});

describe("the coverage table for these tools (§12.2)", () => {
  it("keeps no next-step, per-step, per-window or tracking-failure entries", () => {
    const dropped = Object.keys(NOT_QUOTED).filter((id) =>
      /^canvas\.miniTool\.videoUI\.(.*Next|stepFail\..*|windowNumber|failOutputMismatch|retryFailedItems|retryTracking|trackingFailure\..*)$/.test(id));
    expect(dropped).toEqual([]);
  });

  it("leaves the five new task-row reasons out as saying what happened", () => {
    for (const code of ["erase_rejected", "erase_mismatch", "expand_rejected", "tracking_empty", "tracking_rejected"]) {
      expect(NOT_QUOTED[`canvas.task.failure.${code}`], code).toEqual({ excluded: REASONS.SAYS_WHAT_HAPPENED });
    }
  });
});
