// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared entity interfaces for cross-layer data transfer.
 *
 * These are the "clean" types that cross layer boundaries — routes,
 * services, and the frontend all use these. ORM/Drizzle types stay
 * inside the server package.
 */

import type { AcceptedAgentUpload } from "@shared/agent/accepted-upload.js";
import type { ToolFailure } from "@shared/agent/tool-failure.js";
import type { ChatAttachedChip } from "@shared/schemas/api.js";
import type { CreditSourceKind } from "@shared/types/credit.js";
import type { MembershipTier } from "@shared/types/membership.js";
import type { ProjectRole } from "@shared/types/role.js";
import type { AgentRunsOn, LocalAskOption, LocalFailureReason } from "@shared/schemas/local-agent.js";
import type { AgentProfile } from "@shared/schemas/agent-profile.js";
import type { AccountKeyFailureKind, AccountKeyFailureReason } from "@shared/types/task-failure.js";
import type { TimelineRate } from "@shared/timeline/time.js";
import type {
  WebAnimationExecutionKind, WebAnimationExecutionOrigin, WebAnimationExecutionStatusSchema, WebAnimationPhaseSchema,
} from "@shared/timeline/web-animation.js";
import type { z } from "zod";

/** User entity (excludes hashed_password for safety). */
export interface UserEntity {
  id: string;
  email: string;
  emailVerified: boolean;
  googleId: string | null;
  /**
   * Which membership tier this account is on.
   *
   * It travels with the session payload because the avatar menu names the
   * tier and that menu renders in every studio's top bar. Answering from the
   * membership endpoint instead would sum every controlled studio's assets
   * just to light up a label. The tier is a fixed property of the account,
   * the same kind of thing as its email — the ceilings it grants are not,
   * and those stay behind the endpoint that reads them.
   */
  membershipTier: MembershipTier;
  /**
   * The account's language. Emails to this account are rendered in it, and
   * the interface switches to it at sign-in and on a cold load.
   */
  locale: string;
  /** The influencer whose site the account signed up on, `official` for the official site (inner#2157). */
  influencerCode: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** Conversation entity (without inline messages). */
export interface ConversationEntity extends AgentProfile {
  id: string;
  userId: string;
  /** Null until the conversation has been named, by its first message or by its owner. */
  title: string | null;
  projectId: string | null;
  /** Turn index up to which messages have been consolidated into memory. */
  lastConsolidatedTurn: number;
  /** The Agent model this conversation is answered by, as stored; null before its first pick (#1363). */
  agentModel: string | null;
  /** Its place in the user's own order within the project, smallest on top (inner#2250). */
  sortOrder: number;
  /** Where it runs: on our servers, or on one of its user's computers (inner#2487). Never changes. */
  runsOn: AgentRunsOn;
  /** The computer a local Agent runs on; null for an online one. */
  computerId: string | null;
  /** That computer's name, for the user's other devices. */
  computerName: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** One model the user can pick in the chat panel (#1363). */
export interface AgentModelChoice {
  id: string;
  /** Shown as written; English. */
  name: string;
}

/** A conversation as the chat panel is handed it: with the model it is answered by (#1363). */
export interface ChatConversation extends Omit<ConversationEntity, "agentModel"> {
  /** The stored pick when it is still listed, else the user's last pick, else the deployment's default. */
  agentModel: AgentModelChoice;
}

/**
 * One piece of a stored message.
 *
 * A message is not a single string: an assistant turn can carry reasoning,
 * visible prose and a tool call at once, and later work adds execution steps
 * and interactive cards to the same list. Storing the pieces as a list is the
 * shape the AI SDK itself uses for UI messages, and the shape every chat
 * product renders from — a tool call is a foldable block inside the reply,
 * not a reply of its own.
 *
 * These go out as they are. A reader that wants the pieces gets the pieces;
 * the flat fields on {@link MessageData} sit beside them for readers that
 * only want the prose. What does not happen is a reader receiving the flat
 * form and having to guess the pieces back out of it.
 */
/**
 * What a stored message carries besides its parts, on its way to the browser.
 *
 * The turn is what the client pages back with; the timestamp is what it shows.
 * Both are ours rather than the streaming protocol's, which is what the SDK's
 * `metadata` slot is for.
 *
 * Here rather than beside either side of the wire because both sides declare
 * the same message type and neither imports the other: two hand-written
 * copies both type-check, and a field renamed on one side would surface only
 * as an undefined at runtime. The message type itself stays on each side --
 * it is `UIMessage<StoredMessageMetadata>`, and `UIMessage` comes from `ai`,
 * which this package does not depend on.
 */
export type StoredMessageMetadata = {
  /** The turn this message belongs to. Increments on each user message. */
  turnIndex: number;
  /** When the row was written, ISO-formatted. */
  ts: string;
};

/**
 * What a model was given for one tool call: the two arms of the SDK's tool
 * result union that every provider takes and that stay the same across SDK
 * versions. Declared here rather than taken from `ai`, which this package
 * does not depend on.
 */
export type StoredModelOutput =
  | { type: "text"; value: string }
  | { type: "json"; value: unknown };

export type MessagePart =
  | { type: "text"; text: string }
  /**
   * One item the user attached to their message: an uploaded file or a piece
   * of the canvas (one pick, however many nodes), as it was when attached.
   *
   * Kept apart from the text so the bubble shows the words the user typed and
   * the conversation is titled after them; the two are joined only when the
   * message is sent to the model.
   */
  | { type: "attachment"; chip: ChatAttachedChip }
  | { type: "reasoning"; text: string }
  /**
   * How long this turn spent thinking, in milliseconds.
   *
   * A fact about the turn rather than something the model streamed, so it
   * travels the way the four marks below do. One figure for the turn: the
   * user is shown one fold, and the model may think in several stretches
   * with tool calls between them, which is the sum this holds.
   */
  | { type: "thinking-time"; ms: number }
  /**
   * One use of one tool, from the call to whatever came back.
   *
   * A call and its result are one thing that happened, so they are one part
   * with a status rather than two parts to pair up by id. That pairing is
   * what every reader would otherwise have to redo, and a reader that meets
   * the call without the result — a turn stopped mid-tool — has to invent an
   * answer for a state the store could have just told it.
   */
  | {
      type: "tool";
      toolCallId: string;
      toolName: string;
      /**
       * What the model sent, as it sent it.
       *
       * A string when the arguments would not parse as JSON: the model's own
       * text is then the only record of what it tried, and it is what the
       * model needs to see to correct itself.
       */
      input: Record<string, unknown> | string;
      /**
       * How far this use of the tool got. `awaiting` is an `ask_user` call
       * the user has not answered yet: the turn stopped at it, and the
       * answer comes back as its result in a later request (inner#1542).
       */
      status: "pending" | "awaiting" | "success" | "error";
      /**
       * What the tool returned, as the tool returned it -- what the panel
       * draws from.
       *
       * Whatever the tool's own return type is, usually the structured object
       * the panel draws from. Narrowing this to a string would be a type that
       * disagrees with the rows already in the table.
       *
       * Absent while the status is still `pending`.
       */
      output?: unknown;
      /** Original grants accepted by this call, independent of its stopped wait. */
      acceptedUploads?: AcceptedAgentUpload[];
      /**
       * What the model was given for this call, computed once when the turn
       * was written down. Replay hands this back as it is, so a change to a
       * tool's output type cannot change what an older conversation shows the
       * model.
       *
       * Written on every `success` part this code stores. Rows written before
       * this field existed have none: a string `output` goes back as it was,
       * since that string is what the model read, and a structured one as a
       * note saying the result is no longer available.
       */
      forModel?: StoredModelOutput;
      /**
       * Why it ended with nothing to show. Set only when the status is
       * `error`, and written on every such part this code stores.
       *
       * Optional in the type for two reasons: a part is built up as the call
       * runs and is `pending` until it is not, and rows written before this
       * field existed have none. Readers fall back to a reason that says only
       * that something went wrong -- a record that cannot say what happened,
       * which is what this replaced.
       */
      failure?: ToolFailure;
      /**
       * The arguments never finished arriving.
       *
       * A turn cut off while the model was still emitting a call leaves the
       * arguments half-parsed -- the SDK fills `input` from a partial JSON
       * parse on every delta. The panel still shows the call, because the
       * user watched it start; the model is not shown it, because it would
       * read as a call it made with arguments it never sent.
       */
      argumentsIncomplete?: boolean;
    }
  /**
   * The turn this message belongs to was stopped before it finished.
   *
   * A part rather than a column because the row has nowhere else to put it:
   * `conversation_messages` stores role, turn index, sequence and this list,
   * and a message-level flag would otherwise need a migration to say something
   * the list can already carry. It is also the only piece a stopped turn is
   * guaranteed to have — a turn cut off before it wrote a word produces no
   * text, no reasoning and no tool call, and a row with an empty list is
   * indistinguishable from nothing having happened.
   */
  | {
    type: "interrupted";
    /** Set when it was not the user who stopped it: the account's access ended, or the computer a local Agent works on went away (inner#2487). */
    reason?: "account_access" | "client_gone";
  }
  /**
   * The turn could not be finished: the provider refused, or something in the
   * loop threw. Whatever had been written stands, and this says it stopped
   * there for a reason rather than because the model had said everything.
   *
   * A part for the same reason `interrupted` is one, and the same guarantee
   * follows: a turn that fails before the model says a word produces nothing
   * else, and a row with an empty list cannot be told apart from a turn that
   * never happened. Being stopped, failing and running out of room are the
   * three ways a turn ends without finishing, and a user has to tell them apart — one is something
   * the user did, the other is something that went wrong.
   */
  | {
    type: "failed";
    /**
     * Why, when it is not an ordinary failure: `too_long` is a turn whose
     * request could not be made to fit the model's context window however
     * much earlier history was folded into memory (inner#1567). The user is
     * told to narrow the request rather than to send it again. `shutdown` is a
     * turn the server stopped, because it was shutting down (inner#1717) or had
     * lost the account's lease (inner#2057). The
     * account-key reasons are a turn on the payer's own key that failed
     * (inner#1953): the key was refused, its row is gone, or its upstream could
     * not be reached; the user is told which upstream and whose key, and what to do: change or top up the key, pick
     * another upstream, or run it again later. `content_blocked` is content the model's review refused (inner#2417).
     * The `local_` reasons are a local run whose program could not go on (inner#2487).
     */
    reason?: "too_long" | "shutdown" | "content_blocked" | ChatKeyFailureReason | LocalFailureReason;
    /** The upstream whose key failed, for an account-key reason. */
    upstream?: string;
    /** Why the upstream refused the key, for `account_key_failed`. */
    keyReason?: ChatKeyRefusal;
    /** The account the key belongs to, for an account-key reason. */
    keyOwner?: string;
    /** The model's own words about the content it refused, for `content_blocked`, or the program's, for a `local_` reason. */
    said?: string;
    /** The name of the program that ran it, for a `local_` reason. */
    program?: string;
  }
  /**
   * A message the user sent while this turn ran, taken in at the step
   * where the model first read it (inner#1717). It sits in the reply at that
   * place, so the conversation reads back in the order things happened; its
   * id is the id the page sent it with, and `sentAt` when the server accepted it.
   */
  | {
    type: "user-message";
    id: string;
    sentAt: string;
    parts: Array<{ type: "attachment"; chip: ChatAttachedChip } | { type: "text"; text: string }>;
  }
  /**
   * What the user answered when a local Agent's program asked for something
   * outside the Project's folder or to run a command (inner#2487), kept with
   * what was asked. An ask nobody answered is not kept.
   */
  | { type: "local-answer"; askId: string; title: string; option: LocalAskOption }
  /**
   * The turn reached the ceiling on one call's output and stopped mid-sentence.
   *
   * The third way a turn ends without finishing, and it is neither of the
   * other two: nobody stopped it and nothing went wrong. What ran out is room
   * we ourselves set, so a user told it was stopped would look for a stop
   * they never made, and one told it failed would look for a fault there is
   * none of.
   *
   * A part for the same reason the other two are.
   */
  | { type: "truncated" }
  /**
   * The model asked the user something and stopped to wait for the answer.
   *
   * Not a way a turn goes wrong -- it is a turn doing what it was asked to,
   * and a user offered a retry would be offered a way out of nothing. It is
   * a part rather than something read back off the tool names because the
   * list of tools that block lives in `@breatic/domain`, which the panel may
   * not import; a second copy of that list is a second thing to keep true.
   */
  | { type: "blocked" };

/**
 * Single message within a conversation, as the rest of the app handles it.
 *
 * The store keeps the pieces in {@link MessagePart} form; the repository maps
 * between the two so callers keep working with one flat shape.
 */
export interface MessageData {
  /**
   * The row's own id. What a client keys its rendered list on — deriving a key
   * from position or turn index would be making up something the store already
   * knows.
   *
   * Absent only on a message that has not been written yet, which is how a
   * caller assembling one for the store passes it in.
   */
  id?: string;
  role: "user" | "assistant";
  /**
   * The pieces of this message, in the order they happened.
   *
   * This is the message. Everything below is a flat view derived from it, kept
   * for readers that only need the prose.
   */
  parts: MessagePart[];
  /** Every `text` part joined — what this message says, without the rest. */
  content: string;
  /** Creation time, ISO-formatted. Assigned by the store, never by callers. */
  ts: string;
  /** Turn index — increments on each user message. Assigned by the store. */
  turnIndex: number;
  /** The `reasoning` parts joined. Never sent back to the model. */
  thinking?: string;
  /** How long the turn spent thinking, in milliseconds. Absent when it did not. */
  thinkingMs?: number;
  /**
   * The turn was stopped before it finished, so `content` is as far as it got.
   *
   * Only ever `true`: its absence is the ordinary case, and a `false` would
   * have to be written on every message that ever completed normally.
   */
  interrupted?: true;
  /**
   * The turn could not be finished, so `content` is as far as it got.
   *
   * Only ever `true`, for the same reason as {@link MessageData.interrupted}.
   */
  failed?: true;
}

/**
 * A message as a caller hands it to the store.
 *
 * Only what the caller knows: who is speaking, what happened, and — for a
 * reply — which turn it answers. The id, the timestamp, the sequence within
 * the turn are the store's to assign, and `content` / `thinking` are read
 * back off the parts rather than written twice.
 *
 * The two roles differ on the turn index because they genuinely differ: a
 * question opens a turn, so its number is the store's to hand out, while a
 * reply joins one that already exists. Saying so here is what makes a reply
 * with no turn to answer impossible to write down, rather than something a
 * rule has to catch.
 */
export type MessageInput =
  | (Pick<MessageData, "parts"> & { role: "user" })
  | (Pick<MessageData, "parts" | "turnIndex"> & { role: "assistant" });

/** Task entity. */
export interface TaskEntity {
  id: string;
  userId: string;
  projectId: string | null;
  /**
   * Space within the project the task targets (v10 multi-doc).
   * Worker writes results to `project-{projectId}/canvas-{spaceId}`,
   * so the column is non-null. No FK — Spaces live in Yjs.
   */
  spaceId: string;
  taskType: string;
  /**
   * Execution mode — `'append'` (new sibling) or `'overwrite'` (replace
   * existing target). Required at task creation; the worker uses this to
   * decide whether to verify + release the canvas-node Redis lock
   * (spec §10.13 / §10.15).
   */
  mode: "append" | "overwrite";
  model: string | null;
  status: string;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  arqJobId: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  creditsUsed: number;
  durationMs: number | null;
  source: string;
  /** URL returned by the AIGC provider (pre-persistence). Set as the "no-retry" point of no return. */
  providerResultUrl: string | null;
  /** Vendor task id for async generation; on retry the Worker resumes by polling it (#1628). */
  providerTaskId: string | null;
  /**
   * The account key row the task's media runs on (inner#1953); null on our keys. Read back by id on every pickup, never
   * the key itself. Absent from an entity built without the column.
   */
  keyId?: string | null;
  /** The account key row of a language-model step inside the task (a reading, a prompt rewrite), as `keyId`. */
  llmKeyId?: string | null;
  /** Idempotency guard for credit deduction — set when charge has been applied. */
  billedAt: Date | null;
  /** Actual credits charged (audit trail). */
  billedCredits: number | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Kinds of uploadable assets. */
export type AssetKind = "image" | "video" | "audio" | "3d" | "document";

/** A Project's instructions for the Agent, one row per Project (#1400). */
export interface ProjectAgentInstructionsEntity {
  projectId: string;
  content: string;
  updatedByUserId: string;
  updatedAt: Date;
}

/** Conversation attachment — per-conversation reference pool. */
export interface ConversationAttachmentEntity {
  id: string;
  conversationId: string;
  userId: string;
  url: string;
  thumbnailUrl: string | null;
  name: string;
  mimeType: string;
  size: number;
  kind: AssetKind;
  deletedAt: Date | null;
  createdAt: Date;
}

/** Node history entry — per-node content timeline (generation + upload). */
export interface NodeHistoryEntity {
  id: string;
  projectId: string;
  nodeId: string;
  userId: string;
  /**
   * Display name of the operator (`userId`), joined server-side from their
   * personal studio — the app-wide display-name source (pointer model, so
   * renames propagate; mirrors `ProjectActivityEntry.actorName`). `null` when
   * unresolved (studio deleted) and on the write paths, which do not join —
   * only `listByNode` populates it for the browse UI (#1619).
   */
  operatorName: string | null;
  entryType: "generation" | "upload" | "snapshot";
  status: "success" | "failed";
  content: string | null;
  thumbnailUrl: string | null;
  errorMessage: string | null;
  taskId: string | null;
  metadata: Record<string, unknown>;
  /**
   * The media numbers the content landed on the node with (#2184), under the
   * node's own field names. Null when the medium has no such number, and on
   * rows written before they were kept.
   */
  mediaWidth: number | null;
  mediaHeight: number | null;
  duration: number | null;
  mimeType: string | null;
  size: number | null;
  createdAt: Date;
}

/**
 * Physical asset entity (spec 2026-07-04-asset-layer-v1). One row per
 * unique stored object per studio (within-studio dedup). `contentHash`
 * is a dedup column only — it is never part of `fileUrl` (URLs stay
 * random + unguessable). `generationTaskId` links an AI asset to its
 * cost; null for uploads.
 */
export interface StudioAssetEntity {
  id: string;
  studioId: string;
  contentHash: string;
  storageKey: string;
  fileUrl: string;
  sizeBytes: number;
  mimeType: string;
  kind: "image" | "video" | "audio" | "document" | "file";
  /**
   * 'ai' (worker-generated) | 'upload' (user upload) | 'cover' (a video's
   * first-class cover asset — #1826 §4.5: the cover is a normal studio_assets
   * row that counts toward storage, kind judged from the cover itself = image)
   * | 'project_cover' / 'studio_avatar' / 'conversation_avatar' (a picture
   * uploaded to be a project's cover, a studio's avatar or an Agent's avatar,
   * inner#2250) | 'agent' (a link the agent saved for the
   * user, inner#1315). A dedup hit keeps the first uploader's value,
   * so nothing may read this to decide what a row is used as.
   */
  source: "ai" | "upload" | "cover" | "project_cover" | "studio_avatar" | "conversation_avatar" | "agent";
  /**
   * Who FIRST brought this content into the studio (#1839). Distinct from
   * `studioId` (who OWNS it): attribution follows the project's studio for
   * personal and team studios alike, so the producer can no longer be
   * recovered from the owner studio. On a dedup hit the existing row keeps
   * its original producer — a later uploader of the same bytes is not
   * recorded (their upload deduped away).
   */
  producedByUserId: string;
  generationTaskId: string | null;
  /**
   * What the media container read off these bytes, when they were stored or in
   * a later read (inner#2379). Null for a medium that has no such number —
   * audio has no dimensions, a still image no duration — and equally while no
   * read has succeeded, which is
   * why a reader falls back to measuring what it loaded rather than treating
   * null as "zero".
   */
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  createdAt: Date;
  deletedAt: Date | null;
}

/** A durable Project association with a registered physical asset. */
export interface ProjectAssetReferenceEntity {
  id: string;
  projectId: string;
  assetId: string;
  displayName: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** Canonical media available through a currently authorized Project. */
export interface ProjectRegisteredAsset {
  assetId: string;
  projectReferenceId: string;
  displayName: string | null;
  kind: StudioAssetEntity["kind"];
  fileUrl: string;
  coverUrl: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  mimeType: string;
  sizeBytes: number;
}

/** A keyset page of Project-scoped registered media. */
export interface ProjectAssetPage {
  items: ProjectRegisteredAsset[];
  nextCursor: string | null;
}

/**
 * Where a credit lot stands in its own life, independent of where it is
 * designated. `refunding` is deliberately separate from `refunded`: Stripe
 * refunds are asynchronous and can fail, and collapsing the two would leave a
 * lot emptied while the money never arrived. `invalidated` permanently removes
 * the issued lot's remainder while preserving its funding and consumption history.
 */
export type CreditLotLifecycle =
  | "active"
  | "depleted"
  | "refund_pending"
  | "refunding"
  | "refunded"
  | "invalidated";

/**
 * The movements that can appear in the credit ledger.
 *
 * Debt movements record a charge's uncovered amount and a designation
 * paying it down. Both carry a negative amount: `debt_incurred` says credits
 * were consumed that no lot supplied, `debt_repayment` says a lot supplied
 * them after the fact.
 *
 * `refund_reversed` puts back what a `refund` row took out, when the buyer
 * takes the credits instead of money after a refund failed (0 when the lot
 * was never booked).
 *
 * `rounding_adjustment` records migration 0100 settling a balance written
 * before charges were rounded to whole cents: a lot cut down, or a studio's
 * debt raised, to two decimals (inner#1666). Negative like a charge.
 *
 * `invalidation` removes only a lot's remaining credits. It has no Studio or
 * consuming actor and is zero for an already depleted lot.
 */
export type CreditLedgerEntryType =
  | "topup"
  | "spend"
  | "refund"
  | "refund_rejected"
  | "debt_incurred"
  | "debt_repayment"
  | "refund_reversed"
  | "rounding_adjustment"
  | "invalidation";

/**
 * One top-up, tracked for the rest of its life.
 *
 * Credit amounts are decimal strings, not numbers: the columns are
 * `numeric(20, 6)` and a charge is split across lots, so passing them through
 * binary floating point would strand a residue that can neither be spent nor
 * refunded. `@domain/credit/credit-math` converts them for arithmetic.
 */
export interface CreditLotEntity {
  id: string;
  /** What the credits came from. Unique, so one source grants credits once. */
  sourceId: string;
  /**
   * Which kind of receipt that was.
   *
   * On the row rather than joined for, and held to the receipt's own value by
   * a composite foreign key: every reader that turns on it — whether this lot
   * may be re-designated, whether it may be refunded, what its row prints —
   * holds a lot and nothing else.
   */
  sourceKind: CreditSourceKind;
  /** Who bought it. Never changes — it is where the money came from. */
  userId: string;
  purchasedCredits: string;
  remainingCredits: string;
  /** Which studio may spend it. `null` means unassigned, so unspendable. */
  designatedStudioId: string | null;
  lifecycle: CreditLotLifecycle;
  /** How many refund requests were refused — the lifecycle keeps no trace. */
  refundAttempts: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * One movement of credits. Append-only: rows are never edited or deleted.
 *
 * `payerUserId` is whose credits moved, `actorUserId` is who spent them, and
 * in a team they are routinely different people. `lotId` is absent in the
 * three situations where usage is recorded but no purchase is drawn down:
 * payments disabled, a route that carries no project to pick a pool from,
 * and a studio with nothing spendable left.
 */
export interface CreditLedgerEntryEntity {
  id: string;
  /**
   * Whose money this row moved. Null on `debt_incurred`: a debt is what a
   * studio owes, recorded before anyone has paid for it.
   */
  payerUserId: string | null;
  actorUserId: string | null;
  /** Who spent it, by display name. Absent when nobody did, or they are gone. */
  actorName: string | null;
  /** Where it was spent, by name. Absent for anything but a charge. */
  projectName: string | null;
  lotId: string | null;
  studioId: string | null;
  projectId: string | null;
  entryType: CreditLedgerEntryType;
  /** Signed: positive in, negative out. Decimal string, see above. */
  amount: string;
  model: string | null;
  provider: string | null;
  tokensUsed: number | null;
  description: string | null;
  referenceId: string | null;
  createdAt: Date;
}

/**
 * Notification entity (per-user inbox row). Hand-written domain shape so
 * the `notifications` Drizzle row type never leaks out of the repo layer
 * into service / route signatures (prohibition #3 — the repo maps the
 * Drizzle row to this via `toEntity`). `payload` is opaque jsonb;
 * consumers narrow it by the `type` discriminator.
 */
export interface NotificationEntity {
  id: string;
  userId: string;
  type: string;
  payload: unknown;
  projectId: string | null;
  readAt: Date | null;
  /** Actionable-notification TTL (slice 3); null = no expiry. */
  expiresAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The current display identity of something a notification points at.
 *
 * Resolved server-side at read time from an immutable id, never stored in the
 * notification itself. That is the whole point: a stored slug is a snapshot of
 * a name that can change hands, and for a personal studio the slug IS the
 * user's `@handle` — once someone else claims a released handle, a stored copy
 * silently points at a stranger.
 */
export interface NotificationRef {
  /** Current URL slug, for building the link. */
  slug: string;
  /** Current display name, for the link text. */
  name: string;
  /**
   * The target has been soft-deleted: name it, but do not link to it.
   *
   * Soft delete is deactivation, not erasure — the same split GitHub draws
   * with its ghost user and Slack draws between deactivating an account and
   * deleting its profile. At this level the name stays visible, because a
   * notification is a record of something that happened and "someone invited
   * you to something" is not a usable record. Actual erasure (the GDPR path)
   * anonymises the ROW; resolution then returns the anonymised value and this
   * layer needs no special case.
   */
  deleted: boolean;
}

/**
 * A page of notifications plus the identities its ids resolve to right now.
 *
 * `resolved` lives INSIDE `data` rather than beside it because the frontend's
 * request helper unwraps the envelope and discards everything else — a sibling
 * field would arrive as `undefined` with no type error to warn anyone.
 *
 * An id missing from its map means the target is gone (deleted, or never
 * resolvable); the frontend renders that reference as plain text instead of a
 * dead link. Lookups are batched per kind, so one page costs a constant number
 * of queries no matter how many notifications it holds.
 */
export interface NotificationListView {
  items: NotificationEntity[];
  resolved: {
    /** Keyed by user id → that user's personal studio (their `@handle`). */
    users: Record<string, NotificationRef>;
    /** Keyed by studio id. */
    studios: Record<string, NotificationRef>;
    /** Keyed by project id. */
    projects: Record<string, NotificationRef>;
  };
}

/** Project entity (v10 schema). */
export interface ProjectEntity {
  id: string;
  /**
   * The Studio this project belongs to. In V1 (personal Studio) this
   * is always the creator's personal studio; in team Studio (V2+) it
   * may be the team's studio.
   */
  studioId: string;
  /**
   * The user who created the project. Immutable — used only for audit
   * and "creator" UI labels. Does NOT participate in permission
   * decisions; permission goes through `project_members.role`.
   */
  createdByUserId: string;
  name: string;
  description: string | null;
  thumbnailUrl: string | null;
  /** URL slug for /project/{slug}-{uuid}; format-validated, not unique. */
  slug: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  /** When the project was archived, or null while it is live. An archived project is read-only. */
  archivedAt: Date | null;
  /** A copy whose documents collab has not copied yet (inner#1706); it does not open until they are in. */
  copying: boolean;
}

/**
 * Project read DTO returned by `GET /api/v1/projects/:id` (v10 §7.2.6).
 *
 * Shape that the frontend consumes — joins ProjectEntity with the
 * caller's role on this project. The frontend uses `myRole` to gate
 * UI (e.g. hide chat for viewer and commenter, hide member-management for non-owner).
 */
export interface ProjectDetail {
  id: string;
  studioId: string;
  /** The URL handle of the studio that houses the project; the share popover reads that studio's members by it. */
  studioSlug: string;
  createdByUserId: string;
  name: string;
  description: string | null;
  thumbnailUrl: string | null;
  /**
   * The requesting user's role on this project.
   *
   * Derived from `project_members` at request time; never persisted on
   * the project row itself.
   */
  myRole: ProjectRole;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  /**
   * When it was archived, or null while live. An archived project opens
   * read-only for every member; `myRole` stays the stored role.
   */
  archivedAt: Date | null;
  /** Whether the user may rename it — live, and they are the studio's admin or its owner. */
  canManageMeta: boolean;
  /** Whether the user may restore it — archived and they are the studio's admin. */
  canRestore: boolean;
  /** Whether the user may leave it — live, and they are an editor, a commenter or a viewer. */
  canLeave: boolean;
  /** Whether the user may see what it used — they are the studio's admin or its owner, archived or not. */
  canViewUsage: boolean;
  /** A copy whose documents are not copied yet (inner#1706); the page shows that and opens nothing. */
  copying: boolean;
}

/**
 * Project list-row DTO returned by `GET /api/v1/studio/:slug/projects`
 * (slice 2 — the studio container's "projects" tab).
 *
 * Every project of the studio is returned to every studio member. `myRole` is
 * null when the viewer has no `project_members` row on it; such a viewer asks
 * the owner to let them in (`POST /projects/:id/join-requests`). `isOwner` is
 * NOT a separate field: it is `myRole === 'owner'`, derived by the frontend.
 */
export interface ProjectSummary {
  id: string;
  studioId: string;
  name: string;
  /** URL slug for /project/{slug}-{uuid}; format-validated, not unique. */
  slug: string;
  thumbnailUrl: string | null;
  /**
   * The viewer's role on this project, or `null` when they have no
   * `project_members` row on it.
   */
  myRole: ProjectRole | null;
  createdAt: Date;
  updatedAt: Date;
  /** When it was archived, or null while live. */
  archivedAt: Date | null;
  /** When the viewer last opened it, or null if they never have. */
  lastOpenedAt: Date | null;
  /** When its content or metadata last changed; its creation time until then. */
  lastEditedAt: Date;
  /** A copy whose documents are not copied yet (inner#1706); its card shows that, opens nothing and has no menu. */
  copying: boolean;
  /** The card menu: rename and change the cover. */
  canManageMeta: boolean;
  /** The card menu: duplicate. */
  canDuplicate: boolean;
  /** The card menu: archive. */
  canArchive: boolean;
  /** The archived card menu: restore. */
  canRestore: boolean;
  /** The card menu: leave the project. */
  canLeave: boolean;
  /** The card menu, archived cards too: what the project used. */
  canViewUsage: boolean;
}

/** How the live projects list can be sorted, the first being the default. */
export const LIVE_PROJECT_SORTS = ["opened", "edited", "name", "created"] as const;

/** How the archived projects list can be sorted, the first being the default. */
export const ARCHIVED_PROJECT_SORTS = ["archived", "name", "created"] as const;

/** Any sort of a studio's projects list. */
export type StudioProjectSort =
  | (typeof LIVE_PROJECT_SORTS)[number]
  | (typeof ARCHIVED_PROJECT_SORTS)[number];

/** One page of a studio's projects list. */
export interface StudioProjectPage {
  items: ProjectSummary[];
  /** Feed back as `?cursor` for the next page; null at the end. */
  nextCursor: string | null;
  /** How many projects the whole list holds; on the first page only, null on the pages after it. */
  total: number | null;
}

/**
 * A row in the cross-studio "Recent" landing feed, returned by
 * `GET /api/v1/studios/recent`.
 *
 * One entry per project the viewer has opened, ordered by the viewer's own
 * last-open time (per-user — another user's opens never affect this list).
 * Access-filtered server-side: only projects the viewer still holds an active
 * member row on are returned, so a project they were removed from, or that was
 * soft-deleted, never appears. The
 * studio identity (`studioId` / `studioName`) backs the "from X studio" label
 * on the landing card. Recent-landing design §4.2.
 */
export interface RecentItem {
  /** The opened project's id (URL is `/project/{slug}-{projectId}`). */
  projectId: string;
  name: string;
  /** URL slug for /project/{slug}-{projectId}; format-validated, not unique. */
  slug: string;
  thumbnailUrl: string | null;
  /** The studio that houses the project. */
  studioId: string;
  /** The studio's display name (the "from X studio" label on the card). */
  studioName: string;
  /** The viewer's role on this project (the card's role badge). */
  myRole: ProjectRole;
  /** The viewer's own last-open time for this project (the sort key). */
  lastOpenedAt: Date;
}

/** One row of the Agent's memory (#1363): a fact the member's Agent keeps. */
export interface AgentMemoryEntity {
  id: string;
  userId: string;
  /** The Project it belongs to. */
  projectId: string | null;
  /** The conversation it belongs to alone; null for an entry read across the member's conversations in the Project. */
  conversationId: string | null;
  /** The conversation it was written in; null for an entry migrated from a Project block. */
  sourceConversationId: string | null;
  title: string;
  content: string;
  /** Who wrote it: the Agent through its memory tools, a consolidation, or the migration. */
  origin: "agent" | "consolidation" | "migration";
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/**
 * The Agent's memory as one turn's system prompt carries it (#1363).
 *
 * All of it is the user's own: entries of their Project and of this
 * conversation, and this conversation's progress note.
 */
export interface MemoryContext {
  /** The index, newest first: one line per entry, up to the configured bound. */
  entries: Array<{ id: string; title: string }>;
  /** Entries migrated from an earlier block of memory, carried in full until a consolidation splits them. */
  migrated: Array<{ id: string; title: string; content: string }>;
  /** How many entries the index leaves out. */
  olderCount: number;
  /** Where this conversation has got to; empty when nothing has been folded yet. */
  progress: string;
}


/** Durable user interaction admitted by an authenticated application entry. */
export interface AccountActivityEntity {
  id: string;
  userId: string;
  projectId: string | null;
  kind: AccountActivityKind;
  /** Original UTC SQL timestamp, without JavaScript Date truncation. */
  occurredAt: string;
  visitId: string | null;
}
/** Collection categories used by channel retention, never task outcomes. */
export type AccountActivityKind = "project_access" | "generation_started" | "project_action" | "agent_started" | "project_edit";
/** A versioned interval in which all promised collectors are enabled. */
export interface AccountActivityCoverageEntity {
  id: string;
  version: number;
  startedAt: Date;
  endedAt: Date | null;
  createdAt: Date;
}

/** How a chat turn on the payer's own key failed (inner#1953), as its stored reply keeps it. */
export type ChatKeyFailureReason = AccountKeyFailureKind;

/** Why an upstream refused the payer's own key (inner#1953). */
export type ChatKeyRefusal = AccountKeyFailureReason;

/** What the last check of an account's upstream key found about its balance (inner#1953). */
export type ProviderKeyBalanceState = "known" | "unsupported" | "forbidden" | "no_cap";

/**
 * An account's own key for one upstream (inner#1953), without the key or its sealed text: only the hint the user is
 * shown and what the last check found.
 */
export interface AccountProviderKey {
  id: string;
  userId: string;
  upstream: string;
  displayHint: string;
  lastCheckedAt: Date | null;
  lastConnected: boolean | null;
  lastBalanceAmount: number | null;
  lastBalanceCurrency: string | null;
  lastBalanceState: ProviderKeyBalanceState | null;
  lastFailure: string | null;
  /** What the key has spent in USD, in all, where its upstream states it (OpenRouter, inner#2160); null otherwise. */
  lastUsageTotal: number | null;
  /** What the key has spent in USD this UTC month, beside `lastUsageTotal`. */
  lastUsageMonth: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The upstream an account chose for a catalog model that is not a language model (inner#1953). */
export interface AccountModelUpstream {
  id: string;
  userId: string;
  model: string;
  upstream: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Where a web-animation execution is (inner#1711), as `WebAnimationExecutionStatusSchema` lists it. */
export type TimelineExecutionStatus = z.infer<typeof WebAnimationExecutionStatusSchema>;

/**
 * One web-animation execution the user accepted (inner#1711, #1490), as `timeline_executions` stores it. Timestamps are
 * UTC ISO strings at microsecond precision.
 */
export interface TimelineExecution {
  id: string;
  projectId: string;
  spaceId: string;
  actorUserId: string;
  kind: WebAnimationExecutionKind;
  /** Where it was asked for: a Motion Space, or a Timeline before #1490. */
  origin: WebAnimationExecutionOrigin;
  /** The client's idempotency key, unique per Project and Space. */
  actionId: string;
  /** The accepted input, frozen at acceptance. */
  input: Record<string, unknown>;
  inputHash: string;
  /** The model engine; null for an export, which renders and calls no model. */
  engine: "deepseek" | null;
  status: TimelineExecutionStatus;
  /** The stage a running attempt reports to the user. */
  phase: z.infer<typeof WebAnimationPhaseSchema> | null;
  steps: unknown[];
  /** How many attempts have claimed it. */
  attempt: number;
  /** The id of the attempt allowed to finish it; null when no attempt holds it. */
  fence: string | null;
  /** The two-hour budget's end: set at acceptance, and counted again from the claim for a run that waited for a running slot. */
  deadlineAt: string;
  resultSourceVersionId: string | null;
  /** An export's registered video. */
  resultAssetId: string | null;
  failureReason: string | null;
  /** The upstream a failure of the payer's own key names (inner#1953); null for any other failure. */
  failureUpstream: string | null;
  /** Why the upstream refused the payer's own key (`account_key_failed`, inner#1953); null otherwise. */
  failureKeyReason: AccountKeyFailureReason | null;
  /** Credits charged, as Postgres renders the numeric. */
  billedCredits: string | null;
  billedAt: string | null;
  /** First time the running-task gate held it back (inner#1968); null when it never waited. */
  slotWaitSince: string | null;
  /** The running-task limit it waits under, as the gate last judged it (inner#1968); null when it never waited. */
  slotWaitLimit: number | null;
  /** How far a running export's render got, as a whole percent (#1490). */
  progress: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * What `GET /timeline/web-sources` answers for the references of a document's web-animation copies (inner#1711
 * design §3.2): the succeeded source versions and the executions placeholders wait for, as far as the Project holds a
 * grant for them. A reference it leaves out is unresolved.
 */
export interface TimelineWebResolution {
  sources: Record<string, TimelineWebResolutionOrigin & { durationFrames: number; fps: TimelineRate; viewport: { width: number; height: number } }>;
  executions: Record<string, TimelineWebResolutionOrigin & {
    status: TimelineExecutionStatus;
    resultSourceVersionId: string | null;
    acceptedDurationFrames: number;
    fps: TimelineRate;
    /** The stage a running attempt reported. */
    phase: TimelineExecution["phase"];
    failureReason: string | null;
  }>;
}

/** What made a resolved reference (#1490 design §4.4): the Timeline names a copy and shows its request from it. */
export interface TimelineWebResolutionOrigin {
  executionId: string;
  /** The Space that made it: a Motion Space, or a Timeline before #1490. */
  spaceId: string;
  /** Where it was asked from: a Motion Space, or a Timeline before #1490. */
  origin: WebAnimationExecutionOrigin;
  kind: Exclude<WebAnimationExecutionKind, "web_animation_export">;
  /** The whole prompt or modification instruction. */
  request: string;
  /** For a modification, the result it started from. */
  base?: { executionId: string; request: string };
}

/**
 * One snapshot of a document Space's body, without the body itself
 * (inner#1129). Times are UTC ISO at microsecond precision; `createdBy.name`
 * is the saver's personal studio name, null once that studio is gone.
 */
export interface DocumentVersion {
  id: string;
  projectId: string;
  spaceId: string;
  name: string | null;
  schemaVersion: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string | null };
}

/** The immutable source version a web-animation execution produced (inner#1711). `createdAt` is UTC ISO at microsecond precision. */
export interface WebAnimationSourceVersion {
  id: string;
  executionId: string;
  /** Private `web-animation/` keys, read only through the signed preview route. */
  packageKey: string;
  manifestKey: string;
  packageSha256: string;
  packageBytes: number;
  manifestSha256: string;
  /** The animation runtime the package was built with, as `@hyperframes/core@<version>`. */
  runtimeVersion: string;
  fontSetVersion: number;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  durationFrames: number;
  createdAt: string;
}
