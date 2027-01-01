// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a modal does with the caret or highlight it finds on the page under it (inner#1040). */

import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@web/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@web/components/ui/sheet';

const MODALS = {
  Dialog: <Dialog open><DialogContent><DialogTitle>T</DialogTitle><DialogDescription>D</DialogDescription></DialogContent></Dialog>,
  'Dialog that places the focus itself': (
    <Dialog open><DialogContent onOpenAutoFocus={(event) => event.preventDefault()}><DialogTitle>T</DialogTitle><DialogDescription>D</DialogDescription></DialogContent></Dialog>
  ),
  'Sheet over a backdrop': <Sheet open modal><SheetContent withOverlay><SheetTitle>T</SheetTitle><SheetDescription>D</SheetDescription></SheetContent></Sheet>,
  'Sheet beside the page': <Sheet open><SheetContent><SheetTitle>T</SheetTitle><SheetDescription>D</SheetDescription></SheetContent></Sheet>,
  AlertDialog: <AlertDialog open><AlertDialogContent><AlertDialogTitle>T</AlertDialogTitle><AlertDialogDescription>D</AlertDialogDescription><AlertDialogCancel>Cancel</AlertDialogCancel></AlertDialogContent></AlertDialog>,
};

/**
 * Put the page selection in an element, then open a modal over it. jsdom moves the selection to whatever takes focus,
 * as no browser does, so what is watched is the modal clearing it.
 * @param kind - The modal.
 * @param testId - The element.
 * @returns The spy on the page selection being cleared.
 */
function openOver(kind: keyof typeof MODALS, testId: string): ReturnType<typeof vi.spyOn> {
  const page = <><div data-testid='editor' contentEditable suppressContentEditableWarning><p>typed</p></div><p data-testid='words'>read</p></>;
  const { rerender } = render(<>{page}{null}</>);
  document.getSelection()!.selectAllChildren(screen.getByTestId(testId));
  const cleared = vi.spyOn(document.getSelection()!, 'removeAllRanges');
  rerender(<>{page}{MODALS[kind]}</>);
  return cleared;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.getSelection()?.removeAllRanges();
});

describe.each(['Dialog', 'Dialog that places the focus itself', 'AlertDialog', 'Sheet over a backdrop'] as const)('%s over a page', (kind) => {
  it('takes the caret out of the text being edited, where Safari would go on typing', () => {
    expect(openOver(kind, 'editor')).toHaveBeenCalledOnce();
  });

  it('leaves words highlighted for reading as they are', () => {
    expect(openOver(kind, 'words')).not.toHaveBeenCalled();
  });
});

it('leaves the caret where it is when a sheet opens beside the page', () => {
  expect(openOver('Sheet beside the page', 'editor')).not.toHaveBeenCalled();
});
