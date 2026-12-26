// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { parseCreditDecimal, membershipSubscriptionSettledSchema, membershipSubscriptionSettledProjection, formatPrice, getLocale } from '@breatic/shared';

import * as React from 'react';
import { Link } from 'react-router-dom';

import type {
  Notification,
  NotificationType,
  NotificationResolved,
} from '@web/data/api/notifications';
import type { useTranslation } from '@web/i18n/use-translation';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { renderSlottedText, slotMarker } from '@web/lib/slotted-text';
import { MEMBERSHIP_PANEL_PARAM } from '@web/features/membership/membership-query';

/**
 * The bell headline is an i18n sentence with two DATA slots — the actor (a user)
 * and the entity (a project / studio) — both rendered as clickable links. The
 * sentence frame ("{actor} invited you to {entity}") is translated; the actor
 * name + `@handle` and the entity name are data, never translated. This module
 * bridges the two: it asks `t()` to interpolate unique markers for the slots,
 * then splits the localized string on the markers and drops the link nodes in at
 * the locale-correct positions (no rich-text i18n engine needed).
 */

/**
 * Read a string field off an opaque notification payload.
 * @param payload - The notification's opaque payload.
 * @param key - The field name to read.
 * @returns The string value, or an empty string when absent / non-string.
 */
function str(payload: Record<string, unknown>, key: string): string {
  return typeof payload[key] === 'string' ? (payload[key]) : '';
}

/**
 * A refund notification's credits, formatted for the active locale.
 * @param payload - The notification payload; `credits` is a numeric string.
 * @returns The amount, or '' when the payload carries no number.
 */
function creditsOf(payload: Record<string, unknown>): string {
  const raw = str(payload, 'credits');
  try {
    parseCreditDecimal(raw);
    return formatCreditAmount(raw);
  } catch {
    return '';
  }
}

/**
 * The actor (a user) + entity (project / studio) a notification headline names,
 * resolved from its payload. `entityHref` is null when the destination can't be
 * built (e.g. a studio with no slug); the entity then renders as plain text.
 */
interface HeadlineParts {
  /** i18n key under `notifications.headline.*`. */
  key: string;
  /** ICU placeholder name for the entity (`project` | `studio`). */
  entityParam: 'project' | 'studio';
  actorName: string;
  actorHandle: string;
  entityLabel: string;
  entityHref: string | null;
}

/**
 * Build the studio page path (personal or team); the slug is the `@handle`.
 * @param slug - The studio's URL slug.
 * @returns The `/studio/{slug}` path.
 */
function studioPath(slug: string): string {
  return `/studio/${slug}`;
}

/**
 * Build the project page path `/project/{slug}-{id}` (URL design §5.7) — the slug
 * (a snapshot, can repeat) prefixes the stable id. A missing slug degrades to the
 * bare id, which the page's id-extractor (`projectUuidFromRouteParam`) still
 * resolves.
 * @param slug - The project's URL slug (may be empty).
 * @param projectId - The project id (the notification's `project_id` column).
 * @returns The `/project/{slug}-{id}` path, or `/project/{id}` when slug is empty.
 */
export function projectPath(slug: string, projectId: string): string {
  return slug ? `/project/${slug}-${projectId}` : `/project/${projectId}`;
}

/** Per-type config for a notification whose entity is a project. */
const PROJECT_ROWS: Partial<
  Record<NotificationType, { key: string; nameField: string; actorIdField: string }>
> = {
  'access.role_upgrade_request': {
    key: 'roleUpgradeRequest',
    nameField: 'requesterName',
    actorIdField: 'requesterUserId',
  },
  'access.role_upgrade_approved': {
    key: 'roleUpgradeApproved',
    nameField: 'deciderName',
    actorIdField: 'deciderUserId',
  },
  'access.role_upgrade_rejected': {
    key: 'roleUpgradeRejected',
    nameField: 'deciderName',
    actorIdField: 'deciderUserId',
  },
  'project.invite_request': {
    key: 'projectInviteRequest',
    nameField: 'inviterName',
    actorIdField: 'inviterUserId',
  },
  'project.invite_accepted': {
    key: 'projectInviteAccepted',
    nameField: 'inviteeName',
    actorIdField: 'inviteeUserId',
  },
  'project.transfer_request': {
    key: 'projectTransferRequest',
    nameField: 'fromName',
    actorIdField: 'fromUserId',
  },
  'project.transfer_approved': {
    key: 'projectTransferApproved',
    nameField: 'accepterName',
    actorIdField: 'accepterUserId',
  },
  'project.join_request': {
    key: 'projectJoinRequest',
    nameField: 'requesterName',
    actorIdField: 'requesterUserId',
  },
  'project.join_approved': {
    key: 'projectJoinApproved',
    nameField: 'deciderName',
    actorIdField: 'deciderUserId',
  },
  'project.join_rejected': {
    key: 'projectJoinRejected',
    nameField: 'deciderName',
    actorIdField: 'deciderUserId',
  },
};

