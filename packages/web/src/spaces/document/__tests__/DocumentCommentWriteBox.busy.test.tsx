// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The write box while what it sent is being written (inner#2291): it holds still until collab answers, so one press
 * writes one comment.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentCommentWriteBox } from '@web/spaces/document/DocumentCommentWriteBox';

const onChange = vi.fn();
const onSave = vi.fn();
const onCancel = vi.fn();

/**
 * Show the box with words in it.
 * @param busy - Whether what it sent is being written.
 */
function show(busy: boolean): void {
  render(<DocumentCommentWriteBox name='draft' value='a thought' placeholder='' onChange={onChange} onSave={onSave} onCancel={onCancel} busy={busy} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DocumentCommentWriteBox while its words are being written', () => {
  it('shows Save loading, and a press on it sends nothing', () => {
    show(true);
    const save = screen.getByTestId('doc-comment-draft-save');
    expect(save).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('disables Cancel', () => {
    show(true);
    const cancel = screen.getByTestId('doc-comment-draft-cancel');
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('holds the text box still too', () => {
    show(true);
    const box = screen.getByTestId('doc-comment-draft-input');
    expect(box.closest('.opacity-60')).not.toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
