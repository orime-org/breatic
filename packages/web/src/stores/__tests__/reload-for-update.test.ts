// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a page hands to the next one in its tab, and how Update shows it is working.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const KEY = 'breatic.reloadDrafts';

/**
 * A fresh copy of the module, as a new page would load it.
 * @returns The module.
 */
async function freshModule(): Promise<typeof import('@web/stores/reload-for-update')> {
  vi.resetModules();
  return import('@web/stores/reload-for-update');
}

/** What this case's modules listen with, taken off after it: a page that is gone hears nothing. */
let listening: Parameters<typeof window.addEventListener>[];

/** Unload the page the way a reload does. */
function unload(): void {
  window.dispatchEvent(new Event('pagehide'));
}

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  sessionStorage.clear();
  const add = window.addEventListener.bind(window);
  listening = [];
  vi.spyOn(window, 'addEventListener').mockImplementation((...args: Parameters<typeof window.addEventListener>) => {
    listening.push(args);
    add(...args);
  });
  // jsdom has no navigation; reloading only reports that.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
  vi.mocked(window.addEventListener).mockRestore();
  for (const args of listening) window.removeEventListener(...args);
});

describe('what the page holds as it goes', () => {
  // The words are kept whatever sends the page away (inner#1040): Update, a payment, a reload by hand.
  it.each([
    ['a reload by hand', (): void => undefined],
    ['Update', (update: () => void): void => update()],
    ['Update and a press while the next page loads', (update: () => void): void => {
      update();
      window.dispatchEvent(new Event('pointerdown'));
    }],
  ])('is written for the next page on %s', async (_name, leave) => {
    const { keepAcrossReload, reloadForUpdate } = await freshModule();
    keepAcrossReload('a', () => ({ x: 1 }));
    keepAcrossReload('b', () => ['y']);
    leave(reloadForUpdate);
    unload();
    expect(JSON.parse(sessionStorage.getItem(KEY) ?? 'null')).toEqual({ a: { x: 1 }, b: ['y'] });
  });

  it('passes on a part this page never loaded', async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ a: 1, b: 2 }));
    const { keepAcrossReload } = await freshModule();
    keepAcrossReload('a', () => 3);
    unload();
    expect(JSON.parse(sessionStorage.getItem(KEY) ?? 'null')).toEqual({ a: 3, b: 2 });
  });

  it('is dropped when the page itself comes back, holding it all still', async () => {
    const { keepAcrossReload } = await freshModule();
    keepAcrossReload('a', () => ({ x: 1 }));
    unload();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('leaves what the page before wrote for a page that takes it, when this one held nothing', async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ a: 1 }));
    await freshModule();
    unload();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(sessionStorage.getItem(KEY)).toBe(JSON.stringify({ a: 1 }));
  });
});

// inner#1729: Update shows it is working until the page goes. A press after
// it means the page stayed (the leave prompt was cancelled), so it stops.
describe('the pending update', () => {
  it('is pending from Update until the next press', async () => {
    const { isUpdatePending, reloadForUpdate } = await freshModule();
    expect(isUpdatePending()).toBe(false);
    reloadForUpdate();
    expect(isUpdatePending()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(isUpdatePending()).toBe(false);
  });

  it('tells its subscribers each time it changes', async () => {
    const { reloadForUpdate, subscribeUpdatePending } = await freshModule();
    const heard = vi.fn();
    const stop = subscribeUpdatePending(heard);
    reloadForUpdate();
    window.dispatchEvent(new Event('pointerdown'));
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    reloadForUpdate();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});

describe('restoring on the next page', () => {
  it('hands each part its own value once, and clears the stored copy', async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ a: { x: 1 }, b: ['y'] }));
    const { keepAcrossReload } = await freshModule();
    expect(keepAcrossReload('a', () => null)).toEqual({ x: 1 });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(keepAcrossReload('b', () => null)).toEqual(['y']);
  });

  it('hands nothing back when nothing was saved or it is not ours', async () => {
    sessionStorage.setItem(KEY, 'not json');
    const { keepAcrossReload } = await freshModule();
    expect(keepAcrossReload('a', () => null)).toBeUndefined();
  });
});
