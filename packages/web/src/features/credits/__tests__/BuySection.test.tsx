// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The "buy credits" screen, and the confirmation step in front of it
 * (task #13 §4.7).
 *
 * This screen only **starts** a purchase. How far along a payment is belongs to
 * the purchase history, so half of what is asserted here is what is *not* on
 * this screen.
 *
 * The refund-rule tick lives on the confirmation dialog, not at the bottom of
 * the screen: it belongs to this one purchase rather than standing as a notice
 * on the page. Until it is ticked, the pay button stays disabled.
 */

import type { CreditDecimal } from '@breatic/shared';

import * as React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocale } from '@breatic/shared';
import type { CreditOverview } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { BuySection } from '@web/features/credits/sections/BuySection';
import { toast } from '@web/lib/toast';

const fetchTiers = vi.fn();
const startCheckout = vi.fn();
vi.mock('@web/data/api/payment', () => ({
  paymentApi: {
    tiers: () => fetchTiers(),
    checkout: (...args: unknown[]) => startCheckout(...args),
  },
}));

const PACKS = [
  { credits: 830, priceCents: 1000, currency: 'usd' },
  { credits: 1700, priceCents: 2000, currency: 'usd' },
  { credits: 4320, priceCents: 5000, currency: 'usd' },
  { credits: 8690, priceCents: 10000, currency: 'usd' },
  { credits: 43660, priceCents: 50000, currency: 'usd' },
];

/**
 * The consent sentence, as the server hands it over. The stored wording marks
 * the clause it stresses with `**`, the way every locale file writes it.
 */
const CONSENT_TEXT =
  'I ask for the credits right away, and **once I use any of them this purchase can no longer be refunded**. Unused credits are refunded in full within 30 days.';

/** The refund rule, as the server hands it over. */
const REFUND_LINES = [
  'Bought within 30 days and spent nothing? Refunded in full to the card.',
  'Spend any one of them and this purchase can no longer be refunded.',
  'Past 30 days, no refund.',
];

beforeEach(() => {
  vi.clearAllMocks();
  fetchTiers.mockResolvedValue({
    packs: PACKS,
    confirmTimeoutMs: 15000,
    refundLines: REFUND_LINES,
    consentText: CONSENT_TEXT,
  });
  startCheckout.mockResolvedValue({ url: 'https://checkout.stripe.test/x' });
});

/**
 * An overview with nothing in it: this screen asks about packs, not balances.
 * @param over - Fields to override.
 * @returns The overview.
 */
function overview(over: Partial<CreditOverview> = {}): CreditOverview {
  return {
    assignedCredits: '0.000000' as CreditDecimal,
    unassignedCredits: '0.000000' as CreditDecimal,
    underRefundCredits: '0.000000' as CreditDecimal,
    charging: true,
    selling: true,
    studios: [],
    ...over,
  };
}

/**
 * Render the buy screen.
 * @param over - Overview fields to override.
 * @returns The render result.
 */
function renderBuy(over: Partial<CreditOverview> = {}): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BuySection overview={overview(over)} />
    </QueryClientProvider>,
  );
}

describe('the buy screen', () => {
  it('lists every pack on offer', async () => {
    renderBuy();
    await waitFor(() => {
      expect(screen.getAllByTestId('credit-pack')).toHaveLength(5);
    });
  });

  it('gives each pack its price and what it grants', async () => {
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    expect(packs[0].textContent).toContain('830');
    expect(packs[0].textContent).toContain('10');
    expect(packs[4].textContent).toContain('43,660');
  });

  it('says the price excludes tax and that credits need assigning', async () => {
    renderBuy();
    await screen.findAllByTestId('credit-pack');
    expect(screen.getByTestId('buy-tax-notice')).toBeInTheDocument();
    expect(screen.getByTestId('buy-assign-notice')).toBeInTheDocument();
  });

  it('shows the refund rule in full before anything is bought', async () => {
    // The confirmation dialog asks the buyer to agree to it, so it has to be
    // readable on the screen that leads there.
    renderBuy();
    await screen.findAllByTestId('credit-pack');
    const rule = screen.getByTestId('buy-refund-rule');
    for (const line of REFUND_LINES) {
      expect(rule.textContent).toContain(line);
    }
  });

  it('asks again in the new language when the language changes', async () => {
    // The refund rule comes back translated, so the language is part of what
    // was asked for. Left out of the query key, that block stays in the
    // previous language until the answer goes stale — up to five minutes.
    renderBuy();
    await screen.findAllByTestId('credit-pack');
    expect(fetchTiers).toHaveBeenCalledTimes(1);

    await act(async () => {
      setLocale('zh-CN');
    });
    await waitFor(() => {
      expect(fetchTiers).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      setLocale('en');
    });
  });

  it('shows nothing about a payment in flight', async () => {
    renderBuy();
    await screen.findAllByTestId('credit-pack');
    // Where a purchase stands is the purchase history's job. This screen
    // starting to answer it would give a buyer two places to look.
    expect(screen.queryByTestId('purchase-status')).toBeNull();
  });

  it('offers nothing to buy where this deployment sells nothing', async () => {
    renderBuy({ selling: false });
    await waitFor(() => {
      expect(screen.queryAllByTestId('credit-pack')).toHaveLength(0);
    });
    expect(fetchTiers).not.toHaveBeenCalled();
  });
});

