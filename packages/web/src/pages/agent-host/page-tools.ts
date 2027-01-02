// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent works a Project with (inner#2487, design 4.3): the
 * server's tools, two of which land here once the server has checked them,
 * and the page's own, which act on the Spaces directly.
 */

import {
  bodyFromMentionText,
  canvasesRead,
  canvasProposalSchema,
  documentProposalSchema,
  documentsRead,
  isMediaAnnotationNodeType,
  newId,
  parseDocName,
  SELECTED_NODE_NAME_MAX,
  SPACE_NAME_MAX_LEN,
  SPACE_READ_DESCRIPTION,
  spaceRequestInputSchema,
  spacesForModel,
  summariesOf,
  t,
  withCanvasReads,
  withoutProposed,
  type DesktopAgentHost,
  type LocalLentTool,
  type ReadCanvas,
  type ReadDocument,
  type ProposalPrice,
} from '@breatic/shared';
import { z } from 'zod';

import type { localAgentApi } from '@web/data/api/local-agent';
import { uploadMedia, UploadFailedError } from '@web/data/upload/media-upload';
import { FAILURE_MESSAGE, FILE_FAILURE_REASON } from '@web/data/upload/upload-failure-text';
import { hearUploadEndings } from '@web/data/upload/upload-status';
import { AnnotationWriteRefused, sendAnnotationWrite, type AnnotationWrite } from '@web/data/yjs/annotation-rpc-client';
import { isNodeLocked, readNodes, runCanvasUndoBatch, setNodeName } from '@web/data/yjs/canvas-space';
import { docName } from '@web/data/yjs/manager';
import { readSpaces, type ProjectSpace } from '@web/data/yjs/project-meta';
import { sendSpaceRpc } from '@web/data/yjs/space-rpc-client';
import { asAgentStep, undoAgentStep } from '@web/pages/agent-host/agent-steps';
import { landInDocument } from '@web/pages/agent-host/land-in-document';
import { keyPlanOf, landOnCanvas, type AgentHand } from '@web/pages/agent-host/land-on-canvas';
import type { PageToolResult } from '@web/pages/agent-host/local-run';
import { ToolRefusal, type HeldDoc } from '@web/pages/agent-host/space-hold';
import { WATCH_TOOL, type LandedStep } from '@web/pages/project/chat/local-steps';
import { readRequestedSpaces, type SpaceReadLimits } from '@web/pages/project/chat/space-request-read';
import { REQUEST_SPACE_TOOL } from '@web/pages/project/chat/to-chat-message';
import { lockedNodeIds } from '@web/spaces/canvas/group-membership';
import { planMoveTo, writeMove } from '@web/spaces/canvas/move-nodes';

/** What the tools of one run work with. */
export interface PageToolDeps extends AgentHand {
  runId: string;
  api: Pick<typeof localAgentApi, 'callTool'>;
  host: Pick<DesktopAgentHost, 'fillFileInput'>;
  /** The collaboration address reads dial. */
  url: string;
  limits: SpaceReadLimits;
}

/** A tool of the page: what the program is told of it, and what it does with checked arguments. */
interface PageTool {
  description: string;
  input: z.ZodType;
  run(deps: PageToolDeps, input: unknown, signal: AbortSignal): Promise<PageToolResult>;
}

/** What an Agent has read, which its proposals are checked against, kept while the page is open. */
interface AgentReads {
  canvases: ReadCanvas[];
  documents: Map<string, ReadDocument>;
}

const readsOf = new Map<string, AgentReads>();

/**
 * What an Agent has read so far.
 * @param conversationId - The Agent.
 * @returns Its reads, to be written to.
 */
function readsBy(conversationId: string): AgentReads {
  const known = readsOf.get(conversationId) ?? { canvases: [], documents: new Map() };
  readsOf.set(conversationId, known);
  return known;
}

