// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared API request schemas.
 *
 * These Zod schemas define the contract between frontend and backend.
 * Both sides import from here to ensure type consistency.
 *
 * Convention: schema name = `{resource}{Action}Schema`
 * Inferred type: `{Resource}{Action}Input`
 */

import { fromNodeIdsOf } from "@shared/canvas/from-node.js";
import { creditAmountFormatQuerySchema } from "@shared/credit-amount.js";

import { z } from "zod";
import { BASE64URL_32_BYTES } from "@shared/desktop-bridge.js";
import { routeSchema } from "@shared/schemas/route.js";
import { draftInfoSchema } from "@shared/draft.js";
import { poseSceneSchema } from "@shared/canvas/pose.js";
import { agentAvatarEmojiSchema, agentRoleSchema } from "@shared/schemas/agent-profile.js";
import { AGENT_RUNS_ON, localComputerSchema, type LocalComputer } from "@shared/schemas/local-agent.js";
import {
  BILLING_PERIODS,
  SUBSCRIBABLE_MEMBERSHIP_TIERS,
} from "@shared/types/membership.js";

import { askUserAnswerSchema } from "@shared/agent/ask-user.js";
import { GENERATION_SOURCES } from "@shared/types/project-activity.js";
import { OUTPUT_COUNT_TASK_TYPES, OUTPUT_COUNTS } from "@shared/output-count.js";
import { SpaceTypeSchema } from "@shared/types/space.js";
import { SPACE_NAME_MAX_LEN } from "@shared/types/space-rpc.js";
import { parseAttribution, type Attribution } from "@shared/analytics/attribution.js";
import { REQUEST_SHAPE_PARAMS } from "@shared/api/error-reason.js";
import { readCanvasSchema } from "@shared/types/read-canvas.js";
import { THREE_D_GENERATION_MODES } from "@shared/types/model-catalog.js";
import { SCENE_GENERATION_ORIGINS } from "@shared/types/scene-generation-proposal.js";
import { SCENE_OBJECT_NAME_MAX } from "@shared/scene.js";
import type { NodeMediaFields } from "@shared/canvas/node-media.js";
import { currentModelName } from "@shared/canvas/retired-models.js";
import { annotationChipSnapshotSchema } from "@shared/annotation-assignment.js";

// ── Auth ─────────────────────────────────────────────────────────────

/**
 * The one form an address is stored and compared in: casing and surrounding
 * space do not change which mailbox it names, so one mailbox is one account.
 * @param email - The address as typed or as a provider reported it.
 * @returns The trimmed, lower-cased address.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * An email address field, returned in its normalized form; at most 254
 * characters (RFC 3696 erratum 1690).
 */
export const emailSchema = z.string().transform(normalizeEmail).pipe(z.email().max(254));

/**
 * Campaign source a browser recorded before sign-up (inner#1442 §4.5), read
 * with `parseAttribution`, which drops whatever is malformed and keeps only
 * text the store can hold: a bad source must never fail the sign-up it rides on.
 */
const attributionField = z.unknown().optional().transform(parseAttribution);

/**
 * The same campaign source posted as JSON form text; text that is not JSON
 * counts as no source.
 * @param text - The posted form field.
 * @returns The cleaned source, or null.
 */
function attributionFromText(text: string | undefined): Attribution | null {
  if (text === undefined) return null;
  try {
    return parseAttribution(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * The longest referral code text any request carries (inner#1868): room for a
 * code with stray spaces, well short of a pasted link. Inputs stop at it too,
 * so too-long text gets the field's own refusal.
 */
export const REFERRAL_CODE_INPUT_MAX = 40;

/** How many channels a promoter application lists (inner#1868 §7). */
export const PROMOTER_CHANNELS_MAX = 10;

/** The longest one channel of a promoter application may be. */
export const PROMOTER_CHANNEL_INPUT_MAX = 200;

/** The longest the promotion plan of a promoter application may be. */
export const PROMOTER_PLAN_INPUT_MAX = 2000;

/** Where a sign-up's referral code came from: a share link, or typed by the user. */
export const SIGNUP_REFERRAL_SOURCES = ["signup_link", "signup_typed"] as const;
export type SignupReferralSource = (typeof SIGNUP_REFERRAL_SOURCES)[number];

/**
 * A referral code a sign-up carries (inner#1868): from a share link, or typed.
 * Blank means none; the server parses the code itself.
 */
const signupReferralFields = {
  referralCode: z.string().max(REFERRAL_CODE_INPUT_MAX).optional(),
  referralSource: z.enum(SIGNUP_REFERRAL_SOURCES).optional(),
};

export const registerSchema = z.object({
  email: emailSchema,
  password: z.string().min(8),
  attribution: attributionField,
  ...signupReferralFields,
});
export type RegisterInput = z.infer<typeof registerSchema>;

/** The code a user types to finish an email sign-up (#287). */
export const SIGNUP_CODE_REGEX = /^\d{6}$/;
export const signupVerifySchema = z.object({
  code: z.string().regex(SIGNUP_CODE_REGEX),
  attribution: attributionField,
});
export type SignupVerifyInput = z.infer<typeof signupVerifySchema>;

/**
 * Slug-format rule for a studio URL handle (the `/studio/{slug}` segment).
 *
 * Lowercase ASCII; must start with a letter; hyphen-separated alnum
 * segments only (no leading/trailing/double hyphen). Length 6–39 so it
 * fits the `studios.slug varchar(40)` column with margin. Shared so the
 * frontend slug-setup input validates identically to the server.
 */
export const SLUG_REGEX = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * Slugs nobody may claim, because the product needs the name for itself or
 * the word would let a studio impersonate the platform.
 *
 * A studio slug is a namespace claim — it becomes `/studio/{slug}`, and for a
 * personal studio it doubles as the user's `@handle` — so this cannot be a
 * frontend courtesy: a request sent straight to the API has to be refused too.
 * It is enforced on the internal `studioSlug` fragment that every write path
 * validates against, rather than in each service where a new path could
 * forget it.
 *
 * Contents are a product/legal matter and belong to whoever owns naming
 * policy; this is the mechanism plus the list as it stood. Note that entries
 * shorter than the 6-character minimum can never reach this check — the length
 * rule refuses them first — so they are redundant here.
 */
export const RESERVED_STUDIO_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "app",
  "www",
  "studio",
  "project",
  "collection",
  "breatic",
  "orime",
  "login",
  "settings",
]);

/**
 * Studio slug length bounds: long enough to be a meaningful handle, short
 * enough to fit `studios.slug varchar(40)` with margin. Exported so the
 * frontend's live input hint counts to the same numbers the server enforces.
 */
export const STUDIO_SLUG_BOUNDS = { min: 6, max: 39 } as const;

/**
 * The one studio-slug rule: character shape, length, and reserved words.
 *
 * Every schema that accepts a slug composes this, so the three write paths
 * (personal-studio setup, team-studio creation, studio rename) cannot drift
 * apart — and a fourth added later inherits the rule by construction. Failure
 * messages are stable codes the frontend maps to localised copy.
 */
const studioSlug = z
  .string()
  .min(STUDIO_SLUG_BOUNDS.min)
  .max(STUDIO_SLUG_BOUNDS.max)
  .regex(SLUG_REGEX, "slug_invalid_format")
  .refine((value) => !RESERVED_STUDIO_SLUGS.has(value), "slug_reserved");

/**
 * `POST /auth/setup-studio` body — the second registration step. The
 * authenticated (but studio-less) user picks the slug for their personal
 * studio; the server validates it here and re-checks uniqueness against
 * `studios.slug` before creating the studio.
 */
export const setupStudioSchema = z.object({
  slug: studioSlug,
});
export type SetupStudioInput = z.infer<typeof setupStudioSchema>;

/** A studio's name, which is also its members' display name (the `studios.name` column). */
export const STUDIO_NAME_MAX_CHARS = 255;

/**
 * `POST /api/v1/studios` body — create a team studio. The authenticated user
 * picks a display name + a globally-unique slug (handle); the server validates
 * it here and enforces uniqueness via the `studios_slug_idx` unique index.
 * Name and slug are independent (the user types both — option C).
 */
export const createTeamStudioSchema = z.object({
  name: z.string().trim().min(1).max(STUDIO_NAME_MAX_CHARS),
  slug: studioSlug,
});
export type CreateTeamStudioInput = z.infer<typeof createTeamStudioSchema>;

/**
 * `PATCH /api/v1/studio/:slug` body — edit a studio's display name, URL slug,
 * or bio. Admin-only; every field is optional so the settings form can send
 * only what changed, but an entirely empty patch is refused rather than
 * treated as a successful no-op (it means the client sent nothing to apply).
 *
 * `bio` accepts the empty string, which clears it — distinct from omitting the
 * field, which leaves it untouched. Its 500-character ceiling is an interface
 * contract matching the column, not a tunable.
 */
export const updateStudioSchema = z
  .object({
    name: z.string().trim().min(1).max(STUDIO_NAME_MAX_CHARS).optional(),
    slug: studioSlug.optional(),
    bio: z.string().max(500).optional(),
  })
  .refine(
    (patch) => Object.values(patch).some((v) => v !== undefined),
    "empty_patch",
  );
export type UpdateStudioInput = z.infer<typeof updateStudioSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string(),
});
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * The form the sign-in and sign-up pages post to start a full-page Google
 * sign-in (inner#2157). Every field is form text: `attribution` is the
 * campaign source as JSON, read like the email sign-up's, `locale` the page's
 * language.
 */
export const googleBeginSchema = z.object({
  page: z.enum(["login", "register"]),
  next: z.string().max(2048).optional(),
  locale: z.string().max(35).optional(),
  attribution: z.string().optional().transform(attributionFromText),
  ...signupReferralFields,
});
export type GoogleBeginInput = z.infer<typeof googleBeginSchema>;

const base64Url32 = z.string().regex(BASE64URL_32_BYTES);

/**
 * The desktop client's sign-in through the system browser (inner#2041). The browser,
 * signed in, asks for a one-time code bound to the challenge the client made.
 */
export const desktopHandoffSchema = z.object({ challenge: base64Url32 });

/**
 * The client page trades the code and the verifier behind the challenge for a
 * session. The verifier's length follows RFC 7636 §4.1; any other content is a
 * wrong verifier, answered like one.
 */
export const desktopExchangeSchema = z.object({ code: base64Url32, verifier: z.string().min(43).max(128) });

// ── Chat ─────────────────────────────────────────────────────────────

/** Longer than any node or file id; the id is stored with the message. */
const ATTACHED_CHIP_ID_MAX = 128;

/**
 * One item attached to a chat message: a piece of the canvas or of a Document
 * the user added to the agent, or a file picked with the attach button. The
 * snapshot is taken when it is attached; later edits to the Space do not
 * reach it.
 */
export const chatAttachedChipSchema = z
  .object({
    /** Made up for the item: from the picked node ids, or fresh for a file. */
    id: z.string().max(ATTACHED_CHIP_ID_MAX),
    type: z.enum(["canvas", "image", "video", "audio", "text", "annotation"]),
    /** Display name for the chip; LLM context renders this as the section title. Same cap as an upload's file name. */
    name: z.string().max(255),
    /** A canvas piece's `{ nodes, edges }`; a file's `{ url }` or `{ text }`; a Document's text as `{ text }`, or its picture, video or audio as `{ url, name?, caption? }`; an annotation's `AnnotationChipSnapshot` (inner#2413). */
    data_snapshot: z.record(z.string(), z.unknown()),
  })
  .superRefine((chip, ctx) => {
    // Only the annotation snapshot has a shape both sides read: the page opens the annotation from it again.
    if (chip.type !== "annotation") return;
    const parsed = annotationChipSnapshotSchema.safeParse(chip.data_snapshot);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: ["data_snapshot", ...issue.path], message: issue.message });
    }
  });
