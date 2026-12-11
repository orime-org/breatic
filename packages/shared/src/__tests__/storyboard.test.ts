// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Multi-shot inside the video modes (inner#2192): which models take shots in
 * which mode, how many, which Shots choice a node is on, and the prompt a run sends.
 */

import { describe, it, expect } from "vitest";
import { paramsForMode } from "@shared/param-modes.js";
import {
  effectiveShots,
  MULTI_SHOT_MAX_SHOTS,
  storyboardPrompt,
  storyboardSpec,
} from "@shared/storyboard.js";
import type { ParamDescriptor } from "@shared/types/model-catalog.js";

const seedance: Record<string, ParamDescriptor> = {
  duration: { description: "", default: 5, min: 4, max: 30, fill: "panel" },
  shots: {
    description: "",
    default: null,
    type: "items",
    modes: ["t2v", "ref"],
    fill: "storyboard",
    into_prompt: "Shot {n} [{start}-{end}s]: {prompt}",
    fields: { prompt: { type: "text" }, duration: { values: [1, 2, 3, 4, 5, 6] } },
  },
};
const other: Record<string, ParamDescriptor> = {
  duration: { description: "", default: 5, values: [5, 10], fill: "panel" },
};

describe("what a model says about its storyboard", () => {
  it("gives its shots param, seconds, shot limit and prompt template in the mode it takes shots in", () => {
    expect(storyboardSpec(seedance, "t2v")).toEqual({
      shotsParam: "shots",
      secondsField: "duration",
      totalParam: "duration",
      maxShots: 6,
      intoPrompt: "Shot {n} [{start}-{end}s]: {prompt}",
    });
  });

  it("gives nothing for a model with no shots param", () => {
    expect(storyboardSpec(other, "t2v")).toBeUndefined();
  });

  it("gives nothing for a shots list with no template to write it into the prompt", () => {
    const bare = { ...seedance, shots: { ...seedance.shots!, into_prompt: undefined } };
    expect(storyboardSpec(bare, "t2v")).toBeUndefined();
  });

  it("caps a model that declares no shot limit at the mode's six shots", () => {
    expect(MULTI_SHOT_MAX_SHOTS).toBe(6);
    expect(storyboardSpec(seedance, "t2v")?.maxShots).toBe(6);
  });

  it("keeps a model's own limit when it is below the mode's", () => {
    const tight = { ...seedance, shots: { ...seedance.shots!, max_items: 4 } };
    expect(storyboardSpec(tight, "t2v")?.maxShots).toBe(4);
  });
});

describe("what a multi-shot run sends", () => {
  it("writes the shots into one prompt with their running seconds", () => {
    const shots = [
      { prompt: "a paper boat", duration: 2 },
      { prompt: "the pond at dusk", duration: 3 },
    ];
    expect(storyboardPrompt(storyboardSpec(seedance, "t2v")!, shots)).toBe("Shot 1 [0-2s]: a paper boat\nShot 2 [2-5s]: the pond at dusk");
  });
});

describe("a model whose first shot is written apart (MiniMax H3)", () => {
  const minimax: Record<string, ParamDescriptor> = {
    ...seedance,
    shots: { ...seedance.shots!, first_into_prompt: "[Shot 1] {prompt}", into_prompt: "[Shot {n}] At {at}, {prompt}" },
  };

  it("carries the first shot's template in its spec", () => {
    expect(storyboardSpec(minimax, "t2v")?.firstIntoPrompt).toBe("[Shot 1] {prompt}");
    expect(storyboardSpec(seedance, "t2v")?.firstIntoPrompt).toBeUndefined();
  });

  it("writes the first shot with no time and each later one at its cut, as minutes:seconds.milliseconds", () => {
    const shots = [
      { prompt: "a paper boat", duration: 3 },
      { prompt: "the pond at dusk", duration: 62 },
      { prompt: "a heron lands", duration: 2 },
    ];
    expect(storyboardPrompt(storyboardSpec(minimax, "t2v")!, shots)).toBe(
      "[Shot 1] a paper boat\n[Shot 2] At 00:03.000, the pond at dusk\n[Shot 3] At 01:05.000, a heron lands",
    );
  });
});

describe("the words a shot carries into the prompt", () => {
  it("are written as typed, whatever dollar signs they hold", () => {
    const spec = storyboardSpec(seedance, "t2v")!;
    const sent = storyboardPrompt(spec, [
      { prompt: "a sign reads $$9.99", duration: 2 },
      { prompt: "price tag $& and $` and $'", duration: 3 },
    ]);
    expect(sent).toBe("Shot 1 [0-2s]: a sign reads $$9.99\nShot 2 [2-5s]: price tag $& and $` and $'");
  });
});

describe("the params a run keeps for its mode", () => {
  it("drops a param whose modes leave out the current mode", () => {
    const stored = { duration: 5, shots: null };
    expect(paramsForMode(stored, seedance, "i2v")).toEqual({ duration: 5 });
  });

  it("keeps a param declared for the current mode and one that names no modes", () => {
    const stored = { duration: 5, shots: null };
    expect(paramsForMode(stored, seedance, "t2v")).toEqual({ duration: 5, shots: null });
  });

  it("keeps a stored value the model no longer declares untouched", () => {
    expect(paramsForMode({ seed: 7 }, seedance, "t2v")).toEqual({ seed: 7 });
  });
});

describe("which modes a model takes shots in", () => {
  it("gives a spec in each mode its shots param names, and none elsewhere", () => {
    expect(storyboardSpec(seedance, "t2v")).toBeDefined();
    expect(storyboardSpec(seedance, "ref")).toBeDefined();
    expect(storyboardSpec(seedance, "i2v")).toBeUndefined();
  });
});

describe("the Shots choice a node is on", () => {
  const spec = storyboardSpec(seedance, "t2v");

  it("is single shot where the model takes no shots, whatever the node holds", () => {
    expect(effectiveShots(undefined, true)).toBe("single");
  });

  it("is multi-shot when the node has it on", () => {
    expect(effectiveShots(spec, true)).toBe("multi");
  });

  it("is single shot otherwise", () => {
    expect(effectiveShots(spec, undefined)).toBe("single");
    expect(effectiveShots(spec, false)).toBe("single");
  });
});
