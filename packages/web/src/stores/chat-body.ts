// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A `/chat/message` body as every sender on this page builds it: a message,
 * a card's answer, or what the page read of Spaces for the Agent (inner#2258).
 */
import { asStorable, type ChatSpaceContext } from '@breatic/shared';
import { bodyOrTransfer } from '@web/data/upload/transfer-body';

/**
 * A `/chat/message` body: the Spaces, where it goes and the zone the user is
 * in now, read at each send so the agent is told the time where they are. Text
 * drawn from a file or a page can carry what the store cannot hold.
 * @param projectId - The project.
 * @param conversationId - The conversation.
 * @param spaces - The Spaces it carries.
 * @param fields - What this message or answer says.
 * @returns The body, or the transfer it went up as when it is too large.
 */
export function chatBody(projectId: string, conversationId: string, spaces: ChatSpaceContext, fields: object): Promise<object> {
  return bodyOrTransfer(projectId, asStorable({
    ...spaces,
    ...fields,
    project_id: projectId,
    conversation_id: conversationId,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
}
