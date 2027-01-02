// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a reached ceiling says to each person, and the membership panel one press away (inner#1040 L1, L4 to L7). */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLocale, type TierLimitReached } from '@breatic/shared';

import { useTierLimitPrompt, type TierLimitPrompt } from '@web/data/tier-limit/tier-limit-prompt';
import TierLimitHost from '@web/features/membership/TierLimitHost';
import { useCurrentUserStore } from '@web/stores/current-user';
import { useMembershipPanel } from '@web/stores/membership-panel';

vi.mock('@web/data/api/account', () => ({ accountApi: { membership: () => new Promise(() => {}) } }));

/** Where the page is, for the parameter the host takes off, and a way to another page. */
function Address(): React.JSX.Element {
  return <><output data-testid='address'>{useLocation().search}</output><Link to='/studio/lin?panel=membership'>reminder</Link></>;
}

/**
 * Draw the host over a page.
 * @param at - The page's address.
 * @returns The render result.
 */
function draw(at = '/project/p1'): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <input aria-label='page form' defaultValue='kept' />
        <Address />
        <TierLimitHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * Reach a ceiling.
 * @param reached - The ceiling.
 * @param doing - What the person was about to do.
 */
function reach(reached: TierLimitReached, doing: TierLimitPrompt['doing'] = 'upload'): void {
  act(() => useTierLimitPrompt.setState({ prompt: { reached, doing, everyStudio: false } }));
}

const GB = 1024 ** 3;

beforeEach(() => {
  setLocale('zh-CN');
  useTierLimitPrompt.setState({ prompt: null });
  useMembershipPanel.setState({ open: false });
  useCurrentUserStore.setState({ user: { id: 'u1', name: 'Lin', email: 'lin@example.com', membershipTier: 'base', personalStudio: null } as never });
});

describe('what the prompt says', () => {
  it.each<[string, TierLimitReached, TierLimitPrompt['doing'], string, string]>([
    ['a Base member creating a team studio', { limit: 'team_studios', max: 0, remedy: 'upgrade' }, 'upload', '当前会员不能创建团队工作室', '升级会员后就能创建。'],
    ['a member at the team studio count', { limit: 'team_studios', max: 3, remedy: 'upgrade' }, 'upload', '团队工作室数量已达上限', '你最多可以创建 3 个团队工作室。升级会员可以增加上限。'],
    ['a maintainer creating a project', { limit: 'projects', max: 20, remedy: 'ask_admin' }, 'upload', '项目数量已达上限', '这个工作室最多可以有 20 个项目。请联系工作室管理员升级会员。'],
    ['an Enterprise admin inviting a member', { limit: 'studio_members', max: 10, remedy: 'contact' }, 'upload', '成员名额已满', '这个工作室最多可以有 10 位成员。额度由协议约定，联系我们调整。'],
    ['an owner on a self-hosted deployment', { limit: 'project_members', max: 4, remedy: 'none' }, 'upload', '协作者名额已满', '这个项目最多可以有 4 位协作者。'],
    ['the payer uploading', { limit: 'storage', max: 100 * GB, remedy: 'upgrade' }, 'upload', '存储已满', '你管理的所有工作室合计已用满 100 GiB 存储，当前无法上传。升级会员可以增加上限。'],
    ['the payer generating', { limit: 'storage', max: 100 * GB, remedy: 'upgrade' }, 'generate', '存储已满', '你管理的所有工作室合计已用满 100 GiB 存储，当前无法生成。升级会员可以增加上限。'],
    ['an editor uploading', { limit: 'storage', max: null, remedy: 'ask_admin' }, 'upload', '存储已满', '工作室存储已满，当前无法上传。请联系工作室管理员升级会员。'],
    ['an editor generating', { limit: 'storage', max: null, remedy: 'none' }, 'generate', '存储已满', '工作室存储已满，当前无法生成。'],
  ])('%s', async (_who, reached, doing, title, body) => {
    draw();
    reach(reached, doing);
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(dialog).toHaveAccessibleDescription(body);
  });
});

