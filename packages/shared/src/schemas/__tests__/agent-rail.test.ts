// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The wire contract of conversations as Agents (inner#2250 design 6 and 7):
 * an Agent's avatar, role and default colour, the bodies that create, edit
 * and reorder one, the cursor its list pages by, and the three status groups
 * `GET /chat/agent-status` answers. Imported from the main entry, because the
 * server and web resolve it there.
 *
 * An Agent's role is a copy (design 5.5, 6, 7): the key of the template it
 * was copied from, always one of five, and the text the Agent now holds,
 * which the user may have rewritten or emptied. There is no role of the
 * user's own beside the five.
 */

import { describe, it, expect, expectTypeOf } from "vitest";

import {
  AGENT_AVATAR_COLORS,
  AGENT_ROLE_TEMPLATE_KEYS,
  AGENT_ROLE_PROMPT_MAX_CHARS,
  agentAvatarSchema,
  agentRoleSchema,
  agentProfileSchema,
  chatConversationsQuerySchema,
  chatCreateConversationSchema,
  chatUpdateConversationSchema,
  chatMoveConversationSchema,
  chatAgentStatusAnswerSchema,
  type ChatSyncAnswer,
} from "@shared/index.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";

describe("AGENT_AVATAR_COLORS", () => {
  it("is the seven palette hues, in token order", () => {
    expect([...AGENT_AVATAR_COLORS]).toEqual(["red", "orange", "green", "blue", "violet", "pink", "teal"]);
  });
});

describe("AGENT_ROLE_TEMPLATE_KEYS", () => {
  it("is the six templates, General first and the actor last, in the order the dialog shows them (inner#2322)", () => {
    expect([...AGENT_ROLE_TEMPLATE_KEYS]).toEqual(["general", "screenwriter", "director", "art_director", "storyboard_artist", "character"]);
  });
});

