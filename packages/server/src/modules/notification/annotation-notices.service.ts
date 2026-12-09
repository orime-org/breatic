// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Notices an annotation write asks for (inner#2342).
 *
 * Annotations live in Space documents the server does not read, so the page that wrote one names whom it mentions and
 * whom its reply concerns. Members are trusted to name them truthfully; what the server holds to is that only members
 * of the project are told, the writer never is, and nobody is told twice: someone named both ways gets the mention.
 */
import { db, projectMembersRepo } from "@breatic/core";
import { notificationRepo } from "@breatic/domain";
import type { AnnotationNoticePayload, AnnotationNoticeRequest } from "@breatic/shared";

/** Who gets which notice. */
export interface AnnotationNoticePlan {
  mentions: string[];
  replies: string[];
}

/**
 * Who gets which notice: each group once per person, the writer and non-members left out, a mention winning over a
 * reply.
 * @param request - The groups the page named.
 * @param writerId - Who wrote.
 * @param memberIds - The project's current members.
 * @returns The plan.
 * @throws {never} Never.
 */
export function planAnnotationNotices(
  request: Pick<AnnotationNoticeRequest, "mentions" | "replies">,
  writerId: string,
  memberIds: ReadonlySet<string>,
): AnnotationNoticePlan {
  /**
   * One group's people, each once, without the writer or anyone outside the project.
   * @param ids - The group as the page named it.
   * @returns Who is told.
   * @throws {never} Never.
   */
  const keep = (ids: readonly string[]): string[] =>
    [...new Set(ids)].filter((id) => id !== writerId && memberIds.has(id));
  const mentions = keep(request.mentions);
  const mentioned = new Set(mentions);
  return { mentions, replies: keep(request.replies).filter((id) => !mentioned.has(id)) };
}

/**
 * Write the notices an annotation write asks for, in one transaction.
 * @param input - The project, the writer and the request.
 * @param input.projectId - The project the annotation is in.
 * @param input.writerId - Who wrote it.
 * @param input.request - What the page asked for.
 * @returns How many people were told.
 * @throws {Error} When the database refuses the write.
 */
export async function createAnnotationNotices(input: {
  projectId: string;
  writerId: string;
  request: AnnotationNoticeRequest;
}): Promise<number> {
  const members = await projectMembersRepo.listByProjectId(input.projectId);
  const plan = planAnnotationNotices(input.request, input.writerId, new Set(members.map((m) => m.userId)));
  const payload: AnnotationNoticePayload = {
    fromUserId: input.writerId,
    space: input.request.space,
    target: input.request.target,
    excerpt: input.request.excerpt,
  };
  const rows = [
    ...plan.mentions.map((userId) => ({ userId, type: "annotation.mention" as const })),
    ...plan.replies.map((userId) => ({ userId, type: "annotation.reply" as const })),
  ];
  if (rows.length === 0) return 0;
  await db.transaction(async (tx) => {
    for (const row of rows) {
      await notificationRepo.create(
        { ...row, payload, projectId: input.projectId },
        tx,
      );
    }
  });
  return rows.length;
}
