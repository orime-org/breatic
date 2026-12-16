// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An annotation attachment in a sent message opens its annotation (inner#2413 design 3.6): a click asks the Project
 * page to open `{ spaceId, target }` the way a bell notice does (`annotation-open.ts`, `use-annotation-open-routing.ts`),
 * either straight through `useAnnotationOpenStore` or through the navigation state the routing hook reads. Every
 * other attachment stays as it was: clicking it opens nothing.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import type { ChatAttachedChip } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { readAnnotationOpen, useAnnotationOpenStore, type AnnotationOpenRequest } from '@web/features/annotation-mentions/annotation-open';
import { AttachmentChip } from '@web/pages/project/chat/AttachmentChip';

const SPACE = '33333333-3333-4333-8333-333333333333';

/** Where the page is, as the routing hook would read it. */
let seenState: unknown = null;

/**
 * Records the navigation state on every render.
 * @returns Nothing drawn.
 */
function StateProbe(): null {
  seenState = useLocation().state;
  return null;
}

/**
 * Draw one chip as a sent message draws it: no remove button.
 * @param chip - The attachment.
 */
function sent(chip: ChatAttachedChip): void {
  render(
    <MemoryRouter initialEntries={['/project/p1']}>
      <TooltipProvider>
        <Routes>
          <Route path='/project/:projectId' element={<><AttachmentChip id={chip.id} type={chip.type} name={chip.name} chip={chip} testId='card' /><StateProbe /></>} />
        </Routes>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

/**
 * The open request the click left, wherever it left it.
 * @returns The request, or null.
 */
function requested(): AnnotationOpenRequest | null {
  return useAnnotationOpenStore.getState().pending ?? readAnnotationOpen(seenState);
}

afterEach(() => {
  cleanup();
  useAnnotationOpenStore.setState({ pending: null });
  seenState = null;
});

describe('AttachmentChip — an annotation in a sent message', () => {
  for (const target of [
    { surface: 'canvas-sticky', nodeId: 'n1' },
    { surface: 'canvas-media', nodeId: 'n2', threadId: 't-media' },
    { surface: 'document', threadId: 't-doc' },
  ] as const) {
    it(`asks to open the ${target.surface} annotation it carries`, () => {
      const chip = {
        id: 'annotation-1',
        type: 'annotation',
        name: 'make it warmer',
        data_snapshot: { spaceId: SPACE, spaceName: 'Board', target, assigned: true, comments: [] },
      } as unknown as ChatAttachedChip;
      sent(chip);
      fireEvent.click(screen.getByText('make it warmer'));
      expect(requested()).toEqual({ spaceId: SPACE, target });
    });
  }

  it('opens nothing for any other attachment', () => {
    const chip: ChatAttachedChip = { id: 'f', type: 'image', name: 'a.png', data_snapshot: { url: 'https://a/i.png' } };
    sent(chip);
    fireEvent.click(screen.getByText('a.png'));
    expect(requested()).toBeNull();
  });
});
