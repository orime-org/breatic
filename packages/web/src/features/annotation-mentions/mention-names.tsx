// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The names mentions show (inner#2342): a member's current name, and the name written with the mention once they are
 * no longer on the Project's roster.
 */
import * as React from 'react';
import { bodyFromMentionText } from '@breatic/shared';

/** A member who can be mentioned. */
export interface MentionMember {
  id: string;
  name: string;
  avatarUrl: string | null | undefined;
}

interface Roster {
  members: readonly MentionMember[];
  names: ReadonlyMap<string, string>;
}

const EMPTY: Roster = { members: [], names: new Map() };

/** The Project's roster, for the Project on screen. */
const MentionRosterContext = React.createContext<Roster>(EMPTY);

/**
 * Gives every write box and mention below it the Project's members.
 * @param root0 - The props.
 * @param root0.members - The Project's members.
 * @param root0.children - What it wraps.
 * @returns The provider.
 */
export function MentionRosterProvider({ members, children }: { members: readonly MentionMember[]; children: React.ReactNode }): React.JSX.Element {
  const roster = React.useMemo(() => ({ members, names: new Map(members.map((m) => [m.id, m.name])) }), [members]);
  return <MentionRosterContext.Provider value={roster}>{children}</MentionRosterContext.Provider>;
}

/**
 * The members a write box lists.
 * @returns The members.
 */
export function useMentionMembers(): readonly MentionMember[] {
  return React.useContext(MentionRosterContext).members;
}

/**
 * The name a mention shows.
 * @param userId - Who is mentioned.
 * @param written - The name written with the mention.
 * @returns Their current name, or the written one.
 */
export function useMentionName(userId: string, written: string): string {
  const current = React.useContext(MentionRosterContext).names.get(userId);
  return current !== undefined && current !== '' ? current : written;
}

/**
 * A mention, drawn as the generate panel draws a reference: a small chip reading "@name".
 * @param root0 - The props.
 * @param root0.userId - Who is mentioned.
 * @param root0.name - The name written with it.
 * @returns The chip.
 */
export const MentionChip = React.memo(function MentionChip({ userId, name }: { userId: string; name: string }): React.JSX.Element {
  const shown = useMentionName(userId, name);
  return (
    <span
      data-annotation-mention=''
      className='inline-flex h-[18px] max-w-[10rem] select-none items-center overflow-hidden rounded-content-xs border border-border bg-chip px-1 align-[-1.25px] text-xs text-foreground'
    >
      <span className='truncate'>@{shown}</span>
    </span>
  );
});

/**
 * A write box's text as it reads: plain words, and each mention as its chip.
 * @param root0 - The props.
 * @param root0.text - The text, mentions written as markdown.
 * @returns The words.
 */
export const MentionText = React.memo(function MentionText({ text }: { text: string }): React.JSX.Element {
  const [paragraph] = bodyFromMentionText(text) as Array<{ content: Array<{ type: string; text?: string; props?: { userId: string; name: string } }> }>;
  return (
    <>
      {(paragraph?.content ?? []).map((run, i) =>
        run.type === 'mention' && run.props ? <MentionChip key={i} userId={run.props.userId} name={run.props.name} /> : <React.Fragment key={i}>{run.text}</React.Fragment>,
      )}
    </>
  );
});

/**
 * Whether focus leaving a write box went to a row of its `@` list, which a mouse pick does on its way back into the box.
 * @param next - Where focus went (`relatedTarget`).
 * @returns Whether it went to the list.
 */
export function focusWentToMentionList(next: EventTarget | null): boolean {
  return next instanceof Element && next.closest('[data-testid^="reference-mention-option-"]') !== null;
}
