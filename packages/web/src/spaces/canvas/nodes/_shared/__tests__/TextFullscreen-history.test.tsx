// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Undo and redo pressed in full screen outside the text (inner#2196 design
 * 4.2): full screen stops every key from reaching its host, so the canvas
 * undo (a thumbnail, the title bar) is forwarded by `forwardHistoryShortcuts`.
 * Only the prompt's full screen passes it; a text node's full screen keeps
 * stopping every key.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import * as Y from 'yjs';
import type { CanvasNodeFields } from '@breatic/shared';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';

vi.mock('sonner', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import { TooltipProvider } from '@web/components/ui/tooltip';
import { addNode, getTextBody } from '@web/data/yjs/canvas-space';
import { _resetForTests } from '@web/data/yjs/manager';
import { CanvasContext, type CanvasContextValue } from '@web/spaces/canvas/canvas-context';
import { PromptEditor } from '@web/spaces/canvas/generate/PromptEditor';
import { TextFullscreen } from '@web/spaces/canvas/nodes/_shared/TextFullscreen';
import { TextNodeFullscreen } from '@web/spaces/canvas/nodes/TextNodeFullscreen';
import { useCanvasStore } from '@web/stores/canvas';

/** The props the new forwarding adds, until `TextFullscreen` declares them. */
type ForwardingProps = React.ComponentProps<typeof TextFullscreen> & { forwardHistoryShortcuts?: boolean };
const ForwardingFullscreen = TextFullscreen as (props: ForwardingProps) => React.JSX.Element;

/**
 * The history command the canvas has been asked for.
 * @returns It, or null when none.
 */
function requested(): unknown {
  return useCanvasStore.getState().pendingHistoryCommand;
}

/**
 * Renders a bare full screen, with a host that would answer any key reaching it.
 * @param forward - Whether it forwards history shortcuts.
 * @param host - Receives every key that reaches the host.
 */
function renderBare(forward: boolean, host: () => void = () => {}): void {
  render(
    <TooltipProvider>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div onKeyDown={host}>
        <ForwardingFullscreen title='Dock' onClose={vi.fn()} {...(forward ? { forwardHistoryShortcuts: true } : {})}>
          <input data-testid='a-field' autoComplete='off' />
        </ForwardingFullscreen>
      </div>
    </TooltipProvider>,
  );
}

beforeEach(() => {
  useCanvasStore.setState({ pendingHistoryCommand: null });
});

describe('a full screen that forwards history shortcuts', () => {
  it.each([
    ['Cmd+Z', { key: 'z', metaKey: true }, 'undo'],
    ['Ctrl+Z', { key: 'z', ctrlKey: true }, 'undo'],
    ['Cmd+Shift+Z', { key: 'z', metaKey: true, shiftKey: true }, 'redo'],
    ['Ctrl+Y', { key: 'y', ctrlKey: true }, 'redo'],
  ])('asks the canvas for %s outside the text, after preventing the default', (_name, keys, command) => {
    renderBare(true);
    const notPrevented = fireEvent.keyDown(screen.getByRole('dialog'), keys);
    expect(notPrevented).toBe(false);
    expect(requested()).toBe(command);
  });

  it('leaves an undo inside an editable field to the field', () => {
    renderBare(true);
    const notPrevented = fireEvent.keyDown(screen.getByTestId('a-field'), { key: 'z', metaKey: true });
    expect(notPrevented).toBe(true);
    expect(requested()).toBeNull();
  });

  it('still keeps every other key from the host', () => {
    const host = vi.fn();
    renderBare(true, host);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'a' });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Delete' });
    expect(host).not.toHaveBeenCalled();
    expect(requested()).toBeNull();
  });
});

describe('a full screen that does not forward', () => {
  // Unchanged by the design: without the prop every key stays inside.
  it('asks the canvas for nothing and prevents nothing', () => {
    renderBare(false);
    const notPrevented = fireEvent.keyDown(screen.getByRole('dialog'), { key: 'z', metaKey: true });
    expect(notPrevented).toBe(true);
    expect(requested()).toBeNull();
  });
});

describe('which full screens forward', () => {
  it('the prompt\'s full screen forwards an undo pressed outside the text', async () => {
    const fragment = new Y.Doc().getXmlFragment('prompt');
    render(
      <TooltipProvider>
        <PromptEditor
          fragment={fragment}
          placeholder='Write'
          onTextChange={vi.fn()}
          onAtMentionsChange={vi.fn()}
          references={[]}
          referenceKinds={[]}
          mentionEmptyLabel='No references'
          fullscreenLayer={{ open: true, title: 'Dock', onClose: vi.fn() }}
        />
      </TooltipProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('prompt-fullscreen').querySelector('.ProseMirror')).not.toBeNull());
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Dock' }), { key: 'z', ctrlKey: true });
    expect(requested()).toBe('undo');
  });

  // Unchanged by the design (acceptance 23): a text node's full screen keeps every key.
  it('a text node\'s full screen does not', () => {
    _resetForTests();
    const fields: CanvasNodeFields = {
      id: 'n1',
      type: 'text',
      position: { x: 0, y: 0 },
      data: { name: 'Script', createdAt: 1, createdBy: 'u', locked: false, attachments: [] },
    };
    addNode('p1', 's1', fields);
    writePlainTextIntoBody(getTextBody('p1', 's1', 'n1') as Y.XmlFragment, 'Scene one.');
    const canvas: CanvasContextValue = { projectId: 'p1', spaceId: 's1', readOnly: false, myRole: 'editor', caretProvider: null };
    render(
      <TooltipProvider>
        <CanvasContext.Provider value={canvas}>
          <TextNodeFullscreen nodeId='n1' name='Script' exists locked={false} />
        </CanvasContext.Provider>
      </TooltipProvider>,
    );
    fireEvent.keyDown(screen.getByRole('heading', { name: 'Script' }), { key: 'z', metaKey: true });
    expect(requested()).toBeNull();
  });
});
