// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A `/chat/message` body as every sender on this page builds it: a message,
 * a card's answer, or what the page read of Spaces for the Agent (inner#2258).
 */
import type { ChatSpaceContext } from '@breatic/shared';
import { bodyOrTransfer } from '@web/data/upload/transfer-body';

/**
 * A value with every string in it, keys included, as the store can hold it:
 * no NUL, and a lone surrogate replaced. Neither is drawn, so what goes out
 * reads as what was shown; text drawn from a file or a page can carry them.
 * @param value - The value.
 * @returns The same value, its strings storable.
 */
function storable<T>(value: T): T {
  if (typeof value === 'string') return value.replaceAll('\u0000', '').toWellFormed() as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [storable(key), storable(field)])) as T;
  }
  return value;
}

/**
 * A `/chat/message` body: the Spaces, where it goes and the zone the user is
 * in now, read at each send so the agent is told the time where they are.
 * @param projectId - The project.
 * @param conversationId - The conversation.
 * @param spaces - The Spaces it carries.
 * @param fields - What this message or answer says.
 * @returns The body, or the transfer it went up as when it is too large.
 */
export function chatBody(projectId: string, conversationId: string, spaces: ChatSpaceContext, fields: object): Promise<object> {
  return bodyOrTransfer(projectId, storable({
    ...spaces,
    ...fields,
    project_id: projectId,
    conversation_id: conversationId,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
}
