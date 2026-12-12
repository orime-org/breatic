// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The word-by-word comparison a proposal card shows: the marks hug the words
 * that changed, and the spaces around them stay plain text.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { WordDiff } from '@web/pages/project/chat/WordDiff';

afterEach(cleanup);

describe('WordDiff', () => {
  it('marks only the words added, leaving the spaces around them outside the mark', () => {
    const { container } = render(<WordDiff before='A cat on a roof.' after='A cat on a tiled roof at dusk.' testIdPrefix='d' />);
    expect(screen.getAllByTestId('d-added').map((mark) => mark.textContent)).toEqual(['tiled', 'at dusk']);
    expect(container.textContent).toBe('A cat on a tiled roof at dusk.');
  });

  it('marks only the words removed, leaving the spaces around them outside the mark', () => {
    const { container } = render(<WordDiff before='A big cat sat.' after='A cat sat.' testIdPrefix='d' />);
    expect(screen.getAllByTestId('d-removed').map((mark) => mark.textContent)).toEqual(['big']);
    expect(container.textContent).toBe('A big cat sat.');
  });
});