describe("agentAvatarSchema", () => {
  it("accepts the default avatar", () => {
    expect(agentAvatarSchema.parse({ kind: "default" })).toEqual({ kind: "default" });
  });

  it("accepts a single emoji, including one joined from several code points", () => {
    expect(agentAvatarSchema.parse({ kind: "emoji", emoji: "😀" })).toEqual({ kind: "emoji", emoji: "😀" });
    expect(agentAvatarSchema.safeParse({ kind: "emoji", emoji: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}" }).success).toBe(true);
    expect(agentAvatarSchema.safeParse({ kind: "emoji", emoji: "❤️" }).success).toBe(true);
  });

  it("accepts an uploaded picture by its URL", () => {
    const url = "https://cdn.test.invalid/avatar.png";
    expect(agentAvatarSchema.parse({ kind: "image", url })).toEqual({ kind: "image", url });
  });

  it("refuses an image avatar whose url is not a URL", () => {
    expect(agentAvatarSchema.safeParse({ kind: "image", url: "not a url" }).success).toBe(false);
  });

  it("refuses an emoji avatar without its emoji, and an unknown kind", () => {
    expect(agentAvatarSchema.safeParse({ kind: "emoji" }).success).toBe(false);
    expect(agentAvatarSchema.safeParse({ kind: "gif", url: "https://cdn.test.invalid/a.gif" }).success).toBe(false);
  });
});

describe("agentRoleSchema", () => {
  it.each(["general", "screenwriter", "director", "art_director", "storyboard_artist"])(
    "accepts the template %s with the text copied from it",
    (template) => {
      expect(agentRoleSchema.parse({ template, prompt: "Lead with the page." })).toEqual({ template, prompt: "Lead with the page." });
    },
  );

  it("accepts an emptied text, which leaves the Agent with no role section", () => {
    expect(agentRoleSchema.parse({ template: "director", prompt: "" })).toEqual({ template: "director", prompt: "" });
    expect(agentRoleSchema.parse({ template: "general", prompt: "  \n " })).toEqual({ template: "general", prompt: "" });
  });

  it("trims the text", () => {
    expect(agentRoleSchema.parse({ template: "general", prompt: "  Be my editor.\n" }).prompt).toBe("Be my editor.");
  });

  it("accepts a text of exactly 12000 characters and refuses one character more", () => {
    expect(AGENT_ROLE_PROMPT_MAX_CHARS).toBe(12000);
    expect(agentRoleSchema.safeParse({ template: "general", prompt: "a".repeat(12000) }).success).toBe(true);
    expect(agentRoleSchema.safeParse({ template: "general", prompt: "a".repeat(12001) }).success).toBe(false);
  });

  it("refuses a role without its template, a null template and a key outside the five", () => {
    expect(agentRoleSchema.safeParse({ prompt: "Be a critic." }).success).toBe(false);
    expect(agentRoleSchema.safeParse({ template: null, prompt: "Be a critic." }).success).toBe(false);
    expect(agentRoleSchema.safeParse({ template: "producer", prompt: "x" }).success).toBe(false);
    expect(agentRoleSchema.safeParse({ template: "custom", prompt: "x" }).success).toBe(false);
  });

  it("refuses a role without its text", () => {
    expect(agentRoleSchema.safeParse({ template: "general" }).success).toBe(false);
  });

  it("refuses the earlier shapes: the general kind, a preset key and a role of the user's own", () => {
    expect(agentRoleSchema.safeParse({ kind: "general" }).success).toBe(false);
    expect(agentRoleSchema.safeParse({ kind: "preset", key: "director" }).success).toBe(false);
    expect(agentRoleSchema.safeParse({ kind: "custom", prompt: "Be a critic." }).success).toBe(false);
  });
});

describe("agentProfileSchema", () => {
  const profile = {
    avatar: { kind: "default" },
    role: { template: "general", prompt: "Make two or three takes." },
    avatarColor: "teal",
    uploadingAvatar: false,
  };

  it("accepts what a list row carries about the Agent", () => {
    expect(agentProfileSchema.parse(profile)).toEqual(profile);
  });

  it.each(["red", "orange", "green", "blue", "violet", "pink", "teal"])("accepts the palette colour %s", (avatarColor) => {
    expect(agentProfileSchema.safeParse({ ...profile, avatarColor }).success).toBe(true);
  });

  it("refuses a colour outside the palette, and a hex value", () => {
    expect(agentProfileSchema.safeParse({ ...profile, avatarColor: "yellow" }).success).toBe(false);
    expect(agentProfileSchema.safeParse({ ...profile, avatarColor: "#ff0000" }).success).toBe(false);
  });

  it("refuses a row whose role has no template", () => {
    expect(agentProfileSchema.safeParse({ ...profile, role: { prompt: "x" } }).success).toBe(false);
  });

  it("requires whether an upload is under way", () => {
    const { uploadingAvatar: _dropped, ...withoutUploading } = profile;
    expect(agentProfileSchema.safeParse(withoutUploading).success).toBe(false);
  });
});

describe("chatCreateConversationSchema", () => {
  it("still accepts a body naming only the project", () => {
    expect(chatCreateConversationSchema.parse({ project_id: projectId })).toEqual({ project_id: projectId });
  });

  it("accepts a name, an emoji and a role", () => {
    const body = {
      project_id: projectId,
      title: "Writer",
      avatar_emoji: "✍️",
      role: { template: "screenwriter", prompt: "In this conversation you work as the user's screenwriter." },
    };
    expect(chatCreateConversationSchema.parse(body)).toEqual(body);
  });

  it("trims the name and refuses one that is only spaces or past the column", () => {
    expect(chatCreateConversationSchema.parse({ project_id: projectId, title: "  Ann  " }).title).toBe("Ann");
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, title: "   " }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, title: "a".repeat(201) }).success).toBe(false);
  });

  it("refuses an emoji that is too long, text, or two emoji", () => {
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "😀".repeat(17) }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "a".repeat(17) }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "hello" }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "😀😀" }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "" }).success).toBe(false);
  });

  it("refuses a role outside the contract", () => {
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, role: { template: "producer", prompt: "x" } }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, role: { prompt: "x" } }).success).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, role: { template: null, prompt: "x" } }).success).toBe(false);
    expect(
      chatCreateConversationSchema.safeParse({ project_id: projectId, role: { template: "general", prompt: "a".repeat(12001) } }).success,
    ).toBe(false);
    expect(chatCreateConversationSchema.safeParse({ project_id: projectId, role: { kind: "custom", prompt: "x" } }).success).toBe(false);
  });
});

describe("chatUpdateConversationSchema", () => {
  it("accepts a rename on its own, as before", () => {
    expect(chatUpdateConversationSchema.parse({ project_id: projectId, title: "New" })).toEqual({ project_id: projectId, title: "New" });
  });

  it("accepts a new emoji, and null to restore the default avatar", () => {
    expect(chatUpdateConversationSchema.parse({ project_id: projectId, avatar_emoji: "🎬" }).avatar_emoji).toBe("🎬");
    expect(chatUpdateConversationSchema.parse({ project_id: projectId, avatar_emoji: null }).avatar_emoji).toBeNull();
  });

  it("accepts a role from each template, its text rewritten or emptied", () => {
    for (const role of [
      { template: "general", prompt: "Be a critic." },
      { template: "director", prompt: "" },
      { template: "storyboard_artist", prompt: "In this conversation you work as the user's storyboard artist." },
    ]) {
      expect(chatUpdateConversationSchema.parse({ project_id: projectId, role }).role).toEqual(role);
    }
  });

  it("refuses the earlier role shapes", () => {
    expect(chatUpdateConversationSchema.safeParse({ project_id: projectId, role: { kind: "general" } }).success).toBe(false);
    expect(chatUpdateConversationSchema.safeParse({ project_id: projectId, role: { kind: "custom", prompt: "x" } }).success).toBe(false);
  });

  it("refuses a body that changes nothing", () => {
    expect(chatUpdateConversationSchema.safeParse({ project_id: projectId }).success).toBe(false);
  });

  it("refuses a body without the project", () => {
    expect(chatUpdateConversationSchema.safeParse({ title: "New" }).success).toBe(false);
  });

  it("refuses an emoji that is too long", () => {
    expect(chatUpdateConversationSchema.safeParse({ project_id: projectId, avatar_emoji: "😀".repeat(17) }).success).toBe(false);
  });
});

