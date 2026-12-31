// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a program does, as the frames a reply is made of (inner#2487). */

import { LOCAL_ASK_DATA_PART, type LocalRunEvent } from '@breatic/shared';
import type { UIMessageChunk } from 'ai';

import { localStepName } from '@web/pages/project/chat/local-steps';

/** What a program does that a reply shows by itself; its calls, asks for answers and ending are the run's to act on. */
export type ShownEvent = Extract<LocalRunEvent, { kind: 'text' | 'thinking' | 'tool' | 'tool_end' | 'ask' }>;

/** The text or thinking being written. */
interface OpenBlock {
  kind: 'text' | 'thinking';
  block: string;
  /** Its id in the reply. */
  id: string;
}

/** Makes one reply's frames. */
export interface RunFrames {
  /**
   * What the program did.
   * @param event - It.
   * @returns Its frames.
   */
  of(event: ShownEvent): UIMessageChunk[];
  /**
   * End the text or thinking being written, before anything else is shown and when the run ends.
   * @returns The frame, if one was open.
   */
  close(): UIMessageChunk[];
}

/**
 * Make one reply's frames.
 *
 * A program may come back to a piece of text after using a tool; in the reply
 * that is a new piece, since what lies between the two is shown between them.
 * @returns The maker.
 */
export function createRunFrames(): RunFrames {
  let open: OpenBlock | null = null;
  let made = 0;
  const steps = new Set<string>();

  /**
   * End the piece being written.
   * @returns Its last frame, if one was open.
   */
  const close = (): UIMessageChunk[] => {
    if (open === null) return [];
    const { kind, id } = open;
    open = null;
    return [{ type: kind === 'text' ? 'text-end' : 'reasoning-end', id }];
  };
  /**
   * More of a piece of text or thinking.
   * @param event - It.
   * @returns Its frames.
   */
  const write = (event: Extract<ShownEvent, { kind: 'text' | 'thinking' }>): UIMessageChunk[] => {
    const { kind, block, text } = event;
    const said = kind === 'text' ? 'text' : 'reasoning';
    if (open?.kind === kind && open.block === block) return [{ type: `${said}-delta`, id: open.id, delta: text }];
    const ended = close();
    made += 1;
    open = { kind, block, id: String(made) };
    return [...ended, { type: `${said}-start`, id: open.id }, { type: `${said}-delta`, id: open.id, delta: text }];
  };

  return {
    close,
    of: (event) => {
      switch (event.kind) {
        case 'text':
        case 'thinking':
          return write(event);
        case 'tool':
          steps.add(event.id);
          return [...close(), { type: 'tool-input-available', toolCallId: event.id, toolName: localStepName(event.tool), input: { detail: event.detail } }];
        case 'tool_end':
          // The end of a step that was never shown has nothing to end.
          if (!steps.delete(event.id)) return [];
          return [event.failed
            ? { type: 'tool-output-error', toolCallId: event.id, errorText: event.output }
            : { type: 'tool-output-available', toolCallId: event.id, output: event.output }];
        case 'ask':
          return [...close(), { type: LOCAL_ASK_DATA_PART, id: event.id, data: { title: event.title, options: event.options } }];
      }
    },
  };
}
