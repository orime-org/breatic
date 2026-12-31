// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * API request schemas — re-exported from `@breatic/shared`.
 *
 * Server-only schemas (mini-tool discriminated unions) remain defined
 * here. Shared schemas are the single source of truth.
 */

// ── Re-export shared schemas ────────────────────────────────────────
export {
  registerSchema,
  signupVerifySchema,
  setupStudioSchema,
  loginSchema,
  googleBeginSchema,
  desktopHandoffSchema,
  desktopExchangeSchema,
  chatMessageSchema,
  localComputerBodySchema,
  localEventsQuerySchema,
  localPresenceSchema,
  localRunAnswerSchema,
  localRunFinishSchema,
  localRunFramesSchema,
  localRunMessagesSchema,
  localRunTakeSchema,
  localToolCallSchema,
  taskCreateSchema,
  understandSchema,
  transcribeSchema,
  nodeHistorySnapshotSchema,
  canvasPasteSchema,
  projectCreateSchema,
  checkoutSchema,
  paymentConfirmSchema,
  paymentCancelSchema,
  paymentHistoryQuerySchema,
  paginationSchema,
  chatConversationsQuerySchema,
  chatOpenSchema,
  chatEarlierMessagesQuerySchema,
  chatCreateConversationSchema,
  chatUpdateConversationSchema,
  chatMoveConversationSchema,
  chatSetModelSchema,
  agentInstructionsQuerySchema,
  chatAgentStatusQuerySchema,
  agentInstructionsSaveSchema,
} from "@breatic/shared";

// ── Server-only schemas (complex discriminated unions) ───────────────

import { z } from "zod";
import { USAGE_RANGES, creditAmountFormatQuerySchema, SETTING_KINDS, ARCHIVED_PROJECT_SORTS, LIVE_PROJECT_SORTS, TEXT_TOOL_INSTRUCTIONS_MAX, TEXT_TOOL_LANGUAGES, TEXT_TOOL_TONES } from "@breatic/shared";
import { creditLotService } from "@breatic/domain";

// Mini-Tools: Text
/**
 * A hard ceiling on any text a text tool receives, against abuse only. The
 * budgets users actually meet live in `config/text-tools.yaml` and are checked
 * in the route, so operations can change them without a release.
 */
const TEXT_TOOL_HARD_CEILING = 2_000_000;

const textToolBase = z.object({
  project_id: z.string().uuid(),
  document: z.string().max(TEXT_TOOL_HARD_CEILING).optional(),
  selection: z.string().max(TEXT_TOOL_HARD_CEILING).optional(),
  instructions: z.string().optional(),
  node_ids: z.array(z.string()).min(1).optional(),
});

/** What every document command carries: the selection and the context around it. */
const onSelection = {
  document: z.string().max(TEXT_TOOL_HARD_CEILING),
  selection: z.string().min(1).max(TEXT_TOOL_HARD_CEILING),
};

export const textToolSchema = z.discriminatedUnion("tool", [
  textToolBase.extend({ tool: z.literal("polish"), ...onSelection }),
  textToolBase.extend({ tool: z.literal("expand"), ...onSelection }),
  textToolBase.extend({ tool: z.literal("shorten"), ...onSelection }),
  textToolBase.extend({ tool: z.literal("summarize"), ...onSelection }),
  textToolBase.extend({ tool: z.literal("translate"), ...onSelection, language: z.enum(TEXT_TOOL_LANGUAGES) }),
  textToolBase.extend({ tool: z.literal("rewrite"), ...onSelection, style: z.enum(TEXT_TOOL_TONES).optional() }),
  textToolBase.extend({
    tool: z.literal("custom"),
    ...onSelection,
    instructions: z.string().trim().min(1).max(TEXT_TOOL_INSTRUCTIONS_MAX),
  }),
  textToolBase.extend({ tool: z.literal("continue"), ...onSelection }),
  textToolBase.extend({ tool: z.literal("generate"), instructions: z.string() }),
  textToolBase.extend({ tool: z.literal("character"), name: z.string(), traits: z.string().optional(), context: z.string().optional() }),
  textToolBase.extend({ tool: z.literal("script"), scene_description: z.string(), characters: z.array(z.string()).optional() }),
  textToolBase.extend({
    tool: z.literal("extract"),
    kind: z.enum(SETTING_KINDS),
    document: z.string().min(1).max(TEXT_TOOL_HARD_CEILING),
  }),
]);

/**
 * The `Idempotency-Key` header, as the charge will read it.
 *
 * The header travels into the charge as its reference key, where
 * `REFKEY_PATTERN` refuses anything outside it. Refusing there is refusing
 * too late: the model has already run and the tokens are already spent, so
 * the caller pays for a run whose charge cannot be recorded. The same pattern
 * is asked here, at the door, and the answer is a `422` before any of that.
 *
 * Absent is fine — the route then mints a key of its own and each retry is
 * its own charge.
 * Hono lowercases header names, so the key below is the name as it arrives.
 */
