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

/**
 * The default avatar colour for an Agent going on top of `below`: the hue
 * before it in the palette, continuing the cycle the migration handed out
 * downwards, so it differs from the Agent next to it. The server stores it;
 * the new-Agent dialog previews it.
 * @param below - The colour of the Agent that will sit under it, if any.
 * @returns The colour.
 * @throws {never} Never.
 */
export function agentAvatarColorAbove(below: AgentAvatarColor | undefined): AgentAvatarColor {
  if (below === undefined) return AGENT_AVATAR_COLORS[0];
  const n = AGENT_AVATAR_COLORS.length;
  return AGENT_AVATAR_COLORS[(AGENT_AVATAR_COLORS.indexOf(below) + n - 1) % n]!;
}

/**
 * The role templates an Agent's role is copied from, in the order the dialog
 * shows them (inner#2250 design 5.4; `character`, the actor, inner#2322);
 * their text, per interface language,
 * lives in `locales/agent-roles/<code>.json`.
 */
export const AGENT_ROLE_TEMPLATE_KEYS = ["general", "screenwriter", "director", "art_director", "storyboard_artist", "character"] as const;
export type AgentRoleTemplateKey = (typeof AGENT_ROLE_TEMPLATE_KEYS)[number];

/** How long an Agent's role text may be, by `.length`. */
export const AGENT_ROLE_PROMPT_MAX_CHARS = 12000;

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

/**
 * An Agent's role: the template it was copied from, which only labels it, and
 * the text the Agent holds, which the user may have rewritten or emptied.
 */
export const agentRoleSchema = z.object({
  template: z.enum(AGENT_ROLE_TEMPLATE_KEYS),
  prompt: z.string().trim().max(AGENT_ROLE_PROMPT_MAX_CHARS),
});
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