/**
 * What a tool answers after it changed a Space.
 * @param text - The words for the program.
 * @param landed - Where the change is, which the reply links to.
 * @returns The answer.
 */
function changed(text: string, landed: LandedStep): PageToolResult {
  return { text, shown: { landed } };
}

/**
 * The Project's Spaces as they are now.
 * @param hand - Whose hand asks.
 * @returns Its meta document and the Spaces.
 */
async function spacesNow(hand: AgentHand): Promise<{ meta: HeldDoc; spaces: readonly ProjectSpace[] }> {
  const { hold, projectId } = hand;
  const meta = await hold.open(docName.projectMeta(projectId), false);
  return { meta, spaces: readSpaces(meta.doc) };
}

/**
 * Refuse a Space that is not a canvas of the Project.
 * @param hand - Whose hand asks.
 * @param spaceId - The Space.
 * @throws {ToolRefusal} When it is none.
 */
async function assertCanvas(hand: AgentHand, spaceId: string): Promise<void> {
  const { spaces } = await spacesNow(hand);
  if (spaces.find((one) => one.id === spaceId)?.type !== 'canvas') {
    const canvases = spaces.filter((one) => one.type === 'canvas').map((one) => `${JSON.stringify(one.name)} (${one.id})`);
    throw new ToolRefusal(`${spaceId} is not a canvas of this Project. ${canvases.length === 0 ? 'It has none; create_space makes one.' : `Its canvases: ${canvases.join(', ')}.`}`);
  }
}

/** Where a server tool that lands reads its Space and whether it generates; the server has checked the rest. */
const landingInput = z.object({ space_id: z.string(), generate: z.boolean().optional() });

/** The runs watching or listening to something now: a run does so for one batch at a time, since each costs credits. */
const watching = new Set<string>();

/**
 * Do something while the Project's document tells how uploads ended, which
 * this page holds only while a run needs it.
 * @param deps - What the run works with.
 * @param deps.hold - Its documents.
 * @param deps.projectId - Its Project.
 * @param work - What to do.
 * @returns What it came to.
 */
async function hearingUploads<T>({ hold, projectId }: PageToolDeps, work: () => Promise<T>): Promise<T> {
  const { provider } = await hold.open(docName.projectMeta(projectId), false);
  const stopHearing = hearUploadEndings(provider);
  try {
    return await work();
  } finally {
    stopHearing();
  }
}

/** Whether a canvas proposal acts on nodes already there, whose reads the check then needs. */
const onExisting = z.object({ nodes: z.array(z.object({ existing: z.string() }).partial()) });

/**
 * Run one of the server's tools, and land what it checked.
 * @param deps - What the run works with.
 * @param name - The tool.
 * @param input - Its arguments, as the program wrote them.
 * @param signal - Raised once the call is given up.
 * @returns What came of it.
 */
