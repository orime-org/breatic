// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The name a ledger line shows for the model that ran (inner#1680): a line outlives the model it names. */

import { getAgentConfig } from "@breatic/core";
import { UNDERSTAND_MODEL } from "@breatic/shared";
import { getFullModelConfig, MODALITIES } from "@domain/model-catalog/model-catalog.js";

/**
 * Models that were charged for and are no longer offered. Whoever takes a
 * model out of the catalog, the chat models or a feature adds its name here in
 * the same change.
 */
const RETIRED_MODEL_NAMES: ReadonlyMap<string, string> = new Map([
  ["anthropic/claude-opus-5.5", "Claude Opus 5.5"],
  ["anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5"],
  ["deepseek/deepseek-chat", "DeepSeek Chat"],
  ["deepseek/deepseek-v4-pro", "DeepSeek V4 Pro"],
  ["deepseek/deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash"],
  ["google/gemini-2.5-flash", "Gemini 2.5 Flash"],
  ["bytedance-latentsync", "ByteDance LatentSync"],
  ["bytedance-lipsync", "ByteDance Lipsync"],
  ["elevenlabs-voice-changer", "ElevenLabs Voice Changer"],
  ["gemini-3.1-flash-text-to-speech", "Gemini 3.1 Flash TTS"],
  ["gemini-omni-1.1-flash-image-to-video", "Gemini Omni 1.1 Flash"],
  ["gemini-omni-1.1-flash-reference-to-video", "Gemini Omni 1.1 Flash"],
  ["gemini-omni-1.1-flash-text-to-video", "Gemini Omni 1.1 Flash"],
  ["gpt-image-2.5-sunburst-edit", "GPT Image 2.5 Sunburst"],
  ["gpt-image-2.5-sunburst-text-to-image", "GPT Image 2.5 Sunburst"],
  ["hunyuan3d-v3", "Hunyuan3D V3"],
  ["hunyuan3d-v3-i23d", "Hunyuan3D V3 Image-to-3D"],
  ["hunyuan3d-v3.1-rapid", "Hunyuan3D V3.1 Rapid"],
  ["kling-lipsync", "Kling Lipsync"],
  ["kling-v3-pro-motion", "Kling 3.0 Pro"],
  ["kling-v3.0-4k-text-to-video", "Kling 3.0 4K"],
  ["kling-video-o3-4k-image-to-video", "Kling Video O3 4K"],
  ["meshy6-t23d", "Meshy 6 Text-to-3D"],
  ["muse-image-edit", "Muse Image"],
  ["omnivoice-voice-clone", "OmniVoice"],
  ["pixverse-lipsync", "PixVerse Lipsync"],
  ["recraft-v4.1-pro-text-to-vector", "Recraft V4.1 Pro Vector"],
  ["sfx-1.6-extend-audio", "Mirelo SFX 1.6"],
  ["sync-lipsync-2", "Sync Lipsync 2"],
  ["sync-lipsync-2-pro", "Sync Lipsync 2 Pro"],
  ["veed-clean-audio", "VEED Clean Audio"],
  ["veed-lipsync", "VEED Lipsync"],
  ["veed-lipsync-v2", "VEED Lipsync v2"],
]);

/**
 * The name of the model a ledger row carries.
 * @param model - The model's id, or null when no model ran.
 * @returns Its name, or null when it has none here.
 * @throws {Error} When the agent or model configuration cannot be read.
 */
export function modelDisplayName(model: string | null): string | null {
  if (model === null) return null;
  return MODALITIES.flatMap((modality) => getFullModelConfig(modality).models).find((m) => m.name === model)?.display_name
    ?? getAgentConfig().chat_models.find((m) => m.id === model)?.name
    ?? (model === UNDERSTAND_MODEL.id ? UNDERSTAND_MODEL.displayName : undefined)
    ?? RETIRED_MODEL_NAMES.get(model)
    ?? null;
}
