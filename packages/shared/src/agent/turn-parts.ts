// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The data parts the server writes into a stored reply to say how its turn
 * went, and that it took in a message the user sent while it ran. The page
 * reads them back from history to draw the reply and to tell whether the turn
 * ended normally (inner#2413).
 */

/** A turn that was stopped. */
export const INTERRUPTED_DATA_PART = "data-interrupted";

/** A turn that could not be finished. */
export const FAILED_DATA_PART = "data-failed";

/** A turn the output ceiling cut off. */
export const TRUNCATED_DATA_PART = "data-truncated";

/** The mark a reply stored before inner#1542 carries when it stopped to ask. */
export const BLOCKED_DATA_PART = "data-blocked";

/** The questionnaire a turn stopped at (inner#1542). */
export const ASK_AWAITING_DATA_PART = "data-ask-awaiting";

/** A message the user sent while the reply ran on, taken into it (inner#1717). */
export const USER_MESSAGE_DATA_PART = "data-user-message";

/** Every mark of a turn that did not end normally. */
export const UNFINISHED_TURN_DATA_PARTS: ReadonlySet<string> = new Set([
  INTERRUPTED_DATA_PART,
  FAILED_DATA_PART,
  TRUNCATED_DATA_PART,
  BLOCKED_DATA_PART,
  ASK_AWAITING_DATA_PART,
]);
