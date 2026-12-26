// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a reply says about how it ended, and what it offers afterwards.
 *
 * The line that says nothing came back has to mean it: a turn whose last act
 * was to show what it found produced something, and it is drawn directly
 * above that line. And the copy on a user's own message appears on hover --
 * appears, rather than being there all along at zero opacity, which reserves
 * a strip under every message and leaves a control that can be pressed and
 * tabbed to with nothing visible there.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { isolate, setLocale } from '@breatic/shared';
import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { TurnEnding } from '@web/pages/project/chat/TurnEnding';
import type { ChatMessage } from '@web/pages/project/chat/types';
import { COPY_ANSWER_MS } from '@web/pages/project/chat/copy-answer';

afterEach(cleanup);

describe('the line of a turn whose content was refused (inner#2472)', () => {
  it('says so under the words it had shown, with what the model said when it said anything', () => {
    const refused = (callFailure: ChatMessage['callFailure']): ChatMessage => ({ id: 'm', role: 'assistant', content: 'Half a sen', failed: true, callFailure });
    render(<TurnEnding message={refused({ reason: 'content_blocked' })} />);
    expect(screen.getByTestId('message-bubble-error')).toHaveTextContent(
      'This content did not pass the model\'s review, so this turn stopped and the Agent will not read it again. Rephrase it or switch to another model and try again.',
    );
    cleanup();

    render(<TurnEnding message={refused({ reason: 'content_blocked', said: 'Flagged' })} />);
    expect(screen.getByTestId('message-bubble-error')).toHaveTextContent('The model said: “Flagged”');
  });

  it('keeps the model\'s words in their own direction on an Arabic page (inner#2466)', () => {
    setLocale('ar');
    render(<TurnEnding message={{ id: 'm', role: 'assistant', content: '', failed: true, callFailure: { reason: 'content_blocked', said: 'Flagged: rule 2.' } }} />);
    expect(screen.getByTestId('message-bubble-error').textContent).toContain(`«${isolate('Flagged: rule 2.', 'ar')}»`);
    expect(isolate('Flagged: rule 2.', 'ar')).not.toBe('Flagged: rule 2.');
  });
});

