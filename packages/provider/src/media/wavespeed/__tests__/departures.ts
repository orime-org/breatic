// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { isPresent } from "../../../pricing/estimate.js";

/** Where the WaveSpeed bindings depart from what the code before provider sent, for the fixture tests that compare the two. */

/** Suno's models, which only our gateway serves (inner#2370). */
const SUNO = ["suno-generate-song", "suno-cover", "suno-extend", "suno-stems", "suno-stems-all"];

/**
 * Models WaveSpeed does not serve (absent from `/api/v3/models`, rechecked on 2026-11-02; Seed Audio 1.5's stem
 * separation and Seed TTS 3.0 were never there, inner#2082): they carry no WaveSpeed binding.
 */
export const OFF_WAVESPEED: ReadonlySet<string> = new Set(["recraft-v4-style-text-to-image", "seed-audio-1.5-stem-separation", "seed-tts-3.0", ...SUNO]);

/** Models removed from the catalog together with their bindings: the frozen cases recorded for them no longer run. */
export const REMOVED: ReadonlySet<string> = new Set(["gemini-3.1-flash-text-to-speech", "omnivoice-voice-clone", "kling-video-o3-4k-image-to-video", "kling-v3.0-4k-text-to-video", "kling-v3-pro-motion", "veed-clean-audio", "gpt-image-2.5-sunburst-text-to-image", "gpt-image-2.5-sunburst-edit", "recraft-v4.1-pro-text-to-vector", "muse-image-edit", "elevenlabs-voice-changer", "gemini-omni-1.1-flash-text-to-video", "gemini-omni-1.1-flash-image-to-video", "gemini-omni-1.1-flash-reference-to-video"]);

/** Tripo's texture version, a setting of ours before and the same for every run now. */
const TRIPO_TEXTURE = { omit: ["texture_version"], add: { texture_version: "v3.5-20260815" } };

/**
 * Where a binding departs from the body before provider on purpose, by model: a field renamed to the
 * name WaveSpeed's schema gives it (WaveSpeed takes both and echoes the schema's name,
 * probed 2026-11-01), a field left out because WaveSpeed's schema has none and it
 * ignores the field (inner#1872, inner#1873), or a field WaveSpeed gained since, fixed to the value the run had before.
 */
export const DEPARTURES: Readonly<Record<string, { rename?: Record<string, string>; omit?: string[]; add?: Record<string, unknown>; prompt?: (prompt: string) => string }>> = {
  "flux-3-start-end-to-video": { rename: { start_image: "image", end_image: "last_image" } },
  "wan-3.0-text-to-video": { rename: { enable_audio: "generate_audio" } },
  "wan-3.0-image-to-video": { rename: { enable_audio: "generate_audio" } },
  "wan-3.0-reference-to-video": { rename: { enable_audio: "generate_audio" } },
  // Alibaba documents no prompt of several shots for HappyHorse 1.1, so the catalog no longer takes shots for it (inner#2444).
  "happyhorse-1.1-reference-to-video": { omit: ["shots"], rename: { images: "reference_images" } },
  "elevenlabs-v3": { omit: ["similarity"] },
  // Tripo runs every texture on v3.5 (inner#2360).
  "tripo-h3.1-t23d": TRIPO_TEXTURE,
  "tripo-h3.1-i23d": TRIPO_TEXTURE,
  "tripo-h3.1-multiview": TRIPO_TEXTURE,
  "sfx-1.6-text-to-audio": { omit: ["ambience", "double_output"] },
  // compose_from is the panel's choice between references and a melody, not a WaveSpeed field; the worker before provider forwarded it under its own name.
  "mureka-v9.5-generate-song": { omit: ["compose_from"] },
};

/**
 * Params the catalog gained after the code before provider was frozen (inner#1743), by model: the body before provider never carried them,
 * so their WaveSpeed field is checked on its own in `body-fixture.test.ts`.
 */
