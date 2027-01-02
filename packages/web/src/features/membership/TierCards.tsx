// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import { cardAction, formatPrice, getLocale } from '@breatic/shared';
import type {
  BillingPeriod,
  CardAction,
  ComparableMembershipTier,
  MembershipOffer,
  AccountMembership,
  MoveOffer,
  PlanKind,
  SubscriptionSituation,
  TierOffer,
  TierPrice,
} from '@breatic/shared';

import { Button } from '@web/components/ui/button';
import { daysLeft, yearSavingPercent } from '@web/features/membership/format';
import { SALES_EMAIL } from '@web/features/membership/pricing';
import { formatBytes } from '@web/lib/format-bytes';
import { useTranslation } from '@web/i18n/use-translation';

/** What the card grid needs to draw every card and decide every button. */
interface TierCardsProps {
  /** The priced tiers, cheapest first, as the server sends them. */
  offers: readonly TierOffer[];
  /** The tier in force on this account, one of the three on the price list. */
  currentTier: ComparableMembershipTier;
  /** Which period the switcher is on, which picks the price and the action. */
  selectedPeriod: BillingPeriod;
  /** Which situation the account's subscription is in. */
  situation: SubscriptionSituation;
  /** The period of the stored subscription, null when there is none. */
  heldPeriod: BillingPeriod | null;
  /** Whether this deployment sells subscriptions at all. */
  sellsSubscriptions: boolean;
  /** Whether a move can be started right now. */
  move: MoveOffer;
  /** How the held membership is paid for; absent means auto-renewing (inner#2158). */
  planKind?: PlanKind;
  /** The tier a running prepaid term was bought on, which renewing and upgrading count from (inner#2158 §13). */
  heldTier?: ComparableMembershipTier;
  /** What upgrading a running prepaid term to each higher tier costs now, or null. */
  upgradeQuotes?: AccountMembership['upgradeQuotes'];
  /** When the running prepaid term ends, ISO 8601, or null where none runs. */
  termEnd?: string | null;
  /** Whether one action is already running, so the buttons wait. */
  busy: boolean;
  /** The offer being moved to right now, whose card shows it is working. */
  choosing: MembershipOffer | null;
  /** Take the account to a tier over a period. */
  onChoose: (chosen: {
    tier: ComparableMembershipTier;
    period: BillingPeriod;
  }) => void;
}

/**
 * What stands in a priced card's price slot.
 *
 * A null price means two different things and they read differently. The free
 * tier has none because it costs nothing, and says so. A priced tier has none
 * where this deployment sells nothing, and "Free" there would be a claim that
 * PRO costs nothing — it costs what it costs wherever it is sold.
 * The figure itself carries the slot's own size; whatever the translator
 * wrote around it reads smaller and quieter, which is how the confirmed demo
 * sets the period apart from the number.
 * @param offer - The tier this card describes.
 * @param price - Its price over the selected period, or null.
 * @param period - Which period the switcher is on.
 * @param t - The translator.
 * @param locale - Which locale's conventions to write money in.
 * @returns What the price slot renders.
 */
function priceSlot(
  offer: TierOffer,
  price: TierPrice | null,
  period: BillingPeriod,
  t: ReturnType<typeof useTranslation>,
  locale: string,
): React.ReactNode {
  if (price) {
    const amount = formatPrice(price.priceCents, price.currency, locale);
    const line = t(`membership.priceSuffix.${period}`, { amount });
    // Split on the amount the translator placed rather than on a fixed
    // order, so a language that writes "monthly $19.99" keeps its own
    // arrangement while the figure still reads louder than the period.
    const at = line.indexOf(amount);
    const before = at < 0 ? '' : line.slice(0, at);
    const after = at < 0 ? line : line.slice(at + amount.length);
    return (
      <>
        <span className='text-xs font-normal text-foreground-secondary'>
          {before}
        </span>
        {at < 0 ? null : amount}
        <span className='text-xs font-normal text-foreground-secondary'>
          {after}
        </span>
      </>
    );
  }
  if (offer.tier === 'base') return t('membership.priceFree');
  // An em dash, not a sentence: there is no price to quote here and nothing
  // to explain about it.
  return '—';
}

/**
 * The purchase page's four cards: the three priced tiers and one to talk to us.
 *
 * The fourth is local to this component rather than a row of `catalog`,
 * because nothing about it comes from configuration: enterprise allowances are
 * agreed per customer, and `getMembershipLimits` narrows its argument to the
 * configured tiers on purpose so that every path from a tier to a ceiling has
 * to handle that tier explicitly. Inventing a `TierOffer` for it would defeat
 * exactly that.
 *
 * Which control each card carries is `cardAction`'s answer, not this file's.
 * That rule is built on `canMoveTo`, which the server reads too when it
 * decides whether to accept a change, so a button drawn here is one the
 * endpoint accepts and a blank card is a purchase nobody could have made.
 * @param props - The offers, the account's position and the selected period.
 * @returns The card grid.
 */