/** Per-type config for a notification whose entity is a studio. */
const STUDIO_ROWS: Partial<
  Record<NotificationType, { key: string; nameField: string; actorIdField: string }>
> = {
  'studio.transfer_request': {
    key: 'studioTransferRequest',
    nameField: 'fromName',
    actorIdField: 'fromUserId',
  },
  'studio.transfer_approved': {
    key: 'studioTransferApproved',
    nameField: 'accepterName',
    actorIdField: 'accepterUserId',
  },
  'studio.invite_request': {
    key: 'studioInviteRequest',
    nameField: 'inviterName',
    actorIdField: 'inviterUserId',
  },
  'studio.invite_accepted': {
    key: 'studioInviteAccepted',
    nameField: 'inviteeName',
    actorIdField: 'inviteeUserId',
  },
};

/**
 * Map a notification to its headline actor + entity. Returns null for an unknown
 * / dead type (the caller falls back to the raw type string).
 * @param n - The notification to describe.
 * @param resolved - Current identities for the ids it carries.
 * @returns The resolved headline parts, or null when the type isn't handled.
 */
function headlinePartsFor(
  n: Notification,
  resolved: NotificationResolved,
): HeadlineParts | null {
  const p = n.payload;

  // Names and links come from `resolved`, never from the payload. The payload
  // holds ids precisely so a rename cannot strand this row: whatever the target
  // is called RIGHT NOW is what the user should see and click.
  //
  // Two different outcomes, handled separately. A soft-deleted target IS in the
  // map, flagged `deleted` — it keeps its name and loses only the link, because
  // "someone invited you to something" reads as nothing at all. A target that
  // is genuinely unresolvable is absent, and falls back to the stored name as
  // plain text.
  const projectId = str(p, 'projectId') || n.projectId || '';
  const projectRef = projectId ? resolved.projects[projectId] : undefined;
  const projectHref =
    projectRef && !projectRef.deleted
      ? projectPath(projectRef.slug, projectId)
      : null;

  const studioId = str(p, 'studioId');
  const studioRef = studioId ? resolved.studios[studioId] : undefined;
  const studioHref =
    studioRef && !studioRef.deleted ? studioPath(studioRef.slug) : null;

  const projectRow = PROJECT_ROWS[n.type];
  if (projectRow) {
    const actor = resolved.users[str(p, projectRow.actorIdField)];
    return {
      key: projectRow.key,
      entityParam: 'project',
      actorName: actor?.name ?? str(p, projectRow.nameField),
      actorHandle: actor && !actor.deleted ? actor.slug : '',
      entityLabel: projectRef?.name ?? str(p, 'projectName'),
      entityHref: projectHref,
    };
  }
  const studioRow = STUDIO_ROWS[n.type];
  if (studioRow) {
    const actor = resolved.users[str(p, studioRow.actorIdField)];
    return {
      key: studioRow.key,
      entityParam: 'studio',
      actorName: actor?.name ?? str(p, studioRow.nameField),
      actorHandle: actor && !actor.deleted ? actor.slug : '',
      entityLabel: studioRef?.name ?? str(p, 'studioName'),
      entityHref: studioHref,
    };
  }
  return null;
}

/**
 * Build the actor link node — the display name + a dimmer `@handle`, linking to
 * the actor's personal studio. The link opens in a NEW tab so the user keeps
 * their place in the bell. When the handle is missing (a user mid-onboarding with
 * no personal studio), it degrades to plain text (the name, or a generic
 * fallback) with no broken link.
 * @param name - The actor's display name (may be empty).
 * @param handle - The actor's personal-studio slug = `@handle` (may be empty).
 * @param t - The translation function (for the no-name fallback).
 * @returns The actor link node, or a plain-text fallback.
 */
