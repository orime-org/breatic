// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two replies an assignment writes on its annotation, in the assigner's
 * name (inner#2413 design 3.3, 3.4): both go through the annotation send
 * queue, marked with the assigning message so collab writes each once.
 */
import * as Y from 'yjs';
import {
  AGENT_REPLIES_KEY,
  CANVAS_NODES_KEY,
  MEDIA_ANNOTATION_THREADS_KEY,
  annotationChipSnapshotSchema,
  assignmentRecord,
  assignmentRecordKey,
  bodyFromMentionText,
  documentCommentThreads,
  getLocale,
  isolate,
  t,
  type AnnotationChipSnapshot,
  type AnnotationTarget,
  type AssignmentReplyKind,
  type ChatAttachedChip,
} from '@breatic/shared';

import type { AnnotationWrite } from '@web/data/yjs/annotation-rpc-client';
import { acquireDocProvider, releaseDocProvider } from '@web/data/yjs/collab-socket';
import { docName, getDoc } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import { waitForFirstSync } from '@web/data/yjs/wait-for-first-sync';
import type { ThreadComment } from '@web/features/annotation-mentions/notice-recipients';
import { sendAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import { toast } from '@web/lib/toast';
import { annotationSendGroup, postAnnotation, repliesTo, stickyReplies } from '@web/stores/annotation-send-queue';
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
 * An Agent's title as this page holds it. The list titles an Agent the page has
 * not opened; a project the user left holds nothing.
 * @param projectId - The project.
 * @param conversationId - The Agent's conversation.
 * @returns Its title, null for an Agent with none, or undefined when the page does not hold it.
 */
export function agentTitle(projectId: string, conversationId: string): string | null | undefined {
  const { conversations, listByProject } = useConversationRuntime.getState();
  return (conversations[conversationId] ?? listByProject[projectId]?.find((row) => row.id === conversationId))?.title;
}

/** An annotation a reply can be written on. */
interface OpenAnnotation {
  /** Its live comments, oldest first. */
  thread: ThreadComment[];
  /** The assignment replies written on it already, as `assignmentRecordKey` names them. */
  record: string[];
}

/**
 * An open comment thread.
 * @param thread - The thread map's entry.
 * @returns It, or null when it is gone or resolved.
 */
function openThread(thread: unknown): OpenAnnotation | null {
  if (!(thread instanceof Y.Map) || thread.get('resolved') === true) return null;
  const comments = thread.get('comments');
  const list = comments instanceof Y.Array ? (comments.toArray() as unknown[]) : [];
  const metadata = thread.get('metadata') as Record<string, unknown> | undefined;
  return {
    thread: list.flatMap((c) =>
      c instanceof Y.Map && c.get('deletedAt') === undefined ? [{ authorId: String(c.get('userId')), body: c.get('body') }] : [],
    ),
    record: assignmentRecord(metadata?.[AGENT_REPLIES_KEY]),
  };
}

/**
 * What an annotation is now, when a reply can be written on it.
 * @param doc - Its Space document.
 * @param target - Where it is.
 * @returns It, or null when it is gone, on a locked node, or resolved.
 */
function openAnnotation(doc: Y.Doc, target: AnnotationTarget): OpenAnnotation | null {
  if (target.surface === 'document') return openThread(documentCommentThreads(doc).get(target.threadId));
  const node = doc.getMap<unknown>(CANVAS_NODES_KEY).get(target.nodeId);
  const data = node instanceof Y.Map ? node.get('data') : undefined;
  if (!(node instanceof Y.Map) || !(data instanceof Y.Map) || data.get('locked') === true) return null;
  if (target.surface === 'canvas-media') {
    const threads = data.get(MEDIA_ANNOTATION_THREADS_KEY);
    return threads instanceof Y.Map ? openThread(threads.get(target.threadId)) : null;
  }
  if (node.get('type') !== 'annotation') return null;
  const replies = data.get('replies');
  const list = replies instanceof Y.Array ? (replies.toArray() as unknown[]) : [];
  return {
    thread: [
      { authorId: String(data.get('createdBy')), body: data.get('content') },
      ...list.flatMap((r) => (r instanceof Y.Map ? [{ authorId: String(r.get('createdBy')), body: r.get('content') }] : [])),
    ],
    record: assignmentRecord(data.get(AGENT_REPLIES_KEY)),
  };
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
  /** The Agent's title when it was last read, for a project the user left since. */
  knownAs: string | null;
}

/**
 * Write one assignment reply on its annotation through the annotation send
 * queue, its notices following its landing as after a reply typed by hand. The
 * assigner may be anywhere by then, so the annotation's Space document is
 * connected for the write and let go after it.
 *
 * An assigned reply follows a press, so what stops it is said. A finished one
 * does not: an annotation that is gone, locked or resolved by then is skipped
 * without a word (design 3.8).
 * @param reply - The reply.
 * @returns Once the reply landed, failed or was skipped.
 */
export async function writeAssignmentReply(reply: AssignmentReply): Promise<void> {
  const { projectId, conversationId, messageId, snapshot, kind, knownAs } = reply;
  const { target } = snapshot;
  const pressed = kind === 'assigned';
  const assignment = { messageId, kind };
  const key = pressed ? 'annotation.assign.assignedReply' : 'annotation.assign.finishedReply';
  // Named before the wait below, as the rail names the Agent now.
  const title = agentTitle(projectId, conversationId);
  const text = t(key, { name: isolate((title === undefined ? knownAs : title) ?? t('chat.agent.untitled'), getLocale()) });
  const failedMessage = t('spaces.document.comment.writeFailed');
  const name = annotationDocName(projectId, snapshot);
  const doc = getDoc(name);
  const provider = acquireDocProvider(name, doc);
  let held = true;
  /** Let go of the document, once: a failed note that is sent again settles again. */
  const release = (): void => {
    if (held) releaseDocProvider(name, doc);
    held = false;
  };
  if (!(await waitForFirstSync(name, provider))) {
    release();
    if (pressed) toast.error(failedMessage);
    return;
  }
  const annotation = openAnnotation(doc, target);
  const skipped = annotation === null ? !pressed : annotation.record.includes(assignmentRecordKey(assignment));
  if (skipped || !checkAdd(name, { notify: pressed }).ok) {
    release();
    return;
  }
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
  const place = { projectId, spaceId: snapshot.spaceId, spaceName: snapshot.spaceName, spaceType: target.surface === 'document' ? 'document' : 'canvas' };
  await new Promise<void>((resolve) => {
    /** The send is over, landed or not. */
    const settled = (): void => {
      release();
      resolve();
    };
    postAnnotation({
      docName: name,
      group: annotationSendGroup(name, target.surface === 'canvas-sticky' ? stickyReplies(target.nodeId) : repliesTo(target.threadId)),
      write,
      text,
      failedMessage,
      quietRefusal: !pressed,
      onLanded: (result) => {
        settled();
        // Another page wrote it first, and told everyone.
        if (result !== undefined && 'alreadyWritten' in result) return;
        sendAnnotationNotices(place, { action: 'reply', body: text, thread: annotation?.thread ?? [] }, target, text, t('annotation.mention.noticeFailed'));
      },
      onFailed: settled,
    });
  });
}
