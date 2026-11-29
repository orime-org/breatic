// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 canvas design §4 erase row and inner#2048 execution design §12.6 payer-key price row: before tracking runs,
 * the tracking estimate stands beside "Track selection" ("Est. {credits}"); once a tracking finished, the same place
 * shows what it used ("Used {credits}"). When the quote says the model step runs on the payer's key (`ownKey`), the
 * estimate is a `CreditLine`: key icon, key name, plus, credits star, the container credits, and on hover the Processing
 * sentence (`canvas.generatePanel.uses{Own,Studio}KeyProcessing`).
 *
 * `analysisCreditDetail` and `analysisCreditAlso` are the prop names this test chose for the key sentence and the
 * container credits beside the key name; `video-tracking-cost` is the test id it chose for that line.
 */

import * as React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { VideoToolControls } from '../video/VideoToolControls';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const draft: VideoToolDraftById['video.erase'] = {
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [],
  presentationRef: { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } },
  params: { range: { start: 0, end: 125 }, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 }, points: [] }, trackingPrompt: '' },
};
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };
const base = { toolId: 'video.erase' as const, draft, analyses: [], grid, presentedTime: 0, disabled: false, onAnalyse: vi.fn(), analysing: false, onChange: vi.fn() };

/**
 * The cost element, checked to sit outside the Track selection button in the same row.
 * @param cost - The cost element.
 * @returns It.
 */
function besideTrack(cost: HTMLElement): HTMLElement {
  const track = screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.trackObject')) });
  expect(track.contains(cost)).toBe(false);
  expect(cost.closest('button')).toBeNull();
  expect(track.parentElement?.contains(cost) === true || cost.parentElement?.contains(track) === true).toBe(true);
  return cost;
}

/**
 * A line's children in DOM order: an icon by its `data-icon`, anything else by its text.
 * @param line - The line.
 * @returns The sequence.
 */
function sequence(line: HTMLElement): string[] {
  return [...line.childNodes].flatMap((node) => {
    if (node instanceof Element && node.hasAttribute('data-icon')) return [`icon:${node.getAttribute('data-icon')}`];
    const text = node.textContent ?? '';
    return text === '' ? [] : [text];
  });
}

describe('erase tracking cost beside Track selection (canvas design §4 erase)', () => {
  it('shows the tracking estimate beside the button before tracking runs', () => {
    render(<VideoToolControls {...base} analysisCreditText='8' />);
    const cost = screen.getByText(t('canvas.miniTool.videoUI.trackingEstimate', { credits: '8' }));
    besideTrack(cost);
    // Visual adversary round 1 item 10: the estimate carries the credits star the panel footer shows.
    expect(cost.querySelector('[data-icon="credits"]')).not.toBeNull();
  });

  it('shows what the finished tracking actually used in the same place, instead of the estimate', () => {
    render(<VideoToolControls {...base} analysisCreditText='8' analysisActualCreditText='6' />);
    besideTrack(screen.getByText(t('canvas.miniTool.videoUI.trackingActual', { credits: '6' })));
    expect(screen.queryByText(t('canvas.miniTool.videoUI.trackingEstimate', { credits: '8' }))).toBeNull();
  });
});

describe('the tracking estimate on the payer\'s key (execution design §12.6)', () => {
  it.each([
    ['ownKeyLabel', 'usesOwnKeyProcessing'],
    ['studioKeyLabel', 'usesStudioKeyProcessing'],
  ] as const)('reads key icon, %s, plus, credits star, the container credits, with the %s sentence on hover', async (label, sentence) => {
    const user = userEvent.setup();
    const credits = formatCreditAmount(2.5);
    render(<TooltipProvider><VideoToolControls {...base} analysisCreditText={t(`canvas.generatePanel.${label}`)}
      analysisCreditDetail={t(`canvas.generatePanel.${sentence}`)} analysisCreditAlso={credits} /></TooltipProvider>);
    const line = besideTrack(screen.getByTestId('video-tracking-cost'));
    expect(sequence(line)).toEqual(['icon:key', t(`canvas.generatePanel.${label}`), '+', 'icon:credits', credits]);
    // The plain estimate copy is not used while the quote names a key.
    expect(screen.queryByText(t('canvas.miniTool.videoUI.trackingEstimate', { credits: t(`canvas.generatePanel.${label}`) }))).toBeNull();
    await user.hover(line);
    const shown = await screen.findAllByText(t(`canvas.generatePanel.${sentence}`));
    expect(shown.length).toBeGreaterThan(0);
    expect(t(`canvas.generatePanel.${sentence}`)).not.toBe(`canvas.generatePanel.${sentence}`);
  });
});
