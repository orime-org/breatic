// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading the Spaces the Agent asked to read (inner#1552, DD 5.3), which the
 * page does by itself (inner#2258).
 *
 * Each Space ends in one of five states, and the Agent is told each one. A
 * Space this tab already holds synced is read as it stands, with no
 * connection. Any other is read over a socket the read owns, never the tab's:
 * one socket for the whole request, a new Y.Doc and provider per Space,
 * presenting the read-only token so the read takes no seat; none of them is
 * in the tab's registry, and each is destroyed however the read ends.
 *
 * Everything one request reads is held to one length, all its Spaces
 * together: each is read whole, then packed in the order asked within what
 * the ones before it left, a document or canvas with `space-context.ts`'s
 * packing and a Timeline with `timeline-read.ts`'s `readTimeline`; a part of a
 * document keeps the numbers the whole would show, and a read document
 * carries the blocks its content shows.
 */
import type { QueryClient } from '@tanstack/react-query';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { yXmlFragmentToBlocks } from '@blocknote/core/yjs';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { documentBodyFragment, documentCommentThreads, READ_ONLY_COLLAB_TOKEN, spaceContentReadable, t } from '@breatic/shared';
import type { SharedSpace, SpaceRequestInput, SpaceType, TimelineUploadClip } from '@breatic/shared';
import { readTimelineContent } from '@breatic/shared/space-content';

import { createCollabSocket, readDocProvider } from '@web/data/yjs/collab-socket';
import { DOC_NAME_BUILDERS } from '@web/data/yjs/space-connection';
import { EMPTY_TIMELINE_WEB_RESOLUTION } from '@web/data/yjs/timeline-arrangement';
import { peekTimelineEditSession } from '@web/data/yjs/timeline-edit-session';
import { claimIn } from '@web/lib/upload-claims';
import { readTimeline, type TimelineUploadStatus } from '@web/pages/project/chat/timeline-read';
import { peekTimelineUploads } from '@web/spaces/timeline/timeline-uploads';
import { timelineUploadView } from '@web/spaces/timeline/use-timeline-upload-views';
import { resolveTimelineWeb } from '@web/spaces/timeline/use-timeline-web-resolution';
import { getDoc } from '@web/data/yjs/manager';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { clipDocument, fitCanvasContent, holdsSynced, readCanvas } from '@web/pages/project/chat/space-context';
import { withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import type { KeyPlan } from '@web/data/api/byok';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { readTopBlocks } from '@web/spaces/document/document-blocks-read';
import { anchoredMediaIds } from '@web/spaces/document/document-comment-media';
import type { ReadBlock } from '@web/spaces/document/document-blocks-read';
import { peekDocumentEditor } from '@web/spaces/document/document-editor-cache';

/** One Space as the request names it. */
type Asked = SpaceRequestInput['spaces'][number];

/** The limits a read keeps to, from `GET /chat/stream-config`. */
export interface SpaceReadLimits {
  /** How long everything one request reads may take, in code units, once packed. */
  spaceReadMaxChars: number;
  /** How long a Space may take to sync before it is given up on. */
  spaceReadTimeoutMs: number;
}

/** What a read of requested Spaces starts from. */
export interface RequestedSpacesSource {
  projectId: string;
  /** Every Space in the project. */
  spaces: readonly ProjectSpace[];
  /** The Spaces asked for, as the request names them. */
  requested: SpaceRequestInput['spaces'];
  /** Holds the model catalog and each model's first voice. */
  queryClient: QueryClient;
  /** The collaboration address the shared socket dials. */
  url: string;
  limits: SpaceReadLimits;
  /** Raised when the read is no longer wanted; it then ends at once. */
  signal?: AbortSignal;
}

/**
 * How long a read Space's blocks' text is, which the server holds to the
 * request's length beside its content.
 * @param space - The Space as read.
 * @returns The characters, 0 for a canvas.
 */
function textOfBlocks(space: SharedSpace): number {
  return 'blocks' in space && space.blocks !== undefined ? space.blocks.reduce((sum, block) => sum + block.text.length, 0) : 0;
}

/** How a connection to one Space ended before anything was read. */
type Unsynced = 'gone' | 'timed_out';

/**
 * A document's top-level blocks read from its stored state, through a
 * throwaway editor built the way every document editor is, so they are the
 * blocks the open document would show (as `document-markdown.ts` reads).
 * @param doc - The document.
 * @returns Its blocks.
 */
function storedBlocks(doc: Y.Doc): ReadBlock[] {
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()), extensions: [] });
  editor.replaceBlocks(editor.document, yXmlFragmentToBlocks(editor, documentBodyFragment(doc)));
  return readTopBlocks(editor, anchoredMediaIds(documentCommentThreads(doc)));
}

/**
 * A synced Space read whole, waiting to be packed within what is left of the
 * request's length.
 */
type Unpacked = (max: number) => SharedSpace;

/** How a read Space names itself. */
type ReadHead = { id: string; name: string; kind: SpaceType; state: 'read' };

