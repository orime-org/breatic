// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Chatterbox speech to speech on WaveSpeed (inner#2478): the recording to change goes out as WaveSpeed's `audio` and
 * the voice sample as its `reference_audio`. Its price is in `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const RECORDING = "https://cdn.example/audio/line.mp3";
const VOICE = "https://cdn.example/audio/voice.mp3";

describe("Chatterbox speech to speech bodies", () => {
  it("sends the recording as audio and the voice sample as reference_audio", () => {
    expect(bodyOf("chatterbox-speech-to-speech", { source_audio: RECORDING, audio: VOICE }, "")).toEqual({ audio: RECORDING, reference_audio: VOICE });
  });

  it("sends the recording alone without a sample, for the model's own voice", () => {
    expect(bodyOf("chatterbox-speech-to-speech", { source_audio: RECORDING }, "")).toEqual({ audio: RECORDING });
  });
});
