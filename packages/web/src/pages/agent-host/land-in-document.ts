// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Putting a local Agent's document proposal in its document (inner#2487,
 * design 4.3), through the same editor and the same checks as a card's press
 * (`use-document-proposal-pickup.ts`), with no page showing the document.
 */

import { t, type DocumentProposal } from '@breatic/shared';
import { Awareness } from 'y-protocols/awareness';

import { AnnotationWriteRefused } from '@web/data/yjs/annotation-rpc-client';
import { readDocConnection } from '@web/data/yjs/collab-socket';
import { docName } from '@web/data/yjs/manager';
import { asAgentStep } from '@web/pages/agent-host/agent-steps';
import type { AgentHand } from '@web/pages/agent-host/land-on-canvas';
import { ToolRefusal, type HeldDoc } from '@web/pages/agent-host/space-hold';
import { adoptDocumentEditor, evictDocumentEditor, getDocumentEditor, peekDocumentEditor, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { landProposal } from '@web/spaces/document/document-proposal-landing';
import { documentsIntercepted } from '@web/spaces/document/use-document-schema-intercept';
import { defaultCardStyle, NO_CARD_STYLE } from '@web/spaces/document/use-document-styles';

/** What the program is told of each way a proposal does not land. */
const NOT_LANDED = {
  readOnly: 'Nothing was changed: the user may not edit this document now.',
  changed: 'Nothing was changed: that passage is no longer as you read it. Read the document again, then go by what it says now.',
  blockGone: 'Nothing was changed: that passage has been deleted. Read the document again.',
  failed: 'Nothing was changed: it could not be written into the document. Trying once more may work.',
} as const;

/**
 * The editor of a document no page shows.
 * @param hand - Whose hand it is.
 * @param held - The document.
 * @param spaceId - Its Space.
 * @returns Its editor, mounted out of sight.
 */
function editorOf(hand: AgentHand, held: HeldDoc, spaceId: string): DocumentEditorHandle {
  const { projectId, userId } = hand;
  const { name, doc } = held;
  // Building the inputs starts an Awareness, whose timer runs until its document goes: once per editor.
  const handle = peekDocumentEditor(name, doc) ?? getDocumentEditor(doc, name, {
    // Carets are the user's own page's; this page shows none and sends none.
    caretProvider: { awareness: new Awareness(doc) },
    // Collab judges the role on each comment it writes.
    readWho: () => ({ role: 'editor', viewerId: userId }),
    editable: true,
    uploadTarget: { projectId, spaceId },
  });
  if (!handle.surface.isConnected) {
    const root = document.createElement('div');
    root.hidden = true;
    document.body.append(root);
    adoptDocumentEditor(handle, root);
  }
  return handle;
}

/**
 * Put a proposal in its document.
 * @param hand - Whose hand it is.
 * @param proposal - The proposal, as the server checked it.
 * @param signal - Raised once the call is given up; nothing is written from then on.
 * @returns What the program is to know besides that it is there, when there is something.
 * @throws {ToolRefusal} When it is not there; its message says why.
 */
export async function landInDocument(hand: AgentHand, proposal: DocumentProposal, signal: AbortSignal): Promise<string | undefined> {
  const { conversationId, projectId, hold } = hand;
  const name = docName.documentSpace(projectId, proposal.spaceId);
  const comments = proposal.kind === 'comment';
  const [meta, held] = await Promise.all([hold.open(docName.projectMeta(projectId), false), hold.open(name, !comments)]);
  if (documentsIntercepted(meta.doc)) {
    evictDocumentEditor(name);
    throw new ToolRefusal('This page is of an older version than the server, so documents cannot be edited from it. The user has to restart the client.');
  }
  const cardStyle = proposal.card === undefined ? NO_CARD_STYLE : await defaultCardStyle(meta.doc);
  if (cardStyle === null) throw new ToolRefusal(NOT_LANDED.failed);
  const handle = editorOf(hand, held, proposal.spaceId);
  const landed = await asAgentStep(conversationId, held, async () => {
    signal.throwIfAborted();
    const result = await landProposal(handle, proposal, comments ? 'comment' : 'write', () => {
      const connection = readDocConnection(name);
      // Asked again right before the write, by when the call may have been given up.
      return { available: !signal.aborted && connection?.document === held.doc, writeAccess: connection?.writeAccess ?? 'unknown' };
    }, cardStyle).catch((err: unknown) => {
      if (err instanceof AnnotationWriteRefused) throw new ToolRefusal(`Nothing was changed: ${err.message}`);
      throw err;
    });
    if (result.outcome === 'refused') throw new ToolRefusal(t('spaces.sizeCap.proposal'));
    if (result.outcome === 'mediaOnly') throw new ToolRefusal('Nothing was changed: all it held was media that are not in this Project. Bring them in with upload_file first.');
    if (result.outcome !== 'applied') throw new ToolRefusal(NOT_LANDED[result.outcome]);
    return result;
    // A comment is written by collab, which has it already.
  }, comments ? undefined : hold);
  return landed.leftOut === undefined ? undefined : `${String(landed.leftOut)} media in it were left out, because they are not in this Project.`;
}