async function callServer(deps: PageToolDeps, name: string, input: unknown, signal: AbortSignal): Promise<PageToolResult> {
  const reads = readsBy(deps.conversationId);
  const { data: aim } = landingInput.safeParse(input);
  const acts = onExisting.safeParse(input).data?.nodes.some((node) => node.existing !== undefined) === true;
  const { runId, projectId } = deps;
  /**
   * Make the call.
   * @returns Its answer.
   */
  const ask = (): ReturnType<typeof deps.api.callTool> => deps.api.callTool({ runId, projectId }, name, {
    input,
    read_canvases: acts ? reads.canvases.filter((one) => one.spaceId === aim?.space_id) : [],
    read_documents: [...reads.documents.values()].filter((one) => one.spaceId === aim?.space_id),
  }, signal);
  // What a run has read of a Space may be too large for a request and go up as a file.
  const answer = await (aim === undefined ? ask() : hearingUploads(deps, ask));
  const cost = answer.credits === undefined ? {} : { credits: answer.credits };
  if ('error' in answer) return { text: answer.error, error: true, ...cost };
  if (answer.proposal === undefined) return { text: answer.output, ...cost };
  signal.throwIfAborted();
  const edit = documentProposalSchema.safeParse(answer.proposal);
  if (edit.success) {
    const note = await landInDocument(deps, edit.data, signal);
    return changed(note === undefined ? answer.output : `${answer.output}\n${note}`, { spaceId: edit.data.spaceId });
  }
  const { space_id: spaceId, generate = false } = landingInput.parse(input);
  await assertCanvas(deps, spaceId);
  const proposal = canvasProposalSchema.parse(answer.proposal);
  const { nodeIds, notRunning } = await landOnCanvas(deps, spaceId, proposal, generate, signal);
  const placed = proposal.nodes.filter((node) => node.existing === undefined).length;
  const generating = generate && notRunning === undefined ? { generating: (answer.proposal as { prices?: ProposalPrice[] }).prices ?? [] } : {};
  reads.canvases = withoutProposed(reads.canvases, answer.proposal);
  const nodes = `The ids of its nodes, in the order you gave them: ${nodeIds.join(', ')}.`;
  return changed(notRunning === undefined ? `${answer.output}\n${nodes}` : `It is on the canvas, and it is not generating: ${notRunning}\n${nodes}`, { spaceId, nodeIds, placed, ...generating });
}

/**
 * Describe a tool and what it does.
 * @param description - What the program is told.
 * @param input - Its arguments.
 * @param run - What it does with them.
 * @returns The tool.
 */
function pageTool<S extends z.ZodType>(description: string, input: S, run: (deps: PageToolDeps, input: z.infer<S>, signal: AbortSignal) => Promise<PageToolResult>): PageTool {
  return { description, input, run: run as PageTool['run'] };
}

const point = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();

