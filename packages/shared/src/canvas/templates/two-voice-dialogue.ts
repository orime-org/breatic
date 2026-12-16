// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { GenerationTemplate } from "@shared/canvas/generation-templates.js";

/** Two named people talking, rendered in one pass. */
export const TWO_VOICE_DIALOGUE: GenerationTemplate = {
  id: "two-voice-dialogue",
  anchor: "result",
  nodes: [
    {
      key: "result",
      role: "generate",
      type: "audio",
      mode: "tts",
      model: "gemini-3.8-flash-text-to-speech",
      params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] },
      lines: [{ speaker: 1 }, { speaker: 2 }, { speaker: 1 }],
    },
  ],
  edges: [],
  inputs: [],
  steps: [],
  agentNote:
    "a dialogue between two named speakers, named on the node in the user's language, rendered in one pass with a voice each; the script is sent as lines, one per turn, each naming its speaker by number and holding only the words said",
  goal: "sound",
  triggers: {
    asks: ["a dialogue between two people as audio", "two voices talking"],
    offerWhen: ["the user's script has two speakers"],
  },
};
