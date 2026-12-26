// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Notification email templates — the best-effort half of every bell
 * notification that also goes out by mail.
 *
 * These builders are best-effort NOTIFICATION emails: the bell
 * notification is the always-delivered path, the email is an optional
 * enhancement that only fires when an SMTP backend is configured. Each renders
 * in the recipient's language, passed in as `locale` (the recipient's
 * `users.locale`), from the `server.mail.*` catalog entries; the branded layout
 * and escaping live in `@domain/mail/mail-shell.ts`.
 *
 * Auth emails (password reset / email verification) are built in
 * `modules/auth/auth-mail.ts`: those are the primary delivery channel (no bell
 * fallback) and surface their send result to the caller, so they must not go
 * through the best-effort path.
 */

import { getDecisionWindowDays } from "@server/config/limits.js";
import { escapeHtml, renderMail, utcInstant, type MailMessage, type RenderedMail } from "@breatic/domain";
import { frontendOrigin, runWithLocale } from "@breatic/core";
import { t, formatCredits, formatPrice, membershipSubscriptionSettledSchema, membershipSubscriptionSettledProjection, type BillingPeriod, type MembershipTier } from "@breatic/shared";
import type { MembershipSubscriptionSettledNotice } from "@breatic/shared";

/**
 * Build the closing line of an invitation, transfer or request email.
 *
 * The duration is read rather than written: this sentence and the deadline
 * stored on the row are the same fact told to two audiences, and a sentence
 * the recipient has no way to check is the worst place to keep a second copy
 * of a number.
 * @param what - Which kind of waiting item expires.
 * @returns The note, with the configured window in it.
 */
function expiryNote(what: "invitation" | "transfer" | "request"): MailMessage {
  return { key: `server.mail.expiry.${what}`, params: { days: getDecisionWindowDays() } };
}

/**
 * The requester's own words, as a sentence that follows the lead.
 * @param message - What they typed, or null when they gave nothing.
 * @returns The sentence, or nothing when they gave none.
 */
function reasonSentence(message: string | null): MailMessage[] {
  if (message === null || message.trim() === "") return [];
  return [{ key: "server.mail.reason", params: { message } }];
}

/** Fields for the studio invitation email. */
export interface StudioInvitationMailInput {
  /** The invitee's language. */
  locale: string;
  inviteeEmail: string;
  inviterName: string;
  studioName: string;
  role: string;
  /** Full landing link, e.g. `https://breatic.ai/decision?token=<token>`. */
  inviteLink: string;
}

/**
 * Build the studio invitation email — the invitee opens the link and lands on
 * the decision page, where they answer (NOT auto-accept). The bell row leads
 * to that same page, so both entrances end in one place.
 * @param input - The invitee's language and email, inviter + studio names, role, and the landing link.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildStudioInvitationMail(
  input: StudioInvitationMailInput,
): Promise<RenderedMail> {
  const names = { inviter: input.inviterName, studio: input.studioName };
  return renderMail(input.locale, {
    to: input.inviteeEmail,
    subject: { key: "server.mail.studio_invite.subject", params: names },
    body: [{ key: "server.mail.studio_invite.lead", params: { ...names, role: input.role } }],
    action: { label: { key: "server.mail.studio_invite.action" }, href: input.inviteLink },
    note: expiryNote("invitation"),
  });
}

/** Fields for the project invitation email. */
export interface ProjectInvitationMailInput {
  /** The invitee's language. */
  locale: string;
  inviteeEmail: string;
  inviterName: string;
  projectName: string;
  role: string;
  /** Full landing link, e.g. `https://breatic.ai/decision?token=<token>`. */
  inviteLink: string;
}

