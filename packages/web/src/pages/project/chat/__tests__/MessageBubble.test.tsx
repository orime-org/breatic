// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@testing-library/react';

import { MessageBubble } from '@web/pages/project/chat/MessageBubble';
import { QuestionnaireAnswerContext } from '@web/pages/project/chat/questionnaire-answer';
import type { ChatMessage } from '@web/pages/project/chat/types';
import { failurePlaceholder } from '@web/pages/project/chat/tool-failure-plugin';
import { expectNoA11yViolations } from '@web/test-utils/a11y';

function setup(message: ChatMessage) {
  return render(<MessageBubble message={message} />);
}

describe('MessageBubble', () => {
  it('renders user role bubbles right-aligned', () => {
    setup({ id: 'm1', role: 'user', content: 'hi' });
    const b = screen.getByTestId('message-bubble');
    expect(b.className).toContain('justify-end');
    expect(b.getAttribute('data-role')).toBe('user');
  });

  it('has no a11y violations', async () => {
    setup({ id: 'm1', role: 'user', content: 'hi' });
    await expectNoA11yViolations(document.body);
  });

  it('renders assistant role bubbles left-aligned', () => {
    setup({ id: 'm1', role: 'assistant', content: 'hello' });
    expect(screen.getByTestId('message-bubble').className).toContain(
      'justify-start',
    );
  });

  it('renders the bubble text content', () => {
    setup({ id: 'm1', role: 'assistant', content: 'visible body' });
    expect(screen.getByTestId('message-bubble-content')).toHaveTextContent(
      'visible body',
    );
  });

  it('第一个字还没到,气泡里只有那个点', () => {
    // 这一刻用户除了「等着」什么都没有:回复还没长出来,按钮已经变成停止,
    // 两样都只看得见。定稿定的是一个点呼吸(user 2026-08-12 定、08-19 复核
    // 维持),不是一个方块在闪 —— 方块是打字游标,它要有字才说得通。
    setup({ id: 'm1', role: 'assistant', content: '', streaming: true });

    expect(screen.getByTestId('chat-waiting-dot')).toBeInTheDocument();
  });

  it('字来了那个点不走,跟在最后一个字后面', () => {
    // user 2026-08-20 定:「圆点不能消失,也不能换成竖杠,那个圆点就一直是在
    // 最后一个字后面」。此前是两个标记二选一 —— 没字画点、有字换成一个闪烁
    // 的竖条,于是那个点在用户最需要「它还在说」这个信号的整段时间里反而不
    // 在。现在只有一个标记,它从这一轮开始跟到结束。
    const { container } = setup({ id: 'm1', role: 'assistant', content: '好', streaming: true });

    const dot = screen.getByTestId('chat-waiting-dot');
    expect(dot).toBeInTheDocument();
    // 紧跟在最后一个字后面,不是气泡里别的什么位置。原来这一条断言的是
    // 「点是正文容器的最后一个元素子节点」—— 那时正文是一个字符串,两种说法
    // 指同一处。正文现在是一棵元素树,最后一个字在某个块里面,所以断言改成
    // 直接量它:点的前一个节点就是那个字。
    expect(dot.previousSibling?.textContent).toContain('好');
    const said = container.querySelector('[data-testid="message-bubble-content"]');
    expect(said?.textContent).toContain('好');
  });

  it('这一轮结束,那个点跟着走', () => {
    setup({ id: 'm1', role: 'assistant', content: '好', streaming: false });

    expect(screen.queryByTestId('chat-waiting-dot')).not.toBeInTheDocument();
  });

  it('drops the dot while a local Agent waits for the user', () => {
    const asked = { id: 'k1', title: 'read ~/Desktop/a.png', options: ['once' as const, 'deny' as const] };
    const { rerender } = setup({ id: 'm1', role: 'assistant', content: 'x', streaming: true, localAsks: [asked] });
    expect(screen.queryByTestId('chat-waiting-dot')).not.toBeInTheDocument();

    rerender(<MessageBubble message={{ id: 'm1', role: 'assistant', content: 'x', streaming: true }} />);
    expect(screen.getByTestId('chat-waiting-dot')).toBeInTheDocument();
  });

  it('renders ThinkingFold when thinking is present', () => {
    setup({
      id: 'm1',
      role: 'assistant',
      content: 'x',
      thinking: 'step 1',
    });
    expect(screen.getByTestId('thinking-fold')).toBeInTheDocument();
  });

  it('leaves a finished tool call off the reply entirely', () => {
    // What a user wants once a turn has ended is the answer, not a record
    // of how it was assembled. The line that says what is running lives only
    // while it runs, and it is pinned in turn-lines.test.tsx.
    setup({
      id: 'm1',
      role: 'assistant',
      content: 'x',
      toolCalls: [
        { id: 't1', name: 'web_search', args: {}, status: 'success' },
      ],
    });
    expect(screen.queryByTestId('tool-call-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-run-line')).not.toBeInTheDocument();
  });

  it('says so when the turn was stopped before it finished', () => {
    // The backend goes to the trouble of storing this mark (batch 3, item 33)
    // so the user can tell a cut-off answer from a complete one. Carrying it
    // to the component and not drawing it wastes the whole chain.
    render(
      <MessageBubble
        message={{ id: 'm1', role: 'assistant', content: 'half a sen', interrupted: true }}
      />,
    );

    expect(screen.getByTestId('message-bubble-interrupted')).toBeInTheDocument();
  });

  it('says so when the ceiling cut the answer off', () => {
    // Its own wording, not the stop mark's: nobody stopped this one, and a
    // user told they did would go looking for a stop they never made.
    render(
      <MessageBubble
        message={{ id: 'm3', role: 'assistant', content: 'half a sen', truncated: true }}
      />,
    );

    expect(screen.getByTestId('message-bubble-truncated')).toBeInTheDocument();
    expect(screen.queryByTestId('message-bubble-interrupted')).toBeNull();
  });

  it('does not say that about a reply that finished', () => {
    render(<MessageBubble message={{ id: 'm2', role: 'assistant', content: 'all of it' }} />);

    expect(screen.queryByTestId('message-bubble-interrupted')).toBeNull();
  });

  it('shows the failure in the user\'s own language, not the server\'s', () => {
    // Acceptance item 26. What the server sends on this path is a hardcoded
    // English sentence, so the panel says it itself.
    render(
      <MessageBubble message={{ id: 'm3', role: 'assistant', content: '', failed: true }} />,
    );

    // Found by its own handle rather than by role: the mark is stated, not
    // announced, for the reason the test below pins.
    const mark = screen.getByTestId('message-bubble-error');
    expect(mark.textContent).toBe('This reply could not be finished. Send a message to continue.');
  });

  it('does not announce a failure that came back with the history', () => {
    // Failure is stored, so it comes back with every reload. An assertive
    // region on all of them would read out every past failure in the
    // conversation — one after another — the moment the panel opens. What
    // tells them apart is the mark below: this one is missing it, so this
    // failure is being read about, not being lived through.
    render(
      <MessageBubble
        message={{ id: 'm1', role: 'assistant', content: 'Half a sen', failed: true }}
      />,
    );
    expect(screen.getByTestId('message-bubble-error').getAttribute('role')).toBeNull();
  });

  it('announces a failure that just happened, while the user is waiting', () => {
    // Acceptance item 26. Someone who sent a message and is waiting for the
    // answer has no other way to learn the turn is over: the reply simply
    // stops growing and the stop button turns back into send, both of which
    // are only visible. Using a screen reader, they wait for something that
    // is never coming.
    render(
      <MessageBubble
        message={{
          id: 'm1',
          role: 'assistant',
          content: 'Half a sen',
          failed: true,
          failedJustNow: true,
        }}
      />,
    );
    expect(screen.getByTestId('message-bubble-error').getAttribute('role')).toBe('alert');
  });
});

