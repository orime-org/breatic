// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Hold each drafting model's `draft_final` to the catalog (inner#2425): the model a draft's final runs on is read from
 * the drafting model, so a name that misses, or names a model that makes no final, would leave its drafts unfinishable.
 */

/** One model, reduced to what this check reads. */
export interface DraftingModel {
  readonly name: string;
  readonly mode?: string | readonly string[];
  readonly params?: Record<string, unknown>;
  readonly draft_final?: unknown;
}

/**
 * Whether a model offers the draft switch: a `draft` param of booleans (a final's own `draft` is a text reference).
 * @param model - The model.
 * @returns Whether it does.
 */
function hasDraftSwitch(model: DraftingModel): boolean {
  const values = (model.params?.draft as { values?: unknown[] } | undefined)?.values;
  return Array.isArray(values) && values.every((v) => typeof v === "boolean");
}

/**
 * Refuse a catalog whose `draft_final` names no model, a model that is not a final, or sits on a model without the
 * draft switch.
 * @param modality - The catalog file, for the message.
 * @param models - Its models.
 * @throws {Error} Naming every such model.
 */
export function assertDraftFinals(modality: string, models: readonly DraftingModel[]): void {
  const byName = new Map(models.map((m) => [m.name, m]));
  const faults: string[] = [];
  for (const model of models) {
    if (model.draft_final === undefined) continue;
    const name = model.draft_final;
    const final = typeof name === "string" ? byName.get(name) : undefined;
    if (final === undefined) faults.push(`${model.name}: draft_final ${String(name)} is no model of this catalog`);
    else if (final.mode !== "final") faults.push(`${model.name}: draft_final ${name} is not a final model`);
    if (!hasDraftSwitch(model)) faults.push(`${model.name}: draft_final sits on a model with no draft switch`);
  }
  if (faults.length > 0) throw new Error(`config/models/${modality}: ${faults.join("; ")}`);
}
