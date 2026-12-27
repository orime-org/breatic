// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Inworld Realtime TTS-2's delivery mode on WaveSpeed (inner#2496): the vendor's own words, balanced when none is picked. */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

describe("Inworld Realtime TTS-2 delivery", () => {
  it.each(["STABLE", "BALANCED", "CREATIVE"])("sends %s as it is", (delivery_mode) => {
    expect(bodyOf("realtime-tts-2", { delivery_mode }, "hello")).toMatchObject({ text: "hello", delivery_mode });
  });

  it("sends the balanced mode when none is picked", () => {
    expect(bodyOf("realtime-tts-2", {}, "hello")).toMatchObject({ delivery_mode: "BALANCED" });
  });
});