/** The page's own tools, by name. */
const PAGE_TOOLS: Readonly<Record<string, PageTool>> = {
  [REQUEST_SPACE_TOOL]: pageTool(SPACE_READ_DESCRIPTION, spaceRequestInputSchema, async (deps, asked, signal) => {
    const { projectId, queryClient, url, limits, conversationId } = deps;
    // A canvas is read on the key plan in the cache, which nothing else on this page keeps there.
    const [{ spaces }] = await Promise.all([spacesNow(deps), keyPlanOf(deps)]);
    const read = await readRequestedSpaces({ projectId, spaces, requested: asked.spaces, queryClient, url, limits, signal });
    const reads = readsBy(conversationId);
    reads.canvases = withCanvasReads(reads.canvases, canvasesRead(read));
    for (const document of documentsRead(read, asked)) reads.documents.set(document.spaceId, document);
    return { text: JSON.stringify({ spaces: spacesForModel(read) }), shown: { spaces: summariesOf(read) } };
  }),

  upload_file: pageTool(
    'Bring a file of the project folder into Breatic. `path` is the file, inside the project folder. Answers the address it is stored under: ' +
      'use that address as a node\'s `material` in propose_canvas_action to put it on a canvas, or in the Markdown of propose_document_edit to put it in a document. ' +
      'Nothing shows in any Space until then. Pictures, video, sound and text files can be brought in; it takes the studio\'s storage.',
    z.object({ path: z.string().min(1) }).strict(),
    (deps, { path }, signal) => hearingUploads(deps, async () => {
      const { runId, host, projectId } = deps;
      const field = document.createElement('input');
      field.type = 'file';
      field.id = `agent-file-${newId()}`;
      field.hidden = true;
      document.body.append(field);
      try {
        const filled = await host.fillFileInput(runId, path, field.id);
        const file = field.files?.[0];
        if (!filled || file === undefined) throw new ToolRefusal(`${path} is not a file inside the project folder.`);
        const stored = await uploadMedia(file, { projectId, derived: true }, undefined, signal).catch((err: unknown) => {
          if (err instanceof UploadFailedError) throw new ToolRefusal(`The file was not stored: ${t(FAILURE_MESSAGE[FILE_FAILURE_REASON[err.reason]])}`);
          throw err;
        });
        return { text: JSON.stringify({ url: stored.fileUrl, name: file.name }), shown: { file: file.name } };
      } finally {
        field.remove();
      }
    }),
  ),

  move_or_rename_nodes: pageTool(
    'Move nodes on a canvas, rename them, or both, at once. `position` is the top-left corner in canvas coordinates, as request_space_content gives it. ' +
      'Moving a group moves the nodes in it, and a node moved into or out of a group joins or leaves it. A locked node, and a node in a locked group, does not move. ' +
      'What a node holds or generates is changed with propose_canvas_action instead.',
    z.object({
      space_id: z.string(),
      nodes: z.array(z.object({ id: z.string(), position: point.optional(), name: z.string().trim().min(1).max(SELECTED_NODE_NAME_MAX).optional() }).strict()
        .refine((node) => node.position !== undefined || node.name !== undefined, 'say where the node goes, what it is called, or both')).min(1),
    }).strict(),
    async (deps, { space_id: spaceId, nodes }, signal) => {
      const { projectId, hold, conversationId } = deps;
      await assertCanvas(deps, spaceId);
      const held = await hold.open(docName.canvasSpace(projectId, spaceId));
      await asAgentStep(conversationId, held, () => {
        signal.throwIfAborted();
        const there = readNodes(held.doc);
        const known = new Set(there.map((node) => node.id));
        const frozen = lockedNodeIds(there);
        const stopped = nodes.flatMap(({ id, position }) => {
          if (!known.has(id)) return [`${id} is not on the canvas`];
          return isNodeLocked(projectId, spaceId, id) || (position !== undefined && frozen.has(id)) ? [`${id} is locked`] : [];
        });
        if (stopped.length > 0) throw new ToolRefusal(`Nothing was changed: ${stopped.join('; ')}.`);
        const to = new Map(nodes.flatMap(({ id, position }) => (position === undefined ? [] : [[id, position] as const])));
        const written = runCanvasUndoBatch(projectId, spaceId, { kind: 'edit', notify: false }, () => {
          if (to.size > 0) writeMove(projectId, spaceId, planMoveTo(projectId, spaceId, there, to));
          for (const { id, name } of nodes) if (name !== undefined) setNodeName(projectId, spaceId, id, name);
        });
        if (!written.ok) throw new ToolRefusal('Nothing was changed: the Space has no room left.');
      }, hold);
      return changed('Done.', { spaceId, nodeIds: nodes.map((node) => node.id) });
    },
  ),

  reply_to_annotation: pageTool(
    'Reply to an annotation on a canvas: a sticky note (give its `node_id`), or one written on a picture, video or sound node (give the node\'s `node_id` and the annotation\'s id as `annotation_id`). ' +
      'The reply goes out in the user\'s name and everyone in the Project sees it.',
    z.object({ space_id: z.string(), node_id: z.string(), annotation_id: z.string().optional(), text: z.string().trim().min(1).max(2000) }).strict(),
    async (deps, { space_id: spaceId, node_id: nodeId, annotation_id: threadId, text }, signal) => {
      const { projectId, hold } = deps;
      await assertCanvas(deps, spaceId);
      // Collab writes it, and takes it from a member who may only comment.
      const { name, doc } = await hold.open(docName.canvasSpace(projectId, spaceId), false);
      const type = readNodes(doc).find((node) => node.id === nodeId)?.type;
      const sticky = type === 'annotation';
      if (!sticky && (type === undefined || !isMediaAnnotationNodeType(type) || threadId === undefined)) {
        throw new ToolRefusal(`Nothing was written: ${nodeId} is ${type === undefined ? 'not on the canvas' : 'not a sticky note, so say which annotation on it with annotation_id'}.`);
      }
      signal.throwIfAborted();
      const write = sticky
        ? { type: 'annotation:sticky:reply', payload: { nodeId, body: text } }
        : { type: 'annotation:comment:add', payload: { target: { surface: 'canvas-media', nodeId }, threadId, body: bodyFromMentionText(text) } };
      await sendAnnotationWrite(name, write as AnnotationWrite, newId(), { announceRefusal: false }).catch((err: unknown) => {
        if (err instanceof AnnotationWriteRefused) throw new ToolRefusal(`Nothing was written: ${err.message}`);
        throw err;
      });
      return changed('The reply is there.', { spaceId, nodeIds: [nodeId] });
    },
  ),

  create_space: pageTool(
    'Make a new canvas or document in this Project. Answers its id. Name it in the user\'s language by what it is for.',
    z.object({ type: z.enum(['canvas', 'document']), name: z.string().trim().min(1).max(SPACE_NAME_MAX_LEN) }).strict(),
    async (deps, { type, name }, signal) => {
      const { meta } = await spacesNow(deps);
      signal.throwIfAborted();
      const answer = await sendSpaceRpc(meta.provider, { type: 'space:create', payload: { type, name, claimToken: newId() } } as Parameters<typeof sendSpaceRpc>[1]);
      if (!answer.ok) throw new ToolRefusal(`No Space was made: ${answer.error.message}`);
      const spaceId = answer.result?.spaceId ?? '';
      return changed(JSON.stringify({ space_id: spaceId, type, name }), { spaceId });
    },
  ),

  undo_last_step: pageTool(
    'Take back the last thing you changed on a canvas or in a document: what you placed, changed, moved, renamed or removed, removed nodes included. ' +
      'It takes back nothing where somebody has changed the same place since, and says which. Call it again for the one before. A generation that has started goes on, and replies to annotations and new Spaces are not taken back.',
    z.object({}).strict(),
    async (deps, _input, signal) => {
      const name = await undoAgentStep(deps.conversationId, deps.hold, signal);
      const parsed = parseDocName(name);
      const spaceId = parsed === null || parsed.kind === 'meta' ? '' : parsed.spaceId;
      const reads = readsBy(deps.conversationId);
      // What it had read there may be the state just taken back.
      reads.canvases = reads.canvases.filter((one) => one.spaceId !== spaceId);
      reads.documents.delete(spaceId);
      return changed(`Your last change in Space ${spaceId} is undone. Read it again before changing it.`, { spaceId });
    },
  ),
};