export type ChatAttachedChip = z.infer<typeof chatAttachedChipSchema>;

/** One of the project's Spaces, as the agent is told about it (inner#1413). */
const chatSpaceSchema = z.object({
  id: z.string().min(1),
  name: z.string().max(SPACE_NAME_MAX_LEN),
  kind: SpaceTypeSchema,
});

/** A count of things sent or left out. */
const count = z.number().int().nonnegative();

/**
 * What was done to fit a read canvas into the limit, each counted in what was
 * sent. A canvas that fits whole has every reduction at zero. A page from
 * before inner#2258 also sends `selected_attached`, which is dropped.
 */
const chatCanvasDetailSchema = z
  .object({
    /** Nodes the user has selected; a selected group counts its members. */
    selected_total: count,
    /** The selected nodes that went whole. */
    selected_whole: count,
    /** Whether any node went as a slim entry; a group's slim entry is its name only. */
    slim: z.boolean(),
    /** How many texts end with the cut marker. */
    texts_cut: count,
    /** Nodes that are not groups and show only their id, type, name and group. */
    names_only: count,
    edges_not_listed: count,
    /** Nodes that are not groups and are left out. */
    nodes_not_listed: count,
    groups_not_listed: count,
  })
  .refine((d) => d.selected_whole <= d.selected_total, {
    message: "selected_whole exceeds selected_total",
  });

/**
 * One top-level block of an open document, in the order its `<!-- b:N -->`
 * marker numbers it (inner#1509). `text` is what the block's words read as
 * without Markdown, the text a proposal quotes and is checked against; a block
 * cut at the limit sends none, since it cannot be proposed on.
 */
export const chatDocumentBlockSchema = z
  .object({
    id: z.string().min(1),
    /** The BlockNote block type, so the nearest heading above a block can be found. */
    type: z.string().min(1),
    text: z.string(),
    /** Whether the block holds something Markdown cannot carry, such as colours, alignment, underlining, column widths, merged cells or comments. */
    lossy: z.boolean(),
    partial: z.boolean(),
  })
  .refine((b) => !b.partial || b.text === "", { message: "a partial block carries no text", path: ["text"] });

/** The longest node name a message names a selected node by; an upload's file name is held to the same. */
export const SELECTED_NODE_NAME_MAX = 255;

/**
 * One node the user has selected on the current canvas, as a message names it
 * (inner#2258): by id, name and type only. What it holds is read with the
 * read tool when the agent needs it.
 */
const chatSelectedNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().max(SELECTED_NODE_NAME_MAX),
  type: z.string().min(1),
});

/**
 * Where the user is on the current Timeline (inner#1451): the playhead, and
 * the clip selected there by id, name, kind and the seconds it plays.
 */
const timelineViewSchema = z
  .object({
    playhead_seconds: z.number().finite().min(0),
    selected_clip: z
      .object({
        id: z.string().min(1),
        name: z.string().max(SELECTED_NODE_NAME_MAX),
        kind: z.enum(["video", "image", "audio", "text", "web-animation"]),
        seconds: z.tuple([z.number().finite().min(0), z.number().finite().min(0)]),
      })
      .strict()
      .refine((clip) => clip.seconds[1] >= clip.seconds[0], { message: "a clip ends at or after its start", path: ["seconds"] })
      .optional(),
  })
  .strict();

