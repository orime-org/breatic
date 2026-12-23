// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a reading asks, in the language its user will read the answer in.
 *
 * The words this run produces become a text node's body, and whoever opens
 * that node set a language. Nothing about the media says which one that is,
 * so the browser sends it along and it travels as a locale code — the answer
 * is a sentence only the model can write, so naming the language is the last
 * thing done to the question before it goes out.
 */

import { englishNameOf, extractPromptText } from "@breatic/shared";

/**
 * Build the question one reading asks. A locale we do not ship names no
 * language, and neither does a run carrying none: the model then answers
 * however it sees fit.
 * @param prompt - What the user typed, when they typed one.
 * @param sourceType - The medium being read, for the default question.
 * @param userLocale - The locale the answer is read in, when one travelled.
 * @returns The question, with the language named when it is one we ship.
 */
export function understandQuestion(
  prompt: unknown,
  sourceType: string,
  userLocale: unknown,
): string {
  const asked = extractPromptText(prompt) || `Describe this ${sourceType}.`;
  const language = englishNameOf(userLocale);
  return language === undefined ? asked : `${asked} Answer in ${language}.`;
}
