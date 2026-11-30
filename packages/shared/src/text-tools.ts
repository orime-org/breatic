// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The choices the text mini-tool's contract offers (inner#1860): web shows
 * them in the document's AI menu, the server's request schema accepts exactly
 * these, so both read them from here.
 */

/** The languages a selection can be translated into, in the order they are offered. */
export const TEXT_TOOL_LANGUAGES = ["en", "zh-CN", "zh-TW", "ja", "ko"] as const;

/** A language a selection can be translated into. */
export type TextToolLanguage = (typeof TEXT_TOOL_LANGUAGES)[number];

/** The tones a selection can be rewritten in, in the order they are offered. */
export const TEXT_TOOL_TONES = ["professional", "casual", "straightforward", "confident", "friendly"] as const;

/** A tone a selection can be rewritten in. */
export type TextToolTone = (typeof TEXT_TOOL_TONES)[number];

/** The most a custom instruction may say: the box holds no more, the request schema accepts no more. */
export const TEXT_TOOL_INSTRUCTIONS_MAX = 2_000;

/** A durable text operation's production state, independent of its viewer. */
export type TextToolRunStatus = "running" | "completed" | "failed" | "aborted";

/** Non-content facts returned by the current person's Project record list. */
export interface TextToolRunSummary {
  readonly id: string;
  readonly spaceId: string;
  readonly tool: string;
  readonly status: TextToolRunStatus;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly options: { readonly language?: TextToolLanguage; readonly style?: TextToolTone };
}

/** Private content read only through the current actor and Project permission. */
export interface TextToolRunDetail extends TextToolRunSummary {
  readonly result: string;
  readonly knownUsage: { readonly tokens: number } | null;
}

/** A stable opaque cursor is returned without putting the result in the list. */
export interface TextToolRunPage {
  readonly runs: readonly TextToolRunSummary[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

/** A person's SQL result changed; no content or instruction travels on meta. */
export const TEXT_TOOL_RUN_CHANGED_SIGNAL = "text-tool-run:changed";
