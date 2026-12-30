// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How each pool writes its chips into the prompt, read off the real config
 * (#2156, design §13.2). The spellings come from each vendor's own prompt
 * guide where it publishes one; a pool left out of this table would send a
 * chip as nothing, which the model then cannot point at.
 */

import { initCore } from "@breatic/core";
import { describe, it, expect, beforeAll } from "vitest";

import { getFullModelConfig } from "../model-catalog.js";

beforeAll(() => {
  initCore(process.env);
});

/** Bucket, model, pool param, and the mention the design table fixes. */
const MENTIONS: ReadonlyArray<readonly [string, string, string, string]> = [
  ["video", "seedance-2.5-text-to-video", "images", "@image{n}"],
  ["video", "seedance-2.5-text-to-video", "videos", "@video{n}"],
  ["video", "seedance-2.5-text-to-video", "audios", "@audio{n}"],
  ["video", "seedance-2.6-text-to-video", "images", "@image{n}"],
  ["video", "seedance-2.6-text-to-video", "videos", "@video{n}"],
  ["video", "seedance-2.6-text-to-video", "audios", "@audio{n}"],
  ["video", "minimax-h3-reference-to-video", "images", "<Picture {n}>"],
  ["video", "minimax-h3-reference-to-video", "videos", "<Video {n}>"],
  ["video", "minimax-h3-reference-to-video", "audios", "<Audio {n}>"],
  ["video", "wan-3.0-reference-to-video", "images", "Image {n}"],
  ["video", "wan-3.0-reference-to-video", "videos", "Video {n}"],
  ["video", "wan-3.0-reference-to-video", "audios", "Audio {n}"],
  ["video", "happywan-reference-to-video", "images", "Image {n}"],
  ["video", "happywan-reference-to-video", "videos", "Video {n}"],
  ["video", "happywan-reference-to-video", "audios", "Audio {n}"],
  ["video", "happywan-motion-control", "images", "Image {n}"],
  ["video", "happyhorse-1.1-reference-to-video", "images", "[Image {n}]"],
  ["video", "muse-video-2-reference-to-video", "images", "@Image{n}"],
  ["video", "muse-video-2-reference-to-video", "audios", "@Audio{n}"],
  ["video", "muse-video-2-reference-to-video", "videos", "@Video{n}"],
  ["video", "pixverse-v7-reference-to-video", "images", "@image{n}"],
  ["video", "pixverse-v7-reference-to-video", "videos", "@video{n}"],
  ["video", "pixverse-v7-reference-to-video", "audios", "@audio{n}"],
  ["video", "kling-v4.0-reference-to-video", "images", "@Image{n}"],
  ["video", "kling-v4.0-reference-to-video", "videos", "@Video{n}"],
  ["video", "kling-v4.0-reference-to-video", "audios", "@Audio{n}"],
  ["video", "kling-v4.0-flash-reference-to-video", "images", "@Image{n}"],
  ["video", "kling-v4.0-flash-reference-to-video", "videos", "@Video{n}"],
  ["video", "magi-2-reference-to-video", "images", "Image {n}"],
  ["video", "magi-2-reference-to-video", "videos", "Video {n}"],
  ["video", "magi-2-reference-to-video", "audios", "Audio {n}"],
  ["video", "magi-2.5-reference-to-video", "images", "Image {n}"],
  ["video", "magi-2.5-reference-to-video", "videos", "Video {n}"],
  ["video", "magi-2.5-reference-to-video", "audios", "Audio {n}"],
  ["video", "seedance-2.0-fast-text-to-video", "images", "@image{n}"],
  ["video", "seedance-2.0-fast-text-to-video", "videos", "@video{n}"],
  ["video", "seedance-2.0-fast-text-to-video", "audios", "@audio{n}"],
  ["video", "seedance-2.5-flash-text-to-video", "images", "@image{n}"],
  ["video", "seedance-2.5-flash-text-to-video", "videos", "@video{n}"],
  ["video", "seedance-2.5-flash-text-to-video", "audios", "@audio{n}"],
  ["video", "seedance-2.6-flash-text-to-video", "images", "@image{n}"],
  ["video", "seedance-2.6-flash-text-to-video", "videos", "@video{n}"],
  ["video", "seedance-2.6-flash-text-to-video", "audios", "@audio{n}"],
  ["image", "gpt-image-2.6-sunburst-edit", "images", "image {n}"],
  ["image", "gpt-image-2.6-flare-edit", "images", "image {n}"],
  ["image", "muse-image-2-edit", "images", "@Image{n}"],
  ["image", "nano-banana-3-edit", "images", "image {n}"],
  ["image", "nano-banana-pro-edit-ultra", "images", "image {n}"],
  ["image", "seedream-v5.5-edit", "images", "image {n}"],
  ["image", "seedream-v5.5-panorama", "images", "image {n}"],
];

describe("pool mentions in the real catalog", () => {
  it.each(MENTIONS)("%s %s writes %s chips as %s", (bucket, model, param, mention) => {
    const entry = getFullModelConfig(bucket).models.find((m) => m.name === model);
    expect(entry?.params?.[param]?.mention).toBe(mention);
  });

  it("names every pool the catalog declares", () => {
    const listed = new Set(MENTIONS.map(([, model, param]) => `${model}.${param}`));
    const pools = ["image", "video"].flatMap((bucket) =>
      getFullModelConfig(bucket).models.flatMap((m) =>
        Object.entries(m.params ?? {})
          .filter(([, spec]) => spec.fill === "pool")
          .map(([param]) => `${m.name}.${param}`),
      ),
    );
    expect(pools.sort()).toEqual([...listed].sort());
  });
});
