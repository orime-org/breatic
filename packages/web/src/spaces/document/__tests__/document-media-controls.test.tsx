// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as Y from 'yjs';
import { documentBodyFragment } from '@breatic/shared';
import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { DocumentMediaViews } from '@web/spaces/document/DocumentMediaViews';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { documentBarsOf } from '@web/spaces/document/document-bars';
import { EditRightProvider } from '@web/lib/edit-right';

const editors: ReturnType<typeof buildDocumentEditor>[] = [];
afterEach(() => { cleanup(); for (const editor of editors.splice(0)) editor.unmount(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

function open(type: 'image' | 'video' = 'image', width = 80) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.hasAttribute('data-media-box') ? width : 0; });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(new Y.Doc()) });
  editors.push(editor);
  const scroller = document.createElement('div'); scroller.setAttribute('data-radix-scroll-area-viewport', '');
  const host = document.createElement('div'); scroller.appendChild(host); document.body.appendChild(scroller);
  editor.mount(host);
  const rendered = render(<TooltipProvider><DocumentMediaViews editor={editor} /></TooltipProvider>);
  act(() => editor.replaceBlocks(editor.document, [{ type, props: { url: '/clip.mp4', caption: 'Shared A', mediaWidth: 240, mediaHeight: 160 } }] as never));
  const id = (editor.document[0] as { id: string }).id;
  return { editor, id, rendered, scroller };
}

/**
 * Expect the caption field, opened again if it was put away, to show the stored caption, and Enter and blur on it to
 * write nothing.
 * @param editor - The document editor.
 * @param id - The media block.
 */
async function expectStoredCaptionWritesNothing(editor: ReturnType<typeof buildDocumentEditor>, id: string): Promise<void> {
  if (screen.queryByTestId('doc-media-caption-input') === null) fireEvent.click(screen.getByTestId('doc-media-caption-button'));
  const field = screen.getByTestId('doc-media-caption-input');
  expect(field).toHaveValue('Shared A');
  const update = vi.spyOn(editor, 'updateBlock');
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.blur(field);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(update).not.toHaveBeenCalled();
  expect((editor.getBlock(id) as unknown as { props: { caption: string } }).props.caption).toBe('Shared A');
}

