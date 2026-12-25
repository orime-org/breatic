// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * 一条消息在面板眼里长什么样。
 *
 * 这里只钉一件事：一个工具调用到底走完了没有。SDK 在本地中止一轮时**不会**把
 * 已经发出去的工具调用推到任何终态 —— 它就停在 `input-available`，跟一个正在
 * 跑的工具一模一样。服务端在落库之前专门把这种归一成 error（`main-agent.ts` 那
 * 段「一条已经存下来的记录里不许有任何东西还说自己在跑」），而实时那一侧此前
 * 没有对应的动作：按下停止之后那张卡片会一直转圈，直到刷新页面从库里读回来。
 */
import { describe, it, expect } from 'vitest';
import type { UIMessage } from 'ai';
import { ATTACHMENT_DATA_PART, TURNED_AWAY } from '@breatic/shared';
import { toChatMessage } from '@web/pages/project/chat/to-chat-message';

/**
 * 一条带着一个工具调用的回复。
 * @param state - 那个工具停在哪个状态。
 * @returns 这条消息。
 */
function replyWithTool(state: string): UIMessage {
  return {
    id: 'm1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-web_search',
        toolCallId: 'call-1',
        state,
        input: { url: 'https://example.com' },
      },
    ],
  } as unknown as UIMessage;
}

describe('一个工具调用走到哪了', () => {
  it('这一轮还在跑，工具没答复就是还在跑', () => {
    const view = toChatMessage(replyWithTool('input-available'), { streaming: true });

    expect(view.toolCalls?.[0]?.status).toBe('pending');
  });

  it('这一轮已经不跑了，工具却没答复，那它就是没跑完', () => {
    // 用户按了停止，或者心跳判死。SDK 不回收已经发出的调用，所以这里读到的
    // 还是 `input-available` —— 但没有任何东西会再让它变了。
    const view = toChatMessage(replyWithTool('input-available'), { streaming: false });

    expect(view.toolCalls?.[0]?.status).toBe('error');
  });

  it('工具自己报了错，跟这一轮跑没跑完无关', () => {
    // 这一支跟「没跑完」是两回事：工具跑了、答复回来了、内容是一个失败。卡片
    // 上要显示它自己的错，不是「被这一轮的结束扫掉的」。
    const failed = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-1',
          state: 'output-error',
          input: {},
          errorText: 'chat.tool.failure.busy',
          failureKind: 'tool_failed',
        },
      ],
    } as unknown as UIMessage;

    for (const streaming of [true, false]) {
      const view = toChatMessage(failed, { streaming });
      expect(view.toolCalls?.[0]?.status).toBe('error');
      // 带过来的是要翻译的键，不是原因本身——原因只给模型。
      expect(view.stepLines?.[0]).toMatchObject({ reason: 'chat.tool.failure.busy' });
      expect(view.toolCalls?.[0]?.failureKind).toBe('tool_failed');
    }
  });

  it('流式期间那句 SDK 的默认错误，不当成我们的文案键', () => {
    // 真机上逮到的：一轮正在跑的时候，前端的 part 是 SDK 客户端自己拼的，
    // errorText 是它写死的一句英文（"An error occurred."）。当时我照单收下，
    // 界面上就直接显示了那句英文——不过 i18n，而界面文字跟着界面语言走。
    // 判据是这句话本身：`isUserLine` 拿它去对那张行文案表，对不上就不是
    // 我们给的，跟这一格带不带 failureKind 无关。
    const streaming = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-1',
          state: 'output-error',
          input: {},
          errorText: 'An error occurred.',
        },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(streaming, { streaming: true });

    expect(view.toolCalls?.[0]?.status).toBe('error');
    expect(view.stepLines?.[0]).toMatchObject({ reason: 'chat.tool.failure.ourFault' });
    expect(view.toolCalls?.[0]?.failureKind).toBeUndefined();
  });

  it('撞上输出上限的一轮标成 truncated，不标成停止也不标成失败', () => {
    const cutOff = {
      id: 'm1',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Half a sen' },
        { type: 'data-truncated', data: {} },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(cutOff, { streaming: false });

    expect(view.truncated).toBe(true);
    expect(view.interrupted).toBeUndefined();
    expect(view.failed).toBeUndefined();
  });

  it('这一轮被用户停掉时，还在跑的调用算「用户停止」不算失败', () => {
    // 停止之后 part 停在 input-available，SDK 客户端不会把它推到任何终态。
    // 这条消息带着 data-interrupted，那就是「谁停的」这个问题的答案。
    const stopped = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-1',
          state: 'input-available',
          input: {},
        },
        { type: 'data-interrupted', data: {} },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(stopped, { streaming: false });

    expect(view.toolCalls?.[0]?.status).toBe('error');
    expect(view.toolCalls?.[0]?.failureKind).toBe('user_aborted');
  });

  it('用户拒了这次调用，同样是终态', () => {
    const denied = {
      id: 'm1',
      role: 'assistant',
      parts: [
        { type: 'tool-web_search', toolCallId: 'call-1', state: 'output-denied', input: {} },
      ],
    } as unknown as UIMessage;

    expect(toChatMessage(denied, { streaming: true }).toolCalls?.[0]?.status).toBe('error');
  });

  it('答复回来了就是成功，跟这一轮跑没跑完无关', () => {
    const done = {
      ...replyWithTool('output-available'),
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-1',
          state: 'output-available',
          input: {},
          output: '拿到了',
        },
      ],
    } as unknown as UIMessage;

    expect(toChatMessage(done, { streaming: false }).toolCalls?.[0]?.status).toBe('success');
  });
});

