// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Credit packs priced with tax included (inner#2158 §6.4, §13, demo tab "积分购买（含税）"): where the pack list says
 * `taxIncluded`, the buy screen, the confirmation and the purchase history say the price includes tax and never
 * call a figure "before tax" (PD-19, PD-20, PD-21). Where it says nothing, every one of them reads as today
 * (CP-6). Paying still sends the browser to the page the checkout answer names, and coming back still confirms the
 * order the address names (PD-23).
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { setLocale } from '@breatic/shared';
import type { CreditDecimal, CreditOverview, PurchaseRow } from '@breatic/shared';

import { BuySection } from '@web/features/credits/sections/BuySection';
import { PurchasesSection } from '@web/features/credits/sections/PurchasesSection';
import { useCheckoutReturn } from '@web/features/credits/use-checkout-return';

const pay = vi.hoisted(() => ({ tiers: vi.fn(), checkout: vi.fn(), history: vi.fn(), resendConfirmation: vi.fn(), confirm: vi.fn(), cancel: vi.fn() }));
vi.mock('@web/data/api/payment', () => ({ paymentApi: pay }));
vi.mock('@web/data/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/analytics')>()),
  reportConversion: vi.fn(),
}));
vi.mock('@web/lib/use-scrolled-to-end', () => ({
  useScrolledToEnd: () => ({ scrollerRef: () => {}, sentinelRef: () => {} }),
}));

const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const CASHIER = `https://pay.example.test/pay/${PAYMENT_ID}`;

/**
 * The pack list, one pack of 830 credits at ¥70.
 * @param taxIncluded - The flag, or absent.
 * @returns The list.
 */
function tiers(taxIncluded?: boolean): Record<string, unknown> {
  return {
    packs: [{ credits: 830, priceCents: 7000, currency: 'cny' }],
    confirmTimeoutMs: 15000,
    refundLines: ['退款规则'],
    consentText: '我要求立即交付积分。',
    ...(taxIncluded === undefined ? {} : { taxIncluded }),
  };
}

/**
 * One ¥70 purchase still clearing, with no final total yet.
 * @returns The row.
 */
function clearing(): PurchaseRow {
  return {
    rowId: PAYMENT_ID,
    sourceKind: 'payment',
    paymentId: PAYMENT_ID,
    amountCents: 7000,
    totalCents: null,
    taxCents: null,
    currency: 'cny',
    creditsGranted: '830.000000' as CreditDecimal,
    remainingCredits: null,
    lifecycle: null,
    designatedStudioId: null,
    designatedStudioName: null,
    status: 'pending',
    createdAt: '2027-01-10T04:00:00.000Z',
    canResend: false,
  };
}

/**
 * Wrap a screen in a query client.
 * @param node - The screen.
 * @returns The render result.
 */
function show(node: React.ReactNode): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const OVERVIEW: CreditOverview = {
  assignedCredits: '0.000000' as CreditDecimal,
  unassignedCredits: '0.000000' as CreditDecimal,
  underRefundCredits: '0.000000' as CreditDecimal,
  charging: true,
  selling: true,
  studios: [],
};

let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  assign = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, href: 'https://app.test/s/mine', assign, reload: vi.fn() } as never);
  pay.checkout.mockResolvedValue({ paymentId: PAYMENT_ID, url: CASHIER });
  pay.history.mockResolvedValue({ items: [clearing()], nextCursor: null });
  setLocale('zh-CN');
});
afterEach(() => {
  cleanup();
  setLocale('en');
  vi.restoreAllMocks();
});

describe('tax included', () => {
  beforeEach(() => {
    pay.tiers.mockResolvedValue(tiers(true));
  });

  it('prices the pack and says the price includes tax on the buy screen (PD-19)', async () => {
    show(<BuySection overview={OVERVIEW} />);
    const [pack] = await screen.findAllByTestId('credit-pack');
    expect(pack).toHaveTextContent('¥70.00');
    expect(screen.getByTestId('buy-tax-notice')).toHaveTextContent(/^价格含税。$/);
    expect(document.body.textContent).not.toContain('标价不含税');
  });

  it('states the amount due as tax included in the confirmation (PD-20)', async () => {
    const user = userEvent.setup();
    show(<BuySection overview={OVERVIEW} />);
    const [pack] = await screen.findAllByTestId('credit-pack');
    await user.click(within(pack!).getByRole('button'));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('应付 ¥70.00（价格含税）');
    expect(dialog).not.toHaveTextContent('结账页面会显示加上当地税额后的最终金额');
  });

  it('shows a clearing purchase at its price, not as a figure before tax (PD-21)', async () => {
    show(<PurchasesSection userId='u1' charging />);
    const row = await screen.findByTestId('purchase-row');
    expect(row).toHaveTextContent('¥70.00');
    expect(row).not.toHaveTextContent('（税前）');
  });

  it('sends the buyer to the cashier page the checkout names (PD-23)', async () => {
    const user = userEvent.setup();
    show(<BuySection overview={OVERVIEW} />);
    const [pack] = await screen.findAllByTestId('credit-pack');
    await user.click(within(pack!).getByRole('button'));
    await user.click(await screen.findByTestId('confirm-consent'));
    await user.click(screen.getByTestId('confirm-pay'));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(CASHIER));
    expect(pay.checkout.mock.calls[0]![0]).toMatchObject({ price_cents: 7000, return_url: 'https://app.test/s/mine', consented: true });
  });
});

describe('tax not included, as today (CP-6)', () => {
  beforeEach(() => {
    pay.tiers.mockResolvedValue(tiers());
  });

  it('keeps the untaxed notice on the buy screen', async () => {
    show(<BuySection overview={OVERVIEW} />);
    await screen.findAllByTestId('credit-pack');
    expect(screen.getByTestId('buy-tax-notice')).toHaveTextContent('标价不含税，实付金额为标价加上当地税额，结账页面会显示最终金额。');
  });

  it('keeps the untaxed sentence in the confirmation', async () => {
    const user = userEvent.setup();
    show(<BuySection overview={OVERVIEW} />);
    const [pack] = await screen.findAllByTestId('credit-pack');
    await user.click(within(pack!).getByRole('button'));
    expect(await screen.findByTestId('confirm-tax-note')).toHaveTextContent('标价不含税。结账页面会显示加上当地税额后的最终金额。');
  });

  it('keeps the before-tax figure in the history', async () => {
    show(<PurchasesSection userId='u1' charging />);
    expect(await screen.findByTestId('purchase-row')).toHaveTextContent('¥70.00（税前）');
  });
});

describe('coming back from the cashier page (PD-23)', () => {
  /**
   * Mounts the return hook.
   * @returns Nothing visible.
   */
  function Probe(): React.JSX.Element {
    useCheckoutReturn({ confirmTimeoutMs: 50 });
    return <div />;
  }

  it('confirms the order the address names', async () => {
    pay.confirm.mockResolvedValue({ status: 'granted' });
    render(
      <MemoryRouter initialEntries={[`/s/mine?credits=1&session_id=${PAYMENT_ID}`]}>
        <Probe />
      </MemoryRouter>,
    );
    await waitFor(() => expect(pay.confirm).toHaveBeenCalledWith(PAYMENT_ID));
  });
});
