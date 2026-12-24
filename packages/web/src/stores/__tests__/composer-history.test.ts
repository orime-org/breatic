// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the box stands among the messages sent before (inner#1568): what is
 * out of the box is kept, a send brings the draft back, and an update reload
 * carries both.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

await vi.hoisted(async () => {
  sessionStorage.setItem('breatic.reloadDrafts', JSON.stringify({
    composerHistory: { 'c-carried': { at: 'm1', kept: { draft: 'carried draft' } } },
  }));
});
vi.mock('@web/lib/toast', () => ({ toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import type { ChatAttachedChip } from '@breatic/shared';
import { chatAttachments, readyItem } from '@web/stores/chat-attachments';
import { composerHistory } from '@web/stores/composer-history';

const C = 'c-1';
const LIMITS = { maxItems: 10, maxChars: 1000 };
/**
 * An attached item's chip.
 * @param id - Its id.
 * @returns The chip.
 */
const chip = (id: string): ChatAttachedChip => ({ id, type: 'text', name: id, data_snapshot: { text: id } });

afterEach(() => {
  composerHistory.forget([C]);
  chatAttachments.forget([C]);
});

describe('the box among the messages sent before', () => {
  it('gives the draft and its attachments back once a message brought back was sent', () => {
    chatAttachments.add(C, [readyItem(chip('mine'))], LIMITS);
    composerHistory.show(C, 'draft', undefined, { id: 'm1', words: 'old', chips: [chip('old')] });
    // Attached after the press, so it is for the next message.
    chatAttachments.add(C, [readyItem(chip('late'))], LIMITS);

    expect(composerHistory.sent(C, [chip('old')])).toBe('draft');
    expect(chatAttachments.trayOf(C).map((i) => i.id)).toEqual(['mine', 'late']);
    expect(composerHistory.placeOf(C)).toBeNull();
  });

  it('empties the box when the draft itself was sent', () => {
    composerHistory.show(C, 'draft', undefined, { id: 'm1', words: 'old', chips: [] });
    composerHistory.show(C, 'old', { id: 'm1', words: 'old', chips: [] }, null);
    expect(composerHistory.sent(C, [])).toBe('');
    expect(chatAttachments.trayOf(C)).toEqual([]);
  });

  it('leaves a list out of the box to the uploads it still waits for, by where each item is', () => {
    chatAttachments.add(C, [{ id: 'same', name: 'n', type: 'image', status: 'uploading' }], LIMITS);
    composerHistory.show(C, '', undefined, { id: 'm1', words: 'old', chips: [chip('same')] });

    chatAttachments.fail(C, 'same', 'upload');
    expect(chatAttachments.trayOf(C)).toEqual([readyItem(chip('same'))]);
    composerHistory.show(C, 'old', { id: 'm1', words: 'old', chips: [chip('same')] }, null);
    expect(chatAttachments.trayOf(C)).toEqual([{ id: 'same', name: 'n', type: 'image', status: 'failed', failure: 'upload' }]);
  });

  it('measures an upload against the list it is in, not the one in the box', () => {
    chatAttachments.add(C, [{ id: 'up', name: 'n', type: 'text', status: 'uploading' }], LIMITS);
    const long = { ...chip('long'), data_snapshot: { text: 'x'.repeat(900) } };
    composerHistory.show(C, '', undefined, { id: 'm1', words: 'old', chips: [long] });
    expect(chatAttachments.settle(C, 'up', { ...chip('up'), data_snapshot: { text: 'y'.repeat(300) } }, LIMITS)).toBe('ready');
  });

  it('takes back what the page before an update reload carried', () => {
    expect(composerHistory.placeOf('c-carried')).toBe('m1');
    expect(composerHistory.sent('c-carried', [])).toBe('carried draft');
  });

  it('carries what is out of the box across an update reload', async () => {
    const { reloadForUpdate } = await import('@web/stores/reload-for-update');
    chatAttachments.add(C, [readyItem(chip('mine'))], LIMITS);
    composerHistory.show(C, 'draft', undefined, { id: 'm1', words: 'old', chips: [] });
    try {
      reloadForUpdate();
    } catch {
      // jsdom does not reload.
    }
    window.dispatchEvent(new Event('pagehide'));
    const carried = JSON.parse(sessionStorage.getItem('breatic.reloadDrafts') ?? '{}') as Record<string, Record<string, unknown>>;
    expect(carried.composerHistory?.[C]).toEqual({ at: 'm1', kept: { draft: 'draft' } });
    expect(carried.attachmentsAside?.[C]).toEqual({ draft: [readyItem(chip('mine'))] });
    sessionStorage.clear();
  });
});
