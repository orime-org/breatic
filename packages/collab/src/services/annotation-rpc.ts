// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Annotation writes on the caller's behalf (inner#2291).
 *
 * Every role's annotation and comment writes arrive here as a stateless
 * request on the Space document's own connection. A Commenter's connection is
 * read-only, so this is the only way their annotations land; Editors and
 * Owners take the same path, so there is one rule and one writer. Collab checks
 * the caller, the target and the document's size, then writes through a direct
 * connection, the way `space-rpc.ts` writes the meta document.
 *
 * Who the caller is comes from the connection (`packages/collab/AGENTS.md#identity-comes-from-the-connection`): ids and authorship on what is written
 * are minted here, never taken from the page. Threads are written with
 * BlockNote's own `YjsThreadStore`, so their shape is the one the editors read.
 */

import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import * as sha256 from "lib0/hash/sha256";
import * as buf from "lib0/buffer";
import type { Hocuspocus } from "@hocuspocus/server";
import type { CommentData, ThreadData } from "@blocknote/core/comments";
import { ThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { createLogger, env, type RunRecords } from "@breatic/core";
import {
  AGENT_REPLIES_KEY,
  ANNOTATION_DEFAULT_NAME,
  CANVAS_NODES_KEY,
  COLLAB_DOCUMENT_TOO_LARGE_REASON,
  DOCUMENT_MEDIA_BLOCK_TYPES,
  MEDIA_ANNOTATION_THREADS_KEY,
  annotationRights,
  assignmentRecordKey,
  canComment,
  documentBodyFragment,
  documentCommentThreads,
  parseDocName,
  webAnimationAnnotationThreads,
  type AnnotationRpcRequest,
  type AnnotationRpcResponse,
  type AnnotationThreadTarget,
  type AssignmentMark,
  type ProjectRole,
  type SpaceRpcErrorCode,
} from "@breatic/shared";
import { refusesAdditions } from "@collab/services/document-size.js";
import { handBack } from "@collab/services/space-rpc.js";
import { withCollabLock } from "@collab/services/collab-lock.js";

const logger = createLogger("annotation-rpc");

/** What the handler needs from the running server. */
export interface AnnotationRpcContext {
  hocuspocus: Hocuspocus;
  /** Core's run-once records, which run one caller's request id once (inner#2291 design 4.7). */
  runRecords: RunRecords;
  /** Counts one request against its caller's rate limit; false when the caller is over it. */
  limit: (userId: string) => Promise<boolean>;
}

/** The caller, as the connection's credential resolved it. */
export interface AnnotationRpcCaller {
  userId: string;
  role: ProjectRole;
}

/** The origin of collab's annotation writes: not a client connection, so no page's undo records them. */
const SOURCE = "annotation-rpc";

/** A refusal the handler answers with. */
class Refusal extends Error {
  /**
   * Make a refusal.
   * @param code - The answer's error code.
   * @param message - What went wrong.
   */
  constructor(
    readonly code: SpaceRpcErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Refuse the request.
 * @param code - The error code.
 * @param message - Why.
 * @throws {Refusal} Always.
 */
function refuse(code: SpaceRpcErrorCode, message: string): never {
  throw new Refusal(code, message);
}

/** Requests that only take things away, which a full document still accepts. */
const REMOVALS = new Set<AnnotationRpcRequest["type"]>([
  "annotation:sticky:delete",
  "annotation:comment:delete",
  "annotation:thread:delete",
]);

/** The Space kinds each surface lives in. */
const SURFACE_KIND = {
  sticky: "canvas",
  document: "document",
  "canvas-media": "canvas",
  motion: "web_animation",
} as const;

/**
 * The surface a request writes to.
 * @param request - The request.
 * @returns Its surface.
 */
function surfaceOf(request: AnnotationRpcRequest): keyof typeof SURFACE_KIND {
  return request.type.startsWith("annotation:sticky:") ? "sticky" : (request.payload as { target: AnnotationThreadTarget }).target.surface;
}

/**
 * Answer one annotation request, running each caller's request id once (inner#2291 design 4.7): a page that heard
 * nothing resends under the same id, and gets the first run's answer instead of a second write.
 * @param ctx - The running server and the run-once records.
 * @param caller - Who sent it, from the connection.
 * @param docName - The document the request arrived on.
 * @param request - The parsed request.
 * @returns The answer to send back on the same connection.
 */
export async function handleAnnotationRpc(
  ctx: AnnotationRpcContext,
  caller: AnnotationRpcCaller,
  docName: string,
  request: AnnotationRpcRequest,
): Promise<AnnotationRpcResponse> {
  const answer = await runOnce(ctx, caller, docName, request);
  // Auth failures and rate-limit hits are what on-call needs to trace a refused caller (AGENTS.md#health-checks).
  if (!answer.ok && (answer.error.code === "FORBIDDEN" || answer.error.code === "BUSY")) {
    logger.warn({ ctx: { docName, type: request.type, userId: caller.userId }, code: answer.error.code }, "annotation_request_refused");
  }
  return answer;
}

/**
 * What a request says, which a repeat of its id has to say too. Where a document comment's words stand is left out: the
 * page sends the same comment again with the positions its words have by then.
 * @param request - The request.
 * @returns Its payload.
 */
function payloadSaid(request: AnnotationRpcRequest): unknown {
  if (request.type !== "annotation:thread:create" || request.payload.target.surface !== "document") return request.payload;
  return { ...request.payload, target: { ...request.payload.target, segments: undefined } };
}

/**
 * Refuse what the request alone refuses, count it, and run its id once.
 * @param ctx - The running server, the run-once records and the limit.
 * @param caller - Who sent it.
 * @param docName - The document it arrived on.
 * @param request - The parsed request.
 * @returns The answer.
 */
async function runOnce(
  ctx: AnnotationRpcContext,
  caller: AnnotationRpcCaller,
  docName: string,
  request: AnnotationRpcRequest,
): Promise<AnnotationRpcResponse> {
  try {
    // What can be refused from the request alone is refused before anything is counted or kept.
    const refusal = refusalOf(caller, docName, request);
    if (refusal !== null) return { id: request.id, ok: false, error: { code: refusal.code, message: refusal.message } };
    if (!(await ctx.limit(caller.userId))) return { id: request.id, ok: false, error: { code: "BUSY", message: "Too many annotation requests" } };
    const run = { userId: caller.userId, scope: "annotation" as const, key: request.id };
    const fingerprint = createHash("sha256").update(JSON.stringify({ docName, type: request.type, payload: payloadSaid(request) })).digest("hex");
    const claim = await ctx.runRecords.claim(run, fingerprint);
    if (claim.state === "mismatch") return { id: request.id, ok: false, error: { code: "INVALID_INPUT", message: "This request id was sent with other content" } };
    if (claim.state === "running") return { id: request.id, ok: false, error: { code: "IN_PROGRESS", message: "This request is still running" } };
    if (claim.state === "done") return claim.answer as AnnotationRpcResponse;
    const lease = ctx.runRecords.keepLease(run, claim.owner);
    let answer: AnnotationRpcResponse;
    try {
      answer = await execute(ctx, caller, docName, request);
    } finally {
      await lease.stop();
    }
    await ctx.runRecords.finish(run, claim.owner, fingerprint, answer);
    return answer;
  } catch (err) {
    logger.error({ err, ctx: { docName, type: request.type, userId: caller.userId } }, "annotation_rpc_failed");
    return { id: request.id, ok: false, error: { code: "INTERNAL", message: "Annotation write failed" } };
  }
}

/**
 * Why a request is refused whatever its document holds: the caller's role, another Space, a surface its Space
 * kind does not hold.
 * @param caller - Who sent it.
 * @param docName - The document it arrived on.
 * @param request - The request.
 * @returns The refusal, or null.
 */
function refusalOf(caller: AnnotationRpcCaller, docName: string, request: AnnotationRpcRequest): Refusal | null {
  if (!canComment(caller.role)) return new Refusal("FORBIDDEN", "This role cannot write annotations");
  const parsed = parseDocName(docName);
  if (parsed === null || parsed.kind === "meta" || parsed.spaceId !== request.payload.spaceId) {
    return new Refusal("FORBIDDEN", "The request names another Space than its document");
  }
  if (parsed.kind !== SURFACE_KIND[surfaceOf(request)]) return new Refusal("INVALID_INPUT", "This Space holds no such annotation");
  return null;
}

/**
 * Check, write and answer one annotation request.
 * @param ctx - The running server.
 * @param caller - Who sent it, from the connection.
 * @param docName - The document the request arrived on.
 * @param request - The parsed request.
 * @returns The answer.
 */
async function execute(
  ctx: AnnotationRpcContext,
  caller: AnnotationRpcCaller,
  docName: string,
  request: AnnotationRpcRequest,
): Promise<AnnotationRpcResponse> {
  try {
    if (!REMOVALS.has(request.type) && refusesAdditions(docName)) refuse("CONFLICT", COLLAB_DOCUMENT_TOO_LARGE_REASON);

    /**
     * Write the request in one transaction and answer it.
     * @returns The answer.
     */
    const run = async (): Promise<AnnotationRpcResponse> => {
      const conn = await ctx.hocuspocus.openDirectConnection(docName, {
        context: { user: { id: caller.userId }, source: SOURCE },
      });
      try {
        let result: AnnotationRpcResponse & { ok: true } = { id: request.id, ok: true };
        let pending: Promise<unknown> = Promise.resolve();
        await conn.transact((doc) => {
          const outcome = write(doc, caller, request);
          pending = outcome.pending;
          if (outcome.result !== undefined) result = { ...result, result: outcome.result };
        });
        await pending;
        return result;
      } finally {
        // The write was broadcast inside `transact`; the store that `disconnect()` awaits is not part of the answer.
        handBack(conn, { docName, type: request.type, userId: caller.userId });
      }
    };
    const mark = assignmentOf(request);
    // The record is read and written in one `transact`, which is atomic on this instance only; the lock keeps two
    // instances from both finding no record and both writing the same assignment reply (inner#2413 design 3.5).
    if (mark === undefined) return await run();
    return await withCollabLock(
      assignmentLockKey(docName, request),
      run,
      ASSIGNMENT_LOCK,
      () => new Refusal("BUSY", "Another page is writing this reply"),
    );
  } catch (err) {
    if (err instanceof Refusal) return { id: request.id, ok: false, error: { code: err.code, message: err.message } };
    if (err instanceof Error && err.message === "Not authorized") {
      return { id: request.id, ok: false, error: { code: "FORBIDDEN", message: err.message } };
    }
    if (err instanceof Error && /not found/i.test(err.message)) {
      return { id: request.id, ok: false, error: { code: "NOT_FOUND", message: err.message } };
    }
    logger.error({ err, ctx: { docName, type: request.type, userId: caller.userId } }, "annotation_rpc_failed");
    return { id: request.id, ok: false, error: { code: "INTERNAL", message: "Annotation write failed" } };
  }
}

/** How long the assignment lock lives and how long a request waits for it; the section is one transact. */
const ASSIGNMENT_LOCK = { ttlSeconds: 30, retryAttempts: 50, retryDelayMs: 100 };

/**
 * The assignment mark a request carries, if it is a reply that takes one.
 * @param request - The request.
 * @returns The mark, or undefined.
 */
function assignmentOf(request: AnnotationRpcRequest): AssignmentMark | undefined {
  if (request.type === "annotation:sticky:reply" || request.type === "annotation:comment:add") return request.payload.assignment;
  return undefined;
}

/**
 * The collab Redis key assignment replies on one annotation are written under. It is per annotation, not per
 * record key: two different replies racing on two instances would each create the record (a sticky's Y.Map, a
 * thread's metadata object) and the merge would keep only one of them.
 * @param docName - The document.
 * @param request - The reply request.
 * @returns The key.
 */
function assignmentLockKey(docName: string, request: AnnotationRpcRequest): string {
  const where = request.type === "annotation:sticky:reply" ? request.payload.nodeId : "threadId" in request.payload ? String(request.payload.threadId) : "";
  return `${env.ENV}:collab:lock:assignment-reply:${docName}:${where}`;
}

/**
 * Whether a sticky already holds this assignment reply.
 * @param data - The sticky's data map.
 * @param mark - The reply's mark.
 * @returns True when recorded.
 */
function stickyRecorded(data: Y.Map<unknown>, mark: AssignmentMark): boolean {
  const record = data.get(AGENT_REPLIES_KEY);
  return record instanceof Y.Map && record.has(assignmentRecordKey(mark));
}

/**
 * Record an assignment reply on a sticky.
 * @param data - The sticky's data map.
 * @param mark - The reply's mark.
 */
function recordOnSticky(data: Y.Map<unknown>, mark: AssignmentMark): void {
  let record = data.get(AGENT_REPLIES_KEY);
  if (!(record instanceof Y.Map)) {
    record = new Y.Map<boolean>();
    data.set(AGENT_REPLIES_KEY, record);
  }
  (record as Y.Map<boolean>).set(assignmentRecordKey(mark), true);
}

/**
 * The keys a thread's metadata records.
 * @param thread - The thread map.
 * @returns The recorded keys.
 */
function threadRecord(thread: Y.Map<unknown>): string[] {
  const metadata = thread.get("metadata");
  const record = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)[AGENT_REPLIES_KEY] : undefined;
  return Array.isArray(record) ? record.filter((k): k is string => typeof k === "string") : [];
}

/**
 * Whether a thread already holds this assignment reply.
 * @param thread - The thread map.
 * @param mark - The reply's mark.
 * @returns True when recorded.
 */
function threadRecorded(thread: Y.Map<unknown>, mark: AssignmentMark): boolean {
  return threadRecord(thread).includes(assignmentRecordKey(mark));
}

/**
 * How many comments a thread holds.
 * @param thread - The thread map.
 * @returns The count.
 */
function commentCount(thread: Y.Map<unknown>): number {
  const comments = thread.get("comments");
  return comments instanceof Y.Array ? comments.length : 0;
}

/**
 * Record an assignment reply in a thread's metadata, keeping what else it holds.
 * @param thread - The thread map.
 * @param mark - The reply's mark.
 */
function recordOnThread(thread: Y.Map<unknown>, mark: AssignmentMark): void {
  const metadata = thread.get("metadata");
  const rest = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>) : {};
  thread.set("metadata", { ...rest, [AGENT_REPLIES_KEY]: [...threadRecord(thread), assignmentRecordKey(mark)] });
}

/** What one write produced. */
interface Outcome {
  result?: { nodeId: string } | { threadId: string };
  /** A thread store call, whose Yjs writes already ran inside the transaction. */
  pending: Promise<unknown>;
}

/**
 * Write one request into its document, inside one transaction.
 * @param doc - The Space document.
 * @param caller - Who is writing.
 * @param request - What to write.
 * @returns What it produced.
 * @throws {Refusal} When the target or the caller's rights refuse it.
 */
function write(doc: Y.Doc, caller: AnnotationRpcCaller, request: AnnotationRpcRequest): Outcome {
  const done: Outcome = { pending: Promise.resolve() };
  switch (request.type) {
    case "annotation:sticky:create":
      return { ...done, result: { nodeId: createSticky(doc, caller, request.payload.position, request.payload.body) } };
    case "annotation:sticky:reply": {
      const data = stickyData(doc, request.payload.nodeId);
      const { assignment } = request.payload;
      if (assignment !== undefined && stickyRecorded(data, assignment)) return done;
      const reply = new Y.Map<unknown>();
      (data.get("replies") as Y.Array<Y.Map<unknown>>).push([reply]);
      reply.set("id", randomUUID());
      reply.set("content", request.payload.body);
      reply.set("createdBy", caller.userId);
      reply.set("createdAt", Date.now());
      if (assignment !== undefined) recordOnSticky(data, assignment);
      return done;
    }
    case "annotation:sticky:edit": {
      const data = stickyData(doc, request.payload.nodeId);
      const target = request.payload.replyId === undefined ? data : replyOf(data, request.payload.replyId).reply;
      if (!rightsOver(caller, target.get("createdBy")).canEdit) refuse("FORBIDDEN", "Only the author rewrites it");
      target.set("content", request.payload.body);
      target.set("editedAt", Date.now());
      return done;
    }
    case "annotation:sticky:delete": {
      const data = stickyData(doc, request.payload.nodeId);
      if (request.payload.replyId === undefined) {
        if (!rightsOver(caller, data.get("createdBy")).canDelete) refuse("FORBIDDEN", "Only the author or the owner removes it");
        doc.getMap(CANVAS_NODES_KEY).delete(request.payload.nodeId);
        return done;
      }
      const { replies, index, reply } = replyOf(data, request.payload.replyId);
      if (!rightsOver(caller, reply.get("createdBy")).canDelete) refuse("FORBIDDEN", "Only the author or the owner removes it");
      replies.delete(index, 1);
      return done;
    }
    case "annotation:thread:create":
      return createThread(doc, caller, request.payload);
    case "annotation:comment:add": {
      const { target, threadId, body, assignment } = request.payload;
      const thread = assignment === undefined ? undefined : threadMapOf(doc, target).get(threadId);
      if (assignment !== undefined && thread instanceof Y.Map && threadRecorded(thread, assignment)) return done;
      const before = thread instanceof Y.Map ? commentCount(thread) : 0;
      // BlockNote writes the comment synchronously inside this transaction and reports a refusal through the
      // promise, so the record joins the same transaction only when the comment really landed.
      const pending = storeFor(doc, caller, target).addComment({ threadId, comment: { body } });
      if (assignment !== undefined && thread instanceof Y.Map && commentCount(thread) > before) recordOnThread(thread, assignment);
      return { pending };
    }
    case "annotation:comment:update": {
      const { threadId, commentId, body } = request.payload;
      return { pending: storeFor(doc, caller, request.payload.target).updateComment({ threadId, commentId, comment: { body } }) };
    }
    case "annotation:comment:delete": {
      const { target, threadId, commentId } = request.payload;
      return { pending: storeFor(doc, caller, target).deleteComment({ threadId, commentId }) };
    }
    case "annotation:thread:resolve":
    case "annotation:thread:unresolve":
    case "annotation:thread:delete": {
      const { target, threadId } = request.payload;
      // Refused before anything is written, the comment marks included: the store refuses only after its call returns.
      const thread = threadMapOf(doc, target).get(threadId);
      if (!(thread instanceof Y.Map)) refuse("NOT_FOUND", "No such thread");
      if (request.type === "annotation:thread:delete") {
        const first = (thread.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.get(0);
        if (!rightsOver(caller, first?.get("userId")).canDelete) refuse("FORBIDDEN", "Only the author or the owner removes it");
      }
      const store = storeFor(doc, caller, target);
      const pending =
        request.type === "annotation:thread:resolve"
          ? store.resolveThread({ threadId })
          : request.type === "annotation:thread:unresolve"
            ? store.unresolveThread({ threadId })
            : store.deleteThread({ threadId });
      // A settled thread keeps its marks with `orphan` set, the way the editor's comment plugin keeps them.
      if (target.surface === "document") rekeyMarks(doc, threadId, request.type !== "annotation:thread:unresolve");
      return { pending };
    }
  }
}

/**
 * The rights the caller has over something someone wrote.
 * @param caller - Who is asking.
 * @param authorId - Who wrote it, as stored.
 * @returns The rights.
 */
function rightsOver(caller: AnnotationRpcCaller, authorId: unknown): { canEdit: boolean; canDelete: boolean } {
  return annotationRights({ role: caller.role, viewerId: caller.userId, authorId: typeof authorId === "string" ? authorId : "" });
}

/**
 * Write a new sticky in the canvas node shape (`buildDataMap`, `addNode`): the page gives only where and what.
 * @param doc - The canvas document.
 * @param caller - Its author.
 * @param position - Where on the canvas.
 * @param position.x - Canvas x.
 * @param position.y - Canvas y.
 * @param body - What it says.
 * @returns The new node's id.
 */
function createSticky(doc: Y.Doc, caller: AnnotationRpcCaller, position: { x: number; y: number }, body: string): string {
  const id = randomUUID();
  const entry = new Y.Map<unknown>();
  doc.getMap(CANVAS_NODES_KEY).set(id, entry);
  entry.set("id", id);
  entry.set("type", "annotation");
  entry.set("position", { x: position.x, y: position.y });
  const data = new Y.Map<unknown>();
  entry.set("data", data);
  data.set("name", ANNOTATION_DEFAULT_NAME);
  data.set("createdAt", Date.now());
  data.set("createdBy", caller.userId);
  data.set("locked", false);
  data.set("attachments", []);
  data.set("content", body);
  // Born with the node, as the canvas does (`buildDataMap`): two first replies then append to one array.
  data.set("replies", new Y.Array<Y.Map<unknown>>());
  return id;
}

/**
 * A sticky's data map, refusing anything that is not a live, unlocked sticky.
 * @param doc - The canvas document.
 * @param nodeId - The node.
 * @returns Its data map.
 * @throws {Refusal} When the node is missing, not a sticky, or locked.
 */
function stickyData(doc: Y.Doc, nodeId: string): Y.Map<unknown> {
  const entry = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(nodeId);
  if (!(entry instanceof Y.Map) || entry.get("type") !== "annotation") refuse("NOT_FOUND", "No such sticky");
  const data = entry.get("data");
  if (!(data instanceof Y.Map)) refuse("NOT_FOUND", "No such sticky");
  // A locked node is frozen whole, as the page treats it (`AnnotationSticky.tsx`).
  if (data.get("locked") === true) refuse("CONFLICT", "The sticky is locked");
  return data;
}

/**
 * One reply on a sticky.
 * @param data - The sticky's data map.
 * @param replyId - The reply.
 * @returns The replies, the reply's index and the reply.
 * @throws {Refusal} When there is no such reply.
 */
function replyOf(data: Y.Map<unknown>, replyId: string): { replies: Y.Array<Y.Map<unknown>>; index: number; reply: Y.Map<unknown> } {
  const replies = data.get("replies");
  if (!(replies instanceof Y.Array)) refuse("NOT_FOUND", "No such reply");
  const list = replies as Y.Array<Y.Map<unknown>>;
  const index = list.toArray().findIndex((r) => r instanceof Y.Map && r.get("id") === replyId);
  if (index === -1) refuse("NOT_FOUND", "No such reply");
  return { replies: list, index, reply: list.get(index) };
}

/** The project's comment rule, asked by BlockNote's thread store. */
class CallerAuth extends ThreadStoreAuth {
  /**
   * Answer for one caller.
   * @param caller - Who is writing.
   */
  constructor(private readonly caller: AnnotationRpcCaller) {
    super();
  }

  /**
   * Whether the caller may open a thread.
   * @returns Whether the caller may comment at all.
   */
  canCreateThread(): boolean {
    return canComment(this.caller.role);
  }

  /**
   * Whether the caller may reply.
   * @returns Whether the caller may comment at all.
   */
  canAddComment(): boolean {
    return canComment(this.caller.role);
  }

  /**
   * Whether the caller may rewrite a comment.
   * @param comment - The comment.
   * @returns Whether the caller wrote it.
   */
  canUpdateComment(comment: CommentData): boolean {
    return rightsOver(this.caller, comment.userId).canEdit;
  }

  /**
   * Whether the caller may remove a comment.
   * @param comment - The comment.
   * @returns Whether the caller wrote it or is the owner.
   */
  canDeleteComment(comment: CommentData): boolean {
    return rightsOver(this.caller, comment.userId).canDelete;
  }

  /**
   * Whether the caller may remove a thread.
   * @param thread - The thread.
   * @returns Whether the caller opened it or is the owner.
   */
  canDeleteThread(thread: ThreadData): boolean {
    return rightsOver(this.caller, thread.comments[0]?.userId).canDelete;
  }

  /**
   * Whether the caller may settle a thread.
   * @returns Whether the caller may comment at all.
   */
  canResolveThread(): boolean {
    return canComment(this.caller.role);
  }

  /**
   * Whether the caller may reopen a thread.
   * @returns Whether the caller may comment at all.
   */
  canUnresolveThread(): boolean {
    return canComment(this.caller.role);
  }

  /**
   * Whether the caller may react.
   * @returns False: reactions are off in this product.
   */
  canAddReaction(): boolean {
    return false;
  }

  /**
   * Whether the caller may take a reaction back.
   * @returns False: reactions are off in this product.
   */
  canDeleteReaction(): boolean {
    return false;
  }
}

/**
 * The thread store over the target's thread map.
 * @param doc - The Space document.
 * @param caller - Who is writing.
 * @param target - Where the threads live.
 * @returns A store writing as the caller.
 * @throws {Refusal} When a media node is missing, locked, or takes no threads.
 */
function storeFor(doc: Y.Doc, caller: AnnotationRpcCaller, target: AnnotationThreadTarget): YjsThreadStore {
  return new YjsThreadStore(caller.userId, threadMapOf(doc, target), new CallerAuth(caller));
}

/**
 * The thread map a target writes into.
 * @param doc - The Space document.
 * @param target - Where the threads live.
 * @returns The map.
 * @throws {Refusal} When a media node is missing, locked, or takes no threads.
 */
function threadMapOf(doc: Y.Doc, target: AnnotationThreadTarget): Y.Map<unknown> {
  switch (target.surface) {
    case "document":
      return documentCommentThreads(doc);
    case "motion":
      return webAnimationAnnotationThreads(doc);
    case "canvas-media": {
      const entry = doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).get(target.nodeId);
      const data = entry instanceof Y.Map ? entry.get("data") : undefined;
      // Only media nodes are born with a thread map (`buildDataMap`), and collab writes into one that exists.
      const threads = data instanceof Y.Map ? data.get(MEDIA_ANNOTATION_THREADS_KEY) : undefined;
      if (!(data instanceof Y.Map) || !(threads instanceof Y.Map)) refuse("NOT_FOUND", "This node takes no annotations");
      if (data.get("locked") === true) refuse("CONFLICT", "The node is locked");
      return threads as Y.Map<unknown>;
    }
  }
}

/**
 * Open a thread, and on a document mark the words it is about.
 * @param doc - The Space document.
 * @param caller - Who opens it.
 * @param payload - The request's payload.
 * @returns The new thread's id.
 * @throws {Refusal} When the target refuses it.
 */
function createThread(
  doc: Y.Doc,
  caller: AnnotationRpcCaller,
  payload: Extract<AnnotationRpcRequest, { type: "annotation:thread:create" }>["payload"],
): Outcome {
  const target = payload.target;
  const metadata = "threadMetadata" in payload ? payload.threadMetadata : undefined;
  const mediaBlockId = metadata !== undefined && "mediaBlockId" in metadata ? metadata.mediaBlockId : undefined;
  if (mediaBlockId !== undefined && !canCommentOnMediaBlock(doc, mediaBlockId)) {
    refuse("NOT_FOUND", "This block takes no comment");
  }
  const threads = threadMapOf(doc, target);
  const before = new Set(threads.keys());
  const commentMetadata = "commentMetadata" in payload ? payload.commentMetadata : undefined;
  const pending = storeFor(doc, caller, target).createThread({
    initialComment: { body: payload.body, ...(commentMetadata !== undefined ? { metadata: commentMetadata } : {}) },
    ...(metadata !== undefined ? { metadata } : {}),
  });
  // The store wrote the thread synchronously, inside this transaction; its id is the one new key.
  const threadId = [...threads.keys()].find((key) => !before.has(key));
  if (threadId === undefined) {
    // The store refused before writing; its rejection is answered by this refusal.
    pending.catch(() => undefined);
    refuse("FORBIDDEN", "The thread was not written");
  }
  if (target.surface === "document" && "segments" in target && target.segments !== undefined) {
    for (const segment of target.segments) markSegment(doc, threadId, segment);
  }
  return { result: { threadId }, pending };
}

/**
 * Whether a document block can take a whole-media comment: an image, video or audio that is not still uploading
 * (the page's `canCommentOnMedia`).
 * @param doc - The document Space's document.
 * @param blockId - The block's id.
 * @returns True when it can.
 */
function canCommentOnMediaBlock(doc: Y.Doc, blockId: string): boolean {
  const media = new Set<string>(DOCUMENT_MEDIA_BLOCK_TYPES);
  for (const node of documentBodyFragment(doc).createTreeWalker((n) => n instanceof Y.XmlElement && n.nodeName === "blockContainer")) {
    const container = node as Y.XmlElement;
    if (container.getAttribute("id") !== blockId) continue;
    const content = container.get(0);
    if (!(content instanceof Y.XmlElement) || !media.has(content.nodeName)) return false;
    const uploadId = content.getAttribute("uploadId");
    const url = content.getAttribute("url");
    const pending = typeof uploadId === "string" && uploadId !== "" && !(typeof url === "string" && url !== "");
    return !pending;
  }
  return false;
}

/**
 * The attribute key y-prosemirror writes an overlapping mark under (`sync-plugin.js` `marksToAttributes`:
 * `${name}--${utils.hashOfJSON(mark.toJSON())}`), computed the same way so the editors read it as a comment mark.
 * @param threadId - The thread.
 * @param orphan - Whether the thread is settled.
 * @returns The key and its value.
 */
function commentMark(threadId: string, orphan: boolean): { key: string; value: { orphan: boolean; threadId: string } } {
  // Attribute order is the schema's (`DOCUMENT_SCHEMA` comment: orphan, threadId); the hash reads it.
  const value = { orphan, threadId };
  const digest = sha256.digest(buf.encodeAny({ type: "comment", attrs: value }));
  const N = 6;
  for (let i = N; i < digest.length; i++) digest[i % N] = digest[i % N]! ^ digest[i]!;
  return { key: `comment--${buf.toBase64(digest.slice(0, N))}`, value };
}

/**
 * Mark one run of words with a thread, when both ends resolve into the same text of this body, in order.
 * @param doc - The document Space's document.
 * @param threadId - The thread.
 * @param segment - The run's two ends, as the page encoded them.
 * @param segment.start - Where the run starts.
 * @param segment.end - Where the run ends.
 */
function markSegment(doc: Y.Doc, threadId: string, segment: { start: string; end: string }): void {
  const start = resolve(doc, segment.start);
  const end = resolve(doc, segment.end);
  // Words gone or split since the page asked: the thread stands without this run, as the page's own post does.
  if (start === null || end === null || start.type !== end.type || start.index >= end.index) return;
  const text = start.type;
  if (!inBody(doc, text)) return;
  const { key, value } = commentMark(threadId, false);
  text.format(start.index, end.index - start.index, { [key]: value });
}

/**
 * Resolve an encoded relative position to a text and an index.
 * @param doc - The document.
 * @param encoded - Base64 of `Y.encodeRelativePosition`.
 * @returns The text and index, or null when it does not resolve into a text.
 */
function resolve(doc: Y.Doc, encoded: string): { type: Y.XmlText; index: number } | null {
  try {
    const absolute = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(buf.fromBase64(encoded)), doc);
    return absolute !== null && absolute.type instanceof Y.XmlText ? { type: absolute.type, index: absolute.index } : null;
  } catch {
    // A malformed position is a run that cannot be marked; the thread still stands.
    return null;
  }
}

