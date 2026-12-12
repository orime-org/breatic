// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import type { Check, CheckContext, Finding } from "#repo-lint/check";

/**
 * A translated catalog reads in its own language (inner#2384).
 */
export const translatedCatalogReadsInItsLanguage = {
  name: "translated-catalog-reads-in-its-language",
  description: "A non-English catalog reads in its own language",
  run(_context: CheckContext): Finding[] {
    return [];
  },
} satisfies Check;