function actorNode(
  name: string,
  handle: string,
  t: ReturnType<typeof useTranslation>,
): React.ReactNode {
  const label = name || t('notifications.actorFallback');
  if (!handle) return <bdi>{label}</bdi>;
  return (
    <Link
      to={studioPath(handle)}
      target='_blank'
      rel='noopener noreferrer'
      className='font-medium text-foreground underline-offset-2 hover:underline'
    >
      <bdi>{label}</bdi>
      <span className='ms-1 inline-block text-muted-foreground'><bdi dir='ltr'>@{handle}</bdi></span>
    </Link>
  );
}

/**
 * The studio page opened on the membership panel; the reminder mail links to
 * the same place (`packages/domain/src/membership/expiry-reminder.service.ts`).
 */
const MEMBERSHIP_PANEL_PATH = `/studio?${MEMBERSHIP_PANEL_PARAM}=membership`;

/** The paid tiers a membership notice names. */
const PAID_TIERS: ReadonlySet<string> = new Set(['pro', 'team']);

/**
 * A paid tier's name as the membership page shows it, in the interface
 * language (inner#2384).
 * @param t - The translator.
 * @param code - The tier code the notice carries.
 * @returns Its name, or empty for a code that is not a paid tier.
 */
function tierName(t: (key: string) => string, code: string): string {
  return PAID_TIERS.has(code) ? t(`membership.tier.${code}`) : '';
}

/**
 * Build the localized, link-bearing headline for a bell notification: the actor
 * (name + `@handle` → personal studio) and the entity (project / studio name → its
 * page) are clickable links dropped into the translated sentence frame. Both links
 * open in a NEW tab so the user keeps their place in the bell.
 * @param n - The notification to render a headline for.
 * @param resolved - Current identities for the ids the notification carries.
 * @param t - The translation function.
 * @returns The headline as a React node, or the raw type for an unknown notification.
 */
