// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import {
  BILLING_PERIODS,
  cardAction,
  COMPARABLE_MEMBERSHIP_TIERS,
  holdsActionableSubscription,
  isComparableMembershipTier,
  subscriptionActions,
  type AccountMembership,
  type BillingPeriod,
  type ComparableMembershipTier,
  type MembershipOffer,
  type MembershipTier,
} from '@breatic/shared';

import { SectionSkeleton } from '@web/components/SectionSkeleton';
import { Button } from '@web/components/ui/button';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { Skeleton } from '@web/components/ui/skeleton';
import { formatBytes } from '@web/lib/format-bytes';
import { QuotaRow } from '@web/features/membership/QuotaRow';
import { SALES_EMAIL } from '@web/features/membership/pricing';
import { AutoRenewConfirmDialog } from '@web/features/membership/AutoRenewConfirmDialog';
import { PrepaidConfirmDialog, type PrepaidPurchase } from '@web/features/membership/PrepaidConfirmDialog';
import { SubscriptionLines } from '@web/features/membership/SubscriptionLines';
import { useSubscriptionActions } from '@web/features/membership/use-subscription-actions';
import { TierCards } from '@web/features/membership/TierCards';
import { SectionHeading } from '@web/features/membership/SectionHeading';
import { ReferralCodeSection } from '@web/features/referral/ReferralCodeSection';
import { TierComparison, TierComparisonSkeleton } from '@web/features/membership/TierComparison';
import { useTranslation } from '@web/i18n/use-translation';

/** What a tier's card offers while each prepaid purchase can still be made. */
const PREPAID_ACTION = { buy: 'choose', renew: 'renew', upgrade: 'upgrade' } as const;

/** The loaded panel's input. */
interface MembershipContentProps {
  /** The whole answer behind the panel. */
  membership: AccountMembership;
}

/**
 * A line offering to talk about something the price list does not cover.
 *
 * Every tier gets one, because every tier can run out of what the panel can
 * answer: the priced ones outgrow the table, self-hosted needs a licence, and
 * enterprise can only ask about the agreement its allowances live in. Only the
 * wording differs, and each placement carries its own test id so that no
 * placement can quietly go missing behind another one's assertion.
 * @param props - Which wording to use and which placement this is.
 * @param props.text - The sentence that precedes the address.
 * @param props.testId - Identifies this placement for tests.
 * @returns The line, with the address as a mail link.
 */
function ContactLine({
  text,
  testId,
}: {
  text: string;
  testId: string;
}): React.JSX.Element {
  return (
    <p className='text-sm text-foreground-secondary'>
      {text}{' '}
      <a
        href={`mailto:${SALES_EMAIL}`}
        target='_blank'
        rel='noopener noreferrer'
        data-testid={testId}
        className='underline underline-offset-2'
      >
        {SALES_EMAIL}
      </a>
    </p>
  );
}

/**
 * The panel once its one request has answered.
 *
 * Three sections, and which of them appear depends on what the tier can be
 * told about itself:
 *
 *   - The tier it is on. Priced tiers also get a price and an upgrade button.
 *   - Its allowances. Only the two counted account-wide are listed; the other
 *     five are read off the comparison table below — which is why
 *     `self_hosted`, which has ceilings but no table, lists them here instead.
 *   - The comparison table, for accounts that could move between the tiers on
 *     it. `self_hosted` is a deployment shape and `enterprise` is negotiated,
 *     so for those two there is nothing to compare against.
 *
 * A contact line appears on every tier, worded for what that tier has run out
 * of: scale for the priced ones, a licence for self-hosted, the agreement
 * itself for enterprise.
 * @param props - The membership to render.
 * @param props.membership - The whole answer behind the panel.
 * @returns The panel's body.
 */
