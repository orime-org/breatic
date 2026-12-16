// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The chat attachment an assignment sends (inner#2413 design 3.1): the
 * annotation as it reads now, so the Agent sees what was asked and where.
 */
import type { ThreadData } from '@blocknote/core/comments';
import {
  mentionPlainText,
  mentionTextFromBody,
  type AnnotationChipSnapshot,
  type AnnotationTarget,
  type ChatAttachedChip,
} from '@breatic/shared';

import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { clipAttachmentName } from '@web/lib/attachment-naming';

/** What is common to every annotation an assignment can be on. */
interface SourceCommon {
  /** A member's display name. */
  nameOf: (userId: string) => string;
}

/** The annotation an assignment is made from, one shape per surface. */
export type AnnotationSource = SourceCommon &
  (
    | { surface: 'canvas-sticky'; nodeId: string; sticky: AnnotationNodeView }
    | { surface: 'canvas-media'; nodeId: string; thread: ThreadData; quote: string; anchor: NonNullable<AnnotationChipSnapshot['anchor']> }
    | { surface: 'document'; thread: ThreadData; quote: string }
  );

/** One comment as the snapshot carries it. */
type SnapshotComment = AnnotationChipSnapshot['comments'][number];

/**
 * The live comments of a thread, mentions as "@name".
 * @param thread - The thread.
 * @param nameOf - A member's display name.
 * @returns Its comments, deleted ones left out.
 */
function threadComments(thread: ThreadData, nameOf: (userId: string) => string): SnapshotComment[] {
  return thread.comments
    .filter((c) => c.deletedAt === undefined)
    .map((c) => ({ author: nameOf(c.userId), text: mentionPlainText(mentionTextFromBody(c.body)), at: c.createdAt.toISOString() }));
}

/**
 * Where an annotation is in its Space.
 * @param source - The annotation.
 * @returns Its target.
 */
function targetOf(source: AnnotationSource): AnnotationTarget {
  switch (source.surface) {
    case 'canvas-sticky':
      return { surface: 'canvas-sticky', nodeId: source.nodeId };
    case 'canvas-media':
      return { surface: 'canvas-media', nodeId: source.nodeId, threadId: source.thread.id };
    case 'document':
      return { surface: 'document', threadId: source.thread.id };
  }
}

/**
 * The attachment an assignment sends for an annotation.
 * @param source - The annotation.
 * @param space - The Space it is in.
 * @param space.spaceId - Its id.
 * @param space.spaceName - Its name.
 * @returns An `annotation` chip whose snapshot is the annotation as it reads now.
 */
export function annotationChip(source: AnnotationSource, space: { spaceId: string; spaceName: string }): ChatAttachedChip {
  const target = targetOf(source);
  const comments =
    source.surface === 'canvas-sticky'
      ? [source.sticky, ...source.sticky.replies].map((r) => ({
        author: source.nameOf(r.createdBy),
        text: mentionPlainText(r.content),
        at: new Date(r.createdAt).toISOString(),
      }))
      : threadComments(source.thread, source.nameOf);
  const snapshot: AnnotationChipSnapshot = {
    ...space,
    target,
    assigned: true,
    comments,
    ...(source.surface === 'canvas-sticky' ? {} : { quote: source.quote, resolved: source.thread.resolved }),
    ...(source.surface === 'canvas-media' ? { anchor: source.anchor } : {}),
  };
  const where = 'threadId' in target ? target.threadId : target.nodeId;
  return {
    id: `annotation-${target.surface}-${where}`,
    type: 'annotation',
    name: clipAttachmentName(comments[0]?.text.trim() ?? ''),
    data_snapshot: snapshot,
  };
}
