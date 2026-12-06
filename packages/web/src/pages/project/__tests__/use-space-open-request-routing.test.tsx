// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Project page carries out Space-open requests (#1490 design §13.5). A request still being made when the page
 * closes must not outlive the page: the store would hold it in creating and every later request would wait behind it.
 */

import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSpaceOpenRequestRouting } from '@web/pages/project/use-space-open-request-routing';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';

afterEach(() => { useSpaceOpenRequestStore.setState({ state: { status: 'none' } }); });

describe('closing the Project page', () => {
  it('ends a request still making its Space, so the next request is taken', () => {
    const create = vi.fn(() => new Promise<void>(() => {}));
    const hook = renderHook(() => useSpaceOpenRequestRouting([], null, true, vi.fn(), create));
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'web_animation' } });
    hook.rerender();
    expect(useSpaceOpenRequestStore.getState().state.status).toBe('creating');
    hook.unmount();
    expect(useSpaceOpenRequestStore.getState().state).toEqual({ status: 'none' });
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'web_animation' } });
    expect(useSpaceOpenRequestStore.getState().state.status).toBe('requesting');
  });
});

// inner#2193: "New canvas" in the proposal card's menu always makes one, even where canvases exist.
describe('a request for a fresh canvas', () => {
  const existing = [{ id: 'c1', name: 'Board', type: 'canvas' as const, createdAt: 1 }];

  it('makes a canvas although the Project has one', () => {
    const create = vi.fn(() => new Promise<void>(() => {}));
    const open = vi.fn();
    const hook = renderHook(() => useSpaceOpenRequestRouting(existing, null, true, open, create));
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'canvas', fresh: true } });
    hook.rerender();
    expect(create).toHaveBeenCalledWith('canvas', 'Canvas');
    expect(open).not.toHaveBeenCalled();
  });

  it('opens the canvas it names, without making one', () => {
    const create = vi.fn(() => new Promise<void>(() => {}));
    const open = vi.fn();
    const hook = renderHook(() => useSpaceOpenRequestRouting(existing, null, true, open, create));
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'canvas', spaceId: 'c1' } });
    hook.rerender();
    expect(open).toHaveBeenCalledWith('c1');
    expect(create).not.toHaveBeenCalled();
  });
});

