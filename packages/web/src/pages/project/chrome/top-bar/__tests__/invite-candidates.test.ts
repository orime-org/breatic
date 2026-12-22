// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';
import { setLocale } from '@breatic/shared';
import type { PendingProjectInvitationSummary, StudioMemberSummary } from '@breatic/shared';

import {
  buildInviteCandidates,
  emailsToSend,
} from '@web/pages/project/chrome/top-bar/invite-candidates';
import type { Member } from '@web/data/api/members';
import { CASE_NAMES, CASE_SEARCHES } from '@web/test-utils/case-search';

function studioMember(userId: string, name: string, email: string): StudioMemberSummary {
  return { userId, name, email, avatarUrl: null, role: 'guest', addedAt: '2026-12-01T00:00:00.000Z' };
}

function projectMember(userId: string, email: string, role: Member['role']): Member {
  return { id: userId, userId, name: userId, email, role };
}

function pendingInvite(invitedUserId: string | null, email: string): PendingProjectInvitationSummary {
  return {
    invitationId: `inv-${email}`,
    invitedUserId,
    awaitingSignup: invitedUserId === null,
    name: email,
    email,
    avatarUrl: null,
    role: 'viewer',
    invitedByName: 'Owner',
    expiresAt: '2026-12-13T00:00:00.000Z',
  };
}

const OWNER = studioMember('u-owner', 'Owner Person', 'owner@studio.test');
const EDITOR = studioMember('u-editor', 'Lin Xiaoyu', 'lin@studio.test');
const INVITED = studioMember('u-invited', 'Chen Wei', 'chen@studio.test');
const OPEN_A = studioMember('u-zhou', 'Zhou Ke', 'zhou@studio.test');
const OPEN_B = studioMember('u-maya', 'Maya Patel', 'Maya@Studio.test');
const STUDIO = [OWNER, EDITOR, INVITED, OPEN_A, OPEN_B];
const MEMBERS = [projectMember('u-owner', 'owner@studio.test', 'owner'), projectMember('u-editor', 'lin@studio.test', 'editor')];
const PENDING = [pendingInvite('u-invited', 'chen@studio.test')];

function build(query = '', picked: string[] = [], extra: Partial<Parameters<typeof buildInviteCandidates>[0]> = {}) {
  return buildInviteCandidates({ studioMembers: STUDIO, projectMembers: MEMBERS, pending: PENDING, query, picked, ...extra });
}

