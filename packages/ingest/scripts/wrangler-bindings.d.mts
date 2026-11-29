// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The template's top-level bindings the local config does not declare.
 * @param templateText - `wrangler.toml.template`.
 * @param localText - The developer's `wrangler.toml`.
 * @returns Missing names in template order, each once.
 */
export function missingBindings(templateText: string, localText: string): string[];
