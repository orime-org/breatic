// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync person boxes on the node video (restore DD lip-sync web row "VideoToolNodeOverlay `people`,
 * `activePersonId`, `onPerson`, `cappedPersonIds` props and face box buttons", restored as is; execution design §9.1, §13.4 people
 * identification row;
 * canvas design line 98; demo lip-sync-controls.tsx FaceOverlay):
 * - each identified person's face box (the normalized box on the anchor frame) is drawn over the video at that place,
 *   labelled with its detection number (`canvas.miniTool.videoUI.personNumber`, "Person N");
 * - only the person bound to the active dialogue row is drawn in the selected style; every other box stays neutral;
 * - a person past the people limit is dimmed and `aria-disabled`, and a press still reaches the panel, which explains the
 *   limit with a toast (packages/web/AGENTS.md#disabled-controls); a press on any box reports that person.
 *
 * Restored from the `614229d2a6^` cases of `VideoToolNodeOverlay.test.tsx` that the inner#2048 restore left for part 3.
 */

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import { VideoToolNodeOverlay, personLabelPlacement } from '../video/VideoToolNodeOverlay';

const props = { region: undefined, revision: 'revision-a', sourceEpoch: 1, seekEpoch: 1, disabled: false };
type People = NonNullable<React.ComponentProps<typeof VideoToolNodeOverlay>['people']>;
const people = {
  kind: 'people', analysisRunId: 'run-a', anchor: { frameIndex: 0 },
  people: ['person-a', 'person-b'].map((personId, index) => ({ personId, faceBox: { x: index * 0.5, y: 0.25, width: 0.2, height: 0.3 }, artifactRefs: [] })),
} as unknown as People;
// Widened: the overlay takes these props once the lip-sync boxes are restored.
const overlay = (extra: Record<string, unknown>): React.JSX.Element => <VideoToolNodeOverlay {...props} {...(extra as object)} />;

/**
 * The person box buttons, in detection order.
 * @returns The buttons.
 */
function personBoxes(): HTMLElement[] {
  return screen.getAllByRole('button').filter((button) => button.hasAttribute('aria-pressed'));
}

describe('person boxes sit on the faces and carry their numbers (§9.1)', () => {
  it('draws one box per person at its face box, labelled Person N in detection order', () => {
    render(overlay({ people, activePersonId: null }));
    const boxes = personBoxes();
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.style).toMatchObject({ left: '0%', top: '25%', width: '20%', height: '30%' });
    expect(boxes[1]!.style).toMatchObject({ left: '50%', top: '25%', width: '20%', height: '30%' });
    expect(boxes[0]).toHaveTextContent(t('canvas.miniTool.videoUI.personNumber', { number: 1 }));
    expect(boxes[1]).toHaveTextContent(t('canvas.miniTool.videoUI.personNumber', { number: 2 }));
    expect(boxes[1]).toHaveTextContent('Person 2');
  });
});

describe('person boxes follow the active dialogue row (canvas design line 98)', () => {
  it('draws only the active row\'s person in the selected style', () => {
    render(overlay({ people, activePersonId: 'person-b' }));
    const [first, second] = personBoxes();
    expect(second).toHaveAttribute('aria-pressed', 'true');
    expect(second!.className).toContain('border-status-selected');
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(first!.className).not.toContain('status-selected');
    // A neutral box reads on any footage: the crop frame's light line inside a dark one, square, with no tint.
    for (const name of ['rounded-none', 'border-background', 'outline', 'outline-foreground']) expect(first!.classList.contains(name), name).toBe(true);
    expect(first!.className).not.toContain('bg-background');
    expect(second!.classList.contains('rounded-none')).toBe(true);
  });

  it('reports the pressed person', () => {
    const onPerson = vi.fn();
    render(overlay({ people, activePersonId: 'person-a', onPerson }));
    fireEvent.click(personBoxes()[1]!);
    expect(onPerson).toHaveBeenCalledExactlyOnceWith('person-b');
  });

  it('dims a capped person\'s box and still reports its press', () => {
    const onPerson = vi.fn();
    render(overlay({ people, activePersonId: 'person-a', cappedPersonIds: new Set(['person-b']), onPerson }));
    const [first, second] = personBoxes();
    expect(second).toHaveAttribute('aria-disabled', 'true');
    expect(second).not.toBeDisabled();
    expect(second!.className).toContain('aria-disabled:opacity-50');
    expect(first).not.toHaveAttribute('aria-disabled');
    fireEvent.click(second!);
    expect(onPerson).toHaveBeenCalledExactlyOnceWith('person-b');
  });
});

describe('person labels stay inside the frame and are large enough to press', () => {
  const at = (x: number, width: number): People => ({ ...people, people: [{ personId: 'person-a', faceBox: { x, y: 0.25, width, height: 0.3 }, artifactRefs: [] }] }) as unknown as People;
  it.each([[0, 0.2, 'inset-s-0'], [0.39, 0.2, 'inset-s-0'], [0.5, 0.2, 'inset-e-0'], [0.96, 0.03, 'inset-e-0']])('a face at %s as wide as %s hangs its label from %s', (x, width, side) => {
    render(overlay({ people: at(x, width), activePersonId: null }));
    const label = personBoxes()[0]!.querySelector('span')!;
    expect(label.classList.contains(side)).toBe(true);
    expect(label.classList.contains(side === 'inset-s-0' ? 'inset-e-0' : 'inset-s-0')).toBe(false);
    expect(label.classList.contains('py-1')).toBe(true);
  });

  // The player's controls lie over the bottom of the frame, and a close-up's face reaches down to them.
  it('a label hangs above its face, clear of the controls under it', () => {
    render(overlay({ people: at(0.1, 0.2), activePersonId: null }));
    expect(personBoxes()[0]!.querySelector('span')!.classList.contains('top-full')).toBe(false);
  });
});

// Visual review round 2 (inner#2047 demo 2026-12-12) item 2: a label that cannot fit above its face flips below the box,
// and beside it when the player controls leave no room below either.
describe('a person label goes where it leaves its face visible', () => {
  // A 120 px tall frame, 32 px of player controls at its foot, a 26 px label with its 4 px gap.
  const frame = { height: 120, reservedBottom: 32 };
  it.each([
    ['above when the room above holds it', { y: 0.5, height: 0.1 }, 'above'],
    ['below when the face is at the top', { y: 0.05, height: 0.15 }, 'below'],
    ['beside when neither above nor below has room', { y: 0.1, height: 0.5 }, 'side'],
  ] as const)('goes %s', (_case, faceBox, placement) => {
    expect(personLabelPlacement(faceBox, frame, 30)).toBe(placement);
  });

  it('stays above while the frame is not laid out', () => {
    expect(personLabelPlacement({ y: 0.05, height: 0.15 }, { height: 0, reservedBottom: 0 }, 30)).toBe('above');
    render(overlay({ people: { ...people, people: [{ ...people.people[0]!, faceBox: { x: 0.1, y: 0.02, width: 0.1, height: 0.1 } }] }, activePersonId: null }));
    expect(personBoxes()[0]!.querySelector('span')).toHaveAttribute('data-placement', 'above');
  });
});