export function notificationHeadline(
  n: Notification,
  resolved: NotificationResolved,
  t: ReturnType<typeof useTranslation>,
): React.ReactNode {
  if (n.type === 'membership.subscription_settled') {
    const parsed = membershipSubscriptionSettledSchema.safeParse(n.payload);
    const projection = parsed.success
      ? membershipSubscriptionSettledProjection(parsed.data, t, (instant) => new Date(instant).toLocaleString(getLocale()))
      : { title: t('notifications.subscriptionSettled.title'), body: [t('notifications.subscriptionSettled.unavailable')] };
    return <><span className='block'>{projection.title}</span><span className='block text-xs font-normal text-muted-foreground'>{projection.body.join(' ')}</span></>;
  }
  // A refund outcome (inner#1410 §8): nobody to name, nothing to open; the
  // credits tell one refunded purchase from another.
  if (n.type === 'credit.refund_completed') {
    return t('notifications.headline.creditRefundCompleted', { credits: creditsOf(n.payload) });
  }
  if (n.type === 'credit.refund_rejected') {
    return t('notifications.headline.creditRefundRejected', { credits: creditsOf(n.payload) });
  }
  if (n.type === 'credit.refund_restored') {
    return t('notifications.headline.creditRefundRestored', { credits: creditsOf(n.payload) });
  }
  // A membership that ended has neither an actor nor an entity: nobody did it
  // to you, a subscription ran out, and there is nothing to open. It is one
  // localized sentence, so it skips the frame below entirely.
  if (n.type === 'membership.ended') {
    return t('notifications.headline.membershipEnded', {
      tier: tierName(t, str(n.payload, 'fromTier')),
    });
  }
  // A prepaid term about to end (inner#2158): when, what follows, and the way
  // to renew, which opens the membership panel on the studio page.
  if (n.type === 'membership.expiring') {
    const periodEnd = str(n.payload, 'periodEnd');
    const date = periodEnd === ''
      ? ''
      : new Date(periodEnd).toLocaleDateString(getLocale(), { year: 'numeric', month: 'long', day: 'numeric' });
    return (
      <>
        <span className='block'>
          {t('notifications.headline.membershipExpiring', { tier: tierName(t, str(n.payload, 'tier')), date })}
        </span>
        <span className='block text-xs font-normal text-muted-foreground'>
          {t('notifications.membershipExpiring.body')}
        </span>
        <Link to={MEMBERSHIP_PANEL_PATH} className='text-sm underline underline-offset-2'>
          {t('notifications.membershipExpiring.renew')}
        </Link>
      </>
    );
  }
  // An automatic charge is coming (inner#1111): when, how much and how often,
  // and the way to the membership page, where it can be cancelled.
  if (n.type === 'membership.renewing') {
    const chargeAt = str(n.payload, 'chargeAt');
    const amountCents = n.payload.amountCents;
    const period = str(n.payload, 'period') === 'year' ? 'year' : 'month';
    return (
      <>
        <span className='block'>
          {t('notifications.headline.membershipRenewing', {
            tier: tierName(t, str(n.payload, 'tier')),
            date: chargeAt === ''
              ? ''
              : new Date(chargeAt).toLocaleDateString(getLocale(), { year: 'numeric', month: 'long', day: 'numeric' }),
          })}
        </span>
        <span className='block text-xs font-normal text-muted-foreground'>
          {t(`notifications.membershipRenewing.${period}`, {
            amount: typeof amountCents === 'number' ? formatPrice(amountCents, str(n.payload, 'currency'), getLocale()) : '',
          })}
        </span>
        <Link to={MEMBERSHIP_PANEL_PATH} className='text-sm underline underline-offset-2'>
          {t('notifications.membershipRenewing.manage')}
        </Link>
      </>
    );
  }
  if (n.type === 'membership.upgrade_incomplete') {
    const tier = tierName(t, str(n.payload, 'toTier'));
    const period = str(n.payload, 'toPeriod');
    // Rows written before we recorded a period carry none. Composing the key
    // from an empty string gives `membership.period.`, which resolves to
    // nothing — and an unresolved key is rendered as itself, so the user
    // was shown a key name in the middle of the sentence.
    if (period !== 'month' && period !== 'year') {
      return t(
        'notifications.headline.membershipUpgradeIncompleteNoPeriod',
        { tier },
      );
    }
    return t('notifications.headline.membershipUpgradeIncomplete', {
      tier,
      period: t(`membership.period.${period}`),
    });
  }
  // Like the two above: nobody did this to you and there is nothing to open.
  // What ran out is the ACCOUNT's storage, summed across every studio it
  // administers — the studio in the payload is only where it happened.
  if (n.type === 'storage.quota_exceeded') {
    return t('notifications.headline.storageQuotaExceeded');
  }

  // An annotation notice (inner#2342) names who wrote and in which Space; its Open button opens the annotation.
  // A reply names the thing replied to the way its Space does: a Document calls it a comment.
  if (n.type === 'annotation.mention' || n.type === 'annotation.reply') {
    const writer = resolved.users[str(n.payload, 'fromUserId')];
    const space = n.payload.space as { name?: unknown } | undefined;
    const target = n.payload.target as { surface?: unknown } | undefined;
    const key = n.type === 'annotation.mention' ? 'annotationMention' : target?.surface === 'document' ? 'commentReply' : 'annotationReply';
    const localized = t(`notifications.headline.${key}`, {
      actor: slotMarker('actor'),
      space: slotMarker('space'),
    });
    return renderSlottedText(localized, {
      space: <bdi>{typeof space?.name === 'string' ? space.name : ''}</bdi>,
      actor: actorNode(writer?.name ?? '', writer && !writer.deleted ? writer.slug : '', t),
    });
  }

  const parts = headlinePartsFor(n, resolved);
  if (!parts) return n.type;

  const actor = actorNode(parts.actorName, parts.actorHandle, t);
  const entity = parts.entityHref ? (
    <Link
      to={parts.entityHref}
      target='_blank'
      rel='noopener noreferrer'
      className='font-medium text-foreground underline-offset-2 hover:underline'
    >
      <bdi>{parts.entityLabel}</bdi>
    </Link>
  ) : (
    <bdi>{parts.entityLabel}</bdi>
  );

  const localized = t(`notifications.headline.${parts.key}`, {
    actor: slotMarker('actor'),
    [parts.entityParam]: slotMarker('entity'),
  });
  return renderSlottedText(localized, { actor, entity });
}
