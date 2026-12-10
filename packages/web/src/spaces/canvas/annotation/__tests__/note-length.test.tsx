// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How much a person may write on one note (user 2026-09-16: 300 characters).
 *
 * A note is a landmark on the board, and the thing that decides how big it
 * gets is what somebody types into it. `caps.ts` already bounds how tall each
 * part may draw; this bounds what goes in, so the two agree instead of one
 * silently scrolling what the other never should have accepted.
 *
 * The box refuses the 301st character as it is typed or pasted. What is
 * asserted here is that the two boxes that open on demand refuse it — the
 * third, the reply box, needs a whole canvas around it and is asserted in
 * `AnnotationSticky.test.tsx`.
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AnnotationComposer } from '@web/spaces/canvas/annotation/AnnotationComposer';
import { AnnotationEntry } from '@web/spaces/canvas/annotation/AnnotationEntry';
import { NOTE_MAX_CHARS } from '@web/spaces/canvas/annotation/caps';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

/**
 * Fill a box to the cap, then type one more character and paste one more in a
 * single go; the box keeps exactly what it held.
 * @param box - The box's editable element.
 */
async function refusesThe301st(box: HTMLElement): Promise<void> {
  const full = 'a'.repeat(NOTE_MAX_CHARS);
  fillMentionBox(box, full);
  expect(mentionBoxText(box)).toBe(full);
  await userEvent.type(box, 'b');
  expect(mentionBoxText(box)).toBe(full);
  fillMentionBox(box, `${full}b`);
  expect(mentionBoxText(box)).toBe(full);
}

describe('what a note will hold', () => {
  it('is 300 characters, the number that was chosen', () => {
    expect(NOTE_MAX_CHARS).toBe(300);
  });

  it('refuses the 301st character in the box a note is placed with', async () => {
    render(<AnnotationComposer onCommit={vi.fn()} onClose={vi.fn()} />);
    await refusesThe301st(screen.getByTestId('annotation-composer-input'));
  });

  it('refuses it in the box a note is rewritten in', async () => {
    render(
      <AnnotationEntry
        content='a cooler grade'
        createdAt={1_757_000_000_000}
        authorName='Zhou'
        rights={{ canEdit: true, canDelete: true }}
        editing='a cooler grade'
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDraft={vi.fn()}
        testId='entry'
      />,
    );
    await refusesThe301st(screen.getByTestId('entry-input'));
  });
});
