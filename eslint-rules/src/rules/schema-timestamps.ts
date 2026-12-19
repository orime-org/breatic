// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { createRule } from "#rules/create-rule";

/**
 * Tables that legitimately have no `deleted_at`, and why.
 *
 * Every entry is an append-only record or an internal queue: nothing ever
 * soft-deletes one, so a `deleted_at` column would be a column no code
 * writes. Kept in the rule rather than in the config because each entry is
 * a judgement that needs its reasoning next to it — an allowlist with no
 * stated reason becomes a place to park violations.
 */
const NO_SOFT_DELETE: ReadonlyMap<string, string> = new Map([
  ["creditCompensations", "immutable funding evidence; deleting a receipt hides the provenance of credits already issued"],
  ["creditGifts", "immutable registration claim or operator funding evidence; removing a registration claim would permit a second grant"],
  ["creditGrantOperations", "immutable original grant decisions retain their idempotency keys permanently; deleting a decision would permit duplicate funding"],
  ["creditLotInvalidationOperations", "immutable original invalidation decisions retain keys after the lot changes; deleting one would allow the same key to act again"],
  ["influencers", "one row per influencer code (0142, inner#2157): every account points at a code with a RESTRICT foreign key and its revenue share is settled by it, so a code is permanent; disabling is disabled_at, never removal"],
  ["influencerOperations", "immutable decisions of the influencer internal endpoints (0142, inner#2157), as creditGrantOperations: deleting one would let the same key open or change an influencer a second time"],
  ["paymentReceipts", "immutable receipt of a completed payment (0131, inner#1993); a lot's source points at it, so removing one hides where credits already issued came from"],
  ["commerceRequests", "immutable record of a billing-service write and its answer (0131, inner#1993); removing one would let a replay of the same key act a second time"],
  ["commerceOutbox", "internal transactional-outbox queue (0131, inner#1993), like projectLifecycleOutbox: appended in a business transaction, then either marked sent by the relay and kept, or moved with its id, seq and payload to commerceOutboxDeadLetters"],
  ["commerceOutboxDeadLetters", "outbox rows refused for good (0131, inner#1993), kept for a person to resolve; a deleted one is an event that silently never happened"],
  ["enterpriseCreditPurchaseOperations", "immutable corporate purchase decisions retain the original key permanently to prevent duplicate funding"],
  ["creditEnterprisePurchases", "immutable corporate purchase receipts outlive their credit lots and retain the original contract evidence"],
  [
    "membershipTierChanges",
    "append-only ledger of tier moves: the column on users holds the current tier and every change to it is appended here, so deleting a row leaves a history that no longer adds up to the value on the account",
  ],
  [
    "creditSources",
    "the receipt a lot of credits came from (0079, #259): every lot points at one, and each kind of source shares this row's primary key, so soft-deleting it would leave a lot pointing at a receipt that no longer says what it was for. A receipt outlives the credits it opened — there is no state in which one stops having been issued",
  ],
  [
    "creditLedger",
    "append-only credit ledger (0061): a lot's remaining balance IS this table summed over that lot, so deleting a row would silently change a balance that has already been spent against, and deleting a topup row would make that payment grantable again",
  ],
  [
    "agentUsageRecords",
    "append-only record of what each paid agent call cost us (0083, #296): a row says money already left, so deleting one would make an operation's cost look smaller than what was paid for it. The same carve-out as creditLedger",
  ],
  [
    "studioCreditDebts",
    "what a studio owes (0063): soft-deleting the row is the debt vanishing, and preventing exactly that is the only reason this table exists. What becomes of a debt when its studio is deleted is a business decision — transfer it, write it off — not a hidden row",
  ],
  [
    "creditHolds",
    "credits reserved for running work (0099, inner#1611): a hold ends by being released, and `status` records that; soft-deleting a row would release a hold without saying so, and the admission it was counted in could no longer be reconstructed",
  ],
  [
    "creditChargeRequests",
    "internal charge outbox (0121, inner#1617): appended in the delivery transaction and settled by the credit engine, kept as the record that the charge was asked for; soft-deleting a pending row would drop a charge without saying so",
  ],
  [
    "projectLifecycleOutbox",
    "internal transactional-outbox command queue, not a business entity: appended in a business tx, marked sent_at by the relay, retained as an audit trail",
  ],
  [
    "adsConversionUploads",
    "record of what was reported to an ad platform (0094, inner#1442): the platform keeps the conversion whatever happens to the row, and a refund looks the row up to restate it, so a missing row would make a refund upload a brand-new zero-value conversion instead",
  ],
  [
    "analyticsConsentEvents",
    "consent receipts (0094, inner#1442 §4.4.6): a receipt is the record that a person made that choice, so it is never edited; it is removed whole when it lapses or the account is erased, and a soft-deleted receipt would still be a choice on file",
  ],
  [
    "membershipExpiryReminders",
    "claims for prepaid end dates reminded once (0164, inner#2158), like analyticsMilestones: a row is the record that the reminder already went out, so removing it would remind the same end date a second time",
  ],
  [
    "analyticsMilestones",
    "claims for milestones reported once (0094, inner#1442): a row is the record that the milestone already happened, so removing it would report the same milestone a second time",
  ],
  [
    "presentationPinObjects",
    "the object set of a presentation pin (0130, inner#1306 §7.15): a row is a key the pin references now, and whether the reference is live is the parent pin's deleted_at; a row leaves only when the pin stops referencing the key (a selected pin's whole-set Mv, a stitch's Drop), in the transaction that registers the key for reclaim, so a soft-deleted row would be a second, stale answer to whether a key is pinned",
  ],
  [
    "storageReclaimQueue",
    "internal work queue for the offline reclaim job: the physical object still needs reclaiming after its project is gone, so the row must not follow a project delete",
  ],
  [
    "taskUpstreamSteps",
    "a task's own execution record (0085, #2156): each row is one upstream call the worker made or will make for that task, and what the task is billed is summed over them. It follows its task, which carries deleted_at; a step soft-deleted on its own would drop a paid call from the bill",
  ],
  [
    "projectLastOpened",
    "per-user upsert tracker behind the Recent feed: a row for a deleted project is filtered out by the query's join, so a leftover row is harmless. Its mutable column is last_opened_at; there is no updated_at either",
  ],
  [
    "projectEdits",
    "one row per project saying when it was last edited, moved forward in place: a row for a deleted project is filtered out by the studio list's join, so a leftover row is harmless. The same carve-out as projectLastOpened; its mutable column is last_edited_at, so there is no updated_at either",
  ],
  [
    "uploadGrants",
    "single-use presign grant, consumed once by /uploaded and retained as an anti-replay marker. Nobody deletes a grant — it is spent. Same append-only carve-out as the two queues above. It was never allowlisted because the guard this rule replaces silently credited it with a deleted_at that belongs to the table below it: the token appeared in a comment past this table's closing paren, and the guard read whole line ranges rather than the table",
  ],
]);

