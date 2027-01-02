// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas as the agent read it (inner#2039): the page sends it beside what
 * the model reads, the server keeps it, and a canvas proposal on existing
 * nodes is checked against it and carries each node it acts on as read.
 */
import { z } from "zod";

/**
 * What a generating node runs as it stands, as the agent read it: the current
 * mode's model and params, and its words written as text with each @ as the
 * node's name.
 */
const readGenerationSchema = z.object({
  mode: z.string(),
  model: z.string(),
  params: z.record(z.string(), z.json()),
  prompt: z.string().optional(),
  /** The shots it runs, when it is on Multi-shot. */
  shots: z.array(z.object({ prompt: z.string(), duration: z.number() })).optional(),
  /** Whether a clip is on Multi-shot; only a video carries it. */
  multiShot: z.boolean().optional(),
  /** The shots a clip on Single shot keeps for when Multi-shot is turned on again. */
  heldShots: z.array(z.object({ prompt: z.string(), duration: z.number() })).optional(),
  lines: z.array(z.object({ speaker: z.number(), prompt: z.string() })).optional(),
  /** How many results it asks for, when the node sets a count. */
  outputCount: z.number().optional(),
  /** Each mode's prompt words, for a proposal that switches the node to another mode. */
  promptsByMode: z.record(z.string(), z.string()).optional(),
  /** Each mode's lyrics, for a song model's second editor. */
  lyricsByMode: z.record(z.string(), z.string()).optional(),
  /**
   * What each mode's slots hold, by mode and then by the slot's param, as the
   * node stores them; modes share param names for different slots, and an
   * empty slot is left out.
   */
  slots: z.record(z.string(), z.record(z.string(), z.json())).optional(),
});

/** What a read generating node runs, as {@link readGenerationSchema} describes it. */
export type ReadGeneration = z.infer<typeof readGenerationSchema>;

/**
 * One node of a read canvas (inner#2039): the fields a proposal on it may
 * change, as the read showed them. `partial` says the model got its name
 * alone, `cut` names the fields whose words reached the model cut short; the
 * values here are whole either way.
 */
const readCanvasNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  name: z.string(),
  locked: z.boolean(),
  /** The address of the material or result it holds. */
  content: z.string().optional(),
  /** A text node's words. */
  text: z.string().optional(),
  generation: readGenerationSchema.optional(),
  /** Set on a node whose draft switch is on where its runs make no draft: they go to no gateway of ours. */
  draftOff: z.literal(true).optional(),
  /** Set on a node whose runs go out with relaxed moderation, which `generation` leaves out (inner#2512). */
  relaxed: z.literal(true).optional(),
  /**
   * The nodes its words @, by id, each with the name the read wrote it as: a
   * name is the other node's, so the press reads these words by the same names.
   */
  mentions: z.record(z.string(), z.string()).optional(),
  partial: z.boolean(),
  cut: z.array(z.string()),
});

/** One node of a read canvas, as {@link readCanvasNodeSchema} describes it. */
export type ReadCanvasNode = z.infer<typeof readCanvasNodeSchema>;

/**
 * A node's read record (inner#2039): the node as read, without how it reached
 * the model (`partial`, `cut`), what it is (`id`, `type`), whose key its runs
 * use (`draftOff`), whether they are relaxed (`relaxed`) and its lock, which the press judges on its own. A proposal
 * carries it as a node's `before`, and
 * the press finds the node unchanged only while it still reads the same.
 */
export const readRecordSchema = readCanvasNodeSchema.omit({ id: true, type: true, locked: true, draftOff: true, relaxed: true, partial: true, cut: true });

/** A node's read record, as {@link readRecordSchema} describes it. */
export type ReadRecord = z.infer<typeof readRecordSchema>;

/**
 * A read node's record, the same however the node was read.
 * @param node - The node as read, with or without how it reached the model.
 * @returns Its record.
 * @throws {never} Never.
 */