export function MembershipContent({
  membership,
}: MembershipContentProps): React.JSX.Element {
  const t = useTranslation();
  const { tier, limits, usage, catalog, subscription, storageLimitBytes, taxIncluded, upgradeQuotes } = membership;
  // A prepaid membership the account holds is prepaid whatever else is said; otherwise the deployment's way of
  // selling, so a first purchase is confirmed behind its consent too (inner#2158 §13).
  const planKind = subscription?.planKind === 'prepaid' ? 'prepaid' : (membership.planKind ?? subscription?.planKind);
  const onPriceList = isComparableMembershipTier(tier);
  // Every purchase is confirmed first, behind its consent (inner#1058): a
  // prepaid one in `confirming`, an auto-renewing one in `confirmingOffer`.
  const [confirming, setConfirming] = React.useState<PrepaidPurchase | null>(null);
  const [confirmingOffer, setConfirmingOffer] = React.useState<MembershipOffer | null>(null);
  const closeConfirming = React.useCallback(() => {
    setConfirming(null);
    setConfirmingOffer(null);
  }, []);
  const { choose, cancel, resume, busy, pending, charging } =
    useSubscriptionActions(subscription, closeConfirming);
  const changeConfirming = React.useCallback((open: boolean) => {
    if (!open) closeConfirming();
  }, [closeConfirming]);
  // What this account may do, decided on the same rule the server enforces.
  // Both ends asking their own version is what drew a resume button the
  // server always refused, and an upgrade entrance during the retry window
  // that design §13 says not to draw.
  const actions = React.useMemo(
    () =>
      subscriptionActions(
        subscription?.state ?? 'none',
        subscription?.cancelAtPeriodEnd ?? false,
        planKind,
      ),
    [subscription?.state, subscription?.cancelAtPeriodEnd, planKind],
  );

  // Two questions about the same column, and they have different answers.
  //
  // `boughtPeriod` is which period this account is being charged over. A
  // stored row carries one from the moment it exists, so this is the answer
  // even while the first invoice is still unsettled — that account is in the
  // middle of buying a month, and the page opening on yearly would quote
  // prices other than the ones its own "finish paying" link is for.
  //
  // `heldPeriod` is what the cards may be compared against, which needs the
  // subscription to be one that can still be acted on. Until the first
  // invoice settles the tier in force is Starter and there is nothing to move
  // from, so the cards read null and the Starter card does not flicker
  // between "current" and not as the switcher moves.
  const boughtPeriod = subscription?.period ?? null;
  const heldPeriod =
    subscription && holdsActionableSubscription(subscription.state)
      ? subscription.period
      : null;

  // Which period the user is looking at. A checkout or plan change still
  // waiting from an earlier opening comes first, so its card is on screen
  // spinning (inner#1490). Otherwise it starts on the one this account is
  // being charged over, because opening on the other one would answer "what
  // do I have" with a price they do not pay. An account with no subscription
  // starts on yearly, which is what the page is recommending.
  const [selectedPeriod, setSelectedPeriod] = React.useState<BillingPeriod>(
    pending?.kind === 'choose' ? pending.offer.period : (boughtPeriod ?? 'year'),
  );

  const prepaidHeld = planKind === 'prepaid' && heldPeriod !== null ? subscription : null;

  // The table offers every comparable tier, `base` included; only the ones
  // that can be subscribed to reach the action.
  const handleChoose = React.useCallback(
    (chosen: { tier: ComparableMembershipTier; period: BillingPeriod }) => {
      // `base` has a column in the table and never a button; the narrowing
      // here is what lets the offer that travels be a subscribable one.
      if (chosen.tier === 'base') return;
      if (planKind !== 'prepaid') {
        setConfirmingOffer({ tier: chosen.tier, period: chosen.period });
        return;
      }
      const kind = prepaidHeld === null ? 'buy' : chosen.tier === prepaidHeld.tier ? 'renew' : 'upgrade';
      // A prepaid panel has no period switch: a first purchase starts on the
      // month its card quotes, a renewal on the period the term was bought for.
      const period = kind === 'buy' ? 'month' : (heldPeriod ?? chosen.period);
      setConfirming({ kind, tier: chosen.tier, period });
    },
    [planKind, prepaidHeld, heldPeriod],
  );
  // An open confirmation closes once its card no longer offers it: the account
  // may have moved in another window, which a refused purchase finds out.
  const asked = confirming ?? confirmingOffer;
  if (asked !== null && isComparableMembershipTier(tier)) {
    const offered = cardAction({
      card: asked.tier,
      selectedPeriod: asked.period,
      accountTier: tier,
      sellsSubscriptions: subscription !== null,
      situation: subscription?.state ?? 'none',
      heldPeriod,
      move: actions.move,
      planKind,
      heldTier: prepaidHeld !== null && isComparableMembershipTier(prepaidHeld.tier) ? prepaidHeld.tier : undefined,
    });
    if (confirming === null ? offered !== 'choose' && offered !== 'move' : offered !== PREPAID_ACTION[confirming.kind]) closeConfirming();
  }
  const heldPlan = React.useMemo(
    () => (heldPeriod === null || subscription === null ? null : { tier: subscription.tier, period: heldPeriod }),
    [heldPeriod, subscription],
  );
  const confirmingPrices = React.useMemo(
    () => catalog.find((offer) => offer.tier === confirming?.tier)?.prices ?? null,
    [catalog, confirming?.tier],
  );

  // Storage against the account's ceiling: its tier's, an agreement's, or
  // used against no cap for an enterprise account with no agreement on file
  // (inner#1968, design 3.6).
  const storageQuota = storageLimitBytes === null ? (
    <div className='flex items-baseline justify-between gap-3' data-testid='quota-storage'>
      <span className='text-sm'>{t('membership.quota.storage')}</span>
      <span className='text-sm tabular-nums text-foreground-secondary'>
        {t('membership.quotaUnlimited', { used: formatBytes(usage.storageBytes) })}
      </span>
    </div>
  ) : (
    <QuotaRow
      testId='quota-storage'
      label={t('membership.quota.storage')}
      value={t('membership.quotaValue', {
        used: formatBytes(usage.storageBytes),
        limit: formatBytes(storageLimitBytes),
      })}
      used={usage.storageBytes}
      limit={storageLimitBytes}
      overLabel={t('membership.overLimitTag')}
    />
  );
  // Past its ceiling the account keeps what it has but stores nothing new; an
  // enterprise agreement is changed with us, not by an upgrade (inner#1968).
  const storageRow = (
    <>
      {storageQuota}
      {storageLimitBytes !== null && usage.storageBytes > storageLimitBytes ? (
        <p
          className='text-sm text-foreground-secondary'
          data-testid='over-limit-storage'
        >
          {t(tier === 'enterprise' ? 'membership.overLimit.storageEnterprise' : 'membership.overLimit.storage')}
        </p>
      ) : null}
    </>
  );

  return (
    // Two rows of the panel's grid, so a fragment rather than one wrapper:
    // the current tier stays in place, and everything under it scrolls.
    <>
      <section className='flex flex-col gap-1.5 p-8'>
        <SectionHeading>{t('membership.currentTier')}</SectionHeading>
        <div className='flex flex-col gap-1'>
          <div className='text-2xl font-bold' data-testid='current-tier-name'>
            {/* The period joins the tier name only where the account holds
                something it is billed over — the same condition the cards
                ask. A first invoice that has not settled leaves a row with a
                period while the tier in force is still Starter, and naming a
                period there bills a tier nobody pays for. */}
            {heldPeriod
              ? t('membership.tierWithPeriod', {
                tier: t(`membership.tier.${tier}`),
                period: t(`membership.period.${heldPeriod}`),
              })
              : t(`membership.tier.${tier}`)}
          </div>
          {/* Under the tier name: when the next charge is, or that the
              membership is ending, or that a payment is outstanding. Which of
              those follows from the subscription's situation, and a static
              price would be wrong in three of them. */}
          <SubscriptionLines subscription={subscription} />
        </div>
        <p className='text-sm text-foreground-secondary'>
          {t('membership.tierNote')}
        </p>
      </section>
      <ScrollArea viewportClassName='px-8 pb-8'>
        <div className='flex flex-col gap-8'>
          <section className='flex flex-col gap-4'>
            <SectionHeading>{t('membership.myQuota')}</SectionHeading>
            {limits === null ? (
            // Enterprise. Its ceilings besides storage are agreed per customer
            // and live only in that agreement, so the panel cannot print them —
            // which makes the address the one thing it can usefully offer.
              <>
                {storageRow}
                <p
                  className='text-sm text-foreground-secondary'
                  data-testid='enterprise-quota-note'
                >
                  {t('membership.enterpriseQuota')}
                </p>
                <ContactLine
                  text={t('membership.contactEnterpriseAccount')}
                  testId='membership-contact-enterprise'
                />
              </>
            ) : (
              <>
                <QuotaRow
                  testId='quota-team-studios'
                  label={t('membership.quota.teamStudios')}
                  value={t('membership.quotaValue', {
                    used: String(usage.teamStudios),
                    limit: String(limits.team_studios),
                  })}
                  used={usage.teamStudios}
                  limit={limits.team_studios}
                  overLabel={t('membership.overLimitTag')}
                />
                {usage.teamStudios > limits.team_studios ? (
                  <p
                    className='text-sm text-foreground-secondary'
                    data-testid='over-limit-team-studios'
                  >
                    {t('membership.overLimit.teamStudios')}
                  </p>
                ) : null}
                {storageRow}
                {tier === 'self_hosted' ? (
                // The five ceilings the table carries, listed here only for this tier:
                // it is not on the price list, so the comparison table below —
                // where every other tier reads them — is not shown to it.
                  <div className='flex flex-col gap-3 pt-2'>
                    <SelfHostedRow
                      testId='quota-projects-per-studio'
                      label={t('membership.quota.projectsPerStudio')}
                      value={t('membership.countItems', {
                        count: String(limits.projects_per_studio),
                      })}
                    />
                    <SelfHostedRow
                      testId='quota-studio-members'
                      label={t('membership.quota.studioMembers')}
                      value={t('membership.countPeople', {
                        count: String(limits.studio_members),
                      })}
                    />
                    <SelfHostedRow
                      testId='quota-project-members'
                      label={t('membership.quota.projectMembers')}
                      value={t('membership.countPeople', {
                        count: String(limits.project_members),
                      })}
                    />
                    <SelfHostedRow
                      testId='quota-concurrent-editors'
                      label={t('membership.quota.concurrentEditors')}
                      value={t('membership.countConnections', {
                        count: String(limits.concurrent_editors),
                      })}
                    />
                    <SelfHostedRow
                      testId='quota-running-tasks-per-user'
                      label={t('membership.quota.runningTasksPerUser')}
                      value={t('membership.countItems', {
                        count: String(limits.running_tasks_per_user),
                      })}
                    />
                    <ContactLine
                      text={t('membership.contactSelfHosted')}
                      testId='membership-contact-self-hosted'
                    />
                  </div>
                ) : null}
              </>
            )}
          </section>

          <ReferralCodeSection />

          {onPriceList ? (
            <section className='flex flex-col gap-4'>
              {/* The heading and the switcher share one line, the two ends of
                it, which is where the confirmed demo puts them. */}
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <SectionHeading>{t('membership.chooseTier')}</SectionHeading>
                {/* No switcher where nothing is sold: the periods it offers are
                  two prices, and this deployment quotes neither. Nor for a
                  prepaid term, whose cards quote both periods and whose
                  period is chosen in its confirmation. */}
                {subscription && planKind !== 'prepaid' ? (
                  <div className='flex items-center gap-3'>
                    {/* What the yearly price saves, so it belongs to the yearly
                      view. Beside monthly prices it describes something other
                      than what the user is looking at. */}
                    {selectedPeriod === 'year' ? (
                      <span
                        className='text-xs text-status-success-foreground'
                        data-testid='membership-save-line'
                      >
                        {t('membership.saveTwoMonths')}
                      </span>
                    ) : null}
                    {/* One frame around both segments with a single rule between
                      them, so the pair reads as one control with two positions
                      rather than as two buttons that happen to sit together. */}
                    <div
                      role='group'
                      className='flex items-center overflow-hidden rounded-chrome border border-border'
                      data-testid='membership-period-switch'
                    >
                      {BILLING_PERIODS.map((period) => (
                        <Button
                          key={period}
                          type='button'
                          size='sm'
                          variant='ghost'
                          aria-pressed={period === selectedPeriod}
                          // The chosen segment is marked the way the credits
                          // overlay marks its chosen row: one step above hover, so
                          // hovering the other segment cannot make it look chosen
                          // too. The page's primary fill would read as the thing
                          // to press, and pressing it is what the user has
                          // already done.
                          //
                          // `ring-inset` is load-bearing: the frame around both
                          // segments clips overflow to round its corners, and the
                          // segments fill it exactly, so a ring drawn outside
                          // their edges has nowhere to land. Drawn inside, the
                          // keyboard user sees where they are.
                          className='rounded-none border-0 border-s border-border first:border-s-0 focus-visible:ring-inset aria-pressed:bg-accent-strong aria-pressed:font-semibold aria-pressed:hover-enabled:bg-accent-strong'
                          data-testid={`membership-period-${period}`}
                          onClick={() => setSelectedPeriod(period)}
                        >
                          {t(`membership.period.${period}`)}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
              <TierCards
                offers={catalog}
                currentTier={tier}
                selectedPeriod={selectedPeriod}
                situation={subscription?.state ?? 'none'}
                heldPeriod={heldPeriod}
                // Null means this deployment sells no subscriptions at all, which
                // empties every priced card rather than drawing buttons that
                // cannot work.
                sellsSubscriptions={subscription !== null}
                move={actions.move}
                planKind={planKind}
                heldTier={prepaidHeld !== null && isComparableMembershipTier(prepaidHeld.tier) ? prepaidHeld.tier : undefined}
                upgradeQuotes={upgradeQuotes ?? null}
                termEnd={prepaidHeld?.currentPeriodEnd ?? null}
                busy={busy}
                choosing={pending?.kind === 'choose' ? pending.offer : null}
                onChoose={handleChoose}
              />
              <PriceNotes taxIncluded={taxIncluded === true} prepaid={planKind === 'prepaid'} />
              <AutoRenewConfirmDialog
                offer={confirmingOffer}
                held={heldPlan}
                charging={charging}
                working={pending?.kind === 'choose'}
                onConfirm={choose}
                onOpenChange={changeConfirming}
              />
              <PrepaidConfirmDialog
                purchase={confirming}
                prices={confirmingPrices}
                currentPeriodEnd={prepaidHeld?.currentPeriodEnd ?? null}
                held={heldPlan}
                taxIncluded={taxIncluded === true}
                quote={confirming === null || confirming.kind !== 'upgrade' ? null : (upgradeQuotes?.[confirming.tier] ?? null)}
                working={pending?.kind === 'choose'}
                onConfirm={choose}
                onOpenChange={changeConfirming}
              />
            </section>
          ) : null}

          {onPriceList ? (
            <section className='flex flex-col gap-4'>
              {/* No heading element here: the table's own corner cell carries it,
                so the label lines up with the tier names instead of floating
                above a column that would otherwise have none. */}
              <ScrollArea scrollbars='horizontal'>
                <TierComparison offers={catalog} />
              </ScrollArea>
              {/* One line, contact on the left and the subscription control on
                the right — the ratified layout (design §13, and the demo it
                points at). The control sat beside the tier name before, which
                put an action in the panel's quietest corner and crowded the
                close button. */}
              <div className='flex items-center justify-between gap-4'>
                <ContactLine
                  text={t('membership.contactEnterprise')}
                  testId='membership-contact-priced'
                />
                {/* The same list the server reads, so an action this panel draws
                  is one the server will accept. */}
                {actions.cancel || actions.resume ? (
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    disabled={busy}
                    loading={pending?.kind === 'cancel' || pending?.kind === 'resume'}
                    data-testid={
                      actions.resume ? 'membership-resume' : 'membership-cancel'
                    }
                    onClick={actions.resume ? resume : cancel}
                    className='shrink-0'
                  >
                    {actions.resume ? t('membership.resume') : t('membership.cancel')}
                  </Button>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>
      </ScrollArea>
    </>
  );
}

/** One of the ceilings only the self-hosted tier lists here. */
interface SelfHostedRowProps {
  /** What the ceiling is called. */
  label: string;
  /** The ceiling, with its unit. */
  value: string;
  /** Identifies the row for tests. */
  testId: string;
}

/**
 * A ceiling with no usage beside it: a number, not a bar.
 *
 * None of these is counted across the account, so the panel shows only the
 * ceiling; how much of one is used is answered where it is counted — in the
 * studio, or, for running tasks, for the person across their studios.
 * @param props - The ceiling to draw.
 * @param props.label - What the ceiling is called.
 * @param props.value - The ceiling, with its unit.
 * @param props.testId - Identifies the row for tests.
 * @returns The row.
 */
function SelfHostedRow({
  label,
  value,
  testId,
}: SelfHostedRowProps): React.JSX.Element {
  return (
    <div className='flex justify-between text-sm' data-testid={testId}>
      <span>{label}</span>
      <span className='tabular-nums text-foreground-secondary'>{value}</span>
    </div>
  );
}

/** One placeholder per allowance a priced tier lists: team studios and storage. */
const QUOTA_ROW_SKELETONS = ['team-studios', 'storage'] as const;

/** One placeholder per card the loaded section draws: each priced tier and the enterprise card. */
const TIER_CARD_SKELETONS = [...COMPARABLE_MEMBERSHIP_TIERS, 'enterprise'] as const;

/**
 * The sentences the price list has to carry, together because they are about
 * what a price does and does not cover. Membership and credits are separate
 * legs, and a user who assumes a tier comes with generation credits finds
 * out mid-generation; the tax line says the prices include tax where the
 * billing service says so (inner#2158), and otherwise stops at "excluded"
 * because the checkout page adds it. The refund rule is told before a tier is
 * chosen (inner#1058). A prepaid term adds that nothing renews it.
 * @param props - What the answer says about the prices.
 * @param props.taxIncluded - Whether the prices include tax.
 * @param props.prepaid - Whether the membership is a prepaid term.
 * @returns The lines.
 */
function PriceNotes({ taxIncluded, prepaid }: { taxIncluded: boolean; prepaid: boolean }): React.JSX.Element {
  const t = useTranslation();
  return (
    <ul className='flex flex-col gap-1 text-sm text-foreground-secondary'>
      <li data-testid='membership-no-credits'>{t('membership.noCreditsIncluded')}</li>
      <li data-testid='membership-tax-note'>{t(taxIncluded ? 'membership.taxIncludedNote' : 'membership.taxNote')}</li>
      <li data-testid='membership-refund-note'>{t(prepaid ? 'membership.prepaid.refundRule' : 'membership.refundRule')}</li>
      {prepaid ? <li data-testid='membership-prepaid-note'>{t('membership.prepaid.noAutoCharge')}</li> : null}
    </ul>
  );
}

/**
 * The price list's sentences while the answer is on its way: the tax line and
 * the refund rule follow how the deployment sells, so each is a bar until then.
 * @returns The lines, waiting.
 */
function PriceNotesSkeleton(): React.JSX.Element {
  const t = useTranslation();
  return (
    <ul className='flex flex-col gap-1 text-sm text-foreground-secondary'>
      <li data-testid='membership-no-credits'>{t('membership.noCreditsIncluded')}</li>
      {['w-24', 'w-72'].map((width) => (
        <li key={width} className='flex h-lh items-center'>
          <Skeleton className={`h-3.5 ${width}`} data-testid='price-note-skeleton' />
        </li>
      ))}
    </ul>
  );
}

/**
 * The panel while its one request is in flight.
 *
 * The same rows as the loaded panel, with bars only where the answer goes:
 * the headings never depend on it, and the tier name is already known — the
 * server checked it when it last answered `/auth/me`. Which sections appear
 * follows the same rule as the loaded panel, so a self-hosted or enterprise
 * account does not see a tier table appear and then vanish.
 * @param props - The tier the account is on.
 * @param props.tier - The tier from the signed-in account, when there is one.
 * @returns The panel's body, waiting.
 */
export function MembershipLoading({
  tier,
}: {
  tier: MembershipTier | null;
}): React.JSX.Element {
  const t = useTranslation();
  return (
    <>
      <section className='flex flex-col gap-1.5 p-8'>
        <SectionHeading>{t('membership.currentTier')}</SectionHeading>
        <div className='flex flex-col gap-1'>
          <div className='text-2xl font-bold' data-testid='loading-tier-name'>
            {tier === null ? (
              <Skeleton className='h-7 w-36' />
            ) : (
              t(`membership.tier.${tier}`)
            )}
          </div>
          {/* A paid tier is followed by its billing line once loaded, so the
              bar stands in a row of that line's height; the free tier is
              followed by nothing unless a first payment is still unsettled. */}
          {tier !== null && isComparableMembershipTier(tier) && tier !== 'base' ? (
            <div className='flex h-lh items-center text-sm' data-testid='current-tier-line'>
              <Skeleton
                className='h-3.5 w-40'
                data-testid='current-tier-skeleton'
              />
            </div>
          ) : null}
        </div>
        <p className='text-sm text-foreground-secondary'>
          {t('membership.tierNote')}
        </p>
      </section>
      <ScrollArea viewportClassName='px-8 pb-8'>
        <div className='flex flex-col gap-8'>
          <section className='flex flex-col gap-4'>
            <SectionHeading>{t('membership.myQuota')}</SectionHeading>
            {tier !== null && isComparableMembershipTier(tier) ? (
              // A priced tier lists the two account-wide allowances, each a
              // text line over a meter, so the bars take those two rows' shape.
              QUOTA_ROW_SKELETONS.map((key) => (
                <div key={key} className='flex flex-col gap-1.5' data-testid='quota-row-skeleton'>
                  <div className='flex h-lh items-center justify-between text-sm'>
                    <Skeleton className='h-3.5 w-24' />
                    <Skeleton className='h-3.5 w-20' />
                  </div>
                  <Skeleton className='h-1 rounded-full' />
                </div>
              ))
            ) : (
              <SectionSkeleton />
            )}
          </section>
          {tier !== null && isComparableMembershipTier(tier) ? (
            <section className='flex flex-col gap-4' data-testid='choose-tier-skeleton'>
              {/* The loaded section's shape: the heading with the period
                  switch at the other end, then one card per offer. */}
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <SectionHeading>{t('membership.chooseTier')}</SectionHeading>
                <Skeleton
                  className='h-7.5 w-36 rounded-chrome'
                  data-testid='period-switch-skeleton'
                />
              </div>
              <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
                {TIER_CARD_SKELETONS.map((key) => (
                  <Skeleton
                    key={key}
                    className='h-[250px] rounded-chrome'
                    data-testid='tier-card-skeleton'
                  />
                ))}
              </div>
              <PriceNotesSkeleton />
            </section>
          ) : null}
          {tier !== null && isComparableMembershipTier(tier) ? (
            // The loaded panel's last section, with words where they never
            // depend on the answer, so the dialog is as tall now as it will be.
            <section className='flex flex-col gap-4'>
              <ScrollArea scrollbars='horizontal'>
                <TierComparisonSkeleton />
              </ScrollArea>
              <ContactLine
                text={t('membership.contactEnterprise')}
                testId='membership-contact-priced'
              />
            </section>
          ) : null}
        </div>
      </ScrollArea>
    </>
  );
}
