// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The template's names the local file does not set to a non-empty value.
 * @param templateText - `.dev.vars.template`.
 * @param localText - The developer's `.dev.vars`, or null when there is none.
 * @returns Missing names in template order, each once.
 */
export function missingDevVars(templateText: string, localText: string | null): string[];