/** What a program is told of the page's tools. */
export const PAGE_LENT_TOOLS: readonly LocalLentTool[] = Object.entries(PAGE_TOOLS).map(([name, { description, input }]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input),
}));

/**
 * Run a tool a local Agent called.
 * @param deps - What the run works with.
 * @param name - The tool, the page's or the server's.
 * @param input - Its arguments, as the program wrote them.
 * @param signal - Raised once the call is given up.
 * @returns What came of it; a refusal says why.
 * @throws {unknown} A failure of ours.
 */
export async function callAgentTool(deps: PageToolDeps, name: string, input: unknown, signal: AbortSignal): Promise<PageToolResult> {
  try {
    const own = PAGE_TOOLS[name];
    if (own === undefined) {
      if (name !== WATCH_TOOL) return await callServer(deps, name, input, signal);
      if (watching.has(deps.runId)) throw new ToolRefusal('Another batch is being looked at. Wait for its answer, then call this again.');
      watching.add(deps.runId);
      return await callServer(deps, name, input, signal).finally(() => watching.delete(deps.runId));
    }
    const checked = own.input.safeParse(input);
    if (!checked.success) throw new ToolRefusal(`The arguments do not fit: ${z.prettifyError(checked.error)}`);
    return await own.run(deps, checked.data, signal);
  } catch (err) {
    if (err instanceof ToolRefusal) return { text: err.message, error: true };
    throw err;
  }
}