/**
 * Build the project invitation email — the invitee opens the link and lands on
 * the decision page, where they answer (NOT auto-accept). The bell row leads
 * to that same page, so both entrances end in one place.
 * @param input - The invitee's language and email, inviter + project names, role, and the landing link.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildProjectInvitationMail(
  input: ProjectInvitationMailInput,
): Promise<RenderedMail> {
  const names = { inviter: input.inviterName, project: input.projectName };
  return renderMail(input.locale, {
    to: input.inviteeEmail,
    subject: { key: "server.mail.project_invite.subject", params: names },
    body: [{ key: "server.mail.project_invite.lead", params: { ...names, role: input.role } }],
    action: { label: { key: "server.mail.project_invite.action" }, href: input.inviteLink },
    note: expiryNote("invitation"),
  });
}

/**
 * Build the primary registration email for a Project mailbox invitation.
 * @param input - Inviter locale, recipient, target, role and registration link.
 * @returns The rendered email carrying the original invitation token.
 * @throws {Error} When rendering fails.
 */
export function buildProjectSignupInvitationMail(input: ProjectInvitationMailInput): Promise<RenderedMail> {
  const names = { inviter: input.inviterName, project: input.projectName };
  return renderMail(input.locale, {
    to: input.inviteeEmail,
    subject: { key: "server.mail.project_signup_invite.subject", params: names },
    body: [{ key: "server.mail.project_signup_invite.lead", params: { ...names, role: input.role } }],
    action: { label: { key: "server.mail.project_signup_invite.action" }, href: input.inviteLink },
    note: expiryNote("invitation"),
  });
}

/**
 * Build the primary registration email for a Studio mailbox invitation.
 * @param input - Inviter locale, recipient, target, role and registration link.
 * @returns The rendered email carrying the original invitation token.
 * @throws {Error} When rendering fails.
 */
export function buildStudioSignupInvitationMail(input: StudioInvitationMailInput): Promise<RenderedMail> {
  const names = { inviter: input.inviterName, studio: input.studioName };
  return renderMail(input.locale, {
    to: input.inviteeEmail,
    subject: { key: "server.mail.studio_signup_invite.subject", params: names },
    body: [{ key: "server.mail.studio_signup_invite.lead", params: { ...names, role: input.role } }],
    action: { label: { key: "server.mail.studio_signup_invite.action" }, href: input.inviteLink },
    note: expiryNote("invitation"),
  });
}

/** Fields for the studio transfer-admin email. */
export interface StudioTransferMailInput {
  /** The recipient's language. */
  locale: string;
  recipientEmail: string;
  initiatorName: string;
  studioName: string;
  /** Opens the shared landing page for this transfer. */
  decisionLink: string;
}

/**
 * Build the studio transfer-admin email — the recipient accepts / declines from
 * their bell notifications, and its link opens the same `/decision?token=`
 * landing page every waiting request is answered on.
 * @param input - The recipient's language and email, initiator + studio names, and the app link.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildStudioTransferMail(
  input: StudioTransferMailInput,
): Promise<RenderedMail> {
  const names = { initiator: input.initiatorName, studio: input.studioName };
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.studio_transfer.subject", params: names },
    body: [{ key: "server.mail.studio_transfer.lead", params: names }],
    action: { label: { key: "server.mail.studio_transfer.action" }, href: input.decisionLink },
    note: expiryNote("transfer"),
  });
}

/** Fields for the project transfer-owner email. */
export interface ProjectTransferMailInput {
  /** The recipient's language. */
  locale: string;
  recipientEmail: string;
  initiatorName: string;
  projectName: string;
  /** Opens the shared landing page for this transfer. */
  decisionLink: string;
}

/**
 * Build the project transfer-owner email — the recipient accepts / declines from
 * their bell notifications, and its link opens the same `/decision?token=`
 * landing page every waiting request is answered on.
 * @param input - The recipient's language and email, initiator + project names, and the app link.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildProjectTransferMail(
  input: ProjectTransferMailInput,
): Promise<RenderedMail> {
  const names = { initiator: input.initiatorName, project: input.projectName };
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.project_transfer.subject", params: names },
    body: [{ key: "server.mail.project_transfer.lead", params: names }],
    action: { label: { key: "server.mail.project_transfer.action" }, href: input.decisionLink },
    note: expiryNote("transfer"),
  });
}

/** Fields for the role-upgrade request email, sent to the project's owner. */
export interface RoleUpgradeRequestMailInput {
  /** The owner's language. */
  locale: string;
  ownerEmail: string;
  requesterName: string;
  projectName: string;
  requestedRole: string;
  /** The requester's own words; null when they gave none. */
  message: string | null;
  decisionLink: string;
}

