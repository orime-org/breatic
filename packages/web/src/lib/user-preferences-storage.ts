// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from 'zod';

import { openAccountRecord } from '@web/lib/account-record';
import { STORAGE_KEYS } from '@web/lib/storage-keys';

/**
 * Interface preferences that belong to an account rather than to a project:
 * the Agent column width, the Studio rail sections, the canvas minimap and
 * snap, which panels appear when a canvas node is clicked, the Timeline magnet, snap and linkage switches, and whether the
 * document heading outline is shown, the language voice samples play in, the
 * microphone and noise reduction a recording starts with, and
 * where the desktop Downloads panel was dragged to. Two people share a browser often enough to matter, so the record is
 * keyed by account id and each account reads only its own entry.
 *
 * This module is the only place the key is read or written, through
 * `openAccountRecord`. Every field is validated on its own: a value that does
 * not parse costs that field its stored value and nothing else.
 */

/** Which Studio rail sections are folded. */
export interface RailCollapsed {
  personal: boolean;
  mine: boolean;
  joined: boolean;
}

/** One rail section. */
export type RailSection = keyof RailCollapsed;

/** Everything stored for one account, with the defaults filled in. */
export interface UserPreferences {
  /** The width the user dragged the Agent column to, or null when never set. */
  agentColumnWidth: number | null;
  railCollapsed: RailCollapsed;
  minimapVisible: boolean;
  snapToGrid: boolean;
  /** Timeline main-track magnet for this user's edits. */
  timelineMagnet: boolean;
  /** Timeline auto snap while dragging. */
  timelineSnap: boolean;
  /** Timeline linkage of clips above a moved main-track clip. */
  timelineLinkage: boolean;
  /** Whether the heading outline beside a document body is shown. */
  documentOutlineVisible: boolean;
  /** The language the voice list plays samples in, or null when never picked (#1521). */
  voiceSampleLanguage: string | null;
  /** Where the user dragged the desktop Downloads panel, from the window's bottom-left corner; null when never dragged (inner#2041). */
  downloadPanelPosition: { left: number; bottom: number } | null;
  /** Whether clicking a canvas node opens its generation panel below it (inner#2253). */
  generatePanelOnSelect: boolean;
  /** Whether clicking a canvas node shows its tools above it (inner#2253). */
  toolsOnSelect: boolean;
  /** The microphone last picked to record with, or null when never picked (inner#1697). */
  recordingMicId: string | null;
  /** Whether a recording has background noise reduced (inner#1697). */
  recordingDenoise: boolean;
}

/** What an account that has stored nothing sees. */
export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  agentColumnWidth: null,
  railCollapsed: { personal: false, mine: false, joined: false },
  minimapVisible: true,
  snapToGrid: false,
  timelineMagnet: true,
  timelineSnap: true,
  timelineLinkage: true,
  documentOutlineVisible: true,
  voiceSampleLanguage: null,
  downloadPanelPosition: null,
  generatePanelOnSelect: true,
  toolsOnSelect: true,
  recordingMicId: null,
  recordingDenoise: true,
};

// `.catch` also answers for a missing field, since `undefined` fails each
// inner schema, so one fallback covers both absent and unusable.
const preferencesSchema = z.object({
  agentColumnWidth: z.number().finite().positive().nullable().catch(null),
  railCollapsed: z
    .object({
      personal: z.boolean().catch(false),
      mine: z.boolean().catch(false),
      joined: z.boolean().catch(false),
    })
    .catch(DEFAULT_USER_PREFERENCES.railCollapsed),
  minimapVisible: z.boolean().catch(true),
  snapToGrid: z.boolean().catch(false),
  timelineMagnet: z.boolean().catch(true),
  timelineSnap: z.boolean().catch(true),
  timelineLinkage: z.boolean().catch(true),
  documentOutlineVisible: z.boolean().catch(true),
  voiceSampleLanguage: z.string().nullable().catch(null),
  downloadPanelPosition: z.object({ left: z.number().finite(), bottom: z.number().finite() }).nullable().catch(null),
  generatePanelOnSelect: z.boolean().catch(true),
  toolsOnSelect: z.boolean().catch(true),
  recordingMicId: z.string().nullable().catch(null),
  recordingDenoise: z.boolean().catch(true),
});

/**
 * This account's preferences, every missing or unusable field at its default.
 * @param userId - The signed-in account; without one the defaults are returned.
 * @returns The account's preferences.
 */
export function readUserPreferences(userId: string | undefined): UserPreferences {
  const account = openAccountRecord(STORAGE_KEYS.userPreferences, userId);
  return account === null ? DEFAULT_USER_PREFERENCES : preferencesSchema.parse(account.entry ?? {});
}

/**
 * Store some of this account's preferences, keeping the fields not named and
 * every other account's entry as they were.
 * @param userId - The signed-in account; nothing is written without one.
 * @param patch - The fields to store.
 */
export function writeUserPreference(
  userId: string | undefined,
  patch: Partial<UserPreferences>,
): void {
  const account = openAccountRecord(STORAGE_KEYS.userPreferences, userId);
  account?.write({ ...account.entry, ...patch });
}
