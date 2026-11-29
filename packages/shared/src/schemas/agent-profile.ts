// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a conversation carries as an Agent on the icon rail (inner#2250): its
 * picture, its role and the colour of its default avatar.
 */
import { z } from "zod";

/** The seven palette hues a default avatar is drawn on, in the order of the web palette tokens. */
export const AGENT_AVATAR_COLORS = ["red", "orange", "green", "blue", "violet", "pink", "teal"] as const;
export type AgentAvatarColor = (typeof AGENT_AVATAR_COLORS)[number];

/** The default roles an Agent can take; their prompts live with the system prompt in domain. */
export const AGENT_ROLE_PRESET_KEYS = ["screenwriter", "director", "art_director", "storyboard_artist"] as const;
export type AgentRolePresetKey = (typeof AGENT_ROLE_PRESET_KEYS)[number];

/** How long a role the user writes may be, by `.length`. */
export const AGENT_ROLE_PROMPT_MAX_CHARS = 4000;

/** How long a stored emoji may be, by `.length`: the column is `varchar(16)`. */
export const AGENT_AVATAR_EMOJI_MAX_CHARS = 16;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Whether the text is exactly one emoji, joined sequences and variation
 * selectors included.
 * @param text - What the client sent.
 * @returns True for one grapheme that holds a pictograph.
 * @throws {never} Never.
 */
function isSingleEmoji(text: string): boolean {
  const parts = [...graphemes.segment(text)];
  return parts.length === 1 && /\p{Extended_Pictographic}/u.test(text);
}

/** One emoji picked as an Agent's picture. */
export const agentAvatarEmojiSchema = z
  .string()
  .min(1)
  .max(AGENT_AVATAR_EMOJI_MAX_CHARS)
  .refine(isSingleEmoji, { message: "Expected a single emoji" });

/** An Agent's picture as a list row shows it. */
export const agentAvatarSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("default") }),
  z.object({ kind: z.literal("emoji"), emoji: agentAvatarEmojiSchema }),
  z.object({ kind: z.literal("image"), url: z.string().url() }),
]);
export type AgentAvatar = z.infer<typeof agentAvatarSchema>;

/** An Agent's role: the general Agent, one of the defaults, or the user's own words. */
export const agentRoleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("general") }),
  z.object({ kind: z.literal("preset"), key: z.enum(AGENT_ROLE_PRESET_KEYS) }),
  z.object({ kind: z.literal("custom"), prompt: z.string().trim().min(1).max(AGENT_ROLE_PROMPT_MAX_CHARS) }),
]);
export type AgentRole = z.infer<typeof agentRoleSchema>;

/** What a conversation list row carries about the Agent it is. */
export const agentProfileSchema = z.object({
  avatar: agentAvatarSchema,
  role: agentRoleSchema,
  avatarColor: z.enum(AGENT_AVATAR_COLORS),
  /** A picture is uploading and has not landed yet. */
  uploadingAvatar: z.boolean(),
});
export type AgentProfile = z.infer<typeof agentProfileSchema>;
