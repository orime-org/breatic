// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Fields a reseller leaves at its default that WaveSpeed's schema does not have, each with
 * why the default gives the result WaveSpeed gives. Keyed `upstream endpoint field`; a step's
 * endpoint is written `kind:endpoint`.
 */
export const WAVESPEED_LACKS: Readonly<Record<string, string>> = {
  "fal fal-ai/elevenlabs/tts/eleven-v3 apply_text_normalization": "\"auto\" is ElevenLabs' own API default. WaveSpeed exposes no normalization control, so it sends ElevenLabs' default, the same value fal uses.",
  "fal fal-ai/elevenlabs/tts/eleven-v3 timestamps": "This field only adds word-timing metadata to the response and cannot change the audio.",
  "sandbase bytedance/dreamactor/2.0 trim_first_second": "WaveSpeed's output is as long as the driving video, with no leading transition, which the trimmed default gives.",
  "sandbase bytedance/omnihuman/1.5 turbo_mode": "Turbo is an opt-in faster mode that trades away some quality. WaveSpeed offers no such mode, so it runs the standard model, which is what false gives. fal's turbo_mode also defaults to false.",
  "sandbase bytedance/seedance/2.5/image-to-video draft": "WaveSpeed renders the final video at the chosen resolution. SandBase's default draft=false does the same, while true would replace it with a 480p preview.",
  "sandbase bytedance/seedance/2.5/text-to-video draft": "With draft=false SandBase renders the final video at the requested resolution, as WaveSpeed does; only draft=true would turn it into a 480p preview.",
  "sandbase minimax/h3/image-to-video aigc_watermark": "The default adds no AIGC watermark. WaveSpeed's h3 image-to-video outputs carry none, so the result matches.",
  "sandbase minimax/h3/reference-to-video aigc_watermark": "WaveSpeed's output carries no MiniMax AIGC watermark, and SandBase's default of false also adds none.",
  "sandbase minimax/h3/text-to-video aigc_watermark": "The default adds no MiniMax AIGC watermark, and WaveSpeed's H3 outputs carry none.",
  "sandbase sync/lipsync/3.0/video-to-video sync_mode": "WaveSpeed's example ends at the shorter input, which is cut_off, SandBase's default.",
  "sandbase xai/grok-imagine-image/2.0/text-to-image output_format": "WaveSpeed returns this model's image as JPEG (measured), SandBase's default.",
};

/**
 * Fields WaveSpeed leaves at its default that a reseller's same endpoint does not have, each with why the reseller's
 * run gives the same result. Keyed `WaveSpeed endpoint field on upstream endpoint`.
 */
export const RESELLER_LACKS: Readonly<Record<string, string>> = {
  "bytedance/seedance-2.5/text-to-video output_format on sandbase bytedance/seedance/2.5/text-to-video": "SandBase's example outputs are .mp4 files (https://www.sandbase.ai/models/bytedance/seedance/2.5/text-to-video), WaveSpeed's default mp4.",
  "bytedance/seedance-2.5/image-to-video output_format on sandbase bytedance/seedance/2.5/image-to-video": "SandBase's example outputs are .mp4 files (https://www.sandbase.ai/models/bytedance/seedance/2.5/image-to-video), WaveSpeed's default mp4.",
  "google/nano-banana-2/text-to-image output_format on openrouter google/gemini-3.1-flash-image": "OpenRouter states no output format for the model and hands back the image Gemini returns, a PNG (its answer's media_type), WaveSpeed's default png.",
  "google/nano-banana-pro/edit-ultra output_format on openrouter google/gemini-3-pro-image": "OpenRouter states no output format for the model and hands back the image Gemini returns, a PNG (its answer's media_type), WaveSpeed's default png.",
  "google/nano-banana-2/edit enable_image_search on openrouter google/gemini-3.1-flash-image": "OpenRouter's image API has no search grounding, so Gemini draws without searching, as WaveSpeed's default false does.",
  "google/nano-banana-2/edit enable_web_search on openrouter google/gemini-3.1-flash-image": "OpenRouter's image API has no search grounding, so Gemini draws without searching, as WaveSpeed's default false does.",
  "bytedance/seedance-2.0-fast/text-to-video enable_web_search on openrouter bytedance/seedance-2.0-fast": "OpenRouter's video API states no search option for the model (videos/models, allowed_passthrough_parameters watermark and req_key only), so it generates without searching, as WaveSpeed's default false does.",
  "bytedance/seedance-2.0-fast/image-to-video enable_web_search on openrouter bytedance/seedance-2.0-fast": "OpenRouter's video API states no search option for the model (videos/models, allowed_passthrough_parameters watermark and req_key only), so it generates without searching, as WaveSpeed's default false does.",
};