/** A range of a document's blocks, counted by the `<!-- b:N -->` markers it is read with. */
const blockRangeSchema = z
  .object({ from: z.number().int().min(1), to: z.number().int().min(1).optional() })
  .strict()
  .refine((range) => range.to === undefined || range.to >= range.from, {
    message: "a block range ends at or after its start",
    path: ["to"],
  });

/**
 * A span of a Timeline in seconds (inner#1451): the clips that play in it,
 * from its start up to its end, or to the Timeline's end when it names none.
 */
const secondsSpanSchema = z
  .object({ from: z.number().finite().min(0), to: z.number().finite().optional() })
  .strict()
  .refine((span) => span.to === undefined || span.to > span.from, {
    message: "a span of seconds ends after its start",
    path: ["to"],
  });

/**
 * The agent's request to read Spaces (inner#1552): which, and of each the
 * whole or a part. How many node ids one Space may name, that each Space is
 * named once, and whether each id is in this turn's list, are checked by the
 * tool, which holds the config and the list. A call stored while the user was asked to agree carries why
 * (`reason`); nobody is asked now (inner#2258), so a new call need not.
 */
export const spaceRequestInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
    spaces: z
      .array(
        z
          .object({
            id: z.string().min(1),
            blocks: blockRangeSchema.optional(),
            node_ids: z.array(z.string().min(1)).min(1).optional(),
            seconds: secondsSpanSchema.optional(),
          })
          .strict()
          .refine((space) => [space.blocks, space.node_ids, space.seconds].filter((part) => part !== undefined).length <= 1, {
            message: "a Space is asked for by blocks, by nodes or by seconds, one of them",
          }),
      )
      .min(1),
  })
  .strict();

/** The part of a Space a read answers: the range or the nodes asked for, repeated. */
const sharedPartSchema = z.union([
  z.object({ blocks: blockRangeSchema }).strict(),
  z.object({ node_ids: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ seconds: secondsSpanSchema }).strict(),
]);

/**
 * How far a read Timeline's listing went (inner#1451): every clip in full,
 * every clip brief, or brief and stopped at the start of the first clip left
 * out, where the model reads on from. Counted over the span read.
 */
const timelineListingSchema = z
  .object({
    detail: z.enum(["full", "brief"]),
    clips_total: count,
    clips_listed: count,
    listed_until_seconds: z.number().finite().min(0).optional(),
  })
  .strict()
  .refine((t) => t.clips_listed <= t.clips_total, { message: "no more clips are listed than there are", path: ["clips_listed"] })
  .refine((t) => (t.clips_listed < t.clips_total) === (t.listed_until_seconds !== undefined), {
    message: "a listing that stopped says where, and only then",
    path: ["listed_until_seconds"],
  });

