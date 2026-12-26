// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One row of the node's task list (#186 §7.1).
 *
 * What a row says and what it offers both come from the state it is in. The
 * two conditional buttons are driven from outside — the File this session
 * holds, and the result the task left behind — so the row can be rendered in
 * every combination without a canvas around it.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The ceiling a reading refuses against reaches this row through the same
// cache the browser's own gate reads, which a test has no canvas to warm.
vi.mock('@web/data/api/canvas', () => ({
  getCachedUnderstandMaxBytes: vi.fn(() => null),
}));

import type { NodeTaskEntry } from '@breatic/shared';
import { getCachedUnderstandMaxBytes } from '@web/data/api/canvas';
import { CollaboratorNamesProvider } from '@web/features/collab-editor/collaborator-names-context';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { TaskRow } from '@web/spaces/canvas/tasks/TaskRow';
import { useCurrentUserStore } from '@web/stores/current-user';
import { rowBoxWith, sidesTurnedByWords } from '@web/test-utils/__tests__/own-direction-layout';

afterEach(cleanup);

const OPENED = '2026-09-04T10:00:00.000Z';
/** Ten minutes past the instant every task below opened. */
const NOW = Date.parse(OPENED) + 10 * 60 * 1000;

/**
 * A task row entry, defaulted to a running upload.
 * @param over - Fields to override.
 * @returns The entry.
 */
function entry(over: Partial<NodeTaskEntry> = {}): NodeTaskEntry {
  return {
    id: 't-1',
    taskId: null,
    projectId: 'p-1',
    spaceId: 's-1',
    nodeId: 'n-1',
    kind: 'upload',
    action: 'upload',
    status: 'running',
    startedByUserId: 'u-1',
    startedAt: OPENED,
    settledAt: null,
    budgetMs: 30 * 60 * 1000,
    label: 'holiday.mp4',
    errorMessage: null,
    nodeHistoryId: null,
    content: null,
    coverUrl: null,
    mediaWidth: null,
    mediaHeight: null,
    duration: null,
    mimeType: null,
    size: null,
    ...over,
  };
}

/**
 * Render one row with a roster that names `u-1`.
 * @param over - Entry overrides.
 * @param props - Row props beyond the entry.
 * @param props.canRetry - Whether the failed task can run again.
 * @param props.readOnly - Whether this user may write.
 * @param props.onView - Open the node's history at this task's result.
 * @param props.onRetry - Send the stashed File again.
 * @param props.onDismiss - Drop the row.
 * @param props.medium - What the host node holds, for a refusal's format list.
 * @param props.retrying - Whether this row's Retry waits for the server.
 * @param props.dismissing - Whether this row's Finish or Clear waits for the server.
 * @param names - Roster, defaulting to one named person.
 */
function renderRow(
  over: Partial<NodeTaskEntry> = {},
  props: {
    canRetry?: boolean;
    readOnly?: boolean;
    onView?: (id: string) => void;
    onRetry?: (id: string) => void;
    onDismiss?: (id: string) => void;
    medium?: 'image' | 'video' | 'audio';
    retrying?: boolean;
    dismissing?: boolean;
  } = {},
  names: Record<string, string> = { 'u-1': 'Ada' },
): void {
  render(
    <TooltipProvider>
      <CollaboratorNamesProvider
        value={{ resolve: (userId: string) => names[userId] ?? null, members: [] }}
      >
        <TaskRow
          entry={entry(over)}
          now={NOW}
          canRetry={props.canRetry ?? false}
          readOnly={props.readOnly ?? false}
          retrying={props.retrying ?? false}
          dismissing={props.dismissing ?? false}
          onView={props.onView ?? ((): void => {})}
          onRetry={props.onRetry ?? ((): void => {})}
          onDismiss={props.onDismiss ?? ((): void => {})}
          {...(props.medium !== undefined && { medium: props.medium })}
        />
      </CollaboratorNamesProvider>
    </TooltipProvider>,
  );
}

