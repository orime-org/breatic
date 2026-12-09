// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A binding once for each upstream model it sends runs to: as written, then once for each model its switch lists
 * (`model_id_by`), so each of those models is checked against what its upstream states.
 * @param binding - The binding.
 * @returns The binding, and a copy of it for each switched model.
 */
export function eachModelOf<T extends { model_id: string; model_id_by?: { values: Record<string, string> } }>(binding: T): T[] {
  return [binding, ...Object.values(binding.model_id_by?.values ?? {}).map((model_id) => ({ ...binding, model_id }))];
}