export const TierCards = React.memo(function TierCards({
  offers,
  currentTier,
  selectedPeriod,
  situation,
  heldPeriod,
  sellsSubscriptions,
  move,
  planKind,
  heldTier,
  upgradeQuotes = null,
  termEnd = null,
  busy,
  choosing,
  onChoose,
}: TierCardsProps): React.JSX.Element {
  const t = useTranslation();
  // Read rather than subscribed to: `useTranslation` already re-renders this
  // component when the locale changes, so this is the current one by the time
  // it runs.
  const locale = getLocale();

  return (
    // Each card spans three rows of this grid — head, body, control — through
    // subgrid, so a head that runs to one more line in some language makes
    // that row taller for every card in it, and the lists and controls below
    // still start on one line.
    <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
      {offers.map((offer) => {
        const price = offer.prices[selectedPeriod];
        const action = cardAction({
          card: offer.tier,
          selectedPeriod,
          accountTier: currentTier,
          sellsSubscriptions,
          situation,
          heldPeriod,
          move,
          planKind,
          heldTier,
          priced: price !== null,
        });
        const saving = yearSavingPercent(offer.prices);
        // A prepaid term is bought for a period chosen at checkout, so its
        // card quotes both: the month as the figure, the year under it.
        const prepaid = planKind === 'prepaid';
        const yearly = offer.prices.year;
        // The held tier of a prepaid term is the account's own card even
        // though it carries a renew button rather than the current label;
        // with no term running, the free tier is.
        const held = prepaid && (
          (heldTier === offer.tier && action === 'renew')
          || (offer.tier === 'base' && currentTier === 'base' && heldTier === undefined)
        );
        return (
          <TierCard
            key={offer.tier}
            testId={`tier-card-${offer.tier}`}
            name={t(`membership.tier.${offer.tier}`)}
            current={action === 'current' || held}
            heldLabel={held ? t('membership.action.current') : null}
            price={prepaid
              ? priceSlot(offer, offer.prices.month, 'month', t, locale)
              : priceSlot(offer, price, selectedPeriod, t, locale)}
            priceTestId={`tier-price-${offer.tier}`}
            // Only on the yearly view, and only where both prices exist to
            // compare. The monthly view is the price it is comparing against,
            // and the free tier has nothing to save.
            note={
              prepaid && yearly !== null
                ? (
                  <>
                    <span className='block'>{t('membership.priceSuffix.year', { amount: formatPrice(yearly.priceCents, yearly.currency, locale) })}</span>
                    {saving === null ? null : <span className='block'>{t('membership.yearSaving', { percent: saving })}</span>}
                  </>
                )
                : selectedPeriod === 'year' && saving !== null
                  ? t('membership.yearSaving', { percent: saving })
                  : null
            }
            noteTestId={`tier-note-${offer.tier}`}
            lines={[
              t('membership.card.storage', {
                value: formatBytes(offer.limits.storage_bytes),
              }),
              t('membership.card.teamStudios', {
                count: offer.limits.team_studios,
              }),
              t('membership.card.connections', {
                count: offer.limits.concurrent_editors,
              }),
            ]}
            action={
              <TierCardAction
                action={action}
                busy={busy}
                working={
                  choosing?.tier === offer.tier && choosing.period === selectedPeriod
                }
                tier={offer.tier}
                label={prepaidLabel(action, offer.tier, upgradeQuotes, t, locale) ?? t('membership.action.choose', {
                  tier: t(`membership.tier.${offer.tier}`),
                })}
                note={action === 'upgrade' && termEnd !== null && heldPeriod !== null
                  ? t(heldPeriod === 'year' ? 'membership.prepaid.prorateYear' : 'membership.prepaid.prorateMonth', { days: daysLeft(termEnd) })
                  : null}
                // A lower tier waits for the running prepaid term to end; a card with no price promises nothing.
                waitLabel={termEnd !== null && offer.tier !== 'base' && price !== null && action === 'blank'
                  ? t('membership.action.afterExpiry')
                  : null}
                inProgressLabel={t('membership.action.inProgress')}
                currentLabel={t('membership.action.current')}
                contactLabel={t('membership.contactSales')}
                onChoose={onChoose}
                period={selectedPeriod}
              />
            }
          />
        );
      })}
      {/* The fourth card. It never carries a price or a checkout, and it
          appears even where this deployment sells nothing — a self-hosted
          install has no shop, and this is the one card that was never a
          purchase in the first place. */}
      <TierCard
        testId='tier-card-enterprise'
        name={t('membership.tier.enterprise')}
        current={false}
        heldLabel={null}
        price={t('membership.priceOnRequest')}
        priceTestId='tier-price-enterprise'
        note={null}
        noteTestId='tier-note-enterprise'
        lines={[
          t('membership.card.enterpriseScale'),
          t('membership.card.enterpriseGovernance'),
        ]}
        action={
          <TierCardAction
            action={cardAction({
              card: 'enterprise',
              selectedPeriod,
              accountTier: currentTier,
              sellsSubscriptions,
              situation,
              heldPeriod,
              move,
            })}
            busy={busy}
            working={false}
            tier={null}
            label=''
            note={null}
            waitLabel={null}
            inProgressLabel=''
            currentLabel=''
            contactLabel={t('membership.contactSales')}
            onChoose={onChoose}
            period={selectedPeriod}
          />
        }
      />
    </div>
  );
});