export const idempotencyKeyHeaderSchema = z.object({
  "idempotency-key": z
    .string()
    .regex(creditLotService.REFKEY_PATTERN)
    .optional(),
});

/**
 * Both ids in the attachment path.
 *
 * `aid` for the reason `idParamSchema` gives -- it goes to a query. `cid` is
 * not read by the handler at all, and is declared here so that the path
 * means what it says:
 * an attachment named under a conversation that is not one is not a request
 * this route should be answering.
 */
export const attachmentParamSchema = z.object({
  cid: z.string().uuid(),
  aid: z.string().uuid(),
});

/**
 * Keyset paging for the credit overlay. Both fields are optional: the first
 * page asks for neither, and the page size falls back to the configured
 * default when the client omits it. Kept as strings because the service
 * clamps `limit` against `config/limits.yaml` and treats a malformed cursor
 * as "first page" — a garbage value from the network must not fail the panel.
 */
export const creditPageQuerySchema = creditAmountFormatQuerySchema.extend({
  limit: z.string().optional(),
  cursor: z.string().optional(),
});

/**
 * `GET /studio/:slug/projects`: which list, how it is sorted, and the page.
 *
 * A sort the list does not offer is refused, so the live list cannot be asked
 * for the archive order and the other way round. `limit` is clamped by the
 * service against `config/limits.yaml`; a malformed cursor reads as the first
 * page there.
 */
export const projectListQuerySchema = z
  .object({
    archived: z.enum(["true", "false"]).optional(),
    sort: z.enum([...LIVE_PROJECT_SORTS, ...ARCHIVED_PROJECT_SORTS]).optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().positive().optional(),
  })
  .refine(
    (q) =>
      q.sort === undefined ||
      (q.archived === "true"
        ? (ARCHIVED_PROJECT_SORTS as readonly string[]).includes(q.sort)
        : (LIVE_PROJECT_SORTS as readonly string[]).includes(q.sort)),
    { path: ["sort"] },
  );

/**
 * Purchases, optionally narrowed to one lifecycle. Three sections read the
 * same list and each wants its own subset, and narrowing after the page is
 * cut would leave a page with nothing on it while the cursor says there is
 * more.
 */
export const creditLotQuerySchema = creditPageQuerySchema.extend({
  lifecycle: z
    .enum(["active", "depleted", "refund_pending", "refunding", "refunded"])
    .optional(),
});

/** The zone the user's browser reported; one the server does not know reads as UTC. */
const timeZoneSchema = z.string().max(64).optional();

/** A Studio's credits: its ledger's paging, and the zone its last 30 days are read in. */
export const studioCreditsQuerySchema = creditPageQuerySchema.extend({ time_zone: timeZoneSchema });

/** A Studio's ledger: its paging, and what narrows it. */
export const studioLedgerQuerySchema = creditPageQuerySchema.extend({
  project_id: z.string().uuid().optional(),
  actor_id: z.string().uuid().optional(),
});

/** What a Studio or a Project consumed: the span it is read over. */
export const usageQuerySchema = creditAmountFormatQuerySchema.extend({
  range: z.enum(USAGE_RANGES).default("30d"),
  time_zone: timeZoneSchema,
});

/** The ledger takes the same paging, plus an optional studio filter. */
export const creditLedgerQuerySchema = creditPageQuerySchema.extend({
  studioId: z.string().uuid().optional(),
});

/**
 * Which studio may spend a purchase. `null` means unassigned, so the field is
 * required rather than optional: omitting it is a malformed request, while
 * sending null is an instruction to take the purchase back.
 */
export const designationSchema = z.object({
  studioId: z.string().uuid().nullable(),
});

/**
 * A uuid named in a path.
 *
 * Without it the id goes straight to a query, where PG rejects a malformed
 * uuid by throwing -- and nothing recognises that throw, so an input that
 * should read as "no such thing" comes back as a 500 with an error-level log
 * behind it, which anyone can produce as fast as they can send requests.
 */
export const idParamSchema = z.object({ id: z.string().uuid() });

/** The project a conversation request is made in (inner#1717). */
export const chatProjectBodySchema = z.object({ project_id: z.string().uuid() });

/** Which conversation's run to stop, in which project (inner#1717). */
export const chatStopSchema = z.object({
  conversation_id: z.string().uuid(),
  project_id: z.string().uuid(),
  /** The run the page reads; a stop naming another leaves the conversation's run alone. Absent from a page that predates it. */
  run_id: z.string().uuid().optional(),
});

/** A waiting message of a conversation (inner#1717). */
export const chatQueueParamSchema = z.object({ id: z.string().uuid(), messageId: z.string().uuid() });

export { creditAmountFormatQuerySchema } from "@breatic/shared";

/** A comma-separated list in a query parameter; absent or empty reads as none. Pipe it into the entry rules. */
export const commaListQuerySchema = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === "" ? [] : value.split(",")));
