// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { render, screen } from '@testing-library/react';
import { t } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { AnnotationSendEntry } from '@web/features/annotation-send/AnnotationSendEntries';
import type { QueuedAnnotation } from '@web/stores/annotation-send-queue';
import { ownDirection } from '@web/test-utils/own-direction';

const SENDING = {
  id: 'q1', group: 'g', text: 'crop tighter', status: 'sending', write: {},
} as unknown as QueuedAnnotation;

describe('AnnotationSendEntry looks (inner#2291 visual review)', () => {
  it('puts the status after the author on the line under the words when a byline is given', () => {
    render(<AnnotationSendEntry entry={SENDING} byline='Ada' />);
    const words = screen.getByText('crop tighter');
    const status = screen.getByText(t('annotationSend.sending'));
    expect(words.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status.parentElement!.textContent).toContain('Ada');
  });

  it('reads each line in the direction of its own words (inner#2466)', () => {
    const lines = ['راجع الإضاءة', 'and the sound'];
    const { container } = render(<AnnotationSendEntry entry={{ ...SENDING, text: lines.join('\n') }} />);
    for (const line of lines) expect(ownDirection(container, line)).toEqual({ dir: 'auto', from: line });
  });

  it('keeps the status in the header row without a byline', () => {
    render(<AnnotationSendEntry entry={SENDING} lead={() => <span>Ada</span>} />);
    const words = screen.getByText('crop tighter');
    const status = screen.getByText(t('annotationSend.sending'));
    expect(status.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws the sending status in the surface colour it is given, and a failure in the error colour', () => {
    const { rerender } = render(<AnnotationSendEntry entry={SENDING} statusClassName='text-note-foreground-muted' />);
    expect(screen.getByText(t('annotationSend.sending')).className).toMatch(/\btext-note-foreground-muted\b/);
    rerender(<AnnotationSendEntry entry={{ ...SENDING, status: 'failed' }} statusClassName='text-note-foreground-muted' />);
    expect(screen.getByText(t('annotationSend.failed')).className).toMatch(/\btext-status-error-foreground\b/);
  });
});