/**
 * Reads the column names out of a `pgTable` call's second argument.
 * @param columns The AST node in the columns position.
 * @returns The declared keys and spreads, or null if not an object literal.
 */
function columnKeysOf(
  columns: TSESTree.Node | undefined,
): ReadonlySet<string> | null {
  if (columns?.type !== AST_NODE_TYPES.ObjectExpression) return null;
  const keys = new Set<string>();
  for (const property of columns.properties) {
    if (property.type === AST_NODE_TYPES.SpreadElement) {
      if (property.argument.type === AST_NODE_TYPES.Identifier) {
        keys.add(`...${property.argument.name}`);
      }
      continue;
    }
    if (property.key.type === AST_NODE_TYPES.Identifier) {
      keys.add(property.key.name);
    } else if (property.key.type === AST_NODE_TYPES.Literal) {
      keys.add(String(property.key.value));
    }
  }
  return keys;
}

/**
 * Every table carries created_at, and deleted_at unless justified.
 *
 * `created_at` has no exemption: without it there is no way to ask when a
 * row appeared, and that question comes up in every incident. `deleted_at`
 * carries the soft-delete mandate — rows are marked, never removed, so a
 * foreign key never dangles and a mistake stays recoverable.
 *
 * Reads the columns object rather than a range of lines. The guard this
 * replaces treated everything between one `pgTable(` and the next as the
 * table's own text, which credited `upload_grants` with a `deleted_at`
 * that was in fact a comment about the table below it — measured, and the
 * reason that table now appears in the allowlist with its reasoning.
 *
 * Fails closed when the columns argument is not an object literal: a guard
 * that cannot see the columns must say so, not pass.
 */
export const schemaTimestamps = createRule<
  [{ noSoftDelete?: Record<string, string> }],
  "missingCreatedAt" | "missingDeletedAt" | "unreadableColumns"
>({
  name: "schema-timestamps",
  meta: {
    type: "problem",
    docs: {
      description: "Drizzle tables carry created_at, and deleted_at unless exempt",
    },
    schema: [
      {
        type: "object",
        properties: {
          // Another repository's own tables with nothing to soft-delete,
          // each with its reason, the same bar as NO_SOFT_DELETE.
          noSoftDelete: { type: "object", additionalProperties: { type: "string", minLength: 1 } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      missingCreatedAt:
        "Table '{{table}}' has no created_at. Use the timestamps helper, or a standalone created_at for an append-only table.",
      missingDeletedAt:
        "Table '{{table}}' has no deleted_at. Rows are soft-deleted, never removed. If this table genuinely has nothing to soft-delete, add it to NO_SOFT_DELETE in this rule with the reason.",
      unreadableColumns:
        "Cannot read the columns of '{{table}}' — the second argument to pgTable is not an object literal, so the required timestamp columns cannot be verified.",
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    /**
     * Whether a table is exempt from carrying deleted_at.
     * @param table - The table's variable name.
     * @returns True when this rule's list or the repository's own list names it.
     */
    const exempt = (table: string): boolean => NO_SOFT_DELETE.has(table) || Object.hasOwn(options.noSoftDelete ?? {}, table);
    return {
      VariableDeclarator(node: TSESTree.VariableDeclarator): void {
        const init = node.init;
        if (
          init?.type !== AST_NODE_TYPES.CallExpression ||
          init.callee.type !== AST_NODE_TYPES.Identifier ||
          init.callee.name !== "pgTable" ||
          node.id.type !== AST_NODE_TYPES.Identifier
        ) {
          return;
        }

        const table = node.id.name;
        const keys = columnKeysOf(init.arguments[1]);
        if (keys === null) {
          context.report({
            node,
            messageId: "unreadableColumns",
            data: { table },
          });
          return;
        }

        if (!keys.has("createdAt") && !keys.has("...timestamps")) {
          context.report({
            node,
            messageId: "missingCreatedAt",
            data: { table },
          });
        }
        if (!keys.has("deletedAt") && !exempt(table)) {
          context.report({
            node,
            messageId: "missingDeletedAt",
            data: { table },
          });
        }
      },
    };
  },
});
