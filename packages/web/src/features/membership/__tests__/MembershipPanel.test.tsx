// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The membership panel (task #90).
 *
 * One request stands behind the panel, so every way it can look is decided by
 * that one answer. This file pins the parts of those looks jsdom can judge:
 *
 *   1. A configured tier: its name, price, the two account-level allowances
 *      and every figure of the tier comparison table.
 *   2. Only the two account-level allowances are listed; the other five are
 *      read in the comparison table and not repeated.
 *   3. Self-hosted: all seven figures are listed (it has no comparison table
 *      to read), with no price, table or upgrade button, but the contact
 *      address stays.
 *   4. Enterprise: no comparison table, and the allowances are said to be set
 *      in a separate agreement; storage shows what is used against the
 *      agreement's ceiling, and an account without an agreement shows no
 *      ceiling figures.
 *   5. A ceiling passed: the number is shown as it is, marked as passed, with
 *      one sentence saying so.
 *   6. Loading: a skeleton, not a full-page spinner.
 *   7. A failed load: one line of error copy.
 *   8. After a change of account, the previous account's answer is not reused.
 *
 * What only pixels can judge (how full a bar is drawn, how dark the current
 * column is tinted) is left to real-browser smoke: jsdom has no layout.
 *
 * Since block eight (#106) the upgrade button really leads to the Stripe
 * checkout, and cancel and resume really call the backend. So three more
 * things are pinned for that path: which endpoint each button calls, that a
 * failure is visible, and that every action the panel draws is one the server
 * accepts (both sides read the same rule).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';
import type {
  AccountMembership,
  MembershipLimits,
  SubscriptionSummary,
} from '@breatic/shared';

import { MembershipPanel } from '@web/features/membership/MembershipPanel';
import * as subscriptionCalls from '@web/data/api/subscription';
import { useCurrentUserStore } from '@web/stores/current-user';
import { formatBytes } from '@web/lib/format-bytes';
import { DIRECTION_MARKS } from '@web/test-utils/own-direction';

const membershipMock = vi.fn();
vi.mock('@web/data/api/account', () => ({
  accountApi: {
    membership: (): Promise<AccountMembership> => membershipMock(),
  },
}));

const GIB = 1024 ** 3;

/**
 * Press PRO's button and confirm the purchase it opens (inner#1058).
 * @param user - The user driving the page.
 */
async function buyPro(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  vi.spyOn(subscriptionCalls, 'quoteSubscription').mockResolvedValue({
    kind: 'start',
    dueNow: { listCents: 1999, discountedCents: null },
    renewal: { priceCents: 1999, currency: 'usd' },
    nextChargeAt: '2026-10-18T00:00:00.000Z',
    texts: { start: 'start', autorenew: 'autorenew', refund: 'refund' },
    quotedAt: 1_789_000_000,
  });
  await user.click(await screen.findByTestId('membership-choose-pro'));
  await user.click(await screen.findByTestId('membership-consent-start'));
  await user.click(screen.getByTestId('membership-consent-renew'));
  await user.click(screen.getByTestId('membership-pay'));
}

/**
 * One tier's seven ceilings, with the fields a case overrides.
 * @param over - The fields to override.
 * @returns All seven.
 */
function limits(over: Partial<MembershipLimits> = {}): MembershipLimits {
  return {
    team_studios: 1,
    projects_per_studio: 100,
    concurrent_editors: 6,
    studio_members: 10,
    project_members: 12,
    storage_bytes: 200 * GIB,
    running_tasks_per_user: 5,
    ...over,
  };
}

/**
 * 一份订阅，按需覆盖。
 * @param over - 要覆盖的字段。
 * @returns 完整的订阅。
 */
function subscription(
  over: Partial<SubscriptionSummary> = {},
): SubscriptionSummary {
  return {
    state: 'active',
    period: 'month',
    tier: 'pro',
    currentPeriodEnd: '2026-09-18T00:00:00.000Z',
    cancelAtPeriodEnd: false,
    payableInvoiceUrl: null,
    ...over,
  };
}

/**
 * 一份接口答案，按需覆盖。
 * @param over - 要覆盖的字段。
 * @returns 完整的答案。
 */
function answer(over: Partial<AccountMembership> = {}): AccountMembership {
  const merged: AccountMembership = {
    tier: 'pro',
    limits: limits(),
    usage: { teamStudios: 1, storageBytes: 38 * GIB },
    // 三档每一项都取不同的值：这样每个格子的期望值在整张表里唯一，某一行
    // 读错字段、或者整列取错档，逐格断言才分得出来。
    catalog: [
      {
        tier: 'base',
        limits: {
          team_studios: 0,
          projects_per_studio: 10,
          concurrent_editors: 2,
          studio_members: 1,
          project_members: 4,
          storage_bytes: 5 * GIB,
          running_tasks_per_user: 2,
        },
        prices: { month: null, year: null },
      },
      { tier: 'pro', limits: limits(), prices: { month: { priceCents: 1999, currency: 'usd' }, year: { priceCents: 19999, currency: 'usd' } } },
      {
        tier: 'team',
        limits: {
          team_studios: 3,
          projects_per_studio: 300,
          concurrent_editors: 20,
          studio_members: 100,
          project_members: 40,
          storage_bytes: 500 * GIB,
          running_tasks_per_user: 10,
        },
        prices: { month: { priceCents: 7999, currency: 'usd' }, year: { priceCents: 79999, currency: 'usd' } },
      },
    ],
    subscription: null,
    storageLimitBytes: null,
    ...over,
  };
  // As the server answers: an ordinary tier's storage ceiling is its limits' own.
  return 'storageLimitBytes' in over ? merged : { ...merged, storageLimitBytes: merged.limits?.storage_bytes ?? null };
}

/**
 * 让某个账号处于登录态。面板问的是「这个账号在哪一档」，所以它认账号。
 * @param id - 账号 id。
 */
function signIn(id: string): void {
  useCurrentUserStore.getState().setUser({
    id,
    name: id,
    email: `${id}@x.test`,
    personalStudio: null,
    membershipTier: 'base',
  });
}

/**
 * 渲染打开着的面板。
 * @param client - 想跨多次渲染共用同一份缓存时传进来。
 * @returns testing-library 的渲染结果。
 */
function setup(client?: QueryClient): ReturnType<typeof render> {
  const qc =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
  return render(
    <QueryClientProvider client={qc}>
      <MembershipPanel open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // vitest 4 returns the existing spy, calls and all, when a method is spied
  // on again; restoring first gives each case a fresh one.
  vi.restoreAllMocks();
  membershipMock.mockReset();
  useCurrentUserStore.getState().clear();
  signIn('u-default');
});

describe('MembershipPanel', () => {
  it('keeps the current tier in place while everything below it scrolls', async () => {
    membershipMock.mockResolvedValue(answer());
    const { container } = setup();
    await screen.findByTestId('current-tier-name');

    // The head is what the user opened the panel to see; the quota, the
    // cards and the table under it are what they scroll through. So the head
    // sits outside the scroll region and the rest sits inside it.
    // From the dialog outwards: the first `[data-scrollbars]` in the document
    // is the overlay's own scroller, which is a different element.
    const dialog = container.ownerDocument.querySelector('[role="dialog"]')!;
    const viewport = dialog.querySelector('[data-radix-scroll-area-viewport]')!;
    expect(viewport.contains(screen.getByTestId('current-tier-name'))).toBe(false);
    expect(viewport.contains(screen.getByTestId('quota-storage'))).toBe(true);

    // The height goes on the dialog, and its rows are a grid: under a
    // `max-height` a flex column leaves its items at `height: auto`, the
    // viewport grows to its content and the dialog clips instead of
    // scrolling. Grid tracks are definite either way.
    expect(dialog.className).toContain('max-h-[calc(100vh-80px)]');
    expect(dialog.className).toContain('grid-rows-[auto_minmax(0,1fr)]');
  });

  it('显示档位和账号级的两项额度', async () => {
    // 档位名下面那行现在讲订阅（下次扣款 / 期末结束 / 有款项没付成），
    // 不再是一个静态价格 —— 价格在对比表里，那行要说的是这个人的钱现在
    // 是什么情况。没有订阅的账号那行整个不出现。
    membershipMock.mockResolvedValue(answer());
    setup();

    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'PRO',
    );
    expect(screen.queryByTestId('subscription-billing-line')).toBeNull();
    expect(screen.getByTestId('quota-team-studios')).toHaveTextContent('1 / 1');
    expect(screen.getByTestId('quota-storage')).toHaveTextContent(
      '38 GiB / 200 GiB',
    );
  });

  it('does not repeat the per-studio ceilings in the allowance area', async () => {
    // The comparison table lists them tier by tier for the user to read;
    // listing them here again would read as account-level figures.
    membershipMock.mockResolvedValue(answer());
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.queryByTestId('quota-projects-per-studio')).toBeNull();
    expect(screen.queryByTestId('quota-studio-members')).toBeNull();
    expect(screen.queryByTestId('quota-project-members')).toBeNull();
    expect(screen.queryByTestId('quota-concurrent-editors')).toBeNull();
  });

  it('lists the three tiers and marks none of them as current', async () => {
    // Since #253 this table answers one question: what each tier's figures
    // are. The tier in force is named in the first section and marked on its
    // card; a third telling would only tint a column nobody reads it from.
    membershipMock.mockResolvedValue(answer());
    setup();

    const table = await screen.findByRole('table');
    expect(table).toHaveTextContent('Starter');
    expect(table).toHaveTextContent('Team');
    // 自托管是部署形态、企业版一家一谈，两者都不在价目表上。
    expect(table).not.toHaveTextContent('Self-hosted');
    expect(screen.getByTestId('compare-column-pro')).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('只给高于当前档的那几格入口，低的什么都不标', async () => {
    // 拍定 2026-08-18：降级这个动作在界面上不存在。低档那几格留空 ——
    // 不是压暗的按钮，也不是「不能降」的提示，因为没有可点的东西就没有
    // 需要解释的事。
    membershipMock.mockResolvedValue(answer({ subscription: subscription() }));
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-choose-team')).toBeInTheDocument();
    expect(screen.queryByTestId('membership-choose-base')).toBeNull();
    // The free card carries nothing at all — neither a dimmed button nor a
    // sentence about not being able to drop to it.
    expect(screen.getByTestId('tier-card-base')).not.toHaveTextContent('Choose');
    expect(screen.getByTestId('tier-current-pro')).toHaveTextContent('Current');
  });

  it('按后端给的货币格式化金额，不写死符号也不吞末位零', async () => {
    // 契约里 currency 是后端算好一起给的，前端写死 `$` 等于把它扔了；而
    // `1250 / 100` 直接字符串化会显示 12.5，钱不能这么写。
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({ period: 'month' }),
        catalog: [
          { tier: 'base', limits: limits(), prices: { month: null, year: null } },
          { tier: 'pro', limits: limits(), prices: { month: { priceCents: 1250, currency: 'eur' }, year: { priceCents: 12500, currency: 'eur' } } },
          { tier: 'team', limits: limits(), prices: { month: { priceCents: 3900, currency: 'eur' }, year: { priceCents: 39000, currency: 'eur' } } },
        ],
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    const pro = screen.getByTestId('tier-price-pro').textContent ?? '';
    expect(pro).toMatch(/12[.,]50/);
    expect(pro).not.toContain('$');
    // The free tier has no price over either period, and its price slot says
    // so in words rather than as a zero.
    expect(screen.getByTestId('tier-price-base')).toHaveTextContent('Free');
  });

  it('动作失败时给出反馈，不是点了什么都不发生', async () => {
    // 两个标签页各停在面板上、其中一个先订阅成功，另一个点升级就会撞 409。
    // 不需要任何故障环境，是产品自己的正常状态造成的。
    const { toast } = await import('@web/lib/toast');
    const errorSpy = vi.spyOn(toast, 'error');
    const subscriptionApi = await import('@web/data/api/subscription');
    vi.spyOn(subscriptionApi, 'startSubscriptionCheckout').mockRejectedValue(
      new Error('409'),
    );
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'none', tier: 'base', currentPeriodEnd: null }),
      }),
    );
    const user = userEvent.setup();
    setup();

    await buyPro(user);

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    // 失败之后按钮要还能再点，否则用户连重试都做不到。
    expect(screen.getByTestId('membership-choose-pro')).not.toBeDisabled();
  });

  it('spins the chosen card, holds every card, and keeps holding once the page is leaving', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    let open: (value: { url: string }) => void = () => undefined;
    vi.spyOn(subscriptionApi, 'startSubscriptionCheckout').mockReturnValue(
      new Promise((resolve) => {
        open = resolve;
      }) as never,
    );
    const assignSpy = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign: assignSpy,
      reload: vi.fn(),
    } as never);
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'none', tier: 'base', currentPeriodEnd: null }),
      }),
    );
    const user = userEvent.setup();
    setup();

    const pro = await screen.findByTestId('membership-choose-pro');
    const team = screen.getByTestId('membership-choose-team');
    const label = pro.textContent;
    await buyPro(user);

    await waitFor(() => {
      expect(pro).toHaveAttribute('aria-busy', 'true');
    });
    expect(pro).toHaveAttribute('aria-disabled', 'true');
    expect(pro.textContent).toBe(label);
    expect(team).toBeDisabled();
    expect(team).not.toHaveAttribute('aria-busy');

    open({ url: 'https://checkout.stripe.example/c/pay/abc' });
    await waitFor(() => expect(assignSpy).toHaveBeenCalled());
    expect(pro).toHaveAttribute('aria-busy', 'true');
    expect(pro).toHaveAttribute('aria-disabled', 'true');
  });

  it('reopens on the period of the press still waiting, with its card spinning', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    vi.spyOn(subscriptionApi, 'startSubscriptionCheckout').mockReturnValue(
      new Promise(() => undefined) as never,
    );
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({
          state: 'none',
          tier: 'base',
          period: 'year',
          currentPeriodEnd: null,
        }),
      }),
    );
    const user = userEvent.setup();
    const first = setup();
    await user.click(await screen.findByTestId('membership-period-month'));
    await buyPro(user);
    first.unmount();

    setup();
    const pro = await screen.findByTestId('membership-choose-pro');
    expect(screen.getByTestId('membership-period-month')).toHaveAttribute('aria-pressed', 'true');
    expect(pro).toHaveAttribute('aria-busy', 'true');
  });

  it('drops the spin and frees every card when starting the checkout fails', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    let fail: (reason: Error) => void = () => undefined;
    vi.spyOn(subscriptionApi, 'startSubscriptionCheckout').mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }) as never,
    );
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'none', tier: 'base', currentPeriodEnd: null }),
      }),
    );
    const user = userEvent.setup();
    setup();

    const pro = await screen.findByTestId('membership-choose-pro');
    await buyPro(user);
    await waitFor(() => {
      expect(pro).toHaveAttribute('aria-busy', 'true');
    });

    fail(new Error('409'));
    await waitFor(() => expect(pro).toBeEnabled());
    expect(pro).not.toHaveAttribute('aria-busy');
    expect(pro).not.toHaveAttribute('aria-disabled');
    expect(screen.getByTestId('membership-choose-team')).toBeEnabled();
  });

  it('spins the cancel button while the cancel runs, and frees it after', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    let done: () => void = () => undefined;
    vi.spyOn(subscriptionApi, 'cancelSubscription').mockReturnValue(
      new Promise<void>((resolve) => {
        done = resolve;
      }) as never,
    );
    membershipMock.mockResolvedValue(answer({ subscription: subscription() }));
    const user = userEvent.setup();
    setup();

    const cancel = await screen.findByTestId('membership-cancel');
    await user.click(cancel);
    await waitFor(() => {
      expect(cancel).toHaveAttribute('aria-busy', 'true');
    });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');

    done();
    await waitFor(() => {
      expect(cancel).not.toHaveAttribute('aria-busy');
    });
  });

  it('spins the resume button while the resume runs, and frees it when it fails', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    let fail: (reason: Error) => void = () => undefined;
    vi.spyOn(subscriptionApi, 'resumeSubscription').mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }) as never,
    );
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({ state: 'cancelling', cancelAtPeriodEnd: true }),
      }),
    );
    const user = userEvent.setup();
    setup();

    const resume = await screen.findByTestId('membership-resume');
    await user.click(resume);
    await waitFor(() => {
      expect(resume).toHaveAttribute('aria-busy', 'true');
    });
    expect(resume).toHaveAttribute('aria-disabled', 'true');

    fail(new Error('offline'));
    await waitFor(() => {
      expect(resume).not.toHaveAttribute('aria-busy');
    });
    expect(resume).not.toHaveAttribute('aria-disabled');
  });

  it('点取消打的是取消接口，并且重新拉面板而不是整页重载', async () => {
    // 这两个动作此前一次都没被点过：把刷新用的那个键换成一个没人用的字符串，
    // 整套测试照绿。取消和恢复都不改档位，所以顶栏没有东西需要靠整页重载去
    // 更新 —— 重载只会把用户正站着的面板关掉。
    const subscriptionApi = await import('@web/data/api/subscription');
    const cancelSpy = vi
      .spyOn(subscriptionApi, 'cancelSubscription')
      .mockResolvedValue(undefined as never);
    const reloadSpy = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      reload: reloadSpy,
      assign: vi.fn(),
    } as never);

    membershipMock.mockResolvedValue(answer({ subscription: subscription() }));
    const user = userEvent.setup();
    setup();

    await user.click(await screen.findByTestId('membership-cancel'));

    await waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));
    expect(reloadSpy).not.toHaveBeenCalled();
    // 重新拉了一次：第一次是打开面板，第二次是取消之后。
    await waitFor(() => expect(membershipMock.mock.calls.length).toBe(2));
  });

  it('点恢复打的是恢复接口', async () => {
    const subscriptionApi = await import('@web/data/api/subscription');
    const resumeSpy = vi
      .spyOn(subscriptionApi, 'resumeSubscription')
      .mockResolvedValue(undefined as never);

    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({ state: 'cancelling', cancelAtPeriodEnd: true }),
      }),
    );
    const user = userEvent.setup();
    setup();

    await user.click(await screen.findByTestId('membership-resume'));

    await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(1));
  });

  it('点升级会把人带去 Stripe 收银台', async () => {
    // 验收第 1 条的成功路径。此前唯一点过这个按钮的用例把接口 mock 成失败，
    // 所以「点下去真的会去收银台」从来没有人钉过。
    const subscriptionApi = await import('@web/data/api/subscription');
    vi.spyOn(subscriptionApi, 'startSubscriptionCheckout').mockResolvedValue({
      url: 'https://checkout.stripe.example/c/pay/abc',
    } as never);
    const assignSpy = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign: assignSpy,
      reload: vi.fn(),
    } as never);

    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'none', tier: 'base', currentPeriodEnd: null }),
      }),
    );
    const user = userEvent.setup();
    setup();

    await buyPro(user);

    await waitFor(() =>
      expect(assignSpy).toHaveBeenCalledWith(
        'https://checkout.stripe.example/c/pay/abc',
      ),
    );
  });

  it('面板标明价格不含税', async () => {
    // 验收第 8 条。它在本任务里已经被整句删掉过一次，而当时没有任何测试红。
    // 用带订阅的答案，因为那才是会卖东西的部署真正返回的形状：账号没订阅时
    // 服务端给的是一份空的订阅摘要，不是 null。
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({ state: 'none', currentPeriodEnd: null }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByText('Prices exclude tax.')).toBeInTheDocument();
  });

  it('首期付款还没成时不给取消入口', async () => {
    // 服务端对这个状态一律答「你没有会员」，前端却把按钮画出来 —— 点了必失败。
    // 两边判「算不算持有订阅」得读同一份清单。
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'firstPaymentUnsettled', tier: 'pro' }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.queryByTestId('membership-cancel')).toBeNull();
    expect(screen.queryByTestId('membership-resume')).toBeNull();
  });

  it('opens the switcher on the period being paid for, before that payment settles', async () => {
    // Which period was bought and whether the subscription can be acted on
    // are two questions. Answering the first with the second opens the page
    // on yearly for somebody in the middle of buying a month, so the prices
    // beside their own "finish paying" link are not the ones they owe.
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({
          state: 'firstPaymentUnsettled',
          tier: 'pro',
          period: 'month',
        }),
      }),
    );
    setup();

    await screen.findByTestId('membership-period-switch');
    expect(screen.getByTestId('membership-period-month')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('membership-period-year')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('从没订过的 Base 账号照样看得到升级入口', async () => {
    // 真机上抓到的：后端把「这个部署不卖订阅」和「这个账号还没订」都答成
    // null，前端据此把整行藏了 —— 结果是最需要那几个按钮的人反而看不到。
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({ state: 'none', tier: 'base', currentPeriodEnd: null }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-choose-pro')).toBeInTheDocument();
    expect(screen.getByTestId('membership-choose-team')).toBeInTheDocument();
    // 没有活订阅就没有可取消的东西。
    expect(screen.queryByTestId('membership-cancel')).toBeNull();
  });

  it('这个部署不卖订阅时，整行操作都不出现', async () => {
    // 自托管没有价目表这回事，摆一排点不动的按钮比什么都不摆更糟。
    membershipMock.mockResolvedValue(answer({ subscription: null }));
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.queryByTestId('membership-choose-team')).toBeNull();
    expect(screen.queryByTestId('membership-cancel')).toBeNull();
    // What the switcher offers is two prices, and this deployment quotes
    // neither.
    expect(screen.queryByTestId('membership-period-switch')).toBeNull();
    // The sales card stays: it was never a purchase.
    expect(screen.getByTestId('membership-contact-sales')).toHaveAttribute(
      'href',
      'mailto:contact@breatic.ai',
    );
  });

  it('正常订阅显示下次扣款日期和取消入口', async () => {
    membershipMock.mockResolvedValue(answer({ subscription: subscription() }));
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent(
      'Next charge',
    );
    expect(screen.getByTestId('membership-cancel')).toBeInTheDocument();
    expect(screen.queryByTestId('subscription-notice')).toBeNull();
  });

  it('已预约取消时说的是结束、给的是恢复', async () => {
    // 那天不会再扣钱，写「下次扣款」就是在说一笔不会发生的付款。
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({ state: 'cancelling', cancelAtPeriodEnd: true }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('subscription-billing-line')).toHaveTextContent(
      'Membership ends',
    );
    expect(screen.getByTestId('membership-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('membership-cancel')).toBeNull();
  });

  it('欠费重试期不画升级入口：服务端对它一律拒绝', async () => {
    // 设计 §13 的 S5 那一格明写「升级入口不给」。画出来的话，点下去只会
    // 拿到一句「款项已逾期」——一个必然失败的按钮。
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ state: 'retrying' }) }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.queryByTestId('membership-choose-team')).toBeNull();
    // 取消入口照旧保留：他还是可以决定不续了。
    expect(screen.getByTestId('membership-cancel')).toBeInTheDocument();
  });

  it('升级待付款时入口显示为处理中，点不动', async () => {
    // S4：升级已经买下了、只差那笔钱，所以入口说的是「在办」，不是再卖
    // 他一次。
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ state: 'upgradePending' }) }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    const button = screen.getByTestId('membership-choose-team');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('In progress');
  });

  it('又欠费又预约了取消：给的是恢复，不是取消', async () => {
    // 这一格两套判据会分叉。处境读出来叫 retrying（欠费优先于预约取消），
    // 而这个账号确实预约了取消，能做的是撤销它。面板此前照着
    // `cancelAtPeriodEnd` 画「恢复」，服务端却按处境判、永远拒绝。
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({
          state: 'retrying',
          cancelAtPeriodEnd: true,
        }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-resume')).toBeInTheDocument();
    expect(screen.queryByTestId('membership-cancel')).toBeNull();
  });

  it('扣款失败重试期间给说明和一个能自己付掉的入口', async () => {
    // 保住档位的另一半：那两周里他必须知道发生了什么，并且有一个自己把钱
    // 付掉的动作。这一格没有「下次扣款」，因为这个月的还没收上来。
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({
          state: 'retrying',
          payableInvoiceUrl: 'https://invoice.example/pay',
        }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.queryByTestId('subscription-billing-line')).toBeNull();
    expect(screen.getByTestId('subscription-notice')).toHaveTextContent(
      'did not go through',
    );
    expect(screen.getByTestId('subscription-pay-now')).toHaveAttribute(
      'href',
      'https://invoice.example/pay',
    );
  });

  it('升级待付款时档位不动，另给一条把差价付掉的路', async () => {
    membershipMock.mockResolvedValue(
      answer({
        subscription: subscription({
          state: 'upgradePending',
          payableInvoiceUrl: 'https://invoice.example/diff',
        }),
      }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('current-tier-name')).toHaveTextContent('PRO');
    expect(screen.getByTestId('subscription-notice')).toHaveTextContent(
      'Payment for the change is not complete',
    );
  });

  it('lists all seven figures for self-hosted, with no price, comparison table or upgrade button', async () => {
    // It is not on the price list and has no comparison table, so its
    // ceilings (the per-studio ones and running tasks per person) are listed
    // in the allowance area, or a self-hosted user would see none of them.
    membershipMock.mockResolvedValue(
      answer({
        tier: 'self_hosted',
        limits: limits({
          team_studios: 9999,
          projects_per_studio: 9999,
          studio_members: 9999,
          project_members: 9999,
          concurrent_editors: 9999,
          storage_bytes: 100 * 1024 ** 4,
          running_tasks_per_user: 3,
        }),
      }),
    );
    setup();

    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'Self-hosted',
    );
    // A deployment that lowers how many tasks one person runs at once can read it here (inner#1968).
    expect(screen.getByTestId('quota-running-tasks-per-user')).toHaveTextContent('3');
    expect(screen.getByTestId('quota-projects-per-studio')).toHaveTextContent(
      '9999',
    );
    expect(screen.getByTestId('quota-concurrent-editors')).toHaveTextContent(
      '9999',
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByTestId('membership-upgrade')).toBeNull();
    // The whole purchase section is absent — no cards, no switcher.
    expect(screen.queryByTestId('tier-card-pro')).toBeNull();
    expect(screen.queryByTestId('tier-card-enterprise')).toBeNull();
    expect(screen.queryByTestId('membership-period-switch')).toBeNull();
    // 自部署不向我们付费，所以价格一个字都不出现。
    expect(screen.queryByText(/\$\d/)).toBeNull();
    expect(screen.queryByText('Free')).toBeNull();
    // The contact email stays; the sentence names the written agreement a
    // commercial platform or paid features need (LICENSE sections 10 and 11).
    const contact = screen.getByTestId('membership-contact-self-hosted');
    expect(contact).toHaveAttribute('href', 'mailto:contact@breatic.ai');
    expect(contact.parentElement).toHaveTextContent('written agreement');
  });

  it('shows an enterprise account without an agreement no ceiling figures and no comparison table', async () => {
    // Its ceilings are negotiated per customer and live in no config file;
    // without an agreement the answer carries null.
    membershipMock.mockResolvedValue(
      answer({ tier: 'enterprise', limits: null }),
    );
    setup();

    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'Enterprise',
    );
    // Without an agreement storage is shown as used against no cap (inner#1968
    // design 3.6); the note speaks only of the other allowances, which stay out.
    expect(screen.getByTestId('enterprise-quota-note')).toHaveTextContent('Your other allowances are set by a separate agreement and are not shown here.');
    expect(screen.queryByTestId('quota-team-studios')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByTestId('tier-card-pro')).toBeNull();
    expect(screen.queryByTestId('membership-period-switch')).toBeNull();
    // 这一档的额度只存在于协议里，用户读完「由单独协议约定」之后想问的
    // 正是「那是多少」——没有邮箱他就没有任何去处。
    const contact = screen.getByTestId('membership-contact-enterprise');
    expect(contact).toHaveAttribute('href', 'mailto:contact@breatic.ai');
    expect(contact.parentElement).toHaveTextContent('allowances');
  });

  it('超限时照实报数字，并说明已有内容仍可用', async () => {
    // 上限只在动作发生那一刻判，从不回头纠正已有的东西，所以超限是一个
    // 要如实显示的状态，不是错误、不隐藏、不挡住页面。
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        limits: limits({ team_studios: 0, storage_bytes: 5 * GIB }),
        usage: { teamStudios: 0, storageBytes: 38 * GIB },
      }),
    );
    setup();

    const storage = await screen.findByTestId('quota-storage');
    expect(storage).toHaveTextContent('38 GiB / 5 GiB');
    expect(storage).toHaveTextContent('over');
    expect(screen.getByTestId('over-limit-storage')).toBeInTheDocument();
  });

  it('says existing content stays usable and nothing new can be stored, without an upgrade, when enterprise storage is past its agreement (inner#1968)', async () => {
    membershipMock.mockResolvedValue(
      answer({
        tier: 'enterprise',
        limits: null,
        storageLimitBytes: 5 * GIB,
        usage: { teamStudios: 0, storageBytes: 38 * GIB },
      }),
    );
    setup();

    const note = await screen.findByTestId('over-limit-storage');
    expect(note).toHaveTextContent('Storage is over your agreement. What is already there works as before, but nothing new can be uploaded or generated.');
    expect(note).not.toHaveTextContent('Upgrade');
  });

  it('加载失败显示一行错误文案', async () => {
    membershipMock.mockRejectedValue(new Error('network'));
    setup();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('We could not read your membership');
  });

  it('价目表档位在对比表下面有联系邮箱', async () => {
    // 用户看完三档发现都不够，视线往下正好碰到它。
    membershipMock.mockResolvedValue(answer());
    setup();

    const contact = await screen.findByTestId('membership-contact-priced');
    expect(contact).toHaveAttribute('href', 'mailto:contact@breatic.ai');
    expect(contact.parentElement).toHaveTextContent('bigger scale');
  });

  it('每一档都够得着一个联系邮箱，一个都不落', async () => {
    // 三处措辞不同，但没有哪一档是死路。
    const cases = [
      { tier: 'base' as const, limits: limits(), testId: 'membership-contact-priced' },
      { tier: 'self_hosted' as const, limits: limits(), testId: 'membership-contact-self-hosted' },
      { tier: 'enterprise' as const, limits: null, testId: 'membership-contact-enterprise' },
    ];
    for (const c of cases) {
      membershipMock.mockResolvedValue(answer({ tier: c.tier, limits: c.limits }));
      const view = setup();
      const contact = await screen.findByTestId(c.testId);
      expect(contact).toHaveAttribute('href', 'mailto:contact@breatic.ai');
      // Beside the page: in it, the Project page would ask the user to leave (inner#1040).
      expect(contact).toHaveAttribute('target', '_blank');
      view.unmount();
    }
  });

  it('gives the held card a fill and an active border, and no other card', async () => {
    // The mark moved from a column of the table onto the card (#253). The
    // fill stays `accent`: darker than the page in light, lighter in dark, so
    // it reads in both. `card` lifts in both themes, which in light pushes
    // the very card being singled out toward the background. The border is
    // `active-border`, the one token this product uses to say "this one" in
    // a neutral colour.
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ tier: 'pro', period: 'year' }) }),
    );
    setup();

    const current = await screen.findByTestId('tier-card-pro');
    expect(current.className).toContain('bg-accent');
    expect(current.className).toContain('border-active-border');
    expect(current).toHaveAttribute('aria-current', 'true');
    for (const other of ['base', 'team', 'enterprise']) {
      const card = screen.getByTestId(`tier-card-${other}`);
      expect(card.className).not.toContain('bg-accent');
      expect(card).not.toHaveAttribute('aria-current');
    }
  });

  it('gives the table seven rows for seven figures, and no price row', async () => {
    // The six ceilings plus running tasks (inner#1968 I-11).
    membershipMock.mockResolvedValue(answer());
    setup();

    await screen.findByTestId('current-tier-name');
    const cells = document.querySelectorAll('[data-testid^="compare-cell-pro-"]');
    expect(cells).toHaveLength(7);
    expect(
      document.querySelector('[data-testid$="-monthlyFee"]'),
    ).toBeNull();
  });

  it('换账号之后不把上一个账号的答案端给下一个人', async () => {
    // 同一个标签页登出再登录，React Query 的 client 是模块单例、活得过这次
    // 跳转，而登出只清 zustand。缓存键里没有账号身份的话，第二个人打开面板
    // 命中的就是第一个人的档位和存储用量。
    // 缓存必须跨两次渲染共用，否则这条测试什么都证明不了。
    const shared = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
    });

    signIn('u-alpha');
    membershipMock.mockResolvedValue(answer());
    const first = setup(shared);
    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'PRO',
    );
    first.unmount();

    signIn('u-beta');
    membershipMock.mockResolvedValue(
      answer({ tier: 'base', limits: limits({ team_studios: 0 }) }),
    );
    setup(shared);

    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'Starter',
    );
    // 两个账号各问了一次；共用一个 key 的话第二次会被 staleTime 挡掉。
    expect(membershipMock).toHaveBeenCalledTimes(2);
  });

  it('对比表每一格都是那一档那一项的真实数字', async () => {
    // 这张表就是验收里「各档差别」的全部内容，而它的正确性此前只靠写的人
    // 当时没手滑：把某一行读成另一个字段、或者整列错位，都没有任何断言接得住。
    membershipMock.mockResolvedValue(answer());
    setup();
    // The loading frame draws the same table with bars for figures, so wait
    // for what only the answer brings.
    await screen.findByTestId('current-tier-name');

    const expected: Record<string, [string, string, string]> = {
      // Row keys: [base, pro, team]. The monthly-fee row went in #253 — a
      // tier has one price per period and a row holds one of them, so the
      // prices moved onto the cards.
      teamStudios: ['0', '1', '3'],
      projectsPerStudio: ['10', '100', '300'],
      studioMembers: ['1', '10', '100'],
      projectMembers: ['4', '12', '40'],
      concurrentEditors: ['2', '6', '20'],
      storage: ['5 GiB', '200 GiB', '500 GiB'],
    };
    for (const [row, [base, pro, team]] of Object.entries(expected)) {
      expect(screen.getByTestId(`compare-cell-base-${row}`)).toHaveTextContent(
        base,
      );
      expect(screen.getByTestId(`compare-cell-pro-${row}`)).toHaveTextContent(
        pro,
      );
      expect(screen.getByTestId(`compare-cell-team-${row}`)).toHaveTextContent(
        team,
      );
    }
  });

  it('reads each self-hosted row from its own figure', async () => {
    // The same reason: with one number in every field a label wired to the
    // wrong value would not show.
    membershipMock.mockResolvedValue(
      answer({
        tier: 'self_hosted',
        limits: {
          team_studios: 7,
          projects_per_studio: 111,
          concurrent_editors: 22,
          studio_members: 33,
          project_members: 44,
          storage_bytes: 100 * 1024 ** 4,
          running_tasks_per_user: 55,
        },
      }),
    );
    setup();

    expect(
      await screen.findByTestId('quota-projects-per-studio'),
    ).toHaveTextContent('111');
    expect(screen.getByTestId('quota-running-tasks-per-user')).toHaveTextContent('55');
    expect(screen.getByTestId('quota-studio-members')).toHaveTextContent('33');
    expect(screen.getByTestId('quota-project-members')).toHaveTextContent('44');
    expect(screen.getByTestId('quota-concurrent-editors')).toHaveTextContent(
      '22',
    );
    // The two account-level allowances still carry their usage.
    expect(screen.getByTestId('quota-team-studios')).toHaveTextContent('1 / 7');
    expect(screen.getByTestId('quota-storage')).toHaveTextContent(
      '38 GiB / 100 TiB',
    );
  });

  it('says both of the two things this page owes the user', async () => {
    // Membership and credits are separate legs. Somebody who reads a tier as
    // including generation allowance finds out part-way through generating.
    // Nothing computes tax yet (#170), so that sentence stops at "excludes
    // tax".
    membershipMock.mockResolvedValue(answer({ subscription: subscription() }));
    setup();

    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('membership-no-credits')).toHaveTextContent(
      'no generation credits',
    );
    expect(screen.getByTestId('membership-tax-note')).toHaveTextContent(
      'Prices exclude tax',
    );
    // "Tax is added at checkout" was removed once already in #106.
    expect(screen.getByTestId('membership-tax-note')).not.toHaveTextContent(
      'checkout',
    );
  });

  it('states what a year saves and promises nothing about changing plans', async () => {
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ period: 'year' }) }),
    );
    setup();

    await screen.findByTestId('current-tier-name');
    const saveLine = screen.getByTestId('membership-save-line');
    expect(saveLine).toHaveTextContent('Two months free');
    // The website's green for the same line, from the seven-colour palette.
    expect(saveLine.className).toContain('text-status-success-foreground');
    const page = document.body.textContent ?? '';
    // How a change is prorated is not something this page says a word about;
    // of refunds it says one thing, that a started period has none.
    expect(screen.getByTestId('membership-refund-note')).toHaveTextContent('is not refunded');
    expect(page.match(/refund/gi)).toHaveLength(1);
    for (const promise of ['prorat', 'credit back', 'downgrade']) {
      expect(page.toLowerCase()).not.toContain(promise);
    }
  });

  it('moves the prices and the saving line when the switcher is pressed', async () => {
    // This page's central interaction, and nothing had ever pressed it: the
    // matrix tests feed `selectedPeriod` in as a prop, so the stretch from
    // the button to the state was never walked.
    const user = userEvent.setup();
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ period: 'year' }) }),
    );
    setup();

    await screen.findByTestId('tier-price-pro');
    expect(screen.getByTestId('tier-price-pro')).toHaveTextContent('$199.99');
    expect(screen.getByTestId('membership-save-line')).toHaveTextContent(
      'Two months free',
    );

    await user.click(screen.getByTestId('membership-period-month'));

    expect(screen.getByTestId('tier-price-pro')).toHaveTextContent('$19.99');
    // That line is about what a year saves. Beside monthly prices it
    // describes something other than what the user is looking at.
    expect(screen.queryByTestId('membership-save-line')).toBeNull();

    await user.click(screen.getByTestId('membership-period-year'));
    expect(screen.getByTestId('tier-price-pro')).toHaveTextContent('$199.99');
  });

  it('names the period beside the tier on the current-membership line', async () => {
    membershipMock.mockResolvedValue(
      answer({ subscription: subscription({ tier: 'pro', period: 'year' }) }),
    );
    setup();

    expect(await screen.findByTestId('current-tier-name')).toHaveTextContent(
      'PRO · Yearly',
    );
  });

  it('names the tier alone, with no dangling separator, when nothing is held', async () => {
    membershipMock.mockResolvedValue(
      answer({ tier: 'base', subscription: null }),
    );
    setup();

    const line = await screen.findByTestId('current-tier-name');
    expect(line).toHaveTextContent('Starter');
    expect(line.textContent).not.toContain('·');
  });

  it('keeps a period off the free tier while a first payment is unsettled', async () => {
    // The subscription row exists and carries a period while the tier in
    // force is still Starter. Composing from the period alone would read as
    // "Starter · Yearly", putting a billing period on a tier nobody pays
    // for. The cards already answer this with the held-and-actionable test,
    // and this line has to use the same one.
    membershipMock.mockResolvedValue(
      answer({
        tier: 'base',
        subscription: subscription({
          state: 'firstPaymentUnsettled',
          tier: 'pro',
          period: 'year',
        }),
      }),
    );
    setup();

    const line = await screen.findByTestId('current-tier-name');
    expect(line).toHaveTextContent('Starter');
    expect(line.textContent).not.toContain('·');
  });

  it('「各档对比」是表格第一列的表头，跟三个档位名同一行', async () => {
    // 它原本是表格上方一个单独的标题，于是第一列没有任何标签。
    membershipMock.mockResolvedValue(answer());
    setup();

    const table = await screen.findByRole('table');
    const headerRow = table.querySelectorAll('thead tr th');
    expect(headerRow).toHaveLength(4);
    expect(headerRow[0]).toHaveTextContent('Compare tiers');
    expect(headerRow[1]).toHaveTextContent('Starter');
    expect(headerRow[3]).toHaveTextContent('Team');
    // 表格外面不再有第二个「各档对比」。
    expect(screen.getAllByText('Compare tiers')).toHaveLength(1);
  });
});

