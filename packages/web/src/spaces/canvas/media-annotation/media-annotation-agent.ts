// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's annotations as the Agent receives them (inner#2222 design §4.2): every live
 * thread with its words, replies, anchor and resolved state, and whether it was written on the
 * picture the node shows now. Nothing stored is filtered out; the Agent judges what to use.
 */

import { readMediaAnnotationAnchor, type MediaAnnotationAnchor, type MediaAnnotationNodeType } from '@breatic/shared';

import { commentBodyText } from '@web/lib/comment-body-text';

/** One reply as handed over. */
export interface AgentAnnotationReply {
  author: string;
  text: string;
}

/** One annotation as handed over. */
export interface AgentAnnotation {
  id: string;
  /** Whether it was written on the picture the node shows now. */
  current: boolean;
  resolved: boolean;
  time: MediaAnnotationAnchor['time'];
  frame: MediaAnnotationAnchor['frame'];
  pin: MediaAnnotationAnchor['pin'];
  marks: MediaAnnotationAnchor['marks'];
  author: string;
  text: string;
  replies: AgentAnnotationReply[];
}

/**
 * Whether a value is a plain record.
 * @param value - The value.
 * @returns True for a non-array object.
 * @throws {never} Never.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A node's annotations for the Agent, current picture first and then in the order they were written.
 * @param raw - The node's thread map as `toJSON` reads it.
 * @param node - The node's kind and its `content` now.
 * @param node.kind - The node's kind.
 * @param node.content - Its picture now, undefined while it has none.
 * @returns The annotations.
 * @throws {never} Never.
 */
export function annotationsForAgent(raw: unknown, node: { kind: MediaAnnotationNodeType; content: string | undefined }): AgentAnnotation[] {
  if (!isRecord(raw)) return [];
  const out: { createdAt: number; annotation: AgentAnnotation }[] = [];
  for (const thread of Object.values(raw)) {
    if (!isRecord(thread) || thread.deletedAt !== undefined) continue;
    const anchor = readMediaAnnotationAnchor(thread.metadata, node.kind);
    if (anchor === null || typeof thread.id !== 'string') continue;
    const comments = (Array.isArray(thread.comments) ? thread.comments : [])
      .filter((comment): comment is Record<string, unknown> => isRecord(comment) && comment.deletedAt === undefined)
      .map((comment) => ({ author: typeof comment.userId === 'string' ? comment.userId : '', text: commentBodyText(comment.body) }));
    const [opening, ...replies] = comments;
    if (opening === undefined) continue;
    out.push({
      createdAt: typeof thread.createdAt === 'number' ? thread.createdAt : 0,
      annotation: {
        id: thread.id,
        current: anchor.media === node.content,
        resolved: thread.resolved === true,
        time: anchor.time,
        frame: anchor.frame,
        pin: anchor.pin,
        marks: anchor.marks,
        author: opening.author,
        text: opening.text,
        replies,
      },
    });
  }
  return out
    .sort((a, b) => Number(b.annotation.current) - Number(a.annotation.current) || a.createdAt - b.createdAt)
    .map((entry) => entry.annotation);
}
