// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Kling 4.0 on WaveSpeed (inner#2037): the three endpoints' bodies, and their charge against what WaveSpeed's
 * `/model/price` answered for the same runs (`discounted_price`, read 2026-11-30 with clips of 5 and 10 seconds
 * uploaded to WaveSpeed).
 */

import { describe, expect, it } from "vitest";
import { bodyOf, chargeOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";

describe("Kling 4.0 bodies", () => {
  it("sends text to video its framing, length, resolution and dynamic range", () => {
    expect(bodyOf("kling-v4.0-text-to-video", { duration: 3, resolution: "1080p", dynamic_range: "hdr" })).toEqual({
      prompt: "a cat", aspect_ratio: "16:9", duration: 3, resolution: "1080p", dynamic_range: "hdr",
    });
  });

  it("sends image to video its first and last frame, and no aspect ratio when it follows the frame", () => {
    const body = bodyOf("kling-v4.0-image-to-video", { image: IMAGE, end_image: IMAGE });
    expect(body).toMatchObject({ image: IMAGE, last_image: IMAGE, duration: 5, resolution: "720p", dynamic_range: "sdr" });
    expect(body).not.toHaveProperty("aspect_ratio");
  });

  it("sends reference to video its references and names them as Kling's prompt does", () => {
    const body = bodyOf("kling-v4.0-reference-to-video", { images: [IMAGE], videos: [CLIP], keep_original_sound: true }, "{{ref:images:1}} dances like {{ref:videos:1}}");
    expect(body).toMatchObject({ images: [IMAGE], videos: [CLIP], keep_original_sound: true, prompt: "@Image1 dances like @Video1" });
    expect(body).not.toHaveProperty("style_images");
  });
});

describe("Kling 4.0 charge", () => {
  it.each([
    [{ duration: 5 }, 0.7065],
    [{ duration: 10 }, 1.413],
    [{ duration: 3 }, 0.4239],
    [{ duration: 5, resolution: "1080p" }, 1.0575],
    [{ duration: 5, resolution: "4k" }, 2.4705],
    [{ duration: 5, resolution: "1080p", dynamic_range: "hdr" }, 1.269],
    [{ duration: 5, resolution: "4k", dynamic_range: "hdr" }, 2.8215],
  ])("text to video %j costs %f", async (params, usd) => {
    expect(await chargeOf("kling-v4.0-text-to-video", params)).toBeCloseTo(usd, 6);
  });

  it("charges image to video as text to video", async () => {
    expect(await chargeOf("kling-v4.0-image-to-video", { image: IMAGE, duration: 5, resolution: "1080p", dynamic_range: "hdr" })).toBeCloseTo(1.269, 6);
  });

  it.each([
    [{ duration: 5 }, [], 0.7065],
    [{ duration: 5 }, [5], 0.846],
    [{ duration: 5 }, [10], 1.269],
    [{ duration: 10 }, [5], 1.692],
    [{ duration: 5 }, [5, 5], 1.269],
    [{ duration: 5 }, [5, 5, 5], 1.692],
    [{ duration: 5 }, [5, 10], 1.692],
    [{ duration: 3 }, [10], 1.0998],
    [{ duration: 3 }, [5], 0.6768],
    [{ duration: 4 }, [5], 0.7614],
    [{ duration: 12 }, [10], 2.0304],
    [{ duration: 5, resolution: "1080p" }, [5], 1.269],
    [{ duration: 5, resolution: "4k" }, [5], 2.961],
    [{ duration: 5, resolution: "1080p", dynamic_range: "hdr" }, [5], 1.4805],
    [{ duration: 7, resolution: "1080p", dynamic_range: "hdr" }, [10], 2.4534],
  ])("reference to video %j with reference videos of %j seconds costs %f", async (params, clips, usd) => {
    const given = clips.length > 0 ? { ...params, videos: clips.map(() => CLIP) } : { ...params, images: [IMAGE] };
    expect(await chargeOf("kling-v4.0-reference-to-video", given, { videos: clips })).toBeCloseTo(usd, 6);
  });
});