/** One card's contents, already turned into the words it shows. */
interface TierCardProps {
  /** Identifies the card for tests. */
  testId: string;
  /** The tier's name, in the interface language. */
  name: string;
  /** Whether this is the card the account is on. */
  current: boolean;
  /** Beside the name on the card a prepaid term holds, what says it is held; else null. */
  heldLabel: string | null;
  /** The price, or what stands in for one. */
  price: React.ReactNode;
  /** Identifies the price slot for tests. */
  priceTestId: string;
  /** The small line under the price, or null where there is none. */
  note: React.ReactNode;
  /** Identifies the small line for tests. */
  noteTestId: string;
  /** Two or three lines summarising what the tier gives. */
  lines: readonly string[];
  /** Whatever control this card carries. */
  action: React.ReactNode;
}

/**
 * One card, drawn the same way whether its figures came from configuration.
 *
 * The card the account is on is filled with `bg-accent` and outlined with
 * `border-active-border`: the fill moves away from the page in both themes,
 * and that border is the one colour this product uses to say "this one".
 * @param props - The card's words and its control.
 * @param props.testId - Identifies the card for tests.
 * @param props.name - The tier's name.
 * @param props.current - Whether this is the card the account is on.
 * @param props.heldLabel - What says a prepaid term holds this card, or null.
 * @param props.price - The price, or what stands in for one.
 * @param props.priceTestId - Identifies the price slot for tests.
 * @param props.note - The small line under the price, or null.
 * @param props.noteTestId - Identifies the small line for tests.
 * @param props.lines - The lines summarising what the tier gives.
 * @param props.action - Whatever control this card carries.
 * @returns The card.
 */
function TierCard({
  testId,
  name,
  current,
  heldLabel,
  price,
  priceTestId,
  note,
  noteTestId,
  lines,
  action,
}: TierCardProps): React.JSX.Element {
  return (
    <div
      data-testid={testId}
      aria-current={current ? 'true' : undefined}
      className={
        current
          ? 'row-span-3 grid grid-rows-subgrid rounded-chrome border border-active-border bg-accent p-4'
          : 'row-span-3 grid grid-rows-subgrid rounded-chrome border border-border p-4'
      }
    >
      <div className='flex flex-col gap-1'>
        <div className='flex items-center justify-between gap-2'>
          {/* On the current card's accent fill the panel's muted grey falls
            under 4.5:1 in the dark theme; the row token is the one made for
            recessive text on that fill. */}
          <div className={current
            ? 'text-xs font-bold uppercase tracking-[0.04em] text-row-foreground-muted'
            : 'text-xs font-bold uppercase tracking-[0.04em] text-muted-foreground'}
          >
            {name}
          </div>
          {heldLabel === null ? null : (
            <span className='text-xs font-semibold text-foreground' data-testid={`${testId.replace('tier-card-', 'tier-held-')}`}>
              {heldLabel}
            </span>
          )}
        </div>
        <div className='text-xl font-bold tabular-nums' data-testid={priceTestId}>
          {price}
        </div>
        <div className='text-xs text-foreground-secondary' data-testid={noteTestId}>
          {note}
        </div>
      </div>
      <ul className='list-disc space-y-1 ps-4 text-sm text-foreground-secondary'>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {/* Its own row of the shared grid, so the controls line up however tall
          the bodies are. */}
      <div>{action}</div>
    </div>
  );
}

/**
 * The words on a prepaid term's renew or upgrade button (inner#2158 §8.7): an
 * upgrade names the difference it costs now, or only says upgrade where no
 * quote could be read.
 * @param action - What the card offers.
 * @param tier - The card's tier.
 * @param quotes - The upgrade quotes, or null.
 * @param t - The translator.
 * @param locale - Which locale's conventions to write money in.
 * @returns The words, or null for any other action.
 */