export const ADDED_AFTER_FREEZE: Readonly<Record<string, readonly string[]>> = {
  // inner#2478: Chatterbox, after the freeze; its bodies are checked in `chatterbox.test.ts`.
  "chatterbox-speech-to-speech": ["source_audio", "audio"],
  // inner#2438: Muse Image 2, after the freeze.
  "muse-image-2-text-to-image": ["aspect_ratio", "resolution", "output_format"],
  "muse-image-2-edit": ["aspect_ratio", "images", "resolution", "output_format"],
  // MiniMax's language_boost, with the official values (platform.minimax.io speech-t2a-http).
  "minimax-speech-2.8-hd": ["language_boost"],
  // A model main added after the freeze (inner#1825): a voice described in words.
  "qwen3-tts-voice-design": ["voice_description", "language"],
  // Inworld's delivery mode, added after the freeze (inner#2496); its body is checked in `inworld-delivery.test.ts`.
  "realtime-tts-2": ["delivery_mode"],
  // The optional rig after a Tripo generation (inner#1692); its switch never reaches the generation.
  "tripo-h3.1-t23d": ["rig_skeleton"],
  "tripo-h3.1-i23d": ["rig_skeleton"],
  "tripo-h3.1-multiview": ["rig_skeleton"],
  // Gemini 3.8 Flash TTS replaces 3.1 after the freeze (#1521); its bodies are checked in `gemini-3.8-tts.test.ts`.
  "gemini-3.8-flash-text-to-speech": ["speakers", "voice_id"],
  // Models added after the freeze (inner#1809); the transparency toggle's body is checked in `seedream-v5.5.test.ts`.
  "seedream-v5.5-text-to-image": ["aspect_ratio", "resolution", "transparency"],
  "seedream-v5.5-edit": ["aspect_ratio", "images", "resolution", "transparency"],
  // Kling 4.0, Seedance 2.0 Fast and Seedance 2.5 Flash motion control, added after the freeze (inner#2037); their bodies
  // and prices are checked in `kling-v4.0.test.ts`, `seedance-2.0-fast.test.ts` and `seedance-2.5-flash-motion-control.test.ts`.
  "kling-v4.0-text-to-video": ["aspect_ratio", "duration", "resolution", "dynamic_range"],
  "kling-v4.0-image-to-video": ["duration", "resolution", "dynamic_range", "image", "end_image"],
  "kling-v4.0-reference-to-video": ["aspect_ratio", "duration", "resolution", "dynamic_range", "keep_original_sound", "audios", "images", "videos"],
  "seedance-2.0-fast-text-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos", "resolution"],
  "seedance-2.0-fast-image-to-video": ["aspect_ratio", "duration", "generate_audio", "image", "end_image", "resolution"],
  "seedance-2.5-flash-motion-control": ["image", "video", "resolution", "keep_original_sound"],
  // Seedance 2.5 Flash, added after the freeze (inner#2037); its bodies are checked in `seedance-2.5-flash.test.ts`.
  "seedance-2.5-flash-text-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos", "resolution"],
  "seedance-2.5-flash-image-to-video": ["duration", "generate_audio", "image", "end_image", "resolution"],
  // Seedance 2.6 and 2.6 Flash, added after the freeze (inner#2428); their bodies are checked in `seedance-2.6.test.ts`.
  "seedance-2.6-text-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos", "resolution"],
  "seedance-2.6-image-to-video": ["duration", "generate_audio", "image", "end_image", "resolution"],
  "seedance-2.6-flash-text-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos", "resolution"],
  "seedance-2.6-flash-image-to-video": ["duration", "generate_audio", "image", "end_image", "resolution"],
  // GPT Image 2.6, added after the freeze (inner#2082); its bodies are checked in `gpt-image-2.6.test.ts`.
  // inner#1696: panoramas and the repair of their seam; their bodies are checked in `panorama.test.ts`.
  "seedream-v5.5-panorama": ["aspect_ratio", "images", "resolution", "transparency"],
  "gpt-image-2.6-sunburst-panorama": ["aspect_ratio", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-flare-panorama": ["aspect_ratio", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-sunburst-seam-repair": ["aspect_ratio", "images", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-sunburst-text-to-image": ["aspect_ratio", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-flare-text-to-image": ["aspect_ratio", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-sunburst-edit": ["aspect_ratio", "images", "quality", "resolution", "complexity", "background_mode"],
  "gpt-image-2.6-flare-edit": ["aspect_ratio", "images", "quality", "resolution", "complexity", "background_mode"],
  // Kling 4.0 Flash and MAGI-2, added after the freeze (inner#2082), and MAGI-2.5 (inner#2512); their bodies are checked in
  // `kling-v4.0-flash.test.ts` and `magi-2.test.ts`.
  "kling-v4.0-flash-text-to-video": ["aspect_ratio", "duration"],
  "kling-v4.0-flash-image-to-video": ["duration", "image"],
  "kling-v4.0-flash-reference-to-video": ["aspect_ratio", "duration", "keep_original_sound", "images", "videos"],
  "magi-2-text-to-video": ["aspect_ratio", "duration", "generate_audio"],
  "magi-2-image-to-video": ["aspect_ratio", "duration", "generate_audio", "image", "end_image"],
  "magi-2-reference-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos"],
  "magi-2.5-text-to-video": ["aspect_ratio", "duration", "generate_audio"],
  "magi-2.5-image-to-video": ["aspect_ratio", "duration", "generate_audio", "image", "end_image"],
  "magi-2.5-reference-to-video": ["aspect_ratio", "duration", "generate_audio", "audios", "images", "videos"],
  // Seed Audio 1.5, added after the freeze (inner#2082); its bodies are checked in `seed-audio-1.5.test.ts`.
  "seed-audio-1.5": ["duration", "speed"],
  "seed-audio-1.5-video-to-audio": ["video", "audios"],
  "seed-audio-1.5-video-dubbing": ["video", "language", "glossaries"],
  // HappyWan, added after the freeze (inner#2350); its bodies are checked in `happywan.test.ts`.
  "happywan-text-to-video": ["aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"],
  "happywan-image-to-video": ["image", "end_image", "aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"],
  "happywan-reference-to-video": ["images", "videos", "audios", "aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"],
  "happywan-motion-control": ["video", "images", "generate_audio", "resolution"],
  "happywan-talking-avatar": ["image", "audio", "resolution"],
  // Kling 4.5 Preview and Muse Video 2, added after the freeze (inner#2425, inner#2438); their bodies are checked in
  // `kling-v4.5-preview.test.ts` and `muse-video-2.test.ts`.
  "kling-v4.5-preview-text-to-video": ["aspect_ratio", "duration", "resolution", "draft"],
  "kling-v4.5-preview-image-to-video": ["image", "end_image", "duration", "resolution", "draft"],
  "muse-video-2-text-to-video": ["aspect_ratio", "duration"],
  "muse-video-2-image-to-video": ["image", "aspect_ratio", "duration"],
  "muse-video-2-reference-to-video": ["images", "videos", "audios", "aspect_ratio", "duration"],
  // inner#2425: PixVerse V7; its bodies are checked in `pixverse-v7.test.ts`.
  "pixverse-v7-text-to-video": ["aspect_ratio", "duration", "resolution", "generate_audio"],
  "pixverse-v7-image-to-video": ["image", "duration", "resolution", "generate_audio"],
  "pixverse-v7-reference-to-video": ["images", "videos", "audios", "aspect_ratio", "duration", "resolution", "generate_audio"],
  // Nano Banana 3, added after the freeze (inner#2352); its bodies are checked in `config/__tests__/nano-banana-3.test.ts`.
  "nano-banana-3-text-to-image": ["aspect_ratio", "resolution", "transparency", "enable_web_search", "enable_image_search"],
  "nano-banana-3-edit": ["aspect_ratio", "images", "resolution", "transparency", "enable_web_search", "enable_image_search"],
  // The batch 6 video tools' models (inner#1306, inner#2048); their bodies are checked in `batch6-video-tools.test.ts`.
  "sam3-video-rle": ["video", "apply_mask", "box_prompts", "point_prompts"],
  "bria-fibo-video-background-remover": ["video", "background_color", "output_container_and_codec", "preserve_audio"],
  "bria-video-eraser-mask": ["video", "mask_video", "copy_audio"],
  "wan-2.1-14b-vace": ["video", "mask_video", "image", "task", "duration", "size", "num_inference_steps", "guidance_scale", "flow_shift", "context_scale", "seed"],
  // The batch 7 tools' models (inner#2441); their bodies are checked in `batch7-tools.test.ts`.
  "bria-extract-object": ["image", "force_background_removal", "autocrop"],
  "clarity-flux-upscaler": ["image", "target_megapixels", "creativity"],
  "bria-increase-resolution": ["image", "desired_increase", "preserve_alpha"],
  "video-restorer": ["video", "repair", "target_resolution"],
  "flashvsr": ["video", "target_resolution"],
  "flux-3-video-upscale": ["video", "upscale_factor", "creativity"],
  "p-video-replace": ["video", "images", "resolution", "fps", "save_audio"],
  // The tools whose one node takes every result (inner#2467); their bodies are checked in `every-result-tools.test.ts`.
  "seedream-v5.5-layer-decomposition": ["image", "resolution", "max_images"],
  "seedream-v5.0-lite-edit-sequential": ["images", "reference_images", "max_images", "aspect_ratio", "resolution"],
};

/**
 * Values of ours that only fal served (WaveSpeed refuses them with a 400, or has no field for a switch turned on, probed
 * 2026-11-01; inner#1872, inner#1873). They left the catalog with fal (inner#2312), so the frozen cases holding one no
 * longer run.
 */
export const LEFT_CATALOG: Readonly<Record<string, Readonly<Record<string, readonly unknown[]>>>> = {
  "nano-banana-2-relight": { output_format: ["webp"] },
  "nano-banana-2-quick-edit": { output_format: ["webp"] },
  "sfx-1.6-text-to-audio": { loop: [true], double_output: [true] },
};

/** A run as the predicates below read it: our params and the known clip lengths. */
type Run = { params: Readonly<Record<string, unknown>>; prompt?: string; durations?: Readonly<Record<string, readonly number[]>> };

/**
 * Whether a Tripo run asks for parts with texture or PBR on (each on by default), which Tripo refuses with error 1004.
 * @param run - The run.
 * @returns True when it does.
 */
const tripo1004 = (run: Run): boolean => run.params.generate_parts === true && !(run.params.texture === false && run.params.pbr === false);

/** WaveSpeed's 10% off on a model's page, which `/model/price` charges as `discounted_price`. */
const TEN_PERCENT_OFF = 0.9;

/**
 * Models whose WaveSpeed charge changed after the fixture froze, by model: what WaveSpeed charges for a run now,
 * from the model's page and `/model/price` (pnpm provider:prices). Their estimate is that charge. `before` is the
 * charge the fixture froze, for a model whose discount alone changed.
 */
export const REPRICED: Readonly<Record<string, (run: Run, before: number) => number>> = {
  // https://wavespeed.ai/models/x-ai/grok-imagine-image-v2.0/text-to-image: medium quality, "1k ... $0.06", "2k ... $0.08".
  "grok-imagine-image-v2.0-text-to-image": (r) => (r.params.resolution === "1k" ? 0.06 : 0.08),
  // https://wavespeed.ai/models/mirelo-ai/sfx-1.6/text-to-audio: "$0.02 per generated second per sample".
  "sfx-1.6-text-to-audio": (r) => 0.02 * Number(r.params.duration) * Number(r.params.num_samples),
  // https://wavespeed.ai/models/google/nano-banana-2/edit: 0.5k $0.045, 1k $0.07, 2k $0.105, 4k $0.14, at 10% off.
  "nano-banana-2-relight": (r) => nanoBananaEdit(r),
  "nano-banana-2-quick-edit": (r) => nanoBananaEdit(r),
  // https://wavespeed.ai/models/bytedance/seedance-2.5/talking-avatar: per audio second, 480p $0.18, 720p $0.36,
  // "rounded up to whole seconds, with a 4-second minimum and a 120-second maximum", at 10% off.
  "seedance-2.5-talking-avatar": (r) => {
    const seconds = Math.max(4, Math.min(Math.ceil(r.durations?.audio?.[0] ?? 0), 120));
    return seconds * (r.params.resolution === "480p" ? 0.18 : 0.36) * TEN_PERCENT_OFF;
  },
  // inner#2440: Wan 3.0 went from 5% off to 10%, its video edit from full price to 10% off.
  "wan-3.0-text-to-video": (_r, before) => (before / 0.95) * TEN_PERCENT_OFF,
  "wan-3.0-image-to-video": (_r, before) => (before / 0.95) * TEN_PERCENT_OFF,
  "wan-3.0-reference-to-video": (_r, before) => (before / 0.95) * TEN_PERCENT_OFF,
  "wan-3.0-video-edit": (_r, before) => before * TEN_PERCENT_OFF,
  // Per second of output: 720p $0.14, 1080p $0.18.
  "happyhorse-1.1-reference-to-video": (r) => (r.params.resolution === "1080p" ? 0.18 : 0.14) * Number(r.params.duration),
  "lyria-3-pro-music": () => 0.1,
  // 4k is 8 times 480p, and the reference or source seconds billed are at least two thirds of the output, rounded up.
  "seedance-2.5-image-to-video": (r) => 0.18 * seedance25Scale(r) * Number(r.params.duration) * TEN_PERCENT_OFF,
  "seedance-2.5-text-to-video": (r) => (isPresent(r.params.videos)
    ? seedance25WithClips(r, r.durations?.videos ?? [])
    : 0.18 * seedance25Scale(r) * Number(r.params.duration) * TEN_PERCENT_OFF),
  "seedance-2.5-video-extend": (r) => seedance25WithClips(r, r.durations?.video ?? []),
  // Per second of video, at least 3: 720p $0.02, 1080p $0.04, 2k $0.06, 4k $0.08.
  "seedvr2-video": (r) => {
    const perSecond: Readonly<Record<string, number>> = { "720p": 0.02, "1080p": 0.04, "2k": 0.06, "4k": 0.08 };
    return Math.max(3, Math.ceil(r.durations?.video?.[0] ?? 0)) * perSecond[String(r.params.target_resolution)]!;
  },
  // Every part of Tripo H3.1's price table went down by a sixth (read on 2026-12-30).
  "tripo-h3.1-t23d": (_r, before) => (before * 5) / 6,
  "tripo-h3.1-i23d": (_r, before) => (before * 5) / 6,
  "tripo-h3.1-multiview": (_r, before) => (before * 5) / 6,
};

/**
 * What a resolution of Seedance 2.5 costs against 480p.
 * @param run - The run.
 * @returns The factor.
 */
function seedance25Scale(run: Run): number {
  return { "480p": 1, "720p": 2, "1080p": 5, "4k": 8 }[String(run.params.resolution)]!;
}

/**
 * Seedance 2.5's charge for a run that reads clips: $0.11 a second at 480p of the clips' seconds and the output's.
 * @param run - The run.
 * @param clips - The clips' seconds.
 * @returns The charge in USD.
 */
function seedance25WithClips(run: Run, clips: readonly number[]): number {
  const output = Number(run.params.duration ?? 5);
  const read = Math.min(30, Math.ceil(clips.reduce((sum, s) => sum + s, 0)));
  return 0.11 * seedance25Scale(run) * (Math.max(2, read, Math.ceil((output * 2) / 3)) + output) * TEN_PERCENT_OFF;
}

/**
 * Nano Banana 2 edit's charge for a run: its price for the resolution, at WaveSpeed's 10% off.
 * @param run - The run.
 * @returns The charge in USD.
 */
function nanoBananaEdit(run: Run): number {
  const byResolution: Readonly<Record<string, number>> = { "0.5k": 0.045, "1k": 0.07, "2k": 0.105, "4k": 0.14 };
  return (byResolution[String(run.params.resolution)] ?? 0.07) * TEN_PERCENT_OFF;
}

/**
 * Runs outside a limit the model's vendor states, by model, in the vendor's words: the model's own `rejects` refuse
 * them on every upstream. The code before provider estimated them on WaveSpeed.
 */
export const OUTSIDE_VENDOR: Readonly<Record<string, (run: Run) => boolean>> = {
  // Mureka's upload: reference "[30,30] seconds", melody "[5,60] seconds"; melody_id "does not support combination with other control options".
  "mureka-v9.5-generate-song": (r) => (r.durations?.song ?? []).some((s) => s < 30) || (r.durations?.melody ?? []).some((s) => s < 5)
    || (isPresent(r.params.melody) && (isPresent(r.params.song) || isPresent(r.params.vocal) || (r.prompt ?? "") !== "")),
  // MiniMax: "Audio duration: at least 10 seconds, no longer than 5 minutes".
  "minimax-voice-clone": (r) => (r.durations?.audio ?? []).some((s) => s < 10 || s > 300),
  // Tripo: "Any other texture version returns `1004`"; generate_parts with "`texture=true` or `pbr=true` ... is rejected with error code `1004`".
  "tripo-h3.1-t23d": tripo1004,
  "tripo-h3.1-i23d": tripo1004,
  "tripo-h3.1-multiview": tripo1004,
};

/**
 * Whether a run holds a value that left the catalog with fal.
 * @param model - The model.
 * @param input - The run's params.
 * @returns True when it does.
 */
export function holdsLeftValue(model: string, input: Run): boolean {
  return Object.entries(LEFT_CATALOG[model] ?? {}).some(([param, values]) => values.includes(input.params[param]));
}

/**
 * Whether a run is outside a limit the model's vendor states.
 * @param model - The model.
 * @param input - The run's params and known clip lengths.
 * @returns True when no upstream may take it.
 */
export function outsideVendor(model: string, input: Run): boolean {
  return OUTSIDE_VENDOR[model]?.(input) === true;
}