describe('what can be done about it', () => {
  it('opens the membership panel over the page, whose form is still there afterwards', async () => {
    const user = userEvent.setup();
    draw();
    await user.type(screen.getByLabelText('page form'), ' text');
    reach({ limit: 'projects', max: 20, remedy: 'upgrade' });
    await user.click(await screen.findByRole('button', { name: '升级' }));
    expect(await screen.findByRole('dialog', { name: '会员' })).toBeInTheDocument();
    expect(screen.queryByTestId('tier-limit-dialog')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('page form')).toHaveValue('kept text');
  });

  it('offers Enterprise the contact address beside the page, not in it', async () => {
    draw();
    reach({ limit: 'projects', max: 20, remedy: 'contact' });
    const link = await screen.findByRole('link', { name: '联系我们' });
    expect(link).toHaveAttribute('href', 'mailto:contact@breatic.ai');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('button', { name: '升级' })).not.toBeInTheDocument();
  });

  it.each(['ask_admin', 'none'] as const)('offers nothing but closing for %s', async (remedy) => {
    const user = userEvent.setup();
    draw();
    reach({ limit: 'projects', max: 20, remedy });
    await screen.findByTestId('tier-limit-dialog');
    expect(screen.queryByRole('button', { name: '升级' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '知道了' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('typing that the prompt interrupted', () => {
  it('does not end for the box being typed in, and does for a control that is not typed in', async () => {
    const left = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <input aria-label='frame' onBlur={() => left('frame')} />
          <div role='textbox' aria-label='note' tabIndex={0} contentEditable suppressContentEditableWarning onBlur={() => left('note')} />
          <div role='slider' aria-label='angle' aria-valuenow={0} tabIndex={0} onBlur={() => left('angle')} />
          <button type='button'>elsewhere</button>
          <TierLimitHost />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    for (const [box, calls] of [['frame', []], ['note', []], ['angle', [['angle']]]] as const) {
      act(() => screen.getByLabelText(box).focus());
      left.mockClear();
      reach({ limit: 'projects', max: 20, remedy: 'none' });
      expect(await screen.findByTestId('tier-limit-dialog')).toHaveFocus();
      expect(left.mock.calls).toEqual(calls);
      act(() => useTierLimitPrompt.setState({ prompt: null }));
      await waitFor(() => expect(screen.getByLabelText(box)).toHaveFocus());
    }
    act(() => screen.getByLabelText('frame').focus());
    left.mockClear();
    act(() => screen.getByText('elsewhere').focus());
    expect(left.mock.calls).toEqual([['frame']]);
  });

  it('goes on where it was once the prompt closes', async () => {
    const user = userEvent.setup();
    draw();
    await user.type(screen.getByLabelText('page form'), ' te');
    reach({ limit: 'storage', max: null, remedy: 'none' });
    await user.click(await screen.findByRole('button', { name: '知道了' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard('xt');
    expect(screen.getByLabelText('page form')).toHaveValue('kept text');
  });

  it('goes on where it was once the membership panel opened from the prompt closes', async () => {
    const user = userEvent.setup();
    draw();
    await user.type(screen.getByLabelText('page form'), ' te');
    reach({ limit: 'storage', max: 1, remedy: 'upgrade' });
    await user.click(await screen.findByRole('button', { name: '升级' }));
    await screen.findByRole('dialog', { name: '会员' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard('xt');
    expect(screen.getByLabelText('page form')).toHaveValue('kept text');
  });

  // A file still on its way up is refused after the panel opened: the prompt then stands over the panel.
  describe.each(['from the prompt', 'from the page'] as const)('with the membership panel opened %s', (from) => {
    it.each(['Close', 'Escape', 'Upgrade'] as const)('stays in the panel when %s closes a prompt that came over it, and goes on once the panel closes', async (how) => {
      const user = userEvent.setup();
      draw();
      const reached: TierLimitReached = { limit: 'storage', max: 1, remedy: 'upgrade' };
      await user.type(screen.getByLabelText('page form'), ' te');
      if (from === 'from the prompt') {
        reach(reached);
        await user.click(await screen.findByRole('button', { name: '升级' }));
      } else act(() => useMembershipPanel.setState({ open: true }));
      const panel = await screen.findByRole('dialog', { name: '会员' });
      await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));

      reach(reached);
      const prompt = await screen.findByTestId('tier-limit-dialog');
      await waitFor(() => expect(prompt).toContainElement(document.activeElement as HTMLElement));
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(prompt).getAllByRole('button', { name: how === 'Close' ? '关闭' : '升级' })[0]!);
      await waitFor(() => expect(prompt).not.toBeInTheDocument());
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(panel).toContainElement(document.activeElement as HTMLElement);
      await user.keyboard('lost');
      expect(screen.getByLabelText('page form')).toHaveValue('kept te');

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByLabelText('page form')).toHaveFocus());
      await user.keyboard('xt');
      expect(screen.getByLabelText('page form')).toHaveValue('kept text');
    });
  });
});

describe('the membership panel', () => {
  it('opens from the address on any page and takes the parameter off', async () => {
    draw('/project/p1?panel=membership&x=1');
    expect(await screen.findByRole('dialog', { name: '会员' })).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('?x=1');
  });

  it('opens on the page a reminder leads to from another one', async () => {
    draw();
    await userEvent.setup().click(screen.getByRole('link', { name: 'reminder' }));
    expect(await screen.findByRole('dialog', { name: '会员' })).toBeInTheDocument();
  });

  it('shows the panel asked for before its own code arrived', async () => {
    useMembershipPanel.setState({ open: true });
    // Strict Mode mounts, unmounts and mounts what arrives, as the development page does.
    render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient()}><MemoryRouter><TierLimitHost /></MemoryRouter></QueryClientProvider>
      </StrictMode>,
    );
    expect(await screen.findByRole('dialog', { name: '会员' })).toBeInTheDocument();
  });

  it('leaves the credits parameter to the account menu', () => {
    draw('/studio?panel=credits');
    expect(screen.getByTestId('address')).toHaveTextContent('?panel=credits');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