describe('buildInviteCandidates', () => {
  it('lists every Studio member with the state the popover shows, the people who can be picked first', () => {
    const rows = build();
    expect(rows.map((r) => [r.key, r.state])).toEqual([
      ['u-zhou', { kind: 'open' }],
      ['u-maya', { kind: 'open' }],
      ['u-owner', { kind: 'member', role: 'owner' }],
      ['u-editor', { kind: 'member', role: 'editor' }],
      ['u-invited', { kind: 'invited' }],
    ]);
    expect(rows.every((r) => !r.external)).toBe(true);
  });

  it('marks a Studio member invited by address when the pending invitation has no account yet', () => {
    const rows = build('', [], { pending: [pendingInvite(null, 'ZHOU@studio.test')] });
    expect(rows.find((r) => r.key === 'u-zhou')?.state).toEqual({ kind: 'invited' });
  });

  it('filters Studio members by name or address, case-insensitively', () => {
    expect(build('maya').map((r) => r.key)).toEqual(['u-maya']);
    expect(build('ZHOU@').map((r) => r.key)).toEqual(['u-zhou']);
    expect(build('nobody')).toEqual([]);
  });

  it.each(CASE_SEARCHES)('ignores case as the interface language %s does: typing %s', (locale, typed, found) => {
    setLocale(locale);
    const studioMembers = CASE_NAMES.map((name, i) => studioMember(`u-${i}`, name, `m${i}@x.test`));
    expect(build(typed, [], { studioMembers }).map((r) => r.name)).toEqual(found);
  });

  it('reads an address the same way in every interface language', () => {
    setLocale('tr');
    expect(build('LIN@').map((r) => r.key)).toEqual(['u-editor']);
    expect(build('IRIS@OUTSIDE.TEST').map((r) => r.email)).toEqual(['iris@outside.test']);
  });

  it('keeps picked people listed whatever is typed', () => {
    expect(build('lin', ['maya@studio.test']).map((r) => r.key)).toEqual(['u-maya', 'u-editor']);
  });

  it('offers a typed complete address that belongs to no Studio member as an outside row on top', () => {
    const rows = build('guest@outside.test');
    expect(rows).toEqual([
      expect.objectContaining({ key: 'email:guest@outside.test', email: 'guest@outside.test', external: true, state: { kind: 'open' } }),
    ]);
  });

  it('does not add an outside row for a Studio member typed by address', () => {
    expect(build('zhou@studio.test').map((r) => r.key)).toEqual(['u-zhou']);
  });

  it('gives an outside row the state of a Project member or a pending invitation with that address', () => {
    const projectMembers = [...MEMBERS, projectMember('u-outside', 'collab@outside.test', 'viewer')];
    const pending = [...PENDING, pendingInvite(null, 'later@outside.test')];
    expect(build('collab@outside.test', [], { projectMembers })[0]?.state).toEqual({ kind: 'member', role: 'viewer' });
    expect(build('Later@Outside.test', [], { pending })[0]?.state).toEqual({ kind: 'invited' });
  });

  it('keeps outside rows on top, then Studio members who can be picked, then those who cannot', () => {
    const rows = build('guest@outside.test', ['first@outside.test']);
    expect(rows.map((r) => r.key)).toEqual(['email:first@outside.test', 'email:guest@outside.test']);
    const all = build('', ['first@outside.test']);
    expect(all.map((r) => r.key)).toEqual(['email:first@outside.test', 'u-zhou', 'u-maya', 'u-owner', 'u-editor', 'u-invited']);
  });

  it('keeps picked outside addresses on top after the box changes', () => {
    const rows = build('zhou', ['guest@outside.test']);
    expect(rows.map((r) => r.key)).toEqual(['email:guest@outside.test', 'u-zhou']);
  });

  it('tells rows that match the box from picked rows kept in spite of it', () => {
    const rows = build('guest@outside.test', ['guest@outside.test', 'maya@studio.test', 'earlier@outside.test']);
    expect(rows.map((r) => [r.key, r.matchesQuery])).toEqual([
      ['email:guest@outside.test', true],
      ['email:earlier@outside.test', false],
      ['u-maya', false],
    ]);
    expect(build('').every((r) => r.matchesQuery)).toBe(true);
  });

  it('shows no outside row for an incomplete address', () => {
    expect(build('guest@')).toEqual([]);
  });
});

describe('emailsToSend', () => {
  it('sends the picked people', () => {
    const picked = ['zhou@studio.test', 'maya@studio.test'];
    expect(emailsToSend(build('', picked), picked, '')).toEqual(picked);
  });

  it('adds a complete, invitable address left in the box', () => {
    const picked = ['zhou@studio.test'];
    expect(emailsToSend(build('guest@outside.test', picked), picked, 'guest@outside.test')).toEqual([
      'zhou@studio.test',
      'guest@outside.test',
    ]);
  });

  it('adds a Studio member typed by address in the box', () => {
    expect(emailsToSend(build('Maya@studio.test'), [], 'Maya@studio.test')).toEqual(['maya@studio.test']);
  });

  it('drops a pick whose person has since joined the Project or been invited', () => {
    const picked = ['zhou@studio.test', 'chen@studio.test'];
    expect(emailsToSend(build('', picked), picked, '')).toEqual(['zhou@studio.test']);
  });

  it('ignores a search term, an address already picked and an address that cannot be invited', () => {
    expect(emailsToSend(build('ma', ['zhou@studio.test']), ['zhou@studio.test'], 'ma')).toEqual(['zhou@studio.test']);
    expect(emailsToSend(build('zhou@studio.test', ['zhou@studio.test']), ['zhou@studio.test'], 'zhou@studio.test')).toEqual(['zhou@studio.test']);
    expect(emailsToSend(build('lin@studio.test'), [], 'lin@studio.test')).toEqual([]);
  });
});