describe('TaskRow', () => {
  it('names the task and who started it', () => {
    renderRow();

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent('holiday.mp4');
    expect(row).toHaveTextContent('Ada');
  });

  // inner#1968 visual round 2: what the task acted on keeps its width; a long starter name is cut and shown whole under the pointer.
  it('cuts a long starter name before what the task acted on, and shows it whole under the pointer', async () => {
    const long = 'alexandria-montgomery-fitzwilliam-the-third';
    renderRow({}, {}, { 'u-1': long });
    const starter = screen.getByText(long);
    expect(starter.closest('.truncate')).not.toBeNull();
    expect(starter.closest('.max-w-28')).not.toBeNull();
    await userEvent.hover(starter);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(long);
  });

  // The box that cuts a name takes the name's direction, so in Arabic a Latin one is cut at its end, not its beginning.
  it('cuts what the task acted on and its starter in their own direction (inner#2466)', () => {
    renderRow({}, {}, { 'u-1': 'Alexandra Montgomery-Smith' });
    for (const name of ['holiday.mp4', 'Alexandra Montgomery-Smith']) {
      expect(screen.getByText(name).closest('.truncate'), name).toHaveAttribute('dir', 'auto');
    }
  });

  // A side class on the name follows the name: a Latin one left the row's end in Arabic, an Arabic one left it in English.
  it('keeps the starter at the end of the row whatever script the name is in (inner#2466)', () => {
    renderRow({}, {}, { 'u-1': 'ليلى' });
    expect.soft(sidesTurnedByWords(screen.getByTestId('node-task-row'))).toEqual([]);
    expect(rowBoxWith(screen.getByText('ليلى'), /^ms-auto$/)).not.toBeNull();
  });

  // inner#1968 visual round 3: what the task acted on takes its width before the starter.
  it('lets the starter give way before what the task acted on', () => {
    renderRow({}, {}, { 'u-1': 'alexandria-montgomery-fitzwilliam-the-third' });
    // jsdom lays nothing out: the name never shrinks and stops 3rem short, the 40px floor the starter keeps plus the gap.
    const detail = screen.getByTestId('task-detail').parentElement!;
    expect(detail).toHaveClass('shrink-0', 'max-w-[calc(100%-3rem)]');
    const starter = screen.getByText('alexandria-montgomery-fitzwilliam-the-third');
    expect(starter.closest('.truncate')).not.toBeNull();
    expect(starter.closest('.max-w-28')).toHaveClass('min-w-10');
  });

  // inner#1968 visual round 3: the user's own task says "You", as the 3D task list does.
  it('says You for a task the user started', () => {
    useCurrentUserStore.getState().setUser({ id: 'u-1', name: 'Ada', email: 'ada@x.test', personalStudio: null, membershipTier: 'team' });
    try {
      renderRow();
      const row = screen.getByTestId('node-task-row');
      expect(row).toHaveTextContent('You');
      expect(row).not.toHaveTextContent('Ada');
    } finally {
      useCurrentUserStore.getState().clear();
    }
  });

  // inner#1968 visual round 3: a cut-short file or model name shows whole under the pointer.
  it('shows what the task acted on whole under the pointer', async () => {
    const long = 'brand-hero-final-v3-approved-by-client-2026.mp4';
    renderRow({ label: long });
    await userEvent.hover(screen.getByTestId('task-detail'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(long);
  });

  it('opens with a badge naming the kind, then what it acted on, in every state', () => {
    // inner#1454: the user tells an upload from a generation from a tool
    // run by the badge alone, whatever state the row is in.
    for (const status of ['running', 'done', 'failed', 'expired'] as const) {
      renderRow({ status, settledAt: status === 'running' ? null : OPENED });
      expect(screen.getByTestId('task-kind')).toHaveTextContent('Upload');
      expect(screen.getByTestId('task-detail')).toHaveTextContent('holiday.mp4');
      cleanup();
    }
  });

  it('badges a mini-tool by its own name and leaves nothing after it', () => {
    renderRow({ kind: 'mini_tool', action: 'mini_tool', label: 'image.upscale' });

    expect(screen.getByTestId('task-kind')).toHaveTextContent('Upscale');
    expect(screen.queryByTestId('task-detail')).toBeNull();
  });

  it('draws the badge the history panel draws', () => {
    renderRow();

    expect(screen.getByTestId('task-kind').className).toContain('border border-border');
  });

  it('still renders a row whose starter the roster cannot name', () => {
    // A person who left the project is gone from the roster, and their tasks
    // outlive them. Dropping the row would hide a running task.
    renderRow({}, {}, {});

    expect(screen.getByTestId('node-task-row')).toHaveTextContent(
      'holiday.mp4',
    );
  });

  it('counts a running task up and says nothing of its allowance', () => {
    // The two-hour allowance is a backstop, not progress (inner#1454).
    renderRow();

    expect(screen.getByTestId('task-elapsed')).toHaveTextContent('10:00');
    expect(screen.getByTestId('node-task-row')).not.toHaveTextContent('20:00');
  });

  it('offers nothing while it runs', () => {
    renderRow();

    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('offers only marking a done task read, its result already on the node', async () => {
    const onDismiss = vi.fn();
    renderRow(
      {
        status: 'done',
        settledAt: '2026-09-04T10:05:00.000Z',
        nodeHistoryId: 'h-1',
        content: 'https://cdn.example/holiday.mp4',
      },
      { onDismiss },
    );

    expect(screen.queryByTestId('task-action-replace')).toBeNull();
    const finish = screen.getByTestId('task-action-finish');
    expect(finish).toHaveTextContent('Mark read');
    await userEvent.click(finish);

    expect(onDismiss).toHaveBeenCalledWith('t-1');
  });

  it('shows why a failure failed', () => {
    renderRow({ status: 'failed', errorMessage: 'The connection dropped.' });

    expect(screen.getByTestId('node-task-row')).toHaveTextContent(
      'The connection dropped.',
    );
  });

  it('keeps a lone word off the last line of why it ended', () => {
    renderRow({ status: 'failed', errorMessage: 'The connection dropped.' });

    expect(screen.getByText('The connection dropped.').className).toContain('text-pretty');
  });

  it('says a cause we recognise in the user’s own language', () => {
    // The row is read by whoever opens the list, so a cause this product
    // knows travels as a code and becomes a sentence here. A sentence written
    // where the failure happened is frozen into whatever language that server
    // or that requester was in.
    renderRow({ status: 'failed', errorMessage: 'over_cap' });

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent(
      'This file is larger than uploads are allowed to be.',
    );
    expect(row).not.toHaveTextContent('over_cap');
  });

  // The browser's own two gates say the number and list the formats before
  // anything is built. A node restored from history carries neither type nor
  // size, so those gates stay silent and the run is what refuses — landing
  // the user on this row, which has to say as much as the toast would.
  it('names the ceiling a reading refused this file against', () => {
    vi.mocked(getCachedUnderstandMaxBytes).mockReturnValue(20 * 1024 * 1024);
    renderRow(
      { status: 'failed', errorMessage: 'understand_over_cap' },
      { medium: 'video' },
    );

    expect(screen.getByTestId('node-task-row')).toHaveTextContent('20 MiB');
  });

  // The ceiling rides on knobs fetched after mount. A row rendered before
  // they land drops that clause rather than printing a blank where a number
  // belongs.
  it('says the refusal without a number when the ceiling has not loaded', () => {
    vi.mocked(getCachedUnderstandMaxBytes).mockReturnValue(null);
    renderRow(
      { status: 'failed', errorMessage: 'understand_over_cap' },
      { medium: 'video' },
    );

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent('Larger than a reading takes.');
    expect(row).not.toHaveTextContent('{limit}');
  });

  // A refusal names the file it happened to and what that file is in (user
  // 2026-09-20). This row sits on the text node a reading writes to, which
  // holds no file of its own — so the run wrote both down beside the cause,
  // the name off the address it was handed and the type off what it judged.
  it('names the file a reading refused and what it was in', () => {
    renderRow({
      status: 'failed',
      errorMessage: JSON.stringify({
        reason: 'understand_unsupported_type',
        file: '1758_a1b2.aiff',
        type: 'AIFF',
      }),
    });

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent(
      'Cannot understand this file type (1758_a1b2.aiff, AIFF).',
    );
    expect(row).not.toHaveTextContent('PNG');
  });

  // Every row written before a cause carried anything, and every cause that
  // still carries nothing, is the bare code it has always been.
  it('says the sentence without a clause when the cause carried nothing', () => {
    renderRow({ status: 'failed', errorMessage: 'understand_unsupported_type' });

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent('Cannot understand this file type.');
    expect(row).not.toHaveTextContent('(');
  });

  it('offers a retry only while this session still holds the File', async () => {
    const onRetry = vi.fn();
    renderRow({ status: 'failed' }, { canRetry: true, onRetry });
    await userEvent.click(screen.getByTestId('task-action-retry'));
    expect(onRetry).toHaveBeenCalledWith('t-1');

    cleanup();
    renderRow({ status: 'failed' }, { canRetry: false });
    expect(screen.queryByTestId('task-action-retry')).toBeNull();
    expect(screen.getByTestId('task-action-clear')).toBeInTheDocument();
  });

  it('spins only the button whose request is out, and leaves the other usable', async () => {
    const onDismiss = vi.fn();
    renderRow({ status: 'failed' }, { canRetry: true, retrying: true, onDismiss });
    expect(screen.getByTestId('task-action-retry')).toHaveAttribute('aria-busy', 'true');
    const clear = screen.getByTestId('task-action-clear');
    expect(clear).not.toHaveAttribute('aria-busy');
    expect(clear).not.toHaveAttribute('aria-disabled');
    await userEvent.click(clear);
    expect(onDismiss).toHaveBeenCalledWith('t-1');

    cleanup();
    renderRow({ status: 'failed' }, { canRetry: true, dismissing: true });
    expect(screen.getByTestId('task-action-clear')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('task-action-retry')).not.toHaveAttribute('aria-busy');
  });

  it('never spins View, whatever is out', () => {
    renderRow(
      { status: 'expired', content: 'https://cdn.example/late.png' },
      { dismissing: true, retrying: true },
    );
    expect(screen.getByTestId('task-action-view')).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('task-action-clear')).toHaveAttribute('aria-busy', 'true');
  });

  it('says an expired task ran out of time', () => {
    renderRow({ status: 'expired', settledAt: '2026-09-04T10:30:00.000Z' });

    expect(screen.getByTestId('node-task-row')).toHaveTextContent(
      'ran out of time',
    );
  });

  it('says so when an expired task’s result arrived after the verdict', () => {
    renderRow({
      status: 'expired',
      settledAt: '2026-09-04T10:30:00.000Z',
      nodeHistoryId: 'h-1',
      content: 'https://cdn.example/late.mp4',
    });

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent('after');
    expect(screen.queryByTestId('task-action-replace')).toBeNull();
  });

  it('opens the late result in history from View', async () => {
    const onView = vi.fn();
    renderRow(
      {
        status: 'expired',
        settledAt: '2026-09-04T10:30:00.000Z',
        nodeHistoryId: 'h-1',
        content: 'https://cdn.example/late.mp4',
      },
      { onView },
    );

    await userEvent.click(screen.getByTestId('task-action-view'));
    expect(onView).toHaveBeenCalledWith('t-1');
    expect(screen.getByTestId('task-action-clear')).toHaveTextContent('Mark read');
  });

  it('shows a running task’s start instant', () => {
    // §7.1 asks a running row for five things, and this is the one that says
    // WHEN. Three uploads on one node otherwise read as three identical rows.
    renderRow({
      status: 'running',
      startedAt: '2026-09-04T18:30:00.000Z',
      settledAt: null,
    });

    const local = new Date('2026-09-04T18:30:00.000Z');
    expect(screen.getByTestId('task-instant')).toHaveTextContent(
      String(local.getDate()),
    );
  });

  it('starts its content on the same line as the panel heading', () => {
    // The panel pads its heading by 12px and its viewport by 6px, so a row
    // padded by 8px begins 2px right of the title above it. The history panel
    // beside this one pads its rows by 6px and lines up.
    renderRow({ status: 'done' });

    expect(screen.getByTestId('node-task-row').className).toContain('px-1.5');
  });

  it('says which instant it is showing', () => {
    // The same slot carries two different facts: a running row shows when the
    // task began, a settled one when it ended. Without the word the user has
    // no way to tell which one is in front of them (user 2026-09-06).
    renderRow({
      status: 'running',
      startedAt: '2026-09-04T18:30:00.000Z',
      settledAt: null,
    });
    expect(screen.getByTestId('task-instant')).toHaveTextContent('Started');

    cleanup();
    renderRow({ status: 'done', settledAt: '2026-09-04T18:30:00.000Z' });
    expect(screen.getByTestId('task-instant')).toHaveTextContent('Ended');
  });

  it('shows a settled task’s end instant in the user’s own day', () => {
    // 2026-09-04T18:30Z is still the 4th in UTC+8 and the 4th in UTC-4, so
    // this asserts the date the user is in rather than a fixed slice of the
    // ISO string.
    renderRow({ status: 'done', settledAt: '2026-09-04T18:30:00.000Z' });

    const local = new Date('2026-09-04T18:30:00.000Z');
    expect(screen.getByTestId('task-instant')).toHaveTextContent(
      String(local.getDate()),
    );
  });
});

describe('a user who cannot write', () => {
  // The flag makes four hops (canvas → container → panel → row → the rule),
  // and any one of them can be hardcoded to false without a type error.
  it('renders a settled row with no buttons at all', () => {
    renderRow(
      { status: 'done', content: 'https://cdn/x.png', settledAt: '2026-09-04T10:05:00.000Z' },
      { readOnly: true },
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('names what we would have taken when a format is refused', () => {
    // Knowing the format is refused leaves the user holding a file with
    // nowhere to go — and this row has no Retry, so the sentence is the only
    // place left to say what would have worked.
    renderRow(
      { status: 'failed', errorMessage: 'unsupported_type' },
      { medium: 'image' },
    );

    expect(screen.getByTestId('node-task-row')).toHaveTextContent(
      'Not a supported format. Images take PNG / JPG / WebP.',
    );
  });

  it('leaves the refusal unqualified when the node holds no listed medium', () => {
    renderRow({ status: 'failed', errorMessage: 'unsupported_type' });

    const row = screen.getByTestId('node-task-row');
    expect(row).toHaveTextContent('Not a supported format.');
    expect(row).not.toHaveTextContent('PNG');
  });
});