/**
 * Read a synced Space as it stands, to be packed once the request knows how
 * much of its length is left for it.
 * @param doc - Its synced document.
 * @param name - Its document name, which finds an editor this tab holds.
 * @param space - The Space.
 * @param asked - What was asked of it.
 * @param source - Where the read starts from.
 * @param awareness - What the pages on its document say, heard on the connection it was read over.
 * @returns It, read and waiting to be packed.
 * @throws {Error} When the model catalog cannot be had or reading fails.
 */
async function readWhole(
  doc: Y.Doc,
  name: string,
  space: ProjectSpace,
  asked: Asked,
  source: RequestedSpacesSource,
  awareness: Awareness | null | undefined,
): Promise<Unpacked> {
  const head = { id: space.id, name: space.name, kind: space.type, state: 'read' as const };
  if (space.type === 'timeline') return readTimelineSpace(doc, name, head, asked, source, awareness);
  if (space.type === 'canvas') {
    const catalog = await source.queryClient.ensureQueryData(modelCatalogQuery());
    const picked = asked.node_ids;
    // Each audio node's first voice is fetched as handing nodes to the Agent and the press do, so the three agree.
    const keyPlan = source.queryClient.getQueryData<KeyPlan>(keyPlanKey(source.projectId));
    const canvas = await withFirstVoices(source.queryClient, (firstVoiceOf) => readCanvas(doc, space.id, catalog, firstVoiceOf, picked, keyPlan));
    // The read record rides beside the content for a proposal on these nodes to be checked against (inner#2039).
    const where = { id: space.id, name: space.name };
    if (picked === undefined) return (max) => ({ ...head, ...fitCanvasContent(canvas, max, where) });
    const present = new Set(canvas.nodes.map((n) => n.id));
    const missing = picked.filter((id) => !present.has(id)).length;
    return (max) => ({ ...head, part: { node_ids: picked }, ...fitCanvasContent(canvas, max, where), nodes_missing: missing });
  }
  const editor = peekDocumentEditor(name, doc)?.editor;
  const blocks = editor === undefined ? storedBlocks(doc) : readTopBlocks(editor, anchoredMediaIds(documentCommentThreads(doc)));
  const range = asked.blocks;
  if (range === undefined) {
    return (max) => {
      const clipped = clipDocument(blocks, max);
      return { ...head, content: clipped.content, total_chars: clipped.total, blocks_total: blocks.length, blocks: clipped.blocks };
    };
  }
  return (max) => {
    const clipped = clipDocument(blocks.slice(range.from - 1, range.to), max, range.from);
    return {
      ...head,
      part: { blocks: range },
      content: clipped.content,
      total_chars: clipped.total,
      blocks_total: blocks.length,
      blocks: clipped.blocks,
    };
  };
}

/**
 * Read a synced Timeline (inner#1451): its web copies resolved as the Timeline resolves them, each upload placeholder
 * in the state the screen shows, and the clip selected on this page marked.
 * @param doc - Its synced document.
 * @param name - Its document name.
 * @param head - How the read Space names itself.
 * @param asked - What was asked of it.
 * @param source - Where the read starts from.
 * @param awareness - What the pages on its document say, heard on the connection it was read over.
 * @returns It, read and waiting to be packed.
 * @throws {Error} When its content is not a Timeline this page reads.
 */
async function readTimelineSpace(
  doc: Y.Doc,
  name: string,
  head: ReadHead,
  asked: Asked,
  source: RequestedSpacesSource,
  awareness: Awareness | null | undefined,
): Promise<Unpacked> {
  const { document, damaged } = readTimelineContent(doc);
  const session = peekTimelineEditSession(name);
  const web = await resolveTimelineWeb(source.queryClient, source.projectId, head.id, document).catch((err: unknown) => {
    // As the Timeline shows it then: what an open Timeline last resolved, or each copy unresolved.
    console.error('[chat] the web copies of a requested Timeline could not be resolved', { spaceId: head.id, err });
    return session?.webResolution() ?? EMPTY_TIMELINE_WEB_RESOLUTION;
  });
  const uploads = peekTimelineUploads(name);
  const states = (awareness?.getStates() ?? new Map()) as ReadonlyMap<number, Record<string, unknown>>;
  /**
   * A placeholder's state as the screen shows it.
   * @param clip - The placeholder.
   * @returns Its state.
   */
  const uploadState = (clip: TimelineUploadClip): TimelineUploadStatus =>
    timelineUploadView({ entry: uploads?.entry(clip.upload.uploadId), claim: claimIn(states, clip.upload.uploadId), upload: clip.upload }).state;
  const selectedClipId = session?.getSnapshot().selectedClipId ?? null;
  const part = asked.seconds === undefined ? {} : { part: { seconds: asked.seconds } };
  return (max) => {
    const read = readTimeline({ document, damaged: damaged.clips, web, uploadState, selectedClipId, t }, max, asked.seconds);
    return { ...head, ...part, content: read.content, total_chars: read.total, timeline: read.record };
  };
}

