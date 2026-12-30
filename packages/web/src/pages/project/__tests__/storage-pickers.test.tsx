// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A file picker that stores what is picked asks for storage before it opens (inner#1040 L2). */

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { AvatarFilePicker, type AvatarFilePickerHandle } from '@web/pages/project/chrome/agent-rail/AvatarFilePicker';
import { DocumentMediaPicker, useDocumentMediaPick } from '@web/spaces/document/DocumentMediaPicker';
import { DocumentProjectProvider } from '@web/spaces/document/document-project-context';
import { SceneImagePickerDialog } from '@web/spaces/three-d/SceneImagePickerDialog';
import { TimelineMaterialDialog } from '@web/spaces/timeline/TimelineMaterialDialog';

const withTierRoom = vi.hoisted(() => vi.fn<(question: unknown, open: () => void) => void>());
vi.mock('@web/data/tier-limit/tier-room', () => ({ withTierRoom }));

/** Starts the document's picture pick, as the block menu does. */
function PickPicture(): React.JSX.Element {
  const pick = useDocumentMediaPick();
  return <button type='button' onClick={() => pick?.('image', () => true)}>press</button>;
}

/** Opens the Agent avatar picker through its handle, as the role editor does. */
function PickAvatar(): React.JSX.Element {
  const handle = React.useRef<AvatarFilePickerHandle>(null);
  return <><AvatarFilePicker ref={handle} projectId='p1' onCropped={vi.fn()} /><button type='button' onClick={() => handle.current?.open()}>press</button></>;
}

const DRAFT_STATE = { mode: 'local', kind: 'video', file: null, startFrame: '0', trackId: 'new', busy: false, errorKey: null, selected: null, open: true };
const DRAFT = { subscribe: () => () => undefined, getSnapshot: () => DRAFT_STATE };

const PICKERS: ReadonlyArray<readonly [string, () => React.JSX.Element, string | RegExp]> = [
  ['an Agent avatar', () => <PickAvatar />, 'press'],
  ['a document picture', () => <DocumentProjectProvider projectId='p1'><DocumentMediaPicker files={{} as never}><PickPicture /></DocumentMediaPicker></DocumentProjectProvider>, 'press'],
  ['a 3D picture', () => <SceneImagePickerDialog projectId='p1' open onOpenChange={vi.fn()} onPick={vi.fn()} onPickFile={vi.fn()} />, 'Choose file'],
  ['Timeline media', () => <TimelineMaterialDialog projectId='p1' spaceId='s1' draft={DRAFT as never} canWrite archived={false} document={{ tracks: {}, clips: {}, sources: {}, settings: {} } as never} placement={{ magnet: false } as never} onClose={vi.fn()} />, 'Choose video'],
];

let click: MockInstance;
beforeEach(() => {
  click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
  withTierRoom.mockReset();
});
afterEach(() => click.mockRestore());

describe.each(PICKERS)('the picker for %s', (_name, ui, name) => {
  it('opens only once there is room', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    render(<QueryClientProvider client={client}><TooltipProvider>{ui()}</TooltipProvider></QueryClientProvider>);
    // The 3D picture's file is on the dialog's second tab.
    const local = screen.queryByTestId('scene-image-picker-local');
    if (local !== null) fireEvent.click(local);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(withTierRoom).toHaveBeenCalledExactlyOnceWith({ limit: 'storage', projectId: 'p1' }, expect.any(Function));
    expect(click).not.toHaveBeenCalled();
    act(() => withTierRoom.mock.calls[0]![1]());
    expect(click).toHaveBeenCalledOnce();
  });
});