describe('the line that says nothing came back', () => {
  it('stays away from a part the reply goes on after', () => {
    render(<TurnEnding message={{ id: 'm', role: 'assistant', content: '', continued: true }} />);
    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });

  it('stays away from a turn that found things but said nothing', () => {
    render(
      <MessageBubble
        message={{
          id: 'm',
          role: 'assistant',
          content: '',
          assets: [
            {
              thumbnailUrl: 'https://thumb.example/1.jpg',
              imageUrl: 'https://i.example/1.png',
              pageUrl: 'https://page.example/1',
              title: 'One',
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('asset-row')).toBeInTheDocument();
    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });

  it('stays away from a turn that found sources but said nothing', () => {
    render(
      <MessageBubble
        message={{
          id: 'm',
          role: 'assistant',
          content: '',
          sources: [
            { url: 'https://a.example', title: 'A', publisher: 'A', indexes: [1] },
          ],
        }}
      />,
    );

    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });

  it('says it for a turn that only called tools and drew nothing', () => {
    // 工具行跑完就撤，所以一轮只有工具调用、搜索全空时屏幕上什么都没有。
    render(
      <MessageBubble
        message={{
          id: 'm',
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 't1', name: 'web_search', args: {}, status: 'success' }],
        }}
      />,
    );

    expect(screen.getByTestId('message-bubble-empty')).toBeInTheDocument();
  });

  it('stays away from a turn whose only answer is a document proposal card', () => {
    const message = { id: 'm', role: 'assistant', content: '', documentProposals: [{}] } as unknown as ChatMessage;
    render(<TurnEnding message={message} />);

    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });

  it('stays away from a turn whose only answer is a canvas proposal card', () => {
    const message = { id: 'm', role: 'assistant', content: '', proposals: [{}] } as unknown as ChatMessage;
    render(<TurnEnding message={message} />);

    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });

  it('still says it when the turn produced nothing at all', () => {
    render(<MessageBubble message={{ id: 'm', role: 'assistant', content: '' }} />);

    expect(screen.getByTestId('message-bubble-empty')).toBeInTheDocument();
  });
});

describe('the copy on a user\'s own message', () => {
  it('cannot be pressed until it is hovered', () => {
    // The line is there whether or not the copy is showing; the copy itself
    // is what waits. Transparent alone would leave a blank that copies when
    // pressed and takes a tab stop with nothing visible on it.
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    const copy = screen.getByTestId('turn-copy');
    expect(copy.className).toMatch(/pointer-events-none/);
    expect(copy.className).toMatch(/group-hover:pointer-events-auto/);
  });

  it('sits on a line of its own under the bubble', () => {
    // Laid out rather than floated: a row that takes no space lets the reply
    // below it come up underneath, and the two are then drawn on top of each
    // other.
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    const actions = screen.getByTestId('turn-actions');
    expect(actions.className).not.toMatch(/\babsolute\b/);
  });

  it('keeps the bubble and its line in one thing to hover', () => {
    // The pointer travelling from the bubble to the button must not leave
    // whatever reveals the button, or the button goes away as it is reached.
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    const actions = screen.getByTestId('turn-actions');
    const stack = actions.parentElement;
    expect(stack?.className).toMatch(/\bgroup\b/);
    expect(stack?.querySelector('[data-testid="message-bubble-content"]')).not.toBeNull();
  });

  it('stands off the message and spaces what it carries, as the demo has it', () => {
    // Both figures are the demo's: gap `--space-4`, and `--space-5` between
    // the line and the message above it.
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    const actions = screen.getByTestId('turn-actions');
    expect(actions.className).toMatch(/\bgap-2\b/);
    expect(actions.className).toMatch(/\bmt-3\b/);
  });

  it('says when the message was sent, in the user\'s own day', () => {
    render(
      <MessageBubble
        message={{
          id: 'm',
          role: 'user',
          content: '找参考图',
          sentAt: '2026-09-05T02:30:00.000Z',
        }}
      />,
    );

    const stamp = screen.getByTestId('turn-sent-at');
    // Whatever the user's locale writes, it is the local reading of that
    // instant rather than the string that arrived.
    expect(stamp.textContent).toBe(
      new Date('2026-09-05T02:30:00.000Z').toLocaleString(undefined, {
        dateStyle: 'short',
        timeStyle: 'short',
      }),
    );
  });

  it('is revealed by the bubble rather than by the width of the row', () => {
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    const row = screen.getByTestId('message-bubble');
    expect(row.className).not.toMatch(/\bgroup\b/);
    expect(row.firstElementChild?.className).toMatch(/\bgroup\b/);
  });

  it('leaves the tooltip to the browser no longer', () => {
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    expect(screen.getByTestId('turn-copy')).not.toHaveAttribute('title');
  });
});

describe('the time on a user\'s own message', () => {
  const own = {
    id: 'm',
    role: 'user',
    content: '找参考图',
    sentAt: '2026-09-05T02:30:00.000Z',
  } as const;

  it('waits for hover the way the copy beside it does', () => {
    // 一条线上的两样东西同时出现、同时消失；时间一直亮着而复制要等悬停，
    // 用户看到的是半条线。
    render(<MessageBubble message={own} />);

    const stamp = screen.getByTestId('turn-sent-at');
    expect(stamp.className).toMatch(/\bopacity-0\b/);
    expect(stamp.className).toMatch(/group-hover:opacity-100/);
  });

  it('comes up with the copy when a press is answered', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    render(<MessageBubble message={own} />);

    await userEvent.click(screen.getByTestId('turn-copy'));

    await screen.findByTestId('copy-answer');
    expect(screen.getByTestId('turn-sent-at').className).not.toMatch(/\bopacity-0\b/);
  });

  it('is drawn to the left of the copy', () => {
    render(<MessageBubble message={own} />);

    const line = screen.getByTestId('turn-actions');
    const stamp = screen.getByTestId('turn-sent-at');
    const copy = screen.getByTestId('turn-copy');
    expect(line.compareDocumentPosition(stamp) & Node.DOCUMENT_POSITION_CONTAINED_BY).toBeTruthy();
    expect(stamp.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing until the server has written it down', () => {
    // 刚发出去的那条手里没有时间：客户端的钟不参与，服务器给了才显示。
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    expect(screen.queryByTestId('turn-sent-at')).toBeNull();
  });
});

describe('what pressing copy says back', () => {
  /**
   * Press copy on the message that is on screen.
   * @returns Nothing.
   */
  const press = async (): Promise<void> => {
    await userEvent.click(screen.getByTestId('turn-copy'));
  };

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it('says nothing before it is pressed', () => {
    render(<MessageBubble message={{ id: 'm', role: 'assistant', content: 'answer' }} />);

    expect(screen.queryByTestId('copy-answer')).not.toBeInTheDocument();
  });

  it('answers with a mark and a word once it is pressed', async () => {
    render(<MessageBubble message={{ id: 'm', role: 'assistant', content: 'answer' }} />);

    await press();

    expect(await screen.findByTestId('copy-answer')).toBeInTheDocument();
  });

  it('goes back to offering copy after a moment', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<MessageBubble message={{ id: 'm', role: 'assistant', content: 'answer' }} />);
      await press();
      expect(await screen.findByTestId('copy-answer')).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(COPY_ANSWER_MS + 50);
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.queryByTestId('copy-answer')).not.toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });

  it('hugs the edge the button sits against, so the words are not cut off', async () => {
    // 复制按钮贴在列的边上，居中展开的标签有一半在列外面，而列表是
    // overflow-hidden：中文就已经被裁掉一截，日文更多。
    render(<MessageBubble message={{ id: 'm', role: 'assistant', content: 'answer' }} />);

    await press();

    const label = await screen.findByTestId('copy-answer');
    expect(label.className).toMatch(/\binset-s-0\b/);
    expect(label.className).not.toMatch(/-translate-x-1\/2/);
  });

  it('hugs the other edge under a user\'s own message', async () => {
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    await press();

    const label = await screen.findByTestId('copy-answer');
    expect(label.className).toMatch(/\binset-e-0\b/);
  });

  it('answers the same way under a user\'s own message', async () => {
    render(<MessageBubble message={{ id: 'm', role: 'user', content: '找参考图' }} />);

    await press();

    expect(await screen.findByTestId('copy-answer')).toBeInTheDocument();
  });
});
