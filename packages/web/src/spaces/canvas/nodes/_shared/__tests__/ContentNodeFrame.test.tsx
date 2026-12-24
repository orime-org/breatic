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

  // #1616: image/video nodes show their pixel resolution in a badge mirroring
  // the name header. The badge is its OWN corner anchor pinned to the card's
  // top-RIGHT (origin-bottom-right), so it stays glued to the right corner at
  // every zoom — a full-width justify-between row drifted the badge off-corner
  // (mid-card above 100%, past the right edge below 100%).
  it('resolution present + idle: badge is a top-right corner anchor', () => {
    render(
      <ContentNodeFrame
        modality='image'
        name='Hero'
        resolution={{ width: 1920, height: 1080 }}
      >
        <div />
      </ContentNodeFrame>,
    );
    const badge = screen.getByTestId('node-resolution-badge');
    expect(badge).toHaveTextContent('1920×1080');
    const anchor = screen.getByTestId('node-resolution-anchor');
    expect(anchor).toContainElement(badge);
    expect(anchor).toHaveClass('bottom-full');
    expect(anchor).toHaveClass('inset-e-0');
    expect(anchor).toHaveClass('origin-bottom-right');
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

// inner#2466: the canvas runs left to right in every language, so the row above a card says itself which corner each
// end hangs from. Where it lands is measured in `tests/smoke/interface-languages-layout.spec.ts`.
describe('ContentNodeFrame — the corners the row above the card hangs from', () => {
  /** The class pairs that pin an anchor to a corner of the card and scale it from there, on a left-to-right canvas. */
  const LEFT = ['inset-s-0', 'origin-bottom-left'];
  const RIGHT = ['inset-e-0', 'origin-bottom-right'];

  it.each([
    ['en', LEFT, RIGHT],
    ['ar', RIGHT, LEFT],
  ] as const)('%s', (language, name, corner) => {
    setLocale(language);
    render(
      <DirectionRegion dir='ltr'>
        <ContentNodeFrame modality='image' name='Hero' resolution={{ width: 1920, height: 1080 }}><div /></ContentNodeFrame>
        <ContentNodeFrame modality='text' name='Notes' cornerAction={<span>open</span>}><div /></ContentNodeFrame>
      </DirectionRegion>,
    );
    for (const anchor of screen.getAllByTestId('node-header-anchor')) {
      expect.soft(anchor).toHaveClass(...name);
      for (const other of corner) expect.soft(anchor).not.toHaveClass(other);
    }
    for (const id of ['node-resolution-anchor', 'node-corner-anchor']) {
      expect.soft(screen.getByTestId(id)).toHaveClass(...corner);
      for (const other of name) expect.soft(screen.getByTestId(id)).not.toHaveClass(other);
    }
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
