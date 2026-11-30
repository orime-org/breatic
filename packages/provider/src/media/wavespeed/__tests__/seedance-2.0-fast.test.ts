// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.0 Fast on WaveSpeed (inner#2037): the bodies, and the charge against what WaveSpeed's `/model/price`
 * answered for the same runs (`discounted_price`, read 2026-11-30 with clips of 5 and 10 seconds uploaded to WaveSpeed).
 */

import { describe, expect, it } from "vitest";
import { bodyOf, chargeOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";

describe("Seedance 2.0 Fast bodies", () => {
  it("sends text to video at 480p by default, with sound", () => {
    expect(bodyOf("seedance-2.0-fast-text-to-video", {})).toEqual({
      prompt: "a cat", aspect_ratio: "16:9", duration: 5, generate_audio: true, resolution: "480p",
    });
  });

  it("sends references under WaveSpeed's reference fields and names them in the prompt", () => {
    const body = bodyOf("seedance-2.0-fast-text-to-video", { images: [IMAGE], videos: [CLIP], audios: [CLIP] }, "{{ref:images:1}} in {{ref:videos:1}}");
    expect(body).toMatchObject({ reference_images: [IMAGE], reference_videos: [CLIP], reference_audios: [CLIP], prompt: "@image1 in @video1" });
  });

  it("sends image to video its first and last frame, and no aspect ratio when it follows the frame", () => {
    const body = bodyOf("seedance-2.0-fast-image-to-video", { image: IMAGE, end_image: IMAGE });
    expect(body).toMatchObject({ image: IMAGE, last_image: IMAGE, resolution: "480p" });
    expect(body).not.toHaveProperty("aspect_ratio");
  });
});

describe("Seedance 2.0 Fast charge", () => {
  it.each([
    [{ duration: 5, resolution: "480p" }, 0.4],
    [{ duration: 5, resolution: "720p" }, 0.8],
    [{ duration: 10, resolution: "720p" }, 1.6],
    [{ duration: 5, resolution: "1080p" }, 2],
    [{ duration: 5, resolution: "4k" }, 4],
  ])("text to video %j costs %f", async (params, usd) => {
    expect(await chargeOf("seedance-2.0-fast-text-to-video", params)).toBeCloseTo(usd, 6);
  });

  it("charges image to video as text to video", async () => {
    expect(await chargeOf("seedance-2.0-fast-image-to-video", { image: IMAGE, duration: 4, resolution: "480p" })).toBeCloseTo(0.32, 6);
  });

  it.each([
    [{ duration: 5, resolution: "480p" }, [5], 0.52],
    [{ duration: 4, resolution: "480p" }, [5], 0.468],
    [{ duration: 6, resolution: "480p" }, [5], 0.572],
    [{ duration: 7, resolution: "480p" }, [5], 0.624],
    [{ duration: 8, resolution: "480p" }, [5], 0.728],
    [{ duration: 9, resolution: "480p" }, [5], 0.78],
    [{ duration: 10, resolution: "480p" }, [5], 0.884],
    [{ duration: 15, resolution: "480p" }, [5], 1.3],
    [{ duration: 4, resolution: "480p" }, [10], 0.728],
    [{ duration: 5, resolution: "480p" }, [10], 0.78],
    [{ duration: 10, resolution: "480p" }, [10], 1.04],
    [{ duration: 13, resolution: "480p" }, [10], 1.196],
    [{ duration: 15, resolution: "480p" }, [10], 1.3],
    [{ duration: 5, resolution: "480p" }, [5, 5], 0.78],
    [{ duration: 5, resolution: "480p" }, [5, 10], 1.04],
    [{ duration: 5, resolution: "720p" }, [5], 1.04],
    [{ duration: 7, resolution: "720p" }, [5], 1.248],
    [{ duration: 5, resolution: "1080p" }, [5], 2.6],
    [{ duration: 5, resolution: "4k" }, [5], 5.2],
  ])("reference to video %j with reference videos of %j seconds costs %f", async (params, clips, usd) => {
    expect(await chargeOf("seedance-2.0-fast-text-to-video", { ...params, videos: clips.map(() => CLIP) }, { reference_videos: clips })).toBeCloseTo(usd, 6);
  });

  it("does not charge for reference images or audio", async () => {
    expect(await chargeOf("seedance-2.0-fast-text-to-video", { duration: 5, resolution: "480p", images: [IMAGE], audios: [CLIP] }, { reference_audios: [5] })).toBeCloseTo(0.4, 6);
  });
});