export function readRecordOf(node: Omit<ReadCanvasNode, "partial" | "cut"> & Partial<Pick<ReadCanvasNode, "partial" | "cut">>): ReadRecord {
  const { id: _id, type: _type, locked: _locked, draftOff: _draftOff, relaxed: _relaxed, partial: _partial, cut: _cut, ...record } = node;
  return record;
}

/**
 * A canvas as one read in a conversation showed it (inner#2039): kept by the
 * server beside what the model read, and what a canvas proposal on existing
 * nodes is checked against, the way a read document's blocks are.
 */
export const readCanvasSchema = z.object({
  spaceId: z.string().min(1),
  spaceName: z.string(),
  nodes: z.array(readCanvasNodeSchema),
  edges: z.array(z.object({ source: z.string().min(1), target: z.string().min(1) })),
});

/** A read canvas, as {@link readCanvasSchema} describes it. */
export type ReadCanvas = z.infer<typeof readCanvasSchema>;

/** What of a canvas proposal's answer says which nodes of the canvas it changes. */
const proposalAnswer = z.object({
  spaceId: z.string(),
  nodes: z.array(z.object({ existing: z.string().optional(), before: z.unknown().optional(), remove: z.literal(true).optional() })),
  removeEdges: z.array(z.object({ fromIndex: z.number(), toIndex: z.number() })).optional(),
});

/**
 * Canvases as read, without the nodes a canvas proposal changes (inner#2039):
 * the conversation cannot see whether the user pressed the card, so what it
 * read of them no longer holds, and the next proposal on one of them has it
 * read again. A node whose words @ a node it removes, or unwires from it,
 * changes too: those words lose that @. Their edges stay: a change to a node leaves its edges, and an
 * edge a card removed is taken as done when the next card removes it.
 * @param canvases - The canvases as read so far.
 * @param answer - What the proposal tool answered.
 * @returns The canvases.
 * @throws {never} Never.
 */
export function withoutProposed(canvases: readonly ReadCanvas[], answer: unknown): ReadCanvas[] {
  const parsed = proposalAnswer.safeParse(answer);
  if (!parsed.success) return [...canvases];
  const { spaceId, nodes, removeEdges = [] } = parsed.data;
  const changed = new Set(nodes.flatMap((node) => (node.before === undefined ? [] : [node.existing])));
  const removed = new Set(nodes.flatMap((node) => (node.remove === true ? [node.existing] : [])));
  const unwired = new Set(removeEdges.map(({ fromIndex, toIndex }) => `${nodes[fromIndex]?.existing ?? ""}>${nodes[toIndex]?.existing ?? ""}`));
  return canvases.map((canvas) =>
    canvas.spaceId !== spaceId
      ? canvas
      : {
        ...canvas,
        nodes: canvas.nodes.filter((node) =>
          !changed.has(node.id) && !Object.keys(node.mentions ?? {}).some((source) => removed.has(source) || unwired.has(`${source}>${node.id}`))),
      });
}

/**
 * Canvases as read so far with newer reads laid over them (inner#2039): each
 * node as its newest read showed it, and each edge as the newest read of the
 * node it goes into had it.
 * @param known - The canvases as read so far.
 * @param reads - Newer reads, oldest first.
 * @returns The canvases, one per Space.
 * @throws {never} Never.
 */
export function withCanvasReads(known: readonly ReadCanvas[], reads: readonly ReadCanvas[]): ReadCanvas[] {
  const last = new Map(known.map((canvas) => [canvas.spaceId, canvas]));
  for (const read of reads) {
    const before = last.get(read.spaceId);
    const shown = new Set(read.nodes.map((node) => node.id));
    const nodes = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
    for (const node of read.nodes) nodes.set(node.id, node);
    const edges = (before?.edges ?? []).filter((edge) => !shown.has(edge.target));
    last.set(read.spaceId, { spaceId: read.spaceId, spaceName: read.spaceName, nodes: [...nodes.values()], edges: [...edges, ...read.edges] });
  }
  return [...last.values()];
}
