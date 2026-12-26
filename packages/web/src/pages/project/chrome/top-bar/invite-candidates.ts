// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The people the share popover offers: the members of the Studio that houses the Project, plus an address typed for
 * someone outside it, each with the state the Owner sees (inner#2290).
 */

import { normalizeEmail, type PendingProjectInvitationSummary, type ProjectRole, type StudioMemberSummary } from '@breatic/shared';
import type { Member } from '@web/data/api/members';
import { looksLikeEmail } from '@web/lib/looks-like-email';
import { includesIgnoringCase } from '@web/lib/text-case';

/** Whether a candidate can be picked, or why not. */
export type InviteCandidateState =
  | { kind: 'open' }
  | { kind: 'member'; role: ProjectRole }
  | { kind: 'invited' };

/** One row of the share popover's list. */
export interface InviteCandidate {
  /** The Studio member's user id, or `email:<address>` for an address typed for someone outside the Studio. */
  key: string;
  /** The address the invitation goes to, lower-cased. */
  email: string;
  /** The Studio member's display name; null for a typed address. */
  name: string | null;
  avatarUrl: string | null;
  /** True for an address typed for someone outside the Studio. */
  external: boolean;
  /** False for a picked row listed only because it is picked: nothing in the box matches it. */
  matchesQuery: boolean;
  state: InviteCandidateState;
}

/** What the list is built from. */
export interface InviteCandidateInput {
  studioMembers: readonly StudioMemberSummary[];
  /** The Project's current members, as the top bar shows them. */
  projectMembers: readonly Pick<Member, 'userId' | 'email' | 'role'>[];
  /** The Project's pending invitations, as the popover shows them. */
  pending: readonly PendingProjectInvitationSummary[];
  /** What is in the box: a search term or an address. */
  query: string;
  /** The picked addresses, lower-cased, in the order they were picked. */
  picked: readonly string[];
}

/**
 * Build the popover's list: picked outside addresses first, then a typed complete address that is no Studio member's,
 * then the Studio members matching the box by name or address (picked members always stay): those who can be picked
 * first, then those already in the Project or invited, each group in the order the Studio lists them (inner#2357).
 * @param input - The Studio members, the Project's members and pending invitations, the box and the picks.
 * @returns The rows in display order, each with its state.
 */
export function buildInviteCandidates(input: InviteCandidateInput): InviteCandidate[] {
  const roleByUser = new Map(input.projectMembers.map((m) => [m.userId, m.role]));
  const roleByEmail = new Map(input.projectMembers.map((m) => [normalizeEmail(m.email), m.role]));
  const invitedUsers = new Set(input.pending.flatMap((p) => (p.invitedUserId ? [p.invitedUserId] : [])));
  const invitedEmails = new Set(input.pending.map((p) => normalizeEmail(p.email)));
  const query = normalizeEmail(input.query);

  /**
   * The state of one candidate, matched by account and by address.
   * @param userId - The Studio member's id, or null for a typed address.
   * @param email - The normalised address.
   * @returns Whether the candidate can be picked.
   */
  const stateOf = (userId: string | null, email: string): InviteCandidateState => {
    const role = (userId === null ? undefined : roleByUser.get(userId)) ?? roleByEmail.get(email);
    if (role !== undefined) return { kind: 'member', role };
    if ((userId !== null && invitedUsers.has(userId)) || invitedEmails.has(email)) return { kind: 'invited' };
    return { kind: 'open' };
  };
  /**
   * A row for an address typed for someone outside the Studio.
   * @param email - The normalised address.
   * @returns The outside row.
   */
  const outside = (email: string): InviteCandidate => ({
    key: `email:${email}`, email, name: null, avatarUrl: null, external: true, matchesQuery: email.includes(query),
    state: stateOf(null, email),
  });

  const studioEmails = new Set(input.studioMembers.map((m) => normalizeEmail(m.email)));
  const rows = input.picked.filter((email) => !studioEmails.has(email)).map(outside);
  if (looksLikeEmail(query) && !studioEmails.has(query) && !input.picked.includes(query)) rows.push(outside(query));
  const settled: InviteCandidate[] = [];
  for (const member of input.studioMembers) {
    const email = normalizeEmail(member.email);
    const matchesQuery = includesIgnoringCase(member.name, input.query.trim()) || email.includes(query);
    if (!matchesQuery && !input.picked.includes(email)) continue;
    const row: InviteCandidate = {
      key: member.userId, email, name: member.name, avatarUrl: member.avatarUrl, external: false, matchesQuery,
      state: stateOf(member.userId, email),
    };
    (row.state.kind === 'open' ? rows : settled).push(row);
  }
  return [...rows, ...settled];
}

/**
 * The addresses a press of send invites: the picks that can still be invited, plus a complete, invitable address left
 * in the box. A pick whose person has since joined the Project or been invited drops out.
 * @param candidates - The rows built for the same box and picks; every pick has a row.
 * @param picked - The picked addresses, lower-cased.
 * @param query - What is in the box.
 * @returns The addresses to invite, in order.
 */
export function emailsToSend(candidates: readonly InviteCandidate[], picked: readonly string[], query: string): string[] {
  const invitable = new Set(candidates.flatMap((c) => (c.state.kind === 'open' ? [c.email] : [])));
  const sendable = picked.filter((email) => invitable.has(email));
  const typed = normalizeEmail(query);
  return looksLikeEmail(typed) && invitable.has(typed) && !sendable.includes(typed) ? [...sendable, typed] : sendable;
}
