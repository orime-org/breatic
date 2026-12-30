// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { setLocale } from '@breatic/shared';
import { DirectionRegion } from '@web/components/DirectionRegion';
import { CollaboratorNamesProvider } from '@web/features/collab-editor/collaborator-names-context';
import { NodeOccupantsContext } from '@web/spaces/canvas/nodes/_shared/node-occupants-context';
import { directionAt } from '@web/test-utils/right-to-left';
import { ContentNodeFrame } from '@web/spaces/canvas/nodes/_shared/ContentNodeFrame';
import { NodeScaleContext } from '@web/spaces/canvas/nodes/_shared/node-scale';

describe('ContentNodeFrame', () => {
  // #1449: the frame renders the name header (not the modality body), so it must
  // thread `selected` down to NodeHeader for the active-name colour to work.
  // Selected → the name uses the strong foreground; unselected → muted.
  it('selected: threads selection to the header (strong foreground name)', () => {
    render(
      <ContentNodeFrame modality='image' name='Hero' selected>
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-header')).toHaveClass('text-foreground');
  });

  it('unselected: the name dims to the muted foreground', () => {
    render(
      <ContentNodeFrame modality='image' name='Hero'>
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-header')).toHaveClass(
      'text-muted-foreground',
    );
  });

  // A picture fills the card and words run across it, so a lock drawn on the card was covered (inner#1858).
  it('marks a locked node on its name line, never on the card', () => {
    render(
      <ContentNodeFrame modality='image' name='Hero' locked testId='card'>
        <div />
      </ContentNodeFrame>,
    );
    const lock = screen.getByTestId('node-lock-indicator');
    expect(screen.getByTestId('node-label-line')).toContainElement(lock);
    expect(screen.getByTestId('card')).not.toContainElement(lock);
  });

  // #1616: image/video nodes show their pixel resolution at the card's end corner, on the name's line. The line is as
  // wide as the card at every zoom, so the size keeps to that corner; one that does not fit beside the name wraps
  // to a second line, which is clipped away, so the two are never drawn over each other (inner#2467).
  it.each([[1, '100%'], [2, '50%'], [0.5, '200%']])('puts the size at the end of a line as wide as the card, at counter-scale %s', (scale, width) => {
    render(
      <NodeScaleContext.Provider value={scale}>
        <ContentNodeFrame modality='image' name='Hero' resolution={{ width: 1920, height: 1080 }}>
          <div />
        </ContentNodeFrame>
      </NodeScaleContext.Provider>,
    );
    const badge = screen.getByTestId('node-resolution-badge');
    expect(badge).toHaveTextContent('1920×1080');
    const anchor = screen.getByTestId('node-header-anchor');
    expect(anchor).toHaveClass('absolute', 'bottom-full', 'inset-s-0', 'origin-bottom-left');
    expect(anchor.style.width).toBe(width);
    const line = screen.getByTestId('node-label-line');
    expect(anchor).toContainElement(line);
    expect(line).toContainElement(screen.getByTestId('node-header'));
    expect(line).toContainElement(badge);
    expect(line).toHaveClass('flex-wrap', 'overflow-y-clip', 'h-4');
  });

  it('keeps a badge with the name when the size wraps away', () => {
    render(
      <ContentNodeFrame modality='video' name='Hero' resolution={{ width: 1920, height: 1080 }} headerBadge={<span data-testid='days'>3 days left</span>}>
        <div />
      </ContentNodeFrame>,
    );
    const [named, size] = [...screen.getByTestId('node-label-line').children];
    const [name, days] = [...named!.children];
    expect(name).toContainElement(screen.getByTestId('node-header'));
    expect(days).toContainElement(screen.getByTestId('days'));
    expect(size).toContainElement(screen.getByTestId('node-resolution-badge'));
  });

  it('takes no press between the name and the size, which belongs to the canvas', () => {
    render(
      <ContentNodeFrame modality='image' name='Hero' resolution={{ width: 1920, height: 1080 }}>
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-header-anchor')).toHaveClass('pointer-events-none');
    for (const label of ['node-header', 'node-resolution-badge']) expect(screen.getByTestId(label).parentElement).toHaveClass('pointer-events-auto');
  });

  it('no resolution: no badge is rendered (empty / unloaded state)', () => {
    render(
      <ContentNodeFrame modality='image' name='Hero'>
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.queryByTestId('node-resolution-badge')).toBeNull();
  });

  // The name and the badge are separately-anchored labels on one line, so
  // nothing reserves space between them: a long name's tail is drawn over the
  // digits unless the name is told to stop short. It is told by the frame,
  // which is what knows whether the badge is there at all.
  it('stops the name short of the badge when the badge is on that line', () => {
    render(
      <ContentNodeFrame
        modality='image'
        name='Hero'
        resolution={{ width: 1920, height: 1080 }}
      >
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-header')).toHaveClass('max-w-[12rem]');
  });

  it('gives the name the whole line when nothing else is on it', () => {
    render(
      <ContentNodeFrame modality='text' name='Hero'>
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-header')).toHaveClass('max-w-[16rem]');
  });

  it('resolution follows selection (strong foreground when selected)', () => {
    render(
      <ContentNodeFrame
        modality='image'
        name='Hero'
        selected
        resolution={{ width: 1920, height: 1080 }}
      >
        <div />
      </ContentNodeFrame>,
    );
    expect(screen.getByTestId('node-resolution-badge')).toHaveClass(
      'text-foreground',
    );
  });
});

// inner#2466: the canvas runs left to right in every language, so what stands above a card says itself which way it
// runs. Where each label lands is measured in `tests/smoke/interface-languages-layout.spec.ts`.
describe('ContentNodeFrame — the way the row above the card runs', () => {
  it.each([
    ['en', 'ltr', ['inset-e-0', 'origin-bottom-right']],
    ['ar', 'rtl', ['inset-s-0', 'origin-bottom-left']],
  ] as const)('%s', (language, direction, corner) => {
    setLocale(language);
    render(
      <DirectionRegion dir='ltr'>
        <ContentNodeFrame modality='image' name='Hero' resolution={{ width: 1920, height: 1080 }}><div /></ContentNodeFrame>
        <ContentNodeFrame modality='text' name='Notes' cornerAction={<span>open</span>}><div /></ContentNodeFrame>
      </DirectionRegion>,
    );
    for (const line of screen.getAllByTestId('node-label-line')) expect.soft(directionAt(line)).toBe(direction);
    // The line is as wide as the card, so it hangs from the canvas's own left corner in every language.
    for (const anchor of screen.getAllByTestId('node-header-anchor')) expect.soft(anchor).toHaveClass('inset-s-0', 'origin-bottom-left');
    expect.soft(screen.getByTestId('node-corner-anchor')).toHaveClass(...corner);
  });

  it.each([['en', 'ltr'], ['ar', 'rtl']] as const)('the tags of who holds the node run with the interface in %s', (language, direction) => {
    setLocale(language);
    render(
      <DirectionRegion dir='ltr'>
        <CollaboratorNamesProvider value={{ resolve: () => 'Alice', members: [] }}>
          <NodeOccupantsContext.Provider value={['u1']}>
            <ContentNodeFrame modality='image' name='Hero'><div /></ContentNodeFrame>
          </NodeOccupantsContext.Provider>
        </CollaboratorNamesProvider>
      </DirectionRegion>,
    );
    expect(directionAt(screen.getByTestId('node-occupant-tags'))).toBe(direction);
  });
});
