// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { isolate, setLocale, t, type CreditDecimal, type CreditLotView, type PurchaseRow } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { PurchasesSection } from '@web/features/credits/sections/PurchasesSection';
import { AssignSection } from '@web/features/credits/sections/AssignSection';
import { RefundsSection } from '@web/features/credits/sections/RefundsSection';
import { CreditsTab } from '@web/pages/studio/container/tabs/CreditsTab';
import { formatMoney } from '@web/features/credits/section-chrome';
import { formatLocalDay } from '@web/lib/format-day';
import { creditSourceLabelKey, creditSourceText } from '@web/features/credits/credit-source-label';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

const history = vi.fn();
const fetchCreditLots = vi.fn();
const fetchStudioCredits = vi.fn();
const designateCreditLot = vi.fn();
const requestCreditLotRefund = vi.fn();
const listUserStudios = vi.fn();

vi.mock('@web/data/api/payment', () => ({ paymentApi: {
  history: (...args: unknown[]) => history(...args),
  resendConfirmation: vi.fn(),
  tiers: async () => ({ packs: [], confirmTimeoutMs: 15000, refundLines: [], consentText: '' }),
} }));
vi.mock('@web/data/api/credits', () => ({
  fetchCreditLots: (...args: unknown[]) => fetchCreditLots(...args),
  fetchStudioCredits: (...args: unknown[]) => fetchStudioCredits(...args),
  fetchStudioLedger: () => Promise.resolve({ items: [], nextCursor: null }),
  fetchLedgerFilters: () => Promise.resolve({ projects: [], members: [] }),
  designateCreditLot: (...args: unknown[]) => designateCreditLot(...args),
  requestCreditLotRefund: (...args: unknown[]) => requestCreditLotRefund(...args),
}));
vi.mock('@web/data/api/studios', () => ({ studiosApi: { listUserStudios: () => listUserStudios() } }));
vi.mock('@web/lib/use-scrolled-to-end', () => ({ useScrolledToEnd: () => ({ scrollerRef: () => {}, sentinelRef: () => {} }) }));

const clients: QueryClient[] = [];

/**
 * Mount the actual credit surface with its query and route context.
 * @param child - The actual component under test.
 */
function mount(child: React.ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter>{child}</MemoryRouter></TooltipProvider></QueryClientProvider>);
}

/**
 * Supply a complete enterprise lot with its immutable original contract.
 * @param over - Actual lot fields to replace.
 * @returns The API-shaped lot.
 */
function enterpriseLot(over: Partial<CreditLotView> = {}): CreditLotView {
  return {
    id: 'enterprise-lot', sourceKind: 'enterprise', giftOrigin: null, contractNumber: 'CONTRACT-174',
    purchasedCredits: '100.000000' as CreditDecimal, remainingCredits: '100.000000' as CreditDecimal,
    designatedStudioId: null, designatedStudioName: null, designated: false, paidCents: null,
    currency: null, lifecycle: 'active', refundAttempts: 0, everSpent: false, everRestored: false,
    createdAt: new Date().toISOString(), ...over,
  };
}

/**
 * Supply an acquired source independently of a Stripe payment.
 * @param kind - The actual source kind.
 * @returns The exact-decimal purchase history row.
 */
function acquisition(kind: 'enterprise' | 'compensation'): PurchaseRow {
  return {
    rowId: `${kind}-source`, sourceKind: kind, giftOrigin: null,
    contractNumber: kind === 'enterprise' ? 'CONTRACT-174' : null, paymentId: null,
    amountCents: null, totalCents: null, taxCents: null, currency: 'usd',
    creditsGranted: '100.000000' as CreditDecimal, remainingCredits: '100.000000' as CreditDecimal,
    lifecycle: 'active', designatedStudioId: null, designatedStudioName: null,
    status: null, canResend: false, createdAt: '2026-11-19T00:00:00.000Z',
  };
}

/** The provenance words as each language's catalog has them. */
const languages = LOCALE_CATALOGS.map(([locale, catalog]) => ({
  locale,
  gift: String(readPath(catalog, 'credits.source.gift')),
  compensation: String(readPath(catalog, 'credits.sourceDetail.compensation')),
  enterprise: String(readPath(catalog, 'credits.source.enterprise')),
  offline: String(readPath(catalog, 'credits.refundReason.offlineContract')),
  online: String(readPath(catalog, 'credits.onlinePurchaseRefundTitle')),
  general: String(readPath(catalog, 'credits.refundTitle')),
}));

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en');
  history.mockResolvedValue({ items: [acquisition('compensation'), acquisition('enterprise')], nextCursor: null });
  fetchCreditLots.mockResolvedValue({ items: [enterpriseLot()], nextCursor: null });
  listUserStudios.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setLocale('en');
});