describe('直播中的失败文案', () => {
  it('流上带的是我们那张表里的键时就用它', () => {
    // 直播的 part 上没有 `failureKind` —— 那是回放才有的字段。键本身能自证：
    // 它要么在我们那张表里，要么不是我们发的。
    const message: UIMessage = {
      id: 'm-live',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-live',
          state: 'output-error',
          input: { url: 'https://example.com' },
          errorText: 'chat.tool.failure.busy',
        },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(message, { streaming: false });

    expect(view.stepLines?.[0]).toMatchObject({ reason: 'chat.tool.failure.busy' });
  });

  it('表以外的字符串一概不当文案用', () => {
    // SDK 自己那句写死的英文就是从这个字段来的。
    const message: UIMessage = {
      id: 'm-sdk',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-sdk',
          state: 'output-error',
          input: {},
          errorText: 'An error occurred.',
        },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(message, { streaming: false });

    expect(view.stepLines?.[0]).toMatchObject({ reason: 'chat.tool.failure.ourFault' });
  });
});

describe('工具真失败之后这一轮才被停掉', () => {
  it('已经失败的调用不因为这一轮被停而改判成用户停止', () => {
    // 顺序是：工具自己失败了（部件停在 output-error），模型接着往下走，
    // 用户这时按停止。前端就地给这条回复盖上「被停止」的标记，而那条标记
    // 说的是这一轮，不是这次调用。
    const message: UIMessage = {
      id: 'm-both',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-failed',
          state: 'output-error',
          input: { url: 'https://example.com' },
          errorText: 'chat.tool.failure.busy',
        },
        { type: 'data-interrupted', data: {} },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(message, { streaming: false });

    expect(view.toolCalls?.[0]?.failureKind).not.toBe('user_aborted');
    expect(view.stepLines?.[0]).toMatchObject({ reason: 'chat.tool.failure.busy' });
  });

  it('还没跑完的调用在这一轮被停时算用户停止', () => {
    const message: UIMessage = {
      id: 'm-running',
      role: 'assistant',
      parts: [
        {
          type: 'tool-web_search',
          toolCallId: 'call-running',
          state: 'input-available',
          input: { url: 'https://example.com' },
        },
        { type: 'data-interrupted', data: {} },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(message, { streaming: false });

    expect(view.toolCalls?.[0]?.failureKind).toBe('user_aborted');
  });
});

describe('what a message carried', () => {
  it('reads the attached items off the message, in order', () => {
    const image = {
      id: 'a1',
      type: 'image',
      name: 'cover.png',
      data_snapshot: { url: 'https://cdn.example/cover.png' },
    };
    const note = { id: 'n1', type: 'text', name: 'Brief', data_snapshot: { text: 'hi' } };

    const message = toChatMessage({
      id: 'm1',
      role: 'user',
      parts: [
        { type: ATTACHMENT_DATA_PART, data: image },
        { type: ATTACHMENT_DATA_PART, data: note },
        { type: 'text', text: 'look' },
      ],
    } as UIMessage);

    expect(message.attachments).toEqual([image, note]);
    expect(message.content).toBe('look');
  });

  it('carries none when nothing was attached', () => {
    const message = toChatMessage({
      id: 'm1',
      role: 'user',
      parts: [{ type: 'text', text: 'look' }],
    } as UIMessage);

    expect(message.attachments).toBeUndefined();
  });
});

describe('a call turned away to steer the model', () => {
  it('is read off the wire as turned away, with no line to show', () => {
    // Live, the one error field says so; there is no failureKind on a live
    // part.
    const message: UIMessage = {
      id: 'm-live',
      role: 'assistant',
      parts: [
        {
          type: 'tool-ask_user',
          toolCallId: 'call-2',
          state: 'output-error',
          input: { question: 'How long?' },
          errorText: TURNED_AWAY,
        },
      ],
    } as unknown as UIMessage;

    const view = toChatMessage(message, { streaming: false });

    expect(view.toolCalls?.[0]?.failureKind).toBe('turned_away');
    expect(view.stepLines).toBeUndefined();
  });
});

describe('a stored reply with DSML markup in its text', () => {
  it('shows the prose without the markup', () => {
    const stored = {
      id: 'm1',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: 'Here is the plan.\n\n<｜DSML｜tool_calls>\n<｜DSML｜invoke name="propose_canvas_action">\n',
        },
        { type: 'text', text: 'Add the <｜DSML｜parameter name="groupName">` line.' },
      ],
    } as unknown as UIMessage;

    expect(toChatMessage(stored, { streaming: false }).content).toBe('Here is the plan.\n\nAdd the ` line.');
  });
});

