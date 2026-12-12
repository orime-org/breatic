// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prompt box's `@` list opens above the `@`, as the Agent composer's does: the prompt is written downwards from
 * where it starts, and a list below would cover the lines being written (inner#2342, user 2026-12-08).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';

import { makeReferenceSuggestion } from '@web/spaces/canvas/generate/reference-mention-suggestion';
import { ReferenceMention } from '@web/spaces/canvas/generate/reference-mention';

const placements = vi.hoisted(() => [] as string[]);
const middleware = vi.hoisted(() => [] as string[]);
vi.mock('@floating-ui/dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@floating-ui/dom')>();
  return {
    ...actual,
    computePosition: (ref: unknown, el: HTMLElement, opts: { placement: string; middleware?: Array<{ name: string }> }) => {
      placements.push(opts.placement);
      middleware.push(...(opts.middleware ?? []).map((m) => m.name));
      return actual.computePosition(ref as never, el, opts as never);
    },
  };
});

afterEach(() => {
  placements.length = 0;
  middleware.length = 0;
});

describe('where the prompt box opens its @ list', () => {
  it('opens it above the @, its left edge on the @, staying on its @ at the window edge', async () => {
    const suggestion = makeReferenceSuggestion({
      getPool: () => [{ refId: 'i->me', sourceNodeId: 'i', sourceNodeType: 'image', sourceNodeName: 'Pic', thumbnail: 'i.png' }],
      emptyLabel: 'none',
      getUsabilityContext: () => ({ referenceKinds: ['image'], takesPrompt: true }),
      isLocalUserInput: () => true,
    });
    const editor = new Editor({ element: document.createElement('div'), extensions: [Document, Paragraph, Text, ReferenceMention.configure({ suggestion })] });
    const handlers = suggestion.render!();
    const props = {
      editor,
      items: [],
      command: vi.fn(),
      clientRect: () => new DOMRect(0, 0, 10, 10),
      query: '',
      text: '@',
      range: { from: 0, to: 0 },
      decorationNode: null,
    };
    handlers.onStart!(props as never);
    await vi.waitFor(() => expect(placements).toContain('top-start'));
    expect(placements.every((p) => p === 'top-start')).toBe(true);
    expect(middleware).not.toContain('shift');
    handlers.onExit!(props as never);
    editor.destroy();
  });
});
