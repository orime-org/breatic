// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Fields a reseller leaves at its default that WaveSpeed's schema does not have, each with
 * why the default gives the result WaveSpeed gives. Keyed `upstream endpoint field`; a step's
 * endpoint is written `kind:endpoint`.
 */
export const WAVESPEED_LACKS: Readonly<Record<string, string>> = {};

/**
 * Fields WaveSpeed leaves at its default that a reseller's same endpoint does not have, each with why the reseller's
 * run gives the same result. Keyed `WaveSpeed endpoint field on upstream endpoint`.
 */
export const RESELLER_LACKS: Readonly<Record<string, string>> = {
  "google/nano-banana-2/text-to-image output_format on openrouter google/gemini-3.1-flash-image": "OpenRouter states no output format for the model and hands back the image Gemini returns, a PNG (its answer's media_type), WaveSpeed's default png.",
  "google/nano-banana-3/text-to-image output_format on openrouter google/gemini-nano-banana-3": "OpenRouter states no output format for the model: a transparent picture comes back as a PNG, WaveSpeed's default png, and an opaque one in Gemini's own default, a JPEG of the same picture.",
  "google/nano-banana-3/edit output_format on openrouter google/gemini-nano-banana-3": "OpenRouter states no output format for the model: a transparent picture comes back as a PNG, WaveSpeed's default png, and an opaque one in Gemini's own default, a JPEG of the same picture.",
  "google/nano-banana-pro/edit-ultra output_format on openrouter google/gemini-3-pro-image": "OpenRouter states no output format for the model and hands back the image Gemini returns, a PNG (its answer's media_type), WaveSpeed's default png.",
  "google/nano-banana-2/edit enable_image_search on openrouter google/gemini-3.1-flash-image": "OpenRouter's image API has no search grounding, so Gemini draws without searching, as WaveSpeed's default false does.",
  "google/nano-banana-2/edit enable_web_search on openrouter google/gemini-3.1-flash-image": "OpenRouter's image API has no search grounding, so Gemini draws without searching, as WaveSpeed's default false does.",
  "bytedance/seedance-2.0-fast/text-to-video enable_web_search on openrouter bytedance/seedance-2.0-fast": "OpenRouter's video API states no search option for the model (videos/models, allowed_passthrough_parameters watermark and req_key only), so it generates without searching, as WaveSpeed's default false does.",
  "bytedance/seedance-2.0-fast/image-to-video enable_web_search on openrouter bytedance/seedance-2.0-fast": "OpenRouter's video API states no search option for the model (videos/models, allowed_passthrough_parameters watermark and req_key only), so it generates without searching, as WaveSpeed's default false does.",
  "bytedance/seed-audio-1.5/text-to-audio output_format on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter takes the container as response_format, which the binding fixes to mp3, WaveSpeed's default mp3.",
  "bytedance/seed-audio-1.5/text-to-audio pitch on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter's speech API has no pitch field for the model (audio/speech/models supported_parameters: voice, response_format, speed, separate_tracks, stream_format), so speech keeps its own pitch, as WaveSpeed's default 0 semitones does.",
  "bytedance/seed-audio-1.5/text-to-audio volume on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter's speech API has no volume field for the model (audio/speech/models supported_parameters: voice, response_format, speed, separate_tracks, stream_format), so speech keeps its own loudness, as WaveSpeed's default 1 does.",
  "bytedance/seed-audio-1.5/video-to-audio output_format on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter takes the container as response_format, which the binding fixes to mp3, WaveSpeed's default mp3.",
  "bytedance/seed-audio-1.5/video-to-audio pitch on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter's speech API has no pitch field for the model (audio/speech/models supported_parameters: voice, response_format, speed, separate_tracks, stream_format), so speech keeps its own pitch, as WaveSpeed's default 0 semitones does.",
  "bytedance/seed-audio-1.5/video-to-audio volume on openrouter bytedance-seed/seed-audio-1-5": "OpenRouter's speech API has no volume field for the model (audio/speech/models supported_parameters: voice, response_format, speed, separate_tracks, stream_format), so speech keeps its own loudness, as WaveSpeed's default 1 does.",
};