/**
 * Whether a text sits inside this document's body.
 * @param doc - The document.
 * @param text - The text.
 * @returns True when the body contains it.
 */
function inBody(doc: Y.Doc, text: Y.XmlText): boolean {
  const body = documentBodyFragment(doc);
  for (let parent = text.parent; parent !== null; parent = parent.parent) {
    if (parent === body) return true;
  }
  return false;
}

/**
 * Rewrite a thread's marks with its settled state, leaving every other thread's alone.
 * @param doc - The document Space's document.
 * @param threadId - The thread.
 * @param orphan - Whether the thread is now settled.
 */
function rekeyMarks(doc: Y.Doc, threadId: string, orphan: boolean): void {
  const next = commentMark(threadId, orphan);
  for (const node of documentBodyFragment(doc).createTreeWalker((n) => n instanceof Y.XmlText)) {
    const text = node as unknown as Y.XmlText;
    let index = 0;
    const edits: Array<{ index: number; length: number; key: string }> = [];
    for (const op of text.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>) {
      const length = typeof op.insert === "string" ? op.insert.length : 1;
      for (const [key, value] of Object.entries(op.attributes ?? {})) {
        if (key.startsWith("comment--") && (value as { threadId?: unknown } | null)?.threadId === threadId && key !== next.key) {
          edits.push({ index, length, key });
        }
      }
      index += length;
    }
    for (const edit of edits) text.format(edit.index, edit.length, { [edit.key]: null, [next.key]: next.value });
  }
}