function prepaidLabel(
  action: CardAction,
  tier: ComparableMembershipTier,
  quotes: AccountMembership['upgradeQuotes'],
  t: ReturnType<typeof useTranslation>,
  locale: string,
): string | null {
  if (action === 'renew') return t('membership.action.renew');
  if (action !== 'upgrade') return null;
  const quote = tier === 'base' ? undefined : quotes?.[tier];
  return quote === undefined
    ? t('membership.action.upgrade')
    : t('membership.action.upgradeFor', { amount: formatPrice(quote.amountCents, quote.currency, locale) });
}

/**
 * A card button's frame. The cards are a fixed quarter of the panel, and a
 * label such as an upgrade with its amount or the wait for a term to end runs
 * longer than that in some languages, so the label wraps inside its own card
 * and the button grows to hold it.
 */
const CARD_BUTTON = 'h-auto min-h-[var(--btn-inline)] w-full whitespace-normal py-1 text-center';

/** What one card's control needs. */
interface TierCardActionProps {
  /** What this card offers, decided by the shared rule. */
  action: CardAction;
  /** Whether an action is already running. */
  busy: boolean;
  /** Whether the running action is this card's own. */
  working: boolean;
  /** Which tier this card sells, null on the card that sells none. */
  tier: ComparableMembershipTier | null;
  /** Which period the switcher is on. */
  period: BillingPeriod;
  /** The button's words. */
  label: string;
  /** A line under the button, or null. */
  note: string | null;
  /** On a card that waits for the running term to end, what it says instead of a button; else null. */
  waitLabel: string | null;
  /** What it says while a bought move waits on its invoice. */
  inProgressLabel: string;
  /** What stands where a button would be on the card in force. */
  currentLabel: string;
  /** What the card that sells nothing offers instead. */
  contactLabel: string;
  /** Take the account to this card's offer. */
  onChoose: (chosen: {
    tier: ComparableMembershipTier;
    period: BillingPeriod;
  }) => void;
}

/**
 * The control on one card, or a slot of the same height.
 *
 * A card that cannot be moved to stays empty rather than showing a disabled
 * button or a sentence explaining the refusal: the user is looking at what
 * they can buy, not at a list of what they cannot. The empty slot keeps the
 * height of a button so the row of cards stays lined up.
 * @param props - What this card offers and how to take it.
 * @param props.action - What this card offers, decided by the shared rule.
 * @param props.busy - Whether an action is already running.
 * @param props.working - Whether the running action is this card's own.
 * @param props.tier - Which tier this card sells.
 * @param props.period - Which period the switcher is on.
 * @param props.label - The button's words.
 * @param props.note - A line under the button, or null.
 * @param props.waitLabel - What a card waiting for the term to end says, or null.
 * @param props.inProgressLabel - What it says while a move waits on payment.
 * @param props.currentLabel - What stands on the card in force.
 * @param props.contactLabel - What the card that sells nothing offers.
 * @param props.onChoose - Take the account to this card's offer.
 * @returns The control, or a slot the height of one.
 */
function TierCardAction({
  action,
  busy,
  working,
  tier,
  period,
  label,
  note,
  waitLabel,
  inProgressLabel,
  currentLabel,
  contactLabel,
  onChoose,
}: TierCardActionProps): React.JSX.Element {
  const handleClick = React.useCallback(() => {
    if (tier) onChoose({ tier, period });
  }, [onChoose, tier, period]);

  if (action === 'contactSales') {
    return (
      <Button asChild type='button' variant='outline' size='sm' className='w-full'>
        <a href={`mailto:${SALES_EMAIL}`} target='_blank' rel='noopener noreferrer' data-testid='membership-contact-sales'>
          {contactLabel}
        </a>
      </Button>
    );
  }
  if (action === 'current') {
    return (
      <span
        className='flex h-[var(--btn-inline)] items-center justify-center text-xs font-semibold text-foreground'
        data-testid={`tier-current-${tier}`}
      >
        {currentLabel}
      </span>
    );
  }
  // Blank, and still the height of a button: the four cards line their
  // bodies up against each other, and a slot that collapses moves the three
  // lines above it out of line with its neighbours.
  if (action === 'blank') {
    // A lower tier during a running prepaid term: unavailable until it ends.
    if (waitLabel !== null) {
      return (
        <Button type='button' size='sm' variant='outline' className={CARD_BUTTON} disabled>
          {waitLabel}
        </Button>
      );
    }
    return <span className='block h-[var(--btn-inline)]' />;
  }
  const button = (
    <Button
      type='button'
      size='sm'
      className={CARD_BUTTON}
      disabled={busy || action === 'inProgress'}
      loading={working}
      data-testid={`membership-choose-${tier}`}
      onClick={handleClick}
    >
      {action === 'inProgress' ? inProgressLabel : label}
    </Button>
  );
  if (note === null) return button;
  return (
    <div className='flex flex-col gap-1'>
      {button}
      <span className='text-xs text-foreground-secondary'>{note}</span>
    </div>
  );
}