describe('the confirmation before paying', () => {
  it('opens on the pack that was chosen, and says what it is', async () => {
    const user = userEvent.setup();
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    await user.click(within(packs[1]).getByRole('button'));

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('1,700');
    expect(dialog.textContent).toContain('20');
    expect(screen.getByTestId('confirm-tax-note')).toBeInTheDocument();
  });

  it('carries the rule it asks the buyer to have read', async () => {
    const user = userEvent.setup();
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    await user.click(within(packs[0]).getByRole('button'));

    // The tick says the buyer has read this, and a modal dialog covers what is
    // behind it — the copy on the screen goes under an 80%-black scrim and out
    // of the accessibility tree at the same time. Asking someone to confirm a
    // rule they cannot see or hear is asking them to take our word for it.
    const rule = await screen.findByTestId('confirm-refund-rule');
    for (const line of REFUND_LINES) {
      expect(rule.textContent).toContain(line);
    }
  });

  it('puts the tick against the wording the server sent, not a copy of ours', async () => {
    // The version recorded against the purchase names this wording. A second
    // copy in the locale files would let the two drift, and the record would
    // then name a sentence the buyer never read.
    const user = userEvent.setup();
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    await user.click(within(packs[0]).getByRole('button'));

    const tick = await screen.findByTestId('confirm-consent');
    const label = tick.closest('label');
    expect(label).not.toBeNull();
    // The markers say which clause is stressed. Reaching the buyer as
    // characters, they would be reading asterisks in the middle of the
    // sentence they are about to agree to.
    expect(label!.textContent).toBe(
      'I ask for the credits right away, and once I use any of them this purchase can no longer be refunded. Unused credits are refunded in full within 30 days.',
    );
    const stressed = within(label!).getByText(
      'once I use any of them this purchase can no longer be refunded',
    );
    expect(stressed.tagName).toBe('STRONG');
    // Preflight ships `strong { font-weight: bolder }`, and `bolder` steps up
    // from the inherited weight. Pinned, the way the two other renderers of
    // this same markup pin it (`index.css` for the document body and the chat).
    expect(stressed.className).toContain('font-bold');
  });

  it('tells the server the consent was given', async () => {
    // The server refuses a checkout that does not carry it, so this is the
    // half of the gate the screen is responsible for.
    const user = userEvent.setup();
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));

      await waitFor(() => {
        expect(startCheckout).toHaveBeenCalled();
      });
      expect(startCheckout.mock.calls[0][0]).toMatchObject({
        consented: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('holds the pay button until the consent is ticked', async () => {
    const user = userEvent.setup();
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    await user.click(within(packs[0]).getByRole('button'));

    const pay = await screen.findByTestId('confirm-pay');
    expect(pay).toBeDisabled();

    await user.click(screen.getByTestId('confirm-consent'));
    expect(pay).toBeEnabled();
  });

  it('keeps the consent as given while the checkout is on its way', async () => {
    const user = userEvent.setup();
    startCheckout.mockReturnValueOnce(new Promise(() => {}));
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');
    await user.click(within(packs[0]).getByRole('button'));
    const box = await screen.findByTestId('confirm-consent');
    await user.click(box);
    await user.click(screen.getByTestId('confirm-pay'));

    await waitFor(() => expect(box).toBeDisabled());
    await user.click(box);
    expect(box).toBeChecked();
  });

  it('starts the checkout for the chosen pack and hands the buyer over', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[2]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));

      await waitFor(() => {
        expect(startCheckout).toHaveBeenCalledTimes(1);
      });
      expect(startCheckout.mock.calls[0][0]).toMatchObject({
        price_cents: 5000,
      });
      await waitFor(() => {
        expect(assign).toHaveBeenCalledWith('https://checkout.stripe.test/x');
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lets the buyer try again when starting the checkout failed', async () => {
    const user = userEvent.setup();
    startCheckout.mockRejectedValue(new Error('offline'));
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      const pay = screen.getByTestId('confirm-pay');
      await user.click(pay);

      await waitFor(() => {
        expect(startCheckout).toHaveBeenCalledTimes(1);
      });
      // The dialog is still the only place this purchase can be started
      // from, so the button has to come back rather than leaving the buyer
      // to work out that closing and reopening frees it.
      await waitFor(() => {
        expect(pay).toBeEnabled();
      });
      await user.click(pay);
      await waitFor(() => {
        expect(startCheckout).toHaveBeenCalledTimes(2);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('spins the pay button while the checkout starts, and drops the spin on failure', async () => {
    const user = userEvent.setup();
    let fail: (reason: Error) => void = () => undefined;
    startCheckout.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      const pay = screen.getByTestId('confirm-pay');
      const label = pay.textContent;
      await user.click(pay);

      await waitFor(() => {
        expect(pay).toHaveAttribute('aria-busy', 'true');
      });
      expect(pay).toHaveAttribute('aria-disabled', 'true');
      expect(pay.textContent).toBe(label);

      fail(new Error('offline'));
      await waitFor(() => {
        expect(pay).toBeEnabled();
      });
      expect(pay).not.toHaveAttribute('aria-busy');
      expect(pay).not.toHaveAttribute('aria-disabled');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // inner#1490: the checkout is held outside the dialog, so choosing the same
  // pack again while it is out finds Pay still waiting and sends nothing.
  it('keeps Pay waiting when the same pack is chosen again while its checkout is out', async () => {
    const user = userEvent.setup();
    startCheckout.mockReturnValue(new Promise(() => {}));
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));
      await waitFor(() => expect(startCheckout).toHaveBeenCalledTimes(1));
      expect(startCheckout.mock.calls[0][1]).toEqual(expect.any(String));

      await user.click(screen.getByRole('button', { name: /cancel/i }));
      await user.click(within(packs[0]).getByRole('button'));
      const pay = await screen.findByTestId('confirm-pay');
      expect(pay).toHaveAttribute('aria-busy', 'true');
      await user.click(pay);
      expect(startCheckout).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('holds Pay without a spin on another pack while one checkout is out', async () => {
    const user = userEvent.setup();
    startCheckout.mockReturnValue(new Promise(() => {}));
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));
      await waitFor(() => expect(startCheckout).toHaveBeenCalledTimes(1));

      await user.click(screen.getByRole('button', { name: /cancel/i }));
      await user.click(within(packs[1]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      const pay = screen.getByTestId('confirm-pay');
      expect(pay).toBeDisabled();
      expect(pay).not.toHaveAttribute('aria-busy');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the spin on the pay button once the browser is leaving for Stripe', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      const pay = screen.getByTestId('confirm-pay');
      await user.click(pay);

      await waitFor(() => {
        expect(assign).toHaveBeenCalled();
      });
      expect(pay).toHaveAttribute('aria-busy', 'true');
      expect(pay).toHaveAttribute('aria-disabled', 'true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closes when the buyer comes back from Stripe through the page cache, so it is ticked again', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));
      await waitFor(() => expect(assign).toHaveBeenCalled());

      act(() => void window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await waitFor(() => expect(screen.queryByTestId('confirm-pay')).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends the buyer time zone along, since nothing later knows it', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('location', { assign: vi.fn(), href: 'https://app.test/s/mine' });
    try {
      renderBuy();
      const packs = await screen.findAllByTestId('credit-pack');
      await user.click(within(packs[0]).getByRole('button'));
      await user.click(await screen.findByTestId('confirm-consent'));
      await user.click(screen.getByTestId('confirm-pay'));

      await waitFor(() => {
        expect(startCheckout).toHaveBeenCalled();
      });
      const body = startCheckout.mock.calls[0][0] as { time_zone: string };
      expect(body.time_zone).toBe(
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['what the server said', new ApiException({ status: 422, message: 'This pack is no longer on sale.', fromServer: true }), 'This pack is no longer on sale.'],
    ['our own words for an answer our server did not write', new ApiException({ status: 403, message: 'Request failed with status code 403', fromServer: false }), 'That purchase could not be started. Try again.'],
  ])('tells a refused checkout with %s', async (_what, err, told) => {
    const toastError = vi.spyOn(toast, 'error');
    const user = userEvent.setup();
    startCheckout.mockRejectedValue(err);
    renderBuy();
    await user.click(within((await screen.findAllByTestId('credit-pack'))[0]).getByRole('button'));
    await user.click(await screen.findByTestId('confirm-consent'));
    await user.click(screen.getByTestId('confirm-pay'));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(told));
    toastError.mockRestore();
  });

  it('starts each purchase unticked', async () => {
    const user = userEvent.setup();
    renderBuy();
    const packs = await screen.findAllByTestId('credit-pack');

    await user.click(within(packs[0]).getByRole('button'));
    await user.click(await screen.findByTestId('confirm-consent'));
    await user.keyboard('{Escape}');

    await user.click(within(packs[1]).getByRole('button'));
    // The tick belongs to one purchase. Carried over to the next, it would
    // stand for a rule the buyer read about a different pack, and the pay
    // button would already be live on a dialog they have not looked at.
    expect(await screen.findByTestId('confirm-pay')).toBeDisabled();
  });
});