const sharedReadSpaceSchema = chatSpaceSchema
  .extend({
    state: z.literal("read"),
    part: sharedPartSchema.optional(),
    content: z.string(),
    total_chars: count,
    detail: chatCanvasDetailSchema.optional(),
    /**
     * How many readable blocks the document has, the last marker's N: always
     * for a range asked for, and for a whole document from a page that says it
     * (inner#2258), so a read cut short tells how far the document goes.
     */
    blocks_total: count.optional(),
    /** How many of the nodes asked for are no longer there; only for nodes asked for. */
    nodes_missing: count.optional(),
    /**
     * A read document's blocks, the ones its content shows (inner#2258): a
     * document proposal is checked against them. Kept apart from what the
     * model reads, so the read is not sent twice.
     */
    blocks: z.array(chatDocumentBlockSchema).optional(),
    /**
     * A read canvas's node fields (inner#2039): a canvas proposal on existing
     * nodes is checked against them. Kept apart from what the model reads.
     */
    canvas: readCanvasSchema.optional(),
    /** How far a read Timeline's listing went (inner#1451); with a Timeline and nothing else. */
    timeline: timelineListingSchema.optional(),
  })
  .refine((s) => s.canvas === undefined || s.kind === "canvas", {
    message: "a canvas record comes with a canvas and nothing else",
    path: ["canvas"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => (s.kind === "canvas") === (s.detail !== undefined), {
    message: "a read canvas carries detail and nothing else does",
    path: ["detail"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => (s.kind === "timeline") === (s.timeline !== undefined), {
    message: "a read Timeline carries its listing and nothing else does",
    path: ["timeline"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => (s.kind === "document") === (s.blocks !== undefined), {
    message: "a read document carries blocks and nothing else does",
    path: ["blocks"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => (s.part === undefined || !("blocks" in s.part) || s.blocks_total !== undefined), {
    message: "a range of blocks comes with a block count",
    path: ["blocks_total"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => s.blocks_total === undefined || s.kind === "document", {
    message: "a block count comes with a document and nothing else",
    path: ["blocks_total"],
    params: REQUEST_SHAPE_PARAMS,
  })
  .refine((s) => (s.part !== undefined && "node_ids" in s.part) === (s.nodes_missing !== undefined), {
    message: "a missing-node count comes with nodes asked for and nothing else",
    path: ["nodes_missing"],
    params: REQUEST_SHAPE_PARAMS,
  });

/**
 * One requested Space as the browser read it. Only a read Space carries
 * content; a Space gone from the project list has no name or kind to give.
 */
export const sharedSpaceSchema = z.discriminatedUnion("state", [
  sharedReadSpaceSchema,
  chatSpaceSchema.extend({ state: z.literal("unreadable"), part: sharedPartSchema.optional() }),
  chatSpaceSchema.extend({ state: z.literal("timed_out"), part: sharedPartSchema.optional() }),
  chatSpaceSchema.extend({ state: z.literal("failed"), part: sharedPartSchema.optional() }),
  z.object({
    id: z.string().min(1),
    state: z.literal("gone"),
    part: sharedPartSchema.optional(),
    name: z.string().max(SPACE_NAME_MAX_LEN).optional(),
    kind: SpaceTypeSchema.optional(),
  }),
]);

/**
 * The page's answer to the agent's request to read Spaces: each Space as it
 * was read. The page reads without asking the user (inner#2258), so there is
 * nothing to decline; the `decision` a page from before it still sends is
 * dropped, and a decline, which carries no Spaces, is refused.
 */
export const spaceRequestAnswerSchema = z.object({
  toolCallId: z.string().min(1),
  spaces: z.array(sharedSpaceSchema),
});

export const chatMessageSchema = z.object({
  /**
   * The message's id, made by the page when the user pressed send and sent
   * again unchanged on a resend (inner#1717): the queue answers a resend it
   * has seen as a duplicate, and the user row it opens a run with, or the
   * reply part it is taken in as, is keyed by it. Required
   * on a new message; a card's answer carries none.
   */
  id: z.string().uuid().optional(),
  /** What the user wrote; empty when the request carries `answer` instead. */
  message: z.string(),
  project_id: z.string().uuid(),
  /**
   * Which conversation this message belongs to. The client holds it — that is
   * what lets two browser tabs sit on two conversations without either one
   * landing a message in the other. Required: opening chat always hands the
   * client a conversation, so a message without one is a client that skipped
   * that step. The server verifies the conversation is this user's, in this
   * project, and not deleted, before writing anything to it.
   */
  conversation_id: z.string().uuid(),
  /**
   * The items in the composer's tray when the message was sent: files
   * picked with the attach button and pieces of the canvas added to the
   * agent. Defaults to `[]` for callers with no tray. The server puts them
   * in front of the message, one section per item.
   */
  attached_chips: z.array(chatAttachedChipSchema).default([]),
  /**
   * The IANA time zone the user's browser reports, so the agent can tell
   * them what time it is where they are. Optional: a turn without one is told
   * the time in UTC and that the zone is unknown. The length cap matches the
   * credit purchase's `time_zone`.
   */
  time_zone: z.string().min(1).max(64).optional(),
  /**
   * The model the user has picked for this conversation (#1363). Absent
   * from a page that predates the picker, which is answered by the
   * conversation's own model.
   */
  model: z.string().min(1).max(100).optional(),
  /**
   * The project's Spaces, the current one first and the rest newest first,
   * cut to the list limit; `spaces_total` is how many there were before the
   * cut. Sent on every turn.
   */
  spaces: z.array(chatSpaceSchema).optional(),
  spaces_total: z.number().int().nonnegative().optional(),
  /**
   * The Space whose tab is showing (inner#2258), by id; it is in `spaces`.
   * No Space content goes with a message: the agent reads what it needs.
   */
  current_space_id: z.string().min(1).optional(),
  /**
   * The nodes selected on the current Space when it is a canvas, a selected
   * group with its members, cut to the configured number by the page; absent
   * when nothing is selected or the current Space is not a canvas.
   */
  selected_nodes: z.array(chatSelectedNodeSchema).optional(),
  /** How many nodes were selected before the cut, beside `selected_nodes`. */
  selected_nodes_total: z.number().int().nonnegative().optional(),
  /**
   * The objects selected in the current Space when it is a 3D Space this page
   * has open, by id and name, cut to the same number as `selected_nodes`
   * (inner#2488). Only a local Agent, which can read and change them, is told.
   */
  selected_objects: z.array(z.object({ id: z.string().min(1), name: z.string().max(SCENE_OBJECT_NAME_MAX) })).optional(),
  /** How many objects were selected before the cut, beside `selected_objects`. */
  selected_objects_total: z.number().int().nonnegative().optional(),
  /**
   * Where the user is on the current Space when it is a Timeline
   * (inner#1451): the playhead, and the clip selected there, if any. Absent
   * when this page has not opened the Timeline.
   */
  timeline_view: timelineViewSchema.optional(),
  /**
   * The open Space's content, as a page from before inner#2258 sent it. Read
   * only to be refused: an object schema drops a field it does not name, and
   * such a page would be answered as if it had sent no Space at all.
   */
  current_space: z.unknown().optional(),
  /**
   * The user's answers to a questionnaire the agent is waiting on
   * (inner#1542). A request carrying it resumes the turn that asked, adds no
   * message of the user's, and has an empty `message`.
   */
  answer: askUserAnswerSchema.optional(),
  /**
   * The user's answer to the agent's request to read Spaces (inner#1552),
   * resuming the turn that asked the way `answer` does.
   */
  shared_spaces: spaceRequestAnswerSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.current_space !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["current_space"],
      message: "A message names the current Space by id and carries no Space content.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  const current = value.current_space_id === undefined ? undefined : value.spaces?.find((s) => s.id === value.current_space_id);
  if (value.current_space_id !== undefined && current === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["current_space_id"],
      message: "The current Space is one of the Spaces listed.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  if (value.timeline_view !== undefined && current?.kind !== "timeline") {
    ctx.addIssue({
      code: "custom",
      path: ["timeline_view"],
      message: "Where the user is on a Timeline comes only with a current Timeline.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  if (value.selected_nodes !== undefined && current?.kind !== "canvas") {
    ctx.addIssue({
      code: "custom",
      path: ["selected_nodes"],
      message: "Selected nodes come only with a current canvas.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  if (value.selected_objects !== undefined && current?.kind !== "3d") {
    ctx.addIssue({
      code: "custom",
      path: ["selected_objects"],
      message: "Selected objects come only with a current 3D Space.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  if (value.answer === undefined && value.shared_spaces === undefined && value.message.length === 0) {
    ctx.addIssue({ code: "custom", path: ["message"], message: "A message needs words." });
  }
  if (value.answer === undefined && value.shared_spaces === undefined && value.id === undefined) {
    ctx.addIssue({ code: "custom", path: ["id"], message: "A new message carries its id.", params: REQUEST_SHAPE_PARAMS });
  }
  if (value.answer !== undefined && value.message.length > 0) {
    ctx.addIssue({ code: "custom", path: ["message"], message: "An answer to a questionnaire carries no message." });
  }
  if (value.shared_spaces !== undefined && value.message.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ["shared_spaces"],
      message: "An answer to a request to read Spaces carries no message.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
  if (value.shared_spaces !== undefined && value.answer !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["shared_spaces"],
      message: "A request answers one card at a time.",
      params: REQUEST_SHAPE_PARAMS,
    });
  }
}).transform(({ current_space: _refused, ...message }) => message);
export type ChatMessageInput = z.infer<typeof chatMessageSchema>;
export type ChatSpace = z.infer<typeof chatSpaceSchema>;
export type ChatSelectedNode = z.infer<typeof chatSelectedNodeSchema>;
export type ChatCanvasDetail = z.infer<typeof chatCanvasDetailSchema>;
export type ChatDocumentBlock = z.infer<typeof chatDocumentBlockSchema>;
/**
 * The user's Spaces as one message carries them (inner#1413, inner#2258):
 * the project's Spaces, which one is current, and the nodes selected on it
 * when it is a canvas. Read when they pressed send and never stored, so each
 * message says what is there now.
 */
export type ChatSpaceContext = Pick<
  ChatMessageInput,
  "spaces" | "spaces_total" | "current_space_id" | "selected_nodes" | "selected_nodes_total" | "selected_objects" | "selected_objects_total" | "timeline_view"
>;
export type SpaceRequestInput = z.infer<typeof spaceRequestInputSchema>;
export type SharedSpace = z.infer<typeof sharedSpaceSchema>;
export type SpaceRequestAnswer = z.infer<typeof spaceRequestAnswerSchema>;

// ── Canvas ───────────────────────────────────────────────────────────

/**
 * Refuse a run's params that carry `route`: the worker reads the route the server wrote there from the request's
 * own field, after checking, pricing and holding against it, so one a caller put there itself would skip all three.
 * @param params - The run's params.
 * @param ctx - The refinement context.
 */
function refuseRouteInParams(params: Readonly<Record<string, unknown>>, ctx: z.RefinementCtx): void {
  if (!("route" in params)) return;
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a run's route is its own field, not a param", path: ["params", "route"], params: REQUEST_SHAPE_PARAMS });
}

/**
 * Refuse a run's params that carry `output_count`: the server prices and holds a run by the request's own count and
 * writes that count into the params, so one a caller put there itself would be run without being priced.
 * @param params - The run's params.
 * @param ctx - The refinement context.
 */
function refuseCountInParams(params: Readonly<Record<string, unknown>>, ctx: z.RefinementCtx): void {
  if (!("output_count" in params)) return;
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a run's output_count is its own field, not a param", path: ["params", "output_count"], params: REQUEST_SHAPE_PARAMS });
}

/**
 * A generation request as the panel builds it. A proposal card's run step (inner#2193) is one of these whose address
 * params may still hold a placeholder for another step's result; `POST /canvas/tasks` takes none.
 */
export const taskRequestSchema = z
  .object({
    /** `tasks.task_type` is varchar(50). */
    task_type: z.string().max(50),
    /** `tasks.model` is varchar(100). A retired model is asked for under its replacement (#1521). */
    model: z.string().max(100).optional().transform((name) => (name === undefined ? name : currentModelName(name))),
    params: z.record(z.string(), z.unknown()),
    /**
     * Result nodes this task will update on completion (1..N).
     * Mini-tools / AIGC tasks always bind to at least one node; other
     * task types (some internal audits) may omit and pass through.
     */
    node_ids: z.array(z.string()).min(1).optional(),
    project_id: z.string().uuid(),
    /**
     * Space within the project the task targets (v10 multi-doc).
     * Worker writes results to `project-{project_id}/canvas-{space_id}`,
     * so this is required. Plain UUID — no FK on the server side.
     */
    space_id: z.string().uuid(),
    // The lane this row is filed under in the activity feed, which has one
    // vocabulary (`GENERATION_SOURCES`). A free string here reached the feed
    // as a word nothing could render.
    source: z.enum(GENERATION_SOURCES).default("task"),
    /**
     * UUID v4 of the canvas node that will receive the task result.
     * Required when `node_ids` is present (single-node tasks).
     * The worker wraps this into `targetNodeIds: [target_node_id]` in the
     * BullMQ job payload.
     * Omit for tasks that do not bind to a canvas node.
     */
    target_node_id: z.string().uuid().optional(),
    /**
     * Execution mode (spec §10.13 generative dual-button + §10.15 lock).
     * Required — every caller must declare intent explicitly.
     *
     *   - `append`: create a new sibling result node. No lock contention
     *     because the new node has its own UUID. Mini-tools / AIGC direct
     *     flows always use this.
     *   - `overwrite`: replace the existing `target_node_id` node's data.
     *     Requires `target_node_id`. The server SETNX-locks the node so
     *     several overwrites can run on one node at once (#186); each
     *     settles its own row and the user keeps whichever result they
     *     want from the node's task list.
     */
    mode: z.enum(["append", "overwrite"]),
    /** How the run chooses its upstream; the deployment's weights when left out. Written into the task's params. */
    route: routeSchema.optional(),
    /**
     * How many results an image, video, music or sound-effect run makes (inner#2037), each its own model request in
     * this one task.
     * Written into the task's params as `output_count`; one when left out.
     */
    output_count: z
      .number()
      .refine((count) => (OUTPUT_COUNTS as readonly number[]).includes(count))
      .optional(),
  })
  .superRefine((val, ctx) => {
    refuseRouteInParams(val.params, ctx);
    refuseCountInParams(val.params, ctx);
    if (val.output_count !== undefined && val.output_count !== 1 && !OUTPUT_COUNT_TASK_TYPES.includes(val.task_type)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "output_count above 1 is for image, video, music and sound-effect runs", path: ["output_count"] });
    }
    if (val.mode === "overwrite" && !val.target_node_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "target_node_id is required when mode is 'overwrite' (spec §10.15.3)",
        path: ["target_node_id"],
      });
    }
  });

/**
 * Refuse a single run whose params still wait on another node: only a run's steps may (inner#2193).
 * @param params - The run's params.
 * @param ctx - The refinement context.
 */
function refusePlaceholders(params: Readonly<Record<string, unknown>>, ctx: z.RefinementCtx): void {
  if (fromNodeIdsOf(params).length === 0) return;
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a single run takes addresses, not another node's result", path: ["params"], params: REQUEST_SHAPE_PARAMS });
}

export const taskCreateSchema = taskRequestSchema.superRefine((val, ctx) => refusePlaceholders(val.params, ctx));
export type TaskCreateInput = z.infer<typeof taskCreateSchema>;

export const understandSchema = z.object({
  source_type: z.enum(["image", "video", "audio"]),
  /**
   * Where the media is. The run reads the file's name off it and writes that
   * name into the sentence on the user's row, so this is bound the same way
   * `source_mime_type` below is: uncapped, it is text a caller chooses and
   * every user of that node is shown. The ceiling is the one
   * `/canvas/ingest-url` already holds an address to. That sibling also
   * demands https, which this one cannot: the address here is our own
   * storage, and a local deployment serves it over http.
   */
  source_url: z.string().url().max(2048),
  // The node the run writes to, which the browser built before asking. It
  // names one it just made, so anything that is not an id of ours came from
  // somewhere else and names nothing this space holds. One, because a reading
  // answers with one piece of text: a second name opens a second row — an
  // insert, a count and a publish — for a node no answer is coming to.
  //
  // Required, because a row on that node is the only thing that carries a
  // cause back to the canvas: a run naming none bills and answers into
  // nowhere, and the user watches a node that never changes.
  node_ids: z.array(z.string().uuid()).min(1).max(1),
  /**
   * What the ledger judged this file to be, off the bytes that landed.
   *
   * The node carries it and the browser's own format gate judged by it, so
   * the run judges by the same one — storage answers with the type a ticket
   * signed, which was guessed from a file name. Absent on a node stored
   * before the ledger reported it.
   *
   * Capped at what the ledger's own column holds (`mime_type varchar(100)`):
   * the run names this type in the sentence it writes onto the user's row,
   * so an uncapped value is text a caller chooses and every user of that
   * node is shown.
   */
  source_mime_type: z.string().min(1).max(100).optional(),
  prompt: z.string().optional(),
  /**
   * The language the answer is read in, as the browser's locale code.
   *
   * Carried, not judged: the run names the language to the model, and a code
   * this build does not ship names none — the same as a request carrying no
   * locale at all.
   */
  user_locale: z.string().optional(),
  /**
   * The same locale under its pre-#1378 name, sent by a page loaded before
   * the deploy. Carries the old name until inner#2130 removes it, in the release
   * that also runs the rename migration again.
   */
  reader_locale: z.string().optional(),
  project_id: z.string().uuid(),
  /** Same as taskCreateSchema.space_id (v10 multi-doc). Required. */
  space_id: z.string().uuid(),
});
export type UnderstandInput = z.infer<typeof understandSchema>;

/**
 * One transcription press (inner#856): a reading of an audio or video node
 * with the fixed transcription question, and the panel's one switch. Bound
 * the same way as a reading; it carries no question of the user's own.
 */
export const transcribeSchema = understandSchema.omit({ prompt: true, source_type: true }).extend({
  source_type: z.enum(["audio", "video"]),
  /** Whether filler words stay as spoken. */
  keep_fillers: z.boolean(),
});
export type TranscribeInput = z.infer<typeof transcribeSchema>;

/**
 * A copy of what a text node holds, kept because somebody asked for it
 * (#2175). The browser is the only writer: the words live in the canvas
 * document, which the server does not read.
 */
export const nodeHistorySnapshotSchema = z.object({
  project_id: z.string().uuid(),
  node_id: z.string().uuid(),
  // A snapshot of an empty node is not one, and the menu greys the item out
  // for the same reason — this is the half of that rule the server keeps.
  // What a node holds is whatever the user typed, blank lines included, so
  // the floor is emptiness rather than blankness. No ceiling either: a text
  // node's words have none, and this row holds exactly them.
  text: z.string().min(1),
});
export type NodeHistorySnapshotInput = z.infer<
  typeof nodeHistorySnapshotSchema
>;

/** The longest name a document snapshot may carry (inner#1129). */
export const DOCUMENT_VERSION_NAME_MAX_CHARS = 100;

/** A snapshot name as typed; blank reads as no name. */
const documentVersionNameSchema = z
  .string()
  .max(DOCUMENT_VERSION_NAME_MAX_CHARS)
  .transform((name) => name.trim());

/**
 * The body a snapshot keeps: the editor's ProseMirror JSON, comment marks and
 * all, since those are where the comments stood when it was taken.
 */
const documentVersionContentSchema = z.object({ type: z.literal("doc") }).passthrough();

/** The project and document a snapshot belongs to. */
const documentVersionScope = {
  project_id: z.string().uuid(),
  space_id: z.string().uuid(),
};

/** `POST /documents/versions`. */
export const documentVersionSaveSchema = z.object({
  ...documentVersionScope,
  name: documentVersionNameSchema.optional().transform((name) => (name ? name : undefined)),
  content: documentVersionContentSchema,
  schema_version: z.string().min(1).max(200),
});
export type DocumentVersionSaveInput = z.infer<typeof documentVersionSaveSchema>;

/** `PATCH /documents/versions/:id`; null or blank clears the name. */
export const documentVersionRenameSchema = z.object({
  ...documentVersionScope,
  name: documentVersionNameSchema.nullable().transform((name) => (name ? name : null)),
});
export type DocumentVersionRenameInput = z.infer<typeof documentVersionRenameSchema>;

/** `GET /documents/versions`, one page at a time. */
export const documentVersionListQuerySchema = z.object({
  ...documentVersionScope,
  cursor: z.string().max(512).optional(),
});
export type DocumentVersionListQuery = z.infer<typeof documentVersionListQuerySchema>;

/** The scope every read, rename and delete of one snapshot names. */
export const documentVersionScopeSchema = z.object(documentVersionScope);
export type DocumentVersionScope = z.infer<typeof documentVersionScopeSchema>;

/** A storage address a paste names: a stored object's public URL. */
const pasteAddressSchema = z.string().url().max(2048);

/** A video address and the cover it shows. */
export const pastePairSchema = z.object({ url: pasteAddressSchema, cover: pasteAddressSchema });
export type PastePair = z.infer<typeof pastePairSchema>;

/** One copy's history, built from the copy's own data. */
export const pasteHistoryItemSchema = z.object({
  node_id: z.string().uuid(),
  kind: z.enum(["media", "text"]),
  // The media address, or a text body's words. No ceiling on the words, as
  // with nodeHistorySnapshotSchema: a text node's words have none.
  content: z.string(),
  coverUrl: pasteAddressSchema.optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  mimeType: z.string().max(100).optional(),
  size: z.number().int().nonnegative().optional(),
  duration: z.number().nonnegative().optional(),
  // The draft this content is (inner#2410, inner#2425), recorded on the copy's history row as it is on the source's.
  draft: draftInfoSchema.optional(),
  // The figures of a pose image (inner#1827), recorded the same way.
  pose: poseSceneSchema.optional(),
});
export type PasteHistoryItem = z.infer<typeof pasteHistoryItemSchema>;

/**
 * `POST /canvas/paste` (inner#1349): the stored addresses a paste or
 * duplicate names and each copy's history. How much one request carries is
 * bounded by its bytes, not a count: `transfer.route_max_bytes.canvas_paste` in
 * `config/storage.yaml` holds a whole document's worth.
 */
export const canvasPasteSchema = z.object({
  project_id: z.string().uuid(),
  /** Stored addresses that are not one half of a pair, each once. */
  urls: z.array(pasteAddressSchema),
  pairs: z.array(pastePairSchema),
  /** One address can be the content of several copies, and a text copy names none. */
  history: z.array(pasteHistoryItemSchema),
});
export type CanvasPasteInput = z.infer<typeof canvasPasteSchema>;

/** `POST /canvas/paste`'s answer (inner#1349, inner#1537). */
export interface CanvasPasteAnswer {
  /** Old address → address in the target Studio; null for a cover that could not be filed. */
  map: Record<string, string | null>;
  /** Each mapped address in the target Studio and what its ledger row holds, cover included for a video. */
  media: Record<string, NodeMediaFields>;
}

// ── Projects ─────────────────────────────────────────────────────────

/**
 * The longest project name, counted in UTF-16 code units as zod's `.max` and an
 * input's `maxLength` count. The `projects.name` column counts characters, of
 * which a string never has more than code units, so it always holds a name
 * within this limit.
 */
export const PROJECT_NAME_MAX_CHARS = 255;

/**
 * A project name as every write path accepts it: surrounding whitespace is
 * dropped before the length checks, so a blank name is refused.
 */
export const projectNameSchema = z.string().trim().min(1).max(PROJECT_NAME_MAX_CHARS);

export const projectCreateSchema = z.object({
  /** The studio to create the project in — the create gate checks the caller's role on it (admin/maintainer). */
  studioId: z.string().uuid(),
  name: projectNameSchema,
  slug: z
    .string()
    .min(6)
    .max(50)
    .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, "slug must be lowercase letters/digits with single hyphens"),
  /**
   * Initial Space type seeded on first open. Canvas is the only editable
   * type today; document/timeline are accepted + plumbed end-to-end
   * (stored on the project, seeded by collab) but disabled in the picker
   * until their editors ship — so picking them later needs zero backend
   * change.
   */
  spaceType: SpaceTypeSchema.default("canvas"),
  /** Same cap as editing the project's description. */
  description: z.string().max(2000).optional(),
});
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

// ── Payment ──────────────────────────────────────────────────────────

/**
 * Where a payment page sends the browser back to: an absolute http(s) URL. A
 * payment page renders it as a link and redirects to it, so any other scheme
 * (`javascript:`, `data:`) is refused here; that it names one of our
 * frontends is checked where the frontends are known, on the server.
 */
const returnUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }, "return_url must be an http or https URL");

/**
 * Buying a credit pack.
 *
 * A pack is named by its face value: the name is what a buyer reads and is
 * free to be reworded, the face value is the pack. `return_url` is where the
 * buyer came from — the server derives both ways back from it, so that the
 * two only ever differ in the parameters that say which way it was.
 * `time_zone` is what the browser reports; the confirmation email prints the
 * purchase time in it, and the server checks it before storing it.
 *
 * `consented` says the buyer ticked the consent on the confirm dialog. It is
 * the only value the field accepts, so a request that omits it or answers
 * `false` is refused here and no session is ever created: a charge with no
 * record of what its buyer agreed to is one we cannot account for, and the
 * disabled button only covers the callers who go through the screen.
 */
export const checkoutSchema = z.object({
  price_cents: z.number().int().positive(),
  return_url: returnUrlSchema,
  time_zone: z.string().min(1).max(64),
  consented: z.literal(true),
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;

/**
 * Settling the purchase a buyer just came back from.
 *
 * The session id arrives on `success_url`, where Stripe substitutes it for
 * the `{CHECKOUT_SESSION_ID}` placeholder.
 */
export const paymentConfirmSchema = z.object({
  session_id: z.string().min(1).max(255),
});
export type PaymentConfirmInput = z.infer<typeof paymentConfirmSchema>;

/**
 * Abandoning the purchase a buyer just pressed Back on.
 *
 * Named by our own row's id, which `cancel_url` carries: Stripe documents its
 * session-id placeholder for `success_url` only.
 */
export const paymentCancelSchema = z.object({
  payment_id: z.string().uuid(),
});
export type PaymentCancelInput = z.infer<typeof paymentCancelSchema>;

/**
 * One page of the purchase history.
 *
 * Its own schema rather than the shared `paginationSchema`, which is
 * `{limit, offset}` and is read by other routes: this screen pages by cursor,
 * because a purchase landing between two reads would otherwise shift every
 * row after it.
 */
export const paymentHistoryQuerySchema = creditAmountFormatQuerySchema.extend({
  limit: z.string().optional(),
  cursor: z.string().optional(),
});
export type PaymentHistoryQuery = z.infer<typeof paymentHistoryQuerySchema>;

/**
 * When the quote a purchase was confirmed on was made, in epoch seconds, as
 * the billing service stamped it (inner#1058). A prepaid purchase has none.
 */
const quotedAtSchema = z.number().int().positive();

/**
 * Starting or changing a membership subscription (#106).
 *
 * Separate from {@link checkoutSchema}, which sells credit packs: that one
 * names a pack by a free-form string and carries its own return URLs, where
 * this one names a membership tier and comes back to the page the panel was
 * opened from.
 *
 * The tier is checked against the tiers that can actually be subscribed to, so
 * `base` — the tier an account falls back to — is refused at the boundary
 * rather than reaching Stripe as a missing price.
 *
 * The period is required rather than defaulted. A default here would pick a
 * price for somebody: a request that forgot to say which one is a request
 * nobody can price, and answering it by charging the monthly rate is a
 * decision this boundary has no business making.
 */
export const subscriptionPlanSchema = z.object({
  // Built from the one list of subscribable tiers, so a fourth priced tier
  // becomes acceptable here by itself rather than by somebody remembering.
  tier: z.enum(SUBSCRIBABLE_MEMBERSHIP_TIERS),
  period: z.enum(BILLING_PERIODS),
  return_url: returnUrlSchema,
  // That the buyer ticked the purchase's consent, the field the credit pack's
  // checkout carries. The billing service refuses a purchase without it
  // (inner#1058).
  consented: z.literal(true).optional(),
  quoted_at: quotedAtSchema.optional(),
  // The browser's IANA zone, bounded as the credit purchase's `time_zone`, so
  // the billing service writes the purchase's times and charge days in the
  // user's local time (inner#2158, inner#1058); a page from before it sends
  // none.
  time_zone: z.string().min(1).max(64).optional(),
});
export type SubscriptionPlanInput = z.infer<typeof subscriptionPlanSchema>;

/**
 * Moving an existing subscription to another offer (#106, #253). Only a
 * prepaid upgrade, paid on the billing service's cashier page, carries a
 * return URL (inner#2158).
 *
 * Both halves travel, because a move can change either one: PRO monthly to
 * PRO yearly keeps the tier, and PRO yearly to Team yearly keeps the period.
 */
export const subscriptionChangeSchema = z.object({
  tier: z.enum(SUBSCRIBABLE_MEMBERSHIP_TIERS),
  period: z.enum(BILLING_PERIODS),
  // Where a prepaid upgrade's cashier page sends the browser back to
  // (inner#2158); a page from before it sends none.
  return_url: returnUrlSchema.optional(),
  // As on the checkout above.
  consented: z.literal(true).optional(),
  quoted_at: quotedAtSchema.optional(),
  // The amount due today the quote showed, which the billing service charges
  // or refuses (inner#1058).
  due_cents: z.number().int().nonnegative().optional(),
  // The browser's IANA zone, as on the checkout above (inner#2158).
  time_zone: z.string().min(1).max(64).optional(),
});
export type SubscriptionChangeInput = z.infer<typeof subscriptionChangeSchema>;

/**
 * Asking what an auto-renewing membership costs, today and every period
 * after, before it is confirmed (inner#1058). The billing service writes the
 * dates in the sentences agreed to in `time_zone`.
 */
export const subscriptionQuoteSchema = z.object({
  tier: z.enum(SUBSCRIBABLE_MEMBERSHIP_TIERS),
  period: z.enum(BILLING_PERIODS),
  time_zone: z.string().min(1).max(64),
});
export type SubscriptionQuoteInput = z.infer<typeof subscriptionQuoteSchema>;

// ── Pagination ───────────────────────────────────────────────────────

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PaginationInput = z.infer<typeof paginationSchema>;

/** `GET /chat/conversations` query — one project's conversations in the user's own order, a page at a time. */
export const chatConversationsQuerySchema = z.object({
  // The order is the user's own inside one project; across projects it
  // means nothing.
  project_id: z.string().uuid(),
  // How many conversations a page holds is a runtime knob that lives in
  // `config/agent.yaml`, and the two routes that list them have to agree on
  // it; a default here would be a second answer to the same question, in a
  // package that cannot read the config. Absent means "whatever the server is
  // configured for".
  limit: z.coerce.number().int().min(1).max(100).optional(),
  // Where the last page stopped, rather than how many rows to skip. The list
  // is in the user's own order, which moves under a user paging through it
  // when a new Agent goes on top or one is dragged; counting rows to skip
  // would then show one twice or step over one. A position does not move.
  // A new Agent goes above the top one, so an order below zero is ordinary.
  // Bounded to the column's int4 range.
  after_sort_order: z.coerce.number().int().min(-2147483648).max(2147483647).optional(),
  after_id: z.string().uuid().optional(),
}).refine((q) => (q.after_sort_order === undefined) === (q.after_id === undefined), {
  message: "after_sort_order and after_id come together",
});
export type ChatConversationsQueryInput = z.infer<typeof chatConversationsQuerySchema>;

/**
 * Body for opening chat in a project.
 *
 * Names a project and nothing else: which conversation to show is the server's
 * answer, computed from what the user said last, and it comes back in the
 * response for the client to hold from then on.
 */
export const chatOpenSchema = z.object({
  project_id: z.string().uuid(),
});
export type ChatOpenInput = z.infer<typeof chatOpenSchema>;

/**
 * How long a conversation's name may be.
 *
 * One number, because six places enforce it: the two boxes a user can type
 * a name into, the schema this sits beside, the two writes that cut a name to
 * the column's width before storing it, and the bound on the configurable
 * limit, which cannot be set past what the column takes. Two numbers means the
 * shorter one silently rewrites names the longer one accepted -- and the
 * user never asked for that, they only opened a box and closed it again.
 * The column is `varchar(200)`; keep them in step.
 */
export const CONVERSATION_TITLE_MAX_CHARS = 200;

/**
 * A conversation's name, trimmed, never empty; see {@link CONVERSATION_TITLE_MAX_CHARS}.
 * @returns The schema.
 */
const conversationTitleSchema = (): z.ZodString => z.string().trim().min(1).max(CONVERSATION_TITLE_MAX_CHARS);

/**
 * Body for starting a conversation on purpose: a new Agent from the "+" on
 * the icon rail (inner#2250), with the name, emoji and role chosen in its
 * dialog, each of which may be left out, and where it runs, online when left
 * out; a local one names the user's computer (inner#2487).
 */
export const chatCreateConversationSchema = z
  .object({
    project_id: z.string().uuid(),
    title: conversationTitleSchema().optional(),
    avatar_emoji: agentAvatarEmojiSchema.optional(),
    role: agentRoleSchema.optional(),
    runs_on: z.enum(AGENT_RUNS_ON).optional(),
    computer: localComputerSchema.optional(),
  })
  .refine((b) => (b.runs_on === "local") === (b.computer !== undefined), {
    message: "A local Agent names its computer, and only a local one does",
    path: ["computer"],
  });
export type ChatCreateConversationInput = z.infer<typeof chatCreateConversationSchema>;

/**
 * How long a chat message may be, as the browser enforces it.
 *
 * Lower than the server's ceiling on purpose: this one is a `maxLength` on the
 * box, so it also decides where a paste is cut. The server measures what
 * reaches the model — the message with its attached canvas content in front —
 * and has room above this for that content.
 */
export const CHAT_MESSAGE_MAX_CHARS = 10_000;

/** How long a Project's instructions for the Agent may be, by `.length` (#1400). */
export const AGENT_INSTRUCTIONS_MAX_CHARS = 10_000;

/** Query for reading a Project's instructions for the Agent. */
export const agentInstructionsQuerySchema = z.object({
  project_id: z.string().uuid(),
});

/** Query for `GET /chat/agent-status`: which of the caller's Agents in a project are running, waiting on a card or unread (#1394, inner#2250). */
export const chatAgentStatusQuerySchema = z.object({
  project_id: z.string().uuid(),
});

/**
 * What `GET /chat/agent-status` answers: the caller's conversations in that project
 * by the status their icon shows (inner#2250), and those whose turn is paused
 * at a read of Spaces, which the page answers by itself (inner#2258). Each id
 * once per group, in no particular order; one conversation is in at most one
 * of the first three groups.
 */
export const chatAgentStatusAnswerSchema = z.object({
  /** A turn is running. */
  running_ids: z.array(z.string()),
  /** A turn waits for the user: on a questionnaire, on what a local Agent's program asks, or at a read of Spaces no page of theirs has answered yet. */
  awaiting_ids: z.array(z.string()),
  /** A turn finished after the user last looked at the conversation. */
  unread_ids: z.array(z.string()),
  /** A turn is paused at a read of Spaces, for the page to answer (inner#2258). */
  awaiting_read_ids: z.array(z.string()),
  /** A local Agent whose computer is not connected, whatever else it is (inner#2487). */
  offline_ids: z.array(z.string()),
});
export type ChatAgentStatusAnswer = z.infer<typeof chatAgentStatusAnswerSchema>;

/** One message waiting in a conversation's queue, as the waiting area draws it (inner#1717). */
export interface ChatPendingItem {
  id: string;
  /** When the user sent it. */
  sentAt: string;
  /** What they typed. */
  words: string;
  /** What they attached, which taking it back puts back above the box. */
  chips: ChatAttachedChip[];
}

/** What `POST /chat/message` answers once a message or a card's answer is in (inner#1717). */
export interface ChatSendAnswer {
  /** `start`: it opened a run; `queued`: a run holds the conversation; `duplicate`: it was in already. */
  status: "start" | "queued" | "duplicate";
  /** The messages still waiting, the one a run opened with not among them. */
  pending: ChatPendingItem[];
  /** Whether a run holds the conversation, so there is a stream to attach to. */
  running: boolean;
}

/** What `POST /chat/conversations/:id/sync` answers (inner#1717). */
export interface ChatSyncAnswer {
  pending: ChatPendingItem[];
  running: boolean;
  /** A card waits for the user's answer. */
  awaiting: boolean;
  /**
   * Present when what waits could not open a run: the balance cannot pay for
   * it, or the user or the Studio has spent its monthly limit (inner#1968).
   */
  blocked?: "credits" | "spend_cap";
  /**
   * Beside `blocked: "credits"`: the payer's own key runs the turn's model, so what the balance must pay for is the
   * Agent's paid tools (inner#1953); `self` when that key is the caller's own, `admin` when it is the Studio Admin's.
   */
  own_key?: "self" | "admin";
  /** With `spend_cap`: whose limit, the user's own or the Studio's total. */
  scope?: "member" | "studio";
  /** With `spend_cap`: the limit reached, as a credit decimal. */
  limit?: string;
  /** With `spend_cap`: when the limit resets, as ISO text. */
  resetsAt?: string;
  /** When to ask again, in milliseconds. */
  next_sync_ms: number;
  /** This sync marked a finished turn as seen, so the rail's statuses are worth reading again (inner#2250). */
  read_advanced: boolean;
  /** For a local Agent: its computer, and whether the client there is connected (inner#2487). */
  computer?: LocalComputer & { online: boolean };
}

/** What `POST /chat/stop` answers: whether a run was there to stop (inner#1717). */
export interface ChatStopAnswer {
  stopped: boolean;
}

/**
 * What taking a waiting message back answers (inner#1717): `removed` while it
 * waited, `taken` once a run has read it, `gone` when it is nowhere.
 */
export interface ChatQueueRemoveAnswer {
  status: "removed" | "taken" | "gone";
}

/**
 * Body for saving a Project's instructions for the Agent. The text is kept
 * exactly as typed; one that is empty or only whitespace clears them.
 */
export const agentInstructionsSaveSchema = z.object({
  project_id: z.string().uuid(),
  text: z.string().max(AGENT_INSTRUCTIONS_MAX_CHARS),
});
export type AgentInstructionsSaveInput = z.infer<typeof agentInstructionsSaveSchema>;

/** A Project's instructions as the editor shows them. */
export interface AgentInstructionsView {
  /** The text as saved; empty when there are none. */
  text: string;
  /** Display name of whoever saved them last, or null when there are none. */
  updatedBy: string | null;
  /** When they were last saved (ISO), or null when there are none. */
  updatedAt: string | null;
}

/**
 * Body for changing an Agent: its name, its emoji (null restores the default
 * avatar) or its role (inner#2250).
 *
 * Carries the project, because the id in the path came from the client and
 * three things have to hold before anything is written: the conversation
 * exists, it belongs to this user, and it lives in this project. The last of
 * those is the one this field answers.
 *
 * The title is trimmed before it is measured, so a name of nothing but spaces
 * is refused rather than stored.
 */
export const chatUpdateConversationSchema = z
  .object({
    project_id: z.string().uuid(),
    title: conversationTitleSchema().optional(),
    avatar_emoji: agentAvatarEmojiSchema.nullable().optional(),
    role: agentRoleSchema.optional(),
  })
  .refine((b) => b.title !== undefined || b.avatar_emoji !== undefined || b.role !== undefined, {
    message: "Nothing to change",
  });
export type ChatUpdateConversationInput = z.infer<typeof chatUpdateConversationSchema>;

/** Body for moving an Agent on the rail: above `before_id`, or to the bottom when it is null (inner#2250). */
export const chatMoveConversationSchema = z.object({
  project_id: z.string().uuid(),
  before_id: z.string().uuid().nullable(),
});
export type ChatMoveConversationInput = z.infer<typeof chatMoveConversationSchema>;

/** Body for picking the model a conversation is answered by (#1363). */
export const chatSetModelSchema = z.object({
  project_id: z.string().uuid(),
  model: z.string().min(1).max(100),
});
export type ChatSetModelInput = z.infer<typeof chatSetModelSchema>;

/**
 * Query for the page of a conversation that comes before the one in hand.
 *
 * The cursor is a turn and not a message, because a page ends on a turn
 * boundary: asking for everything before a message would let a turn's answer
 * be read without its question.
 */
export const chatEarlierMessagesQuerySchema = z.object({
  before_turn: z.coerce.number().int().positive(),
});
export type ChatEarlierMessagesQueryInput = z.infer<typeof chatEarlierMessagesQuerySchema>;

// ── 3D generation (inner#1691) ───────────────────────────────────────

/** What the generation dialog submits. */
export const sceneGenerationBodySchema = z.object({
  mode: z.enum(THREE_D_GENERATION_MODES),
  /** `tasks.model` is varchar(100). */
  model: z.string().min(1).max(100),
  prompt: z.string().max(8192).optional(),
  // The settings, `negative_prompt` among them; each is judged against the
  // model's own declarations, so the shape here only bounds the values.
  params: z.record(z.string().max(64), z.union([z.string().max(8192), z.number(), z.boolean(), z.null()])),
  // The views in front, left, back, right order. How many the model takes is
  // its rule, said with its name when broken; the cap here only bounds work.
  image_asset_ids: z.array(z.string().uuid()).max(16).optional(),
  origin: z.enum(SCENE_GENERATION_ORIGINS),
}).superRefine((val, ctx) => refuseRouteInParams(val.params, ctx));

/** A submission, as {@link sceneGenerationBodySchema} describes it. */
export type SceneGenerationBody = z.infer<typeof sceneGenerationBodySchema>;

/** What a submission answers: the task, its row, and whether the job was queued. */
export interface SceneGenerationAnswer {
  task_id: string;
  row_id: string;
  status: "pending" | "failed";
}
