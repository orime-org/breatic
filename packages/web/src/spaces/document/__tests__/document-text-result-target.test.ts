// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { TextSelection } from '@tiptap/pm/state';
import type { TextToolRunDetail } from '@breatic/shared';
import { aiCapture } from '../document-ai-launch';
import { aiRangeIn, DOCUMENT_AI_RANGE } from '../document-ai-range';
import { createTextResultDocumentAdapter } from '../document-text-result-target';
import { _resetDocumentEditorCacheForTests, adoptDocumentEditor, getDocumentEditor, type DocumentEditorHandle } from '../document-editor-cache';
import { viewOf } from '../document-editor-view';

vi.mock('@web/spaces/document/document-external-media', async (original) => ({ ...(await original<Record<string, unknown>>()), ourMediaPrefixReady: async () => 'https://assets.example.test/' }));
const run: TextToolRunDetail = { id: 'run-one', spaceId: 'old-deleted-document', tool: 'polish', status: 'completed', result: 'Saved answer', options: {}, createdAt: '2026-11-30T00:00:00Z', finishedAt: '2026-11-30T00:01:00Z', knownUsage: { tokens: 2 } };
const docs: Y.Doc[] = [];

/** Mount a real collaborative body using its production editor factory. */
function open(): DocumentEditorHandle {
  const doc = new Y.Doc(); docs.push(doc);
  const handle = getDocumentEditor(doc, `project-p/document-${docs.length}`, { caretProvider: { awareness: new Awareness(doc) }, readWho: () => ({ role: 'editor', viewerId: 'user-one' }), editable: true });
  const root = document.createElement('div'); document.body.append(root); adoptDocumentEditor(handle, root);
  handle.editor.replaceBlocks(handle.editor.document, handle.editor.tryParseMarkdownToBlocks('Current words.\n\nKeep this.'));
  handle.undoManager.clear();
  return handle;
}

afterEach(() => { _resetDocumentEditorCacheForTests(); docs.splice(0).forEach((doc) => doc.destroy()); document.body.innerHTML = ''; });

describe('recovered text uses only the explicit current Document target', () => {
  it('leaves a transient AI range untouched until recovery explicitly binds its own target', () => {
    const h = open(); const view = viewOf(h.editor)!; let from = 0;
    view.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'Current words.') from = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 7)));
    const capture = aiCapture(view.state)!;
    view.dispatch(view.state.tr.setMeta(DOCUMENT_AI_RANGE, capture));
    const original = aiRangeIn(view.state);
    const adapter = createTextResultDocumentAdapter(h.editor, { projectId: 'project-p', spaceId: 'current-document' }, () => true);
    adapter.clear();
    expect(aiRangeIn(view.state)).toBe(original);
    expect(adapter.bind(run)).toBe('range');
    adapter.clear();
    expect(aiRangeIn(view.state)).toBe(null);
  });
  it('binds the current cursor and inserts with one undo step', async () => {
    const h = open();
    h.editor.setTextCursorPosition(String(h.editor.prosemirrorState.doc.firstChild?.firstChild?.attrs['id']), 'start');
    const before = h.editor.prosemirrorState.doc.textContent;
    const adapter = createTextResultDocumentAdapter(h.editor, { projectId: 'project-p', spaceId: 'current-document' }, () => true);
    expect(adapter.bind(run)).toBe('cursor');
    expect(await adapter.apply(run, 'replace')).toBe(false);
    expect(await adapter.apply(run, 'insert')).toBe(true);
    expect(h.editor.prosemirrorState.doc.textContent).toContain('Saved answer');
    h.undoManager.undo();
    expect(h.editor.prosemirrorState.doc.textContent).toBe(before);
  });
  it('binds current selected words, replaces only those and supports one undo', async () => {
    const h = open();
    const view = viewOf(h.editor)!;
    let from = 0;
    view.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'Current words.') from = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 'Current'.length)));
    const before = view.state.doc.textContent;
    const adapter = createTextResultDocumentAdapter(h.editor, { projectId: 'project-p', spaceId: 'current-document' }, () => true);
    expect(adapter.bind(run)).toBe('range');
    expect(await adapter.apply(run, 'replace')).toBe(true);
    expect(view.state.doc.textContent).toBe('Saved answer words.Keep this.');
    h.undoManager.undo();
    expect(view.state.doc.textContent).toBe(before);
  });
  it('rechecks current write admission and cleared targets without changing the saved result', async () => {
    const h = open();
    let allowed = true;
    h.editor.setTextCursorPosition(String(h.editor.prosemirrorState.doc.firstChild?.firstChild?.attrs['id']), 'start');
    const adapter = createTextResultDocumentAdapter(h.editor, { projectId: 'project-p', spaceId: 'current-document' }, () => allowed);
    expect(adapter.bind(run)).toBe('cursor');
    const before = h.editor.prosemirrorState.doc.textContent;
    allowed = false;
    expect(await adapter.apply(run, 'insert')).toBe(false);
    allowed = true; adapter.clear();
    expect(await adapter.apply(run, 'insert')).toBe(false);
    expect(h.editor.prosemirrorState.doc.textContent).toBe(before);
    expect(run.result).toBe('Saved answer');
  });
});
