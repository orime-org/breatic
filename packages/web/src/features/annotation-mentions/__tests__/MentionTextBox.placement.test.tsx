// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2342: an annotation write box takes its lines below where they start, so its `@` list opens above the `@`,
 * its left edge on the `@` (user 2026-12-08). A box in a panel by the window edge slides the list back on screen; a box
 * on the canvas keeps it on its `@`, as every canvas overlay follows its node.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import { MentionTextBox } from '@web/features/annotation-mentions/MentionTextBox';
import { MentionRosterProvider } from '@web/features/annotation-mentions/mention-names';
import { DocumentCommentWriteBox } from '@web/spaces/document/DocumentCommentWriteBox';
import { mentionBoxEditor } from '@web/test-utils/mention-box';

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

const MEMBERS = [{ id: '22222222-2222-4222-8222-222222222222', name: 'Bo', avatarUrl: null }];

afterEach(() => {
  cleanup();
  placements.length = 0;
  middleware.length = 0;
});

/**
 * Types @ in the box with the given test id.
 * @param testId - The box.
 */
function typeAt(testId: string): void {
  const editor = mentionBoxEditor(screen.getByTestId(testId));
  act(() => {
    editor.commands.focus();
    editor.view.dispatch(editor.state.tr.insertText('@'));
  });
}

describe('where the @ list of an annotation write box opens', () => {
  it('opens above the @, its left edge on the @, staying on its @ in a box on the canvas', async () => {
    render(<MentionRosterProvider members={MEMBERS}><MentionTextBox value='' onChange={vi.fn()} onSubmit={vi.fn()} placeholder='Write' testId='box' /></MentionRosterProvider>);
    typeAt('box');
    await vi.waitFor(() => expect(placements).toContain('top-start'));
    expect(placements.every((p) => p === 'top-start')).toBe(true);
    expect(middleware).not.toContain('shift');
  });

  it('slides the list back on screen in a comment box by the window edge', async () => {
    render(
      <MentionRosterProvider members={MEMBERS}>
        <DocumentCommentWriteBox name='reply' value='' placeholder='Reply' onChange={vi.fn()} onSave={vi.fn()} onCancel={vi.fn()} />
      </MentionRosterProvider>,
    );
    typeAt('doc-comment-reply-input');
    await vi.waitFor(() => expect(placements).toContain('top-start'));
    expect(placements.every((p) => p === 'top-start')).toBe(true);
    expect(middleware).toContain('shift');
  });
});