describe('a turn that ended too long to finish (inner#1567)', () => {
  it('reads the reason off the failed mark, and leaves an ordinary failure without one', () => {
    const tooLong = toChatMessage({ id: 'm', role: 'assistant', parts: [{ type: 'data-failed', data: { reason: 'too_long' } }] });
    const failed = toChatMessage({ id: 'n', role: 'assistant', parts: [{ type: 'data-failed', data: {} }] });

    expect(tooLong).toMatchObject({ failed: true, failedReason: 'too_long' });
    expect(failed.failed).toBe(true);
    expect(failed.failedReason).toBeUndefined();
  });
});

describe('a turn that failed on the payer\'s own key (inner#1953)', () => {
  it('reads the reason, the upstream and why the key was refused off the failed mark', () => {
    const refused = toChatMessage({
      id: 'm',
      role: 'assistant',
      parts: [{ type: 'data-failed', data: { reason: 'account_key_failed', upstream: 'openrouter', keyReason: 'no_balance' } }],
    });
    const gone = toChatMessage({ id: 'n', role: 'assistant', parts: [{ type: 'data-failed', data: { reason: 'account_key_missing' } }] });
    const plain = toChatMessage({ id: 'o', role: 'assistant', parts: [{ type: 'data-failed', data: {} }] });

    expect(refused).toMatchObject({ failed: true, callFailure: { reason: 'account_key_failed', upstream: 'openrouter', keyReason: 'no_balance' } });
    expect(gone.callFailure).toEqual({ reason: 'account_key_missing' });
    expect(plain.callFailure).toBeUndefined();
  });
});