/**
 * Builds the email telling a project's owner that somebody wants a bigger role.
 *
 * The reason the requester typed is included because it is the whole basis
 * for the answer.
 * @param input - The owner's language and email, names, requested role, reason and link.
 * @returns The mail options to send.
 */
export function buildRoleUpgradeRequestMail(
  input: RoleUpgradeRequestMailInput,
): Promise<RenderedMail> {
  const names = { requester: input.requesterName, project: input.projectName };
  return renderMail(input.locale, {
    to: input.ownerEmail,
    subject: { key: "server.mail.role_upgrade.subject", params: names },
    body: [
      { key: "server.mail.role_upgrade.lead", params: { ...names, role: input.requestedRole } },
      ...reasonSentence(input.message),
    ],
    action: { label: { key: "server.mail.role_upgrade.action" }, href: input.decisionLink },
    // Not "transfer request": nothing is changing hands, somebody is asking
    // for a bigger role on something that stays where it is.
    note: expiryNote("request"),
  });
}

/** Fields for the join-request email, sent to the project's owner. */
export interface ProjectJoinRequestMailInput {
  /** The owner's language. */
  locale: string;
  ownerEmail: string;
  requesterName: string;
  projectName: string;
  /** The requester's own words; null when they gave none. */
  message: string | null;
  decisionLink: string;
}

/**
 * Builds the email telling a project's owner that a studio member asked to join.
 * @param input - The owner's language and email, names, reason and link.
 * @returns The mail options to send.
 */
export function buildProjectJoinRequestMail(
  input: ProjectJoinRequestMailInput,
): Promise<RenderedMail> {
  const names = { requester: input.requesterName, project: input.projectName };
  return renderMail(input.locale, {
    to: input.ownerEmail,
    subject: { key: "server.mail.project_join.subject", params: names },
    body: [
      { key: "server.mail.project_join.lead", params: names },
      ...reasonSentence(input.message),
    ],
    action: { label: { key: "server.mail.project_join.action" }, href: input.decisionLink },
    note: expiryNote("request"),
  });
}

/**
 * Build the same factual projection shown by the bell in the recipient's language.
 * @param input - The recipient and immutable subscription settlement event.
 * @param input.locale - The recipient's current language.
 * @param input.recipientEmail - The delivery address.
 * @param input.notice - The validated event-time snapshot saved with the bell.
 * @returns The existing branded informational mail with no action link.
 * @throws {Error} When the event or mail layout is invalid.
 */
export function buildSubscriptionSettledMail(input: { locale: string; recipientEmail: string; notice: MembershipSubscriptionSettledNotice }): Promise<RenderedMail> {
  return runWithLocale(input.locale, () => {
    const notice = membershipSubscriptionSettledSchema.parse(input.notice);
    const projection = membershipSubscriptionSettledProjection(notice, t, (instant) => utcInstant(instant, input.locale));
    return renderMail(input.locale, {
      to: input.recipientEmail,
      subject: { key: "server.mail.subscription_settled.subject", params: { title: projection.title } },
      body: [{ key: "server.mail.subscription_settled.line", params: { text: projection.body.join(" ") } }],
    });
  });
}

/**
 * Build the email before an automatic membership charge (inner#1111).
 * @param input - The recipient and the coming charge.
 * @param input.locale - The recipient's language.
 * @param input.recipientEmail - Where to send it.
 * @param input.tier - The tier that renews.
 * @param input.period - How often it is charged.
 * @param input.chargeAt - When it is charged, ISO 8601.
 * @param input.amountCents - How much, tax included, in the currency's smallest unit.
 * @param input.currency - The amount's ISO 4217 code.
 * @param input.daysLeft - The days until the charge.
 * @returns The laid-out mail, with the membership page as its action.
 */
