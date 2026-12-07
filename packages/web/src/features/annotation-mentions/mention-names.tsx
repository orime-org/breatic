// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The names mentions show (inner#2342): a member's current name, and the name written with the mention once they are
 * no longer on the Project's roster.
 */
import * as React from 'react';

/** Current names by user id, for the Project on screen. */
const MentionNamesContext = React.createContext<ReadonlyMap<string, string>>(new Map());

/**
 * Gives every mention below it the Project's current names.
 * @param root0 - The props.
 * @param root0.names - Current names by user id.
 * @param root0.children - What it wraps.
 * @returns The provider.
 */
export function MentionNamesProvider({ names, children }: { names: ReadonlyMap<string, string>; children: React.ReactNode }): React.JSX.Element {
  return <MentionNamesContext.Provider value={names}>{children}</MentionNamesContext.Provider>;
}

/**
 * The name a mention shows.
 * @param userId - Who is mentioned.
 * @param written - The name written with the mention.
 * @returns Their current name, or the written one.
 */
export function useMentionName(userId: string, written: string): string {
  const current = React.useContext(MentionNamesContext).get(userId);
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
