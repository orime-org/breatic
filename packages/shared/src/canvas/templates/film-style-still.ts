// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { GenerationTemplate } from "@shared/canvas/generation-templates.js";

/** One widescreen picture made from the user's words in a classic style the user picks (inner#1817; text to image only, inner#2274). */
export const FILM_STYLE_STILL: GenerationTemplate = {
  id: "film-style-still",
  anchor: "result",
  styles: "film-styles",
  nodes: [
    { key: "result", role: "generate", type: "image", mode: "t2i", model: "gpt-image-2.5-sunburst-text-to-image", params: { aspect_ratio: "16:9" }, styleWords: "still" },
  ],
  edges: [],
  inputs: [],
  steps: [],
  agentNote:
    "one widescreen picture made from words alone, drawn in one classic style picked from the film styles (a medium and technique, such as woodcut, impasto oil or silent-film black and white): the subject and scene the prompt describes, drawn in that style; it takes no picture of the user's; read the template with a style to get that style's words",
  goal: "film-styles",
  triggers: {
    asks: ["a picture in a woodcut, oil painting or print style", "a classic art style for my scene"],
    offerWhen: ["the user wants a picture to look artistic and has not said which style"],
  },
};