export function buildMembershipRenewingMail(input: {
  locale: string;
  recipientEmail: string;
  tier: MembershipTier;
  period: BillingPeriod;
  chargeAt: string;
  amountCents: number;
  currency: string;
  daysLeft: number;
}): Promise<RenderedMail> {
  const { tier, cancel } = runWithLocale(input.locale, () => ({
    tier: t(`membership.tier.${input.tier}`),
    cancel: t("server.mail.membership_renewing.cancel"),
  }));
  const date = utcInstant(input.chargeAt, input.locale);
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.membership_renewing.subject", params: { tier, days: input.daysLeft } },
    body: [
      { key: "server.mail.membership_renewing.lead", params: { tier, date, amount: formatPrice(input.amountCents, input.currency, input.locale) } },
      { key: `server.mail.membership_renewing.every_${input.period}` },
    ],
    // How to stop the charge is what the mail is for, so it stands above the button.
    details: { html: `<div style="margin-top:12px;">${escapeHtml(cancel)}</div>`, text: cancel },
    action: { label: { key: "server.mail.membership_renewing.action" }, href: `${frontendOrigin()}/studio?panel=membership` },
  });
}

/** Fields for the membership-ended email. */
export interface MembershipEndedMailInput {
  /** The recipient's language. */
  locale: string;
  /** Where to send it. */
  recipientEmail: string;
  /** The paid tier that just ended. */
  tier: MembershipTier;
}

/**
 * Build the membership-ended email (#106 §9).
 *
 * A notice, not a request: nothing is waiting to be answered, so it carries no
 * action link and no deadline. The bell row beside it is the delivery
 * guarantee; this only leaves when an SMTP backend is configured.
 * @param input - The recipient's language and email, and the tier that ended.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildMembershipEndedMail(
  input: MembershipEndedMailInput,
): Promise<RenderedMail> {
  // The tier is named in the recipient's language, as the bell and the membership page name it (inner#2384).
  const tier = runWithLocale(input.locale, () => t(`membership.tier.${input.tier}`));
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.membership_ended.subject", params: { tier } },
    body: [{ key: "server.mail.membership_ended.lead", params: { tier } }],
    note: { key: "server.mail.membership_ended.footer" },
  });
}

/** Where credits that did not come from an online purchase came from. */
export type CreditArrivalSource = "trial" | "compensation" | "gift" | "enterprise";

/** What the credit-arrival email says, in amounts as the credit ledger stores them. */
export interface CreditArrival {
  source: CreditArrivalSource;
  /** Everything credited. */
  credits: string;
  /** The part of it that paid off an outstanding balance. */
  repaidCredits: string;
  /** What is left to spend. */
  availableCredits: string;
  /** The Studio the credits are assigned to; null when they are assigned to none yet. */
  studioName: string | null;
}

/**
 * Build the credit-arrival email (inner#2318).
 *
 * A notice, not a request, so it has no action link: the credits are already
 * on the account, recorded by the grant itself.
 * @param input - The recipient's language and address, and what arrived.
 * @returns The laid-out mail (to / subject / html / text) for `sendMail`.
 */
export function buildCreditArrivalMail(
  input: CreditArrival & { locale: string; recipientEmail: string },
): Promise<RenderedMail> {
  /**
   * An amount written the way the recipient's locale writes credits.
   * @param value - The amount as the credit ledger stores it.
   * @returns The amount as text.
   */
  const amount = (value: string): string => formatCredits(value, input.locale);
  const credits = amount(input.credits);
  const repaid: MailMessage[] = /^0(?:\.0+)?$/.test(input.repaidCredits) ? [] : [
    { key: "server.mail.credit_arrival.repaid", params: { repaid: amount(input.repaidCredits), available: amount(input.availableCredits) } },
  ];
  const studio: MailMessage = input.studioName === null
    ? { key: "server.mail.credit_arrival.unassigned" }
    : { key: "server.mail.credit_arrival.studio", params: { studio: input.studioName } };
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.credit_arrival.subject", params: { credits } },
    body: [{ key: `server.mail.credit_arrival.lead_${input.source}`, params: { credits } }, ...repaid, studio],
  });
}
