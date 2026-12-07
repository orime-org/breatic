// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The image markup tool is retired by media node annotations (inner#2222 design §6): no node
 * offers it any more, while the records it left (task rows, activity, node history) still find
 * its name in the registry.
 */

import { describe, expect, it } from "vitest";

import { MINI_TOOLS } from "@shared/mini-tools/tools.js";
import { miniToolById, miniToolsFor, servedMiniToolsFor } from "@shared/mini-tools/derive.js";

describe("a retired mini tool", () => {
  it("is still found by id, with its name", () => {
    const mark = miniToolById("image.mark");
    expect(mark?.retired).toBe(true);
    expect(mark?.labelKey).toBe("canvas.miniTool.image.mark.label");
  });

  it("is offered by no node", () => {
    expect(miniToolsFor("image").map((tool) => tool.id)).not.toContain("image.mark");
    expect(servedMiniToolsFor("image", undefined).map((tool) => tool.id)).not.toContain("image.mark");
  });

  it("is the only retired tool, and every other image tool is still offered", () => {
    expect(MINI_TOOLS.filter((tool) => tool.retired === true).map((tool) => tool.id)).toEqual(["image.mark"]);
    const offered = new Set(miniToolsFor("image").map((tool) => tool.id));
    for (const tool of MINI_TOOLS) if (tool.source === "image" && tool.retired !== true) expect(offered.has(tool.id)).toBe(true);
  });
});
