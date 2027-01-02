// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Propose a comment, a rewrite, an insert or a setting card for a document
 * (inner#1509; the card, inner#2322 design 4.2).
 *
 * The target is the document Space the proposal names, as this conversation
 * last read it (inner#2258): each top-level block behind a `<!-- b:N -->`
 * marker in what the model read, and its plain text, which the page sent
 * beside it. The tool checks a proposal against those blocks and answers
 * with what the card draws; nothing lands until the user presses a button
 * on the card. A refusal says what is wrong, the rule it breaks and the facts
 * the agent needs, and the agent puts the proposal right from that.
 */

import { randomUUID } from "node:crypto";

import { tool, type Tool } from "ai";
import { z } from "zod";

import {
  extractElementSchema,
  hasWords,
  occurrences,
  readDocumentSchema,
  SETTING_FIELDS,
  SETTING_KINDS,
  type AgentRunsOn,
  type ChatDocumentBlock,
  type DocumentProposal,
  type ProposalRefused,
  type ProposedSettingCard,
  type ReadDocument,
} from "@breatic/shared";

import { turnedAway } from "@domain/agent/tools/failure.js";

/** What the tool answers with: the proposal, or why it was refused. */
export type DocumentProposalAnswer = (DocumentProposal & { placed: true }) | ProposalRefused;

/**
 * A setting card as the model sends it: its kind and an item in the extract
 * tool's shape. The fields are checked against the kind in the answer, so a
 * wrong one is refused with the fields that kind has.
 */
const cardInputSchema = z
  .object({
    kind: z.enum(SETTING_KINDS).describe("Which setting card: character, scene, prop or shot."),
    name: z.string().describe("The card's name: the character, the place, the prop, or the shot's label."),
    scenes: z.string().describe("The scenes it appears in, as the script numbers them; empty when unknown."),
    fields: z
      .record(z.string(), z.string())
      .describe(
        "Every field of its kind, each one present, empty when the work does not say it: " +
          SETTING_KINDS.map((kind) => `${kind}: ${SETTING_FIELDS[kind].join(", ")}`).join("; ") +
          ".",
      ),
    suggestions: z
      .array(z.object({ field: z.string(), value: z.string(), basis: z.string() }))
      .describe("For a field left empty: a suggested value and what in the work it rests on. The user adopts it or not."),
  })
  .describe("For a card only: the setting card to insert.");

export const documentEditInputSchema = z
  .object({
    space_id: z
      .string()
      .min(1)
      .describe("The document's Space id, as the Space list gives it; the document is read in this conversation first."),
    kind: z
      .enum(["comment", "rewrite", "insert", "card"])
      .describe(
        "comment: a remark on words in a block. rewrite: replace a whole block. insert: add new content. " +
          "card: add a setting card.",
      ),
    block: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "The N of the block's <!-- b:N --> marker. A comment or a rewrite targets it; an insert or a card goes after it, or at the end of the document when left out.",
      ),
    quote: z
      .string()
      .min(1)
      .optional()
      .describe(
        "For a comment only: the words in that block it hangs on, appearing there once. Written without Markdown " +
          "(no **, *, ~~, backticks, and a link as its words only, a formula as $$ and its LaTeX $$); " +
          "paragraphs and table cells one per line.",
      ),
    body: z
      .string()
      .optional()
      .describe("A comment's words, or the Markdown a rewrite puts in the block's place or an insert adds. A card has none."),
    card: cardInputSchema.optional(),
    source_space_id: z
      .string()
      .min(1)
      .optional()
      .describe(
        "For a card only: the document Space its content came from, read in this conversation; " +
          "the document it goes into when left out.",
      ),
    title: z.string().describe("The card's title: one short line saying what the proposal does."),
  })
  .strict();

type DocumentEditInput = z.infer<typeof documentEditInputSchema>;

/** A proposal as it is checked against its document, which is already found by its id. */
type ProposalInput = Omit<DocumentEditInput, "space_id">;

/**
 * A refusal.
 * @param reason - What is wrong, the rule and the facts.
 * @returns The answer.
 * @throws {never} Never.
 */
function refused(reason: string): ProposalRefused {
  return { placed: false, reason };
}

/**
 * The nearest heading at or above a block.
 * @param blocks - The document's blocks.
 * @param index - Where to start looking, counting down.
 * @returns The heading's text, or empty when there is none.
 * @throws {never} Never.
 */
function headingAbove(blocks: readonly ChatDocumentBlock[], index: number): string {
  for (let i = index; i >= 0; i -= 1) {
    const candidate = blocks[i];
    if (candidate?.type === "heading") return candidate.text;
  }
  return "";
}

/**
 * Why a comment's quote does not hold in its block, or null when it does.
 * @param quote - The words the agent quoted.
 * @param n - The block's number.
 * @param text - The block's plain text.
 * @returns The reason, or null.
 * @throws {never} Never.
 */
function quoteProblem(quote: string, n: number, text: string): string | null {
  if (!hasWords(quote)) {
    return "A comment hangs on words, and line breaks alone mark none; quote words from the block, or propose a rewrite or an insert.";
  }
  const times = occurrences(text, quote);
  if (times === 1) return null;
  if (times > 1) {
    return `The quote appears ${String(times)} times in block ${String(n)}; quote enough of the words around it that it appears once.`;
  }
  return (
    `The quote is not in block ${String(n)}. A quote is matched against the block's words without Markdown -- ` +
    "no **, *, ~~ or backticks, a link as its words only, a formula as $$ and its LaTeX $$ -- with paragraphs " +
    "and table cells one per line. " +
    `Block ${String(n)} reads: ${JSON.stringify(text)}`
  );
}

/**
 * Why the block a proposal names does not hold, or null when it does.
 * @param input - What the agent sent.
 * @param read - The document as last read.
 * @returns The reason, or null.
 * @throws {Error} When the block is in the document but was not read, saying to read it first.
 */
function blockProblem(input: ProposalInput, read: ReadDocument): string | null {
  if (input.block === undefined) {
    return input.kind === "insert" || input.kind === "card" ? null : `A ${input.kind} names the block it targets by its <!-- b:N --> number.`;
  }
  const first = read.first ?? 1;
  const target = read.blocks[input.block - first];
  if (target === undefined && read.blocksTotal !== undefined && input.block > read.blocksTotal) {
    return `There is no block ${String(input.block)} in ${JSON.stringify(read.spaceName)}: it has ${String(read.blocksTotal)} blocks.`;
  }
  // In the document but not read: a range, or a read cut short. A read stored
  // before the block count was kept tells only of a range past block 1.
  if (target === undefined && (read.blocksTotal !== undefined || first > 1)) {
    const shown =
      read.blocks.length === 0
        ? `None of the blocks of ${JSON.stringify(read.spaceName)} were read.`
        : `Block ${String(input.block)} is not among the blocks read of ${JSON.stringify(read.spaceName)}, which run ` +
          `from ${String(first)} to ${String(first + read.blocks.length - 1)}.`;
    throw turnedAway(`${shown} Read block ${String(input.block)} first, then propose on it.`);
  }
  if (target === undefined) {
    return `There is no block ${String(input.block)} among the blocks sent: they run from 1 to ${String(read.blocks.length)}.`;
  }
  return target.partial
    ? `Block ${String(input.block)} was cut at the limit, so its whole text was not sent and it cannot be proposed on.`
    : null;
}

/**
 * A card the model sent, checked against its kind's fields, or why it does
 * not hold.
 * @param card - The card as sent.
 * @param sourceSpaceId - The Space its content came from.
 * @returns The card, or the reason.
 * @throws {never} Never.
 */
function checkedCard(card: z.infer<typeof cardInputSchema>, sourceSpaceId: string): ProposedSettingCard | string {
  const { kind, ...item } = card;
  if (!item.name.trim()) return "The card has no name: a setting card is known by its name.";
  const parsed = extractElementSchema(kind).safeParse(item);
  if (!parsed.success) {
    return (
      `A ${kind} card carries exactly these fields, each present and empty when the work does not say it, ` +
      `and suggestions only for them: ${SETTING_FIELDS[kind].join(", ")}. ` +
      `Sent fields: ${Object.keys(item.fields).join(", ") || "none"}; ` +
      `suggested fields: ${item.suggestions.map((one) => one.field).join(", ") || "none"}.`
    );
  }
  const { fields } = item;
  const filled = [...new Set(item.suggestions.map((one) => one.field).filter((field) => fields[field]?.trim()))];
  if (filled.length > 0) {
    return `A suggestion goes only on a field left empty, and these fields already have a value: ${filled.join(", ")}.`;
  }
  return { kind, item: parsed.data, sourceSpaceId } as ProposedSettingCard;
}

/**
 * A card's words as text, so a card read back without its drawing still says
 * what it was.
 * @param card - The card.
 * @returns One line per filled field after its name.
 * @throws {never} Never.
 */
function cardSummary(card: ProposedSettingCard): string {
  const fields = Object.entries(card.item.fields as Record<string, string>).filter(([, value]) => value.trim() !== "");
  return [`${card.kind} card: ${card.item.name}`, ...(card.item.scenes ? [`scenes: ${card.item.scenes}`] : []), ...fields.map(([field, value]) => `${field}: ${value}`)].join("\n");
}

/**
 * The answer for one proposal: checked against the document's blocks as last
 * read, and filled in with what the card and the landing read.
 * @param input - What the agent sent.
 * @param open - The document as this conversation last read it.
 * @param proposalId - The id this proposal is known by from here on.
 * @param readSpaceIds - The document Spaces this conversation has read, which a card's content may come from.
 * @returns The proposal, or why it was refused.
 * @throws {Error} When the block it names is in the document but was not read.
 */
export function answerDocumentEdit(
  input: ProposalInput,
  open: ReadDocument,
  proposalId: string,
  readSpaceIds: readonly string[] = [open.spaceId],
): DocumentProposalAnswer {
  const problem = blockProblem(input, open);
  if (problem !== null) return refused(problem);
  if (input.kind === "comment" && input.quote === undefined) {
    return refused("A comment carries a quote: the words in its block it hangs on.");
  }
  if (input.kind !== "comment" && input.quote !== undefined) {
    return refused(`Only a comment carries a quote; a ${input.kind} does not.`);
  }
  if (input.kind === "card") return answerCard(input, open, proposalId, readSpaceIds);
  if (input.card !== undefined || input.source_space_id !== undefined) {
    return refused(`Only a card proposal carries a card and its source; a ${input.kind} does not.`);
  }
  if (input.body === undefined || input.body.trim() === "") return refused("The body holds nothing.");
  const index = input.block === undefined ? open.blocks.length - 1 : input.block - (open.first ?? 1);
  const target = input.block === undefined ? undefined : open.blocks[index];
  if (input.quote !== undefined && target !== undefined) {
    const wrong = quoteProblem(input.quote, index + (open.first ?? 1), target.text);
    if (wrong !== null) return refused(wrong);
  }
  return {
    placed: true,
    proposalId,
    spaceId: open.spaceId,
    spaceName: open.spaceName,
    kind: input.kind,
    blockId: target?.id ?? null,
    ...(input.quote === undefined ? {} : { quote: input.quote }),
    body: input.body,
    title: input.title,
    heading: headingAbove(open.blocks, index),
    original: target?.text ?? "",
    blockType: target?.type ?? null,
    lossy: input.kind === "rewrite" && target !== undefined ? target.lossy : false,
  };
}

/**
 * The answer for a card proposal, whose block already holds.
 * @param input - What the agent sent.
 * @param open - The document it goes into.
 * @param proposalId - The proposal's id.
 * @param readSpaceIds - The document Spaces this conversation has read.
 * @returns The proposal, or why it was refused.
 * @throws {never} Never.
 */
function answerCard(input: ProposalInput, open: ReadDocument, proposalId: string, readSpaceIds: readonly string[]): DocumentProposalAnswer {
  if (input.card === undefined) return refused("A card proposal carries a card: its kind and its fields.");
  const source = input.source_space_id ?? open.spaceId;
  if (!readSpaceIds.includes(source)) {
    return refused(
      `A card's content comes from a document Space read in this conversation, and ${source} is not one. ` +
        `The documents read are: ${readSpaceIds.join(", ")}.`,
    );
  }
  const card = checkedCard(input.card, source);
  if (typeof card === "string") return refused(card);
  const index = input.block === undefined ? open.blocks.length - 1 : input.block - (open.first ?? 1);
  const target = input.block === undefined ? undefined : open.blocks[index];
  return {
    placed: true,
    proposalId,
    spaceId: open.spaceId,
    spaceName: open.spaceName,
    kind: "card",
    blockId: target?.id ?? null,
    body: cardSummary(card),
    title: input.title,
    heading: headingAbove(open.blocks, index),
    original: target?.text ?? "",
    blockType: target?.type ?? null,
    lossy: false,
    card,
  };
}

/**
 * The one line the model reads back. The proposal is for the user; the
 * model sent it, and repeating it into every later turn costs it again.
 * @param answer - What the tool answered.
 * @returns A sentence saying it is on screen, or why it is not.
 * @throws {never} Never.
 */
export function renderDocumentProposalForModel(answer: DocumentProposalAnswer): string {
  return answer.placed
    ? "The proposal is on screen as a card. The user decides whether to apply it."
    : `That proposal was refused, so nothing is on screen. ${answer.reason}`;
}

/**
 * The line a local Agent reads back, whose edit lands by itself (inner#2487).
 * @param answer - What the tool answered.
 * @returns A sentence saying it is in the document, or why it is not.
 * @throws {never} Never.
 */
function renderLandedEditForModel(answer: DocumentProposalAnswer): string {
  return answer.placed ? "It is in the document." : `That was refused, so nothing changed in the document. ${answer.reason}`;
}

/** What this tool is handed in its context: each document as this conversation last read it. */
export interface ProposeDocumentContext extends Record<string, unknown> {
  readDocuments: ReadDocument[];
}

const proposeDocumentContextSchema: z.ZodType<ProposeDocumentContext> = z.object({
  readDocuments: z.array(readDocumentSchema),
});

/**
 * The document a proposal names, as this conversation last read it.
 * @param spaceId - The Space id the proposal names.
 * @param context - What the turn read.
 * @returns The document.
 * @throws {Error} When the conversation has not read that document, saying to read it first.
 */
function readDocumentOf(spaceId: string, context: ProposeDocumentContext): ReadDocument {
  const read = context.readDocuments.find((doc) => doc.spaceId === spaceId);
  if (read !== undefined) return read;
  throw turnedAway(
    `Document ${spaceId} has not been read in this conversation, so there is no block to propose on. ` +
      "Read the document first, then propose on the blocks it shows.",
  );
}

/**
 * The document proposal tool.
 * @param runsOn - Where the Agent runs: a local one's edit lands without a card (inner#2487).
 * @returns The tool.
 * @throws {never} Never.
 */
export function makeProposeDocumentEdit(runsOn: AgentRunsOn = "online"): Tool<DocumentEditInput, DocumentProposalAnswer, ProposeDocumentContext> {
  const local = runsOn === "local";
  return tool({
    description:
      (local
        ? "Put a comment on, a rewrite of, or an insert into a document Space; it is there as soon as the check passes. "
        : "Propose a comment on, a rewrite of, or an insert into a document Space, as a card the user applies with one press. ") +
      "Name the document by its `space_id` from the Space list, and read it first: the proposal is " +
      "checked against the blocks this conversation last read of it, where each top-level block follows a " +
      "<!-- b:N --> marker: name a block by that N. A comment hangs on " +
      "words in one block and the user can reply to it or resolve it; a rewrite replaces one whole block with " +
      "your Markdown; an insert adds Markdown -- paragraphs, headings (#, ## and ### only: the document has three " +
      "levels, and deeper ones land as ###), lists, a table, a formula (LaTeX between $$ inside a line, or with " +
      "$$ on lines of their own for one on its own line; a single $ is a character) -- after a block or at the " +
      "end. " +
      (local ? "" : "Nothing changes in the document until the user presses the card. ") +
      "One proposal per change: several " +
      "changes are several calls, and content that follows one place -- a run of paragraphs, several scenes -- " +
      "goes in one insert, in the order it reads. An image, video or audio in the Markdown lands only when its " +
      "address is in our storage (a file uploaded or saved here); an outside link is left out. " +
      "A card adds a setting card -- character, scene, prop or shot -- the same card the document's extract " +
      "makes: its name, the scenes it appears in, every field of its kind from what the work says, and for a " +
      "field the work leaves empty a suggested value and its basis, which the user adopts or not. One card per " +
      "call; name in `source_space_id` the document its content came from when that is another one you read.",
    inputSchema: documentEditInputSchema,
    contextSchema: proposeDocumentContextSchema,
    metadata: { runningLine: "chat.tool.proposingDocumentEdit" },
    toModelOutput: ({ output }) => ({ type: "text", value: local ? renderLandedEditForModel(output) : renderDocumentProposalForModel(output) }),
    execute: (
      input: DocumentEditInput,
      // The signal is unused: the check reads only what the context holds.
      // Declared so every tool has the same shape.
      { context }: { abortSignal?: AbortSignal; context: ProposeDocumentContext },
    ): Promise<DocumentProposalAnswer> => {
      const { space_id: spaceId, ...proposal } = input;
      // A throw is the model's failed call, which tells it what to do (inner#2258).
      return Promise.resolve().then(() =>
        answerDocumentEdit(
          proposal,
          readDocumentOf(spaceId, context),
          randomUUID(),
          context.readDocuments.map((doc) => doc.spaceId),
        ));
    },
  });
}
