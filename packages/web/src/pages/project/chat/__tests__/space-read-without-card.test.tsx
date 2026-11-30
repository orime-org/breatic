// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent reads Spaces with no card for the user to answer (inner#2258):
 * a reply waiting on a read draws the read as a tool step, like reading a web
 * page, and nothing to allow or decline; the copy for the old switch and the
 * old card is gone from every locale.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { UIMessage } from 'ai';

const { givenUp, heard } = vi.hoisted(() => ({ givenUp: new Set<string>(), heard: { notify: (): void => undefined } }));
vi.mock('@web/stores/space-read-watcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/stores/space-read-watcher')>();
  return {
    ...actual,
    spaceReadWatcher: {
      ...actual.spaceReadWatcher,
      hasGivenUp: (conversationId: string, toolCallId: string) => givenUp.has(`${conversationId}:${toolCallId}`),
      onGivenUp: (listener: () => void) => {
        heard.notify = listener;
        return () => undefined;
      },
    },
  };
});

import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { toChatMessage } from '@web/pages/project/chat/to-chat-message';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

afterEach(() => {
  cleanup();
  givenUp.clear();
});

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

describe('a read this page gave up on', () => {
  it('ends on a line saying to send a message, with no waiting dot', () => {
    givenUp.add('c-1:req-1');
    render(<MessageBubble message={toChatMessage(waitingOnARead())} conversationId='c-1' />);

    expect(screen.queryByTestId('tool-run-line')).toBeNull();
    expect(screen.getByTestId('space-read-gave-up').textContent).toBe('Couldn\'t read the Spaces. Send a message to carry on.');
  });

  it('turns into the ending line when the page gives up while it is on screen', () => {
    render(<MessageBubble message={toChatMessage(waitingOnARead())} conversationId='c-1' />);
    expect(screen.getByTestId('tool-run-line')).toBeTruthy();

    act(() => {
      givenUp.add('c-1:req-1');
      heard.notify();
    });

    expect(screen.queryByTestId('tool-run-line')).toBeNull();
    expect(screen.getByTestId('space-read-gave-up')).toBeTruthy();
  });

  it('stays a reading line while the turn is still streaming the call', () => {
    givenUp.add('c-1:req-1');
    render(<MessageBubble message={{ ...toChatMessage(waitingOnARead()), streaming: true }} conversationId='c-1' />);

    expect(screen.getByTestId('tool-run-line')).toBeTruthy();
    expect(screen.queryByTestId('space-read-gave-up')).toBeNull();
  });

  it('stays a reading line while the page has not given up', () => {
    givenUp.add('c-2:req-1');
    render(<MessageBubble message={toChatMessage(waitingOnARead())} conversationId='c-1' />);

    expect(screen.getByTestId('tool-run-line')).toBeTruthy();
    expect(screen.queryByTestId('space-read-gave-up')).toBeNull();
  });

  it.each(LOCALE_CATALOGS)('has its words in %s', (_tag, catalog) => {
    expect(typeof readPath(catalog, 'chat.tool.readGaveUp')).toBe('string');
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