describe("chatMoveConversationSchema", () => {
  it("accepts a place before another conversation", () => {
    expect(chatMoveConversationSchema.parse({ project_id: projectId, before_id: otherId })).toEqual({
      project_id: projectId,
      before_id: otherId,
    });
  });

  it("accepts null, meaning the bottom of the list", () => {
    expect(chatMoveConversationSchema.parse({ project_id: projectId, before_id: null })).toEqual({
      project_id: projectId,
      before_id: null,
    });
  });

  it("refuses a body that leaves out where to go", () => {
    expect(chatMoveConversationSchema.safeParse({ project_id: projectId }).success).toBe(false);
  });

  it("refuses a before_id that is not a uuid, and a missing project", () => {
    expect(chatMoveConversationSchema.safeParse({ project_id: projectId, before_id: "top" }).success).toBe(false);
    expect(chatMoveConversationSchema.safeParse({ before_id: otherId }).success).toBe(false);
  });
});

describe("chatConversationsQuerySchema, paging by position in the user's order", () => {
  it("accepts a cursor of sort order and id, a negative order included", () => {
    // A new Agent goes above the top one at the smallest order minus one, so
    // orders below zero are ordinary.
    const parsed = chatConversationsQuerySchema.parse({
      project_id: projectId,
      limit: "2",
      after_sort_order: "-3",
      after_id: otherId,
    });
    expect(parsed).toEqual({ project_id: projectId, limit: 2, after_sort_order: -3, after_id: otherId });
  });

  it("refuses half a cursor", () => {
    expect(chatConversationsQuerySchema.safeParse({ project_id: projectId, after_sort_order: "1" }).success).toBe(false);
    expect(chatConversationsQuerySchema.safeParse({ project_id: projectId, after_id: otherId }).success).toBe(false);
  });

  it("refuses a sort order that is not an integer", () => {
    expect(chatConversationsQuerySchema.safeParse({ project_id: projectId, after_sort_order: "1.5", after_id: otherId }).success).toBe(false);
  });
});

describe("chatAgentStatusAnswerSchema", () => {
  it("carries the three groups of conversation ids and the turns paused at a read", () => {
    const answer = { running_ids: [projectId], awaiting_ids: [otherId], unread_ids: [], awaiting_read_ids: [otherId], offline_ids: [otherId] };
    expect(chatAgentStatusAnswerSchema.parse(answer)).toEqual(answer);
  });

  it("requires the turns paused at a read, which the page answers from (inner#2258)", () => {
    expect(chatAgentStatusAnswerSchema.safeParse({ running_ids: [], awaiting_ids: [], unread_ids: [] }).success).toBe(false);
  });

  it("refuses an answer missing a group", () => {
    expect(chatAgentStatusAnswerSchema.safeParse({ running_ids: [], awaiting_ids: [] }).success).toBe(false);
  });
});

describe("ChatSyncAnswer", () => {
  it("says whether this sync moved the read mark", () => {
    expectTypeOf<ChatSyncAnswer>().toHaveProperty("read_advanced").toEqualTypeOf<boolean>();
  });
});

describe("chatConversationsQuerySchema", () => {
  const cursorAt = (sortOrder: string): Record<string, string> => ({ project_id: projectId, after_sort_order: sortOrder, after_id: otherId });

  it("refuses a list without its project, since the order is only defined inside one", () => {
    expect(chatConversationsQuerySchema.safeParse({}).success).toBe(false);
    expect(chatConversationsQuerySchema.safeParse({ project_id: projectId }).success).toBe(true);
  });

  it("takes a cursor order at either end of the column's integer range and refuses one past it", () => {
    expect(chatConversationsQuerySchema.safeParse(cursorAt("2147483647")).success).toBe(true);
    expect(chatConversationsQuerySchema.safeParse(cursorAt("-2147483648")).success).toBe(true);
    expect(chatConversationsQuerySchema.safeParse(cursorAt("2147483648")).success).toBe(false);
    expect(chatConversationsQuerySchema.safeParse(cursorAt("-2147483649")).success).toBe(false);
    expect(chatConversationsQuerySchema.safeParse(cursorAt("1e20")).success).toBe(false);
  });
});
