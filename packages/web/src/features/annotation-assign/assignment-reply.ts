// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two replies an assignment writes on its annotation, in the assigner's
 * name (inner#2413 design 3.3, 3.4): both go through the annotation send
 * queue, marked with the assigning message so collab writes each once.
 */
import * as Y from 'yjs';
import {
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  annotationChipSnapshotSchema,
  bodyFromMentionText,
  documentCommentThreads,
  t,
  type AnnotationChipSnapshot,
  type AnnotationTarget,
  type AssignmentReplyKind,
  type ChatAttachedChip,
} from '@breatic/shared';

import type { AnnotationWrite } from '@web/data/yjs/annotation-rpc-client';
import { docName } from '@web/data/yjs/manager';
import type { ThreadComment } from '@web/features/annotation-mentions/notice-recipients';
import { sendAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import { annotationSendGroup, postAnnotation } from '@web/stores/annotation-send-queue';
import { useConversationRuntime } from '@web/stores/conversation-runtime';

/**
 * The annotation an assignment chip points at.
 * @param chip - The chip.
 * @returns Its snapshot, or null for a chip that is not an assigned annotation.
 */
export function assignedSnapshot(chip: ChatAttachedChip): AnnotationChipSnapshot | null {
  if (chip.type !== 'annotation') return null;
  const parsed = annotationChipSnapshotSchema.safeParse(chip.data_snapshot);
  return parsed.success && parsed.data.assigned ? parsed.data : null;
}

/**
 * The Space document an annotation lives in.
 * @param projectId - The project.
 * @param snapshot - The annotation.
 * @returns The document's name.
 */
export function annotationDocName(projectId: string, snapshot: AnnotationChipSnapshot): string {
  return snapshot.target.surface === 'document'
    ? docName.documentSpace(projectId, snapshot.spaceId)
    : docName.canvasSpace(projectId, snapshot.spaceId);
}

/**
 * An Agent's name as the rail shows it.
 * @param conversationId - The Agent's conversation.
 * @returns Its title, or the untitled name.
 */
function agentName(conversationId: string): string {
  return useConversationRuntime.getState().conversations[conversationId]?.title ?? t('chat.agent.untitled');
}

/**
 * The live comments of a thread map entry.
 * @param thread - The thread.
 * @returns Who wrote each and its body.
 */
function threadComments(thread: Y.Map<unknown>): ThreadComment[] {
  const comments = thread.get('comments');
  if (!(comments instanceof Y.Array)) return [];
  return (comments.toArray() as unknown[]).flatMap((c) =>
    c instanceof Y.Map && c.get('deletedAt') === undefined ? [{ authorId: String(c.get('userId')), body: c.get('body') }] : [],
  );
}

/**
 * What an annotation is now: its thread when a reply can be written on it,
 * or null when it is gone, on a locked node, or resolved.
 * @param doc - Its Space document.
 * @param target - Where it is.
 * @returns Its comments, oldest first, or null.
 */
export function replyableThread(doc: Y.Doc, target: AnnotationTarget): ThreadComment[] | null {
  if (target.surface === 'document') {
    const thread = documentCommentThreads(doc).get(target.threadId);
    return thread instanceof Y.Map && thread.get('resolved') !== true ? threadComments(thread) : null;
  }
  const node = doc.getMap<unknown>(CANVAS_NODES_KEY).get(target.nodeId);
  const data = node instanceof Y.Map ? node.get('data') : undefined;
  if (!(data instanceof Y.Map) || data.get('locked') === true) return null;
  if (target.surface === 'canvas-sticky') {
    if (node instanceof Y.Map && node.get('type') !== 'annotation') return null;
    const replies = data.get('replies');
    const list = replies instanceof Y.Array ? (replies.toArray() as unknown[]) : [];
    return [
      { authorId: String(data.get('createdBy')), body: data.get('content') },
      ...list.flatMap((r) => (r instanceof Y.Map ? [{ authorId: String(r.get('createdBy')), body: r.get('content') }] : [])),
    ];
  }
  const threads = data.get(MEDIA_ANNOTATION_THREADS_KEY);
  const thread = threads instanceof Y.Map ? threads.get(target.threadId) : undefined;
  return thread instanceof Y.Map && thread.get('resolved') !== true ? threadComments(thread) : null;
}

/** The body a comment is added with. */
type CommentAddBody = Extract<AnnotationWrite, { type: 'annotation:comment:add' }>['payload']['body'];

/** One assignment reply to write. */
export interface AssignmentReply {
  projectId: string;
  conversationId: string;
  messageId: string;
  snapshot: AnnotationChipSnapshot;
  kind: AssignmentReplyKind;
  /** The annotation's comments before the reply, whom its notices go to. */
  thread: readonly ThreadComment[];
  /** A finished reply leaves in silence when collab turns it away. */
  quiet: boolean;
  /** What follows the send, landed or not. */
  onSettled?: () => void;
}

/**
 * Hand an assignment reply to the annotation send queue; its notices follow
 * its landing, as a reply typed by hand.
 * @param reply - The reply.
 */
export function postAssignmentReply(reply: AssignmentReply): void {
  const { projectId, conversationId, messageId, snapshot, kind } = reply;
  const name = annotationDocName(projectId, snapshot);
  const key = kind === 'assigned' ? 'annotation.assign.assignedReply' : 'annotation.assign.finishedReply';
  const text = t(key, { name: agentName(conversationId) });
  const assignment = { messageId, kind };
  const { target } = snapshot;
  const write: AnnotationWrite =
    target.surface === 'canvas-sticky'
      ? { type: 'annotation:sticky:reply', payload: { nodeId: target.nodeId, body: text, assignment } }
      : {
        type: 'annotation:comment:add',
        payload: {
          target: target.surface === 'document' ? { surface: 'document' } : { surface: 'canvas-media', nodeId: target.nodeId },
          threadId: target.threadId,
          body: bodyFromMentionText(text) as CommentAddBody,
          assignment,
        },
      };
  const place = { projectId, spaceId: snapshot.spaceId, spaceType: target.surface === 'document' ? 'document' : 'canvas' };
  postAnnotation({
    docName: name,
    group: annotationSendGroup(name, target.surface === 'canvas-sticky' ? `sticky:${target.nodeId}` : `thread:${target.threadId}`),
    write,
    text,
    failedMessage: t('spaces.document.comment.writeFailed'),
    quietRefusal: reply.quiet,
    onLanded: () => {
      reply.onSettled?.();
      sendAnnotationNotices(place, { action: 'reply', body: text, thread: reply.thread }, target, text, t('annotation.mention.noticeFailed'));
    },
    onFailed: () => reply.onSettled?.(),
  });
}