describe('MessageBubble — markdown rendering', () => {
  it('renders assistant prose through the markdown renderer', () => {
    setup({ id: 'm1', role: 'assistant', content: 'a line with **bold** in it' });

    const md = screen.getByTestId('markdown-body');
    expect(md.querySelector('strong')).toHaveTextContent('bold');
  });

  it('leaves what the user typed as plain text (R13)', () => {
    // Someone typing **text** into the composer means those characters.
    setup({ id: 'm1', role: 'user', content: 'a line with **bold** in it' });

    expect(screen.queryByTestId('markdown-body')).toBeNull();
    expect(screen.getByTestId('message-bubble')).toHaveTextContent('**bold**');
    expect(screen.getByTestId('message-bubble').querySelector('strong')).toBeNull();
  });

  it('breaks a long address the user sent instead of running it off the bubble', () => {
    // `white-space: pre-wrap` keeps the newlines they typed, and breaks lines at
    // spaces -- an address has none, so the whole of it is one unbreakable word
    // and `overflow-wrap` defaults to `normal`. Measured in a browser: a
    // 159-character URL in a 300px column drew 787px wide, 487 of them outside.
    // The assistant's side of the same problem is answered by `.chat-markdown`.
    setup({
      id: 'm1',
      role: 'user',
      content: 'https://images.example.com/photos/2026/09/a-very-long-file-name.jpg',
    });

    const typed = screen.getByTestId('message-bubble-content').querySelector('span');
    expect(typed).not.toBeNull();
    expect(typed?.className).toContain('whitespace-pre-wrap');
    expect(typed?.className).toContain('break-words');

    // And the box around it has to be held to the width it was given, or the
    // rule above never fires. `overflow-wrap: break-word` does not enter into
    // how wide an element wants to be, so a box free to take its content's
    // width takes the whole unbroken address and is never short of room.
    // Measured in the running app: the bubble drew 783px inside a column of
    // 496 and an 80% limit of 378, with the address on two lines.
    const box = screen.getByTestId('message-bubble-content').parentElement;
    expect(box?.className).toContain('max-w-full');
  });

  it('tells the renderer the turn is still running (R2)', () => {
    // Half of "drawn as it streams" is this one prop reaching the renderer:
    // only a running turn has its unclosed markers completed, so an unclosed
    // `**` becoming a `strong` is what says the wire is connected.
    setup({ id: 'm1', role: 'assistant', content: 'half a **word', streaming: true });

    expect(screen.getByTestId('markdown-body').querySelector('strong')).toHaveTextContent('word');
  });

  it('leaves a settled reply exactly as it came (R3)', () => {
    setup({ id: 'm1', role: 'assistant', content: 'half a **word' });

    const md = screen.getByTestId('markdown-body');
    expect(md.querySelector('strong')).toBeNull();
    expect(md).toHaveTextContent('half a **word');
  });

  it('keeps the dot out of the rendering once prose has arrived', () => {
    setup({ id: 'm1', role: 'assistant', content: 'still writing', streaming: true });

    const dot = screen.getByTestId('chat-waiting-dot');
    expect(dot.closest('[data-testid="markdown-body"]')).toBeNull();
  });

  it('shows the dot alone before the first character', () => {
    setup({ id: 'm1', role: 'assistant', content: '', streaming: true });

    expect(screen.getByTestId('chat-waiting-dot')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-body')).toBeNull();
  });
});

describe('MessageBubble — the waiting mark is the turn\'s own state (R7)', () => {
  /**
   * Renders one streaming assistant turn.
   * @param content - What has arrived so far.
   * @returns The container.
   */
  const streamingTurn = (content: string): HTMLElement =>
    render(
      <MessageBubble
        message={{
          id: 'm1',
          role: 'assistant',
          content,
          streaming: true,
        }}
      />,
    ).container;

  it('sits after the whole rendered reply, whatever the reply is made of', () => {
    // The mark says the answer is still coming. It is not part of the answer,
    // so it goes after the rendering rather than inside it — a code fence, a
    // table, a footnote section are all just "the reply" to it.
    for (const content of [
      'hello wor',
      '```js\nconst a = 1;',
      '```js\nreturn\n  ',
      '```js\n   ',
      'A claim[^1].\n\n[^1]: the note being writt',
      '| a | b |\n| - | - |\n| 1 | 2',
    ]) {
      const container = streamingTurn(content);
      const mark = container.querySelector('[data-testid="chat-waiting-dot"]');
      const body = container.querySelector('[data-testid="markdown-body"]');

      expect(mark, `${content}: the mark is drawn`).not.toBeNull();
      expect(body, `${content}: the reply is rendered`).not.toBeNull();
      expect(
        body?.contains(mark ?? null),
        `${content}: the mark is outside the rendering`,
      ).toBe(false);
      // Adjacent, not merely last: the rule that spaces the two apart is
      // written with `+`, and anything in between silences it.
      expect(body?.nextElementSibling, `${content}: the mark follows the rendering`).toBe(mark);
      cleanup();
    }
  });
});

describe('MessageBubble — what the user attached', () => {
  it('shows each attached item above the words, by name', () => {
    render(
      <MessageBubble
        message={{
          id: 'm1',
          role: 'user',
          content: 'look at these',
          attachments: [
            { id: 'a1', type: 'image', name: 'cover.png', data_snapshot: { url: 'u' } },
            { id: 'n1', type: 'text', name: 'Brief', data_snapshot: { text: 'hi' } },
          ],
        }}
      />,
    );

    const row = screen.getByTestId('message-attachments');
    expect(row).toHaveTextContent('cover.png');
    expect(row).toHaveTextContent('Brief');
    // The words stay the words: nothing of what was attached is in them.
    expect(screen.getByTestId('message-bubble-content')).toHaveTextContent(/^look at these$/);
  });

  it('shows no row when nothing was attached', () => {
    render(<MessageBubble message={{ id: 'm1', role: 'user', content: 'hi' }} />);

    expect(screen.queryByTestId('message-attachments')).not.toBeInTheDocument();
  });

  it('says once that the turn\u2019s proposals have expired, with nothing to press', () => {
    setup({ id: 'm1', role: 'assistant', content: 'here', hasExpiredProposal: true });

    expect(screen.getAllByTestId('proposal-expired')).toHaveLength(1);
    expect(screen.queryByTestId('proposal-place')).not.toBeInTheDocument();
    expect(screen.queryByTestId('proposal-run')).not.toBeInTheDocument();
  });

  it('shows no expired line on a turn that is still running', () => {
    setup({ id: 'm1', role: 'assistant', content: 'here', hasExpiredProposal: true, streaming: true });

    expect(screen.queryByTestId('proposal-expired')).not.toBeInTheDocument();
  });
});

describe('MessageBubble — a questionnaire (inner#1542)', () => {
  const questionnaire = {
    toolCallId: 'ask-1',
    questions: [{ header: 'Ratio', question: 'Which ratio?', multiSelect: false, options: [{ label: '16:9' }, { label: '9:16' }] }],
    state: 'awaiting' as const,
  };

  it('draws the card, and its answers go to the panel that holds the conversation', async () => {
    const answer = vi.fn(async () => undefined);
    render(
      <QuestionnaireAnswerContext.Provider value={{ answer, busy: false }}>
        <MessageBubble message={{ id: 'a1', role: 'assistant', content: '', questionnaires: [questionnaire] }} />
      </QuestionnaireAnswerContext.Provider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('radio')[1]!);
    await user.click(screen.getByTestId('questionnaire-submit'));

    expect(answer).toHaveBeenCalledWith('ask-1', [{ index: 0, selected: ['9:16'] }]);
  });

  it('keeps an answered card on screen while the turn it resumed is streaming', () => {
    const answered = { ...questionnaire, state: 'answered' as const, answers: [{ index: 0, selected: ['9:16'] }] };
    render(
      <MessageBubble message={{ id: 'a1', role: 'assistant', content: '', questionnaires: [answered], streaming: true }} />,
    );

    expect(screen.getByTestId('questionnaire-card')).toBeInTheDocument();
  });

  it('counts the card as something the turn produced, so no empty line follows it', () => {
    render(<MessageBubble message={{ id: 'a1', role: 'assistant', content: '', questionnaires: [questionnaire] }} />);

    expect(screen.queryByTestId('message-bubble-empty')).toBeNull();
  });
});

describe('MessageBubble — a step that did not finish (inner#1620)', () => {
  const searchFailed = {
    step: { key: 'chat.tool.step.webSearch', params: { query: 'poster' } },
    reason: 'chat.tool.failure.busy',
    count: 1,
  };

  it('draws its line between the prose before and after it, and none under the reply', () => {
    render(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: 'Let me look.Carrying on.',
          body: `Let me look.\n\n${failurePlaceholder(0)}\n\nCarrying on.`,
          stepLines: [searchFailed],
        }}
      />,
    );

    const content = screen.getByTestId('message-bubble-content');
    const line = screen.getByTestId('message-bubble-tool-failed');
    expect(content).toContainElement(line);
    expect(line).toHaveTextContent('poster');
    const blocks = [...screen.getByTestId('markdown-body').children].map((el) => el.textContent ?? '');
    expect(blocks[0]).toBe('Let me look.');
    expect(blocks[1]).toContain('poster');
    expect(blocks[2]).toBe('Carrying on.');
    expect(screen.getAllByTestId('message-bubble-tool-failed')).toHaveLength(1);
  });

  it('draws its line when the reply has no prose at all', () => {
    render(
      <MessageBubble
        message={{ id: 'a1', role: 'assistant', content: '', body: failurePlaceholder(0), stepLines: [searchFailed] }}
      />,
    );

    expect(screen.getByTestId('message-bubble-tool-failed')).toBeInTheDocument();
  });

  it('says how many times when the same line came twice in a row', () => {
    render(
      <MessageBubble
        message={{ id: 'a1', role: 'assistant', content: '', body: failurePlaceholder(0), stepLines: [{ ...searchFailed, count: 2 }] }}
      />,
    );

    expect(screen.getByTestId('message-bubble-tool-failed')).toHaveTextContent('×2');
  });

  it('keeps a footnote whose definition comes after the line pointing at it', () => {
    render(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: '',
          body: `A claim[^1].\n\n${failurePlaceholder(0)}\n\n[^1]: The note.`,
          stepLines: [searchFailed],
        }}
      />,
    );

    expect(document.querySelector('section[data-footnotes]')).toHaveTextContent('The note.');
  });

  it('keeps the line while the prose before it still has a marker open', () => {
    render(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: 'Use the `--force flag',
          body: `Use the \`--force flag\n\n${failurePlaceholder(0)}`,
          stepLines: [searchFailed],
          streaming: true,
        }}
      />,
    );

    expect(screen.getByTestId('message-bubble-tool-failed')).toBeInTheDocument();
    expect(screen.getByTestId('markdown-body').textContent).not.toContain('failure:0');
  });

  it('lets a long query in the line wrap', () => {
    const long = `https://example.com/${'a'.repeat(120)}`;
    render(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: '',
          body: failurePlaceholder(0),
          stepLines: [{ ...searchFailed, step: { key: 'chat.tool.step.webSearch', params: { query: long } } }],
        }}
      />,
    );

    expect(screen.getByTestId('message-bubble-tool-failed').querySelector('span:last-child')).toHaveClass('min-w-0', 'break-words');
  });
});

describe('a reply the same turn goes on after', () => {
  it('offers no copy of its own', () => {
    setup({ id: 'a1', role: 'assistant', content: 'Two things first.', continued: true });
    expect(screen.queryByTestId('turn-copy')).toBeNull();
  });
});
