// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent reads Spaces with no card for the user to answer (inner#2258):
 * a reply waiting on a read draws the read as a tool step, like reading a web
 * page, and nothing to allow or decline; the copy for the old switch and the
 * old card is gone from every locale.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { UIMessage } from 'ai';

import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { toChatMessage } from '@web/pages/project/chat/to-chat-message';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

afterEach(cleanup);

const INPUT = { reason: 'To read the cast before answering.', spaces: [{ id: 'c1' }] };

/**
 * A reply that stopped at a read, as the history holds it.
 * @returns The message.
 */
function waitingOnARead(): UIMessage {
  return {
    id: 'a-1',
    role: 'assistant',
    parts: [
      { type: 'text', text: 'Let me look first.' },
      { type: 'tool-request_space_content', toolCallId: 'req-1', state: 'input-available', input: INPUT },
      { type: 'data-ask-awaiting', data: { toolCallId: 'req-1' } },
    ],
  } as unknown as UIMessage;
}

describe('a reply waiting on a read', () => {
  it('draws no card and nothing to allow or decline', () => {
    render(<MessageBubble message={toChatMessage(waitingOnARead())} />);

    expect(screen.queryByTestId('space-request-card')).toBeNull();
    expect(screen.queryByTestId('space-request-allow')).toBeNull();
    expect(screen.queryByTestId('space-request-decline')).toBeNull();
  });
});

describe('the copy for the old switch and the old card', () => {
  const gone = [
    'chat.composer.spaceContextOn',
    'chat.composer.spaceContextOff',
    'chat.composer.spaceContextOnUnreadable',
    'chat.spaceRequest.title',
    'chat.spaceRequest.allow',
    'chat.spaceRequest.decline',
    'chat.spaceRequest.declined',
    'server.chat.current_space_too_long',
  ];

  it.each(LOCALE_CATALOGS)('is gone from %s', (_tag, catalog) => {
    for (const path of gone) expect(readPath(catalog, path), path).toBeUndefined();
  });

  it('names the read step as reading, not as asking', () => {
    const [, en] = LOCALE_CATALOGS.find(([tag]) => tag === 'en')!;
    const [, zhCN] = LOCALE_CATALOGS.find(([tag]) => tag === 'zh-CN')!;

    expect(readPath(en, 'chat.tool.step.requestSpace')).toMatch(/^Reading/);
    expect(readPath(zhCN, 'chat.tool.step.requestSpace')).toMatch(/^读取/);
  });
});