/**
 * Connect to one Space on the read's socket and wait for it to sync, then
 * use it; the provider and Y.Doc are destroyed however it ends.
 * @param name - The document name.
 * @param socket - The read's socket.
 * @param source - Where the read starts from.
 * @param withSynced - What to do with the synced document.
 * @returns What `withSynced` made of it, or how the connection ended without a sync.
 * @throws {unknown} The signal's reason once it is raised, or what `withSynced` threw.
 */
async function overConnection(
  name: string,
  socket: HocuspocusProviderWebsocket,
  source: RequestedSpacesSource,
  withSynced: (doc: Y.Doc, awareness: Awareness | null | undefined) => Promise<SharedSpace | Unpacked>,
): Promise<SharedSpace | Unpacked | Unsynced> {
  const { signal } = source;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ websocketProvider: socket, name, document: doc, token: READ_ONLY_COLLAB_TOKEN });
  try {
    const ending = await new Promise<'synced' | Unsynced>((resolve, reject) => {
      /** Stop when the page closes. */
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      /**
       * Settle on the first ending; a later one is ignored.
       * @param how - The ending.
       */
      const end = (how: 'synced' | Unsynced): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(how);
      };
      const timer = setTimeout(() => end('timed_out'), source.limits.spaceReadTimeoutMs);
      provider.on('synced', () => end('synced'));
      provider.on('authenticationFailed', () => end('gone'));
      if (signal?.aborted === true) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      // A provider handed a socket does not attach itself.
      provider.attach();
    });
    return ending === 'synced' ? await withSynced(doc, provider.awareness) : ending;
  } finally {
    provider.destroy();
    doc.destroy();
  }
}

/**
 * Read one requested Space.
 * @param asked - What was asked of it.
 * @param source - Where the read starts from.
 * @param socketOf - The read's socket, opened on first use.
 * @returns How it ended, or it read whole and waiting to be packed.
 * @throws {unknown} The signal's reason once it is raised.
 */
async function readOne(
  asked: Asked,
  source: RequestedSpacesSource,
  socketOf: () => HocuspocusProviderWebsocket,
): Promise<SharedSpace | Unpacked> {
  const part = asked.blocks !== undefined
    ? { part: { blocks: asked.blocks } }
    : asked.node_ids !== undefined ? { part: { node_ids: asked.node_ids } } : asked.seconds !== undefined ? { part: { seconds: asked.seconds } } : {};
  const space = source.spaces.find((s) => s.id === asked.id);
  if (space === undefined) return { id: asked.id, state: 'gone', ...part };
  const base = { id: space.id, name: space.name, kind: space.type, ...part };
  const build = DOC_NAME_BUILDERS[space.type];
  if (!spaceContentReadable(space.type) || build === undefined) return { ...base, state: 'unreadable' };
  const name = build(source.projectId, space.id);
  /**
   * Say it failed: told to the Agent as failed, written down for whoever looks into it.
   * @param failed - What reading or packing it threw.
   * @returns It, failed.
   */
  const failedWith = (failed: unknown): SharedSpace => {
    console.error('[chat] a requested Space could not be packed', { spaceId: space.id, failed });
    return { ...base, state: 'failed' };
  };
  /**
   * Read it, or say it failed; a packing that throws later says it failed then.
   * @param doc - Its synced document.
   * @param awareness - What the pages on its document say, heard on the connection it was read over.
   * @returns It, read and waiting to be packed, or failed.
   */
  const packed = async (doc: Y.Doc, awareness: Awareness | null | undefined): Promise<SharedSpace | Unpacked> => {
    let unpacked: Unpacked;
    try {
      unpacked = await readWhole(doc, name, space, asked, source, awareness);
    } catch (failed) {
      return failedWith(failed);
    }
    return (max) => {
      try {
        return unpacked(max);
      } catch (failed) {
        return failedWith(failed);
      }
    };
  };
  if (holdsSynced(name)) return packed(getDoc(name), readDocProvider(name)?.awareness);
  const ended = await overConnection(name, socketOf(), source, packed);
  return typeof ended === 'string' ? { ...base, state: ended } : ended;
}

/**
 * Read the Spaces a request asks for, each to one of five endings, in the
 * order asked, all of them together held to the request's length.
 * @param source - Where the read starts from.
 * @returns Each Space as the Agent is given it.
 * @throws {unknown} The signal's reason once it is raised; nothing is kept.
 */
export async function readRequestedSpaces(source: RequestedSpacesSource): Promise<SharedSpace[]> {
  let socket: HocuspocusProviderWebsocket | null = null;
  /**
   * The read's socket, opened the first time a Space needs a connection.
   * @returns It.
   */
  const socketOf = (): HocuspocusProviderWebsocket => {
    socket ??= createCollabSocket(source.url);
    return socket;
  };
  try {
    const read = await Promise.all(source.requested.map((asked) => readOne(asked, source, socketOf)));
    let left = source.limits.spaceReadMaxChars;
    return read.map((one) => {
      if (typeof one !== 'function') return one;
      const packed = one(left);
      if (packed.state === 'read') left = Math.max(0, left - Math.max(packed.content.length, textOfBlocks(packed)));
      return packed;
    });
  } finally {
    (socket as HocuspocusProviderWebsocket | null)?.destroy();
  }
}
