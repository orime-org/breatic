// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cloneKeyOf, mentionsWritten, stepRuns, stepSource } from "../estimate.js";

const params = { refs: ["https://a/1.png", "https://a/2.png"], song: "https://a/song.mp3", empty: "", none: [], off: false };

describe("whether an extra step makes its call and the source it reads", () => {
  it("runs a step that serves no param or whose param asks for it, and none whose param carries nothing or is switched off", () => {
    expect(stepRuns({}, params)).toBe(true);
    expect(stepRuns({ for_param: "song" }, params)).toBe(true);
    expect(stepRuns({ for_param: "refs" }, params)).toBe(true);
    expect(stepRuns({ for_param: "empty" }, params)).toBe(false);
    expect(stepRuns({ for_param: "none" }, params)).toBe(false);
    expect(stepRuns({ for_param: "off" }, params)).toBe(false);
    expect(stepRuns({ for_param: "missing" }, params)).toBe(false);
  });

  it("reads the param's url, and nothing that is not a url", () => {
    expect(stepSource(params, "song")).toBe("https://a/song.mp3");
    expect(stepSource(params, "refs")).toBeUndefined();
    expect(stepSource(params, "empty")).toBeUndefined();
    expect(stepSource(params, undefined)).toBeUndefined();
  });
});

describe("the source a clone is keyed by", () => {
  it("is the url the same call reads, for every kind and value shape", () => {
    const urls = ["https://a/1.png", "https://a/2.png", "https://a/3.png"];
    const sourceKeys = Object.fromEntries(urls.map((u, i) => [u, `sha${i}`]));
    const value = fc.oneof(fc.constantFrom(...urls), fc.array(fc.constantFrom(...urls), { maxLength: 3 }), fc.constant(""), fc.constant(undefined));
    fc.assert(
      fc.property(fc.constantFrom("voice", "vocal"), value, (kind, v) => {
        const params = { src: v };
        const url = stepSource(params, "src");
        const key = cloneKeyOf(kind, "src", params, sourceKeys);
        expect(key?.sourceKey).toBe(url === undefined ? undefined : sourceKeys[url]);
      }),
    );
  });
});

describe("the references a prompt names", () => {
  it("are written the upstream's way, counting from 1 or from 0, past the ninth", () => {
    expect(mentionsWritten({ images: "<IMG_{i}>", videos: "@video{n}" }, "{{ref:images:10}} and {{ref:videos:12}}")).toBe("<IMG_9> and @video12");
  });

  it("stay as they are where the upstream has no template for the param, or none at all", () => {
    expect(mentionsWritten({ images: "<IMG_{i}>" }, "{{ref:audios:1}}")).toBe("{{ref:audios:1}}");
    expect(mentionsWritten(undefined, "{{ref:audios:1}}")).toBe("{{ref:audios:1}}");
  });
});
