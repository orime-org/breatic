// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ThreadData } from '@blocknote/core/comments';

import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { commentOn, draftAim } from '@web/spaces/document/document-comment-post';

/**
 * Writes a comment where the open draft is aimed, for tests about what is written rather than about sending it.
 * @param editor - The document editor.
 * @param body - What it says.
 * @returns The thread, or null when nothing was written.
 */
export async function postComment(editor: Parameters<typeof commentOn>[0], body: string): Promise<ThreadData | null> {
  const posted = await commentOn(editor, asCommentBody(body), draftAim(editor.prosemirrorView!.state));
  return posted !== null && 'ok' in posted ? null : posted;
}
