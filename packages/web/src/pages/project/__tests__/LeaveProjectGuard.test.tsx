// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import {
  LeaveProjectGuard,
  shouldBlockLeave,
} from '@web/pages/project/LeaveProjectGuard';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { getRunning, resetRunOnceForTests, runOnce } from '@web/stores/task-actions-in-flight';

// Controllable blocker + captured condition — no real router needed.
const blocker = vi.hoisted(() => ({
  state: 'unblocked',
  proceed: vi.fn(),
  reset: vi.fn(),
}));
let capturedCondition:
  | ((args: {
      currentLocation: { pathname: string };
      nextLocation: { pathname: string; state?: unknown };
      historyAction?: string;
    }) => boolean)
  | null = null;

vi.mock('react-router-dom', () => ({
  NavigationType: { Pop: 'POP', Push: 'PUSH', Replace: 'REPLACE' },
  useParams: () => ({ projectId: 'p' }),
  useBlocker: (fn: typeof capturedCondition) => {
    capturedCondition = fn;
    return blocker;
  },
}));

vi.mock('@web/i18n/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

describe('shouldBlockLeave (#1787)', () => {
  it('blocks only when a front-end op is in flight AND the route changes', () => {
    expect(shouldBlockLeave(true, '/project/p', '/studio')).toBe(true);
    // no front-end op → never blocks (backend AIGC excluded by the store)
    expect(shouldBlockLeave(false, '/project/p', '/studio')).toBe(false);
    // same page → not "leaving"
    expect(shouldBlockLeave(true, '/project/p', '/project/p')).toBe(false);
    expect(shouldBlockLeave(false, '/project/p', '/project/p')).toBe(false);
  });
});

describe('LeaveProjectGuard (#1787)', () => {
  beforeEach(() => {
    blocker.state = 'unblocked';
    blocker.proceed.mockClear();
    blocker.reset.mockClear();
    capturedCondition = null;
    useSpaceOperationsStore.setState({ operations: {} });
    resetRunOnceForTests();
  });

  // The browser asks the page inside `location.assign` itself, before the press's `onDone` has returned (inner#1040 L4).
  it('lets a press that is taking the page to the payment site leave without asking', async () => {
    render(<LeaveProjectGuard />);
    let asked: boolean | undefined;
    await runOnce('membership', {
      scope: 'credits-checkout', prepare: async () => ({}), send: async () => ({ url: 'https://pay.example' }),
      onDone: () => {
        const unload = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(unload);
        asked = unload.defaultPrevented;
        return 'leaving';
      },
    });
    expect(asked).toBe(false);
    expect(getRunning('membership')).toBeDefined();
  });

  it('renders nothing (no dialog) while not blocked', () => {
    render(<LeaveProjectGuard />);
    expect(screen.queryByText('project.leaveGuard.title')).toBeNull();
  });

  it('the blocker condition reflects the front-end op registry + route change', () => {
    render(<LeaveProjectGuard />);
    expect(capturedCondition).not.toBeNull();
    const args = {
      currentLocation: { pathname: '/project/p' },
      nextLocation: { pathname: '/studio' },
    };
    // No ops → do not block.
    expect(capturedCondition!(args)).toBe(false);
    // Register a front-end op → block the leave.
    useSpaceOperationsStore.getState().register('space-1', 'op-1');
    expect(capturedCondition!(args)).toBe(true);
  });

  it('asks before leaving while a press waits for the server to accept it', async () => {
    render(<LeaveProjectGuard />);
    const args = { currentLocation: { pathname: '/project/p' }, nextLocation: { pathname: '/studio' } };
    expect(capturedCondition!(args)).toBe(false);
    // An Execute, Generate or Run press that the server has not answered yet exists only in this page.
    void runOnce('press-1', { scope: 'timeline-execution', prepare: async () => ({}), send: () => new Promise(() => {}) });
    await vi.waitFor(() => expect(capturedCondition!(args)).toBe(true));
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('says an upload, edit or run has not finished while a press waits', async () => {
    blocker.state = 'blocked';
    render(<LeaveProjectGuard />);
    expect(screen.getByText('project.leaveGuard.completeTitle')).toBeInTheDocument();
    void runOnce('press-1', { scope: 'timeline-execution', prepare: async () => ({}), send: () => new Promise(() => {}) });
    expect(await screen.findByText('project.leaveGuard.title')).toBeInTheDocument();
    expect(screen.getByText('project.leaveGuard.description')).toBeInTheDocument();
  });

  it('lets a press whose answer sends the page away leave without asking', async () => {
    render(<LeaveProjectGuard />);
    const args = { currentLocation: { pathname: '/project/p' }, nextLocation: { pathname: '/studio' } };
    // A checkout press keeps its button waiting while the browser goes to the payment page.
    await runOnce('checkout', { scope: 'credits-checkout', prepare: async () => ({}), send: async () => ({ url: 'https://pay.example' }), onDone: () => 'leaving' });
    expect(getRunning('checkout')).toBe(true);
    expect(capturedCondition!(args)).toBe(false);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it('lets the landing after leaving the project through, even with front-end ops in flight', () => {
    render(<LeaveProjectGuard />);
    useSpaceOperationsStore.getState().register('space-1', 'op-1');
    const landing = {
      currentLocation: { pathname: '/project/p' },
      nextLocation: { pathname: '/studio', state: { leftProject: true } },
    };
    expect(capturedCondition!({ ...landing, historyAction: 'REPLACE' })).toBe(false);
    expect(capturedCondition!({ ...landing, historyAction: 'PUSH' })).toBe(false);
  });

  it('still asks when Back lands on the entry the leave left behind', () => {
    // The state stays on that history entry; going Back to it later from
    // another project is an ordinary leave and must be confirmed.
    render(<LeaveProjectGuard />);
    useSpaceOperationsStore.getState().register('space-1', 'op-1');
    expect(
      capturedCondition!({
        currentLocation: { pathname: '/project/other' },
        nextLocation: { pathname: '/studio', state: { leftProject: true } },
        historyAction: 'POP',
      }),
    ).toBe(true);
  });

  it('shows the confirm dialog while blocked; Leave proceeds, Stay resets', () => {
    useSpaceOperationsStore.getState().register('space-1', 'op-1');
    blocker.state = 'blocked';
    render(<LeaveProjectGuard />);
    expect(screen.getByText('project.leaveGuard.title')).toBeInTheDocument();

    fireEvent.click(screen.getByText('project.leaveGuard.leave'));
    expect(blocker.proceed).toHaveBeenCalledOnce();
    expect(blocker.reset).not.toHaveBeenCalled();
  });

  it('Stay (cancel) resets the blocker, keeping the user in the project', () => {
    blocker.state = 'blocked';
    render(<LeaveProjectGuard />);
    fireEvent.click(screen.getByText('project.leaveGuard.stay'));
    // Cancel closes the dialog → onOpenChange(false) → reset (still blocked).
    expect(blocker.reset).toHaveBeenCalled();
    expect(blocker.proceed).not.toHaveBeenCalled();
  });
});