describe('MembershipPanel while its answer is on the way (#307 A11/A12)', () => {
  /**
   * Opens the panel for an account on `tier`, with the answer never arriving.
   * @param tier - The tier the account was told it is on when it signed in.
   */
  function openPending(tier: 'base' | 'pro' | 'self_hosted' | 'enterprise'): void {
    useCurrentUserStore.getState().setUser({
      id: 'u-pending',
      name: 'u-pending',
      email: 'u-pending@x.test',
      personalStudio: null,
      membershipTier: tier,
    });
    membershipMock.mockReturnValue(new Promise(() => {}));
    setup();
  }

  it('shows the headings and the tier name at once, with bars only where data goes', () => {
    openPending('pro');

    expect(screen.getByText('Current membership')).toBeInTheDocument();
    expect(screen.getByText('My allowances')).toBeInTheDocument();
    expect(screen.getByText('Choose a membership')).toBeInTheDocument();
    expect(screen.getByTestId('loading-tier-name')).toHaveTextContent('PRO');
    // One placeholder under the tier name, the two allowance rows drawn as
    // rows, the tier cards drawn as cards — and no whole-panel placeholder.
    expect(screen.queryByTestId('section-skeleton')).toBeNull();
    expect(screen.getAllByTestId('quota-row-skeleton')).toHaveLength(2);
    expect(screen.getByTestId('current-tier-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('membership-skeleton')).toBeNull();
  });

  it('holds the billing line only for a tier that is paid for', () => {
    // A paid tier is followed by its next-charge line once loaded; the free
    // tier is followed by nothing unless a first payment is still unsettled,
    // so a row held for it would close up later.
    openPending('pro');
    expect(screen.getByTestId('current-tier-line')).toContainElement(
      screen.getByTestId('current-tier-skeleton'),
    );
    cleanup();

    openPending('base');
    expect(screen.queryByTestId('current-tier-line')).toBeNull();
    expect(screen.queryByTestId('current-tier-skeleton')).toBeNull();
  });

  it('draws the tier choice as a period switch and one card per offer', () => {
    openPending('base');

    const choice = screen.getByTestId('choose-tier-skeleton');
    expect(within(choice).getByTestId('period-switch-skeleton')).toBeInTheDocument();
    expect(within(choice).getAllByTestId('tier-card-skeleton')).toHaveLength(4);
  });

  it.each(['pro', 'base', 'enterprise', 'self_hosted'] as const)(
    'sizes the dialog to its content for %s, capped by the viewport',
    (tier) => {
      // A fixed height left the space under a shorter loaded panel empty, so
      // the frame follows its content and the loading frame takes the loaded
      // panel's shape instead.
      openPending(tier);
      const dialog = screen.getByRole('dialog');
      expect(dialog.className).toContain('max-h-[calc(100vh-80px)]');
      expect(dialog.className).not.toMatch(/(^|\s)h-\[/);
    },
  );

  it('draws the price notes, the comparison table and the contact line while waiting', () => {
    openPending('pro');

    // Fixed words appear as words, so these rows are as tall as they will be.
    expect(screen.getByTestId('membership-no-credits')).toBeInTheDocument();
    expect(screen.getByText('Compare tiers')).toBeInTheDocument();
    for (const [tier, name] of [['base', 'Starter'], ['pro', 'PRO'], ['team', 'Team']]) {
      expect(screen.getByTestId(`compare-column-${tier}`)).toHaveTextContent(name);
    }
    // Every figure is a bar until the answer brings it: seven rows, the six
    // ceilings plus running tasks (inner#1968 I-11), three tiers each.
    expect(screen.getAllByTestId('compare-cell-skeleton')).toHaveLength(21);
    expect(screen.getByTestId('membership-contact-priced')).toBeInTheDocument();
  });

  it('holds the tax line and the refund rule as bars until the answer says how the plan is sold', () => {
    // A one-time purchase cannot be cancelled and its prices include tax, so
    // the renewing plan's sentences would be untrue there until the answer.
    openPending('base');

    const choice = within(screen.getByTestId('choose-tier-skeleton'));
    expect(choice.getAllByTestId('price-note-skeleton')).toHaveLength(2);
    expect(screen.queryByTestId('membership-tax-note')).toBeNull();
    expect(screen.queryByTestId('membership-refund-note')).toBeNull();
    expect(document.body.textContent).not.toContain('cancel at any time');
    expect(document.body.textContent).not.toContain('Prices exclude tax');
  });

  it.each(['self_hosted', 'enterprise'] as const)(
    'leaves out the tier table for %s, as the loaded panel does',
    (tier) => {
      openPending(tier);

      expect(screen.getByText('My allowances')).toBeInTheDocument();
      expect(screen.queryByText('Choose a membership')).toBeNull();
      expect(screen.getAllByTestId('section-skeleton')).toHaveLength(1);
    },
  );
});

describe('MembershipPanel for an enterprise account (inner#1968 F-20)', () => {
  const TIB = 1024 ** 4;

  /**
   * An enterprise answer with storage used and its cap.
   * @param storageLimitBytes - The agreement's storage cap, or null without an agreement.
   * @param storageBytes - Bytes used.
   * @returns The answer.
   */
  function enterprise(storageLimitBytes: number | null, storageBytes: number): AccountMembership {
    return answer({
      tier: 'enterprise',
      limits: null,
      usage: { teamStudios: 1, storageBytes },
      storageLimitBytes,
    } as Partial<AccountMembership>);
  }

  it('draws storage against the agreement for an active agreement', async () => {
    const used = Math.round(1.24 * TIB);
    membershipMock.mockResolvedValue(enterprise(5 * TIB, used));
    setup();

    const storage = await screen.findByTestId('quota-storage');
    expect(storage).toHaveTextContent(`${formatBytes(used)} / 5 TiB`);
  });

  it('draws storage as used against no cap without an agreement', async () => {
    const used = 320 * 1024 ** 3;
    membershipMock.mockResolvedValue(enterprise(null, used));
    setup();

    const storage = await screen.findByTestId('quota-storage');
    expect(storage).toHaveTextContent('320 GiB');
    expect(storage).not.toHaveTextContent(/320 GiB \/ \d/);
  });
});

describe('MembershipPanel running tasks row (inner#1968 I-11)', () => {
  it('I-11 the comparison table has a row for running tasks', async () => {
    const running = { base: 2, pro: 5, team: 10 } as const;
    const catalog = answer().catalog.map((offer) => ({
      ...offer,
      limits: { ...offer.limits, running_tasks_per_user: running[offer.tier as keyof typeof running] },
    }));
    membershipMock.mockResolvedValue(answer({ catalog }));
    setup();
    await screen.findByTestId('current-tier-name');
    expect(screen.getByTestId('compare-cell-base-runningTasksPerUser').textContent).toBe('2');
    expect(screen.getByTestId('compare-cell-pro-runningTasksPerUser').textContent).toBe('5');
    expect(screen.getByTestId('compare-cell-team-runningTasksPerUser').textContent).toBe('10');
  });
});

// A size holds a Latin unit, which on an Arabic line pulls the next number to its own side ("GiB / 5 GiB 1.5").
describe('byte sizes on an Arabic line (inner#2466)', () => {
  const NEAR_LIMIT = answer({ usage: { teamStudios: 1, storageBytes: 1.5 * GIB }, storageLimitBytes: 5 * GIB });

  it('keeps each size of the storage quota together, the number before its unit', async () => {
    setLocale('ar');
    membershipMock.mockResolvedValue(NEAR_LIMIT);
    setup();
    expect(await screen.findByTestId('quota-storage')).toHaveTextContent('\u20681.5 GiB\u2069 / \u20685 GiB\u2069');
  });

  it('keeps the size used against no cap together', async () => {
    setLocale('ar');
    membershipMock.mockResolvedValue(answer({ tier: 'enterprise', limits: null, usage: { teamStudios: 1, storageBytes: 1.5 * GIB }, storageLimitBytes: null }));
    setup();
    expect(await screen.findByTestId('quota-storage')).toHaveTextContent('\u20681.5 GiB\u2069 / ');
  });

  it('keeps the size on each tier card and in each comparison cell together', async () => {
    setLocale('ar');
    membershipMock.mockResolvedValue(answer());
    setup();
    await screen.findByTestId('current-tier-name');
    for (const [tier, size] of [['base', '5 GiB'], ['pro', '200 GiB'], ['team', '500 GiB']] as const) {
      expect.soft(screen.getByTestId(`tier-card-${tier}`)).toHaveTextContent(`\u2068${size}\u2069`);
      expect.soft(screen.getByTestId(`compare-cell-${tier}-storage`).textContent).toBe(`\u2068${size}\u2069`);
    }
  });

  it('adds nothing to them in English', async () => {
    membershipMock.mockResolvedValue(NEAR_LIMIT);
    setup();
    expect(await screen.findByTestId('quota-storage')).toHaveTextContent('1.5 GiB / 5 GiB');
    expect(document.body.textContent).not.toMatch(DIRECTION_MARKS);
  });
});
