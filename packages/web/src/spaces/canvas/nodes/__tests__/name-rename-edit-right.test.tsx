// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2: a node's or a group's name being renamed when the right to edit is lost stops being renamed,
 * keeping the name it had.
 */

import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { EditRightProvider } from '@web/lib/edit-right';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';
import { NodeHeader } from '@web/spaces/canvas/nodes/_shared/NodeHeader';
import { GroupNode } from '@web/spaces/canvas/nodes/GroupNode';

const CANVAS: CanvasContextValue = {
  projectId: 'p',
  spaceId: 's1',
  readOnly: false,
  myRole: 'owner',
  caretProvider: null,
};

const SITES: ReadonlyArray<{ name: string; site: (onRename: (name: string) => void) => React.ReactNode; label: string; input: string }> = [
  { name: 'node name', site: (onRename) => <NodeHeader modality='image' name='Old' onRename={onRename} />, label: 'node-header-name', input: 'node-header-input' },
  { name: 'group name', site: (onRename) => <GroupNode data={{ name: 'Old' }} onRename={onRename} />, label: 'group-name', input: 'group-name-input' },
];

/**
 * Mount a name in its node, open it for renaming and type another.
 * @param site - The name.
 * @param label - The name's test id.
 * @param input - Its box's test id.
 * @param region - Wraps it for a given right to edit.
 * @returns The box, what a rename calls, and a setter for the right to edit.
 */
function startRenaming(
  { site, label, input }: (typeof SITES)[number],
  region: (mayEdit: boolean, children: React.ReactNode) => React.JSX.Element,
): { box: HTMLElement; onRename: ReturnType<typeof vi.fn>; setMayEdit: (mayEdit: boolean) => void } {
  const onRename = vi.fn();
  const tree = (mayEdit: boolean): React.JSX.Element => (
    <div data-space-outlet='s1'>
      {region(mayEdit, (
        <CanvasContext.Provider value={CANVAS}>
          <NodeIdContext.Provider value='n1'>
            <div className='react-flow__node' data-id='n1' tabIndex={-1}>{site(onRename)}</div>
          </NodeIdContext.Provider>
        </CanvasContext.Provider>
      ))}
    </div>
  );
  const { rerender } = render(tree(true));
  fireEvent.doubleClick(screen.getByTestId(label));
  const box = screen.getByTestId(input);
  fireEvent.change(box, { target: { value: 'New' } });
  return { box, onRename, setMayEdit: (mayEdit) => rerender(tree(mayEdit)) };
}

describe.each(SITES)('a $name being renamed when the right to edit is lost (inner#2291)', (site) => {
  it('is not renamed and shows the name it had, whatever is pressed next', () => {
    const { box, onRename, setMayEdit } = startRenaming(site, (mayEdit, children) => <EditRightProvider value={mayEdit}>{children}</EditRightProvider>);
    setMayEdit(false);
    expect(screen.queryByTestId(site.input)).toBeNull();
    expect(screen.getByTestId(site.label)).toHaveTextContent('Old');
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', keyCode: 13 });
    expect(onRename).not.toHaveBeenCalled();
  });

  it('control: goes on being renamed outside any region', () => {
    const { box, onRename, setMayEdit } = startRenaming(site, (mayEdit, children) => <><EditRightProvider value={mayEdit}><p>Region</p></EditRightProvider>{children}</>);
    setMayEdit(false);
    expect(screen.getByTestId(site.input)).toBe(box);
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    expect(onRename).toHaveBeenCalledWith('New');
  });
});
