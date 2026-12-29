// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Activity feed panel tests (ADR 2026-07-04 project-activity-feed).
 * The panel reads REST keyset pages (mocked activitiesApi) instead of
 * the retired meta-doc projectMessages Y.Array.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  act,
  render as rtlRender,
  screen,
  waitFor,
  within,
  fireEvent,
  type RenderOptions,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import { setLocale, t, type ProjectActivityEntry } from '@breatic/shared';
import {
  ProjectActivityButton,
  entryDotClass,
  entryMessage,
  entryMedia,
} from '@web/pages/project/chrome/tab-bar/ProjectActivityButton';
import {
  relativeTime,
  type RelativeTime,
} from '@web/pages/project/chrome/tab-bar/relative-time';
import {
  expectGappedList,
  expectInertRow,
  expectStandaloneRow,
} from '@web/test-utils/list-rows';
import { AppQueryClient } from '@web/app/providers/app-query-client';
import { expectEveryLocaleRenders } from '@web/test-utils/i18n-keys';
import { LOCALE_CATALOGS } from '@web/test-utils/locale-catalogs';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { useUIStore } from '@web/stores/ui';
import { resetPreviewRecords } from '@web/lib/preview-src';
import { setApart } from '@web/test-utils/own-direction';

const { listMock, toastWarningMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  toastWarningMock: vi.fn(),
}));
vi.mock('@web/data/api/activities', () => ({
  activitiesApi: { list: listMock },
}));
vi.mock('@web/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/lib/toast')>();
  return { ...actual, toast: { ...actual.toast, warning: toastWarningMock } };
});

const PID = '11111111-1111-4111-8111-111111111111';

/**
 * Renders with the providers the panel needs (tooltip + a fresh query
 * client so no cache leaks between tests).
 * @param ui - Element under test.
 * @param options - Optional RTL overrides.
 * @returns The RTL render result.
 */
function render(ui: React.ReactElement, options?: RenderOptions): ReturnType<typeof rtlRender> {
  const client = new AppQueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const Wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
  return rtlRender(ui, { wrapper: Wrapper, ...options });
}

beforeEach(() => {
  toastWarningMock.mockReset();
  useUIStore.setState({ activeOverlayId: null });
  listMock.mockReset();
  listMock.mockResolvedValue({ items: [], nextCursor: null });
});

/**
 * Build a feed entry with overridable fields.
 * @param over - Field overrides.
 * @returns A complete feed entry.
 */
function entry(over: Partial<ProjectActivityEntry>): ProjectActivityEntry {
  return {
    id: over.id ?? 'a-1',
    projectId: PID,
    actorUserId: 'u-1',
    actorName: 'Yuki',
    type: 'space:created',
    spaceId: null,
    nodeId: null,
    taskId: null,
    payload: {},
    restored: false,
    createdAt: Date.now() - 60_000,
    ...over,
  };
}