describe('document media control integration', () => {
  it('releases a keyboard panel on its owned document scroll, past a nested table viewport', async () => {
    const { editor, rendered, scroller } = open('video');
    const nested = document.createElement('div');
    nested.setAttribute('data-radix-scroll-area-viewport', '');
    nested.appendChild(scroller.firstElementChild!);
    scroller.appendChild(nested);
    rendered.rerender(<TooltipProvider><DocumentMediaViews editor={editor} viewport={scroller} /></TooltipProvider>);
    const trigger = screen.getByTestId('doc-media-video-trigger');
    act(() => trigger.focus()); fireEvent.keyDown(trigger, { key: 'Enter' });
    await screen.findByTestId('doc-media-video-panel');
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200));
    vi.spyOn(screen.getByTestId('doc-media-box'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -100, 80, 50));
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.queryByTestId('doc-media-video-panel')).toBeNull());
  });
  it('focuses an already hovered video panel when Enter explicitly opens it', async () => {
    open('video');
    fireEvent.pointerEnter(screen.getByTestId('doc-media-frame'));
    const panel = await screen.findByTestId('doc-media-video-panel');
    const trigger = screen.getByTestId('doc-media-video-trigger');
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(panel).toHaveFocus();
  });
  it('selects the inline video without taking focus from its seek control', () => {
    const { editor } = open('video', 240);
    const seek = screen.getByTestId('seek');
    const thumb = seek.querySelector<HTMLElement>('[role="slider"]')!;
    act(() => thumb.focus());
    fireEvent.pointerDown(thumb, { button: 0, pointerId: 7, clientX: 20 });
    expect(thumb).toHaveFocus();
    expect(editor.prosemirrorState.selection.toJSON()).toMatchObject({ type: 'node' });
  });
  it('returns from a focused floating seek control to its video entry on Escape', async () => {
    open('video');
    const trigger = screen.getByTestId('doc-media-video-trigger');
    trigger.focus(); fireEvent.keyDown(trigger, { key: 'Enter' });
    const panel = await screen.findByTestId('doc-media-video-panel');
    const thumb = panel.querySelector<HTMLElement>('[role="slider"]')!;
    act(() => thumb.focus());
    fireEvent.keyDown(thumb, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByTestId('doc-media-video-panel')).toBeNull();
  });
  it('opens the narrow video panel by keyboard and hands caption focus over', async () => {
    open('video');
    const trigger = screen.getByTestId('doc-media-video-trigger');
    trigger.focus(); fireEvent.keyDown(trigger, { key: 'Enter' });
    const panel = await screen.findByTestId('doc-media-video-panel');
    expect(panel).toHaveFocus();
    expect(panel.querySelector('[data-testid="seek"]')).not.toBeNull();
    fireEvent.click(panel.querySelector('[data-testid="doc-media-caption-button"]')!);
    await waitFor(() => expect(screen.getByTestId('doc-media-caption-input')).toHaveFocus());
    expect(screen.queryByTestId('doc-media-video-panel')).toBeNull();
  });

  // inner#2291 design 7.2, the caption exception (user 2026-12-12): while read-only the draft stays on screen to copy;
  // once the right to edit returns it is dropped, the stored caption shows and nothing is written.
  it('keeps a dirty caption copyable through a role change and drops it when the right returns', async () => {
    const { editor, id, rendered } = open();
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Local draft' } });
    act(() => { editor.isEditable = false; });
    rendered.rerender(<TooltipProvider><DocumentMediaViews editor={editor} readOnly /></TooltipProvider>);
    const field = screen.getByTestId('doc-media-caption-input');
    expect(field).toHaveValue('Local draft');
    expect(field).toHaveAttribute('readonly');
    fireEvent.blur(field);
    expect((editor.getBlock(id) as unknown as { props: { caption: string } }).props.caption).toBe('Shared A');
    act(() => { editor.isEditable = true; });
    rendered.rerender(<TooltipProvider><DocumentMediaViews editor={editor} /></TooltipProvider>);
    await expectStoredCaptionWritesNothing(editor, id);
  });

  it('drops a dirty caption when the right goes and comes back while its Space is hidden', async () => {
    const { editor, id, rendered } = open();
    const tree = (readOnly: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => (
      <TooltipProvider><EditRightProvider value={!readOnly}><React.Activity mode={mode}>
        <DocumentMediaViews editor={editor} readOnly={readOnly} />
      </React.Activity></EditRightProvider></TooltipProvider>
    );
    rendered.rerender(tree(false, 'visible'));
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Local draft' } });
    rendered.rerender(tree(false, 'hidden'));
    act(() => { editor.isEditable = false; });
    rendered.rerender(tree(true, 'hidden'));
    act(() => { editor.isEditable = true; });
    rendered.rerender(tree(false, 'hidden'));
    rendered.rerender(tree(false, 'visible'));
    await expectStoredCaptionWritesNothing(editor, id);
  });

  it('preserves a dirty draft when a media view remounts and cancels to the latest shared caption', async () => {
    const { editor, id, rendered } = open();
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Local draft' } });
    rendered.unmount();
    act(() => editor.updateBlock(id, { props: { caption: 'Shared B' } } as never));
    render(<TooltipProvider><DocumentMediaViews editor={editor} /></TooltipProvider>);
    expect(screen.getByTestId('doc-media-caption-input')).toHaveValue('Local draft');
    fireEvent.keyDown(screen.getByTestId('doc-media-caption-input'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    expect(screen.getByTestId('doc-media-caption-input')).toHaveValue('Shared B');
  });
  it('follows a clean shared caption without writing it back on blur', () => {
    const { editor, id } = open();
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    act(() => editor.updateBlock(id, { props: { caption: 'Shared B' } } as never));
    expect(screen.getByTestId('doc-media-caption-input')).toHaveValue('Shared B');
    const update = vi.spyOn(editor, 'updateBlock');
    fireEvent.blur(screen.getByTestId('doc-media-caption-input'));
    expect(update).not.toHaveBeenCalled();
  });

  it('retains a deleted target draft and restores it when the same block id returns', () => {
    const { editor, id } = open();
    const block = editor.getBlock(id);
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Draft to keep' } });
    act(() => editor.removeBlocks([id]));
    expect(screen.getByTestId('doc-media-caption-retained').querySelector('input')).toHaveValue('Draft to keep');
    act(() => editor.replaceBlocks(editor.document, [block] as never));
    expect(screen.getByTestId('doc-media-caption-input')).toHaveValue('Draft to keep');
    expect(screen.queryByTestId('doc-media-caption-retained')).toBeNull();
  });

  it('shows a restored draft without taking focus from where the user is typing', () => {
    const { editor, id } = open();
    const block = editor.getBlock(id);
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Draft to keep' } });
    act(() => editor.removeBlocks([id]));
    act(() => editor.prosemirrorView!.dom.focus());
    act(() => editor.replaceBlocks(editor.document, [block] as never));
    expect(screen.getByTestId('doc-media-caption-input')).toHaveValue('Draft to keep');
    expect(document.activeElement).toBe(editor.prosemirrorView!.dom);
  });

  it('takes the caption button\'s press into a restored draft that left focus where it was', () => {
    const { editor, id } = open();
    const block = editor.getBlock(id);
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Draft to keep' } });
    act(() => editor.removeBlocks([id]));
    act(() => editor.prosemirrorView!.dom.focus());
    act(() => editor.replaceBlocks(editor.document, [block] as never));
    fireEvent.pointerEnter(screen.getByTestId('doc-media-frame'));
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));

    expect(screen.getByTestId('doc-media-caption-input')).toHaveFocus();
    expect(documentBarsOf(editor).media.intent).toBeNull();
  });

  it('gives a narrow video\'s panel button its focus back when the panel returns from another block\'s hover', async () => {
    const { editor } = open('video');
    act(() => editor.insertBlocks([{ type: 'image', props: { url: '/b.png', caption: 'B', mediaWidth: 240, mediaHeight: 160 } }] as never, editor.document[0]!, 'after'));
    const frames = (): HTMLElement[] => screen.getAllByTestId('doc-media-frame');
    fireEvent.pointerEnter(frames()[0]!);
    const panel = await screen.findByTestId('doc-media-video-panel');
    const button = panel.querySelector<HTMLElement>('[data-testid="doc-media-download"]')!;
    act(() => button.focus());
    fireEvent.pointerLeave(frames()[0]!);
    fireEvent.pointerEnter(frames()[1]!);
    await waitFor(() => expect(screen.queryByTestId('doc-media-video-panel')).toBeNull());
    fireEvent.pointerLeave(frames()[1]!);

    await waitFor(() => expect(screen.getByTestId('doc-media-video-panel').querySelector('[data-testid="doc-media-download"]')).toHaveFocus());
  });

  it('hands focused editing actions to the video entry when permission becomes read-only', async () => {
    const { editor, rendered } = open('video');
    const trigger = screen.getByTestId('doc-media-video-trigger');
    trigger.focus(); fireEvent.keyDown(trigger, { key: 'Enter' });
    const panel = await screen.findByTestId('doc-media-video-panel');
    const action = panel.querySelector<HTMLElement>('[data-testid="doc-media-caption-button"]')!;
    act(() => action.focus());
    expect(action).toHaveFocus();
    act(() => { editor.isEditable = false; });
    rendered.rerender(<TooltipProvider><DocumentMediaViews editor={editor} readOnly /></TooltipProvider>);
    expect(screen.getByTestId('doc-media-video-trigger')).toHaveFocus();
  });

  it('cancels a retained copyable draft with Escape', () => {
    const { editor, id } = open();
    fireEvent.click(screen.getByTestId('doc-media-caption-button'));
    fireEvent.change(screen.getByTestId('doc-media-caption-input'), { target: { value: 'Draft to discard' } });
    act(() => editor.removeBlocks([id]));
    const field = screen.getByTestId('doc-media-caption-retained').querySelector('input')!;
    field.focus(); fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByTestId('doc-media-caption-retained')).toBeNull();
  });

  it('keeps a new outside focus when an Escape close callback arrives later', async () => {
    open('video');
    const trigger = screen.getByTestId('doc-media-video-trigger');
    trigger.focus(); fireEvent.keyDown(trigger, { key: 'Enter' });
    const panel = await screen.findByTestId('doc-media-video-panel');
    fireEvent.keyDown(panel, { key: 'Escape' });
    const outside = document.createElement('input'); document.body.appendChild(outside);
    act(() => outside.focus());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(outside).toHaveFocus();
  });

});