describe('enterprise and gift provenance in the actual product surfaces', () => {
  it('classifies recorded registration and compensation without guessing missing gift origin', () => {
    expect(creditSourceLabelKey({ sourceKind: 'gift', giftOrigin: 'registration' })).toBe('credits.source.trial');
    expect(creditSourceLabelKey({ sourceKind: 'gift', giftOrigin: 'operator' })).toBe('credits.source.gift');
    expect(creditSourceLabelKey({ sourceKind: 'gift', giftOrigin: null })).toBe('credits.source.gift');
    expect(creditSourceLabelKey({ sourceKind: 'compensation' })).toBe('credits.source.gift');
  });

  it('keeps the category, the subtype and the contract in one piece each in Arabic (inner#2466)', () => {
    setLocale('ar');
    const parts = [t('credits.source.enterprise'), t('credits.sourceDetail.enterprise'), t('credits.contractReference', { contract: isolate('CONTRACT-174', 'ar') }), 'CONTRACT-174'];
    expect(pulledApart(creditSourceText(enterpriseLot(), t), parts)).toEqual([]);
  });

  it('writes the source as a plain line in English', () => {
    expect(creditSourceText(enterpriseLot(), t)).toBe(['credits.source.enterprise', 'credits.sourceDetail.enterprise'].map((key) => t(key)).join(' · ') + ' · Contract CONTRACT-174');
  });

  it.each(languages)('shows compensation detail and the original enterprise contract in $locale', async ({ locale, gift, compensation, enterprise }) => {
    setLocale(locale);
    mount(<PurchasesSection userId='account-174' charging />);
    const rows = await screen.findAllByTestId('purchase-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(gift);
    expect(rows[0]).toHaveTextContent(compensation);
    expect(rows[1]).toHaveTextContent(enterprise);
    expect(rows[1]).toHaveTextContent('CONTRACT-174');
    expect(rows[1]).not.toHaveTextContent('$');
    expect(screen.queryAllByTestId('purchase-status')).toHaveLength(0);
    expect(screen.queryAllByTestId('resend-confirmation')).toHaveLength(0);
  });

  it('keeps the actual charged amount on an online payment', async () => {
    history.mockResolvedValue({ items: [{ ...acquisition('enterprise'), sourceKind: 'payment', contractNumber: null, paymentId: 'payment-174', amountCents: 2000, totalCents: 2240, taxCents: 240, status: 'completed' }], nextCursor: null });
    mount(<PurchasesSection userId='account-174' charging />);
    expect(await screen.findByTestId('purchase-row')).toHaveTextContent('$22.40');
  });

  it.each(languages)('shows the enterprise offline refund action in $locale', async ({ locale, enterprise, offline }) => {
    setLocale(locale);
    mount(<RefundsSection userId='account-174' charging selling />);
    expect(await screen.findByTestId('lot-remaining')).toHaveTextContent('100');
    expect(screen.getByText(offline)).toBeInTheDocument();
    expect(document.body).toHaveTextContent(enterprise);
    expect(document.body).toHaveTextContent('CONTRACT-174');
    expect(requestCreditLotRefund).not.toHaveBeenCalled();
  });

  it.each(languages)('scopes refund rules to online credit purchases in $locale', async ({ locale, online, general }) => {
    setLocale(locale);
    mount(<RefundsSection userId='account-174' charging selling />);
    expect(await screen.findByRole('heading', { level: 3, name: online })).toBeInTheDocument();
    expect(online).not.toBe(general);
  });

  it('shows the enterprise contract while assigning personal, team and unassigned destinations', async () => {
    const user = userEvent.setup();
    let destination: string | null = null;
    listUserStudios.mockResolvedValue([{ id: 'personal-174', name: 'Personal Studio 174', type: 'personal', myStudioRole: 'admin' }, { id: 'team-174', name: 'Team Studio 174', type: 'team', myStudioRole: 'admin' }]);
    fetchCreditLots.mockImplementation(async () => ({ items: [enterpriseLot({ designatedStudioId: destination, designated: destination !== null, designatedStudioName: destination === 'personal-174' ? 'Personal Studio 174' : destination === 'team-174' ? 'Team Studio 174' : null })], nextCursor: null }));
    designateCreditLot.mockImplementation(async (_lot: string, studio: string | null) => { destination = studio; });
    mount(<AssignSection userId='account-174' charging />);
    const picker = await screen.findByRole('combobox');
    expect(document.body).toHaveTextContent('CONTRACT-174');
    for (const [name, value] of [['Personal Studio 174', 'personal-174'], ['Team Studio 174', 'team-174'], ['Unassigned', null]] as const) {
      await user.click(picker);
      await user.click(await screen.findByRole('option', { name }));
      await waitFor(() => expect(designateCreditLot).toHaveBeenLastCalledWith('enterprise-lot', value));
      await waitFor(() => expect(picker).toHaveTextContent(name));
    }
    expect(designateCreditLot).toHaveBeenCalledTimes(3);
  });

  it('shows the actual enterprise provenance on a Studio lot', async () => {
    fetchStudioCredits.mockResolvedValue({ spendable: '100.000000', debt: '0.000000', lots: [{ id: 'studio-enterprise-174', sourceKind: 'enterprise', giftOrigin: null, contractNumber: 'CONTRACT-174', purchasedCredits: '100.000000', remainingCredits: '100.000000', buyerName: 'Enterprise buyer', buyerAvatarUrl: null, createdAt: '2026-11-19T00:00:00.000Z' }], ledger: { items: [], nextCursor: null } });
    mount(<CreditsTab slug='enterprise-studio-174' scroller={null} />);
    const lot = await screen.findByTestId('studio-lot-studio-enterprise-174');
    expect(lot).toHaveTextContent('Enterprise credits');
    expect(lot).toHaveTextContent('CONTRACT-174');
    expect(lot).toHaveTextContent('Enterprise buyer');
  });
});

// inner#2466: `20.00 US$ · 2026-12-23` on an Arabic line was drawn as `US$ · 2026-12-23 20.00`.
describe('an amount beside a date', () => {
  const AT = '2026-11-19T12:00:00.000Z';
  const DAY = formatLocalDay(AT);
  const paid = enterpriseLot({ id: 'paid-lot', sourceKind: 'payment', contractNumber: null, paidCents: 2000, currency: 'usd', createdAt: AT });
  const granted = enterpriseLot({ id: 'gift-lot', sourceKind: 'gift', giftOrigin: 'registration', contractNumber: null, createdAt: AT });
  const charged: PurchaseRow = { ...acquisition('enterprise'), rowId: 'charged', sourceKind: 'payment', contractNumber: null, paymentId: 'payment-174', amountCents: 2000, totalCents: 2000, taxCents: 0, status: 'completed', createdAt: AT };

  /**
   * The line a row opens with, holding the date.
   * @returns The element.
   */
  async function lineWithDay(): Promise<HTMLElement> {
    const row = (await screen.findAllByRole('listitem')).find((item) => item.textContent?.includes(DAY));
    return row!.querySelector<HTMLElement>('span.text-sm')!;
  }

  /**
   * Whether a value keeps its own direction in its line: alone in an element that sets one, or between isolating marks.
   * @param line - The line.
   * @param value - The value.
   * @returns True when nothing beside it can run into it.
   */
  function standsApart(line: HTMLElement, value: string): boolean {
    return [...line.querySelectorAll('bdi, [dir]')].some((part) => part.textContent?.trim() === value)
      || new RegExp(`[\u2066-\u2068]${value.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')}\u2069`).test(line.textContent ?? '');
  }

  const LINES = [
    ['a refundable purchase', () => { fetchCreditLots.mockResolvedValue({ items: [paid], nextCursor: null }); mount(<RefundsSection userId='account-174' charging selling />); }, true],
    ['a purchase to assign', () => { fetchCreditLots.mockResolvedValue({ items: [paid], nextCursor: null }); mount(<AssignSection userId='account-174' charging />); }, true],
    ['granted credits on the assign list', () => { fetchCreditLots.mockResolvedValue({ items: [granted], nextCursor: null }); mount(<AssignSection userId='account-174' charging />); }, false],
    ['a purchase in the history', () => { history.mockResolvedValue({ items: [charged], nextCursor: null }); mount(<PurchasesSection userId='account-174' charging />); }, true],
  ] as const;

  it.each(LINES)('keep apart in Arabic on %s', async (_what, show, money) => {
    setLocale('ar');
    show();
    const line = await lineWithDay();
    const lead = money ? formatMoney(2000, 'usd') : creditSourceText(granted, t);
    expect(line.textContent).toContain(lead);
    expect.soft(standsApart(line, lead), lead).toBe(true);
    expect.soft(standsApart(line, DAY), DAY).toBe(true);
  });

  it.each(LINES)('read as before in English on %s', async (_what, show, money) => {
    show();
    const line = await lineWithDay();
    // The history's state badge follows on the same line.
    const text = line.textContent!.replace(line.querySelector('[data-testid="purchase-status"]')?.textContent ?? '', '');
    expect(text.replace(/\s+/g, ' ')).toBe(`${money ? '$20.00' : creditSourceText(granted, t)} · ${DAY}`);
  });
});
