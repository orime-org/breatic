// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeAll, describe, expect, it } from "vitest";
import { getMiniToolsConfig } from "@breatic/core";
import { createProvider } from "@breatic/provider";
import { initProvider, readProviderConfig } from "@domain/index.js";
import { retakeLimits } from "@domain/mini-tool/retake-admission.js";

beforeAll(() => { initProvider(createProvider({ config: readProviderConfig(), keyOf: () => undefined, llmMaxRetries: 0, cleanText: (text: string) => text })); });

// inner#2262 design §6: the seconds come from the model's own catalog `duration`, so nothing states them twice.
describe("retakeLimits", () => {
  it("RL01 reads the shipped model's clip seconds from its catalog and the still's shape from the tool's configuration", () => {
    expect(retakeLimits(getMiniToolsConfig().executions["video.retake"]!.model)).toEqual({ minSeconds: 4, maxSeconds: 30, defaultSeconds: 5, minAspect: 0.4, maxAspect: 2.5 });
  });

  it("RL02 offers nothing for a model the catalog does not have or that states no clip seconds", () => {
    expect(retakeLimits({ name: "no-such-model", min_aspect: 0.4, max_aspect: 2.5 })).toBeNull();
    expect(retakeLimits({ name: "bria-video-eraser-mask", min_aspect: 0.4, max_aspect: 2.5 })).toBeNull();
  });
});