describe('ProjectActivityButton (activity feed)', () => {
  it('renders the trigger without any unread indicator', () => {
    render(<ProjectActivityButton projectId={PID} />);
    expect(screen.getByTestId('project-activity-trigger')).toBeInTheDocument();
    expect(screen.queryByTestId('project-activity-dot')).toBeNull();
  });

  it('opens as a modal sheet with a backdrop overlay, like dialogs', async () => {
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    expect(screen.getByTestId('sheet-overlay')).toBeInTheDocument();
  });

  it('fetches the first page on open and renders one row per entry', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({ id: 'a-1', type: 'space:created', payload: { spaceName: 'Main' } }),
        entry({ id: 'a-2', type: 'asset:uploaded', payload: { fileUrl: 'https://x/f.png', kind: 'image' } }),
        entry({
          id: 'a-3',
          type: 'generation:succeeded',
          payload: { source: 'mini_tool', toolName: 'crop', executedOn: 'frontend' },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    expect(await screen.findByTestId('project-activity-entry-a-1')).toBeInTheDocument();
    expect(screen.getByTestId('project-activity-entry-a-2')).toBeInTheDocument();
    expect(screen.getByTestId('project-activity-entry-a-3')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith(PID, undefined);
  });

  it('shows the Restore button only for the owner on unconsumed space:deleted rows', async () => {
    const onRestore = vi.fn();
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-1',
          type: 'space:deleted',
          spaceId: 'sp-9',
          payload: { spaceName: 'Doomed', spaceSnapshot: { id: 'sp-9' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={onRestore} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-1');
    await user.click(btn);
    expect(onRestore).toHaveBeenCalledWith('sp-9');
  });

  it('keeps the Restore button reachable at the Space cap and says why when pressed', async () => {
    const onRestore = vi.fn();
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-cap',
          type: 'space:deleted',
          spaceId: 'sp-9',
          payload: { spaceName: 'Doomed', spaceSnapshot: { id: 'sp-9' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(
      <ProjectActivityButton
        projectId={PID}
        currentUserRole='owner'
        onRestore={onRestore}
        spaceLimitReached
      />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-cap');
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    fireEvent.pointerMove(btn, { pointerType: 'mouse' });
    expect(await screen.findByRole('tooltip', {}, { timeout: 2000 })).toHaveTextContent(
      'Reached the limit of 200 Spaces',
    );
    await user.click(btn);
    expect(onRestore).not.toHaveBeenCalled();
    expect(toastWarningMock).toHaveBeenCalledWith('Reached the limit of 200 Spaces');
  });

  it('does not show the cap reason by itself when the project fills after Restore was hovered', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-hover',
          type: 'space:deleted',
          spaceId: 'sp-9',
          payload: { spaceName: 'Doomed', spaceSnapshot: { id: 'sp-9' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    const view = render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={vi.fn()} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-hover');
    fireEvent.pointerMove(btn, { pointerType: 'mouse' });
    // Past the provider's default 700ms open delay, so the hover really opens it.
    await new Promise((resolve) => setTimeout(resolve, 800));
    fireEvent.pointerLeave(btn, { pointerType: 'mouse' });

    view.rerender(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={vi.fn()} spaceLimitReached />,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('reads the Restore button busy while the restore is in flight, and settles after it lands', async () => {
    let land!: () => void;
    const onRestore = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          land = resolve;
        }),
    );
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-4',
          type: 'space:deleted',
          spaceId: 'sp-4',
          payload: { spaceName: 'Doomed', spaceSnapshot: { id: 'sp-4' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={onRestore} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-4');
    await user.click(btn);

    await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'));
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    land();
    await waitFor(() => expect(btn).not.toHaveAttribute('aria-busy'));
  });

  it('keeps the Restore button waiting until the refetched feed shows the row restored', async () => {
    const deleted = entry({
      id: 'del-6',
      type: 'space:deleted',
      spaceId: 'sp-6',
      payload: { spaceName: 'Back', spaceSnapshot: { id: 'sp-6' } },
    });
    listMock.mockResolvedValue({ items: [deleted], nextCursor: null });
    const onRestore = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={onRestore} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-6');

    let landRefetch!: () => void;
    listMock.mockReturnValue(
      new Promise((resolve) => {
        landRefetch = () => resolve({ items: [{ ...deleted, restored: true }], nextCursor: null });
      }),
    );
    await user.click(btn);

    await waitFor(() => expect(onRestore).toHaveBeenCalledWith('sp-6'));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    expect(btn).toHaveAttribute('aria-busy', 'true');
    landRefetch();
    expect(
      await screen.findByTestId('project-activity-restored-badge-del-6'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('project-activity-restore-del-6')).toBeNull();
  });

  it('keeps the first Restore waiting when a second row is pressed, until its own restore lands', async () => {
    const landers = new Map<string, VoidFunction>();
    const onRestore = vi.fn(
      (spaceId: string) =>
        new Promise<void>((resolve) => {
          landers.set(spaceId, resolve);
        }),
    );
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-a',
          type: 'space:deleted',
          spaceId: 'sp-a',
          payload: { spaceName: 'A', spaceSnapshot: { id: 'sp-a' } },
        }),
        entry({
          id: 'del-b',
          type: 'space:deleted',
          spaceId: 'sp-b',
          payload: { spaceName: 'B', spaceSnapshot: { id: 'sp-b' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={onRestore} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const a = await screen.findByTestId('project-activity-restore-del-a');
    const b = screen.getByTestId('project-activity-restore-del-b');
    await user.click(a);
    await user.click(b);

    await waitFor(() => expect(b).toHaveAttribute('aria-busy', 'true'));
    expect(a).toHaveAttribute('aria-busy', 'true');
    landers.get('sp-a')?.();
    await waitFor(() => expect(a).not.toHaveAttribute('aria-busy'));
    expect(b).toHaveAttribute('aria-busy', 'true');
    landers.get('sp-b')?.();
    await waitFor(() => expect(b).not.toHaveAttribute('aria-busy'));
  });

  it('settles the Restore button after a refused restore without leaving a rejection behind', async () => {
    // The host has already told the user (`callRpc` toasts before it
    // throws); the button only has to come back.
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const onRestore = vi.fn(() => Promise.reject(new Error('refused')));
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-5',
          type: 'space:deleted',
          spaceId: 'sp-5',
          payload: { spaceName: 'Refused', spaceSnapshot: { id: 'sp-5' } },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(
      <ProjectActivityButton projectId={PID} currentUserRole='owner' onRestore={onRestore} />,
    );
    await user.click(screen.getByTestId('project-activity-trigger'));
    const btn = await screen.findByTestId('project-activity-restore-del-5');
    await user.click(btn);

    await waitFor(() => expect(btn).not.toHaveAttribute('aria-busy'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('replaces Restore with a disabled restored badge when the row is consumed', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-2',
          type: 'space:deleted',
          spaceId: 'sp-9',
          restored: true,
          payload: { spaceName: 'Back' },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} currentUserRole='owner' />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    expect(
      await screen.findByTestId('project-activity-restored-badge-del-2'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('project-activity-restore-del-2')).toBeNull();
  });

  it('hides Restore for non-owner viewers', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'del-3',
          type: 'space:deleted',
          spaceId: 'sp-9',
          payload: { spaceName: 'Doomed' },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} currentUserRole='viewer' />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-del-3');
    expect(screen.queryByTestId('project-activity-restore-del-3')).toBeNull();
  });

  it('the activity:new stateless signal invalidates the feed (refetch)', async () => {
    type StatelessCb = (data: { payload: string }) => void;
    const listeners = new Map<string, StatelessCb>();
    const provider = {
      on: vi.fn((event: string, cb: (data: { payload: string }) => void) => {
        listeners.set(event, cb);
      }),
      off: vi.fn(),
    } as unknown as import('@hocuspocus/provider').HocuspocusProvider;
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} provider={provider} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));

    listeners.get('stateless')?.({
      payload: JSON.stringify({ t: 'activity:new', projectId: PID }),
    });
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));

    // Foreign / non-JSON stateless traffic is ignored.
    listeners.get('stateless')?.({ payload: 'not-json' });
    listeners.get('stateless')?.({
      payload: JSON.stringify({ t: 'activity:new', projectId: 'other' }),
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(listMock).toHaveBeenCalledTimes(2);
  });
});

it('reads the feed once more when a row lands while the panel is still loading it', async () => {
  let listener: (data: { payload: string }) => void = () => {};
  const provider = { on: vi.fn((_event: string, next: typeof listener) => { listener = next; }), off: vi.fn() } as unknown as import('@hocuspocus/provider').HocuspocusProvider;
  let answer: (value: { items: never[]; nextCursor: null }) => void = () => {};
  listMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  render(<ProjectActivityButton projectId={PID} provider={provider} />);
  await userEvent.click(screen.getByTestId('project-activity-trigger'));
  listener({ payload: JSON.stringify({ t: 'activity:new', projectId: PID }) });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(listMock).toHaveBeenCalledTimes(1);
  answer({ items: [], nextCursor: null });
  await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
});

describe('entryMessage for a member who left', () => {
  it('reads as leaving when the member removed themselves, and as removal otherwise', () => {
    const left = entryMessage(
      entry({ type: 'member:removed', actorUserId: 'u-1', payload: { previousRole: 'editor', targetUserId: 'u-1' } }),
    );
    expect(left.key).toBe('activity.type.memberLeft');
    expect(left.params).toHaveProperty('actor');
    const removed = entryMessage(
      entry({ type: 'member:removed', actorUserId: 'u-owner', payload: { previousRole: 'editor', targetUserId: 'u-1' } }),
    );
    expect(removed.key).toBe('activity.type.memberRemoved');
  });

  it('draws a leave with a neutral dot and a removal with the error dot', () => {
    const payload = { previousRole: 'editor', targetUserId: 'u-1' };
    expect(entryDotClass(entry({ type: 'member:removed', actorUserId: 'u-1', payload }))).toBe('bg-muted-foreground');
    expect(entryDotClass(entry({ type: 'member:removed', actorUserId: 'u-owner', payload }))).toBe(
      'bg-status-error-border',
    );
  });
});

// inner#2291, inner#2384: a role change names the role as the catalog of the interface language does
// (packages/web/AGENTS.md#interface-text-reads-in-the-interface-language), never the stored lowercase value.
describe('a member role change in the feed', () => {
  const ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;

  it('names the new role as the product does, in every locale', () => {
    const problems: string[] = [];
    try {
      for (const [tag] of LOCALE_CATALOGS) {
        setLocale(tag);
        for (const role of ROLES) {
          const name = t(`role.${role}`);
          const msg = entryMessage(entry({ type: 'member:role-changed', payload: { role, targetUserId: 'u-2' } }));
          const rendered = t(msg.key, msg.params);
          if (!rendered.includes(name) || new RegExp(`(^|[^A-Za-z])${role}([^A-Za-z]|$)`).test(rendered)) {
            problems.push(`${tag} ${role}: ${rendered}`);
          }
        }
      }
    } finally {
      setLocale('en');
    }
    expect(problems).toEqual([]);
  });

  it('shows a change to Commenter as Commenter on the feed row', async () => {
    listMock.mockResolvedValue({
      items: [entry({ id: 'r-1', type: 'member:role-changed', payload: { role: 'commenter', targetUserId: 'u-2' } })],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    const row = await screen.findByTestId('project-activity-entry-r-1');
    expect(row).toHaveTextContent('Yuki changed a member\'s role to Commenter');
  });
});

describe('entryMessage specificity (#1622)', () => {
  it('asset:uploaded → kind-specific key, generic fallback for file / none', () => {
    const key = (kind: string): string =>
      entryMessage(entry({ type: 'asset:uploaded', payload: { fileUrl: 'x', kind } })).key;
    expect(key('image')).toBe('activity.type.assetUploadedImage');
    expect(key('video')).toBe('activity.type.assetUploadedVideo');
    expect(key('audio')).toBe('activity.type.assetUploadedAudio');
    expect(key('file')).toBe('activity.type.assetUploaded');
  });

  it('asset:uploaded of a 3D model → names the model as the user called it (inner#1690)', () => {
    const message = entryMessage(entry({ type: 'asset:uploaded', payload: { fileUrl: 'x', kind: 'file', model: { name: 'Barn lamp' } } }));
    expect(message.key).toBe('activity.type.assetUploadedModel');
    expect(message.params).toMatchObject({ name: 'Barn lamp' });
    expect(message.params).toHaveProperty('actor');
  });

  it('generation:succeeded → kind-specific key; toolName still wins; generic fallback', () => {
    expect(
      entryMessage(entry({ type: 'generation:succeeded', payload: { source: 'task', kind: 'image' } })).key,
    ).toBe('activity.type.generationSucceededImage');
    expect(
      entryMessage(entry({ type: 'generation:succeeded', payload: { source: 'task', kind: 'audio' } })).key,
    ).toBe('activity.type.generationSucceededAudio');
    // A mini-tool with a tool name keeps its tool message (kind is secondary).
    expect(
      entryMessage(
        entry({ type: 'generation:succeeded', payload: { source: 'mini_tool', toolName: 'crop', kind: 'image' } }),
      ).key,
    ).toBe('activity.type.generationSucceededTool');
    // Non-media generation (understand) → generic.
    expect(
      entryMessage(entry({ type: 'generation:succeeded', payload: { source: 'understand' } })).key,
    ).toBe('activity.type.generationSucceeded');
  });

  // inner#888 §7.7: the action follows the payload's own source, and a tool
  // the registry knows is named as its menu row names it.
  it('names a registered tool by its label, an unknown one as stored', () => {
    const msg = entryMessage(
      entry({ type: 'generation:succeeded', payload: { source: 'mini_tool', toolName: 'image.upscale' } }),
    );
    expect(msg).toMatchObject({ key: 'activity.type.generationSucceededTool', params: { toolName: 'Upscale' } });
    expect(
      entryMessage(entry({ type: 'generation:succeeded', payload: { source: 'mini_tool', toolName: 'crop' } })).params
        .toolName,
    ).toBe('crop');
  });

  it('describes a browser tool upload as the tool, not as an upload', () => {
    const msg = entryMessage(
      entry({ type: 'asset:uploaded', payload: { source: 'mini_tool', toolName: 'image.rotate', kind: 'image' } }),
    );
    expect(msg).toMatchObject({ key: 'activity.type.generationSucceededTool', params: { toolName: 'Rotate & flip' } });
  });

  it('specific keys keep the {actor} param', () => {
    expect(
      entryMessage(
        entry({ actorName: 'Ada', type: 'asset:uploaded', payload: { kind: 'video', fileUrl: 'x' } }),
      ).params.actor,
    ).toBe('Ada');
  });
});

describe('entryMedia (#1622)', () => {
  it('returns preview media for uploaded / generated image·video·audio', () => {
    expect(
      entryMedia(entry({ type: 'asset:uploaded', payload: { fileUrl: 'https://x/a.png', kind: 'image' } })),
    ).toEqual({ kind: 'image', src: 'https://x/a.png' });
    expect(
      entryMedia(
        entry({
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'video', fileUrl: 'https://x/v.mp4', thumbnailUrl: 'https://x/c.jpg' },
        }),
      ),
    ).toEqual({ kind: 'video', src: 'https://x/v.mp4', poster: 'https://x/c.jpg' });
    expect(
      entryMedia(
        entry({ type: 'generation:succeeded', payload: { source: 'task', kind: 'audio', fileUrl: 'https://x/s.mp3' } }),
      ),
    ).toEqual({ kind: 'audio', src: 'https://x/s.mp3' });
  });

  it('returns null for non-media rows (file kind, missing url, space / failed)', () => {
    expect(entryMedia(entry({ type: 'asset:uploaded', payload: { fileUrl: 'x', kind: 'file' } }))).toBeNull();
    // No fileUrl → no preview src.
    expect(entryMedia(entry({ type: 'generation:succeeded', payload: { source: 'task', kind: 'image' } }))).toBeNull();
    expect(entryMedia(entry({ type: 'space:created', payload: { spaceName: 'M' } }))).toBeNull();
    expect(entryMedia(entry({ type: 'generation:failed', payload: { source: 'task' } }))).toBeNull();
  });

  it('poster only for video (audio / image ignore thumbnailUrl)', () => {
    expect(
      entryMedia(
        entry({ type: 'generation:succeeded', payload: { source: 'task', kind: 'audio', fileUrl: 'x', thumbnailUrl: 'y' } }),
      ),
    ).toEqual({ kind: 'audio', src: 'x' });
  });
});

describe('activity feed row: thumbnail + credits (#1622)', () => {
  it('a media generation row shows a thumbnail and the credits it cost', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'g-1',
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'image', fileUrl: 'https://x/i.png', credits: 1.5 },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-g-1');
    expect(screen.getByTestId('project-activity-thumb-g-1')).toBeInTheDocument();
    expect(screen.getByTestId('project-activity-credits-g-1')).toHaveTextContent('1.5');
  });

  it('shows the credits to at most two decimals, rounded up (inner#1666)', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'g-2',
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'image', fileUrl: 'https://x/i.png', credits: 3.4512 },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-g-2');
    expect(screen.getByTestId('project-activity-credits-g-2')).toHaveTextContent(/^3\.46$/);
  });

  // inner#1743: delivered before its upstream billed it, the run shows what is known so far.
  it('marks a generation still being billed, its known part as a lower bound', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'p-1',
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'image', fileUrl: 'https://x/i.png', credits: 12.5, billing: 'pending' },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-p-1');
    expect(screen.getByTestId('project-activity-credits-p-1')).toHaveTextContent(/^≥ 12\.5Billing$/);
  });

  it('sets each name in a row apart from the words around it (inner#2466)', async () => {
    listMock.mockResolvedValue({
      items: [entry({ id: 's-1', actorName: 'ليلى', type: 'space:renamed', payload: { oldSpaceName: 'Draft 2', spaceName: 'لوحة القصة' } })],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    const row = await screen.findByTestId('project-activity-entry-s-1');
    expect(row).toHaveTextContent('ليلى renamed space Draft 2 to لوحة القصة');
    expect(setApart(row)).toEqual(['ليلى', 'Draft 2', 'لوحة القصة']);
  });

  it('plain rows (space / member) have no thumbnail and no credits', async () => {
    listMock.mockResolvedValue({
      items: [entry({ id: 's-1', type: 'space:created', payload: { spaceName: 'Main' } })],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-s-1');
    expect(screen.queryByTestId('project-activity-thumb-s-1')).toBeNull();
    expect(screen.queryByTestId('project-activity-credits-s-1')).toBeNull();
  });

  it('credits shows 0 for a free generation but stays hidden for uploads (INV-8)', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'z-1',
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'image', fileUrl: 'https://x/i.png', credits: 0 },
        }),
        entry({ id: 'u-1', type: 'asset:uploaded', payload: { fileUrl: 'https://x/u.png', kind: 'image' } }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-z-1');
    expect(screen.getByTestId('project-activity-credits-z-1')).toHaveTextContent('0');
    // An upload records no cost → no credits chip.
    expect(screen.queryByTestId('project-activity-credits-u-1')).toBeNull();
    // But an upload IS a media row → it still gets a thumbnail.
    expect(screen.getByTestId('project-activity-thumb-u-1')).toBeInTheDocument();
  });
});

describe('activity feed: failure icon + trigger icon (#1820 polish)', () => {
  it('generation:failed row shows a 46px red AlertCircle box (matching node history), not an inline warning', async () => {
    listMock.mockResolvedValue({
      items: [entry({ id: 'x-1', type: 'generation:failed', payload: { source: 'task' } })],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-x-1');
    const box = screen.getByTestId('project-activity-failed-icon-x-1');
    // node-history parity: a 46px box, red (error), with an icon inside
    expect(box.className).toContain('h-[46px]');
    expect(box.className).toContain('text-status-error');
    expect(box.querySelector('svg')).not.toBeNull();
    // no leftover orange inline warning
    expect(box.className).not.toContain('text-status-warning-foreground');
  });

  it('the trigger uses the Activity icon, not the old History clock', () => {
    render(<ProjectActivityButton projectId={PID} />);
    const svg = screen.getByTestId('project-activity-trigger').querySelector('svg');
    expect(svg?.getAttribute('class') || '').toMatch(/activity/i);
  });
});

describe('relativeTime', () => {
  it('dates an entry older than a year by the day of the user', () => {
    const real = process.env['TZ'];
    try {
      process.env['TZ'] = 'Asia/Shanghai';
      const now = Date.parse('2026-10-03T00:00:00.000Z');
      // 23:00 UTC on 2 April 2025 is already 3 April in Shanghai.
      const then = Date.parse('2025-04-02T23:00:00.000Z');
      expect(relativeTime(then, now)).toEqual({
        key: 'activity.relative.isoDate',
        params: { date: '2025-04-03' },
      });
    } finally {
      if (real === undefined) delete process.env['TZ'];
      else process.env['TZ'] = real;
    }
  });

  const NOW = 1_780_900_000_000;

  it('buckets minutes / hours / days', () => {
    expect(relativeTime(NOW - 30_000, NOW).key).toBe('activity.relative.justNow');
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toEqual({
      key: 'activity.relative.minutesAgo',
      params: { count: 5 },
    });
    expect(relativeTime(NOW - 3 * 3_600_000, NOW).key).toBe('activity.relative.hoursAgo');
    expect(relativeTime(NOW - 3 * 86_400_000, NOW).key).toBe('activity.relative.daysAgo');
  });

  // The same guard the conversation list carries, for the same reason: this
  // function hands its caller a key as data, and nothing static can see keys
  // that never appear inside a `t("literal")` call. The chat copy of this
  // function shipped naming `chat.relative.isoDate` with no catalog answering
  // it; these keys all resolve today, and this is what says so tomorrow.
  it('renders to real text in every locale, in every branch', () => {
    const EVERY_KEY: Record<RelativeTime['key'], true> = {
      'activity.relative.justNow': true,
      'activity.relative.minutesAgo': true,
      'activity.relative.hoursAgo': true,
      'activity.relative.yesterday': true,
      'activity.relative.daysAgo': true,
      'activity.relative.weeksAgo': true,
      'activity.relative.monthsAgo': true,
      'activity.relative.isoDate': true,
    };
    const branches = [
      relativeTime(NOW - 30_000, NOW),
      relativeTime(NOW - 5 * 60_000, NOW),
      relativeTime(NOW - 3 * 3_600_000, NOW),
      relativeTime(NOW - 26 * 3_600_000, NOW),
      relativeTime(NOW - 3 * 86_400_000, NOW),
      relativeTime(NOW - 10 * 86_400_000, NOW),
      relativeTime(NOW - 60 * 86_400_000, NOW),
      relativeTime(NOW - 400 * 86_400_000, NOW),
      // Nine return sites, eight keys: this one and the 400-day case both name
      // `isoDate`, with different params. Walking only one of them would leave
      // the other free to name a param the catalogs do not carry.
      relativeTime(Number.NaN, NOW),
    ];
    expect(new Set(branches.map((b) => b.key))).toEqual(
      new Set(Object.keys(EVERY_KEY)),
    );
    // The Set is blind to a duplicate being deleted: drop the NaN case and the
    // eight keys still all appear. The count is what notices.
    expect(branches).toHaveLength(9);

    expectEveryLocaleRenders(branches);
  });
});

describe('how the feed draws a row', () => {
  it('draws each row as its own block, with no rule between them', async () => {
    listMock.mockResolvedValue({
      items: [
        entry({ id: 'a-1', type: 'space:created', payload: { spaceName: 'Main' } }),
        entry({ id: 'a-2', type: 'space:created', payload: { spaceName: 'Teaser' } }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-a-1');
    expectGappedList(screen.getByTestId('project-activity-list'));
    expectStandaloneRow(screen.getByTestId('project-activity-entry-a-1'));
    expectStandaloneRow(screen.getByTestId('project-activity-entry-a-2'));
  });

  it('leaves rows unlit under the pointer — the row itself is not a target', async () => {
    // This panel has no notion of chosen or current, and the only thing that
    // can be pressed is the Restore button at a row's end (user 2026-09-12).
    listMock.mockResolvedValue({
      items: [entry({ id: 'a-1', type: 'space:created', payload: { spaceName: 'Main' } })],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    expectInertRow(await screen.findByTestId('project-activity-entry-a-1'));
  });
});

describe('activity feed row: the thumbnail shows the stored preview (inner#1320)', () => {
  beforeEach(() => {
    resetPreviewRecords();
  });

  it('a stored image renders its preview address in the row thumbnail', async () => {
    const stored =
      'https://resource-dev.breatic.cc/image/2026-09-30/1_18f58aed-b802-4243-a8ea-02d377de9679.png';
    listMock.mockResolvedValue({
      items: [
        entry({
          id: 'g-1',
          type: 'generation:succeeded',
          payload: { source: 'task', kind: 'image', fileUrl: stored, credits: 1.5 },
        }),
      ],
      nextCursor: null,
    });
    const user = userEvent.setup();
    render(<ProjectActivityButton projectId={PID} />);
    await user.click(screen.getByTestId('project-activity-trigger'));
    await screen.findByTestId('project-activity-entry-g-1');
    const img = screen.getByTestId('project-activity-thumb-g-1').querySelector('img');
    expect(img?.getAttribute('src')).toBe(`${stored}.preview.webp`);
  });
});

describe('a role change names the role the way the member list does (inner#2384)', () => {
  it('reads the role code in the interface language', () => {
    setLocale('zh-CN');
    try {
      expect(entryMessage(entry({ type: 'member:role-changed', payload: { role: 'editor' } })).params?.['role']).toBe('编辑者');
    } finally {
      setLocale('en');
    }
  });
});

// The next page asked for here used to cancel the re-read a new row had started.
it('lets a re-read end before the end of the list loads the next page, so a new row is not lost (inner#1045)', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(): void { queueMicrotask(() => this.report([{ isIntersecting: true }])); }
    disconnect(): void {}
  });
  const reads: { cursor: string | undefined; answer: (page: unknown) => void }[] = [];
  listMock.mockImplementation((_project: string, cursor: string | undefined) => new Promise((resolve) => { reads.push({ cursor, answer: resolve }); }));
  const client = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
  rtlRender(<QueryClientProvider client={client}><TooltipProvider><ProjectActivityButton projectId={PID} /></TooltipProvider></QueryClientProvider>);
  await userEvent.click(screen.getByTestId('project-activity-trigger'));
  await waitFor(() => expect(reads).toHaveLength(1));
  act(() => reads[0]!.answer({ items: [entry({ id: 'old' })], nextCursor: 'c' }));
  await waitFor(() => expect(reads).toHaveLength(2));

  act(() => { void client.invalidateQueries({ queryKey: ['project-activities', PID] }); });
  await waitFor(() => expect(reads.length).toBeGreaterThan(2));
  act(() => reads[2]!.answer({ items: [entry({ id: 'new' }), entry({ id: 'old' })], nextCursor: 'c' }));
  await waitFor(() => expect(reads.at(-1)!.cursor).toBe('c'));
  act(() => reads.at(-1)!.answer({ items: [entry({ id: 'older' })], nextCursor: null }));
  await screen.findByTestId('project-activity-entry-older');
  expect(screen.getByTestId('project-activity-entry-new')).toBeInTheDocument();
});

describe('the end of the activity list (inner#1045)', () => {
  /** Whether the end of the list is in view as it starts being watched. */
  let inView = true;
  beforeEach(() => {
    inView = true;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void { queueMicrotask(() => this.report([{ isIntersecting: inView }])); }
      disconnect(): void {}
    });
  });

  /**
   * Show the button and open its panel.
   * @returns The user.
   */
  async function openPanel(): Promise<ReturnType<typeof userEvent.setup>> {
    const client = new AppQueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    rtlRender(<QueryClientProvider client={client}><TooltipProvider><ProjectActivityButton projectId={PID} /></TooltipProvider></QueryClientProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('project-activity-trigger'));
    return user;
  }

  it('loads older rows in a panel opened again right after it was closed', async () => {
    inView = false;
    listMock.mockImplementation((_project: string, cursor: string | undefined) => Promise.resolve(cursor === undefined
      ? { items: [entry({ id: 'first' })], nextCursor: 'c' }
      : { items: [entry({ id: 'older' })], nextCursor: null }));
    const user = await openPanel();
    await screen.findByTestId('project-activity-entry-first');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('project-activity-sheet')).toBeNull());
    inView = true;
    await user.click(screen.getByTestId('project-activity-trigger'));
    expect(await screen.findByTestId('project-activity-entry-older')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it('asks once for a page that does not arrive, says so, and asks again on the button', async () => {
    // Fails after a while, as a request does: only then does the list see the read begin and end.
    listMock.mockResolvedValueOnce({ items: [entry({ id: 'first' })], nextCursor: 'c' }).mockImplementation(() => new Promise((_, reject) => { setTimeout(() => reject(new Error('down')), 5); }));
    const user = await openPanel();
    const failed = await screen.findByTestId('project-activity-page-error');
    expect(failed).toHaveTextContent(t('common.nextPageError'));
    await act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
    expect(listMock).toHaveBeenCalledTimes(2);
    listMock.mockResolvedValue({ items: [entry({ id: 'older' })], nextCursor: null });
    await user.click(within(failed).getByRole('button', { name: t('pageLoadError.retry') }));
    expect(await screen.findByTestId('project-activity-entry-older')).toBeInTheDocument();
    expect(screen.queryByTestId('project-activity-page-error')).toBeNull();
  });

  it('says a feed that could not be read could not be, not that nothing happened', async () => {
    listMock.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ items: [entry({ id: 'first' })], nextCursor: null });
    const user = await openPanel();
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent(t('activity.loadFailed'));
    expect(screen.queryByText(t('activity.empty'))).toBeNull();
    await user.click(within(failed).getByRole('button', { name: t('pageLoadError.retry') }));
    expect(await screen.findByTestId('project-activity-entry-first')).toBeInTheDocument();
  });
});
