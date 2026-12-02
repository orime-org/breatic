// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When the Project page answers the Agent's reads of Spaces (inner#2258,
 * design 5.2): only once its Space list has synced, since an unsynced list
 * reads as a project with no Spaces, and only for a user who can edit the
 * project, as the Agent column is.
 */
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/data/yjs/collab-socket', () => ({ useCollabSocketContext: () => ({ url: 'ws://collab.test' }) }));

import { spaceReadWatcher } from '@web/stores/space-read-watcher';
import { useSpaceReadWatcher } from '@web/pages/project/use-space-read-watcher';

const close = vi.fn();
const opened = vi.spyOn(spaceReadWatcher, 'open').mockImplementation(() => close);

/** What the page passes in about itself. */
interface Gate {
  /** The project's Space list has synced. */
  synced: boolean;
  /** The user can only view the project, an archived one included. */
  viewer: boolean;
}

/**
 * The hook under a query client.
 * @param gate - Where the page stands.
 * @returns The render result.
 */
function mount(gate: Gate) {
  const client = new QueryClient();
  return renderHook((g: Gate) => useSpaceReadWatcher('p-1', undefined, [], g.synced, g.viewer), {
    initialProps: gate,
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

afterEach(() => {
  opened.mockClear();
  close.mockClear();
});

describe('the read watcher of the Project page', () => {
  it('is not opened before the Space list has synced, and opens once it has', () => {
    const view = mount({ synced: false, viewer: false });
    expect(opened).not.toHaveBeenCalled();

    view.rerender({ synced: true, viewer: false });

    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith('p-1', expect.objectContaining({ read: expect.any(Function) }));
    view.unmount();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('is never opened for a Viewer', () => {
    const view = mount({ synced: true, viewer: true });

    expect(opened).not.toHaveBeenCalled();
    view.unmount();
  });

  it('is closed once the user becomes a Viewer, an archived project included', () => {
    const view = mount({ synced: true, viewer: false });
    expect(opened).toHaveBeenCalledTimes(1);

    view.rerender({ synced: true, viewer: true });

    expect(close).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
